/**
 * Shared Prompt Builder for RAG Integration
 * 
 * V3.1 Prompt Structure:
 * - Conditional sections (only include Measures/Attachments if present)
 * - Anti-hallucination constraints (infer bundle, abstention pattern)
 * - Latent CoT and self-review instructions
 * - Model-specific constraints (Qwen vs Phi-4)
 * 
 * Used by BOTH Prompt Lab and Editor to ensure exact mirroring.
 */

// Keep prompt-context logging disabled in normal builds. These blocks can contain PHI.
const DEBUG_DRAFT_CONTEXT = false;
const DEBUG_FULL_CONTEXT_BLOCKS = false;

import { SYSTEM_TRUTH_FIRST } from './system';
import { buildV2StyleBlock, getStyleDescriptor, styleDimensions } from './styleCompiler';

// =============================================================================
// V3.1 ANTI-HALLUCINATION CONSTRAINTS
// =============================================================================

// Infer bundle - simplified (system prompt already has "do not infer or invent")
const INFER_BUNDLE: string[] = [
  // Removed - redundant with system prompt
];

// Abstention pattern (always included)
const ABSTENTION_PATTERN = [
  "For each section: if it is not supported by the provided material, output only this exact phrase: \"Not documented in provided information.\"",
  "If a section contains some supported content, write only that content and omit unsupported topics without adding 'not documented' filler lines.",
  "A requested section heading does not mean the underlying facts exist. Template structure is a formatting requirement, not evidence.",
  "Do not create content just to satisfy a section heading. If the material does not support that section, output exactly: \"Not documented in provided information.\"",
];

// Base constraints - non-hallucination related (always included)
const BASE_CONSTRAINTS = [
  "Rephrasing and summarizing the provided information is acceptable, but do not add new facts.",
  "Paraphrase ordinary clinical content in concise new wording. Exception: when the template or instructions explicitly request a direct quotation, copy only exact words present in the provided material, preserve them verbatim inside quotation marks, and never create or alter a quote. In a conversation without speaker labels, quote only statements clearly attributable to the client/patient from context; exclude questions, clinician observations or instructions, and clinician-authored joint plans using 'we'. When attribution is uncertain, omit the quote. If a section is unsupported, output exactly: \"Not documented in provided information.\"",
  "Output plain text or markdown only. Do not wrap output in code fences.",
  "Interpretation and synthesis must be grounded only in the provided material; do not extend beyond it.",
  "Cross-source integration and synthesis are required. Connecting findings that are explicitly present in the provided material is not inference and should be performed in integrative sections (e.g., Summary, Findings, Assessment).",
  "Test descriptions and definitions are informational context only and must not cause additional scores, subtests, indices, measures, or extra table columns to appear.",
  "When the template requests a section such as scores, diagnoses, recommendations, methods, or history, do not infer that the corresponding evidence exists unless it is actually present in the material.",
];

// Score constraints - only included when measures/scores are present
const SCORE_CONSTRAINTS = [
  "Do not compute, estimate, infer, or convert any score fields. Report only values explicitly provided in the input.",
  "In score tables, keep the row structure; if a value is not provided, leave that value cell blank (or Not provided) and do not infer or fabricate a numeric value.",
  "Never convert between Standard Scores, T-scores, Scaled Scores, z-scores, raw scores, or percentiles.",
  "Do not transform numeric scores into band ranges in score tables. Tables must show numeric values exactly as provided. Band thresholds are for narrative descriptors only.",
  "When you output a Descriptor in any table, it must be exactly one label from the SCORE INTERPRETATION GUIDE (e.g., Average, Low Average, Borderline). Do not include narrative text in Descriptor cells.",
  "When using descriptors, apply the SCORE INTERPRETATION GUIDE thresholds strictly for the provided score type.",
  "When multiple score tables are present, prefer classifying each table independently; avoid carrying descriptor labels from one table to another unless the score type context is clearly the same.",
  "Reference examples: Standard 79 -> Borderline. T=38 -> Low.",
  "Do not add subtests, indices, or measures not explicitly present in the provided score data.",
  "Copy numbers, dates, and scores exactly as written.",
  "If a test is mentioned without scores, omit the score details rather than guessing.",
  "When only scores are provided, you may still interpret them, but limit interpretation strictly to the scores present; never fill in absent subtests/indices.",
];
const SCORE_GUIDE_DEPENDENT_CONSTRAINT =
  "When using descriptors, apply the SCORE INTERPRETATION GUIDE thresholds strictly for the provided score type.";
const SCORE_GUIDE_DEPENDENT_CONSTRAINTS = new Set([
  SCORE_GUIDE_DEPENDENT_CONSTRAINT,
  "When you output a Descriptor in any table, it must be exactly one label from the SCORE INTERPRETATION GUIDE (e.g., Average, Low Average, Borderline). Do not include narrative text in Descriptor cells.",
  "When multiple score tables are present, prefer classifying each table independently; avoid carrying descriptor labels from one table to another unless the score type context is clearly the same.",
  "Reference examples: Standard 79 -> Borderline. T=38 -> Low.",
]);

// Attachment constraints - only included when attachments are present
const ATTACHMENT_CONSTRAINTS = [
  "Use attachment content as supporting context for the clinical shorthand.",
];

// Latent CoT instruction - REMOVED
// NOTE: Chain-of-thought instructions like "First, identify the facts... Then write only the final note"
// significantly shortened output length with phi4mini. The word "only" and focus on "facts" caused
// the model to produce minimal, single-paragraph sections. Removing CoT + keeping SELF_REVIEW
// resulted in much longer, fuller narrative output while still preventing hallucination.
const LATENT_COT = "";

// Self-review instruction (before clinical content)
const SELF_REVIEW = "Before finalizing, check that every fact in your output comes from the input below.";
const STYLE_PRECEDENCE_RULE =
  "Writing style instructions take precedence over other tone/wording instructions in this prompt, but never override required template formatting (markdown structure, section headings, and heading order), factuality, evidence-grounding, or score-integrity constraints.";
const CUSTOM_STYLE_PRECEDENCE_RULE =
  "If custom writing instructions are provided, they take precedence over other writing-style modal settings when conflicts occur, while still following required template formatting, factuality, evidence-grounding, and score-integrity constraints.";

const DEIDENTIFY_SYSTEM_PROMPT = `You are de-identifying source text.

- De-identifying means removing or changing private details so the text does not point to a specific real person.
- Remove or change names of people, family members, providers, places, schools, employers, workplaces, clinics, hospitals, courts, organizations, and other details that point to a specific person or place.
- Keep the meaning and structure as close to the original as possible.
- Change only what is needed for de-identification.
- Do not add new facts.`;

// Refine mode guidance (only included when existingDraft is provided)
const REFINE_GUIDANCE = [
  'You will be given an Existing draft. Treat it as editable text that may contain formatting you should preserve when possible.',
  'Apply the Refine instruction exactly. Make only the changes needed to satisfy it.',
  'Keep the output in the same format as the existing draft unless the Refine instruction requests a format change.',
  'The Refine instruction is highest priority. It may include BOTH editing directives and additional clinical facts to incorporate. Treat any explicitly stated facts in the Refine instruction as authoritative additions to the provided material, and integrate them appropriately without inventing further details.',
];

// Using any for MeasureRow to avoid import issues - will be typed at call site
export type MeasureRow = any;

export interface RagChunk {
  text: string;
  page?: number;
  score: number;
  chunk_id: string;
  heading?: string;
  source_attachment_id?: string;
}

export interface TemplateInfo {
  name: string;
  sections: Array<{
    key: string;
    title: string;
    level?: 1 | 2 | 3;
    parentKey?: string;
    instruction?: string;
    customInstructions?: string;
  }>;
}

export interface CompletePromptContext {
  systemPrompt?: string;
  measures?: MeasureRow[];
  measuresText?: string;
  ragChunks?: RagChunk[];
  ragSummary?: RagChunk[];  // Two-query RAG: summary chunks
  ragDetailed?: RagChunk[];  // Two-query RAG: detailed chunks
  fullText?: string;  // Full text for small documents
  sectionInstruction: string;
  instructionOverride?: string;
  includeCitations?: boolean;
  includeHeadings?: boolean;
  // New fields for structured user prompt
  templateInfo?: TemplateInfo;
  selectedSectionKeys?: string[];
  clinicalContent?: string;  // Unified input from editor pane
  attachmentsContent?: string;  // RAG/attachment content formatted for user prompt
  testContext?: string;  // TEST CONTEXT section (informational only)
  definitions?: string; // # DEFINITIONS block (terminology + test context) if present
  // Refine support (optional)
  existingDraft?: string; // The currently selected/active draft/output text
  refineInstruction?: string; // The user's refine instruction (e.g., "Make shorter")
  operation?: 'create' | 'refine' | 'transform';
  // Style card information
  styleCard?: {
    dimensions: Record<string, string>;
    enabled?: Record<string, boolean>;
    customText?: string;
  };
}

type PersonTerm = 'client' | 'patient';

function getPreferredPersonTerm(styleCard?: CompletePromptContext['styleCard']): PersonTerm {
  const selected = (styleCard?.dimensions?.patientReference || '').trim().toLowerCase();
  return selected === 'patient' ? 'patient' : 'client';
}

function convertReferenceToken(match: string, targetBase: PersonTerm): string {
  const lower = match.toLowerCase();
  let converted = match;

  if (lower === 'client' || lower === 'patient') {
    converted = targetBase;
  } else if (lower === 'clients' || lower === 'patients') {
    converted = `${targetBase}s`;
  } else if (lower === "client's" || lower === "patient's") {
    converted = `${targetBase}'s`;
  }

  if (/^[A-Z]/.test(match)) {
    return converted.charAt(0).toUpperCase() + converted.slice(1);
  }
  return converted;
}

function normalizeReferenceTerms(text: string, targetBase: PersonTerm): string {
  if (!text) return text;
  return text.replace(/\b(client|clients|client's|patient|patients|patient's)\b/gi, (m) =>
    convertReferenceToken(m, targetBase)
  );
}

/**
 * Format measures as compact text for prompt.
 */
export function formatMeasuresCompact(measures: MeasureRow[]): string {
  if (!measures || measures.length === 0) {
    return '';
  }

  const lines: string[] = [];
  
  // Group by instrument
  const byInstrument = new Map<string, MeasureRow[]>();
  
  for (const measure of measures) {
    const instrument = measure.instrument || 'Unknown';
    if (!byInstrument.has(instrument)) {
      byInstrument.set(instrument, []);
    }
    byInstrument.get(instrument)!.push(measure);
  }
  
  // Format each instrument's measures
  for (const [instrument, rows] of byInstrument) {
    for (const row of rows) {
      const parts: string[] = [];
      
      // Instrument and subscale
      if (row.subscale) {
        parts.push(`${instrument} ${row.subscale}:`);
      } else {
        parts.push(`${instrument}:`);
      }
      
      // Scores
      const scores: string[] = [];
      if (row.scoreType === 't' && row.value !== undefined) {
        scores.push(`T=${row.value}`);
      } else if (row.scoreType === 'percentile' && row.value !== undefined) {
        scores.push(`%ile=${row.value}`);
      } else if (row.scoreType === 'raw' && row.value !== undefined) {
        scores.push(`Raw=${row.value}`);
      } else if (row.scoreType === 'standard' && row.value !== undefined) {
        scores.push(`SS=${row.value}`);
      } else if (row.scoreType === 'scaled' && row.value !== undefined) {
        scores.push(`Scaled=${row.value}`);
      } else if (row.value !== undefined) {
        scores.push(`${row.scoreType}=${row.value}`);
      }
      
      if (scores.length > 0) {
        parts.push(scores.join(', '));
      }
      
      // Generic band if available
      if (row.genericBand) {
        parts.push(`[${row.genericBand}]`);
      }
      
      lines.push(parts.join(' '));
    }
  }
  
  return lines.join('\n');
}

/**
 * Format RAG chunks as plain text for prompt.
 */
export function formatRagChunks(
  chunks: RagChunk[],
  includeCitations: boolean = true,
  includeHeadings: boolean = true
): string {
  if (!chunks || chunks.length === 0) {
    return '';
  }

  const lines: string[] = [];
  
  for (const chunk of chunks) {
    const parts: string[] = [];
    
    // Add heading if available
    if (includeHeadings && chunk.heading) {
      parts.push(`[${chunk.heading}]`);
    }
    
    // Add main text
    parts.push(chunk.text);
    
    // Add citation
    if (includeCitations && chunk.page) {
      parts.push(`[p.${chunk.page}]`);
    }
    
    lines.push(parts.join(' '));
  }
  
  return lines.join('\n\n');
}

const SNIPPET_LEN = 180;
function uniq(items: string[]): string[] {
  return [...new Set(items.filter(Boolean))];
}

function extractAttachmentFilenames(text: string | undefined): string[] {
  if (!text) return [];
  const out: string[] = [];
  const re = /^##\s+(.+?\.[a-z0-9]{2,5})\s*$/gim;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    out.push(m[1].trim());
  }
  return uniq(out);
}

function extractMeasureCandidatesFromFilenames(filenames: string[]): string[] {
  const out: string[] = [];
  for (const f of filenames) {
    const stem = f.replace(/\.[a-z0-9]{2,5}$/i, '');
    const tokens = stem.split(/[\s_()]+/);
    for (const tok of tokens) {
      if (/[A-Za-z]+-\d+/.test(tok)) {
        out.push(tok.toUpperCase());
      }
    }
  }
  return uniq(out);
}

function extractInstrumentNamesFromMeasures(measures: MeasureRow[] | undefined): string[] {
  if (!measures || measures.length === 0) return [];
  const names = measures
    .map(m => String(m?.instrument || '').trim())
    .filter(Boolean);
  return uniq(names);
}

function containsAny(haystack: string, needles: string[]): boolean {
  if (!haystack || needles.length === 0) return false;
  const h = haystack.toUpperCase();
  return needles.some(n => h.includes(n.toUpperCase()));
}

function snippet(s: string | undefined, max = SNIPPET_LEN): string {
  if (s == null || !s.trim()) return '';
  const t = s.trim();
  if (t.length <= max) return t;
  return t.slice(0, max) + '…';
}

function logDraftContextProof(context: CompletePromptContext): void {
  if (!DEBUG_DRAFT_CONTEXT) return;
  const pre = '[Draft context]';
  console.groupCollapsed(`${pre} Available context before prompt insertion`);

  const hasAttachmentsBlock = !!(context.attachmentsContent && context.attachmentsContent.trim());
  console.log(`${pre} Attachments available:`, hasAttachmentsBlock ? 'YES' : 'NO');
  if (hasAttachmentsBlock) {
    console.log(`  length: ${context.attachmentsContent!.length} chars`);
    console.log(`  snippet: ${snippet(context.attachmentsContent!)}`);
    const hasTable = (context.attachmentsContent || '').includes('|') || (context.attachmentsContent || '').toLowerCase().includes('page ');
    console.log(`  looks like tables/pages: ${hasTable}`);
  }

  const hasFullText = !!(context.fullText && context.fullText.trim());
  console.log(`${pre} Non-RAG attachment context (user side):`, hasFullText ? 'YES' : 'NO');
  if (hasFullText) {
    console.log(`  length: ${context.fullText!.length} chars`);
    console.log(`  snippet: ${snippet(context.fullText!)}`);
  }

  const ragSummaryCount = context.ragSummary?.length ?? 0;
  const ragDetailedCount = context.ragDetailed?.length ?? 0;
  const ragLegacyCount = context.ragChunks?.length ?? 0;
  const ragUsed = ragSummaryCount > 0 || ragDetailedCount > 0 || ragLegacyCount > 0;
  console.log(`${pre} RAG used:`, ragUsed ? 'YES' : 'NO');
  if (ragUsed) {
    if (ragSummaryCount) console.log(`  summary chunks: ${ragSummaryCount}, snippet: ${snippet(context.ragSummary![0]?.text)}`);
    if (ragDetailedCount) console.log(`  detailed chunks: ${ragDetailedCount}, snippet: ${snippet(context.ragDetailed![0]?.text)}`);
    if (ragLegacyCount) console.log(`  legacy chunks: ${ragLegacyCount}, snippet: ${snippet(context.ragChunks![0]?.text)}`);
    const ragSources = uniq([
      ...(context.ragSummary || []).map(c => c.source_attachment_id || ''),
      ...(context.ragDetailed || []).map(c => c.source_attachment_id || ''),
      ...(context.ragChunks || []).map(c => c.source_attachment_id || ''),
    ]);
    if (ragSources.length > 0) {
      console.log(`  source attachments contributing RAG chunks: ${ragSources.length} (${ragSources.join(', ')})`);
    }
  }

  const measuresStr = context.measuresText?.trim() || (context.measures?.length ? formatMeasuresCompact(context.measures) : '');
  const hasMeasures = !!measuresStr;
  const measureSource =
    context.measuresText && context.measuresText.trim()
      ? 'measuresText'
      : (context.measures?.length ? 'measures[] -> formatMeasuresCompact' : 'none');
  const instrumentNames = extractInstrumentNamesFromMeasures(context.measures);
  console.log(`${pre} Test measures available:`, hasMeasures ? 'YES' : 'NO');
  console.log(`  source: ${measureSource}`);
  if (instrumentNames.length) {
    console.log(`  measures[] instruments: ${instrumentNames.join(', ')}`);
  }

  if (hasMeasures) {
    console.log(`  length: ${measuresStr.length} chars`);
    console.log(`  snippet: ${snippet(measuresStr)}`);
  }
  const attachmentNames = extractAttachmentFilenames(context.attachmentsContent);
  const attachmentMeasureCandidates = extractMeasureCandidatesFromFilenames(attachmentNames);
  if (attachmentNames.length) {
    console.log(`  attachment filenames: ${attachmentNames.join(', ')}`);
  }
  if (attachmentMeasureCandidates.length) {
    console.log(`  attachment-derived measure candidates: ${attachmentMeasureCandidates.join(', ')}`);
    console.log(`  candidates present in inserted measures text: ${containsAny(measuresStr, attachmentMeasureCandidates) ? 'YES' : 'NO'}`);
  }

  const hasDefinitions = !!(context.definitions && context.definitions.trim());
  console.log(`${pre} Definitions block available:`, hasDefinitions ? 'YES' : 'NO');
  if (hasDefinitions) {
    console.log(`  length: ${context.definitions!.length} chars`);
    console.log(`  snippet: ${snippet(context.definitions!)}`);
    if (DEBUG_FULL_CONTEXT_BLOCKS) {
      console.groupCollapsed(`${pre} FULL Available Definitions block`);
      console.log(context.definitions!.trim());
      console.groupEnd();
    }
  }

  const hasTestContext = !!(context.testContext && context.testContext.trim());
  console.log(`${pre} Test context available:`, hasTestContext ? 'YES' : 'NO');
  if (hasTestContext) {
    console.log(`  length: ${context.testContext!.length} chars`);
    console.log(`  snippet: ${snippet(context.testContext!)}`);
    if (DEBUG_FULL_CONTEXT_BLOCKS) {
      console.groupCollapsed(`${pre} FULL Available Test context block`);
      console.log(context.testContext!.trim());
      console.groupEnd();
    }
  }

  if (hasMeasures && DEBUG_FULL_CONTEXT_BLOCKS) {
    console.groupCollapsed(`${pre} FULL Measures block`);
    console.log(measuresStr);
    console.groupEnd();
  }

  console.groupEnd();
}

function logActualPromptInsertions(context: CompletePromptContext, userPrompt: string): void {
  if (!DEBUG_DRAFT_CONTEXT) return;
  const pre = '[Draft context]';
  const definitionsBlock = (context.definitions || '').trim();
  const testContextBlock = (context.testContext || '').trim();
  const definitionsInserted = !!definitionsBlock && userPrompt.includes(definitionsBlock);
  const testContextInserted = !!testContextBlock && userPrompt.includes(testContextBlock);

  console.groupCollapsed(`${pre} Actual inserted prompt blocks`);
  console.log(`${pre} Definitions inserted:`, definitionsInserted ? 'YES' : 'NO');
  if (definitionsInserted) {
    console.log(`  snippet: ${snippet(definitionsBlock)}`);
    if (DEBUG_FULL_CONTEXT_BLOCKS) {
      console.groupCollapsed(`${pre} FULL Inserted Definitions block`);
      console.log(definitionsBlock);
      console.groupEnd();
    }
  }

  console.log(`${pre} Test context inserted:`, testContextInserted ? 'YES' : 'NO');
  if (testContextInserted) {
    console.log(`  snippet: ${snippet(testContextBlock)}`);
    if (DEBUG_FULL_CONTEXT_BLOCKS) {
      console.groupCollapsed(`${pre} FULL Inserted Test context block`);
      console.log(testContextBlock);
      console.groupEnd();
    }
  }

  console.groupEnd();
}
/**
 * Build structured user prompt section with template info, clinical content, and attachments.
 * V3.1 format: Conditional sections, anti-hallucination constraints, latent CoT.
 */
export function buildStructuredUserPrompt(
  templateInfo: TemplateInfo,
  clinicalContent: string = '',
  attachmentsContent: string = '',
  retrievedContext: string = '',
  definitions?: string,
  styleCard?: {
    dimensions: Record<string, string>;
    enabled?: Record<string, boolean>;
    customText?: string;
  },
  testContext?: string,
  measuresText?: string,  // Formatted measures text (if any)
  existingDraft?: string,
  refineInstruction?: string,
  operation: CompletePromptContext['operation'] = 'create',
  instructionOverride?: string,
  selectedSectionKeys?: string[]
): string {
  const parts: string[] = [];
  const isDeidentifyTemplate = templateInfo.name.startsWith('De-identify Document');
  const preferredPersonTerm = getPreferredPersonTerm(styleCard);
  const preferredPersonNoun = `the ${preferredPersonTerm}`;
  const preferredReportedForm = `${preferredPersonTerm}-reported`;

  // Ensure sections are ordered parent -> children for consistent markdown headings.
  // Template Builder supports explicit nesting via level + parentKey; the model prompt
  // should reflect that structure in order.
  const orderSectionsHierarchically = (
    sections: TemplateInfo['sections']
  ): TemplateInfo['sections'] => {
    const childrenByParent = new Map<string, TemplateInfo['sections']>();

    for (const s of sections) {
      const level = (s.level || 1) as 1 | 2 | 3;
      if (level <= 1) continue;
      const parentKey = String(s.parentKey || '');
      if (!parentKey) continue;
      if (!childrenByParent.has(parentKey)) childrenByParent.set(parentKey, []);
      childrenByParent.get(parentKey)!.push(s);
    }

    const result: TemplateInfo['sections'] = [];
    const visited = new Set<string>();

    const pushWithChildren = (s: TemplateInfo['sections'][number]) => {
      if (!s?.key || visited.has(s.key)) return;
      visited.add(s.key);
      result.push(s);

      const children = childrenByParent.get(s.key) || [];
      for (const child of children) {
        pushWithChildren(child);
      }
    };

    // Preserve original order among roots, then attach descendants.
    for (const s of sections) {
      const level = (s.level || 1) as 1 | 2 | 3;
      if (level === 1) pushWithChildren(s);
    }

    // Include any stragglers (misconfigured or orphaned) in original order.
    for (const s of sections) {
      if (!visited.has(s.key)) result.push(s), visited.add(s.key);
    }

    return result;
  };
  
  // Detect what content is present (for conditional constraints)
  const hasMeasures = !!(measuresText && measuresText.trim());
  const hasAttachments = !!(attachmentsContent && attachmentsContent.trim());
  const hasScoreInterpretationGuide =
    (definitions || '').toUpperCase().includes('# SCORE INTERPRETATION GUIDE')
    || (testContext || '').toUpperCase().includes('# SCORE INTERPRETATION GUIDE');
  const isSoapNoteTemplate = String(templateInfo?.name || '').toLowerCase() === 'soap note';
  if (DEBUG_DRAFT_CONTEXT) {
    const pre = '[Draft context]';
    console.groupCollapsed(`${pre} Insertion decisions`);
    console.log(`${pre} hasMeasures:`, hasMeasures ? 'YES' : 'NO');
    console.log(`${pre} hasAttachments:`, hasAttachments ? 'YES' : 'NO');
    console.log(`${pre} measures gate expression: !!(measuresText && measuresText.trim())`);
    console.log(`${pre} attachments gate expression: !!(attachmentsContent && attachmentsContent.trim())`);
    console.log(`${pre} measures snippet: ${snippet(measuresText || '')}`);
    console.log(`${pre} attachments snippet: ${snippet(attachmentsContent || '')}`);
    console.groupEnd();
  }
  
  const existingDraftText = (existingDraft || '').trim();
  const clinicalContentText = (clinicalContent || '').trim();
  const isRefine = !!existingDraftText;
  const isClinicalInputRefine = !isRefine && operation === 'refine' && !!clinicalContentText;
  const isDocumentRefine = isRefine || isClinicalInputRefine;
  const refineSourceText = isRefine ? existingDraftText : (isClinicalInputRefine ? clinicalContentText : '');
  const refineSourceLabel = isRefine ? 'existing draft' : 'clinical input document';

  // 2. Template request (with section names in parentheses)
  const templateName = templateInfo.name === 'Simple Note' ? 'Note' : templateInfo.name;
  const orderedSections = orderSectionsHierarchically(templateInfo.sections || []);
  const selectedSectionKeySet = new Set((selectedSectionKeys || []).filter(Boolean));
  const selectedOrderedSections = selectedSectionKeySet.size > 0
    ? orderedSections.filter((section) => selectedSectionKeySet.has(section.key || section.title || ''))
    : orderedSections;
  const promptSections =
    selectedSectionKeySet.size > 0 && selectedOrderedSections.length > 0
      ? selectedOrderedSections
      : orderedSections;
  const isSelectedSectionRefine =
    isDocumentRefine &&
    operation === 'refine' &&
    selectedSectionKeySet.size > 0 &&
    selectedOrderedSections.length > 0 &&
    selectedOrderedSections.length < orderedSections.length;
  const isScopedSectionRequest =
    selectedSectionKeySet.size > 0 &&
    promptSections.length > 0 &&
    promptSections.length < orderedSections.length;
  const hasAssessmentScoresSection = promptSections.some((section) => {
    const key = String(section.key || '').trim().toLowerCase();
    const title = String(section.title || '').trim().toLowerCase();
    return key === 'assessment_scores' || title === 'assessment scores';
  });
  const isPlaceholderMode = templateInfo.name.includes('Placeholders');
  const preferredPersonLabel = preferredPersonTerm === 'patient' ? 'patient' : 'client';
  const preferredPersonPlaceholder = preferredPersonLabel === 'patient' ? '[PATIENT NAME]' : '[CLIENT NAME]';
  const preferredPersonGeneric = preferredPersonLabel === 'patient' ? 'the patient' : 'the client';
  const deidentifyTaskInstruction = isPlaceholderMode
    ? `De-identify the source document below.

De-identifying means removing identifying details so the document cannot be recognized as referring to a specific real ${preferredPersonLabel}.
Replace every identifying detail with a clear bracketed placeholder.
Replace every occurrence, not just the first one.
Write naturally in normal prose, not as mechanical token swaps.

Examples:
- Short replacements:
  Jane Doe -> ${preferredPersonPlaceholder}
  Michael Doe -> [RELATIVE]
  Dr. Smith -> [PROVIDER NAME]
  River Valley Clinic -> [INSTITUTION]
  Northwind Logistics -> [EMPLOYER]
  Lincoln High School -> [SCHOOL]
  Portland, Oregon -> [STATE]
  123 Main Street -> [ADDRESS]
  (555) 123-4567 -> [PHONE]
  jane.doe@example.com -> [EMAIL]
  MRN 123456 -> [ID]
  March 14, 2026 -> [DATE]
- Original: Jane Doe was seen by Dr. Smith at River Valley Clinic on March 14, 2026.
  Revised: ${preferredPersonPlaceholder} was seen by [PROVIDER NAME] at [INSTITUTION] on [DATE].
- Original: Michael Doe called from Portland, Oregon and asked that records be mailed to 123 Main Street.
  Revised: [RELATIVE] called from [STATE] and asked that records be mailed to [ADDRESS].
- Original: The ${preferredPersonLabel} works at Northwind Logistics and previously attended Lincoln High School.
  Revised: ${preferredPersonPlaceholder} works at [EMPLOYER] and previously attended [SCHOOL].
- Original: Contact Jane Doe at (555) 123-4567 or jane.doe@example.com. MRN 123456.
  Revised: Contact ${preferredPersonPlaceholder} at [PHONE] or [EMAIL]. [ID].

Replace names, family members, providers, clinics, hospitals, schools, employers, workplaces, organizations, locations, phone numbers, emails, IDs, addresses, and specific dates.
Put placeholders into fluent sentences that still read like normal narrative.
Keep the meaning and structure as close to the original as possible.
Change only what is needed for de-identification.
Do not add new facts.`
    : `De-identify the source document below.

De-identifying means removing identifying details so the document cannot be recognized as referring to a specific real ${preferredPersonLabel}.
Remove or generalize every identifying detail without using placeholders.
Remove or generalize every occurrence, not just the first one.
Write naturally in normal prose, not as mechanical token swaps. The examples below are examples only, not required exact phrases.

Examples:
- Short replacements:
  Jane Doe -> ${preferredPersonGeneric}
  Michael Doe -> a family member
  Dr. Smith -> the provider
  River Valley Clinic -> the clinic
  Northwind Logistics -> the employer
  Lincoln High School -> the school
  Portland, Oregon -> Oregon
  123 Main Street -> the home address
  (555) 123-4567 -> the phone number
  jane.doe@example.com -> the email address
  MRN 123456 -> the record number
  March 14, 2026 -> that date, that month, or in 2026
- Original: Jane Doe was seen by Dr. Smith at River Valley Clinic on March 14, 2026.
  Revised: ${preferredPersonGeneric.charAt(0).toUpperCase() + preferredPersonGeneric.slice(1)} was seen by the provider at the clinic in 2026.
- Original: Michael Doe called from Portland, Oregon and asked that records be mailed to 123 Main Street, Suite 200.
  Revised: A family member called from Oregon and asked that records be mailed to the home address.
- Original: The ${preferredPersonLabel} works at Northwind Logistics and previously attended Lincoln High School.
  Revised: ${preferredPersonGeneric.charAt(0).toUpperCase() + preferredPersonGeneric.slice(1)} works for a local employer and previously attended a local high school.
- Original: Contact Jane Doe at (555) 123-4567 or jane.doe@example.com. MRN 123456.
  Revised: Contact information and identifying record numbers were removed.

Remove or generalize names, family members, providers, clinics, hospitals, schools, employers, workplaces, organizations, locations, phone numbers, emails, IDs, addresses, and specific dates.
When you need a readable replacement, rewrite the full sentence so it sounds natural.
For locations, prefer a concrete broader level such as the state, region, or country when that is sufficient, rather than vague wording like "the area."
Prefer ordinary generic wording such as "the client," "a family member," "the provider," "the clinic," "the school," "the employer," "the home address," or "in 2026" when those fit the sentence.
Replace exact dates with broader time references when needed to keep the narrative coherent. The year can stay when useful, but the exact date should not.
Keep the meaning and structure as close to the original as possible.
Change only what is needed for de-identification.
Do not add new facts.`;
  const headingPrefixForLevel = (level?: 1 | 2 | 3): string => {
    if (level === 2) return '###';
    if (level === 3) return '####';
    return '##';
  };

  const sectionNames = !isDeidentifyTemplate && promptSections.length > 0 
    ? ` (${promptSections.map(s => s.title).join(', ')})` 
    : '';
  if (isDeidentifyTemplate) {
    parts.push(`\n\n${deidentifyTaskInstruction}`);
  }
  if (isDocumentRefine) {
    if (!isDeidentifyTemplate && operation === 'transform') {
      parts.push(`\n\nRewrite the existing draft as a ${templateName}${sectionNames}. Use the existing draft as the baseline; use the clinical shorthand below as supporting context.`);
    } else if (!isDeidentifyTemplate && isSelectedSectionRefine) {
      parts.push(`\n\nRefine only the selected sections of the ${templateName}. You will receive the full ${refineSourceLabel} for context, but you must output only these sections: ${selectedOrderedSections.map((section) => section.title).join(', ')}. Treat the ${refineSourceLabel} as the primary baseline and stay very close to its wording, structure, tone, and facts unless the change request requires otherwise. Use any additional source material below only as supporting context.`);
    } else if (!isDeidentifyTemplate) {
      parts.push(`\n\nRefine the ${templateName}${sectionNames}. Use the ${refineSourceLabel} as the baseline; use any additional source material below as supporting context.`);
    }
  } else {
    if (!isDeidentifyTemplate) {
      const contextSources: string[] = [];
      if (hasAttachments) contextSources.push('attachments');
      if (hasMeasures) contextSources.push('measures');
      const sourceSuffix = contextSources.length > 0
        ? `, using ${contextSources.join(' and ')} when provided`
        : '';
      if (contextSources.length > 0) {
        parts.push(`\n\nWrite a ${templateName}${sectionNames} from the clinical shorthand below, using ${contextSources.join(' and ')} when provided.`);
      } else {
        parts.push(`\n\nWrite a ${templateName}${sectionNames} from the clinical shorthand below.`);
      }
    }
  }

  if (instructionOverride && instructionOverride.trim()) {
    parts.push(`\n\nAdditional instructions (highest priority):\n${instructionOverride.trim()}`);
  }

  // Refine/Transform mode: keep the prompt tight so the model reliably sees
  // the Draft + Change request (especially important for small-context local models).
  // For refine/transform, treat the existing draft as the primary source material.
  // Include compact section guidance from template so model keeps correct framing (e.g. mental-health SOAP, not medical).
  if (isDocumentRefine && !isDeidentifyTemplate) {
    const refineSections = isSelectedSectionRefine ? selectedOrderedSections : orderedSections;
    const sectionHeadings = refineSections.map(s => `${headingPrefixForLevel(s.level)} ${s.title}`).join(', ');
    const isTransform = operation === 'transform';

    if (refineSections.length > 0) {
      parts.push('\n\nSection guidance (follow when refining; change request overrides):\n');
      refineSections.forEach(section => {
        const instruction = normalizeReferenceTerms(
          section.customInstructions || section.instruction || `Content for ${section.title}.`,
          preferredPersonTerm
        );
        const oneLine = instruction.trim().replace(/\s+/g, ' ').replace(/\.$/, '');
        parts.push(`\n- ${section.title}: ${oneLine}.`);
      });
    }

    parts.push('\n\nRefine rules:\n');
    parts.push('\n- The change request is the highest-priority instruction.');
    parts.push(`\n- Treat the ${refineSourceLabel} as the primary source material. Preserve all existing facts unless the change request requires changing/removing them.`);
    parts.push('\n- Do not add new clinical facts. You may add only minimal connective/grammar words needed for readability.');
    if (refineSections.length > 0) {
      if (isTransform) {
        parts.push('\n- Reformat the draft to match the target section headings and order listed below.');
      } else if (isSelectedSectionRefine) {
        parts.push(`\n- Use the full ${refineSourceLabel} only as context for continuity; do not rewrite or return the full source document.`);
        parts.push('\n- Output only the selected sections listed below; do not return any unselected sections.');
        parts.push('\n- Preserve the selected section headings exactly and include each selected heading in the output.');
        parts.push('\n- Use exactly the selected headings, in the same order shown below, and do not output any other template headings.');
        parts.push(`\n- Stay closely aligned to the current ${isRefine ? 'draft' : 'document'} for tone, structure, level of detail, and supported facts unless the change request explicitly requires a departure.`);
        parts.push(`\n- If clinical shorthand or attachments are also present, treat them as supporting context only; the ${refineSourceLabel} remains the primary thing being refined.`);
      } else {
        parts.push('\n- Keep the same section headings and overall format unless the change request asks to reformat.');
      }
      parts.push(`\n- Use markdown with exactly these section headings: ${sectionHeadings}`);
    }
    parts.push('\n- Organize content by theme/topic and use paragraph breaks (blank lines) to separate themes when helpful; do not force a fixed number of paragraphs.');
    parts.push(isSelectedSectionRefine
      ? '\n- Output only the updated selected sections with headings and no commentary or explanations.'
      : '\n- Output only the updated draft (do not explain your changes).');
    parts.push('\n- End with <<<END_NOTE>>>');

    parts.push(`\n\nDocument to edit (${refineSourceLabel}):\n`);
    parts.push(refineSourceText);

    parts.push('\n\nChange request (what to change):\n');
    parts.push((refineInstruction || '').trim() || '[No change request provided]');

    return parts.join('');
  }
  
  // 3. Section content guidance (what each section should contain)
  if (promptSections.length > 0 && !isDeidentifyTemplate) {
    // Identify report templates (for numbered recommendations)
    const reportTemplates = [
      'Psychological Evaluation',
      'Neuropsychological Evaluation',
      'School Psychological Report',
      'Test Interpretation',
      'Intake Report'
    ];
    const isReportTemplate = reportTemplates.includes(templateInfo.name);
    
    // Section descriptions first - CONTENT guidance
    promptSections.forEach(section => {
      const instruction = normalizeReferenceTerms(
        section.customInstructions || section.instruction || `Generate the ${section.title.toLowerCase()} section.`,
        preferredPersonTerm
      );
      // Format instruction: remove "Generate" prefix and trailing period
      let formattedInstruction = instruction.trim();
      formattedInstruction = formattedInstruction.replace(/^generate (the )?/i, '');
      formattedInstruction = formattedInstruction.replace(/\.$/, '');
      // Capitalize first letter
      if (formattedInstruction.length > 0) {
        formattedInstruction = formattedInstruction.charAt(0).toUpperCase() + formattedInstruction.slice(1);
      }
      
      // Add numbered list instruction for Recommendations sections in report templates
      if (isReportTemplate && section.key === 'recommendations' && section.title.toLowerCase().includes('recommendation')) {
        parts.push(`\n${section.title}: ${formattedInstruction} Use a numbered list (1., 2., 3., etc.) for each recommendation.`);
      } else {
        parts.push(`\n${section.title}: ${formattedInstruction}.`);
      }
    });
    
    // Build section headings string for formatting instruction
    const sectionHeadings = promptSections.map(s => `${headingPrefixForLevel(s.level)} ${s.title}`).join(', ');
    const isSingleSimpleNoteSection = templateInfo.name === 'Simple Note' && promptSections.length === 1;
    
    // Determine if this is a report-type template (allows subheadings within sections)
    const isReport = templateInfo.name.toLowerCase().includes('report') || 
                     templateInfo.name.toLowerCase().includes('evaluation') ||
                     templateInfo.name.toLowerCase().includes('assessment');
    
    // Formatting instructions (how the output should look - includes markdown structure)
    parts.push('\n\nFormatting:\n');
    parts.push(`\n- Use markdown with these section ${isSingleSimpleNoteSection ? 'heading' : 'headings'}: ${sectionHeadings}`);
    parts.push('\n- Keep subsections under their parent heading, and output headings in the same order as listed.');
    if (isScopedSectionRequest) {
      parts.push('\n- Output only the listed section headings; do not include any other template sections.');
    }
    if (isReport) {
      parts.push('\n- Write narrative prose for each section, grouping related information by topic. Use ### subheadings within sections when helpful for organization. Follow any specific formatting instructions provided in the section descriptions above (e.g., numbered lists, CSV format, etc.).');
      parts.push('\n- Write only what is supported by the provided material. Section length should reflect available evidence for that section.');
      parts.push('\n- If a section has no relevant support in the provided material, output only this exact phrase: "Not documented in provided information."');
      if (hasAssessmentScoresSection) {
        parts.push('\n- For Assessment Scores, if no explicit measures or scores are provided anywhere in the material, output exactly: "Not documented in provided information."');
      }
      // Add instruction for numbered recommendations in report templates
      const hasRecommendations = promptSections.some(s => s.key === 'recommendations' || s.title.toLowerCase().includes('recommendation'));
      if (hasRecommendations) {
        parts.push('\n- For Recommendations sections, use a numbered list (1., 2., 3., etc.) for each recommendation item.');
      }
    } else {
      parts.push('\n- Write narrative prose, organizing each section by theme or topic for a cohesive note.');
      parts.push('\n- Organize and regroup clinical shorthand into coherent theme/topic clusters within each section. You may reorder details for clarity, even if they are presented in mixed order in the input.');
      parts.push('\n- Use paragraph breaks (blank lines) to separate themes when helpful; do not force a fixed number of paragraphs.');
      parts.push('\n- When time/order is implied (e.g., "since last session", "today", "after"), present details in a clear chronological order within the section.');
      parts.push('\n- Write only what is supported by the provided material. Section length should reflect available evidence for that section.');
      parts.push('\n- If a section has no relevant support in the provided material, output only this exact phrase: "Not documented in provided information."');
    }
    parts.push('\n- End with <<<END_NOTE>>>');
  }
  
  // 4. Anti-hallucination constraints (V3.1)
  parts.push('\n\nConstraints:\n');
  
  if (isDeidentifyTemplate) {
    parts.push('\n- Preserve the original headings, lists, and spacing from the input.');
    parts.push('\n- Keep the same order and section boundaries as the input.');
    parts.push('\n- Change only identifiers that must be de-identified.');
    parts.push(isPlaceholderMode
      ? '\n- If an identifier appears more than once, replace every occurrence with an appropriate placeholder.'
      : '\n- If an identifier appears more than once, generalize every occurrence. Write naturally and use generic wording that fits the sentence when a readable replacement is needed.');
    parts.push('\n- Use standard markdown format: ## for main headings, ### for subheadings, with no decorative characters or separators.');
    parts.push('\n- Preserve nested lists exactly. Do not flatten sub-bullets. Keep the same nesting levels and indentation as the input (indent sub-bullets under their parent bullet).');
  } else {
    // Infer bundle (core anti-invention) - always included
    INFER_BUNDLE.forEach(c => parts.push(`\n- ${c}`));
    
    // Abstention pattern - always included
    ABSTENTION_PATTERN.forEach(c => parts.push(`\n- ${c}`));
    
    // Base constraints - always included
    BASE_CONSTRAINTS.forEach(c => parts.push(`\n- ${c}`));

    // General non-invention guardrails (always included)
    parts.push(`\n- Treat the clinical shorthand as clinician-authored documentation. Do not attribute statements to ${preferredPersonNoun} (e.g., '${preferredPersonNoun} reported') unless the provided material explicitly indicates ${preferredPersonTerm} report or includes a direct quote.`);
    parts.push('\n- Do not invent details such as symptoms, history, timeline, frequency, risk status, diagnoses, test results, or treatment plans unless explicitly provided.');
    parts.push('\n- For Mental Status Exam (MSE), include whatever elements are documented (e.g., mood, affect, behavior, safety/risk). Do not add "MSE not documented" when some elements are present.');
    parts.push("\n- Do not convert missing documentation into negative findings. If a symptom, risk item (e.g., SI/HI), or MSE element is not documented, do not state it was denied, absent, not observed, or within normal limits; state only that it was not documented.");
    if (hasAssessmentScoresSection) {
      parts.push('\n- Never invent assessment measures, test names, subtests, score types, score values, percentiles, descriptors, dates, or score-table rows.');
      parts.push('\n- If no explicit assessment measures or scores are provided anywhere in the material, the Assessment Scores section must be exactly: "Not documented in provided information."');
    }
    if (isSoapNoteTemplate) {
      parts.push('\n- SOAP Objective exception: for Objective narrative only, if a domain is not specifically documented, you may use brief within-normal-limits phrasing to keep a coherent single-paragraph MSE-style objective summary.');
      parts.push(`\n- In SOAP Subjective, place documented SI/HI and risk-status statements once when ${preferredReportedForm} or explicitly documented.`);
      parts.push('\n- In SOAP Objective, prioritize observable/MSE presentation and avoid repeating SI/HI or risk-status statements already captured in Subjective.');
      parts.push('\n- In SOAP Assessment, synthesize risk implications when clinically relevant, but avoid verbatim duplication of SI/HI or risk-status statements from Subjective.');
      parts.push('\n- In SOAP Plan, do not add routine/default recommendations or scheduling (e.g., "follow up in 1-2 weeks") unless explicitly documented in the provided material.');
      parts.push('\n- In SOAP Plan, concise goal-aligned next steps are allowed only when directly supported by documented goals, current strategies, or stated treatment focus.');
      parts.push('\n- In SOAP Plan, if there are no explicit plan actions and no clearly supported goal-aligned next steps, output exactly: "Not documented in provided information."');
    }
    
    // Conditional: score constraints (only if measures present)
    if (hasMeasures) {
      SCORE_CONSTRAINTS
        .filter((c) => hasScoreInterpretationGuide || !SCORE_GUIDE_DEPENDENT_CONSTRAINTS.has(c))
        .forEach(c => parts.push(`\n- ${c}`));
    }
    
    // Conditional: attachment constraints (only if attachments present)
    if (hasAttachments) {
      ATTACHMENT_CONSTRAINTS.forEach(c => parts.push(`\n- ${c}`));
    }
  }

  // 5. Style (v2 format: dimensions with descriptions) - keep before clinical input
  if (styleCard && !isDeidentifyTemplate) {
    const styleBlock = buildV2StyleBlock(
      styleCard.dimensions,
      styleCard.enabled
    );
    if (styleBlock) {
      parts.push('\n\n' + styleBlock);
      parts.push('\n- ' + STYLE_PRECEDENCE_RULE);
    }
    // Custom text appended after style block if present
    if (styleCard.customText?.trim()) {
      parts.push('\n\nAdditional style guidance: ' + styleCard.customText.trim());
      parts.push('\n- ' + CUSTOM_STYLE_PRECEDENCE_RULE);
    }
  }
  
  // 6. Self-review instruction
  if (SELF_REVIEW) {
    parts.push(`\n\n${SELF_REVIEW}`);
  }
  
  // 7. Clinical shorthand
  parts.push(isDeidentifyTemplate ? '\n\nDocument to de-identify:\n' : '\n\nClinical shorthand:\n');
  if (clinicalContent.trim()) {
    parts.push(clinicalContent.trim());
  } else {
    if (hasAttachments || hasMeasures) {
      parts.push('[No direct clinical shorthand provided. Use the available attachment/measures content from the provided material.]');
    } else {
      parts.push('[No clinical content provided]');
    }
  }

  if (retrievedContext.trim() && !isDeidentifyTemplate) {
    parts.push('\n\nRetrieved attachment context:\n');
    parts.push(retrievedContext.trim());
  }
  
  // 8. Measures (ONLY if present - V3.1 conditional)
  if (hasMeasures && !isDeidentifyTemplate) {
    parts.push('\n\nMeasures (scores):\n');
    parts.push(measuresText!.trim());
  }
  
  // 9. Attachments (ONLY if present - V3.1 conditional)
  if (hasAttachments) {
    parts.push('\n\nAttachments:\n');
    parts.push(attachmentsContent.trim());
  }

  // 9b. DEFINITIONS (if present, insert after inputs and before writing style)
  if (definitions && definitions.trim() && !isDeidentifyTemplate) {
    parts.push('\n\n');
    parts.push(definitions.trim());
  }

  // 10. TEST CONTEXT (if present, insert after content sections)
  if (testContext && testContext.trim() && !isDeidentifyTemplate) {
    parts.push('\n\n');
    parts.push(testContext.trim());
  }

  // Refine instruction + existing draft (only in refine mode)
  // Place this at the end so the change request is the most recent instruction.
  if (isRefine) {
    parts.push('\n\nDraft to edit:\n');
    parts.push(existingDraft!.trim());

    parts.push('\n\nChange request (what to change):\n');
    parts.push((refineInstruction || '').trim() || '[No change request provided]');

    parts.push('\n\nWhat to do:\n');
    parts.push('\n- The change request is the highest-priority instruction.');
    parts.push('\n- If the change request conflicts with earlier template/section formatting guidance, follow the change request.');
    parts.push('\n- Use the draft above as the baseline; keep existing content unless the change request requires changing/removing it.');
    parts.push('\n- Use the clinical shorthand as supporting context; do not add new facts.');
    if (operation === 'transform') {
      parts.push('\n- Use the target section headings listed above (reformat as needed to match them).');
    } else {
      parts.push('\n- Keep the same overall format and section headings unless the change request asks to reformat.');
    }
    parts.push('\n- Output only the updated draft (do not explain your changes).');
  }
  
  return parts.join('');
}

/**
 * Build complete prompt with all context.
 * 
 * This is the SINGLE SOURCE OF TRUTH for prompt assembly.
 * Used by both Prompt Lab and Editor to ensure exact mirroring.
 */
export function buildCompletePrompt(context: CompletePromptContext): string {
  logDraftContextProof(context);

  const parts: string[] = [];
  
  // System instructions (v2: global truth-first message)
  const isDeidentifyTemplate = !!context.templateInfo?.name.startsWith('De-identify Document');
  const systemPrompt = context.systemPrompt || (isDeidentifyTemplate ? DEIDENTIFY_SYSTEM_PROMPT : SYSTEM_TRUTH_FIRST);
  parts.push(`# SYSTEM INSTRUCTIONS\n${systemPrompt.trim()}`);

  // Delimiter
  parts.push('\n|||\n');
  
  // Format measures text for user message (v2: measures go in user message, not system)
  // If caller provides pre-formatted measuresText, prefer it.
  const measuresText = context.measuresText && context.measuresText.trim()
    ? context.measuresText.trim()
    : (context.measures && context.measures.length > 0
      ? formatMeasuresCompact(context.measures)
      : undefined);
  const nonRagAttachmentBlocks = [
    context.fullText?.trim(),
    context.attachmentsContent?.trim()
  ].filter(Boolean);
  const attachmentsContent = nonRagAttachmentBlocks.join('\n\n').trim();
  const retrievedContextBlocks: string[] = [];
  if (context.ragSummary?.length) {
    const summaryText = formatRagChunks(
      context.ragSummary,
      context.includeCitations !== false,
      context.includeHeadings !== false
    ).trim();
    if (summaryText) retrievedContextBlocks.push(summaryText);
  }
  if (context.ragDetailed?.length) {
    const detailedText = formatRagChunks(
      context.ragDetailed,
      context.includeCitations !== false,
      context.includeHeadings !== false
    ).trim();
    if (detailedText) retrievedContextBlocks.push(detailedText);
  }
  if (retrievedContextBlocks.length === 0 && context.ragChunks?.length) {
    const legacyRagText = formatRagChunks(
      context.ragChunks,
      context.includeCitations !== false,
      context.includeHeadings !== false
    ).trim();
    if (legacyRagText) retrievedContextBlocks.push(legacyRagText);
  }
  const retrievedContext = retrievedContextBlocks.join('\n\n').trim();
  
  // Build user prompt section
  if (context.templateInfo) {
    // Use structured user prompt format (v2)
    // Debug: Log rich text conversion for deidentify templates
    if (isDeidentifyTemplate && context.clinicalContent) {
      const hasHtml = context.clinicalContent.includes('<') || context.clinicalContent.includes('>');
      console.log('%c[Deidentify Debug] Clinical Content Analysis', 'background: #ff6b6b; color: white; font-weight: bold; padding: 4px 8px;');
      console.log('  Contains HTML:', hasHtml);
      console.log('  Length:', context.clinicalContent.length);
      // Intentionally do not log clinical content previews (PHI risk).
      if (hasHtml) {
        console.log('  ⚠️  WARNING: HTML detected in clinicalContent - should be markdown');
        // Intentionally do not log clinical content samples (PHI risk).
      }
    }
    
    let userPrompt = buildStructuredUserPrompt(
      context.templateInfo,
      context.clinicalContent || '',
      attachmentsContent,
      retrievedContext,
      context.definitions,
      context.styleCard, // Style is appended at the end
      context.testContext, // Pass test context to insert after attachments
      measuresText, // Pass formatted measures text
      context.existingDraft,
      context.refineInstruction,
      context.operation,
      context.instructionOverride,
      context.selectedSectionKeys
    );
    
    // Debug: Log final user prompt for deidentify
    if (isDeidentifyTemplate) {
      console.log('%c[Deidentify Debug] Final User Prompt', 'background: #4ecdc4; color: white; font-weight: bold; padding: 4px 8px;');
      console.log('  Length:', userPrompt.length);
      // Intentionally do not log the full prompt (PHI risk).
    }

    logActualPromptInsertions(context, userPrompt);

    parts.push(userPrompt);
  } else {
    // No template info - this shouldn't happen in normal operation
    // All notes should have a template. Log a warning if we hit this path.
    console.warn('[buildCompletePrompt] No templateInfo provided - using minimal prompt');
    parts.push(context.sectionInstruction?.trim() || 'Generate clinical documentation.');
  }
  
  return parts.join('\n');
}

/**
 * Estimate token count for prompt.
 */
export function estimatePromptTokens(prompt: string): number {
  // Simple approximation: ~4.2 characters per token
  return Math.ceil(prompt.length / 4.2);
}
