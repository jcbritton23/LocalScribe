import React, { useEffect, useState } from 'react';
import { observer } from 'mobx-react-lite';
import { useNotesStore } from '../stores/notesStore';
import { useSessionStore } from '../stores/sessionStore';
import { modelSettingsStore } from '../stores/modelSettingsStore';
import { generationQueueStore } from '../stores/generationQueueStore';
import { JobPhase } from '../types';
import { getIconComponent } from '../utils/iconMapping';
import './EditorStatusStrip.css';

interface EditorStatusStripProps {
  className?: string;
}

export const EditorStatusStrip: React.FC<EditorStatusStripProps> = observer(({ className = '' }) => {
  const notesStore = useNotesStore();
  const sessionStore = useSessionStore();
  const [elapsedTime, setElapsedTime] = useState<number>(0);
  const [startTime, setStartTime] = useState<number | null>(null);

  // Get the active note
  const activeNote = notesStore.notes.find(note => note.id === sessionStore.activeNoteId);

  // Debug logging (disabled - too verbose)
  // console.log('[EditorStatusStrip] Render:', {
  //   activeNoteId: sessionStore.activeNoteId,
  //   activeNote: activeNote ? {
  //     id: activeNote.id,
  //     jobPhase: activeNote.jobPhase,
  //     hasGeneratedContent: activeNote.hasGeneratedContent,
  //     errorMessage: activeNote.errorMessage
  //   } : null
  // });

  // Helper function to get progress percentage for a job phase
  const getPhaseProgress = (phase: JobPhase, hasStreamedTokens: boolean, elapsedSeconds: number): number => {
    switch (phase) {
      case 'idle': return 0;
      case 'queued': return 0.1;
      case 'retrieving': return 0.2;
      case 'assembling': return 0.4;
      case 'writing': {
        if (!hasStreamedTokens) {
          // Represent long TTFT wait as visible progress instead of a frozen bar.
          return Math.min(0.68, 0.52 + (elapsedSeconds * 0.01));
        }
        return 0.72;
      }
      case 'validating': return 0.9;
      case 'done': return 1;
      default: return 0;
    }
  };

  // Helper function to format time in human-readable format
  const formatTime = (seconds: number): string => {
    if (seconds < 60) {
      return `${Math.round(seconds)}s`;
    } else if (seconds < 3600) {
      const minutes = Math.round(seconds / 60);
      return `${minutes}m`;
    } else {
      const hours = Math.round(seconds / 3600);
      return `${hours}h`;
    }
  };

  // Helper function to get phase display name
  const getPhaseDisplayName = (phase: JobPhase, hasStreamedTokens: boolean): string => {
    if ((phase === 'queued' || phase === 'retrieving' || phase === 'assembling' || phase === 'writing') && !hasStreamedTokens) {
      return 'Preparing draft...';
    }
    switch (phase) {
      case 'idle': return 'Ready';
      case 'queued': return 'Queued';
      case 'retrieving': return 'Retrieving';
      case 'assembling': return 'Assembling';
      case 'writing': return 'Drafting';
      case 'validating': return 'Finalizing draft';
      case 'done': return 'Ready';
      case 'error': return 'Error';
      default: return 'Unknown';
    }
  };

  // Helper function to get validation badge color
  const getValidationBadgeColor = (validation: any): 'green' | 'yellow' | 'red' => {
    if (!validation) return 'green';
    
    const failedChecks = validation.qualityChecks?.filter((check: any) => !check.pass) || [];
    const failureCount = failedChecks.length;
    
    if (failureCount === 0) return 'green';
    if (failureCount <= 2) return 'yellow';
    return 'red';
  };

  // Track elapsed time during generation
  useEffect(() => {
    if (!activeNote) return;

    const isGenerating = ['queued', 'retrieving', 'assembling', 'writing', 'validating'].includes(activeNote.jobPhase);
    const isDone = activeNote.jobPhase === 'done';
    
    if (isGenerating && !startTime) {
      // Start timing
      setStartTime(Date.now());
    } else if (!isGenerating && !isDone && startTime) {
      // Stop timing only if not done (preserve elapsed time when completed)
      setStartTime(null);
      setElapsedTime(0);
    }
  }, [activeNote?.jobPhase, startTime]);

  // Update elapsed time every second during generation
  useEffect(() => {
    if (!startTime) return;

    const interval = setInterval(() => {
      setElapsedTime((Date.now() - startTime) / 1000);
    }, 1000);

    return () => clearInterval(interval);
  }, [startTime]);

  // Reset elapsed time when note changes
  useEffect(() => {
    setElapsedTime(0);
    setStartTime(null);
  }, [activeNote?.id]);

  if (!activeNote) {
    return null;
  }

  const isGenerating = ['queued', 'retrieving', 'assembling', 'writing', 'validating'].includes(activeNote.jobPhase);
  const isDone = activeNote.jobPhase === 'done';
  const isError = activeNote.jobPhase === 'error';
  const hasGeneratedContent = activeNote.hasGeneratedContent;
  const activeRunId = generationQueueStore.getRunIdForNote(activeNote.id);
  const activeRunStats = generationQueueStore.getStreamStats(activeRunId);
  const hasStreamedTokens = Boolean(activeRunStats && activeRunStats.tokens > 0);
  const phaseDisplayName = getPhaseDisplayName(activeNote.jobPhase, hasStreamedTokens);
  const progress = getPhaseProgress(activeNote.jobPhase, hasStreamedTokens, elapsedTime);
  const isModelReady = modelSettingsStore.status === 'ready';
  const stabilityNotice = modelSettingsStore.stabilityNotice;
  const activeStabilityNotice = stabilityNotice && (!stabilityNotice.noteId || stabilityNotice.noteId === activeNote.id)
    ? stabilityNotice
    : null;

  // Show status strip if generating, done, error, if there's generated content, or if model is not ready
  const shouldShow = isGenerating || isDone || isError || hasGeneratedContent || activeNote.jobPhase !== 'idle' || !isModelReady || Boolean(activeStabilityNotice);
  
  // Debug logging (disabled - too verbose)
  // console.log('[EditorStatusStrip] Visibility check:', {
  //   isGenerating,
  //   isDone,
  //   isError,
  //   hasGeneratedContent,
  //   jobPhase: activeNote.jobPhase,
  //   shouldShow
  // });

  if (!shouldShow) {
    return null;
  }

  return (
    <div 
      className={`editor-status-strip ${className}`} 
      role="status" 
      aria-live="polite"
      aria-label={`Compose draft status: ${phaseDisplayName}`}
    >
      {activeStabilityNotice && (
        <div style={{
          marginBottom: '0.75rem',
          padding: '0.75rem 0.9rem',
          borderRadius: 'var(--radius-md)',
          border: '1px solid var(--color-warning)',
          background: 'var(--color-bg-secondary)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: '0.75rem',
          flexWrap: 'wrap',
        }}>
          <div style={{ flex: '1 1 280px', minWidth: 0 }}>
            <div style={{ fontWeight: 600, color: 'var(--color-text)', marginBottom: '2px' }}>
              {activeStabilityNotice.title}
            </div>
            <div style={{ fontSize: '12px', color: 'var(--color-text-muted)', lineHeight: 1.5 }}>
              {activeStabilityNotice.message}
            </div>
          </div>
          <button
            className="model-settings-link"
            onClick={() => window.dispatchEvent(new CustomEvent('open-settings-modal', { detail: { tab: 'hardware' } }))}
          >
            Open Hardware Settings
          </button>
        </div>
      )}
      <div className="status-strip-content">
        {/* Phase indicator */}
        <div className="status-phase">
          <div className="phase-indicator" aria-label={`Current phase: ${phaseDisplayName}`}>
            <span 
              className={`phase-dot phase-${activeNote.jobPhase}`}
              aria-hidden="true"
            ></span>
            <span className="phase-text">{phaseDisplayName}</span>
          </div>
        </div>

        {/* Model status indicator */}
        {!isModelReady && (
          <div className="model-status-indicator">
            <span className="model-status-text">
              ⚠️ No model loaded - <button className="model-settings-link" onClick={() => {
                // This will be handled by the parent component
                window.dispatchEvent(new CustomEvent('open-settings-modal'));
              }}>Load model in Settings</button>
            </span>
          </div>
        )}

        {/* Progress bar for active phases */}
        {isGenerating && (
          <div className="status-progress">
            <div 
              className="progress-bar"
              role="progressbar"
              aria-label={`Generation progress: ${Math.round(progress * 100)}% complete`}
              aria-valuenow={Math.round(progress * 100)}
              aria-valuemin={0}
              aria-valuemax={100}
            >
              <div 
                className="progress-fill" 
                style={{ width: `${progress * 100}%` }}
                aria-hidden="true"
              />
            </div>
          </div>
        )}

        {/* Time display */}
        <div className="status-time">
          {(isGenerating || isDone || isError) && elapsedTime > 0 && (
            <span 
              className="time-elapsed"
              aria-label={`Time elapsed: ${formatTime(elapsedTime)}`}
            >
              {formatTime(elapsedTime)} elapsed
            </span>
          )}
          {isError && activeNote.errorMessage && (
            <div className="error-message">
              <span 
                className="error-text"
                aria-label={`Error: ${activeNote.errorMessage}`}
              >
                {activeNote.errorMessage}
              </span>
            </div>
          )}
          {isDone && activeNote.validation && (
            <div className="validation-badge">
              <span 
                className={`badge badge-${getValidationBadgeColor(activeNote.validation)}`}
                role="img"
                aria-label={`Validation status: ${
                  getValidationBadgeColor(activeNote.validation) === 'green' ? 'Validated successfully' : 
                  getValidationBadgeColor(activeNote.validation) === 'yellow' ? 'Validated with warnings' : 'Validation issues found'
                }`}
              >
                {React.createElement(getIconComponent('check-circle'), { 'aria-hidden': true })}
                <span className="badge-text">
                  {getValidationBadgeColor(activeNote.validation) === 'green' ? 'Validated' : 
                   getValidationBadgeColor(activeNote.validation) === 'yellow' ? 'Warnings' : 'Issues'}
                </span>
              </span>
            </div>
          )}
        </div>
      </div>
    </div>
  );
});
