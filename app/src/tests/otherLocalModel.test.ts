import { beforeEach, describe, expect, it, vi } from 'vitest';
import { checkMemoryHeadroom } from '../services/memoryHeadroom';

const h = vi.hoisted(() => {
  const storage = new Map<string, string>();
  (globalThis as any).localStorage = {
    getItem: (k: string) => (storage.has(k) ? storage.get(k)! : null),
    setItem: (k: string, v: string) => { storage.set(k, String(v)); },
    removeItem: (k: string) => { storage.delete(k); },
    clear: () => storage.clear(),
  };
  return {
    storage,
    headroomOk: { value: true },
    loadCalls: [] as string[],
    loadHandler: { fn: (_path: string): void => undefined },
    queue: { activeJob: null as object | null },
    inventory: { legacy_models: [] as any[], replacement_available: true },
    scanned: [] as any[],
  };
});

vi.mock('@tauri-apps/api/core', () => ({
  invoke: vi.fn(async (cmd: string, args?: any) => {
    if (cmd === 'load_llm_model') { h.loadCalls.push(args.path); return h.loadHandler.fn(args.path); }
    if (cmd === 'get_system_hardware_info') return { logical_cpu_count: 8, free_memory_mb: 16000, total_memory_mb: 32000 };
    if (cmd === 'scan_models') return h.scanned;
    if (cmd === 'list_gpu_devices') return [];
    return null;
  }),
}));
vi.mock('../services/memoryHeadroom', async (orig) => ({
  ...(await orig<typeof import('../services/memoryHeadroom')>()),
  checkMemoryHeadroom: vi.fn(async () => h.headroomOk.value),
}));
vi.mock('../stores/generationQueueStore', () => ({ generationQueueStore: h.queue }));
vi.mock('../stores/styleCardsStore', () => ({ styleCardsStore: { applyModelDefaultsIfUnset: vi.fn() } }));
vi.mock('../stores/licenseStore', () => ({ licenseStore: { canUseFeature: () => true } }));
vi.mock('../stores/troubleshootingStore', () => ({ troubleshootingStore: { addEvent: vi.fn() } }));
vi.mock('../lib/api/attachments', () => ({
  sidecarFetch: vi.fn(async () => ({ ok: true, json: async () => h.inventory })),
  waitForAttachmentsSidecarReady: vi.fn(),
}));
vi.mock('../stores/settingsStore', () => ({
  settingsStore: {
    isLoaded: true,
    getSetting: (_k: string, d: unknown) => d,
    getStabilityMode: () => 'normal',
    getStabilityDeviceHistory: () => null,
    getLegacySettings: () => ({}),
    getUnifiedSettings: () => ({}),
  },
}));

const RECOMMENDED = { name: 'Qwen3.5-4B-IQ3_XXS.gguf', path: '/Apps/LocalScribe/models/Qwen3.5-4B-IQ3_XXS.gguf', size_mb: 1900 };
const OTHER = { name: 'Llama-3.2-3B-Instruct-Q4_K_M.gguf', path: '/Users/clin/Downloads/Llama-3.2-3B-Instruct-Q4_K_M.gguf', size_mb: 2000 };
const OTHER_B = { name: 'Phi-4-mini.gguf', path: 'C:\\Models\\Phi-4-mini.gguf', size_mb: 2400 };
const CUSTOM_KEY = 'localscribe_custom_model_v1';

async function freshStore() {
  vi.resetModules();
  const mod = await import('../stores/modelSettingsStore');
  const store = mod.modelSettingsStore;
  store.availableModels = [{ ...RECOMMENDED }];
  store.currentModel = { ...RECOMMENDED };
  store.status = 'ready';
  return store;
}

beforeEach(() => {
  h.storage.clear();
  h.headroomOk.value = true;
  h.loadCalls.length = 0;
  h.loadHandler.fn = () => undefined;
  h.queue.activeJob = null;
  h.scanned = [];
  vi.mocked(checkMemoryHeadroom).mockReset();
  vi.mocked(checkMemoryHeadroom).mockImplementation(async () => h.headroomOk.value);
  h.inventory = { legacy_models: [], replacement_available: true };
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});

describe('choosing another local model', () => {
  it('loads it, shows its real name, and remembers it across a restart', async () => {
    const store = await freshStore();
    expect(store.activeModelLabel).toBe('Qwen 3.5 4B (IQ3_XXS)');
    expect(await store.selectOtherModel(OTHER)).toBe(true);
    expect(store.status).toBe('ready');
    expect(store.currentModel?.path).toBe(OTHER.path);
    expect(store.isCustomModelActive).toBe(true);
    expect(store.activeModelLabel).toBe('Llama-3.2-3B-Instruct-Q4_K_M');
    expect(JSON.parse(h.storage.get(CUSTOM_KEY)!).path).toBe(OTHER.path);

    // Simulated restart: a new store instance reads the saved choice and loads it first.
    h.loadCalls.length = 0;
    const restarted = await freshStore();
    expect(restarted.customModel?.path).toBe(OTHER.path);
    restarted.currentModel = null; restarted.status = 'idle';
    await restarted.autoLoadModel();
    expect(h.loadCalls).toEqual([OTHER.path]);
    expect(restarted.currentModel?.path).toBe(OTHER.path);
  });

  it('returns to the recommended model in one call and forgets the choice', async () => {
    const store = await freshStore();
    await store.selectOtherModel(OTHER);
    expect(await store.useRecommendedModel()).toBe(true);
    expect(store.currentModel?.path).toBe(RECOMMENDED.path);
    expect(store.isCustomModelActive).toBe(false);
    expect(store.activeModelLabel).toBe('Qwen 3.5 4B (IQ3_XXS)');
    expect(h.storage.has(CUSTOM_KEY)).toBe(false);
  });

  it('falls back to the last working model with a clear message when loading fails', async () => {
    const store = await freshStore();
    h.loadHandler.fn = (path) => { if (path === OTHER.path) throw new Error('unsupported model architecture'); };
    expect(await store.selectOtherModel(OTHER)).toBe(false);
    expect(h.loadCalls).toEqual([OTHER.path, RECOMMENDED.path]);
    expect(store.status).toBe('ready');
    expect(store.currentModel?.path).toBe(RECOMMENDED.path);
    expect(store.modelNotice?.tone).toBe('warning');
    expect(store.modelNotice?.text).toContain('could not load Llama-3.2-3B-Instruct-Q4_K_M');
    expect(store.modelNotice?.text).toContain('went back to the recommended model');
    expect(h.storage.has(CUSTOM_KEY)).toBe(false);
  });

  it('reports a moved or deleted file without reloading the model that is still running', async () => {
    const store = await freshStore();
    store.otherModels = [{ ...OTHER }];
    h.loadHandler.fn = (path) => { throw `Model file not found: ${path}`; };
    expect(await store.selectOtherModel(OTHER)).toBe(false);
    expect(h.loadCalls).toEqual([OTHER.path]);
    expect(store.status).toBe('ready');
    expect(store.currentModel?.path).toBe(RECOMMENDED.path);
    expect(store.modelNotice?.text).toContain('could not be found');
    expect(store.modelNotice?.text).toContain('Still using the recommended model');
    expect(store.otherModels).toEqual([]);
  });

  it('never loads when the existing memory headroom check rejects', async () => {
    const store = await freshStore();
    h.headroomOk.value = false;
    expect(await store.selectOtherModel(OTHER)).toBe(false);
    expect(h.loadCalls).toEqual([]);
    expect(store.status).toBe('ready');
    expect(store.currentModel?.path).toBe(RECOMMENDED.path);
    expect(store.modelNotice?.text).toContain('Not switched');
    expect(h.storage.has(CUSTOM_KEY)).toBe(false);
  });

  it('refuses non-gguf and projector files, and waits while a draft is generating', async () => {
    const store = await freshStore();
    expect(await store.selectOtherModel({ path: '/x/notes.txt' })).toBe(false);
    expect(await store.selectOtherModel({ path: '/x/mmproj-F16.gguf' })).toBe(false);
    h.queue.activeJob = {};
    expect(await store.selectOtherModel(OTHER)).toBe(false);
    expect(store.modelNotice?.text).toContain('Wait for the current draft');
    expect(h.loadCalls).toEqual([]);
  });

  it('on startup, a saved model that has moved falls back to the recommended model with a message', async () => {
    h.storage.set(CUSTOM_KEY, JSON.stringify(OTHER_B));
    const store = await freshStore();
    store.currentModel = null; store.status = 'idle';
    h.loadHandler.fn = (path) => { if (path === OTHER_B.path) throw new Error(`Model file not found: ${path}`); };
    await store.autoLoadModel();
    expect(h.loadCalls).toEqual([OTHER_B.path, RECOMMENDED.path]);
    expect(store.currentModel?.path).toBe(RECOMMENDED.path);
    expect(store.status).toBe('ready');
    expect(store.modelNotice?.text).toContain('was not found');
    expect(h.storage.has(CUSTOM_KEY)).toBe(false);
  });

  it('on startup, a saved model rejected by the headroom check is not loaded and stays chosen', async () => {
    h.storage.set(CUSTOM_KEY, JSON.stringify(OTHER));
    const store = await freshStore();
    store.currentModel = null; store.status = 'idle';
    h.headroomOk.value = false;
    await store.autoLoadModel();
    expect(h.loadCalls).toEqual([]);
    expect(store.customModel?.path).toBe(OTHER.path);
  });
});

describe('size-aware memory check wiring', () => {
  it('passes no size check for the recommended model', async () => {
    const store = await freshStore();
    await store.selectOtherModel(OTHER);
    vi.mocked(checkMemoryHeadroom).mockClear();
    await store.useRecommendedModel();
    expect(vi.mocked(checkMemoryHeadroom).mock.calls).toEqual([['load', undefined]]);
  });
  it('finds a picked file size by scanning its folder, and counts the running model as releasable', async () => {
    const store = await freshStore();
    h.scanned = [{ ...OTHER }, { name: 'z.gguf', path: '/Users/clin/Downloads/z.gguf', size_mb: 1 }];
    await store.selectOtherModel({ path: OTHER.path });
    const call = vi.mocked(checkMemoryHeadroom).mock.calls[0];
    expect(call[1]).toMatchObject({ modelSizeMb: 2000, releasableMb: 1900, hasRunningModel: true });
    expect(call[1]!.contextTokens).toBeGreaterThan(0);
  });
  it('passes size null (so the user is warned) when the size cannot be found', async () => {
    const store = await freshStore();
    await store.selectOtherModel({ path: OTHER.path });
    expect(vi.mocked(checkMemoryHeadroom).mock.calls[0][1]).toMatchObject({ modelSizeMb: null });
  });
});

describe('startup safety for a saved model', () => {
  it('re-checks the saved model through the memory dialog; declining uses the recommended model and keeps the choice', async () => {
    h.storage.set(CUSTOM_KEY, JSON.stringify(OTHER));
    const store = await freshStore();
    store.currentModel = null; store.status = 'idle';
    const mock = vi.mocked(checkMemoryHeadroom);
    mock.mockImplementation(async (_phase, check) => !check); // declines only chosen models
    await store.autoLoadModel();
    mock.mockImplementation(async () => h.headroomOk.value);
    expect(mock).toHaveBeenCalledWith('load', expect.objectContaining({ modelSizeMb: expect.anything() }));
    expect(h.loadCalls).toEqual([RECOMMENDED.path]);
    expect(store.currentModel?.path).toBe(RECOMMENDED.path);
    expect(store.customModel?.path).toBe(OTHER.path);
    expect(store.modelNotice?.text).toContain('was not loaded');
  });

  it('leaves a marker while a chosen model loads and clears it on success', async () => {
    const store = await freshStore();
    let during: string | null = null;
    h.loadHandler.fn = () => { during = h.storage.get('localscribe_model_load_marker_v1') ?? null; };
    await store.selectOtherModel(OTHER);
    expect(JSON.parse(during!).path).toBe(OTHER.path);
    expect(h.storage.has('localscribe_model_load_marker_v1')).toBe(false);
  });

  it('does not auto-load a saved model whose last load never finished, and says why', async () => {
    h.storage.set(CUSTOM_KEY, JSON.stringify(OTHER));
    h.storage.set('localscribe_model_load_marker_v1', JSON.stringify({ path: OTHER.path, startedAt: 1 }));
    const store = await freshStore();
    store.currentModel = null; store.status = 'idle';
    await store.autoLoadModel();
    expect(h.loadCalls).toEqual([RECOMMENDED.path]);
    expect(store.modelNotice?.text).toContain('did not finish');
    expect(store.customModel).toBeNull();
    expect(h.storage.has(CUSTOM_KEY)).toBe(false);
    expect(h.storage.has('localscribe_model_load_marker_v1')).toBe(false);
  });

  it('shows a fresh fit label per listed model and for a picked file', async () => {
    const store = await freshStore();
    h.scanned = [{ ...OTHER }];
    store.otherModels = [{ ...OTHER }];
    await store.refreshModelFits();
    expect(Object.values(store.modelFits)[0].fit).toBe('fits');
    const picked = await store.addPickedModel('/Users/clin/Downloads/Huge-70B-Q4.gguf');
    expect(picked?.name).toBe('Huge-70B-Q4.gguf');
    expect(store.modelFits['/users/clin/downloads/huge-70b-q4.gguf'].fit).toBe('unknown'); // not found by the folder scan
  });
});

describe('older-model cleanup', () => {
  it('never lists the active model, the chosen model, or files outside the model folder', async () => {
    const store = await freshStore();
    await store.selectOtherModel(OTHER);
    localStorage.setItem('localscribe_models_dir_cache', '/Apps/LocalScribe/models');
    const legacyInFolder = { name: 'Qwen3-4B-Q4.gguf', path: '/Apps/LocalScribe/models/Qwen3-4B-Q4.gguf', size_mb: 2400 };
    h.inventory.legacy_models = [
      legacyInFolder,
      { ...OTHER }, // the active, user-chosen model
      { name: 'Picked.gguf', path: 'D:\\Elsewhere\\Picked.gguf', size_mb: 1000 }, // outside the model folder
      { name: 'Upper.gguf', path: '/USERS/CLIN/DOWNLOADS/LLAMA-3.2-3B-INSTRUCT-Q4_K_M.GGUF', size_mb: 2000 }, // same file, different case
    ];
    await store.fetchModelUpgradeInventory();
    expect(store.legacyModels.map((m) => m.path)).toEqual([legacyInFolder.path]);
  });

  it('refuses to remove a protected path even if it reached the list', async () => {
    const store = await freshStore();
    store.replacementAvailableForCleanup = true;
    localStorage.setItem('localscribe_models_dir_cache', '/Apps/LocalScribe/models');
    store.legacyModels = [{ name: 'Mine.gguf', path: '/Users/clin/Mine.gguf', size_mb: 100 }];
    await expect(store.removeLegacyModels(['/Users/clin/Mine.gguf'])).rejects.toThrow(/will not remove/);
  });
});
