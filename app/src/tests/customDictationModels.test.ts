import { beforeEach, describe, expect, it, vi } from 'vitest';
vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));
vi.mock('@tauri-apps/plugin-dialog', () => ({ ask: vi.fn(), message: vi.fn() }));
vi.mock('../lib/api/attachments', () => ({ sidecarFetch: vi.fn(), buildAttachmentsUrl: (path: string) => path }));
import { invoke } from '@tauri-apps/api/core';
import { ask } from '@tauri-apps/plugin-dialog';
import { sidecarFetch } from '../lib/api/attachments';
import { chooseDictationModel, useRecommendedDictationModel } from '../services/customDictationModels';

const file = { path: '/models/ggml-large.bin', name: 'ggml-large.bin', size_mb: 3000, english_only: false };
const reply = (body: unknown, ok = true) => ({ ok, json: async () => body }) as Response;
const calls = () => vi.mocked(sidecarFetch).mock.calls.map(([path, init]) => [path, JSON.parse(String(init?.body))]);

describe('choosing a dictation model', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(sidecarFetch).mockImplementation(async (path) =>
      reply(String(path).endsWith('/check') ? file : { custom_models: { live: { ...file, missing: false }, session: null } }));
  });

  it('uses a model that fits without a warning', async () => {
    vi.mocked(invoke).mockResolvedValue({ free_memory_mb: 9000, total_memory_mb: 16000 });
    const result = await chooseDictationModel('live', file.path);
    expect(ask).not.toHaveBeenCalled();
    expect(result?.customModels.live?.name).toBe('ggml-large.bin');
    expect(calls()[1]).toEqual(['/stt/custom-model', { role: 'live', path: file.path }]);
  });

  it('warns about memory in dictation terms and lets the user decide', async () => {
    vi.mocked(invoke).mockResolvedValue({ free_memory_mb: 3000, total_memory_mb: 16000 });
    vi.mocked(ask).mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    expect(await chooseDictationModel('session', file.path)).toBeNull();
    expect(calls().map(([path]) => path)).toEqual(['/stt/custom-model/check']); // nothing changed
    expect(await chooseDictationModel('session', file.path)).not.toBeNull();
    const [body, options] = vi.mocked(ask).mock.calls[0];
    expect(body).toContain('Dictation may be slow');
    expect(options).toMatchObject({ okLabel: 'Use anyway', cancelLabel: 'Cancel' });
  });

  it('shows why a file was refused and changes nothing', async () => {
    vi.mocked(sidecarFetch).mockResolvedValue(reply({ detail: 'This is not a dictation model LocalScribe can use.' }, false));
    await expect(chooseDictationModel('live', '/x.bin')).rejects.toThrow('This is not a dictation model');
    expect(sidecarFetch).toHaveBeenCalledOnce();
  });

  it('explains when the dictation service is not running', async () => {
    vi.mocked(sidecarFetch).mockRejectedValue(new TypeError('Failed to fetch'));
    await expect(useRecommendedDictationModel('live')).rejects.toThrow('not ready');
  });
});
