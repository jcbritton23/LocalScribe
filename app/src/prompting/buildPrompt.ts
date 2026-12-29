/**
 * PromptEnvelope builder v2 for LocalScribe.
 * Centralizes adaptive budgeting, provenance, and context planning.
 */

import { SYSTEM_TRUTH_FIRST } from './system';
import { getSectionSpec } from './registry';
import { BLOCK_BUDGETS, getBlockPriority, makeBudgets } from './budgets';
import { approxTokens } from './tokenizer';
import type { MeasuresResult } from '../types/measures';
import { settingsStore } from '../stores/settingsStore';
import { makeBlockKey, getCachedBlock, putCachedBlock } from './cache';
import { templateStore } from '../stores/templateStore';
import type { AttachmentContextResult } from './attachmentsContextBuilder';

export interface StyleCardCompact {
  name: string;
  dimensions: Record<string, string>; // Changed from sliders: Record<string, number>
  enabled?: Record<string, boolean>;
  customText?: string;
  description?: string;
}

export interface DraftContext {
  templateKey: string;
  sectionKey: string;
  includeSection?: boolean;
  instructionOverride?: string;
  authorNotes?: string;
  measures?: MeasuresResult | null;
  measuresMarkdown?: string;
  measuresIds?: string[];
  attachmentContext?: AttachmentContextResult;
  rubricExcerpt?: string | null;
  rubricExcerptId?: string;
  styleCard?: StyleCardCompact;
  phrasebook?: string[];
  phrasebookHints?: string[];
  styleExampleSnippets?: string[];
  disablePhrasebook?: boolean;
}

export interface ProvenanceEntry {
  block: string;
  ids?: string[];
}

export interface PromptEnvelope {
  system: string;
  blocks: Record<string, string>;
  instruction: string;
  constraints?: { schemaId?: string; style?: any };
  metadata: {
    templateKey: string;
    sectionKey: string;
    blockTokens: Record<string, number>;
    totalTokens: number;
    hardTotal: number;
    context_plan: any;
    continuations?: any[];
  };
  provenance?: ProvenanceEntry[];
}

export function buildPrompt(ctx: DraftContext, _modelInfo?: any): PromptEnvelope {
  // Section spec and normalized inputs
  const sectionSpec = getSectionSpec(ctx.templateKey, ctx.sectionKey);
  const normalized = normalizeInputs(ctx);

  // Effective window and adaptive budgets
  const effectiveWindow = settingsStore.getEffectiveWindow();
  const baseInstruction = normalized.instructionOverride?.trim() || sectionSpec.instruction;
  const overhead = approxTokens(SYSTEM_TRUTH_FIRST) + approxTokens(baseInstruction) + 128;
  const BUDGETS = makeBudgets(effectiveWindow, overhead);

  // Build blocks and compute planned tokens
  const { blocks } = buildBlocks(normalized, sectionSpec, BUDGETS);
  // Note: sectionInstruction is already handled separately in the instruction field
  // RS-8: add templateStructure and prepare ordered blocks
  const t = templateStore.getTemplateByKey(ctx.templateKey);
  const isDeidentifyTemplate = ctx.templateKey?.startsWith('De-identify Document');
  if (t?.sections?.length && !isDeidentifyTemplate) {
    const lines = t.sections
      .map(s => `- ${s.title || (s as any).name || s.key}`)
      .join('\n');
    (blocks as any).templateStructure = `Sections for ${t.name}:\n${lines}`;
  }
  const __precedence = ['styleCard','templateStructure','measures','rubricExcerpt','authorNotes','styleExamples'];
  const __orderedBlocks: Record<string,string> = {} as any;
  for (const key of __precedence) if ((blocks as any)[key]) (__orderedBlocks as any)[key] = (blocks as any)[key];
  for (const [k,v] of Object.entries(blocks)) if (!(k in __orderedBlocks)) (__orderedBlocks as any)[k] = v as string;
  if (normalized.styleExampleSnippets?.length) {
    (blocks as any).styleExamples = normalized.styleExampleSnippets.map(s => `• ${s}`).join('\n');
  }
  const plannedTokens = Object.values(__orderedBlocks).reduce((sum, t) => sum + approxTokens(t), 0);

  // Enforce hard-total budget
  enforceHardTotal(__orderedBlocks, BUDGETS);

  // Constraints
  const constraints: PromptEnvelope['constraints'] = {};
  if (normalized.styleCard) constraints.style = normalized.styleCard;
  // Expose section instruction as an explicit constraint for downstream consumers
  (constraints as any).instruction = baseInstruction;

  // Tokens and context plan
  const blockTokens: Record<string, number> = {};
  for (const [k, v] of Object.entries(__orderedBlocks)) blockTokens[k] = approxTokens(v);
  const totalTokens = Object.values(blockTokens).reduce((a, b) => a + b, 0);
  const context_plan = { effectiveWindow, overhead, budgets: BUDGETS, used: blockTokens };
  const continuations = plannedTokens > BUDGETS.hardTotal ? [
    { pass: 1, action: 'map', notes: 'Outline key points per block within budget.' },
    { pass: 2, action: 'reduce', notes: 'Expand salient items; omit tails.' }
  ] : undefined;

  // Provenance
  const provenance = buildProvenance(normalized);

  return {
    system: SYSTEM_TRUTH_FIRST,
    blocks: __orderedBlocks,
    instruction: buildTaskDirective(ctx, sectionSpec),
    constraints,
    metadata: {
      templateKey: ctx.templateKey,
      sectionKey: ctx.sectionKey,
      blockTokens,
      totalTokens,
      hardTotal: BUDGETS.hardTotal,
      context_plan,
      continuations,
    },
    provenance
  };
}

function buildBlocks(
  ctx: DraftContext,
  _sectionSpec: any,
  BUDGETS: typeof BLOCK_BUDGETS
): { blocks: Record<string, string> } {
  const blocks: Record<string, string> = {};
  let leftover = 0;

  // Author Notes
  if (ctx.authorNotes) {
    const cap = BUDGETS.authorNotes + leftover;
    blocks.authorNotes = truncateByTokens(ctx.authorNotes, cap);
    leftover = Math.max(0, cap - approxTokens(blocks.authorNotes));
  }

  // Measures - use markdown format if available, otherwise use table format
  if (ctx.measuresMarkdown || ctx.measures?.rows?.length) {
    const text = ctx.measuresMarkdown || formatMeasuresTable(ctx.measures!);
    const cap = BUDGETS.measures + leftover;
    blocks.measures = truncateByTokens(text, cap);
    leftover = Math.max(0, cap - approxTokens(blocks.measures));
  }

  // Rubric
  if (ctx.rubricExcerpt) {
    const text = `> ${ctx.rubricExcerpt}`;
    const cap = BUDGETS.rubric + leftover;
    blocks.rubricExcerpt = truncateByTokens(text, cap);
    leftover = Math.max(0, cap - approxTokens(blocks.rubricExcerpt));
  }

  return { blocks };
}

function buildProvenance(ctx: DraftContext): ProvenanceEntry[] {
  const provenance: ProvenanceEntry[] = [];
  if (ctx.authorNotes) provenance.push({ block: 'authorNotes' });
  if (ctx.measuresMarkdown || ctx.measures?.rows?.length) provenance.push({ block: 'measures', ids: ctx.measuresIds || [] });
  if (ctx.rubricExcerpt) provenance.push({ block: 'rubricExcerpt', ids: ctx.rubricExcerptId ? [ctx.rubricExcerptId] : [] });
  return provenance;
}

function normalizeInputs(ctx: DraftContext): DraftContext {
  const normalizeNotes = (input?: string) => {
    if (!input) return input;
    return input
      .replace(/\r\n/g, '\n')
      .replace(/[ \t]+\n/g, '\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
  };
  return {
    ...ctx,
    authorNotes: normalizeNotes(ctx.authorNotes),
    rubricExcerpt: ctx.rubricExcerpt?.trim().replace(/\s+/g, ' '),
    styleExampleSnippets: ctx.styleExampleSnippets?.map(s => s.trim()).filter(Boolean)
  };
}

function formatMeasuresTable(measures: MeasuresResult): string {
  if (!measures.rows?.length) return '';
  const headers = ['Instrument', 'Score Type', 'Value', 'Band'];
  const rows = measures.rows.map((row: any) => [
    row?.instrument || '',
    row?.scoreType || '',
    row?.value !== undefined ? String(row.value) : '',
    row?.genericBand || 'N/A'
  ]);
  const table = [
    '| ' + headers.join(' | ') + ' |',
    '| ' + headers.map(() => '---').join(' | ') + ' |',
    ...rows.map(r => '| ' + r.join(' | ') + ' |')
  ].join('\n');
  return `### Assessment Measures\n\n${table}`;
}

function truncateByTokens(text: string, targetTokens: number): string {
  if (!text) return '';
  if (targetTokens <= 0) return '';
  const current = approxTokens(text);
  if (current <= targetTokens) return text;
  const ratio = targetTokens / current;
  const targetChars = Math.max(20, Math.floor(text.length * ratio));
  let truncated = text.slice(0, targetChars);
  const lastSentence = truncated.lastIndexOf('.');
  const lastWord = truncated.lastIndexOf(' ');
  if (lastSentence > targetChars * 0.8) truncated = text.substring(0, lastSentence + 1);
  else if (lastWord > targetChars * 0.8) truncated = text.substring(0, lastWord);
  return truncated + '...';
}

function enforceHardTotal(blocks: Record<string, string>, BUDGETS: typeof BLOCK_BUDGETS) {
  let total = Object.values(blocks).reduce((s, b) => s + approxTokens(b), 0);
  if (total <= BUDGETS.hardTotal) return;
  const entries = Object.entries(blocks)
    .map(([key, content]) => ({ key, content, tokens: approxTokens(content), priority: getBlockPriority(key as any) || 0 }))
    .sort((a, b) => a.priority - b.priority);
  for (const e of entries) {
    if (total <= BUDGETS.hardTotal) break;
    const excess = total - BUDGETS.hardTotal;
    const newText = truncateByTokens(e.content, Math.max(0, e.tokens - excess));
    blocks[e.key] = newText;
    total = Object.values(blocks).reduce((s, b) => s + approxTokens(b), 0);
  }
}

function buildTaskDirective(ctx: DraftContext, sectionSpec: any): string {
  if (ctx.templateKey?.startsWith('De-identify Document')) {
    return 'De-identify the provided content, keeping the Markdown headings and structure intact. Change only what is necessary to remove identifiers and leave the organization as-is.';
  }
  // Simple, clean instruction - no labels or section descriptions for now
  return `Generate a clinical note using the provided user content.`;
}
