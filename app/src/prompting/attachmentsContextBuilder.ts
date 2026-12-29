import { buildAllPagesFingerprints, filterTableDuplicatesFromText } from '../lib/text/deduplicateTableText';
import { MAX_PROMPT_TABLE_ROWS, measuresStore, tablePage } from '../stores/measuresStore';
import { getInferenceHardContextLimit, getProcessingMode, getRetrievalSwitchThreshold } from './contextPolicy';
const ATTACHMENTS_DEBUG = false;

export interface AttachmentContextSource {
  id: string;
  name: string;
  type?: string;
  mime?: string;
  scope?: string;
  useWith?: 'All Templates' | string[];
  useWithSectionKey?: string;
  sectionName?: string;
  text?: { byPage?: Record<number, string>; charCount?: number };
  // byPage/charCount may appear flat on some attachment shapes
  byPage?: Record<number, string>;
  charCount?: number;
  tables?: any;
  measures?: { rows?: any[] };
  rows?: any[];  // Some shapes have rows directly (e.g. from MeasuresStore)
  excludedPages?: number[];
  includeInContext?: boolean;
}

// Threshold: if under 50% of retrieval switch threshold, always send full.
export const FULL_TEXT_THRESHOLD_RATIO = 0.5;

export interface AttachmentContextResult {
  /** The text content to include in the prompt */
  content: string;
  /** Strategy used: 'full' = verbatim, 'rag' = retrieved chunks, 'truncated' = cut off */
  strategy: 'full' | 'rag' | 'truncated';
  /** Estimated tokens in the content */
  tokensUsed: number;
  /** Retrieval switch threshold used for this run (not upload/storage limit) */
  tokenCap: number;
  /** Processing mode */
  mode: 'CPU' | 'GPU';
  /** IDs of attachments included */
  attachmentIds: string[];
  /** User-friendly summary for UI */
  summary: string;
  /** Estimated tokens across the full selected attachment set before truncation */
  totalEstimatedTokens: number;
  /** Per-attachment token estimates used for note/session RAG decisions */
  perAttachmentTokenEstimates: Array<{ id: string; name: string; tokens: number }>;
  /** Attachments fully included in the prompt context */
  fullyIncludedAttachmentNames?: string[];
  /** Attachments only partially included before the context budget was reached */
  partiallyIncludedAttachmentNames?: string[];
  /** Attachments left out once the context budget was exhausted */
  excludedAttachmentNames?: string[];
}

/**
 * Estimate tokens from text (rough: ~4 chars per token)
 */
function estimateTokens(text: string): number {
  // OCR-heavy and line-broken medical text tokenizes much worse than plain prose.
  // Use a conservative estimate so we do not overflow the model context window.
  return Math.ceil((text || '').length / 2);
}

function isHtmlAttachment(att: AttachmentContextSource): boolean {
  const type = String(att.type || '').toLowerCase();
  const mime = String(att.mime || '').toLowerCase();
  const name = String(att.name || '').toLowerCase();
  return (
    type === 'html' ||
    mime.includes('text/html') ||
    name.endsWith('.html') ||
    name.endsWith('.htm')
  );
}

function normalizeHtmlLikeTextForTokenEstimate(text: string): string {
  return String(text || '')
    // Strip any raw HTML tags that may remain.
    .replace(/<[^>]+>/g, ' ')
    // Collapse markdown links to label text only: [label](url) -> label
    .replace(/\[([^\]]+)\]\((?:https?:\/\/|mailto:)[^)]+\)/gi, '$1')
    // Drop bare URLs which are high-char/low-semantic for token estimate.
    .replace(/https?:\/\/\S+/gi, ' ')
    // Remove markdown punctuation markers while keeping words.
    .replace(/^[\t ]{0,3}#{1,6}[\t ]+/gm, '')
    .replace(/^[\t ]*[-*+][\t ]+/gm, '')
    .replace(/`{1,3}/g, '')
    .replace(/\*\*|__|\*|_/g, '')
    // Normalize whitespace to avoid line-break-heavy overestimates.
    .replace(/\s+/g, ' ')
    .trim();
}

function estimateAttachmentTokens(att: AttachmentContextSource, content: string): number {
  if (isHtmlAttachment(att)) {
    return estimateTokens(normalizeHtmlLikeTextForTokenEstimate(content));
  }
  return estimateTokens(content);
}

/** The attachments a draft may use: checked by the clinician, and scoped to this template and section. */
export function selectAttachmentsForContext<T extends AttachmentContextSource>(
  attachments: T[],
  opts: Pick<BuildAttachmentContextOptions, 'templateKey' | 'sectionKey'> = {}
): T[] {
  return (attachments || []).filter(att => {
    // Skip attachments explicitly excluded by user (unchecked checkbox)
    if (att.includeInContext === false) return false;

    // Template scoping: if attachment is scoped to specific templates, check match
    if (opts.templateKey) {
      const useWith = att.useWith;
      if (useWith && useWith !== 'All Templates' && Array.isArray(useWith) && !useWith.includes(opts.templateKey)) {
        return false;
      }
    }
    // Section scoping: if attachment is scoped to a specific section, check match
    if (opts.sectionKey) {
      const sk = opts.sectionKey;
      const scopedOk = att.scope !== 'section' || att.useWithSectionKey === sk || att.sectionName === sk;
      if (!scopedOk) return false;
    }
    // If it's attached and checked, it's included — period
    return true;
  });
}

/**
 * The text of each page the app would put in the prompt: clinician corrections applied, excluded pages
 * removed, lines that duplicate extracted tables filtered out. Smart Retrieval indexes exactly this.
 */
export function buildEffectiveAttachmentPages(att: AttachmentContextSource): Record<number, string> {
  const pagesOut: Record<number, string> = {};
  const excluded = new Set(att.excludedPages || []);

  // Build fingerprints from all extracted table/measures data for this attachment.
  // This lets us strip lines from page text that duplicate structured data,
  // since measuresMarkdown already provides tables to the SLM separately.
  // Only tables (and rows) that really are sent count: otherwise the line would reach the model from neither place.
  const measuresRows = (att.measures?.rows || att.rows || [])
    .filter(table => !excluded.has(tablePage(table)) && measuresStore.shouldIncludeTableForPrompt(table))
    .map(table => ({
      ...table,
      ...(Array.isArray(table.data) ? { data: table.data.slice(0, MAX_PROMPT_TABLE_ROWS) } : {}),
      ...(Array.isArray(table.rows) ? { rows: table.rows.slice(0, MAX_PROMPT_TABLE_ROWS) } : {}),
    }));
  const fingerprints = buildAllPagesFingerprints(measuresRows, []);

  const byPage = att.text?.byPage || att.byPage || {};
  const pages = Object.keys(byPage)
    .map(k => Number(k))
    .filter(n => !Number.isNaN(n) && !excluded.has(n))
    .sort((a, b) => a - b);

  for (const page of pages) {
    const rawText = (byPage[page] || '').trim();
    if (!rawText) continue;
    const cleanText = filterTableDuplicatesFromText(rawText, fingerprints).trim();
    if (cleanText) pagesOut[page] = cleanText;
  }
  return pagesOut;
}

/**
 * Build full attachment text content (all pages, all tables) for an attachment.
 * Respects excludedPages.
 */
function buildFullAttachmentContent(att: AttachmentContextSource): string {
  if (ATTACHMENTS_DEBUG) {
    console.log('[DEBUG] buildFullAttachmentContent called for:', att.name);
    console.log('[DEBUG] Attachment data:', {
      name: att.name,
      type: att.type,
      textCharCount: att.text?.charCount,
      byPageKeys: Object.keys(att.text?.byPage || att.byPage || {}),
      measuresRows: att.measures?.rows?.length || att.rows?.length || 0
    });
  }
  
  const parts: string[] = [];

  // All text pages (respecting exclusions), same source Smart Retrieval indexes.
  const effective = buildEffectiveAttachmentPages(att);
  for (const page of Object.keys(effective).map(Number).sort((a, b) => a - b)) {
    parts.push(`[Page ${page}]\n${effective[page]}`);
  }

  // Do not include extracted tables/measures here.
  // Canonical rule: structured tables come from the Data tab (measuresStore) and are injected once via measuresMarkdown.

  const finalContent = parts.join('\n\n');
  
  if (ATTACHMENTS_DEBUG) {
    console.log('[DEBUG] buildFullAttachmentContent result:');
    console.log('  Final content length:', finalContent.length);
    console.log('  Final content preview:', finalContent.substring(0, 300) + (finalContent.length > 300 ? '...' : ''));
  }
  
  return finalContent;
}

export interface BuildAttachmentContextOptions {
  templateKey?: string;
  sectionKey?: string;
  gpuEnabled?: boolean;
  /** True only when Smart Retrieval actually supplied the attachment text for this draft. */
  retrievalUsed?: boolean;
}

/**
 * Build attachment context for the prompt with CPU/GPU-aware retrieval thresholds.
 * 
 * Policy:
 * - If total attachment content is ≤50% of threshold: send full content
 * - If total is ≤100% of threshold: send full content (with warning)
 * - If total exceeds threshold: prefer RAG retrieval, keep truncated fallback text
 * 
 * Returns content string + metadata for UI display.
 */
export function buildAttachmentContext(
  attachments: AttachmentContextSource[],
  opts: BuildAttachmentContextOptions = {}
): AttachmentContextResult {
  if (ATTACHMENTS_DEBUG) {
    console.log('[DEBUG] buildAttachmentContext called with:');
    console.log('  Total attachments:', attachments.length);
    console.log('  Attachment details:', attachments.map(a => ({
      name: a.name,
      type: a.type,
      includeInContext: a.includeInContext,
      useWith: a.useWith,
      scope: a.scope,
      textCharCount: a.text?.charCount,
      hasByPage: !!a.text?.byPage
    })));
    console.log('  Options:', opts);
  }
  
  const gpuEnabled = opts.gpuEnabled ?? false;
  const mode: 'CPU' | 'GPU' = getProcessingMode(gpuEnabled);
  const retrievalSwitchThreshold = getRetrievalSwitchThreshold(mode);
  const hardContextLimit = getInferenceHardContextLimit(mode);
  // Reserve substantial room for system/template/user prompt scaffolding and generation output,
  // but let attachment context scale meaningfully with the actual runtime window.
  const tokenCap = Math.min(retrievalSwitchThreshold, Math.floor(hardContextLimit * 0.35));
  const fullThreshold = tokenCap * FULL_TEXT_THRESHOLD_RATIO;

  // Filter applicable attachments
  const applicable = selectAttachmentsForContext(attachments, opts);

  if (applicable.length === 0) {
    return {
      content: '',
      strategy: 'full',
      tokensUsed: 0,
      tokenCap,
      mode,
      attachmentIds: [],
      summary: 'No attachments selected',
      totalEstimatedTokens: 0,
      perAttachmentTokenEstimates: []
    };
  }

  // Build full content for each attachment, but skip attachments that produced no usable text.
  const attachmentContents: { id: string; name: string; content: string; tokens: number }[] = [];
  for (const att of applicable) {
    const content = buildFullAttachmentContent(att);
    if (!String(content || '').trim()) {
      continue;
    }
    const tokens = estimateAttachmentTokens(att, content);
    attachmentContents.push({ id: att.id, name: att.name, content, tokens });
  }

  if (attachmentContents.length === 0) {
    return {
      content: '',
      strategy: 'full',
      tokensUsed: 0,
      tokenCap,
      mode,
      attachmentIds: [],
      summary: 'Selected attachments have no extractable text',
      totalEstimatedTokens: 0,
      perAttachmentTokenEstimates: []
    };
  }

  const totalTokens = attachmentContents.reduce((sum, a) => sum + a.tokens, 0);
  const attachmentIds = attachmentContents.map(a => a.id);

  // Case A: Under 50% of threshold - send full, no warning
  if (totalTokens <= fullThreshold) {
    const combinedContent = attachmentContents
      .map(a => `## ${a.name}\n${a.content}`)
      .join('\n\n---\n\n');

    return {
      content: combinedContent,
      strategy: 'full',
      tokensUsed: totalTokens,
      tokenCap,
      mode,
      attachmentIds,
      summary: `Including all ${attachmentContents.length} attachment${attachmentContents.length > 1 ? 's' : ''} (~${Math.round(totalTokens / 1000)}k estimated tokens)`,
      totalEstimatedTokens: totalTokens,
      perAttachmentTokenEstimates: attachmentContents.map(({ id, name, tokens }) => ({ id, name, tokens }))
    };
  }

  // Case B: Between 50% and 100% of threshold - send full with warning
  if (totalTokens <= tokenCap) {
    const combinedContent = attachmentContents
      .map(a => `## ${a.name}\n${a.content}`)
      .join('\n\n---\n\n');

    return {
      content: combinedContent,
      strategy: 'full',
      tokensUsed: totalTokens,
      tokenCap,
      mode,
      attachmentIds,
      summary: `Including all ${attachmentContents.length} attachment${attachmentContents.length > 1 ? 's' : ''} (~${Math.round(totalTokens / 1000)}k estimated tokens) — large input may slow generation`,
      totalEstimatedTokens: totalTokens,
      perAttachmentTokenEstimates: attachmentContents.map(({ id, name, tokens }) => ({ id, name, tokens }))
    };
  }

  // Case C: Over threshold - prefer RAG retrieval and keep a truncated fallback.
  // We still build fallback content so generation can continue if RAG retrieval fails.
  let usedTokens = 0;
  const includedContents: string[] = [];
  const includedIds: string[] = [];
  const fullyIncludedAttachmentNames: string[] = [];
  const partiallyIncludedAttachmentNames: string[] = [];

  for (const att of attachmentContents) {
    if (usedTokens + att.tokens <= tokenCap) {
      includedContents.push(`## ${att.name}\n${att.content}`);
      includedIds.push(att.id);
      fullyIncludedAttachmentNames.push(att.name);
      usedTokens += att.tokens;
    } else if (usedTokens < tokenCap) {
      // Partial inclusion of this attachment
      const remainingChars = (tokenCap - usedTokens) * 4;
      const truncatedContent = att.content.slice(0, remainingChars) + '\n\n[Content shortened to fit context budget...]';
      includedContents.push(`## ${att.name}\n${truncatedContent}`);
      includedIds.push(att.id);
      partiallyIncludedAttachmentNames.push(att.name);
      usedTokens = tokenCap;
    }
  }

  const combinedContent = includedContents.join('\n\n---\n\n');
  const excludedAttachmentNames = attachmentContents
    .filter(att => !includedIds.includes(att.id))
    .map(att => att.name);
  const fitEstimate = `~${Math.max(1, Math.round(usedTokens / 1000))}k of ~${Math.max(1, Math.round(totalTokens / 1000))}k estimated attachment tokens`;
  const labelNames = (names: string[]) => {
    if (names.length === 0) return '';
    if (names.length === 1) return names[0];
    if (names.length === 2) return `${names[0]} and ${names[1]}`;
    return `${names[0]}, ${names[1]}, and ${names.length - 2} more`;
  };
  const detailParts: string[] = [];
  if (partiallyIncludedAttachmentNames.length > 0) {
    detailParts.push(`shortened ${labelNames(partiallyIncludedAttachmentNames)}`);
  }
  if (excludedAttachmentNames.length > 0) {
    detailParts.push(`left out ${labelNames(excludedAttachmentNames)}`);
  }
  const detailText = detailParts.length > 0 ? ` It ${detailParts.join(' and ')}.` : '';
  const keptText = opts.retrievalUsed
    ? 'kept the most relevant attachment content'
    : 'used the beginning of each attachment';
  const summary = `LocalScribe fit ${fitEstimate} into this draft and ${keptText}.${detailText}`;


  return {
    content: combinedContent,
    strategy: 'rag',
    tokensUsed: usedTokens,
    tokenCap,
    mode,
    // For RAG mode, preserve all relevant IDs so retrieval can span all attachments.
    attachmentIds,
    summary,
    totalEstimatedTokens: totalTokens,
    perAttachmentTokenEstimates: attachmentContents.map(({ id, name, tokens }) => ({ id, name, tokens })),
    fullyIncludedAttachmentNames,
    partiallyIncludedAttachmentNames,
    excludedAttachmentNames
  };
}
