/**
 * Parse model output (RAW TEXT / markdown).
 *
 * IMPORTANT:
 * - The model is currently instructed to return markdown text (not JSON).
 * - Legacy JSON parsing/repair code was removed to reduce confusion.
 */

import type { SectionEnvelope } from './sectionOrchestrator';

/**
 * Convert raw model output into a SectionEnvelope (markdown/text).
 * Keep this lightweight and non-destructive; downstream post-processing handles formatting fixes.
 */
export function rawModelTextToSectionEnvelope(
  rawOutput: string,
  processingTimeMs: number,
  modelName?: string
): SectionEnvelope {
  const content = (rawOutput || '').trim();
  return {
    content,
    tokens_used: Math.floor(content.length / 4), // rough: ~4 chars/token
    model_used: modelName || 'unknown',
    processing_time_ms: processingTimeMs,
  };
}

/**
 * Backwards-compatible legacy exports (kept to avoid breaking any older imports).
 * These names are misleading (no JSON is parsed); prefer rawModelTextToSectionEnvelope().
 */
export function parseModelJson(rawOutput: string) {
  return { success: true, data: rawOutput, error: null } as const;
}

export function modelOutputToSectionEnvelope(rawOutput: any, processingTimeMs: number): SectionEnvelope {
  return rawModelTextToSectionEnvelope(String(rawOutput ?? ''), processingTimeMs, 'unknown');
}

