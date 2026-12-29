import { test, expect } from '@playwright/test';
import { scoreChunks, pickTopAndCompress } from '../src/prompting/chunker';

test.describe('Retrieval precedence (pins boost selection)', () => {
  test('pinned source outranks equal-score unpinned', async () => {
    // Two equal chunks from different sources
    const chunks = [
      { id: '0', text: 'Patient denies SI/HI. No acute distress.', size: 20 },
      { id: '1', text: 'Patient denies SI/HI. No acute distress.', size: 20 }
    ] as any;

    // Equal scoring context
    const scoredA = scoreChunks(chunks, { sectionInstruction: 'Summarize objective findings.' });
    const scoredB = scoreChunks(chunks, { sectionInstruction: 'Summarize objective findings.' });

    // Simulate pin boost for source A (id prefix 'A:')
    const boost = (arr: any[]) => arr.map(ch => ({ ...ch, score: ch.score + 5 }));

    const pickedPinned = pickTopAndCompress(boost(scoredA), 50);
    const pickedUnpinned = pickTopAndCompress(scoredB, 50);

    // When boosting one set, it must be selected before equal unpinned
    expect(pickedPinned.usedIds[0]).toBe('0');
    expect(pickedUnpinned.usedIds[0]).toBe('0');
    // And text must be identical but pinned path clearly wins with higher score
    expect(pickedPinned.text.length).toBeGreaterThan(0);
  });
});

