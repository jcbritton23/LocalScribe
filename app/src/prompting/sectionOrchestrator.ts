import { templateUsesThinking } from '../templates/types';
import { checkMemoryHeadroom, MemoryHeadroomCancelledError } from '../services/memoryHeadroom';
import { pictureReadingFinished } from '../services/pictureReading';
import { hasGenerationActivity } from '../utils/jobProgress';
/**
 * Section orchestration for content generation.
 * Entry point for Editor's Generate/Regenerate functionality.
 */

import type { DraftContext } from './buildPrompt';
import { buildPrompt, type PromptEnvelope, type ProvenanceEntry } from './buildPrompt';
import { buildCompletePrompt } from './buildCompletePrompt';
import { withTimeout } from '../utils/asyncGuards';
import { getSectionSpec } from './registry';
import { logger } from '../lib/logger';
import { telemetryStore } from '../stores/telemetryStore';
import { settingsStore } from '../stores/settingsStore';
import { uiRuntimeStore } from '../stores/uiRuntimeStore';
import { notesStore } from '../stores/notesStore';
import { invoke } from '@tauri-apps/api/core';
import { SYSTEM_TRUTH_FIRST } from './system';
import { templateStore } from '../stores/templateStore';
import { rawModelTextToSectionEnvelope } from './parseModelOutput';
import { getModelTier, modelSettingsStore } from '../stores/modelSettingsStore';
import { licenseStore } from '../stores/licenseStore';
import { getRagStatus, indexAttachmentForRag, retrieveRagContext, RagEmbeddingModelMissingError, type RagChunk } from '../lib/api/rag';
import { buildEffectiveAttachmentPages, type AttachmentContextSource } from './attachmentsContextBuilder';
import { buildCombinedInstruction } from '../lib/api/ragHelpers';
import { phrasebookStore } from '../stores/phrasebookStore';
import { buildDefinitionsBlockFromText, type BuiltDefinitions } from './definitionsBuilder';
import { troubleshootingStore } from '../stores/troubleshootingStore';
import { generationQueueStore } from '../stores/generationQueueStore';
import { approxTokens, getTruncationLength } from './tokenizer';
import { resolveGenerationMaxTokens, type StabilityDecision } from '../lib/stability';
import { planCombinedSourceBudget } from './sourceBudgetPlanner';
import { prestripDeidentifyPromptText } from './deidentifyPrestrip';
import {
  detectRepeatedBlockLoop,
  detectRepeatedLineWindowLoop,
  detectRepeatedParagraphLoop,
  detectRepeatedSentenceLoop,
} from './repetitionLoopDetector';

const ORCHESTRATOR_VERBOSE_LOGS = false;
const DEBUG_FULL_PROMPT_PAYLOAD = false;
const DEFAULT_LLM_SLOT_ID = 0;
const QWEN35_PROTECTED_DEFAULTS = {
  pro2b: {
    temperature: 0.20,
    topP: 0.90,
    repeatPenalty: 1.10,
    maxTokens: 8192,
  },
  studio4b: {
    temperature: 0.28,
    topP: 0.92,
    repeatPenalty: 1.03,
    maxTokens: 8192,
  },
} as const;

const QWEN35_DEIDENTIFY_DEFAULTS = {
  pro2b: {
    temperature: 0.14,
    topP: 0.88,
    repeatPenalty: 1.02,
    presencePenalty: 0.20,
    maxTokens: 12288,
  },
  studio4b: {
    temperature: 0.18,
    topP: 0.90,
    repeatPenalty: 1.00,
    presencePenalty: 0.10,
    maxTokens: 12288,
  },
} as const;

export interface GenerationOptions {
  thinkingEnabled?: boolean;
  templateKey?: string;
  sectionKey?: string;
  mode?: 'append' | 'overwrite' | 'new_revision';  // generation mode
  deidentifyMode?: 'placeholder' | 'narrative';
  maxTokens?: number;
  temperature?: number;
  includedSections?: Set<string>;     // sections to include in generation
  customStyleText?: string;           // custom style text from Prompt Lab
  styleCardName?: string;             // selected style card
  noteId?: string;                    // for accessing attachments and other note data
  stream?: boolean;                    // enable token streaming (default: false)
  // Refine support (optional): include active draft as editable context
  existingDraft?: string;
  refineInstruction?: string;
  operation?: 'create' | 'refine' | 'transform';
  /** Unique run identifier to isolate streaming events between runs */
  runId?: string;
  /** Engine prompt cache hint (llama-server cache_prompt). */
  cachePrompt?: boolean;
  /** Engine slot pinning hint (llama-server id_slot). */
  slotId?: number;
  /** Skip orchestrator-owned phase transitions (caller controls phase UI). */
  suppressPhaseTransitions?: boolean;
}

const SUMMARY_INSTRUCTION = `
Provide a comprehensive clinical summary of this document:
- Main diagnoses, presenting problems, and chief complaints
- Key findings, test results, and clinical observations
- Overall clinical picture, trajectory, and progress
- Critical recommendations, interventions, or safety concerns
- Most important information for clinical decision-making and documentation
Focus on the big picture and highest-priority clinical information.
`;

/**
 * Clean encoding artifacts from text before sending to the model.
 * Fixes UTF-8 mojibake and HTML entities that appear when copy-pasting from Word/rich text.
 */
function cleanEncodingArtifacts(text: string): string {
  if (!text) return text;
  return text
    // Fix HTML entities
    .replace(/&#xA0;/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    // Fix UTF-8 mojibake (common when copy-pasting from Word)
    // These are the actual byte sequences that appear when UTF-8 is misread as Windows-1252
    .replace(/â€œ/g, '"')   // Left double quote
    .replace(/â€\x9D/g, '"')  // Right double quote (hex 9D)
    .replace(/â€™/g, "'")   // Right single quote / apostrophe  
    .replace(/â€˜/g, "'")   // Left single quote
    .replace(/â€"/g, '—')   // Em dash
    .replace(/â€"/g, '–')   // En dash
    .replace(/â€¦/g, '...')  // Ellipsis
    // Catch-all: â€ followed by any char that looks like quote fragment
    .replace(/â€[^\w\s]/g, '"')
    .replace(/â€/g, '"')    // Remaining â€ fragments
    .replace(/Â /g, ' ')    // Non-breaking space artifact
    .replace(/Â/g, '')      // Standalone Â artifact
    // Normalize actual Unicode curly quotes to straight quotes for consistency
    .replace(/[\u201C\u201D]/g, '"')  // Curly double quotes → straight
    .replace(/[\u2018\u2019]/g, "'")  // Curly single quotes → straight
    .replace(/\u2014/g, '—')  // Em dash (keep as is, it's valid)
    .replace(/\u2013/g, '–')  // En dash (keep as is, it's valid)
    // Clean up multiple spaces
    .replace(/  +/g, ' ');
}

function shouldForceNoThinkForModel(modelNameOrPath: string): boolean {
  const value = (modelNameOrPath || '').toLowerCase();
  return value.includes('qwen') && (value.includes('1.7b') || value.includes('1b') || value.includes('1_7b'));
}

function joinWithAnd(items: string[]): string {
  if (items.length <= 1) return items[0] || '';
  if (items.length === 2) return `${items[0]} and ${items[1]}`;
  return `${items.slice(0, -1).join(', ')}, and ${items[items.length - 1]}`;
}

function buildTrimmedSourceNoticeMessage(params: {
  effectiveMode: StabilityDecision['effectiveMode'];
  attachmentsTrimmed: boolean;
  definitionsTrimmed: boolean;
  measuresTrimmed: boolean;
  clinicalTrimmed: boolean;
  ragSummaryTrimmed: boolean;
  ragDetailedTrimmed: boolean;
}): string {
  const trimmedSources: string[] = [];
  if (params.attachmentsTrimmed) trimmedSources.push('attachments');
  if (params.clinicalTrimmed) trimmedSources.push('clinical input');
  if (params.measuresTrimmed) trimmedSources.push('measures');
  if (params.definitionsTrimmed) trimmedSources.push('definitions');
  if (params.ragSummaryTrimmed || params.ragDetailedTrimmed) trimmedSources.push('retrieved reference context');

  const reduceSuggestions: string[] = [];
  if (params.clinicalTrimmed) reduceSuggestions.push('shorten Clinical Content');
  if (params.attachmentsTrimmed || params.ragSummaryTrimmed || params.ragDetailedTrimmed) {
    reduceSuggestions.push('remove or reduce large attachments');
  }
  if (params.measuresTrimmed) reduceSuggestions.push('trim measure details');
  if (params.definitionsTrimmed) reduceSuggestions.push('reduce glossary or definitions text');

  const trimmedLabel = joinWithAnd(trimmedSources);
  const reduceLabel = joinWithAnd(reduceSuggestions);
  const modeLabel = params.effectiveMode === 'safest'
    ? 'Safest'
    : params.effectiveMode === 'safer'
      ? 'Safer'
      : 'Normal';
  const attachmentGuidance =
    params.attachmentsTrimmed || params.ragSummaryTrimmed || params.ragDetailedTrimmed
      ? ' For the best result, remove less-important attachments and run again. LocalScribe only shortens source context after trying to fit the current attachment set.'
      : '';

  if (!trimmedLabel) {
    return `LocalScribe trimmed some source material for this draft to fit the active ${modeLabel} stability budget. If important details are missing, reduce the amount of source material or switch back to Normal in Settings > Hardware > Stability Mode.${attachmentGuidance}`;
  }

  if (!reduceLabel) {
    return `LocalScribe trimmed ${trimmedLabel} for this draft to fit the active ${modeLabel} stability budget. If important details are missing, reduce the amount of source material or switch back to Normal in Settings > Hardware > Stability Mode.${attachmentGuidance}`;
  }

  return `LocalScribe trimmed ${trimmedLabel} for this draft to fit the active ${modeLabel} stability budget. If important details are missing, ${reduceLabel}, or switch back to Normal in Settings > Hardware > Stability Mode.${attachmentGuidance}`;
}

// An unrecognised, non-Qwen model (for example one the clinician chose). Qwen models and unknown/empty keys keep existing behaviour.
function isNonQwenModel(modelNameOrPath: string): boolean {
  const value = (modelNameOrPath || '').trim().toLowerCase();
  return value !== '' && !value.includes('qwen');
}

function isQwen35Model(modelNameOrPath: string): boolean {
  const value = (modelNameOrPath || '').toLowerCase();
  return value.includes('qwen') && (value.includes('3.5') || value.includes('qwen35') || value.includes('qwen-3.5'));
}

function isQwen35_2bModel(modelNameOrPath: string): boolean {
  const value = (modelNameOrPath || '').toLowerCase();
  return isQwen35Model(value) && (value.includes('2b') || value.includes('2.0b'));
}

function isProTierModel(modelNameOrPath: string): boolean {
  const value = (modelNameOrPath || '').toLowerCase();
  if (!value) return false;
  const tier = getModelTier(value)?.tier;
  if (tier === 'pro') return true;
  return value.includes('qwen') && /(2b|2\.0b|1\.7b|1_7b|1b)/.test(value);
}

function isLikelySparseInputForProModel(ctx: DraftContext, options: GenerationOptions): boolean {
  const isDraftEditLike =
    options.operation === 'transform' ||
    !!options.existingDraft?.trim();
  if (isDraftEditLike) return false;

  const hasMeasures = !!(ctx.measures?.rows?.length || ctx.measuresMarkdown?.trim());
  const hasAttachments = !!(
    ctx.attachmentContext?.content?.trim() ||
    (ctx.attachmentContext?.attachmentIds?.length || 0) > 0
  );
  if (hasMeasures || hasAttachments) return false;

  const text = (ctx.authorNotes || '').trim();
  if (!text) return true;

  const compact = text.replace(/\s+/g, ' ').trim();
  const words = compact.split(/\s+/).filter(Boolean);
  const alphaWords = words.filter((w) => /[A-Za-z]/.test(w));
  const acronymWords = alphaWords.filter((w) => /^[A-Z]{2,6}$/.test(w)).length;
  const normalizedWords = words
    .map((w) => w.toLowerCase().replace(/[^a-z0-9]/g, ''))
    .filter(Boolean);
  const uniqueWords = new Set(normalizedWords).size;
  const sentenceCount = compact
    .split(/[.!?]+/)
    .map((s) => s.trim())
    .filter(Boolean).length;

  let signals = 0;
  if (compact.length < 140) signals += 1;
  if (words.length < 28) signals += 1;
  if (sentenceCount <= 1) signals += 1;
  if (alphaWords.length > 0 && acronymWords / alphaWords.length > 0.35) signals += 1;
  if (words.length >= 6 && uniqueWords / Math.max(words.length, 1) < 0.5) signals += 1;

  return signals >= 2;
}

const PRO_MODEL_SYSTEM_GUARDRAIL =
  'Scale section length to the amount of related information provided; if no related information exists for a section, output "Not documented in provided information."';
const PRO_MODEL_SPARSE_INPUT_RULE =
  'When clinical input is very sparse, take extra care not to extrapolate; for sections without documentation, explicitly state "Not documented in provided information."';
const PRO_MODEL_EXACT_ABSTENTION_RULE =
  'For any section without related source information, output exactly: "Not documented in provided information."';
const PRO_MODEL_SOAP_SECTION_EVIDENCE_RULE =
  'For SOAP sections (Subjective, Objective, Assessment, Plan), write section content only when directly supported by provided clinical shorthand and attached evidence in this request; otherwise output exactly: "Not documented in provided information."';
const PRO_MODEL_BASE_NON_INVENTION_RULES = [
  'Use only facts explicitly present in the provided material.',
  'Do not infer intervention details, mechanisms, sensory modalities, or risk status unless explicitly documented.',
  'When uncertain, prefer omission over speculation.',
];
const QWEN35_2B_FORMAT_SYSTEM_RULE =
  'Use markdown headings exactly as requested by the template, and keep each heading on its own line.';
const QWEN35_GROUNDING_SYSTEM_RULE =
  'Use only facts explicitly provided in this request. Do not infer missing time/day details or undocumented interventions. If a section lacks support, write "Not documented in provided information."';
const SOAP_OBJECTIVE_EXCEPTION_RULE =
  'SOAP Objective exception: for Objective narrative only, if a domain is not specifically documented, you may use brief within-normal-limits phrasing to keep a coherent single-paragraph MSE-style objective summary.';
const SOAP_PLAN_GOAL_ALIGNED_RULE =
  'In SOAP Plan, concise goal-aligned next steps are allowed only when directly supported by documented goals, current strategies, or stated treatment focus.';
const QWEN35_2B_SOAP_SPARSE_SYSTEM_RULE =
  'Stick strictly to the provided clinical input text. Do not complete, normalize, summarize, or smooth sparse input into a fuller clinical note. Even if the input is only brief shorthand, abbreviations, or fragments, do not expand it into unstated clinical prose.';
const QWEN35_2B_SOAP_BINARY_SECTION_RULE =
  'For each section, do exactly one of these: either restate only the directly supported clinical fact in minimal plain language, or output exactly "Not documented in provided information."';
const QWEN35_2B_SOAP_NO_META_RULE =
  'Do not explain that information was missing, do not discuss what was not documented, and do not append the abstention phrase after other prose. If support is missing, the entire section must be exactly "Not documented in provided information."';
const QWEN35_2B_SOAP_SOURCE_BLOCK_RULE =
  'Use facts only from the brief clinical input notes and attachment content blocks in the prompt. Treat instructions, formatting guidance, and definitions as reference text rather than clinical documentation.';
const QWEN35_2B_SOAP_OBJECTIVE_RULE =
  'For SOAP Objective on small models, include only directly observed or explicitly documented MSE/behavior findings. Do not use within-normal-limits fallback phrasing for undocumented domains.';
const QWEN35_2B_SOAP_PLAN_RULE =
  'For SOAP Plan on small models, include only explicitly documented next steps, interventions, homework, follow-up, referrals, safety actions, or recommendations. Do not infer a plan from diagnosis, symptoms, goals, or usual practice alone.';
const QWEN35_2B_SOAP_SUPPORT_SYSTEM_RULE =
  'Follow template and section instructions only where they are supported by the provided clinical input; they do not authorize inferred facts. Do not write meta-commentary about missing details. If support is missing, output exactly "Not documented in provided information." and nothing else for that section.';
const QWEN35_2B_SOAP_SOURCE_PRIORITY_SYSTEM_RULE =
  'When the clinical input is very short, prioritize the source blocks over the rest of the prompt. Treat the brief clinical input and any attachment text as the only factual record. Do not use examples, definitions, or template wording as evidence.';

function extractPromptBlock(prompt: string, label: string, nextLabels: string[]): string {
  const startToken = `${label}\n`;
  const start = prompt.indexOf(startToken);
  if (start === -1) return '';
  const contentStart = start + startToken.length;
  let end = prompt.length;
  for (const nextLabel of nextLabels) {
    const idx = prompt.indexOf(`\n\n${nextLabel}\n`, contentStart);
    if (idx !== -1 && idx < end) end = idx;
  }
  return prompt.slice(contentStart, end).trim();
}

function buildStrictSparseSoapUserPrompt(userPart: string): string {
  const clinical = extractPromptBlock(userPart, 'Clinical shorthand:', [
    'Retrieved attachment context:',
    'Measures (scores):',
    'Attachments:',
    '# DEFINITIONS',
  ]);
  const retrieved = extractPromptBlock(userPart, 'Retrieved attachment context:', [
    'Measures (scores):',
    'Attachments:',
    '# DEFINITIONS',
  ]);
  const attachments = extractPromptBlock(userPart, 'Attachments:', [
    '# DEFINITIONS',
  ]);

  const parts: string[] = [];
  parts.push('Write a SOAP Note with these exact headings in this order: `## Subjective`, `## Objective`, `## Assessment`, `## Plan`.');
  parts.push('Refer to the individual as the client.');
  parts.push('Use only facts from the source blocks at the end of this prompt.');
  parts.push('If a section has no support, output exactly `Not documented in provided information.`');
  parts.push('If a section has some support, write only the supported facts and omit unsupported topics.');
  parts.push('Do not write meta-commentary about what was missing.');
  parts.push('Objective: include only directly observed or explicitly documented MSE or behavior findings.');
  parts.push('Plan: include only explicitly documented next steps, interventions, homework, follow-up, referrals, safety actions, or recommendations. Otherwise output `Not documented in provided information.`');
  parts.push('End with `<<<END_NOTE>>>`.');
  if (retrieved) {
    parts.push(`Here is retrieved attachment text if needed:\n${retrieved}`);
  }
  if (attachments) {
    parts.push(`Here is attachment text if needed:\n${attachments}`);
  }
  parts.push(`Here are the brief input notes:\n${clinical || '[No clinical content provided]'}`);
  return parts.join('\n\n');
}

function buildProModelSectionCompletionRule(ctx: DraftContext): string {
  const hasAttachments = Boolean(
    ctx.attachmentContext?.content?.trim() ||
    (ctx.attachmentContext?.attachmentIds?.length || 0) > 0
  );
  const hasMeasures = Boolean(
    (ctx.measures?.rows?.length || 0) > 0 ||
    ctx.measuresMarkdown?.trim()
  );

  if (hasAttachments && hasMeasures) {
    return 'A section may be completed only when explicit information exists in the provided clinical input; use attachment and measure information only when present in this request.';
  }
  if (hasAttachments) {
    return 'A section may be completed only when explicit information exists in the provided clinical input; use attachment information only when present in this request.';
  }
  if (hasMeasures) {
    return 'A section may be completed only when explicit information exists in the provided clinical input; use measure information only when present in this request.';
  }
  return 'A section may be completed only when explicit information exists in the provided clinical input.';
}

const INSERTION_SCAN_CHAR_BUDGET = 24000;

function normalizeMeasuresBlockText(text: string): string {
  const trimmed = (text || '').trim();
  if (!trimmed) return '';

  const lines = trimmed
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(Boolean);

  if (lines.length === 0) return '';

  const nonHeadingLines = lines.filter(line => !/^#+\s/.test(line));
  const hasMeaningfulContent = nonHeadingLines.some(line => /[A-Za-z0-9]/.test(line));

  return hasMeaningfulContent ? trimmed : '';
}

function logFullPromptPayloadForDebug(params: {
  promptText: string;
  measuresText: string;
  definitions?: string;
  definitionsBuilt?: BuiltDefinitions;
  testContext?: string;
  attachmentsContentForUser?: string;
}): void {
  if (!DEBUG_FULL_PROMPT_PAYLOAD) return;

  const [systemPrompt, userPrompt = ''] = params.promptText.split('|||');
  const pre = '[Generation Debug]';

  console.groupCollapsed(`${pre} FULL prompt payload`);
  console.log(`${pre} Prompt lengths`, {
    fullChars: params.promptText.length,
    systemChars: systemPrompt.length,
    userChars: userPrompt.length
  });
  console.log(`${pre} Definitions matches`, {
    terminologyIds: params.definitionsBuilt?.matchedTerminologyIds || [],
    testKeys: params.definitionsBuilt?.matchedTestKeys || []
  });

  if (params.measuresText?.trim()) {
    console.groupCollapsed(`${pre} FULL Measures text`);
    console.log(params.measuresText.trim());
    console.groupEnd();
  }
  if (params.definitions?.trim()) {
    console.groupCollapsed(`${pre} FULL Definitions block`);
    console.log(params.definitions.trim());
    console.groupEnd();
  }
  if (params.testContext?.trim()) {
    console.groupCollapsed(`${pre} FULL Test context block`);
    console.log(params.testContext.trim());
    console.groupEnd();
  }
  if (params.attachmentsContentForUser?.trim()) {
    console.groupCollapsed(`${pre} FULL Attachments block`);
    console.log(params.attachmentsContentForUser.trim());
    console.groupEnd();
  }

  console.groupCollapsed(`${pre} FULL System prompt`);
  console.log(systemPrompt);
  console.groupEnd();

  console.groupCollapsed(`${pre} FULL User prompt`);
  console.log(userPrompt);
  console.groupEnd();

  console.groupEnd();
}

interface InsertionScanSourceStat {
  source: string;
  chars: number;
}

interface InsertionScanResult {
  text: string;
  sources: InsertionScanSourceStat[];
  truncated: boolean;
}

function buildInsertionScanText(params: {
  attachmentsContent?: string;
  fullText?: string;
  ragSummary?: RagChunk[];
  ragDetailed?: RagChunk[];
  ragChunks?: RagChunk[];
}): InsertionScanResult {
  const sources: InsertionScanSourceStat[] = [];
  const chunks: string[] = [];
  let remaining = INSERTION_SCAN_CHAR_BUDGET;
  let truncated = false;

  const append = (source: string, input?: string) => {
    if (remaining <= 0 || !input) return;
    const cleaned = input.trim();
    if (!cleaned) return;
    const piece = cleaned.length > remaining ? cleaned.slice(0, remaining) : cleaned;
    if (!piece) return;
    chunks.push(piece);
    sources.push({ source, chars: piece.length });
    if (piece.length < cleaned.length) truncated = true;
    remaining -= piece.length;
  };

  // Only include sources that are actually included in this run.
  append('attachmentsContent', params.attachmentsContent);
  append('fullText', params.fullText);
  if (params.ragSummary?.length) append('ragSummary', params.ragSummary.map(c => c.text || '').join('\n\n'));
  if (params.ragDetailed?.length) append('ragDetailed', params.ragDetailed.map(c => c.text || '').join('\n\n'));
  if (params.ragChunks?.length) append('ragChunks', params.ragChunks.map(c => c.text || '').join('\n\n'));

  return {
    text: chunks.join('\n\n').trim(),
    sources,
    truncated
  };
}

function scoreDefinitionsMatch(built: BuiltDefinitions | undefined): number {
  if (!built) return 0;
  const terminology = built.matchedTerminologyIds?.length || 0;
  const tests = built.matchedTestKeys?.length || 0;
  // Prefer detected tests first, then terminology.
  return tests * 100 + terminology;
}

function shouldUseExpandedDefinitions(base: BuiltDefinitions | undefined, expanded: BuiltDefinitions): boolean {
  const baseScore = scoreDefinitionsMatch(base);
  const expandedScore = scoreDefinitionsMatch(expanded);
  if (expandedScore > baseScore) return true;

  const baseText = base?.definitionsText?.trim() || '';
  const expandedText = expanded?.definitionsText?.trim() || '';
  return !baseText && !!expandedText;
}

function escapeRegex(text: string): string {
  return String(text || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function getTemplateHeadingTitles(template: any): string[] {
  const rawSections = Array.isArray(template?.sections) ? template.sections : [];
  const out = new Set<string>();
  for (const section of rawSections) {
    const title = String(section?.title || section?.name || section?.key || '').trim();
    if (!title) continue;
    if (title.length < 2) continue;
    out.add(title);
  }
  return Array.from(out).sort((a, b) => b.length - a.length);
}

function splitInlineTemplateHeadings(content: string, template: any): string {
  const titles = getTemplateHeadingTitles(template);
  if (!content || titles.length === 0) return content;

  let out = content;
  for (const title of titles) {
    // Split lines like:
    // "## Response / Progress Toward Goals The client..."
    // into:
    // "## Response / Progress Toward Goals\n\nThe client..."
    const re = new RegExp(
      `(^|\\n)(\\s*#{1,6}\\s*)(${escapeRegex(title)})(\\s+)([^\\n].*)`,
      'gi'
    );
    out = out.replace(re, (_m, prefix: string, hashes: string, heading: string, _sep: string, rest: string) => {
      const body = String(rest || '').trimStart();
      if (!body) return `${prefix}${hashes}${heading}`;
      // Conservative gate: only split when body looks like sentence/list content.
      // This avoids over-splitting unusual heading formats.
      if (!/^[A-Z0-9('"[\-•*]/.test(body)) {
        return `${prefix}${hashes}${heading} ${rest}`;
      }
      return `${prefix}${hashes}${heading}\n\n${body}`;
    });
  }
  return out;
}

function getTemplateSections(template: any): Array<{ key: string; title: string; level: 1 | 2 | 3 }> {
  const rawSections = Array.isArray(template?.sections) ? template.sections : [];
  return rawSections
    .map((section: any) => ({
      key: String(section?.key || section?.title || section?.name || '').trim(),
      title: String(section?.title || section?.name || section?.key || '').trim(),
      level: ((section?.level || 1) as 1 | 2 | 3),
    }))
    .filter((section: { key: string; title: string; level: 1 | 2 | 3 }) => section.key && section.title);
}

function headingPrefixForLevel(level?: 1 | 2 | 3): string {
  if (level === 2) return '###';
  if (level === 3) return '####';
  return '##';
}

function normalizeHeadingLabel(text: string): string {
  return String(text || '')
    .trim()
    .replace(/^#{1,6}\s*/, '')
    .replace(/:\s*$/, '')
    .trim()
    .toLowerCase();
}

function normalizeStandaloneTemplateHeadings(content: string, template: any): string {
  const sections = getTemplateSections(template);
  if (!content || sections.length === 0) return content;

  const lines = content.split('\n');
  const out: string[] = [];

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || /^#{1,6}\s/.test(trimmed)) {
      out.push(line);
      continue;
    }

    const exactSection = sections.find((section) => {
      const normalized = normalizeHeadingLabel(trimmed);
      return normalized === normalizeHeadingLabel(section.title);
    });

    if (exactSection) {
      out.push(`${headingPrefixForLevel(exactSection.level)} ${exactSection.title}`);
      continue;
    }

    const inlineSection = sections.find((section) => {
      const title = section.title;
      return trimmed.startsWith(`${title}:`) && trimmed.length > title.length + 1;
    });

    if (inlineSection) {
      const body = trimmed.slice(inlineSection.title.length + 1).trim();
      out.push(`${headingPrefixForLevel(inlineSection.level)} ${inlineSection.title}`);
      if (body) {
        out.push('');
        out.push(body);
      }
      continue;
    }

    out.push(line);
  }

  return out.join('\n');
}

function matchTemplateHeadingLine(
  line: string,
  sections: Array<{ key: string; title: string; level: 1 | 2 | 3 }>
): { key: string; title: string; level: 1 | 2 | 3 } | null {
  const trimmed = String(line || '').trim();
  if (!/^#{1,6}\s/.test(trimmed)) return null;
  const normalized = normalizeHeadingLabel(trimmed);
  return sections.find((section) => normalizeHeadingLabel(section.title) === normalized) || null;
}

function filterContentToSelectedTemplateSections(
  content: string,
  template: any,
  selectedSectionKeys: Set<string>
): string {
  if (!content || selectedSectionKeys.size === 0) return content;

  const sections = getTemplateSections(template);
  if (sections.length === 0) return content;

  const lines = content.split('\n');
  const captured = new Map<string, string[]>();
  let currentSectionKey: string | null = null;
  let currentSectionLines: string[] = [];
  let recognizedHeadingCount = 0;

  const flush = () => {
    if (!currentSectionKey || currentSectionLines.length === 0) return;
    captured.set(currentSectionKey, [...currentSectionLines]);
  };

  for (const line of lines) {
    const matchedSection = matchTemplateHeadingLine(line, sections);
    if (matchedSection) {
      flush();
      currentSectionKey = matchedSection.key;
      currentSectionLines = [`${headingPrefixForLevel(matchedSection.level)} ${matchedSection.title}`];
      recognizedHeadingCount += 1;
      continue;
    }

    if (currentSectionKey) {
      currentSectionLines.push(line);
    }
  }

  flush();

  if (recognizedHeadingCount === 0) return content;

  const selectedBlocks = sections
    .filter((section) => selectedSectionKeys.has(section.key))
    .map((section) => captured.get(section.key))
    .filter((block): block is string[] => Array.isArray(block) && block.length > 0)
    .map((block) => block.join('\n').trim())
    .filter(Boolean);

  return selectedBlocks.length > 0 ? selectedBlocks.join('\n\n') : content;
}

function looksLikeHeadingPhrase(text: string): boolean {
  const t = String(text || '').trim();
  if (!t) return false;
  if (t.length < 3 || t.length > 90) return false;
  if (/[.!?]/.test(t)) return false;
  const words = t.split(/\s+/).filter(Boolean);
  if (words.length < 2) return false;
  const smallWords = new Set(['and', 'or', 'of', 'to', 'for', 'in', 'on', 'by', 'the', 'a', 'an', '&']);
  let headingish = 0;
  for (const w of words) {
    if (smallWords.has(w.toLowerCase())) {
      headingish += 1;
      continue;
    }
    if (/^[A-Z0-9][A-Za-z0-9/-]*$/.test(w)) {
      headingish += 1;
    }
  }
  return headingish / words.length >= 0.7;
}

function normalizePseudoMarkdownHeadings(content: string): string {
  if (!content) return content;
  let out = content;

  // Convert pseudo heading marker lines like:
  // "Intervention, Response / Progress Toward Goals (##)"
  // into proper markdown headings.
  out = out.replace(/^([^\n#][^\n]{2,220}?)\s*\((#{1,6})\)\s*$/gm, (_m, label: string, hashes: string) => {
    const chunks = String(label || '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    const target = chunks.length > 0 ? chunks : [String(label || '').trim()];
    return target.map((c) => `${hashes} ${c}`).join('\n\n');
  });

  // Convert heading-like semicolon chains.
  // 1) "Heading A; Heading B" -> two H3 headings
  out = out.replace(/^([^\n;]{3,90});\s*([^\n;]{3,90})\s*$/gm, (_m, left: string, right: string) => {
    const l = String(left || '').trim();
    const r = String(right || '').trim();
    if (!looksLikeHeadingPhrase(l) || !looksLikeHeadingPhrase(r)) return _m;
    return `### ${l}\n\n### ${r}`;
  });

  // 2) "Heading A; Body sentence..." -> split into H3 + paragraph.
  out = out.replace(/^([^\n;]{3,90});\s+([^\n].*)$/gm, (_m, left: string, right: string) => {
    const l = String(left || '').trim();
    const r = String(right || '').trim();
    if (!looksLikeHeadingPhrase(l)) return _m;
    if (looksLikeHeadingPhrase(r)) return _m;
    if (!/^[A-Z0-9('"[\-]/.test(r)) return _m;
    return `### ${l}\n\n${r}`;
  });

  return out;
}

export function normalizeGeneratedContentForDisplay(
  input: string,
  template: any,
  options?: Pick<GenerationOptions, 'includedSections' | 'operation'>
): string {
  let content = input || '';
  content = content.replace(/\r\n?/g, '\n');

  content = (() => {
    const trimmed = (content || '').trim();
    if (!trimmed.startsWith('```')) return content;
    const lines = trimmed.split(/\r?\n/);
    if (lines.length < 2) return content;
    if (!lines[0].trim().startsWith('```')) return content;
    let lastFenceIdx = -1;
    for (let i = lines.length - 1; i >= 1; i--) {
      if (lines[i].trim().startsWith('```')) { lastFenceIdx = i; break; }
    }
    if (lastFenceIdx <= 0) return content;
    return lines.slice(1, lastFenceIdx).join('\n').trim();
  })();

  content = splitInlineTemplateHeadings(content, template);
  content = normalizeStandaloneTemplateHeadings(content, template);
  content = normalizePseudoMarkdownHeadings(content);
  content = content.replace(/([.!?:;,\w])(#{1,6}\s*)/g, '$1\n\n$2');
  content = content.replace(/(#{1,6}\s*)([A-Z][a-zA-Z\s]*[a-z])([A-Z])/g, '$1$2\n\n$3');
  content = content.replace(/(#{1,6}\s*[^\n:]{1,200}:)\s*([A-Za-z0-9"'(\[])/g, '$1\n\n$2');
  content = content.replace(/(#{1,6}\s*[A-Z][a-zA-Z\s]+[a-z])(\s*)(\*\*|\*|__|_)([A-Z])/g, '$1\n\n$3$4');
  content = content.replace(/([.!?])(\*\*[A-Z][^*]+:\*\*)/g, '$1\n\n$2');
  content = content.replace(/(\*\*[A-Z][^*]+:\*\*)([A-Z-])/g, '$1\n\n$2');
  content = content.replace(/([.!?])(\*[A-Z][^*]+:\*)/g, '$1\n\n$2');
  content = content.replace(/(\*[A-Z][^*]+:\*)([A-Z-])/g, '$1\n\n$2');
  content = content.replace(/([.!?])(__[A-Z][^_]+:__)/g, '$1\n\n$2');
  content = content.replace(/(__[A-Z][^_]+:__)([A-Z-])/g, '$1\n\n$2');
  content = content.replace(/([.!?])(_[A-Z][^_]+:_)/g, '$1\n\n$2');
  content = content.replace(/(_[A-Z][^_]+:_)([A-Z-])/g, '$1\n\n$2');
  content = content.replace(/([.!?])([A-Z][a-z]+(?:\s+[A-Z][a-z]+)+:)([A-Z-])/g, '$1\n\n$2\n\n$3');
  content = content.replace(/-{3,}\s*\n+(?=\s*#{1,6}\s)/g, '\n\n');
  content = content.replace(/^\s{0,3}(-{3,}|\*{3,}|_{3,})\s*$/gm, '');
  content = content.replace(/\n?\s*(-{3,}|\*{3,}|_{3,})\s*$/g, '');
  content = content.replace(/\n{3,}/g, '\n\n');
  content = content.replace(
    /^(#{1,6}[ \t]+[^\n]+)\n(?!\n|#{1,6}[ \t]|[-*+] |\d+\.\s|>|\|)/gm,
    '$1\n\n'
  );

  const endNoteMatch = /<{2,3}\s*END_NOTE\s*>{2,3}/i.exec(content);
  if (endNoteMatch && typeof endNoteMatch.index === 'number') {
    content = content.slice(0, endNoteMatch.index);
  }
  content = content.replace(/<<<END_NOTE>>>/gi, '');
  content = content.replace(/\s*<?<?END_NOTE>{2,}\s*$/gi, '');
  content = content.replace(/\n{3,}/g, '\n\n');

  const selectedSectionKeys = options?.includedSections
    ? new Set(Array.from(options.includedSections).filter(Boolean))
    : new Set<string>();
  const templateSections = getTemplateSections(template);
  const shouldFilterToSelectedSections =
    options?.operation === 'refine' &&
    selectedSectionKeys.size > 0 &&
    templateSections.length > 0 &&
    selectedSectionKeys.size < templateSections.length;

  if (shouldFilterToSelectedSections) {
    content = filterContentToSelectedTemplateSections(content, template, selectedSectionKeys);
  }

  return content;
}


function getCorruptOutputSignals(text: string): string[] {
  if (!text || !text.trim()) return [];
  const compact = text.replace(/\s+/g, '');
  if (compact.length < 80) return [];

  const signals: string[] = [];
  const digitCount = (compact.match(/\d/g) || []).length;
  const alphaCount = (compact.match(/[A-Za-z]/g) || []).length;
  const symbolCount = (compact.match(/[^A-Za-z0-9]/g) || []).length;
  const digitRatio = digitCount / compact.length;
  const alphaRatio = alphaCount / compact.length;
  const symbolRatio = symbolCount / compact.length;

  if ((compact.match(/\$\d{2,}/g) || []).length >= 3) {
    signals.push('repeated-dollar-number');
  }
  if (/([^\w\s])\1{7,}/.test(compact) || /(?:\?{6,}|!{6,}|\.{8,}|[_=\-]{8,})/.test(compact)) {
    signals.push('symbol-storm');
  }
  if (/(?:[^\w\s]{1,3}\d{2,}){6,}/.test(compact) && alphaRatio < 0.6) {
    signals.push('symbol-digit-cluster');
  }
  if (compact.length >= 180 && alphaRatio < 0.42 && symbolRatio > 0.22 && (digitRatio + symbolRatio) > 0.62) {
    signals.push('low-alpha-high-noise');
  }
  if (/^\$[\d$()_\-]+$/.test(compact) || /^\$[A-Za-z]{2,}\$/.test(compact)) {
    signals.push('monolithic-dollar-pattern');
  }

  return signals;
}

function isLikelyCorruptTokenStream(text: string): boolean {
  const signals = getCorruptOutputSignals(text);
  // Require at least two independent corruption signals before classifying as gibberish.
  return signals.length >= 2;
}

function isNoRuntimeModelError(message: string): boolean {
  const normalized = (message || '').toLowerCase();
  return normalized.includes('no inference server running')
    || normalized.includes('please load a model first')
    || normalized.includes('no model loaded');
}

async function recoverRuntimeModelForGeneration(options: GenerationOptions): Promise<boolean> {
  try {
    await modelSettingsStore.reloadCurrentModel({
      source: 'run-llm-auto-recover',
      allowDuringActiveGeneration: true
    });
    return modelSettingsStore.status === 'ready';
  } catch (error) {
    console.warn('[SectionOrchestrator] Automatic model reload failed:', error);
    if (options.noteId) {
      notesStore.setError(
        options.noteId,
        'The model runtime was unavailable and automatic reload failed. Open Settings > Troubleshooting to restart the engine or Settings > Models to reload.'
      );
    }
    return false;
  }
}

function isFatalRagRuntimeDependencyError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error || '');
  const normalized = message.toLowerCase();
  return (
    normalized.includes("no module named 'fastembed'") ||
    normalized.includes('no module named "fastembed"') ||
    normalized.includes("no module named 'onnxruntime'") ||
    normalized.includes('no module named "onnxruntime"') ||
    normalized.includes("no module named 'faiss'") ||
    normalized.includes('no module named "faiss"')
  );
}

/**
 * Build (or confirm) the index for exactly the text the app would put in the prompt.
 * Returns the hash that identifies that text, or null when a current index cannot be confirmed
 * (the caller then uses the shortened-text fallback). The server rebuilds whenever the supplied
 * text differs from what it indexed, so an edit, exclusion or re-inclusion is never served stale.
 */
async function ensureRagReady(
  attachmentId: string,
  pages: Record<number, string>,
  options?: {
    forceIndex?: boolean;
    scope?: 'attachment' | 'note' | 'session';
    noteId?: string;
    aggregateEstimatedTokens?: number;
    aggregateTokenCap?: number;
  }
): Promise<string | null> {
  try {
    const result = await indexAttachmentForRag(attachmentId, {
      pages,
      force: !!options?.forceIndex,
      scope: options?.scope || 'attachment'
    });
    if (result.rag_ready && result.text_hash) return result.text_hash;
    console.warn('[RAG] Attachment not RAG-ready after indexing', {
      attachmentId,
      noteId: options?.noteId,
      forceIndex: !!options?.forceIndex,
      scope: options?.scope || 'attachment',
      aggregateEstimatedTokens: options?.aggregateEstimatedTokens,
      aggregateTokenCap: options?.aggregateTokenCap,
      reason: result.reason,
      chunks: result.chunks,
      tokens: result.tokens,
    });
    return null;
  } catch (e) {
    if (e instanceof RagEmbeddingModelMissingError) throw e;
    console.warn('[RAG] Failed to ensure RAG-ready for attachment', {
      attachmentId,
      noteId: options?.noteId,
      forceIndex: options?.forceIndex || false,
      scope: options?.scope || 'attachment',
      aggregateEstimatedTokens: options?.aggregateEstimatedTokens,
      aggregateTokenCap: options?.aggregateTokenCap,
      error: e
    });
    return null;
  }
}

interface RagAttachmentEstimate {
  id: string;
  name: string;
  tokens: number;
}

function resolveRagAttachmentSelection(
  requestedIds: string[],
  perAttachmentTokenEstimates: RagAttachmentEstimate[] | undefined,
  tokenCap: number
): {
  selectedIds: string[];
  skippedOverBudgetIds: string[];
  estimateById: Map<string, RagAttachmentEstimate>;
  sourceBudget: number;
} {
  const estimateById = new Map<string, RagAttachmentEstimate>();
  for (const estimate of perAttachmentTokenEstimates || []) {
    if (estimate?.id) {
      estimateById.set(estimate.id, estimate);
    }
  }

  if (requestedIds.length <= 1 || tokenCap <= 0 || estimateById.size === 0) {
    return {
      selectedIds: requestedIds,
      skippedOverBudgetIds: [],
      estimateById,
      sourceBudget: Number.POSITIVE_INFINITY,
    };
  }

  // Retrieval should search a broader source pool than the direct prompt budget,
  // but still stay bounded so a few giant attachments do not stall generation.
  const sourceBudget = Math.max(tokenCap * 4, 12_000);
  let usedBudget = 0;
  const selectedIds: string[] = [];
  const skippedOverBudgetIds: string[] = [];

  for (const id of requestedIds) {
    const estimate = estimateById.get(id);
    if (!estimate || estimate.tokens <= 0) {
      selectedIds.push(id);
      continue;
    }

    if (selectedIds.length === 0 || usedBudget + estimate.tokens <= sourceBudget) {
      selectedIds.push(id);
      usedBudget += estimate.tokens;
      continue;
    }

    skippedOverBudgetIds.push(id);
  }

  return {
    selectedIds,
    skippedOverBudgetIds,
    estimateById,
    sourceBudget,
  };
}

export async function getTwoQueryRagForAttachments(
  attachmentIds: string[],
  template: any,
  gpuEnabled: boolean,
  ragPlan?: {
    /** The attachments as the app holds them (edits, excluded pages). Only these pages are ever indexed. */
    attachments?: AttachmentContextSource[];
    noteId?: string;
    totalEstimatedTokens?: number;
    tokenCap?: number;
    forceIndexScope?: 'attachment' | 'note' | 'session';
    perAttachmentTokenEstimates?: RagAttachmentEstimate[];
  }
): Promise<{ summary: RagChunk[]; detailed: RagChunk[] }> {
  const requestedIds = (attachmentIds || []).filter(Boolean);
  const {
    selectedIds: ids,
    skippedOverBudgetIds,
    estimateById,
    sourceBudget,
  } = resolveRagAttachmentSelection(requestedIds, ragPlan?.perAttachmentTokenEstimates, ragPlan?.tokenCap || 0);
  if (ids.length === 0) return { summary: [], detailed: [] };

  const totalSummaryChunks = gpuEnabled ? 15 : 7;
  const totalDetailedChunks = gpuEnabled ? 25 : 13;

  // Distribute chunk budget across attachments to prevent unbounded prompt growth.
  const perAttachmentSummary = Math.max(1, Math.ceil(totalSummaryChunks / ids.length));
  const perAttachmentDetailed = Math.max(1, Math.ceil(totalDetailedChunks / ids.length));

  const combinedInstruction = buildCombinedInstruction(template);
  const totalEstimatedTokens = ragPlan?.totalEstimatedTokens || 0;
  const tokenCap = ragPlan?.tokenCap || 0;
  const forceIndexForScope = !!(
    ragPlan?.forceIndexScope &&
    totalEstimatedTokens > 0 &&
    tokenCap > 0 &&
    totalEstimatedTokens > tokenCap
  );

  console.log('[RAG] Retrieval plan', {
    noteId: ragPlan?.noteId,
    requestedAttachments: requestedIds.length,
    selectedAttachments: ids.length,
    skippedAttachments: skippedOverBudgetIds.length,
    totalEstimatedTokens,
    tokenCap,
    sourceBudget,
    forceIndexForScope,
    scope: ragPlan?.forceIndexScope || 'attachment',
    selectedAttachmentEstimates: ids.map((id) => estimateById.get(id)).filter(Boolean),
    skippedAttachmentEstimates: skippedOverBudgetIds.map((id) => estimateById.get(id)).filter(Boolean),
  });

  const summary: RagChunk[] = [];
  const detailed: RagChunk[] = [];
  const perAttachmentStats: Array<{ id: string; ready: boolean; summaryChunks: number; detailedChunks: number }> = [];
  let fatalRuntimeDependencyError: string | null = null;
  let embeddingModelMissing = false;

  const RAG_INDEX_TOTAL_TIMEOUT_MS = Math.max(20_000, Math.min(120_000, ids.length * 8_000));
  const timedOutIds: string[] = [];
  const indexDeadline = Date.now() + RAG_INDEX_TOTAL_TIMEOUT_MS;

  for (const id of ids) {
    if (fatalRuntimeDependencyError || embeddingModelMissing) {
      perAttachmentStats.push({ id, ready: false, summaryChunks: 0, detailedChunks: 0 });
      continue;
    }
    const source = (ragPlan?.attachments || []).find((a) => a.id === id);
    if (!source) {
      // The app cannot say which text it would send for this attachment: do not retrieve from it.
      perAttachmentStats.push({ id, ready: false, summaryChunks: 0, detailedChunks: 0 });
      continue;
    }
    const remainingMs = indexDeadline - Date.now();
    if (remainingMs <= 0) {
      timedOutIds.push(id);
      perAttachmentStats.push({ id, ready: false, summaryChunks: 0, detailedChunks: 0 });
      continue;
    }
    let textHash: string | null;
    try {
      textHash = await Promise.race([
        ensureRagReady(id, buildEffectiveAttachmentPages(source), {
          forceIndex: forceIndexForScope,
          scope: ragPlan?.forceIndexScope || 'attachment',
          noteId: ragPlan?.noteId,
          aggregateEstimatedTokens: totalEstimatedTokens,
          aggregateTokenCap: tokenCap
        }),
        new Promise<string | null>((_, reject) =>
          setTimeout(() => reject(new Error('rag_index_timeout')), remainingMs)
        ),
      ]);
    } catch (e) {
      if (e instanceof RagEmbeddingModelMissingError) {
        // Optional model not installed: never download mid-draft, no retries; use the shortened-text fallback.
        embeddingModelMissing = true;
        perAttachmentStats.push({ id, ready: false, summaryChunks: 0, detailedChunks: 0 });
        continue;
      }
      if (e instanceof Error && e.message === 'rag_index_timeout') {
        console.warn(`[RAG] Indexing timed out before shared ${RAG_INDEX_TOTAL_TIMEOUT_MS}ms preflight budget for attachment ${id}`);
        timedOutIds.push(id);
        perAttachmentStats.push({ id, ready: false, summaryChunks: 0, detailedChunks: 0 });
        continue;
      }
      textHash = null;
    }
    if (!textHash) {
      try {
        const status = await getRagStatus(id);
        const errorText = [status.error, status.reason].filter(Boolean).join(' | ');
        if (isFatalRagRuntimeDependencyError(errorText)) {
          fatalRuntimeDependencyError = errorText;
          console.error('[RAG] Fatal runtime dependency error; skipping further RAG indexing for this generation', {
            noteId: ragPlan?.noteId,
            attachmentId: id,
            error: errorText,
            totalEstimatedTokens,
            tokenCap,
            scope: ragPlan?.forceIndexScope || 'attachment'
          });
        }
      } catch {
        // best effort only
      }
      perAttachmentStats.push({ id, ready: false, summaryChunks: 0, detailedChunks: 0 });
      continue;
    }

    let summaryChunksForId = 0;
    let detailedChunksForId = 0;

    try {
      const s = await retrieveRagContext(id, 'summary', SUMMARY_INSTRUCTION, 'default', perAttachmentSummary, textHash);
      if (Array.isArray(s?.chunks)) {
        const tagged = s.chunks.map((chunk) => ({ ...chunk, source_attachment_id: id }));
        summary.push(...tagged);
        summaryChunksForId = tagged.length;
      }
    } catch (e) {
      console.warn('[RAG] Summary retrieval failed for', id, e);
    }

    try {
      const d = await retrieveRagContext(id, 'detailed', combinedInstruction, 'default', perAttachmentDetailed, textHash);
      if (Array.isArray(d?.chunks)) {
        const tagged = d.chunks.map((chunk) => ({ ...chunk, source_attachment_id: id }));
        detailed.push(...tagged);
        detailedChunksForId = tagged.length;
      }
    } catch (e) {
      console.warn('[RAG] Detailed retrieval failed for', id, e);
    }

    perAttachmentStats.push({
      id,
      ready: true,
      summaryChunks: summaryChunksForId,
      detailedChunks: detailedChunksForId,
    });
  }

  const contributing = perAttachmentStats.filter((s) => s.summaryChunks + s.detailedChunks > 0).length;
  console.log('[RAG] Multi-attachment retrieval', {
    requestedAttachments: ids.length,
    ragReadyAttachments: perAttachmentStats.filter((s) => s.ready).length,
    contributingAttachments: contributing,
    totalSummaryChunks: summary.length,
    totalDetailedChunks: detailed.length,
    perAttachment: perAttachmentStats,
    timedOut: timedOutIds.length,
    skippedOverBudget: skippedOverBudgetIds.length,
  });

  if (timedOutIds.length > 0 || skippedOverBudgetIds.length > 0 || embeddingModelMissing) {
    window.dispatchEvent(new CustomEvent('rag-attachments-skipped', {
      detail: {
        embeddingModelMissing,
        timedOutIds,
        timedOutNames: timedOutIds.map((id) => estimateById.get(id)?.name || id),
        skippedOverBudgetIds,
        skippedOverBudgetNames: skippedOverBudgetIds.map((id) => estimateById.get(id)?.name || id),
      }
    }));
  }

  return { summary, detailed };
}

export interface GenerationResult {
  content: string;
  tokensUsed?: number;
  modelUsed?: string;
  processingTime?: number;
  schemaId?: string;                  // for structured responses
  sectionKey?: string;                // which section was generated
  noteId?: string;                    // which note received the content
}

export interface SectionEnvelope {
  content?: string;
  json_content?: Record<string, any>;
  tokens_used?: number;
  model_used?: string;
  processing_time_ms?: number;
  schema_id?: string;
  provenance?: ProvenanceEntry[];    // tracking data sources for highlighting
}

/**
 * Main entry point for section generation.
 * Called by Editor's Generate/Regenerate functionality.
 */
export async function generateSection(
  ctx: DraftContext,
  options: GenerationOptions = {}
): Promise<GenerationResult> {
  const startTime = Date.now();
  const mode = ((options.mode || 'append') as any).replace?.('-', '_') || (options.mode || 'append');
  const templateKey = options.templateKey || ctx.templateKey;
  const sectionKey = options.sectionKey || ctx.sectionKey;
  const taskKey = options.noteId ? `${options.noteId}:${sectionKey}:generate` : undefined;
  const controller = taskKey ? uiRuntimeStore.startTask(taskKey) : new AbortController();

  try {
    // Allow callers to generate using a different template/section without mutating the note.
    // This ensures the canonical prompt builder uses the requested headings/structure.
    const effectiveCtx: DraftContext = {
      ...ctx,
      templateKey,
      sectionKey,
    };
    options = {
      ...options,
      thinkingEnabled: options.thinkingEnabled ?? templateUsesThinking(templateStore.getTemplateByKey(templateKey)),
    };

    if (!licenseStore.canUseTemplate(templateKey)) {
      throw new Error('This template requires Studio.');
    }

    const hasAuthorNotes = !!(effectiveCtx.authorNotes?.trim());
    const hasMeasures = !!(effectiveCtx.measures?.rows?.length || effectiveCtx.measuresMarkdown?.trim());
    const attachmentContext = effectiveCtx.attachmentContext;

    const hasAttachments = !!(
      (attachmentContext?.content && attachmentContext.content.trim().length > 0) ||
      (attachmentContext?.attachmentIds && attachmentContext.attachmentIds.length > 0)
    );

    logger.info('SectionOrchestrator', 'Starting section generation', {
      templateKey,
      sectionKey,
      mode,
      hasAuthorNotes,
      hasMeasures,
      hasAttachments,
      hasRubric: !!effectiveCtx.rubricExcerpt,
      hasStyleCard: !!effectiveCtx.styleCard,
      hasPhrasebookHints: !!effectiveCtx.phrasebookHints?.length
    });


    // GUARD: Block generation if there's no actual content to work with
    const hasExistingDraft = !!options.existingDraft?.trim();
    const hasAnyContent = hasAuthorNotes || hasMeasures || hasAttachments || hasExistingDraft;
    if (!hasAnyContent) {
      throw new Error('No clinical content provided. Please enter notes, attach documents, or add measures before generating.');
    }

    // Build the complete PromptEnvelope using buildPrompt(); guard with timeout
    const envelope: PromptEnvelope = await withTimeout(
      Promise.resolve().then(() => buildPrompt(effectiveCtx)),
      4000,
      'plan'
    );

    // Extract used blocks for telemetry
    const usedBlocks = Object.keys(envelope.blocks).filter(key => envelope.blocks[key].trim().length > 0);

    const stabilityDecision = await modelSettingsStore.getGenerationStabilityDecision({
      thinkingEnabled: options.thinkingEnabled ?? false,
    });
    if (stabilityDecision.shouldWarnBeforeGeneration) {
      modelSettingsStore.showStabilityNotice('preflight', stabilityDecision, options.noteId);
    }

    // Layer 3 guardrail: follow the active stability-mode context cap instead of
    // relying on raw backend defaults.
    if (envelope.metadata.totalTokens > stabilityDecision.contextCapTokens) {
      troubleshootingStore.addEvent(
        'CTX_SIZE_REDUCED',
        'gpu',
        `Preflight context ${envelope.metadata.totalTokens} exceeds active ${stabilityDecision.effectiveMode} cap ${stabilityDecision.contextCapTokens}. LocalScribe will trim source context before generation.`,
        'warning',
        {
          noteId: options.noteId || null,
          requestedTokens: envelope.metadata.totalTokens,
          contextCapTokens: stabilityDecision.contextCapTokens,
          sourceBudgetTokens: stabilityDecision.sourceBudgetTokens,
          mode: stabilityDecision.effectiveMode,
        }
      );
    }

    // Call the local model endpoint (dryrun vs real generation)
    const sectionEnvelope = await callModelEndpoint(envelope, effectiveCtx, options, controller.signal);

    const processingTime = Date.now() - startTime;

    // Handle different generation modes
    const result = await handleGenerationMode(
      sectionEnvelope,
      effectiveCtx,
      mode,
      options,
      processingTime
    );

    logger.info('SectionOrchestrator', 'Section generation completed', {
      templateKey,
      sectionKey,
      mode,
      processingTime,
      contentLength: result.content.length,
      tokensUsed: result.tokensUsed,
      usedBlocks
    });

    // Capture telemetry
    telemetryStore.addEntry({
      latency: processingTime,
      engine: result.modelUsed || 'unknown',
      tokensIn: envelope.metadata.totalTokens,
      tokensOut: result.tokensUsed,
      usedBlocks,
      mode,
      templateKey,
      sectionKey,
      success: true
    });

    return result;

  } catch (error) {
    if (error instanceof MemoryHeadroomCancelledError || error instanceof GenerationStoppedError) throw error;
    const processingTime = Date.now() - startTime;

    logger.error('SectionOrchestrator', 'Section generation failed', {
      templateKey,
      sectionKey,
      mode,
      error: error instanceof Error ? error.message : String(error),
      processingTime
    });

    // Capture failed telemetry
    telemetryStore.addEntry({
      latency: processingTime,
      engine: 'unknown',
      tokensIn: 0,
      tokensOut: 0,
      usedBlocks: [],
      mode,
      templateKey,
      sectionKey,
      success: false,
      error: error instanceof Error ? error.message : String(error)
    });

    throw error;
  }
  finally {
    // do not abort on finish, but clear by starting a no-op replacement if needed
  }
}

/**
 * Handles different generation modes (append, overwrite, new_revision)
 */
async function handleGenerationMode(
  sectionEnvelope: SectionEnvelope,
  ctx: DraftContext,
  mode: 'append' | 'overwrite' | 'new_revision',
  options: GenerationOptions,
  processingTime: number
): Promise<GenerationResult> {
  const noteId = options.noteId;

  if (!noteId) {
    throw new Error('Note ID is required for generation');
  }

  switch (mode) {
    case 'new_revision': {
      // Clone the note and set it as active
      const clonedNote = notesStore.cloneNoteForRevision(noteId);
      if (!clonedNote) {
        throw new Error('Failed to create note revision');
      }

      // Update the cloned note with generated content
      const newTitle = generateRevisionTitle(clonedNote.title);
      notesStore.updateNote(clonedNote.id, {
        title: newTitle,
        draft: sectionEnvelope.content
      });

      // Switch to the cloned note
      notesStore.setActiveNote(clonedNote.id);

      return {
        content: sectionEnvelope.content || '',
        tokensUsed: sectionEnvelope.tokens_used,
        modelUsed: sectionEnvelope.model_used,
        processingTime,
        schemaId: sectionEnvelope.schema_id,
        sectionKey: ctx.sectionKey,
        noteId: clonedNote.id
      };
    }

    case 'append': {
      // Get current draft and append (no divider - cleaner output)
      const currentNote = notesStore.notes.find(n => n.id === noteId);
      if (!currentNote) {
        throw new Error('Note not found');
      }

      // Simple append with spacing - no timestamp divider
      const separator = currentNote.draft?.trim() ? '\n\n' : '';
      const newContent = (currentNote.draft || '') + separator + (sectionEnvelope.content || '');

      notesStore.setDraft(noteId, newContent, true);

      return {
        content: newContent,
        tokensUsed: sectionEnvelope.tokens_used,
        modelUsed: sectionEnvelope.model_used,
        processingTime,
        schemaId: sectionEnvelope.schema_id,
        sectionKey: ctx.sectionKey,
        noteId
      };
    }

    case 'overwrite':
    default: {
      // Replace the entire draft
      const content = sectionEnvelope.content || '';

      notesStore.setDraft(noteId, content, true);

      return {
        content,
        tokensUsed: sectionEnvelope.tokens_used,
        modelUsed: sectionEnvelope.model_used,
        processingTime,
        schemaId: sectionEnvelope.schema_id,
        sectionKey: ctx.sectionKey,
        noteId
      };
    }
  }
}

/**
 * Generates a revision title (e.g., "SOAP Note (Revision 2)")
 */
function generateRevisionTitle(originalTitle: string): string {
  // Remove existing revision markers
  const baseTitle = originalTitle.replace(/\s*\(Revision \d+\)$/, '');

  // Find existing revisions
  const existingNotes = notesStore.notes.filter(note =>
    note.title.startsWith(baseTitle) && note.title.includes('(Revision')
  );

  const nextRevisionNumber = existingNotes.length + 1;
  return `${baseTitle} (Revision ${nextRevisionNumber})`;
}

function startGenerationWatchdog(params: {
  runId?: string;
  noteId?: string;
  decision: StabilityDecision;
  signal?: AbortSignal;
}): { promise: Promise<never> | null; stop: () => void } {
  if (!params.runId) {
    return { promise: null, stop: () => { } };
  }

  let intervalId: number | null = null;
  let stopped = false;
  let softNoFirstTokenWarned = false;
  let softStallWarned = false;
  const startedAt = Date.now();

  const stop = () => {
    stopped = true;
    if (intervalId !== null) {
      clearInterval(intervalId);
      intervalId = null;
    }
  };

  const activeModelKey = `${modelSettingsStore.currentModel?.name || ''} ${modelSettingsStore.currentModel?.path || ''}`.trim();
  const activeTier = getModelTier(activeModelKey)?.tier || null;
  const isStudioTier = activeTier === 'studio';
  const isLongOutputRequest = params.decision.requestedOutputTokens > 8192;
  const allowHardAbort = params.decision.requestedMode === 'auto';

  let hardNoFirstTokenMs =
    params.decision.effectiveMode === 'safest' ? 25000 :
      params.decision.effectiveMode === 'safer' ? 35000 : 45000;
  let hardStallMs =
    params.decision.effectiveMode === 'safest' ? 22000 :
      params.decision.effectiveMode === 'safer' ? 30000 : 40000;

  if (isStudioTier) {
    if (params.decision.effectiveMode === 'safest') {
      // Studio in Safest trades speed for survival, so it needs extra startup headroom.
      hardNoFirstTokenMs += 35000;
      hardStallMs += 20000;
    } else if (params.decision.effectiveMode === 'safer') {
      // Studio in Safer can start more slowly than Normal because caps are intentionally tighter.
      hardNoFirstTokenMs += 50000;
      hardStallMs += 30000;
    } else {
      hardNoFirstTokenMs += 30000;
      hardStallMs += 18000;
    }
  }

  if (isLongOutputRequest) {
    hardNoFirstTokenMs += 10000;
    hardStallMs += 8000;
  }

  const promise = new Promise<never>((_, reject) => {
    intervalId = window.setInterval(() => {
      if (stopped || params.signal?.aborted) return;

      const stats = generationQueueStore.getStreamStats(params.runId);
      const now = Date.now();
      const elapsedMs = now - startedAt;
      const hasTokens = hasGenerationActivity(stats);
      const lastAt = stats?.lastAt || startedAt;
      const idleMs = now - lastAt;

      if (!hasTokens && elapsedMs > 12000 && !softNoFirstTokenWarned) {
        softNoFirstTokenWarned = true;
        troubleshootingStore.addEvent(
          'PERF_NO_FIRST_TOKEN',
          'performance',
          'Generation is taking unusually long to produce its first visible output chunk.',
          'warning',
          {
            noteId: params.noteId || null,
            runId: params.runId,
            mode: params.decision.effectiveMode,
            elapsedMs,
          }
        );
        modelSettingsStore.showStabilityNotice(
          'preflight',
          params.decision,
          params.noteId,
          'This draft is under heavy load and may take longer than usual to start. LocalScribe is keeping safer settings active to avoid overloading your computer.'
        );
      }

      if (
        allowHardAbort &&
        !hasTokens &&
        elapsedMs > hardNoFirstTokenMs &&
        params.decision.warningLevel !== 'none'
      ) {
        stop();
        troubleshootingStore.addEvent(
          'PERF_STALL_ABORT',
          'performance',
          'Generation was stopped because no first token arrived while the device was already under heavier stability pressure.',
          'error',
          {
            noteId: params.noteId || null,
            runId: params.runId,
            mode: params.decision.effectiveMode,
            elapsedMs,
          }
        );
        void stopActiveLlmRun(params.runId);
        void modelSettingsStore.recordBadRun('no_first_token_abort', 'severe');
        modelSettingsStore.showStabilityNotice(
          'stall',
          params.decision,
          params.noteId,
          'LocalScribe stopped this draft because it was stalling before first output while your computer was already under heavier load. Auto will choose a safer mode next time on this device.'
        );
        reject(new Error('Generation stopped because the model stalled before first output while Auto was protecting this device.'));
        return;
      }

      if (hasTokens && idleMs > 12000 && !softStallWarned) {
        softStallWarned = true;
        troubleshootingStore.addEvent(
          'PERF_STALL_WARNING',
          'performance',
          'Generation appears to be stalled under heavy load, but LocalScribe is still waiting for recovery.',
          'warning',
          {
            noteId: params.noteId || null,
            runId: params.runId,
            mode: params.decision.effectiveMode,
            idleMs,
          }
        );
        modelSettingsStore.showStabilityNotice(
          'preflight',
          params.decision,
          params.noteId,
          'This draft is under heavy load and may pause between chunks. LocalScribe is still waiting, but safer settings are active to protect your computer.'
        );
      }

      if (allowHardAbort && hasTokens && idleMs > hardStallMs) {
        stop();
        troubleshootingStore.addEvent(
          'PERF_STALL_ABORT',
          'performance',
          'Generation was stopped after a sustained stall under heavy load.',
          'error',
          {
            noteId: params.noteId || null,
            runId: params.runId,
            mode: params.decision.effectiveMode,
            idleMs,
          }
        );
        void stopActiveLlmRun(params.runId);
        void modelSettingsStore.recordBadRun('sustained_stall_abort', 'severe');
        modelSettingsStore.showStabilityNotice(
          'stall',
          params.decision,
          params.noteId,
          'LocalScribe stopped this draft after a sustained stall to avoid overloading your computer. Auto will choose a safer mode next time on this device.'
        );
        reject(new Error('Generation stopped because the model stalled under heavy load while Auto was protecting this device.'));
      }
    }, 1000);
  });

  return { promise, stop };
}

/**
 * Calls the local model endpoint for content generation.
 * Uses Tauri-native llama.cpp runner via invoke.
 */
async function callModelEndpoint(
  envelope: PromptEnvelope,
  ctx: DraftContext,
  options: GenerationOptions,
  signal?: AbortSignal
): Promise<SectionEnvelope> {
  const startTime = Date.now();

  // Check if model is ready

  if (modelSettingsStore.status !== 'ready') {
    const hasModelSelected = !!modelSettingsStore.currentModel;
    if (!hasModelSelected) {
      throw new Error('No model loaded. Please load a model in Settings → Models.');
    }

    if (options.noteId) {
      notesStore.updateJobPhase(options.noteId, 'queued');
    }

    const abortPromise = signal
      ? new Promise<void>((_, reject) => {
        const onAbort = () => reject(new Error('Generation aborted'));
        if (signal.aborted) return onAbort();
        signal.addEventListener('abort', onAbort, { once: true });
      })
      : null;

    try {
      await Promise.race([
        modelSettingsStore.waitUntilReady(60000),
        ...(abortPromise ? [abortPromise] : [])
      ]);
    } catch (e: any) {
      throw new Error(e?.message || String(e));
    }
  }

  try {
    // Phase: retrieving - show this phase briefly to indicate we're starting
    if (options.noteId && !options.suppressPhaseTransitions) {
      notesStore.updateJobPhase(options.noteId, 'retrieving');
      // Small delay to let user see the phase change
      await new Promise(resolve => setTimeout(resolve, 200));
    }

    // Phase: assembling - show this phase while building the prompt
    if (options.noteId && !options.suppressPhaseTransitions) {
      notesStore.updateJobPhase(options.noteId, 'assembling');
      // Small delay to let user see the phase change
      await new Promise(resolve => setTimeout(resolve, 200));
    }

    // Use buildCompletePrompt for the canonical v3.1 prompt with markdown instructions
    // Get template info for proper section headings
    const template = templateStore.templates.find((t: any) => t.key === envelope.metadata.templateKey);

    // Extract content from envelope blocks
    const authorNotes = envelope.blocks.authorNotes || '';
    const canUsePsychTests = licenseStore.canUseFeature('psych_test_context');
    const canUseAttachments = licenseStore.canUseFeature('attachments');
    const canUseRag = licenseStore.canUseFeature('rag_context');
    const measuresText = canUsePsychTests
      ? normalizeMeasuresBlockText(envelope.blocks.measures || '')
      : '';

    // Build # DEFINITIONS from clinical input (inject-only)
    let definitions: string | undefined;
    let definitionsBuilt: BuiltDefinitions | undefined;
    try {
      const built = await buildDefinitionsBlockFromText(authorNotes, measuresText, {
        includePsychTests: canUsePsychTests,
      });
      definitionsBuilt = built;
      definitions = built.definitionsText || undefined;

      // Ensure SOAP runs always ground "MSE" explicitly, even when the shorthand
      // text does not contain the acronym and terminology matching would skip it.
      const isSoapTemplate = String(template?.key || template?.name || '').toLowerCase() === 'soap note';
      if (isSoapTemplate && !/(^|\n)\s*MSE\s*:/i.test(definitions || '')) {
        const mseLine = 'MSE: Mental Status Examination';
        definitions = definitions?.trim()
          ? `${definitions.trim()}\n${mseLine}`
          : `# DEFINITIONS\n\n${mseLine}`;
      }
    } catch (e) {
      console.warn('[SectionOrchestrator] Failed to build definitions block:', e);
      // Fallback for SOAP prompts so Objective guidance can still anchor on MSE.
      const isSoapTemplate = String(template?.key || template?.name || '').toLowerCase() === 'soap note';
      definitions = isSoapTemplate ? '# DEFINITIONS\n\nMSE: Mental Status Examination' : undefined;
      definitionsBuilt = undefined;
    }

    // Attachments: use the attachment decision-tree context (full text vs RAG) instead of legacy attachment snippets.
    const attachmentContext = canUseAttachments ? ctx.attachmentContext : undefined;

    let fullText: string | undefined;
    let ragSummary: RagChunk[] | undefined;
    let ragDetailed: RagChunk[] | undefined;
    const attachmentsContentForUser = attachmentContext?.content?.trim() || '';

    if (attachmentContext?.strategy === 'rag' || attachmentContext?.strategy === 'truncated') {
      console.warn('[RAG] Using deterministic attachment context block for generation instead of note-level retrieval.');
    }

    const attachmentPageMarkers = (attachmentsContentForUser.match(/\[Page\s+\d+\]/g) || []).length;
    console.log('[Generation Debug] Attachment routing', {
      strategy: attachmentContext?.strategy || 'none',
      attachmentsChars: attachmentsContentForUser.length,
      attachmentPagesDetected: attachmentPageMarkers,
      ragSummaryChunks: ragSummary?.length || 0,
      ragDetailedChunks: ragDetailed?.length || 0,
    });

    // Expand definitions/test-guide detection using only context that is actually included this run.
    const insertionScan = buildInsertionScanText({
      attachmentsContent: attachmentsContentForUser,
      fullText,
      ragSummary,
      ragDetailed
    });

    if (insertionScan.text) {
      const baseHasMatches = (definitionsBuilt?.matchedTerminologyIds?.length || 0) > 0
        || (definitionsBuilt?.matchedTestKeys?.length || 0) > 0;
      const shouldTryExpanded = !baseHasMatches || (canUsePsychTests && (definitionsBuilt?.matchedTestKeys?.length || 0) === 0);

      if (shouldTryExpanded) {
        try {
          const baseTerminologyMatches = definitionsBuilt?.matchedTerminologyIds?.length || 0;
          const baseTestMatches = definitionsBuilt?.matchedTestKeys?.length || 0;
          const expanded = await buildDefinitionsBlockFromText(
            authorNotes,
            [measuresText, insertionScan.text].filter(Boolean).join('\n\n'),
            { includePsychTests: canUsePsychTests }
          );
          const usedExpanded = shouldUseExpandedDefinitions(definitionsBuilt, expanded);
          if (usedExpanded) {
            definitionsBuilt = expanded;
            definitions = expanded.definitionsText || undefined;

            // Preserve SOAP MSE grounding if expanded definitions do not include it.
            const isSoapTemplate = String(template?.key || template?.name || '').toLowerCase() === 'soap note';
            if (isSoapTemplate && !/(^|\n)\s*MSE\s*:/i.test(definitions || '')) {
              const mseLine = 'MSE: Mental Status Examination';
              definitions = definitions?.trim()
                ? `${definitions.trim()}\n${mseLine}`
                : `# DEFINITIONS\n\n${mseLine}`;
            }
          }

          console.log('[Generation Debug] Insertion context scan', {
            sources: insertionScan.sources,
            truncated: insertionScan.truncated,
            usedExpandedDefinitions: usedExpanded,
            baseTerminologyMatches,
            baseTestMatches,
            expandedTerminologyMatches: expanded.matchedTerminologyIds?.length || 0,
            expandedTestMatches: expanded.matchedTestKeys?.length || 0
          });
        } catch (e) {
          console.warn('[SectionOrchestrator] Expanded insertion scan failed:', e);
        }
      } else {
        console.log('[Generation Debug] Insertion context scan', {
          sources: insertionScan.sources,
          truncated: insertionScan.truncated,
          skipped: 'base-definitions-already-had-matches'
        });
      }
    } else {
      console.log('[Generation Debug] Insertion context scan', {
        sources: insertionScan.sources,
        truncated: insertionScan.truncated,
        skipped: 'no-included-context-sources'
      });
    }

    // Debug aid: catch mismatches where measures come from different attachment IDs
    // than the attachment context selected for this run.
    try {
      const attachmentIds = new Set((attachmentContext?.attachmentIds || []).filter(Boolean));
      const measuresIds = new Set((ctx.measuresIds || []).filter(Boolean));
      if (attachmentIds.size > 0 && measuresIds.size > 0) {
        const mismatchedMeasureIds = Array.from(measuresIds).filter(id => !attachmentIds.has(id));
        if (mismatchedMeasureIds.length > 0) {
          console.warn('[Generation Debug] Measures/attachments mismatch detected', {
            noteId: options.noteId || null,
            attachmentIds: Array.from(attachmentIds),
            measuresIds: Array.from(measuresIds),
            mismatchedMeasureIds
          });
        }
      }
    } catch { }

    let adjustedClinicalContent: string | undefined = authorNotes;
    let adjustedMeasuresText = measuresText || undefined;
    let adjustedDefinitions = definitions;
    const templateIdentifier = String(template?.name || '');
    const inferredDeidentifyMode =
      templateIdentifier.startsWith('De-identify Document')
        ? (templateIdentifier.includes('Placeholders') ? 'placeholder' : 'narrative')
        : undefined;
    const effectiveDeidentifyMode = options.deidentifyMode || inferredDeidentifyMode;

    const promptContextBase = {
      systemPrompt: SYSTEM_TRUTH_FIRST,
      measures: undefined,
      sectionInstruction: '',
      instructionOverride: ctx.instructionOverride,
      templateInfo: template ? {
        name: template.name,
        sections: template.sections.map((s: any) => ({
          key: String(s.key || s.title || s.name || ''),
          title: s.title,
          level: (s as any).level || 1,
          parentKey: (s as any).parentKey,
          instruction: s.instruction,
          customInstructions: s.customInstructions
        }))
      } : undefined,
      selectedSectionKeys: options.includedSections ? Array.from(options.includedSections) : undefined,
      fullText,
      existingDraft: options.existingDraft,
      refineInstruction: options.refineInstruction,
      operation: options.operation || (options.existingDraft?.trim() ? 'refine' : 'create'),
      styleCard: ctx.styleCard ? {
        dimensions: { ...(ctx.styleCard.dimensions || {}) } as any,
        enabled: ctx.styleCard.enabled ? { ...ctx.styleCard.enabled } as any : undefined,
        customText: licenseStore.canUseFeature('custom_style_instructions') ? (ctx.styleCard.customText || '') : ''
      } : undefined
    };

    const buildPromptText = (
      nextAttachmentsContentForUser: string,
      nextRagSummary: RagChunk[] | undefined,
      nextRagDetailed: RagChunk[] | undefined
    ): string => {
      const effectiveClinicalContent = effectiveDeidentifyMode
        ? prestripDeidentifyPromptText(adjustedClinicalContent, effectiveDeidentifyMode)
        : adjustedClinicalContent;
      const effectiveExistingDraft = effectiveDeidentifyMode
        ? prestripDeidentifyPromptText(promptContextBase.existingDraft, effectiveDeidentifyMode)
        : promptContextBase.existingDraft;
      const effectiveAttachmentsContentForUser = effectiveDeidentifyMode
        ? prestripDeidentifyPromptText(nextAttachmentsContentForUser, effectiveDeidentifyMode)
        : nextAttachmentsContentForUser;
      const effectiveFullText = effectiveDeidentifyMode
        ? prestripDeidentifyPromptText(promptContextBase.fullText, effectiveDeidentifyMode)
        : promptContextBase.fullText;
      const completePrompt = buildCompletePrompt({
        ...promptContextBase,
        fullText: effectiveFullText,
        existingDraft: effectiveExistingDraft,
        measuresText: adjustedMeasuresText,
        clinicalContent: effectiveClinicalContent,
        definitions: adjustedDefinitions,
        // Route attachment text into the explicit user prompt block for reliable model grounding.
        attachmentsContent: effectiveAttachmentsContentForUser,
        ragSummary: nextRagSummary,
        ragDetailed: nextRagDetailed,
      });
      return cleanEncodingArtifacts(completePrompt);
    };

    let adjustedAttachmentsContentForUser = attachmentsContentForUser;
    let adjustedRagSummary = ragSummary;
    let adjustedRagDetailed = ragDetailed;
    let promptText: string = buildPromptText(
      adjustedAttachmentsContentForUser,
      adjustedRagSummary,
      adjustedRagDetailed
    );
    const activeModelName = modelSettingsStore.currentModel?.name || '';
    const activeModelPath = modelSettingsStore.currentModel?.path || '';
    const activeModelKey = `${activeModelName} ${activeModelPath}`.trim();
    const enableThinking = options.thinkingEnabled ?? templateUsesThinking(templateStore.getTemplateByKey(ctx.templateKey));
    const stabilityDecision = await modelSettingsStore.getGenerationStabilityDecision({
      thinkingEnabled: enableThinking,
    });
    let loadedContextTokens = stabilityDecision.contextCapTokens;
    try {
      const engine = await invoke<{ model_loaded: boolean; ctx_size?: number; parallel?: number }>('get_engine_status');
      if (engine.model_loaded && engine.ctx_size && engine.ctx_size > 0) {
        loadedContextTokens = Math.min(loadedContextTokens, Math.floor(engine.ctx_size / Math.max(1, engine.parallel || 1)));
      }
    } catch { /* Use the conservative stability budget if the status probe is unavailable. */ }
    const isProTier = isProTierModel(activeModelKey);
    const isQwen35 = isQwen35Model(activeModelKey);
    const isQwen35_2b = isQwen35_2bModel(activeModelKey);
    const useNoThink = !enableThinking;
    const sparseInputMode = isProTier && isLikelySparseInputForProModel(ctx, options);
    const strictSoapSparseMode = isQwen35_2b && ctx.templateKey === 'SOAP Note' && sparseInputMode;
    const targetPromptTokens = Math.max(2048, Math.min(
      stabilityDecision.sourceBudgetTokens,
      enableThinking ? Math.floor(loadedContextTokens / 2) - 512 : loadedContextTokens - 1536,
    ));
    const exceedsPromptBudget = () => approxTokens(promptText) > targetPromptTokens;
    const shrinkTextBlock = (
      current: string | undefined,
      overflowTokens: number,
      minimumTokens: number
    ): string | undefined => {
      const text = String(current || '').trim();
      if (!text) return undefined;
      const currentTokens = Math.max(1, approxTokens(text));
      const nextBudget = Math.max(
        minimumTokens,
        currentTokens - overflowTokens - Math.floor(currentTokens * 0.1)
      );
      const nextLen = Math.max(0, getTruncationLength(text, nextBudget));
      if (nextLen <= 0 || nextLen >= text.length) {
        return undefined;
      }
      return text.slice(0, nextLen).trim();
    };

    const applyCombinedSourceHeadroom = () => {
      const combinedPlan = planCombinedSourceBudget({
        totalBudgetTokens: targetPromptTokens,
        clinicalTokens: approxTokens(adjustedClinicalContent || ''),
        attachmentTokens: approxTokens(adjustedAttachmentsContentForUser || ''),
        mode: stabilityDecision.effectiveMode,
      });

      if (
        combinedPlan.attachmentOverPlannedShare &&
        adjustedAttachmentsContentForUser.trim().length > 0
      ) {
        const nextLen = Math.max(
          0,
          getTruncationLength(
            adjustedAttachmentsContentForUser,
            Math.max(512, combinedPlan.attachmentTargetTokens),
          ),
        );
        adjustedAttachmentsContentForUser = nextLen <= 0
          ? ''
          : adjustedAttachmentsContentForUser.slice(0, nextLen).trim();
      }

      if (
        combinedPlan.clinicalOverPlannedShare &&
        (adjustedClinicalContent || '').trim().length > 0
      ) {
        const nextLen = Math.max(
          0,
          getTruncationLength(
            adjustedClinicalContent || '',
            Math.max(768, combinedPlan.clinicalTargetTokens),
          ),
        );
        adjustedClinicalContent = nextLen <= 0
          ? undefined
          : (adjustedClinicalContent || '').slice(0, nextLen).trim();
      }

      promptText = buildPromptText(adjustedAttachmentsContentForUser, adjustedRagSummary, adjustedRagDetailed);
    };

    applyCombinedSourceHeadroom();

    while ((adjustedRagDetailed?.length || 0) > 0 && exceedsPromptBudget()) {
      adjustedRagDetailed = adjustedRagDetailed!.slice(0, Math.max(1, Math.floor(adjustedRagDetailed!.length / 2)));
      promptText = buildPromptText(adjustedAttachmentsContentForUser, adjustedRagSummary, adjustedRagDetailed);
    }
    while ((adjustedRagSummary?.length || 0) > 0 && exceedsPromptBudget()) {
      adjustedRagSummary = adjustedRagSummary!.slice(0, Math.max(1, Math.floor(adjustedRagSummary!.length / 2)));
      promptText = buildPromptText(adjustedAttachmentsContentForUser, adjustedRagSummary, adjustedRagDetailed);
    }
    while (adjustedAttachmentsContentForUser.trim().length > 0 && exceedsPromptBudget()) {
      const currentPromptTokens = Math.max(1, approxTokens(promptText));
      const attachmentTokens = Math.max(1, approxTokens(adjustedAttachmentsContentForUser));
      const overflowTokens = Math.max(1, currentPromptTokens - targetPromptTokens);
      const nextAttachmentBudget = Math.max(512, attachmentTokens - overflowTokens - Math.floor(attachmentTokens * 0.15));
      const nextLen = Math.max(0, getTruncationLength(adjustedAttachmentsContentForUser, nextAttachmentBudget));
      if (nextLen <= 0 || nextLen >= adjustedAttachmentsContentForUser.length) {
        adjustedAttachmentsContentForUser = '';
      } else {
        adjustedAttachmentsContentForUser = adjustedAttachmentsContentForUser.slice(0, nextLen).trim();
      }
      promptText = buildPromptText(adjustedAttachmentsContentForUser, adjustedRagSummary, adjustedRagDetailed);
    }
    while ((adjustedDefinitions || '').trim().length > 0 && exceedsPromptBudget()) {
      const overflowTokens = Math.max(1, approxTokens(promptText) - targetPromptTokens);
      adjustedDefinitions = shrinkTextBlock(adjustedDefinitions, overflowTokens, 192);
      promptText = buildPromptText(adjustedAttachmentsContentForUser, adjustedRagSummary, adjustedRagDetailed);
    }
    while ((adjustedMeasuresText || '').trim().length > 0 && exceedsPromptBudget()) {
      const overflowTokens = Math.max(1, approxTokens(promptText) - targetPromptTokens);
      adjustedMeasuresText = shrinkTextBlock(adjustedMeasuresText, overflowTokens, 384);
      promptText = buildPromptText(adjustedAttachmentsContentForUser, adjustedRagSummary, adjustedRagDetailed);
    }
    while ((adjustedClinicalContent || '').trim().length > 0 && exceedsPromptBudget()) {
      const overflowTokens = Math.max(1, approxTokens(promptText) - targetPromptTokens);
      adjustedClinicalContent = shrinkTextBlock(adjustedClinicalContent, overflowTokens, 768);
      promptText = buildPromptText(adjustedAttachmentsContentForUser, adjustedRagSummary, adjustedRagDetailed);
    }

    const trimmedForStability = (
      adjustedAttachmentsContentForUser !== attachmentsContentForUser ||
      adjustedDefinitions !== definitions ||
      adjustedMeasuresText !== (measuresText || undefined) ||
      adjustedClinicalContent !== authorNotes ||
      adjustedRagSummary !== ragSummary ||
      adjustedRagDetailed !== ragDetailed
    );

    if (exceedsPromptBudget()) {
      const [systemPart, userPart = ''] = promptText.split('|||');
      const systemTokens = Math.max(1, approxTokens(systemPart));
      const userBudget = Math.max(256, targetPromptTokens - systemTokens - 64);
      const nextLen = Math.max(0, getTruncationLength(userPart, userBudget));
      promptText = `${systemPart}|||${userPart.slice(0, nextLen).trim()}`;
    }

    if (trimmedForStability || exceedsPromptBudget()) {
      const attachmentsTrimmed = adjustedAttachmentsContentForUser !== attachmentsContentForUser;
      const definitionsTrimmed = adjustedDefinitions !== definitions;
      const measuresTrimmed = adjustedMeasuresText !== (measuresText || undefined);
      const clinicalTrimmed = adjustedClinicalContent !== authorNotes;
      const ragSummaryTrimmed = adjustedRagSummary !== ragSummary;
      const ragDetailedTrimmed = adjustedRagDetailed !== ragDetailed;
      troubleshootingStore.addEvent(
        'CTX_SIZE_REDUCED',
        'gpu',
        `LocalScribe trimmed prompt/source context to fit the active ${stabilityDecision.effectiveMode} stability budget.`,
        'warning',
        {
          noteId: options.noteId || null,
          mode: stabilityDecision.effectiveMode,
          sourceBudgetTokens: targetPromptTokens,
          finalPromptTokens: approxTokens(promptText),
          attachmentsTrimmed,
          definitionsTrimmed,
          measuresTrimmed,
          clinicalTrimmed,
          ragSummaryTrimmed,
          ragDetailedTrimmed,
        }
      );
      modelSettingsStore.showStabilityNotice(
        'trim',
        stabilityDecision,
        options.noteId,
        buildTrimmedSourceNoticeMessage({
          effectiveMode: stabilityDecision.effectiveMode,
          attachmentsTrimmed,
          definitionsTrimmed,
          measuresTrimmed,
          clinicalTrimmed,
          ragSummaryTrimmed,
          ragDetailedTrimmed,
        })
      );
    }

    // Thinking must not bypass the same grounding rules used by normal drafts.
    if (isQwen35 || isProTier || useNoThink) {
      const [systemPart, userPart = ''] = promptText.split('|||');
      let normalizedSystem = systemPart;

      // Refine/transform: the draft is the primary source material. Avoid injecting
      // extra "section completion" abstention guardrails that can cause no-op edits.
      const isDraftEditLike =
        options.operation === 'transform' ||
        !!options.existingDraft?.trim();

      for (const rule of PRO_MODEL_BASE_NON_INVENTION_RULES) {
        if (!normalizedSystem.includes(rule)) {
          normalizedSystem += `\n- ${rule}`;
        }
      }
      if (isQwen35 && !normalizedSystem.includes(QWEN35_GROUNDING_SYSTEM_RULE)) {
        normalizedSystem += `\n- ${QWEN35_GROUNDING_SYSTEM_RULE}`;
      }
      if (isQwen35_2b && !normalizedSystem.includes(QWEN35_2B_FORMAT_SYSTEM_RULE)) {
        normalizedSystem += `\n- ${QWEN35_2B_FORMAT_SYSTEM_RULE}`;
      }
      if (strictSoapSparseMode) {
        normalizedSystem = normalizedSystem.replace(`\n- ${SOAP_OBJECTIVE_EXCEPTION_RULE}`, '');
        normalizedSystem = normalizedSystem.replace(SOAP_OBJECTIVE_EXCEPTION_RULE, '');
        if (!normalizedSystem.includes(QWEN35_2B_SOAP_SPARSE_SYSTEM_RULE)) {
          normalizedSystem += `\n- ${QWEN35_2B_SOAP_SPARSE_SYSTEM_RULE}`;
        }
        if (!normalizedSystem.includes(QWEN35_2B_SOAP_BINARY_SECTION_RULE)) {
          normalizedSystem += `\n- ${QWEN35_2B_SOAP_BINARY_SECTION_RULE}`;
        }
        if (!normalizedSystem.includes(QWEN35_2B_SOAP_NO_META_RULE)) {
          normalizedSystem += `\n- ${QWEN35_2B_SOAP_NO_META_RULE}`;
        }
        if (!normalizedSystem.includes(QWEN35_2B_SOAP_SOURCE_BLOCK_RULE)) {
          normalizedSystem += `\n- ${QWEN35_2B_SOAP_SOURCE_BLOCK_RULE}`;
        }
        if (!normalizedSystem.includes(QWEN35_2B_SOAP_SUPPORT_SYSTEM_RULE)) {
          normalizedSystem += `\n- ${QWEN35_2B_SOAP_SUPPORT_SYSTEM_RULE}`;
        }
        if (!normalizedSystem.includes(QWEN35_2B_SOAP_SOURCE_PRIORITY_SYSTEM_RULE)) {
          normalizedSystem += `\n- ${QWEN35_2B_SOAP_SOURCE_PRIORITY_SYSTEM_RULE}`;
        }
        if (!normalizedSystem.includes(QWEN35_2B_SOAP_OBJECTIVE_RULE)) {
          normalizedSystem += `\n- ${QWEN35_2B_SOAP_OBJECTIVE_RULE}`;
        }
        if (!normalizedSystem.includes(QWEN35_2B_SOAP_PLAN_RULE)) {
          normalizedSystem += `\n- ${QWEN35_2B_SOAP_PLAN_RULE}`;
        }
      }

      if (!isDraftEditLike) {
        const proModelCompletionRule = buildProModelSectionCompletionRule(ctx);
        if (!normalizedSystem.includes(proModelCompletionRule)) {
          normalizedSystem += `\n- ${proModelCompletionRule}`;
        }
        if (!normalizedSystem.includes(PRO_MODEL_SYSTEM_GUARDRAIL)) {
          normalizedSystem += `\n- ${PRO_MODEL_SYSTEM_GUARDRAIL}`;
        }
        if (ctx.templateKey === 'SOAP Note' && !normalizedSystem.includes(PRO_MODEL_SOAP_SECTION_EVIDENCE_RULE)) {
          normalizedSystem += `\n- ${PRO_MODEL_SOAP_SECTION_EVIDENCE_RULE}`;
        }
        if (sparseInputMode && !normalizedSystem.includes(PRO_MODEL_SPARSE_INPUT_RULE)) {
          normalizedSystem += `\n- ${PRO_MODEL_SPARSE_INPUT_RULE}`;
        }
        if (sparseInputMode && !normalizedSystem.includes(PRO_MODEL_EXACT_ABSTENTION_RULE)) {
          normalizedSystem += `\n- ${PRO_MODEL_EXACT_ABSTENTION_RULE}`;
        }
      }
      // '/no_think' is a Qwen switch; other models would read it as literal text.
      if (useNoThink && !normalizedSystem.includes('/no_think') && !isNonQwenModel(activeModelName)) {
        normalizedSystem += '\n/no_think';
      }

      const normalizedUserPart = strictSoapSparseMode
        ? buildStrictSparseSoapUserPrompt(userPart)
        : userPart;
      promptText = `${normalizedSystem}|||${normalizedUserPart}`;
    }

    logFullPromptPayloadForDebug({
      promptText,
      measuresText,
      definitions,
      definitionsBuilt,
      testContext: undefined,
      attachmentsContentForUser
    });

    // Phase: writing - show this phase before the actual model call
    if (options.noteId && !options.suppressPhaseTransitions) {
      notesStore.updateJobPhase(options.noteId, 'writing');
      // Small delay to let user see the phase change before the potentially long model call
      await new Promise(resolve => setTimeout(resolve, 300));
    }

    // Call Tauri command (native llama.cpp) with the prompt text

    // For "Create New Draft" (overwrite mode), use a random seed to ensure fresh generation
    // For other modes (append, refine), use the configured seed for reproducibility
    const useRandomSeed = options.mode === 'overwrite' && !options.existingDraft && !options.refineInstruction;
    const effectiveSeed = useRandomSeed ? -1 : modelSettingsStore.seed; // -1 means random seed in llama.cpp
    const templateCategory = templateStore.getTemplateByKey(ctx.templateKey)?.category;
    const activeTier = getModelTier(activeModelKey)?.tier;
    const isProTierModelActive = activeTier === 'pro';
    const isStudioTierModelActive = activeTier === 'studio';
    const isQwen35ModelActive = isQwen35Model(activeModelKey);
    const isDeidentifyDecode = templateIdentifier.startsWith('De-identify Document');
    const protectedDefaults = isProTierModelActive
      ? QWEN35_PROTECTED_DEFAULTS.pro2b
      : isStudioTierModelActive
        ? QWEN35_PROTECTED_DEFAULTS.studio4b
        : null;
    const deidentifyDefaults = isProTierModelActive
      ? QWEN35_DEIDENTIFY_DEFAULTS.pro2b
      : isStudioTierModelActive
        ? QWEN35_DEIDENTIFY_DEFAULTS.studio4b
        : null;
    const defaultTemperatureForTemplate = isDeidentifyDecode
      ? (deidentifyDefaults?.temperature ?? modelSettingsStore.temperature)
      : templateCategory === 'Reports'
        ? 0.2
        : (protectedDefaults?.temperature ?? modelSettingsStore.temperature);
    // Keep loop detector as last-resort only. Primary prevention should come from
    // stable decode settings close to the previously reliable profile.
    const proTierTemperatureCap = isQwen35ModelActive
      ? (strictSoapSparseMode ? 0.14 : (sparseInputMode ? 0.18 : 0.24))
      : (sparseInputMode ? 0.14 : 0.18);
    const proTierTopPRange = isQwen35ModelActive
      ? (strictSoapSparseMode ? { min: 0.84, max: 0.90 } : (sparseInputMode ? { min: 0.88, max: 0.93 } : { min: 0.90, max: 0.97 }))
      : (sparseInputMode ? { min: 0.84, max: 0.90 } : { min: 0.88, max: 0.92 });
    const proTierRepeatPenaltyMin = isQwen35ModelActive
      ? (strictSoapSparseMode ? 1.22 : (sparseInputMode ? 1.18 : 1.10))
      : (sparseInputMode ? 1.25 : 1.2);
    const effectiveTemperature = isDeidentifyDecode
      ? (options.temperature ?? deidentifyDefaults?.temperature ?? defaultTemperatureForTemplate)
      : isProTierModelActive
        ? Math.min(options.temperature ?? defaultTemperatureForTemplate, proTierTemperatureCap)
        : (options.temperature ?? defaultTemperatureForTemplate);
    const effectiveTopP = isDeidentifyDecode
      ? (deidentifyDefaults?.topP ?? modelSettingsStore.topP)
      : isProTierModelActive
        ? Math.max(Math.min(QWEN35_PROTECTED_DEFAULTS.pro2b.topP, proTierTopPRange.max), proTierTopPRange.min)
        : (protectedDefaults?.topP ?? modelSettingsStore.topP);
    const effectiveRepeatPenalty = isDeidentifyDecode
      ? (deidentifyDefaults?.repeatPenalty ?? modelSettingsStore.repeatPenalty)
      : isProTierModelActive
        ? Math.max(QWEN35_PROTECTED_DEFAULTS.pro2b.repeatPenalty, proTierRepeatPenaltyMin)
        : (protectedDefaults?.repeatPenalty ?? modelSettingsStore.repeatPenalty);
    const effectivePresencePenalty = isDeidentifyDecode
      ? (deidentifyDefaults?.presencePenalty ?? 0.0)
      : 0.0;
    const baseMaxTokens = isDeidentifyDecode
      ? (options.maxTokens ?? deidentifyDefaults?.maxTokens ?? modelSettingsStore.maxTokens)
      : isProTierModelActive
        ? Math.min(options.maxTokens ?? QWEN35_PROTECTED_DEFAULTS.pro2b.maxTokens, QWEN35_PROTECTED_DEFAULTS.pro2b.maxTokens)
        : (options.maxTokens ?? modelSettingsStore.maxTokens);
    const effectiveMaxTokens = resolveGenerationMaxTokens(
      baseMaxTokens,
      stabilityDecision.effectiveOutputTokens,
      enableThinking,
      { contextTokens: loadedContextTokens, promptTokens: approxTokens(promptText) },
    );

    logger.debug('SectionOrchestrator', 'Generation request assembled', {
      runId: options.runId || null,
      noteId: options.noteId || null,
      templateKey: envelope.metadata?.templateKey,
      sectionKey: envelope.metadata?.sectionKey,
      promptChars: promptText.length,
      maxTokens: effectiveMaxTokens,
      thinkingEnabled: enableThinking,
      repeatPenalty: effectiveRepeatPenalty,
      presencePenalty: effectivePresencePenalty,
      cachePrompt: options.cachePrompt === true,
      slotId: typeof options.slotId === 'number' ? options.slotId : DEFAULT_LLM_SLOT_ID,
      usedRandomSeed: useRandomSeed,
      seed: effectiveSeed,
      isProTierModel: isProTierModelActive,
      isQwen35Model: isQwen35ModelActive,
      sparseInputMode,
    });

    // Probe after source retrieval/assembly, immediately before inference. Do not
    // start the stall watchdog while the user is deciding at the memory warning.
    await pictureReadingFinished();
    if (signal?.aborted) throw new Error('Generation aborted');
    if (!await checkMemoryHeadroom('generate')) throw new MemoryHeadroomCancelledError();
    if (signal?.aborted) throw new Error('Generation aborted');

    const runLlmOnce = async (): Promise<string> => {
      const runLlmPromise = invoke<string>('run_llm', {
        promptJson: promptText,
        thinking: enableThinking,
        temperature: effectiveTemperature,
        topP: effectiveTopP,
        repeatPenalty: effectiveRepeatPenalty,
        presencePenalty: effectivePresencePenalty,
        seed: effectiveSeed,
        maxTokens: effectiveMaxTokens,
        stream: options.stream || false,
        runId: options.runId,
        cachePrompt: options.cachePrompt === true,
        slotId: typeof options.slotId === 'number' ? options.slotId : DEFAULT_LLM_SLOT_ID
      });

      const output = signal
        ? await Promise.race<string>([
          runLlmPromise,
          new Promise<string>((_, reject) => {
            const onAbort = () => {
              signal.removeEventListener('abort', onAbort);
              reject(new Error('Generation aborted'));
            };
            if (signal.aborted) return onAbort();
            signal.addEventListener('abort', onAbort, { once: true });
          })
        ])
        : await runLlmPromise;

      if ((output || '').trimStart().toUpperCase().startsWith('ERROR:')) {
        throw new Error(output.trim().replace(/^ERROR:\s*/i, ''));
      }

      return output;
    };

    const watchdog = startGenerationWatchdog({
      runId: options.runId,
      noteId: options.noteId,
      decision: stabilityDecision,
      signal,
    });

    let rawOutput: string;
    try {
      rawOutput = watchdog.promise
        ? await Promise.race([runLlmOnce(), watchdog.promise])
        : await runLlmOnce();
    } catch (error) {
      watchdog.stop();
      const errorMessage = error instanceof Error ? error.message : String(error);
      // Stopping closes the engine, which then reports a broken connection. That is not a failure.
      const stoppedByUser = Boolean(options.runId && stoppedRunIds.has(options.runId));
      if (stoppedByUser) throw new GenerationStoppedError();
      const aborted = signal?.aborted || /generation aborted/i.test(errorMessage);
      const shouldAttemptRecovery = !aborted && isNoRuntimeModelError(errorMessage);

      if (!shouldAttemptRecovery) {
        if (!aborted && /stall|timed out|timeout|out of memory|gpu|metal/i.test(errorMessage)) {
          void modelSettingsStore.recordBadRun('generation_runtime_error', 'warning');
        }
        throw error;
      }

      console.warn('[SectionOrchestrator] Runtime model unavailable during generation. Attempting automatic reload/retry.', {
        runId: options.runId || null,
        noteId: options.noteId || null
      });

      const recovered = await recoverRuntimeModelForGeneration(options);
      if (!recovered) {
        throw error;
      }

      rawOutput = watchdog.promise
        ? await Promise.race([runLlmOnce(), watchdog.promise])
        : await runLlmOnce();
    } finally {
      watchdog.stop();
    }


    const repetitionLoop = detectRepeatedBlockLoop(rawOutput, {
      minBlockChars: 100,
      maxBlockChars: 1200,
      minRepeats: 3
    }) || detectRepeatedParagraphLoop(rawOutput, {
      minChars: 100,
      minRepeats: 3
    }) || detectRepeatedLineWindowLoop(rawOutput, {
      minWindowLines: 1,
      maxWindowLines: 5,
      minWindowChars: 80,
      minRepeats: 3
    }) || detectRepeatedSentenceLoop(rawOutput, {
      minChars: 100,
      minRepeats: 3
    });
    if (repetitionLoop) {
      const modelName = modelSettingsStore.currentModel?.name || 'unknown-model';
      const processingEngine = settingsStore.getSetting<'auto' | 'gpu' | 'cpu'>('processingEngine', 'auto');
      let engineStatus: any = null;
      try {
        engineStatus = await invoke<any>('get_engine_status');
      } catch {
        engineStatus = null;
      }
      troubleshootingStore.addEvent(
        'GPU_OUTPUT_CORRUPT',
        'gpu',
        `Detected repeated output loop (${repetitionLoop.repeats}x, ${repetitionLoop.blockLength} chars) on ${modelName}.`,
        'warning',
        {
          reason: 'repetition_loop',
          model: modelName,
          processingEngine,
          backend: engineStatus?.backend ?? null,
          modelPath: engineStatus?.model_path ?? engineStatus?.modelPath ?? null,
          seed: effectiveSeed,
          temperature: effectiveTemperature,
          topP: effectiveTopP,
          repeatPenalty: effectiveRepeatPenalty,
          maxTokens: effectiveMaxTokens,
          repeats: repetitionLoop.repeats,
          blockLength: repetitionLoop.blockLength,
          detectorKind: repetitionLoop.kind,
          runId: options.runId || null,
        }
      );
      throw new Error(
        'Generation stopped because the model started repeating the same text block. Please retry. ' +
        'If this keeps happening, reduce output length or increase repeat penalty in Settings.'
      );
    }

    if (isLikelyCorruptTokenStream(rawOutput)) {
      const modelName = modelSettingsStore.currentModel?.name || 'unknown-model';
      const processingEngine = settingsStore.getSetting<'auto' | 'gpu' | 'cpu'>('processingEngine', 'auto');
      const gpuLayers = modelSettingsStore.gpuLayers;
      const corruptionSignals = getCorruptOutputSignals(rawOutput);
      let engineStatus: any = null;
      try {
        engineStatus = await invoke<any>('get_engine_status');
      } catch {
        engineStatus = null;
      }
      troubleshootingStore.addEvent(
        'GPU_OUTPUT_CORRUPT',
        'gpu',
        `Detected corrupted model output signature while using ${modelName}. Consider reducing GPU layers.`,
        'error',
        {
          model: modelName,
          processingEngine,
          gpuLayers,
          backend: engineStatus?.backend ?? null,
          modelPath: engineStatus?.model_path ?? engineStatus?.modelPath ?? null,
          nGpuLayersArg: engineStatus?.n_gpu_layers ?? null,
          corruptionSignals,
          runId: options.runId || null,
        }
      );
      void modelSettingsStore.recordBadRun('gpu_output_corrupt', 'severe');
      modelSettingsStore.showStabilityNotice(
        'stall',
        stabilityDecision,
        options.noteId,
        'LocalScribe stopped this draft because the output stream looked corrupted under load. Auto will choose a safer mode next time on this device.'
      );
      throw new Error(
        'Generation stopped because output appeared corrupted under load. LocalScribe will use a safer mode next time on this device.'
      );
    }

    const processingTime = Date.now() - startTime;

    // Parse model output (raw text / markdown)

    // Phase: validating - show this phase while processing the result
    if (options.noteId && !options.suppressPhaseTransitions) {
      notesStore.updateJobPhase(options.noteId, 'validating');
      // Small delay to let user see the validation phase
      await new Promise(resolve => setTimeout(resolve, 200));
    }

    const sectionEnvelope = rawModelTextToSectionEnvelope(
      rawOutput,
      processingTime,
      modelSettingsStore.currentModel?.name
    );
    void modelSettingsStore.recordStableRun();
    sectionEnvelope.provenance = envelope.provenance;

    if (sectionEnvelope.content) {
      sectionEnvelope.content = normalizeGeneratedContentForDisplay(
        sectionEnvelope.content,
        template,
        options
      );
    }
    logger.debug('SectionOrchestrator', 'Generation response parsed', {
      runId: options.runId || null,
      noteId: options.noteId || null,
      processingTime,
      contentLength: sectionEnvelope.content?.length || 0,
      tokensUsed: sectionEnvelope.tokens_used,
    });

    return sectionEnvelope;

  } catch (error) {
    if (error instanceof GenerationStoppedError || error instanceof MemoryHeadroomCancelledError) throw error;
    logger.error('SectionOrchestrator', 'Model call failed', { error });
    const errorMessage = error instanceof Error ? error.message : String(error);

    // Set error state on the note if we have a noteId
    if (options.noteId) {
      notesStore.setError(options.noteId, `Content generation failed: ${errorMessage}`);
    }

    throw new Error(`Content generation failed: ${errorMessage}`);
  }
}

const stoppedRunIds = new Set<string>();

/** The user pressed Stop. */
export class GenerationStoppedError extends Error {
  constructor() {
    super('Generation stopped');
    this.name = 'GenerationStoppedError';
  }
}

/** Cancel an in-flight generation for a note section */
export async function cancelGeneration(noteId: string, sectionKey: string, runId?: string | null): Promise<void> {
  const key = `${noteId}:${sectionKey}:generate`;
  if (runId) stoppedRunIds.add(runId);
  uiRuntimeStore.cancelTask(key);
  if (ORCHESTRATOR_VERBOSE_LOGS) {
    console.log('[SectionOrchestrator] cancelGeneration invoked', { noteId, sectionKey, runId: runId || null });
  }
  await stopActiveLlmRun(runId || null);
}

export async function clearLlmSlot(slotId: number): Promise<void> {
  await invoke('clear_llm_slot', { slotId });
}

async function stopActiveLlmRun(runId?: string | null, slotId?: number | null): Promise<void> {
  const effectiveSlotId = typeof slotId === 'number' ? slotId : DEFAULT_LLM_SLOT_ID;
  try {
    await invoke('clear_llm_slot', { slotId: effectiveSlotId });
    return;
  } catch (slotErr) {
    console.warn('[SectionOrchestrator] clear_llm_slot failed, falling back to hard cancel:', slotErr);
  }

  try {
    await invoke('cancel_llm_run', { runId: runId || null });
    modelSettingsStore.markBackendStoppedByCancel();
    void modelSettingsStore.reloadCurrentModel({
      source: 'cancel-auto-recover',
      allowDuringActiveGeneration: true,
    }).catch((error) => {
      console.warn('[SectionOrchestrator] Automatic reload after hard cancel failed:', error);
    });
  } catch (err) {
    // Stop should be non-destructive when possible; if hard cancel also fails, just log it.
    console.warn('[SectionOrchestrator] cancel_llm_run failed (non-fatal):', err);
  }
}

/**
 * Generates mock response for testing (to be replaced with actual API integration)
 * NOTE: This function is deprecated and kept only for backwards compatibility
 */
function generateMockResponse(envelope: PromptEnvelope, isDryrun: boolean): SectionEnvelope {
  // Extract key information from the envelope
  const templateKey = envelope.metadata.templateKey;
  const sectionKey = envelope.metadata.sectionKey;
  const hasAuthorNotes = !!envelope.blocks?.authorNotes;
  const hasMeasures = !!envelope.blocks?.measures;

  let content = '';

  if (isDryrun) {
    // Dryrun response - just indicate what would be generated
    content = `[DRY RUN] This would generate content for ${templateKey} - ${sectionKey} section.\n\n`;
    content += `Available context:\n`;
    content += `• Author Notes: ${hasAuthorNotes ? 'Yes' : 'No'}\n`;
    content += `• Measures: ${hasMeasures ? 'Yes' : 'No'}\n`;
    content += `• Style Card: ${envelope.constraints?.style ? 'Yes' : 'No'}\n\n`;
    content += `Generation would use ${Object.keys(envelope.blocks).length} content blocks.`;
  } else {
    // Real generation response
    if (templateKey === 'SOAP Note') {
      switch (sectionKey) {
        case 'subjective':
          content = `Subjective:\nPatient reports symptoms consistent with the provided clinical context. Pain characteristics and associated symptoms noted as documented.`;
          break;
        case 'objective':
          content = `Objective:\nClinician-observed presentation and Mental Status Examination (MSE) findings consistent with the documented session.`;
          break;
        case 'assessment':
          content = `Assessment:\nClinical assessment indicates [condition] based on presented symptoms and objective findings.`;
          break;
        case 'plan':
          content = `Plan:\nTreatment recommendations include [interventions]. Follow-up scheduled as indicated.`;
          break;
        default:
          content = `Generated content for ${sectionKey} section based on provided context.`;
      }
    } else if (templateKey === 'DAP Note') {
      // Similar pattern for DAP notes
      content = `Generated ${sectionKey} content for DAP format based on available clinical information.`;
    } else {
      // Generic response for other templates
      content = `Clinical documentation generated for ${sectionKey} section using provided context and clinical guidelines.`;
    }

    // Add style guidance if present
    if (envelope.constraints?.style) {
      content += `\n\n[Content styled according to ${envelope.constraints.style.name} guidelines]`;
    }
  }

  return {
    content,
    tokens_used: Math.floor(content.length / 4),
    model_used: isDryrun ? 'dryrun-simulator' : 'local-model-v1',
    processing_time_ms: isDryrun ? 150 : 1200,
    schema_id: envelope.constraints?.schemaId,
    provenance: envelope.provenance
  };
}

/**
 * Regenerates content for a section (respects append mode)
 */
export async function regenerateSection(
  ctx: DraftContext,
  existingContent: string,
  options: GenerationOptions = {}
): Promise<GenerationResult> {
  // Add existing content to context for regeneration
  const regenerationContext: DraftContext = {
    ...ctx,
    authorNotes: ctx.authorNotes
      ? `${ctx.authorNotes}\n\nEXISTING CONTENT TO IMPROVE:\n${existingContent}`
      : `EXISTING CONTENT TO IMPROVE:\n${existingContent}`
  };

  // Add regeneration instruction based on mode
  const mode = options.mode || 'append';
  if (mode === 'append') {
    regenerationContext.authorNotes = `${regenerationContext.authorNotes}\n\nINSTRUCTION: Append new content that complements the existing material.`;
  } else if (mode === 'overwrite') {
    regenerationContext.authorNotes = `${regenerationContext.authorNotes}\n\nINSTRUCTION: Rewrite and improve the entire content while preserving all factual information.`;
  }

  return generateSection(regenerationContext, options);
}

/**
 * Validates context before generation
 * NOTE: This function is deprecated and kept only for backwards compatibility
 */
export function validateContext(ctx: DraftContext): { valid: boolean; warnings: string[] } {
  const warnings: string[] = [];

  const attachmentContext = ctx.attachmentContext;

  const hasAttachments = !!(
    (attachmentContext?.content && attachmentContext.content.trim().length > 0) ||
    (attachmentContext?.attachmentIds && attachmentContext.attachmentIds.length > 0)
  );

  if (!ctx.authorNotes?.trim() && !hasAttachments) {
    warnings.push('No user-provided content found. Generation may produce generic results.');
  }

  if (!ctx.measures && !hasAttachments) {
    warnings.push('No structured data (measures or attachments) available.');
  }

  if (ctx.measures && !ctx.rubricExcerpt) {
    warnings.push('Measures present but no rubric. Generic bands will be applied.');
  }

  return {
    valid: warnings.length === 0,
    warnings
  };
}
