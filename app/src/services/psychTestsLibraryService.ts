import { invoke } from '@tauri-apps/api/core';
import { appDataDir } from '@tauri-apps/api/path';

import defaultTestLibraryData from '../data/test_reference_library.json';
import type { TestLibrary } from '../prompting/testLookup';

export interface PsychTestsVersionMeta {
  id: string;
  createdAt: string;
  filename: string;
}

const DEFAULT_LIBRARY = defaultTestLibraryData as unknown as TestLibrary;

function normalizeDir(path: string): string {
  return String(path || '').replace(/[\\/]+$/, '');
}

function joinPath(baseDir: string, subPath: string): string {
  const base = normalizeDir(baseDir);
  const sep = base.includes('\\') ? '\\' : '/';
  return `${base}${sep}${subPath.replace(/^[\\/]+/, '')}`;
}

function uniqueStrings(values: string[]): string[] {
  return [...new Set(values.filter(Boolean))];
}

function addLegacyBases(baseDir: string): string[] {
  const out: string[] = [baseDir];
  if (baseDir.includes('com.localscribe.desktop')) {
    out.push(baseDir.replace('com.localscribe.desktop', 'com.localscribe.app'));
  }
  if (baseDir.includes('com.localscribe.app')) {
    out.push(baseDir.replace('com.localscribe.app', 'com.localscribe.desktop'));
  }
  return out;
}

async function getBaseDirs(): Promise<string[]> {
  const baseDirs: string[] = [];
  try {
    const fromPathApi = await appDataDir();
    if (fromPathApi) baseDirs.push(normalizeDir(fromPathApi));
  } catch {
    // no-op
  }
  try {
    const fromInvoke = await invoke<string>('get_app_data_dir');
    if (fromInvoke) baseDirs.push(normalizeDir(fromInvoke));
  } catch {
    // no-op
  }
  return uniqueStrings(baseDirs.flatMap(addLegacyBases)).map((base) => joinPath(base, 'reference_libraries/psych_tests'));
}

async function getActivePaths(): Promise<string[]> {
  const bases = await getBaseDirs();
  return bases.map((base) => joinPath(base, 'active.json'));
}

async function getVersionsIndexPaths(): Promise<string[]> {
  const bases = await getBaseDirs();
  return bases.map((base) => joinPath(base, 'versions/index.json'));
}

async function getVersionPaths(filename: string): Promise<string[]> {
  const bases = await getBaseDirs();
  return bases.map((base) => joinPath(base, `versions/${filename}`));
}

function normalizeLibrary(lib: any): TestLibrary {
  if (!lib || typeof lib !== 'object') return DEFAULT_LIBRARY;
  return lib as unknown as TestLibrary;
}

let _cachedEffective: { library: TestLibrary; loadedAtMs: number } | null = null;

export async function loadEffectivePsychTestsLibrary(options?: { forceReload?: boolean }): Promise<TestLibrary> {
  const forceReload = options?.forceReload === true;
  if (!forceReload && _cachedEffective) return _cachedEffective.library;

  try {
    const activePaths = await getActivePaths();
    for (const activePath of activePaths) {
      const exists = await invoke<boolean>('file_exists', { path: activePath });
      if (!exists) continue;
      const json = await invoke<string>('load_settings', { path: activePath });
      const parsed = JSON.parse(json);
      const lib = normalizeLibrary(parsed);
      _cachedEffective = { library: lib, loadedAtMs: Date.now() };
      return lib;
    }
    const lib = normalizeLibrary(DEFAULT_LIBRARY);
    _cachedEffective = { library: lib, loadedAtMs: Date.now() };
    return lib;
  } catch {
    const lib = normalizeLibrary(DEFAULT_LIBRARY);
    _cachedEffective = { library: lib, loadedAtMs: Date.now() };
    return lib;
  }
}

export async function loadActivePsychTestsLibraryRaw(): Promise<string> {
  try {
    const activePaths = await getActivePaths();
    for (const activePath of activePaths) {
      const exists = await invoke<boolean>('file_exists', { path: activePath });
      if (!exists) continue;
      return await invoke<string>('load_settings', { path: activePath });
    }
    return JSON.stringify(DEFAULT_LIBRARY, null, 2);
  } catch {
    return JSON.stringify(DEFAULT_LIBRARY, null, 2);
  }
}

export async function saveActivePsychTestsLibrary(library: TestLibrary): Promise<void> {
  const normalized = normalizeLibrary(library);
  const activePaths = await getActivePaths();
  if (activePaths.length === 0) {
    throw new Error('App data path unavailable for psych tests save');
  }

  let lastError: any = null;
  for (const activePath of activePaths) {
    try {
      await invoke('save_settings', {
        path: activePath,
        contents: JSON.stringify(normalized, null, 2)
      });
      _cachedEffective = { library: normalized, loadedAtMs: Date.now() };
      return;
    } catch (e: any) {
      lastError = e;
    }
  }

  throw new Error(lastError?.message || 'Failed to save psych tests library');
}

async function loadVersionsIndex(): Promise<PsychTestsVersionMeta[]> {
  try {
    const indexPaths = await getVersionsIndexPaths();
    for (const indexPath of indexPaths) {
      const exists = await invoke<boolean>('file_exists', { path: indexPath });
      if (!exists) continue;
      const json = await invoke<string>('load_settings', { path: indexPath });
      const parsed = JSON.parse(json);
      return Array.isArray(parsed) ? (parsed as PsychTestsVersionMeta[]) : [];
    }
    return [];
  } catch {
    return [];
  }
}

async function saveVersionsIndex(index: PsychTestsVersionMeta[]): Promise<void> {
  try {
    const indexPaths = await getVersionsIndexPaths();
    let lastError: any = null;
    for (const indexPath of indexPaths) {
      try {
        await invoke('save_settings', {
          path: indexPath,
          contents: JSON.stringify(index, null, 2)
        });
        return;
      } catch (e: any) {
        lastError = e;
      }
    }
    if (lastError) throw lastError;
  } catch {
    return;
  }
}

export async function listPsychTestsVersions(): Promise<PsychTestsVersionMeta[]> {
  const index = await loadVersionsIndex();
  return index.slice().sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
}

export async function savePsychTestsVersionSnapshot(library?: TestLibrary): Promise<PsychTestsVersionMeta> {
  const effective = library || (await loadEffectivePsychTestsLibrary());
  const createdAt = new Date().toISOString();
  const id = `psych-tests-${Date.now()}`;
  const filename = `${id}.json`;
  try {
    const versionPaths = await getVersionPaths(filename);
    let wroteVersion = false;
    let lastError: any = null;
    for (const versionPath of versionPaths) {
      try {
        await invoke('save_settings', {
          path: versionPath,
          contents: JSON.stringify(effective, null, 2)
        });
        wroteVersion = true;
        break;
      } catch (e: any) {
        lastError = e;
      }
    }
    if (!wroteVersion) throw lastError || new Error('Failed to write psych tests version file');

    const index = await loadVersionsIndex();
    const meta: PsychTestsVersionMeta = { id, createdAt, filename };
    await saveVersionsIndex([meta, ...index]);

    return meta;
  } catch {
    return { id, createdAt, filename };
  }
}

export async function loadPsychTestsVersion(meta: PsychTestsVersionMeta): Promise<TestLibrary> {
  try {
    const versionPaths = await getVersionPaths(meta.filename);
    for (const versionPath of versionPaths) {
      const exists = await invoke<boolean>('file_exists', { path: versionPath });
      if (!exists) continue;
      const json = await invoke<string>('load_settings', { path: versionPath });
      const parsed = JSON.parse(json);
      return normalizeLibrary(parsed);
    }
    return normalizeLibrary(DEFAULT_LIBRARY);
  } catch {
    return normalizeLibrary(DEFAULT_LIBRARY);
  }
}

export async function restorePsychTestsVersion(meta: PsychTestsVersionMeta): Promise<void> {
  const lib = await loadPsychTestsVersion(meta);
  await saveActivePsychTestsLibrary(lib);
}

export async function revertPsychTestsToDefault(): Promise<void> {
  await saveActivePsychTestsLibrary(DEFAULT_LIBRARY);
}
