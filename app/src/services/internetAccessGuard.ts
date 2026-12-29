import { notesStore } from '../stores/notesStore';
import { settingsStore } from '../stores/settingsStore';
import { dictationStore } from '../stores/dictationStore';
import { generationQueueStore } from '../stores/generationQueueStore';
import { miniWidgetStore } from '../stores/miniWidgetStore';
import { sessionAttachmentsStore } from '../stores/sessionAttachmentsStore';

export interface InternetAccessDecision {
  allowed: boolean;
  reason?: 'open-notes-with-content' | 'dictation-active' | 'generation-active';
  title?: string;
  message?: string;
}

interface InternetAccessOptions {
  actionLabel: string;
}

export interface InternetAccessState {
  hasSensitiveNoteContent: boolean;
  hasActiveDictation: boolean;
  hasActiveGeneration: boolean;
  offlineOnlyMode: boolean;
  enableRegistrationOverInternet: boolean;
  activityAirgapActive: boolean;
  internetBlocked: boolean;
}

/** Treat HTML with no actual text (e.g. <p></p>, <p><br></p>) as empty */
function hasMeaningfulText(str: string): boolean {
  if (!str || typeof str !== 'string') return false;
  const stripped = str.replace(/<[^>]*>/g, '').replace(/&nbsp;/gi, ' ').trim();
  return stripped.length > 0;
}

function hasSensitiveContentInOpenNotes(): boolean {
  return notesStore.notes.some((note) => {
    const hasDraft = hasMeaningfulText(note.draft || '');
    const hasInputs = Object.values(note.templateInputs || {}).some((v) => hasMeaningfulText(String(v || '')));
    const hasSessionAttachments = sessionAttachmentsStore.getAttachmentsByNoteId(note.id).length > 0;
    const hasAttachments = hasSessionAttachments;
    return hasDraft || hasInputs || hasAttachments;
  });
}

function hasActiveDictationSession(): boolean {
  const widgetOpen = miniWidgetStore.state.isVisible && !miniWidgetStore.state.isMinimized;
  return Boolean(widgetOpen || dictationStore.state.isRecording || dictationStore.state.isSessionRecording);
}

function hasActiveGenerationJob(): boolean {
  return Boolean(generationQueueStore.activeJob);
}

export function getInternetAccessState(): InternetAccessState {
  const privacy = settingsStore.getLegacyPrivacySettings();
  const hasSensitiveNoteContent = hasSensitiveContentInOpenNotes();
  const hasActiveDictation = hasActiveDictationSession();
  const hasActiveGeneration = hasActiveGenerationJob();
  const offlineOnlyMode = Boolean(privacy.offlineOnlyMode);
  const enableRegistrationOverInternet = Boolean(privacy.enableRegistrationOverInternet);

  // Activity-based airgap: blocked only when PHI could be present
  const activityAirgapActive = hasSensitiveNoteContent || hasActiveDictation || hasActiveGeneration;
  const internetBlocked = activityAirgapActive;

  return {
    hasSensitiveNoteContent,
    hasActiveDictation,
    hasActiveGeneration,
    offlineOnlyMode,
    enableRegistrationOverInternet,
    activityAirgapActive,
    internetBlocked,
  };
}

export function evaluateInternetAccess(options: InternetAccessOptions): InternetAccessDecision {
  const state = getInternetAccessState();

  if (state.hasActiveDictation) {
    return {
      allowed: false,
      reason: 'dictation-active',
      title: 'Internet is blocked while dictation is active or the dictation window is open',
      message: `To ${options.actionLabel}, close the dictation window, or stop live dictation/session recording first.`,
    };
  }

  if (state.hasActiveGeneration) {
    return {
      allowed: false,
      reason: 'generation-active',
      title: 'Internet is blocked while generation is active',
      message: `To ${options.actionLabel}, wait for generation to finish or stop it first.`,
    };
  }

  if (state.hasSensitiveNoteContent) {
    return {
      allowed: false,
      reason: 'open-notes-with-content',
      title: 'Internet is blocked while notes have content',
      message: `To ${options.actionLabel}, first finish and close open notes (or clear note content). This protects note data from external network access.`,
    };
  }



  return { allowed: true };
}
