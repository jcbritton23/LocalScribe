/**
 * Service to manage unsaved work warnings and data cleanup
 */

import { measuresStore } from '../stores/measuresStore';
import { notesStore } from '../stores/notesStore';

export interface UnsavedWorkInfo {
  hasUnsavedWork: boolean;
  workType: 'measures' | 'tables' | 'general';
  workCount: number;
  description: string;
  context?: 'note' | 'app'; // Whether closing a note or the entire app
}

class UnsavedWorkService {
  private warningCallback: ((info: UnsavedWorkInfo) => Promise<boolean>) | null = null;

  private noteHasSessionText(noteId: string): boolean {
    const note = notesStore.notes.find((n) => n.id === noteId);
    if (!note) return false;

    const hasDraft = typeof note.draft === 'string' && note.draft.trim().length > 0;
    const hasTemplateInput = Object.values(note.templateInputs || {}).some(
      (value) => typeof value === 'string' && value.trim().length > 0
    );

    return hasDraft || hasTemplateInput;
  }

  private getNotesWithSessionTextCount(): number {
    return notesStore.notes.filter((note) => this.noteHasSessionText(note.id)).length;
  }

  /**
   * Set the callback function to show warning modal
   */
  setWarningCallback(callback: (info: UnsavedWorkInfo) => Promise<boolean>) {
    this.warningCallback = callback;
  }

  /**
   * Check if there's any unsaved work (global)
   */
  checkUnsavedWork(): UnsavedWorkInfo {
    const hasMeasures = measuresStore.getHasUnsavedData();
    const measuresCount = measuresStore.getAllMeasures().length;
    const notesWithSessionText = this.getNotesWithSessionTextCount();
    
    if (hasMeasures && measuresCount > 0) {
      return {
        hasUnsavedWork: true,
        workType: 'measures',
        workCount: measuresCount,
        description: `${measuresCount} extracted measures with edits`,
        context: 'app'
      };
    }

    if (notesWithSessionText > 0) {
      return {
        hasUnsavedWork: true,
        workType: 'general',
        workCount: notesWithSessionText,
        description: notesWithSessionText === 1
          ? 'input or draft content in 1 note'
          : `input or draft content in ${notesWithSessionText} notes`,
        context: 'app'
      };
    }
    
    // Could add tables check here in the future
    // const hasTablesWork = tablesStore.getHasUnsavedData();
    
    return {
      hasUnsavedWork: false,
      workType: 'general',
      workCount: 0,
      description: '',
      context: 'app'
    };
  }

  /**
   * Check if there's any unsaved work for a specific note
   */
  checkUnsavedWorkForNote(noteId: string): UnsavedWorkInfo {
    const hasMeasures = measuresStore.getHasUnsavedDataForNote(noteId);
    const measuresCount = measuresStore.getMeasuresCountForNote(noteId);
    const hasSessionText = this.noteHasSessionText(noteId);
    
    if (hasMeasures && measuresCount > 0) {
      return {
        hasUnsavedWork: true,
        workType: 'measures',
        workCount: measuresCount,
        description: `${measuresCount} extracted measures with edits`,
        context: 'note'
      };
    }

    if (hasSessionText) {
      return {
        hasUnsavedWork: true,
        workType: 'general',
        workCount: 1,
        description: 'input or draft content',
        context: 'note'
      };
    }
    
    // Could add tables check here in the future
    // const hasTablesWork = tablesStore.getHasUnsavedDataForNote(noteId);
    
    return {
      hasUnsavedWork: false,
      workType: 'general',
      workCount: 0,
      description: '',
      context: 'note'
    };
  }

  /**
   * Show warning if there's unsaved work, return true if user wants to continue
   */
  async confirmClose(): Promise<boolean> {
    const workInfo = this.checkUnsavedWork();
    
    if (!workInfo.hasUnsavedWork) {
      return true; // No unsaved work, safe to close
    }
    
    if (this.warningCallback) {
      return await this.warningCallback(workInfo);
    }
    
    // Fallback to browser confirm if no custom modal
    return confirm(
      `You have unsaved ${workInfo.description}. ` +
      'This data will be permanently lost if you close now. Continue anyway?'
    );
  }

  /**
   * Handle app close - show warning and cleanup if confirmed
   */
  async handleAppClose(): Promise<boolean> {
    const shouldClose = await this.confirmClose();
    
    if (shouldClose) {
      this.cleanupAllData();
    }
    
    return shouldClose;
  }

  /**
   * Handle note close - show warning and cleanup if confirmed
   */
  async handleNoteClose(noteId: string): Promise<boolean> {
    const workInfo = this.checkUnsavedWorkForNote(noteId);
    
    if (!workInfo.hasUnsavedWork) {
      return true; // No unsaved work for this note, safe to close
    }
    
    if (this.warningCallback) {
      const shouldClose = await this.warningCallback(workInfo);
      if (shouldClose) {
        this.cleanupNoteData(noteId);
      }
      return shouldClose;
    }
    
    // Fallback to browser confirm if no custom modal
    const shouldClose = confirm(
      `You have unsaved ${workInfo.description} in this note. ` +
      'This data will be permanently lost if you close now. Continue anyway?'
    );
    
    if (shouldClose) {
      this.cleanupNoteData(noteId);
    }
    
    return shouldClose;
  }

  /**
   * Cleanup all ephemeral data
   */
  cleanupAllData() {
    measuresStore.clearAll();
    // Could add tables cleanup here
  }

  /**
   * Cleanup data for a specific note
   */
  cleanupNoteData(noteId: string) {
    measuresStore.clearForNote(noteId);
    // Could add tables cleanup here
  }

  /**
   * PHI Safety: Work is never "saved" - always ephemeral within session
   * Export/Use as Facts are convenience actions but don't change data lifecycle
   */
  // markWorkAsSaved() removed - nothing ever persists beyond session
}

export const unsavedWorkService = new UnsavedWorkService();
