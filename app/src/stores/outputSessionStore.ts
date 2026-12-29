import { generationThinkingStore } from './generationThinkingStore';
import { makeAutoObservable } from 'mobx';
import type { OutputVersion } from '../components/OutputDrawer';

interface NoteOutputSessionState {
  versions: OutputVersion[];
  activeVersionId: string | null;
  viewedVersionId: string | null;
  expandedType: string | null;
}

class OutputSessionStore {
  byNoteId: Record<string, NoteOutputSessionState> = {};

  constructor() {
    makeAutoObservable(this);
  }

  ensureNote(noteId: string): NoteOutputSessionState {
    if (!this.byNoteId[noteId]) {
      this.byNoteId[noteId] = {
        versions: [],
        activeVersionId: null,
        viewedVersionId: null,
        expandedType: null,
      };
    }
    return this.byNoteId[noteId];
  }

  getNoteState(noteId: string | null | undefined): NoteOutputSessionState | null {
    if (!noteId) return null;
    return this.byNoteId[noteId] || null;
  }

  hasNoteState(noteId: string | null | undefined): boolean {
    if (!noteId) return false;
    return Boolean(this.byNoteId[noteId]);
  }

  setVersions(noteId: string, versions: OutputVersion[]) {
    const state = this.ensureNote(noteId);
    state.versions = versions;
    generationThinkingStore.retainVersions(noteId, versions.map((version) => version.id));
    if (state.activeVersionId && !versions.some((v) => v.id === state.activeVersionId)) {
      state.activeVersionId = versions[0]?.id || null;
    }
    if (state.viewedVersionId && !versions.some((v) => v.id === state.viewedVersionId)) {
      state.viewedVersionId = null;
    }
    if (state.expandedType && !versions.some((v) => v.type === state.expandedType)) {
      state.expandedType = null;
    }
  }

  setActiveVersionId(noteId: string, activeVersionId: string | null) {
    const state = this.ensureNote(noteId);
    state.activeVersionId = activeVersionId;
  }

  setViewedVersionId(noteId: string, viewedVersionId: string | null) {
    const state = this.ensureNote(noteId);
    state.viewedVersionId = viewedVersionId;
  }

  setExpandedType(noteId: string, expandedType: string | null) {
    const state = this.ensureNote(noteId);
    state.expandedType = expandedType;
  }

  updateVersions(noteId: string, updater: (prev: OutputVersion[]) => OutputVersion[]) {
    const state = this.ensureNote(noteId);
    this.setVersions(noteId, updater(state.versions));
  }

  clearNote(noteId: string) {
    generationThinkingStore.clearNote(noteId);
    delete this.byNoteId[noteId];
  }

  pruneToNoteIds(noteIds: string[]) {
    const keep = new Set(noteIds);
    Object.keys(this.byNoteId).forEach((noteId) => {
      if (!keep.has(noteId)) {
        generationThinkingStore.clearNote(noteId);
        delete this.byNoteId[noteId];
      }
    });
  }
}

export const outputSessionStore = new OutputSessionStore();
export const useOutputSessionStore = () => outputSessionStore;
