import { getVersion } from '@tauri-apps/api/app';
import { invoke } from '@tauri-apps/api/core';

function normalizeVersionValue(version: string | null | undefined): string {
  return typeof version === 'string' ? version.trim() : '';
}

export async function getCurrentAppVersion(): Promise<string> {
  try {
    const version = normalizeVersionValue(await getVersion());
    if (version) return version;
  } catch {
    // Fall through to the legacy invoke path.
  }

  try {
    const version = normalizeVersionValue(await invoke<string>('get_app_version'));
    if (version) return version;
  } catch {
    // Ignore and return an empty string below.
  }

  return '';
}
