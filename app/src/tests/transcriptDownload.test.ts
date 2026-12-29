import { describe, expect, it } from 'vitest';
import {
  buildTranscriptDownloadFilename,
  normalizeTranscriptForDownload,
} from '../utils/transcriptDownload';

describe('transcript downloads', () => {
  it('uses the original recording name with a txt extension', () => {
    expect(buildTranscriptDownloadFilename('mock intake.webm')).toBe('mock intake.txt');
    expect(buildTranscriptDownloadFilename('Session Recording 2 - Aug 31, 2026.txt'))
      .toBe('Session Recording 2 - Aug 31, 2026.txt');
  });

  it('removes filename characters that are invalid on Windows', () => {
    expect(buildTranscriptDownloadFilename('intake: follow-up?.m4a')).toBe('intake- follow-up-.txt');
  });

  it('normalizes line endings and writes one trailing newline', () => {
    expect(normalizeTranscriptForDownload('  First line\r\nSecond line  '))
      .toBe('First line\nSecond line\n');
    expect(normalizeTranscriptForDownload('   ')).toBe('');
  });
});

