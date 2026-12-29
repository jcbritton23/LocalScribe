import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@tauri-apps/api/core', () => ({
  invoke: vi.fn(async () => null),
}));

function createMemoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    length: 0,
    clear: () => {
      map.clear();
    },
    getItem: (key: string) => map.get(key) ?? null,
    key: (index: number) => Array.from(map.keys())[index] ?? null,
    removeItem: (key: string) => {
      map.delete(key);
    },
    setItem: (key: string, value: string) => {
      map.set(key, value);
    },
  } as Storage;
}

let diagnosticService: (typeof import('../services/diagnosticService'))['diagnosticService'];
let troubleshootingStore: (typeof import('../stores/troubleshootingStore'))['troubleshootingStore'];
let modelSettingsStore: (typeof import('../stores/modelSettingsStore'))['modelSettingsStore'];
let settingsStore: (typeof import('../stores/settingsStore'))['settingsStore'];

describe('troubleshooting non-audio recommendation matrix (automated)', () => {
  beforeAll(async () => {
    if (!(globalThis as any).localStorage) {
      (globalThis as any).localStorage = createMemoryStorage();
    }
    if (!(globalThis as any).window) {
      (globalThis as any).window = globalThis as any;
    }
    if (!(globalThis as any).window.addEventListener) {
      (globalThis as any).window.addEventListener = () => {};
      (globalThis as any).window.removeEventListener = () => {};
    }
    if (!(globalThis as any).navigator) {
      (globalThis as any).navigator = { platform: 'test' };
    }

    const [diagMod, tsMod, modelMod, settingsMod] = await Promise.all([
      import('../services/diagnosticService'),
      import('../stores/troubleshootingStore'),
      import('../stores/modelSettingsStore'),
      import('../stores/settingsStore'),
    ]);
    diagnosticService = diagMod.diagnosticService;
    troubleshootingStore = tsMod.troubleshootingStore;
    modelSettingsStore = modelMod.modelSettingsStore;
    settingsStore = settingsMod.settingsStore;
  });

  beforeEach(() => {
    localStorage.clear();
    troubleshootingStore.clearEvents();
    diagnosticService.clearDevDiagnosticFaultMode();
    (modelSettingsStore as any).currentModel = null;
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  const stubHealthyBaseline = () => {
    vi.spyOn(diagnosticService, 'checkEngineHealth').mockResolvedValue({
      healthy: true,
      message: 'engine ok',
      code: 'ENGINE_OK',
    } as any);
    vi.spyOn(diagnosticService, 'diagnosePerformance').mockResolvedValue({
      healthy: true,
      message: 'perf ok',
      code: 'PERF_TOK_GOOD',
    } as any);
    vi.spyOn(diagnosticService as any, 'runAudioNonInteractiveDiagnostics').mockResolvedValue({
      healthy: true,
      message: 'audio ok',
      code: 'AUDIO_OK',
    });
    vi.spyOn(settingsStore, 'getSetting').mockReturnValue('');
  };

  it('maps engine failures to restart recommendation', async () => {
    stubHealthyBaseline();
    vi.spyOn(diagnosticService, 'checkEngineHealth').mockResolvedValue({
      healthy: false,
      message: 'Engine not running',
      code: 'IPC_CONNECT_FAIL',
    } as any);

    const result = await diagnosticService.runGuidedDiagnosis();
    expect(result.recommendations.some((r) => r.actionId === 'engine_restart')).toBe(true);
  });

  it('maps model validation failures to repair recommendation', async () => {
    stubHealthyBaseline();
    (modelSettingsStore as any).currentModel = { path: 'C:\\fake\\model.gguf' };
    vi.spyOn(diagnosticService, 'validateModelFile').mockResolvedValue({
      healthy: false,
      message: 'Model file missing',
      code: 'MODEL_FILE_MISSING',
    } as any);

    const result = await diagnosticService.runGuidedDiagnosis();
    expect(result.recommendations.some((r) => r.actionId === 'model_switch')).toBe(true);
  });

  it('maps export path failures to path doctor recommendation', async () => {
    stubHealthyBaseline();
    vi.spyOn(settingsStore, 'getSetting').mockReturnValue('C:\\blocked\\exports');
    vi.spyOn(diagnosticService, 'testExportFolder').mockResolvedValue({
      healthy: false,
      message: 'Permission denied',
      code: 'EXPORT_PERMISSION_DENIED',
    } as any);

    const result = await diagnosticService.runGuidedDiagnosis();
    expect(result.recommendations.some((r) => r.actionId === 'export_folder_change')).toBe(true);
  });

  it('maps recent GPU errors to optimize VRAM recommendation', async () => {
    stubHealthyBaseline();
    troubleshootingStore.addEvent('GPU_OOM', 'gpu', 'GPU out of memory', 'error');
    troubleshootingStore.addEvent('GPU_OOM', 'gpu', 'GPU out of memory again', 'error');

    const result = await diagnosticService.runGuidedDiagnosis();
    expect(result.recommendations.some((r) => r.actionId === 'gpu_reduce')).toBe(true);
  });
});

