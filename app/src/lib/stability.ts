export type StabilityModeSetting = 'auto' | 'normal' | 'safer' | 'safest';
export type EffectiveStabilityMode = Exclude<StabilityModeSetting, 'auto'>;

export type StabilityDeviceClass =
  | 'windows-discrete'
  | 'windows-integrated'
  | 'mac-light'
  | 'mac-strong'
  | 'generic';

export type StabilityWarningLevel = 'none' | 'warning' | 'strong-warning';

const EFFECTIVE_MODE_RANK: Record<EffectiveStabilityMode, number> = {
  normal: 0,
  safer: 1,
  safest: 2,
};

export interface StabilityGpuDevice {
  id: string;
  name: string;
  vram_total_mb: number;
  vram_free_mb: number;
}

export interface StabilityHardwareSnapshot {
  platform: 'macos' | 'windows' | 'linux' | 'unknown';
  logicalCores: number;
  cpuLoadRatio?: number;
  processingEngine: 'auto' | 'gpu' | 'cpu';
  selectedGpuDevice: string | null;
  gpuDevices: StabilityGpuDevice[];
  totalMemoryMb?: number;
  freeMemoryMb?: number;
}

export interface StabilityDeviceHistory {
  stableRunCount: number;
  badEventCount: number;
  severeEventCount: number;
  lastBadEventAt?: string;
  lastBadEventReason?: string;
}

export interface StabilityDecisionInput {
  requestedMode: StabilityModeSetting;
  hardware: StabilityHardwareSnapshot;
  history?: StabilityDeviceHistory;
  requestedOutputTokens: number;
  thinkingEnabled?: boolean;
  modelLayerCount: number;
  preferLargeContextOnLightMac?: boolean;
}

export interface StabilityDecision {
  requestedMode: StabilityModeSetting;
  effectiveMode: EffectiveStabilityMode;
  deviceClass: StabilityDeviceClass;
  requestedOutputTokens: number;
  effectiveOutputTokens: number;
  contextCapTokens: number;
  sourceBudgetTokens: number;
  threadCap: number;
  gpuLayerCapPercent: number;
  gpuLayerCap: number;
  oneHeavyGenerationAtATime: true;
  parallel: 1;
  warningLevel: StabilityWarningLevel;
  shouldWarnBeforeGeneration: boolean;
  shouldWarnAboutTrimmedSources: boolean;
  shouldPreferCpuFallback: boolean;
  currentFreeMemoryMb?: number;
  currentTotalMemoryMb?: number;
  currentGpuFreeMemoryMb?: number;
  reasons: string[];
  summary: string;
}

interface MemoryPressureAssessment {
  borderlineAbsolute: boolean;
  borderlineRatio: boolean;
  veryTightAbsolute: boolean;
  veryTightRatio: boolean;
  healthyBuffer: boolean;
}

const OUTPUT_CAP_BY_MODE: Record<EffectiveStabilityMode, number> = {
  normal: 12288,
  safer: 8192,
  safest: 6144,
};

export function resolveGenerationMaxTokens(
  baseMaxTokens: number,
  stabilityOutputCap: number,
  thinkingEnabled: boolean,
  context?: { contextTokens: number; promptTokens: number },
): number {
  // Token estimates omit chat framing and can undercount punctuation-heavy
  // sources. Leave room for both instead of requesting beyond the loaded slot.
  const remaining = context
    ? Math.floor(context.contextTokens - Math.ceil(context.promptTokens * 1.15) - 512)
    : Number.POSITIVE_INFINITY;
  if (remaining < 128) {
    throw new Error('The source material fills the model context. Shorten the source material or use Smart Retrieval before generating.');
  }
  return Math.min(baseMaxTokens * (thinkingEnabled ? 2 : 1), stabilityOutputCap, remaining);
}

const SOURCE_BUDGET_BY_CTX: Record<number, number> = {
  65536: 32000,
  32768: 20000,
  24576: 14000,
  16384: 10000,
  8192: 5000,
};

const DISCRETE_GPU_TOKENS: Record<EffectiveStabilityMode, number> = {
  normal: 65536,
  safer: 24576,
  safest: 16384,
};

const STRONG_MAC_TOKENS: Record<EffectiveStabilityMode, number> = {
  normal: 65536,
  safer: 32768,
  safest: 16384,
};

const LIGHT_OR_INTEGRATED_TOKENS: Record<EffectiveStabilityMode, number> = {
  normal: 32768,
  safer: 16384,
  safest: 8192,
};

const DISCRETE_GPU_LAYER_CAP_PERCENT: Record<EffectiveStabilityMode, number> = {
  normal: 1,
  safer: 0.65,
  safest: 0.35,
};

const STRONG_MAC_GPU_LAYER_CAP_PERCENT: Record<EffectiveStabilityMode, number> = {
  normal: 1,
  safer: 0.75,
  safest: 0.5,
};

const LIGHT_MAC_GPU_LAYER_CAP_PERCENT: Record<EffectiveStabilityMode, number> = {
  normal: 0.85,
  safer: 0.5,
  safest: 0.25,
};

const INTEGRATED_GPU_LAYER_CAP_PERCENT: Record<EffectiveStabilityMode, number> = {
  normal: 0.75,
  safer: 0.5,
  safest: 0.25,
};

export function buildStabilityDeviceHistoryKey(snapshot: StabilityHardwareSnapshot): string {
  const gpu = pickPrimaryGpu(snapshot)?.name || 'cpu';
  const totalMemoryMb = snapshot.totalMemoryMb || 0;
  return [
    snapshot.platform,
    snapshot.logicalCores || 0,
    normalizeHardwareKey(gpu),
    totalMemoryMb,
  ].join('|');
}

export function defaultStabilityDeviceHistory(): StabilityDeviceHistory {
  return {
    stableRunCount: 0,
    badEventCount: 0,
    severeEventCount: 0,
  };
}

export function recordStableStabilityHistory(
  history?: StabilityDeviceHistory,
): StabilityDeviceHistory {
  const current = history || defaultStabilityDeviceHistory();
  return {
    ...current,
    stableRunCount: current.stableRunCount + 1,
  };
}

export function recordBadStabilityHistory(
  reason: string,
  severity: 'warning' | 'severe',
  history?: StabilityDeviceHistory,
): StabilityDeviceHistory {
  const current = history || defaultStabilityDeviceHistory();
  return {
    ...current,
    stableRunCount: 0,
    badEventCount: current.badEventCount + 1,
    severeEventCount: current.severeEventCount + (severity === 'severe' ? 1 : 0),
    lastBadEventAt: new Date().toISOString(),
    lastBadEventReason: reason,
  };
}

export function detectPlatform(): StabilityHardwareSnapshot['platform'] {
  const userAgent = typeof navigator === 'undefined' ? '' : navigator.userAgent;
  if (/mac/i.test(userAgent)) return 'macos';
  if (/windows/i.test(userAgent)) return 'windows';
  if (/linux/i.test(userAgent)) return 'linux';
  return 'unknown';
}

export function buildHardwareSnapshot(input: {
  processingEngine: 'auto' | 'gpu' | 'cpu';
  selectedGpuDevice: string | null;
  gpuDevices: StabilityGpuDevice[];
  logicalCores?: number;
  cpuLoadRatio?: number;
  totalMemoryMb?: number;
  freeMemoryMb?: number;
}): StabilityHardwareSnapshot {
  const gpuDevices = Array.isArray(input.gpuDevices) ? input.gpuDevices : [];
  const logicalCores = input.logicalCores || getLogicalCores();
  const primaryGpu = pickPrimaryGpu({
    platform: detectPlatform(),
    logicalCores,
    processingEngine: input.processingEngine,
    selectedGpuDevice: input.selectedGpuDevice,
    gpuDevices,
  });
  return {
    platform: detectPlatform(),
    logicalCores,
    cpuLoadRatio: input.cpuLoadRatio,
    processingEngine: input.processingEngine,
    selectedGpuDevice: input.selectedGpuDevice,
    gpuDevices,
    totalMemoryMb: input.totalMemoryMb ?? primaryGpu?.vram_total_mb ?? undefined,
    freeMemoryMb: input.freeMemoryMb ?? primaryGpu?.vram_free_mb ?? undefined,
  };
}

export function getRequestedOutputTokens(preset: 'shorter' | 'standard' | 'longer'): number {
  if (preset === 'shorter') return 4096;
  if (preset === 'longer') return 12288;
  return 8192;
}

export function classifyStabilityDevice(snapshot: StabilityHardwareSnapshot): StabilityDeviceClass {
  if (snapshot.platform === 'macos') {
    const totalMemoryMb = snapshot.totalMemoryMb || pickPrimaryGpu(snapshot)?.vram_total_mb || 0;
    if (totalMemoryMb > 0 && totalMemoryMb <= 8192) {
      return 'mac-light';
    }
    return 'mac-strong';
  }

  if (snapshot.platform === 'windows') {
    return isDiscreteGpuSnapshot(snapshot) ? 'windows-discrete' : 'windows-integrated';
  }

  return 'generic';
}

export function chooseStabilityMode(input: StabilityDecisionInput): StabilityDecision {
  const deviceClass = classifyStabilityDevice(input.hardware);
  const history = input.history || defaultStabilityDeviceHistory();
  const reasons: string[] = [];
  const totalMemoryMb = input.hardware.totalMemoryMb || pickPrimaryGpu(input.hardware)?.vram_total_mb;
  const freeMemoryMb = input.hardware.freeMemoryMb || pickPrimaryGpu(input.hardware)?.vram_free_mb;
  const freeRatio = totalMemoryMb && freeMemoryMb ? freeMemoryMb / totalMemoryMb : undefined;
  const memoryAssessment = assessMemoryPressure(deviceClass, freeMemoryMb, freeRatio);

  let effectiveMode: EffectiveStabilityMode;
  if (input.requestedMode !== 'auto') {
    effectiveMode = input.requestedMode;
    reasons.push(`Manual Stability Mode override: ${labelForMode(effectiveMode)}.`);
  } else {
    effectiveMode = chooseAutoMode(input, deviceClass, history, totalMemoryMb, freeMemoryMb, memoryAssessment, reasons);
  }

  // Thinking and draft text share llama-server's max_tokens allowance. Give
  // thinking runs a larger ceiling while preserving the existing caps for
  // ordinary generations. The stability mode still limits the combined run.
  const effectiveOutputCap = OUTPUT_CAP_BY_MODE[effectiveMode] * (input.thinkingEnabled ? 2 : 1);
  const effectiveOutputTokens = Math.min(input.requestedOutputTokens, effectiveOutputCap);
  const expandedContextOnLightMac = input.preferLargeContextOnLightMac === true && deviceClass === 'mac-light';
  const contextCapTokens = getContextCapFor(deviceClass, effectiveMode, expandedContextOnLightMac);
  const sourceBudgetTokens = getSourceBudgetForContextCap(contextCapTokens);
  const threadCap = computeThreadCap(
    input.hardware.logicalCores,
    deviceClass,
    effectiveMode,
    input.hardware.processingEngine,
  );
  const gpuLayerCapPercent = getGpuLayerCapPercent(deviceClass, effectiveMode);
  const gpuLayerCap = Math.max(
    effectiveMode === 'safest' ? 2 : 4,
    Math.min(input.modelLayerCount, Math.floor(input.modelLayerCount * gpuLayerCapPercent)),
  );

  const memoryVeryTight = memoryAssessment.veryTightAbsolute || memoryAssessment.veryTightRatio;
  const memoryBorderline = memoryAssessment.borderlineAbsolute || memoryAssessment.borderlineRatio;

  if (memoryVeryTight) {
    reasons.push(`Current free/reclaimable memory is very tight (${formatMb(freeMemoryMb)} free).`);
  } else if (memoryBorderline) {
    reasons.push(`Current free/reclaimable memory is borderline (${formatMb(freeMemoryMb)} free).`);
  }

  if (expandedContextOnLightMac) {
    reasons.push('Larger report context is enabled for this 8 GB Mac. Output limits stay the same.');
  }

  const shouldPreferCpuFallback =
    input.hardware.processingEngine !== 'cpu' &&
    effectiveMode === 'safest' &&
    memoryVeryTight &&
    (deviceClass === 'mac-light' || deviceClass === 'windows-integrated' || deviceClass === 'generic');

  const warningLevel: StabilityWarningLevel = memoryVeryTight || effectiveMode === 'safest'
    ? 'strong-warning'
    : (memoryBorderline || effectiveMode === 'safer' ? 'warning' : 'none');

  const shouldWarnBeforeGeneration = warningLevel !== 'none';
  const shouldWarnAboutTrimmedSources = effectiveMode !== 'normal';

  return {
    requestedMode: input.requestedMode,
    effectiveMode,
    deviceClass,
    requestedOutputTokens: input.requestedOutputTokens,
    effectiveOutputTokens,
    contextCapTokens,
    sourceBudgetTokens,
    threadCap,
    gpuLayerCapPercent,
    gpuLayerCap,
    oneHeavyGenerationAtATime: true,
    parallel: 1,
    warningLevel,
    shouldWarnBeforeGeneration,
    shouldWarnAboutTrimmedSources,
    shouldPreferCpuFallback,
    currentFreeMemoryMb: freeMemoryMb,
    currentTotalMemoryMb: totalMemoryMb,
    currentGpuFreeMemoryMb: pickPrimaryGpu(input.hardware)?.vram_free_mb,
    reasons,
    summary: buildDecisionSummary(effectiveMode, warningLevel, reasons),
  };
}

export function buildStabilityWarningMessage(decision: StabilityDecision): string {
  if (decision.warningLevel === 'strong-warning') {
    return `LocalScribe is currently using ${labelForMode(decision.effectiveMode)} mode on this device to avoid overloading your computer. You can switch back to Normal in Settings > Hardware > Stability Mode.`;
  }
  if (decision.warningLevel === 'warning') {
    return `LocalScribe is currently using ${labelForMode(decision.effectiveMode)} mode on this device to avoid overloading your computer. You can switch back to Normal for faster but riskier runs.`;
  }
  return '';
}

function chooseAutoMode(
  input: StabilityDecisionInput,
  deviceClass: StabilityDeviceClass,
  history: StabilityDeviceHistory,
  totalMemoryMb: number | undefined,
  freeMemoryMb: number | undefined,
  memoryAssessment: MemoryPressureAssessment,
  reasons: string[],
): EffectiveStabilityMode {
  if (memoryAssessment.veryTightAbsolute || memoryAssessment.veryTightRatio) {
    reasons.push('Auto escalated to Safest because current free/reclaimable memory is critically low.');
    return 'safest';
  }

  const recoveredBadEventCount = getRecoveredBadEventCount(history);
  const recoveredSevereEventCount = getRecoveredSevereEventCount(history, recoveredBadEventCount);
  let riskScore = 0;
  const isStudioTier = input.modelLayerCount >= 36;
  const requestedLongOutput = input.requestedOutputTokens > 8192;
  const borderlineSignalCount =
    Number(memoryAssessment.borderlineAbsolute) +
    Number(memoryAssessment.borderlineRatio);
  const cpuLoadRatio = input.hardware.cpuLoadRatio;
  const currentPressureElevated =
    borderlineSignalCount > 0 ||
    input.hardware.processingEngine === 'cpu' ||
    (typeof cpuLoadRatio === 'number' && cpuLoadRatio >= 0.8);
  const historyPenalty = adjustRecoveredHistoryForCurrentState(
    history,
    {
      recoveredBadEventCount,
      recoveredSevereEventCount,
    },
    {
      deviceClass,
      memoryAssessment,
      currentPressureElevated,
    },
  );
  const effectiveRecoveredBadEventCount = historyPenalty.recoveredBadEventCount;
  const effectiveRecoveredSevereEventCount = historyPenalty.recoveredSevereEventCount;
  const hasHealthyStableHistory =
    effectiveRecoveredBadEventCount === 0 &&
    effectiveRecoveredSevereEventCount === 0 &&
    history.stableRunCount >= 3 &&
    memoryAssessment.healthyBuffer;

  if (deviceClass === 'windows-integrated') {
    riskScore += 1;
    reasons.push('Auto keeps extra headroom on integrated or CPU-heavier Windows devices.');
  } else if (deviceClass === 'mac-light') {
    riskScore += 1;
    reasons.push('Auto keeps extra headroom on lighter unified-memory Macs.');
  } else if (deviceClass === 'generic') {
    riskScore += 1;
    reasons.push('Auto keeps extra headroom on this device class.');
  }

  if (
    deviceClass === 'mac-strong' &&
    typeof totalMemoryMb === 'number' &&
    totalMemoryMb >= 12_288 &&
      effectiveRecoveredBadEventCount === 0 &&
      effectiveRecoveredSevereEventCount === 0 &&
      memoryAssessment.healthyBuffer
  ) {
    riskScore -= 1;
    reasons.push(
      totalMemoryMb >= 16_384
        ? '16 GB+ unified memory with healthy current headroom lets Auto stay more permissive.'
        : 'Healthy current headroom lets this stronger Mac stay more permissive.'
    );
  }

  if (historyPenalty.reason) {
    reasons.push(historyPenalty.reason);
  }

  if (effectiveRecoveredSevereEventCount >= 2) {
    riskScore += 3;
    reasons.push('Auto remembered repeated severe instability events on this device.');
  } else if (effectiveRecoveredSevereEventCount === 1) {
    riskScore += 2;
    reasons.push('Auto remembered a prior severe instability event on this device.');
  } else if (effectiveRecoveredBadEventCount >= 2) {
    riskScore += 2;
    reasons.push('Auto remembered repeated bad generation events on this device.');
  } else if (effectiveRecoveredBadEventCount === 1) {
    riskScore += 1;
    reasons.push('Auto remembered a prior bad generation event on this device.');
  }

  if (effectiveRecoveredBadEventCount === 0 && effectiveRecoveredSevereEventCount === 0 && memoryAssessment.healthyBuffer) {
    if (history.stableRunCount >= 8) {
      riskScore -= 2;
      reasons.push('Repeated stable runs on this device let Auto stay more permissive when memory is healthy.');
    } else if (history.stableRunCount >= 3) {
      riskScore -= 1;
      reasons.push('Prior stable runs on this device support Normal when memory is healthy.');
    }
  }

  if (
    (history.badEventCount > effectiveRecoveredBadEventCount || history.severeEventCount > effectiveRecoveredSevereEventCount) &&
    history.stableRunCount >= 3
  ) {
    reasons.push('Recent stable runs are letting Auto gradually relax back toward Normal on this device.');
  }

  if (borderlineSignalCount >= 2) {
    riskScore += 2;
    reasons.push('Auto escalated because current free/reclaimable memory looks borderline by both absolute and relative headroom.');
  } else if (borderlineSignalCount === 1) {
    riskScore += 1;
    reasons.push('Auto escalated because current free/reclaimable memory looks somewhat tight for this run.');
  }

  if (typeof cpuLoadRatio === 'number') {
    if (cpuLoadRatio >= 1.1) {
      riskScore += 2;
      reasons.push('Auto escalated because the system is already under very heavy CPU load.');
    } else if (cpuLoadRatio >= 0.8) {
      riskScore += 1;
      reasons.push('Auto escalated because the system is already under elevated CPU load.');
    }
  }

  if (
    isStudioTier &&
    (
      (deviceClass === 'mac-light' && !hasHealthyStableHistory) ||
      deviceClass === 'windows-integrated' ||
      input.hardware.processingEngine === 'cpu' ||
      borderlineSignalCount > 0 ||
      (typeof cpuLoadRatio === 'number' && cpuLoadRatio >= 0.8)
    )
  ) {
    riskScore += 1;
    reasons.push('Studio-tier generation adds more runtime pressure on this device state.');
  }

  if (
    requestedLongOutput &&
    (
      borderlineSignalCount > 0 ||
      deviceClass === 'mac-light' ||
      input.hardware.processingEngine === 'cpu' ||
      effectiveRecoveredBadEventCount > 0 ||
      effectiveRecoveredSevereEventCount > 0
    )
  ) {
    riskScore += 1;
    reasons.push('Longer output requests add generation-time pressure.');
  }

  if (input.hardware.processingEngine === 'cpu' && (isStudioTier || requestedLongOutput)) {
    riskScore += 1;
    reasons.push('CPU mode is more sensitive to longer Studio runs.');
  }

  const mode: EffectiveStabilityMode =
    riskScore >= 4 ? 'safest'
      : riskScore >= 1 ? 'safer'
        : 'normal';

  if (mode === 'normal' && reasons.length === 0) {
    reasons.push('Auto selected Normal because this device currently looks healthy for the requested run.');
  }

  return mode;
}

function getRecoveredBadEventCount(history: StabilityDeviceHistory): number {
  const recovered = history.badEventCount - Math.floor(history.stableRunCount / 3);
  return Math.max(0, recovered);
}

function getRecoveredSevereEventCount(
  history: StabilityDeviceHistory,
  recoveredBadEventCount: number,
): number {
  const recovered = history.severeEventCount - Math.floor(history.stableRunCount / 5);
  return Math.max(0, Math.min(recoveredBadEventCount, recovered));
}

function adjustRecoveredHistoryForCurrentState(
  history: StabilityDeviceHistory,
  recovered: {
    recoveredBadEventCount: number;
    recoveredSevereEventCount: number;
  },
  context: {
    deviceClass: StabilityDeviceClass;
    memoryAssessment: MemoryPressureAssessment;
    currentPressureElevated: boolean;
  },
): {
  recoveredBadEventCount: number;
  recoveredSevereEventCount: number;
  reason?: string;
} {
  const historyAgeMs = getHistoryAgeMs(history.lastBadEventAt);
  const hasHistory = recovered.recoveredBadEventCount > 0 || recovered.recoveredSevereEventCount > 0;
  if (!hasHistory) {
    return {
      ...recovered,
    };
  }

  if (typeof historyAgeMs !== 'number') {
    return {
      ...recovered,
    };
  }

  const fullPenaltyMs = 3 * 24 * 60 * 60 * 1000;
  const stalePenaltyMs = 7 * 24 * 60 * 60 * 1000;
  if (historyAgeMs < fullPenaltyMs) {
    return {
      ...recovered,
    };
  }

  if (historyAgeMs < stalePenaltyMs) {
    if (history.stableRunCount < 3) {
      return {
        ...recovered,
      };
    }

    return {
      recoveredBadEventCount: Math.min(1, recovered.recoveredBadEventCount),
      recoveredSevereEventCount: Math.min(1, recovered.recoveredSevereEventCount),
      reason: 'Older instability history is carrying less weight while this device settles back down.',
    };
  }

  if (
    context.deviceClass === 'mac-strong' &&
    !context.currentPressureElevated &&
    !context.memoryAssessment.veryTightAbsolute &&
    !context.memoryAssessment.veryTightRatio
  ) {
    return {
      recoveredBadEventCount: 0,
      recoveredSevereEventCount: 0,
      reason: 'Older instability history is not blocking Normal on this stronger device while current memory/load look workable.',
    };
  }

  return {
    recoveredBadEventCount: Math.min(1, recovered.recoveredBadEventCount),
    recoveredSevereEventCount: 0,
    reason: 'Older instability history is acting only as a light tie-breaker because current pressure is still elevated.',
  };
}

function getHistoryAgeMs(lastBadEventAt?: string): number | undefined {
  if (!lastBadEventAt) return undefined;
  const ts = Date.parse(lastBadEventAt);
  if (!Number.isFinite(ts)) return undefined;
  return Math.max(0, Date.now() - ts);
}

function getContextCapFor(
  deviceClass: StabilityDeviceClass,
  mode: EffectiveStabilityMode,
  expandedContextOnLightMac = false,
): number {
  if (deviceClass === 'windows-discrete') {
    return DISCRETE_GPU_TOKENS[mode];
  }
  if (deviceClass === 'mac-strong') {
    return STRONG_MAC_TOKENS[mode];
  }
  if (deviceClass === 'mac-light' && expandedContextOnLightMac) {
    return STRONG_MAC_TOKENS[mode];
  }
  return LIGHT_OR_INTEGRATED_TOKENS[mode];
}

function getSourceBudgetForContextCap(ctxCap: number): number {
  return SOURCE_BUDGET_BY_CTX[ctxCap] || 5000;
}

function computeThreadCap(
  logicalCores: number,
  deviceClass: StabilityDeviceClass,
  mode: EffectiveStabilityMode,
  processingEngine: StabilityHardwareSnapshot['processingEngine'],
): number {
  const safeCores = Math.max(2, logicalCores || getLogicalCores());
  if (processingEngine === 'cpu' && mode === 'normal' && safeCores >= 8) {
    return Math.max(2, safeCores - 1);
  }
  const isStrongMac = deviceClass === 'mac-strong';
  if (mode === 'normal') {
    if (isStrongMac) {
      return Math.min(10, Math.max(6, Math.floor(safeCores * 0.75)));
    }
    return Math.min(8, Math.max(4, Math.floor(safeCores * 0.5)));
  }
  if (mode === 'safer') {
    if (isStrongMac) {
      return Math.min(8, Math.max(5, Math.floor(safeCores * 0.5)));
    }
    return Math.min(6, Math.max(3, Math.floor(safeCores * 0.35)));
  }
  if (isStrongMac) {
    return Math.min(6, Math.max(4, Math.floor(safeCores * 0.35)));
  }
  return Math.min(4, Math.max(2, Math.floor(safeCores * 0.25)));
}

function getGpuLayerCapPercent(
  deviceClass: StabilityDeviceClass,
  mode: EffectiveStabilityMode,
): number {
  if (deviceClass === 'windows-discrete') {
    return DISCRETE_GPU_LAYER_CAP_PERCENT[mode];
  }
  if (deviceClass === 'mac-strong') {
    return STRONG_MAC_GPU_LAYER_CAP_PERCENT[mode];
  }
  if (deviceClass === 'mac-light') {
    return LIGHT_MAC_GPU_LAYER_CAP_PERCENT[mode];
  }
  return INTEGRATED_GPU_LAYER_CAP_PERCENT[mode];
}

function pickPrimaryGpu(snapshot: StabilityHardwareSnapshot): StabilityGpuDevice | null {
  const devices = Array.isArray(snapshot.gpuDevices) ? snapshot.gpuDevices : [];
  if (devices.length === 0) return null;

  if (snapshot.selectedGpuDevice) {
    const selected = devices.find((device) => device.id === snapshot.selectedGpuDevice);
    if (selected) return selected;
  }

  return [...devices].sort((a, b) => {
    const totalDelta = Number(b.vram_total_mb || 0) - Number(a.vram_total_mb || 0);
    if (totalDelta !== 0) return totalDelta;
    return Number(b.vram_free_mb || 0) - Number(a.vram_free_mb || 0);
  })[0] || null;
}

function isDiscreteGpuSnapshot(snapshot: StabilityHardwareSnapshot): boolean {
  const gpu = pickPrimaryGpu(snapshot);
  if (!gpu) return false;
  const name = gpu.name.toLowerCase();
  return (
    name.includes('nvidia') ||
    name.includes('geforce') ||
    name.includes('rtx') ||
    name.includes('quadro') ||
    name.includes('radeon rx') ||
    name.includes('radeon pro') ||
    name.includes('arc a') ||
    name.includes('arc pro')
  );
}

function isBorderlineMemory(
  deviceClass: StabilityDeviceClass,
  freeMemoryMb: number,
  freeRatio?: number,
): boolean {
  const thresholds = getMemoryThresholds(deviceClass);
  return freeMemoryMb < thresholds.borderlineMb
    || (typeof freeRatio === 'number' && freeRatio < thresholds.borderlineRatio);
}

function isVeryTightMemory(
  deviceClass: StabilityDeviceClass,
  freeMemoryMb: number,
  freeRatio?: number,
): boolean {
  const thresholds = getMemoryThresholds(deviceClass);
  return freeMemoryMb < thresholds.veryTightMb
    || (typeof freeRatio === 'number' && freeRatio < thresholds.veryTightRatio);
}

function labelForMode(mode: EffectiveStabilityMode): string {
  if (mode === 'safest') return 'Safest';
  if (mode === 'safer') return 'Safer';
  return 'Normal';
}

function labelForDeviceClass(deviceClass: StabilityDeviceClass): string {
  switch (deviceClass) {
    case 'mac-light':
      return 'a lighter Mac unified-memory device';
    case 'mac-strong':
      return 'a stronger Mac unified-memory device';
    case 'windows-discrete':
      return 'a Windows discrete-GPU device';
    case 'windows-integrated':
      return 'a Windows integrated/CPU-heavy device';
    default:
      return 'this device class';
  }
}

function buildDecisionSummary(
  mode: EffectiveStabilityMode,
  warningLevel: StabilityWarningLevel,
  reasons: string[],
): string {
  const prefix = warningLevel === 'strong-warning'
    ? `${labelForMode(mode)} selected with a stronger warning.`
    : `${labelForMode(mode)} selected.`;
  return [prefix, ...reasons].join(' ');
}

function maxMode(
  left: EffectiveStabilityMode,
  right: EffectiveStabilityMode,
): EffectiveStabilityMode {
  return EFFECTIVE_MODE_RANK[left] >= EFFECTIVE_MODE_RANK[right] ? left : right;
}

export function isMoreConservativeMode(
  next: EffectiveStabilityMode,
  current: EffectiveStabilityMode,
): boolean {
  return EFFECTIVE_MODE_RANK[next] > EFFECTIVE_MODE_RANK[current];
}

export function shouldHoldAutoRuntimeDowngrade(options: {
  currentMode: EffectiveStabilityMode;
  recommendedMode: EffectiveStabilityMode;
  observedCount: number;
  requiredCount: number;
}): boolean {
  const { currentMode, recommendedMode, observedCount, requiredCount } = options;
  if (recommendedMode === 'safest') {
    return false;
  }
  if (!isMoreConservativeMode(recommendedMode, currentMode)) {
    return false;
  }
  return observedCount < requiredCount;
}

function normalizeHardwareKey(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
}

function getLogicalCores(): number {
  if (typeof navigator === 'undefined') return 4;
  return Math.max(2, navigator.hardwareConcurrency || 4);
}

function assessMemoryPressure(
  deviceClass: StabilityDeviceClass,
  freeMemoryMb: number | undefined,
  freeRatio: number | undefined,
): MemoryPressureAssessment {
  if (typeof freeMemoryMb !== 'number') {
    return {
      borderlineAbsolute: false,
      borderlineRatio: false,
      veryTightAbsolute: false,
      veryTightRatio: false,
      healthyBuffer: false,
    };
  }

  const thresholds = getMemoryThresholds(deviceClass);
  const borderlineAbsolute = freeMemoryMb < thresholds.borderlineMb;
  const borderlineRatio = typeof freeRatio === 'number' && freeRatio < thresholds.borderlineRatio;
  const veryTightAbsolute = freeMemoryMb < thresholds.veryTightMb;
  const veryTightRatio = typeof freeRatio === 'number' && freeRatio < thresholds.veryTightRatio;
  const healthyBuffer = freeMemoryMb >= thresholds.healthyMb
    && (typeof freeRatio !== 'number' || freeRatio >= thresholds.healthyRatio);

  return {
    borderlineAbsolute,
    borderlineRatio,
    veryTightAbsolute,
    veryTightRatio,
    healthyBuffer,
  };
}

function getMemoryThresholds(deviceClass: StabilityDeviceClass): {
  borderlineMb: number;
  borderlineRatio: number;
  veryTightMb: number;
  veryTightRatio: number;
  healthyMb: number;
  healthyRatio: number;
} {
  if (deviceClass === 'mac-light') {
    return {
      borderlineMb: 3200,
      borderlineRatio: 0.30,
      veryTightMb: 2000,
      veryTightRatio: 0.18,
      healthyMb: 4200,
      healthyRatio: 0.38,
    };
  }
  if (deviceClass === 'mac-strong') {
    return {
      borderlineMb: 3000,
      borderlineRatio: 0.18,
      veryTightMb: 2200,
      veryTightRatio: 0.12,
      healthyMb: 5000,
      healthyRatio: 0.28,
    };
  }
  if (deviceClass === 'windows-discrete') {
    return {
      borderlineMb: 2800,
      borderlineRatio: 0.18,
      veryTightMb: 1800,
      veryTightRatio: 0.12,
      healthyMb: 4200,
      healthyRatio: 0.24,
    };
  }
  return {
    borderlineMb: 3000,
    borderlineRatio: 0.22,
    veryTightMb: 1800,
    veryTightRatio: 0.16,
    healthyMb: 4000,
    healthyRatio: 0.26,
  };
}

function formatMb(value?: number): string {
  if (typeof value !== 'number' || !Number.isFinite(value)) return 'unknown';
  return `${Math.round(value).toLocaleString()} MB`;
}
