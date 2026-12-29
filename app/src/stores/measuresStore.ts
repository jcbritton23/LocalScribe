/**
 * Ephemeral Measures Store for session-only RAG integration
 * 
 * PHI Safety: No persistence beyond session. Data cleared on app/note close.
 * Keyed by attachmentId for per-attachment measure tracking.
 */

import { makeAutoObservable, runInAction } from "mobx";
import { FlexibleTable } from "../types/measures";

export interface AttachmentMeasures {
  attachmentId: string;
  noteId?: string; // Track which note this attachment belongs to
  rows: FlexibleTable[];
  editedRows: FlexibleTable[];
  lastUpdated: Date;
  confidence: number; // Average confidence of all measures
  loading: boolean;
}

/** Longer tables are cut to this many rows in the prompt. */
export const MAX_PROMPT_TABLE_ROWS = 40;

/** The page a table was found on, as shown to the clinician. */
export const tablePage = (table: unknown): number => Number((table as any)?.page || 1);

class MeasuresStore {
  // Keyed by attachmentId - ephemeral session storage only
  private measuresByAttachment = new Map<string, AttachmentMeasures>();
  private hasUnsavedData = false;
  
  constructor() {
    makeAutoObservable(this);
    
    // Clear all data when the window is about to unload (PHI safety).
    // Do not block unload here; app-level close confirmation is handled in AppShell.
    if (typeof window !== 'undefined') {
      window.addEventListener('beforeunload', () => {
        this.clearAll();
      });
    }
  }

  /**
   * Set measures for an attachment (from API response)
   */
  setMeasures(attachmentId: string, measures: FlexibleTable[], noteId?: string) {
    runInAction(() => {
      const existing = this.measuresByAttachment.get(attachmentId);
      const confidence = measures.length > 0 
        ? measures.reduce((sum, m) => sum + m.confidence, 0) / measures.length
        : 0;

      this.measuresByAttachment.set(attachmentId, {
        attachmentId,
        noteId,
        rows: measures,
        editedRows: measures.map(m => ({ ...m })), // Copy for editing
        lastUpdated: new Date(),
        confidence,
        loading: existing?.loading ?? false
      });
      
      // Mark as having unsaved data since all data is ephemeral
      if (measures.length > 0) {
        this.hasUnsavedData = true;
      }
    });
  }

  /**
   * Update edited rows for an attachment (from UI edits)
   */
  updateEditedMeasures(attachmentId: string, editedMeasures: FlexibleTable[]) {
    runInAction(() => {
      const existing = this.measuresByAttachment.get(attachmentId);
      if (existing) {
        existing.editedRows = editedMeasures.map(m => ({ ...m, corrected: true }));
        existing.lastUpdated = new Date();
        
        // Recalculate confidence
        existing.confidence = editedMeasures.length > 0
          ? editedMeasures.reduce((sum, m) => sum + m.confidence, 0) / editedMeasures.length
          : 0;
        
        // Always mark as having unsaved data (PHI: nothing ever persists)
        this.hasUnsavedData = true;
      }
    });
  }

  /**
   * Set loading state for an attachment
   */
  setLoading(attachmentId: string, loading: boolean) {
    runInAction(() => {
      const existing = this.measuresByAttachment.get(attachmentId);
      if (existing) {
        existing.loading = loading;
      } else if (loading) {
        // Create placeholder entry for loading state
        this.measuresByAttachment.set(attachmentId, {
          attachmentId,
          rows: [],
          editedRows: [],
          lastUpdated: new Date(),
          confidence: 0,
          loading: true
        });
      }
    });
  }

  /**
   * Get measures for an attachment
   */
  getMeasures(attachmentId: string): AttachmentMeasures | null {
    return this.measuresByAttachment.get(attachmentId) || null;
  }

  /**
   * Get all measures for all attachments (for prompt compilation)
   */
  getAllMeasures(): AttachmentMeasures[] {
    return Array.from(this.measuresByAttachment.values());
  }

  /**
   * Check if attachment has measures
   */
  hasMeasures(attachmentId: string): boolean {
    const measures = this.measuresByAttachment.get(attachmentId);
    return !!(measures && (measures.editedRows.length > 0 || measures.rows.length > 0));
  }

  /**
   * Get measures count for an attachment
   */
  getMeasuresCount(attachmentId: string): number {
    const measures = this.measuresByAttachment.get(attachmentId);
    return measures ? (measures.editedRows.length || measures.rows.length) : 0;
  }

  /**
   * Clear measures for a specific attachment
   */
  clearAttachmentMeasures(attachmentId: string) {
    runInAction(() => {
      this.measuresByAttachment.delete(attachmentId);
    });
  }

  /**
   * Clear all measures (PHI safety - called on app close)
   */
  clearAll() {
    runInAction(() => {
      this.measuresByAttachment.clear();
      this.hasUnsavedData = false;
    });
  }

  /**
   * Clear measures for a specific note (when note is closed)
   */
  clearForNote(noteId: string) {
    runInAction(() => {
      // Remove all measures associated with this note
      const attachmentsToRemove: string[] = [];
      for (const [attachmentId, measures] of this.measuresByAttachment.entries()) {
        if (measures.noteId === noteId) {
          attachmentsToRemove.push(attachmentId);
        }
      }
      
      for (const attachmentId of attachmentsToRemove) {
        this.measuresByAttachment.delete(attachmentId);
      }
      
      // Update unsaved data flag based on remaining data
      this.hasUnsavedData = this.measuresByAttachment.size > 0;
    });
  }

  /**
   * Check if there's unsaved data
   */
  getHasUnsavedData(): boolean {
    return this.hasUnsavedData;
  }

  /**
   * Check if there's unsaved data for a specific note
   */
  getHasUnsavedDataForNote(noteId: string): boolean {
    for (const measures of this.measuresByAttachment.values()) {
      if (measures.noteId === noteId && (measures.rows.length > 0 || measures.editedRows.length > 0)) {
        return true;
      }
    }
    return false;
  }

  /**
   * Get measures count for a specific note
   */
  getMeasuresCountForNote(noteId: string): number {
    let count = 0;
    for (const measures of this.measuresByAttachment.values()) {
      if (measures.noteId === noteId) {
        count += measures.editedRows.length || measures.rows.length;
      }
    }
    return count;
  }

  /**
   * PHI Safety: Data is never "saved" - always ephemeral
   * Export/Use as Facts are convenience actions but data remains session-only

  /**
   * Generate Markdown for prompt compilation
   */
  generateMeasuresMarkdown(): string {
    const allMeasures = this.getAllMeasures();
    
    if (allMeasures.length === 0) {
      return '';
    }

    const lines: string[] = ['## Data Tables (from attachments)'];
    
    for (const attachment of allMeasures) {
      const tables = attachment.editedRows.length > 0 ? attachment.editedRows : attachment.rows;
      
      for (const table of tables) {
        if ((table as any).excludeFromRAG) {
          continue;
        }
        if (!this.shouldIncludeTableForPrompt(table)) {
          continue;
        }
        
        lines.push(...this.formatTableForPrompt(table));
      }
    }

    return lines.join('\n').trim();
  }

  /**
   * Generate Markdown for prompt compilation scoped to a specific note.
   * Prevents cross-note bleed of extracted tables/measures.
   */
  generateMeasuresMarkdownForNote(
    noteId?: string,
    allowedAttachmentIds?: string[],
    excludedPagesById: Record<string, number[]> = {}
  ): string {
    if (!noteId) return '';
    // An empty list means nothing is selected. Only a missing list means "all attachments on this note".
    const allowed = Array.isArray(allowedAttachmentIds) ? new Set(allowedAttachmentIds) : null;
    const allMeasures = this.getAllMeasures().filter(m =>
      m.noteId === noteId && (!allowed || allowed.has(m.attachmentId))
    );

    if (allMeasures.length === 0) {
      return '';
    }

    const lines: string[] = ['## Data Tables (from attachments)'];

    for (const attachment of allMeasures) {
      const tables = attachment.editedRows.length > 0 ? attachment.editedRows : attachment.rows;

      const excludedPages = excludedPagesById[attachment.attachmentId] || [];

      for (const table of tables) {
        if ((table as any).excludeFromRAG) {
          continue;
        }
        if (excludedPages.includes(tablePage(table))) {
          continue;
        }
        if (!this.shouldIncludeTableForPrompt(table)) {
          continue;
        }

        // The rest of a long table carries the headings of its first page. They go when that page is left out.
        const headerPage = Number((table as any)?.header_page || tablePage(table));
        lines.push(...this.formatTableForPrompt(excludedPages.includes(headerPage) ? { ...table, headers: [] } as unknown as FlexibleTable : table));
      }
    }

    return lines.length > 1 ? lines.join('\n').trim() : '';
  }

  /**
   * Get attachment IDs that contributed measures for a specific note.
   */
  getMeasureAttachmentIdsForNote(noteId?: string, allowedAttachmentIds?: string[]): string[] {
    if (!noteId) return [];
    const allowed = Array.isArray(allowedAttachmentIds) ? new Set(allowedAttachmentIds) : null;
    return this.getAllMeasures()
      .filter(m => m.noteId === noteId && (!allowed || allowed.has(m.attachmentId)))
      .map(m => m.attachmentId);
  }

  private getInstrumentFromMeasures(measures: FlexibleTable[]): string {
    const firstMeasure = measures.find(m => (m.data_name || m.table_name) && (m.data_name || m.table_name)?.trim());
    return firstMeasure?.data_name || firstMeasure?.table_name || 'Unknown';
  }

  private getFormFromMeasures(measures: FlexibleTable[]): string {
    // For flexible tables, we don't have a form concept, use data_name
    return this.getInstrumentFromMeasures(measures);
  }

  private getTopHeaders(table: FlexibleTable): string[] {
    const rawHeaders: any = (table as any)?.headers;
    if (Array.isArray(rawHeaders)) {
      return rawHeaders.map((h: any) => String(h ?? ''));
    }
    const columns = Array.isArray(rawHeaders?.column) ? rawHeaders.column : [];
    if (columns.length > 0) {
      return columns.map((h: any) => String(h ?? ''));
    }
    return [];
  }

  private getSideHeaders(table: FlexibleTable): string[] {
    const rawHeaders: any = (table as any)?.headers;
    const rows = Array.isArray(rawHeaders?.row) ? rawHeaders.row : [];
    return rows.map((h: any) => String(h ?? ''));
  }

  private getTableRows(table: FlexibleTable): string[][] {
    const anyTable: any = table as any;
    const rawRows = Array.isArray(anyTable?.data)
      ? anyTable.data
      : Array.isArray(anyTable?.rows)
        ? anyTable.rows
        : [];

    return rawRows.map((row: any) => {
      if (Array.isArray(row)) return row.map((cell: any) => String(cell ?? ''));
      if (row && typeof row === 'object') return Object.values(row).map((cell: any) => String(cell ?? ''));
      return [String(row ?? '')];
    });
  }

  private formatTableForPrompt(table: FlexibleTable): string[] {
    const title = (table as any)?.data_name || (table as any)?.table_name || (table as any)?.title || 'Table';
    const page = tablePage(table);
    const topHeaders = this.getTopHeaders(table);
    const sideHeaders = this.getSideHeaders(table);
    const rows = this.getTableRows(table);
    const maxRows = MAX_PROMPT_TABLE_ROWS;
    const orientation = String((table as any)?.orientation || 'mixed');

    const lines: string[] = [];
    lines.push(`**${title}** (Page ${page})`);
    lines.push(`Orientation: ${orientation}`);

    if (topHeaders.length > 0) {
      lines.push(`Top headers: ${topHeaders.join(' | ')}`);
    }

    if (sideHeaders.length > 0) {
      lines.push(`Side headers: ${sideHeaders.join(' | ')}`);
    }

    if (rows.length > 0) {
      lines.push('Rows:');
      for (const row of rows.slice(0, maxRows)) {
        lines.push(`- ${row.join(' | ')}`);
      }
      if (rows.length > maxRows) {
        lines.push(`- ... ${rows.length - maxRows} more row(s) not shown here`);
      }
    } else {
      lines.push('Rows: [none]');
    }

    lines.push('');
    return lines;
  }

  shouldIncludeTableForPrompt(table: FlexibleTable): boolean {
    const topHeaders = this.getTopHeaders(table).map(h => (h || '').trim()).filter(Boolean);
    const sideHeaders = this.getSideHeaders(table).map(h => (h || '').trim()).filter(Boolean);
    const rows = this.getTableRows(table);
    const confidence = Number((table as any)?.confidence ?? 0);

    if (rows.length === 0) return false;

    const rowWidths = rows.map(r => r.filter(c => (c || '').trim().length > 0).length);
    const maxWidth = rowWidths.length ? Math.max(...rowWidths) : 0;
    if (maxWidth < 2) return false;

    const genericHeaderSet = new Set(['test', 'measure', 'value', 'score', 'result']);
    const genericHeaderCount = topHeaders
      .map(h => h.toLowerCase())
      .filter(h => genericHeaderSet.has(h))
      .length;
    const onlyGenericHeaders = topHeaders.length > 0 && genericHeaderCount === topHeaders.length;

    const looksSentenceLike = (cell: string): boolean => {
      const t = (cell || '').trim();
      if (!t) return false;
      const words = t.split(/\s+/).filter(Boolean).length;
      const punctuation = (t.match(/[.,;:()]/g) || []).length;
      return words >= 8 && punctuation >= 1;
    };

    const sentenceLikeRows = rows.filter(row => row.some(c => looksSentenceLike(c))).length;
    const mostlySentenceRows = rows.length > 0 && (sentenceLikeRows / rows.length) >= 0.5;

    const nonEmptyCells = rows
      .flatMap(r => r.map(c => (c || '').trim()))
      .filter(Boolean);
    const numericLikeCells = nonEmptyCells.filter(c =>
      /[-+]?\d+(?:\.\d+)?(?:%|:)?/.test(c) || /\b(?:ss|t|iq|percentile|scaled|raw)\b/i.test(c)
    );
    const longProseCells = nonEmptyCells.filter(c => c.split(/\s+/).filter(Boolean).length >= 7);
    const numericCellRatio = nonEmptyCells.length > 0 ? (numericLikeCells.length / nonEmptyCells.length) : 0;
    const longProseCellRatio = nonEmptyCells.length > 0 ? (longProseCells.length / nonEmptyCells.length) : 0;

    // Reject common false-positive pattern:
    // tiny "Test/Measure/Value" table with narrative fragments split into cells.
    if (rows.length <= 3 && onlyGenericHeaders && mostlySentenceRows && confidence < 0.9) {
      console.log('[MeasuresStore] Skipping likely pseudo-table (generic headers + narrative rows)', {
        title: (table as any)?.data_name || (table as any)?.table_name || (table as any)?.title || 'Table',
        rows: rows.length,
        confidence
      });
      return false;
    }

    // Global guard: small generic-header "tables" that are mostly prose and not numeric structure.
    if (onlyGenericHeaders && rows.length <= 6 && numericCellRatio < 0.2 && longProseCellRatio > 0.35) {
      console.log('[MeasuresStore] Skipping generic-header prose table', {
        title: (table as any)?.data_name || (table as any)?.table_name || (table as any)?.title || 'Table',
        rows: rows.length,
        confidence,
        numericCellRatio,
        longProseCellRatio
      });
      return false;
    }

    // Global guard: compact narrative fragments often parsed into 2-3 column pseudo-rows.
    if (rows.length <= 3 && maxWidth <= 3 && longProseCellRatio > 0.45 && confidence < 0.95) {
      console.log('[MeasuresStore] Skipping compact prose pseudo-table', {
        title: (table as any)?.data_name || (table as any)?.table_name || (table as any)?.title || 'Table',
        rows: rows.length,
        confidence,
        longProseCellRatio
      });
      return false;
    }

    // Low-confidence, small, prose-like extracts are usually OCR/parser artifacts.
    if (rows.length <= 2 && mostlySentenceRows && confidence < 0.75) {
      console.log('[MeasuresStore] Skipping low-confidence narrative table extract', {
        title: (table as any)?.data_name || (table as any)?.table_name || (table as any)?.title || 'Table',
        rows: rows.length,
        confidence
      });
      return false;
    }

    // If there are no headers at all, require stronger structural evidence.
    if (topHeaders.length === 0 && sideHeaders.length === 0) {
      const wideRows = rowWidths.filter(w => w >= 3).length;
      if (wideRows < 2 && confidence < 0.85) return false;
    }

    return true;
  }
}

export const measuresStore = new MeasuresStore();

// Hook for React components
export const useMeasuresStore = () => measuresStore;
