import { invoke } from '@tauri-apps/api/core';
import { ask, message } from '@tauri-apps/plugin-dialog';

export class MemoryHeadroomCancelledError extends Error {
  constructor() {
    super('Generation cancelled at the memory warning.');
    this.name = 'MemoryHeadroomCancelledError';
  }
}

export interface MemorySnapshot {
  free_memory_mb: number | null; // Available/reclaimable memory, not literal free pages.
  memory_pressure_level?: number | null; // macOS sysctl: 1 normal, 2 warning, 4 critical.
  commit_available_mb?: number | null;
  total_memory_mb?: number | null; // Installed physical memory (get_system_hardware_info).
}

/** Extra check for a model the clinician chose. The recommended model never passes this. */
export interface ModelSizeCheck {
  /** File size in MB, or null when it could not be read. */
  modelSizeMb: number | null;
  /** Context length (tokens) the app will ask the runtime for. Used for the KV-cache allowance. */
  contextTokens: number;
  /** Memory the currently running model gives back when it is stopped for this load. */
  releasableMb?: number;
  /** True when a model is running now, so "Cancel" keeps it. Only changes button wording. */
  hasRunningModel?: boolean;
  /** What the model is for. Only changes the wording of the warning. */
  purpose?: 'drafting' | 'dictation';
}

export type ModelFit = 'fits' | 'tight' | 'too_large' | 'unknown';

export interface ModelFitResult {
  fit: ModelFit;
  requiredMb?: number;
  availableMb?: number;
  totalMb?: number;
  pressure?: boolean;
}

/**
 * Memory a model needs, deliberately leaning high:
 *   file size x 1.10            weights plus runtime copies/alignment
 * + KV cache                    contextTokens x min(0.0625 MB x file size in GB, 0.5 MB)  (f16 K+V. 0.5 MB/token is
 *                               a 7B model without grouped-query attention, above what current models need; the
 *                               per-GB scaling covers small and mid-size models, the cap keeps huge files sane)
 * + 512 MB                      compute buffers and the runtime process
 * Unknown architectures cannot be read from the file name, so size is used as the stand-in for layer/width.
 */
export function estimateModelRequiredMb(fileSizeMb: number, contextTokens: number): number {
  const kvMb = Math.max(0, contextTokens) * Math.min(0.0625 * (fileSizeMb / 1024), 0.5);
  return Math.ceil(fileSizeMb * 1.10 + kvMb + 512);
}

/** Share of available memory a model may use and still be called "Should fit" (leaves a margin for the OS). */
const FIT_MARGIN = 0.9;

export function classifyModelFit(snapshot: MemorySnapshot, check: ModelSizeCheck): ModelFitResult {
  if (check.modelSizeMb == null || !(check.modelSizeMb > 0)) return { fit: 'unknown' };
  const requiredMb = estimateModelRequiredMb(check.modelSizeMb, check.contextTokens);
  const totalMb = snapshot.total_memory_mb ?? undefined;
  const release = Math.max(0, check.releasableMb ?? 0);
  // Available is the smaller of free (reclaimable) memory and, on Windows, commit headroom; the running model's memory is given back.
  const candidates = [snapshot.free_memory_mb, snapshot.commit_available_mb].filter((v): v is number => typeof v === 'number');
  const availableMb = candidates.length ? Math.min(...candidates) + release : undefined;
  const pressure = (snapshot.memory_pressure_level ?? 1) >= 2;
  const base = { requiredMb, availableMb, totalMb, pressure };
  if (totalMb != null && totalMb > 0 && requiredMb > totalMb) return { fit: 'too_large', ...base };
  if (availableMb == null) return { fit: 'unknown', ...base }; // never claim a chosen model fits without a reading
  if (requiredMb > availableMb * FIT_MARGIN || pressure) return { fit: 'tight', ...base };
  return { fit: 'fits', ...base };
}

export const MODEL_FIT_LABELS: Record<ModelFit, string> = {
  fits: 'Should fit',
  tight: 'Tight on this computer',
  too_large: "Larger than this computer's memory",
  unknown: 'Size unknown',
};

/** Label for one listed model. Says which half of the check is missing when it could not be completed. */
export function modelFitLabel(result: ModelFitResult): string {
  return result.fit === 'unknown' && result.requiredMb != null ? 'Memory could not be checked' : MODEL_FIT_LABELS[result.fit];
}

const gb = (mb: number | undefined) => (mb == null ? 'unknown' : `${(mb / 1024).toFixed(1)} GB`);

export function describeModelFit(result: ModelFitResult, purpose: 'drafting' | 'dictation' = 'drafting'): { title: string; body: string } {
  const work = purpose === 'dictation' ? 'Dictation' : 'Drafts';
  const nums = `This model needs about ${gb(result.requiredMb)}. About ${gb(result.availableMb)} is available of ${gb(result.totalMb)} total.`;
  if (result.fit === 'too_large') {
    return {
      title: "Larger than this computer's memory",
      body: `${nums} Loading it will probably fail or freeze this computer. Save any unsaved work first. A smaller model is the safer choice.`,
    };
  }
  if (result.fit === 'tight') {
    return {
      title: 'Tight on this computer',
      body: `${nums} ${work} may be slow and other apps may slow down. You can close other apps first, or choose a smaller model.`,
    };
  }
  if (result.requiredMb != null) {
    return {
      title: 'Memory could not be checked',
      body: `This model needs about ${gb(result.requiredMb)}. LocalScribe could not read how much memory is available, so it cannot tell whether the model will fit. If it does not fit, loading may fail or freeze this computer. Save any unsaved work first.`,
    };
  }
  return {
    title: 'Model size could not be checked',
    body: "LocalScribe could not read this model file's size, so it cannot tell whether it will fit in memory. " +
      `${work} may be slow or the computer may slow down. Closing other apps first is recommended.`,
  };
}

export function classifyMemoryHeadroom(snapshot: MemorySnapshot, phase: 'load' | 'generate' | 'picture'): 'normal' | 'low' | 'critical' {
  const available = snapshot.free_memory_mb;
  const commit = snapshot.commit_available_mb;
  // Only an extremely small absolute margin blocks. Pressure alone remains advisory.
  if ((available != null && available < 128) || (commit != null && commit < 128)) return 'critical';
  if ((snapshot.memory_pressure_level ?? 1) >= 2
    || (available != null && available < (phase === 'generate' ? 1536 : 3072))
    || (commit != null && commit < (phase === 'generate' ? 1536 : 3072))) return 'low';
  return 'normal';
}

let pending: { key: string; result: Promise<boolean> } | null = null;
export async function checkMemoryHeadroom(phase: 'load' | 'generate' | 'picture', modelCheck?: ModelSizeCheck): Promise<boolean> {
  // A double click shares one answer. A different question waits its turn and gets its own.
  const key = JSON.stringify([phase, modelCheck ?? null]);
  while (pending && pending.key !== key) await pending.result.catch(() => undefined);
  if (pending) return pending.result;
  const result = (async () => {
    let snapshot: MemorySnapshot;
    try { snapshot = await invoke<MemorySnapshot>('get_system_hardware_info'); }
    catch {
      // Unsupported probes must not prevent offline drafting, but a chosen model still gets a warning.
      if (modelCheck && phase === 'load') return checkChosenModel({ free_memory_mb: null }, modelCheck);
      return true;
    }
    if (modelCheck && phase === 'load') return checkChosenModel(snapshot, modelCheck);
    const level = classifyMemoryHeadroom(snapshot, phase);
    if (level === 'normal') return true;
    if (level === 'critical') {
      await message('Very little memory headroom remains. Close browser tabs or other large apps, then try again.',
        { title: 'Critically low memory available', kind: 'warning' });
      return false;
    }
    return ask(`LocalScribe may run slowly or become unstable with other apps open. Closing browser tabs or other large apps is recommended before ${phase === 'load' ? 'loading the model' : phase === 'picture' ? 'reading this picture' : 'generating this document'}.`,
      { title: 'Low memory available', kind: 'warning', okLabel: 'Continue anyway', cancelLabel: 'Cancel' });
  })();
  const mine = { key, result };
  pending = mine;
  try { return await result; } finally { if (pending === mine) pending = null; }
}

async function checkChosenModel(snapshot: MemorySnapshot, check: ModelSizeCheck): Promise<boolean> {
  // The existing catastrophic stop (<128 MB) applies to every model, on the raw probe.
  if (classifyMemoryHeadroom(snapshot, 'load') === 'critical') {
    await message('Very little memory headroom remains. Close browser tabs or other large apps, then try again.',
      { title: 'Critically low memory available', kind: 'warning' });
    return false;
  }
  const result = classifyModelFit(snapshot, check);
  if (result.fit === 'fits') return true;
  const { title, body } = describeModelFit(result, check.purpose);
  // The default (cancel) answer keeps the current model; loading needs an explicit "Load anyway".
  return ask(body, {
    title, kind: 'warning', okLabel: check.purpose === 'dictation' ? 'Use anyway' : 'Load anyway',
    cancelLabel: check.hasRunningModel ? 'Keep current model' : 'Cancel',
  });
}
