import { invoke } from '@tauri-apps/api/core';
import { saveDialogWithPrivacyGuard } from '../lib/dialogWithPrivacyGuard';
import { getFileNameWithoutExtension, getShortFileName } from './fileUtils';

export function buildTranscriptDownloadFilename(sourceName: string): string {
  const shortName = getShortFileName(sourceName || '');
  const baseName = getFileNameWithoutExtension(shortName)
    .replace(/[<>:"/\\|?*\u0000-\u001F]/g, '-')
    .replace(/[.\s]+$/g, '')
    .trim();

  return `${baseName || 'LocalScribe Transcript'}.txt`;
}

export function normalizeTranscriptForDownload(text: string): string {
  const normalized = String(text || '')
    .replace(/\r\n?/g, '\n')
    .trim();

  return normalized ? `${normalized}\n` : '';
}

function downloadTranscriptInBrowser(content: string, filename: string): void {
  const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
  const objectUrl = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = objectUrl;
  link.download = filename;
  link.style.display = 'none';
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(objectUrl), 0);
}

export async function downloadTranscriptText(text: string, sourceName: string): Promise<boolean> {
  const content = normalizeTranscriptForDownload(text);
  if (!content) {
    throw new Error('Transcript text is not available for download.');
  }

  const filename = buildTranscriptDownloadFilename(sourceName);
  const isTauriDesktop = typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;

  if (!isTauriDesktop) {
    downloadTranscriptInBrowser(content, filename);
    return true;
  }

  const path = await saveDialogWithPrivacyGuard({
    title: 'Save Transcript',
    defaultPath: filename,
    filters: [{ name: 'Text file', extensions: ['txt'] }],
  });

  if (!path) return false;

  await invoke('save_user_export_file', { path, contents: content });
  return true;
}

