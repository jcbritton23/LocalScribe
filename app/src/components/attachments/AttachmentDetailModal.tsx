import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { observer } from 'mobx-react-lite';

import { runInAction } from 'mobx';

import { useSessionAttachmentsStore } from '../../stores/sessionAttachmentsStore';

import { useSessionStore } from '../../stores/sessionStore';

import { useMeasuresStore } from '../../stores/measuresStore';
import { dictationStore } from '../../stores/dictationStore';

import { Icon } from '../Icon';
import { AudioProgressBar } from '../AudioProgressBar';
import { ConfirmModal } from '../../modals/ConfirmModal';
import { useToast } from '../../contexts/ToastContext';

import { closeAttachmentDetail, type AttachmentDetailState, subscribeAttachmentDetail } from '../../lib/attachmentDetailBus';

import { fetchText, fetchFacts, fetchMeasures, fetchStatus, isMissingAttachmentStatus, pageImageUrl, pageThumbnailUrl, fetchPageCount, fetchPageText, getSidecarAuthToken, saveCorrectedImageText, discardImageTextCorrections } from '../../lib/api/attachments';
import { resolveAttachmentPageCount } from '../../lib/attachments/pageCountResolver';
import { downloadTranscriptText } from '../../utils/transcriptDownload';
import { cancelPictureReading, readPictureWithModel } from '../../services/pictureReading';

// Session Timer Component - displays shared timer from dictationStore
const SessionTimer = observer(() => {
  const formatTime = (seconds: number) => {
    const mins = Math.floor(seconds / 60);
    const secs = seconds % 60;
    return `${mins.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}`;
  };

  return (
    <div className="session-timer-inline-display">
      {formatTime(dictationStore.state.sessionRecordingTime)}
    </div>
  );
});



import { buildFactsHtml, normalizePageText, normalizeHtmlText } from '../../lib/text/factsFormat';
import { buildPageFingerprints, filterTableDuplicatesFromText } from '../../lib/text/deduplicateTableText';

import { MeasuresEditor } from '../MeasuresEditor';
import { type FlexibleTable } from '../../types/measures';


import '../../modals/AttachmentsModal.css';



export const AttachmentDetailModalHost: React.FC = observer(() => {

  const [st, setSt] = useState<AttachmentDetailState>({ isOpen: false, attachmentId: null });

  useEffect(() => subscribeAttachmentDetail(setSt), []);

  if (!st.isOpen) return null;

  return <AttachmentDetailModal attachmentId={st.attachmentId!} onClose={closeAttachmentDetail} />;

});



// NOTE: Dedup helpers (normalizeForComparison, extractTextFromMeasures, etc.)
// have been moved to ../../lib/text/deduplicateTableText.ts
// The shared module is used here and in attachmentsContextBuilder.ts.
function useAttachmentData(attachmentId: string) {
  const { showToast } = useToast();

  const sessionAttachmentsStore = useSessionAttachmentsStore();

  const measuresStore = useMeasuresStore();

  const sessionStore = useSessionStore();

  const [selectedPage, setSelectedPage] = useState<number>(1);

  const [factsFilterPage, setFactsFilterPage] = useState<number | null>(null);

  const [measuresProgress, setMeasuresProgress] = useState<{ count: number; status: string; totalPages: number | null; completedPages: number }>({
    count: 0,
    status: 'idle',
    totalPages: null,
    completedPages: 0
  });
  const att = sessionAttachmentsStore.getAttachmentById(attachmentId);

  const activeNoteId = sessionStore.activeNoteId;



  // Get measures from store

  const attachmentMeasures = measuresStore.getMeasures(attachmentId);

  const measuresData = attachmentMeasures?.editedRows || attachmentMeasures?.rows || [];

  const measuresLoadingState = attachmentMeasures?.loading || false;
  const cachedMeasuresPayload = ((att as any)?.measures && typeof (att as any).measures === 'object')
    ? (att as any).measures
    : null;
  const cachedMeasuresStatus = String(
    cachedMeasuresPayload?.status
    || (att as any)?.status?.measures_status
    || (att as any)?.status?.measuresStatus
    || ''
  ).toLowerCase();
  const cachedMeasuresProgress = (cachedMeasuresPayload?.progress && typeof cachedMeasuresPayload.progress === 'object')
    ? cachedMeasuresPayload.progress
    : null;
  const cachedMeasuresCompletedPages = typeof cachedMeasuresProgress?.completedPages === 'number'
    ? cachedMeasuresProgress.completedPages
    : Number(cachedMeasuresProgress?.completedPages) || 0;
  const cachedMeasuresTotalPagesRaw = cachedMeasuresProgress?.totalPages;
  const cachedMeasuresTotalPages = typeof cachedMeasuresTotalPagesRaw === 'number' || cachedMeasuresTotalPagesRaw === null
    ? cachedMeasuresTotalPagesRaw
    : cachedMeasuresTotalPagesRaw != null
      ? Number(cachedMeasuresTotalPagesRaw) || null
      : null;
  const measuresProgressLooksTerminal = useMemo(() => {
    if (measuresProgress.status === 'completed' || measuresProgress.status === 'failed') {
      return true;
    }
    const totalPages = measuresProgress.totalPages;
    if (typeof totalPages === 'number' && totalPages > 0 && measuresProgress.completedPages >= totalPages) {
      return true;
    }
    if (cachedMeasuresStatus === 'completed' || cachedMeasuresStatus === 'failed') {
      return true;
    }
    if (
      typeof cachedMeasuresTotalPages === 'number'
      && cachedMeasuresTotalPages > 0
      && cachedMeasuresCompletedPages >= cachedMeasuresTotalPages
    ) {
      return true;
    }
    return false;
  }, [
    cachedMeasuresCompletedPages,
    cachedMeasuresStatus,
    cachedMeasuresTotalPages,
    measuresProgress.completedPages,
    measuresProgress.status,
    measuresProgress.totalPages,
  ]);
  const measuresLoadingEffective = measuresLoadingState && !measuresProgressLooksTerminal;

  useEffect(() => {
    const debugEnabled = (globalThis as any).__LS_DEBUG_ATTACHMENTS === true || localStorage.getItem('lsDebugAttachments') === '1';
    const hasRows = Array.isArray(measuresData) && measuresData.length > 0;
    const terminalStatus = measuresProgressLooksTerminal;

    if (debugEnabled) {
      console.info('[ATTACHMENTS DEBUG] Data tab loading state snapshot', {
        attachmentId,
        hasRows,
        rowCount: Array.isArray(measuresData) ? measuresData.length : 0,
        measuresLoadingState,
        measuresLoadingEffective,
        measuresProgress,
        cachedMeasuresStatus,
        cachedMeasuresProgress,
      });
    }

    if (hasRows && terminalStatus && measuresLoadingState) {
      if (debugEnabled) {
        console.warn('[ATTACHMENTS DEBUG] Force-clearing stale measures loading state after terminal result', {
          attachmentId,
          rowCount: measuresData.length,
          measuresProgress,
          cachedMeasuresStatus,
          cachedMeasuresProgress,
        });
      }
      measuresStore.setLoading(attachmentId, false);
    }
  }, [
    attachmentId,
    cachedMeasuresProgress,
    cachedMeasuresStatus,
    measuresData,
    measuresLoadingEffective,
    measuresLoadingState,
    measuresProgress,
    measuresProgressLooksTerminal,
    measuresStore,
  ]);

  useEffect(() => {
    if (!measuresLoadingEffective && Array.isArray(measuresData) && measuresData.length > 0) {
      setMeasuresProgress(prev => ({
        ...prev,
        count: measuresData.length,
        status: prev.status === 'idle' ? 'completed' : prev.status
      }));
    }
  }, [measuresLoadingEffective, measuresData.length]);

  const [factsDraftText, setFactsDraftText] = useState<string>('');

  const [pageTextLoading, setPageTextLoading] = useState<boolean>(false);

  const [loadedPages, setLoadedPages] = useState<Set<number>>(new Set());

  const [loadingQueue, setLoadingQueue] = useState<number[]>([]);
  const [thumbVersion, setThumbVersion] = useState<number>(0);
  const [attachmentRenderBlocked, setAttachmentRenderBlocked] = useState<boolean>(false);

  const factsEditorRef = useRef<HTMLDivElement | null>(null);
  const [isNotesEditing, setIsNotesEditing] = useState<boolean>(false);
  const [originalHtml, setOriginalHtml] = useState<string>('');

  const suppressHtmlSyncRef = useRef<boolean>(false);
  const justSavedRef = useRef<boolean>(false);

  // Reset editing state when page changes
  useEffect(() => {
    setIsNotesEditing(false);
  }, [selectedPage]);


  const draftDirtyRef = useRef<boolean>(false);

  const lastMeasuresFetchRef = useRef<string | null>(null);
  const exhaustedMeasuresFetchKeysRef = useRef<Set<string>>(new Set());
  const activeMeasuresRunRef = useRef(0);
  const rehydrateAttemptedRef = useRef<Record<string, boolean>>({});

  const formatted = useMemo(() => buildFactsHtml(factsDraftText || ''), [factsDraftText]);



  // Robust detected kind from status/mime/extension

  const detectedKind = useMemo(() => {

    const stKind = (att && (att as any).status && (att as any).status.detectedType) ? (att as any).status.detectedType as string : undefined;

    if (stKind) return stKind;

    const mime = ((att as any)?.mime || '').toLowerCase();

    const name = (att?.name || '').toLowerCase();

    if (mime.includes('application/pdf') || name.endsWith('.pdf')) return 'pdf';

    if (mime.includes('wordprocessingml') || mime.includes('msword') || name.endsWith('.doc') || name.endsWith('.docx')) return 'docx';

    if (mime.includes('spreadsheetml') || mime.includes('ms-excel') || name.endsWith('.xls') || name.endsWith('.xlsx')) return 'excel';

    if (mime.includes('text/html') || name.endsWith('.html') || name.endsWith('.htm')) return 'html';

    if (name.endsWith('.csv') || mime.includes('text/csv')) return 'csv';

    if (mime.startsWith('text/') || name.endsWith('.txt') || name.endsWith('.md')) return 'txt';

    if (mime.startsWith('image/') || name.match(/\.(png|jpg|jpeg|tif|tiff|gif|bmp|webp)$/)) return 'image';

    if (mime.startsWith('audio/')) return 'audio';

    return 'unknown';

  }, [(att as any)?.status, att?.type, att?.name, (att as any)?.mime]);



  const dataFingerprintsForPage = useMemo(() => {
    return buildPageFingerprints(measuresData, [], selectedPage);
  }, [measuresData, selectedPage, detectedKind, att]);



  const [remotePageCount, setRemotePageCount] = useState<number | null>(null);
  const logPdfDebug = useCallback((event: string, extra?: Record<string, unknown>) => {
    if (!att) return;
    const mime = ((att as any)?.mime || att.type || '').toLowerCase();
    const name = (att?.name || '').toLowerCase();
    const isPdf = detectedKind === 'pdf' || mime.includes('pdf') || name.endsWith('.pdf');
    if (!isPdf) return;
    console.info('[PDF DEBUG]', {
      event,
      attachmentId: att.id,
      selectedPage,
      thumbVersion,
      processingStatus: (att as any)?.processingStatus?.status,
      textStatus: (att as any)?.status?.textStatus,
      measuresStatus: (att as any)?.status?.measures_status || (att as any)?.status?.measuresStatus,
      ...extra,
    });
  }, [att, detectedKind, selectedPage, thumbVersion]);

  const tryRehydrateAttachment = useCallback(async (): Promise<boolean> => {
    if (!att) return false;
    if (!sessionAttachmentsStore.hasRawSource(att.id)) {
      logPdfDebug('rehydrate_skipped_source_released');
      return false;
    }
    const key = att.id;
    if (rehydrateAttemptedRef.current[key]) {
      logPdfDebug('rehydrate_skipped_already_attempted');
      return false;
    }
    rehydrateAttemptedRef.current[key] = true;
    logPdfDebug('rehydrate_start');
    const ok = await sessionAttachmentsStore.rehydrateAttachmentInSidecar(key);
    if (ok) {
      setThumbVersion((v) => v + 1);
      logPdfDebug('rehydrate_success');
    } else {
      logPdfDebug('rehydrate_failed');
    }
    return ok;
  }, [att, logPdfDebug, sessionAttachmentsStore]);

  const recoverAttachmentThumbnail = useCallback(async (): Promise<void> => {
    logPdfDebug('thumbnail_recovery_start');
    if (!att?.id || !sessionAttachmentsStore.hasRawSource(att.id)) {
      logPdfDebug('thumbnail_recovery_skipped_source_released');
      setAttachmentRenderBlocked(true);
      return;
    }
    const processingState = String((att as any)?.processingStatus?.status || '').toLowerCase();
    const textState = String((att as any)?.status?.textStatus || '').toLowerCase();
    const measuresState = String((att as any)?.status?.measures_status || (att as any)?.status?.measuresStatus || '').toLowerCase();
    const isStillProcessing =
      processingState === 'processing'
      || processingState === 'pending'
      || textState === 'pending'
      || textState === 'processing'
      || measuresState === 'pending'
      || measuresState === 'queued'
      || measuresState === 'processing';
    if (isStillProcessing) {
      logPdfDebug('thumbnail_recovery_deferred_while_processing', {
        processingState,
        textState,
        measuresState,
      });
      return;
    }
    setAttachmentRenderBlocked(true);
    const ok = await tryRehydrateAttachment();
    if (!ok && att?.id) {
      logPdfDebug('thumbnail_recovery_failed_nonfatal');
    }
    setAttachmentRenderBlocked(!ok);
    if (ok) {
      logPdfDebug('thumbnail_recovery_success');
    }
  }, [att?.id, logPdfDebug, sessionAttachmentsStore, tryRehydrateAttachment]);

  useEffect(() => {
    if (!att?.id) return;
    rehydrateAttemptedRef.current[att.id] = false;
    setThumbVersion(0);
    setAttachmentRenderBlocked(false);
  }, [att?.id]);



  // Calculate pages count based on file type and available text

  const pagesCount = useMemo(() => {
    const textData = (att as any)?.text;
    const textByPageCount = textData?.byPage ? Object.keys(textData.byPage).length : 0;
    const resolved = resolveAttachmentPageCount({
      hasAttachment: Boolean(att),
      detectedKind: detectedKind || (att?.type || ''),
      remotePageCount,
      textByPageCount,
    });
    return resolved.count;
  }, [att, detectedKind, (att as any)?.text?.byPage, remotePageCount]);

  const thumbnailRenderDeferred = useMemo(() => {
    if (!att?.id) return false;
    if (sessionAttachmentsStore.hasThumbnailCache(att.id)) return false;
    if (!sessionAttachmentsStore.hasRawSource(att.id)) return false;
    const processingState = String((att as any)?.processingStatus?.status || '').toLowerCase();
    const textState = String((att as any)?.status?.textStatus || '').toLowerCase();
    const measuresState = String((att as any)?.status?.measures_status || (att as any)?.status?.measuresStatus || '').toLowerCase();
    return (
      processingState === 'pending'
      || processingState === 'processing'
      || textState === 'pending'
      || textState === 'processing'
      || measuresState === 'pending'
      || measuresState === 'queued'
      || measuresState === 'processing'
    );
  }, [
    att?.id,
    sessionAttachmentsStore,
    (att as any)?.processingStatus?.status,
    (att as any)?.status?.textStatus,
    (att as any)?.status?.measures_status,
    (att as any)?.status?.measuresStatus,
  ]);



  // Probe accurate page count from sidecar for all types

  useEffect(() => {

    if (!att) { setRemotePageCount(null); return; }
    const mime = ((att as any)?.mime || '').toLowerCase();
    const name = (att?.name || '').toLowerCase();
    const kind = (detectedKind || '').toLowerCase();
    const isAudio = (kind === 'audio' || mime.startsWith('audio/'));
    const isSessionTxt = (mime === 'text/plain' || kind === 'txt' || kind === 'unknown') &&
      name.startsWith('session recording');
    if (isAudio || isSessionTxt) {
      setRemotePageCount(1);
      return;
    }

    (async () => {
      const maxAttempts = kind === 'pdf' ? 8 : 4;
      for (let attempt = 1; attempt <= maxAttempts; attempt++) {
        try {
          const n = await fetchPageCount(att.id);
          if (typeof n === 'number' && n > 0) {
            setRemotePageCount(n);
            return;
          }
          if (attempt === 1) {
            const rehydrated = await tryRehydrateAttachment();
            if (rehydrated) {
              const retryCount = await fetchPageCount(att.id);
              if (typeof retryCount === 'number' && retryCount > 0) {
                setRemotePageCount(retryCount);
                return;
              }
            }
          }
        } catch {
          // ignore and retry for PDF
        }
        if (attempt < maxAttempts) {
          await new Promise(res => setTimeout(res, 350 * attempt));
        }
      }
    })();

  }, [attachmentId, att?.id, (att as any)?.text?.charCount, (att as any)?.status?.textStatus, detectedKind, tryRehydrateAttachment]);



  // Fetch measures for ALL file types that have text content

  useEffect(() => {

    if (!att) {

      measuresStore.clearAttachmentMeasures(attachmentId);

      lastMeasuresFetchRef.current = null;
      exhaustedMeasuresFetchKeysRef.current.clear();

      return;

    }


    // Skip measures for audio attachments and session transcripts - they don't have table data
    const mime = ((att as any)?.mime || '').toLowerCase();
    const name = (att?.name || '').toLowerCase();
    const kind = (detectedKind || '').toLowerCase();

    const isAudio = (kind === 'audio' || mime.startsWith('audio/'));
    const isSessionTxt = (mime === 'text/plain' || kind === 'txt' || kind === 'unknown') &&
      name.startsWith('session recording');

    if (isAudio || isSessionTxt) {
      measuresStore.clearAttachmentMeasures(attachmentId);
      return;
    }

    if (!['pdf', 'excel', 'csv', 'docx', 'html', 'txt'].includes(detectedKind)) {
      measuresStore.clearAttachmentMeasures(attachmentId);
      return;
    }

    const existing = attachmentMeasures;

    if (existing?.loading && !measuresProgressLooksTerminal) {

      return;

    }



    const hasMeasures = !!existing && (existing.editedRows.length > 0 || existing.rows.length > 0);

    if (hasMeasures) {

      return;

    }



    const textData = (att as any)?.text;

    const charCount = typeof textData?.charCount === 'number' ? textData.charCount : null;

    const byPageCount = textData?.byPage ? Object.keys(textData.byPage).length : null;

    const textAvailable = !!((charCount && charCount > 0) || (byPageCount && byPageCount > 0));

    // Data-only attachments (e.g., Excel/CSV) do not have meaningful "text" pages.
    // Allow fetching tables/measures even when text is empty.
    const canSkipTextGate = detectedKind === 'pdf' || detectedKind === 'excel' || detectedKind === 'csv' || detectedKind === 'docx' || detectedKind === 'html';



    if (!textAvailable && !canSkipTextGate) {
      return;
    }



    const textKey = textAvailable

      ? `char:${charCount ?? 0}|pages:${byPageCount ?? 0}`

      : 'no-text';

    const fetchKey = `${attachmentId}|${textKey}|${detectedKind}`;

    const debugEnabled = (globalThis as any).__LS_DEBUG_ATTACHMENTS === true || localStorage.getItem('lsDebugAttachments') === '1';

    const isSpreadsheetAttachment = detectedKind === 'excel' || detectedKind === 'csv';

    const existingMeasureRows = Array.isArray(attachmentMeasures?.rows)
      ? attachmentMeasures.rows.length
      : Array.isArray(attachmentMeasures?.editedRows)
        ? attachmentMeasures.editedRows.length
        : 0;

    const spreadsheetFetchExhausted = isSpreadsheetAttachment && exhaustedMeasuresFetchKeysRef.current.has(fetchKey);

    if (spreadsheetFetchExhausted && existingMeasureRows === 0) {
      if (debugEnabled) {
        console.warn('[ATTACHMENTS DEBUG] Skipping exhausted spreadsheet fetchKey', {
          attachmentId,
          detectedKind,
          fetchKey
        });
      }
      return;
    }



    if (lastMeasuresFetchRef.current === fetchKey && !(isSpreadsheetAttachment && existingMeasureRows === 0)) {

      if (debugEnabled) {
        console.info('[ATTACHMENTS DEBUG] Skipping measures fetch due to unchanged fetchKey', {
          attachmentId,
          detectedKind,
          fetchKey,
          existingMeasureRows
        });
      }

      return;

    }



    lastMeasuresFetchRef.current = fetchKey;

    const runId = ++activeMeasuresRunRef.current;



    const loadMeasures = async () => {

      const isStaleRun = () => activeMeasuresRunRef.current !== runId;

      measuresStore.setLoading(attachmentId, true);
      setMeasuresProgress({ count: 0, status: 'processing', totalPages: null, completedPages: 0 });

      let receivedAnyRows = false;


      const maxAttempts = 180;

      for (let attempt = 1; attempt <= maxAttempts; attempt++) {

        if (isStaleRun()) {
          return;
        }

        try {

          const data = await fetchMeasures(att.id, false);

          if (isStaleRun()) {
            return;
          }

          if (debugEnabled) {
            console.info('[ATTACHMENTS DEBUG] AttachmentDetailModal measures fetch attempt', {
              attachmentId,
              detectedKind,
              attempt,
              fetchKey,
              hasData: !!data,
              rowCount: Array.isArray(data?.rows) ? data.rows.length : null,
              status: data?.status,
              partial: data?.partial
            });
          }

          if (!data && attempt === 1) {
            await tryRehydrateAttachment();
            if (isStaleRun()) {
              return;
            }
            continue;
          }

          if (data && Array.isArray(data.rows)) {
            if (isStaleRun()) {
              return;
            }
            receivedAnyRows = receivedAnyRows || data.rows.length > 0;
            sessionAttachmentsStore.setAttachmentMeasures(att.id, data);
            measuresStore.setMeasures(attachmentId, data.rows || [], activeNoteId || undefined);
            setMeasuresProgress({
              count: data.rows.length,
              status: (data.status || (data.partial ? 'processing' : 'completed')).toLowerCase(),
              totalPages: data.progress?.totalPages ?? null,
              completedPages: data.progress?.completedPages ?? 0
            });
            const stillProcessing =
              data.partial ||
              data.status === 'processing' ||
              data.status === 'queued' ||
              data.status === 'pending';

            if (debugEnabled) {
              console.info('[ATTACHMENTS DEBUG] Measures fetch terminal evaluation', {
                attachmentId,
                attempt,
                rowCount: data.rows.length,
                status: data.status,
                partial: data.partial,
                progress: data.progress,
                stillProcessing,
              });
            }
            const shouldVerifyTerminalStatus =
              !receivedAnyRows &&
              stillProcessing &&
              attempt >= 3 &&
              (attempt % 3 === 0);

            const shouldRetryEmptySpreadsheet =
              isSpreadsheetAttachment &&
              data.rows.length === 0 &&
              stillProcessing &&
              attempt < 6;

            if (shouldRetryEmptySpreadsheet) {
              if (debugEnabled) {
                console.warn('[ATTACHMENTS DEBUG] Retrying empty spreadsheet measures response', {
                  attachmentId,
                  detectedKind,
                  attempt,
                  status: data.status,
                  partial: data.partial
                });
              }
              measuresStore.setLoading(attachmentId, true);
              await new Promise(res => setTimeout(res, 500));
              if (isStaleRun()) {
                return;
              }
              continue;
            }

            if (shouldVerifyTerminalStatus) {
              const latestStatus = await fetchStatus(att.id).catch(() => null);
              if (isStaleRun()) {
                return;
              }
              if (isMissingAttachmentStatus(latestStatus)) {
                const lostMessage = latestStatus?.textError || 'Attachment state was lost after the sidecar restarted. Reopen or reattach the file to continue.';
                logPdfDebug('measures_status_missing_attachment', {
                  latestStatus,
                  attempt,
                });
                if (data.rows.length > 0) {
                  measuresStore.setLoading(attachmentId, false);
                  setMeasuresProgress({
                    count: data.rows.length,
                    status: 'completed',
                    totalPages: data.progress?.totalPages ?? null,
                    completedPages: data.progress?.completedPages ?? 0,
                  });
                  return;
                }
                sessionAttachmentsStore.setAttachmentStatus(att.id, latestStatus);
                sessionAttachmentsStore.failProcessing(att.id, lostMessage);
                measuresStore.setLoading(attachmentId, false);
                setMeasuresProgress({
                  count: 0,
                  status: 'failed',
                  totalPages: null,
                  completedPages: 0,
                });
                setAttachmentRenderBlocked(true);
                return;
              }
              const measuresStatus = latestStatus?.measures_status || latestStatus?.measuresStatus;
              if (measuresStatus === 'completed' || measuresStatus === 'failed') {
                exhaustedMeasuresFetchKeysRef.current.add(fetchKey);
                sessionAttachmentsStore.setAttachmentMeasures(att.id, {
                  rows: data.rows || [],
                  computedAt: new Date().toISOString(),
                  count: Array.isArray(data.rows) ? data.rows.length : 0,
                  status: measuresStatus,
                  progress: data.progress,
                  error: data.error ?? null,
                });
                measuresStore.setMeasures(attachmentId, data.rows || [], activeNoteId || undefined);
                setMeasuresProgress({
                  count: Array.isArray(data.rows) ? data.rows.length : 0,
                  status: measuresStatus,
                  totalPages: data.progress?.totalPages ?? null,
                  completedPages: data.progress?.completedPages ?? 0,
                });
                measuresStore.setLoading(attachmentId, false);
                return;
              }
            }

            if (!stillProcessing) {
              if (data.status === 'failed') {
                const failedMessage = data.error || 'Structured data extraction failed.';
                logPdfDebug('measures_fetch_failed_terminal', {
                  attempt,
                  failedMessage,
                  rowCount: data.rows.length,
                });
                if (data.rows.length === 0) {
                  sessionAttachmentsStore.failProcessing(att.id, failedMessage);
                }
                if (data.rows.length === 0 && (failedMessage.toLowerCase().includes('sidecar restarted') || failedMessage.toLowerCase().includes('reattach'))) {
                  setAttachmentRenderBlocked(true);
                }
              }
              if (data.rows.length === 0 && isSpreadsheetAttachment) {
                exhaustedMeasuresFetchKeysRef.current.add(fetchKey);
              }
              measuresStore.setLoading(attachmentId, false);
              return;
            }

            measuresStore.setLoading(attachmentId, true);
            await new Promise(res => setTimeout(res, 1000));
            if (isStaleRun()) {
              return;
            }
            continue;

          }

        } catch (error) {
          console.warn(`Measures fetch failed (attempt ${attempt}/${maxAttempts})`, error);
          logPdfDebug('measures_fetch_exception', {
            attempt,
            error: error instanceof Error ? error.message : String(error),
          });
          if (attempt === 1) {
            await tryRehydrateAttachment();
            if (isStaleRun()) {
              return;
            }
          }

        }

        if (attempt < maxAttempts) await new Promise(res => setTimeout(res, 1000));
        if (isStaleRun()) {
          return;
        }

      }



      if (isStaleRun()) {
        return;
      }

      if (!receivedAnyRows) {
        const failureMessage = 'Structured data extraction did not complete. Reopen or reattach the file to retry.';
        logPdfDebug('measures_fetch_exhausted_no_rows', { fetchKey, failureMessage });
        if (isSpreadsheetAttachment) {
          exhaustedMeasuresFetchKeysRef.current.add(fetchKey);
        }
        sessionAttachmentsStore.setAttachmentMeasures(att.id, {
          rows: [],
          computedAt: new Date().toISOString(),
          count: 0,
          status: 'failed',
          error: failureMessage,
        });
        sessionAttachmentsStore.failProcessing(att.id, failureMessage);
        measuresStore.setMeasures(attachmentId, [], activeNoteId || undefined);
        setMeasuresProgress(prev => ({ ...prev, status: 'failed' }));
        if (debugEnabled) {
          console.warn('[ATTACHMENTS DEBUG] Measures fetch finished with no rows', {
            attachmentId,
            detectedKind,
            fetchKey,
            maxAttemptsReached: true
          });
        }
      }
      measuresStore.setLoading(attachmentId, false);

    };

    void loadMeasures();

    return () => {
      if (activeMeasuresRunRef.current === runId) {
        activeMeasuresRunRef.current += 1;
      }
    };

  }, [

    attachmentId,

    detectedKind,

    measuresStore,

    (att as any)?.text?.charCount,

    Object.keys((att as any)?.text?.byPage || {}).length,

    tryRehydrateAttachment

  ]);

  useEffect(() => {

    if (!att) return;

    const fileType = detectedKind || (att?.type || '');

    const mime = (att as any)?.mime || (att?.type || '');

    // No external page probe; rely on extracted text to drive preview rail as before

    const wantText = (

      fileType === 'pdf' || fileType === 'docx' || fileType === 'csv' || fileType === 'excel' || fileType === 'txt' || fileType === 'image' || fileType === 'html' ||

      fileType === 'application/pdf' ||

      fileType.startsWith('text/') ||

      fileType.includes('word') ||

      fileType.includes('wordprocessingml') ||

      fileType.includes('spreadsheetml') ||

      fileType.includes('ms-excel') ||

      fileType.startsWith('image/') ||

      mime === 'application/pdf' ||

      mime.startsWith('text/') ||

      mime.includes('word') ||

      mime.includes('wordprocessingml') ||

      mime.includes('spreadsheetml') ||

      mime.includes('ms-excel') ||

      mime.startsWith('image/') ||

      mime === 'text/html'

    );

    const existingByPage = (att as any)?.text?.byPage;
    const existingPageCount = existingByPage ? Object.keys(existingByPage).length : 0;
    const shouldRefreshLowPageCount = detectedKind === 'docx' && existingPageCount <= 1;

    if (wantText && (!(att as any).text || shouldRefreshLowPageCount)) {

      (async () => {

        const t = await fetchText(att.id);

        if (t) {

          const pageNumbers = Object.keys(t.byPage).map(Number).sort((a, b) => a - b);
          void pageNumbers;

          sessionAttachmentsStore.setAttachmentText(att.id, t);

        }

      })();

    }

    // Ensure facts array is initialized/fetched so Notes loading gate can resolve.
    if (!Array.isArray((att as any).facts)) {
      const isSessionTranscriptAttachment = typeof att.id === 'string' && att.id.startsWith('session-attachment-');
      if (isSessionTranscriptAttachment) {
        sessionAttachmentsStore.setAttachmentFacts(att.id, [] as any);
        return;
      }
      (async () => {
        try {
          const srv = await fetchFacts(att.id);
          const nextFacts = Array.isArray(srv?.facts) ? srv!.facts : [];
          sessionAttachmentsStore.setAttachmentFacts(att.id, nextFacts as any);
        } catch (error) {
          console.warn('[ATTACHMENTS DEBUG] Failed to fetch facts; defaulting to empty facts array', {
            attachmentId: att.id,
            error
          });
          sessionAttachmentsStore.setAttachmentFacts(att.id, [] as any);
        }
      })();
    }

    const kind = (detectedKind || '').toLowerCase();
    const normalizedMime = (mime || '').toLowerCase();
    const normalizedName = (att?.name || '').toLowerCase();
    const isAudio = (kind === 'audio' || normalizedMime.startsWith('audio/'));
    const isSessionTxt = (normalizedMime === 'text/plain' || kind === 'txt' || kind === 'unknown') &&
      normalizedName.startsWith('session recording');

    if (isAudio || isSessionTxt) {
      return;
    }

    (async () => {

      let st = await fetchStatus(att.id).catch(() => null);
      if (!st) {
        const rehydrated = await tryRehydrateAttachment();
        if (rehydrated) {
          st = await fetchStatus(att.id).catch(() => null);
        }
      }

      if (st) runInAction(() => { (att as any).status = st; });

    })();

  }, [attachmentId, (att as any)?.text?.charCount, detectedKind, sessionAttachmentsStore, tryRehydrateAttachment]);



  // Ensure per-page text is available for PDF pages (keeps Notes preview accurate)

  // This now only handles immediate loading for the current page if not in sequential queue

  useEffect(() => {

    if (!att) return;

    if (detectedKind !== 'pdf') return;



    // Check if we already have text for this page

    const existingText = (att as any).text?.byPage?.[selectedPage];

    if (existingText && existingText.trim().length > 0) {
      setLoadedPages(prev => {
        const next = new Set(prev);
        next.add(selectedPage);
        return next;
      });

      return;

    }



    setPageTextLoading(true);



    (async () => {

      try {

        let res = await fetchPageText(att.id, selectedPage);
        if ((!res || typeof res.text !== 'string') && await tryRehydrateAttachment()) {
          res = await fetchPageText(att.id, selectedPage);
        }

        if (res && typeof res.text === 'string') {

          sessionAttachmentsStore.updateAttachmentPageText(att.id, selectedPage, res.text);
          setLoadedPages(prev => {
            const next = new Set(prev);
            next.add(selectedPage);
            return next;
          });

        }

      } catch (error) {

        // Silently fail for page text
        await tryRehydrateAttachment();

      } finally {

        setPageTextLoading(false);

      }

    })();

  }, [attachmentId, selectedPage, detectedKind, att, tryRehydrateAttachment]);



  // Simplified page loading - only load current page and next few pages

  useEffect(() => {

    if (!att || detectedKind !== 'pdf') return;



    const totalPages = pagesCount;

    if (totalPages <= 0) return;



    // Load only lookahead pages here; selected page is fetched by the primary effect above.
    const pagesToLoad = [selectedPage + 1, selectedPage + 2].filter(p => p <= totalPages);



    const loadPages = async () => {

      for (const pageNum of pagesToLoad) {

        const existingText = (att as any).text?.byPage?.[pageNum];

        if (existingText && existingText.trim().length > 0) continue;



        try {

          let res = await fetchPageText(att.id, pageNum);
          if ((!res || typeof res.text !== 'string') && await tryRehydrateAttachment()) {
            res = await fetchPageText(att.id, pageNum);
          }

          if (res && typeof res.text === 'string') {

            sessionAttachmentsStore.updateAttachmentPageText(att.id, pageNum, res.text);
            setLoadedPages(prev => {
              const next = new Set(prev);
              next.add(pageNum);
              return next;
            });

          }

        } catch (error) {

          // Silently fail for background loading
          await tryRehydrateAttachment();

        }

      }

    };



    loadPages();

  }, [att, detectedKind, selectedPage, pagesCount, sessionAttachmentsStore, tryRehydrateAttachment]);



  // React to async arrival of facts data (but don't handle page changes here to avoid loops)

  useEffect(() => {

    // This effect only runs when facts data changes, not on page changes

    // Page changes are handled by the separate effect above

  }, [(att as any)?.facts]);



  // Handle initial load and page changes - separate from the main effect to avoid loops

  useEffect(() => {



    if (!att) {



      if (!draftDirtyRef.current) {



        setFactsDraftText('');



      }



      return;



    }



    if (draftDirtyRef.current) {
      return;
    }

    if (justSavedRef.current) {
      return;
    }



    // Load facts for current page



    const base = (att as any).facts as Array<{ id: string; text: string; group?: string | null }> | undefined;



    const group = `Page ${selectedPage}`;



    if (base && base.length) {



      const pageFacts = base.filter(f => (f.group ?? '') === group);



      if (pageFacts.length) {



        const next = pageFacts.map(f => f.text || '').join('\n');

        // Apply table removal to saved facts as well
        const filteredNext = filterTableDuplicatesFromText(next, dataFingerprintsForPage);

        draftDirtyRef.current = false;

        setFactsDraftText(filteredNext);



        return;



      }



    }



    const fileType = detectedKind || (att?.type || '');



    const mime = (att as any)?.mime || (att?.type || '');



    const pageText = (att as any).text?.byPage?.[selectedPage];



    if (pageText && pageText.trim().length > 0) {



      // Skip normalization for HTML files to preserve markdown formatting
      // Skip normalization for audio files to preserve pause-based formatting (em dashes, line breaks)
      const isHtml = detectedKind === 'html' || (att as any).type === 'html' || (att as any).mime === 'text/html';
      const isAudio = detectedKind === 'audio' || (att as any).type?.startsWith('audio/') ||
        ['.mp3', '.wav', '.m4a', '.flac', '.webm', '.ogg', '.opus', '.mp4'].some(ext =>
          (att as any).name?.toLowerCase().endsWith(ext));
      const isSessionRecording = (att?.name || '').toLowerCase().startsWith('session recording');
      // Image OCR text keeps its line breaks exactly as read so the clinician can check it line by line.
      const isImageOcr = detectedKind === 'image';
      const normalizedText = (isHtml || isAudio || isSessionRecording || isImageOcr) ? pageText : normalizePageText(pageText);



      // Keep HTML markdown structure intact in Notes; dedupe table lines for other types.
      const filteredText = (isHtml || isImageOcr)
        ? normalizedText
        : filterTableDuplicatesFromText(normalizedText, dataFingerprintsForPage);



      draftDirtyRef.current = false;



      setFactsDraftText(filteredText);

      // Set the original HTML for the initial content
      const initialHtml = buildFactsHtml(filteredText).html;
      setOriginalHtml(initialHtml);

      setPageTextLoading(false); // Text is loaded



    } else {



      draftDirtyRef.current = false;



      setFactsDraftText('');



      // Don't set loading to false here - let the fetch effect handle it



    }



  }, [attachmentId, selectedPage, att, detectedKind, (att as any)?.text?.byPage, dataFingerprintsForPage]);



  // Sync formatted editor HTML when facts text changes

  useEffect(() => {

    const el = factsEditorRef.current; if (!el) return;

    if (suppressHtmlSyncRef.current) { suppressHtmlSyncRef.current = false; return; }

    const html = formatted.html;

    if (el.innerHTML !== html) {

      el.innerHTML = html || '';

      // Force reflow to ensure CSS is applied immediately

      el.offsetHeight;

    }

  }, [factsDraftText, attachmentId, selectedPage]);



  function saveFacts(mode: 'auto' | 'explicit' = 'auto') {

    if (!att) return;

    if ((att as any).excludedPages?.includes(selectedPage)) return;

    const raw = factsDraftText || '';

    // Guard: avoid overwriting saved facts unless user changed content

    if (mode === 'auto') {

      if (!draftDirtyRef.current) return;

      if (raw.trim().length === 0) { draftDirtyRef.current = false; return; }

    }

    if (mode === 'explicit') {

      // If not dirty and empty, skip (prevents accidental wipe). Use "Revert to original" to clear.

      if (!draftDirtyRef.current && raw.trim().length === 0) {
        return;
      }

    }

    let blocks = raw.split(/\r?\n\r?\n+/).map(s => s.trim()).filter(Boolean);

    if (blocks.length <= 1) { blocks = raw.split(/\r?\n/).map(s => s.trim()).filter(Boolean); }

    const group = `Page ${selectedPage}`;

    const base = ((att as any).facts as any[]) || [];

    const kept = base.filter((f: any) => (f.group ?? '') !== group);

    const newFacts = blocks.map(text => ({ id: crypto.randomUUID(), text, group }));

    const combined = [...kept, ...newFacts];

    sessionAttachmentsStore.setAttachmentFacts(att.id, combined as any);

    sessionAttachmentsStore.updateAttachmentPageText(att.id, selectedPage, raw);

    // Image OCR: also replace the sidecar's copy so retrieval never serves the uncorrected text
    if (detectedKind === 'image') {
      void saveCorrectedImageText(att.id, selectedPage, raw).then((saved) => {
        if (!saved) showToast('Your correction may not reach every part of LocalScribe. Remove this image, attach it again, and re-enter the correction.', 'error', 8000);
      });
    }

    // Reset dirty flag after successful save
    draftDirtyRef.current = false;
    justSavedRef.current = true;

    // Clear the just saved flag after a short delay
    setTimeout(() => {
      justSavedRef.current = false;
    }, 100);

  }

  // Function to update measures in store
  const setMeasures = (newMeasures: FlexibleTable[]) => {
    measuresStore.updateEditedMeasures(attachmentId, newMeasures);
  };

  return {
    att, selectedPage, setSelectedPage, pagesCount, factsFilterPage, setFactsFilterPage,
    factsDraftText, setFactsDraftText, factsEditorRef, saveFacts, isDraftDirtyRef: draftDirtyRef,
    suppressHtmlSyncRef,
    measures: measuresData, setMeasures, measuresLoading: measuresLoadingEffective, measuresProgress,
    detectedKind,
    pageTextLoading, loadedPages, loadingQueue,
    isNotesEditing, setIsNotesEditing, originalHtml, setOriginalHtml, thumbVersion, attachmentRenderBlocked, thumbnailRenderDeferred, tryRehydrateAttachment, recoverAttachmentThumbnail
  };
}






export const AttachmentDetailModal: React.FC<{ attachmentId: string; onClose: () => void }> = observer(({ attachmentId, onClose }) => {
  const {
    att, selectedPage, setSelectedPage, pagesCount, factsFilterPage, setFactsFilterPage,
    factsDraftText, setFactsDraftText, factsEditorRef, saveFacts, isDraftDirtyRef,
    suppressHtmlSyncRef,
    measures, setMeasures, measuresLoading, measuresProgress, detectedKind,
    pageTextLoading, loadedPages, loadingQueue,
    isNotesEditing, setIsNotesEditing, originalHtml, setOriginalHtml, thumbVersion, attachmentRenderBlocked, thumbnailRenderDeferred, tryRehydrateAttachment, recoverAttachmentThumbnail

  } = useAttachmentData(attachmentId);

  const sessionAttachmentsStore = useSessionAttachmentsStore();
  const { showToast } = useToast();

  const isAudioAttachment = useMemo(() => {
    if (!att) return false;
    const detected = (detectedKind || '').toLowerCase();
    const mime = ((att as any)?.mime || att?.type || '').toLowerCase();
    const name = (att?.name || '').toLowerCase();
    const audioExts = ['.mp3', '.wav', '.m4a', '.flac', '.webm', '.ogg', '.opus', '.mp4'];
    return detected === 'audio' || mime.startsWith('audio/') || audioExts.some(ext => name.endsWith(ext));
  }, [att, detectedKind]);

  // Helper: detect session transcript TXT attachment
  const isSessionTranscriptTxt = useMemo(() => {
    if (!att) return false;
    const mime = ((att as any)?.mime || att?.type || '').toLowerCase();
    const name = (att?.name || '').toLowerCase();
    return mime === 'text/plain' && name.startsWith('session recording') && name.endsWith('.txt');
  }, [att]);

  const [hasTriggeredNotesEdit, setHasTriggeredNotesEdit] = useState(false);
  const [readingPicture, setReadingPicture] = useState(false);
  // Text read by the drafting model waits here for review: only Save or Save and Close keeps it.
  const [pictureTextInReview, setPictureTextInReview] = useState(false);
  const readingPictureId = useRef<string | null>(null);
  const textBeforeEdit = useRef('');
  const [showTranscriptDownloadConfirm, setShowTranscriptDownloadConfirm] = useState(false);
  const [imageAuthToken, setImageAuthToken] = useState<string | null>(null);

  // Ensure session TXT populates editor state
  useEffect(() => {
    if (!isSessionTranscriptTxt || !att) return;
    try {
      const text = ((att as any)?.text?.byPage?.[1] || '').toString();
      setFactsDraftText(text);
      setOriginalHtml(buildFactsHtml(text).html);
    } catch { }
  }, [isSessionTranscriptTxt, att?.id, (att as any)?.text?.byPage?.[1]]);

  useEffect(() => {
    setHasTriggeredNotesEdit(false);
    setPictureTextInReview(false);
    setReadingPicture(false);
    // Leaving the picture stops the reader and gives its memory back
    return () => {
      if (readingPictureId.current) cancelPictureReading();
      readingPictureId.current = null;
      isDraftDirtyRef.current = false; // unsaved text must not follow the user to another attachment
    };
  }, [att?.id]);

  const showEditorText = (text: string) => {
    const html = buildFactsHtml(text).html;
    setFactsDraftText(text);
    setOriginalHtml(html);
    if (factsEditorRef.current) factsEditorRef.current.innerHTML = html;
  };

  const cancelNotesEdit = () => {
    isDraftDirtyRef.current = false;
    showEditorText(textBeforeEdit.current);
    setPictureTextInReview(false);
    setIsNotesEditing(false);
  };

  const readPicture = async () => {
    if (!att || readingPictureId.current) return;
    const id = att.id;
    readingPictureId.current = id;
    setReadingPicture(true);
    const result = await readPictureWithModel(id, selectedPage);
    if (readingPictureId.current !== id) return;
    readingPictureId.current = null;
    setReadingPicture(false);
    if (result.status === 'error') showToast(result.message, 'error', 8000);
    if (result.status !== 'ok') return;
    textBeforeEdit.current = factsDraftText;
    // Without this mark, the next refresh of the attachment puts the text reader's version back
    // under the "Read by the drafting model" heading.
    isDraftDirtyRef.current = true;
    showEditorText(result.text);
    setHasTriggeredNotesEdit(true);
    setPictureTextInReview(true);
    setIsNotesEditing(true);
  };

  useEffect(() => {
    let mounted = true;
    (async () => {
      try {
        const token = await getSidecarAuthToken();
        if (mounted) setImageAuthToken(token || null);
      } catch {
        if (mounted) setImageAuthToken(null);
      }
    })();
    return () => { mounted = false; };
  }, [att?.id]);

  // Handle modal close - clear measures for PHI safety

  const handleClose = () => {
    if (att && sessionAttachmentsStore.isAttachmentSourceReleasable(att.id)) {
      void sessionAttachmentsStore.releaseRawAttachmentData(att.id);
    }
    onClose();
  };

  const revertNotesToOriginal = () => {
    if (!att) return;

    setFactsDraftText('');
    setIsNotesEditing(false);

    // Clear store copies
    sessionAttachmentsStore.setAttachmentFacts(att.id, [] as any);
    sessionAttachmentsStore.setAttachmentText(att.id, { byPage: {}, charCount: 0 });

    // Re-fetch fresh data for current page
    (async () => {
      try {
        // The sidecar holds the corrected image text, so restore the first reading before fetching it
        if (detectedKind === 'image' && !(await discardImageTextCorrections(att.id))) {
          showToast('The original text could not be restored. Remove this image and attach it again.', 'error', 8000);
          return;
        }
        const t = await fetchText(att.id);
        if (t) {
          sessionAttachmentsStore.setAttachmentText(att.id, t);
        }
      } catch { }
    })();
  };

  const hasTextPages = Boolean((att as any)?.text?.byPage && Object.keys(((att as any).text.byPage) || {}).length > 0);
  const transcriptReady = (isAudioAttachment || isSessionTranscriptTxt) && Boolean((att as any)?.text?.byPage?.[selectedPage]?.trim());
  const transcriptStillProcessing = Boolean(
    (att as any)?.audioProgress?.isTranscribing
    || (att as any)?.processingStatus?.isProcessing
    || (
      isSessionTranscriptTxt
      && dictationStore.state.isSessionRecording
      && dictationStore.getSessionAttachmentId?.() === att?.id
    )
  );
  const canDownloadTranscript = transcriptReady && !transcriptStillProcessing;

  const handleTranscriptDownload = async () => {
    if (!att) return;
    saveFacts('auto');
    const storedText = String((att as any)?.text?.byPage?.[selectedPage] || '');
    const transcriptText = factsDraftText.trim() ? factsDraftText : storedText;
    try {
      const saved = await downloadTranscriptText(transcriptText, att.name);
      if (saved) showToast('Transcript saved.', 'success');
    } catch (error) {
      console.error('[AttachmentDetailModal] Transcript save failed', {
        error: error instanceof Error ? error.message : String(error),
      });
      showToast('Transcript could not be saved. Please choose another location and try again.', 'error', 5000);
    }
  };



  // Determine available tabs based on file type and content

  const availableTabs = useMemo(() => {

    const tabs: Array<{ key: string, label: string, primary?: boolean }> = [];
    const isSpreadsheetDataOnly = detectedKind === 'excel' || detectedKind === 'csv';



    // Show Notes immediately for PDFs and pictures so modal opens on Notes while text/facts hydrate.
    // Data-only attachments (Excel/CSV) should not show an empty Notes surface.
    const shouldShowNotesTab = !isSpreadsheetDataOnly && (detectedKind === 'pdf' || detectedKind === 'image' || hasTextPages || transcriptReady);
    if (shouldShowNotesTab) {
      tabs.push({ key: 'facts', label: 'Notes', primary: true });
    }



    // Show Data tab for non-audio files and non-session TXT files
    if (!isAudioAttachment && !isSessionTranscriptTxt) {
      tabs.push({ key: 'data', label: 'Data', primary: isSpreadsheetDataOnly });
    }



    return tabs;

  }, [detectedKind, hasTextPages, transcriptReady, isAudioAttachment, isSessionTranscriptTxt]);

  // Set initial active tab based on available tabs

  const [activeTab, setActiveTab] = useState<string>(() => {
    const primaryTab = availableTabs.find(tab => tab.primary);
    if (primaryTab) return primaryTab.key;
    if (availableTabs.find(tab => tab.key === 'data')) return 'data';
    if (availableTabs.find(tab => tab.key === 'facts')) return 'facts';
    return 'facts';
  });

  const audioProgress = (att as any)?.audioProgress;
  const showAudioHero = isAudioAttachment;
  const animateAudioHero = Boolean(isAudioAttachment && (audioProgress?.isTranscribing || pageTextLoading));
  const notesHeading = (isAudioAttachment || isSessionTranscriptTxt) ? 'Session Transcript' : `Notes for Page ${selectedPage}`;
  const notesSubheading = (isAudioAttachment || isSessionTranscriptTxt)
    ? transcriptReady
      ? ''
      : (audioProgress?.isTranscribing || pageTextLoading)
        ? 'Transcribing audio... the transcript will appear here shortly.'
        : 'Transcript not yet available.'
    : readingPicture
      ? 'Reading the picture on this computer. A small table takes about half a minute. A full page can take several minutes.'
    : pictureTextInReview
      ? 'Read by the drafting model and not saved yet. It can put believable wrong numbers in the wrong row, so check every value against the picture, then choose Save.'
    : detectedKind === 'image'
      ? 'Text read from this image by OCR and may contain mistakes. Check it against the original and correct it before use.'
      : 'Review and edit. Excluded pages are not used.';
  const formattedEditorClassName = [
    'formatted-editor',
    (isAudioAttachment || isSessionTranscriptTxt) ? 'audio-transcript' : '',
    (att as any)?.excludedPages?.includes(selectedPage) ? 'disabled' : '',
    isNotesEditing ? 'editing' : ''
  ].filter(Boolean).join(' ');
  const formattedEditorPlaceholder = (isAudioAttachment || isSessionTranscriptTxt)
    ? 'Add notes or edits to the transcript...'
    : `Enter notes for page ${selectedPage}...`;

  const dataTabBadgeCount = useMemo(() => {
    if (Array.isArray(measures) && measures.length > 0) {
      return measures.length;
    }
    return measuresProgress.count > 0 ? measuresProgress.count : 0;
  }, [measures, measuresProgress.count]);

  useEffect(() => {
    if (!att) return;
    const debugEnabled = (globalThis as any).__LS_DEBUG_ATTACHMENTS === true || localStorage.getItem('lsDebugAttachments') === '1';
    if (!debugEnabled) return;

    const hasText = !!(att as any)?.text?.byPage?.[selectedPage];
    const factsLoaded = Array.isArray((att as any)?.facts);
    const textStatus = (att as any)?.text_status || (att as any)?.status?.textStatus;
    const processingStatus = (att as any)?.processingStatus?.status;

    console.debug('[ATTACHMENTS DEBUG] Notes loading gate snapshot', {
      attachmentId: att.id,
      selectedPage,
      detectedKind,
      hasText,
      factsLoaded,
      pageTextLoading,
      textStatus,
      processingStatus
    });

    if (hasText && !pageTextLoading && !factsLoaded && (textStatus === 'completed' || textStatus === 'failed')) {
      console.warn('[ATTACHMENTS DEBUG] Potential stuck "Loading notes" state: text ready but facts not initialized', {
        attachmentId: att.id,
        selectedPage
      });
    }
  }, [
    att?.id,
    selectedPage,
    detectedKind,
    pageTextLoading,
    (att as any)?.text?.byPage?.[selectedPage],
    (att as any)?.facts,
    (att as any)?.text_status,
    (att as any)?.status?.textStatus,
    (att as any)?.processingStatus?.status
  ]);



  // Update active tab when available tabs change

  useEffect(() => {

    if (!availableTabs.find(tab => tab.key === activeTab)) {

      const primaryTab = availableTabs.find(tab => tab.primary);
      if (primaryTab) {
        setActiveTab(primaryTab.key);
      } else if (availableTabs.find(tab => tab.key === 'data')) {
        setActiveTab('data');
      } else {
        setActiveTab('facts');
      }

    }

  }, [availableTabs, activeTab]);



  // Ensure CSS styling is applied when switching to facts tab

  useEffect(() => {

    if (activeTab === 'facts') {

      // Small delay to ensure DOM is ready

      const timer = setTimeout(() => {

        const el = factsEditorRef.current;

        if (el) {

          // Force reflow to ensure CSS is applied

          el.offsetHeight;

        }

      }, 10);

      return () => clearTimeout(timer);

    }

  }, [activeTab]);

  const [size, setSize] = useState<{ w: number; h: number }>(() => {

    try {

      const raw = localStorage.getItem('attachmentDetailSize');

      if (raw) { const o = JSON.parse(raw); if (o && o.w && o.h) return o; }

    } catch { }

    return { w: Math.round(window.innerWidth * 0.98), h: Math.round(window.innerHeight * 0.96) };

  });

  const modalRef = useRef<HTMLDivElement | null>(null);

  const startRef = useRef<{ x: number; y: number; w: number; h: number } | null>(null);

  function onResizeMouseDown(e: React.MouseEvent) {

    e.preventDefault(); e.stopPropagation();

    startRef.current = { x: e.clientX, y: e.clientY, w: size.w, h: size.h };

    window.addEventListener('mousemove', onResizeMouseMove);

    window.addEventListener('mouseup', onResizeMouseUp);

  }

  function onResizeMouseMove(e: MouseEvent) {

    const s = startRef.current; if (!s) return;

    const dx = e.clientX - s.x; const dy = e.clientY - s.y;

    const nextW = Math.min(Math.max(900, s.w + dx), Math.round(window.innerWidth * 0.995));

    const nextH = Math.min(Math.max(600, s.h + dy), Math.round(window.innerHeight * 0.995));

    setSize({ w: nextW, h: nextH });

  }

  function onResizeMouseUp() {

    window.removeEventListener('mousemove', onResizeMouseMove);

    window.removeEventListener('mouseup', onResizeMouseUp);

    try { localStorage.setItem('attachmentDetailSize', JSON.stringify(size)); } catch { }

    startRef.current = null;

  }

  // Clear notes only when switching attachments so page navigation keeps draft text

  useEffect(() => {

    setFactsDraftText('');
    setOriginalHtml('');

  }, [attachmentId]);



  if (!att) return null;



  return (

    <div className="r-modal-overlay" style={{ zIndex: 10001 }}>

      <div ref={modalRef} className="r-modal r-modal-detail" role="dialog" aria-modal="true" style={{ width: size.w, height: size.h, maxWidth: '99vw', maxHeight: '99vh' }}>

        <div className="modal-header">
          <h2>{att.name}</h2>
          <div className="modal-header-actions" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            {canDownloadTranscript && (
              <button
                className="btn btn-secondary transcript-download-btn"
                type="button"
                onClick={() => setShowTranscriptDownloadConfirm(true)}
                title="Download transcript as a text file"
              >
                <Icon name="download" size={15} aria-hidden />
                <span>Download TXT</span>
              </button>
            )}
            <button className="modal-close-btn" onClick={() => { if (!pictureTextInReview) saveFacts('explicit'); handleClose(); }} aria-label="Close"><Icon name="x" size={16} /></button>
          </div>
        </div>

        <div className="modal-body">

          <div className={`attachment-detail ${isAudioAttachment ? 'audio-full' : ''}`}>

            {!isAudioAttachment && (
              <div className="detail-sidebar">

                <div className="preview-rail">

                  {(() => {
                    // Check if this is an audio file
                    const mime = (att as any)?.mime || (att?.type || '');
                    const name = att?.name || '';
                    const isAudio = mime.startsWith('audio/') || ['.mp3', '.wav', '.m4a', '.flac', '.webm', '.ogg', '.opus', '.mp4'].some(ext => name.toLowerCase().endsWith(ext));
                    const isSessionTxt = isSessionTranscriptTxt;

                    if (isAudio || isSessionTxt) {
                      // Show audio file preview
                      const audioProgress = (att as any)?.audioProgress;
                      const isTranscribing = audioProgress?.isTranscribing;
                      const progress = audioProgress?.progress || 0;

                      // For session TXT, animate waves when actively recording (not paused)
                      const shouldAnimate = isSessionTxt
                        ? dictationStore.state.isSessionRecording && dictationStore.getSessionAttachmentId?.() === att.id && !dictationStore.state.isSessionPaused
                        : isTranscribing;

                      return (
                        <div className="audio-preview-container">
                          <div className="audio-preview-card">
                            <div className="audio-preview-icon">
                              <div className="audio-icon-visual">
                                <div className={`audio-waves ${shouldAnimate ? 'animating' : 'static'}`}>
                                  <div className="wave"></div>
                                  <div className="wave"></div>
                                  <div className="wave"></div>
                                  <div className="wave"></div>
                                </div>
                              </div>
                            </div>
                          </div>
                        </div>
                      );
                    }

                    // For non-audio files, show the existing page thumbnails
                    if (pagesCount === 0) {
                      return (
                        <div className="loading-inline" style={{ padding: 8 }}>
                          <span className="loading-spinner" />
                          <span>Loading pages...</span>
                        </div>
                      );
                    }

                    return Array.from({ length: pagesCount }, (_, i) => i + 1).map(p => {
                      const excluded = (att as any).excludedPages?.includes(p);
                      const group = `Page ${p}`;
                      const factsList: any[] = (((att as any).facts as any[]) || []).filter(f => (f.group ?? '') === group);
                      const factsCount = factsList.length;
                      const hasRawSource = sessionAttachmentsStore.hasRawSource(att.id);
                      const hasThumbCache = sessionAttachmentsStore.hasThumbnailCache(att.id);
                      const useThumbnailCache = !hasRawSource || hasThumbCache;
                      const previewSrc = useThumbnailCache
                        ? pageThumbnailUrl(att.id, p, imageAuthToken || undefined, thumbVersion)
                        : pageImageUrl(att.id, p, imageAuthToken || undefined, thumbVersion);
                      const showDeferredPlaceholder = thumbnailRenderDeferred && useThumbnailCache;

                      return (
                        <div key={p} className={`page-thumb ${selectedPage === p ? 'selected' : ''} ${excluded ? 'excluded' : ''}`}>
                          <button className="thumb-btn" onClick={() => {
                            if (pictureTextInReview) cancelNotesEdit(); else saveFacts('auto');
                            setSelectedPage(p);
                          }} title={`Select page ${p}`}>
                            {attachmentRenderBlocked || showDeferredPlaceholder ? (
                              <div className="thumb-img" style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--muted)', fontSize: 12, background: 'var(--surface-2)' }}>
                                {showDeferredPlaceholder ? 'Preview loading' : 'Preview unavailable'}
                              </div>
                            ) : (
                              <img
                                className="thumb-img"
                                src={previewSrc}
                                alt={`Page ${p}`}
                                onError={() => { void recoverAttachmentThumbnail(); }}
                              />
                            )}
                          </button>
                          <div className="page-thumb-label">
                            <span>Page {p}</span>
                            <div className="page-thumb-label-right" style={{ display: 'flex', gap: 6, marginLeft: 'auto', alignItems: 'center' }} />
                            <button className="exclude-btn" title={excluded ? 'Include page' : 'Exclude page'} onClick={() => sessionAttachmentsStore.toggleExcludePage(att.id, p)}>
                              <Icon name={excluded ? 'eye-off' : 'eye'} size={14} aria-hidden />
                            </button>
                          </div>
                        </div>
                      );
                    });
                  })()}

                </div>

              </div>
            )}

            <div className="detail-main">

              {availableTabs.length > 1 && (
                <div className="detail-tabs">
                  {availableTabs.map(tab => (
                    <button
                      key={tab.key}
                      className={`tab-btn ${activeTab === tab.key ? 'active' : ''}`}
                      onClick={() => setActiveTab(tab.key)}
                    >
                      {tab.label}
                      {tab.key === 'data' && (
                        <>
                          {measuresLoading && (
                            <span className="loading-spinner" style={{ width: 12, height: 12, marginLeft: 6 }} />
                          )}
                          {dataTabBadgeCount > 0 && (
                            <span className="tab-badge">{dataTabBadgeCount}</span>
                          )}
                        </>
                      )}
                    </button>
                  ))}
                </div>
              )}

              <div className="detail-content">

                {activeTab === 'facts' && (

                  <div className="facts-pane">

                    {showAudioHero && (
                      <div className="audio-transcript-hero">
                        <div className="audio-icon-visual">
                          <div className={`audio-waves ${animateAudioHero ? 'animating' : 'static'}`}>
                            <div className="wave"></div>
                            <div className="wave"></div>
                            <div className="wave"></div>
                            <div className="wave"></div>
                          </div>
                        </div>
                        <div className="audio-transcript-hero-text">{att?.name || 'Audio attachment'}</div>
                      </div>
                    )}

                    <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between' }}>

                      <div style={{ fontWeight: 600, marginBottom: 4 }}>{notesHeading}</div>
                      <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
                        {(() => {
                          const isExcluded = (att as any).excludedPages?.includes(selectedPage);

                          if (isNotesEditing) {
                            return (
                              <>
                                <button
                                  className="btn btn-sm btn-secondary"
                                  onClick={() => {
                                    // Put back the text from before editing
                                    cancelNotesEdit();
                                  }}
                                >
                                  <Icon name="x" size={14} />
                                  Cancel
                                </button>
                                <button
                                  className="btn btn-sm btn-secondary"
                                  onClick={() => {
                                    // Save changes - capture the edited content
                                    if (factsEditorRef.current) {
                                      const el = factsEditorRef.current;
                                      // Just get the raw text without any conversion
                                      const raw = el.innerText.replace(/\r/g, '');

                                      // Apply the same normalization that was applied when loading the text
                                      const isHtml = detectedKind === 'html' || (att as any).type === 'html' || (att as any).mime === 'text/html';
                                      const normalizedText = (isHtml || detectedKind === 'image') ? raw : normalizePageText(raw);

                                      setFactsDraftText(normalizedText);
                                      // Preserve the current HTML formatting instead of regenerating it
                                      const currentHtml = el.innerHTML;
                                      setOriginalHtml(currentHtml);

                                      // Force the editor to keep using the original HTML
                                      setTimeout(() => {
                                        if (factsEditorRef.current) {
                                          factsEditorRef.current.innerHTML = currentHtml;
                                        }
                                      }, 0);
                                    }
                                    saveFacts('explicit');
                                    setPictureTextInReview(false);
                                    setIsNotesEditing(false);
                                  }}
                                >
                                  <Icon name="check" size={14} />
                                  Save
                                </button>
                              </>
                            );
                          } else {
                            return (
                              <>
                                {detectedKind === 'image' && (att as any)?.status?.textStatus !== 'failed' && (
                                  <button
                                    className="btn btn-sm btn-secondary"
                                    onClick={() => { if (readingPicture) cancelPictureReading(); else void readPicture(); }}
                                    disabled={isExcluded}
                                    title={readingPicture ? 'Stop reading this picture' : 'Use the drafting model to read a picture the text reader got wrong'}
                                  >
                                    <Icon name={readingPicture ? 'x' : 'eye'} size={14} />
                                    {readingPicture ? 'Stop reading' : 'Read with drafting model'}
                                  </button>
                                )}
                                <button
                                  className="btn btn-sm btn-secondary"
                                  onClick={() => {
                                    // Enter edit mode - use existing HTML if available
                                    if (!originalHtml) {
                                      const currentHtml = buildFactsHtml(factsDraftText).html;
                                      setOriginalHtml(currentHtml);
                                    }
                                    textBeforeEdit.current = factsDraftText;
                                    setHasTriggeredNotesEdit(true);
                                    setIsNotesEditing(true);
                                    setTimeout(() => {
                                      if (factsEditorRef.current) {
                                        factsEditorRef.current.focus();
                                      }
                                    }, 100);
                                  }}
                                  disabled={isExcluded || readingPicture || (isSessionTranscriptTxt && dictationStore.state.isSessionRecording && dictationStore.getSessionAttachmentId?.() === att.id && !dictationStore.state.isSessionPaused)}
                                >
                                  <Icon name="pencil" size={14} />
                                  Edit
                                </button>
                                <button
                                  className="btn btn-sm"
                                  onClick={revertNotesToOriginal}
                                  disabled={!hasTriggeredNotesEdit || readingPicture}
                                  title={hasTriggeredNotesEdit ? 'Discard extracted notes and reload original text from attachment' : 'Start editing first to enable revert'}
                                >
                                  Revert to original
                                </button>
                              </>
                            );
                          }
                        })()}
                      </div>

                    </div>

                    <div style={{ fontSize: 12, color: 'var(--muted)', marginBottom: 6 }}>{notesSubheading}</div>

                    {(() => {

                      const isExcluded = (att as any).excludedPages?.includes(selectedPage);

                      const mime = (att.type || '').toLowerCase();

                      const name = (att.name || '').toLowerCase();

                      const isPdf = mime.includes('pdf') || name.endsWith('.pdf');

                      const isDoc = mime.includes('word') || name.endsWith('.doc') || name.endsWith('.docx');

                      const isSheet = mime.includes('excel') || mime.includes('spreadsheet') || name.endsWith('.xls') || name.endsWith('.xlsx') || name.endsWith('.csv');

                      const isText = mime.startsWith('text/') || name.endsWith('.txt');

                      const isImage = mime.startsWith('image/');

                      const isAudio = mime.startsWith('audio/') || ['.mp3', '.wav', '.m4a', '.flac', '.webm', '.ogg', '.opus', '.mp4'].some(ext => name.toLowerCase().endsWith(ext));

                      const needsProcessing = isPdf || isDoc || isSheet || isText || isImage || isAudio;



                      const hasText = !!(att as any).text?.byPage?.[selectedPage];

                      const factsLoaded = Array.isArray((att as any).facts);

                      const hasAnyData = Array.isArray(measures) && measures.length > 0;
                      const st = (att as any)?.status as any;
                      const isDoneNoText = (st?.textStatus === 'completed' || st?.textStatus === 'failed') && !hasText && !pageTextLoading;
                      const processingStatus = (att as any)?.processingStatus;



                      // Show loading message until text is ready or while fetching page text
                      // For audio files, also show progress bar if actively transcribing
                      const audioProgress = (att as any)?.audioProgress;
                      const isAudioTranscribing = isAudio && audioProgress?.isTranscribing;
                      const isAudioQueued = isAudio && !!processingStatus?.isProcessing && typeof processingStatus?.statusText === 'string' && processingStatus.statusText.toLowerCase().includes('queued');
                      const isAudioFailed = isAudio && processingStatus?.status === 'failed';
                      const textStatus = (att as any)?.text_status || (att as any)?.status?.textStatus;
                      const textError = (att as any)?.text_error || (att as any)?.status?.textError || (att as any)?.processingStatus?.error;
                      const isTextFailed = textStatus === 'failed';

                      if (!isExcluded && isTextFailed && !hasText) {
                        return (
                          <div style={{ margin: '8px 0', fontSize: 13, color: 'var(--danger, #b00020)', display: 'flex', alignItems: 'center', gap: 6 }}>
                            <Icon name="alert-triangle" size={16} />
                            <div>
                              <div style={{ fontWeight: 600 }}>Processing Failed</div>
                              <div>{textError || 'Unable to process file. It may be encrypted or corrupted.'}</div>
                            </div>
                          </div>
                        );
                      }

                      if (!isExcluded && isAudioFailed && !hasText && !isAudioTranscribing) {
                        return (
                          <div style={{ margin: '8px 0', fontSize: 12, color: 'var(--danger, #b00020)' }}>
                            {processingStatus?.error ? `Transcription failed: ${processingStatus.error}` : 'Transcription failed. Re-upload to retry.'}
                          </div>
                        );
                      }

                      if (!isExcluded && isAudioQueued && !hasText && !isAudioTranscribing) {
                        return (
                          <div style={{ margin: '8px 0', fontSize: 12, color: 'var(--muted)' }}>
                            {processingStatus?.statusText || 'Queued for transcription'}
                          </div>
                        );
                      }

                      const shouldShowLoadingForFacts = !isAudio && !isSessionTranscriptTxt && !isSheet;
                      const shouldWaitForTextContent = !isSheet && !hasText;
                      const waitingForContent = (shouldShowLoadingForFacts && !factsLoaded) || shouldWaitForTextContent || pageTextLoading || isAudioTranscribing;
                      const hasSatisfiedDataRequirements = hasAnyData && (isSheet || factsLoaded) && !pageTextLoading;
                      if (!isExcluded && needsProcessing && waitingForContent && !isSessionTranscriptTxt && !hasSatisfiedDataRequirements && !isDoneNoText && !isAudioFailed && !isAudioQueued) {

                        const isSequentialLoading = loadingQueue.length > 0;

                        const currentPageInQueue = loadingQueue.includes(selectedPage);

                        const loadedCount = loadedPages.size;

                        const totalCount = pagesCount;

                        // Check if this is an image that needs OCR processing
                        const isImage = mime.startsWith('image/');
                        const textStatus = (att as any)?.text_status;
                        const isOcrProcessing = textStatus === 'processing' && isImage;



                        // Show audio progress bar for audio files being transcribed
                        if (isAudioTranscribing) {
                          return (
                            <AudioProgressBar
                              progress={audioProgress.progress || 0}
                              estimatedTimeRemaining={audioProgress.estimatedTimeRemaining}
                            />
                          );
                        }

                        return (

                          <div className="loading-inline" style={{ margin: '8px 0' }}>

                            <span className="loading-spinner" />

                            <span>

                              {isOcrProcessing ? 'Processing image with OCR...' :
                                pageTextLoading ? `Loading page ${selectedPage}...` :
                                  isSequentialLoading ? `Loading pages... (${loadedCount}/${totalCount})` :
                                    'Loading notes...'}

                            </span>

                          </div>

                        );

                      }



                      // For session transcript TXT, show session controls when recording
                      if (isSessionTranscriptTxt) {
                        const isActiveSessionRecording = dictationStore.state.isSessionRecording && dictationStore.getSessionAttachmentId?.() === att.id;
                        if (isActiveSessionRecording) {
                          const isPaused = dictationStore.state.isSessionPaused;
                          return (
                            <div className="session-controls-container">
                              <div className="session-controls-header">
                                <div className="session-controls-title">
                                  <span>Session Recording Active</span>
                                </div>
                              </div>

                              <div className="session-controls-actions">
                                <button
                                  className={`btn btn-sm ${isPaused ? 'btn-primary' : 'btn-secondary'}`}
                                  style={{ minWidth: '80px' }}
                                  onClick={() => {
                                    if (isPaused) {
                                      dictationStore.resumeSessionRecording();
                                    } else {
                                      dictationStore.pauseSessionRecording();
                                    }
                                  }}
                                  title={isPaused ? 'Resume session recording' : 'Pause session recording'}
                                >
                                  {isPaused ? (
                                    <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor">
                                      <path d="M8 5v14l11-7z" />
                                    </svg>
                                  ) : (
                                    <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor">
                                      <path d="M6 19h4V5H6v14zm8-14v14h4V5h-4z" />
                                    </svg>
                                  )}
                                  {isPaused ? 'Resume' : 'Pause'}
                                </button>
                                <button
                                  className="btn btn-sm btn-secondary"
                                  style={{ minWidth: '80px' }}
                                  onClick={() => dictationStore.stopSessionRecording()}
                                  title="Stop session recording"
                                >
                                  <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor">
                                    <rect x="6" y="6" width="12" height="12" rx="2" />
                                  </svg>
                                  Stop
                                </button>
                                <div className="session-timer-inline">
                                  <SessionTimer />
                                </div>
                              </div>
                            </div>
                          );
                        }
                        return null;
                      }

                    })()}

                    {/* Large enough to check the text against, line by line */}
                    {detectedKind === 'image' && !attachmentRenderBlocked && (
                      <img
                        src={pageImageUrl(att.id, selectedPage, imageAuthToken || undefined, thumbVersion)}
                        alt="The attached picture"
                        style={{
                          display: 'block', boxSizing: 'border-box', width: '100%', maxHeight: '42vh', objectFit: 'contain', marginBottom: 8,
                          border: '1px solid var(--color-border)', borderRadius: 'var(--radius-md)', background: 'var(--color-bg-muted)',
                        }}
                      />
                    )}

                    <div className="facts-editor-wrapper">
                      {/* Show user message when session recording is active */}
                      {isSessionTranscriptTxt && dictationStore.state.isSessionRecording && dictationStore.getSessionAttachmentId?.() === att.id && !dictationStore.state.isSessionPaused && (
                        <div className="session-recording-message" style={{
                          background: 'var(--surface-2)',
                          border: '1px solid var(--color-border)',
                          borderRadius: 'var(--radius-md)',
                          padding: 'var(--space-sm)',
                          marginBottom: 'var(--space-sm)',
                          fontSize: '14px',
                          color: 'var(--color-text-muted)',
                          textAlign: 'center',
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          gap: 'var(--space-xs)'
                        }}>
                          <Icon name="mic" size={16} />
                          <span>Recording in progress. Text will be read-only until you pause or stop recording. Text updates every minute.</span>
                        </div>
                      )}

                      <div
                        className={`${formattedEditorClassName} ${isSessionTranscriptTxt && dictationStore.state.isSessionRecording && dictationStore.getSessionAttachmentId?.() === att.id && !dictationStore.state.isSessionPaused ? 'session-recording-readonly' : ''}`}
                        ref={factsEditorRef}
                        contentEditable={(() => {
                          // For session TXT, disable editing only when actively recording
                          if (isSessionTranscriptTxt) {
                            const isActivelyRecording = dictationStore.state.isSessionRecording && dictationStore.getSessionAttachmentId?.() === att.id && !dictationStore.state.isSessionPaused;
                            const canEdit = isNotesEditing && !isActivelyRecording; // Use normal edit mode but disable when actively recording
                            return canEdit;
                          }
                          // For other attachments, use normal logic (requires manual edit mode)
                          return isNotesEditing && !((att as any).excludedPages?.includes(selectedPage));
                        })()}
                        data-placeholder={formattedEditorPlaceholder}
                        suppressContentEditableWarning={true}
                        dangerouslySetInnerHTML={{ __html: originalHtml || buildFactsHtml(factsDraftText).html }}
                        onInput={(e) => {
                          // Mark as dirty when user types
                          isDraftDirtyRef.current = true;
                          if (!factsEditorRef.current) return;

                          try {
                            const raw = factsEditorRef.current.innerText.replace(/\r/g, '');
                            suppressHtmlSyncRef.current = true;
                            setFactsDraftText(raw);
                            if (isSessionTranscriptTxt) {
                              const normalized = raw; // Keep simple; future: VAD formatting
                              sessionAttachmentsStore.updateAttachmentPageText(att.id, 1, normalized);
                            }
                          } catch { }
                        }}
                        role="textbox"
                        aria-multiline="true"
                      />
                    </div>

                  </div>

                )}



                {activeTab === 'data' && (

                  <div className="data-pane">

                    {/* Check if we have any data to show */}
                    {(() => {
                      const hasMeasures = measures && measures.length > 0;
                      const hasAnyData = hasMeasures;
                      const measuresFailed = measuresProgress.status === 'failed' || (att as any)?.processingStatus?.status === 'failed';
                      const measuresError = (att as any)?.processingStatus?.error || (att as any)?.status?.textError || 'Structured data extraction failed.';

                      // If no data, show clean empty state
                      if (!hasAnyData && measuresFailed) {
                        return (
                          <div className="empty-state">
                            <div className="empty-icon" style={{ fontSize: '64px' }}>📄</div>
                            <h3>Data extraction stopped</h3>
                            <p>{measuresError}</p>
                          </div>
                        );
                      }

                      if (!hasAnyData && !measuresLoading) {
                        return (
                          <div className="empty-state">
                            <div className="empty-icon" style={{ fontSize: '64px' }}>📊</div>
                            <h3>No data displayed</h3>
                            <p>No structured data found on this page</p>
                          </div>
                        );
                      }

                      // If loading and no partial data yet, show full loading state
                      if (measuresLoading && !hasAnyData) {
                        return (
                          <div className="loading-inline" style={{ margin: '40px 0', textAlign: 'center' }}>
                            <span className="loading-spinner" />
                            <span>
                              Extracting data...
                              {measuresProgress.count > 0 ? ` (${measuresProgress.count} found so far)` : ''}
                            </span>
                          </div>
                        );
                      }

                      // Show data sections
                      return (
                        <>
                          {measuresLoading && (
                            <div className="loading-inline" style={{ marginBottom: '16px' }}>
                              <span className="loading-spinner" />
                              <span>
                                Extracting data...
                                {measuresProgress.count > 0 ? ` (${measuresProgress.count} found so far)` : ''}
                              </span>
                            </div>
                          )}

                          {hasMeasures && (
                            <div className="data-section">
                              <div className="data-section-header">
                                <h3>Data</h3>
                                <div className="data-section-description">
                                  Extracted structured tables and scores
                                </div>
                              </div>

                              <MeasuresEditor
                                measures={measures}
                                onMeasuresChange={setMeasures}
                                currentPage={selectedPage}
                                pageFiltering={false}
                                onUseAsFacts={(selectedMeasures) => {
                                  const facts = selectedMeasures.map(measure => ({
                                    id: `measure-${measure.id}-${Date.now()}`,
                                    text: `${measure.title || 'Measure'} - Page ${measure.page}`,
                                    group: `Page ${measure.page || 1}`
                                  }));

                                  const existingFacts = (att as any).facts || [];
                                  const combinedFacts = [...existingFacts, ...facts];
                                  sessionAttachmentsStore.setAttachmentFacts(att.id, combinedFacts as any);
                                }}
                              />
                            </div>
                          )}
                        </>
                      );
                    })()}

                  </div>

                )}






              </div>

            </div>

          </div>

        </div>

        <div className="modal-footer" style={{ display: 'flex', justifyContent: 'flex-end', alignItems: 'center' }}>
          <div>

            <button className="btn btn-primary" onClick={() => { saveFacts('explicit'); handleClose(); }}>Save and Close</button>

          </div>

        </div>

        <div className="modal-resizer" onMouseDown={onResizeMouseDown} title="Drag to resize" />

      </div>

      <ConfirmModal
        isOpen={showTranscriptDownloadConfirm}
        onClose={() => setShowTranscriptDownloadConfirm(false)}
        onConfirm={handleTranscriptDownload}
        title="Download transcript?"
        message="This transcript may contain protected health information (PHI). Download it only to an approved secure location."
        confirmText="Download TXT"
        cancelText="Cancel"
        variant="warning"
        icon="alert-triangle"
        overlayStyle={{ zIndex: 10002 }}
        portalToBody
      />

    </div >

  );

});



export default AttachmentDetailModal;

