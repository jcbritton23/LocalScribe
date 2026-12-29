import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@tauri-apps/api/core', () => ({
  invoke: vi.fn(async () => null),
}));

let diagnosticService: (typeof import('../services/diagnosticService'))['diagnosticService'];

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

describe('diagnosticService dev fault modes', () => {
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
    const mod = await import('../services/diagnosticService');
    diagnosticService = mod.diagnosticService;
  });

  beforeEach(() => {
    localStorage.clear();
    diagnosticService.clearDevDiagnosticFaultMode();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('stores and returns selected fault mode', () => {
    const selected = diagnosticService.setDevDiagnosticFaultMode('offline');
    expect(selected).toBe('offline');
    expect(diagnosticService.getDevDiagnosticFaultMode()).toBe('offline');
  });

  it('falls back to none for invalid stored mode', () => {
    localStorage.setItem('localscribe_diag_fault_mode', 'bad_value');
    expect(diagnosticService.getDevDiagnosticFaultMode()).toBe('none');
  });

  it('simulates backend offline detection', async () => {
    diagnosticService.setDevDiagnosticFaultMode('offline');
    const result = await (diagnosticService as any).checkDictationConnectionAndModels();
    expect(result.healthy).toBe(false);
    expect(result.code).toBe('DICTATION_BACKEND_OFFLINE');
  });

  it('simulates live model missing detection', async () => {
    diagnosticService.setDevDiagnosticFaultMode('live_model_missing');
    const result = await (diagnosticService as any).checkDictationConnectionAndModels();
    expect(result.healthy).toBe(false);
    expect(result.code).toBe('DICTATION_LIVE_MODEL_MISSING');
    expect(result.message).toContain('Live Dictation');
  });

  it('simulates session model missing detection', async () => {
    diagnosticService.setDevDiagnosticFaultMode('session_model_missing');
    const result = await (diagnosticService as any).checkDictationConnectionAndModels();
    expect(result.healthy).toBe(false);
    expect(result.code).toBe('DICTATION_SESSION_MODEL_MISSING');
    expect(result.message).toContain('Session + Attachments');
  });

  it('simulates microphone permission denied detection', async () => {
    diagnosticService.setDevDiagnosticFaultMode('mic_denied');
    const result = await (diagnosticService as any).runAudioNonInteractiveDiagnostics();
    expect(result.healthy).toBe(false);
    expect(result.code).toBe('DICTATION_PERMISSION_DENIED');
  });

  it('non-interactive audio diagnostics does not open the microphone stream', async () => {
    vi.spyOn(diagnosticService as any, 'checkDictationConnectionAndModels').mockResolvedValue({
      healthy: true,
      message: 'models ok',
    } as any);
    vi.spyOn(diagnosticService, 'listAudioDevices').mockResolvedValue({
      healthy: true,
      message: 'devices ok',
      devices: [{ name: 'Mic 1', deviceId: 'dev-1', isDefault: true }],
    } as any);
    vi.spyOn(diagnosticService, 'checkMicrophonePermission').mockResolvedValue({
      healthy: true,
      message: 'permission prompt',
      permissionState: 'prompt',
    } as any);
    const quickProbeSpy = vi.spyOn(diagnosticService as any, 'quickMicrophoneAccessProbe');

    const result = await (diagnosticService as any).runAudioNonInteractiveDiagnostics();
    expect(result.healthy).toBe(true);
    expect(quickProbeSpy).not.toHaveBeenCalled();
  });

  it('simulates transcription failure detection', async () => {
    diagnosticService.setDevDiagnosticFaultMode('transcribe_fail');
    const result = await (diagnosticService as any).checkDictationConnectionAndModels();
    expect(result.healthy).toBe(false);
    expect(result.code).toBe('DICTATION_TRANSCRIBE_FAILED');
  });
});
