import { beforeEach, describe, expect, it } from 'vitest';
import { buildAttachmentContext, selectAttachmentsForContext } from '../prompting/attachmentsContextBuilder';
import { MAX_PROMPT_TABLE_ROWS, measuresStore } from '../stores/measuresStore';

// Invented data. Tables must follow the same choices as page text.
const table = (page: number, name: string, rows: string[][], extra = {}) => ({
  page, data_name: name, headers: ['Scale', 'Score', 'Percentile'], data: rows, confidence: 0.95, ...extra,
});
const PAGE1 = table(1, 'Memory battery', [['Verbal recall total', '92', '30'], ['Visual recall total', '101', '53']]);
const PAGE2 = table(2, 'Mood battery', [['Depression severity index', '71', '98'], ['Anxiety severity index', '64', '92']]);

const attachment = (over: Record<string, unknown> = {}) => ({
  id: 'a1', name: 'report.pdf', type: 'pdf', includeInContext: true, useWith: 'All Templates' as const, scope: 'note',
  excludedPages: [] as number[],
  measures: { rows: [PAGE1, PAGE2] as any[] },
  text: { byPage: { 1: 'Client completed testing without breaks.', 2: 'Client reported low mood.' } as Record<number, string> },
  ...over,
});

const tablesFor = (atts: ReturnType<typeof attachment>[]) => {
  const selected = selectAttachmentsForContext(atts, { templateKey: 'SOAP Note' });
  return measuresStore.generateMeasuresMarkdownForNote(
    'n1', selected.map(a => a.id), Object.fromEntries(selected.map(a => [a.id, a.excludedPages])),
  );
};

describe('tables follow the clinician’s attachment choices', () => {
  beforeEach(() => {
    measuresStore.clearAll();
    measuresStore.setMeasures('a1', [PAGE1, PAGE2] as any, 'n1');
  });

  it('sends tables from included pages', () => {
    expect(tablesFor([attachment()])).toContain('Verbal recall total');
    expect(tablesFor([attachment()])).toContain('Depression severity index');
  });

  it('leaves out tables on an excluded page', () => {
    const text = tablesFor([attachment({ excludedPages: [2] })]);
    expect(text).toContain('Verbal recall total');
    expect(text).not.toContain('Depression severity index');
  });

  it('drops headings carried over from an excluded page but keeps the rows', () => {
    const rest = table(2, 'Long battery', [['Delayed recall total', '88', '21']], { headers: ['Scale', 'Hidden heading', 'Percentile'], header_page: 1 });
    measuresStore.setMeasures('a1', [rest] as any, 'n1');
    const att = (excludedPages: number[]) => tablesFor([attachment({ excludedPages, measures: { rows: [rest] } })]);
    expect(att([])).toContain('Hidden heading');
    expect(att([1])).not.toContain('Hidden heading');
    expect(att([1])).toContain('Delayed recall total');
  });

  it('sends nothing, not even a heading, when every table page is excluded', () => {
    expect(tablesFor([attachment({ excludedPages: [1, 2] })])).toBe('');
  });

  it('leaves out tables from an unchecked attachment, even when it is the only one', () => {
    expect(tablesFor([attachment({ includeInContext: false })])).toBe('');
  });

  it('keeps page text that repeats a table on an excluded page', () => {
    const att = attachment({ excludedPages: [2], text: { byPage: { 1: 'Depression severity index 71 98', 2: 'x' } } });
    expect(buildAttachmentContext([att as any], { templateKey: 'SOAP Note' }).content).toContain('Depression severity index 71 98');
  });

  it('keeps page text for rows past the table limit, and drops it for rows that were sent', () => {
    const rows = Array.from({ length: MAX_PROMPT_TABLE_ROWS + 2 }, (_, i) => [`Subtest number N${i}x`, `${80 + i}`, `${10 + i}`]);
    const last = rows[rows.length - 1].join(' ');
    const long = table(1, 'Long battery', rows);
    const att = attachment({ measures: { rows: [long] }, text: { byPage: { 1: rows.map(r => r.join(' ')).join('\n') } } });
    const { content } = buildAttachmentContext([att as any], { templateKey: 'SOAP Note' });
    expect(content).toContain(last);
    expect(content).not.toContain('Subtest number N0x 80 10');
  });
});
