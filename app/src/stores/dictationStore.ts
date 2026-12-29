import { makeAutoObservable, runInAction } from 'mobx';
import { logger } from '../lib/logger';
import { settingsStore } from './settingsStore';
import { phrasebookStore } from './phrasebookStore';
import { getModelStatus } from '../config/models';
import { usageStore } from './usageStore';
import { licenseStore } from './licenseStore';
import { sessionStore } from './sessionStore';
import { notesStore } from './notesStore';
import { buildAttachmentsUrl, getSidecarAuthToken, prepareAttachment, sidecarFetch } from '../lib/api/attachments';
import { formatAudioTranscript } from '../lib/transcriptFormatting';
import { focusEditorAttachment } from '../lib/editorAttachmentsFocusBus';
import { troubleshootingStore, type AudioErrorCode } from './troubleshootingStore';

/**
 * LocalScribe STT Engine Architecture:
 * 
 * LIVE DICTATION (Real-time WebSocket streaming):
 *   - Engine: Whisper.cpp Distil-small
 *   - Use case: Real-time dictation into editor sections
 *   - Implementation: WebSocket connection to /stt/live endpoint
 *   - Performance: Low latency, optimized for streaming
 * 
 * SESSION RECORDINGS & ATTACHMENTS (Post-processing):
 *   - Engine: Whisper.cpp (Distil-medium)
 *   - Use case: Processing recorded audio files and attachments
 *   - Implementation: HTTP POST to /stt/stream endpoint
 *   - Performance: Higher quality, slower processing acceptable
 */
export type SttEngine = 'whispercpp' | 'sherpa';

export interface SttModelStatus {
  live_stt?: boolean;
  live_engine?: SttEngine;
  sherpa_punctuation_available?: boolean;
  session_stt: boolean;
  // Compatibility flag used by older UI code paths.
  faster_whisper: boolean;
  sherpa?: boolean;
  estRTF?: number | 'unknown';
}

/** A dictation model file the user chose. Null means the recommended model is used. */
export interface CustomSttModel {
  path: string;
  name: string;
  size_mb: number | null;
  /** The file is gone (moved or its drive is disconnected), so the recommended model is used for now. */
  missing: boolean;
}
export type SttRole = 'live' | 'session';
export type CustomSttModels = Record<SttRole, CustomSttModel | null>;

export interface DictationState {
  isRecording: boolean;
  isProcessing: boolean;
  currentTranscript: string;
  partialTranscript: string;
  // selectedEngine removed; backend reports active live engine
  modelStatus: SttModelStatus;
  customSttModels: CustomSttModels;
  modelStatusLoading: boolean;
  backendOnline: boolean;
  // STT warmup lifecycle for mini widget indicator
  sttWarming: boolean;
  sttWarmed: boolean;
  sttError?: string;
  avoidHitTerms: string[];
  avoidHitCount: number;
  processedAudioBuffer?: Array<{
    float32: number[];
    int16: number[];
    sampleRate: number;
    timestamp: number;
    energyLevel: number;
    hasEnergy: boolean;
  }>;
  // Session recording state
  isSessionRecording: boolean;
  isSessionPaused: boolean;
  isSessionStopping: boolean;
  sessionTranscript: string;
  sessionStartTime?: number;
  sessionPauseTime?: number;
  sessionRecordingTime: number;
  sessionTranscribedSeconds: number;
  sessionTranscribedChars: number;
  sessionChunkSuccessCount: number;
  sessionConsentAcknowledged: boolean;
}

// Note: Dictation settings are now managed through settingsStore

class DictationStore {
  private static instance: DictationStore;

  // Runtime state
  state: DictationState = {
    isRecording: false,
    isProcessing: false,
    currentTranscript: '',
    partialTranscript: '',
    modelStatus: {
      live_stt: false,
      live_engine: 'whispercpp',
      sherpa_punctuation_available: false,
      session_stt: false,
      faster_whisper: false,
      sherpa: false,
    },
    customSttModels: { live: null, session: null },
    modelStatusLoading: false,
    backendOnline: true,
    sttWarming: false,
    sttWarmed: false,
    avoidHitTerms: [],
    avoidHitCount: 0,
    isSessionRecording: false,
    isSessionPaused: false,
    isSessionStopping: false,
    sessionTranscript: '',
    sessionStartTime: undefined,
    sessionPauseTime: undefined,
    sessionRecordingTime: 0,
    sessionTranscribedSeconds: 0,
    sessionTranscribedChars: 0,
    sessionChunkSuccessCount: 0,
    sessionConsentAcknowledged: false,
  };

  // Computed properties that read from settingsStore
  get settings() {
    const unifiedSettings = settingsStore.getUnifiedSettings();
    const liveModeRaw = (typeof window !== 'undefined'
      ? (window.localStorage.getItem('DICTATION_LIVE_MODE') || '')
      : '').trim().toLowerCase();
    const liveMode = (liveModeRaw === 'final_only' || liveModeRaw === 'delta') ? liveModeRaw : 'final_only';
    return {
      engine: (this.state.modelStatus.live_engine || 'whispercpp') as SttEngine,
      // Use localStorage override; default to streaming mode.
      liveMode,
      preferSpeed: unifiedSettings.dictationPreferSpeed || false,
      destination: unifiedSettings.dictationDestination || 'cursor',
      pttKey: unifiedSettings.dictationPttKey || 'Space',
      autoPunctCaps: unifiedSettings.dictationAutoPunctCaps !== false,
      language: unifiedSettings.dictationLanguage || 'en',
      pttMode: unifiedSettings.dictationPttMode || 'hold',
      micDeviceId: unifiedSettings.dictationMicDeviceId || '',
      silenceTimeout: unifiedSettings.dictationSilenceTimeout !== false,
      sherpaPunctuation: unifiedSettings.dictationSherpaPunctuation === true,
    };
  }

  // Audio recording for live dictation (WebSocket streaming)
  private stream: MediaStream | null = null;
  private insertHistory: string[] = [];

  // Audio processing pipeline for dual engine support
  private audioContext: AudioContext | null = null;
  private audioProcessor: ScriptProcessorNode | null = null;
  private audioWorkletNode: AudioWorkletNode | null = null;
  private audioWorkletUrl: string | null = null;
  private outputGainNode: GainNode | null = null;
  private sourceNode: MediaStreamAudioSourceNode | null = null;
  private ws: WebSocket | null = null;
  private liveWsSeq: number = 0;

  // Framing/windowing for live streaming
  private readonly windowSamples: number = 16000; // ~1s at 16kHz
  private readonly overlapSamples: number = 3200; // ~200ms overlap
  private readonly frameSamples: number = 320; // 20ms frames at 16kHz
  private readonly livePacketSamples: number = 512; // Coalesced WS packet size at 16kHz
  private pendingChunks: Float32Array[] = [];
  private pendingLength: number = 0;
  private pendingChunkOffset: number = 0;
  private partialDebounceTimer: any = null;

  // Live dictation processing
  private accumulatedTranscript: string = '';
  private lastInsertedTranscript: string = '';
  private lastPartialText: string = '';  // Track last partial to compute deltas
  private modelsWarmedUp: boolean = false;
  private microphonePermissionGrantedOnce: boolean = false;
  private sttIdleUnloadTimer: number | null = null;
  private readonly sttIdleUnloadMs: number = 15 * 60 * 1000;
  private silenceTimeoutTimer: any = null;
  private lastActivityTime: number = 0;

  // Session recording processing (chunked with Whisper.cpp Distil-medium)
  private sessionMediaRecorder: MediaRecorder | null = null;
  private sessionStream: MediaStream | null = null;
  private sessionChunkTimer: number | null = null;
  private sessionAttachmentId: string | null = null;
  private sessionAudioChunks: Blob[] = [];  // Temporary buffer for current chunk
  private readonly sessionChunkDuration: number = 30000; // 30 second chunks
  private sessionChunkInFlight: boolean = false;
  private sessionChunkDrainRequested: boolean = false;
  private sessionChunkCycleSeq: number = 0;
  private sessionChunkReentrySkips: number = 0;

  // Shared timer management
  private sessionTimerInterval: number | null = null;

  // Usage tracking (PHI-free)
  private liveStartAt: number | null = null;
  private liveSegmentCount: number = 0;
  private liveSegmentDurations: number[] = [];
  private liveLastFinalAt: number | null = null;
  private liveConfidenceSum: number = 0;
  private liveConfidenceCount: number = 0;
  private liveErrors: number = 0;
  private liveLastErrCode: string | undefined = undefined;
  private liveFramesSent: number = 0;
  private liveWsMessages: number = 0;
  private livePartials: number = 0;
  private liveFinals: number = 0;
  private liveLastFrameAt: number | null = null;
  private liveLastMessageAt: number | null = null;
  private liveNoMessageWarnTimer: number | null = null;
  private liveLowInputWarnTimer: number | null = null;
  private liveAudioCallbackCount: number = 0;
  private liveSendErrors: number = 0;
  private modelStatusRetryTimer: number | null = null;
  private modelStatusRetryAttempt: number = 0;
  private liveAutoFlushTimer: number | null = null;
  private liveLastFlushAt: number = 0;
  private liveLastVoiceAt: number = 0;
  private liveSpokeSinceFlush: boolean = false;
  private liveFlushQueued: boolean = false;
  private liveFlushInFlight: boolean = false;
  private liveFlushSentAt: number = 0;
  private liveStopAwaitingFinal: boolean = false;
  private liveStopFlushResolver: (() => void) | null = null;
  private liveStopFlushTimer: number | null = null;
  private liveBackpressureDrops: number = 0;
  private liveBackpressureHighWaterWarnAt: number = 0;
  private readonly livePendingMaxSamples: number = 16000 * 10; // Keep at most ~10s queued client-side
  private readonly liveWsBufferedHighWaterBytes: number = 512 * 1024; // 512KB
  private readonly liveWsBufferedResumeBytes: number = 128 * 1024; // 128KB
  // Keep the destination stable through microphone permission and the final flush.
  private liveTarget: string | null = null;
  private liveStarting = false;
  private liveStopping = false;
  get liveNoteId(): string | null { return this.liveTarget; }
  get liveBusy(): boolean { return this.liveStarting || this.state.isRecording || this.liveStopping; }
  private liveCommitSeq: number = 0;
  private liveUiShadowText: string = '';
  private verifyStartAt: number | null = null;
  private verifySegmentCount: number = 0;
  private verifySegmentDurations: number[] = [];
  private verifyConfidenceSum: number = 0;
  private verifyConfidenceCount: number = 0;
  private verifyErrors: number = 0;
  private verifyLastErrCode: string | undefined = undefined;
  private audioTroubleshootLastAt: Partial<Record<AudioErrorCode, number>> = {};

  private constructor() {
    makeAutoObservable(this);
    this.initializeAsync();
  }

  public static getInstance(): DictationStore {
    if (!DictationStore.instance) {
      DictationStore.instance = new DictationStore();
    }
    return DictationStore.instance;
  }

  setSessionConsentAcknowledged(value: boolean) {
    this.state.sessionConsentAcknowledged = value;
  }

  private async initializeAsync(): Promise<void> {
    try {
      console.log('DictationStore: initializeAsync called');
      // Defer backend probing until dictation UI/actions are used.
      // This avoids noisy startup connection-refused logs while sidecars are still spinning up.
      logger.info('DictationStore', 'Dictation store initialized');
      void this.applyStartupSttPolicy();

      // Model status is checked only on startup
      // User can manually refresh if needed via dictation modal
    } catch (error) {
      console.error('DictationStore: Failed to initialize dictation store:', error);
      logger.error('DictationStore', 'Failed to initialize dictation store', { error });
    }
  }

  private async applyStartupSttPolicy(): Promise<void> {
    await this.waitForSettingsLoaded();
    const preloadOnStart = settingsStore.getUnifiedSettings().dictationLoadModelsOnAppStart === true;
    if (preloadOnStart) {
      await this.warmupSttModels();
      this.markSttActivity('startup_preload');
      return;
    }
    this.scheduleSttIdleUnload();
  }

  private async waitForSettingsLoaded(maxWaitMs: number = 10000): Promise<void> {
    if (settingsStore.isLoaded) return;
    const start = Date.now();
    while (!settingsStore.isLoaded && (Date.now() - start) < maxWaitMs) {
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }

  private markSttActivity(reason: string): void {
    this.lastActivityTime = Date.now();
    logger.debug('DictationStore', 'STT activity', { reason, at: this.lastActivityTime });
    this.scheduleSttIdleUnload();
  }

  private clearModelStatusRetry(): void {
    if (this.modelStatusRetryTimer) {
      clearTimeout(this.modelStatusRetryTimer);
      this.modelStatusRetryTimer = null;
    }
    this.modelStatusRetryAttempt = 0;
  }

  private scheduleModelStatusRetry(reason: string): void {
    if (this.modelStatusRetryTimer) return;
    this.modelStatusRetryAttempt += 1;
    const backoffMs = Math.min(30000, 2000 * this.modelStatusRetryAttempt);
    const timerHost = typeof window !== 'undefined' ? window : globalThis;
    logger.warn('DictationStore', 'STT probe offline, scheduling retry', {
      reason,
      attempt: this.modelStatusRetryAttempt,
      backoffMs,
    });
    this.modelStatusRetryTimer = timerHost.setTimeout(() => {
      this.modelStatusRetryTimer = null;
      void this.checkModelStatus().catch(() => undefined);
    }, backoffMs);
  }

  private reportAudioTroubleshoot(
    code: AudioErrorCode,
    message: string,
    severity: 'info' | 'warning' | 'error' = 'error',
    metadata?: Record<string, any>
  ): void {
    const now = Date.now();
    const last = this.audioTroubleshootLastAt[code] || 0;
    if (now - last < 15000) return;
    this.audioTroubleshootLastAt[code] = now;
    troubleshootingStore.addEvent(code, 'audio', message, severity, metadata);
  }

  private isWebSocketOpen(ws: WebSocket | null | undefined): ws is WebSocket {
    if (!ws) return false;
    const openFromCtor = (window as any)?.WebSocket?.OPEN;
    const expectedOpen = typeof openFromCtor === 'number' ? openFromCtor : 1;
    return ws.readyState === expectedOpen || ws.readyState === 1;
  }

  private isLiveVerboseLoggingEnabled(): boolean {
    try {
      return typeof window !== 'undefined' && window.localStorage.getItem('LS_LIVE_STT_VERBOSE') === '1';
    } catch {
      return false;
    }
  }

  private async requestMicrophoneStream(preferredSampleRate?: number): Promise<MediaStream> {
    const deviceId = this.settings.micDeviceId;
    const baseAudio = {
      channelCount: 1,
      echoCancellation: false,
      noiseSuppression: false,
      autoGainControl: false,
    } as const;

    let permissionState: 'granted' | 'denied' | 'prompt' | 'unknown' = this.microphonePermissionGrantedOnce
      ? 'granted'
      : 'unknown';
    try {
      const queried = await navigator.permissions?.query?.({ name: 'microphone' as PermissionName });
      if (queried?.state === 'granted' || queried?.state === 'denied' || queried?.state === 'prompt') {
        permissionState = queried.state;
      }
    } catch {
      // Some webviews do not expose microphone permission state; fall back to local success tracking.
    }

    // On first-ever permission request, use a single simple getUserMedia call.
    // The multi-attempt constrained fallback logic below can otherwise trigger
    // duplicate macOS/WebKit permission prompts before access is granted.
    if (permissionState !== 'granted') {
      console.log('DictationStore: Requesting initial microphone permission with simple constraints');
      const simpleStream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
      this.microphonePermissionGrantedOnce = true;
      return simpleStream;
    }

    const attempts: MediaStreamConstraints[] = [];

    if (deviceId) {
      attempts.push({
        audio: {
          deviceId: { exact: deviceId } as any,
          ...(preferredSampleRate ? { sampleRate: preferredSampleRate } : {}),
          ...baseAudio,
        },
        video: false,
      });
    }

    attempts.push(
      { audio: { ...(preferredSampleRate ? { sampleRate: preferredSampleRate } : {}), ...baseAudio }, video: false },
      { audio: baseAudio, video: false },
      { audio: true, video: false },
    );

    let lastErr: unknown = null;
    for (let i = 0; i < attempts.length; i += 1) {
      const constraints = attempts[i];
      try {
        console.log('DictationStore: Attempting microphone access with constraints:', constraints);
        const stream = await navigator.mediaDevices.getUserMedia(constraints);
        console.log('DictationStore: Microphone access successful');
        this.microphonePermissionGrantedOnce = true;

        if (deviceId && i > 0) {
          void this.updateSettings({ micDeviceId: '' }).catch((error) => {
            logger.warn('DictationStore', 'Failed to clear stale microphone selection after fallback success', { error });
          });
        }

        return stream;
      } catch (error: any) {
        console.error('DictationStore: Microphone access failed:', error);
        lastErr = error;
        const errorName = String(error?.name || '').toLowerCase();
        if (
          errorName === 'notallowederror' ||
          errorName === 'permissiondeniederror' ||
          errorName === 'notfounderror' ||
          errorName === 'devicesnotfounderror'
        ) {
          break;
        }

        const staleDeviceId = Boolean(
          deviceId &&
          i === 0 &&
          error?.name === 'OverconstrainedError' &&
          error?.constraint === 'deviceId'
        );
        if (staleDeviceId) {
          void this.updateSettings({ micDeviceId: '' }).catch((settingsError) => {
            logger.warn('DictationStore', 'Failed to clear invalid microphone deviceId after OverconstrainedError', { error: settingsError });
          });
        }
      }
    }

    throw lastErr || new Error('Unable to access microphone');
  }

  private getHotwordsProfileForActiveNote(): 'core' | 'report' {
    try {
      const noteId = this.liveTarget;
      const note = noteId ? notesStore.notes.find((n) => n.id === noteId) : undefined;
      const templateKey = (note?.templateKey || '').toLowerCase();
      if (!templateKey) return 'core';
      const reportHints = [
        'report',
        'evaluation',
        'eval',
        'assessment',
        'psychological',
        'neuropsych',
      ];
      return reportHints.some((hint) => templateKey.includes(hint)) ? 'report' : 'core';
    } catch {
      return 'core';
    }
  }

  private appendHotwordsProfileToWsUrl(url: string, profile: 'core' | 'report'): string {
    try {
      const parsed = new URL(url);
      parsed.searchParams.set('hotwordsProfile', profile);
      return parsed.toString();
    } catch {
      const sep = url.includes('?') ? '&' : '?';
      return `${url}${sep}hotwordsProfile=${encodeURIComponent(profile)}`;
    }
  }

  private appendSidecarTokenToWsUrl(url: string, token: string | null): string {
    if (!token) return url;
    try {
      const parsed = new URL(url);
      parsed.searchParams.set('sidecarToken', token);
      return parsed.toString();
    } catch {
      const sep = url.includes('?') ? '&' : '?';
      return `${url}${sep}sidecarToken=${encodeURIComponent(token)}`;
    }
  }

  private resolveAudioWorkletModuleUrl(): string {
    if (typeof window === 'undefined') {
      return '/audio/localscribe-input-worklet.js';
    }

    try {
      return new URL('/audio/localscribe-input-worklet.js', window.location.origin).toString();
    } catch {
      return '/audio/localscribe-input-worklet.js';
    }
  }

  private clearSttIdleUnloadTimer(): void {
    if (this.sttIdleUnloadTimer) {
      clearTimeout(this.sttIdleUnloadTimer);
      this.sttIdleUnloadTimer = null;
    }
  }

  private scheduleSttIdleUnload(): void {
    this.clearSttIdleUnloadTimer();
    if (this.state.isRecording || this.state.isSessionRecording || this.state.sttWarming) {
      return;
    }
    const timerHost = typeof window !== 'undefined' ? window : globalThis;
    this.sttIdleUnloadTimer = timerHost.setTimeout(() => {
      void this.handleSttIdleTimeout();
    }, this.sttIdleUnloadMs);
  }

  private async handleSttIdleTimeout(): Promise<void> {
    if (this.state.isRecording || this.state.isSessionRecording || this.state.sttWarming) {
      this.scheduleSttIdleUnload();
      return;
    }
    const preloadOnStart = settingsStore.getUnifiedSettings().dictationLoadModelsOnAppStart === true;
    if (preloadOnStart) {
      this.scheduleSttIdleUnload();
      return;
    }
    if (!this.modelsWarmedUp && !this.state.sttWarmed) {
      this.scheduleSttIdleUnload();
      return;
    }
    await this.unloadSttModels();
  }

  public async onDictationSurfaceOpened(): Promise<void> {
    this.markSttActivity('dictation_surface_opened');
    await this.checkModelStatus();
    if (!this.modelsWarmedUp && !this.state.sttWarming) {
      await this.warmupSttModels();
    }
    this.markSttActivity('dictation_surface_ready');
  }

  /**
   * Check STT model availability
   */
  async checkModelStatus(): Promise<void> {
    if (this.isLiveVerboseLoggingEnabled()) {
      console.log('DictationStore: checkModelStatus called');
    }

    // Set loading state
    runInAction(() => {
      this.state.modelStatusLoading = true;
    });

    try {
      if (this.isLiveVerboseLoggingEnabled()) {
        console.log('DictationStore: About to call probeSttModels...');
      }
      // First try to probe the backend for real-time status
      const probeStatus = await this.probeSttModels();
      if (this.isLiveVerboseLoggingEnabled()) {
        console.log('DictationStore: probeSttModels returned:', probeStatus);
      }
      const sessionStt = probeStatus.session_stt || probeStatus.faster_whisper || false;
      const liveStt = probeStatus.live_stt ?? false;

      // Use runInAction to ensure MobX reactivity
      runInAction(() => {
        const liveEngine = (probeStatus.live_engine || 'whispercpp') as SttEngine;
        this.state.modelStatus = {
          live_stt: liveStt,
          live_engine: liveEngine,
          sherpa_punctuation_available: probeStatus.sherpa_punctuation_available || false,
          session_stt: sessionStt,
          faster_whisper: sessionStt,
          sherpa: probeStatus.sherpa || false,
          estRTF: probeStatus.estRTF
        };
        this.state.modelStatusLoading = false;
        this.state.backendOnline = true;
        this.state.sttWarmed = this.modelsWarmedUp;
        this.state.sttError = undefined;
      });
      this.clearModelStatusRetry();

      logger.info('DictationStore', 'STT model status updated from backend probe', { status: this.state.modelStatus });
      if (liveStt || sessionStt) {
        this.reportAudioTroubleshoot('AUDIO_OK', 'Dictation backend reachable and STT models detected.', 'info');
      }
      if (this.isLiveVerboseLoggingEnabled()) {
        console.log('DictationStore: Model status updated:', this.state.modelStatus);
      }
    } catch (error) {
      if (this.isLiveVerboseLoggingEnabled()) {
        console.error('DictationStore: Failed to probe STT models:', error);
      }
      logger.error('DictationStore', 'Failed to probe STT models, falling back to config', { error });

      // Fallback to config-based status
      const modelStatus = getModelStatus();
      if (this.isLiveVerboseLoggingEnabled()) {
        console.log('DictationStore: Using fallback config:', modelStatus);
      }
      runInAction(() => {
        const sessionStt = modelStatus.session_stt || modelStatus.faster_whisper || false;
        const liveStt = (modelStatus as any).live_stt ?? false;
        const liveEngine = ((modelStatus as any).live_engine || 'whispercpp') as SttEngine;
        this.state.modelStatus = {
          live_stt: liveStt,
          live_engine: liveEngine,
          sherpa_punctuation_available: (modelStatus as any).sherpa_punctuation_available || false,
          session_stt: sessionStt,
          faster_whisper: sessionStt,
          sherpa: (modelStatus as any).sherpa || false,
          estRTF: 'unknown'
        };
        this.state.modelStatusLoading = false;
        this.state.backendOnline = false;
        this.state.sttWarmed = this.modelsWarmedUp;
        this.state.sttError = undefined;
      });
      this.scheduleModelStatusRetry(error instanceof Error ? error.message : 'probe_failed');
    }
  }

  /**
   * Ensure models are installed when missing. Runs once per session automatically.
   */
  // Removed auto-install helper to prevent blocking startup; installation is user-initiated via /stt/install

  /**
   * Directly update model status from backend response
   */
  async updateModelStatusFromBackend(): Promise<void> {
    if (this.isLiveVerboseLoggingEnabled()) {
      console.log('DictationStore: updateModelStatusFromBackend called');
    }

    try {
      const response = await sidecarFetch(buildAttachmentsUrl('/stt/probe'), {
        signal: AbortSignal.timeout(5000),
      });
      const data = await response.json();
      if (this.isLiveVerboseLoggingEnabled()) {
        console.log('DictationStore: Direct backend response:', data);
      }

      runInAction(() => {
        const sessionStt = data.session_stt || data.faster_whisper || false;
        const liveStt = data.live_stt ?? false;
        const liveEngine = (data.live_engine || 'whispercpp') as SttEngine;
        this.state.modelStatus = {
          live_stt: liveStt,
          live_engine: liveEngine,
          sherpa_punctuation_available: data.sherpa_punctuation_available || data.live_punctuation_available || false,
          session_stt: sessionStt,
          faster_whisper: sessionStt,
          sherpa: data.sherpa || false,
          estRTF: data.live_stt_rtf || data.session_stt_rtf || data.faster_whisper_rtf || 'unknown'
        };
        this.state.modelStatusLoading = false;
        this.state.backendOnline = true;
        this.state.sttWarmed = this.modelsWarmedUp;
        this.state.sttError = undefined;
      });

      if (this.isLiveVerboseLoggingEnabled()) {
        console.log('DictationStore: Model status updated directly:', this.state.modelStatus);
      }
    } catch (error) {
      if (this.isLiveVerboseLoggingEnabled()) {
        console.error('DictationStore: Direct backend update failed:', error);
      }
      runInAction(() => {
        this.state.backendOnline = false;
        this.state.modelStatusLoading = false;
        this.state.modelStatus = {
          live_stt: false,
          live_engine: 'whispercpp',
          sherpa_punctuation_available: false,
          session_stt: false,
          faster_whisper: false,
          sherpa: false,
          estRTF: 'unknown'
        } as any;
      });
    }
  }

  /**
   * Probe available STT models by calling backend /stt/probe
   */
  private async probeSttModels(): Promise<SttModelStatus> {
    if (this.isLiveVerboseLoggingEnabled()) {
      console.log('DictationStore: Calling backend /stt/probe...');
    }
    let lastError: unknown = null;
    let data: any = null;
    const maxAttempts = 8;
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      try {
        const response = await sidecarFetch(buildAttachmentsUrl('/stt/probe'), {
          method: 'GET',
          headers: {
            'Content-Type': 'application/json',
          },
          signal: AbortSignal.timeout(5000),
        });

        if (!response.ok) {
          throw new Error(`HTTP ${response.status}: ${response.statusText}`);
        }

        data = await response.json();
        break;
      } catch (error) {
        lastError = error;
        if (attempt >= maxAttempts) break;
        const delayMs = Math.min(2000, 200 * attempt);
        await new Promise((resolve) => setTimeout(resolve, delayMs));
      }
    }

    if (!data) {
      throw (lastError instanceof Error ? lastError : new Error('stt_probe_failed'));
    }

    runInAction(() => {
      this.state.backendOnline = true;
      this.state.customSttModels = { live: null, session: null, ...(data.custom_models || {}) };
    });
    if (this.isLiveVerboseLoggingEnabled()) {
      console.log('DictationStore: Backend response:', data);
    }

    return {
      live_stt: data.live_stt ?? false,
      live_engine: (data.live_engine || 'whispercpp') as SttEngine,
      sherpa_punctuation_available: data.sherpa_punctuation_available || data.live_punctuation_available || false,
      session_stt: data.session_stt || data.faster_whisper || false,
      faster_whisper: data.session_stt || data.faster_whisper || false,
      sherpa: data.sherpa || false,
      estRTF: data.live_stt_rtf || data.session_stt_rtf || data.faster_whisper_rtf || 'unknown'
    };
  }

  /**
   * Update dictation settings via settingsStore
   */
  async updateSettings(updates: any): Promise<void> {
    try {
      // Map the dictation settings to the settingsStore keys
      const settingsUpdates: any = {};

      if (updates.engine !== undefined) {
        settingsUpdates.dictationEngine = updates.engine;
      }
      if (updates.preferSpeed !== undefined) {
        settingsUpdates.dictationPreferSpeed = updates.preferSpeed;
      }
      if (updates.destination !== undefined) {
        settingsUpdates.dictationDestination = updates.destination;
      }
      if (updates.pttKey !== undefined) {
        settingsUpdates.dictationPttKey = updates.pttKey;
      }
      if (updates.autoPunctCaps !== undefined) {
        settingsUpdates.dictationAutoPunctCaps = updates.autoPunctCaps;
      }
      if (updates.language !== undefined) {
        settingsUpdates.dictationLanguage = updates.language;
      }
      if (updates.pttMode !== undefined) {
        settingsUpdates.dictationPttMode = updates.pttMode;
      }
      if (updates.micDeviceId !== undefined) {
        settingsUpdates.dictationMicDeviceId = updates.micDeviceId;
      }
      if (updates.silenceTimeout !== undefined) {
        settingsUpdates.dictationSilenceTimeout = updates.silenceTimeout;
      }
      if (updates.showSessionRecord !== undefined) {
        settingsUpdates.dictationShowSessionRecord = updates.showSessionRecord;
      }
      if (updates.sherpaPunctuation !== undefined) {
        settingsUpdates.dictationSherpaPunctuation = updates.sherpaPunctuation;
      }
      if (updates.loadModelsOnAppStart !== undefined) {
        settingsUpdates.dictationLoadModelsOnAppStart = updates.loadModelsOnAppStart;
      }

      await settingsStore.updateLegacyPrivacySettings(settingsUpdates);

      const ws = this.ws;
      if (updates.sherpaPunctuation !== undefined && this.isWebSocketOpen(ws)) {
        try {
          ws.send(JSON.stringify({
            type: 'settings',
            enablePunctuation: Boolean(updates.sherpaPunctuation),
          }));
        } catch (e) {
          logger.warn('DictationStore', 'Failed to push punctuation setting to active stream', { error: e });
        }
      }

      logger.info('DictationStore', 'Dictation settings updated via settingsStore', { updates });
      if (updates.loadModelsOnAppStart === true) {
        await this.warmupSttModels();
        this.markSttActivity('user_enabled_startup_preload');
      } else if (updates.loadModelsOnAppStart === false) {
        this.scheduleSttIdleUnload();
      }
    } catch (error) {
      logger.error('DictationStore', 'Failed to update dictation settings', { error });
      throw error;
    }
  }

  // Note: Settings are now loaded from settingsStore automatically

  /**
   * Start session recording (whole session transcript with chunked Whisper.cpp Distil-medium)
   */
  async startSessionRecording(): Promise<void> {
    try {
      this.markSttActivity('start_session_recording');
      await this.checkModelStatus();
      if (!this.modelsWarmedUp && !this.state.sttWarming) {
        await this.warmupSttModels();
      }
      if (!this.state.backendOnline) {
        this.reportAudioTroubleshoot('DICTATION_BACKEND_OFFLINE', 'Cannot start session recording while dictation service is offline.');
        throw new Error('Dictation service is offline. Use Reset Dictation Connection in Troubleshooting.');
      }
      if (!(this.state.modelStatus.session_stt || this.state.modelStatus.faster_whisper)) {
        this.reportAudioTroubleshoot('DICTATION_SESSION_MODEL_MISSING', 'Session transcription model is missing.');
        throw new Error('Session transcription model unavailable. Install "Session + Attachments (Distil Medium)" in Dictation settings.');
      }
      if (!licenseStore.canUseFeature('session_recording')) {
        throw new Error('Session recording is unavailable in the current test plan override.');
      }
      if (this.state.isSessionRecording) {
        logger.warn('DictationStore', 'Session recording already active');
        return;
      }

      // Check if we're already recording for dictation
      if (this.liveBusy) {
        throw new Error('Cannot start session recording while dictation is active');
      }

      // Create the session transcript attachment first
      const { sessionAttachmentsStore } = await import('./sessionAttachmentsStore');
      const { sessionStore } = await import('./sessionStore');
      const transcriptBlob = new Blob([''], { type: 'text/plain' });

      // Generate user-friendly session recording name
      const now = new Date();
      const dateStr = now.toLocaleDateString('en-US', {
        year: 'numeric',
        month: 'short',
        day: 'numeric'
      });
      const timeStr = now.toLocaleTimeString('en-US', {
        hour: 'numeric',
        minute: '2-digit',
        hour12: true
      });

      // Check for existing session recordings to determine sequence number
      const existingSessions = sessionAttachmentsStore.attachments.filter(att =>
        att.name.startsWith('Session Recording') && att.name.endsWith('.txt')
      );
      const sessionNumber = existingSessions.length + 1;

      const transcriptFile = new File([transcriptBlob], `Session Recording ${sessionNumber} - ${dateStr} ${timeStr}.txt`, {
        type: 'text/plain'
      });

      const attachment = await sessionAttachmentsStore.addAttachment(
        transcriptFile,
        'note',
        'Evidence/RAG',
        'Facts',
        'All Templates',
        undefined,
        'unknown',
        sessionStore.activeNoteId || undefined
      );

      // Initialize the attachment with empty text
      sessionAttachmentsStore.setAttachmentText(attachment.id, {
        byPage: { 1: '' },
        charCount: 0
      });

      // Register the attachment id with the sidecar so chunk transcription can
      // append text into the same in-memory attachment across the whole session.
      await prepareAttachment(attachment.id, transcriptFile);

      // Mark as processing
      sessionAttachmentsStore.startProcessing(attachment.id, 'Recording...');

      // Store attachment ID for appending chunks
      this.sessionAttachmentId = attachment.id;

      // Request microphone access
      this.sessionStream = await this.requestMicrophoneStream(16000);

      // Create MediaRecorder for chunked recording
      const mimeType = MediaRecorder.isTypeSupported('audio/webm;codecs=opus')
        ? 'audio/webm;codecs=opus'
        : 'audio/webm';

      this.sessionMediaRecorder = new MediaRecorder(this.sessionStream, {
        mimeType,
        audioBitsPerSecond: 128000
      });

      // Handle dataavailable events (collect chunks)
      this.sessionMediaRecorder.ondataavailable = (event) => {
        if (event.data && event.data.size > 0) {
          this.sessionAudioChunks.push(event.data);
          logger.info('DictationStore', 'Session chunk recorded', { size: event.data.size });
        }
      };

      // Start recording and set up chunk timer
      // Use timeslice to trigger ondataavailable every 10 seconds so chunks accumulate
      this.sessionMediaRecorder.start(10000);

      // Process chunks every minute
      this.sessionChunkTimer = window.setInterval(() => {
        this.processSessionChunk('timer');
      }, this.sessionChunkDuration);

      runInAction(() => {
        this.state.isSessionRecording = true;
        this.state.isSessionPaused = false;
        this.state.isSessionStopping = false;
        this.state.sessionConsentAcknowledged = false;
        this.state.sessionTranscript = '';
        this.state.sessionStartTime = Date.now();
        this.state.sessionPauseTime = undefined;
        this.state.sessionRecordingTime = 0;
        this.state.sessionTranscribedSeconds = 0;
        this.state.sessionTranscribedChars = 0;
        this.state.sessionChunkSuccessCount = 0;
      });
      this.verifyStartAt = this.state.sessionStartTime || Date.now();
      this.verifySegmentCount = 0;
      this.verifySegmentDurations = [];
      this.verifyConfidenceSum = 0;
      this.verifyConfidenceCount = 0;
      this.verifyErrors = 0;
      this.verifyLastErrCode = undefined;

      // Start the shared timer
      this.startSessionTimer();

      logger.info('DictationStore', 'Session recording started', { attachmentId: attachment.id });
      console.log('DictationStore: Session start - created attachment id:', attachment.id);
      this.reportAudioTroubleshoot(
        'DICTATION_SESSION_STARTED',
        'Session recording started.',
        'info',
        { engine: 'session_medium', chunkIntervalMs: this.sessionChunkDuration }
      );
    } catch (error) {
      logger.error('DictationStore', 'Failed to start session recording', { error });
      this.verifyErrors += 1;
      this.verifyLastErrCode = error instanceof Error ? error.message : String(error);
      // Cleanup on error
      this.cleanupSessionRecording();
      throw error;
    }
  }

  /**
   * Process and transcribe accumulated audio chunk
   */
  private async transcribeSessionChunkFallback(
    chunkBlob: Blob,
    context: {
      cycleId: number;
      trigger: 'timer' | 'pause' | 'stop' | 'drain';
      reason: 'primary_failed' | 'empty_or_low_coverage';
    }
  ): Promise<any | null> {
    try {
      const fallbackForm = new FormData();
      fallbackForm.append('file', chunkBlob, 'chunk.webm');
      const fallbackResponse = await sidecarFetch(buildAttachmentsUrl('/stt/session/chunk'), {
        method: 'POST',
        headers: { 'x-stt-debug': '1' },
        body: fallbackForm
      });

      if (!fallbackResponse.ok) {
        console.warn('[SessionChunk] Fallback /stt/session/chunk failed', {
          ...context,
          status: fallbackResponse.status,
          statusText: fallbackResponse.statusText
        });
        return null;
      }

      const fallbackResult = await fallbackResponse.json();
      console.log('[SessionChunk] Fallback /stt/session/chunk completed', {
        ...context,
        textLength: String(fallbackResult?.text || '').length,
        segmentCount: Array.isArray(fallbackResult?.segments) ? fallbackResult.segments.length : 0,
        durationSec: typeof fallbackResult?.duration === 'number' ? fallbackResult.duration : null
      });
      return fallbackResult;
    } catch (fallbackError) {
      console.warn('[SessionChunk] Fallback /stt/session/chunk threw error', {
        ...context,
        error: fallbackError instanceof Error ? fallbackError.message : String(fallbackError)
      });
      return null;
    }
  }

  private async processSessionChunk(trigger: 'timer' | 'pause' | 'stop' | 'drain' = 'timer'): Promise<void> {
    if (this.sessionChunkInFlight) {
      this.sessionChunkDrainRequested = true;
      this.sessionChunkReentrySkips += 1;
      console.warn('[SessionChunk] Processing already in flight, queuing drain', {
        trigger,
        reentrySkips: this.sessionChunkReentrySkips
      });
      return;
    }
    this.sessionChunkInFlight = true;
    let chunkBlobForRetry: Blob | null = null;
    let transcriptionCompleted = false;
    const cycleId = ++this.sessionChunkCycleSeq;
    console.log('[SessionChunk] Processing cycle started', {
      cycleId,
      trigger,
      timestamp: new Date().toISOString(),
      chunksAvailable: this.sessionAudioChunks.length,
      isRecording: this.state.isSessionRecording,
      isPaused: this.state.isSessionPaused,
      attachmentId: this.sessionAttachmentId
    });

    try {
      const shouldForceRecorderFlush =
        trigger === 'stop' || trigger === 'pause' || trigger === 'drain';
      const recorderCanFlush =
        Boolean(this.sessionMediaRecorder && this.sessionMediaRecorder.state === 'recording');

      if (this.sessionAudioChunks.length === 0 && !(shouldForceRecorderFlush && recorderCanFlush)) {
        console.log('[SessionChunk] No audio chunks to process');
        logger.info('DictationStore', 'No audio chunks to process');
        return;
      }

      console.log('[SessionChunk] Found audio chunks', {
        count: this.sessionAudioChunks.length,
        sizes: this.sessionAudioChunks.map(c => c.size)
      });

      // IMPORTANT: Request stop and wait for final data
      // Don't clear chunks yet - let ondataavailable finish first
      if (this.sessionMediaRecorder && this.sessionMediaRecorder.state === 'recording') {
        console.log('[SessionChunk] Requesting MediaRecorder stop');
        const recorder = this.sessionMediaRecorder;
        const chunksBeforeFlush = this.sessionAudioChunks.length;
        const bytesBeforeFlush = this.sessionAudioChunks.reduce((sum, chunk) => sum + chunk.size, 0);

        // Ask recorder to emit buffered data before stop; this reduces risk of losing
        // trailing audio that has not yet reached a timeslice callback.
        try {
          recorder.requestData();
        } catch {
          // Some runtimes can throw if requestData is not allowed in current state.
        }

        // Wait for the stop event to ensure all final dataavailable callbacks have fired.
        await new Promise<void>((resolve) => {
          let settled = false;
          const finish = () => {
            if (settled) return;
            settled = true;
            clearTimeout(timeout);
            resolve();
          };
          const timeout = setTimeout(() => {
            console.warn('[SessionChunk] Stop timeout, proceeding anyway');
            finish();
          }, 1000);

          recorder.addEventListener('stop', () => {
            console.log('[SessionChunk] MediaRecorder stopped');
            // Let pending ondataavailable tasks flush into sessionAudioChunks.
            setTimeout(finish, 60);
          }, { once: true });

          try {
            recorder.stop();
          } catch (stopErr) {
            console.warn('[SessionChunk] Recorder stop threw, proceeding with buffered chunks', stopErr);
            finish();
          }
        });

        const chunksAfterFlush = this.sessionAudioChunks.length;
        const bytesAfterFlush = this.sessionAudioChunks.reduce((sum, chunk) => sum + chunk.size, 0);
        console.log('[SessionChunk] Recorder flush delta', {
          chunksBeforeFlush,
          chunksAfterFlush,
          bytesBeforeFlush,
          bytesAfterFlush
        });
        console.log('[SessionDiag] Recorder flush summary', {
          cycleId,
          trigger,
          chunksBeforeFlush,
          chunksAfterFlush,
          bytesBeforeFlush,
          bytesAfterFlush,
        });
      }

      // NOW safe to read chunks (after stop completed)
      console.log('[SessionChunk] Final chunk count:', this.sessionAudioChunks.length);

      // Combine all chunks into a single blob
      const chunkBlob = new Blob(this.sessionAudioChunks, { type: 'audio/webm;codecs=opus' });
      chunkBlobForRetry = chunkBlob;
      console.log('[SessionChunk] Blob created', { size: chunkBlob.size });
      logger.info('DictationStore', 'Processing session chunk', { size: chunkBlob.size, cycleId, trigger });

      // Clear chunks for next iteration
      this.sessionAudioChunks = [];

      // Restart MediaRecorder BEFORE sending to backend (don't lose any audio)
      if (this.sessionStream && this.state.isSessionRecording && !this.state.isSessionPaused) {
        console.log('[SessionChunk] Restarting MediaRecorder');
        try {
          const mimeType = MediaRecorder.isTypeSupported('audio/webm;codecs=opus')
            ? 'audio/webm;codecs=opus'
            : 'audio/webm';
          this.sessionMediaRecorder = new MediaRecorder(this.sessionStream, {
            mimeType,
            audioBitsPerSecond: 128000
          });
          this.sessionMediaRecorder.ondataavailable = (event) => {
            if (event.data && event.data.size > 0) {
              this.sessionAudioChunks.push(event.data);
              logger.info('DictationStore', 'Session chunk recorded', { size: event.data.size });
            }
          };
          this.sessionMediaRecorder.start(10000); // 10 second timeslice
        } catch (restartError) {
          const detail = restartError instanceof Error ? restartError.message : String(restartError);
          this.reportAudioTroubleshoot(
            'DICTATION_ENGINE_FAIL',
            `Session recorder restart failed: ${detail}`,
            'error',
            { trigger, cycleId }
          );
          throw new Error(`Session recorder restart failed: ${detail}`);
        }
      }

      // Send chunk to backend for transcription
      console.log('[SessionChunk] Sending to backend', {
        url: buildAttachmentsUrl('/stt/stream'),
        blobSize: chunkBlob.size,
        blobType: chunkBlob.type,
        chunkCount: this.sessionAudioChunks.length + 1, // +1 because we just cleared it
        durationEstimate: `~${Math.floor(chunkBlob.size / 16000)}s`
      });

      // Verify blob has data
      if (chunkBlob.size === 0) {
        console.error('[SessionChunk] ERROR: Blob is empty! No audio data to send.');
        return;
      }

      const formData = new FormData();
      formData.append('file', chunkBlob, 'chunk.webm');
      formData.append('request_id', `session-${Date.now()}-${cycleId}`);
      if (this.sessionAttachmentId) {
        formData.append('attachment_id', this.sessionAttachmentId);
      }

      let result: any;
      let usedFallbackForPrimaryFailure = false;
      try {
        const fetchStartTime = Date.now();
        const response = await sidecarFetch(buildAttachmentsUrl('/stt/stream'), {
          method: 'POST',
          headers: { 'x-stt-debug': '1' },
          body: formData
        });

        const fetchDuration = Date.now() - fetchStartTime;
        console.log('[SessionChunk] Backend response received', {
          status: response.status,
          ok: response.ok,
          duration: `${fetchDuration}ms`
        });

        if (!response.ok) {
          let backendDetail = '';
          try {
            const payload = await response.json();
            backendDetail = String(payload?.detail || payload?.message || '').trim();
          } catch {
            // ignore JSON parse failures
          }
          throw new Error(backendDetail || `Transcription failed: ${response.status} ${response.statusText}`);
        }

        result = await response.json();
      } catch (primaryError) {
        console.warn('[SessionChunk] Primary /stt/stream failed; trying session fallback', {
          cycleId,
          trigger,
          error: primaryError instanceof Error ? primaryError.message : String(primaryError)
        });
        const fallbackResult = await this.transcribeSessionChunkFallback(chunkBlob, {
          cycleId,
          trigger,
          reason: 'primary_failed'
        });
        if (!fallbackResult) {
          throw primaryError;
        }
        result = fallbackResult;
        usedFallbackForPrimaryFailure = true;
        this.reportAudioTroubleshoot(
          'DICTATION_SESSION_FALLBACK_USED',
          'Session transcription fallback completed.',
          'warning',
          { cycleId, trigger, reason: 'primary_failed', blobBytes: chunkBlob.size }
        );
      }

      console.log('[SessionChunk] Response parsed', {
        hasText: !!result.text,
        textLength: result.text?.length || 0,
        hasSegments: Array.isArray(result.segments),
        segmentCount: result.segments?.length || 0,
        audioDuration: result.duration ? `${result.duration.toFixed(2)}s` : 'unknown',
        requestId: result?.request_id || null,
        engine: result?.engine || null
      });

      if (result?.debug && typeof result.debug === 'object') {
        const d = result.debug as any;
        console.info('[SessionChunk][debug]', {
          coverageRatio: d.coverage_ratio,
          chunkCount: d.chunk_count,
          durationSec: d.duration_sec,
          textChars: d.text_chars,
          coverageStartSec: d.coverage_start_sec,
          coverageEndSec: d.coverage_end_sec,
        });
      }

      const debugMeta = (result && typeof result.debug === 'object') ? (result.debug as any) : null;

      // Protect every session chunk against dropped speech, not only the final drain:
      // retry once via /stt/session/chunk when result is empty OR diagnostics suggest low coverage.
      const coverageRatio = typeof debugMeta?.coverage_ratio === 'number' ? debugMeta.coverage_ratio : null;
      const suspiciousCoverage =
        coverageRatio != null && coverageRatio >= 0 && coverageRatio < 0.88;
      const suspiciouslyShortForLongAudio =
        typeof result?.duration === 'number' &&
        result.duration > 20 &&
        String(result?.text || '').trim().length < 120;
      const shouldRetryForPossibleLoss = suspiciousCoverage || suspiciouslyShortForLongAudio;

      if (
        !usedFallbackForPrimaryFailure &&
        (!result?.text || !String(result.text).trim() || shouldRetryForPossibleLoss) &&
        chunkBlob.size >= 4096
      ) {
        console.warn('[SessionChunk] Retrying empty or low-coverage chunk via /stt/session/chunk', {
          trigger,
          chunkSize: chunkBlob.size,
          cycleId,
          reasonEmpty: !result?.text || !String(result.text).trim(),
          reasonCoverage: suspiciousCoverage,
          reasonShortForLongAudio: suspiciouslyShortForLongAudio,
          coverageRatio
        });
        const retryResult = await this.transcribeSessionChunkFallback(chunkBlob, {
          cycleId,
          trigger,
          reason: 'empty_or_low_coverage'
        });
        if (retryResult?.text && String(retryResult.text).trim()) {
          const currentText = String(result?.text || '').trim();
          const retryText = String(retryResult.text || '').trim();
          const preferRetry = retryText.length > Math.max(currentText.length + 24, Math.round(currentText.length * 1.15));

          if (!currentText || preferRetry) {
            result.text = retryText;
            if (Array.isArray(retryResult.segments)) {
              result.segments = retryResult.segments;
            }
            if (typeof retryResult.duration === 'number') {
              result.duration = retryResult.duration;
            }
            result.debug = (retryResult as any)?.debug || result.debug;
            console.log('[SessionChunk] Fallback /stt/session/chunk selected as better transcript', {
              originalChars: currentText.length,
              retryChars: retryText.length,
              segmentCount: Array.isArray(result.segments) ? result.segments.length : 0,
              usedRetry: true
            });
            this.reportAudioTroubleshoot(
              'DICTATION_SESSION_FALLBACK_USED',
              'Session transcription fallback was selected for low coverage.',
              'warning',
              { cycleId, trigger, reason: 'empty_or_low_coverage', blobBytes: chunkBlob.size }
            );
          } else {
            console.log('[SessionChunk] Fallback returned text, but kept original result', {
              originalChars: currentText.length,
              retryChars: retryText.length,
              usedRetry: false
            });
          }
        } else if (retryResult) {
          console.log('[SessionChunk] Fallback /stt/session/chunk also returned empty text');
        }
      }

      const finalDebugMeta = (result && typeof result.debug === 'object') ? (result.debug as any) : null;
      const finalCoverageStartSec = typeof finalDebugMeta?.coverage_start_sec === 'number'
        ? finalDebugMeta.coverage_start_sec
        : null;
      const finalCoverageEndSec = typeof finalDebugMeta?.coverage_end_sec === 'number'
        ? finalDebugMeta.coverage_end_sec
        : null;
      const finalCoverageWindowSec =
        finalCoverageStartSec != null && finalCoverageEndSec != null
          ? Math.max(0, finalCoverageEndSec - finalCoverageStartSec)
          : null;
      const finalResponseDurationSec = typeof result?.duration === 'number' ? Math.max(0, result.duration) : 0;
      const chunkProcessedSeconds = finalCoverageWindowSec != null
        ? finalCoverageWindowSec
        : finalResponseDurationSec;
      runInAction(() => {
        this.state.sessionTranscribedSeconds += chunkProcessedSeconds;
        this.state.sessionChunkSuccessCount += 1;
      });

      // Log VAD impact if available
      if (result.segments && Array.isArray(result.segments) && result.duration) {
        const totalSpeech = result.segments.reduce((sum: number, seg: any) => sum + ((seg.end || 0) - (seg.start || 0)), 0);
        const removed = result.duration - totalSpeech;
        const removedPct = result.duration > 0 ? (removed / result.duration * 100) : 0;
        console.log('[SessionChunk] VAD filtering', {
          originalDuration: `${result.duration.toFixed(2)}s`,
          speechKept: `${totalSpeech.toFixed(2)}s`,
          removed: `${removed.toFixed(2)}s`,
          removedPercent: `${removedPct.toFixed(1)}%`
        });
      }

      // Prefer segments when available for punctuation-based formatting
      const segments = Array.isArray(result.segments) ? result.segments as { start: number; end: number; text: string }[] : undefined;
      if (segments && segments.length > 0) {
        const durations = segments
          .map(seg => Math.max(0, (seg.end || 0) - (seg.start || 0)))
          .filter(d => d > 0);
        if (durations.length > 0) {
          this.verifySegmentDurations.push(...durations);
        }
        this.verifySegmentCount += segments.length;
      }
      if (typeof (result as any)?.confidence === 'number') {
        this.verifyConfidenceSum += (result as any).confidence;
        this.verifyConfidenceCount += 1;
      }

      const transcribedText = formatAudioTranscript(result.text || '', segments);
      const backendText = String(result.text || '');

      console.log('[SessionChunk] Transcribed text ready', {
        length: transcribedText.length,
        isTrimmed: transcribedText.trim().length === 0
      });
      console.log('[SessionDiag] Chunk transcription summary', {
        cycleId,
        trigger,
        attachmentId: this.sessionAttachmentId,
        requestId: result?.request_id || null,
        blobBytes: chunkBlob.size,
        backendTextLength: backendText.length,
        formattedTextLength: transcribedText.length,
        segmentCount: Array.isArray(result.segments) ? result.segments.length : 0,
        durationSec: typeof result?.debug?.duration_sec === 'number' ? result.debug.duration_sec : null,
        coverageRatio: typeof result?.debug?.coverage_ratio === 'number' ? result.debug.coverage_ratio : null
      });
      this.reportAudioTroubleshoot(
        'DICTATION_SESSION_CHUNK_COMPLETED',
        'Session recording chunk processed.',
        'info',
        {
          cycleId,
          trigger,
          blobBytes: chunkBlob.size,
          textChars: transcribedText.length,
          segmentCount: Array.isArray(result.segments) ? result.segments.length : 0,
          durationSec: typeof result?.duration === 'number' ? result.duration : null,
          coverageRatio: typeof result?.debug?.coverage_ratio === 'number' ? result.debug.coverage_ratio : null,
          fallbackUsed: usedFallbackForPrimaryFailure,
        }
      );

      if (transcribedText.trim()) {
        // Append transcribed text to the session attachment
        const { sessionAttachmentsStore } = await import('./sessionAttachmentsStore');
        if (this.sessionAttachmentId) {
          const attachmentBefore = sessionAttachmentsStore.getAttachmentById(this.sessionAttachmentId);
          const attachmentTextBefore = attachmentBefore?.text?.byPage?.[1] || '';
          const sessionTranscriptBefore = this.state.sessionTranscript || '';
          console.log('[SessionChunk] Appending text to attachment', {
            attachmentId: this.sessionAttachmentId,
            textLength: transcribedText.length
          });

          await sessionAttachmentsStore.appendAttachmentText(this.sessionAttachmentId, transcribedText);

          console.log('[SessionChunk] Text appended successfully');

          runInAction(() => {
            const existing = this.state.sessionTranscript || '';
            const incoming = transcribedText || '';
            if (!existing) {
              this.state.sessionTranscript = incoming;
            } else if (!incoming) {
              this.state.sessionTranscript = existing;
            } else if (/\n\s*$/.test(existing) || /^\s*\n/.test(incoming)) {
              this.state.sessionTranscript = `${existing}${incoming}`.replace(/[ \t]+\n/g, '\n');
            } else {
              this.state.sessionTranscript = `${existing} ${incoming}`;
            }
            this.state.sessionTranscribedChars += transcribedText.length;
          });
          const attachmentAfter = sessionAttachmentsStore.getAttachmentById(this.sessionAttachmentId);
          const attachmentTextAfter = attachmentAfter?.text?.byPage?.[1] || '';
          console.log('[SessionDiag] Chunk append summary', {
            cycleId,
            trigger,
            attachmentId: this.sessionAttachmentId,
            attachmentCharsBefore: attachmentTextBefore.length,
            attachmentCharsAfter: attachmentTextAfter.length,
            attachmentCharDelta: attachmentTextAfter.length - attachmentTextBefore.length,
            sessionTranscriptCharsBefore: sessionTranscriptBefore.length,
            sessionTranscriptCharsAfter: this.state.sessionTranscript.length,
            sessionTranscriptCharDelta: this.state.sessionTranscript.length - sessionTranscriptBefore.length,
          });

          logger.info('DictationStore', 'Session chunk transcribed and appended', {
            chunkLength: transcribedText.length,
            totalLength: this.state.sessionTranscript.length
          });
        } else {
          console.warn('[SessionChunk] No attachment ID to append to');
        }
      } else {
        console.log('[SessionChunk] Empty transcription result');
      }
      transcriptionCompleted = true;
    } catch (error) {
      if (!transcriptionCompleted && chunkBlobForRetry && chunkBlobForRetry.size > 0) {
        // Preserve unsent audio so transient sidecar/network failures do not drop a full chunk.
        this.sessionAudioChunks.unshift(chunkBlobForRetry);
        console.warn('[SessionChunk] Re-queued failed chunk for retry', {
          cycleId,
          trigger,
          requeuedBytes: chunkBlobForRetry.size,
          pendingChunks: this.sessionAudioChunks.length
        });
      }
      console.error('[SessionChunk] Error in processSessionChunk', {
        error: error instanceof Error ? error.message : String(error),
        stack: error instanceof Error ? error.stack : undefined
      });
      logger.error('DictationStore', 'Failed to process session chunk', { error, trigger, cycleId });
      this.reportAudioTroubleshoot(
        'DICTATION_TRANSCRIBE_FAILED',
        `Session transcription chunk failed: ${error instanceof Error ? error.message : String(error)}`,
        'error'
      );
      this.verifyErrors += 1;
      this.verifyLastErrCode = error instanceof Error ? error.message : String(error);
      // Continue recording even if one chunk fails
    } finally {
      this.sessionChunkInFlight = false;
      if (this.sessionChunkDrainRequested) {
        this.sessionChunkDrainRequested = false;
        if (this.state.isSessionRecording || this.sessionAudioChunks.length > 0) {
          void this.processSessionChunk('drain');
        }
      }
    }
  }

  /**
   * Wait for any in-flight chunk processing to finish (including queued drain pass).
   */
  private async waitForSessionChunkDrain(timeoutMs: number = 5 * 60 * 1000): Promise<boolean> {
    const start = Date.now();
    while (this.sessionChunkInFlight || this.sessionChunkDrainRequested) {
      if (Date.now() - start > timeoutMs) {
        console.warn('[SessionChunk] Drain wait timeout exceeded', {
          timeoutMs,
          inFlight: this.sessionChunkInFlight,
          drainRequested: this.sessionChunkDrainRequested,
          pendingChunks: this.sessionAudioChunks.length
        });
        return false;
      }
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    return true;
  }

  /**
   * Pause session recording
   */
  async pauseSessionRecording(): Promise<void> {
    try {
      if (!this.state.isSessionRecording || this.state.isSessionPaused) {
        logger.warn('DictationStore', 'No active session recording to pause');
        return;
      }

      // Process any remaining audio before pausing
      await this.processSessionChunk('pause');

      // Stop chunk timer
      if (this.sessionChunkTimer) {
        clearInterval(this.sessionChunkTimer);
        this.sessionChunkTimer = null;
      }

      // Pause MediaRecorder
      if (this.sessionMediaRecorder && this.sessionMediaRecorder.state === 'recording') {
        this.sessionMediaRecorder.pause();
      }

      // Pause the shared timer
      this.pauseSessionTimer();

      runInAction(() => {
        this.state.isSessionPaused = true;
        this.state.sessionPauseTime = Date.now();
      });
      this.markSttActivity('pause_session_recording');

      // Update attachment status
      const { sessionAttachmentsStore } = await import('./sessionAttachmentsStore');
      if (this.sessionAttachmentId) {
        sessionAttachmentsStore.startProcessing(this.sessionAttachmentId, 'Paused');
      }

      logger.info('DictationStore', 'Session recording paused');
      this.reportAudioTroubleshoot('DICTATION_SESSION_PAUSED', 'Session recording paused.', 'info', {
        recordedSeconds: this.state.sessionRecordingTime,
      });
    } catch (error) {
      logger.error('DictationStore', 'Failed to pause session recording', { error });
      throw error;
    }
  }

  /**
   * Resume session recording
   */
  async resumeSessionRecording(): Promise<void> {
    try {
      if (!this.state.isSessionRecording || !this.state.isSessionPaused) {
        logger.warn('DictationStore', 'No paused session recording to resume');
        return;
      }

      // Resume MediaRecorder
      if (this.sessionMediaRecorder && this.sessionMediaRecorder.state === 'paused') {
        this.sessionMediaRecorder.resume();
      }

      // Restart chunk timer
      this.sessionChunkTimer = window.setInterval(() => {
        this.processSessionChunk('timer');
      }, this.sessionChunkDuration);

      // Resume the shared timer
      this.resumeSessionTimer();

      runInAction(() => {
        this.state.isSessionPaused = false;
        this.state.sessionPauseTime = undefined;
      });
      this.markSttActivity('resume_session_recording');

      // Update attachment status
      const { sessionAttachmentsStore } = await import('./sessionAttachmentsStore');
      if (this.sessionAttachmentId) {
        sessionAttachmentsStore.startProcessing(this.sessionAttachmentId, 'Recording...');
      }

      logger.info('DictationStore', 'Session recording resumed');
      this.reportAudioTroubleshoot('DICTATION_SESSION_RESUMED', 'Session recording resumed.', 'info', {
        recordedSeconds: this.state.sessionRecordingTime,
      });
    } catch (error) {
      logger.error('DictationStore', 'Failed to resume session recording', { error });
      throw error;
    }
  }

  /**
   * Stop session recording and finalize transcript
   */
  async stopSessionRecording(): Promise<void> {
    const attachmentIdAtStop = this.sessionAttachmentId;
    try {
      if (this.state.isSessionStopping) {
        logger.info('DictationStore', 'Session stop already in progress');
        return;
      }
      if (!this.state.isSessionRecording) {
        logger.warn('DictationStore', 'No session recording active');
        return;
      }

      runInAction(() => {
        this.state.isSessionStopping = true;
        // Prevent recorder restart during final drain.
        this.state.isSessionPaused = true;
      });

      // Stop chunk timer
      if (this.sessionChunkTimer) {
        clearInterval(this.sessionChunkTimer);
        this.sessionChunkTimer = null;
      }

      // Stop the shared timer immediately so UI reflects stop intent on first click.
      this.stopSessionTimer();

      const { sessionAttachmentsStore } = await import('./sessionAttachmentsStore');
      if (attachmentIdAtStop) {
        sessionAttachmentsStore.startProcessing(attachmentIdAtStop, 'Finalizing transcript...');
      }

      // Drain all pending audio before finalizing attachment state.
      // Multiple passes are intentional: a stop can race with an in-flight timer chunk.
      for (let i = 0; i < 3; i += 1) {
        await this.processSessionChunk(i === 0 ? 'stop' : 'drain');
        const drained = await this.waitForSessionChunkDrain();
        if (!drained) {
          this.reportAudioTroubleshoot(
            'DICTATION_SESSION_DRAIN_INCOMPLETE',
            'Session finalization timed out while draining recorded audio.',
            'error',
            { pass: i + 1, pendingChunks: this.sessionAudioChunks.length, inFlight: this.sessionChunkInFlight }
          );
          throw new Error('Session transcription did not finish within five minutes. The transcript was not marked ready.');
        }
        if (!this.sessionChunkInFlight && !this.sessionChunkDrainRequested && this.sessionAudioChunks.length === 0) {
          break;
        }
      }

      if (this.sessionChunkInFlight || this.sessionChunkDrainRequested || this.sessionAudioChunks.length > 0) {
        this.reportAudioTroubleshoot(
          'DICTATION_SESSION_DRAIN_INCOMPLETE',
          'Session finalization left recorded audio pending.',
          'error',
          {
            pendingChunks: this.sessionAudioChunks.length,
            inFlight: this.sessionChunkInFlight,
            drainRequested: this.sessionChunkDrainRequested,
          }
        );
        throw new Error('Session transcription could not finish all recorded audio. The transcript was not marked ready.');
      }

      // Mark attachment as completed
      const finalizedAttachmentId = attachmentIdAtStop;
      if (finalizedAttachmentId) {
        const finalizedAttachment = sessionAttachmentsStore.getAttachmentById(finalizedAttachmentId);
        const finalizedText = Object.values(finalizedAttachment?.text?.byPage || {}).join('\n').trim();
        if (!finalizedAttachment || !finalizedText) {
          throw new Error('No transcript text was produced. Check the microphone input and try the recording again.');
        }

        sessionAttachmentsStore.completeProcessing(finalizedAttachmentId);
        logger.info('DictationStore', 'Session transcript finalized', {
          attachmentId: finalizedAttachmentId,
          transcriptLength: finalizedText.length
        });
        const recordedSeconds = this.state.sessionStartTime
          ? Math.max(0, Math.round((Date.now() - this.state.sessionStartTime) / 1000))
          : Math.max(0, Math.round(this.state.sessionRecordingTime));
        this.reportAudioTroubleshoot(
          'DICTATION_SESSION_FINALIZED',
          'Session transcript finalized successfully.',
          'info',
          {
            recordedSeconds,
            transcribedSeconds: this.state.sessionTranscribedSeconds,
            transcriptChars: finalizedText.length,
            successfulChunks: this.state.sessionChunkSuccessCount,
            transcriptionErrors: this.verifyErrors,
          }
        );
      }
      if (finalizedAttachmentId) {
        focusEditorAttachment(finalizedAttachmentId);
      }

      // Capture verification metrics before cleanup resets the session timer.
      const completedSessionSeconds = Math.max(0, Math.round(this.state.sessionRecordingTime));
      const completedTranscriptLength = this.state.sessionTranscript.length;
      const completedAvgSegmentSec = this.verifySegmentDurations.length
        ? this.verifySegmentDurations.reduce((a, b) => a + b, 0) / this.verifySegmentDurations.length
        : undefined;
      const completedMaxSegmentSec = this.verifySegmentDurations.length
        ? Math.max(...this.verifySegmentDurations)
        : undefined;

      // Cleanup recording resources
      this.cleanupSessionRecording();
      this.markSttActivity('stop_session_recording');

      try {
        usageStore.recordDictation({
          at: Date.now(),
          minutes: Math.max(0, Math.round(completedSessionSeconds / 60)),
          type: 'session'
        });
        usageStore.recordDictationDetail({
          at: Date.now(),
          engine: 'session_medium',
          mode: 'verify',
          sessionSeconds: completedSessionSeconds,
          segments: this.verifySegmentCount || undefined,
          avgSegmentSec: completedAvgSegmentSec,
          maxSegmentSec: completedMaxSegmentSec,
          confidenceAvg: this.verifyConfidenceCount > 0 ? this.verifyConfidenceSum / this.verifyConfidenceCount : undefined,
          hotwordsLoaded: false,
          language: this.settings.language,
          errors: this.verifyErrors || undefined,
          lastErrCode: this.verifyLastErrCode,
          offlineOnly: settingsStore.getLegacyPrivacySettings().offlineOnlyMode === true,
          egressBlocked: undefined
        });
      } catch (e) {
        console.warn('[Usage] Failed to record dictation verify usage', e);
      }

      logger.info('DictationStore', 'Session recording stopped', {
        transcriptLength: completedTranscriptLength
      });
      console.log('DictationStore: Session stop - final text length:', completedTranscriptLength);
    } catch (error) {
      logger.error('DictationStore', 'Failed to stop session recording', { error });
      if (attachmentIdAtStop) {
        try {
          const { sessionAttachmentsStore } = await import('./sessionAttachmentsStore');
          sessionAttachmentsStore.failProcessing(
            attachmentIdAtStop,
            error instanceof Error ? error.message : 'Session transcription failed before it was ready.'
          );
        } catch {
          // Best-effort: preserve the original stop error if attachment state cannot be updated.
        }
      }
      this.cleanupSessionRecording();
      throw error;
    }
  }

  /**
   * Clean up session recording resources
   */
  private cleanupSessionRecording(): void {
    // Stop and cleanup MediaRecorder
    if (this.sessionMediaRecorder) {
      if (this.sessionMediaRecorder.state !== 'inactive') {
        this.sessionMediaRecorder.stop();
      }
      this.sessionMediaRecorder = null;
    }

    // Stop media stream
    if (this.sessionStream) {
      this.sessionStream.getTracks().forEach(track => track.stop());
      this.sessionStream = null;
    }

    // Clear chunk timer
    if (this.sessionChunkTimer) {
      clearInterval(this.sessionChunkTimer);
      this.sessionChunkTimer = null;
    }

    // Clear temporary data
    this.sessionAudioChunks = [];
    this.sessionAttachmentId = null;
    this.sessionChunkInFlight = false;
    this.sessionChunkDrainRequested = false;
    this.stopSessionTimer();
    runInAction(() => {
      this.state.isSessionRecording = false;
      this.state.isSessionPaused = false;
      this.state.isSessionStopping = false;
      this.state.sessionConsentAcknowledged = false;
      this.state.sessionStartTime = undefined;
      this.state.sessionPauseTime = undefined;
      this.state.sessionRecordingTime = 0;
      this.state.sessionTranscribedSeconds = 0;
      this.state.sessionTranscribedChars = 0;
      this.state.sessionChunkSuccessCount = 0;
    });

    logger.info('DictationStore', 'Session recording resources cleaned up');
  }


  /**
   * Start audio recording
   */
  async startRecording(): Promise<void> {
    if (this.liveBusy) return;
    try {
      this.markSttActivity('start_live_dictation');
      const target = sessionStore.activeNoteId;
      if (!target) throw new Error('Select a session before dictating.');
      this.liveStarting = true;
      if (this.state.isSessionRecording) throw new Error('Stop session recording before dictating.');
      // Live dictation requires active live STT availability.
      if (!this.state.modelStatus.live_stt) {
        this.reportAudioTroubleshoot('DICTATION_LIVE_MODEL_MISSING', 'Live dictation model unavailable at recording start.');
        throw new Error('Live dictation model unavailable');
      }

      this.liveTarget = target;
      // Request microphone access with DSP OFF for optimal STT processing
      // DSP disabled: no echo cancel, AGC, or noise suppression for better STT accuracy
      const stream = await this.requestMicrophoneStream(16000);
      if (this.liveTarget !== target || !notesStore.notes.some(n => n.id === target)) {
        stream.getTracks().forEach(track => track.stop());
        return;
      }
      this.stream = stream;

      // Setup audio processing pipeline for live streaming
      this.setupAudioPipeline();
      void this.openWebSocket();

      runInAction(() => {
        this.state.isRecording = true;
        this.state.currentTranscript = '';
        this.state.partialTranscript = '';
        this.state.sttError = undefined;
        this.accumulatedTranscript = '';
        this.lastInsertedTranscript = '';
        this.lastPartialText = '';
      });
      this.liveStartAt = Date.now();
      this.liveSegmentCount = 0;
      this.liveSegmentDurations = [];
      this.liveLastFinalAt = null;
      this.liveConfidenceSum = 0;
      this.liveConfidenceCount = 0;
      this.liveErrors = 0;
      this.liveLastErrCode = undefined;
      this.liveFramesSent = 0;
      this.liveWsMessages = 0;
      this.livePartials = 0;
      this.liveFinals = 0;
      this.liveLastFrameAt = null;
      this.liveLastMessageAt = null;
      this.liveAudioCallbackCount = 0;
      this.liveSendErrors = 0;
      this.liveCommitSeq = 0;
      this.liveUiShadowText = '';
      this.pendingChunks = [];
      this.pendingLength = 0;
      this.pendingChunkOffset = 0;
      // Anchor flush timers at session start so max-interval logic does not fire
      // immediately after the first voiced packet.
      this.liveLastFlushAt = Date.now();
      this.liveLastVoiceAt = Date.now();
      this.liveSpokeSinceFlush = false;
      this.liveFlushQueued = false;
      this.liveFlushInFlight = false;
      this.liveFlushSentAt = 0;
      this.liveStopAwaitingFinal = false;
      this.liveStopFlushResolver = null;
      if (this.liveStopFlushTimer) {
        clearTimeout(this.liveStopFlushTimer);
        this.liveStopFlushTimer = null;
      }
      this.liveBackpressureDrops = 0;
      this.liveBackpressureHighWaterWarnAt = 0;
      if (this.liveNoMessageWarnTimer) {
        clearTimeout(this.liveNoMessageWarnTimer);
        this.liveNoMessageWarnTimer = null;
      }
      if (this.liveLowInputWarnTimer) {
        clearTimeout(this.liveLowInputWarnTimer);
        this.liveLowInputWarnTimer = null;
      }
      this.startSilenceTimer();
      this.startLiveAutoFlush();

      this.liveNoMessageWarnTimer = window.setTimeout(() => {
        if (!this.state.isRecording) return;
        if (this.liveFramesSent === 0) {
          const wsState = this.ws?.readyState ?? null;
          const wsOpenOrConnecting = wsState === 0 || wsState === 1;
          const shouldFallbackToScript =
            this.liveAudioCallbackCount > 50 &&
            !!this.audioWorkletNode &&
            !this.audioProcessor &&
            wsOpenOrConnecting;
          console.warn('[LiveSTT] No audio frames sent after start', {
            audioCallbacks: this.liveAudioCallbackCount,
            audioContextState: this.audioContext?.state,
            hasWorklet: !!this.audioWorkletNode,
            hasScriptProcessor: !!this.audioProcessor,
            wsReadyState: wsState,
            wsMessages: this.liveWsMessages,
            sendErrors: this.liveSendErrors,
            fallbackToScriptProcessor: shouldFallbackToScript,
          });
          if (!wsOpenOrConnecting) {
            const detail = 'Live dictation socket closed before audio streaming started.';
            this.liveErrors += 1;
            this.liveLastErrCode = 'ws_closed_before_first_frame';
            this.reportAudioTroubleshoot('DICTATION_ENGINE_FAIL', detail);
            console.warn('[LiveSTT] WebSocket is not open while no frames were sent; skipping script fallback');
            return;
          }
          if (shouldFallbackToScript) {
            this.switchToScriptProcessorFallback('no_frames_after_worklet_callbacks');
          }
          return;
        }
        if (this.liveWsMessages === 0) {
          console.warn('[LiveSTT] Audio frames are being sent but no websocket STT messages received yet');
        }
      }, 3500);
      this.liveLowInputWarnTimer = window.setTimeout(() => {
        if (!this.state.isRecording) return;
        const recentVoiceMs = Date.now() - (this.liveLastVoiceAt || 0);
        const hasIncomingAudio = this.liveFramesSent >= 200 && recentVoiceMs < 2500;
        const noBackendSpeech = this.liveFinals === 0 && this.livePartials === 0 && this.liveWsMessages <= 2;
        if (!hasIncomingAudio || !noBackendSpeech) return;
        const warning = 'Mic audio is coming in, but dictation is not detecting speech. Try moving closer or raising your mic input level in Settings.';
        runInAction(() => {
          this.state.sttError = warning;
        });
        this.reportAudioTroubleshoot('DICTATION_ENGINE_FAIL', warning, 'warning', {
          framesSent: this.liveFramesSent,
          wsMessages: this.liveWsMessages,
          recentVoiceMs,
        });
        console.warn('[LiveSTT] Low-input warning triggered', {
          framesSent: this.liveFramesSent,
          wsMessages: this.liveWsMessages,
          recentVoiceMs,
        });
      }, 6000);

      logger.info('DictationStore', 'Audio recording started');
      console.log('DictationStore: Audio recording started successfully');
      this.reportAudioTroubleshoot('DICTATION_LIVE_STARTED', 'Live dictation started.', 'info', {
        engine: this.state.modelStatus.live_engine || 'whispercpp',
      });
    } catch (error) {
      logger.error('DictationStore', 'Failed to start recording', { error });
      this.liveErrors += 1;
      const detail = error instanceof Error ? error.message : String(error);
      this.liveLastErrCode = detail;
      const normalized = detail.toLowerCase();
      if (normalized.includes('permission') || normalized.includes('notallowed')) {
        this.reportAudioTroubleshoot('DICTATION_PERMISSION_DENIED', 'Microphone permission denied while starting live dictation.');
      } else if (normalized.includes('notfound') || normalized.includes('devicesnotfound')) {
        this.reportAudioTroubleshoot('DICTATION_MIC_NOT_FOUND', 'No microphone found while starting live dictation.');
      } else if (normalized.includes('live dictation model unavailable')) {
        this.reportAudioTroubleshoot('DICTATION_LIVE_MODEL_MISSING', 'Live dictation model unavailable at recording start.');
      } else {
        this.reportAudioTroubleshoot('DICTATION_ENGINE_FAIL', `Live dictation failed to start: ${detail}`);
      }
      console.error('DictationStore: Failed to start recording:', error);
      throw error;
    } finally {
      this.liveStarting = false;
      if (!this.state.isRecording) this.liveTarget = null;
    }
  }

  /**
   * Stop audio recording
   */
  async stopRecording(): Promise<void> {
    if (!this.state.isRecording) return;
    try {
      runInAction(() => {
        this.state.isRecording = false;
      });
      this.liveStopping = true;
      // Close WebSocket and audio pipeline after flipping UI state immediately.
      await this.closeWebSocket();

      // Stop all tracks
      if (this.stream) {
        this.stream.getTracks().forEach(track => track.stop());
        this.stream = null;
      }

      this.clearSilenceTimer();
      this.clearLiveAutoFlush();
      if (this.liveNoMessageWarnTimer) {
        clearTimeout(this.liveNoMessageWarnTimer);
        this.liveNoMessageWarnTimer = null;
      }
      if (this.liveLowInputWarnTimer) {
        clearTimeout(this.liveLowInputWarnTimer);
        this.liveLowInputWarnTimer = null;
      }

      this.cleanupAudioPipeline();
      this.markSttActivity('stop_live_dictation');

      try {
        const durationMs = this.liveStartAt ? Date.now() - this.liveStartAt : 0;
        const sessionSeconds = Math.max(0, Math.round(durationMs / 1000));
        const avgSeg = this.liveSegmentDurations.length
          ? this.liveSegmentDurations.reduce((a, b) => a + b, 0) / this.liveSegmentDurations.length
          : undefined;
        const maxSeg = this.liveSegmentDurations.length
          ? Math.max(...this.liveSegmentDurations)
          : undefined;
        usageStore.recordDictation({
          at: Date.now(),
          minutes: Math.max(0, Math.round(sessionSeconds / 60)),
          type: 'live'
        });
        usageStore.recordDictationDetail({
          at: Date.now(),
          engine: 'whispercpp',
          mode: 'live',
          sessionSeconds,
          segments: this.liveSegmentCount || undefined,
          avgSegmentSec: avgSeg,
          maxSegmentSec: maxSeg,
          confidenceAvg: this.liveConfidenceCount > 0 ? this.liveConfidenceSum / this.liveConfidenceCount : undefined,
          hotwordsLoaded: Boolean((phrasebookStore.prefer || []).length || (phrasebookStore.avoid || []).length),
          language: this.settings.language,
          errors: this.liveErrors || undefined,
          lastErrCode: this.liveLastErrCode,
          offlineOnly: settingsStore.getLegacyPrivacySettings().offlineOnlyMode === true,
          egressBlocked: undefined
        });
      } catch (e) {
        console.warn('[Usage] Failed to record dictation live usage', e);
      }

      logger.info('DictationStore', 'Audio recording stopped');
      this.reportAudioTroubleshoot('DICTATION_LIVE_STOPPED', 'Live dictation stopped.', 'info', {
        recordedSeconds: this.liveStartAt ? Math.max(0, Math.round((Date.now() - this.liveStartAt) / 1000)) : 0,
        framesSent: this.liveFramesSent,
        wsMessages: this.liveWsMessages,
        partials: this.livePartials,
        finals: this.liveFinals,
        sendErrors: this.liveSendErrors,
      });
      console.log('[LiveSTT] Session summary', {
        framesSent: this.liveFramesSent,
        wsMessages: this.liveWsMessages,
        partials: this.livePartials,
        finals: this.liveFinals,
        sendErrors: this.liveSendErrors,
        lastFrameAt: this.liveLastFrameAt,
        lastMessageAt: this.liveLastMessageAt,
      });
    } catch (error) {
      logger.error('DictationStore', 'Failed to stop recording', { error });
      throw error;
    } finally {
      this.liveStopping = false;
    }
  }

  // WebSocket lifecycle for live dictation (backend-selected live engine)
  private async openWebSocket(): Promise<void> {
    try {
      // Resolve from build-time env (.env/.env.local): prefer Vite-style VITE_LS_WS_URL
      let envUrl: string | undefined;
      try {
        const metaEnv = (import.meta as any)?.env as any;
        envUrl = (metaEnv?.VITE_LS_WS_URL as string | undefined) || (metaEnv?.LS_WS_URL as string | undefined);
      } catch { }
      const lsUrl = (typeof window !== 'undefined' ? window.localStorage.getItem('LS_WS_URL') : null) as string | null;
      const baseUrl = (lsUrl && lsUrl.trim()) || (envUrl && envUrl.trim()) || '';
      const resolveWsUrl = (override: string | null): string => {
        try {
          if (override && override.trim()) {
            let u = override.trim();
            // If no protocol, assume ws://
            if (!/^wss?:\/\//i.test(u)) {
              u = 'ws://' + u;
            }
            // If only host[:port], append path
            if (!/\/stt\/live$/i.test(u)) {
              if (!/\/$/.test(u)) u += '/';
              u += 'stt/live';
            }
            return u;
          }
        } catch { }
        return 'ws://127.0.0.1:43319/stt/live';
      };
      const wsUrl = resolveWsUrl(baseUrl);
      const hotwordsProfile = this.getHotwordsProfileForActiveNote();
      const wsUrlWithProfile = this.appendHotwordsProfileToWsUrl(wsUrl, hotwordsProfile);
      const wsSeq = ++this.liveWsSeq;
      const sidecarToken = await getSidecarAuthToken();
      if (!this.state.isRecording || !this.liveTarget || wsSeq !== this.liveWsSeq) return;
      const wsUrlWithAuth = this.appendSidecarTokenToWsUrl(wsUrlWithProfile, sidecarToken);
      const liveEngine = this.state.modelStatus.live_engine || 'whispercpp';
      logger.info('DictationStore', 'Connecting to live dictation WebSocket', { engine: liveEngine, wsSeq });
      console.log('DictationStore: Connecting to live dictation WebSocket', { engine: liveEngine, wsSeq });
      const ws = new WebSocket(wsUrlWithAuth);
      this.ws = ws;
      console.log('DictationStore: WebSocket created, connection state:', ws.readyState, { wsSeq });
      ws.binaryType = 'arraybuffer';

      ws.onopen = () => {
        logger.info('DictationStore', 'Live dictation WebSocket connected');
        console.log('DictationStore: Live dictation WebSocket connection established', { wsSeq });
        this.reportAudioTroubleshoot(
          'DICTATION_LIVE_SOCKET_OPENED',
          'Live dictation socket connected.',
          'info',
          { engine: liveEngine, wsSeq }
        );
        const settings = {
          type: 'settings',
          engineDefault: (this.state.modelStatus.live_engine || 'whispercpp'),
          enablePunctuation: Boolean(this.settings.sherpaPunctuation),
          hotwordsProfile,
        } as const;
        const settingsSummary = {
          engineDefault: settings.engineDefault,
          enablePunctuation: settings.enablePunctuation,
          hasHotwordsProfile: Boolean(settings.hotwordsProfile),
        };
        logger.info('DictationStore', 'Sending WebSocket settings', settingsSummary);
        console.log('[LiveSTT] WS settings', settingsSummary);
        ws.send(JSON.stringify(settings));
        if (this.audioContext && this.audioContext.state !== 'running') {
          this.audioContext.resume().catch((error) => {
            console.warn('[LiveSTT] Failed to resume AudioContext on WS open', error);
          });
        }
      };

      ws.onmessage = (event) => {
        if (this.ws !== ws || !this.liveTarget) return;
        this.resetSilenceTimer();
        this.liveWsMessages += 1;
        this.liveLastMessageAt = Date.now();
        if (this.isLiveVerboseLoggingEnabled()) {
          logger.info('DictationStore', 'WS MESSAGE RECEIVED:', {
            dataType: typeof event.data,
            dataLength: event.data?.length || 0
          });
        }
        const data = (() => {
          try {
            return typeof event.data === 'string' ? JSON.parse(event.data) : null;
          } catch {
            return null;
          }
        })();
        if (!data) return;
        if (data?.type === 'settings_ack') {
          console.log('[LiveSTT] WS settings acknowledged');
          return;
        }
        if (data?.type === 'diag') {
          const eventName = String(data?.event || 'unknown');
          const isWarn =
            eventName.includes('dropped') ||
            eventName.includes('error') ||
            eventName.includes('backlog');
          const log = isWarn ? console.warn : console.info;
          log('[LiveSTT][diag]', { event: eventName });
          return;
        }
        if (data?.type === 'error') {
          const detail = String(data?.detail || 'Unknown live dictation backend error');
          this.liveErrors += 1;
          this.liveLastErrCode = 'ws_backend_error';
          this.reportAudioTroubleshoot('DICTATION_ENGINE_FAIL', 'Live dictation backend reported an error.');
          console.error('[LiveSTT] WS backend error', { hasDetail: detail.length > 0 });
          return;
        }

        try {
          if (this.isLiveVerboseLoggingEnabled()) {
            if (data && typeof data.text === 'string') {
              logger.info('DictationStore', 'FRONTEND RECEIVED TEXT EVENT', {
                type: data.type,
                length: data.text.length,
                isFinal: data.type === 'final'
              });
            } else if (data) {
              logger.info('DictationStore', 'FRONTEND RECEIVED NON-TEXT EVENT', {
                type: typeof data.type === 'string' ? data.type : 'unknown'
              });
            }
          }

          if (data && typeof data.text === 'string') {
            // Final-only mode: show partials in UI only, insert finals into editor
            if ((this.settings as any).liveMode === 'final_only') {
              if (data.type === 'partial') {
                this.livePartials += 1;
                if (this.state.sttError && this.state.sttError.includes('Mic audio is coming in')) {
                  runInAction(() => {
                    this.state.sttError = undefined;
                  });
                }
                let partialText = this.normalizeLiveTranscriptText(data.text || '');
                const letters = (partialText.match(/[A-Za-z]/g) || []);
                if (letters.length >= 8) {
                  const upperCount = letters.filter((ch: string) => ch === ch.toUpperCase()).length;
                  const upperRatio = upperCount / letters.length;
                  if (upperRatio >= 0.8) {
                    partialText = partialText.toLowerCase().replace(/\bi\b/g, 'I');
                  }
                }
                runInAction(() => {
                  this.state.partialTranscript = partialText;
                });
                return;
              }
              if (data.type === 'final') {
                this.liveFinals += 1;
                if (this.state.sttError && this.state.sttError.includes('Mic audio is coming in')) {
                  runInAction(() => {
                    this.state.sttError = undefined;
                  });
                }
                const now = Date.now();
                const prevFinalAt = this.liveLastFinalAt;
                if (this.liveLastFinalAt) {
                  const deltaSec = Math.max(0, (now - this.liveLastFinalAt) / 1000);
                  this.liveSegmentDurations.push(deltaSec);
                }
                this.liveLastFinalAt = now;
                this.liveSegmentCount += 1;
                if (typeof data.confidence === 'number') {
                  this.liveConfidenceSum += data.confidence;
                  this.liveConfidenceCount += 1;
                }
                // Receiving a backend final means segmentation already happened;
                // avoid immediate client-side flush forcing tiny follow-up chunks.
                this.liveLastFlushAt = now;
                this.liveSpokeSinceFlush = false;
                this.liveFlushInFlight = false;
                this.liveFlushQueued = false;
                this.liveFlushSentAt = 0;
                // Light punctuation heuristics on final
                let t = this.normalizeLiveTranscriptText(data.text || '');
                // If model emits mostly ALL CAPS, downcase first for readability.
                const letters = (t.match(/[A-Za-z]/g) || []);
                if (letters.length >= 8) {
                  const upperCount = letters.filter((ch: string) => ch === ch.toUpperCase()).length;
                  const upperRatio = upperCount / letters.length;
                  if (upperRatio >= 0.8) {
                    t = t.toLowerCase();
                    t = t.replace(/\bi\b/g, 'I');
                  }
                }
                t = t.replace(/\s+([,.:;!?])/g, '$1');
                t = t.replace(/([,.:;!?])\s*(\S)/g, '$1 $2');
                t = this.normalizeClinicalAcronyms(t);
                t = this.normalizeLiveTranscriptText(t);
                const endpointReason = String((data as any).endpointReason || '');
                const committedFinal = t.trim();
                const observedSinceLastFinalMs = prevFinalAt ? (now - prevFinalAt) : undefined;
                if (this.isLiveVerboseLoggingEnabled()) {
                  console.info('[LiveSTT] Final received', {
                    segmentId: (data as any).segmentId,
                    endpointReason,
                    sinceLastFinalMs: (data as any).sinceLastFinalMs ?? observedSinceLastFinalMs,
                    chunkMs: (data as any).chunkMs,
                    len: committedFinal.length,
                  });
                }

                // Commit finalized text directly to note state, and keep a cumulative
                // transcript mirror in UI so users can see growth chunk-by-chunk.
                let mergedTranscript = '';
                if (committedFinal) {
                  mergedTranscript = this.appendFinalToUnifiedInput(
                    committedFinal,
                    endpointReason,
                    Number((data as any).sinceLastFinalMs ?? observedSinceLastFinalMs ?? 0),
                  );
                }
                if (mergedTranscript) {
                  // Keep UI transcript aligned with unified merge output so overlap
                  // trimming/boundary handling cannot be undone by raw re-append.
                  this.liveUiShadowText = mergedTranscript;
                } else if (committedFinal && !this.liveUiShadowText) {
                  this.liveUiShadowText = committedFinal;
                }
                const uiTranscript = this.liveUiShadowText;
                runInAction(() => {
                  this.state.currentTranscript = uiTranscript || (committedFinal ? committedFinal + ' ' : '');
                  this.state.partialTranscript = '';
                });
                this.resolveLiveStopFlushWait('final');
                return;
              }
            }

            const applied = this.applyPhrasebook(data.text);
            const enforceBoundarySpacing = (s: string): string => {
              try {
                // Ensure a space after sentence punctuation
                s = s.replace(/([.!?,:;])(\S)/g, '$1 $2');
                // Ensure space on lowercase→Uppercase joins (e.g., betterThis -> better This)
                s = s.replace(/([a-z])(\p{Lu})/gu, '$1 $2');
                // Collapse runs of spaces to a single space
                s = s.replace(/\s{2,}/g, ' ');
                return s;
              } catch {
                return s;
              }
            };
            const normalizeText = (t: string): string => {
              try {
                const original = t;
                const letters = (t.match(/[A-Za-z]/g) || []);
                if (letters.length >= 8) {
                  const upperCount = letters.filter((ch) => ch === ch.toUpperCase()).length;
                  const upperRatio = upperCount / letters.length;
                  if (upperRatio >= 0.8) {
                    t = t.toLowerCase();
                    t = t.replace(/\bi\b/g, 'I');
                  }
                }
                // collapse multiple spaces
                const leadingSpace = /^\s/.test(t);
                t = t.replace(/\s+/g, ' ');
                // ensure a space after punctuation even across newlines/tabs
                t = t.replace(/([,.:;!?])\s*(\S)/g, '$1 $2');
                // fix space before punctuation
                t = t.replace(/\s+([,.:;!?])/g, '$1');
                // enforce lowercase->Uppercase boundary spacing
                t = t.replace(/([a-z])(\p{Lu})/gu, '$1 $2');
                // limit short repeated tokens to at most 2 in a row
                t = t.replace(/\b(\w+)(?:\s+\1\b){2,}/gi, '$1 $1');
                // final pass to guarantee boundary spacing
                t = enforceBoundarySpacing(t);
                // preserve a single leading space if original started with space
                if (leadingSpace && !/^\s/.test(t)) t = ' ' + t;
                // trim only the right side; keep potential leading space
                const result = t.replace(/\s+$/, '');

                if (original !== result && this.isLiveVerboseLoggingEnabled()) {
                  logger.debug('DictationStore', 'TEXT NORMALIZED', {
                    originalLength: original.length,
                    resultLength: result.length,
                    changed: true
                  });
                }

                return result;
              } catch (e) {
                logger.error('DictationStore', 'NORMALIZE ERROR', { error: e, textLength: (t || '').length });
                return (t || '').trim();
              }
            };
            const joinWithSpace = (buffer: string, addition: string): string => {
              try {
                if (!addition || !addition.trim()) return buffer || '';
                let out = buffer || '';

                // Smart spacing: only add space if needed
                if (out && out.trim()) {
                  const prevEnd = out.trim().slice(-1);
                  const trimmedAddition = addition.trim();
                  const nextStart = trimmedAddition[0];

                  // Add space only if:
                  // - Previous text doesn't end with whitespace or punctuation, AND
                  // - New text doesn't start with whitespace or punctuation
                  const needsSpace = !/\s|[.,!?:;]/.test(prevEnd) && nextStart && !/\s|[.,!?:;]/.test(nextStart);
                  if (needsSpace) {
                    out += ' ';
                  }
                }

                // prevent double punctuation at join and keep leading space as needed
                out = out.replace(/([.,!?])\s*([.,!?])$/, '$2');
                // whitespace/punctuation-insensitive overlap trim
                const tail = out.slice(Math.max(0, out.length - 320));
                const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '');
                let cut = 0;
                const maxK = Math.min(140, addition.length, tail.length);
                for (let k = maxK; k > 3; k--) {
                  const left = norm(tail.slice(-k));
                  const right = norm(addition.slice(0, k));
                  if (left && right && left === right) { cut = k; break; }
                }
                const trimmed = cut ? addition.slice(cut).replace(/^\s+/, '') : addition.trim();
                // final boundary spacing after punctuation
                const appended = trimmed.replace(/([.!?,:;])(\S)/g, '$1 $2');
                return out + appended;
              } catch {
                return (buffer ? buffer + ' ' : '') + addition;
              }
            };
            if (data.type === 'final' || data.isFinal) {
              this.liveFinals += 1;
              if (this.state.sttError && this.state.sttError.includes('Mic audio is coming in')) {
                runInAction(() => {
                  this.state.sttError = undefined;
                });
              }
              runInAction(() => {
                // FINAL TEXT REPLACEMENT: Backend now sends polished final text
                // Replace accumulated text with the backend's polished version
                const finalText = normalizeText(applied.text);
                const oldAccumulated = this.accumulatedTranscript;
                this.accumulatedTranscript = enforceBoundarySpacing(finalText);
                this.state.currentTranscript = this.accumulatedTranscript;
                this.state.partialTranscript = '';
                this.lastInsertedTranscript = this.accumulatedTranscript;
                this.lastPartialText = '';  // Reset for next session

                // ENHANCED LOGGING: Track final text processing
                logger.info('DictationStore', `FRONTEND FINAL PROCESSING:`, {
                  receivedLength: String(data.text || '').length,
                  appliedLength: applied.text.length,
                  normalizedLength: finalText.length,
                  oldAccumulatedLength: oldAccumulated.length,
                  newAccumulatedLength: this.accumulatedTranscript.length,
                  changed: oldAccumulated !== this.accumulatedTranscript
                });
              });

              // If session recording is active, use the final polished text
              if (this.state.isSessionRecording) {
                runInAction(() => {
                  const finalText = normalizeText(applied.text);
                  const joined = joinWithSpace(this.state.sessionTranscript || '', finalText);
                  this.state.sessionTranscript = enforceBoundarySpacing(normalizeText(joined));
                });
              }
              this.resolveLiveStopFlushWait('final');
            } else if (data.type === 'partial') {
              this.livePartials += 1;
              if (this.state.sttError && this.state.sttError.includes('Mic audio is coming in')) {
                runInAction(() => {
                  this.state.sttError = undefined;
                });
              }
              // partial (debounced to reduce flicker) - DELTA-ONLY MODE
              if (this.partialDebounceTimer) {
                clearTimeout(this.partialDebounceTimer);
              }
              const nextText = enforceBoundarySpacing(normalizeText(applied.text));
              this.partialDebounceTimer = setTimeout(() => {
                if (this.ws !== ws || !this.liveTarget) return;
                runInAction(() => {
                  // Backend sends delta segments (new words only), so accumulate the full transcript
                  const oldAccumulated = this.accumulatedTranscript;
                  const joined = joinWithSpace(this.accumulatedTranscript || '', nextText);
                  this.accumulatedTranscript = joined;

                  // COMPUTE DELTA: Backend sends independent segments, so the delta is the entire nextText
                  // (since backend already handles word-level gating)
                  const oldPartial = this.state.partialTranscript;
                  if (nextText.trim()) {
                    this.state.partialTranscript = nextText.trim();
                  } else {
                    this.state.partialTranscript = '';
                  }

                  // ENHANCED LOGGING: Track partial text processing
                  logger.info('DictationStore', `FRONTEND PARTIAL PROCESSING:`, {
                    receivedLength: String(data.text || '').length,
                    processedLength: applied.text.length,
                    normalizedLength: nextText.length,
                    oldAccumulatedLength: oldAccumulated.length,
                    newAccumulatedLength: this.accumulatedTranscript.length,
                    oldPartialLength: oldPartial.length,
                    newPartialLength: this.state.partialTranscript.length,
                    accumulatedChanged: oldAccumulated !== this.accumulatedTranscript,
                    partialChanged: oldPartial !== this.state.partialTranscript
                  });

                  // Update last partial text for next delta computation
                  this.lastPartialText = nextText;
                });
              }, 120);
            }
          }
        } catch (e) {
          this.liveErrors += 1;
          this.liveLastErrCode = 'ws_message_handler_error';
          console.error('[LiveSTT] onmessage handler error', e, { dataType: data?.type });
        }
      };

      ws.onerror = (err) => {
        logger.warn('DictationStore', 'WebSocket error');
        console.error('DictationStore: WebSocket error', { eventType: err.type });
        console.error('DictationStore: WebSocket connection failed - check if backend is running');
        this.liveErrors += 1;
        this.liveLastErrCode = 'ws_error';
      };

      ws.onclose = (event) => {
        if (this.ws !== ws) return;
        logger.info('DictationStore', 'WebSocket closed');
        console.log('DictationStore: WebSocket connection closed', {
          wsSeq,
          code: event.code,
          hasReason: event.reason.length > 0,
          wasClean: event.wasClean,
          framesSent: this.liveFramesSent,
          wsMessages: this.liveWsMessages,
        });
        if (this.state.isRecording && event.code !== 1000 && event.code !== 1001) {
          this.reportAudioTroubleshoot(
            'DICTATION_ENGINE_FAIL',
            `Live dictation socket closed unexpectedly (code ${event.code}).`
          );
        }
        this.reportAudioTroubleshoot(
          'DICTATION_LIVE_SOCKET_CLOSED',
          'Live dictation socket closed.',
          event.code === 1000 || event.code === 1001 ? 'info' : 'warning',
          { wsSeq, closeCode: event.code, wasClean: event.wasClean, framesSent: this.liveFramesSent, wsMessages: this.liveWsMessages }
        );
        this.resolveLiveStopFlushWait('ws_closed');
        if (this.ws === ws) {
          this.ws = null;
        }
      };
    } catch (error) {
      logger.error('DictationStore', 'Failed to open WebSocket', { error });
    }
  }

  private async closeWebSocket(): Promise<void> {
    try {
      this.clearLiveAutoFlush();
      const ws = this.ws;
      if (this.liveTarget && this.isWebSocketOpen(ws)) {
        // Flush tail samples before forcing backend flush.
        this.flushPendingAudioPackets(true);
        ws.send(JSON.stringify({ type: 'flush' }));
        // Wait for backend to return final text before closing (or timeout fallback).
        await this.waitForLiveStopFlushFinal(7000);
        this.commitPendingLivePartialFallback('stop_flush_timeout');
      }
    } catch {
      // Continue cleanup even if the backend has already disconnected.
    } finally {
      if (this.partialDebounceTimer) clearTimeout(this.partialDebounceTimer);
      this.partialDebounceTimer = null;
      try { this.ws?.close(); } catch { /* already closed */ }
      this.resolveLiveStopFlushWait('close_finalize');
      this.ws = null;
      this.pendingChunks = [];
      this.pendingLength = 0;
      this.pendingChunkOffset = 0;
      this.liveFlushQueued = false;
      this.liveFlushInFlight = false;
      this.liveFlushSentAt = 0;
      this.liveStopAwaitingFinal = false;
      this.liveUiShadowText = '';
    }
  }

  private async waitForLiveStopFlushFinal(timeoutMs: number): Promise<void> {
    if (!this.isWebSocketOpen(this.ws)) return;
    if (this.liveStopAwaitingFinal) return;
    await new Promise<void>((resolve) => {
      this.liveStopAwaitingFinal = true;
      this.liveStopFlushResolver = resolve;
      this.liveStopFlushTimer = window.setTimeout(() => {
        if (this.liveStopAwaitingFinal) {
          console.warn('[LiveSTT] Stop flush timed out waiting for final; using partial fallback if available');
        }
        this.resolveLiveStopFlushWait('timeout');
      }, Math.max(1000, timeoutMs));
    });
  }

  private resolveLiveStopFlushWait(reason: string): void {
    if (this.liveStopFlushTimer) {
      clearTimeout(this.liveStopFlushTimer);
      this.liveStopFlushTimer = null;
    }
    const resolver = this.liveStopFlushResolver;
    this.liveStopFlushResolver = null;
    this.liveStopAwaitingFinal = false;
    if (resolver) {
      try {
        resolver();
      } catch { }
    }
    if (reason === 'timeout' || reason === 'ws_closed') {
      this.liveFlushInFlight = false;
      this.liveFlushQueued = false;
      this.liveFlushSentAt = 0;
    }
  }

  private commitPendingLivePartialFallback(reason: string): void {
    const partial = (this.state.partialTranscript || '').trim();
    if (!partial) return;

    if ((this.settings as any).liveMode === 'final_only') {
      const merged = this.appendFinalToUnifiedInput(partial, reason, 0);
      const nextText = (merged || `${this.state.currentTranscript || ''} ${partial}`).trim();
      this.liveUiShadowText = nextText;
      runInAction(() => {
        this.state.currentTranscript = nextText;
        this.state.partialTranscript = '';
      });
    } else {
      const base = (this.accumulatedTranscript || this.state.currentTranscript || '').trim();
      const joiner = base ? ' ' : '';
      const nextText = `${base}${joiner}${partial}`.trim();
      runInAction(() => {
        this.accumulatedTranscript = nextText;
        this.state.currentTranscript = nextText;
        this.state.partialTranscript = '';
      });
    }

    console.info('[LiveSTT] Stop fallback committed pending partial', {
      reason,
      chars: partial.length,
    });
  }

  private applyPhrasebook(text: string): { text: string; avoidHitTerms: string[]; avoidHitCount: number } {
    if (!text) return { text, avoidHitTerms: [], avoidHitCount: 0 };
    let out = text;
    const use = phrasebookStore.prefer || [];
    const avoid = phrasebookStore.avoid || [];

    const preferChanges: string[] = [];
    const avoidHits: string[] = [];

    // Autocorrect preferred terms to their canonical casing/spelling if already present in any case
    for (const term of use) {
      if (!term) continue;
      const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const re = new RegExp(escaped, 'gi');
      const before = out;
      out = out.replace(re, term);
      if (before !== out) {
        preferChanges.push(`${term} (${(before.match(re) || []).length}x)`);
      }
    }

    // Flag avoided terms occurrences
    const hitTerms = new Set<string>();
    let hitCount = 0;
    for (const term of avoid) {
      if (!term) continue;
      const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const re = new RegExp(escaped, 'gi');
      const matches = out.match(re);
      if (matches && matches.length) {
        hitTerms.add(term);
        hitCount += matches.length;
        avoidHits.push(`${term} (${matches.length}x)`);
      }
    }

    if (preferChanges.length > 0 || avoidHits.length > 0) {
      logger.info('DictationStore', `PHRASEBOOK APPLIED:`, {
        original: text,
        result: out,
        preferChanges: preferChanges,
        avoidHits: avoidHits,
        hitCount: hitCount
      });
    }

    return { text: out, avoidHitTerms: Array.from(hitTerms), avoidHitCount: hitCount };
  }

  private normalizeClinicalAcronyms(text: string): string {
    let out = text || '';
    if (!out) return out;

    const editDistance = (aRaw: string, bRaw: string): number => {
      const a = (aRaw || '').toLowerCase();
      const b = (bRaw || '').toLowerCase();
      const m = a.length;
      const n = b.length;
      if (m === 0) return n;
      if (n === 0) return m;
      const dp = new Array(n + 1);
      for (let j = 0; j <= n; j += 1) dp[j] = j;
      for (let i = 1; i <= m; i += 1) {
        let prev = dp[0];
        dp[0] = i;
        for (let j = 1; j <= n; j += 1) {
          const temp = dp[j];
          const cost = a[i - 1] === b[j - 1] ? 0 : 1;
          dp[j] = Math.min(dp[j] + 1, dp[j - 1] + 1, prev + cost);
          prev = temp;
        }
      }
      return dp[n];
    };

    const likelyCognitive = (wordRaw: string): boolean => {
      const w = (wordRaw || '').toLowerCase().replace(/[^a-z]/g, '');
      if (!w) return false;
      if (w === 'cognitive') return true;
      if (w.includes('ognit') || w.includes('cogn') || w.endsWith('ognitive')) return true;
      return editDistance(w, 'cognitive') <= 3;
    };

    // Fuzzy rescue: normalize misspelled full phrase, keep it as full phrase.
    out = out.replace(
      /\b([A-Za-z]+)\s+(behaviou?ral|behavioral|behaviou?r|behavior|beahvioral|beahivoral|behaivoral|beahivor|behaivor|behavorial|behaviorl)\s+(therapy|therpy|therapie|therap[yi]e?)\b/gi,
      (m, w1) => (likelyCognitive(String(w1)) ? 'cognitive behavioral therapy' : m),
    );

    // Phrase-level rescue for common therapy/test terms that ASR often misspells.
    // Keep these narrow to avoid over-rewriting unrelated text.
    const phraseNormalizationRules: Array<{ re: RegExp; to: string }> = [
      // Common orientation shorthand variants.
      { re: /\boriented\s+(?:times\s*three|times\s*3|x\s*3|by\s*3)\b/gi, to: 'oriented x3' },
      // Normalize common misspellings to full terms, do not force acronyms.
      { re: /\b(?:cognit(?:ive|iv|av|iveh)?|cogni?tive|cognative|conative|ognitive|ognitivee)\s+(?:behaviou?ral|behavioral|behaviou?r|behavior|beahvioral|beahivoral|behaivoral|beahivor|behaivor|behavorial)\s+(?:therapy|therpy|therap(?:y|ie))\b/gi, to: 'cognitive behavioral therapy' },
      { re: /\b(?:cognit(?:ive|iv|av|iveh)?|cogni?tive|cognative|conative|ognitive|ognitivee)\s+(?:behaviorrapy|behaviourrapy|beahivorrapy)\b/gi, to: 'cognitive behavioral therapy' },
      { re: /\bcognitive\s+(?:behaviou?r|behavior)\s+of\s+therapy\b/gi, to: 'cognitive behavioral therapy' },
      { re: /\b(?:dialect(?:ical|ic)|di?alectical)\s+(?:behaviou?ral|behavioral|beahvioral|beahivoral|behaivoral|beahivor)\s+(?:therapy|therpy)\b/gi, to: 'dialectical behavior therapy' },
      { re: /\bacceptance\s+and\s+commitment\s+(?:therapy|therpy)?\b/gi, to: 'acceptance and commitment therapy' },
      { re: /\bacceptance\s+in\s+commitment\s+(?:therapy|therpy)?\b/gi, to: 'acceptance and commitment therapy' },
      { re: /\bexposure\s+and\s+response\s+prevention\b/gi, to: 'exposure and response prevention' },
      { re: /\bmental\s+status\s+(?:exam|examination)\b/gi, to: 'mental status examination' },
      { re: /\bpost[\s-]*traumatic\s+stress\s+disorder\b/gi, to: 'post-traumatic stress disorder' },
    ];
    for (const rule of phraseNormalizationRules) {
      out = out.replace(rule.re, rule.to);
    }

    // Apply the same acronym normalization logic across important clinical and test acronyms.
    const staticImportantAcronyms = [
      'CBT', 'DBT', 'ACT', 'MI', 'ERP', 'TF-CBT', 'MSE',
      'PTSD', 'ADHD', 'OCD', 'GAD', 'MDD', 'ASD', 'SUD', 'AUD',
      'SI', 'HI', 'AVH', 'NSSI', 'SIB',
      'IEP', 'MTSS', 'RTI', 'FBA', 'BIP',
      'WAIS', 'WAIS-IV', 'WAIS-V', 'WAIS-5', 'WISC', 'WISC-V', 'WPPSI', 'D-KEFS', 'NEPSY', 'NEPSY-II',
      'WMS', 'WMS-IV', 'RBANS', 'RAVLT', 'CVLT', 'TOMM',
      'MMPI', 'MMPI-2', 'MMPI-2-RF', 'PAI', 'MCMI',
      'BASC', 'BASC-3', 'BRIEF', 'BRIEF-2',
      'ADOS', 'ADOS-2', 'ADI-R', 'SRS', 'SRS-2', 'CARS', 'CARS-2',
      'PHQ-9', 'GAD-7', 'PCL-5', 'Y-BOCS', 'ASRS', 'MDQ', 'C-SSRS',
      'PCP', 'ER', 'ED', 'ADLs',
    ];
    const phrasebookAcronyms = (phrasebookStore.prefer || [])
      .map((term) => String(term || '').trim())
      .filter((term) => Boolean(term))
      .filter((term) => !/\s/.test(term))
      .filter((term) => /^[A-Za-z][A-Za-z0-9/_-]{1,14}$/.test(term))
      .map((term) => term.toUpperCase());
    const importantAcronyms = Array.from(
      new Set([...staticImportantAcronyms.map((t) => t.toUpperCase()), ...phrasebookAcronyms]),
    );

    const acronymRules: Array<{ acronym: string; letters: string[] }> = importantAcronyms
      .map((acronym) => {
        const canonical = acronym.toUpperCase();
        const lettersOnly = canonical.replace(/[^A-Z]/g, '').toLowerCase().split('').filter(Boolean);
        return { acronym: canonical, letters: lettersOnly };
      })
      .filter((r) => r.letters.length >= 2 && r.letters.length <= 8);
    const acronymEntries = acronymRules.map((r) => ({
      acronym: r.acronym,
      letters: r.letters.join('').toUpperCase(),
    }));
    const keepShortWords = new Set(['A', 'I', 'IN', 'ON', 'AT', 'TO', 'OF', 'OR', 'AS', 'IS', 'IT', 'WE', 'HE']);
    const resolveAcronymNearMiss = (tokenRaw: string, windowTextRaw?: string): string | null => {
      const token = (tokenRaw || '').replace(/[^A-Za-z]/g, '').toUpperCase();
      if (!token || token.length > 6) return null;
      const tokenVariants = new Set<string>([token]);
      // Global fixer for common ASR tail confusions in acronyms (e.g., CTX/DTX).
      if (token.endsWith('X') && token.length >= 3) {
        tokenVariants.add(`${token.slice(0, -1)}T`);
        tokenVariants.add(token.slice(0, -1));
      }
      const allCandidates: Array<{ acronym: string; dist: number; lenDelta: number }> = [];
      for (const tv of tokenVariants) {
        const exact = acronymEntries.filter((e) => e.letters === tv);
        if (exact.length === 1) return exact[0].acronym;
        if (exact.length > 1) continue;
        const candidates = acronymEntries
          .map((e) => ({
            acronym: e.acronym,
            letters: e.letters,
            dist: editDistance(tv, e.letters),
            lenDelta: Math.abs(tv.length - e.letters.length),
          }))
          .filter((e) => e.dist <= 1 && e.lenDelta <= 1)
          .map((e) => ({ acronym: e.acronym, dist: e.dist, lenDelta: e.lenDelta }));
        allCandidates.push(...candidates);
      }
      if (allCandidates.length === 0) return null;
      const minDist = Math.min(...allCandidates.map((c) => c.dist));
      const minByDist = allCandidates.filter((c) => c.dist === minDist);
      const minLenDelta = Math.min(...minByDist.map((c) => c.lenDelta));
      const best = minByDist.filter((c) => c.lenDelta === minLenDelta);
      const unique = Array.from(new Set(best.map((b) => b.acronym)));
      if (unique.length === 1) return unique[0];
      const windowText = (windowTextRaw || '').toUpperCase();
      if (windowText) {
        const byMention = unique.filter((ac) => windowText.includes(ac));
        if (byMention.length === 1) return byMention[0];
      }
      return null;
    };

    const letterRegex: Record<string, string> = {
      a: '(?:a|ay|eh)',
      b: '(?:b|bee|be)',
      c: '(?:c|see|sea|cee)',
      d: '(?:d|dee)',
      e: '(?:e|ee)',
      f: '(?:f|ef)',
      g: '(?:g|gee|jee)',
      h: '(?:h|aitch|h)',
      i: '(?:i|eye)',
      j: '(?:j|jay)',
      k: '(?:k|kay)',
      l: '(?:l|el)',
      m: '(?:m|em)',
      n: '(?:n|en)',
      o: '(?:o|oh)',
      p: '(?:p|pea|pee)',
      q: '(?:q|cue)',
      r: '(?:r|ar|are)',
      s: '(?:s|ess)',
      t: '(?:t|tee|tea)',
      u: '(?:u|you)',
      v: '(?:v|vee)',
      w: '(?:w|double\\s*you)',
      x: '(?:x|ex)',
      y: '(?:y|why)',
      z: '(?:z|zee|zed)',
    };

    const letterWordMap: Record<string, string> = {
      see: 'c', sea: 'c', cee: 'c',
      bee: 'b', be: 'b',
      tee: 't', tea: 't',
      dee: 'd',
      ee: 'e',
      ef: 'f',
      gee: 'g', jee: 'g',
      aitch: 'h',
      eye: 'i', i: 'i',
      eh: 'a', ay: 'a', a: 'a',
      ar: 'r', are: 'r',
      pea: 'p', pee: 'p', p: 'p',
      cue: 'q',
      jay: 'j', j: 'j',
      kay: 'k', k: 'k',
      el: 'l', l: 'l',
      em: 'm', m: 'm',
      en: 'n', n: 'n',
      oh: 'o', o: 'o',
      you: 'u', u: 'u',
      vee: 'v', v: 'v',
      doubleyou: 'w', w: 'w',
      ex: 'x', x: 'x',
      why: 'y', y: 'y',
      zee: 'z', zed: 'z', z: 'z',
    };

    for (const { acronym, letters } of acronymRules) {
      // 1) Spaced/hyphenated letters: "c b t", "c-b-t"
      const spacedLetterPattern = new RegExp(`\\b${letters.join('[\\s\\-_,./]*')}\\b`, 'gi');
      out = out.replace(spacedLetterPattern, acronym);

      // 2) Spoken letters with separators: "see bee tee", "double you ay i ess"
      const spokenTokens = letters.map((ch) => letterRegex[ch] || ch);
      const spokenPattern = new RegExp(`\\b${spokenTokens.join('[\\s\\-_,./]+')}\\b`, 'gi');
      out = out.replace(spokenPattern, acronym);

      // 3) Fused spoken letters: "seebeetee", "doubleyouais"
      const fusedSpokenPattern = new RegExp(`\\b${spokenTokens.join('')}\\b`, 'gi');
      out = out.replace(fusedSpokenPattern, acronym);
    }

    // Final pass: normalize isolated single-letter tokens to known acronyms only.
    out = out.replace(/\b([A-Za-z](?:\s+[A-Za-z]){1,5})\b/g, (m, _g1: string, offset: number, full: string) => {
      const tokens = m.split(/\s+/).map((t) => {
        const key = t.toLowerCase();
        return letterWordMap[key] || (key.length === 1 ? key : '');
      }).filter(Boolean);
      if (tokens.length < 2) return m;
      const candidate = tokens.join('').toUpperCase();
      if (acronymRules.some((r) => r.acronym === candidate)) {
        return candidate;
      }
      const start = Math.max(0, offset - 96);
      const end = Math.min(full.length, offset + 160);
      const near = resolveAcronymNearMiss(candidate, full.slice(start, end));
      if (near && !keepShortWords.has(candidate)) {
        return near;
      }
      return m;
    });
    out = out.replace(/\b([A-Z]{1,6})\b/g, (m, tokenRaw: string, offset: number, full: string) => {
      const token = (tokenRaw || '').toUpperCase();
      if (!token || keepShortWords.has(token)) return m;
      const start = Math.max(0, offset - 96);
      const end = Math.min(full.length, offset + 160);
      const near = resolveAcronymNearMiss(token, full.slice(start, end));
      return near || m;
    });

    // Global acronym repair anchored by canonical phrase presence in local context.
    // This targets the main remaining issue: letter-drop confusions (e.g., CT->CBT, DT->DBT).
    const acronymPhraseAnchors: Array<{ acronym: string; phrase: string; stems: string[]; minStemHits: number }> = [
      { acronym: 'CBT', phrase: 'cognitive behavioral therapy', stems: ['cognit', 'behav', 'therap'], minStemHits: 2 },
      { acronym: 'DBT', phrase: 'dialectical behavior therapy', stems: ['dialect', 'behav', 'therap'], minStemHits: 2 },
      { acronym: 'ACT', phrase: 'acceptance and commitment therapy', stems: ['accept', 'commit', 'therap'], minStemHits: 2 },
      { acronym: 'ERP', phrase: 'exposure and response prevention', stems: ['expos', 'respons', 'prevent'], minStemHits: 2 },
      { acronym: 'MSE', phrase: 'mental status examination', stems: ['mental', 'status', 'exam'], minStemHits: 2 },
    ];
    const hasStemEvidence = (text: string, stems: string[], minHits: number): boolean => {
      if (!text) return false;
      let hits = 0;
      for (const stem of stems) {
        if (text.includes(stem)) hits += 1;
      }
      return hits >= minHits;
    };
    for (const anchor of acronymPhraseAnchors) {
      const phraseLower = anchor.phrase.toLowerCase();
      const outLower = out.toLowerCase();
      if (!outLower.includes(phraseLower) && !hasStemEvidence(outLower, anchor.stems, anchor.minStemHits)) continue;
      out = out.replace(/\b([A-Z]{1,5})\b/g, (m, tokenRaw: string, offset: number, full: string) => {
        const token = (tokenRaw || '').toUpperCase();
        if (!token || token === anchor.acronym) return m;
        if (keepShortWords.has(token)) return m;
        const start = Math.max(0, offset - 96);
        const end = Math.min(full.length, offset + 160);
        const windowText = full.slice(start, end).toLowerCase();
        if (!windowText.includes(phraseLower) && !hasStemEvidence(windowText, anchor.stems, anchor.minStemHits)) return m;
        const dist = editDistance(token, anchor.acronym);
        const lenDelta = Math.abs(token.length - anchor.acronym.length);
        if (dist <= 1 && lenDelta <= 1) {
          return anchor.acronym;
        }
        return m;
      });
      out = out.replace(/\b([A-Za-z](?:\s+[A-Za-z]){1,4})\b/g, (m, tokenRaw: string, offset: number, full: string) => {
        const joined = (tokenRaw || '').replace(/\s+/g, '').toUpperCase();
        if (!joined || joined === anchor.acronym) return m;
        if (keepShortWords.has(joined)) return m;
        const start = Math.max(0, offset - 96);
        const end = Math.min(full.length, offset + 160);
        const windowText = full.slice(start, end).toLowerCase();
        if (!windowText.includes(phraseLower) && !hasStemEvidence(windowText, anchor.stems, anchor.minStemHits)) return m;
        const dist = editDistance(joined, anchor.acronym);
        const lenDelta = Math.abs(joined.length - anchor.acronym.length);
        if (dist <= 1 && lenDelta <= 1) {
          return anchor.acronym;
        }
        return m;
      });
    }

    return out;
  }

  private normalizeLiveTranscriptText(text: string): string {
    let out = text || '';
    if (!out) return '';
    // Live dictation should stay single-line in normal prose flow.
    out = out.replace(/\r\n|\r|\n/g, ' ');
    // Normalize spacing around punctuation and collapse repeated whitespace.
    out = out.replace(/\s+([,.:;!?])/g, '$1');
    out = out.replace(/([,.:;!?])\s*(\S)/g, '$1 $2');
    out = out.replace(/\s{2,}/g, ' ');
    return out.trim();
  }

  private unifiedValueToPlainText(input: string): string {
    const raw = String(input || '');
    if (!raw) return '';
    if (!raw.includes('<')) {
      return raw.replace(/\u00a0/g, ' ');
    }

    try {
      const parser = new DOMParser();
      const doc = parser.parseFromString(raw, 'text/html');
      const blockTags = new Set(['P', 'DIV', 'LI', 'TR', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6']);
      let out = '';

      const walk = (node: Node) => {
        if (node.nodeType === Node.TEXT_NODE) {
          out += node.textContent || '';
          return;
        }
        if (node.nodeType !== Node.ELEMENT_NODE) return;
        const el = node as HTMLElement;
        const tag = el.tagName.toUpperCase();

        if (tag === 'BR') {
          out += '\n';
          return;
        }

        const isBlock = blockTags.has(tag);
        if (isBlock && out.length > 0 && !out.endsWith('\n')) out += '\n';
        for (const child of Array.from(el.childNodes)) walk(child);
        if (isBlock && out.length > 0 && !out.endsWith('\n')) out += '\n';
      };

      for (const child of Array.from(doc.body.childNodes)) walk(child);
      return out
        .replace(/\u00a0/g, ' ')
        .replace(/\r\n/g, '\n')
        .replace(/\r/g, '\n')
        .replace(/[ \t]+\n/g, '\n')
        .replace(/\n[ \t]+/g, '\n')
        .replace(/\n{3,}/g, '\n\n')
        .trim();
    } catch {
      return raw
        .replace(/<br\s*\/?>/gi, '\n')
        .replace(/<\/(p|div|li|h[1-6]|tr)>/gi, '\n')
        .replace(/<li[^>]*>/gi, '\n')
        .replace(/<[^>]*>/g, '')
        .replace(/&nbsp;/gi, ' ')
        .trim();
    }
  }

  private appendFinalToUnifiedInput(finalText: string, endpointReason?: string, sinceLastFinalMs?: number): string {
    let addition = (finalText || '').trim();
    if (!addition) return '';
    if (endpointReason === 'endpoint_force_timer') {
      // Force-timer chunks are usually mid-sentence; trim trailing punctuation to avoid choppy joins.
      addition = addition.replace(/[.,;:]+\s*$/g, '').trim();
      if (!addition) return '';
    }
    const trimWordOverlapAtBoundary = (prevText: string, nextText: string): string => {
      const prevMatches = Array.from(prevText.matchAll(/\b[\p{L}\p{N}']+\b/gu));
      const nextMatches = Array.from(nextText.matchAll(/\b[\p{L}\p{N}']+\b/gu));
      if (!prevMatches.length || !nextMatches.length) return nextText;
      const tail = prevMatches
        .slice(-10)
        .map((m) => m[0].toLowerCase().replace(/[^a-z0-9']+/g, ''))
        .filter(Boolean);
      const head = nextMatches
        .slice(0, 10)
        .map((m) => m[0].toLowerCase().replace(/[^a-z0-9']+/g, ''))
        .filter(Boolean);
      if (!tail.length || !head.length) return nextText;
      const max = Math.min(tail.length, head.length);
      let overlap = 0;
      for (let n = max; n >= 1; n--) {
        const left = tail.slice(tail.length - n);
        const right = head.slice(0, n);
        if (left.join(' ') === right.join(' ')) {
          overlap = n;
          break;
        }
      }
      if (overlap <= 0) return nextText;
      if (overlap >= nextMatches.length) return '';
      const cutWord = nextMatches[overlap];
      if (!cutWord || cutWord.index == null) return nextText;
      const cutIdx = cutWord.index;
      return nextText.slice(cutIdx).replace(/^\s+/, '');
    };

    const noteId = this.liveTarget;
    if (!noteId || !notesStore.notes.some(n => n.id === noteId)) return '';
    // A shorter, replaced or empty editor value is an intentional edit.
    const current = this.unifiedValueToPlainText(notesStore.getTemplateInput(noteId, '_unified') || '');
    let currentForMerge = current;
    addition = trimWordOverlapAtBoundary(current, addition);
    if (!addition) return current;

    const collapsePrefixCrossover = (prevText: string, nextText: string): string => {
      const prevMatch = prevText.match(/([A-Za-z]{3,5})[.,!?;:]?\s*$/);
      const nextMatch = nextText.match(/^([A-Za-z]{6,})\b/);
      if (!prevMatch || !nextMatch) return prevText;
      const prevToken = prevMatch[1].toLowerCase();
      const nextToken = nextMatch[1].toLowerCase();
      if (!nextToken.startsWith(prevToken)) return prevText;
      if (nextToken === prevToken || (nextToken.length - prevToken.length) < 3) return prevText;
      return prevText.slice(0, prevText.length - prevMatch[0].length).replace(/\s+$/, '');
    };
    if (current === this.liveUiShadowText) currentForMerge = collapsePrefixCrossover(currentForMerge, addition);

    const nextStart = addition[0] || '';
    const nextStartsLower = /^[a-z]/.test(addition);
    const prevEndsAlpha = /[A-Za-z]$/.test(currentForMerge);
    const prevEdgeTokenMatch = currentForMerge.match(/([A-Za-z]+)$/);
    const nextEdgeTokenMatch = addition.match(/^([A-Za-z]+)/);
    const prevEdgeTokenLen = prevEdgeTokenMatch ? prevEdgeTokenMatch[1].length : 0;
    const nextEdgeTokenLen = nextEdgeTokenMatch ? nextEdgeTokenMatch[1].length : 0;
    const nextEdgeToken = (nextEdgeTokenMatch ? nextEdgeTokenMatch[1] : '').toLowerCase();
    const knownSuffixFragments = new Set([
      's', 'ed', 'er', 'ers', 'ing', 'ly', 'al', 'ial', 'ive', 'ic',
      'tion', 'tions', 'ment', 'ments', 'ness', 'able', 'ible',
    ]);
    const suffixLikeSplitBoundary =
      prevEndsAlpha &&
      nextStartsLower &&
      prevEdgeTokenLen >= 4 &&
      knownSuffixFragments.has(nextEdgeToken);

    const punctuatedSplitBoundary =
      /[A-Za-z][.,!?;:]\s*$/.test(currentForMerge) &&
      nextStartsLower &&
      prevEdgeTokenLen >= 4 &&
      knownSuffixFragments.has(nextEdgeToken);
    if (punctuatedSplitBoundary) {
      // If punctuation landed between word pieces, drop the boundary punctuation before merge.
      currentForMerge = currentForMerge.replace(/([A-Za-z])[.,!?;:]\s*$/, '$1');
    }

    const prevEnd = currentForMerge.length ? currentForMerge[currentForMerge.length - 1] : '';
    let needSpace =
      currentForMerge.length > 0 &&
      !/\s/.test(prevEnd) &&
      !/[,.;:!?)]/.test(nextStart) &&
      !/[(/]/.test(prevEnd);

    const likelyMidWordBoundary = suffixLikeSplitBoundary || punctuatedSplitBoundary;
    if (likelyMidWordBoundary) {
      needSpace = false;
    }
    // Very conservative sentence-boundary insertion.
    // Prefer model punctuation by default; only synthesize a period when there is
    // strong evidence of a real sentence boundary.
    const nextLooksSentenceStart = /^[A-Z][a-z]/.test(addition);
    const additionWordCount = (addition.match(/\b[\p{L}\p{N}']+\b/gu) || []).length;
    const pauseMs = typeof sinceLastFinalMs === 'number' ? sinceLastFinalMs : 0;
    const shouldInsertSentenceBoundary =
      endpointReason === 'endpoint_silence' &&
      pauseMs >= 3200 &&
      needSpace &&
      /[A-Za-z]$/.test(currentForMerge) &&
      !/[.!?]\s*$/.test(currentForMerge) &&
      nextLooksSentenceStart &&
      currentForMerge.length >= 64 &&
      addition.length >= 56 &&
      additionWordCount >= 10;

    const joiner = shouldInsertSentenceBoundary ? '. ' : (needSpace ? ' ' : '');
    const merged = `${currentForMerge}${joiner}${addition}`;
    notesStore.setTemplateInput(noteId, '_unified', merged);
    this.liveCommitSeq += 1;

    if (this.isLiveVerboseLoggingEnabled()) {
      console.info('[LiveSTT] Final committed to _unified', {
        noteId,
        commitSeq: this.liveCommitSeq,
        addedChars: addition.length,
        beforeChars: current.length,
        afterChars: merged.length,
        insertedSpace: needSpace,
      });
    }
    logger.debug('DictationStore', 'Live final committed to unified input', {
      noteId,
      addedChars: addition.length,
      beforeChars: current.length,
      afterChars: merged.length,
    });
    return merged;
  }

  // Removed legacy WAV/base64 POST transcription helpers

  /**
   * Get the currently selected STT engine
   */
  // getSelectedEngine removed: live dictation uses backend-provided live_engine

  /**
   * Get status text for the current engine
   */
  getEngineStatusText(): string {
    if (!this.state.backendOnline) return 'Backend offline';
    const engine = this.state.modelStatus.live_engine || 'whispercpp';
    const isReady = this.state.modelStatus.live_stt;
    if (!isReady) return `${engine.toUpperCase()} live model not installed`;
    return 'Using Whisper.cpp chunked live dictation';
  }

  /**
   * Clear current transcript
   */
  clearTranscript(): void {
    this.state.currentTranscript = '';
    this.state.partialTranscript = '';
    this.accumulatedTranscript = '';
    this.lastInsertedTranscript = '';
    this.lastPartialText = '';
  }

  /**
   * Clear all dictation data for HIPAA compliance
   * Called when note is closed or app is closed
   */
  clearAllDictationData(): void {
    this.liveTarget = null;
    this.liveUiShadowText = '';
    this.resolveLiveStopFlushWait('discard');

    // Stop any active recording
    if (this.state.isRecording) {
      this.stopRecording().catch(error => {
        console.error('Error stopping recording during cleanup:', error);
      });
    }

    // Clear all transcript data
    this.clearTranscript();

    // Clear insert history
    this.insertHistory = [];

    // Reset processing state (WS streaming mode has no timers)

    // Clean up audio processing pipeline
    this.cleanupAudioPipeline();

    logger.info('DictationStore', 'All dictation data cleared for HIPAA compliance');
  }

  /**
   * Mark text as inserted (for live dictation)
   */
  markTextAsInserted(text: string): void {
    this.lastInsertedTranscript = text;
    this.state.partialTranscript = '';
  }

  /**
   * Insert transcript at caret position (would integrate with editor)
   */
  insertTranscript(): void {
    if (!this.state.currentTranscript) return;
    // Respect destination policy. Integration with editor omitted; stub behaviors:
    const text = this.state.currentTranscript;
    this.insertHistory.push(text);
    switch (this.settings.destination) {
      case 'cursor':
        console.log('Insert at cursor');
        break;
      case 'append':
        console.log('Append to editor');
        break;
      case 'scratch':
        console.log('New scratch note');
        break;
      case 'copy':
        navigator.clipboard?.writeText(text).catch(() => { });
        console.log('Copied transcript to clipboard');
        break;
    }
  }

  undoLastInsert(): void {
    const last = this.insertHistory.pop();
    if (last) {
      console.log('Undo last insert:', last);
    }
  }

  /**
   * Get current dictation settings
   */
  getSettings(): { engine: SttEngine; preferSpeed: boolean; destination: 'cursor' | 'append' | 'copy' | 'scratch'; pttKey: string; autoPunctCaps: boolean; language: string; pttMode: 'hold' | 'tap'; micDeviceId: string; sherpaPunctuation: boolean; } {
    return { ...this.settings } as any;
  }

  /**
   * Get current dictation state
   */
  getState(): DictationState {
    return { ...this.state };
  }

  /**
   * Get the current session transcript attachment id (if recording)
   */
  getSessionAttachmentId(): string | null {
    return this.sessionAttachmentId;
  }

  // Note: Settings reset is handled by settingsStore

  /**
   * Setup audio processing pipeline for live dictation (WebSocket streaming)
   */
  private setupAudioPipeline(): void {
    if (!this.stream) return;

    try {
      // Create AudioContext for processing
      this.audioContext = new (window.AudioContext || (window as any).webkitAudioContext)({
        sampleRate: 16000 // Target 16kHz for both engines
      });
      if (this.audioContext.state === 'suspended') {
        this.audioContext.resume().catch((error) => {
          console.warn('[LiveSTT] AudioContext resume failed', error);
        });
      }
      this.audioContext.onstatechange = () => {
        if (this.isLiveVerboseLoggingEnabled()) {
          console.log('[LiveSTT] AudioContext state changed', { state: this.audioContext?.state });
        }
      };

      // Create source from MediaStream
      this.sourceNode = this.audioContext.createMediaStreamSource(this.stream);
      this.outputGainNode = this.audioContext.createGain();
      this.outputGainNode.gain.value = 0;
      this.outputGainNode.connect(this.audioContext.destination);

      // Audio pipeline mode (local override):
      // - LS_AUDIO_PIPELINE=auto (default): try AudioWorklet, fall back to ScriptProcessor
      // - LS_AUDIO_PIPELINE=worklet: prefer AudioWorklet, still fall back on init/runtime failure
      // - LS_AUDIO_PIPELINE=script: force ScriptProcessor compatibility path
      // Legacy override remains supported: LS_PREFER_AUDIO_WORKLET=1
      const audioPipelinePrefRaw =
        typeof window !== 'undefined'
          ? (window.localStorage.getItem('LS_AUDIO_PIPELINE') || '').trim().toLowerCase()
          : '';
      const legacyPreferAudioWorklet =
        typeof window !== 'undefined' &&
        window.localStorage.getItem('LS_PREFER_AUDIO_WORKLET') === '1';
      const audioPipelineMode =
        audioPipelinePrefRaw === 'script' ||
          audioPipelinePrefRaw === 'worklet' ||
          audioPipelinePrefRaw === 'auto'
          ? audioPipelinePrefRaw
          : (legacyPreferAudioWorklet ? 'worklet' : 'auto');
      const AudioWorkletNodeCtor = (window as any).AudioWorkletNode;
      const hasAudioWorkletSupport = Boolean(AudioWorkletNodeCtor && this.audioContext.audioWorklet);
      const shouldTryAudioWorklet = audioPipelineMode !== 'script' && hasAudioWorkletSupport;

      if (shouldTryAudioWorklet) {
        this.audioWorkletUrl = this.resolveAudioWorkletModuleUrl();

        this.audioContext.audioWorklet.addModule(this.audioWorkletUrl).then(() => {
          if (!this.audioContext || !this.sourceNode || !this.outputGainNode) return;
          const workletNode = new AudioWorkletNodeCtor(this.audioContext, 'localscribe-input-processor');
          this.audioWorkletNode = workletNode;
          workletNode.port.onmessage = (event: MessageEvent<any>) => {
            let samples: Float32Array | null = null;
            try {
              const payload = event.data;
              if (payload instanceof Float32Array) {
                samples = payload;
              } else if (payload instanceof ArrayBuffer) {
                samples = new Float32Array(payload);
              } else if (ArrayBuffer.isView(payload)) {
                const view = payload as ArrayBufferView;
                samples = new Float32Array(
                  view.buffer,
                  view.byteOffset,
                  Math.floor(view.byteLength / Float32Array.BYTES_PER_ELEMENT),
                );
              } else if (payload && payload.samples instanceof ArrayBuffer) {
                samples = new Float32Array(payload.samples);
              }

              this.liveAudioCallbackCount += 1;
              if (!samples || samples.length === 0) {
                if (this.liveAudioCallbackCount % 200 === 0) {
                  console.warn('[LiveSTT] Worklet callback with empty/unsupported payload', {
                    callbackCount: this.liveAudioCallbackCount,
                    payloadType: payload?.constructor?.name || typeof payload,
                  });
                }
                return;
              }

              this.processFloat32Samples(samples, this.audioContext?.sampleRate || 16000);

              if (this.isLiveVerboseLoggingEnabled() && this.liveAudioCallbackCount % 1000 === 0) {
                console.log('[LiveSTT] Worklet callback stats', {
                  callbackCount: this.liveAudioCallbackCount,
                  sampleLen: samples.length,
                  pendingLength: this.pendingLength,
                  wsState: this.ws?.readyState ?? null,
                  framesSent: this.liveFramesSent,
                });
              }
            } catch (error) {
              console.error('[LiveSTT] Worklet onmessage processing failed', {
                error,
                payloadType: event?.data?.constructor?.name || typeof event?.data,
              });
            }
          };
          this.sourceNode.connect(workletNode);
          workletNode.connect(this.outputGainNode);
          console.log('[LiveSTT] Using AudioWorklet pipeline', {
            mode: audioPipelineMode,
          });
        }).catch((error) => {
          console.warn('[LiveSTT] AudioWorklet init failed; falling back to ScriptProcessor', {
            mode: audioPipelineMode,
            error,
          });
          this.setupScriptProcessorFallback();
        });
      } else {
        if (audioPipelineMode === 'script') {
          console.log('[LiveSTT] Using ScriptProcessor pipeline (forced by LS_AUDIO_PIPELINE=script)');
        } else if (!hasAudioWorkletSupport) {
          console.log('[LiveSTT] AudioWorklet unavailable in this runtime; using ScriptProcessor pipeline');
        } else {
          console.log('[LiveSTT] Using ScriptProcessor pipeline');
        }
        this.setupScriptProcessorFallback();
      }

      logger.info('DictationStore', 'Audio processing pipeline setup complete');
      console.log('[LiveSTT] Audio pipeline ready', {
        audioContextState: this.audioContext.state,
        sampleRate: this.audioContext.sampleRate,
      });
    } catch (error) {
      logger.error('DictationStore', 'Failed to setup audio pipeline', { error });
    }
  }

  /**
   * Process audio buffer and stream to live dictation WebSocket
   */
  private processAudioBuffer(inputBuffer: AudioBuffer): void {
    try {
      const channels = inputBuffer.numberOfChannels || 0;
      if (channels <= 0) {
        this.liveAudioCallbackCount += 1;
        if (this.isLiveVerboseLoggingEnabled() && this.liveAudioCallbackCount % 200 === 0) {
          console.warn('[LiveSTT] Audio callback with zero channels', {
            callbackCount: this.liveAudioCallbackCount,
            bufferLength: inputBuffer.length,
            sampleRate: inputBuffer.sampleRate,
          });
        }
        return;
      }
      const ch0 = inputBuffer.getChannelData(0);
      const inputData = new Float32Array(ch0);
      this.liveAudioCallbackCount += 1;
      if (this.isLiveVerboseLoggingEnabled() && this.liveAudioCallbackCount % 1000 === 0) {
        console.log('[LiveSTT] Script callback stats', {
          callbackCount: this.liveAudioCallbackCount,
          channels,
          inputLen: inputData.length,
          sampleRate: inputBuffer.sampleRate,
          wsState: this.ws?.readyState ?? null,
        });
      }
      this.processFloat32Samples(inputData, inputBuffer.sampleRate);
    } catch (error) {
      console.error('[LiveSTT] processAudioBuffer failed', { error });
    }
  }

  private processFloat32Samples(inputData: Float32Array, inputSampleRate: number): void {
    if (this.audioContext && this.audioContext.state !== 'running') {
      this.audioContext.resume().catch(() => { });
    }
    if (!Number.isFinite(inputSampleRate) || inputSampleRate <= 0) {
      inputSampleRate = 16000;
    }
    const targetSampleRate = 16000;

    // Resample to 16kHz if needed
    let processedData: Float32Array = inputData;
    if (inputSampleRate !== targetSampleRate) {
      processedData = this.resampleAudio(inputData, inputSampleRate, targetSampleRate);
    }

    // Normalize to ~-12 dBFS peak (≈0.25–0.5 float)
    const normalizedData = this.normalizeAudio(processedData);

    // Check peak for activity reset
    let peak = 0;
    for (let i = 0; i < inputData.length; i++) {
      peak = Math.max(peak, Math.abs(inputData[i]));
    }
    // If peak > 0.01 (roughly -40dB), consider active
    if (peak > 0.01) {
      this.resetSilenceTimer();
      this.liveLastVoiceAt = Date.now();
      this.liveSpokeSinceFlush = true;
    }

    // Coalesce callback samples into fixed packet sizes to reduce WS overhead/jitter.
    if (this.isWebSocketOpen(this.ws)) {
      if (normalizedData.length > 0) {
        this.pendingChunks.push(normalizedData);
        this.pendingLength += normalizedData.length;
      }
      this.flushPendingAudioPackets(false);
    }
  }

  private popPendingSamples(sampleCount: number): Float32Array | null {
    if (sampleCount <= 0 || this.pendingLength < sampleCount) return null;
    const out = new Float32Array(sampleCount);
    let outPos = 0;

    while (outPos < sampleCount && this.pendingChunks.length > 0) {
      const head = this.pendingChunks[0];
      const available = head.length - this.pendingChunkOffset;
      const take = Math.min(available, sampleCount - outPos);
      out.set(head.subarray(this.pendingChunkOffset, this.pendingChunkOffset + take), outPos);
      outPos += take;
      this.pendingChunkOffset += take;
      this.pendingLength -= take;
      if (this.pendingChunkOffset >= head.length) {
        this.pendingChunks.shift();
        this.pendingChunkOffset = 0;
      }
    }

    return outPos === sampleCount ? out : null;
  }

  private sendAudioPacket(packet: Float32Array): void {
    try {
      try {
        this.ws?.send(packet);
      } catch (typedErr) {
        try {
          this.ws?.send(packet.buffer);
        } catch (bufferErr) {
          const copy = new Float32Array(packet);
          this.ws?.send(copy.buffer);
          if (this.liveAudioCallbackCount % 50 === 0) {
            console.warn('[LiveSTT] ws.send required copy-buffer fallback', {
              callbackCount: this.liveAudioCallbackCount,
              packetSamples: packet.length,
              typedErr: typedErr instanceof Error ? typedErr.message : String(typedErr),
              bufferErr: bufferErr instanceof Error ? bufferErr.message : String(bufferErr),
            });
          }
        }
      }
      this.liveFramesSent += 1;
      this.liveLastFrameAt = Date.now();
      if (this.isLiveVerboseLoggingEnabled() && this.liveFramesSent % 1000 === 0) {
        console.log('[LiveSTT] Audio packets sent', {
          packetsSent: this.liveFramesSent,
          packetSamples: packet.length,
          wsState: this.ws?.readyState,
          partials: this.livePartials,
          finals: this.liveFinals,
        });
      }
    } catch (error) {
      this.liveSendErrors += 1;
      console.error('[LiveSTT] AUDIO SEND ERROR', {
        error: error instanceof Error ? error.message : String(error),
        callbackCount: this.liveAudioCallbackCount,
        packetSamples: packet.length,
        wsState: this.ws?.readyState ?? null,
        sendErrors: this.liveSendErrors,
      });
      logger.error('DictationStore', 'AUDIO SEND ERROR:', { error, wsState: this.ws?.readyState });
    }
  }

  private dropOldestPendingSamples(samplesToDrop: number): void {
    let remaining = Math.max(0, samplesToDrop);
    while (remaining > 0 && this.pendingChunks.length > 0) {
      const head = this.pendingChunks[0];
      const available = head.length - this.pendingChunkOffset;
      const take = Math.min(available, remaining);
      this.pendingChunkOffset += take;
      this.pendingLength -= take;
      remaining -= take;
      if (this.pendingChunkOffset >= head.length) {
        this.pendingChunks.shift();
        this.pendingChunkOffset = 0;
      }
    }
  }

  private trimPendingAudioIfNeeded(): void {
    if (this.pendingLength <= this.livePendingMaxSamples) return;
    const overflow = this.pendingLength - this.livePendingMaxSamples;
    this.dropOldestPendingSamples(overflow);
    this.liveBackpressureDrops += overflow;
    if (
      this.liveBackpressureDrops >= this.livePacketSamples * 20 &&
      this.liveBackpressureDrops % (this.livePacketSamples * 20) === 0
    ) {
      console.warn('[LiveSTT] Backpressure: dropped oldest pending audio', {
        droppedSamplesTotal: this.liveBackpressureDrops,
        pendingLength: this.pendingLength,
        pendingSeconds: this.pendingLength / 16000,
      });
    }
  }

  private flushPendingAudioPackets(sendRemainder: boolean): void {
    if (!this.isWebSocketOpen(this.ws)) return;
    const ws = this.ws;
    if (!ws) return;

    const buffered = ws.bufferedAmount || 0;
    if (buffered >= this.liveWsBufferedHighWaterBytes) {
      const now = Date.now();
      if (now - this.liveBackpressureHighWaterWarnAt > 1500) {
        this.liveBackpressureHighWaterWarnAt = now;
        console.warn('[LiveSTT] Backpressure: websocket buffer high-water reached', {
          bufferedAmount: buffered,
          pendingLength: this.pendingLength,
          pendingSeconds: this.pendingLength / 16000,
          highWaterBytes: this.liveWsBufferedHighWaterBytes,
        });
      }
      this.trimPendingAudioIfNeeded();
      return;
    }

    while (this.pendingLength >= this.livePacketSamples) {
      const currentBuffered = ws.bufferedAmount || 0;
      if (currentBuffered >= this.liveWsBufferedHighWaterBytes) {
        this.trimPendingAudioIfNeeded();
        break;
      }
      const packet = this.popPendingSamples(this.livePacketSamples);
      if (!packet) break;
      this.sendAudioPacket(packet);
    }
    if (sendRemainder && this.pendingLength > 0 && (ws.bufferedAmount || 0) <= this.liveWsBufferedResumeBytes) {
      const tail = this.popPendingSamples(this.pendingLength);
      if (tail && tail.length > 0) {
        this.sendAudioPacket(tail);
      }
    }
    this.trimPendingAudioIfNeeded();
  }

  /**
   * Resample audio to target sample rate
   */
  private resampleAudio(inputData: Float32Array, inputSampleRate: number, outputSampleRate: number): Float32Array {
    const ratio = inputSampleRate / outputSampleRate;
    const outputLength = Math.floor(inputData.length / ratio);
    const outputData = new Float32Array(outputLength);

    for (let i = 0; i < outputLength; i++) {
      const sourceIndex = i * ratio;
      const index = Math.floor(sourceIndex);
      const fraction = sourceIndex - index;

      if (index + 1 < inputData.length) {
        // Linear interpolation
        outputData[i] = inputData[index] * (1 - fraction) + inputData[index + 1] * fraction;
      } else {
        outputData[i] = inputData[index];
      }
    }

    return outputData;
  }

  /**
   * Normalize audio to ~-12 dBFS peak (≈0.25–0.5 float)
   */
  private normalizeAudio(inputData: Float32Array): Float32Array {
    let peak = 0;
    for (let i = 0; i < inputData.length; i++) {
      peak = Math.max(peak, Math.abs(inputData[i]));
    }

    if (peak === 0) return inputData;
    if (peak <= 0.95) return inputData;

    const gain = 0.95 / peak;
    const attenuated = new Float32Array(inputData.length);
    for (let i = 0; i < inputData.length; i++) {
      attenuated[i] = inputData[i] * gain;
    }
    return attenuated;
  }

  // Removed WAV/base64 conversion path; streaming is WebSocket-only

  /**
   * Clean up audio processing pipeline
   */
  private cleanupAudioPipeline(): void {
    if (this.audioWorkletNode) {
      this.audioWorkletNode.port.onmessage = null as any;
      this.audioWorkletNode.disconnect();
      this.audioWorkletNode = null;
    }

    if (this.audioProcessor) {
      this.audioProcessor.disconnect();
      this.audioProcessor = null;
    }

    if (this.outputGainNode) {
      this.outputGainNode.disconnect();
      this.outputGainNode = null;
    }

    if (this.sourceNode) {
      this.sourceNode.disconnect();
      this.sourceNode = null;
    }

    if (this.audioWorkletUrl && this.audioWorkletUrl.startsWith('blob:')) {
      URL.revokeObjectURL(this.audioWorkletUrl);
    }
    this.audioWorkletUrl = null;

    if (this.audioContext && this.audioContext.state !== 'closed') {
      this.audioContext.close();
      this.audioContext = null;
    }

    // Clear processed audio buffer (no longer used)
    this.state.processedAudioBuffer = [] as any;
  }

  private startLiveAutoFlush(): void {
    this.clearLiveAutoFlush();
    this.liveAutoFlushTimer = window.setInterval(() => {
      if (!this.state.isRecording) return;
      if (!this.isWebSocketOpen(this.ws)) return;
      const ws = this.ws;
      if (!ws) return;
      const now = Date.now();

      if (this.liveFlushInFlight) {
        // Fail-safe unlock if backend final never arrives for a queued flush.
        if (now - this.liveFlushSentAt > 2200) {
          this.liveFlushInFlight = false;
        } else {
          return;
        }
      }

      const sinceLastFinalMs = this.liveLastFinalAt ? now - this.liveLastFinalAt : Number.POSITIVE_INFINITY;
      // Let backend endpointing settle after a final before forcing client flush.
      if (sinceLastFinalMs < 3000) return;
      const silenceMs = now - (this.liveLastVoiceAt || now);
      const sinceLastFlushMs = now - (this.liveLastFlushAt || 0);
      const shouldFlushOnPause =
        this.liveSpokeSinceFlush &&
        silenceMs >= 2200 &&
        sinceLastFlushMs >= 7000;
      const shouldFlushByMaxInterval =
        this.liveSpokeSinceFlush &&
        silenceMs >= 1200 &&
        sinceLastFlushMs >= 15000;
      if (!shouldFlushOnPause && !shouldFlushByMaxInterval) {
        return;
      }

      // Coalesce repeated triggers while we wait for transport/back-end availability.
      if (this.liveFlushQueued) {
        return;
      }
      this.liveFlushQueued = true;

      if ((ws.bufferedAmount || 0) > this.liveWsBufferedResumeBytes) {
        return;
      }

      try {
        ws.send(JSON.stringify({ type: 'flush' }));
        this.liveFlushQueued = false;
        this.liveFlushInFlight = true;
        this.liveFlushSentAt = now;
        this.liveLastFlushAt = now;
        this.liveSpokeSinceFlush = false;
      } catch { }
    }, 300);
  }

  private clearLiveAutoFlush(): void {
    if (this.liveAutoFlushTimer) {
      clearInterval(this.liveAutoFlushTimer);
      this.liveAutoFlushTimer = null;
    }
  }

  private setupScriptProcessorFallback(): void {
    if (!this.audioContext || !this.sourceNode || !this.outputGainNode) return;
    if (this.audioProcessor) {
      return;
    }
    this.audioProcessor = this.audioContext.createScriptProcessor(4096, 1, 1);
    this.audioProcessor.onaudioprocess = (event) => {
      this.processAudioBuffer(event.inputBuffer);
    };
    this.sourceNode.connect(this.audioProcessor);
    this.audioProcessor.connect(this.outputGainNode);
    console.log('[LiveSTT] Using ScriptProcessor fallback pipeline');
  }

  private switchToScriptProcessorFallback(reason: string): void {
    try {
      if (this.audioWorkletNode) {
        this.audioWorkletNode.port.onmessage = null as any;
        this.audioWorkletNode.disconnect();
        this.audioWorkletNode = null;
      }
      this.setupScriptProcessorFallback();
      console.warn('[LiveSTT] Switched to ScriptProcessor fallback', { reason });
    } catch (error) {
      console.error('[LiveSTT] Failed switching to ScriptProcessor fallback', { reason, error });
    }
  }

  private hasAnyTruthyWarmupSignal(value: any): boolean {
    if (value === true) return true;
    if (Array.isArray(value)) return value.length > 0;
    if (value && typeof value === 'object') {
      return Object.values(value).some((nested) => this.hasAnyTruthyWarmupSignal(nested));
    }
    return false;
  }

  /**
   * Public method to warm up STT models when dictation is enabled
   * Keep models hot until app close or explicit unload
   */
  public async warmupSttModels(): Promise<void> {
    if (this.modelsWarmedUp) {
      return; // Already warmed up
    }

    runInAction(() => {
      this.state.sttWarming = true;
      this.state.sttError = undefined;
    });

    try {
      logger.info('DictationStore', 'Starting STT model warmup on first dictation use...');

      // Wait for the attachments sidecar to become reachable before trying warmup.
      // On Windows, PyInstaller sidecars can take 10-30s to boot on first launch.
      const maxWaitMs = 45000;
      const pollIntervalMs = 1500;
      const waitStart = Date.now();
      let sidecarReachable = false;
      while (Date.now() - waitStart < maxWaitMs) {
        try {
          const probeRes = await sidecarFetch(buildAttachmentsUrl('/healthz'), {
            signal: AbortSignal.timeout(3000),
          });
          if (probeRes.ok) {
            sidecarReachable = true;
            break;
          }
        } catch {
          // Sidecar not yet up — keep waiting
        }
        const elapsed = Math.round((Date.now() - waitStart) / 1000);
        logger.debug('DictationStore', `Waiting for attachments sidecar to start... (${elapsed}s)`);
        await new Promise((resolve) => setTimeout(resolve, pollIntervalMs));
      }

      if (!sidecarReachable) {
        throw new Error('Dictation service did not start in time. It may still be loading — try again in a moment.');
      }

      const includeSession = licenseStore.canUseFeature('session_recording');

      // Retry the warmup POST itself a few times in case the sidecar just became reachable
      // but isn't fully initialized yet.
      let response: Response | null = null;
      let warmupLastError: Error | null = null;
      for (let attempt = 1; attempt <= 3; attempt++) {
        try {
          response = await sidecarFetch(buildAttachmentsUrl('/stt/warmup'), {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({
              include_session: includeSession,
              include_live: true,
            }),
            signal: AbortSignal.timeout(15000),
          });
          break;
        } catch (e: any) {
          warmupLastError = e instanceof Error ? e : new Error(String(e));
          if (attempt < 3) {
            await new Promise((resolve) => setTimeout(resolve, 2000));
          }
        }
      }
      if (!response) {
        throw warmupLastError || new Error('Warmup request failed after retries');
      }

      if (!response.ok) {
        let errorMessage = `Warmup request failed: ${response.status}`;
        try {
          const errorData = await response.json();
          if (errorData.detail) {
            errorMessage = errorData.detail;
          }
        } catch {
          // If response isn't JSON, use the status text
          errorMessage = `Warmup request failed: ${response.status} ${response.statusText}`;
        }
        throw new Error(errorMessage);
      }

      const result = await response.json();
      // Refresh runtime status after warmup to avoid stale "error" states in the widget.
      await this.checkModelStatus().catch(() => undefined);
      const modelReadyAfterWarmup = !!(
        this.state.modelStatus.live_stt ||
        this.state.modelStatus.session_stt ||
        this.state.modelStatus.faster_whisper
      );
      const anyWarmed = this.hasAnyTruthyWarmupSignal(result?.warmed_models) || modelReadyAfterWarmup;

      runInAction(() => {
        this.modelsWarmedUp = anyWarmed;
        this.state.sttWarmed = anyWarmed;
        this.state.sttError = anyWarmed ? undefined : (modelReadyAfterWarmup ? undefined : 'Warmup did not complete');
      });

      if (anyWarmed) {
        logger.info('DictationStore', 'STT models warmed up successfully', result.warmed_models);
        this.markSttActivity('stt_warmup_success');
      } else {
        logger.warn('DictationStore', 'STT warmup completed with warnings', result);
      }

    } catch (error: any) {
      // Don't throw error - warmup failure shouldn't break the app, but reflect in UI
      logger.warn('DictationStore', 'STT model warmup failed (non-critical)', { error });
      runInAction(() => {
        this.state.sttError = error?.message || 'Warmup failed';
        this.state.sttWarmed = this.modelsWarmedUp;
      });
    } finally {
      runInAction(() => {
        this.state.sttWarming = false;
      });
      this.scheduleSttIdleUnload();
    }
  }

  /**
   * Unload STT models to free memory (for future "Free memory" toggle)
   * This would be called on app close or explicit user action
   */
  public async unloadSttModels(): Promise<void> {
    try {
      logger.info('DictationStore', 'Unloading STT models to free memory...');

      const response = await sidecarFetch(buildAttachmentsUrl('/stt/unload'), {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
      });

      if (response.ok) {
        this.modelsWarmedUp = false;
        runInAction(() => {
          this.state.sttWarmed = false;
        });
        logger.info('DictationStore', 'STT models unloaded successfully');
      }

    } catch (error) {
      logger.warn('DictationStore', 'STT model unload failed', { error });
    } finally {
      this.scheduleSttIdleUnload();
    }
  }

  /**
   * Start the shared session timer
   */
  private startSessionTimer(): void {
    this.stopSessionTimer(); // Clear any existing timer

    this.sessionTimerInterval = window.setInterval(() => {
      if (this.state.isSessionRecording && !this.state.isSessionPaused) {
        runInAction(() => {
          this.state.sessionRecordingTime += 1;
        });
      }
    }, 1000);
  }

  /**
   * Stop the shared session timer
   */
  private stopSessionTimer(): void {
    if (this.sessionTimerInterval) {
      clearInterval(this.sessionTimerInterval);
      this.sessionTimerInterval = null;
    }
  }

  /**
   * Pause the shared session timer
   */
  private pauseSessionTimer(): void {
    // Timer continues running but won't increment due to isSessionPaused check
    // This maintains the timer state for when we resume
  }

  /**
   * Resume the shared session timer
   */
  private resumeSessionTimer(): void {
    // Timer continues running and will increment again due to isSessionPaused check
    // No action needed as timer was never stopped
  }

  /**
   * Silence Timeout Management
   */
  private startSilenceTimer(): void {
    this.clearSilenceTimer();
    this.lastActivityTime = Date.now();

    this.silenceTimeoutTimer = setInterval(() => {
      if (!this.state.isRecording || !this.settings.silenceTimeout) return;

      const elapsed = Date.now() - this.lastActivityTime;
      if (elapsed > 60000) { // 60 seconds
        console.log('DictationStore: Silence timeout reached, stopping recording');
        logger.info('DictationStore', 'Silence timeout reached (60s)');
        this.stopRecording();
      }
    }, 1000);
  }

  private resetSilenceTimer(): void {
    this.lastActivityTime = Date.now();
  }

  private clearSilenceTimer(): void {
    if (this.silenceTimeoutTimer) {
      clearInterval(this.silenceTimeoutTimer);
      this.silenceTimeoutTimer = null;
    }
  }
}

// Export singleton instance
export const dictationStore = DictationStore.getInstance();
