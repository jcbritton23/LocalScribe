// Lightweight client for the attachments sidecar
// Uses environment VITE_ATTACHMENTS_URL or defaults to http://127.0.0.1:43319

export type PinScope = { scope: 'note' | 'section'; sectionKey?: string };
export type AttachmentMeta = { id: string; filename: string; mimetype: string; pages: number; size_bytes: number };
export type ExtractedText = { byPage: Record<number, string>; charCount: number };
export type ExtractedPageText = { text: string; ocr?: boolean; ocrEngine?: string | null; ocrTried?: boolean; ocrError?: string | null };
export type MeasuresPayload = {
  rows: import('../../types/measures').FlexibleTable[];
  computedAt: string;
  partial?: boolean;
  count?: number;
  status?: string;
  progress?: { completedPages: number; totalPages: number | null };
  error?: string | null;
};
export type PageImagesPayload = { images: { dataUrl: string; bbox?: number[] | null; caption?: string | null }[] };
export type ExtractedFact = { id: string; text: string; group?: string | null; source_span?: string | null };
export type AttachmentStatus = {
  codes?: string[];
  detectedType: string;
  details?: Record<string, string>;
  textStatus?: 'pending' | 'processing' | 'completed' | 'failed';
  textError?: string;
  measures_status?: 'pending' | 'queued' | 'processing' | 'completed' | 'failed';
  measuresStatus?: 'pending' | 'queued' | 'processing' | 'completed' | 'failed';
  missing?: boolean;
  httpStatus?: number;
};

const DEFAULT_BASE = 'http://127.0.0.1:43319';
const SIDECAR_TOKEN_HEADER = 'x-localscribe-sidecar-token';
let sidecarTokenPromise: Promise<string | null> | null = null;
let sidecarTokenResolved: string | null = null;
let sidecarRestartPromise: Promise<boolean> | null = null;
let sidecarStartupGracePromise: Promise<boolean> | null = null;
type SidecarFetchOptions = RequestInit & {
  recoverOnNetworkError?: boolean;
};

export function getAttachmentsBaseUrl(): string {
  const configured = ((import.meta as any)?.env?.VITE_ATTACHMENTS_URL || '').toString().trim();
  const base = configured || DEFAULT_BASE;
  return base.endsWith('/') ? base.slice(0, -1) : base;
}

export function buildAttachmentsUrl(path: string): string {
  const normalizedPath = path.startsWith('/') ? path : `/${path}`;
  return `${getAttachmentsBaseUrl()}${normalizedPath}`;
}

function url(path: string) { return buildAttachmentsUrl(path); }

function isAbsoluteHttpUrl(input: string): boolean {
  return /^https?:\/\//i.test(input);
}

function isLocalSidecarHost(hostname: string): boolean {
  const normalized = (hostname || '').trim().toLowerCase();
  return normalized === '127.0.0.1' || normalized === 'localhost' || normalized === '::1';
}

function resolveSidecarRequestUrl(input: string): string {
  if (!isAbsoluteHttpUrl(input)) {
    return buildAttachmentsUrl(input);
  }
  try {
    const parsed = new URL(input);
    if (!isLocalSidecarHost(parsed.hostname)) {
      throw new Error('Sidecar requests must target localhost only');
    }
    return parsed.toString();
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Invalid URL';
    throw new Error(`Invalid sidecar request URL: ${message}`);
  }
}

async function readSidecarTokenFromTauri(): Promise<string | null> {
  if (typeof window === 'undefined') return null;
  const bridgeReady = Boolean((window as any).__TAURI_INTERNALS__ || (window as any).__TAURI__);
  if (!bridgeReady) return null;
  try {
    const { invoke } = await import('@tauri-apps/api/core');
    const token = await invoke<string>('get_attachments_sidecar_token');
    if (typeof token !== 'string') return null;
    const trimmed = token.trim();
    return trimmed.length > 0 ? trimmed : null;
  } catch {
    return null;
  }
}

async function getSidecarToken(): Promise<string | null> {
  if (sidecarTokenResolved) return sidecarTokenResolved;
  if (sidecarTokenPromise === null) {
    sidecarTokenPromise = readSidecarTokenFromTauri();
  }
  const token = await sidecarTokenPromise;
  if (token) {
    sidecarTokenResolved = token;
    return token;
  }

  // Tauri bridge may not be ready yet during very early app bootstrap.
  // Avoid permanently caching null so later requests can re-attempt token fetch.
  sidecarTokenPromise = null;
  return null;
}

function clearSidecarTokenCache(): void {
  sidecarTokenResolved = null;
  sidecarTokenPromise = null;
}

export async function getSidecarAuthToken(): Promise<string | null> {
  return getSidecarToken();
}

function withSidecarAuthHeader(headersInit: HeadersInit | undefined, token: string | null): Headers {
  const headers = new Headers(headersInit || {});
  if (token && !headers.has(SIDECAR_TOKEN_HEADER)) {
    headers.set(SIDECAR_TOKEN_HEADER, token);
  }
  return headers;
}

async function restartAttachmentsSidecarFromTauri(): Promise<boolean> {
  if (typeof window === 'undefined') return false;
  const bridgeReady = Boolean((window as any).__TAURI_INTERNALS__ || (window as any).__TAURI__);
  if (!bridgeReady) return false;

  if (sidecarRestartPromise) return sidecarRestartPromise;

  sidecarRestartPromise = (async () => {
    try {
      const { invoke } = await import('@tauri-apps/api/core');
      const restarted = await invoke<boolean>('restart_attachments_sidecar');
      return Boolean(restarted);
    } catch {
      return false;
    } finally {
      sidecarRestartPromise = null;
    }
  })();

  return sidecarRestartPromise;
}

function isTransientSidecarNetworkError(error: unknown): boolean {
  return error instanceof TypeError;
}

function isResponseLike(value: unknown): value is Response {
  return typeof value === 'object' && value !== null && 'status' in value && 'ok' in value;
}

function attachmentsDebugEnabled(): boolean {
  if (typeof window === 'undefined') return false;
  if ((window as any).__LS_DEBUG_ATTACHMENTS === true) return true;
  try {
    return typeof localStorage !== 'undefined' && localStorage.getItem('lsDebugAttachments') === '1';
  } catch {
    return false;
  }
}

async function recoverAttachmentsSidecarConnection(retryDelayMs: number = 500): Promise<boolean> {
  const restarted = await restartAttachmentsSidecarFromTauri();
  if (!restarted) return false;
  await _delay(retryDelayMs);
  clearSidecarTokenCache();
  return true;
}

async function probeSidecarReadyOnce(path: string = '/healthz'): Promise<boolean> {
  const token = await getSidecarToken();
  if (!token) return false;

  try {
    const response = await fetch(buildAttachmentsUrl(path), {
      headers: withSidecarAuthHeader(undefined, token),
    });
    return response.ok;
  } catch {
    return false;
  }
}

async function waitForSidecarStartupGrace(graceMs: number = 2200): Promise<boolean> {
  if (sidecarStartupGracePromise) return sidecarStartupGracePromise;

  sidecarStartupGracePromise = (async () => {
    await _delay(graceMs);
    try {
      return await probeSidecarReadyOnce();
    } finally {
      sidecarStartupGracePromise = null;
    }
  })();

  return sidecarStartupGracePromise;
}

export async function waitForAttachmentsSidecarReady(
  options?: { timeoutMs?: number; intervalMs?: number; path?: string }
): Promise<boolean> {
  const timeoutMs = options?.timeoutMs ?? 5000;
  const intervalMs = options?.intervalMs ?? 250;
  const path = options?.path ?? '/healthz';
  const deadline = Date.now() + timeoutMs;

  while (Date.now() < deadline) {
    if (await probeSidecarReadyOnce(path)) {
      return true;
    }
    await _delay(intervalMs);
  }

  return false;
}

export async function restartAttachmentsSidecar(): Promise<boolean> {
  return recoverAttachmentsSidecarConnection();
}

export async function sidecarFetch(input: string, init?: SidecarFetchOptions): Promise<Response> {
  const resolvedUrl = resolveSidecarRequestUrl(input);
  const requestInit = init || {};
  const {
    recoverOnNetworkError = true,
    ...fetchInit
  } = requestInit;

  let token = await getSidecarToken();
  const hadInitialToken = Boolean(token);
  let headers = withSidecarAuthHeader(fetchInit.headers, token);
  let response: Response;
  try {
    response = await fetch(resolvedUrl, { ...fetchInit, headers });
  } catch (error) {
    if (!recoverOnNetworkError || !isTransientSidecarNetworkError(error)) {
      throw error;
    }
    const becameReachableDuringGrace = !hadInitialToken && await waitForSidecarStartupGrace();
    if (becameReachableDuringGrace) {
      token = await getSidecarToken();
      headers = withSidecarAuthHeader(fetchInit.headers, token);
      response = await fetch(resolvedUrl, { ...fetchInit, headers });
      if (isResponseLike(response) && response.status !== 401) return response;
    }
    const recovered = await recoverAttachmentsSidecarConnection(650);
    if (!recovered) {
      throw error;
    }
    token = await getSidecarToken();
    headers = withSidecarAuthHeader(fetchInit.headers, token);
    response = await fetch(resolvedUrl, { ...fetchInit, headers });
    const method = String(fetchInit.method || 'GET').toUpperCase();
    if ((method === 'GET' || method === 'HEAD') && (response.status === 429 || response.status === 503)) {
      const retryAfterHeader = response.headers.get('retry-after');
      const retryAfterSec = retryAfterHeader ? Number.parseFloat(retryAfterHeader) : Number.NaN;
      const retryDelayMs = Number.isFinite(retryAfterSec) && retryAfterSec > 0
        ? Math.min(2000, Math.round(retryAfterSec * 1000))
        : 350;
      await _delay(retryDelayMs);
      response = await fetch(resolvedUrl, { ...fetchInit, headers });
    }
  }
  if (response.status !== 401) return response;

  // Token may have rotated after sidecar restart; refresh token and retry once.
  clearSidecarTokenCache();
  token = await getSidecarToken();
  headers = withSidecarAuthHeader(fetchInit.headers, token);
  response = await fetch(resolvedUrl, { ...fetchInit, headers });
  if (response.status !== 401) return response;

  // If still unauthorized, ask native layer to restart sidecar and retry once.
  const restarted = await recoverAttachmentsSidecarConnection();
  if (!restarted) return response;

  token = await getSidecarToken();
  headers = withSidecarAuthHeader(fetchInit.headers, token);
  return fetch(resolvedUrl, { ...fetchInit, headers });
}

function _delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function buildMissingAttachmentStatus(message: string, httpStatus: number = 404): AttachmentStatus {
  return {
    detectedType: 'unknown',
    textStatus: 'failed',
    textError: message,
    measures_status: 'failed',
    measuresStatus: 'failed',
    missing: true,
    httpStatus,
  };
}

export function isMissingAttachmentStatus(status: AttachmentStatus | null | undefined): boolean {
  return Boolean(status?.missing || status?.httpStatus === 404);
}

async function fetchWithNetworkRetry(input: string, init: RequestInit, maxAttempts: number = 3): Promise<Response> {
  let lastError: unknown = null;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      return await sidecarFetch(input, init);
    } catch (error) {
      lastError = error;
      const isNetworkError = error instanceof TypeError;
      if (!isNetworkError || attempt >= maxAttempts) {
        throw error;
      }
      // If local sidecar is restarting/crashed, attempt one automatic restart mid-retry.
      if (attempt === 2) {
        try {
          await recoverAttachmentsSidecarConnection(650);
        } catch {
          // Best-effort only; continue retry flow.
        }
      }
      const jitter = Math.floor(Math.random() * 150);
      await _delay(Math.min(3000, 350 * (2 ** (attempt - 1))) + jitter);
    }
  }
  throw lastError instanceof Error ? lastError : new Error('attachments_request_failed');
}

function normalizeSttStatusText(statusText: string | null | undefined): string {
  const text = (statusText || '').trim();
  if (!text) return 'Processing...';

  // Hide backend internal counters like "(22/50)" from user-facing UI status.
  const withoutChunkCounter = text.replace(/\s*\(\s*\d+\s*\/\s*\d+\s*\)\s*/g, ' ').replace(/\s+/g, ' ').trim();
  return withoutChunkCounter || 'Processing...';
}

async function _postSttStreamWithRetry(
  form: FormData,
  headers?: Record<string, string>,
  options?: { retryNetworkErrors?: boolean }
): Promise<Response> {
  const streamUrl = url('/stt/stream');
  let lastError: unknown = null;
  const retryNetworkErrors = options?.retryNetworkErrors !== false;

  for (let attempt = 1; attempt <= 4; attempt++) {
    try {
      const res = await sidecarFetch(streamUrl, {
        method: 'POST',
        body: form,
        headers,
        recoverOnNetworkError: false,
      });
      if ((res.status === 429 || res.status === 503) && attempt < 4) {
        const retryAfterHeader = res.headers.get('retry-after');
        const retryAfterSec = retryAfterHeader ? Number.parseFloat(retryAfterHeader) : Number.NaN;
        const retryDelayMs = Number.isFinite(retryAfterSec) && retryAfterSec > 0
          ? Math.min(8000, Math.round(retryAfterSec * 1000))
          : (900 * attempt);
        await _delay(retryDelayMs);
        continue;
      }
      if (res.status >= 500 && attempt < 3) {
        await _delay(600 * attempt);
        continue;
      }
      return res;
    } catch (error) {
      lastError = error;
      if (retryNetworkErrors && error instanceof TypeError && attempt < 3) {
        // Sidecar may be restarting; give it a brief chance to recover.
        await _delay(750 * attempt);
        continue;
      }
      throw error;
    }
  }

  throw lastError instanceof Error ? lastError : new Error('stt_stream_request_failed');
}

export async function setSttBackendTarget(target: 'auto' | 'gpu' | 'cpu', device?: string | null): Promise<boolean> {
  try {
    const res = await sidecarFetch(url('/stt/backend-target'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ target, device: device ?? null }),
      recoverOnNetworkError: false,
    });
    return res.ok;
  } catch {
    return false;
  }
}

export async function setSttRuntime(runtime: 'auto' | 'pywhispercpp' | 'whisper_cli' | 'native'): Promise<boolean> {
  try {
    const res = await sidecarFetch(url('/stt/runtime'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ runtime }),
      recoverOnNetworkError: false,
    });
    return res.ok;
  } catch {
    return false;
  }
}

export async function deleteAttachment(id: string): Promise<boolean> {
  try {
    const res = await sidecarFetch(url(`/attachments/${id}`), { method: 'DELETE' });
    return res.ok;
  } catch {
    return false;
  }
}

/** Send the clinician's corrected image-OCR text to the sidecar so retrieval/facts never use the original. */
export async function saveCorrectedImageText(id: string, page: number, text: string): Promise<boolean> {
  try {
    const res = await sidecarFetch(url(`/attachments/${id}/text/page/${page}`), {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text }),
    });
    return res.ok;
  } catch {
    return false;
  }
}

/** Bring back the text as first read from an image, dropping any corrections. */
export async function discardImageTextCorrections(id: string): Promise<boolean> {
  try {
    const res = await sidecarFetch(url(`/attachments/${id}/text/corrections`), { method: 'DELETE' });
    return res.ok;
  } catch {
    return false;
  }
}

export async function releaseAttachmentSource(id: string): Promise<{ ok: boolean; hasThumbnailCache: boolean }> {
  try {
    const res = await sidecarFetch(url(`/attachments/${id}/release-source`), { method: 'POST' });
    if (!res.ok) {
      return { ok: false, hasThumbnailCache: false };
    }
    const data = await res.json().catch(() => ({}));
    return {
      ok: true,
      hasThumbnailCache: Boolean(data?.hasThumbnailCache),
    };
  } catch {
    return { ok: false, hasThumbnailCache: false };
  }
}

export async function heartbeat(): Promise<boolean> {
  try {
    const res = await sidecarFetch(url('/health/heartbeat'), { method: 'POST' });
    return res.ok;
  } catch {
    return false;
  }
}

export async function fetchAttachmentTables(id: string): Promise<{ tables: any[]; count: number; file_type: string } | null> {
  try {
    const res = await sidecarFetch(url(`/attachments/${id}/tables`), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({})
    });
    if (!res.ok) return null;
    const data = await res.json();
    if (data && Array.isArray(data.tables)) {
      return data as { tables: any[]; count: number; file_type: string };
    }
    return null;
  } catch {
    return null;
  }
}

export async function upload(file: File): Promise<AttachmentMeta> {
  // Prepare
  const attId = crypto.randomUUID();
  const prepare = await fetchWithNetworkRetry(
    url('/attachments/prepare'),
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ attachmentId: attId, mime: file.type, size: file.size, name: file.name })
    },
    4
  );
  if (!prepare.ok) throw new Error(`prepare failed: ${prepare.status}`);
  // Return a minimal meta; the sidecar defines different shapes but we normalize here
  return { id: attId, filename: file.name, mimetype: file.type || 'application/octet-stream', pages: 1, size_bytes: file.size };
}

export async function prepareAttachment(id: string, file: File): Promise<{ ok: true }> {
  const prepare = await fetchWithNetworkRetry(
    url('/attachments/prepare'),
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ attachmentId: id, mime: file.type, size: file.size, name: file.name })
    },
    4
  );
  if (!prepare.ok) throw new Error(`prepare failed: ${prepare.status}`);
  return { ok: true } as const;
}

// Upload raw content bytes to sidecar for extraction (RAM-only processing on sidecar side)
export async function uploadContent(id: string, file: File): Promise<{ ok: true }> {
  const res = await fetchWithNetworkRetry(url(`/attachments/${id}/content`), {
    method: 'PUT',
    headers: { 'Content-Type': file.type || 'application/octet-stream' },
    body: file,
  }, 4);
  if (!res.ok) throw new Error(`content upload failed: ${res.status}`);
  return { ok: true } as const;
}

export async function rehydrateAttachmentFromFile(id: string, file: File): Promise<{ ok: true }> {
  await prepareAttachment(id, file);
  await uploadContent(id, file);
  return { ok: true } as const;
}

export interface SttSegment {
  start: number;
  end: number;
  text: string;
}

export interface SttTranscriptionResult {
  text: string;
  segments: SttSegment[];
  isFinal: boolean;
  debug?: Record<string, unknown>;
}

const SUPPORTED_AUDIO_EXTS = ['.wav', '.mp3', '.m4a'] as const;
const SUPPORTED_AUDIO_MIMES = [
  'audio/wav',
  'audio/x-wav',
  'audio/mpeg',
  'audio/mp3',
  'audio/mp4',
  'audio/m4a',
  'audio/x-m4a',
] as const;

function isSupportedAudioFile(file: File): boolean {
  const name = (file?.name || '').toLowerCase();
  const mime = (file?.type || '').toLowerCase();
  return SUPPORTED_AUDIO_EXTS.some((ext) => name.endsWith(ext))
    || SUPPORTED_AUDIO_MIMES.includes(mime as typeof SUPPORTED_AUDIO_MIMES[number]);
}

// Transcribe audio via attachments sidecar /stt/stream. Returns { text, segments, isFinal, debug? }
export async function transcribeAudio(file: File): Promise<SttTranscriptionResult | null> {
  // Only proceed for audio-like types/extensions the backend supports
  if (!isSupportedAudioFile(file)) return null;

  const form = new FormData();
  form.append('file', file);
  // Accuracy defaults are set server-side; no need to pass params.
  let res: Response;
  try {
    const debugHeaders = { 'x-stt-debug': '1' } as Record<string, string>;
    res = await _postSttStreamWithRetry(form, debugHeaders);
  } catch (error: any) {
    if (error instanceof TypeError) {
      throw new Error(`Could not reach attachments STT service at ${getAttachmentsBaseUrl()} (stt/stream). Check that the sidecar is running on the configured port.`);
    }
    throw error;
  }
  if (!res.ok) {
    let detail: string | null = null;
    try { const payload = await res.json(); detail = payload?.detail || null; } catch { }
    throw new Error(detail || `transcribeAudio failed (${res.status})`);
  }
  const data = await res.json();
  if (data && typeof data.text === 'string' && Array.isArray(data.segments)) {
    return data as SttTranscriptionResult;
  }
  return null;
}

// Transcribe audio with progress tracking
export async function transcribeAudioWithProgress(
  file: File,
  onProgress?: (progress: number, estimatedTimeRemaining?: number, status?: string) => void,
  attachmentId?: string
): Promise<SttTranscriptionResult | null> {
  // Only proceed for audio-like types/extensions the backend supports
  if (!isSupportedAudioFile(file)) return null;

  const requestId = crypto.randomUUID();
  const requestStartedAt = Date.now();

  // Probe backend mode/runtime for diagnostics only.
  let backendProbeSummary: {
    backendTarget: string;
    ggmlVkDisable: string | null;
    sessionAvailable: boolean;
    whispercppAvailable: boolean;
    sessionModelId: string | null;
    runtimeConfigured: string;
    runtimeSelected: string | null;
  } | null = null;

  try {
    // Get STT probe data for backend diagnostics.
    const probeRes = await sidecarFetch(url('/stt/probe'));
    if (probeRes.ok) {
      const probeData = await probeRes.json();
      backendProbeSummary = {
        backendTarget: typeof probeData.backend_target === 'string' ? probeData.backend_target : 'auto',
        ggmlVkDisable: typeof probeData.ggml_vk_disable === 'string' ? probeData.ggml_vk_disable : null,
        sessionAvailable: !!probeData.session_stt,
        whispercppAvailable: !!probeData.whispercpp,
        sessionModelId: typeof probeData.session_model_id === 'string' ? probeData.session_model_id : null,
        runtimeConfigured: typeof probeData.stt_runtime_configured === 'string' ? probeData.stt_runtime_configured : 'auto',
        runtimeSelected: typeof probeData.stt_runtime_selected === 'string' ? probeData.stt_runtime_selected : null,
      };
      const backendMode = backendProbeSummary.backendTarget === 'cpu'
        ? 'cpu_forced'
        : backendProbeSummary.backendTarget === 'gpu'
          ? 'gpu_requested'
          : 'auto';
      console.info('[STT] Backend probe', {
        backendMode,
        backendTarget: backendProbeSummary.backendTarget,
        ggmlVkDisable: backendProbeSummary.ggmlVkDisable,
        whispercppAvailable: backendProbeSummary.whispercppAvailable,
        sessionModelId: backendProbeSummary.sessionModelId,
        runtimeConfigured: backendProbeSummary.runtimeConfigured,
        runtimeSelected: backendProbeSummary.runtimeSelected,
      });
    } else {
      console.warn('[STT] Backend probe unavailable; GPU/CPU mode could not be confirmed from /stt/probe');
    }
  } catch (error) {
    console.warn('Failed to get backend probe data', error);
  }

  let progressPollInterval: number | null = null;
  let progressSmoothInterval: number | null = null;
  let progressStallInterval: number | null = null;
  let progressPollInFlight = false;
  let progressPollEverSucceeded = false;
  let progressPollAttemptCount = 0;
  let progressPoll404Count = 0;
  let progressPoll404Warned = false;
  let latestProgressState: 'processing' | 'completed' | 'failed' | 'unknown' = 'unknown';
  let latestProgressError: string | undefined;
  let progressClosed = false;
  let serverProgress = 1;
  let displayProgress = 1;
  let latestEta: number | undefined;
  let latestStatus = 'Starting transcription...';
  let latestRuntime: string | undefined;
  let latestBackendMode: string | undefined;
  let lastEmittedProgress = -1;
  let lastEmittedStatus = '';
  let lastServerProgressUpdateAt = Date.now();
  let lastProgressLogAt = 0;
  let lastProgressLogValue = -1;
  let lastProgressLogStatus = '';
  let lastStallWarnAt = 0;

  const emitProgress = (force = false) => {
    const rounded = Math.min(100, Math.max(0, Math.round(displayProgress * 10) / 10));
    if (!force && rounded === lastEmittedProgress && latestStatus === lastEmittedStatus) return;
    lastEmittedProgress = rounded;
    lastEmittedStatus = latestStatus;
    // ETA is currently too noisy/unreliable for long-form uploads, so hide it.
    onProgress?.(rounded, undefined, latestStatus);
  };

  const clearProgressTimers = () => {
    if (progressPollInterval) {
      clearInterval(progressPollInterval);
      progressPollInterval = null;
    }
    if (progressSmoothInterval) {
      clearInterval(progressSmoothInterval);
      progressSmoothInterval = null;
    }
    if (progressStallInterval) {
      clearInterval(progressStallInterval);
      progressStallInterval = null;
    }
  };

  const closeProgress = (status: string = 'Complete', progress: number = 100, eta: number = 0) => {
    progressClosed = true;
    clearProgressTimers();
    serverProgress = progress;
    displayProgress = progress;
    latestEta = eta;
    latestStatus = status;
    emitProgress(true);
  };

  emitProgress(true);

  progressSmoothInterval = setInterval(() => {
    const delta = serverProgress - displayProgress;
    if (delta <= 0) return;
    const adaptiveStep = Math.max(0.2, Math.min(2.5, delta * 0.35));
    displayProgress = Math.min(serverProgress, displayProgress + adaptiveStep);
    emitProgress();
  }, 120);

  progressStallInterval = setInterval(() => {
    if (progressClosed || serverProgress >= 99) return;
    const now = Date.now();
    const stalledMs = now - lastServerProgressUpdateAt;
    if (stalledMs >= 15000 && now - lastStallWarnAt >= 15000) {
      console.warn('[STT] progress appears stalled', {
        requestId,
        progress: Number(serverProgress.toFixed(1)),
        status: latestStatus,
        runtime: latestRuntime,
        backendMode: latestBackendMode,
        etaSeconds: latestEta,
        stalledMs,
        attempts: progressPollAttemptCount,
        notFoundCount: progressPoll404Count,
      });
      lastStallWarnAt = now;
    }
  }, 2500);

  const pollServerProgress = async () => {
    if (progressClosed || progressPollInFlight) return;
    progressPollInFlight = true;
    progressPollAttemptCount += 1;
    const controller = new AbortController();
    const timeoutId = window.setTimeout(() => controller.abort(), 5000);
    try {
      const progressRes = await sidecarFetch(url(`/stt/progress/${requestId}`), {
        signal: controller.signal,
        cache: 'no-store',
      });
      if (!progressRes.ok) {
        if (progressRes.status === 404) {
          progressPoll404Count += 1;
          if (!progressPoll404Warned && progressPoll404Count >= 8) {
            progressPoll404Warned = true;
            console.warn('[STT] progress endpoint repeatedly returned 404', {
              requestId,
              attempts: progressPollAttemptCount,
              notFoundCount: progressPoll404Count,
            });
          }
        } else {
          console.warn('[STT] progress poll non-OK', { requestId, status: progressRes.status });
        }
        return;
      }
      if (progressClosed) return;
      const progressData = await progressRes.json();
      if (progressClosed) return;
      latestProgressState =
        progressData?.status === 'completed'
          ? 'completed'
          : progressData?.status === 'failed'
            ? 'failed'
            : progressData?.status === 'processing'
              ? 'processing'
              : 'unknown';
      latestProgressError = typeof progressData?.error === 'string' ? progressData.error : undefined;
      const p = typeof progressData?.progress === 'number' ? progressData.progress : null;
      const statusText = typeof progressData?.status_text === 'string'
        ? normalizeSttStatusText(progressData.status_text)
        : 'Processing...';
      const eta = typeof progressData?.estimated_time_remaining === 'number'
        ? progressData.estimated_time_remaining
        : undefined;
      const runtime = typeof progressData?.runtime === 'string' ? progressData.runtime : undefined;
      const backendMode = typeof progressData?.backend_mode === 'string' ? progressData.backend_mode : undefined;

      if (p != null) {
        progressPollEverSucceeded = true;
        const previousServerProgress = serverProgress;
        serverProgress = Math.max(serverProgress, Math.min(99, Math.max(0, p)));
        const progressIncreased = serverProgress > previousServerProgress + 0.01;
        if (progressIncreased) {
          lastServerProgressUpdateAt = Date.now();
        }
        if (typeof eta === 'number' && Number.isFinite(eta) && eta > 0) {
          latestEta = eta;
        }
        const statusChanged = statusText !== latestStatus;
        latestStatus = statusText;
        latestRuntime = runtime;
        latestBackendMode = backendMode;
        if (statusChanged) {
          lastServerProgressUpdateAt = Date.now();
        }
        const now = Date.now();
        const shouldLogProgress =
          statusChanged ||
          Math.abs(serverProgress - lastProgressLogValue) >= 5 ||
          now - lastProgressLogAt >= 20000 ||
          latestStatus !== lastProgressLogStatus;
        if (shouldLogProgress) {
          console.info('[STT] progress update', {
            requestId,
            progress: Number(serverProgress.toFixed(1)),
            status: latestStatus,
            runtime: latestRuntime,
            backendMode: latestBackendMode,
            etaSeconds: latestEta,
            attempts: progressPollAttemptCount,
            notFoundCount: progressPoll404Count,
          });
          lastProgressLogAt = now;
          lastProgressLogValue = serverProgress;
          lastProgressLogStatus = latestStatus;
        }
        if (statusChanged) emitProgress(true);
      }
      if (progressData?.status === 'failed') {
        console.error('[STT] progress endpoint reported failure', {
          requestId,
          progress: progressData?.progress,
          status: progressData?.status_text,
          runtime,
          backendMode,
          error: progressData?.error,
        });
      }
      if (progressData?.status === 'completed') {
        closeProgress('Complete', 100, 0);
      }
    } catch (err) {
      if (!progressClosed && (err as any)?.name !== 'AbortError') {
        console.warn('[STT] progress poll failed', { requestId, error: err instanceof Error ? err.message : String(err) });
      }
    } finally {
      clearTimeout(timeoutId);
      progressPollInFlight = false;
    }
  };

  // Poll server-side progress for real chunk completion state.
  progressPollInterval = setInterval(() => { void pollServerProgress(); }, 350);

  const fetchRecoveredResult = async (): Promise<SttTranscriptionResult | null> => {
    const resultRes = await sidecarFetch(url(`/stt/result/${requestId}`), { cache: 'no-store' });
    if (!resultRes.ok) return null;
    const resultData = await resultRes.json();
    if (resultData && typeof resultData.text === 'string' && Array.isArray(resultData.segments)) {
      return resultData as SttTranscriptionResult;
    }
    return null;
  };

  const waitForCompletionAndRecover = async (timeoutMs: number) => {
    const started = Date.now();
    while (Date.now() - started < timeoutMs) {
      if (latestProgressState === 'failed') {
        throw new Error(latestProgressError || 'transcription_failed');
      }
      if (latestProgressState === 'completed') {
        const recovered = await fetchRecoveredResult();
        if (recovered) return recovered;
      }
      await _delay(500);
    }
    return null;
  };

  try {
    const form = new FormData();
    form.append('file', file);
    form.append('request_id', requestId);
    if (attachmentId) {
      form.append('attachment_id', attachmentId);
    }

    const debugHeaders = { 'x-stt-debug': '1', 'x-stt-request-id': requestId } as Record<string, string>;
    const streamPromise = _postSttStreamWithRetry(form, debugHeaders, { retryNetworkErrors: false });
    // Start polling only after stream request has been dispatched to reduce early 404 races.
    void pollServerProgress();
    let res: Response;
    try {
      res = await streamPromise;
    } catch (streamError: any) {
      // Browser/transport can time out long-running stream requests while backend continues processing.
      // If progress is active, wait for completion and recover the result by request id.
      if (streamError instanceof TypeError && progressPollEverSucceeded) {
        console.warn('[STT] stream request dropped; attempting result recovery via progress/result endpoints', {
          requestId,
          attempts: progressPollAttemptCount,
          lastProgress: serverProgress,
          status: latestStatus,
        });
        const recovered = await waitForCompletionAndRecover(20 * 60 * 1000);
        if (recovered) {
          closeProgress('Complete', 100, 0);
          return recovered;
        }
      }
      throw streamError;
    }

    if (!res.ok) {
      let detail: string | null = null;
      try { const payload = await res.json(); detail = payload?.detail || null; } catch { }
      throw new Error(detail || `transcribeAudio failed (${res.status})`);
    }

    const data = await res.json();
    if (!progressPollEverSucceeded) {
      console.warn('[STT] progress polling did not return live updates; UI stayed on start state until completion', {
        requestId,
        attempts: progressPollAttemptCount,
        notFoundCount: progressPoll404Count,
      });
    }
    if (backendProbeSummary || data?.backend_target || data?.engine) {
      console.info('[STT] Transcription complete', {
        backendTarget: typeof data?.backend_target === 'string'
          ? data.backend_target
          : backendProbeSummary?.backendTarget ?? 'unknown',
        ggmlVkDisable: typeof data?.ggml_vk_disable === 'string'
          ? data.ggml_vk_disable
          : backendProbeSummary?.ggmlVkDisable ?? null,
        engine: typeof data?.engine === 'string' ? data.engine : 'whispercpp',
        backendMode: typeof data?.backend_mode === 'string' ? data.backend_mode : undefined,
      });
    }
    if (data?.debug && typeof data.debug === 'object') {
      console.info('[STT][debug] stream diagnostics', data.debug);
      const d = data.debug as any;
      if (typeof d.duration_sec === 'number') {
        console.info('[STT] Coverage summary', {
          durationSec: d.duration_sec,
          coverageStartSec: d.coverage_start_sec,
          coverageEndSec: d.coverage_end_sec,
          coverageRatio: d.coverage_ratio,
          chunkCount: d.chunk_count,
          textChars: d.text_chars
        });
      }
    }

    closeProgress('Complete', 100, 0);

    if (data && typeof data.text === 'string' && Array.isArray(data.segments)) {
      return data as SttTranscriptionResult;
    }
    return null;
  } catch (error: any) {
    progressClosed = true;
    clearProgressTimers();
    if (error instanceof TypeError) {
      throw new Error(`Could not reach attachments STT service at ${getAttachmentsBaseUrl()} (stt/stream). Check that the sidecar is running on the configured port.`);
    }
    throw error;
  }
}

// Try to fetch extracted text from sidecar; callers should gracefully handle errors
export async function fetchText(id: string): Promise<ExtractedText | null> {
  try {
    const res = await fetchWithNetworkRetry(
      url(`/attachments/${id}/text?maxPages=60&maxSeconds=30&maxBytes=${25 * 1024 * 1024}`),
      { method: 'GET' },
      3
    );
    if (!res.ok) return null;
    const data = await res.json();
    if (data && typeof data === 'object') {
      // Normalize expected shape
      const byPage = (data.byPage ?? data.pages ?? {}) as Record<number, string>;
      const charCount = typeof data.charCount === 'number' ? data.charCount : Object.values(byPage).join('').length;
      return { byPage, charCount };
    }
    return null;
  } catch {
    return null;
  }
}

// Fetch measures using same pattern as fetchText for consistency
export async function fetchMeasures(id: string, waitForCompletion: boolean = false): Promise<MeasuresPayload | null> {
  try {
    const debugEnabled = attachmentsDebugEnabled();
    // If waitForCompletion is true, poll status until extraction is done
    if (waitForCompletion) {
      const maxAttempts = 300; // 5 minutes max wait (handles large PDFs)
      let attempts = 0;

      while (attempts < maxAttempts) {
        // Check status first
        const statusRes = await fetchWithNetworkRetry(url(`/attachments/${id}/status`), { method: 'GET' }, 2).catch(() => null);
        if (statusRes?.status === 404) {
          console.warn('[ATTACHMENTS DEBUG] fetchMeasures saw missing attachment during status poll', {
            attachmentId: id,
            attempts,
          });
          return {
            rows: [],
            computedAt: new Date().toISOString(),
            partial: false,
            count: 0,
            status: 'failed',
            error: 'Attachment state was lost after the sidecar restarted. Reopen or reattach the file to continue.',
          };
        }
        if (statusRes?.ok) {
          const status = await statusRes.json();
          const measuresStatus = status.measures_status || status.measuresStatus;

          // If completed or failed, break and fetch measures
          if (measuresStatus === 'completed' || measuresStatus === 'failed') {
            break;
          }

          // If processing or pending, wait and retry
          if (measuresStatus === 'processing' || measuresStatus === 'pending' || measuresStatus === 'queued') {
            await new Promise(resolve => setTimeout(resolve, 1000)); // Wait 1 second
            attempts++;
            continue;
          }

          // Unknown status, break and try to fetch
          break;
        }

        // Status check failed (often transient sidecar hiccup); keep waiting and retry.
        await new Promise(resolve => setTimeout(resolve, 1000));
        attempts++;
        continue;
      }
    }

    // Fetch measures
    const res = await fetchWithNetworkRetry(url(`/attachments/${id}/measures`), { method: 'GET' }, 3);
    if (res.status === 404) {
      console.warn('[ATTACHMENTS DEBUG] fetchMeasures saw missing attachment on measures fetch', {
        attachmentId: id,
      });
      return {
        rows: [],
        computedAt: new Date().toISOString(),
        partial: false,
        count: 0,
        status: 'failed',
        error: 'Attachment state was lost after the sidecar restarted. Reopen or reattach the file to continue.',
      };
    }
    if (!res.ok) return null;
    const data = await res.json();

    if (debugEnabled) {
      console.debug('[ATTACHMENTS DEBUG] fetchMeasures raw response', {
        attachmentId: id,
        status: res.status,
        hasRowsArray: Array.isArray(data?.rows),
        rowCount: Array.isArray(data?.rows) ? data.rows.length : null,
        keys: data && typeof data === 'object' ? Object.keys(data) : null,
        firstRowKeys: Array.isArray(data?.rows) && data.rows[0] && typeof data.rows[0] === 'object' ? Object.keys(data.rows[0]) : null
      });
    }

    if (data) {
      if (data.rows && Array.isArray(data.rows)) {
        const progressInput = data.progress && typeof data.progress === 'object' ? data.progress : null;
        const completedPages = progressInput && typeof progressInput.completedPages === 'number'
          ? progressInput.completedPages
          : progressInput ? Number(progressInput.completedPages) || 0 : 0;
        const totalPagesRaw = progressInput?.totalPages;
        const totalPages = typeof totalPagesRaw === 'number' || totalPagesRaw === null
          ? totalPagesRaw
          : totalPagesRaw != null ? Number(totalPagesRaw) || null : null;
        return {
          rows: data.rows,
          computedAt: data.computedAt || new Date().toISOString(),
          partial: !!data.partial,
          count: typeof data.count === 'number' ? data.count : data.rows.length,
          status: typeof data.status === 'string' ? data.status : undefined,
          progress: progressInput ? { completedPages, totalPages } : undefined,
          error: typeof data.error === 'string' ? data.error : undefined,
        };
      } else if (Array.isArray(data)) {
        return {
          rows: data,
          computedAt: new Date().toISOString(),
          partial: false,
          count: data.length,
          status: 'completed',
          progress: undefined,
        };
      }
    }
    return null;
  } catch {
    return null;
  }
}

export async function fetchTables(id: string): Promise<{ tables: any[]; count: number; file_type: string } | null> {
  try {
    const debugEnabled = attachmentsDebugEnabled();
    // Call the tables endpoint directly - it handles Excel, DOCX, CSV, etc.
    const tablesUrl = url(`/attachments/${id}/tables`);
    if (debugEnabled) {
      console.debug('[TABLES DEBUG] Calling tables endpoint', { attachmentId: id, tablesUrl });
    }
    
    const res = await fetchWithNetworkRetry(tablesUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' }
    }, 3);
    
    if (debugEnabled) {
      console.debug('[TABLES DEBUG] Tables endpoint response status', { attachmentId: id, status: res.status });
    }
    
    if (!res.ok) {
      if (debugEnabled) {
        console.debug('[TABLES DEBUG] Tables endpoint failed', { attachmentId: id, status: res.status, statusText: res.statusText });
      }
      return null;
    }
    
    const data = await res.json();
    if (debugEnabled) {
      console.debug('[TABLES DEBUG] Tables endpoint response data', {
        attachmentId: id,
        rowCount: Array.isArray(data?.tables) ? data.tables.length : null,
        fileType: data?.file_type,
      });
    }
    
    return data as { tables: any[]; count: number; file_type: string };
    
  } catch (error) {
    const debugEnabled = attachmentsDebugEnabled();
    if (debugEnabled) {
      console.debug('[TABLES DEBUG] fetchTables error', { attachmentId: id, error });
    }
    return null;
  }
}

export async function fetchFacts(id: string): Promise<{ facts: ExtractedFact[] } | null> {
  try {
    const res = await fetchWithNetworkRetry(url(`/attachments/${id}/facts`), { method: 'GET' }, 3);
    if (!res.ok) return null;
    const data = await res.json();
    if (data && Array.isArray(data.facts)) return data as { facts: ExtractedFact[] };
    return null;
  } catch {
    return null;
  }
}

export async function fetchPageImages(id: string, page: number): Promise<PageImagesPayload | null> {
  try {
    const res = await fetchWithNetworkRetry(url(`/attachments/${id}/pages/${page}/images`), { method: 'GET' }, 3);
    if (!res.ok) return null;
    const data = await res.json();
    if (data && Array.isArray(data.images)) return data as PageImagesPayload;
    return { images: [] };
  } catch {
    return null;
  }
}

export async function saveFacts(id: string, facts: ExtractedFact[]) {
  const res = await sidecarFetch(url(`/attachments/${id}/facts`), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ facts }),
  });
  if (!res.ok) throw new Error(`saveFacts failed: ${res.status}`);
  return { ok: true } as const;
}

export async function fetchStatus(id: string): Promise<AttachmentStatus | null> {
  try {
    const res = await fetchWithNetworkRetry(url(`/attachments/${id}/status`), { method: 'GET' }, 3);
    if (res.status === 404) {
      console.warn('[ATTACHMENTS DEBUG] fetchStatus saw missing attachment', {
        attachmentId: id,
      });
      return buildMissingAttachmentStatus('Attachment state was lost after the sidecar restarted. Reopen or reattach the file to continue.');
    }
    if (!res.ok) return null;
    const data = await res.json();
    if (!data || typeof data !== 'object') return null;
    // Accept both legacy full diagnostics shape and slim status-only shape.
    if (Array.isArray((data as any).codes)) return data as AttachmentStatus;
    if (typeof (data as any).textStatus === 'string' || typeof (data as any).measuresStatus === 'string' || typeof (data as any).measures_status === 'string') {
      return data as AttachmentStatus;
    }
    return null;
  } catch {
    return null;
  }
}

export async function fetchPageText(id: string, page: number): Promise<ExtractedPageText | null> {
  try {
    const res = await fetchWithNetworkRetry(url(`/attachments/${id}/pages/${page}/text`), { method: 'GET' }, 3);
    if (!res.ok) return null;
    const data = await res.json();
    if (data && typeof data.text === 'string') return data as ExtractedPageText;
    return null;
  } catch {
    return null;
  }
}

export async function fetchPageCount(id: string): Promise<number | null> {
  try {
    const res = await fetchWithNetworkRetry(url(`/attachments/${id}/pages/count`), { method: 'GET' }, 3);
    if (!res.ok) return null;
    const data = await res.json();
    const n = typeof data?.pages === 'number' ? data.pages : null;
    return (n != null && n >= 0) ? n : null;
  } catch {
    return null;
  }
}


export async function ocrAttachmentText(id: string, page: number): Promise<ExtractedText | null> {
  try {
    const res = await sidecarFetch(url(`/attachments/${id}/text/ocr?pages=${page}`), {
      method: 'POST'
    });

    if (!res.ok) {
      let detail: string | null = null;
      try {
        const payload = await res.json();
        detail = typeof payload?.detail === 'string' ? payload.detail : null;
      } catch {
        // Ignore JSON parse errors for non-JSON responses
      }
      const message = detail ? `OCR text failed: ${detail}` : `OCR text failed (${res.status})`;
      throw new Error(message);
    }

    const data = await res.json();
    if (!data || typeof data !== 'object') {
      return null;
    }
    const byPage = (data.byPage ?? {}) as Record<number, string>;
    const charCount = typeof data.charCount === 'number' ? data.charCount : Object.values(byPage).join('').length;
    return { byPage, charCount };
  } catch (error) {
    console.warn('[OCR] text request failed', error);
    throw error;
  }
}

export async function ocrAttachmentMeasures(id: string, page: number): Promise<MeasuresPayload | null> {
  try {
    const res = await sidecarFetch(url(`/attachments/${id}/measures/ocr?pages=${page}`), {
      method: 'POST'
    });

    if (!res.ok) {
      let detail: string | null = null;
      try {
        const payload = await res.json();
        detail = typeof payload?.detail === 'string' ? payload.detail : null;
      } catch {
        // Ignore JSON parse errors for non-JSON responses
      }
      const message = detail ? `OCR data failed: ${detail}` : `OCR data failed (${res.status})`;
      throw new Error(message);
    }

    const data = await res.json();
    if (data && Array.isArray(data.rows)) {
      return {
        rows: data.rows,
        computedAt: data.computedAt || new Date().toISOString(),
        partial: !!data.partial,
        count: typeof data.count === 'number' ? data.count : data.rows.length,
        status: data.partial ? 'processing' : 'completed',
      };
    }
    if (Array.isArray(data)) {
      return {
        rows: data,
        computedAt: new Date().toISOString(),
        partial: false,
        count: data.length,
        status: 'completed',
      };
    }
    return null;
  } catch (error) {
    console.warn('[OCR] measures request failed', error);
    throw error;
  }
}

export async function pin(id: string, pin: PinScope) {
  // Placeholder; pinning is managed by the note store currently
  return { ok: true } as const;
}

function withSidecarTokenQuery(rawUrl: string, tokenOverride?: string): string {
  const token = (tokenOverride && tokenOverride.trim()) || sidecarTokenResolved || '';
  if (!token) return rawUrl;
  try {
    const parsed = new URL(rawUrl);
    if (!parsed.searchParams.get('sidecarToken')) {
      parsed.searchParams.set('sidecarToken', token);
    }
    return parsed.toString();
  } catch {
    return rawUrl;
  }
}

export function pageImageUrl(id: string, idx: number, tokenOverride?: string, cacheBuster?: string | number) {
  const baseUrl = withSidecarTokenQuery(url(`/attachments/${id}/pages/${idx}/image`), tokenOverride);
  if (cacheBuster === undefined || cacheBuster === null || cacheBuster === '') return baseUrl;
  try {
    const parsed = new URL(baseUrl);
    parsed.searchParams.set('v', String(cacheBuster));
    return parsed.toString();
  } catch {
    return baseUrl;
  }
}

export function pageThumbnailUrl(id: string, idx: number, tokenOverride?: string, cacheBuster?: string | number) {
  const baseUrl = withSidecarTokenQuery(url(`/attachments/${id}/pages/${idx}/thumb`), tokenOverride);
  if (cacheBuster === undefined || cacheBuster === null || cacheBuster === '') return baseUrl;
  try {
    const parsed = new URL(baseUrl);
    parsed.searchParams.set('v', String(cacheBuster));
    return parsed.toString();
  } catch {
    return baseUrl;
  }
}
