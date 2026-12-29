import { convertCsvSectionsToMarkdownTables } from '../lib/text/csvTables';

describe('convertCsvSectionsToMarkdownTables', () => {
  it('does not convert recommendation lists into score tables', () => {
    const input = `## Findings

1. ADHD, Predominantly Inattentive Presentation, moderate severity.
2. Depressive Disorder, Unspecified.

## Recommendations
1. Begin behavioral activation therapy to address depressive symptoms.
2. Provide academic accommodations including extended time (1.5x).
3. Schedule a follow-up re-evaluation in 2-3 years as needed.`;

    const result = convertCsvSectionsToMarkdownTables(input);

    expect(result).not.toContain('| Test | Measure | Value |');
    expect(result).toContain('## Recommendations');
    expect(result).toContain('1. Begin behavioral activation therapy');
    expect(result).toContain('2. Provide academic accommodations');
  });

  it('does not invent a generic table from narrative family-history style text', () => {
    const input = `Assessment
Mother
the family member (deceased that date from complications of breast cancer; treated at the clinic). History of major depressive disorder, treated by the provider from 2008-2025.

Assessment
Father
the family member, age 68, retired, resides at the home address, the area. Reported history of alcohol use disorder.
`;

    const result = convertCsvSectionsToMarkdownTables(input);

    expect(result).not.toContain('| Test | Measure | Value |');
    expect(result).not.toContain('| Assessment |');
    expect(result).toContain('History of major depressive disorder');
    expect(result).toContain('Reported history of alcohol use disorder');
  });

  it('converts tab-delimited tables with explicit headers', () => {
    const input = `Test\tMeasure\tValue
WISC-V\tFSIQ\t102 (55th percentile)
WISC-V\tWorking Memory Index\t75 (5th percentile)
WISC-V\tProcessing Speed Index\t70 (2nd percentile)
`;

    const result = convertCsvSectionsToMarkdownTables(input);

    expect(result).toContain('| Test | Measure | Value |');
    expect(result).toContain('| WISC-V | FSIQ | 102 (55th percentile) |');
    expect(result).toContain('| WISC-V | Processing Speed Index | 70 (2nd percentile) |');
  });

  it('converts aligned-column tables with explicit header separators', () => {
    const input = `Measure            Score    Range
-----------------  -------  -----------
PHQ-9              12       Moderate
GAD-7              8        Mild
WHODAS 2.0         24       Elevated`;

    const result = convertCsvSectionsToMarkdownTables(input);

    expect(result).toContain('| Measure | Score | Range |');
    expect(result).toContain('| PHQ-9 | 12 | Moderate |');
    expect(result).toContain('| WHODAS 2.0 | 24 | Elevated |');
  });
});

