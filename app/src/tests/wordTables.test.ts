import { describe, expect, it } from 'vitest';
import { buildEffectiveAttachmentPages } from '../prompting/attachmentsContextBuilder';
import { MAX_PROMPT_TABLE_ROWS, measuresStore } from '../stores/measuresStore';

const attachment = (rows: string[][], headers: string[] = []) => ({
  id: 'a', name: 'report.docx', type: 'docx',
  text: { byPage: { 1: ['Results are below.', ...[headers, ...rows].filter(r => r.length).map(r => r.join(' | '))].join('\n') } },
  measures: { rows: [{ table_name: 'Table 1', headers, data: rows, page: 1 }] },
}) as any;

describe('Word tables in the draft prompt', () => {
  it('sends a full score table as data and does not repeat it in the text', () => {
    const rows = Array.from({ length: 25 }, (_, n) => [`Subtest number ${n + 1}`, String(n + 1), String(n + 31)]);
    const att = attachment(rows, ['Subtest', 'Scaled', 'Percentile']);
    expect(rows.length).toBeLessThanOrEqual(MAX_PROMPT_TABLE_ROWS);
    expect(measuresStore.shouldIncludeTableForPrompt(att.measures.rows[0])).toBe(true);
    expect(buildEffectiveAttachmentPages(att)[1]).toBe('Results are below.');
  });

  it('keeps the rows past the limit in the text', () => {
    const rows = Array.from({ length: MAX_PROMPT_TABLE_ROWS + 5 }, (_, n) => [`Subtest number ${n + 1}`, String(n + 1), String(n + 31)]);
    const text = buildEffectiveAttachmentPages(attachment(rows, ['Subtest', 'Scaled', 'Percentile']))[1];
    expect(text).toContain(`Subtest number ${MAX_PROMPT_TABLE_ROWS + 5} |`);
    expect(text).not.toContain('Subtest number 2 |');
  });

  it('keeps a table made of sentences, which is not sent as data', () => {
    const att = attachment([['Presenting concern: panic attacks at work since early May.', 'Client denies suicidal ideation, intent or plan today.']]);
    expect(measuresStore.shouldIncludeTableForPrompt(att.measures.rows[0])).toBe(false);
    expect(buildEffectiveAttachmentPages(att)[1]).toContain('denies suicidal ideation');
  });
});
