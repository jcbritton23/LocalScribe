import { buildAttachmentsUrl, sidecarFetch } from '../lib/api/attachments';
import { checkMemoryHeadroom } from './memoryHeadroom';
import type { CustomSttModels, SttRole } from '../stores/dictationStore';

export interface DictationModelFile {
  path: string;
  name: string;
  size_mb: number;
  /** English-only models ignore other languages; both kinds work for English dictation. */
  english_only: boolean;
}

export class DictationModelError extends Error {}

async function post<T>(path: string, body: unknown): Promise<T> {
  let response: Response;
  try {
    response = await sidecarFetch(buildAttachmentsUrl(path), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
  } catch {
    throw new DictationModelError('The dictation service is not ready. Wait a moment, then try again.');
  }
  const data = await response.json().catch(() => null);
  if (!response.ok) {
    throw new DictationModelError(typeof data?.detail === 'string' ? data.detail : 'The dictation model could not be changed.');
  }
  return data as T;
}

/**
 * Use a dictation model file already on this computer. The file is checked first, then the clinician
 * decides at any memory warning. Returns null when they cancel, and nothing changes.
 */
export async function chooseDictationModel(role: SttRole, path: string): Promise<{ file: DictationModelFile; customModels: CustomSttModels } | null> {
  const file = await post<DictationModelFile>('/stt/custom-model/check', { path });
  const proceed = await checkMemoryHeadroom('load', { modelSizeMb: file.size_mb, contextTokens: 0, purpose: 'dictation' });
  if (!proceed) return null;
  const { custom_models } = await post<{ custom_models: CustomSttModels }>('/stt/custom-model', { role, path: file.path });
  return { file, customModels: custom_models };
}

export async function useRecommendedDictationModel(role: SttRole): Promise<void> {
  await post('/stt/custom-model', { role, path: null });
}
