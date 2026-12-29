export type RepetitionLoopKind = 'block' | 'paragraph' | 'line-window' | 'sentence';

export interface RepetitionLoopSignal {
  kind: RepetitionLoopKind;
  repeats: number;
  blockLength: number;
}

function normalizeRepeatText(text: string): string {
  return (text || '').replace(/\s+/g, ' ').trim();
}

function normalizeLoopLine(text: string): string {
  return (text || '')
    .replace(/\u2019/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/\s+/g, ' ')
    .replace(/[.,"'`;:!?]+$/g, '')
    .trim()
    .toLowerCase();
}

function selectBetterSignal(
  current: RepetitionLoopSignal | null,
  candidate: RepetitionLoopSignal,
): RepetitionLoopSignal {
  if (!current) return candidate;
  if (candidate.repeats > current.repeats) return candidate;
  if (candidate.repeats === current.repeats && candidate.blockLength > current.blockLength) {
    return candidate;
  }
  return current;
}

export function detectRepeatedBlockLoop(
  text: string,
  options: { minBlockChars?: number; maxBlockChars?: number; minRepeats?: number } = {},
): RepetitionLoopSignal | null {
  const minBlockChars = options.minBlockChars ?? 100;
  const maxBlockChars = options.maxBlockChars ?? 1200;
  const minRepeats = options.minRepeats ?? 3;

  const src = (text || '').replace(/\r\n/g, '\n');
  if (!src || src.length < minBlockChars * minRepeats) return null;

  // A runaway decode repeats the same block contiguously. Repetition across
  // separate report sections is valid clinical structure and must not match.
  const pattern = new RegExp(`([\\s\\S]{${minBlockChars},${maxBlockChars}}?)\\1{${minRepeats - 1},}`, 'g');
  let best: RepetitionLoopSignal | null = null;
  let match: RegExpExecArray | null;

  while ((match = pattern.exec(src)) !== null) {
    const block = match[1] || '';
    if (!block.trim()) continue;

    const alphaCount = (block.match(/[A-Za-z]/g) || []).length;
    if (alphaCount < 30) continue;

    const repeated = match[0] || '';
    const repeats = Math.floor(repeated.length / block.length);
    if (repeats < minRepeats) continue;

    best = selectBetterSignal(best, {
      kind: 'block',
      repeats,
      blockLength: block.length,
    });
  }

  return best;
}

export function detectRepeatedParagraphLoop(
  text: string,
  options: { minChars?: number; minRepeats?: number } = {},
): RepetitionLoopSignal | null {
  const minChars = options.minChars ?? 100;
  const minRepeats = options.minRepeats ?? 3;
  const paragraphs = (text || '')
    .replace(/\r\n/g, '\n')
    .split(/\n{2,}/)
    .map(normalizeRepeatText)
    .filter(Boolean);
  if (paragraphs.length < minRepeats) return null;

  let best: RepetitionLoopSignal | null = null;
  for (let start = 0; start < paragraphs.length; start++) {
    const paragraph = paragraphs[start];
    if (paragraph.length < minChars) continue;

    let repeats = 1;
    while (start + repeats < paragraphs.length && paragraphs[start + repeats] === paragraph) {
      repeats += 1;
    }
    if (repeats < minRepeats) continue;

    best = selectBetterSignal(best, {
      kind: 'paragraph',
      repeats,
      blockLength: paragraph.length,
    });
    start += repeats - 1;
  }

  return best;
}

export function detectRepeatedLineWindowLoop(
  text: string,
  options: { minWindowLines?: number; maxWindowLines?: number; minRepeats?: number; minWindowChars?: number } = {},
): RepetitionLoopSignal | null {
  const minWindowLines = options.minWindowLines ?? 1;
  const maxWindowLines = options.maxWindowLines ?? 5;
  const minRepeats = options.minRepeats ?? 3;
  const minWindowChars = options.minWindowChars ?? 80;

  const lines = (text || '')
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map(normalizeLoopLine)
    .filter(Boolean);
  if (lines.length < minWindowLines * minRepeats) return null;

  let best: RepetitionLoopSignal | null = null;

  for (let window = minWindowLines; window <= maxWindowLines; window++) {
    if (lines.length < window * minRepeats) break;
    for (let start = 0; start <= lines.length - window; start++) {
      const unit = lines.slice(start, start + window).join('\n');
      if (unit.length < minWindowChars) continue;

      let repeats = 1;
      let cursor = start + window;
      while (cursor + window <= lines.length) {
        const next = lines.slice(cursor, cursor + window).join('\n');
        if (next !== unit) break;
        repeats += 1;
        cursor += window;
      }
      if (repeats < minRepeats) continue;

      best = selectBetterSignal(best, {
        kind: 'line-window',
        repeats,
        blockLength: unit.length,
      });
    }
  }

  return best;
}

export function detectRepeatedSentenceLoop(
  text: string,
  options: { minChars?: number; minRepeats?: number } = {},
): RepetitionLoopSignal | null {
  const minChars = options.minChars ?? 110;
  const minRepeats = options.minRepeats ?? 3;
  const sentences = (text || '')
    .replace(/\r\n/g, '\n')
    .split(/(?<=[.!?])\s+(?=[A-Z])/)
    .map(normalizeLoopLine)
    .filter(Boolean);
  if (sentences.length < minRepeats) return null;

  let best: RepetitionLoopSignal | null = null;
  for (let start = 0; start < sentences.length; start++) {
    const sentence = sentences[start];
    if (sentence.length < minChars) continue;

    let repeats = 1;
    while (start + repeats < sentences.length && sentences[start + repeats] === sentence) {
      repeats += 1;
    }
    if (repeats < minRepeats) continue;

    best = selectBetterSignal(best, {
      kind: 'sentence',
      repeats,
      blockLength: sentence.length,
    });
    start += repeats - 1;
  }

  return best;
}

