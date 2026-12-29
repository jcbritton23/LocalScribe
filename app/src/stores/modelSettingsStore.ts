import { checkMemoryHeadroom, classifyModelFit, type ModelFitResult, type MemorySnapshot } from '../services/memoryHeadroom';
import { shouldPromptForModelDownload } from '../services/modelUpgradePrompt';
import { makeAutoObservable, runInAction, when } from 'mobx';
import { invoke } from '@tauri-apps/api/core';
import { styleCardsStore } from './styleCardsStore';
import { evaluateInternetAccess, type InternetAccessDecision } from '../services/internetAccessGuard';
import { licenseStore } from './licenseStore';
import { sidecarFetch, waitForAttachmentsSidecarReady } from '../lib/api/attachments';
import { settingsStore } from './settingsStore';
import {
  dirOf,
  fileNameOf,
  isGgufFile,
  isProjectorFile,
  isProtectedFromCleanup,
  isRecommendedModelFile,
  modelDisplayName,
  pathKey,
  samePath,
} from '../services/customModelPaths';
import {
  buildHardwareSnapshot,
  buildStabilityDeviceHistoryKey,
  buildStabilityWarningMessage,
  chooseStabilityMode,
  defaultStabilityDeviceHistory,
  isMoreConservativeMode,
  recordBadStabilityHistory,
  recordStableStabilityHistory,
  shouldHoldAutoRuntimeDowngrade,
  type StabilityDecision,
  type StabilityDeviceHistory,
  type StabilityGpuDevice,
  type StabilityModeSetting,
} from '../lib/stability';

export interface ModelInfo {
  name: string;
  path: string;
  size_mb: number;
}

// Model tier definitions for friendly display
export type ModelTier = 'pro' | 'studio';

export interface ModelTierInfo {
  tier: ModelTier;
  displayName: string;
  description: string;
  filePattern: RegExp;  // Pattern to match model filenames
}

export function isQwen35Identifier(value: string): boolean {
  const n = value.toLowerCase();
  return n.includes('qwen') && (n.includes('3.5') || n.includes('qwen35') || n.includes('qwen-3.5') || n.includes('qwen_3.5'));
}

export function isLegacyQwen3Identifier(value: string): boolean {
  const n = value.toLowerCase();
  if (!n.includes('qwen')) return false;
  if (isQwen35Identifier(n)) return false;
  return /\bqwen[-_ ]?3\b/.test(n) || n.includes('qwen3');
}

export function isQwen35ProModel(value: string): boolean {
  const n = value.toLowerCase();
  return isQwen35Identifier(n) && (n.includes('2b') || n.includes('2.0b'));
}

export function isQwen35StudioModel(value: string): boolean {
  const n = value.toLowerCase();
  return isQwen35Identifier(n) && n.includes('4b');
}

export function isRuntimeInternalModelPath(path: string): boolean {
  const normalized = String(path || '').replace(/\//g, '\\').toLowerCase();
  return normalized.includes('\\runtime\\sidecars\\')
    || normalized.includes('\\_internal\\app\\models')
    || normalized.includes('\\_up_\\');
}

export function isUserManagedInferenceModel(model: Pick<ModelInfo, 'name' | 'path'>): boolean {
  return /qwen.*3\.5.*4b.*iq3_xxs/i.test(model.path) && !isRuntimeInternalModelPath(model.path);
}

export const MODEL_TIERS: ModelTierInfo[] = [
  { tier: 'studio', displayName: 'LocalScribe Model', description: 'Qwen 3.5 4B (IQ3_XXS)', filePattern: /qwen.*3\.5.*4b.*iq3_xxs/i },
  {
    tier: 'pro',
    displayName: 'Pro Model',
    description: 'Fast & efficient – ideal for daily notes and natural referral correspondence',
    filePattern: /qwen.*(3\.5|qwen35|qwen-3\.5|qwen_3\.5).*(2b|2\.0b)/i
  },
  {
    tier: 'studio',
    displayName: 'Studio Model',
    description: 'Deep synthesis – for complex reports and detailed analysis',
    filePattern: /qwen.*(3\.5|qwen35|qwen-3\.5|qwen_3\.5).*4b/i
  }
];

// Helper to get tier info for a model
export interface RepoModel {
  id: string;
  name: string;
  description: string;
  size_mb: number;
  type: string;
  is_downloaded: boolean;
  is_verified: boolean;
  path?: string;
}

export interface RepoModelDownloadState {
  model_id: string;
  status: 'idle' | 'queued' | 'downloading' | 'verifying' | 'complete' | 'paused' | 'cancelled' | 'error';
  progress: number;
  message: string;
  error?: string | null;
  updated_at: number;
}

interface GpuDeviceInfo {
  id: string;
  name: string;
  vram_total_mb: number;
  vram_free_mb: number;
}

interface PendingAutoRuntimeDowngrade {
  currentMode: StabilityDecision['effectiveMode'];
  recommendedMode: StabilityDecision['effectiveMode'];
  observedCount: number;
  lastObservedAt: number;
}

export interface NativeGpuAdapterInfo {
  name?: string | null;
  dedicated_memory_mb?: number | null;
}

export interface NativeSystemHardwareInfo {
  total_memory_mb?: number | null;
  free_memory_mb?: number | null;
  logical_cpu_count?: number | null;
  load_avg_one?: number | null;
  gpu_adapters?: NativeGpuAdapterInfo[] | null;
}

export interface ModelNotice {
  tone: 'info' | 'warning';
  text: string;
}

export interface StabilityNotice {
  id: string;
  level: 'warning' | 'strong-warning';
  title: string;
  message: string;
  noteId?: string;
  reason: 'preflight' | 'trim' | 'stall' | 'retry';
  shouldToast?: boolean;
}

function normalizeFreeMemoryForLoadedModel(options: {
  currentFreeMemoryMb?: number;
  lastDecisionFreeMemoryMb?: number;
  hasLoadedModel: boolean;
}): number | undefined {
  const { currentFreeMemoryMb, lastDecisionFreeMemoryMb, hasLoadedModel } = options;
  if (typeof currentFreeMemoryMb !== 'number') return lastDecisionFreeMemoryMb;
  if (!hasLoadedModel || typeof lastDecisionFreeMemoryMb !== 'number') return currentFreeMemoryMb;
  return Math.max(currentFreeMemoryMb, lastDecisionFreeMemoryMb);
}

interface EngineStatusInfo {
  running: boolean;
  backend?: string | null;
  n_gpu_layers?: string | null;
  device?: string | null;
  model_loaded: boolean;
  ctx_size?: number | null;
  threads?: number | null;
  parallel?: number | null;
  stability_mode?: string | null;
  free_memory_mb?: number | null;
  total_memory_mb?: number | null;
}

export function getModelTier(modelName: string): ModelTierInfo | null {
  for (const tier of MODEL_TIERS) {
    if (tier.filePattern.test(modelName)) {
      return tier;
    }
  }
  return null;
}

const REPO_MODEL_LIBRARY_AVAILABLE = true;
const REPO_MODEL_LIBRARY_MESSAGE = 'Model library service is unavailable. Check backend/model-management sidecar status.';
const ATTACHMENTS_PORT = (import.meta as any)?.env?.VITE_ATTACHMENTS_PORT || '43319';
const MODELS_API_BASE = `http://127.0.0.1:${ATTACHMENTS_PORT}/v1/models`;
const LOCAL_MODELS_DIR_FALLBACK = 'models';
const MODELS_DIR_CACHE_KEY = 'localscribe_models_dir_cache';
const LAST_SELECTED_MODEL_PATH_KEY = 'localscribe_last_selected_model_path';
const CUSTOM_MODEL_KEY = 'localscribe_custom_model_v1';
const LOAD_MARKER_KEY = 'localscribe_model_load_marker_v1';
const DOWNLOAD_STATES_STORAGE_KEY = 'localscribe_model_download_states_v1';
const DOWNLOAD_PREPARING_MESSAGES = [
  'Preparing download connection...',
  'Connecting to model host...',
  'Starting download...'
];
const AUTO_RUNTIME_DOWNGRADE_CONFIRMATION_COUNT = 3;
const AUTO_RUNTIME_DOWNGRADE_CONFIRMATION_WINDOW_MS = 90 * 1000;

async function modelApiFetch(path: string, init?: RequestInit): Promise<Response> {
  return sidecarFetch(`${MODELS_API_BASE}${path}`, init);
}

async function modelApiError(response: Response, fallback: string): Promise<Error> {
  const payload = await response.json().catch(() => null);
  return new Error(typeof payload?.detail === 'string' ? payload.detail : `${fallback} (${response.status})`);
}

class ModelSettingsStore {
  currentModel: ModelInfo | null = null;
  availableModels: ModelInfo[] = [];
  legacyModels: ModelInfo[] = [];
  /** Another local .gguf the clinician chose. Null means the recommended model is the choice. */
  customModel: ModelInfo | null = null;
  /** Other .gguf files found in the model folder (never includes the recommended model). */
  otherModels: ModelInfo[] = [];
  modelNotice: ModelNotice | null = null;
  modelSwitchBusy = false;
  /** Fresh memory-fit verdict per listed model (keyed by lower-cased path). */
  modelFits: Record<string, ModelFitResult> = {};
  modelUpgradeInventoryLoaded = false;
  modelUpgradeError: string | null = null;
  legacyModelCleanupBusy = false;
  replacementAvailableForCleanup = false;
  repoModels: RepoModel[] = [];
  gpuDevices: GpuDeviceInfo[] = [];
  isFetchingRepoModels: boolean = false;
  warmUpOnLaunch: boolean = false;
  isWarmingUp: boolean = false;
  isDownloading: boolean = false;
  downloadProgress: string | null = null;
  downloadStates: Record<string, RepoModelDownloadState> = {};
  private downloadPollTimers: Record<string, number> = {};
  private downloadUiStartedAt: Record<string, number> = {};
  private repoFetchInFlight: Promise<void> | null = null;
  private attachmentsModelsDir: string | null = null;
  private lastRepoFetchAt = 0;
  private lastHardwareRefreshAt = 0;
  private hardwareRefreshInFlight: Promise<GpuDeviceInfo[]> | null = null;
  readonly repoLibraryAvailable = REPO_MODEL_LIBRARY_AVAILABLE;
  readonly repoLibraryMessage = REPO_MODEL_LIBRARY_MESSAGE;
  lastStabilityDecision: StabilityDecision | null = null;
  projectedStabilityDecision: StabilityDecision | null = null;
  stableAutoRecommendation: StabilityDecision | null = null;
  pendingStabilityModeSetting: StabilityModeSetting | null = null;
  stabilityNotice: StabilityNotice | null = null;

  constructor() {
    makeAutoObservable(this);
    console.log("LocalScribe: ModelSettingsStore [Rev-FP-V3-DELETEFIX] initialized.");
    this.hydrateDownloadStates();
    this.customModel = this.readPersistedCustomModel();
    void this.reconcileHydratedDownloadStates();
  }
  private gpuLayersUserOverride = false;
  private scanInFlight: Promise<void> | null = null;
  private autoLoadInFlight: Promise<void> | null = null;
  private loadInFlight: Promise<void> | null = null;
  private loadingModelPath: string | null = null;
  private pendingModelLoadPath: string | null = null;
  private pendingModelLoadSource: string | null = null;
  private pendingStabilityDecisionOverride: StabilityDecision | null = null;
  private deferredModelLoadTimer: number | null = null;
  private startupAutoloadCompleted = false;
  private startupAutoRepairAttempted = false;
  private lastStabilityNoticeSignature: string | null = null;
  private lastStabilityNoticeAt = 0;
  private shownPreflightModes = new Set<StabilityDecision['effectiveMode']>();
  private pendingAutoRuntimeDowngrade: PendingAutoRuntimeDowngrade | null = null;
  initialModelDiscoveryCompleted = false;

  // Model layer counts - used for GPU offload calculations
  // Qwen 3.5 2B (Pro): 28 layers
  // Qwen 3.5 4B (Studio): 36 layers
  private static readonly MODEL_LAYER_COUNTS: Record<string, number> = {
    'qwen35-2b': 28,
    'qwen35-4b': 36,
  };

  // User-facing presets (instead of raw temperature/topP sliders)
  creativityPreset: 'low' | 'standard' | 'higher' = 'standard';
  outputLengthPreset: 'shorter' | 'standard' | 'longer' = 'standard';

  // Internal parameters (derived from presets)
  temperature: number = 0.20;
  topP: number = 0.90;
  repeatPenalty: number = 1.15;
  seed: number = 12345;
  maxTokens: number = 8192; // Standard = 8k tokens (prevent document cutoff)
  gpuLayers: number = -1; // GPU auto-detect/all layers for testing (0 = CPU only, -1 = auto)
  status: 'idle' | 'loading' | 'ready' | 'error' = 'idle';
  errorMessage: string | null = null;
  repoErrorMessage: string | null = null;

  // Preset mappings for creativity
  private static readonly CREATIVITY_PRESETS = {
    low: { temperature: 0.15, topP: 0.87 },      // Most literal
    standard: { temperature: 0.20, topP: 0.90 }, // Default
    higher: { temperature: 0.30, topP: 0.92 }    // Still safe for notes
  };

  // Preset mappings for output length
  private static readonly OUTPUT_LENGTH_PRESETS = {
    shorter: 4096,   // ~4k tokens
    standard: 8192,  // ~8k tokens (default)
    longer: 12288    // ~12k tokens
  };

  // Max temperature allowed at each output length (guardrail)
  private static readonly TEMP_CAPS_BY_LENGTH = {
    shorter: 0.30,
    standard: 0.30,
    longer: 0.25  // Clamp temperature on long generations to reduce drift
  };



  private hydrateDownloadStates() {
    try {
      const raw = localStorage.getItem(DOWNLOAD_STATES_STORAGE_KEY);
      if (!raw) return;
      const parsed = JSON.parse(raw) as Record<string, RepoModelDownloadState>;
      const next: Record<string, RepoModelDownloadState> = {};

      for (const [id, state] of Object.entries(parsed || {})) {
        if (!state || typeof state !== 'object') continue;
        const status = String(state.status || 'idle') as RepoModelDownloadState['status'];
        if (status === 'complete' || status === 'idle') continue;

        next[id] = {
          model_id: id,
          status: ['queued', 'downloading', 'verifying'].includes(status) ? 'paused' : status,
          progress: Math.max(0, Math.min(100, Number(state.progress || 0))),
          message: ['queued', 'downloading', 'verifying'].includes(status)
            ? 'Download paused when the app closed. Partial files will be reused on resume.'
            : (state.message || 'Download paused. Partial files will be reused on resume.'),
          error: state.error || null,
          updated_at: Date.now() / 1000,
        };
      }

      this.downloadStates = next;
    } catch {
      this.downloadStates = {};
    }
  }

  private persistDownloadStates() {
    try {
      const filtered = Object.fromEntries(
        Object.entries(this.downloadStates).filter(([, state]) => state && state.status !== 'idle' && state.status !== 'complete')
      );
      if (Object.keys(filtered).length === 0) {
        localStorage.removeItem(DOWNLOAD_STATES_STORAGE_KEY);
        return;
      }
      localStorage.setItem(DOWNLOAD_STATES_STORAGE_KEY, JSON.stringify(filtered));
    } catch {
      // no-op
    }
  }

  private clearCompletedInstalledDownloadStates() {
    const installedModelIds = new Set(
      this.repoModels
        .filter((model) => Boolean(model.is_downloaded && model.is_verified && model.path))
        .map((model) => model.id)
    );
    if (installedModelIds.size === 0) return;

    let changed = false;
    for (const id of Object.keys(this.downloadStates)) {
      if (!installedModelIds.has(id)) continue;
      const state = this.downloadStates[id];
      if (!state) continue;
      if (state.status === 'queued' || state.status === 'downloading' || state.status === 'verifying') continue;
      delete this.downloadStates[id];
      changed = true;
    }

    if (!changed) return;

    this.isDownloading = Object.values(this.downloadStates).some((s) =>
      s.status === 'queued' || s.status === 'downloading' || s.status === 'verifying'
    );
    this.downloadProgress = this.isDownloading
      ? Object.values(this.downloadStates).find((s) => s.status === 'queued' || s.status === 'downloading' || s.status === 'verifying')?.message || null
      : null;
    this.persistDownloadStates();
  }

  private async fetchDownloadStatus(id: string): Promise<RepoModelDownloadState | null> {
    if (!this.repoLibraryAvailable) return null;
    const response = await modelApiFetch(`/download/${id}`);
    if (!response.ok) {
      throw new Error(`Status request failed (${response.status})`);
    }
    return await response.json() as RepoModelDownloadState;
  }

  private async reconcileHydratedDownloadStates(): Promise<void> {
    const ids = Object.keys(this.downloadStates);
    if (ids.length === 0 || !this.repoLibraryAvailable) return;

    await Promise.all(ids.map(async (id) => {
      const localState = this.downloadStates[id];
      if (!localState) return;

      try {
        const remoteState = await this.fetchDownloadStatus(id);
        if (!remoteState) return;

        const normalizedRemote = this.normalizeDownloadState(id, remoteState);
        const remoteIsActive = ['queued', 'downloading', 'verifying'].includes(normalizedRemote.status);

        runInAction(() => {
          if (normalizedRemote.status === 'idle' && (localState.status === 'paused' || localState.status === 'cancelled')) {
            this.downloadStates[id] = localState;
          } else {
            this.downloadStates[id] = normalizedRemote;
          }
          this.isDownloading = Object.values(this.downloadStates).some((s) =>
            s.status === 'queued' || s.status === 'downloading' || s.status === 'verifying'
          );
          this.downloadProgress = this.isDownloading
            ? Object.values(this.downloadStates).find((s) => s.status === 'queued' || s.status === 'downloading' || s.status === 'verifying')?.message || null
            : null;
          this.persistDownloadStates();
        });

        if (normalizedRemote.status === 'complete') {
          this.stopDownloadPolling(id);
          await this.syncAfterRepoModelStateChange(id);
          return;
        }

        if (remoteIsActive) {
          this.startDownloadPolling(id);
        }
      } catch (error) {
        console.warn('[ModelSettingsStore] Failed to reconcile hydrated download state', { id, error });
      }
    }));
  }

  async refreshHardwareSnapshot(force = false): Promise<GpuDeviceInfo[]> {
    const stale = (Date.now() - this.lastHardwareRefreshAt) > 15_000;
    if (!force && this.gpuDevices.length > 0 && !stale) {
      return this.gpuDevices;
    }
    if (this.hardwareRefreshInFlight) {
      return this.hardwareRefreshInFlight;
    }

    this.hardwareRefreshInFlight = (async () => {
      try {
        const devices = await invoke<GpuDeviceInfo[] | null>('list_gpu_devices');
        const normalized = Array.isArray(devices) ? devices : [];
        runInAction(() => {
          this.gpuDevices = normalized;
          this.lastHardwareRefreshAt = Date.now();
        });
        return normalized;
      } catch (error) {
        console.warn('[ModelSettingsStore] Failed to refresh hardware snapshot:', error);
        return this.gpuDevices;
      } finally {
        this.hardwareRefreshInFlight = null;
      }
    })();

    return this.hardwareRefreshInFlight;
  }

  private async buildStabilityDecision(opts?: {
    forceHardwareRefresh?: boolean;
    requestedModeOverride?: StabilityModeSetting;
    thinkingEnabled?: boolean;
  }): Promise<StabilityDecision> {
    const gpuDevices = await this.refreshHardwareSnapshot(Boolean(opts?.forceHardwareRefresh));
    let systemInfo: NativeSystemHardwareInfo | null = null;
    try {
      systemInfo = await invoke<NativeSystemHardwareInfo>('get_system_hardware_info');
    } catch (error) {
      console.warn('[ModelSettingsStore] Failed to read system hardware info:', error);
    }
    const legacySettings = settingsStore.getLegacySettings();
    const logicalCores = Number(systemInfo?.logical_cpu_count || 0) || undefined;
    const loadAvgOne = typeof systemInfo?.load_avg_one === 'number' ? systemInfo.load_avg_one : undefined;
    const cpuLoadRatio = logicalCores && loadAvgOne ? loadAvgOne / logicalCores : undefined;
    const normalizedFreeMemoryMb = normalizeFreeMemoryForLoadedModel({
      currentFreeMemoryMb: typeof systemInfo?.free_memory_mb === 'number' ? systemInfo.free_memory_mb : undefined,
      lastDecisionFreeMemoryMb: this.lastStabilityDecision?.currentFreeMemoryMb,
      hasLoadedModel: Boolean(this.currentModel?.path && this.status === 'ready'),
    });
    const snapshot = buildHardwareSnapshot({
      processingEngine: legacySettings.processingEngine,
      selectedGpuDevice: legacySettings.selectedGpuDevice,
      gpuDevices: gpuDevices as StabilityGpuDevice[],
      logicalCores,
      cpuLoadRatio,
      freeMemoryMb: normalizedFreeMemoryMb,
      totalMemoryMb: typeof systemInfo?.total_memory_mb === 'number' ? systemInfo.total_memory_mb : undefined,
    });
    const historyKey = buildStabilityDeviceHistoryKey(snapshot);
    const history = settingsStore.getStabilityDeviceHistory(historyKey) || defaultStabilityDeviceHistory();
    const baseOutputTokens = this.requestedOutputTokens;
    const requestedOutputTokens = baseOutputTokens * (opts?.thinkingEnabled ? 2 : 1);
    return chooseStabilityMode({
      requestedMode: opts?.requestedModeOverride ?? settingsStore.getStabilityMode(),
      hardware: snapshot,
      history,
      requestedOutputTokens,
      thinkingEnabled: opts?.thinkingEnabled,
      modelLayerCount: this.getCurrentModelLayerCount(),
      preferLargeContextOnLightMac: settingsStore.getLegacySettings().allowLargeContextOnLightMac === true,
    });
  }

  async getEffectiveStabilityDecision(opts?: {
    noteId?: string;
    forceHardwareRefresh?: boolean;
  }): Promise<StabilityDecision> {
    const decision = await this.buildStabilityDecision({
      forceHardwareRefresh: opts?.forceHardwareRefresh,
    });

    runInAction(() => {
      this.lastStabilityDecision = decision;
      this.projectedStabilityDecision = null;
      if (settingsStore.getStabilityMode() !== 'auto') {
        this.stableAutoRecommendation = null;
      }
    });

    return decision;
  }

  // Per-run thinking allowances must not replace the limits displayed for the
  // loaded runtime or change the Auto runtime-downgrade history.
  async getGenerationStabilityDecision(opts: {
    thinkingEnabled: boolean;
  }): Promise<StabilityDecision> {
    return this.buildStabilityDecision({ forceHardwareRefresh: true, ...opts });
  }

  async getProjectedStabilityDecision(opts?: {
    forceHardwareRefresh?: boolean;
  }): Promise<StabilityDecision> {
    const requestedMode = settingsStore.getStabilityMode();
    const decision = await this.buildStabilityDecision({
      forceHardwareRefresh: opts?.forceHardwareRefresh,
      requestedModeOverride: requestedMode,
    });

    runInAction(() => {
      this.projectedStabilityDecision = decision;
      this.pendingStabilityModeSetting = requestedMode;
    });

    return decision;
  }

  async refreshStableAutoRecommendation(opts?: { forceHardwareRefresh?: boolean }): Promise<StabilityDecision> {
    const decision = await this.buildStabilityDecision({
      forceHardwareRefresh: opts?.forceHardwareRefresh,
      requestedModeOverride: 'auto',
    });

    runInAction(() => {
      this.stableAutoRecommendation = decision;
      if (settingsStore.getStabilityMode() === 'auto') {
        this.pendingStabilityModeSetting = null;
      }
    });

    return decision;
  }

  private formatModeLabel(mode: StabilityDecision['effectiveMode']): string {
    if (mode === 'safest') return 'Safest';
    if (mode === 'safer') return 'Safer';
    return 'Normal';
  }

  private resetPendingAutoRuntimeDowngrade() {
    this.pendingAutoRuntimeDowngrade = null;
  }

  private buildHeldAutoRuntimeDecision(
    currentMode: StabilityDecision['effectiveMode'],
    hardware: ReturnType<typeof buildHardwareSnapshot>,
    history: StabilityDeviceHistory,
    modelLayerCount: number,
  ): StabilityDecision {
    const heldDecision = chooseStabilityMode({
      requestedMode: currentMode,
      hardware,
      history,
      requestedOutputTokens: this.requestedOutputTokens,
      modelLayerCount,
      preferLargeContextOnLightMac: settingsStore.getLegacySettings().allowLargeContextOnLightMac === true,
    });
    const holdReason = `Auto is keeping ${this.formatModeLabel(currentMode)} loaded until ${AUTO_RUNTIME_DOWNGRADE_CONFIRMATION_COUNT} consecutive lower-headroom checks confirm a downgrade.`;
    return {
      ...heldDecision,
      reasons: [holdReason, ...heldDecision.reasons],
      summary: `${heldDecision.summary} ${holdReason}`.trim(),
    };
  }

  private maybeHoldAutoRuntimeDowngrade(
    decision: StabilityDecision,
    hardware: ReturnType<typeof buildHardwareSnapshot>,
    history: StabilityDeviceHistory,
    modelLayerCount: number,
  ): StabilityDecision {
    if (settingsStore.getStabilityMode() !== 'auto') {
      this.resetPendingAutoRuntimeDowngrade();
      return decision;
    }

    if (!this.currentModel?.path || this.status !== 'ready' || !this.lastStabilityDecision) {
      this.resetPendingAutoRuntimeDowngrade();
      return decision;
    }

    const currentMode = this.lastStabilityDecision.effectiveMode;
    if (!isMoreConservativeMode(decision.effectiveMode, currentMode)) {
      this.resetPendingAutoRuntimeDowngrade();
      return decision;
    }

    if (decision.effectiveMode === 'safest') {
      this.resetPendingAutoRuntimeDowngrade();
      return decision;
    }

    const now = Date.now();
    const pending = this.pendingAutoRuntimeDowngrade;
    const canAccumulate = Boolean(
      pending &&
      pending.currentMode === currentMode &&
      pending.recommendedMode === decision.effectiveMode &&
      now - pending.lastObservedAt <= AUTO_RUNTIME_DOWNGRADE_CONFIRMATION_WINDOW_MS
    );
    const observedCount = canAccumulate ? pending!.observedCount + 1 : 1;

    this.pendingAutoRuntimeDowngrade = {
      currentMode,
      recommendedMode: decision.effectiveMode,
      observedCount,
      lastObservedAt: now,
    };

    if (!shouldHoldAutoRuntimeDowngrade({
      currentMode,
      recommendedMode: decision.effectiveMode,
      observedCount,
      requiredCount: AUTO_RUNTIME_DOWNGRADE_CONFIRMATION_COUNT,
    })) {
      this.resetPendingAutoRuntimeDowngrade();
      return decision;
    }

    return this.buildHeldAutoRuntimeDecision(currentMode, hardware, history, modelLayerCount);
  }

  setPendingStabilityModeSetting(mode: StabilityModeSetting | null) {
    this.pendingStabilityModeSetting = mode;
  }

  async recordStableRun(): Promise<void> {
    const snapshot = buildHardwareSnapshot({
      processingEngine: settingsStore.getLegacySettings().processingEngine,
      selectedGpuDevice: settingsStore.getLegacySettings().selectedGpuDevice,
      gpuDevices: this.gpuDevices as StabilityGpuDevice[],
    });
    const key = buildStabilityDeviceHistoryKey(snapshot);
    const next = recordStableStabilityHistory(settingsStore.getStabilityDeviceHistory(key));
    await settingsStore.updateStabilityDeviceHistory(key, next);
  }

  async recordBadRun(reason: string, severity: 'warning' | 'severe'): Promise<void> {
    const snapshot = buildHardwareSnapshot({
      processingEngine: settingsStore.getLegacySettings().processingEngine,
      selectedGpuDevice: settingsStore.getLegacySettings().selectedGpuDevice,
      gpuDevices: this.gpuDevices as StabilityGpuDevice[],
    });
    const key = buildStabilityDeviceHistoryKey(snapshot);
    const next = recordBadStabilityHistory(reason, severity, settingsStore.getStabilityDeviceHistory(key));
    await settingsStore.updateStabilityDeviceHistory(key, next);
  }

  showStabilityNotice(
    reason: StabilityNotice['reason'],
    decision: StabilityDecision,
    noteId?: string,
    message?: string,
  ) {
    if (decision.warningLevel === 'none') return;
    const modeLabel = decision.effectiveMode === 'safest'
      ? 'Safest'
      : decision.effectiveMode === 'safer'
        ? 'Safer'
        : 'Normal';
    const title = reason === 'trim'
      ? 'Source trimmed for stability'
      : reason === 'stall'
        ? 'Generation stopped to protect stability'
        : `${modeLabel} mode active`;
    const resolvedMessage = message || buildStabilityWarningMessage(decision);
    const signature = [
      reason,
      decision.effectiveMode,
      decision.warningLevel,
      noteId || '',
      title,
      resolvedMessage,
    ].join('::');
    const now = Date.now();
    let shouldToast = reason !== 'preflight' || !this.shownPreflightModes.has(decision.effectiveMode);

    if (
      shouldToast &&
      this.lastStabilityNoticeSignature === signature &&
      now - this.lastStabilityNoticeAt < 8000
    ) {
      shouldToast = false;
    }

    if (reason === 'preflight' && shouldToast) {
      this.shownPreflightModes.add(decision.effectiveMode);
    }

    if (shouldToast) {
      this.lastStabilityNoticeSignature = signature;
      this.lastStabilityNoticeAt = now;
    }

    this.stabilityNotice = {
      id: shouldToast
        ? `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
        : (this.stabilityNotice?.id || `stability-${decision.effectiveMode}`),
      level: decision.warningLevel === 'strong-warning' ? 'strong-warning' : 'warning',
      title,
      message: resolvedMessage,
      noteId,
      reason,
      shouldToast,
    };
  }

  clearStabilityNotice() {
    this.stabilityNotice = null;
  }

  get requestedOutputTokens(): number {
    return this.maxTokens;
  }

  get effectiveOutputTokens(): number {
    if (!this.lastStabilityDecision) return this.requestedOutputTokens;
    return this.lastStabilityDecision.effectiveOutputTokens;
  }

  get effectiveRuntimeLimits() {
    if (!this.lastStabilityDecision) {
      const fallbackMode =
        settingsStore.getStabilityMode() === 'auto'
          ? 'normal'
          : settingsStore.getStabilityMode();
      return {
        mode: fallbackMode,
        deviceClass: 'generic' as const,
        contextCapTokens: 32768,
        outputCapTokens: this.requestedOutputTokens,
        threadCap: 4,
        gpuLayerCap: this.gpuLayers > 0 ? this.gpuLayers : this.getCurrentModelLayerCount(),
        sourceBudgetTokens: 20000,
        warningLevel: 'none' as const,
        reasons: [] as string[],
        currentTotalMemoryMb: undefined as number | undefined,
      };
    }

    return {
      mode: this.lastStabilityDecision.effectiveMode,
      deviceClass: this.lastStabilityDecision.deviceClass,
      contextCapTokens: this.lastStabilityDecision.contextCapTokens,
      outputCapTokens: this.lastStabilityDecision.effectiveOutputTokens,
      threadCap: this.lastStabilityDecision.threadCap,
      gpuLayerCap: this.lastStabilityDecision.gpuLayerCap,
      sourceBudgetTokens: this.lastStabilityDecision.sourceBudgetTokens,
      warningLevel: this.lastStabilityDecision.warningLevel,
      reasons: this.lastStabilityDecision.reasons,
      currentTotalMemoryMb: this.lastStabilityDecision.currentTotalMemoryMb,
    };
  }

  get hasPendingRuntimeReload(): boolean {
    return Boolean(
      this.pendingModelLoadPath ||
      this.deferredModelLoadTimer !== null ||
      this.loadInFlight ||
      this.status === 'loading'
    );
  }

  async flushPendingRuntimeReloadIfNeeded(): Promise<boolean> {
    const pendingPath = this.pendingModelLoadPath;
    if (!pendingPath) return false;

    const pendingSource = this.pendingModelLoadSource || 'deferred_model_switch';
    const pendingOverride = this.pendingStabilityDecisionOverride;
    this.pendingModelLoadPath = null;
    this.pendingModelLoadSource = null;
    this.pendingStabilityDecisionOverride = null;
    if (this.deferredModelLoadTimer !== null) {
      clearTimeout(this.deferredModelLoadTimer);
      this.deferredModelLoadTimer = null;
    }

    await this.loadModel(pendingPath, {
      source: `${pendingSource}_after_generation`,
      stabilityDecisionOverride: pendingOverride || undefined,
    });
    return true;
  }

  private queueModelLoadAfterGeneration(path: string, source: string, stabilityDecisionOverride?: StabilityDecision | null) {
    this.pendingModelLoadPath = path;
    this.pendingModelLoadSource = source;
    this.pendingStabilityDecisionOverride = stabilityDecisionOverride || null;

    if (this.deferredModelLoadTimer !== null) return;

    const poll = async () => {
      this.deferredModelLoadTimer = null;
      const { generationQueueStore } = await import('./generationQueueStore');
      if (generationQueueStore.activeJob) {
        this.deferredModelLoadTimer = window.setTimeout(() => { void poll(); }, 750);
        return;
      }

      const pendingPath = this.pendingModelLoadPath;
      const pendingSource = this.pendingModelLoadSource || 'deferred_model_switch';
      const pendingOverride = this.pendingStabilityDecisionOverride;
      this.pendingModelLoadPath = null;
      this.pendingModelLoadSource = null;
      this.pendingStabilityDecisionOverride = null;
      if (!pendingPath) return;

      try {
        await this.loadModel(pendingPath, {
          source: `${pendingSource}_after_generation`,
          stabilityDecisionOverride: pendingOverride || undefined,
        });
      } catch (err) {
        console.error('[ModelSettingsStore] Deferred model load failed:', err);
      }
    };

    this.deferredModelLoadTimer = window.setTimeout(() => { void poll(); }, 250);
  }

  get hasGpuLayersOverride(): boolean {
    return this.gpuLayersUserOverride;
  }

  getLocallyInstalledInferenceModels(): Array<{ name: string; path: string }> {
    const merged = new Map<string, { name: string; path: string }>();

    for (const model of this.availableModels) {
      const key = `${model.name} ${model.path}`;
      if (!isQwen35ProModel(key) && !isQwen35StudioModel(key)) continue;
      if (!model.path) continue;
      merged.set(model.path, { name: model.name, path: model.path });
    }

    for (const model of this.repoModels) {
      const key = `${model.name || ''} ${model.path || ''}`;
      if (model.type !== 'llm') continue;
      if (!model.is_downloaded || !model.path) continue;
      if (!isQwen35ProModel(key) && !isQwen35StudioModel(key)) continue;
      if (!merged.has(model.path)) {
        merged.set(model.path, { name: model.name, path: model.path });
      }
    }

    if (this.currentModel?.path) {
      const key = `${this.currentModel.name || ''} ${this.currentModel.path}`;
      if (isQwen35ProModel(key) || isQwen35StudioModel(key)) {
        merged.set(this.currentModel.path, {
          name: this.currentModel.name,
          path: this.currentModel.path,
        });
      }
    }

    return Array.from(merged.values());
  }

  hasAnyLocalInferenceModel(): boolean {
    return this.getLoadableModels().length > 0;
  }

  needsModelDownloadPrompt(): boolean {
    return shouldPromptForModelDownload({
      hasLocalModel: this.hasAnyLocalInferenceModel(),
      legacyModelCount: this.legacyModels.length,
      replacementInstalled: this.isRepoModelInstalledLocally('qwen35-4b'),
    });
  }

  get legacyModelCleanupReady(): boolean {
    return this.replacementAvailableForCleanup && this.status === 'ready'
      && Boolean(this.currentModel && isUserManagedInferenceModel(this.currentModel));
  }

  async fetchModelUpgradeInventory(): Promise<void> {
    try {
      const response = await modelApiFetch('/upgrade');
      if (!response.ok) throw await modelApiError(response, 'Could not check older model files');
      const inventory = await response.json() as { legacy_models: ModelInfo[]; replacement_available: boolean };
      runInAction(() => {
        this.legacyModels = inventory.legacy_models.filter((model) => !this.isCleanupProtected(model.path));
        this.replacementAvailableForCleanup = inventory.replacement_available;
        this.modelUpgradeInventoryLoaded = true;
        this.modelUpgradeError = null;
      });
    } catch (error) {
      runInAction(() => {
        this.modelUpgradeError = error instanceof Error ? error.message : String(error);
      });
    }
  }

  async removeLegacyModels(paths: string[]): Promise<{ removed_paths: string[]; failed: Array<{ path: string; error: string }>; freed_mb: number }> {
    const { generationQueueStore } = await import('./generationQueueStore');
    if (this.legacyModelCleanupBusy) throw new Error('Older model cleanup is already running.');
    if (generationQueueStore.activeJob) throw new Error('Wait for the current generation to finish before removing older models.');
    if (!this.legacyModelCleanupReady) throw new Error('Download and load the new model before removing older models.');
    if (!paths.length || paths.some((path) => !this.legacyModels.some((model) => model.path === path))) {
      throw new Error('Refresh the model list before removing older models.');
    }
    if (paths.some((path) => this.isCleanupProtected(path))) {
      throw new Error('LocalScribe will not remove a model you chose or a file outside its own model folder.');
    }
    this.legacyModelCleanupBusy = true;
    try {
      const response = await modelApiFetch('/upgrade/cleanup', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ paths }),
      });
      if (!response.ok) throw await modelApiError(response, 'Older models could not be removed');
      return await response.json();
    } finally {
      await this.fetchModelUpgradeInventory();
      runInAction(() => { this.legacyModelCleanupBusy = false; });
    }
  }

  private isKnownInferenceRepoModel(model: Pick<RepoModel, 'id' | 'name' | 'type' | 'path'>): boolean {
    if (model.type !== 'llm') return false;
    if (model.id === 'qwen35-2b' || model.id === 'qwen35-4b') return true;
    const key = `${model.name || ''} ${model.path || ''}`;
    return isQwen35ProModel(key) || isQwen35StudioModel(key);
  }

  hasInferenceModelSetupEvidence(): boolean {
    return this.hasAnyLocalInferenceModel();
  }

  hasActiveInferenceModelDownload(): boolean {
    return Object.entries(this.downloadStates).some(([id, state]) =>
      (id === 'qwen35-2b' || id === 'qwen35-4b')
      && ['queued', 'downloading', 'verifying'].includes(state.status)
    );
  }

  hasCompletedInitialModelDiscovery(): boolean {
    return this.initialModelDiscoveryCompleted;
  }

  isRepoModelInstalledLocally(modelOrId: string | RepoModel): boolean {
    const repoModel = typeof modelOrId === 'string'
      ? this.repoModels.find((m) => m.id === modelOrId)
      : modelOrId;

    if (!repoModel) return false;

    const repoClaimsInstalled = Boolean(repoModel.is_downloaded && repoModel.is_verified && repoModel.path);
    if (repoModel.type !== 'llm') {
      return repoClaimsInstalled;
    }

    if (repoClaimsInstalled) return true;

    if (repoModel.id === 'qwen35-4b') {
      return this.getLoadableModels().some((m) => /iq3_xxs/i.test(m.path));
    }
    const key = `${repoModel.name || ''} ${repoModel.path || ''}`;
    if (repoModel.path && (isQwen35ProModel(key) || isQwen35StudioModel(key))) {
      return this.getLocallyInstalledInferenceModels().some((m) => m.path === repoModel.path);
    }

    if (repoModel.id === 'qwen35-2b') {
      return this.getLocallyInstalledInferenceModels().some((m) => isQwen35ProModel(`${m.name} ${m.path}`));
    }
    if (repoModel.id === 'qwen35-4b') {
      return this.getLocallyInstalledInferenceModels().some((m) => isQwen35StudioModel(`${m.name} ${m.path}`));
    }

    return false;
  }

  private isQwenProModel(modelNameOrPath: string): boolean {
    return isQwen35ProModel(modelNameOrPath);
  }

  private estimateModelLayerCount(modelNameOrPath: string): number {
    const lowerName = modelNameOrPath.toLowerCase();
    if (this.isQwenProModel(lowerName)) return ModelSettingsStore.MODEL_LAYER_COUNTS['qwen35-2b'];
    if (isQwen35StudioModel(lowerName)) return ModelSettingsStore.MODEL_LAYER_COUNTS['qwen35-4b'];
    // Default fallback for unknown models
    return 32;
  }

  /**
   * Get the actual layer count for the currently loaded model.
   * Used by troubleshooting actions for accurate GPU layer calculations.
   */
  getCurrentModelLayerCount(): number {
    if (!this.currentModel?.name) return 32;
    return this.estimateModelLayerCount(this.currentModel.name + ' ' + (this.currentModel.path || ''));
  }

  private getDepthTargetLayers(
    modelLoadingDepth: 'conservative' | 'balanced' | 'aggressive',
    estimatedLayerCount: number
  ): number {
    // Conservative: Use minimal GPU layers (for low VRAM or stability)
    if (modelLoadingDepth === 'conservative') return Math.max(8, Math.floor(estimatedLayerCount * 0.3));
    // Aggressive/Balanced: Use ALL layers for maximum performance
    // With the smaller Qwen models, full offload is safe on most discrete GPUs
    return estimatedLayerCount;
  }

  private getMissingTelemetryTargetLayers(
    modelLoadingDepth: 'conservative' | 'balanced' | 'aggressive',
    estimatedLayerCount: number
  ): number {
    if (modelLoadingDepth === 'conservative') {
      return Math.max(8, Math.floor(estimatedLayerCount * 0.3));
    }
    if (modelLoadingDepth === 'balanced') {
      return Math.max(12, Math.floor(estimatedLayerCount * 0.65));
    }
    return Math.max(16, Math.floor(estimatedLayerCount * 0.85));
  }

  private dirname(path: string): string {
    const idx = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'));
    return idx > 0 ? path.slice(0, idx) : path;
  }

  private basename(path: string): string {
    const idx = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'));
    return idx >= 0 ? path.slice(idx + 1) : path;
  }

  private normalizeModelInfo(model: Partial<ModelInfo> & { path: string }): ModelInfo {
    const sizeMb = Number(model.size_mb);
    return {
      name: (model.name || this.basename(model.path)).trim(),
      path: model.path,
      size_mb: Number.isFinite(sizeMb) && sizeMb >= 0 ? sizeMb : 0,
    };
  }

  private mergeModelLists(...lists: Array<Array<Partial<ModelInfo> & { path: string }>>): ModelInfo[] {
    const merged = new Map<string, ModelInfo>();

    for (const list of lists) {
      for (const candidate of list) {
        const path = String(candidate?.path || '').trim();
        if (!path) continue;

        const normalized = this.normalizeModelInfo({ ...candidate, path });
        // The model that is loaded right now must survive a rescan even if the user chose it themselves.
        const isActiveUserChoice = samePath(normalized.path, this.currentModel?.path) && isGgufFile(normalized.path);
        if (!isActiveUserChoice && isLegacyQwen3Identifier(`${normalized.name} ${normalized.path}`)) continue;
        if (!isActiveUserChoice && !isUserManagedInferenceModel(normalized)) continue;

        const existing = merged.get(normalized.path);
        if (!existing) {
          merged.set(normalized.path, normalized);
          continue;
        }

        merged.set(normalized.path, {
          name: existing.name || normalized.name,
          path: normalized.path,
          size_mb: existing.size_mb || normalized.size_mb,
        });
      }
    }

    return Array.from(merged.values());
  }

  private getRepoBackedInferenceModels(): ModelInfo[] {
    return this.repoModels
      .filter((model) => model.type === 'llm' && model.is_downloaded && Boolean(model.path))
      .map((model) => this.normalizeModelInfo({
        name: model.name,
        path: model.path as string,
        size_mb: model.size_mb,
      }))
      .filter((model) => isUserManagedInferenceModel(model));
  }

  private getLoadableModels(): ModelInfo[] {
    const current = this.currentModel?.path ? [this.currentModel] : [];
    return this.mergeModelLists(this.availableModels, this.getRepoBackedInferenceModels(), current)
      .filter((m) => /qwen.*3\.5.*4b.*iq3_xxs/i.test(m.path));
  }

  private async fetchAttachmentsModelsRoot(options?: { silent?: boolean }): Promise<string | null> {
    if (this.attachmentsModelsDir && !isRuntimeInternalModelPath(this.attachmentsModelsDir)) {
      return this.attachmentsModelsDir;
    }

    try {
      const sidecarReady = await waitForAttachmentsSidecarReady({
        timeoutMs: 2500,
        intervalMs: 250,
        path: '/healthz',
      });
      if (!sidecarReady) {
        return this.attachmentsModelsDir;
      }

      const response = await modelApiFetch('/root');
      if (!response.ok) {
        throw new Error(`Model root request failed (${response.status})`);
      }
      const payload = await response.json() as { models_dir?: string | null };
      const modelsDir = String(payload?.models_dir || '').trim();
      if (!modelsDir || isRuntimeInternalModelPath(modelsDir)) {
        return null;
      }

      this.attachmentsModelsDir = modelsDir;
      this.cacheModelsDir(modelsDir);
      return modelsDir;
    } catch (error) {
      if (!options?.silent) {
        console.warn('[ModelSettingsStore] Failed to resolve attachments models root', error);
      }
      return this.attachmentsModelsDir;
    }
  }

  private cacheModelsDir(path: string) {
    if (!path || path === 'models') return;
    if (isRuntimeInternalModelPath(path)) return;
    try {
      localStorage.setItem(MODELS_DIR_CACHE_KEY, path);
    } catch {
      // no-op
    }
  }

  private cacheLastSelectedModelPath(path: string) {
    if (!path || path === 'models') return;
    if (isRuntimeInternalModelPath(path)) return;
    try {
      localStorage.setItem(LAST_SELECTED_MODEL_PATH_KEY, path);
    } catch {
      // no-op
    }
  }

  private getLastSelectedModelPath(): string | null {
    try {
      const path = localStorage.getItem(LAST_SELECTED_MODEL_PATH_KEY);
      if (!path) return null;
      if (isRuntimeInternalModelPath(path)) {
        localStorage.removeItem(LAST_SELECTED_MODEL_PATH_KEY);
        return null;
      }
      return path;
    } catch {
      return null;
    }
  }

  private async resolveModelsDir(): Promise<string> {
    const attachmentsModelsDir = await this.fetchAttachmentsModelsRoot({ silent: true });
    if (attachmentsModelsDir) {
      return attachmentsModelsDir;
    }

    const knownPath = this.getLoadableModels()[0]?.path;

    if (knownPath) {
      const dir = this.dirname(knownPath);
      if (!isRuntimeInternalModelPath(dir)) {
        this.cacheModelsDir(dir);
        return dir;
      }
    }

    const cached = (() => {
      try {
        return localStorage.getItem(MODELS_DIR_CACHE_KEY);
      } catch {
        return null;
      }
    })();
    if (cached && !isRuntimeInternalModelPath(cached)) return cached;

    return LOCAL_MODELS_DIR_FALLBACK;
  }



  async fetchRepoModels(options?: { force?: boolean; silent?: boolean }) {
    if (this.repoFetchInFlight) return this.repoFetchInFlight;
    const now = Date.now();
    const recentlyFetched = now - this.lastRepoFetchAt < 10_000;
    if (!options?.force && recentlyFetched && (this.repoModels.length > 0 || this.repoErrorMessage === null)) {
      return Promise.resolve();
    }

    const request = (async () => {
      this.lastRepoFetchAt = now;
      runInAction(() => {
        this.isFetchingRepoModels = true;
      });
      try {
        const sidecarReady = await waitForAttachmentsSidecarReady({
          timeoutMs: options?.force ? 5000 : 2500,
          intervalMs: 250,
          path: '/healthz',
        });
        if (!sidecarReady) {
          throw new Error('The model library is still getting ready. Please wait a few seconds and try again.');
        }
        const response = await modelApiFetch(`/`);
        if (!response.ok) {
          throw new Error(`Model library request failed (${response.status})`);
        }
        const models = await response.json() as RepoModel[];
        runInAction(() => {
          this.repoModels = models;
          this.repoErrorMessage = null;
          this.clearCompletedInstalledDownloadStates();
        });
        await this.fetchModelUpgradeInventory();
      } catch (error: any) {
        runInAction(() => {
          this.repoModels = [];
          this.repoErrorMessage = error?.message || String(error);
          if (!this.modelUpgradeInventoryLoaded) this.modelUpgradeError = this.repoErrorMessage;
        });
        if (!options?.silent) {
          console.warn('[ModelSettingsStore] Failed to fetch repo models', error);
        }
      } finally {
        runInAction(() => {
          this.isFetchingRepoModels = false;
        });
      }
    })();
    this.repoFetchInFlight = request;

    try {
      await request;
    } finally {
      this.repoFetchInFlight = null;
    }

    return request;
  }

  async downloadRepoModel(id: string): Promise<InternetAccessDecision> {
    if (!this.repoLibraryAvailable) {
      return {
        allowed: false,
        title: 'Downloads unavailable',
        message: this.repoLibraryMessage
      };
    }
    const access = evaluateInternetAccess({ actionLabel: 'download this model' });
    if (!access.allowed) {
      return access;
    }

    try {
      // The startup reminder can be accepted before the attachments service has
      // finished starting. Keep the one-click action alive until it is ready.
      const sidecarReady = await waitForAttachmentsSidecarReady({ timeoutMs: 10_000, intervalMs: 250, path: '/healthz' });
      if (!sidecarReady) throw new Error('The model library is still starting. Please try the download again in a few seconds.');
      const existingState = this.downloadStates[id];
      if (existingState && ['paused', 'cancelled', 'error'].includes(existingState.status)) {
        const remoteState = await this.fetchDownloadStatus(id).catch(() => null);
        if (remoteState) {
          const normalizedRemote = this.normalizeDownloadState(id, remoteState);
          if (normalizedRemote.status === 'complete') {
            runInAction(() => {
              this.downloadStates[id] = normalizedRemote;
              this.isDownloading = false;
              this.downloadProgress = null;
              this.persistDownloadStates();
            });
            await this.syncAfterRepoModelStateChange(id);
            return { allowed: true };
          }

          if (['queued', 'downloading', 'verifying'].includes(normalizedRemote.status)) {
            runInAction(() => {
              this.downloadStates[id] = normalizedRemote;
              this.isDownloading = true;
              this.downloadProgress = normalizedRemote.message;
              this.persistDownloadStates();
            });
            this.startDownloadPolling(id);
            return { allowed: true };
          }
        }
      }

      const startResponse = await modelApiFetch(`/download`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ model_id: id })
      });
      if (!startResponse.ok) {
        throw await modelApiError(startResponse, 'Failed to start download');
      }
      const startPayload = await startResponse.json().catch(() => null) as { status?: string; message?: string } | null;
      if (startPayload?.status === 'already_exists' || startPayload?.status === 'complete') {
        runInAction(() => {
          this.isDownloading = false;
          this.downloadProgress = null;
          this.downloadStates[id] = {
            model_id: id,
            status: 'complete',
            progress: 100,
            message: startPayload.message || 'Model already available.',
            updated_at: Date.now() / 1000
          };
          this.persistDownloadStates();
        });
        await this.syncAfterRepoModelStateChange(id);
        return { allowed: true };
      }

      runInAction(() => {
        this.isDownloading = true;
        this.downloadProgress = `Starting download for ${id}...`;
        this.downloadUiStartedAt[id] = Date.now();
        this.downloadStates[id] = {
          model_id: id,
          status: 'downloading', // Skip 'queued' to make button say 'Pause' immediately
          progress: 1,
          message: 'Starting download...',
          updated_at: Date.now() / 1000
        };
        this.persistDownloadStates();
      });

      this.startDownloadPolling(id);
      return { allowed: true };

    } catch (e: any) {
      console.error("Download failed:", e);
      runInAction(() => {
        this.errorMessage = e.message;
        this.isDownloading = false;
        this.downloadProgress = null;
        this.downloadStates[id] = {
          model_id: id,
          status: 'error',
          progress: 0,
          message: 'Download failed.',
          error: e.message,
          updated_at: Date.now() / 1000
        };
        this.persistDownloadStates();
      });
      return {
        allowed: false,
        title: 'Download failed',
        message: e.message
      };
    }
  }

  async deleteRepoModel(id: string) {
    if (id === 'qwen35-4b' && this.legacyModelCleanupBusy) {
      throw new Error('Wait for older model cleanup to finish before removing the new model.');
    }
    if (!this.repoLibraryAvailable) {
      console.warn(`[ModelSettingsStore] Ignoring deleteRepoModel(${id}) because ${this.repoLibraryMessage}`);
      return;
    }
    try {
      const repoModel = this.repoModels.find((m) => m.id === id);
      const deletingActiveInferenceModel =
        repoModel?.type === 'llm' &&
        Boolean(repoModel?.path) &&
        Boolean(this.currentModel?.path) &&
        repoModel.path === this.currentModel?.path;

      if (deletingActiveInferenceModel) {
        await invoke('restart_engine');
        runInAction(() => {
          this.currentModel = null;
          this.status = 'idle';
        });
        await new Promise((resolve) => setTimeout(resolve, 250));
      }

      const response = await modelApiFetch(`/${id}`, { method: 'DELETE' });
      if (!response.ok) {
        throw new Error(`Delete request failed (${response.status})`);
      }
      this.stopDownloadPolling(id);
      runInAction(() => {
        delete this.downloadStates[id];
        this.isDownloading = Object.values(this.downloadStates).some((s) =>
          s.status === 'queued' || s.status === 'downloading' || s.status === 'verifying'
        );
        if (!this.isDownloading) {
          this.downloadProgress = null;
        }
        this.persistDownloadStates();
      });
      await this.syncAfterRepoModelStateChange(id, { deleted: true });
    } catch (e) {
      console.error("Delete failed:", e);
      runInAction(() => {
        this.errorMessage = e instanceof Error ? e.message : String(e);
      });
      throw e;
    }
  }

  getDownloadState(id: string): RepoModelDownloadState | null {
    return this.downloadStates[id] || null;
  }

  private normalizeDownloadState(id: string, state: RepoModelDownloadState): RepoModelDownloadState {
    const now = Date.now();
    const startedAt = this.downloadUiStartedAt[id] || now;
    const elapsedMs = Math.max(0, now - startedAt);
    const previousProgress = Number(this.downloadStates[id]?.progress || 0);
    const isPreparingMessage = DOWNLOAD_PREPARING_MESSAGES.includes(String(state.message || ''));
    const shouldShowActiveDownload =
      state.status === 'queued' ||
      ((state.status === 'downloading') && (isPreparingMessage || Number(state.progress || 0) <= 1));

    if (!shouldShowActiveDownload) {
      return state;
    }

    const approxProgress = Math.min(12, Math.max(2, Math.floor(elapsedMs / 900) + 2));
    return {
      ...state,
      status: 'downloading',
      progress: Math.max(Number(state.progress || 0), previousProgress, approxProgress),
      message: elapsedMs > 2500 ? 'Downloading model files...' : 'Starting download...'
    };
  }

  private stopDownloadPolling(id: string) {
    const timer = this.downloadPollTimers[id];
    if (timer) {
      window.clearInterval(timer);
      delete this.downloadPollTimers[id];
    }
    delete this.downloadUiStartedAt[id];
  }

  private async syncAfterRepoModelStateChange(id: string, options?: { deleted?: boolean }): Promise<void> {
    await this.fetchRepoModels({ force: true, silent: true });
    await this.scanModels();

    if (!id.startsWith('whisper-distil-')) {
      // Only a drafting model can change what is loaded; the optional search model never does.
      const changedType = this.repoModels.find((m) => m.id === id)?.type;
      if (changedType && changedType !== 'llm') return;
      if (!options?.deleted && (!this.currentModel?.path || this.status !== 'ready')) {
        await this.autoLoadModel().catch((error) => {
          console.warn('[ModelSettingsStore] Mid-session auto-load after model state change failed', { id, error });
        });
      }
      return;
    }

    const { dictationStore } = await import('./dictationStore');
    await dictationStore.checkModelStatus().catch(() => undefined);
    if (!options?.deleted) {
      await dictationStore.warmupSttModels().catch(() => undefined);
    }
  }

  private startDownloadPolling(id: string) {
    this.stopDownloadPolling(id);
    this.downloadUiStartedAt[id] = Date.now();

    if (!this.repoLibraryAvailable) {
      runInAction(() => {
        this.downloadStates[id] = {
          model_id: id,
          status: 'error',
          progress: 0,
          message: this.repoLibraryMessage,
          error: this.repoLibraryMessage,
          updated_at: Date.now() / 1000
        };
        this.isDownloading = false;
        this.downloadProgress = null;
        this.persistDownloadStates();
      });
      return;
    }

    const poll = async () => {
      try {
        const response = await modelApiFetch(`/download/${id}`);
        if (!response.ok) {
          throw new Error(`Status request failed (${response.status})`);
        }
        const rawState = await response.json() as RepoModelDownloadState;
        const nextState = this.normalizeDownloadState(id, rawState);
        runInAction(() => {
          this.downloadStates[id] = nextState;
          this.isDownloading = Object.values(this.downloadStates).some((s) =>
            s.status === 'queued' || s.status === 'downloading' || s.status === 'verifying'
          );
          this.downloadProgress = this.isDownloading ? nextState.message : null;
          this.persistDownloadStates();
        });

        if (nextState.status === 'complete') {
          this.stopDownloadPolling(id);
          await this.syncAfterRepoModelStateChange(id);
        } else if (nextState.status === 'error' || nextState.status === 'cancelled' || nextState.status === 'paused') {
          this.stopDownloadPolling(id);
        }
      } catch (e: any) {
        runInAction(() => {
          this.downloadStates[id] = {
            model_id: id,
            status: 'error',
            progress: 0,
            message: 'Could not read download status.',
            error: e?.message || String(e),
            updated_at: Date.now() / 1000
          };
          this.isDownloading = false;
          this.downloadProgress = null;
          this.persistDownloadStates();
        });
        this.stopDownloadPolling(id);
      }
    };

    // Kick off immediately then poll.
    void poll();
    let pollCount = 0;
    this.downloadPollTimers[id] = window.setInterval(() => {
      pollCount += 1;
      void poll();
      const timer = this.downloadPollTimers[id];
      if (pollCount === 8 && timer) {
        window.clearInterval(timer);
        this.downloadPollTimers[id] = window.setInterval(() => {
          void poll();
        }, 3000);
      }
    }, 500);
  }

  async waitUntilReady(timeoutMs: number = 60000): Promise<void> {
    if (this.status === 'ready') return;

    await Promise.race([
      when(() => this.status === 'ready'),
      new Promise<void>((_, reject) => {
        setTimeout(() => reject(new Error('Timed out waiting for model warmup')), timeoutMs);
      })
    ]);
  }

  async scanModels() {
    if (this.scanInFlight) {
      return this.scanInFlight;
    }

    this.scanInFlight = (async () => {
      try {
        const currentPathBeforeScan = this.currentModel?.path || null;
        runInAction(() => {
          this.initialModelDiscoveryCompleted = false;
        });
        runInAction(() => {
          // Keep runtime status stable if a model is already loaded.
          if (!this.currentModel?.path) {
            this.status = 'loading';
          }
          this.errorMessage = null;
        });

        const modelsDir = await this.resolveModelsDir();
        console.log('[ModelSettingsStore] Scanning directory:', modelsDir);
        const scanResult = await invoke<ModelInfo[] | null>('scan_models', { modelsDir });
        const models = Array.isArray(scanResult) ? scanResult : [];
        const foundOthers = this.pickOtherModels(models);
        const mergedModels = this.mergeModelLists(
          models,
          this.getRepoBackedInferenceModels(),
          currentPathBeforeScan && this.currentModel?.path ? [this.currentModel] : []
        );
        console.log('[ModelSettingsStore] Scan result:', mergedModels);
        runInAction(() => {
          this.availableModels = mergedModels;
          this.otherModels = this.customModel && !foundOthers.some((m) => samePath(m.path, this.customModel!.path))
            ? [...foundOthers, this.customModel]
            : foundOthers;
          const currentStillPresent = Boolean(currentPathBeforeScan) && mergedModels.some((m) => m.path === currentPathBeforeScan);
          if (mergedModels.length > 0) {
            // If current model still exists, preserve "ready" instead of regressing to idle.
            this.status = currentStillPresent ? 'ready' : 'idle';
            console.log(`Found ${mergedModels.length} model(s)`, mergedModels);
          } else {
            this.status = 'idle';
            this.errorMessage = null;
            if (this.currentModel?.path) this.currentModel = null;
          }
        });

        // Only auto-load when a model is not already loaded/ready.
        const shouldAutoLoad =
          !this.startupAutoloadCompleted &&
          (!this.currentModel?.path || this.status !== 'ready');
        if (shouldAutoLoad) {
          await this.autoLoadModel();
        }
      } catch (err: any) {
        console.error('Failed to scan models:', err);
        const fallbackModels = this.getLoadableModels();
        runInAction(() => {
          this.availableModels = fallbackModels;
          this.status = fallbackModels.length > 0 ? 'idle' : 'error';
          this.errorMessage = fallbackModels.length > 0 ? null : (err.message || String(err));
        });
      } finally {
        runInAction(() => {
          this.initialModelDiscoveryCompleted = true;
        });
        this.scanInFlight = null;
      }
    })();

    return this.scanInFlight;
  }

  async loadModel(path: string, opts?: {
    source?: string;
    allowDuringActiveGeneration?: boolean;
    stabilityDecisionOverride?: StabilityDecision;
    /** Keep the saved "other model" choice even though the recommended model is loading (startup fallback). */
    preserveCustomChoice?: boolean;
  }) {
    if (!isRecommendedModelFile(path) && !this.isSelectableModelPath(path)) {
      throw new Error('Choose a .gguf model file in Settings > Models.');
    }
    const source = opts?.source || 'unspecified';
    const allowDuringActiveGeneration = opts?.allowDuringActiveGeneration === true;
    const loadableModels = this.getLoadableModels();
    const requestedModel = loadableModels.find((m) => m.path === path)
      || (this.currentModel?.path === path ? this.currentModel : null)
      || this.findKnownOtherModel(path)
      || this.normalizeModelInfo({ path, name: this.basename(path), size_mb: 0 });
    // Plan entitlements never gate a model the clinician chose themselves.
    const requestedTier = isRecommendedModelFile(path) ? getModelTier(`${requestedModel?.name || ''} ${path}`)?.tier : undefined;
    if (requestedTier === 'studio' && !/iq3_xxs/i.test(path) && !licenseStore.canUseFeature('studio_model')) {
      throw new Error('Studio model is locked on this plan.');
    }
    const { generationQueueStore } = await import('./generationQueueStore');
    if (generationQueueStore.activeJob && !allowDuringActiveGeneration) {
      console.warn(`[ModelSettingsStore] Deferring loadModel(${path}) from source=${source} until active generation completes`);
      this.queueModelLoadAfterGeneration(path, source, opts?.stabilityDecisionOverride || null);
      return;
    }
    if (generationQueueStore.activeJob && allowDuringActiveGeneration) {
      console.warn(`[ModelSettingsStore] Forcing loadModel(${path}) from source=${source} during active generation (recovery path)`);
    }

    console.log(`[ModelSettingsStore] loadModel requested: source=${source}, path=${path}`);

    if (this.loadInFlight) {
      if (this.loadingModelPath === path) {
        console.log('[ModelSettingsStore] Coalescing duplicate load request for same model path');
        return this.loadInFlight;
      }
      await this.loadInFlight;
    }

    this.loadingModelPath = path;
    this.loadInFlight = (async () => {
      const previousStatus = this.status;
      try {
        runInAction(() => {
          this.status = 'loading';
          this.errorMessage = null;
        });

        // The recommended model keeps the plain free-memory check. A model the clinician chose is also
        // checked against its file size (plus an allowance) and against installed memory.
        const sizeCheck = isRecommendedModelFile(path)
          ? undefined
          : {
              modelSizeMb: await this.resolveModelSizeMb(path, requestedModel?.size_mb),
              contextTokens: await this.getPlannedContextTokens(),
              // The running model is stopped before the new one starts, so its memory is given back.
              releasableMb: previousStatus === 'ready' && this.currentModel && !samePath(this.currentModel.path, path)
                ? this.currentModel.size_mb || 0
                : 0,
              hasRunningModel: previousStatus === 'ready' && Boolean(this.currentModel),
            };
        if (!await checkMemoryHeadroom('load', sizeCheck)) {
          runInAction(() => { this.status = previousStatus === 'ready' && this.currentModel ? 'ready' : 'idle'; });
          return;
        }
        // Determine runtime limits from the shared stability policy.
        const processingEngine = settingsStore.getSetting<'auto' | 'gpu' | 'cpu'>('processingEngine', 'auto');
        const selectedGpuDevice = settingsStore.getSetting<string | null>('selectedGpuDevice', null);

        // 1. Fetch GPU info / memory snapshot for stability decisions.
        const availableGpus = await this.refreshHardwareSnapshot(true);

        // 2. Determine Target GPU
        let targetGpu: GpuDeviceInfo | null = null;
        if (processingEngine === 'gpu' && selectedGpuDevice) {
          targetGpu = availableGpus.find((g) => g.id === selectedGpuDevice) || null;
        } else if (processingEngine !== 'cpu') {
          // Auto: Only auto-select clearly discrete/performance GPUs.
          // Integrated GPUs (Intel UHD, generic Radeon) can be slower than CPU (verified in benchmark).
          if (availableGpus.length > 0) {
            // Filter for known discrete/high-performance keywords
            const discreteCandidates = availableGpus.filter((g) => {
              const n = g.name.toLowerCase();
              // Nvidia is always discrete/fast (GeForce, RTX, Quadro)
              if (n.includes('nvidia') || n.includes('geforce') || n.includes('rtx') || n.includes('quadro')) return true;
              // AMD: "Radeon RX" and "Pro" are discrete. "Radeon Graphics" is usually integrated.
              if (n.includes('radeon rx') || n.includes('radeon pro') || n.includes('firepro')) return true;
              // Intel: "Arc A" series is discrete. "Iris" or "UHD" is integrated.
              if (n.includes('arc a') || n.includes('arc pro')) return true;
              // Apple: Metal is always good
              if (n.includes('apple')) return true;

              return false;
            });

            if (discreteCandidates.length > 0) {
              // Pick biggest discrete card
              targetGpu = discreteCandidates.sort((a, b) => b.vram_total_mb - a.vram_total_mb)[0];
            } else {
              // Only found integrated/ambiguous GPUs. Default to CPU for safety.
              console.log("[ModelSettingsStore] Auto: No high-performance GPU detected. Defaulting to CPU.");
              targetGpu = null;
            }
          }
        }

        const modelInfoForPath = loadableModels.find((m) => m.path === path) || requestedModel;
        const modelNameOrPath = `${modelInfoForPath?.name || ''} ${path}`.toLowerCase();
        const estimatedLayerCount = this.estimateModelLayerCount(modelNameOrPath);
        let systemInfo: NativeSystemHardwareInfo | null = null;
        try {
          systemInfo = await invoke<NativeSystemHardwareInfo>('get_system_hardware_info');
        } catch (error) {
          console.warn('[ModelSettingsStore] Failed to read system hardware info during model load:', error);
        }
        const logicalCores = Number(systemInfo?.logical_cpu_count || 0) || undefined;
        const loadAvgOne = typeof systemInfo?.load_avg_one === 'number' ? systemInfo.load_avg_one : undefined;
        const cpuLoadRatio = logicalCores && loadAvgOne ? loadAvgOne / logicalCores : undefined;
        const hardwareSnapshot = buildHardwareSnapshot({
          processingEngine,
          selectedGpuDevice,
          gpuDevices: availableGpus as StabilityGpuDevice[],
          logicalCores,
          cpuLoadRatio,
          freeMemoryMb: typeof systemInfo?.free_memory_mb === 'number' ? systemInfo.free_memory_mb : undefined,
          totalMemoryMb: typeof systemInfo?.total_memory_mb === 'number' ? systemInfo.total_memory_mb : undefined,
        });
        const historyKey = buildStabilityDeviceHistoryKey(hardwareSnapshot);
        const history = settingsStore.getStabilityDeviceHistory(historyKey) || defaultStabilityDeviceHistory();
        const computedStabilityDecision = opts?.stabilityDecisionOverride || chooseStabilityMode({
          requestedMode: settingsStore.getStabilityMode(),
          hardware: hardwareSnapshot,
          history,
          requestedOutputTokens: this.requestedOutputTokens,
          modelLayerCount: estimatedLayerCount,
          preferLargeContextOnLightMac: settingsStore.getLegacySettings().allowLargeContextOnLightMac === true,
        });
        const stabilityDecision = opts?.stabilityDecisionOverride
          ? computedStabilityDecision
          : this.maybeHoldAutoRuntimeDowngrade(
            computedStabilityDecision,
            hardwareSnapshot,
            history,
            estimatedLayerCount,
          );

        runInAction(() => {
          this.lastStabilityDecision = stabilityDecision;
          this.projectedStabilityDecision = null;
          this.pendingStabilityModeSetting = null;
          if (settingsStore.getStabilityMode() !== 'auto') {
            this.stableAutoRecommendation = null;
          }
        });

        // 3. Stability-governed GPU layer calculation
        let effectiveGpuLayers = -1;

        if (this.gpuLayersUserOverride) {
          // Explicit user override (Troubleshooting/manual) always wins.
          effectiveGpuLayers = this.gpuLayers;
          console.log(`[ModelSettingsStore] Using manual GPU layer override: n_gpu_layers=${effectiveGpuLayers}`);
        } else if (processingEngine === 'cpu' || stabilityDecision.shouldPreferCpuFallback) {
          effectiveGpuLayers = 0;
        } else if (targetGpu) {
          effectiveGpuLayers = Math.min(
            estimatedLayerCount,
            Math.max(0, stabilityDecision.gpuLayerCap),
          );
          console.log(
            `[ModelSettingsStore] Stability calc: GPU=${targetGpu.name}, ` +
            `mode=${stabilityDecision.effectiveMode}, ctx=${stabilityDecision.contextCapTokens}, ` +
            `threads=${stabilityDecision.threadCap}, gpuLayers=${effectiveGpuLayers}/${estimatedLayerCount}, ` +
            `free=${stabilityDecision.currentFreeMemoryMb ?? 'unknown'}MB`
          );
        } else {
          effectiveGpuLayers = 0;
        }

        // If specific GPU device selected, set environment variable for backend
        if (selectedGpuDevice && processingEngine === 'gpu') {
          console.log(`[ModelSettingsStore] Using specific GPU device: ${selectedGpuDevice}`);
        }

        console.log(
          `[ModelSettingsStore] Loading model with processingEngine=${processingEngine}, ` +
          `stabilityMode=${stabilityDecision.effectiveMode}, gpuLayers=${effectiveGpuLayers}, ` +
          `ctx=${stabilityDecision.contextCapTokens}, threads=${stabilityDecision.threadCap}, ` +
          `device=${selectedGpuDevice || (targetGpu ? targetGpu.id : 'auto')}`
        );

        // A chosen model leaves a marker while it loads. If the app dies or hangs mid-load the marker survives,
        // and startup will not try that model again on its own.
        if (!isRecommendedModelFile(path)) this.setLoadMarker(path);
        try {
        await invoke('load_llm_model', {
          path,
          gpuLayers: effectiveGpuLayers,
          device: selectedGpuDevice,  // null = auto-select, otherwise specific GPU ID
          source: opts?.source,
          ctxSize: stabilityDecision.contextCapTokens,
          threads: stabilityDecision.threadCap,
          parallel: stabilityDecision.parallel,
          stabilityMode: stabilityDecision.effectiveMode,
          freeMemoryMb: stabilityDecision.currentFreeMemoryMb,
          totalMemoryMb: stabilityDecision.currentTotalMemoryMb,
        });
        } finally {
          this.setLoadMarker(null);
        }

        try {
          const engineStatus = await invoke<EngineStatusInfo>('get_engine_status');
          console.log('[ModelSettingsStore] Runtime engine status after load:', {
            requestedProcessingEngine: processingEngine,
            requestedGpuLayers: effectiveGpuLayers,
            requestedDevice: selectedGpuDevice || (targetGpu ? targetGpu.id : null),
            runtimeRunning: engineStatus?.running ?? false,
            runtimeModelLoaded: engineStatus?.model_loaded ?? false,
            runtimeBackend: engineStatus?.backend || 'unknown',
            runtimeGpuLayers: engineStatus?.n_gpu_layers || 'unknown',
            runtimeDevice: engineStatus?.device || 'auto',
          });
        } catch (statusError) {
          console.warn('[ModelSettingsStore] Unable to read runtime engine status after model load:', statusError);
        }

        // Find the model in available models
        const model = modelInfoForPath || requestedModel;

        runInAction(() => {
          this.currentModel = model;
          this.gpuLayers = effectiveGpuLayers;
          // Mark ready once the backend confirms the model is loaded.
          // Warm-up is best-effort and should not block the UI.
          this.status = 'ready';
          this.errorMessage = null;
          this.isWarmingUp = this.warmUpOnLaunch;
        });
        // Only the recommended model's folder is LocalScribe's model folder; a model the user picked can live anywhere.
        const loadedIsRecommended = isRecommendedModelFile(path);
        if (loadedIsRecommended) {
          this.cacheModelsDir(this.dirname(path));
          this.cacheLastSelectedModelPath(path);
        }
        if (!(loadedIsRecommended && opts?.preserveCustomChoice)) this.persistCustomModel(loadedIsRecommended ? null : model);

        if (settingsStore.getStabilityMode() === 'auto') {
          void this.refreshStableAutoRecommendation().catch((error) => {
            console.warn('[ModelSettingsStore] Failed to refresh Auto recommendation after load:', error);
          });
        } else {
          runInAction(() => {
            this.stableAutoRecommendation = null;
          });
        }

        if (!this.warmUpOnLaunch) {
          runInAction(() => {
            this.isWarmingUp = false;
          });
        } else {
          // Kick off warmup in the background so startup/UI isn't blocked.
          // Note: even without warmup, first real generation will still work.
          console.log('[ModelSettingsStore] Starting warm-up call in background...');
          const warmupPrompt = 'You are a helpful assistant.|||Say hello in one word.';
          const warmupPromise = invoke<string>('run_llm', {
            promptJson: warmupPrompt,
            temperature: 0.2,
            topP: 0.9,
            repeatPenalty: 1.15,
            seed: 12345,
            maxTokens: 10
          });

          void Promise.race([
            warmupPromise,
            new Promise<string>((resolve) => setTimeout(() => resolve('warmup-timeout'), 15000))
          ])
            .then((warmupResult) => {
              if (warmupResult !== 'warmup-timeout') {
                console.log('[ModelSettingsStore] Warm-up successful:', warmupResult);
              } else {
                console.warn('[ModelSettingsStore] Warm-up timed out (non-fatal).');
              }

              runInAction(() => {
                this.isWarmingUp = false;
              });

              // Apply model-specific writing style defaults only if the user has not already chosen a style.
              // This keeps the default "accuracy first" posture while respecting persisted user preferences.
              if (warmupResult !== 'warmup-timeout' && this.currentModel?.name) {
                styleCardsStore.applyModelDefaultsIfUnset(this.currentModel.name);
              }
            })
            .catch((err: any) => {
              console.warn('[ModelSettingsStore] Warm-up failed (non-fatal):', err);
              runInAction(() => {
                this.isWarmingUp = false;
              });
            });
        }

      } catch (err: any) {
        console.error('[ModelSettingsStore] Model loading failed:', err);
        runInAction(() => {
          this.status = 'error';
          this.errorMessage = err.message || String(err);
        });
      } finally {
        this.loadingModelPath = null;
      }
    })();

    try {
      await this.loadInFlight;
    } finally {
      this.loadInFlight = null;
    }
  }

  // ---- Other local models (clinician-chosen .gguf files) ----------------------------------

  /** True when the loaded model is not the recommended LocalScribe model. */
  get isCustomModelActive(): boolean {
    return Boolean(this.currentModel?.path) && !isRecommendedModelFile(this.currentModel!.path);
  }

  /** Name to show in the nav and status. The recommended model keeps its existing label. */
  get activeModelLabel(): string {
    const current = this.currentModel;
    if (!current) return 'Qwen 3.5 4B (IQ3_XXS)';
    return this.isCustomModelActive ? modelDisplayName(current.name || current.path) : 'Qwen 3.5 4B (IQ3_XXS)';
  }

  get recommendedModel(): ModelInfo | null {
    return this.getLoadableModels().find((m) => isRecommendedModelFile(m.path)) || null;
  }

  isSelectableModelPath(path: string): boolean {
    return isGgufFile(path) && !isProjectorFile(path) && !isRuntimeInternalModelPath(path);
  }

  setModelNotice(tone: ModelNotice['tone'], text: string) {
    runInAction(() => { this.modelNotice = { tone, text }; });
  }

  clearModelNotice() {
    this.modelNotice = null;
  }

  private readPersistedCustomModel(): ModelInfo | null {
    try {
      const raw = localStorage.getItem(CUSTOM_MODEL_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw) as Partial<ModelInfo>;
      const path = typeof parsed?.path === 'string' ? parsed.path : '';
      if (!path || !this.isSelectableModelPath(path) || isRecommendedModelFile(path)) return null;
      return this.normalizeModelInfo({ path, name: parsed.name, size_mb: parsed.size_mb });
    } catch {
      return null;
    }
  }

  private persistCustomModel(model: ModelInfo | null) {
    runInAction(() => { this.customModel = model ? { ...model } : null; });
    try {
      if (model) localStorage.setItem(CUSTOM_MODEL_KEY, JSON.stringify({ path: model.path, name: model.name, size_mb: model.size_mb }));
      else localStorage.removeItem(CUSTOM_MODEL_KEY);
    } catch {
      // no-op: the choice then lasts for this session only
    }
  }

  /**
   * File size in MB for a chosen model. A file picked with the dialog has no size, so look it up by scanning its
   * parent folder with the existing scan_models command (no new Rust). Returns null if it cannot be found.
   */
  private async resolveModelSizeMb(path: string, knownMb?: number): Promise<number | null> {
    if (typeof knownMb === 'number' && knownMb > 0) return knownMb;
    try {
      const folder = dirOf(path);
      if (!folder) return null;
      const found = await invoke<ModelInfo[] | null>('scan_models', { modelsDir: folder });
      const match = (Array.isArray(found) ? found : []).find((m) => samePath(m.path, path));
      return match && match.size_mb > 0 ? match.size_mb : null;
    } catch {
      return null;
    }
  }

  private setLoadMarker(path: string | null) {
    try {
      if (path) localStorage.setItem(LOAD_MARKER_KEY, JSON.stringify({ path, startedAt: Date.now() }));
      else localStorage.removeItem(LOAD_MARKER_KEY);
    } catch {
      // no-op
    }
  }

  /** Path of a chosen model whose last load never finished (crash, freeze, or force-quit), if any. */
  private readLoadMarker(): string | null {
    try {
      const raw = localStorage.getItem(LOAD_MARKER_KEY);
      return raw ? String(JSON.parse(raw)?.path || '') || null : null;
    } catch {
      return null;
    }
  }

  /** Context length the app will request, for the KV-cache allowance. Falls back to a high value (overestimates). */
  private async getPlannedContextTokens(): Promise<number> {
    try {
      const decision = await this.getEffectiveStabilityDecision();
      if (decision?.contextCapTokens > 0) return decision.contextCapTokens;
    } catch {
      // fall through
    }
    return this.effectiveRuntimeLimits.contextCapTokens || 32768;
  }

  /** Fresh memory-fit verdict for a model, using a new hardware probe. */
  async evaluateModelFit(model: { path: string; size_mb?: number }): Promise<ModelFitResult> {
    const modelSizeMb = await this.resolveModelSizeMb(model.path, model.size_mb);
    let snapshot: MemorySnapshot;
    try {
      snapshot = await invoke<MemorySnapshot>('get_system_hardware_info');
    } catch {
      snapshot = { free_memory_mb: null };
    }
    const running = this.status === 'ready' && this.currentModel && !samePath(this.currentModel.path, model.path);
    return classifyModelFit(snapshot, {
      modelSizeMb,
      contextTokens: await this.getPlannedContextTokens(),
      releasableMb: running ? this.currentModel!.size_mb || 0 : 0,
    });
  }

  /** Refresh the fit label for every listed other model. */
  async refreshModelFits(): Promise<void> {
    const entries = await Promise.all(this.otherModels.map(async (m) => [pathKey(m.path), await this.evaluateModelFit(m)] as const));
    runInAction(() => { this.modelFits = Object.fromEntries(entries); });
  }

  /** Add a file chosen with the picker to the list (with its real size) so its fit label shows before loading. */
  async addPickedModel(path: string): Promise<ModelInfo | null> {
    if (!this.isSelectableModelPath(path)) {
      this.setModelNotice('warning', 'Please choose a .gguf model file.');
      return null;
    }
    const sizeMb = await this.resolveModelSizeMb(path);
    const info = this.normalizeModelInfo({ path, name: fileNameOf(path), size_mb: sizeMb ?? 0 });
    runInAction(() => {
      this.otherModels = [...this.otherModels.filter((m) => !samePath(m.path, path)), info]
        .sort((a, b) => a.name.localeCompare(b.name));
    });
    await this.refreshModelFits();
    return info;
  }

  /** Re-reads status after an await so TypeScript does not keep an earlier narrowing. */
  private isReadyOn(path: string): boolean {
    return this.status === 'ready' && samePath(this.currentModel?.path, path);
  }

  private findKnownOtherModel(path: string): ModelInfo | null {
    if (this.customModel && samePath(this.customModel.path, path)) return this.customModel;
    return this.otherModels.find((m) => samePath(m.path, path)) || null;
  }

  private pickOtherModels(models: ModelInfo[]): ModelInfo[] {
    return models
      .filter((m) => m?.path && this.isSelectableModelPath(m.path) && !isRecommendedModelFile(m.path))
      .map((m) => this.normalizeModelInfo(m))
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  private getManagedModelsDir(): string | null {
    if (this.attachmentsModelsDir && !isRuntimeInternalModelPath(this.attachmentsModelsDir)) return this.attachmentsModelsDir;
    try {
      const cached = localStorage.getItem(MODELS_DIR_CACHE_KEY);
      if (cached && !isRuntimeInternalModelPath(cached)) return cached;
    } catch {
      // no-op
    }
    return null;
  }

  /** True for the active model, the user's chosen model, and any file outside LocalScribe's own model folder. */
  private isCleanupProtected(path: string): boolean {
    return isProtectedFromCleanup(path, {
      protectedPaths: [this.currentModel?.path, this.customModel?.path, this.loadingModelPath],
      managedModelsDir: this.getManagedModelsDir(),
    });
  }

  /** Switch to a .gguf the clinician picked or found. Existing memory checks run inside loadModel. */
  async selectOtherModel(candidate: { path: string; name?: string; size_mb?: number }): Promise<boolean> {
    const path = String(candidate?.path || '').trim();
    if (!this.isSelectableModelPath(path)) {
      this.setModelNotice('warning', 'Please choose a .gguf model file.');
      return false;
    }
    if (isRecommendedModelFile(path) && this.recommendedModel && samePath(this.recommendedModel.path, path)) {
      return this.useRecommendedModel();
    }
    const target = this.normalizeModelInfo({
      path,
      name: candidate.name || fileNameOf(path),
      size_mb: candidate.size_mb,
    });
    return this.switchToModel(target);
  }

  /** Return to the recommended model in one step. */
  async useRecommendedModel(): Promise<boolean> {
    const recommended = this.recommendedModel;
    if (!recommended) {
      this.setModelNotice('warning', 'The recommended model is not downloaded yet. Download it below first.');
      return false;
    }
    return this.switchToModel(recommended);
  }

  private async switchToModel(target: ModelInfo): Promise<boolean> {
    if (this.modelSwitchBusy) return false;
    const { generationQueueStore } = await import('./generationQueueStore');
    if (generationQueueStore.activeJob) {
      this.setModelNotice('info', 'Wait for the current draft to finish before switching models.');
      return false;
    }
    const previous = this.status === 'ready' && this.currentModel ? { ...this.currentModel } : null;
    const targetLabel = isRecommendedModelFile(target.path) ? 'the recommended model' : modelDisplayName(target.name);
    const previousLabel = previous
      ? (isRecommendedModelFile(previous.path) ? 'the recommended model' : modelDisplayName(previous.name))
      : null;
    runInAction(() => { this.modelSwitchBusy = true; this.modelNotice = null; });
    try {
      await this.loadModel(target.path, { source: 'settings_model_switch' });
      if (this.status === 'ready' && samePath(this.currentModel?.path, target.path)) return true;

      if (this.status === 'error') {
        const failure = this.errorMessage || '';
        if (previous && failure.startsWith('Model file not found')) {
          // The runtime checks the file before it stops the running model, so the previous model is still serving.
          runInAction(() => {
            this.status = 'ready';
            this.errorMessage = null;
            this.otherModels = this.otherModels.filter((m) => !samePath(m.path, target.path));
          });
          this.setModelNotice('warning', `${targetLabel === 'the recommended model' ? 'The recommended model' : targetLabel} could not be found. It may have been moved or deleted. Still using ${previousLabel}.`);
          return false;
        }
        const fallback = previous || (!isRecommendedModelFile(target.path) ? this.recommendedModel : null);
        if (fallback) {
          const fallbackLabel = isRecommendedModelFile(fallback.path) ? 'the recommended model' : modelDisplayName(fallback.name);
          await this.loadModel(fallback.path, { source: 'settings_model_switch_fallback' });
          if (this.isReadyOn(fallback.path)) {
            this.setModelNotice('warning', `LocalScribe could not load ${targetLabel}, so it went back to ${fallbackLabel}.`);
          } else {
            this.setModelNotice('warning', `LocalScribe could not load ${targetLabel} or go back to ${fallbackLabel}. Try Reload Model.`);
          }
        } else {
          this.setModelNotice('warning', `LocalScribe could not load ${targetLabel}.`);
        }
        return false;
      }

      // Memory check declined (or cancelled): nothing was loaded and the previous model keeps running.
      this.setModelNotice('info', previousLabel
        ? `Not switched. Still using ${previousLabel}.`
        : 'That model was not loaded.');
      return false;
    } finally {
      runInAction(() => { this.modelSwitchBusy = false; });
    }
  }

  async cancelRepoModelDownload(id: string): Promise<boolean> {
    if (!this.repoLibraryAvailable) {
      return false;
    }
    try {
      const response = await modelApiFetch(`/download/${id}/cancel`, { method: 'POST' });
      if (!response.ok) {
        throw new Error(`Cancel request failed (${response.status})`);
      }
      const current = this.downloadStates[id];
      runInAction(() => {
        this.downloadStates[id] = {
          model_id: id,
          status: 'paused',
          progress: current?.progress ?? 0,
          message: 'Download paused. Partial files will be reused on resume.',
          error: null,
          updated_at: Date.now() / 1000,
        };
        this.isDownloading = Object.values(this.downloadStates).some((s) =>
          s.status === 'queued' || s.status === 'downloading' || s.status === 'verifying'
        );
        if (!this.isDownloading) this.downloadProgress = null;
        this.persistDownloadStates();
      });
      this.stopDownloadPolling(id);
      return true;
    } catch (e) {
      console.error('Cancel download failed:', e);
      return false;
    }
  }

  async cancelAllActiveDownloads(reason?: string): Promise<void> {
    const activeIds = Object.entries(this.downloadStates)
      .filter(([, s]) => s.status === 'queued' || s.status === 'downloading' || s.status === 'verifying')
      .map(([id]) => id);
    if (activeIds.length === 0) return;
    await Promise.all(activeIds.map((downloadId) => this.cancelRepoModelDownload(downloadId)));
    if (reason) {
      runInAction(() => {
        this.downloadProgress = reason;
      });
    }
  }

  async reloadCurrentModel(opts?: {
    source?: string;
    allowDuringActiveGeneration?: boolean;
    forceReload?: boolean;
    stabilityDecisionOverride?: StabilityDecision;
  }) {
    const source = opts?.source || 'manual_reload';
    const allowDuringActiveGeneration = opts?.allowDuringActiveGeneration === true;
    const forceReload = opts?.forceReload === true;
    // Prefer an in-flight target model (user just switched models) over the currently loaded one.
    let targetPath = this.loadingModelPath || this.currentModel?.path || null;

    // If a load for the same target is already in-flight, just await it.
    if (!forceReload && this.loadInFlight && this.loadingModelPath && targetPath === this.loadingModelPath) {
      await this.loadInFlight;
      return;
    }

    if (!targetPath) {
      await this.scanModels();
      targetPath = this.loadingModelPath || this.currentModel?.path || this.getLoadableModels()[0]?.path || null;
    }

    if (!targetPath) {
      throw new Error('No downloaded model was found to reload.');
    }

    await this.loadModel(targetPath, {
      source,
      allowDuringActiveGeneration,
      stabilityDecisionOverride: opts?.stabilityDecisionOverride,
    });
  }

  setParameter(key: string, value: any) {
    (this as any)[key] = value;
  }

  setWarmUpOnLaunch(value: boolean) {
    this.warmUpOnLaunch = value;
  }

  setTemperature(value: number) {
    this.temperature = value;
  }

  setTopP(value: number) {
    this.topP = value;
  }

  setRepeatPenalty(value: number) {
    this.repeatPenalty = value;
  }

  setSeed(value: number) {
    this.seed = value;
  }

  setMaxTokens(value: number) {
    this.maxTokens = Number.isFinite(value) ? Math.max(128, Math.min(12288, Math.floor(value))) : 8192;
  }

  // User-facing preset setters
  setCreativityPreset(preset: 'low' | 'standard' | 'higher') {
    this.creativityPreset = preset;
    const presetValues = ModelSettingsStore.CREATIVITY_PRESETS[preset];

    // Apply the preset values
    this.temperature = presetValues.temperature;
    this.topP = presetValues.topP;

    // Apply guardrail: clamp temperature based on current output length
    this.applyTemperatureGuardrail();
  }

  setOutputLengthPreset(preset: 'shorter' | 'standard' | 'longer') {
    this.outputLengthPreset = preset;
    this.maxTokens = ModelSettingsStore.OUTPUT_LENGTH_PRESETS[preset];

    // Apply guardrail: clamp temperature if needed for longer output
    this.applyTemperatureGuardrail();
    void this.getEffectiveStabilityDecision();
  }

  // Apply temperature guardrail based on output length
  private applyTemperatureGuardrail() {
    const tempCap = ModelSettingsStore.TEMP_CAPS_BY_LENGTH[this.outputLengthPreset];
    if (this.temperature > tempCap) {
      this.temperature = tempCap;
    }
  }


  setGpuLayers(value: number, opts?: { manualOverride?: boolean; reloadModel?: boolean }) {
    this.gpuLayers = value;
    if (opts?.manualOverride ?? true) {
      this.gpuLayersUserOverride = true;
    }
    // If a model is already loaded, immediately re-load it with the new GPU layer setting.
    if ((opts?.reloadModel ?? true) && this.currentModel?.path) {
      void this.loadModel(this.currentModel.path, { source: 'gpuLayers-change' });
    }
  }

  clearGpuLayersOverride(opts?: { reloadModel?: boolean }) {
    this.gpuLayersUserOverride = false;
    this.gpuLayers = -1;
    if ((opts?.reloadModel ?? true) && this.currentModel?.path) {
      void this.loadModel(this.currentModel.path, { source: 'gpuLayers-auto-restore' });
    }
  }

  resetToDefaults(opts?: { reloadModel?: boolean }) {
    this.creativityPreset = 'standard';
    this.outputLengthPreset = 'standard';
    this.temperature = ModelSettingsStore.CREATIVITY_PRESETS.standard.temperature;
    this.topP = ModelSettingsStore.CREATIVITY_PRESETS.standard.topP;
    this.repeatPenalty = 1.15;
    this.seed = 12345;
    this.maxTokens = ModelSettingsStore.OUTPUT_LENGTH_PRESETS.standard;
    this.clearGpuLayersOverride({ reloadModel: opts?.reloadModel ?? false });
    this.applyTemperatureGuardrail();
  }

  /**
   * Called when a run cancellation force-stops backend inference.
   * Marks frontend model runtime as stale so next generate/load path can recover cleanly.
   */
  markBackendStoppedByCancel() {
    this.status = 'idle';
  }

  async autoLoadModel() {
    if (this.autoLoadInFlight) {
      return this.autoLoadInFlight;
    }

    this.autoLoadInFlight = (async () => {
      // Import settingsStore dynamically to avoid circular dependency
      const { settingsStore } = await import('./settingsStore');
      // Wait for persisted settings hydration so startup model choice reflects
      // the user's saved default model instead of in-memory defaults.
      if (!settingsStore.isLoaded) {
        try {
          await Promise.race([
            when(() => settingsStore.isLoaded),
            new Promise((resolve) => setTimeout(resolve, 5000)),
          ]);
        } catch {
          // Fall back gracefully if hydration wait fails; defaults will be used.
        }
      }
      const { generationQueueStore } = await import('./generationQueueStore');
      const recommendedModel = this.getLoadableModels()[0];
      let targetModel = this.customModel && !generationQueueStore.activeJob
        ? this.customModel
        : recommendedModel;
      let targetIsCustom = Boolean(this.customModel) && targetModel === this.customModel;
      const interruptedPath = this.readLoadMarker();
      if (interruptedPath) this.setLoadMarker(null);
      if (targetIsCustom && interruptedPath && samePath(interruptedPath, this.customModel!.path)) {
        // The last attempt to load this model never finished. Do not retry it on its own.
        const skipped = this.customModel!;
        this.setModelNotice('warning', `LocalScribe did not load ${modelDisplayName(skipped.name)} automatically because the last attempt to load it did not finish. It may be too large for this computer. The recommended model is in use; you can try it again under Settings > Models.`);
        this.persistCustomModel(null);
        targetIsCustom = false;
        targetModel = recommendedModel;
      }

      if (targetModel) {
        // Never auto-replace backend while a generation is active.
        if (generationQueueStore.activeJob) {
          console.log('[ModelSettingsStore] Skipping auto-load during active generation');
          return;
        }

        // If already loading/ready for this exact model, skip.
        if (this.currentModel?.path === targetModel.path && (this.status === 'ready' || this.status === 'loading')) {
          console.log('[ModelSettingsStore] Requested auto-load model is already active/loading; skipping');
          return;
        }

        // Coalesce with in-flight load for same path.
        if (this.loadingModelPath === targetModel.path && this.loadInFlight) {
          console.log('[ModelSettingsStore] Auto-load is already in-flight for this model; awaiting existing load');
          await this.loadInFlight;
          return;
        }

        console.log('[ModelSettingsStore] Auto-loading model:', targetModel.name);
        try {
          await this.loadModel(targetModel.path, { source: 'startup_autoload' });
          if (targetIsCustom && this.status === 'idle') {
            // Declined at the memory dialog (or blocked by the critical stop). Use the recommended model this session
            // and keep the saved choice so the clinician is asked again next time.
            this.setModelNotice('info', `${modelDisplayName(targetModel.name)} was not loaded, so LocalScribe is using the recommended model for now.`);
            if (recommendedModel) {
              await this.loadModel(recommendedModel.path, { source: 'startup_autoload_fallback', preserveCustomChoice: true });
              if (this.isReadyOn(recommendedModel.path)) this.startupAutoloadCompleted = true;
            }
            return;
          }
          if (this.status === 'idle') return;
          if (targetIsCustom && this.status !== 'ready') {
            // The saved model is gone or will not load: say so and carry on with the recommended model.
            const failure = this.errorMessage || '';
            this.setModelNotice('warning', failure.startsWith('Model file not found')
              ? `Your chosen model (${modelDisplayName(targetModel.name)}) was not found where it was saved, so LocalScribe went back to the recommended model.`
              : `Your chosen model (${modelDisplayName(targetModel.name)}) could not be loaded, so LocalScribe went back to the recommended model.`);
            this.persistCustomModel(null);
            if (recommendedModel) {
              await this.loadModel(recommendedModel.path, { source: 'startup_autoload_fallback' });
              if (this.isReadyOn(recommendedModel.path)) {
                this.startupAutoloadCompleted = true;
                return;
              }
            }
          }
          if (this.status !== 'ready' || !samePath(this.currentModel?.path, targetModel.path)) {
            throw new Error(this.errorMessage || 'Model did not reach ready state after startup auto-load.');
          }
          this.startupAutoloadCompleted = true;
          this.startupAutoRepairAttempted = false;
          console.log('[ModelSettingsStore] Model loaded and warmed up successfully');
        } catch (err) {
          console.error('[ModelSettingsStore] Failed to auto-load model:', err);
          const initialError = err instanceof Error ? err.message : String(err);
          this.startupAutoRepairAttempted = true;
          const { troubleshootingStore } = await import('./troubleshootingStore');
          troubleshootingStore.addEvent(
            'MODEL_SMOKE_LOAD_FAIL',
            'model',
            `Startup model load failed for ${targetModel.name}.`,
            'error',
            {
              source: 'startup_autoload',
              model_name: targetModel.name,
              model_path: targetModel.path,
              error: initialError
            }
          );
          // Do not auto-open Settings or force a startup engine restart here.
          // MSIX first-launch startup is more sensitive to aggressive recovery and
          // the editor already shows a focused "Reload Model / Troubleshooting" path.
          runInAction(() => {
            this.status = 'error';
            this.errorMessage = initialError;
          });
        }
      } else {
        console.log('[ModelSettingsStore] No compatible model found in loadable models');
      }
    })();

    try {
      await this.autoLoadInFlight;
    } finally {
      this.autoLoadInFlight = null;
    }
  }
}

export const modelSettingsStore = new ModelSettingsStore();

