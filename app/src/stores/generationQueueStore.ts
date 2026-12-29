import { makeAutoObservable } from 'mobx';
import { approxTokens } from '../prompting/tokenizer';
import { notesStore } from './notesStore';
import { templateStore } from './templateStore';
import { StreamStats } from '../utils/jobProgress';

const STREAM_TEXT_LIMIT = 64 * 1024;

export type QueueJobStatus = 'pending' | 'active' | 'blocked' | 'done' | 'cancelled' | 'error';

export interface QueueJob {
  id: string;
  noteId: string;
  createdAt: number;
  startedAt?: number;
  completedAt?: number;
  status: QueueJobStatus;
  /** Run id for the initial drafting pass (used for streaming + metrics). */
  draftRunId: string;
  /** Active run id for the current pass. */
  runId: string;
}

/**
 * Client-side generation queue.
 * Single active job across all notes; pending jobs run FIFO unless bumped.
 */
class GenerationQueueStore {
  jobs: QueueJob[] = [];
  activeJobId: string | null = null;
  private streamStatsByRunId: Record<string, StreamStats> = {};
  private queueAdvanceInFlight: Promise<QueueJob | null> | null = null;

  // Simple moving average for estimates (ms)
  private avgDurationMs = 45000;

  constructor() {
    makeAutoObservable(this);
  }

  private newId(prefix: string) {
    return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  }

  createRunId(): string {
    return this.newId('run');
  }

  enqueue(noteId: string): QueueJob {
    // Guard against stale active job pointers blocking the queue.
    const active = this.activeJob;
    if (this.activeJobId && (!active || active.status !== 'active')) {
      this.activeJobId = null;
    }

    const id = this.newId('job');
    const draftRunId = this.newId('run');
    const job: QueueJob = {
      id,
      noteId,
      createdAt: Date.now(),
      status: this.activeJobId ? 'pending' : 'active',
      ...(this.activeJobId ? {} : { startedAt: Date.now() }),
      draftRunId,
      runId: draftRunId
    };

    this.jobs.push(job);

    if (!this.activeJobId) {
      this.activeJobId = job.id;
    }

    return job;
  }

  startNext(): QueueJob | null {
    if (this.activeJobId) return this.activeJob ?? null;
    const next = this.pendingJobs[0];
    if (!next) return null;
    next.status = 'active';
    next.startedAt = Date.now();
    this.activeJobId = next.id;
    return next;
  }

  private async startNextWhenRuntimeReady(): Promise<QueueJob | null> {
    if (this.activeJobId) return this.activeJob ?? null;
    if (this.queueAdvanceInFlight) return this.queueAdvanceInFlight;

    this.queueAdvanceInFlight = (async () => {
      try {
        const { modelSettingsStore } = await import('./modelSettingsStore');
        if (modelSettingsStore.hasPendingRuntimeReload) {
          await modelSettingsStore.flushPendingRuntimeReloadIfNeeded();
        }
      } catch (error) {
        console.warn('[GenerationQueueStore] Pending runtime reload gate failed:', error);
      }
      return this.startNext();
    })();

    try {
      return await this.queueAdvanceInFlight;
    } finally {
      this.queueAdvanceInFlight = null;
    }
  }

  complete(jobId: string, status: Extract<QueueJobStatus, 'done' | 'cancelled' | 'error'> = 'done') {
    const job = this.jobs.find(j => j.id === jobId);
    if (!job) return;

    job.status = status;
    job.completedAt = Date.now();

    if (job.startedAt && job.completedAt && job.status === 'done') {
      const duration = Math.max(1000, job.completedAt - job.startedAt);
      // Weighted moving average keeps estimates stable but responsive.
      this.avgDurationMs = Math.round(this.avgDurationMs * 0.8 + duration * 0.2);
    }

    if (this.activeJobId === jobId) {
      this.activeJobId = null;
      void this.startNextWhenRuntimeReady();
    }

    const ids = [job.runId, job.draftRunId].filter(Boolean) as string[];
    for (const id of ids) {
      delete this.streamStatsByRunId[id];
    }
  }

  cancelActive(noteId?: string) {
    const job = this.activeJob;
    if (!job) return;
    if (noteId && job.noteId !== noteId) return;
    this.complete(job.id, 'cancelled');
  }

  /** Clear all jobs and stream state. Used on app exit for memory cleanup. */
  clearAllForExit(): void {
    for (const job of this.jobs) {
      if (job.status === 'active') {
        this.complete(job.id, 'cancelled');
      } else {
        job.status = 'cancelled';
        job.completedAt = Date.now();
      }
    }
    this.jobs = [];
    this.activeJobId = null;
    this.streamStatsByRunId = {};
  }

  cancelPending(noteId: string) {
    const pending = this.pendingJobs.filter(j => j.noteId === noteId);
    for (const job of pending) {
      job.status = 'cancelled';
      job.completedAt = Date.now();
    }
  }

  blockOnAttachments(noteId: string) {
    const active = this.activeJob;
    if (active?.noteId === noteId) {
      active.status = 'blocked';
      active.startedAt = undefined;
      this.activeJobId = null;
      void this.startNextWhenRuntimeReady();
      return;
    }

    const pending = this.pendingJobs.find(j => j.noteId === noteId);
    if (pending) {
      pending.status = 'blocked';
      pending.startedAt = undefined;
    }
  }

  unblockFromAttachments(noteId: string) {
    const blocked = this.blockedJobs.filter(j => j.noteId === noteId);
    if (blocked.length === 0) return;
    for (const job of blocked) {
      job.status = 'pending';
    }
    void this.startNextWhenRuntimeReady();
  }

  bumpPending(noteId: string) {
    const pending = this.pendingJobs.filter(j => j.noteId === noteId);
    if (pending.length === 0) return;
    const target = pending[0];
    const pendingCreatedAts = this.pendingJobs.map(j => j.createdAt);
    const earliestCreatedAt = pendingCreatedAts.length > 0 ? Math.min(...pendingCreatedAts) : Date.now();
    // Pending queue order is derived from createdAt; move target to front by
    // assigning it an earlier timestamp than the current earliest pending job.
    target.createdAt = earliestCreatedAt - 1;
  }

  get activeJob(): QueueJob | null {
    return this.jobs.find(j => j.id === this.activeJobId) || null;
  }

  get pendingJobs(): QueueJob[] {
    return this.jobs.filter(j => j.status === 'pending').sort((a, b) => a.createdAt - b.createdAt);
  }

  get blockedJobs(): QueueJob[] {
    return this.jobs.filter(j => j.status === 'blocked').sort((a, b) => a.createdAt - b.createdAt);
  }

  private getQueuedJobForNote(noteId: string): QueueJob | null {
    if (this.activeJob?.noteId === noteId) return this.activeJob;
    return this.jobs.find(j => (
      j.noteId === noteId &&
      (j.status === 'pending' || j.status === 'blocked')
    )) || null;
  }

  getQueuePosition(noteId: string): number | null {
    if (this.activeJob?.noteId === noteId) return 0;
    const pendingIndex = this.pendingJobs.findIndex(j => j.noteId === noteId);
    if (pendingIndex === -1) return null;
    // +1 accounts for the active job ahead of the queue.
    return pendingIndex + 1;
  }

  getRunIdForNote(noteId: string): string | null {
    const job = this.getQueuedJobForNote(noteId);
    return job?.runId || null;
  }

  getRunIdsForNote(noteId: string): { draftRunId: string | null; activeRunId: string | null } {
    const job = this.getQueuedJobForNote(noteId);
    return {
      draftRunId: job?.draftRunId || null,
      activeRunId: job?.runId || null,
    };
  }

  recordStreamToken(runId: string | null | undefined, token?: string) {
    if (!runId || !token) return;
    const now = Date.now();
    const delta = Math.max(1, approxTokens(token));
    const stats = this.ensureStreamStats(runId);
    if (!stats.firstTokenAt) {
      stats.firstTokenAt = now;
    }
    stats.tokens += delta;
    stats.lastAt = now;
    stats.buffer = (stats.buffer + token).slice(-8192);
    this.scanHeadings(stats);
    stats.fullText = (stats.fullText + token).slice(-STREAM_TEXT_LIMIT);
  }

  recordReasoningToken(runId: string | null | undefined, token?: string) {
    if (!runId || !token) return;
    const stats = this.ensureStreamStats(runId);
    stats.reasoningTokens = (stats.reasoningTokens || 0) + Math.max(1, approxTokens(token));
    stats.lastAt = Date.now();
  }

  markStreamDone(runId: string | null | undefined) {
    if (!runId) return;
    const existing = this.streamStatsByRunId[runId];
    if (existing) {
      existing.lastAt = Date.now();
    }
  }

  getStreamText(runId: string | null | undefined) {
    if (!runId) return '';
    return this.streamStatsByRunId[runId]?.fullText || '';
  }

  getStreamStats(runId: string | null | undefined) {
    if (!runId) return null;
    return this.streamStatsByRunId[runId] || null;
  }

  getHeadingProgress(runId: string | null | undefined): number {
    const stats = this.getStreamStats(runId);
    if (!stats || stats.patterns.length === 0) return 0;
    return stats.seenSections.size / stats.patterns.length;
  }

  private getJobByRunId(runId: string): QueueJob | null {
    return this.jobs.find(j => j.runId === runId) || null;
  }

  private buildHeadingPatterns(job: QueueJob | null): StreamStats['patterns'] {
    if (!job) return [];
    const note = notesStore.notes.find(n => n.id === job.noteId);
    const template = note ? templateStore.getTemplateByKey(note.templateKey) : undefined;
    const sections = template?.sections || [];
    const seen = new Map<string, string>();
    for (const section of sections) {
      const label = String(section.title || section.name || section.key || '').trim();
      if (!label) continue;
      const key = label.toLowerCase();
      if (seen.has(key)) continue;
      seen.set(key, label);
    }
    return Array.from(seen.values()).map(label => {
      const escaped = label
        .replace(/[-/\\^$*+?.()|[\]{}]/g, '\\$&')
        .replace(/\s+/g, '\\s+');
      return { label, regex: new RegExp(`\\b${escaped}\\b`, 'i') };
    });
  }

  private ensureStreamStats(runId: string): StreamStats {
    let stats = this.streamStatsByRunId[runId];
    if (!stats) {
      const job = this.getJobByRunId(runId);
      stats = {
        tokens: 0,
        startedAt: Date.now(),
        firstTokenAt: undefined,
        lastAt: Date.now(),
        buffer: '',
        fullText: '',
        patterns: this.buildHeadingPatterns(job),
        seenSections: new Set()
      };
      this.streamStatsByRunId[runId] = stats;
    }
    // MobX wraps assigned objects; return the stored observable so the very first
    // token/activity update is applied to the object read by the UI and watchdog.
    return this.streamStatsByRunId[runId];
  }

  private scanHeadings(stats: StreamStats) {
    if (!stats.patterns.length) return;
    for (const { label, regex } of stats.patterns) {
      if (stats.seenSections.has(label)) continue;
      if (regex.test(stats.buffer)) {
        stats.seenSections.add(label);
      }
    }
  }

  get estimatedMsUntilStart(): number {
    if (!this.activeJobId) return 0;
    return this.pendingJobs.length * this.avgDurationMs;
  }

  estimateMsUntilStartFor(noteId: string): number | null {
    const pos = this.getQueuePosition(noteId);
    if (pos == null) return null;
    if (pos === 0) return 0;
    return pos * this.avgDurationMs;
  }

  estimateMsToCompletionFor(noteId: string): number | null {
    const pos = this.getQueuePosition(noteId);
    if (pos == null) return null;
    // Start delay + one average run.
    return pos * this.avgDurationMs + this.avgDurationMs;
  }

  get averageDurationMs(): number {
    return this.avgDurationMs;
  }
}

export const generationQueueStore = new GenerationQueueStore();
export const useGenerationQueueStore = () => generationQueueStore;
