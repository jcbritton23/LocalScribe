import { useEffect, useMemo, useRef, useState } from 'react';
import { generationQueueStore } from '../stores/generationQueueStore';
import { useNotesStore } from '../stores/notesStore';
import { useTemplateStore } from '../stores/templateStore';
import { approxTokens } from '../prompting/tokenizer';
import { estimateOutputTokens, estimatePipelineTokens, estimateRemainingSeconds } from '../utils/jobProgress';

export interface JobProgressStatus {
  progress: number;
  displayRemainingSec: number | null;
  headingProgress: number;
  hasStreamedTokens: boolean;
  runId: string | null;
}

export function useJobProgress(targetNoteId?: string): JobProgressStatus {
  const notesStore = useNotesStore();
  const templateStore = useTemplateStore();
  const [tick, setTick] = useState(0);
  const noteId = targetNoteId ?? generationQueueStore.activeJob?.noteId ?? null;
  const runIds = noteId ? generationQueueStore.getRunIdsForNote(noteId) : { draftRunId: null, activeRunId: null };
  const runId = runIds.activeRunId;

  useEffect(() => {
    if (!runId) return;
    const id = window.setInterval(() => setTick(prev => prev + 1), 1000);
    return () => window.clearInterval(id);
  }, [runId]);

  const note = noteId ? notesStore.notes.find(n => n.id === noteId) : null;
  const template = note ? templateStore.getTemplateByKey(note.templateKey) : undefined;
  const inputText = note ? notesStore.getTemplateInputs(note.id)['_unified'] || '' : '';
  const estimatedTokens = note ? estimatePipelineTokens(note, template, inputText) : 0;

  const draftStats = runIds.draftRunId ? generationQueueStore.getStreamStats(runIds.draftRunId) : null;
  const activeStats = runId ? generationQueueStore.getStreamStats(runId) : null;

  const streamedTokensTotal = draftStats?.tokens || 0;

  const hasStreamedTokens = streamedTokensTotal > 0;
  const headingProgress = runIds.draftRunId ? generationQueueStore.getHeadingProgress(runIds.draftRunId) : 0;
  const tokenProgress = hasStreamedTokens && estimatedTokens > 0
    ? Math.min(1, streamedTokensTotal / Math.max(1, estimatedTokens))
    : 0;
  const draftEstimatedTokens = note ? estimateOutputTokens(note, template, inputText) : 0;
  const draftTokenProgress = draftEstimatedTokens > 0
    ? Math.min(1, (draftStats?.tokens || 0) / Math.max(1, draftEstimatedTokens))
    : 0;
  const queueJob = noteId
    ? (
      generationQueueStore.activeJob?.noteId === noteId
        ? generationQueueStore.activeJob
        : generationQueueStore.pendingJobs.find(job => job.noteId === noteId)
          || generationQueueStore.blockedJobs.find(job => job.noteId === noteId)
          || null
    )
    : null;
  const phaseElapsedSec = queueJob?.startedAt
    ? Math.max(0, (Date.now() - queueJob.startedAt) / 1000)
    : 0;
  const preTokenWarmupBoost = Math.min(0.02, phaseElapsedSec * 0.0015);

  const rollingAvgTokensPerSec = useMemo(() => {
    const doneNotes = notesStore.notes
      .filter(note => note.jobPhase === 'done' && note.jobCompletedAt)
      .sort((a, b) => (a.jobCompletedAt || 0) - (b.jobCompletedAt || 0))
      .slice(-6);

    if (doneNotes.length === 0) return 0;
    const rates = doneNotes.map(note => {
      const durationMs = Math.max(1000, (note.jobCompletedAt || 0) - (note.jobStartedAt || note.jobCompletedAt || 0));
      const tokens = approxTokens(note.draft || '');
      return tokens > 0 ? tokens / (durationMs / 1000) : 0;
    }).filter(v => v > 0);
    if (rates.length === 0) return 0;
    return rates.reduce((acc, val) => acc + val, 0) / rates.length;
  }, [notesStore.notes]);

  const baseRemainingSec = hasStreamedTokens
    ? estimateRemainingSeconds(estimatedTokens, activeStats, rollingAvgTokensPerSec, generationQueueStore.averageDurationMs, Date.now())
    : null;
  const headingAdjustedRemainingSec = baseRemainingSec != null
    ? baseRemainingSec * (0.75 + (1 - Math.min(headingProgress, 1)) * 0.25)
    : null;

  const [displayRemainingSec, setDisplayRemainingSec] = useState<number | null>(headingAdjustedRemainingSec);
  const displayRef = useRef<number | null>(headingAdjustedRemainingSec);

  useEffect(() => {
    if (!note || headingAdjustedRemainingSec == null) {
      displayRef.current = null;
      setDisplayRemainingSec(null);
      return;
    }

    const prev = displayRef.current ?? headingAdjustedRemainingSec;
    const maxDrop = 2.0;
    const target = Math.min(prev, headingAdjustedRemainingSec);
    const next = Math.max(0, Math.max(target, prev - maxDrop));
    displayRef.current = next;
    setDisplayRemainingSec(next);
  }, [headingAdjustedRemainingSec, note?.id, tick, runId]);

  const progress = useMemo(() => {
    if (!note) return 0;
    if (note.jobPhase === 'done') return 1;
    if (note.jobPhase === 'error') return 0;
    if (note.jobPhase === 'queued') return 0.03;
    if (note.jobPhase === 'retrieving') {
      if (!hasStreamedTokens) {
        return Math.min(0.11, 0.08 + preTokenWarmupBoost * 0.5);
      }
      return 0.08;
    }
    if (note.jobPhase === 'assembling') {
      if (!hasStreamedTokens) {
        // Keep pre-token warmup moving so long prompt assembly doesn't appear stuck.
        return Math.min(0.18, 0.16 + preTokenWarmupBoost);
      }
      return 0.16;
    }
    if (note.jobPhase === 'validating') return 0.95;
    if (note.jobPhase === 'writing') {
      if (!hasStreamedTokens) {
        return Math.min(0.18, 0.16 + preTokenWarmupBoost);
      }
      const draftProgress = Math.min(1, Math.min(headingProgress, 0.95) * 0.4 + draftTokenProgress * 0.6);
      return Math.min(0.92, 0.18 + draftProgress * 0.74);
    }
    return Math.min(1, Math.min(headingProgress, 0.95) * 0.4 + Math.min(1, tokenProgress) * 0.6);
  }, [draftTokenProgress, hasStreamedTokens, headingProgress, note, preTokenWarmupBoost, tokenProgress]);

  return {
    progress,
    displayRemainingSec,
    headingProgress,
    hasStreamedTokens,
    runId,
  };
}
