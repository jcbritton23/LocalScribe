import { afterEach, describe, expect, it, vi } from 'vitest';
vi.mock('../stores/notesStore', () => ({ notesStore: { notes: [] } }));
vi.mock('../stores/templateStore', () => ({ templateStore: { getTemplateByKey: vi.fn() } }));
import { generationQueueStore } from '../stores/generationQueueStore';
import { GenerationThinkingStore } from '../stores/generationThinkingStore';
import { hasGenerationActivity } from '../utils/jobProgress';
import { templateUsesThinking } from '../templates/types';
import { resolveGenerationMaxTokens } from '../lib/stability';

afterEach(() => vi.useRealTimers());

describe('thinking integration', () => {
  it('counts reasoning as live activity without mixing it into draft text or output metrics', () => {
    vi.useFakeTimers();
    vi.setSystemTime(1000);
    const runId = 'thinking-activity-regression';
    generationQueueStore.recordReasoningToken(runId, 'Synthetic reasoning');
    const stats = generationQueueStore.getStreamStats(runId)!;
    expect(hasGenerationActivity(stats)).toBe(true);
    expect(stats.tokens).toBe(0);
    expect(stats.firstTokenAt).toBeUndefined();
    expect(generationQueueStore.getStreamText(runId)).toBe('');
    vi.setSystemTime(100000);
    generationQueueStore.recordReasoningToken(runId, 'Still reasoning');
    expect(stats.lastAt).toBe(100000);
    vi.setSystemTime(101000);
    generationQueueStore.recordStreamToken(runId, 'Final draft');
    expect(stats.firstTokenAt).toBe(101000);
    expect(generationQueueStore.getStreamText(runId)).toBe('Final draft');
  });

  it('uses report defaults but honors explicit overrides in either category', () => {
    expect(templateUsesThinking({ category: 'Reports' })).toBe(true);
    expect(templateUsesThinking({ category: 'Notes' })).toBe(false);
    expect(templateUsesThinking({ category: 'Reports', thinkingEnabled: false })).toBe(false);
    expect(templateUsesThinking({ category: 'Notes', thinkingEnabled: true })).toBe(true);
    expect(templateUsesThinking(undefined)).toBe(false);
  });

  it.each([
    [{ category: 'Reports' as const }, 16384],
    [{ category: 'Reports' as const, thinkingEnabled: false }, 8192],
    [{ category: 'Notes' as const }, 8192],
    [{ category: 'Notes' as const, thinkingEnabled: true }, 16384],
  ])('uses the effective template setting for the actual request allowance: %o', (template, expected) => {
    expect(resolveGenerationMaxTokens(8192, 24576, templateUsesThinking(template), {
      contextTokens: 32768, promptTokens: 5000,
    })).toBe(expected);
  });

  it('fits the combined allowance into a smaller loaded context and enforces ordinary stability caps', () => {
    const context = { contextTokens: 16384, promptTokens: 6000 };
    const budget = resolveGenerationMaxTokens(12288, 24576, true, context);
    expect(budget).toBeLessThan(12288);
    expect(budget + Math.ceil(context.promptTokens * 1.15) + 512).toBeLessThanOrEqual(context.contextTokens);
    expect(resolveGenerationMaxTokens(8192, 6144, false)).toBe(6144);
    expect(() => resolveGenerationMaxTokens(8192, 16384, true, {
      contextTokens: 8192, promptTokens: 8000,
    })).toThrow('Shorten the source material');
  });

  it('routes traces by run and clears replaced or deleted versions', () => {
    const store = new GenerationThinkingStore();
    store.start('note-a', 'v1', 'run-a');
    store.start('note-b', 'v2', 'run-b');
    store.append('run-b', 'B');
    store.append('run-a', 'A');
    expect(store.get('note-a', 'v1')?.text).toBe('A');
    expect(store.get('note-b', 'v2')?.text).toBe('B');
    store.start('note-a', 'v1', 'replacement', false);
    store.append('run-a', 'Late old token');
    store.append('replacement', 'Ignored for disabled thinking');
    expect(store.get('note-a', 'v1')?.text).toBe('');
    store.retainVersions('note-b', []);
    expect(store.get('note-b', 'v2')).toBeUndefined();
  });

  it('bounds session trace size and count', () => {
    const store = new GenerationThinkingStore();
    store.start('n', 'v', 'r');
    store.append('r', 'x'.repeat(70000));
    expect(store.get('n', 'v')?.text.length).toBe(65536);
    expect(store.get('n', 'v')?.truncated).toBe(true);
    for (let i = 0; i < 33; i++) store.start('n', `v${i}`, `r${i}`);
    expect(store.traces.length).toBe(32);
    store.clearNote('n');
    expect(store.traces).toHaveLength(0);
  });
});
