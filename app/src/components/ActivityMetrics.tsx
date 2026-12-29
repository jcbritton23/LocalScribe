import React, { useEffect, useMemo, useRef, useState } from 'react';
import { observer } from 'mobx-react-lite';
import { useNotesStore } from '../stores/notesStore';
import { useTemplateStore } from '../stores/templateStore';
import { generationQueueStore } from '../stores/generationQueueStore';
import { approxTokens } from '../prompting/tokenizer';
import { useJobProgress } from '../hooks/useJobProgress';
import { JobProgressRow } from './JobProgressRow';
import { estimatePipelineTokens, estimateRemainingSeconds } from '../utils/jobProgress';
import { modelSettingsStore, getModelTier } from '../stores/modelSettingsStore';

interface ActivityMetricsProps {
  className?: string;
}

export const ActivityMetrics: React.FC<ActivityMetricsProps> = observer(({ className = '' }) => {
  const notesStore = useNotesStore();
  const templateStore = useTemplateStore();
  const [throughputHistory, setThroughputHistory] = useState<number[]>([]);
  const lastDoneJobRef = useRef<{ id: string; completedAt: number } | null>(null);
  const jobProgress = useJobProgress();
  const [tick, setTick] = useState(0);

  const calculateRollingAverage = (values: number[]): number => {
    if (values.length === 0) return 0;
    const sum = values.reduce((acc, val) => acc + val, 0);
    return sum / values.length;
  };

  const jobsInQueue = (generationQueueStore.activeJob ? 1 : 0) + generationQueueStore.pendingJobs.length + generationQueueStore.blockedJobs.length;
  const hasQueueJobs = jobsInQueue > 0;

  const rollingAvgTokensPerSec = calculateRollingAverage(throughputHistory);

  const modelRuntimeStatus = useMemo(() => {
    const hasActiveGeneration = Boolean(generationQueueStore.activeJob);
    if (modelSettingsStore.status === 'loading') {
      return { dot: 'loading', label: 'Loading AI model...' };
    }
    if (modelSettingsStore.status === 'error') {
      if (hasActiveGeneration) {
        return { dot: 'active', label: 'Model active (generating)' };
      }
      return { dot: 'idle', label: 'Model load error' };
    }
    const current = modelSettingsStore.currentModel;
    if (!current) {
      if (hasActiveGeneration) {
        return { dot: 'active', label: 'Model active (generating)' };
      }
      return { dot: 'idle', label: 'No model loaded' };
    }
    if (modelSettingsStore.isCustomModelActive) return { dot: 'active', label: `Active: ${modelSettingsStore.activeModelLabel}` };
    if (/iq3_xxs/i.test(`${current.name} ${current.path}`)) return { dot: 'active', label: 'Active: Qwen 3.5 4B (IQ3_XXS)' };
    const tier = getModelTier(current.name) || getModelTier(current.path);
    if (tier?.tier === 'pro') return { dot: 'active', label: 'Active: Pro (Qwen 3.5 2B)' };
    if (tier?.tier === 'studio') return { dot: 'active', label: 'Active: Studio (Qwen 3.5 4B)' };
    return { dot: 'active', label: 'Active: Custom model' };
  }, [modelSettingsStore.status, modelSettingsStore.currentModel?.name, modelSettingsStore.currentModel?.path, modelSettingsStore.activeModelLabel, generationQueueStore.activeJobId]);

  const currentActiveJob = generationQueueStore.activeJob
    ? notesStore.notes.find(n => n.id === generationQueueStore.activeJob?.noteId)
    : undefined;

  const pendingNotes = generationQueueStore.pendingJobs
    .map(j => notesStore.notes.find(n => n.id === j.noteId))
    .filter((n): n is NonNullable<typeof n> => Boolean(n));
  const blockedNotes = generationQueueStore.blockedJobs
    .map(j => notesStore.notes.find(n => n.id === j.noteId))
    .filter((n): n is NonNullable<typeof n> => Boolean(n));

  const activeNote = generationQueueStore.activeJob
    ? notesStore.notes.find(n => n.id === generationQueueStore.activeJob?.noteId)
    : undefined;

  const showQueueEtas = jobsInQueue >= 2;
  useEffect(() => {
    const doneNotes = notesStore.notes
      .filter(note => note.jobPhase === 'done' && note.jobCompletedAt)
      .sort((a, b) => (a.jobCompletedAt || 0) - (b.jobCompletedAt || 0));

    const latestDone = doneNotes[doneNotes.length - 1];
    if (!latestDone?.jobCompletedAt) return;

    const last = lastDoneJobRef.current;
    if (last?.id === latestDone.id && last.completedAt === latestDone.jobCompletedAt) return;

    const durationMs = Math.max(
      1000,
      (latestDone.jobCompletedAt || 0) - (latestDone.jobStartedAt || latestDone.jobCompletedAt || 0)
    );
    const tokens = approxTokens(latestDone.draft || '');
    const tokensPerSec = tokens > 0 ? tokens / (durationMs / 1000) : 0;

    setThroughputHistory(prev => [...prev, tokensPerSec].slice(-10));
    lastDoneJobRef.current = { id: latestDone.id, completedAt: latestDone.jobCompletedAt };
  }, [notesStore.notes]);

  useEffect(() => {
    if (!hasQueueJobs) return;
    const id = window.setInterval(() => setTick(prev => prev + 1), 1000);
    return () => window.clearInterval(id);
  }, [hasQueueJobs]);

  const pendingQueueEstimates = useMemo(() => {
    if (!showQueueEtas) return [];
    const activeRemainingSec = activeNote
      ? (jobProgress.displayRemainingSec ?? generationQueueStore.averageDurationMs / 1000)
      : 0;
    let cumulativeAhead = Math.max(0, activeRemainingSec);
    const estimates = pendingNotes.map(note => {
      const template = templateStore.getTemplateByKey(note.templateKey);
      const templateInputs = notesStore.getTemplateInputs(note.id);
      const inputText = Object.values(templateInputs || {}).join('\\n');
      const estimatedTokens = estimatePipelineTokens(note, template, inputText);
      const estDurationSec = estimateRemainingSeconds(
        estimatedTokens,
        null,
        rollingAvgTokensPerSec,
        generationQueueStore.averageDurationMs,
        Date.now()
      ) ?? generationQueueStore.averageDurationMs / 1000;
      const startsInSec = cumulativeAhead;
      cumulativeAhead += estDurationSec;
      return { noteId: note.id, startsInSec };
    });
    return estimates;
  }, [activeNote, jobProgress.displayRemainingSec, pendingNotes, rollingAvgTokensPerSec, showQueueEtas, tick, templateStore, notesStore]);

  const getQueueEstimate = (noteId: string) => pendingQueueEstimates.find(e => e.noteId === noteId);

  const formatTime = (seconds: number): string => {
    if (seconds < 60) return `${Math.round(seconds)}s`;
    if (seconds < 3600) return `${Math.round(seconds / 60)}m`;
    return `${Math.round(seconds / 3600)}h`;
  };
  const formatPhaseLabel = (phase?: string, noteId?: string): string => {
    if (noteId) {
      const runId = generationQueueStore.getRunIdForNote(noteId);
      const stats = generationQueueStore.getStreamStats(runId);
      const hasStreamedTokens = Boolean(stats && stats.tokens > 0);
      if ((phase === 'queued' || phase === 'retrieving' || phase === 'assembling' || phase === 'writing') && !hasStreamedTokens) {
        if (modelSettingsStore.status === 'loading') {
          return 'Prepping model...';
        }
        return 'Prepping model/context...';
      }
    }
    if (!phase) return 'Idle';
    if (phase === 'writing') return 'Drafting';
    if (phase === 'validating') return 'Finalizing draft';
    if (phase === 'retrieving') return 'Retrieving';
    if (phase === 'assembling') return 'Assembling';
    if (phase === 'queued') return 'Queued';
    if (phase === 'done') return 'Done';
    if (phase === 'error') return 'Error';
    return phase;
  };

  return (
    <div className={`activity-metrics ${className}`}>
      <div className="metrics-content">
        <div className="metric-item">
          <div className="metric-label">Model Runtime</div>
          <div className="status-indicator">
            <span className={`status-dot ${modelRuntimeStatus.dot}`} />
            <span className="status-text">{modelRuntimeStatus.label}</span>
          </div>
        </div>

        <div className="metric-item">
          <div className="metric-label">Current Job Progress</div>
          {currentActiveJob ? (
            <>
              <JobProgressRow progress={jobProgress.progress} />
              <div className="metric-description">{currentActiveJob.title}{currentActiveJob.templateKey ? ` - ${currentActiveJob.templateKey}` : ''} - {formatPhaseLabel(currentActiveJob.jobPhase, currentActiveJob.id)}</div>
            </>
          ) : (
            <div className="metric-description">No active job</div>
          )}
        </div>

        <div className="metric-item">
          <div className="metric-label">Jobs In Queue</div>
          <div className="metric-value jobs-queue">{jobsInQueue}</div>
        </div>

        {activeNote && (
          <div className="metric-item">
            <div className="metric-label">Active Job</div>
            <div className="metric-description">{activeNote.title}{activeNote.templateKey ? ` - ${activeNote.templateKey}` : ''}</div>
          </div>
        )}

        {pendingNotes.length > 0 && (
          <div className="metric-item">
            <div className="metric-label">Pending Queue</div>
            <div className="metric-description">
              {pendingNotes.map((note, idx) => (
                <div key={note.id} className="pending-queue-row">
                  <span className="pending-queue-note">{idx + 1}. {note.title} - {note.templateKey}</span>
                  {showQueueEtas && (
                    <span className="text-muted">
                      Starts in ~{formatTime(getQueueEstimate(note.id)?.startsInSec ?? 0)}
                    </span>
                  )}
                  {idx >= 1 && (
                    <button
                      className="btn btn-secondary queue-jump-ahead-btn"
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        generationQueueStore.bumpPending(note.id);
                      }}
                      title="Move to front of pending queue"
                    >
                      Jump Ahead
                    </button>
                  )}
                </div>
              ))}
            </div>
          </div>
        )}

        {blockedNotes.length > 0 && (
          <div className="metric-item">
            <div className="metric-label">Waiting On Attachments</div>
            <div className="metric-description">
              {blockedNotes.map((note) => (
                <div key={note.id} className="pending-queue-row">
                  <span className="pending-queue-note">{note.title} - {note.templateKey}</span>
                  <span className="text-muted">Will auto-start when attachments finish</span>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
});
