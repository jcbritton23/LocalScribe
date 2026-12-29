/**
 * Shared deduplication logic for removing structured/table text from page narratives.
 *
 * Problem: PDF text extraction pulls ALL text from a page — including text that lives
 * inside tables. The table extraction pipeline (Camelot → pdfplumber → regex) also
 * extracts this same content as structured data. Without dedup, the same data appears
 * in both the Notes tab and the Data tab, AND gets sent twice to the SLM.
 *
 * Strategy:
 * 1. Build a set of normalized "fingerprints" from the extracted table cells, rows and headers.
 * 2. Remove a line of page text only when the whole line is part of one of them.
 * 3. Keep everything else. A sentence that only names something in a table ("Client denied suicidal
 *    ideation") is not a duplicate, and dropping it would lose clinical content without anyone knowing.
 *    When unsure, repeat the text.
 *
 * Used by:
 * - AttachmentDetailModal (Notes tab display)
 * - attachmentsContextBuilder (prompt sent to SLM)
 */

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const BULLET_PREFIXES = [
    '- ', '* ', '\u2022 ', '\u00b7 ', '\u25e6 ',
    '\u25aa ', '\u2023 ', '\u2013 ', '\u2014 ',
];

const NUMBERED_BULLET_RE = /^(?:\d+|[A-Za-z])[.)]\s+/;
const PAREN_NUMBERED_BULLET_RE = /^\(\d+\)\s+/;

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Normalize a string for fuzzy comparison (collapse whitespace, lowercase, strip punctuation). */
export function normalizeForComparison(value: string): string {
    if (!value || typeof value !== 'string') return '';
    return value
        .replace(/[|]/g, ' ')         // pipes (common in table rendering)
        .replace(/[^\w\s.]/g, '')     // keep alphanumerics, whitespace and dots (for decimals)
        .replace(/\s+/g, ' ')
        .toLowerCase()
        .trim();
}

/** Check if a line looks like a bullet point or numbered list item. */
function isBulletLine(line: string): boolean {
    const trimmed = line.trim();
    if (!trimmed) return false;
    if (BULLET_PREFIXES.some(p => trimmed.startsWith(p))) return true;
    if (PAREN_NUMBERED_BULLET_RE.test(trimmed)) return true;
    return NUMBERED_BULLET_RE.test(trimmed);
}

/** Check if a line looks like a heading (markdown or ALL-CAPS short line). */
function isHeadingLine(line: string): boolean {
    const trimmed = line.trim();
    if (!trimmed) return false;
    // Markdown headings
    if (/^#{1,6}\s+/.test(trimmed)) return true;
    // ALL-CAPS short lines (common as table titles in PDFs)
    if (trimmed.length <= 80 && trimmed === trimmed.toUpperCase() && /[A-Z]/.test(trimmed)) return true;
    return false;
}

// ---------------------------------------------------------------------------
// Core: Extract table text fingerprints
// ---------------------------------------------------------------------------

/**
 * Add a candidate string to the fingerprint set. Ignores very short strings
 * and pure numbers (which would cause too many false positives).
 */
function addFingerprint(value: unknown, bucket: Set<string>): void {
    if (typeof value !== 'string') return;
    const normalized = normalizeForComparison(value);
    if (normalized.length < 4) return;
    // Skip pure numbers (they match too broadly)
    if (/^\d+\.?\d*$/.test(normalized)) return;
    bucket.add(normalized);
}

/** Add each cell, and the whole row as it reads across the page. */
function addRowFingerprints(row: unknown, bucket: Set<string>): void {
    const cells = Array.isArray(row) ? row
        : row && typeof row === 'object' ? Object.values(row as Record<string, unknown>)
            : [row];
    for (const cell of cells) addFingerprint(cell, bucket);
    addFingerprint(cells.map(cell => String(cell ?? '').trim()).filter(Boolean).join(' '), bucket);
}

function addHeaderFingerprints(headers: any, bucket: Set<string>): void {
    if (!headers) return;
    for (const list of [headers, headers.column, headers.row]) {
        if (Array.isArray(list)) addRowFingerprints(list, bucket);
    }
}

/**
 * Extract all text fingerprints from measures data (for the current page).
 * Handles the various shapes that measures data can take.
 */
export function extractFingerprintsFromMeasures(measures: any[], currentPage?: number): Set<string> {
    const bucket = new Set<string>();
    if (!Array.isArray(measures)) return bucket;

    for (const measure of measures) {
        if (!measure) continue;

        // Page filtering (if provided)
        if (currentPage !== undefined) {
            const pg = Number(
                measure.page ?? measure.pageNumber ?? measure.page_index ??
                measure.pageNum ?? measure.page_idx
            );
            if (!Number.isNaN(pg) && pg > 0 && pg !== currentPage) continue;
        }

        // Named fields
        const fields = [
            measure.instrument, measure.subscale, measure.scoreType,
            measure.unit, measure.genericBand, measure.notes,
            measure.text, measure.title, measure.description, measure.section,
        ];
        for (const field of fields) {
            if (Array.isArray(field)) {
                for (const item of field) addFingerprint(item, bucket);
            } else {
                addFingerprint(field, bucket);
            }
        }

        addHeaderFingerprints(measure.headers, bucket);
        addFingerprint(measure.data_name, bucket);

        // Row data
        const rowLike = Array.isArray(measure.rows) ? measure.rows
            : Array.isArray(measure.data) ? measure.data : [];
        for (const row of rowLike) {
            addRowFingerprints(row, bucket);
        }
    }
    return bucket;
}

/**
 * Extract all text fingerprints from tables data (for the current page).
 */
export function extractFingerprintsFromTables(tables: any[], currentPage?: number): Set<string> {
    const bucket = new Set<string>();
    if (!Array.isArray(tables)) return bucket;

    for (const table of tables) {
        if (!table) continue;

        // Page filtering
        if (currentPage !== undefined) {
            const pg = Number(
                table.page ?? table.pageNumber ?? table.page_index ??
                table.pageNum ?? table.page_idx
            );
            if (!Number.isNaN(pg) && pg > 0 && pg !== currentPage) continue;
        }

        // Headers
        addHeaderFingerprints(table.headers, bucket);

        // Row data
        const rowLike = Array.isArray(table.rows) ? table.rows
            : Array.isArray(table.data) ? table.data : [];
        for (const row of rowLike) {
            addRowFingerprints(row, bucket);
        }

        // Caption / title
        if (typeof table.caption === 'string') addFingerprint(table.caption, bucket);
        if (typeof table.title === 'string') addFingerprint(table.title, bucket);
        if (typeof table.table_name === 'string') addFingerprint(table.table_name, bucket);
    }
    return bucket;
}

// ---------------------------------------------------------------------------
// Core: Filter duplicate text
// ---------------------------------------------------------------------------

/** True when the whole line is part of one table cell, row or header. */
function lineMatchesTableData(normalizedLine: string, fingerprints: Set<string>): boolean {
    if (!/[a-z]/.test(normalizedLine)) return false;
    if (fingerprints.has(normalizedLine)) return true;
    if (normalizedLine.length < 6) return false;
    for (const fp of fingerprints) {
        if (` ${fp} `.includes(` ${normalizedLine} `)) return true;
    }
    return false;
}

/** A line of prose that carries on to the next line: "Client denied any" / "suicidal ideation". */
function isUnfinishedProse(line: string): boolean {
    return line.split(/\s+/).length >= 3 && !/[.:;!?]$/.test(line) && !/\d/.test(line)
        && !isHeadingLine(line) && /[a-z]/.test(line);
}

/**
 * Remove lines from `pageText` that overlap with extracted table/measures data.
 *
 * This is the main entry point used by both:
 * - AttachmentDetailModal (Notes tab UI)
 * - attachmentsContextBuilder (prompt → SLM)
 *
 * @param pageText     Raw text from a single page
 * @param fingerprints Combined Set of normalized strings from tables + measures
 * @returns            Filtered text with table-duplicate lines removed
 */
export function filterTableDuplicatesFromText(
    pageText: string,
    fingerprints: Set<string>,
): string {
    if (!pageText || !pageText.trim()) return pageText;
    if (fingerprints.size === 0) return pageText;

    const lines = pageText.split('\n');
    const filtered: string[] = [];
    let previousIsUnfinished = false;

    for (const line of lines) {
        const trimmed = line.trim();

        // Always keep empty lines (preserve paragraph breaks)
        if (!trimmed) {
            filtered.push(line);
            continue;
        }

        // Always keep bullet points (narrative content, even if they reference scores)
        if (isBulletLine(trimmed)) {
            filtered.push(line);
            continue;
        }

        // Always keep headings
        if (isHeadingLine(trimmed)) {
            filtered.push(line);
            continue;
        }

        const isDuplicate = lineMatchesTableData(normalizeForComparison(trimmed), fingerprints);
        // The end of a wrapped sentence can look exactly like a table cell. Keep it.
        if (isDuplicate && !(previousIsUnfinished && !/\d/.test(trimmed))) {
            previousIsUnfinished = false;
            continue;
        }

        // Keep everything else (narrative text)
        previousIsUnfinished = !isDuplicate && isUnfinishedProse(trimmed);
        filtered.push(line);
    }

    // Clean up: collapse excessive blank lines
    return collapseBlankLines(filtered.join('\n'));
}

// ---------------------------------------------------------------------------
// Convenience: Build fingerprints from both measures + tables at once
// ---------------------------------------------------------------------------

/**
 * Build a combined fingerprint set from measures and tables for a given page.
 * Convenience function for callers that have both data sources.
 */
export function buildPageFingerprints(
    measures: any[],
    tables: any[],
    currentPage?: number,
): Set<string> {
    const fromMeasures = extractFingerprintsFromMeasures(measures, currentPage);
    const fromTables = extractFingerprintsFromTables(tables, currentPage);
    // Merge
    for (const fp of fromTables) fromMeasures.add(fp);
    return fromMeasures;
}

/**
 * Build fingerprints from ALL pages (for use in the prompt builder
 * where we filter the full document at once, not per-page).
 */
export function buildAllPagesFingerprints(
    measures: any[],
    tables: any[],
): Set<string> {
    return buildPageFingerprints(measures, tables, undefined);
}

// ---------------------------------------------------------------------------
// Utility
// ---------------------------------------------------------------------------

/** Collapse runs of 3+ blank lines down to 2. */
function collapseBlankLines(text: string): string {
    return text.replace(/\n{3,}/g, '\n\n');
}
