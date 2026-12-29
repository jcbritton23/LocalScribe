import React, { useEffect, useMemo, useState } from 'react';
import { observer } from 'mobx-react-lite';
import { useSessionAttachmentsStore } from '../stores/sessionAttachmentsStore';
import type { AttachmentScope } from '../types/attachment';
import { useTemplateStore } from '../stores/templateStore';
import { useNotesStore } from '../stores/notesStore';
import { useSessionStore } from '../stores/sessionStore';
import { useMeasuresStore } from '../stores/measuresStore';
import { modelSettingsStore } from '../stores/modelSettingsStore';
import PinScopeDropdown from '../components/attachments/PinScopeDropdown';
import { openAttachmentDetail } from '../lib/attachmentDetailBus';
import { upload as sidecarUpload, uploadContent as sidecarUploadContent, transcribeAudioWithProgress, fetchStatus, fetchText, fetchMeasures } from '../lib/api/attachments';
import { formatAudioTranscript } from '../lib/transcriptFormatting';
import { Icon } from '../components/Icon';
import { getShortFileName } from '../utils/fileUtils';
import { buildAttachmentContext } from '../prompting/attachmentsContextBuilder';
import { HelpCircle } from 'lucide-react';
import { licenseStore } from '../stores/licenseStore';
import { dictationStore } from '../stores/dictationStore';
import { troubleshootingStore } from '../stores/troubleshootingStore';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { invoke } from '@tauri-apps/api/core';
import { openDialogWithPrivacyGuard } from '../lib/dialogWithPrivacyGuard';
import { useOverlayClickGuard, animatedCloseFromElement } from '../utils/overlayGuards';
import { useToast } from '../contexts/ToastContext';
import './AttachmentsModal.css';

interface AttachmentsModalProps {
  isOpen: boolean;
  onClose: () => void;
  contextSectionKey?: string | null;
  focusAttachmentId?: string | null;
}

const isAttachmentDebugEnabled = (): boolean => {
  try {
    return typeof window !== 'undefined' && window.localStorage.getItem('LS_ATTACHMENT_DEBUG') === '1';
  } catch {
    return false;
  }
};

const attachmentDebug = (...args: unknown[]): void => {
  if (isAttachmentDebugEnabled()) {
    console.log(...args);
  }
};

const attachmentDebugWarn = (...args: unknown[]): void => {
  if (isAttachmentDebugEnabled()) {
    console.warn(...args);
  }
};

// Helper to get attachment status for display
function getAttachmentStatus(attachment: any): { text: string; icon: string | null; spin: boolean; tooltip: string | null } {
  const hasRecoveredContent =
    Number(attachment?.text?.charCount || 0) > 0 ||
    (Array.isArray(attachment?.facts) && attachment.facts.length > 0) ||
    (Array.isArray(attachment?.tables) && attachment.tables.length > 0) ||
    (Array.isArray(attachment?.measures?.rows) && attachment.measures.rows.length > 0);

  // Check for audio transcription progress first
  const audioProgress = attachment.audioProgress;
  if (audioProgress?.isTranscribing) {
    const progress = Math.round(audioProgress.progress || 0);
    return {
      text: `Transcribing ${progress}%`,
      icon: 'loader',
      spin: true,
      tooltip: `Transcribing audio: ${progress}% complete${audioProgress.estimatedTimeRemaining ? ` (${Math.round(audioProgress.estimatedTimeRemaining)}s remaining)` : ''}`
    };
  }

  // Check for general processing status
  const processingStatus = attachment.processingStatus;
  if (processingStatus?.isProcessing) {
    return {
      text: processingStatus.statusText,
      icon: 'loader',
      spin: true,
      tooltip: `Processing file...`
    };
  }

  if (processingStatus?.status === 'completed') {
    return {
      text: 'Attached',
      icon: 'check-circle',
      spin: false,
      tooltip: 'Processing completed successfully'
    };
  }

  if (processingStatus?.status === 'failed') {
    if (hasRecoveredContent) {
      return {
        text: 'Attached',
        icon: 'check-circle',
        spin: false,
        tooltip: 'Attachment content recovered and ready'
      };
    }
    return {
      text: 'Failed',
      icon: 'alert-triangle',
      spin: false,
      tooltip: processingStatus.error || 'Processing failed'
    };
  }

  // Check for backend status from attachment.status
  const st = attachment.status as {
    textStatus?: 'pending' | 'processing' | 'completed' | 'failed';
    textError?: string;
    codes?: string[];
    measures_status?: 'pending' | 'queued' | 'processing' | 'completed' | 'failed';
    measuresStatus?: 'pending' | 'queued' | 'processing' | 'completed' | 'failed';
  } | undefined;
  
  if (st?.textStatus === 'failed') {
    if (hasRecoveredContent) {
      return {
        text: 'Attached',
        icon: 'check-circle',
        spin: false,
        tooltip: 'Attachment content recovered and ready'
      };
    }
    attachmentDebug(`[ATTACHMENT DEBUG] getAttachmentStatus showing failed for ${attachment.id}: ${st.textError}`);
    return {
      text: 'Failed',
      icon: 'alert-triangle',
      spin: false,
      tooltip: st.textError || 'Processing failed'
    };
  }
  
  if (st?.textStatus === 'processing') {
    return {
      text: 'Processing...',
      icon: 'loader',
      spin: true,
      tooltip: 'Processing file content...'
    };
  }
  
  if (st?.textStatus === 'completed') {
    // For PDFs, wait for measures to complete too
    const mStatus = st.measures_status || st.measuresStatus;
    if (mStatus === 'processing' || mStatus === 'queued' || mStatus === 'pending') {
      return {
        text: 'Extracting data...',
        icon: 'loader',
        spin: true,
        tooltip: 'Extracting tables and data from PDF...'
      };
    }
    
    if (mStatus === 'completed' || mStatus === 'failed') {
      return {
        text: 'Attached',
        icon: 'check-circle',
        spin: false,
        tooltip: 'Processed and ready'
      };
    }
  }
  if (!st) return { text: 'New', icon: null, spin: false, tooltip: null };

  // Check measures/data extraction status (for Data tab)
  const measuresStatus = st.measures_status || st.measuresStatus;

  // If measures are actively processing, show that status
  if (measuresStatus === 'processing' || measuresStatus === 'queued') {
    return {
      text: 'Extracting data...',
      icon: 'loader',
      spin: true,
      tooltip: 'Extracting tables and measures from document...'
    };
  }

  const getStatusDisplay = (attachment: any) => {
    const st = attachment.status as {
      textStatus?: 'pending' | 'processing' | 'completed' | 'failed';
      textError?: string;
      codes?: string[];
      measures_status?: 'pending' | 'queued' | 'processing' | 'completed' | 'failed';
      measuresStatus?: 'pending' | 'queued' | 'processing' | 'completed' | 'failed';
    };

    attachmentDebug(`[ATTACHMENT DEBUG] Getting status display for ${attachment.id}:`, {
      textStatus: st.textStatus,
      textError: st.textError,
      measures_status: st.measures_status,
      measuresStatus: st.measuresStatus,
      codes: st.codes
    });

    switch (st.textStatus) {
      case 'pending':
        attachmentDebug(`[ATTACHMENT DEBUG] Status display: Queued for ${attachment.id}`);
        return { text: 'Queued', icon: 'clock', spin: false, tooltip: 'Queued for processing' };
      case 'processing':
        attachmentDebug(`[ATTACHMENT DEBUG] Status display: Processing for ${attachment.id}`);
        return { text: 'Processing...', icon: 'loader', spin: true, tooltip: 'Processing text content...' };
      case 'failed':
        if (hasRecoveredContent) {
          return { text: 'Attached', icon: 'check-circle', spin: false, tooltip: 'Attachment content recovered and ready' };
        }
        attachmentDebug(`[ATTACHMENT DEBUG] Status display: Failed for ${attachment.id}, error: ${st.textError}`);
        return { text: 'Failed', icon: 'alert-triangle', spin: false, tooltip: st.textError || 'Processing failed' };
      case 'completed':
        attachmentDebug(`[ATTACHMENT DEBUG] Status display: Completed for ${attachment.id}, checking measures...`);
        if (st.codes?.includes('no_content')) return { text: 'Empty', icon: 'file', spin: false, tooltip: 'Attachment is empty' };
        if (st.codes?.includes('unsupported')) return { text: 'Unsupported', icon: 'file-x', spin: false, tooltip: 'Unsupported file type' };

        // For PDFs, wait for measures to complete too
        // Don't show "Attached" until BOTH text AND measures are done
        const mStatus = st.measures_status || st.measuresStatus;
        attachmentDebug(`[ATTACHMENT DEBUG] Measures status for ${attachment.id}: ${mStatus}`);

        if (mStatus === 'processing' || mStatus === 'queued' || mStatus === 'pending') {
          attachmentDebug(`[ATTACHMENT DEBUG] Status display: Extracting data for ${attachment.id}`);
          return {
            text: 'Extracting data...',
            icon: 'loader',
            spin: true,
            tooltip: 'Extracting tables and data from PDF...'
          };
        }

        // Only show "Attached" when measures are actually completed (or failed/not applicable)
        if (mStatus === 'completed' || mStatus === 'failed') {
          attachmentDebug(`[ATTACHMENT DEBUG] Status display: Attached for ${attachment.id}`);
          return { text: 'Attached', icon: 'check-circle', spin: false, tooltip: 'Processed and ready' };
        }

        // If measures_status is missing/undefined, still processing
        attachmentDebug(`[ATTACHMENT DEBUG] Status display: Still processing (default) for ${attachment.id}`);
        return {
          text: 'Processing...',
          icon: 'loader',
          spin: true,
          tooltip: 'Processing attachment...'
        };
      default:
        attachmentDebug(`[ATTACHMENT DEBUG] Status display: New for ${attachment.id}`);
        return { text: 'New', icon: null, spin: false, tooltip: null };
    }
  }

  return getStatusDisplay(attachment);
}

function isAttachmentStillPreparingContext(attachment: any): boolean {
  const processingState = String(attachment?.processingStatus?.status || '').toLowerCase();
  if (attachment?.processingStatus?.isProcessing) {
    return true;
  }
  if (processingState === 'pending' || processingState === 'processing') {
    return true;
  }

  const textStatus = String(attachment?.status?.textStatus || '').toLowerCase();
  const measuresStatus = String(
    attachment?.status?.measures_status
      || attachment?.status?.measuresStatus
      || ''
  ).toLowerCase();

  if (textStatus === 'pending' || textStatus === 'processing') {
    return true;
  }
  if (measuresStatus === 'pending' || measuresStatus === 'queued' || measuresStatus === 'processing') {
    return true;
  }

  return false;
}

type UploadFailureKind = 'service_unreachable' | 'too_large' | 'unsupported' | 'password_protected' | 'timeout' | 'other';

interface UploadFailureSummary {
  fileName: string;
  userReason: string;
  kind: UploadFailureKind;
}

function summarizeUploadFailure(fileName: string, error: unknown): UploadFailureSummary {
  const raw = (error instanceof Error ? error.message : String(error || '')).trim();
  const lower = raw.toLowerCase();

  if (isPasswordProtectedFileError(raw)) {
    return {
      fileName,
      kind: 'password_protected',
      userReason: 'This file is password-protected. Remove the password, then upload again.'
    };
  }

  if (
    lower.includes('failed to fetch') ||
    lower.includes('networkerror') ||
    lower.includes('network request failed') ||
    lower.includes('load failed') ||
    lower.includes('connection reset') ||
    lower.includes('connection refused') ||
    lower.includes('err_connection_reset') ||
    lower.includes('err_connection_refused')
  ) {
    return {
      fileName,
      kind: 'service_unreachable',
      userReason: 'Local attachments service is temporarily unavailable.'
    };
  }

  const statusMatch = raw.match(/(?:prepare|content upload) failed:\s*(\d{3})/i);
  const statusCode = statusMatch ? Number(statusMatch[1]) : null;
  if (statusCode === 413) {
    return {
      fileName,
      kind: 'too_large',
      userReason: 'This file is too large to process right now.'
    };
  }
  if (statusCode === 415) {
    return {
      fileName,
      kind: 'unsupported',
      userReason: 'This file format cannot be processed by LocalScribe.'
    };
  }
  if (
    lower.includes('text from images is not available') ||
    lower.includes('this image') ||
    lower.includes('multi-page tiff') ||
    lower.includes('no readable text was found') ||
    lower.includes('almost no text was found')
  ) {
    // Image messages from the attachments service are already plain, user-facing sentences.
    return { fileName, kind: 'other', userReason: raw };
  }
  if (
    lower.includes('not a zip file') ||
    lower.includes('legacy .doc format is not supported') ||
    lower.includes('convert to .docx')
  ) {
    return {
      fileName,
      kind: 'unsupported',
      userReason: 'Legacy .doc files are not supported. Convert to .docx or PDF and try again.'
    };
  }
  if (lower.includes('timeout')) {
    return {
      fileName,
      kind: 'timeout',
      userReason: 'Processing timed out before this file finished.'
    };
  }

  if (lower.includes('content upload failed')) {
    return {
      fileName,
      kind: 'other',
      userReason: 'File upload did not complete.'
    };
  }

  return {
    fileName,
    kind: 'other',
    userReason: 'Could not attach this file.'
  };
}

function getAttachmentFailureReason(
  attachment: any,
  status: { text: string; tooltip: string | null }
): string {
  const processingError = attachment?.processingStatus?.error;
  if (typeof processingError === 'string' && processingError.trim().length > 0) {
    return processingError.trim();
  }

  const backendTextError = attachment?.status?.textError;
  if (typeof backendTextError === 'string' && backendTextError.trim().length > 0) {
    return backendTextError.trim();
  }

  const tooltip = status?.tooltip;
  if (typeof tooltip === 'string' && tooltip.trim().length > 0) {
    return tooltip.trim();
  }

  return 'Processing failed';
}

function isPasswordProtectedFileError(message: string): boolean {
  const lower = String(message || '').toLowerCase();
  return (
    lower.includes('incorrect password') ||
    lower.includes('password protected') ||
    lower.includes('password-protected') ||
    lower.includes('encrypted')
  );
}

function shouldShowTroubleshootingLink(
  failures: UploadFailureSummary[],
  totalAttempted: number
): boolean {
  if (failures.length === 0 || totalAttempted <= 0) return false;
  const serviceFailures = failures.filter((f) => f.kind === 'service_unreachable').length;

  // Strict rules for showing troubleshooting deep-link:
  // Show for any service-unreachable failure (including single-file uploads).
  return serviceFailures > 0;
}

function getPopupFailureGuidance(error: string): { title: string; body: string; showTroubleshooting: boolean; showDictationSettings: boolean } {
  const normalized = String(error || '').toLowerCase();
  if (
    normalized.includes('session transcription model unavailable') ||
    normalized.includes('no session transcription model') ||
    normalized.includes('install "session + studio')
  ) {
    return {
      title: 'Session transcription model is required for audio files.',
      body: 'Open Settings > Dictation and install the Session Recording model, then try this audio file again.',
      showTroubleshooting: false,
      showDictationSettings: true,
    };
  }
  if (
    normalized.includes('not a zip file') ||
    normalized.includes('legacy .doc format is not supported') ||
    normalized.includes('convert to .docx')
  ) {
    return {
      title: 'Legacy .doc files are not supported.',
      body: 'Please open the file in Word (or LibreOffice) and Save As .docx or PDF, then upload again.',
      showTroubleshooting: false,
      showDictationSettings: false,
    };
  }
  const failure = summarizeUploadFailure('attachment', error);
  switch (failure.kind) {
    case 'password_protected':
      return {
        title: 'You cannot attach password-protected files to LocalScribe.',
        body: 'Remove the password from the file, then upload it again.',
        showTroubleshooting: false,
        showDictationSettings: false,
      };
    case 'too_large':
      return {
        title: 'This file is too large to process.',
        body: 'Try a smaller file or split the document and upload the parts separately.',
        showTroubleshooting: false,
        showDictationSettings: false,
      };
    case 'unsupported':
      return {
        title: 'This file type cannot be processed.',
        body: 'Use a supported file type (PDF, Word, text, spreadsheet, image, or supported audio).',
        showTroubleshooting: false,
        showDictationSettings: false,
      };
    case 'timeout':
      return {
        title: 'Processing took too long for this file.',
        body: 'Try uploading again. If this keeps happening, open Troubleshooting.',
        showTroubleshooting: true,
        showDictationSettings: false,
      };
    case 'service_unreachable':
      return {
        title: 'Local attachments service is unavailable right now.',
        body: 'Open Troubleshooting and run Reconnect Attachments Service. If it still fails, fully close and reopen LocalScribe, then try again.',
        showTroubleshooting: true,
        showDictationSettings: false,
      };
    default:
      return {
        title: 'This file cannot be processed.',
        body: error || 'Unknown error.',
        showTroubleshooting: false,
        showDictationSettings: false,
      };
  }
}

export const AttachmentsModal: React.FC<AttachmentsModalProps> = observer(({
  isOpen,
  onClose,
  contextSectionKey = null,
  focusAttachmentId = null,
}) => {
  const fileInputRef = React.useRef<HTMLInputElement | null>(null);

  const getFileNameFromPath = React.useCallback((path: string): string => {
    const normalized = path.replace(/\\/g, '/');
    const parts = normalized.split('/');
    return parts[parts.length - 1] || path;
  }, []);

  const getMimeTypeFromFileName = React.useCallback((name: string): string => {
    const lower = name.toLowerCase();
    if (lower.endsWith('.pdf')) return 'application/pdf';
    if (lower.endsWith('.doc')) return 'application/msword';
    if (lower.endsWith('.docx')) return 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
    if (lower.endsWith('.xls')) return 'application/vnd.ms-excel';
    if (lower.endsWith('.xlsx')) return 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
    if (lower.endsWith('.csv')) return 'text/csv';
    if (lower.endsWith('.txt')) return 'text/plain';
    if (lower.endsWith('.md')) return 'text/markdown';
    if (lower.endsWith('.rtf')) return 'application/rtf';
    if (lower.endsWith('.html') || lower.endsWith('.htm')) return 'text/html';
    if (lower.endsWith('.mp3')) return 'audio/mpeg';
    if (lower.endsWith('.wav')) return 'audio/wav';
    if (lower.endsWith('.m4a')) return 'audio/mp4';
    if (lower.endsWith('.png')) return 'image/png';
    if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return 'image/jpeg';
    if (lower.endsWith('.tif') || lower.endsWith('.tiff')) return 'image/tiff';
    return '';
  }, []);

  const supportedAudioExts = React.useMemo(() => ['.mp3', '.wav', '.m4a'], []);
  const supportedAudioMimes = React.useMemo(
    () => ['audio/mpeg', 'audio/mp3', 'audio/wav', 'audio/x-wav', 'audio/mp4', 'audio/m4a', 'audio/x-m4a'],
    []
  );

  const readNativeFilesFromPaths = React.useCallback(async (paths: string[]): Promise<File[]> => {
    return (await Promise.all(
      paths.map(async (path) => {
        try {
          const bytes = await invoke<number[]>('read_binary_file', { path });
          const name = getFileNameFromPath(path);
          return new File([new Uint8Array(bytes)], name, { type: getMimeTypeFromFileName(name) });
        } catch (error) {
          console.warn('[AttachmentsModal] Failed to read native path', { path, error });
          return null;
        }
      })
    )).filter((file): file is File => !!file);
  }, [getFileNameFromPath, getMimeTypeFromFileName]);

  const sessionAttachmentsStore = useSessionAttachmentsStore();
  const measuresStore = useMeasuresStore();
  const templateStore = useTemplateStore();
  const notesStore = useNotesStore();
  const sessionStore = useSessionStore();
  const { showToast } = useToast();
  const activeNote = React.useMemo(() => {
    const id = sessionStore.activeNoteId;
    if (!id) return null;
    return notesStore.notes.find(n => n.id === id) || null;
  }, [sessionStore.activeNoteId, notesStore.notes]);
  const activeNoteId = sessionStore.activeNoteId || activeNote?.id || undefined;
  const noteAttachments = React.useMemo(
    () => sessionAttachmentsStore.getAttachmentsByNoteId(activeNoteId),
    [sessionAttachmentsStore, activeNoteId, sessionAttachmentsStore.attachments.length]
  );

  const [uploadScope, setUploadScope] = useState<AttachmentScope>('note');
  const [uploadSectionName, setUploadSectionName] = useState<string>('');
  const [isDragOver, setIsDragOver] = useState(false);
  const [isUploading, setIsUploading] = useState(false);
  const [uploadMessage, setUploadMessage] = useState<string | null>(null);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [showUploadTroubleshootingLink, setShowUploadTroubleshootingLink] = useState<boolean>(false);
  const [fileTypeRejection, setFileTypeRejection] = useState<string | null>(null);
  const [newAttachmentIds, setNewAttachmentIds] = useState<Set<string>>(new Set());
  const [focusedAttachmentId, setFocusedAttachmentId] = useState<string | null>(null);
  const [queuedAudioAttachmentIds, setQueuedAudioAttachmentIds] = useState<string[]>([]);
  const [isDrainingAudioQueue, setIsDrainingAudioQueue] = useState<boolean>(false);
  const [errorPopup, setErrorPopup] = useState<{ fileName: string; error: string } | null>(null);
  const inFlightAudioTranscriptionsRef = React.useRef<Set<string>>(new Set());
  const dragDepthRef = React.useRef(0);
  const windowDragDepthRef = React.useRef(0);
  const lastNativeDropMsRef = React.useRef(0);

  const recordAttachmentFailureEvent = React.useCallback((
    failure: UploadFailureSummary,
    stage: 'upload' | 'processing',
    attachmentId?: string
  ) => {
    showToast(`Attachment didn't attach: ${failure.fileName}. ${failure.userReason}`, 'error', 5200);
    if (failure.kind === 'service_unreachable') {
      troubleshootingStore.addEvent(
        'ATTACHMENTS_BACKEND_OFFLINE',
        'engine',
        `Attachment ${stage} failed because attachments service was unavailable.`,
        'error',
        {
          stage,
          attachmentId,
          fileName: failure.fileName,
          reason: failure.userReason,
        }
      );
      return;
    }

    const code = stage === 'upload' ? 'ATTACHMENTS_UPLOAD_FAILED' : 'ATTACHMENTS_PROCESSING_FAILED';
    const severity = failure.kind === 'other' || failure.kind === 'timeout' ? 'error' : 'warning';
    troubleshootingStore.addEvent(
      code,
      'job',
      `Attachment ${stage} issue: ${failure.userReason}`,
      severity,
      {
        stage,
        attachmentId,
        fileName: failure.fileName,
        kind: failure.kind,
      }
    );
  }, [showToast]);

  useEffect(() => {
    if (isOpen && !licenseStore.canUseFeature('attachments')) {
      onClose();
    }
  }, [isOpen, onClose, licenseStore.entitlementTier]);

  useEffect(() => {
    if (!isOpen || !focusAttachmentId) return;
    setFocusedAttachmentId(focusAttachmentId);
    const t = window.setTimeout(() => setFocusedAttachmentId(null), 1100);
    return () => window.clearTimeout(t);
  }, [isOpen, focusAttachmentId]);

  // Poll processing status for non-audio files
  const pollProcessingStatus = async (attachmentId: string) => {
    const maxAttempts = 60; // 5 minutes max (5s intervals)
    let attempts = 0;
    let rehydrateAttempted = false;

    const poll = async () => {
      attempts++;
      attachmentDebug(`[ATTACHMENT DEBUG] Polling attempt ${attempts}/${maxAttempts} for ${attachmentId}`);
      
      try {
        const status = await fetchStatus(attachmentId);
        attachmentDebug(`[ATTACHMENT DEBUG] Status response for ${attachmentId}:`, status);
        if (!status) {
          if (!rehydrateAttempted) {
            rehydrateAttempted = true;
            const rehydrated = await sessionAttachmentsStore.rehydrateAttachmentInSidecar(attachmentId);
            attachmentDebug(`[ATTACHMENT DEBUG] Rehydrate attempt for ${attachmentId}: ${rehydrated ? 'ok' : 'failed'}`);
            if (rehydrated) {
              setTimeout(poll, 800);
              return;
            }
          }
          attachmentDebug(`[ATTACHMENT DEBUG] No status yet for ${attachmentId}, continuing poll...`);
          if (attempts < maxAttempts) {
            setTimeout(poll, 5000);
            return;
          }
          const att = sessionAttachmentsStore.getAttachmentById(attachmentId) as any;
          const fileName = att?.name || attachmentId;
          const failure = summarizeUploadFailure(fileName, 'Status unavailable');
          sessionAttachmentsStore.failProcessing(attachmentId, failure.userReason);
          recordAttachmentFailureEvent(failure, 'processing', attachmentId);
          return;
        }
        
        // Update attachment with latest status
        sessionAttachmentsStore.setAttachmentStatus(attachmentId, status);
        
        // Check processing completion
        if (status.textStatus === 'completed') {
          attachmentDebug(`[ATTACHMENT DEBUG] Text completed for ${attachmentId}, checking measures...`);
          
          // For PDFs, wait for measures to complete too
          const mStatus = status.measures_status || status.measuresStatus;
          attachmentDebug(`[ATTACHMENT DEBUG] Measures status for ${attachmentId}: ${mStatus}`);
          
          if (mStatus === 'processing' || mStatus === 'queued' || mStatus === 'pending') {
            attachmentDebug(`[ATTACHMENT DEBUG] Still processing measures for ${attachmentId}, continuing poll...`);
            setTimeout(poll, 5000);
            return;
          }

          // Both text and measures are complete (or measures not applicable)
          attachmentDebug(`[ATTACHMENT DEBUG] Processing fully completed for ${attachmentId}`);
          
          // Fetch and store text data
          const textData = await fetchText(attachmentId);
          attachmentDebug(`[ATTACHMENT DEBUG] Fetched text data for ${attachmentId}:`, textData ? `${JSON.stringify(textData).substring(0, 100)}...` : 'null');
          const isUnsupported = Array.isArray(status.codes) && status.codes.includes('unsupported');
          if (!textData && !isUnsupported) {
            // Sidecar can transiently return null right after completion; retry instead of
            // marking complete with empty text (which can silently drop attachment context).
            if (attempts < maxAttempts) {
              attachmentDebug(`[ATTACHMENT DEBUG] Text not ready despite completed status for ${attachmentId}, retrying poll...`);
              setTimeout(poll, 2000);
              return;
            }
            const att = sessionAttachmentsStore.getAttachmentById(attachmentId) as any;
            const fileName = att?.name || attachmentId;
            const failure = summarizeUploadFailure(fileName, 'Text unavailable after processing completed');
            sessionAttachmentsStore.failProcessing(attachmentId, failure.userReason);
            recordAttachmentFailureEvent(failure, 'processing', attachmentId);
            return;
          }

          if (textData) {
            sessionAttachmentsStore.setAttachmentText(attachmentId, textData);
          }

          // Fetch and store measures immediately so generation can use them
          // without requiring the attachment detail modal to be opened first.
          const measuresData = await fetchMeasures(attachmentId, false);
          if (measuresData?.rows) {
            sessionAttachmentsStore.setAttachmentMeasures(attachmentId, measuresData);
            measuresStore.setMeasures(attachmentId, measuresData.rows || [], activeNote?.id || undefined);
            attachmentDebug(`[ATTACHMENT DEBUG] Stored measures for ${attachmentId}: ${measuresData.rows.length} rows`);
          }

          sessionAttachmentsStore.completeProcessing(attachmentId);
          attachmentDebug(`[ATTACHMENT DEBUG] Marked as completed for ${attachmentId}`);
          return; // Stop polling
        } else if (status.textStatus === 'failed') {
          attachmentDebug(`[ATTACHMENT DEBUG] Processing failed for ${attachmentId}:`, status.textError);
          const att = sessionAttachmentsStore.getAttachmentById(attachmentId) as any;
          const fileName = att?.name || attachmentId;
          const failure = summarizeUploadFailure(fileName, status.textError || 'Processing failed');
          sessionAttachmentsStore.failProcessing(attachmentId, failure.userReason);
          recordAttachmentFailureEvent(failure, 'processing', attachmentId);
          attachmentDebug(`[ATTACHMENT DEBUG] Marked as failed for ${attachmentId}`);
          return; // Stop polling
        } else {
          attachmentDebug(`[ATTACHMENT DEBUG] Still processing ${attachmentId}, status: ${status.textStatus}`);
        }

        if (attempts < maxAttempts) {
          attachmentDebug(`[ATTACHMENT DEBUG] Scheduling next poll for ${attachmentId} in 5 seconds`);
          setTimeout(poll, 5000); // Poll every 5 seconds
        } else {
          attachmentDebug(`[ATTACHMENT DEBUG] Max attempts reached for ${attachmentId}, marking as timeout`);
          const att = sessionAttachmentsStore.getAttachmentById(attachmentId) as any;
          const fileName = att?.name || attachmentId;
          const failure = summarizeUploadFailure(fileName, 'Processing timeout');
          sessionAttachmentsStore.failProcessing(attachmentId, failure.userReason);
          recordAttachmentFailureEvent(failure, 'processing', attachmentId);
        }
      } catch (error) {
        attachmentDebugWarn(`[ATTACHMENT DEBUG] Failed to poll status for ${attachmentId}:`, error);
        if (attempts < maxAttempts) {
          attachmentDebug(`[ATTACHMENT DEBUG] Retrying poll for ${attachmentId} in 5 seconds`);
          setTimeout(poll, 5000);
        } else {
          attachmentDebug(`[ATTACHMENT DEBUG] Max polling attempts reached for ${attachmentId}, marking as failed`);
          const att = sessionAttachmentsStore.getAttachmentById(attachmentId) as any;
          const fileName = att?.name || attachmentId;
          const failure = summarizeUploadFailure(fileName, error instanceof Error ? error.message : 'Status polling failed');
          sessionAttachmentsStore.failProcessing(attachmentId, failure.userReason);
          recordAttachmentFailureEvent(failure, 'processing', attachmentId);
        }
      }
    };

    poll();
  };

  const transcribeAttachmentAudio = React.useCallback(async (attachmentId: string, file: File) => {
    if (inFlightAudioTranscriptionsRef.current.has(attachmentId)) {
      console.warn('[AttachmentsModal] Duplicate audio transcription prevented', { attachmentId, fileName: file?.name });
      return;
    }
    inFlightAudioTranscriptionsRef.current.add(attachmentId);
    try {
      if (!dictationStore.state.sttWarmed && !dictationStore.state.sttWarming) {
        await dictationStore.warmupSttModels().catch(() => undefined);
      }
      await dictationStore.checkModelStatus();
      if (!dictationStore.state.backendOnline) {
        troubleshootingStore.addEvent(
          'DICTATION_BACKEND_OFFLINE',
          'audio',
          'Audio attachment transcription failed: dictation service is offline.',
          'error',
          { attachmentId, fileName: file?.name }
        );
        throw new Error('Dictation service is offline. Use "Reset Dictation Connection" in Troubleshooting.');
      }
      if (!(dictationStore.state.modelStatus.session_stt || dictationStore.state.modelStatus.faster_whisper)) {
        troubleshootingStore.addEvent(
          'DICTATION_SESSION_MODEL_MISSING',
          'audio',
          'Audio attachment transcription failed: session transcription model unavailable.',
          'error',
          { attachmentId, fileName: file?.name }
        );
        throw new Error('Session transcription model unavailable. Install "Session + Studio (Distil Medium)" in Dictation settings.');
      }

      setUploadMessage(`Transcribing: ${file.name}`);
      sessionAttachmentsStore.startProcessing(attachmentId, 'Transcribing...');
      sessionAttachmentsStore.startAudioTranscription(attachmentId, file.name);

      const result = await transcribeAudioWithProgress(file, (progress, estimatedTimeRemaining, status) => {
        const roundedProgress = Math.round(progress || 0);
        setUploadMessage(`Transcribing: ${roundedProgress}%`);
        sessionAttachmentsStore.updateAudioProgress(attachmentId, progress, estimatedTimeRemaining, status);
      }, attachmentId);

      if (!result) {
        throw new Error('No transcript was returned for this audio file.');
      }

      let hasCoverageWarning = false;
      const baseText = (result.text || '').trim();
      const fallbackFromSegments = Array.isArray(result.segments)
        ? result.segments.map(s => (s?.text || '').trim()).filter(Boolean).join(' ').trim()
        : '';
      const finalText = baseText || fallbackFromSegments;
      console.info('[STT][attachment] transcription result', {
        attachmentId,
        fileName: file?.name,
        textChars: baseText.length,
        segmentCount: Array.isArray(result.segments) ? result.segments.length : 0,
        fallbackChars: fallbackFromSegments.length,
        finalChars: finalText.length,
        finalPreview: finalText.slice(0, 200),
      });
      if (!finalText) {
        throw new Error('Transcription finished without any transcript text.');
      }

      const formattedText = formatAudioTranscript(finalText, result.segments);
      sessionAttachmentsStore.setAttachmentText(attachmentId, { byPage: { 1: formattedText }, charCount: formattedText.length });
      console.info('[STT][attachment] persisted transcript', {
        attachmentId,
        formattedChars: formattedText.length,
        formattedPreview: formattedText.slice(0, 200),
      });

      const debugInfo = (result as any)?.debug as Record<string, any> | undefined;
      if (debugInfo && typeof debugInfo === 'object') {
        const coverageRatio = typeof debugInfo.coverage_ratio === 'number' ? debugInfo.coverage_ratio : null;
        const chunkCount = typeof debugInfo.chunk_count === 'number' ? debugInfo.chunk_count : null;
        const durationSec = typeof debugInfo.duration_sec === 'number' ? debugInfo.duration_sec : null;
        const textChars = typeof debugInfo.text_chars === 'number' ? debugInfo.text_chars : null;

        console.info('[STT][attachment][debug]', {
          attachmentId,
          fileName: file?.name,
          coverageRatio,
          chunkCount,
          durationSec,
          textChars,
          coverageStartSec: debugInfo.coverage_start_sec,
          coverageEndSec: debugInfo.coverage_end_sec,
        });

        if ((coverageRatio != null && coverageRatio < 0.85) || (durationSec != null && chunkCount != null && durationSec > 120 && chunkCount < 2)) {
          hasCoverageWarning = true;
          troubleshootingStore.addEvent(
            'DICTATION_TRANSCRIBE_PARTIAL',
            'audio',
            'Audio transcription may be incomplete (coverage/chunk diagnostics indicate possible chunk loss).',
            'warning',
            {
              attachmentId,
              fileName: file?.name,
              coverageRatio,
              chunkCount,
              durationSec,
              textChars,
            }
          );
        }
      }

      sessionAttachmentsStore.completeAudioTranscription(attachmentId);
      // Let the 100% state render before status flips to "Attached".
      await new Promise(resolve => setTimeout(resolve, 180));
      sessionAttachmentsStore.completeProcessing(attachmentId);
      if (hasCoverageWarning) {
        sessionAttachmentsStore.setProcessingStatus(attachmentId, {
          statusText: 'Attached (check transcript coverage)',
        });
      }
    } catch (err: any) {
      const msg = err?.message || String(err);
      console.error('[AttachmentsModal] Audio transcription failed', {
        attachmentId,
        fileName: file?.name,
        error: msg
      });
      troubleshootingStore.addEvent(
        'DICTATION_TRANSCRIBE_FAILED',
        'audio',
        `Audio attachment transcription failed: ${msg}`,
        'error',
        { attachmentId, fileName: file?.name }
      );
      setUploadError(`Transcription failed${msg ? `: ${msg}` : ''}`);
      sessionAttachmentsStore.setAudioProgress(attachmentId, {
        isTranscribing: false,
        progress: 0,
        status: 'Failed'
      });
      sessionAttachmentsStore.failProcessing(attachmentId, msg);
      const failure = summarizeUploadFailure(file?.name || attachmentId, msg);
      recordAttachmentFailureEvent(failure, 'processing', attachmentId);
      if (msg.toLowerCase().includes('session transcription model unavailable')) {
        setErrorPopup({
          fileName: file?.name || 'Audio attachment',
          error: msg
        });
      }
    } finally {
      inFlightAudioTranscriptionsRef.current.delete(attachmentId);
    }
  }, [sessionAttachmentsStore, recordAttachmentFailureEvent]);

  useEffect(() => {
    if (!isOpen) return;
    if (dictationStore.state.isSessionRecording) return;
    if (isDrainingAudioQueue) return;
    if (queuedAudioAttachmentIds.length === 0) return;

    let cancelled = false;
    setIsDrainingAudioQueue(true);

    (async () => {
      for (const attachmentId of queuedAudioAttachmentIds) {
        if (cancelled || dictationStore.state.isSessionRecording) break;
        const att = sessionAttachmentsStore.getAttachmentById(attachmentId) as any;
        const file = att?.file as File | undefined;
        if (!file) {
          sessionAttachmentsStore.failProcessing(attachmentId, 'Queued audio file is no longer available');
          continue;
        }
        if (att?.processingStatus?.status === 'completed' || att?.processingStatus?.status === 'failed') {
          continue;
        }
        await transcribeAttachmentAudio(attachmentId, file);
      }
      if (!cancelled) {
        setQueuedAudioAttachmentIds((pending) => pending.filter((id) => {
          const att = sessionAttachmentsStore.getAttachmentById(id) as any;
          return !!att?.processingStatus?.isProcessing && att?.processingStatus?.status !== 'completed';
        }));
      }
    })().finally(() => {
      setIsDrainingAudioQueue(false);
    });

    return () => {
      cancelled = true;
    };
  }, [
    isOpen,
    queuedAudioAttachmentIds,
    isDrainingAudioQueue,
    sessionAttachmentsStore,
    dictationStore.state.isSessionRecording,
    transcribeAttachmentAudio
  ]);

  // Define handleFiles function before useEffect
  const handleFiles = React.useCallback(async (files: FileList | File[] | null, source: 'dragdrop' | 'filepicker') => {
    if (!licenseStore.canUseFeature('attachments')) {
      setUploadError('Attachments are unavailable in the current test plan override.');
      return;
    }
    if (!files || files.length === 0) return;
    setUploadError(null);
    setShowUploadTroubleshootingLink(false);
    setFileTypeRejection(null);
    setIsUploading(true);

    // Check for unsupported file types
    const supportedTypes = ['.pdf', '.doc', '.docx', '.txt', '.md', '.rtf', '.csv', '.xls', '.xlsx', '.html', '.htm', '.mp3', '.wav', '.m4a', '.png', '.jpg', '.jpeg', '.tif', '.tiff'];
    const rejectedFiles: string[] = [];
    const validFiles: File[] = [];

    for (const file of Array.from(files)) {
      const ext = '.' + file.name.toLowerCase().split('.').pop();
      if (supportedTypes.includes(ext)) {
        validFiles.push(file);
      } else {
        rejectedFiles.push(file.name);
      }
    }

    if (rejectedFiles.length > 0) {
      setFileTypeRejection(`File type not supported: ${rejectedFiles.join(', ')}`);
      troubleshootingStore.addEvent(
        'ATTACHMENTS_UPLOAD_FAILED',
        'job',
        `Attachment upload blocked for unsupported file types: ${rejectedFiles.join(', ')}`,
        'warning',
        { fileNames: rejectedFiles, reason: 'unsupported_type' }
      );
    }

    if (validFiles.length === 0) {
      setIsUploading(false);
      return;
    }

    const failures: UploadFailureSummary[] = [];
    const targetNoteId = activeNoteId;

    for (const file of validFiles) {
      let createdAttachmentId: string | null = null;
      try {
        attachmentDebug(`[ATTACHMENT DEBUG] Starting upload for file: ${file.name}, size: ${file.size}, type: ${file.type}`);
        setUploadMessage(`Uploading and processing: ${file.name}`);
        
        const meta = await sidecarUpload(file);
        attachmentDebug(`[ATTACHMENT DEBUG] Upload prepared for ${file.name}, attachment ID: ${meta.id}`);
        createdAttachmentId = meta.id;

        // Mark as new for animation BEFORE adding to store
        setNewAttachmentIds(prev => new Set(prev.add(meta.id)));

        // Small delay to ensure animation state is set
        await new Promise(resolve => setTimeout(resolve, 16)); // One frame at 60fps

        // Now add to store - this will trigger re-render with animation class already set
        const att = await sessionAttachmentsStore.addPreparedAttachment(
          meta,
          file,
          uploadScope,
          'Evidence/RAG',
          'Facts',
          'All Templates',
          uploadScope === 'section' ? uploadSectionName : undefined,
          source,
          targetNoteId
        );
        attachmentDebug(`[ATTACHMENT DEBUG] Attachment added to store: ${att.id}, type: ${att.type}`);

        // Mark the attachment as pending immediately so Generate cannot race ahead
        // while the raw file upload and backend extraction are still in flight.
        sessionAttachmentsStore.setProcessingStatus(att.id, {
          isProcessing: true,
          status: 'pending',
          statusText: 'Uploading...'
        });

        // Remove animation class after animation completes
        setTimeout(() => {
          setNewAttachmentIds(prev => {
            const next = new Set(prev);
            next.delete(meta.id);
            return next;
          });
        }, 350);

        await sidecarUploadContent(meta.id, file);
        attachmentDebug(`[ATTACHMENT DEBUG] Content uploaded for ${meta.id}`);

        // Determine file type and start appropriate processing
        const lower = file.name.toLowerCase();
        const isAudio = supportedAudioMimes.includes(file.type.toLowerCase()) || supportedAudioExts.some(ext => lower.endsWith(ext));
        const isPdf = file.type.startsWith('application/pdf') || lower.endsWith('.pdf');
        const isWord = file.type.includes('word') || lower.endsWith('.doc') || lower.endsWith('.docx');
        const isSpreadsheet = file.type.includes('excel') || file.type.includes('spreadsheetml') || lower.endsWith('.xls') || lower.endsWith('.xlsx');
        const isCsv = file.type.includes('csv') || lower.endsWith('.csv');
        const isText = file.type.startsWith('text/') || lower.endsWith('.txt') || lower.endsWith('.md') || lower.endsWith('.rtf') || lower.endsWith('.html') || lower.endsWith('.htm');
        const isImage = file.type.startsWith('image/') || /\.(png|jpe?g|tiff?)$/.test(lower);
        const isProcessable = isPdf || isWord || isSpreadsheet || isCsv || isText || isAudio || isImage;

        attachmentDebug(`[ATTACHMENT DEBUG] File analysis for ${meta.id}: isAudio=${isAudio}, isProcessable=${isProcessable}, type=${file.type}`);

        if (isProcessable) {
          // Start processing status tracking
          attachmentDebug(`[ATTACHMENT DEBUG] Starting processing status tracking for ${att.id}`);
          sessionAttachmentsStore.startProcessing(att.id, isAudio ? 'Transcribing...' : 'Processing...');

          if (isAudio) {
            const queueStatus = dictationStore.state.isSessionRecording
              ? 'Queued: waiting for session recording to stop'
              : 'Queued for transcription';
            sessionAttachmentsStore.setAudioProgress(att.id, {
              isTranscribing: false,
              progress: 0,
              status: queueStatus
            });
            sessionAttachmentsStore.startProcessing(att.id, queueStatus);
            setQueuedAudioAttachmentIds((pending) => pending.includes(att.id) ? pending : [...pending, att.id]);
          } else {
            // For non-audio files, the backend will process them automatically
            // We'll poll for status updates
            attachmentDebug(`[ATTACHMENT DEBUG] Starting status polling for non-audio file: ${att.id}`);
            pollProcessingStatus(att.id);
          }
        } else {
          // For unsupported file types, mark as completed immediately
          attachmentDebug(`[ATTACHMENT DEBUG] Unsupported file type, marking as completed: ${att.id}`);
          sessionAttachmentsStore.completeProcessing(att.id);
        }
      } catch (e) {
        console.error(`[ATTACHMENT DEBUG] Upload failed for file: ${file.name}`, e);
        const failure = summarizeUploadFailure(file.name, e);
        failures.push(failure);
        recordAttachmentFailureEvent(failure, 'upload', createdAttachmentId || undefined);
        if (createdAttachmentId) {
          sessionAttachmentsStore.failProcessing(createdAttachmentId, failure.userReason);
        }
      }
    }

    if (failures.length > 0) {
      const failedNames = failures.map((f) => f.fileName);
      const firstReason = failures[0]?.userReason || 'Could not attach some files.';
      const list = failedNames.length <= 3
        ? failedNames.join(', ')
        : `${failedNames.slice(0, 3).join(', ')} +${failedNames.length - 3} more`;
      const prefix = failures.length === 1
        ? `1 file was not attached: ${list}.`
        : `${failures.length} files were not attached: ${list}.`;
      setUploadError(`${prefix} ${firstReason}`);
      setShowUploadTroubleshootingLink(shouldShowTroubleshootingLink(failures, validFiles.length));
    } else {
      setUploadError(null);
      setShowUploadTroubleshootingLink(false);
    }

    setUploadMessage(null);
    setIsUploading(false);
  }, [sessionAttachmentsStore, uploadScope, uploadSectionName, activeNoteId, transcribeAttachmentAudio, dictationStore.state.isSessionRecording, recordAttachmentFailureEvent, supportedAudioExts, supportedAudioMimes]);

  // Simplified drag and drop handling - only use local handlers
  React.useEffect(() => {
    if (!isOpen) {
      dragDepthRef.current = 0;
      windowDragDepthRef.current = 0;
      setIsDragOver(false);
      void sessionAttachmentsStore.releaseEligibleRawAttachmentData();
    }
  }, [isOpen, sessionAttachmentsStore]);

  // HTML5 drag and drop is handled by the existing event handlers below



  // Build section list from the active note's current template (show all sections)
  const sections = useMemo(() => {
    // Use ONLY the active note's template sections or the note's own sections.
    const tplKey = (activeNote as any)?.templateKey as string | undefined;
    if (tplKey) {
      const tpl = templateStore.getTemplateByKey(tplKey) as any;
      const base = (tpl?.sections || []) as any[];
      if (base.length) return base.map(s => ({ key: (s as any).key || (s as any).name, name: (s as any).title || (s as any).name || (s as any).key }));
    }
    const noteSecs = (activeNote as any)?.sections as any[] | undefined;
    if (Array.isArray(noteSecs) && noteSecs.length) {
      return noteSecs.map((s: any) => ({ key: s.key || s.name, name: s.title || s.name || s.key }));
    }
    return [];
  }, [activeNote?.templateKey, (activeNote as any)?.sections, templateStore.templates]);

  useEffect(() => {
    if (!isOpen) return;
    if (contextSectionKey) {
      setUploadScope('section');
      const match = sections.find(s => s.key === contextSectionKey);
      setUploadSectionName(match?.key || contextSectionKey);
    } else {
      setUploadScope('note');
      setUploadSectionName('');
    }
  }, [isOpen, contextSectionKey, sections]);


  const extractDroppedFiles = (dataTransfer: DataTransfer | null): FileList | null => {
    if (!dataTransfer) return null;
    const droppedFiles = dataTransfer.files;
    if (droppedFiles && droppedFiles.length > 0) {
      return droppedFiles;
    }

    const items = Array.from(dataTransfer.items ?? []);
    const fromItems = items
      .filter((item) => item.kind === 'file')
      .map((item) => item.getAsFile())
      .filter((file): file is File => !!file);
    if (fromItems.length === 0) return null;

    const dt = new DataTransfer();
    fromItems.forEach((file) => dt.items.add(file));
    return dt.files;
  };

  useEffect(() => {
    if (!isOpen) return;

    const getDragPayloadKind = (dataTransfer: DataTransfer | null): 'files' | 'unknown' | 'other' => {
      if (!dataTransfer) return 'unknown';
      if (dataTransfer.files && dataTransfer.files.length > 0) return 'files';
      if (Array.from(dataTransfer.items ?? []).some((item) => item.kind === 'file')) return 'files';
      const types = Array.from(dataTransfer.types ?? []);
      if (types.includes('Files')) return 'files';
      if (types.length === 0) return 'unknown';
      return 'other';
    };

    const hasLikelyExternalFileTypes = (dataTransfer: DataTransfer | null): boolean => {
      if (!dataTransfer) return true;
      const types = Array.from(dataTransfer.types ?? []);
      if (types.length === 0) return true;
      return types.some((type) =>
        type === 'Files' ||
        type === 'text/uri-list' ||
        type === 'public.file-url' ||
        type === 'public.url' ||
        type === 'com.apple.pasteboard.promised-file-url'
      );
    };

    const shouldHandleGlobalDrag = (event: DragEvent): boolean => {
      const payloadKind = getDragPayloadKind(event.dataTransfer);
      return payloadKind === 'files' || payloadKind === 'unknown' || hasLikelyExternalFileTypes(event.dataTransfer);
    };

    const onWindowDragEnter = (event: DragEvent) => {
      if (!shouldHandleGlobalDrag(event)) return;
      event.preventDefault();
      event.stopPropagation();
      windowDragDepthRef.current += 1;
      setIsDragOver(true);
    };

    const onWindowDragOver = (event: DragEvent) => {
      if (!shouldHandleGlobalDrag(event)) return;
      event.preventDefault();
      event.stopPropagation();
      if (event.dataTransfer) {
        event.dataTransfer.dropEffect = 'copy';
      }
      setIsDragOver(true);
    };

    const onWindowDragLeave = (event: DragEvent) => {
      if (!shouldHandleGlobalDrag(event)) return;
      event.preventDefault();
      event.stopPropagation();
      windowDragDepthRef.current = Math.max(0, windowDragDepthRef.current - 1);
      if (windowDragDepthRef.current === 0 && dragDepthRef.current === 0) {
        setIsDragOver(false);
      }
    };

    const onWindowDrop = (event: DragEvent) => {
      event.preventDefault();
      event.stopPropagation();
      windowDragDepthRef.current = 0;
      dragDepthRef.current = 0;
      setIsDragOver(false);
      if (Date.now() - lastNativeDropMsRef.current < 500) return;
      const files = extractDroppedFiles(event.dataTransfer);
      if (files && files.length > 0) {
        handleFiles(files, 'dragdrop');
      }
    };

    const dragCapture = { capture: true } as const;
    window.addEventListener('dragenter', onWindowDragEnter, dragCapture);
    window.addEventListener('dragover', onWindowDragOver, dragCapture);
    window.addEventListener('dragleave', onWindowDragLeave, dragCapture);
    window.addEventListener('drop', onWindowDrop, dragCapture);
    document.addEventListener('dragenter', onWindowDragEnter, dragCapture);
    document.addEventListener('dragover', onWindowDragOver, dragCapture);
    document.addEventListener('dragleave', onWindowDragLeave, dragCapture);
    document.addEventListener('drop', onWindowDrop, dragCapture);

    return () => {
      window.removeEventListener('dragenter', onWindowDragEnter, dragCapture);
      window.removeEventListener('dragover', onWindowDragOver, dragCapture);
      window.removeEventListener('dragleave', onWindowDragLeave, dragCapture);
      window.removeEventListener('drop', onWindowDrop, dragCapture);
      document.removeEventListener('dragenter', onWindowDragEnter, dragCapture);
      document.removeEventListener('dragover', onWindowDragOver, dragCapture);
      document.removeEventListener('dragleave', onWindowDragLeave, dragCapture);
      document.removeEventListener('drop', onWindowDrop, dragCapture);
      windowDragDepthRef.current = 0;
      dragDepthRef.current = 0;
      setIsDragOver(false);
    };
  }, [isOpen, handleFiles]);

  useEffect(() => {
    if (!isOpen) return;
    let active = true;
    let unlisten: (() => void) | null = null;
    let currentWindow: ReturnType<typeof getCurrentWindow> | null = null;
    try {
      currentWindow = getCurrentWindow();
    } catch (error) {
      console.warn('[AttachmentsModal] Current window unavailable for native drag/drop', error);
      return () => {
        active = false;
      };
    }

    currentWindow.onDragDropEvent((event) => {
      if (!active) return;
      const payload = event.payload;

      if (payload.type === 'enter' || payload.type === 'over') {
        setIsDragOver(true);
        return;
      }

      if (payload.type === 'leave') {
        setIsDragOver(false);
        return;
      }

      if (payload.type !== 'drop') return;
      setIsDragOver(false);
      const droppedPaths = payload.paths || [];
      lastNativeDropMsRef.current = Date.now();
      if (droppedPaths.length === 0) return;

      void (async () => {
        try {
          const nativeFiles = await readNativeFilesFromPaths(droppedPaths);

          if (nativeFiles.length === 0) return;
          await handleFiles(nativeFiles, 'dragdrop');
        } catch (error) {
          console.warn('[AttachmentsModal] Native drag/drop read failed', error);
          setUploadError('Dropped files could not be read. Please try file picker as fallback.');
        }
      })();
    }).then((dispose) => {
      if (!active) {
        dispose();
        return;
      }
      unlisten = dispose;
    }).catch((error) => {
      console.warn('[AttachmentsModal] Native drag/drop listener unavailable', error);
    });

    return () => {
      active = false;
      if (unlisten) unlisten();
    };
  }, [isOpen, handleFiles, readNativeFilesFromPaths]);

  const handleChooseFiles = React.useCallback(async () => {
    const bridgeReady = typeof window !== 'undefined'
      && Boolean((window as any).__TAURI_INTERNALS__ || (window as any).__TAURI__);

    if (bridgeReady) {
      try {
        const selection = await openDialogWithPrivacyGuard({
          multiple: true,
          filters: [
            {
              name: 'Supported attachments',
              extensions: ['pdf', 'doc', 'docx', 'txt', 'md', 'rtf', 'csv', 'xls', 'xlsx', 'html', 'htm', 'mp3', 'wav', 'm4a', 'png', 'jpg', 'jpeg', 'tif', 'tiff'],
            },
          ],
        });

        const selectedPaths = Array.isArray(selection)
          ? selection
          : (typeof selection === 'string' ? [selection] : []);
        if (selectedPaths.length === 0) return;

        const nativeFiles = await readNativeFilesFromPaths(selectedPaths);
        if (nativeFiles.length === 0) {
          setUploadError('Selected files could not be read.');
          return;
        }

        await handleFiles(nativeFiles, 'filepicker');
        return;
      } catch (error) {
        console.warn('[AttachmentsModal] Native file picker failed; falling back to HTML input', error);
      }
    }

    window.dispatchEvent(new CustomEvent('localscribe:file-picker-open'));
    const fileInput = fileInputRef.current;
    if (!fileInput) return;
    fileInput.value = '';
    fileInput.click();
  }, [handleFiles, readNativeFilesFromPaths]);

  const handleDragOver = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    e.dataTransfer.dropEffect = 'copy';
    setIsDragOver(true);
  };

  const handleDragEnter = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    dragDepthRef.current += 1;
    setIsDragOver(true);
  };

  const handleDragLeave = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();

    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
    if (dragDepthRef.current === 0) {
      setIsDragOver(false);
    }
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    dragDepthRef.current = 0;
    setIsDragOver(false);
    if (Date.now() - lastNativeDropMsRef.current < 500) return;

    const files = extractDroppedFiles(e.dataTransfer);
    if (files && files.length > 0) {
      handleFiles(files, 'dragdrop');
    }
  };

  if (!isOpen) return null;
  if (!licenseStore.canUseFeature('attachments')) {
    return null;
  }

  return (
    <div className="r-modal-overlay"
      onDragEnter={handleDragEnter}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
      style={{ zIndex: 9999 }}>
      {/* Debug info - removed for TypeScript compatibility */}
      <div className="r-modal attachments-modal"
        onDragEnter={handleDragEnter}
        onDragOver={handleDragOver}
        onDragLeave={handleDragLeave}
        onDrop={handleDrop}>
        <div className="modal-header">
          <h2>Attachments</h2>
          <button className="modal-close-btn" onClick={(e) => animatedCloseFromElement(e.currentTarget as HTMLElement, onClose)} aria-label="Close">
            <Icon name="x" size={16} aria-hidden />
          </button>
        </div>
        <div className={`modal-body ${isDragOver ? 'drag-over' : ''}`}
          onDragEnter={handleDragEnter}
          onDragOver={handleDragOver}
          onDragLeave={handleDragLeave}
          onDrop={handleDrop}>
          <div className={`uploader ${isDragOver ? 'drag-over' : ''} ${isUploading ? 'processing' : ''}`}
            onDragEnter={handleDragEnter}
            onDragOver={handleDragOver}
            onDragLeave={handleDragLeave}
            onDrop={handleDrop}>
            <div className="file-input-container">
              <input ref={fileInputRef} type="file" className="file-input" accept=".pdf,.doc,.docx,.txt,.md,.rtf,.csv,.xls,.xlsx,.html,.htm,.mp3,.wav,.m4a,.png,.jpg,.jpeg,.tif,.tiff"
                onClick={e => {
                  window.dispatchEvent(new CustomEvent('localscribe:file-picker-open'));
                  (e.currentTarget as HTMLInputElement).value = '';
                }}
                onChange={e => {
                  window.dispatchEvent(new CustomEvent('localscribe:file-picker-close'));
                  handleFiles(e.currentTarget.files, 'filepicker');
                }}
                multiple />
              <div className="file-input-label" onClick={() => { void handleChooseFiles(); }} data-help="Choose files to attach, or drag and drop files into this area.">
                <span className="upload-icon">[+]</span>
                <span>{isDragOver ? 'Drop files here' : 'Choose files or drag & drop'}</span>
                {isUploading && (<span style={{ color: 'var(--muted)' }}>{uploadMessage || 'Uploading...'}</span>)}
              </div>
            </div>
            <div className="upload-info">Files are processed locally in memory. No uploads are persisted.</div>
            <div className="upload-info" style={{ fontSize: 12, color: 'var(--muted)', marginTop: 6 }}>
              <span style={{ fontWeight: 600 }}>pdf:</span> pdf
              <span style={{ fontWeight: 600, marginLeft: 12 }}>word:</span> doc, docx
              <span style={{ fontWeight: 600, marginLeft: 12 }}>text:</span> txt, md, rtf, html, htm
              <span style={{ fontWeight: 600, marginLeft: 12 }}>data:</span> csv, xls, xlsx
              <span style={{ fontWeight: 600, marginLeft: 12 }}>audio:</span> wav, mp3, m4a
              <span style={{ fontWeight: 600, marginLeft: 12 }}>image:</span> png, jpg, tif
              <span
                style={{ marginLeft: 8, cursor: 'default', color: 'var(--color-text-muted)' }}
                title={
                  'Limits per type\n\nPDF: ~50 pages / ~25 MB (partial beyond)\nExcel: 100 rows × 100 columns per sheet (pagination available)\nCSV: 100 rows × 100 columns (pagination available)\nAudio: STT requires model availability\nImage: PNG, JPG or single-page TIFF, read on this computer (check the text for errors)\nLarge files may use Smart Retrieval for responsiveness.'
                }
              >
                <HelpCircle size={14} aria-hidden />
              </span>
            </div>
            <div className="upload-info" style={{ fontSize: 12, color: 'var(--muted)', marginTop: 6 }}>
              During active session recording, audio uploads are queued and auto-transcribed after recording stops. Text/docs/data upload immediately.
            </div>
            {uploadError && (
              <div style={{ marginTop: 8, color: 'var(--danger, #b00020)', fontSize: 12, whiteSpace: 'normal', maxHeight: 84, overflowY: 'auto' }}>
                <div>{uploadError}</div>
                {showUploadTroubleshootingLink && (
                  <button
                    type="button"
                    className="btn btn-secondary"
                    style={{ marginTop: 8, fontSize: 12, padding: '6px 10px' }}
                    onClick={() => {
                      window.dispatchEvent(new CustomEvent('open-settings-modal', {
                        detail: { tab: 'troubleshoot' }
                      }));
                    }}
                  >
                    Open Troubleshooting
                  </button>
                )}
              </div>
            )}
            {fileTypeRejection && (<div style={{ marginTop: 8, color: 'var(--danger, #b00020)', fontSize: 12 }}>{fileTypeRejection}</div>)}
          </div>

          <div className={`attachments-grid ${noteAttachments.length === 0 ? 'attachments-grid-empty' : ''}`}>
            <div className="attachments-grid-header">
              <div className="grid-header-include">Use</div>
              <div className="grid-header-name">File</div>
              <div className="grid-header-status">Status</div>
              <div className="grid-header-actions">Remove</div>
            </div>
            {noteAttachments.length > 0 ? (
              noteAttachments.map(att => {
                const status = getAttachmentStatus(att);
                const isIncluded = att.includeInContext !== false;

                return (
                  <div
                    key={att.id}
                    className={`attachment-row ${newAttachmentIds.has(att.id) ? 'attachment-entering' : ''} ${!isIncluded ? 'attachment-excluded' : ''} ${focusedAttachmentId === att.id ? 'attachment-focus-flash' : ''}`}
                  >
                    <div className="attachment-include">
                      <input
                        type="checkbox"
                        checked={isIncluded}
                        onChange={() => sessionAttachmentsStore.toggleIncludeInContext(att.id)}
                        title={isIncluded ? 'Using this file - click to skip' : 'Skipped - click to use'}
                        data-help="Include or skip this file during generation."
                        style={{ cursor: 'pointer', width: 16, height: 16 }}
                      />
                    </div>
                    <div className="attachment-name" onClick={() => openAttachmentDetail(att.id)} data-help="Open detailed view for this attachment.">
                      <div className="row-icon-view" aria-hidden>
                        <Icon name="eye" size={14} />
                      </div>
                      <div style={{ fontWeight: 400, fontSize: 13, opacity: isIncluded ? 1 : 0.5 }}>{getShortFileName(att.name)}</div>
                    </div>
                    <div className="attachment-status">
                      <div 
                        style={{ 
                          display: 'flex', 
                          alignItems: 'center', 
                          gap: '8px',
                          cursor: status.text === 'Failed' ? 'pointer' : 'default'
                        }}
                        onClick={() => {
                          if (status.text === 'Failed') {
                            const reason = getAttachmentFailureReason(att, status);
                            attachmentDebug(`[ATTACHMENT DEBUG] Showing error popup for ${att.id}: ${reason}`);
                            setErrorPopup({ fileName: att.name, error: reason });
                          }
                        }}
                      >
                        {status.icon && (
                          <div style={{ color: status.text === 'Failed' ? 'var(--danger)' : 'inherit', display: 'flex' }}>
                            <Icon name={status.icon} size={14} className={status.spin ? 'spinning' : ''} />
                          </div>
                        )}
                        <span style={{ 
                          fontSize: '12px', 
                          color: status.text === 'Failed' ? 'var(--danger)' : 'var(--color-text-muted)',
                          textDecoration: status.text === 'Failed' ? 'underline' : 'none'
                        }}>
                          {status.text}
                          {status.text === 'Failed' && (
                            <span style={{ fontSize: '10px', marginLeft: '4px' }}>(click for details)</span>
                          )}
                        </span>
                      </div>
                    </div>
                    <div className="attachment-actions">
                      <button className="remove-attachment-btn" title="Remove attachment" onClick={() => sessionAttachmentsStore.removeAttachment(att.id)} data-help="Remove this attachment from the session.">
                        <Icon name="trash-2" size={16} />
                      </button>
                    </div>
                  </div>
                );
              })
            ) : (
              <div className="empty-attachment-row">
                <div className="attachment-include"><span style={{ fontSize: 12, color: 'var(--color-text-muted)' }}>-</span></div>
                <div className="attachment-name"><div style={{ fontWeight: 500, color: 'var(--color-text-muted)' }}>No attachments yet</div></div>
                <div className="attachment-status"><span style={{ fontSize: 12, color: 'var(--color-text-muted)' }}>-</span></div>
                <div className="attachment-actions"><span style={{ fontSize: 12, color: 'var(--color-text-muted)' }}>-</span></div>
              </div>
            )}
          </div>

          {/* Attachment context summary - shows what will be sent to the model */}
          {noteAttachments.length > 0 && (() => {
            const attachmentsStillPreparing = noteAttachments.some((attachment) => isAttachmentStillPreparingContext(attachment));
            const gpuEnabled = modelSettingsStore.gpuLayers !== 0;
            const contextResult = attachmentsStillPreparing
              ? null
              : buildAttachmentContext(
                // Failed rows are not sent to the model, so they are not counted here either.
                noteAttachments.filter((attachment) => getAttachmentStatus(attachment).text !== 'Failed') as any,
                { gpuEnabled }
              );
            const isWarning = contextResult
              ? (
                contextResult.strategy === 'truncated' ||
                (contextResult.strategy === 'full' && contextResult.tokensUsed > contextResult.tokenCap * 0.5)
              )
              : false;
            return (
              <div
                className={`attachment-context-summary ${isWarning ? 'warning' : 'info'}`}
                style={{
                  marginTop: 12,
                  display: 'flex',
                  alignItems: 'center',
                  gap: 8
                }}
              >
                <Icon name={isWarning ? 'alert-triangle' : 'info'} size={16} />
                <span>
                  {attachmentsStillPreparing
                    ? 'Preparing attachment text and data before estimating what will be sent to the model...'
                    : contextResult?.summary}
                </span>
              </div>
            );
          })()}
        </div>
        <div className="modal-footer">
          <button className="btn btn-primary" onClick={onClose} data-help="Close attachments and return to the editor.">Close</button>
        </div>
      </div>
      
      {/* Error Popup Modal */}
      {errorPopup && (
        (() => {
          const guidance = getPopupFailureGuidance(errorPopup.error);
          return (
        <div className="modal-overlay" style={{ 
          position: 'fixed', 
          top: 0, 
          left: 0, 
          right: 0, 
          bottom: 0, 
          backgroundColor: 'rgba(0, 0, 0, 0.7)', 
          display: 'flex', 
          alignItems: 'center', 
          justifyContent: 'center',
          zIndex: 10000
        }}>
          <div className="r-modal" style={{ 
            maxWidth: '450px', 
            width: '90%',
            padding: '24px'
          }}>
            <div style={{ marginBottom: '20px', textAlign: 'center' }}>
              <div style={{ 
                width: '48px', 
                height: '48px', 
                backgroundColor: 'var(--color-warn-bg, rgba(245, 158, 11, 0.1))', 
                borderRadius: '50%', 
                display: 'flex', 
                alignItems: 'center', 
                justifyContent: 'center', 
                margin: '0 auto 12px auto',
                color: 'var(--color-warn)'
              }}>
                <Icon name="alert-triangle" size={24} />
              </div>
              <h3 style={{ margin: 0, color: 'var(--color-warn)', fontSize: '18px', fontWeight: '600' }}>File Cannot Be Processed</h3>
            </div>
            <div style={{ marginBottom: '12px', fontSize: '14px', fontWeight: '500', color: 'var(--color-text)' }}>
              File: {errorPopup.fileName}
            </div>
            <div style={{ 
              marginBottom: '24px', 
              fontSize: '15px', 
              lineHeight: '1.5',
              color: 'var(--color-text)',
              backgroundColor: 'var(--color-bg)',
              padding: '16px',
              borderRadius: '8px',
              border: '1px solid var(--color-border)'
            }}>
              <strong>{guidance.title}</strong><br/><br/>
              {guidance.body}
            </div>
            <div style={{ display: 'flex', justifyContent: 'center', gap: '8px', flexWrap: 'wrap' }}>
              {guidance.showTroubleshooting && (
                <button
                  className="btn btn-secondary"
                  onClick={() => {
                    setErrorPopup(null);
                    window.dispatchEvent(new CustomEvent('open-settings-modal', {
                      detail: { tab: 'troubleshoot' }
                    }));
                  }}
                  style={{
                    fontSize: '14px',
                    padding: '8px 18px'
                  }}
                >
                  Open Troubleshooting
                </button>
              )}
              {guidance.showDictationSettings && (
                <button
                  className="btn btn-secondary"
                  onClick={() => {
                    setErrorPopup(null);
                    window.dispatchEvent(new CustomEvent('open-settings-modal', {
                      detail: { tab: 'dictation' }
                    }));
                  }}
                  style={{
                    fontSize: '14px',
                    padding: '8px 18px'
                  }}
                >
                  Open Dictation Settings
                </button>
              )}
              <button 
                className="btn btn-primary" 
                onClick={() => setErrorPopup(null)}
                style={{ 
                  fontSize: '14px', 
                  padding: '8px 24px'
                }}
              >
                Got it
              </button>
            </div>
          </div>
        </div>
          );
        })()
      )}
    </div>
  );
});

export default AttachmentsModal;

