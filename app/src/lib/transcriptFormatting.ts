export interface TranscriptSegmentLike {
  start: number;
  end: number;
  text: string;
}

export function sanitizeWhisperDebugArtifacts(input: string): string {
  const raw = (input || '').trim();
  if (!raw) return '';

  const segmentTextMatches = [...raw.matchAll(/text=([\s\S]*?)(?=,\s*probability=|$)/g)];
  if (segmentTextMatches.length > 0) {
    return segmentTextMatches
      .map((m) => (m[1] || '').trim())
      .filter(Boolean)
      .join(' ')
      .trim();
  }

  return raw
    .replace(/t0=\s*-?\d+/g, '')
    .replace(/t1=\s*-?\d+/g, '')
    .replace(/probability=\s*[^,\s]+/g, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

export function formatAudioTranscript(rawText: string, segments?: TranscriptSegmentLike[]): string {
  let fullText: string;
  const sanitizedRawText = sanitizeWhisperDebugArtifacts(rawText);

  if (sanitizedRawText) {
    fullText = sanitizedRawText;
  } else if (Array.isArray(segments) && segments.length > 0) {
    fullText = segments
      .map((s) => sanitizeWhisperDebugArtifacts((s?.text || '').trim()))
      .filter(Boolean)
      .join(' ');
  } else {
    fullText = sanitizedRawText;
  }

  if (!fullText.trim()) {
    return rawText;
  }

  const normalized = fullText
    .replace(/\s*\n+\s*/g, ' ')
    .replace(/[ \t]+/g, ' ')
    .replace(/\s+([.,!?;:])/g, '$1')
    .trim();

  const sentenceChunks = normalized
    .replace(/([.!?])\s+(?=[A-Z0-9])/g, '$1\n')
    .split('\n')
    .map((s) => s.trim())
    .filter(Boolean);

  if (sentenceChunks.length < 2) return normalized;

  const paragraphs: string[] = [];
  let bucket: string[] = [];
  let bucketChars = 0;

  for (let i = 0; i < sentenceChunks.length; i += 1) {
    const sentence = sentenceChunks[i];
    bucket.push(sentence);
    bucketChars += sentence.length;

    const isQuestionBoundary = /[?]$/.test(sentence) && i < sentenceChunks.length - 1;
    const enoughSentences = bucket.length >= 3;
    const longEnough = bucketChars >= 260;
    const tooLong = bucketChars >= 420 || bucket.length >= 5;

    if (tooLong || (enoughSentences && (longEnough || isQuestionBoundary))) {
      paragraphs.push(bucket.join(' '));
      bucket = [];
      bucketChars = 0;
    }
  }

  if (bucket.length) {
    paragraphs.push(bucket.join(' '));
  }

  return paragraphs.join('\n\n').trim();
}
