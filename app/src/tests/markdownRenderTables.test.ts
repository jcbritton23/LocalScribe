import { normalizeMarkdown, renderMarkdownToHtml } from '../lib/text/markdownRender';

describe('markdown table normalization', () => {
  it('repairs lightly malformed pipe tables without outer pipes', () => {
    const input = `# Assessment Scores

Index | Standard Score | Descriptor
:--- | :--- | :---
FSIQ | 98 | Average
VCI | 108 | High Average`;

    const html = renderMarkdownToHtml(input);

    expect(html).toContain('<table>');
    expect(html).toContain('<th style="text-align:left">Index</th>');
    expect(html).toContain('<td style="text-align:left">98</td>');
    expect(html).toContain('<td style="text-align:left">High Average</td>');
  });

  it('renders aligned-column tables from explicit headers instead of generic fallback tables', () => {
    const input = `Measure            Score    Range
-----------------  -------  -----------
PHQ-9              12       Moderate
GAD-7              8        Mild`;

    const html = renderMarkdownToHtml(input);

    expect(html).toContain('<div class="output-table-scroll"><table>');
    expect(html).toContain('<th>Measure</th>');
    expect(html).toContain('<td>12</td>');
    expect(html).toContain('<td>Moderate</td>');
  });

  it('does not force list items with pipes into tables', () => {
    const input = `## Recommendations

1. School Supports | Consider 504 Plan | Review in 6 weeks
| --- | --- | --- |
| Family Support | Weekly check-in | Coordinate with school |`;

    const normalized = normalizeMarkdown(input);
    const html = renderMarkdownToHtml(input);

    expect(normalized).toContain('1. School Supports, Consider 504 Plan, Review in 6 weeks');
    expect(html).not.toContain('<table>');
    expect(html).toContain('<ol>');
  });

  it('keeps note text outside a repaired table block', () => {
    const input = `Index | Score | Descriptor
--- | --- | ---
FSIQ | 98 | Average
VCI | 108 | High Average
**Note:** Percentile data were not provided.`;

    const html = renderMarkdownToHtml(input);

    expect(html).toContain('<table>');
    expect(html).toContain('<p><strong>Note:</strong> Percentile data were not provided.</p>');
  });

  it('keeps narrative family-history content out of synthetic tables', () => {
    const input = `Assessment
Mother
the family member (deceased that date from complications of breast cancer; treated at the clinic). History of major depressive disorder, treated by the provider from 2008-2025.

Assessment
Father
the family member, age 68, retired, resides at the home address, the area. Reported history of alcohol use disorder.`;

    const html = renderMarkdownToHtml(input);

    expect(html).not.toContain('<table>');
    expect(html).toContain('History of major depressive disorder');
    expect(html).toContain('Reported history of alcohol use disorder');
  });

  it('wraps rendered tables in a local scroll container', () => {
    const input = `| Measure | Score |
| --- | --- |
| PHQ-9 | 12 |`;

    const html = renderMarkdownToHtml(input);

    expect(html).toContain('<div class="output-table-scroll"><table>');
  });

  it('decodes repeated html entities before rendering', () => {
    const input = 'Patient&amp;#x2019;s mood is improving&amp;nbsp;today.';

    const html = renderMarkdownToHtml(input);

    expect(html).toContain('<p>Patient’s mood is improving today.</p>');
  });

  it('normalizes invisible first-line prefix so the first heading still renders as a heading', () => {
    const input = `\u200B## Assessment

- first bullet
- second bullet

| Measure | Score |
| --- | --- |
| PHQ-9 | 12 |

## Plan

Follow up in 2 weeks.`;

    const normalized = normalizeMarkdown(input);
    const html = renderMarkdownToHtml(input);

    expect(normalized.startsWith('## Assessment')).toBe(true);
    expect(html).toContain('<h2>Assessment</h2>');
    expect(html).toContain('<ul>');
    expect(html).toContain('<div class="output-table-scroll"><table>');
    expect(html).toContain('<h2>Plan</h2>');
  });
});
