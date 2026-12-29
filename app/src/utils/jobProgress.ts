import { approxTokens } from '../prompting/tokenizer';
import type { Template } from '../stores/templateStore';

export interface StreamStats {
  tokens: number;
  reasoningTokens?: number;
  startedAt: number;
  firstTokenAt?: number;
  lastAt: number;
  buffer: string;
  fullText: string;
  patterns: Array<{ label: string; regex: RegExp }>;
  seenSections: Set<string>;
}

export function hasGenerationActivity(stats: StreamStats | null): boolean {
  return Boolean(stats && (stats.tokens > 0 || (stats.reasoningTokens || 0) > 0));
}

export function estimateOutputTokens(note: { templateKey?: string }, template?: Template, inputText?: string): number {
  const sectionsCount = Math.max(1, template?.sections?.length || 1);
  const inputTokens = approxTokens(inputText || '');
  const category = template?.category || 'Misc';
  const isDeidentify = String(note.templateKey || '').toLowerCase().includes('de-identify');
  const ratios: Record<string, number> = {
    Notes: 0.35,
    Reports: 0.45,
    Letters: 0.3,
    Misc: 0.4,
    Uncategorized: 0.4,
  };
  const ratio = isDeidentify ? 0.6 : (ratios[category] ?? 0.35);
  const base = 90 + sectionsCount * 70 + (template?.needsMeasures ? 120 : 0);
  const estimate = Math.round(base + inputTokens * ratio);
  // Keep estimate from being ridiculously low/high
  return Math.max(180, Math.min(estimate, 5000));
}

export function estimatePipelineTokens(
  note: { templateKey?: string },
  template: Template | undefined,
  inputText: string | undefined
): number {
  return estimateOutputTokens(note, template, inputText);
}

export function getStreamTokensPerSec(stats: StreamStats | null, now = Date.now()): number {
  if (!stats || stats.tokens <= 0) return 0;
  const durationMs = Math.max(1, now - stats.startedAt);
  return stats.tokens / (durationMs / 1000);
}

export function estimateRemainingSeconds(
  estimatedTokens: number,
  stats: StreamStats | null,
  fallbackTokensPerSec: number,
  avgDurationMs: number,
  now = Date.now()
): number | null {
  if (!estimatedTokens || estimatedTokens <= 0) return null;

  if (stats && stats.tokens > 0) {
    const tps = getStreamTokensPerSec(stats, now);
    if (tps > 0) {
      return Math.max(0, (estimatedTokens - stats.tokens) / tps);
    }
  }

  if (fallbackTokensPerSec > 0) {
    return Math.max(0, estimatedTokens / fallbackTokensPerSec);
  }

  if (avgDurationMs > 0) {
    return Math.max(0, avgDurationMs / 1000);
  }

  return null;
}

export function estimateProgress(estimatedTokens: number, stats: StreamStats | null): number {
  if (!stats || stats.tokens <= 0 || estimatedTokens <= 0) return 0;
  return Math.min(1, stats.tokens / estimatedTokens);
}
