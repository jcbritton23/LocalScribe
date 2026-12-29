import { invoke } from '@tauri-apps/api/core';

import { openDialogWithPrivacyGuard, saveDialogWithPrivacyGuard } from '../lib/dialogWithPrivacyGuard';
import defaultTerminology from '../data/default_terminology_library.json';
import { terminologyStarterPacks } from '../data/terminologyStarterPacks';
import defaultTestLibraryData from '../data/test_reference_library.json';
import { STARTER_TEMPLATES } from '../templates/seeds';
import { templateUsesThinking } from '../templates/types';
import type { Template, TemplateSection, TemplateSpec } from '../stores/templateStore';
import type { StyleCard, StyleDimensions, StyleEnabledMap } from '../stores/styleCardsStore';
import type { TerminologyEntry, TerminologyLibrary } from './referenceLibrariesService';
import {
  loadTerminologyLibrary,
  saveTerminologyLibrary,
} from './referenceLibrariesService';
import {
  loadEffectivePsychTestsLibrary,
  saveActivePsychTestsLibrary,
} from './psychTestsLibraryService';
import type { TestLibrary, TestMetadata } from '../prompting/testLookup';

export const LOCALSCRIBE_TRANSFER_SCHEMA = 'localscribe.pack';
export const LOCALSCRIBE_TRANSFER_EXTENSION = 'localscribe-pack';

const MAX_TEMPLATES = 50;
const MAX_TERMINOLOGY_ENTRIES = 1000;
const MAX_TEST_MEASURES = 250;
const MAX_WRITING_STYLES = 100;
const MAX_TEMPLATE_STYLE_PAIRINGS = 100;
const MAX_TEXT_LENGTH = 12000;
const MAX_SECTION_INSTRUCTION_LENGTH = 6000;
const MAX_IMPORT_FILE_BYTES = 5 * 1024 * 1024;

export interface LocalScribeTransferFile {
  schema: 'localscribe.pack';
  schemaVersion: number;
  exportedAt: string;
  name: string;
  contents: {
    templates: TemplateSpec[];
    terminologyCategories: LocalScribeTransferTerminologyCategory[];
    testMeasures: LocalScribeTransferTestMeasure[];
    writingStyles: LocalScribeTransferWritingStyle[];
    templateStylePairings: LocalScribeTransferTemplateStylePairing[];
  };
}

export interface LocalScribeTransferTerminologyCategory {
  name: string;
  entries: TerminologyEntry[];
}

export interface LocalScribeTransferTestMeasure {
  category: string;
  key: string;
  metadata: TestMetadata;
}

export interface LocalScribeTransferWritingStyle {
  id: string;
  name: string;
  isPreset: boolean;
  isCustom: boolean;
  dimensions: StyleDimensions;
  enabled?: StyleEnabledMap;
  description?: string;
  customText?: string;
  customPhrases?: string[];
}

export interface LocalScribeTransferTemplateStylePairing {
  id: string;
  templateKey: string;
  templateName: string;
  templateCategory?: TemplateSpec['category'];
  writingStyleId: string;
  writingStyleName: string;
}

export interface TransferInventory {
  templates: TemplateSpec[];
  terminologyCategories: LocalScribeTransferTerminologyCategory[];
  testMeasures: LocalScribeTransferTestMeasure[];
  writingStyles: LocalScribeTransferWritingStyle[];
  templateStylePairings: LocalScribeTransferTemplateStylePairing[];
}

export interface TransferSelection {
  templateKeys: string[];
  terminologyCategoryNames: string[];
  terminologyEntryIds?: string[];
  testMeasureIds: string[];
  writingStyleIds: string[];
  templateStylePairingIds: string[];
}

type NormalizedTransferSelection = Omit<TransferSelection, 'terminologyEntryIds'> & {
  terminologyEntryIds: string[];
};

export function normalizeTransferSelection(selection: Partial<TransferSelection> | null | undefined): NormalizedTransferSelection {
  return {
    templateKeys: Array.isArray(selection?.templateKeys) ? selection.templateKeys : [],
    terminologyCategoryNames: Array.isArray(selection?.terminologyCategoryNames) ? selection.terminologyCategoryNames : [],
    terminologyEntryIds: Array.isArray(selection?.terminologyEntryIds) ? selection.terminologyEntryIds : [],
    testMeasureIds: Array.isArray(selection?.testMeasureIds) ? selection.testMeasureIds : [],
    writingStyleIds: Array.isArray(selection?.writingStyleIds) ? selection.writingStyleIds : [],
    templateStylePairingIds: Array.isArray(selection?.templateStylePairingIds) ? selection.templateStylePairingIds : [],
  };
}

export interface TransferDuplicateInfo {
  duplicateTemplateKeys: string[];
  duplicateTerminologyEntryIds: string[];
  duplicateTestMeasureIds: string[];
  duplicateWritingStyleIds: string[];
  duplicateTemplateStylePairingIds: string[];
}

export interface TransferImportPreview {
  file: LocalScribeTransferFile;
  inventory: TransferInventory;
  duplicates: TransferDuplicateInfo;
  recommendedSelection: TransferSelection;
  counts: {
    templates: number;
    terminologyCategories: number;
    terminologyEntries: number;
    testMeasures: number;
    writingStyles: number;
    templateStylePairings: number;
  };
}

export interface TransferImportSummary {
  imported: {
    templates: number;
    terminologyEntries: number;
    testMeasures: number;
    writingStyles: number;
    templateStylePairings: number;
  };
  skipped: {
    duplicateTemplates: number;
    duplicateTerminologyEntries: number;
    duplicateTestMeasures: number;
    duplicateWritingStyles: number;
    duplicateTemplateStylePairings: number;
    unselectedTemplates: number;
    unselectedTerminologyEntries: number;
    unselectedTestMeasures: number;
    unselectedWritingStyles: number;
    unselectedTemplateStylePairings: number;
    unresolvedTemplateStylePairings: number;
    alreadyPairedTemplateStylePairings: number;
  };
}

export function normalizeTransferMatchKey(value: string): string {
  return String(value || '').trim().replace(/\s+/g, ' ').toLowerCase();
}

export function getTestMeasureId(measure: LocalScribeTransferTestMeasure): string {
  return `${measure.category}::${measure.key}`;
}

export function countTerminologyEntries(categories: LocalScribeTransferTerminologyCategory[]): number {
  return categories.reduce((sum, category) => sum + (category.entries || []).length, 0);
}

const DEFAULT_TERMINOLOGY_LIBRARY = defaultTerminology as TerminologyLibrary;
const DEFAULT_TEST_LIBRARY = defaultTestLibraryData as unknown as TestLibrary;

function clampText(value: unknown, maxLength = MAX_TEXT_LENGTH): string {
  return String(value ?? '').slice(0, maxLength);
}

function normalizeTemplateCategory(category: unknown): TemplateSpec['category'] {
  const value = String(category || 'Misc').trim();
  const allowed = new Set(['Notes', 'Reports', 'Letters', 'Client-Facing', 'Utility', 'Misc']);
  return (allowed.has(value) ? value : 'Misc') as TemplateSpec['category'];
}

function sanitizeTemplateSection(section: any): TemplateSection | null {
  const key = clampText(section?.key, 180).trim();
  const title = clampText(section?.title || section?.name, 220).trim();
  if (!key || !title) return null;

  const levelRaw = Number(section?.level || 1);
  const level = levelRaw === 2 || levelRaw === 3 ? levelRaw : 1;
  const parentKey = section?.parentKey != null ? clampText(section.parentKey, 180).trim() : undefined;
  const instruction = section?.instruction != null
    ? clampText(section.instruction, MAX_SECTION_INSTRUCTION_LENGTH)
    : undefined;
  const customInstructions = section?.customInstructions != null
    ? clampText(section.customInstructions, MAX_SECTION_INSTRUCTION_LENGTH)
    : undefined;

  return {
    key,
    title,
    name: title,
    level: level as 1 | 2 | 3,
    parentKey: parentKey || undefined,
    instruction,
    customInstructions,
  };
}

function sanitizeTemplate(template: any): TemplateSpec | null {
  const name = clampText(template?.name, 220).trim();
  const key = clampText(template?.key || template?.name, 220).trim();
  if (!name || !key) return null;
  const sections = Array.isArray(template?.sections)
    ? template.sections.map(sanitizeTemplateSection).filter(Boolean) as TemplateSection[]
    : [];
  return {
    key,
    name,
    category: normalizeTemplateCategory(template?.category),
    thinkingEnabled: typeof template?.thinkingEnabled === 'boolean' ? template.thinkingEnabled : undefined,
    sections,
    version: typeof template?.version === 'number' ? template.version : undefined,
  };
}

function sanitizeTerminologyEntry(entry: any): TerminologyEntry | null {
  const canonical = clampText(entry?.canonical, 500).trim();
  const aliases = Array.isArray(entry?.aliases)
    ? entry.aliases.map((alias: unknown) => clampText(alias, 300).trim()).filter(Boolean)
    : [];
  const definition = entry?.definition != null ? clampText(entry.definition, 4000).trim() : '';
  if (!canonical || (aliases.length === 0 && !definition)) return null;
  return {
    id: clampText(entry?.id || newTransferId('term'), 220).trim() || newTransferId('term'),
    category: entry?.category != null ? clampText(entry.category, 220).trim() || undefined : undefined,
    aliases,
    canonical,
    definition: definition || undefined,
  };
}

function sanitizeTestMetadata(metadata: any): TestMetadata | null {
  const name = clampText(metadata?.name, 500).trim();
  if (!name) return null;
  const aliases = Array.isArray(metadata?.aliases)
    ? metadata.aliases.map((alias: unknown) => clampText(alias, 300).trim()).filter(Boolean)
    : [];
  const cleanRecord = (input: any): Record<string, string> => {
    const out: Record<string, string> = {};
    if (!input || typeof input !== 'object' || Array.isArray(input)) return out;
    for (const [k, v] of Object.entries(input)) {
      const key = clampText(k, 300).trim();
      if (!key) continue;
      out[key] = clampText(v, 2500).trim();
    }
    return out;
  };
  const scoreTypes = Array.isArray(metadata?.scoreTypes)
    ? metadata.scoreTypes.filter((value: unknown) =>
        ['standard', 'tscore', 'scaled', 'percentile', 'raw', 'custom'].includes(String(value))
      )
    : undefined;

  return {
    name,
    aliases,
    publisher: metadata?.publisher != null ? clampText(metadata.publisher, 500).trim() : undefined,
    description: clampText(metadata?.description, 5000).trim(),
    indices: cleanRecord(metadata?.indices),
    subtests: cleanRecord(metadata?.subtests),
    scoring: cleanRecord(metadata?.scoring),
    scoreTypes,
  } as TestMetadata;
}

function sanitizeTestMeasure(measure: any): LocalScribeTransferTestMeasure | null {
  const category = clampText(measure?.category, 220).trim();
  const key = clampText(measure?.key, 220).trim();
  const metadata = sanitizeTestMetadata(measure?.metadata);
  if (!category || !key || !metadata) return null;
  return { category, key, metadata };
}

function sanitizeStyleDimensions(dimensions: any): StyleDimensions | null {
  const length = String(dimensions?.length || '').trim();
  const language = String(dimensions?.language || '').trim();
  const patientReference = String(dimensions?.patientReference || '').trim();
  const validLength = length === 'Concise' || length === 'Balanced' || length === 'Detailed';
  const validLanguage = language === 'Simple' || language === 'Balanced' || language === 'Technical';
  const validPatientReference = patientReference === 'Patient' || patientReference === 'Client';
  if (!validLength || !validLanguage || !validPatientReference) return null;
  return {
    length: length as StyleDimensions['length'],
    language: language as StyleDimensions['language'],
    patientReference: patientReference as StyleDimensions['patientReference'],
  };
}

function sanitizeStyleEnabled(enabled: any): StyleEnabledMap | undefined {
  if (!enabled || typeof enabled !== 'object' || Array.isArray(enabled)) return undefined;
  return {
    length: enabled.length !== false,
    language: enabled.language !== false,
    patientReference: enabled.patientReference !== false,
  };
}

function sanitizeWritingStyle(style: any): LocalScribeTransferWritingStyle | null {
  const id = clampText(style?.id || newTransferId('style'), 220).trim();
  const name = clampText(style?.name, 220).trim();
  const dimensions = sanitizeStyleDimensions(style?.dimensions);
  if (!id || !name || !dimensions) return null;
  const customPhrases = Array.isArray(style?.customPhrases)
    ? style.customPhrases.map((phrase: unknown) => clampText(phrase, 500).trim()).filter(Boolean)
    : undefined;
  return {
    id,
    name,
    isPreset: Boolean(style?.isPreset),
    isCustom: Boolean(style?.isCustom ?? !style?.isPreset),
    dimensions,
    enabled: sanitizeStyleEnabled(style?.enabled),
    description: style?.description != null ? clampText(style.description, 500).trim() || undefined : undefined,
    customText: style?.customText != null ? clampText(style.customText, 4000).trim() || undefined : undefined,
    customPhrases: customPhrases && customPhrases.length > 0 ? customPhrases : undefined,
  };
}

function getTemplateStylePairingId(templateKey: string, writingStyleId: string): string {
  return `${templateKey}::${writingStyleId}`;
}

function sanitizeTemplateStylePairing(pairing: any): LocalScribeTransferTemplateStylePairing | null {
  const templateKey = clampText(pairing?.templateKey, 220).trim();
  const templateName = clampText(pairing?.templateName, 220).trim();
  const writingStyleId = clampText(pairing?.writingStyleId, 220).trim();
  const writingStyleName = clampText(pairing?.writingStyleName, 220).trim();
  if (!templateKey || !templateName || !writingStyleId || !writingStyleName) return null;
  const templateCategory = pairing?.templateCategory != null
    ? normalizeTemplateCategory(pairing.templateCategory)
    : 'Misc';
  return {
    id: clampText(pairing?.id || getTemplateStylePairingId(templateKey, writingStyleId), 500).trim(),
    templateKey,
    templateName,
    templateCategory,
    writingStyleId,
    writingStyleName,
  };
}

function newTransferId(prefix: string): string {
  return `${prefix}-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

function decodeBytes(bytes: unknown): string {
  const arr = Array.isArray(bytes) ? new Uint8Array(bytes as number[]) : bytes;
  if (arr instanceof Uint8Array) {
    return new TextDecoder('utf-8', { fatal: false }).decode(arr);
  }
  return String(bytes || '');
}

function safeJsonParse(raw: string): any {
  try {
    return JSON.parse(raw);
  } catch {
    throw new Error('This transfer file is not valid JSON.');
  }
}

function getTransferContentsFromParsed(parsed: any): any {
  if (parsed?.schema && parsed.schema !== LOCALSCRIBE_TRANSFER_SCHEMA) {
    throw new Error('This is not a LocalScribe transfer file.');
  }

  if (parsed?.contents && typeof parsed.contents === 'object') {
    return parsed.contents;
  }

  const hasLegacyTransferArrays = [
    'templates',
    'terminologyCategories',
    'testMeasures',
    'writingStyles',
    'templateStylePairings',
  ].some((key) => Array.isArray(parsed?.[key]));
  if (hasLegacyTransferArrays) {
    return parsed;
  }

  throw new Error('This transfer file is missing its contents.');
}

function groupTerminologyByCategory(library: TerminologyLibrary): LocalScribeTransferTerminologyCategory[] {
  const groups = new Map<string, TerminologyEntry[]>();
  for (const entry of library.terminology || []) {
    const category = String(entry.category || 'Other').trim() || 'Other';
    if (!groups.has(category)) groups.set(category, []);
    groups.get(category)!.push({
      ...entry,
      aliases: [...(entry.aliases || [])],
    });
  }

  return Array.from(groups.entries())
    .map(([name, entries]) => ({ name, entries }))
    .sort((a, b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase()));
}

function flattenTestLibrary(library: TestLibrary): LocalScribeTransferTestMeasure[] {
  const measures: LocalScribeTransferTestMeasure[] = [];
  for (const [category, tests] of Object.entries(library || {})) {
    if (category === 'meta' || !tests || typeof tests !== 'object') continue;
    for (const [key, metadata] of Object.entries(tests)) {
      const sanitized = sanitizeTestMeasure({ category, key, metadata });
      if (sanitized) measures.push(sanitized);
    }
  }
  return measures.sort((a, b) =>
    (a.metadata.name || a.key).toLowerCase().localeCompare((b.metadata.name || b.key).toLowerCase())
  );
}

function buildTestLibraryWithMeasures(base: TestLibrary, measures: LocalScribeTransferTestMeasure[]): TestLibrary {
  const next: TestLibrary = { ...(base || {}) };
  for (const measure of measures) {
    const category = measure.category || 'custom';
    const currentCategory = next[category] && typeof next[category] === 'object' ? next[category] : {};
    next[category] = {
      ...currentCategory,
      [measure.key]: measure.metadata,
    };
  }
  return next;
}

function templateMatchKey(template: Pick<TemplateSpec, 'name' | 'category'>): string {
  return `${normalizeTransferMatchKey(template.name)}::${normalizeTransferMatchKey(template.category || 'Misc')}`;
}

function terminologyMatchKey(entry: TerminologyEntry): string {
  const category = normalizeTransferMatchKey(entry.category || 'Other');
  const abbreviation = normalizeTransferMatchKey((entry.aliases || [])[0] || '');
  const term = normalizeTransferMatchKey(entry.canonical || '');
  return `${category}::${abbreviation}::${term}`;
}

function testMeasureMatchKey(measure: LocalScribeTransferTestMeasure): string {
  return normalizeTransferMatchKey(measure.metadata?.name || measure.key);
}

function writingStyleMatchKey(style: Pick<LocalScribeTransferWritingStyle, 'name'>): string {
  return normalizeTransferMatchKey(style.name);
}

function templateStylePairingMatchKey(pairing: Pick<LocalScribeTransferTemplateStylePairing, 'templateName' | 'templateCategory' | 'writingStyleName'>): string {
  return `${normalizeTransferMatchKey(pairing.templateName)}::${normalizeTransferMatchKey(pairing.templateCategory || 'Misc')}::${normalizeTransferMatchKey(pairing.writingStyleName)}`;
}

function sectionsEqual(aSections: TemplateSection[] = [], bSections: TemplateSection[] = []): boolean {
  if (aSections.length !== bSections.length) return false;
  return aSections.every((section, index) => {
    const other = bSections[index];
    return section.key === other?.key
      && section.title === other?.title
      && (section.level || 1) === ((other as any)?.level || 1)
      && (section.parentKey || '') === (((other as any)?.parentKey) || '')
      && String((section as any).customInstructions || section.instruction || '') === String((other as any)?.customInstructions || other?.instruction || '');
  });
}

function isTemplateRecommended(template: Template): boolean {
  if (template.isCustom) return true;
  const starter = STARTER_TEMPLATES.find(seed => seed.key === template.key);
  if (!starter) return true;
  return template.name !== starter.name
    || (template.category || 'Misc') !== (starter.category || 'Misc')
    || templateUsesThinking(template) !== templateUsesThinking(starter)
    || !sectionsEqual(template.sections || [], starter.sections || []);
}

function normalizeTerminologyLibraryForComparison(lib: TerminologyLibrary): TerminologyLibrary {
  const terminology = Array.isArray(lib?.terminology)
    ? lib.terminology
        .map((entry) => sanitizeTerminologyEntry(entry))
        .filter(Boolean) as TerminologyEntry[]
    : [];
  const categories = Array.from(new Set(
    [
      ...(lib?.categories || []),
      ...terminology.map((entry) => String(entry.category || '').trim()).filter(Boolean),
    ].map((value) => String(value || '').trim()).filter(Boolean)
  )).sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase()));

  return {
    meta: lib?.meta,
    categories,
    terminology,
  };
}

function buildTerminologyBaselineEntries(): TerminologyEntry[] {
  const defaults = normalizeTerminologyLibraryForComparison(DEFAULT_TERMINOLOGY_LIBRARY).terminology || [];
  const starterEntries = terminologyStarterPacks.flatMap((pack) =>
    pack.entries.map((entry) => ({
      id: entry.id,
      category: pack.category,
      aliases: [...(entry.aliases || [])],
      canonical: entry.canonical,
      definition: entry.definition,
    }))
  );

  const baselineById = new Map<string, TerminologyEntry>();
  for (const entry of [...defaults, ...starterEntries]) {
    const sanitized = sanitizeTerminologyEntry(entry);
    if (!sanitized) continue;
    baselineById.set(sanitized.id, sanitized);
  }
  return Array.from(baselineById.values());
}

function terminologyEntriesEquivalent(a: TerminologyEntry, b: TerminologyEntry): boolean {
  return normalizeTransferMatchKey(a.category || 'Other') === normalizeTransferMatchKey(b.category || 'Other')
    && normalizeTransferMatchKey(a.canonical) === normalizeTransferMatchKey(b.canonical)
    && normalizeTransferMatchKey(a.definition || '') === normalizeTransferMatchKey(b.definition || '')
    && JSON.stringify((a.aliases || []).map(normalizeTransferMatchKey)) === JSON.stringify((b.aliases || []).map(normalizeTransferMatchKey));
}

function isTerminologyEntryRecommended(entry: TerminologyEntry, baselineEntries: TerminologyEntry[]): boolean {
  const baselineById = baselineEntries.find((candidate) => candidate.id === entry.id);
  if (baselineById) return !terminologyEntriesEquivalent(entry, baselineById);

  const matchKey = terminologyMatchKey(entry);
  const baselineByMeaning = baselineEntries.find((candidate) => terminologyMatchKey(candidate) === matchKey);
  if (baselineByMeaning) return !terminologyEntriesEquivalent(entry, baselineByMeaning);

  return true;
}

function testMetadataEquivalent(a: TestMetadata, b: TestMetadata): boolean {
  const cleanRecord = (value: Record<string, string> | undefined) =>
    Object.entries(value || {})
      .map(([key, entryValue]) => [normalizeTransferMatchKey(key), normalizeTransferMatchKey(entryValue)])
      .sort((left, right) => left[0].localeCompare(right[0]));
  const publisherA = normalizeTransferMatchKey((a as any)?.publisher || '');
  const publisherB = normalizeTransferMatchKey((b as any)?.publisher || '');

  return normalizeTransferMatchKey(a.name) === normalizeTransferMatchKey(b.name)
    && publisherA === publisherB
    && normalizeTransferMatchKey(a.description || '') === normalizeTransferMatchKey(b.description || '')
    && JSON.stringify((a.aliases || []).map(normalizeTransferMatchKey)) === JSON.stringify((b.aliases || []).map(normalizeTransferMatchKey))
    && JSON.stringify(cleanRecord(a.indices)) === JSON.stringify(cleanRecord(b.indices))
    && JSON.stringify(cleanRecord(a.subtests)) === JSON.stringify(cleanRecord(b.subtests))
    && JSON.stringify(cleanRecord(a.scoring)) === JSON.stringify(cleanRecord(b.scoring))
    && JSON.stringify((a.scoreTypes || []).map(normalizeTransferMatchKey)) === JSON.stringify((b.scoreTypes || []).map(normalizeTransferMatchKey));
}

function isTestMeasureRecommended(measure: LocalScribeTransferTestMeasure, baselineMeasures: LocalScribeTransferTestMeasure[]): boolean {
  const baselineByKey = baselineMeasures.find((candidate) => candidate.category === measure.category && candidate.key === measure.key);
  if (baselineByKey) return !testMetadataEquivalent(measure.metadata, baselineByKey.metadata);

  const baselineByName = baselineMeasures.find((candidate) => testMeasureMatchKey(candidate) === testMeasureMatchKey(measure));
  if (baselineByName) return !testMetadataEquivalent(measure.metadata, baselineByName.metadata);

  return true;
}

function styleEnabledEquivalent(a?: StyleEnabledMap, b?: StyleEnabledMap): boolean {
  return (a?.length !== false) === (b?.length !== false)
    && (a?.language !== false) === (b?.language !== false)
    && (a?.patientReference !== false) === (b?.patientReference !== false);
}

function writingStylesEquivalent(a: LocalScribeTransferWritingStyle, b: LocalScribeTransferWritingStyle): boolean {
  return normalizeTransferMatchKey(a.name) === normalizeTransferMatchKey(b.name)
    && a.isPreset === b.isPreset
    && a.isCustom === b.isCustom
    && a.dimensions.length === b.dimensions.length
    && a.dimensions.language === b.dimensions.language
    && a.dimensions.patientReference === b.dimensions.patientReference
    && styleEnabledEquivalent(a.enabled, b.enabled)
    && normalizeTransferMatchKey(a.description || '') === normalizeTransferMatchKey(b.description || '')
    && normalizeTransferMatchKey(a.customText || '') === normalizeTransferMatchKey(b.customText || '')
    && JSON.stringify((a.customPhrases || []).map(normalizeTransferMatchKey)) === JSON.stringify((b.customPhrases || []).map(normalizeTransferMatchKey));
}

export function buildRecommendedExportSelection(
  inventory: TransferInventory,
  templates: Template[],
  writingStyles: StyleCard[]
): TransferSelection {
  const currentTemplatesByKey = new Map(templates.map((template) => [template.key, template]));
  const baselineTerminologyEntries = buildTerminologyBaselineEntries();
  const baselineMeasures = flattenTestLibrary(DEFAULT_TEST_LIBRARY);

  const recommendedTemplateKeys = inventory.templates
    .filter((templateSpec) => {
      const current = currentTemplatesByKey.get(templateSpec.key);
      return current ? isTemplateRecommended(current) : true;
    })
    .map((template) => template.key);

  const recommendedTerminologyEntries = inventory.terminologyCategories.flatMap((category) =>
    category.entries
      .filter((entry) => isTerminologyEntryRecommended({ ...entry, category: entry.category || category.name }, baselineTerminologyEntries))
      .map((entry) => ({ ...entry, categoryName: category.name }))
  );
  const recommendedEntryIds = recommendedTerminologyEntries.map((entry) => entry.id);
  const recommendedCategoryNames = Array.from(new Set(recommendedTerminologyEntries.map((entry) => entry.categoryName)));

  const recommendedTestMeasures = inventory.testMeasures
    .filter((measure) => isTestMeasureRecommended(measure, baselineMeasures))
    .map(getTestMeasureId);

  const recommendedWritingStyles = inventory.writingStyles
    .filter((style) => style.isCustom)
    .map((style) => style.id);

  const writingStyleSelection = new Set(recommendedWritingStyles);
  const templateSelection = new Set(recommendedTemplateKeys);
  const recommendedPairings = inventory.templateStylePairings
    .filter((pairing) => templateSelection.has(pairing.templateKey) && (
      writingStyleSelection.has(pairing.writingStyleId)
      || Boolean(writingStyles.find((style) => style.id === pairing.writingStyleId && style.isPreset))
    ))
    .map((pairing) => pairing.id);

  return {
    templateKeys: recommendedTemplateKeys,
    terminologyCategoryNames: recommendedCategoryNames,
    terminologyEntryIds: recommendedEntryIds,
    testMeasureIds: recommendedTestMeasures,
    writingStyleIds: recommendedWritingStyles,
    templateStylePairingIds: recommendedPairings,
  };
}

export async function loadTransferInventory(templates: Template[], writingStyles: StyleCard[]): Promise<TransferInventory> {
  const terminologyLibrary = await loadTerminologyLibrary();
  const psychTestsLibrary = await loadEffectivePsychTestsLibrary({ forceReload: true });
  const allSanitizedStyles = writingStyles
    .map(sanitizeWritingStyle)
    .filter(Boolean) as LocalScribeTransferWritingStyle[];
  const sanitizedStyles = allSanitizedStyles.filter((style) => style.isCustom);
  const styleById = new Map(allSanitizedStyles.map((style) => [style.id, style]));
  const sanitizedTemplates = templates
    .filter(template => !template.meta?.deprecated)
    .map(sanitizeTemplate)
    .filter(Boolean) as TemplateSpec[];
  const pairings = templates
    .filter((template) => !template.meta?.deprecated && Boolean(template.pairedWritingStyleId))
    .map((template) => {
      const style = template.pairedWritingStyleId ? styleById.get(template.pairedWritingStyleId) : null;
      if (!style) return null;
      return sanitizeTemplateStylePairing({
        templateKey: template.key,
        templateName: template.name,
        templateCategory: template.category,
        writingStyleId: style.id,
        writingStyleName: style.name,
      });
    })
    .filter(Boolean) as LocalScribeTransferTemplateStylePairing[];
  return {
    templates: sanitizedTemplates,
    terminologyCategories: groupTerminologyByCategory(terminologyLibrary),
    testMeasures: flattenTestLibrary(psychTestsLibrary),
    writingStyles: sanitizedStyles,
    templateStylePairings: pairings,
  };
}

export function buildTransferFile(inventory: TransferInventory, selection: TransferSelection): LocalScribeTransferFile {
  const safeSelection = normalizeTransferSelection(selection);
  const templateSet = new Set(safeSelection.templateKeys);
  const terminologyCategorySet = new Set(safeSelection.terminologyCategoryNames.map(normalizeTransferMatchKey));
  const terminologyEntrySet = safeSelection.terminologyEntryIds.length > 0 ? new Set(safeSelection.terminologyEntryIds) : null;
  const testMeasureSet = new Set(safeSelection.testMeasureIds);
  const writingStyleSet = new Set(safeSelection.writingStyleIds);
  const pairingSet = new Set(safeSelection.templateStylePairingIds);

  const templates = inventory.templates
    .filter(template => templateSet.has(template.key))
    .map(sanitizeTemplate)
    .filter(Boolean) as TemplateSpec[];

  const terminologyCategories = inventory.terminologyCategories
    .map(category => ({
      name: category.name,
      entries: category.entries.filter(entry => {
        const categorySelected = terminologyCategorySet.has(normalizeTransferMatchKey(category.name));
        const entrySelected = !terminologyEntrySet || terminologyEntrySet.has(entry.id);
        return categorySelected && entrySelected;
      }).map(sanitizeTerminologyEntry).filter(Boolean) as TerminologyEntry[],
    }))
    .filter(category => category.entries.length > 0);

  const testMeasures = inventory.testMeasures
    .filter(measure => testMeasureSet.has(getTestMeasureId(measure)))
    .map(sanitizeTestMeasure)
    .filter(Boolean) as LocalScribeTransferTestMeasure[];

  const writingStyles = inventory.writingStyles
    .filter((style) => writingStyleSet.has(style.id))
    .map(sanitizeWritingStyle)
    .filter(Boolean) as LocalScribeTransferWritingStyle[];

  const templateStylePairings = inventory.templateStylePairings
    .filter((pairing) => pairingSet.has(pairing.id))
    .map(sanitizeTemplateStylePairing)
    .filter(Boolean) as LocalScribeTransferTemplateStylePairing[];

  assertTransferLimits({ templates, terminologyCategories, testMeasures, writingStyles, templateStylePairings });

  return {
    schema: LOCALSCRIBE_TRANSFER_SCHEMA,
    schemaVersion: 1,
    exportedAt: new Date().toISOString(),
    name: 'LocalScribe Template & Library Transfer',
    contents: {
      templates,
      terminologyCategories,
      testMeasures,
      writingStyles,
      templateStylePairings,
    },
  };
}

export async function exportTransferFile(pack: LocalScribeTransferFile): Promise<string | null> {
  const date = new Date().toISOString().slice(0, 10);
  const path = await saveDialogWithPrivacyGuard({
    defaultPath: `localscribe-template-library-transfer-${date}.${LOCALSCRIBE_TRANSFER_EXTENSION}`,
    filters: [
      { name: 'LocalScribe transfer file', extensions: [LOCALSCRIBE_TRANSFER_EXTENSION] },
      { name: 'JSON', extensions: ['json'] },
    ],
  });
  if (!path) return null;
  const finalPath = path.toLowerCase().endsWith(`.${LOCALSCRIBE_TRANSFER_EXTENSION}`)
    ? path
    : `${path}.${LOCALSCRIBE_TRANSFER_EXTENSION}`;
  await invoke('save_user_export_file', {
    path: finalPath,
    contents: JSON.stringify(pack, null, 2),
  });
  return finalPath;
}

export async function chooseAndPreviewTransferImport(
  existingTemplates: Template[],
  existingWritingStyles: StyleCard[]
): Promise<TransferImportPreview | null> {
  const selected = await openDialogWithPrivacyGuard({
    multiple: false,
    filters: [
      { name: 'LocalScribe transfer file', extensions: [LOCALSCRIBE_TRANSFER_EXTENSION] },
      { name: 'JSON', extensions: ['json'] },
    ],
  });
  const path = Array.isArray(selected) ? selected[0] : selected;
  if (!path) return null;
  const bytes = await invoke<number[]>('read_binary_file', { path });
  if (Array.isArray(bytes) && bytes.length > MAX_IMPORT_FILE_BYTES) {
    throw new Error('This transfer file is too large for LocalScribe to import.');
  }
  const preview = previewTransferImport(decodeBytes(bytes), existingTemplates, existingWritingStyles);
  const duplicates = await detectRuntimeDuplicates(preview.inventory, existingTemplates, existingWritingStyles);
  const duplicateTemplates = new Set(duplicates.duplicateTemplateKeys);
  const duplicateTerms = new Set(duplicates.duplicateTerminologyEntryIds);
  const duplicateMeasures = new Set(duplicates.duplicateTestMeasureIds);
  const duplicateStyles = new Set(duplicates.duplicateWritingStyleIds);
  const duplicatePairings = new Set(duplicates.duplicateTemplateStylePairingIds);
  return {
    ...preview,
    duplicates,
    recommendedSelection: {
      templateKeys: preview.inventory.templates
        .filter(template => !duplicateTemplates.has(template.key))
        .map(template => template.key),
      terminologyCategoryNames: preview.inventory.terminologyCategories.map(category => category.name),
      terminologyEntryIds: preview.inventory.terminologyCategories
        .flatMap(category => category.entries)
        .filter(entry => !duplicateTerms.has(entry.id))
        .map(entry => entry.id),
      testMeasureIds: preview.inventory.testMeasures
        .filter(measure => !duplicateMeasures.has(getTestMeasureId(measure)))
        .map(getTestMeasureId),
      writingStyleIds: preview.inventory.writingStyles
        .filter((style) => !duplicateStyles.has(style.id))
        .map((style) => style.id),
      templateStylePairingIds: preview.inventory.templateStylePairings
        .filter((pairing) => !duplicatePairings.has(pairing.id))
        .map((pairing) => pairing.id),
    },
  };
}

export function previewTransferImport(rawJson: string, existingTemplates: Template[], existingWritingStyles: StyleCard[]): TransferImportPreview {
  const parsed = safeJsonParse(rawJson);
  const contents = getTransferContentsFromParsed(parsed);

  const templates = Array.isArray(contents.templates)
    ? contents.templates.map(sanitizeTemplate).filter(Boolean) as TemplateSpec[]
    : [];

  const terminologyCategories = Array.isArray(contents.terminologyCategories)
    ? contents.terminologyCategories.map((category: any) => {
        const name = clampText(category?.name, 220).trim();
        const entries = Array.isArray(category?.entries)
          ? category.entries
              .map((entry: any) => sanitizeTerminologyEntry({ ...entry, category: entry?.category || name }))
              .filter(Boolean) as TerminologyEntry[]
          : [];
        return name && entries.length > 0 ? { name, entries } : null;
      }).filter(Boolean) as LocalScribeTransferTerminologyCategory[]
    : [];

  const testMeasures = Array.isArray(contents.testMeasures)
    ? contents.testMeasures.map(sanitizeTestMeasure).filter(Boolean) as LocalScribeTransferTestMeasure[]
    : [];

  const writingStyles = Array.isArray(contents.writingStyles)
    ? contents.writingStyles.map(sanitizeWritingStyle).filter(Boolean) as LocalScribeTransferWritingStyle[]
    : [];

  const templateStylePairings = Array.isArray(contents.templateStylePairings)
    ? contents.templateStylePairings.map(sanitizeTemplateStylePairing).filter(Boolean) as LocalScribeTransferTemplateStylePairing[]
    : [];

  const file: LocalScribeTransferFile = {
    schema: LOCALSCRIBE_TRANSFER_SCHEMA,
    schemaVersion: Number(parsed.schemaVersion || 1),
    exportedAt: clampText(parsed.exportedAt || '', 100).trim() || new Date().toISOString(),
    name: clampText(parsed.name || 'LocalScribe Template & Library Transfer', 300).trim(),
    contents: { templates, terminologyCategories, testMeasures, writingStyles, templateStylePairings },
  };

  assertTransferLimits(file.contents);

  const inventory = file.contents;
  const duplicates = detectDuplicatesForPreview(inventory, existingTemplates, existingWritingStyles);
  const duplicateTemplates = new Set(duplicates.duplicateTemplateKeys);
  const duplicateTerms = new Set(duplicates.duplicateTerminologyEntryIds);
  const duplicateMeasures = new Set(duplicates.duplicateTestMeasureIds);
  const duplicateStyles = new Set(duplicates.duplicateWritingStyleIds);
  const duplicatePairings = new Set(duplicates.duplicateTemplateStylePairingIds);

  return {
    file,
    inventory,
    duplicates,
    recommendedSelection: {
      templateKeys: inventory.templates.filter(template => !duplicateTemplates.has(template.key)).map(template => template.key),
      terminologyCategoryNames: inventory.terminologyCategories.map(category => category.name),
      terminologyEntryIds: inventory.terminologyCategories
        .flatMap(category => category.entries)
        .filter(entry => !duplicateTerms.has(entry.id))
        .map(entry => entry.id),
      testMeasureIds: inventory.testMeasures
        .filter(measure => !duplicateMeasures.has(getTestMeasureId(measure)))
        .map(getTestMeasureId),
      writingStyleIds: inventory.writingStyles
        .filter((style) => !duplicateStyles.has(style.id))
        .map((style) => style.id),
      templateStylePairingIds: inventory.templateStylePairings
        .filter((pairing) => !duplicatePairings.has(pairing.id))
        .map((pairing) => pairing.id),
    },
    counts: {
      templates: inventory.templates.length,
      terminologyCategories: inventory.terminologyCategories.length,
      terminologyEntries: countTerminologyEntries(inventory.terminologyCategories),
      testMeasures: inventory.testMeasures.length,
      writingStyles: inventory.writingStyles.length,
      templateStylePairings: inventory.templateStylePairings.length,
    },
  };
}

function assertTransferLimits(contents: LocalScribeTransferFile['contents']) {
  const templateCount = contents.templates.length;
  const terminologyEntryCount = countTerminologyEntries(contents.terminologyCategories);
  const testMeasureCount = contents.testMeasures.length;
  const writingStyleCount = contents.writingStyles.length;
  const templateStylePairingCount = contents.templateStylePairings.length;
  if (templateCount > MAX_TEMPLATES) {
    throw new Error(`Transfer files can include up to ${MAX_TEMPLATES} templates.`);
  }
  if (terminologyEntryCount > MAX_TERMINOLOGY_ENTRIES) {
    throw new Error(`Transfer files can include up to ${MAX_TERMINOLOGY_ENTRIES} terminology entries.`);
  }
  if (testMeasureCount > MAX_TEST_MEASURES) {
    throw new Error(`Transfer files can include up to ${MAX_TEST_MEASURES} test measures.`);
  }
  if (writingStyleCount > MAX_WRITING_STYLES) {
    throw new Error(`Transfer files can include up to ${MAX_WRITING_STYLES} writing styles.`);
  }
  if (templateStylePairingCount > MAX_TEMPLATE_STYLE_PAIRINGS) {
    throw new Error(`Transfer files can include up to ${MAX_TEMPLATE_STYLE_PAIRINGS} template/style pairings.`);
  }
}

function resolveExistingTemplateForPairing(
  pairing: LocalScribeTransferTemplateStylePairing,
  existingTemplates: Template[]
): Template | undefined {
  return existingTemplates.find((template) =>
    templateMatchKey({
      name: template.name,
      category: template.category,
    }) === templateMatchKey({
      name: pairing.templateName,
      category: pairing.templateCategory,
    })
  );
}

function resolveExistingStyleForPairing(
  pairing: LocalScribeTransferTemplateStylePairing,
  existingWritingStyles: StyleCard[]
): StyleCard | undefined {
  return existingWritingStyles.find((style) =>
    style.id === pairing.writingStyleId
    || writingStyleMatchKey({ name: style.name }) === normalizeTransferMatchKey(pairing.writingStyleName)
  );
}

function detectDuplicatesForPreview(
  inventory: TransferInventory,
  existingTemplates: Template[],
  existingWritingStyles: StyleCard[]
): TransferDuplicateInfo {
  const existingTemplateKeys = new Set(existingTemplates.map(templateMatchKey));
  const existingWritingStyleKeys = new Set(existingWritingStyles.map((style) => writingStyleMatchKey({ name: style.name })));
  return {
    duplicateTemplateKeys: inventory.templates
      .filter(template => existingTemplateKeys.has(templateMatchKey(template)))
      .map(template => template.key),
    duplicateTerminologyEntryIds: [],
    duplicateTestMeasureIds: [],
    duplicateWritingStyleIds: inventory.writingStyles
      .filter((style) => existingWritingStyleKeys.has(writingStyleMatchKey(style)))
      .map((style) => style.id),
    duplicateTemplateStylePairingIds: inventory.templateStylePairings
      .filter((pairing) => {
        const template = resolveExistingTemplateForPairing(pairing, existingTemplates);
        const style = resolveExistingStyleForPairing(pairing, existingWritingStyles);
        return Boolean(template && style && template.pairedWritingStyleId === style.id);
      })
      .map((pairing) => pairing.id),
  };
}

async function detectRuntimeDuplicates(
  inventory: TransferInventory,
  existingTemplates: Template[],
  existingWritingStyles: StyleCard[]
): Promise<TransferDuplicateInfo> {
  const terminologyLibrary = await loadTerminologyLibrary();
  const psychTestsLibrary = await loadEffectivePsychTestsLibrary({ forceReload: true });
  const existingTemplateKeys = new Set(existingTemplates.map(templateMatchKey));
  const existingTerminologyKeys = new Set((terminologyLibrary.terminology || []).map(terminologyMatchKey));
  const existingTestKeys = new Set(flattenTestLibrary(psychTestsLibrary).map(testMeasureMatchKey));
  const existingWritingStyleKeys = new Set(existingWritingStyles.map((style) => writingStyleMatchKey({ name: style.name })));

  return {
    duplicateTemplateKeys: inventory.templates
      .filter(template => existingTemplateKeys.has(templateMatchKey(template)))
      .map(template => template.key),
    duplicateTerminologyEntryIds: inventory.terminologyCategories
      .flatMap(category => category.entries.map(entry => ({ ...entry, category: entry.category || category.name })))
      .filter(entry => existingTerminologyKeys.has(terminologyMatchKey(entry)))
      .map(entry => entry.id),
    duplicateTestMeasureIds: inventory.testMeasures
      .filter(measure => existingTestKeys.has(testMeasureMatchKey(measure)))
      .map(getTestMeasureId),
    duplicateWritingStyleIds: inventory.writingStyles
      .filter((style) => existingWritingStyleKeys.has(writingStyleMatchKey(style)))
      .map((style) => style.id),
    duplicateTemplateStylePairingIds: inventory.templateStylePairings
      .filter((pairing) => {
        const template = resolveExistingTemplateForPairing(pairing, existingTemplates);
        const style = resolveExistingStyleForPairing(pairing, existingWritingStyles);
        return Boolean(template && style && template.pairedWritingStyleId === style.id);
      })
      .map((pairing) => pairing.id),
  };
}

function makeUniqueTemplateName(name: string, existingTemplates: TemplateSpec[]): string {
  const existing = new Set(existingTemplates.map(template => normalizeTransferMatchKey(template.name)));
  const base = name.trim() || 'Imported Template';
  if (!existing.has(normalizeTransferMatchKey(base))) return base;
  let i = 2;
  while (existing.has(normalizeTransferMatchKey(`${base} ${i}`))) i += 1;
  return `${base} ${i}`;
}

function makeUniqueTestKey(key: string, category: string, library: TestLibrary): string {
  const base = key.trim() || 'Imported Test';
  const existing = new Set(Object.keys((library[category] || {}) as Record<string, TestMetadata>).map(normalizeTransferMatchKey));
  if (!existing.has(normalizeTransferMatchKey(base))) return base;
  let i = 2;
  while (existing.has(normalizeTransferMatchKey(`${base} ${i}`))) i += 1;
  return `${base} ${i}`;
}

function makeUniqueStyleName(name: string, existingStyles: Pick<LocalScribeTransferWritingStyle, 'name'>[]): string {
  const existing = new Set(existingStyles.map((style) => writingStyleMatchKey(style)));
  const base = name.trim() || 'Imported Style';
  if (!existing.has(normalizeTransferMatchKey(base))) return base;
  let i = 2;
  while (existing.has(normalizeTransferMatchKey(`${base} ${i}`))) i += 1;
  return `${base} ${i}`;
}

export async function importTransferSelection(
  preview: TransferImportPreview,
  selection: TransferSelection,
  existingTemplates: Template[],
  existingWritingStyles: StyleCard[],
  addTemplate: (template: Omit<Template, 'id' | 'isCustom'>) => Template,
  flushTemplates: () => Promise<void>,
  addWritingStyle: (style: Omit<StyleCard, 'id'> & { id?: string }) => StyleCard,
  setTemplatePairedWritingStyle: (templateKey: string, styleId: string | null | undefined) => void,
  flushTemplatePairings: () => Promise<void>
): Promise<TransferImportSummary> {
  const safeSelection = normalizeTransferSelection(selection);
  const selectedTemplates = new Set(safeSelection.templateKeys);
  const selectedTermEntries = new Set(safeSelection.terminologyEntryIds);
  const selectedMeasures = new Set(safeSelection.testMeasureIds);
  const selectedWritingStyles = new Set(safeSelection.writingStyleIds);
  const selectedPairings = new Set(safeSelection.templateStylePairingIds);
  const runtimeDuplicates = await detectRuntimeDuplicates(preview.inventory, existingTemplates, existingWritingStyles);
  const duplicateTemplates = new Set(runtimeDuplicates.duplicateTemplateKeys);
  const duplicateTerms = new Set(runtimeDuplicates.duplicateTerminologyEntryIds);
  const duplicateMeasures = new Set(runtimeDuplicates.duplicateTestMeasureIds);
  const duplicateWritingStyles = new Set(runtimeDuplicates.duplicateWritingStyleIds);
  const duplicatePairings = new Set(runtimeDuplicates.duplicateTemplateStylePairingIds);

  let importedTemplates = 0;
  let importedTerminologyEntries = 0;
  let importedTestMeasures = 0;
  let importedWritingStyles = 0;
  let importedTemplateStylePairings = 0;
  let skippedUnselectedTemplates = 0;
  let skippedUnselectedTerms = 0;
  let skippedUnselectedMeasures = 0;
  let skippedUnselectedWritingStyles = 0;
  let skippedUnselectedPairings = 0;
  let skippedUnresolvedPairings = 0;
  let skippedAlreadyPaired = 0;

  const templatesForNames: TemplateSpec[] = existingTemplates.map(template => ({
    key: template.key,
    name: template.name,
    category: template.category,
    sections: template.sections || [],
  }));
  const importedTemplateKeyMap = new Map<string, string>();
  for (const template of preview.inventory.templates) {
    if (!selectedTemplates.has(template.key)) {
      skippedUnselectedTemplates += 1;
      continue;
    }
    if (duplicateTemplates.has(template.key)) continue;
    const safeName = makeUniqueTemplateName(template.name, templatesForNames);
    const createdTemplate = addTemplate({
      key: newTransferId('imported-template'),
      name: safeName,
      category: template.category || 'Misc',
      thinkingEnabled: template.thinkingEnabled,
      pairedWritingStyleId: undefined,
      sections: (template.sections || []).map(section => ({
        ...section,
        key: section.key || newTransferId('section'),
      })),
      version: template.version,
    } as Omit<Template, 'id' | 'isCustom'>);
    importedTemplateKeyMap.set(template.key, createdTemplate.key);
    templatesForNames.push({ ...template, name: safeName });
    importedTemplates += 1;
  }
  await flushTemplates();

  const existingStyleSnapshots: LocalScribeTransferWritingStyle[] = existingWritingStyles
    .map(sanitizeWritingStyle)
    .filter(Boolean) as LocalScribeTransferWritingStyle[];
  const styleNamesForUniqueness = [...existingStyleSnapshots];
  const importedWritingStyleIdMap = new Map<string, string>();
  for (const style of preview.inventory.writingStyles) {
    if (!selectedWritingStyles.has(style.id)) {
      skippedUnselectedWritingStyles += 1;
      continue;
    }
    if (duplicateWritingStyles.has(style.id)) continue;
    const safeName = makeUniqueStyleName(style.name, styleNamesForUniqueness);
    const createdStyle = addWritingStyle({
      name: safeName,
      isCustom: true,
      isPreset: false,
      dimensions: { ...style.dimensions },
      enabled: style.enabled ? { ...style.enabled } : undefined,
      description: style.description,
      customText: style.customText,
      customPhrases: style.customPhrases ? [...style.customPhrases] : undefined,
      snippets: style.customPhrases ? [...style.customPhrases] : undefined,
    });
    importedWritingStyleIdMap.set(style.id, createdStyle.id);
    styleNamesForUniqueness.push({ ...style, name: safeName, id: createdStyle.id });
    importedWritingStyles += 1;
  }

  const terminologyLibrary = await loadTerminologyLibrary();
  const importedTerminology: TerminologyEntry[] = [];
  for (const category of preview.inventory.terminologyCategories) {
    for (const entry of category.entries) {
      if (!selectedTermEntries.has(entry.id)) {
        skippedUnselectedTerms += 1;
        continue;
      }
      if (duplicateTerms.has(entry.id)) continue;
      importedTerminology.push({
        ...entry,
        id: newTransferId('term'),
        category: entry.category || category.name,
        aliases: [...(entry.aliases || [])],
      });
    }
  }
  if (importedTerminology.length > 0) {
    const categories = Array.from(new Set([
      ...(terminologyLibrary.categories || []),
      ...importedTerminology.map(entry => entry.category || '').filter(Boolean),
    ])).sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase()));
    await saveTerminologyLibrary({
      ...terminologyLibrary,
      categories,
      terminology: [...(terminologyLibrary.terminology || []), ...importedTerminology],
    });
    importedTerminologyEntries = importedTerminology.length;
  }

  const psychTestsLibrary = await loadEffectivePsychTestsLibrary({ forceReload: true });
  const importedMeasures: LocalScribeTransferTestMeasure[] = [];
  for (const measure of preview.inventory.testMeasures) {
    const id = getTestMeasureId(measure);
    if (!selectedMeasures.has(id)) {
      skippedUnselectedMeasures += 1;
      continue;
    }
    if (duplicateMeasures.has(id)) continue;
    const category = measure.category || 'custom';
    importedMeasures.push({
      ...measure,
      category,
      key: makeUniqueTestKey(measure.key, category, psychTestsLibrary),
      metadata: {
        ...measure.metadata,
        aliases: [...(measure.metadata.aliases || [])],
      },
    });
  }
  if (importedMeasures.length > 0) {
    await saveActivePsychTestsLibrary(buildTestLibraryWithMeasures(psychTestsLibrary, importedMeasures));
    importedTestMeasures = importedMeasures.length;
  }

  const templateLookup = new Map(existingTemplates.map((template) => [template.key, template]));
  for (const [sourceKey, importedKey] of importedTemplateKeyMap.entries()) {
    const importedTemplate = templatesForNames.find((template) => template.key === sourceKey);
    if (!importedTemplate) continue;
    templateLookup.set(importedKey, {
      id: importedKey,
      key: importedKey,
      name: importedTemplate.name,
      category: importedTemplate.category,
      sections: importedTemplate.sections,
      isCustom: true,
      pairedWritingStyleId: undefined,
    } as Template);
  }

  const findResolvedTemplateKey = (pairing: LocalScribeTransferTemplateStylePairing): string | null => {
    const importedKey = importedTemplateKeyMap.get(pairing.templateKey);
    if (importedKey) return importedKey;
    const existing = resolveExistingTemplateForPairing(pairing, existingTemplates);
    return existing?.key || null;
  };

  const findResolvedStyleId = (pairing: LocalScribeTransferTemplateStylePairing): string | null => {
    const importedId = importedWritingStyleIdMap.get(pairing.writingStyleId);
    if (importedId) return importedId;
    const existing = resolveExistingStyleForPairing(pairing, existingWritingStyles);
    return existing?.id || null;
  };

  for (const pairing of preview.inventory.templateStylePairings) {
    if (!selectedPairings.has(pairing.id)) {
      skippedUnselectedPairings += 1;
      continue;
    }
    if (duplicatePairings.has(pairing.id)) continue;
    const resolvedTemplateKey = findResolvedTemplateKey(pairing);
    const resolvedStyleId = findResolvedStyleId(pairing);
    if (!resolvedTemplateKey || !resolvedStyleId) {
      skippedUnresolvedPairings += 1;
      continue;
    }
    const targetTemplate = templateLookup.get(resolvedTemplateKey) || existingTemplates.find((template) => template.key === resolvedTemplateKey);
    if (!targetTemplate) {
      skippedUnresolvedPairings += 1;
      continue;
    }
    if (targetTemplate.pairedWritingStyleId) {
      skippedAlreadyPaired += 1;
      continue;
    }
    setTemplatePairedWritingStyle(resolvedTemplateKey, resolvedStyleId);
    importedTemplateStylePairings += 1;
  }
  if (importedTemplateStylePairings > 0) {
    await flushTemplatePairings();
  }

  return {
    imported: {
      templates: importedTemplates,
      terminologyEntries: importedTerminologyEntries,
      testMeasures: importedTestMeasures,
      writingStyles: importedWritingStyles,
      templateStylePairings: importedTemplateStylePairings,
    },
    skipped: {
      duplicateTemplates: runtimeDuplicates.duplicateTemplateKeys.length,
      duplicateTerminologyEntries: runtimeDuplicates.duplicateTerminologyEntryIds.length,
      duplicateTestMeasures: runtimeDuplicates.duplicateTestMeasureIds.length,
      duplicateWritingStyles: runtimeDuplicates.duplicateWritingStyleIds.length,
      duplicateTemplateStylePairings: runtimeDuplicates.duplicateTemplateStylePairingIds.length,
      unselectedTemplates: skippedUnselectedTemplates,
      unselectedTerminologyEntries: skippedUnselectedTerms,
      unselectedTestMeasures: skippedUnselectedMeasures,
      unselectedWritingStyles: skippedUnselectedWritingStyles,
      unselectedTemplateStylePairings: skippedUnselectedPairings,
      unresolvedTemplateStylePairings: skippedUnresolvedPairings,
      alreadyPairedTemplateStylePairings: skippedAlreadyPaired,
    },
  };
}
