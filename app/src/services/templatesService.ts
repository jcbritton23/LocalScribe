import { invoke } from '@tauri-apps/api/core';
import { appDataDir } from '@tauri-apps/api/path';

import type { TemplateSection, TemplateSpec } from '../templates/types';

export interface TemplateOverride {
  thinkingEnabled?: boolean;
  name?: string;
  category?: TemplateSpec['category'];
  pairedWritingStyleId?: string | null;
  sectionOrder?: string[];
  removedSectionKeys?: string[];
  sections?: Record<
    string,
    Partial<Pick<TemplateSection, 'title' | 'level' | 'parentKey' | 'customInstructions' | 'instruction'>>
  >;
  addedSections?: Record<string, TemplateSection>;
}

export interface TemplatesPersistenceFile {
  meta?: {
    schema_version?: string;
    updated?: string;
  };
  customTemplates?: TemplateSpec[];
  overrides?: Record<string, TemplateOverride>;
  deletedTemplateKeys?: string[];
}

export interface EffectiveTemplatesPersistence {
  customTemplates: TemplateSpec[];
  overrides: Record<string, TemplateOverride>;
  deletedTemplateKeys: string[];
}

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

async function getTemplatesPaths(): Promise<string[]> {
  const baseDirs: string[] = [];

  try {
    const fromPathApi = await appDataDir();
    if (fromPathApi) baseDirs.push(normalizeDir(fromPathApi));
  } catch (error) {
    console.warn('[templatesService] appDataDir() failed:', error);
  }

  try {
    const fromInvoke = await invoke<string>('get_app_data_dir');
    if (fromInvoke) baseDirs.push(normalizeDir(fromInvoke));
  } catch (error) {
    console.warn('[templatesService] get_app_data_dir failed:', error);
  }

  const expanded = uniqueStrings(baseDirs.flatMap(addLegacyBases));
  return expanded.map((base) => joinPath(base, 'templates.json'));
}

function normalizeSection(section: any): TemplateSection | null {
  const key = String(section?.key || '').trim();
  const title = String(section?.title || '').trim();
  if (!key || !title) return null;

  const levelRaw = section?.level;
  const level: 1 | 2 | 3 | undefined =
    levelRaw === 1 || levelRaw === 2 || levelRaw === 3 ? levelRaw : undefined;

  const parentKey = section?.parentKey != null ? String(section.parentKey) : undefined;

  const instruction = section?.instruction != null ? String(section.instruction) : undefined;
  const customInstructions =
    section?.customInstructions != null ? String(section.customInstructions) : undefined;

  return {
    key,
    title,
    level,
    parentKey,
    instruction,
    customInstructions,
  };
}

function normalizeTemplateSpec(template: any): TemplateSpec | null {
  const key = String(template?.key || '').trim();
  const name = String(template?.name || '').trim();
  if (!key || !name) return null;

  const category = template?.category != null ? (String(template.category) as any) : undefined;
  const sectionsRaw = Array.isArray(template?.sections) ? template.sections : [];
  const sections = sectionsRaw.map(normalizeSection).filter(Boolean) as TemplateSection[];

  return {
    key,
    name,
    thinkingEnabled: typeof template?.thinkingEnabled === 'boolean' ? template.thinkingEnabled : undefined,
    pairedWritingStyleId:
      template?.pairedWritingStyleId == null ? undefined : String(template.pairedWritingStyleId),
    category,
    sections,
    version: typeof template?.version === 'number' ? template.version : undefined,
    defaults: template?.defaults,
    meta: template?.meta,
  };
}

function normalizeOverride(ov: any): TemplateOverride {
  const out: TemplateOverride = {};
  if (ov?.name != null) out.name = String(ov.name);
  if (ov?.category != null) out.category = String(ov.category) as any;
  if (typeof ov?.thinkingEnabled === 'boolean') out.thinkingEnabled = ov.thinkingEnabled;
  if (Object.prototype.hasOwnProperty.call(ov || {}, 'pairedWritingStyleId')) {
    const raw = ov?.pairedWritingStyleId;
    out.pairedWritingStyleId = raw == null ? null : String(raw);
  }

  if (Array.isArray(ov?.sectionOrder)) {
    out.sectionOrder = ov.sectionOrder.map((s: any) => String(s)).filter(Boolean);
  }
  if (Array.isArray(ov?.removedSectionKeys)) {
    out.removedSectionKeys = ov.removedSectionKeys.map((s: any) => String(s)).filter(Boolean);
  }

  if (ov?.sections && typeof ov.sections === 'object') {
    out.sections = {};
    for (const [k, v] of Object.entries(ov.sections)) {
      const key = String(k || '').trim();
      if (!key) continue;
      const patch: any = {};
      if ((v as any)?.title != null) patch.title = String((v as any).title);
      if (Object.prototype.hasOwnProperty.call((v as any) || {}, 'parentKey')) {
        const pk = (v as any).parentKey;
        patch.parentKey = pk === null ? null : (pk != null ? String(pk) : null);
      }
      const levelRaw = (v as any)?.level;
      if (levelRaw === 1 || levelRaw === 2 || levelRaw === 3) patch.level = levelRaw;
      if ((v as any)?.instruction != null) patch.instruction = String((v as any).instruction);
      if ((v as any)?.customInstructions != null) patch.customInstructions = String((v as any).customInstructions);
      out.sections[key] = patch;
    }
  }

  if (ov?.addedSections && typeof ov.addedSections === 'object') {
    out.addedSections = {};
    for (const [k, v] of Object.entries(ov.addedSections)) {
      const key = String(k || '').trim();
      if (!key) continue;
      const section = normalizeSection(v);
      if (section) out.addedSections[key] = section;
    }
  }

  return out;
}

function normalizeFile(file: any): EffectiveTemplatesPersistence {
  const customTemplatesRaw = Array.isArray(file?.customTemplates) ? file.customTemplates : [];
  const customTemplates = customTemplatesRaw
    .map(normalizeTemplateSpec)
    .filter(Boolean) as TemplateSpec[];

  const overrides: Record<string, TemplateOverride> = {};
  if (file?.overrides && typeof file.overrides === 'object') {
    for (const [k, v] of Object.entries(file.overrides)) {
      const key = String(k || '').trim();
      if (!key) continue;
      overrides[key] = normalizeOverride(v);
    }
  }

  const deletedTemplateKeys = Array.isArray(file?.deletedTemplateKeys)
    ? file.deletedTemplateKeys.map((key: any) => String(key || '').trim()).filter(Boolean)
    : [];

  return { customTemplates, overrides, deletedTemplateKeys };
}

export async function loadTemplatesPersistence(): Promise<EffectiveTemplatesPersistence> {
  const paths = await getTemplatesPaths();
  for (const path of paths) {
    try {
      const exists = await invoke<boolean>('file_exists', { path });
      if (!exists) continue;
      const json = await invoke<string>('load_settings', { path });
      const parsed = JSON.parse(json);
      return normalizeFile(parsed);
    } catch (error) {
      console.warn('[templatesService] Failed loading templates from path:', path, error);
    }
  }
  return { customTemplates: [], overrides: {}, deletedTemplateKeys: [] };
}

export async function saveTemplatesPersistence(persistence: EffectiveTemplatesPersistence): Promise<void> {
  const file: TemplatesPersistenceFile = {
    meta: { schema_version: '1', updated: new Date().toISOString() },
    customTemplates: persistence.customTemplates,
    overrides: persistence.overrides,
    deletedTemplateKeys: persistence.deletedTemplateKeys,
  };
  const contents = JSON.stringify(file, null, 2);

  const paths = await getTemplatesPaths();
  let lastError: unknown = null;
  for (const path of paths) {
    try {
      await invoke('save_settings', { path, contents });
      return;
    } catch (error) {
      lastError = error;
      console.warn('[templatesService] Failed saving templates to path:', path, error);
    }
  }

  if (lastError) {
    console.error('[templatesService] Unable to save templates persistence:', lastError);
  }
}
