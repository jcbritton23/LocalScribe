import { beforeEach, describe, expect, it, vi } from 'vitest';
const h = vi.hoisted(() => ({ repoModels: [] as any[], queue: { activeJob: null as unknown } }));
vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));
vi.mock('@tauri-apps/plugin-dialog', () => ({ ask: vi.fn(), message: vi.fn() }));
vi.mock('../lib/api/attachments', () => ({ sidecarFetch: vi.fn(), pageImageUrl: (id: string, page: number) => `/attachments/${id}/pages/${page}/image` }));
vi.mock('../stores/modelSettingsStore', () => ({ modelSettingsStore: { get repoModels() { return h.repoModels; } } }));
vi.mock('../stores/generationQueueStore', () => ({ generationQueueStore: h.queue }));
import { invoke } from '@tauri-apps/api/core';
import { ask } from '@tauri-apps/plugin-dialog';
import { sidecarFetch } from '../lib/api/attachments';
import { cancelPictureReading, pictureReadingFinished, readPictureWithModel } from '../services/pictureReading';

const drafting = { id: 'qwen35-4b', is_downloaded: true, path: '/m/draft.gguf' };
const addon = { id: 'picture-reader', is_downloaded: true, path: '/m/addon.gguf' };
const reads = () => vi.mocked(invoke).mock.calls.filter(([name]) => name === 'read_picture_with_model');
let freeMb = 9000;
let read: () => Promise<string>;

describe('reading a picture with the drafting model', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    h.repoModels = [drafting, addon];
    h.queue.activeJob = null;
    freeMb = 9000;
    read = async () => 'Anxiety | 64';
    vi.mocked(sidecarFetch).mockResolvedValue({ ok: true, blob: async () => new Blob(['picture']) } as unknown as Response);
    vi.mocked(invoke).mockImplementation(async (name: string) =>
      name === 'read_picture_with_model' ? read() : { free_memory_mb: freeMb });
  });

  it('sends the picture to this computer’s reader and hands the text back for review', async () => {
    expect(await readPictureWithModel('a1', 1)).toEqual({ status: 'ok', text: 'Anxiety | 64' });
    expect(reads()[0][1]).toEqual({ modelPath: '/m/draft.gguf', addonPath: '/m/addon.gguf', imageBase64: btoa('picture') });
    expect(ask).not.toHaveBeenCalled();
  });

  it('never downloads: without the add-on or the recommended model it says where to get them', async () => {
    h.repoModels = [drafting, { ...addon, is_downloaded: false, path: undefined }];
    expect(await readPictureWithModel('a1', 1)).toMatchObject({ status: 'error', message: expect.stringContaining('optional download') });
    h.repoModels = [addon];
    expect(await readPictureWithModel('a1', 1)).toMatchObject({ status: 'error', message: expect.stringContaining('recommended drafting model') });
    expect(invoke).not.toHaveBeenCalled();
    expect(sidecarFetch).not.toHaveBeenCalled();
  });

  it('warns when memory is short and lets the user decide', async () => {
    freeMb = 2000;
    vi.mocked(ask).mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    expect(await readPictureWithModel('a1', 1)).toEqual({ status: 'stopped' });
    expect(reads()).toHaveLength(0);
    expect((await readPictureWithModel('a1', 1)).status).toBe('ok');
    expect(vi.mocked(ask).mock.calls[0][0]).toContain('reading this picture');
  });

  it('never gives the model a picture the text reader could not make out', async () => {
    vi.mocked(sidecarFetch).mockResolvedValue({ ok: false, status: 422 } as Response);
    expect(await readPictureWithModel('a1', 1)).toMatchObject({ status: 'error', message: expect.stringContaining('too unclear') });
    expect(vi.mocked(sidecarFetch).mock.calls[0][0]).toBe('/attachments/a1/pages/1/image?reading=true');
    expect(reads()).toHaveLength(0);
  });

  it('waits its turn behind a draft, and reports a refused or cancelled read', async () => {
    h.queue.activeJob = { id: 'job' };
    expect((await readPictureWithModel('a1', 1)).status).toBe('error');
    expect(reads()).toHaveLength(0);
    h.queue.activeJob = null;
    read = () => Promise.reject('There was too much text in this picture to read in one go.');
    expect(await readPictureWithModel('a1', 1)).toMatchObject({ status: 'error', message: expect.stringContaining('too much text') });
    read = async () => { cancelPictureReading(); throw 'Picture reading was cancelled.'; };
    expect(await readPictureWithModel('a1', 1)).toEqual({ status: 'stopped' });
  });
});

describe('one picture at a time', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    h.repoModels = [drafting, addon];
    h.queue.activeJob = null;
    vi.mocked(sidecarFetch).mockResolvedValue({ ok: true, blob: async () => new Blob(['picture']) } as unknown as Response);
  });

  it('refuses a second read, makes drafting wait, and a cancel never reaches the next read', async () => {
    let finish: (text: string) => void = () => undefined;
    vi.mocked(invoke).mockImplementation(async (name: string) =>
      name === 'read_picture_with_model' ? new Promise((resolve) => { finish = resolve; }) : { free_memory_mb: 9000 });
    const first = readPictureWithModel('a1', 1);
    await vi.waitFor(() => expect(reads()).toHaveLength(1));
    expect(await readPictureWithModel('a2', 1)).toMatchObject({ status: 'error', message: expect.stringContaining('Another picture') });
    let drafting_ = false;
    const draft = pictureReadingFinished().then(() => { drafting_ = true; });
    await Promise.resolve();
    expect(drafting_).toBe(false);
    cancelPictureReading();
    finish('Mood | 7');
    expect(await first).toEqual({ status: 'stopped' });
    await draft;
    const second = readPictureWithModel('a2', 1);
    await vi.waitFor(() => expect(reads()).toHaveLength(2));
    finish('Mood | 8');
    expect(await second).toEqual({ status: 'ok', text: 'Mood | 8' });
  });
});
