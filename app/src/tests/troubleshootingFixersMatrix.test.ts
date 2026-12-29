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

describe('troubleshooting fixer matrix (automated)', () => {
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

    const [diagMod, tsMod] = await Promise.all([
      import('../services/diagnosticService'),
      import('../stores/troubleshootingStore'),
    ]);
    diagnosticService = diagMod.diagnosticService;
    troubleshootingStore = tsMod.troubleshootingStore;
  });

  beforeEach(() => {
    localStorage.clear();
    troubleshootingStore.clearEvents();
    diagnosticService.clearDevDiagnosticFaultMode();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    diagnosticService.clearDevDiagnosticFaultMode();
  });

  it('maps backend offline detection to reconnect recommendation', async () => {
    troubleshootingStore.addEvent(
      'DICTATION_BACKEND_OFFLINE',
      'audio',
      'Seed offline error for recommendation weighting',
      'error'
    );

    vi.spyOn(diagnosticService, 'checkEngineHealth').mockResolvedValue({
      healthy: true,
      message: 'engine ok',
    });
    vi.spyOn(diagnosticService, 'diagnosePerformance').mockResolvedValue({
      healthy: true,
      message: 'perf ok',
    });
    vi.spyOn(diagnosticService as any, 'runAudioNonInteractiveDiagnostics').mockResolvedValue({
      healthy: false,
      code: 'DICTATION_BACKEND_OFFLINE',
      message: 'Dictation service is offline',
    });

    const result = await diagnosticService.runGuidedDiagnosis();
    expect(result.recommendations.some((r) => r.actionId === 'stt_reconnect')).toBe(true);
  });

  it('maps microphone permission problems to audio diagnostics recommendation', async () => {
    troubleshootingStore.addEvent(
      'DICTATION_PERMISSION_DENIED',
      'audio',
      'Seed mic error for recommendation weighting',
      'error'
    );

    vi.spyOn(diagnosticService, 'checkEngineHealth').mockResolvedValue({
      healthy: true,
      message: 'engine ok',
    });
    vi.spyOn(diagnosticService, 'diagnosePerformance').mockResolvedValue({
      healthy: true,
      message: 'perf ok',
    });
    vi.spyOn(diagnosticService as any, 'runAudioNonInteractiveDiagnostics').mockResolvedValue({
      healthy: false,
      code: 'DICTATION_PERMISSION_DENIED',
      message: 'Mic denied',
    });

    const result = await diagnosticService.runGuidedDiagnosis();
    expect(result.recommendations.some((r) => r.actionId === 'mic_switch')).toBe(true);
  });

  it('reconnect fixer returns actionable failure when backend is offline', async () => {
    diagnosticService.setDevDiagnosticFaultMode('offline');
    const result = await diagnosticService.reconnectSTTModels();
    expect(result.healthy).toBe(false);
    expect(result.message.toLowerCase()).toContain('offline');
  });

  it('audio diagnostics fixer returns healthy when audio checks pass', async () => {
    vi.spyOn(diagnosticService, 'listAudioDevices').mockResolvedValue({
      healthy: true,
      message: 'devices ok',
      devices: [{ name: 'Mic 1', deviceId: 'dev-1', isDefault: true }],
    });
    vi.spyOn(diagnosticService, 'checkMicrophonePermission').mockResolvedValue({
      healthy: true,
      message: 'permission granted',
      permissionState: 'granted',
    });
    vi.spyOn(diagnosticService, 'testAudioCapture').mockResolvedValue({
      healthy: true,
      message: 'capture ok',
      hasAudio: true,
      peakLevel: 42,
    });

    const result = await diagnosticService.runAudioDiagnostics();
    expect(result.healthy).toBe(true);
    expect(result.message).toContain('Audio detected');
  });

  it('audio diagnostics uses capture test without a separate mic probe', async () => {
    vi.spyOn(diagnosticService, 'listAudioDevices').mockResolvedValue({
      healthy: true,
      message: 'devices ok',
      devices: [{ name: 'Mic 1', deviceId: 'dev-1', isDefault: true }],
    });
    vi.spyOn(diagnosticService, 'checkMicrophonePermission').mockResolvedValue({
      healthy: true,
      message: 'permission prompt',
      permissionState: 'prompt',
    });
    const quickProbeSpy = vi.spyOn(diagnosticService as any, 'quickMicrophoneAccessProbe');
    vi.spyOn(diagnosticService, 'testAudioCapture').mockResolvedValue({
      healthy: true,
      message: 'capture ok',
      hasAudio: false,
      peakLevel: 0,
    });

    const result = await diagnosticService.runAudioDiagnostics();
    expect(result.healthy).toBe(true);
    expect(quickProbeSpy).not.toHaveBeenCalled();
  });
});
