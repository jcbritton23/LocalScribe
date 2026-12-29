import { invoke } from '@tauri-apps/api/core';
import { pageImageUrl, sidecarFetch } from '../lib/api/attachments';
import { checkMemoryHeadroom } from './memoryHeadroom';
import { modelSettingsStore } from '../stores/modelSettingsStore';
import { generationQueueStore } from '../stores/generationQueueStore';

export const PICTURE_ADDON_ID = 'picture-reader';

export type PictureReadingResult =
  | { status: 'ok'; text: string }
  | { status: 'stopped' } // the clinician said no, or cancelled
  | { status: 'error'; message: string };

const installedPath = (id: string): string | null => {
  const model = modelSettingsStore.repoModels.find((m) => m.id === id);
  return model?.is_downloaded && model.path ? model.path : null;
};

export const isPictureReadingInstalled = (): boolean => installedPath(PICTURE_ADDON_ID) !== null;

async function toBase64(blob: Blob): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  const parts: string[] = [];
  for (let i = 0; i < bytes.length; i += 0x8000) parts.push(String.fromCharCode(...bytes.subarray(i, i + 0x8000)));
  return btoa(parts.join(''));
}

/** The read in progress. Each one carries its own cancel mark, so cancelling can never touch a later read. */
interface Read { cancelled: boolean; done: Promise<unknown> }
let current = null as Read | null;

/** Drafting waits for this: two copies of the model at once can use up a small computer's memory. */
export const pictureReadingFinished = async (): Promise<void> => { while (current) await current.done; };

/** Read one attached picture with the drafting model. Returns the text for review; it saves nothing. */
export async function readPictureWithModel(attachmentId: string, page: number): Promise<PictureReadingResult> {
  if (current) return { status: 'error', message: 'Another picture is being read. Wait for it to finish.' };
  const read: Read = { cancelled: false, done: Promise.resolve() };
  current = read;
  const result = readPicture(attachmentId, page, read).finally(() => { current = null; });
  read.done = result.catch(() => undefined);
  return result;
}

async function readPicture(attachmentId: string, page: number, read: { cancelled: boolean }): Promise<PictureReadingResult> {
  const addonPath = installedPath(PICTURE_ADDON_ID);
  const modelPath = installedPath('qwen35-4b');
  if (!addonPath) return { status: 'error', message: 'Picture reading is an optional download. Add it in Settings > Models.' };
  if (!modelPath) return { status: 'error', message: 'Picture reading needs the recommended drafting model. Download it in Settings > Models.' };
  if (generationQueueStore.activeJob) return { status: 'error', message: 'Wait for the current draft to finish, then read the picture.' };
  if (!(await checkMemoryHeadroom('picture')) || read.cancelled) return { status: 'stopped' };
  try {
    const url = pageImageUrl(attachmentId, page);
    const response = await sidecarFetch(`${url}${url.includes('?') ? '&' : '?'}reading=true`);
    // The model invents believable numbers from pictures that cannot be read, so it is never asked to.
    if (response.status === 422) return { status: 'error', message: 'This picture is too unclear to read safely. Try a sharper, straighter, better-lit photo or scan.' };
    if (!response.ok) return { status: 'error', message: 'The original picture is no longer open. Attach it again to read it.' };
    const imageBase64 = await toBase64(await response.blob());
    if (read.cancelled) return { status: 'stopped' };
    const text = await invoke<string>('read_picture_with_model', { modelPath, addonPath, imageBase64 });
    return read.cancelled ? { status: 'stopped' } : { status: 'ok', text };
  } catch (error) {
    if (read.cancelled) return { status: 'stopped' };
    return { status: 'error', message: typeof error === 'string' ? error : 'The picture could not be read. Try again, or type the text in with Edit.' };
  }
}

export function cancelPictureReading(): void {
  if (current) current.cancelled = true;
  void invoke('cancel_picture_reading').catch(() => undefined);
}
