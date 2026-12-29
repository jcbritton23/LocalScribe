import { describe, expect, it } from 'vitest';
import { buildAllPagesFingerprints, filterTableDuplicatesFromText } from '../lib/text/deduplicateTableText';

// Invented data. A sentence is not a duplicate just because it names something in a table.
const tables = [{
  page: 1, data_name: 'Symptom scales', headers: ['Scale', 'T score', 'Range'],
  data: [
    ['Anxiety', '64', 'Elevated'],
    ['Depression', '71', 'Clinically significant'],
    ['Suicidal ideation', '40', 'Average'],
    ['Working Memory', '92', 'Average'],
  ],
}];
const filter = (text: string) => filterTableDuplicatesFromText(text, buildAllPagesFingerprints(tables, []));

describe('table duplicate filter', () => {
  it.each([
    'Client reports anxiety most mornings before work.',
    'Client denied suicidal ideation, intent or plan.',
    'Depression began after the move in 2021.',
    'Mother was hospitalized for depression twice.',
    'Average sleep is 4 hours.',
    'Working memory was hard to judge because of noise.',
    'No anxiety today.',
    'Denies suicidal ideation',
    'Suicidal ideation: denied',
    'Name | Relationship | Phone',
    'Client  denied  suicidal ideation',
    '45',
  ])('keeps the sentence: %s', line => {
    expect(filter(line)).toBe(line);
  });

  it.each([
    'Anxiety 64 Elevated',
    'Depression   71   Clinically significant',
    'Suicidal ideation 40 Average',
    'Working Memory 92 Average',
    'Clinically significant',
    '| Anxiety | 64 | Elevated |',
    'Scale T score Range',
    'Symptom scales',
  ])('drops the table row: %s', line => {
    expect(filter(line).trim()).toBe('');
  });

  it('keeps the end of a sentence that wraps onto a line matching a table cell', () => {
    const text = 'During the interview the client denied any\nsuicidal ideation';
    expect(filter(text)).toBe(text);
  });

  it('changes nothing when no table was found', () => {
    const text = 'Medication | Dose | Time\nSertraline | 50 mg | Morning';
    expect(filterTableDuplicatesFromText(text, new Set())).toBe(text);
  });
});
