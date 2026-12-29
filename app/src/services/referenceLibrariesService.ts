import { invoke } from '@tauri-apps/api/core';
import { appDataDir } from '@tauri-apps/api/path';

import defaultTerminology from '../data/default_terminology_library.json';

export interface TerminologyEntry {
  id: string;
  category?: string;
  aliases: string[];
  canonical: string;
  definition?: string;
}

export interface TerminologyLibrary {
  meta?: {
    schema_version?: string;
    updated?: string;
  };
  deletedTerminologyIds?: string[];
  categories?: string[];
  terminology: TerminologyEntry[];
}

const DEFAULT_LIBRARY: TerminologyLibrary = defaultTerminology as TerminologyLibrary;

function normalizeDir(path: string): string {
  return String(path || '').replace(/[\\/]+$/, '');
}

function joinPath(baseDir: string, fileName: string): string {
  const base = normalizeDir(baseDir);
  const sep = base.includes('\\') ? '\\' : '/';
  return `${base}${sep}${fileName}`;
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

async function getLibraryPaths(): Promise<string[]> {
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

  const expanded = uniqueStrings(baseDirs.flatMap(addLegacyBases));
  return expanded.map((base) => joinPath(base, 'reference_libraries.json'));
}

function normalizeLibrary(lib: any): TerminologyLibrary {
  const terminology: TerminologyEntry[] = Array.isArray(lib?.terminology)
    ? lib.terminology
        .map((e: any) => ({
          id: String(e?.id || ''),
          category: e?.category != null ? String(e.category) : undefined,
          aliases: Array.isArray(e?.aliases) ? e.aliases.map((a: any) => String(a)) : [],
          canonical: String(e?.canonical || ''),
          definition: e?.definition != null ? String(e.definition) : undefined
        }))
        .filter((e: TerminologyEntry) => {
          const aliases = (e.aliases || []).map((a) => String(a || '').trim()).filter(Boolean);
          const definition = String(e.definition || '').trim();
          return Boolean(e.id && e.canonical && (aliases.length > 0 || definition));
        })
    : [];

  const deletedTerminologyIds: string[] = Array.isArray(lib?.deletedTerminologyIds)
    ? lib.deletedTerminologyIds.map((id: any) => String(id || '').trim()).filter(Boolean)
    : [];

  const categoriesFromEntries = terminology
    .map((e) => String(e.category || '').trim())
    .filter(Boolean);
  const explicitCategories = Array.isArray(lib?.categories)
    ? lib.categories.map((c: any) => String(c || '').trim()).filter(Boolean)
    : [];
  const categories = uniqueStrings([...explicitCategories, ...categoriesFromEntries]).sort((a, b) =>
    a.toLowerCase().localeCompare(b.toLowerCase())
  );

  return {
    meta: lib?.meta,
    deletedTerminologyIds,
    categories,
    terminology
  };
}

function mergeLibraries(defaults: TerminologyLibrary, user: TerminologyLibrary): TerminologyLibrary {
  const deletedSet = new Set((user.deletedTerminologyIds || []).map(id => String(id)));
  const byId = new Map<string, TerminologyEntry>();

  for (const e of defaults.terminology || []) {
    if (deletedSet.has(e.id)) continue;
    byId.set(e.id, e);
  }

  for (const e of user.terminology || []) {
    if (deletedSet.has(e.id)) continue;
    byId.set(e.id, e);
  }

  return {
    meta: {
      schema_version: user.meta?.schema_version || defaults.meta?.schema_version,
      updated: user.meta?.updated || defaults.meta?.updated
    },
    deletedTerminologyIds: Array.from(deletedSet),
    categories: uniqueStrings([
      ...(defaults.categories || []),
      ...(user.categories || []),
      ...Array.from(byId.values()).map((e) => String(e.category || '').trim()).filter(Boolean)
    ]).sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase())),
    terminology: Array.from(byId.values())
  };
}

export async function loadTerminologyLibrary(): Promise<TerminologyLibrary> {
  try {
    const defaults = normalizeLibrary(DEFAULT_LIBRARY);
    const paths = await getLibraryPaths();
    for (const path of paths) {
      const exists = await invoke<boolean>('file_exists', { path });
      if (!exists) continue;
      const json = await invoke<string>('load_settings', { path });
      const parsed = JSON.parse(json);
      return mergeLibraries(defaults, normalizeLibrary(parsed));
    }
    return defaults;
  } catch {
    return normalizeLibrary(DEFAULT_LIBRARY);
  }
}

export async function saveTerminologyLibrary(library: TerminologyLibrary): Promise<void> {
  const normalized = normalizeLibrary(library);
  const defaultIds = new Set((normalizeLibrary(DEFAULT_LIBRARY).terminology || []).map(e => e.id));
  const currentIds = new Set((normalized.terminology || []).map(e => e.id));
  const deletedTerminologyIds = Array.from(defaultIds).filter(id => !currentIds.has(id));
  const payload: TerminologyLibrary = {
    meta: normalized.meta,
    deletedTerminologyIds,
    categories: normalized.categories || [],
    terminology: normalized.terminology
  };

  const paths = await getLibraryPaths();
  if (paths.length === 0) {
    throw new Error('App data path unavailable for terminology save');
  }

  let lastError: any = null;
  for (const path of paths) {
    try {
      await invoke('save_settings', {
        path,
        contents: JSON.stringify(payload, null, 2)
      });
      return;
    } catch (e: any) {
      lastError = e;
    }
  }

  throw new Error(lastError?.message || 'Failed to save terminology library');
}

export async function revertTerminologyToDefault(): Promise<TerminologyLibrary> {
  const normalized = normalizeLibrary(DEFAULT_LIBRARY);
  const payload: TerminologyLibrary = {
    meta: normalized.meta,
    deletedTerminologyIds: [],
    categories: normalized.categories || [],
    terminology: normalized.terminology
  };

  const paths = await getLibraryPaths();
  if (paths.length === 0) {
    throw new Error('App data path unavailable for terminology reset');
  }

  let lastError: any = null;
  for (const path of paths) {
    try {
      await invoke('save_settings', {
        path,
        contents: JSON.stringify(payload, null, 2)
      });
      return payload;
    } catch (e: any) {
      lastError = e;
    }
  }

  throw new Error(lastError?.message || 'Failed to revert terminology to default');
}

// Removed old single-path revert/save implementation.
