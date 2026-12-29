import { makeAutoObservable } from 'mobx';

const TRACE_LIMIT = 64 * 1024;
const TRACE_COUNT_LIMIT = 32;
export interface GenerationThinkingTrace {
  noteId: string;
  versionId: string;
  runId: string;
  enabled: boolean;
  text: string;
  truncated: boolean;
}

// Session-only: never included in note versions, settings, exports, or logs.
export class GenerationThinkingStore {
  traces: GenerationThinkingTrace[] = [];
  constructor() { makeAutoObservable(this); }
  start(noteId: string, versionId: string, runId: string, enabled = true) {
    this.traces = this.traces.filter((trace) => trace.noteId !== noteId || trace.versionId !== versionId);
    this.traces.push({ noteId, versionId, runId, enabled, text: '', truncated: false });
    if (this.traces.length > TRACE_COUNT_LIMIT) this.traces.shift();
  }
  append(runId: string | undefined, token: string | undefined) {
    if (!runId || !token) return;
    const trace = this.traces.find((candidate) => candidate.runId === runId);
    if (!trace?.enabled) return;
    const remaining = TRACE_LIMIT - trace.text.length;
    trace.text += token.slice(0, Math.max(0, remaining));
    if (token.length > remaining) trace.truncated = true;
  }
  get(noteId: string, versionId: string) {
    return this.traces.find((trace) => trace.noteId === noteId && trace.versionId === versionId);
  }
  retainVersions(noteId: string, versionIds: string[]) {
    const keep = new Set(versionIds);
    this.traces = this.traces.filter((trace) => trace.noteId !== noteId || keep.has(trace.versionId));
  }
  clearNote(noteId: string) { this.traces = this.traces.filter((trace) => trace.noteId !== noteId); }
}
export const generationThinkingStore = new GenerationThinkingStore();
