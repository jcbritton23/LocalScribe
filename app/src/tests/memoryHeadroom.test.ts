import { beforeEach, describe, expect, it, vi } from 'vitest';
vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));
vi.mock('@tauri-apps/plugin-dialog', () => ({ ask: vi.fn(), message: vi.fn() }));
import { invoke } from '@tauri-apps/api/core';
import { ask, message } from '@tauri-apps/plugin-dialog';
import { checkMemoryHeadroom, classifyMemoryHeadroom, classifyModelFit, estimateModelRequiredMb } from '../services/memoryHeadroom';

describe('live memory warnings', () => {
  beforeEach(() => vi.resetAllMocks());
  it('uses available headroom without requiring installed RAM', () => {
    expect(classifyMemoryHeadroom({ free_memory_mb: 4096 }, 'load')).toBe('normal');
    expect(classifyMemoryHeadroom({ free_memory_mb: 2000 }, 'load')).toBe('low');
    expect(classifyMemoryHeadroom({ free_memory_mb: 2000 }, 'generate')).toBe('normal');
  });
  it('warns for macOS pressure even with reclaimable pages', () => {
    expect(classifyMemoryHeadroom({ free_memory_mb: 5000, memory_pressure_level: 4 }, 'generate')).toBe('low');
  });
  it('checks Windows commit limits independently of physical memory', () => {
    expect(classifyMemoryHeadroom({ free_memory_mb: 8000, commit_available_mb: 1000 }, 'generate')).toBe('low');
    expect(classifyMemoryHeadroom({ free_memory_mb: 8000, commit_available_mb: 100 }, 'load')).toBe('critical');
  });
  it('blocks only the catastrophic threshold', async () => {
    vi.mocked(invoke).mockResolvedValue({ free_memory_mb: 127 });
    expect(await checkMemoryHeadroom('generate')).toBe(false);
    expect(message).toHaveBeenCalledOnce();
    expect(ask).not.toHaveBeenCalled();
  });
  it('honors both continue and cancel, with a fresh probe each time', async () => {
    vi.mocked(invoke).mockResolvedValue({ free_memory_mb: 1000 });
    vi.mocked(ask).mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    expect(await checkMemoryHeadroom('load')).toBe(true);
    expect(await checkMemoryHeadroom('generate')).toBe(false);
    expect(invoke).toHaveBeenCalledTimes(2);
  });
  it('does not block when the OS probe is unavailable', async () => {
    vi.mocked(invoke).mockRejectedValue(new Error('unavailable'));
    expect(await checkMemoryHeadroom('load')).toBe(true);
    expect(ask).not.toHaveBeenCalled();
  });
});

describe('size-aware check for models the clinician chose', () => {
  beforeEach(() => vi.resetAllMocks());
  const ctx = 8192;
  const roomy = { free_memory_mb: 12000, total_memory_mb: 16384 };
  it('keeps the recommended model path unchanged (no size argument)', async () => {
    vi.mocked(invoke).mockResolvedValue({ free_memory_mb: 4096, total_memory_mb: 8192 });
    expect(await checkMemoryHeadroom('load')).toBe(true);
    expect(ask).not.toHaveBeenCalled();
    expect(message).not.toHaveBeenCalled();
    vi.mocked(invoke).mockResolvedValue({ free_memory_mb: 2000, total_memory_mb: 8192 });
    vi.mocked(ask).mockResolvedValue(true);
    await checkMemoryHeadroom('load');
    expect(vi.mocked(ask).mock.calls[0][1]).toMatchObject({ okLabel: 'Continue anyway' }); // today's dialog
  });
  it('estimates file size x1.10 + KV (ctx x min(0.0625 MB x GB, 0.5 MB)) + 512 MB, rounded up', () => {
    expect(estimateModelRequiredMb(4096, 8192)).toBe(Math.ceil(4096 * 1.1 + 8192 * 0.0625 * 4 + 512));
    expect(estimateModelRequiredMb(1024, 0)).toBe(Math.ceil(1024 * 1.1 + 512));
    expect(estimateModelRequiredMb(42000, 16384)).toBe(Math.ceil(42000 * 1.1 + 16384 * 0.5 + 512)); // KV per token is capped
  });
  it('classifies at the boundaries', () => {
    const need = estimateModelRequiredMb(4096, ctx); // 7065 MB
    const at = (free: number, total = 16384) => classifyModelFit({ free_memory_mb: free, total_memory_mb: total }, { modelSizeMb: 4096, contextTokens: ctx }).fit;
    expect(at(Math.ceil(need / 0.9))).toBe('fits');
    expect(at(Math.ceil(need / 0.9) - 2)).toBe('tight');
    expect(at(100000, need)).toBe('fits');
    expect(at(100000, need - 1)).toBe('too_large');
    expect(classifyModelFit(roomy, { modelSizeMb: null, contextTokens: ctx }).fit).toBe('unknown');
    expect(classifyModelFit(roomy, { modelSizeMb: 0, contextTokens: ctx }).fit).toBe('unknown');
  });
  it('is tight under memory pressure, uses the lower of free and Windows commit memory, and counts released memory', () => {
    expect(classifyModelFit({ ...roomy, memory_pressure_level: 2 }, { modelSizeMb: 2000, contextTokens: ctx }).fit).toBe('tight');
    expect(classifyModelFit({ ...roomy, commit_available_mb: 3000 }, { modelSizeMb: 2000, contextTokens: ctx }).fit).toBe('tight');
    const lowFree = { free_memory_mb: 3000, total_memory_mb: 16384 };
    expect(classifyModelFit(lowFree, { modelSizeMb: 5000, contextTokens: ctx }).fit).toBe('tight');
    expect(classifyModelFit(lowFree, { modelSizeMb: 5000, contextTokens: ctx, releasableMb: 9000 }).fit).toBe('fits');
  });
  it('loads a model that should fit without any dialog', async () => {
    vi.mocked(invoke).mockResolvedValue(roomy);
    expect(await checkMemoryHeadroom('load', { modelSizeMb: 2000, contextTokens: ctx })).toBe(true);
    expect(ask).not.toHaveBeenCalled();
    expect(message).not.toHaveBeenCalled();
  });
  it('asks with real numbers when tight; cancel keeps the running model, Load anyway proceeds', async () => {
    vi.mocked(invoke).mockResolvedValue({ free_memory_mb: 5000, total_memory_mb: 16384 });
    vi.mocked(ask).mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    const check = { modelSizeMb: 4096, contextTokens: ctx, hasRunningModel: true };
    expect(await checkMemoryHeadroom('load', check)).toBe(false);
    expect(await checkMemoryHeadroom('load', check)).toBe(true);
    const [body, opts] = vi.mocked(ask).mock.calls[0];
    expect(body).toContain('needs about 6.9 GB');
    expect(body).toContain('4.9 GB is available of 16.0 GB total');
    expect(body).toContain('slow');
    expect(body).toContain('choose a smaller model');
    expect(opts).toMatchObject({ title: 'Tight on this computer', okLabel: 'Load anyway', cancelLabel: 'Keep current model' });
    expect(ask).toHaveBeenCalledTimes(2);
  });
  it('gives a stronger warning, not a refusal, when larger than total memory', async () => {
    vi.mocked(invoke).mockResolvedValue({ free_memory_mb: 12000, total_memory_mb: 16384 });
    vi.mocked(ask).mockResolvedValueOnce(true);
    expect(await checkMemoryHeadroom('load', { modelSizeMb: 20000, contextTokens: ctx })).toBe(true); // user chose Load anyway
    const [body, opts] = vi.mocked(ask).mock.calls[0];
    expect(opts).toMatchObject({ title: "Larger than this computer's memory", okLabel: 'Load anyway', cancelLabel: 'Cancel' });
    expect(body).toContain('probably fail or freeze');
    expect(body).toContain('Save any unsaved work');
    expect(message).not.toHaveBeenCalled();
    vi.mocked(ask).mockResolvedValueOnce(false);
    expect(await checkMemoryHeadroom('load', { modelSizeMb: 20000, contextTokens: ctx })).toBe(false);
  });
  it('says an unknown size could not be checked and lets the user decide', async () => {
    vi.mocked(invoke).mockResolvedValue(roomy);
    vi.mocked(ask).mockResolvedValue(false);
    expect(await checkMemoryHeadroom('load', { modelSizeMb: null, contextTokens: ctx })).toBe(false);
    expect(vi.mocked(ask).mock.calls[0][0]).toContain('could not read this model file');
    expect(vi.mocked(ask).mock.calls[0][1]).toMatchObject({ title: 'Model size could not be checked' });
  });
  it('still stops below 128 MB for every model, without offering Load anyway', async () => {
    vi.mocked(invoke).mockResolvedValue({ free_memory_mb: 100, total_memory_mb: 16384 });
    expect(await checkMemoryHeadroom('load', { modelSizeMb: 500, contextTokens: ctx })).toBe(false);
    expect(message).toHaveBeenCalledOnce();
    expect(ask).not.toHaveBeenCalled();
  });
  it('warns about a chosen model when memory cannot be read, and lets the user decide', async () => {
    vi.mocked(ask).mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    vi.mocked(invoke).mockRejectedValueOnce(new Error('x')).mockResolvedValueOnce({ free_memory_mb: null });
    const check = { modelSizeMb: 20000, contextTokens: ctx };
    expect(await checkMemoryHeadroom('load', check)).toBe(false);
    expect(await checkMemoryHeadroom('load', check)).toBe(true);
    for (const [body, opts] of vi.mocked(ask).mock.calls) {
      expect(body).toContain('could not read how much memory is available');
      expect(opts).toMatchObject({ title: 'Memory could not be checked', okLabel: 'Load anyway' });
    }
  });
  it('still loads the recommended model when memory cannot be read', async () => {
    vi.mocked(invoke).mockRejectedValue(new Error('x'));
    expect(await checkMemoryHeadroom('load')).toBe(true);
    expect(ask).not.toHaveBeenCalled();
  });
});
