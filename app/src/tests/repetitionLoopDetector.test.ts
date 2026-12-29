import {
  detectRepeatedBlockLoop,
  detectRepeatedLineWindowLoop,
  detectRepeatedParagraphLoop,
  detectRepeatedSentenceLoop,
} from '../prompting/repetitionLoopDetector';

const longParagraph = [
  'The client described a stable week and reviewed coping strategies used between sessions.',
  'The clinician reflected the reported progress and documented the next planned follow-up.',
].join(' ');

const longSentence = 'The client reviewed current goals with the clinician and described several coping strategies that remained helpful between visits.';

const detectAnyLoop = (text: string) => detectRepeatedBlockLoop(text, {
  minBlockChars: 100,
  maxBlockChars: 1200,
  minRepeats: 3,
}) || detectRepeatedParagraphLoop(text, {
  minChars: 100,
  minRepeats: 3,
}) || detectRepeatedLineWindowLoop(text, {
  minWindowLines: 1,
  maxWindowLines: 5,
  minWindowChars: 80,
  minRepeats: 3,
}) || detectRepeatedSentenceLoop(text, {
  minChars: 100,
  minRepeats: 3,
});

describe('repetition loop detection', () => {
  it('does not flag the same paragraph when it appears in separate report sections', () => {
    const text = [
      `## Background\n\n${longParagraph}`,
      `## Progress\n\n${longParagraph}`,
      `## Plan\n\n${longParagraph}`,
      `## Follow-up\n\n${longParagraph}`,
    ].join('\n\n');

    expect(detectAnyLoop(text)).toBeNull();
  });

  it('still flags a paragraph repeated contiguously', () => {
    const text = [longParagraph, longParagraph, longParagraph].join('\n\n');

    expect(detectRepeatedParagraphLoop(text, { minChars: 100, minRepeats: 3 })).toEqual({
      kind: 'paragraph',
      repeats: 3,
      blockLength: longParagraph.length,
    });
  });

  it('does not flag the same long sentence when unique section text separates it', () => {
    const text = [
      longSentence,
      'Background details were documented separately.',
      longSentence,
      'Progress details were documented separately.',
      longSentence,
      'Planning details were documented separately.',
    ].join(' ');

    expect(detectAnyLoop(text)).toBeNull();
  });

  it('still flags a long sentence repeated contiguously', () => {
    const text = [longSentence, longSentence, longSentence].join(' ');

    expect(detectRepeatedSentenceLoop(text, { minChars: 100, minRepeats: 3 })).toEqual({
      kind: 'sentence',
      repeats: 3,
      blockLength: longSentence.length - 1,
    });
  });

  it('keeps exact contiguous block detection active', () => {
    const block = `${longParagraph}\n`;
    const signal = detectRepeatedBlockLoop(block.repeat(3), {
      minBlockChars: 100,
      maxBlockChars: 1200,
      minRepeats: 3,
    });

    expect(signal?.kind).toBe('block');
    expect(signal?.repeats).toBeGreaterThanOrEqual(3);
  });
});

