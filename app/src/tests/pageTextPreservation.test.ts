import { describe, expect, it } from 'vitest';
import { normalizePageText } from '../lib/text/factsFormat';

// Synthetic text only. Viewing an attachment must never delete clinical content.
const LINES = [
  'Test Results: Full Scale IQ 98, Working Memory 85.',
  'Research classroom observation completed 3/2.',
  'Parent will mail the consent form.',
  'Client DENIES SI and has no plan.',
  'WISC-V FSIQ VCI PSI summary follows.',
  'NO SUICIDAL IDEATION reported.',
  'Seen at 3:00 PM for developmental history.',
  '85 | Low Average | 16th percentile',
  'Email contact a@example.com and b@example.com on file.',
];

describe('normalizePageText keeps clinical content', () => {
  it.each(LINES)('keeps every word of: %s', (line) => {
    const out = normalizePageText(`Intro sentence for the page.\n\n${line}\n\nClosing sentence for the page.`);
    for (const word of line.split(/\s+/)) expect(out).toContain(word);
  });
  it('keeps repeated short answers', () => {
    expect(normalizePageText('Sleep problems?\n\nDenies.\n\nAppetite change?\n\nDenies.').match(/Denies\./g)).toHaveLength(2);
  });
  it('still joins a word hyphenated across lines, but keeps ranges and scores', () => {
    expect(normalizePageText('The client reported a depres-\nsive episode.')).toContain('depressive');
    expect(normalizePageText('Score range 10-\n12 weekly.')).toMatch(/10-\s*12/);
  });
});
