import { describe, expect, it, vi } from 'vitest';

import testLibraryData from '../data/test_reference_library.json';
import defaultTerminology from '../data/default_terminology_library.json';
import { buildDefinitionsBlockFromText } from '../prompting/definitionsBuilder';
import { buildTestContextSection, type DetectedTest } from '../prompting/testLookup';
import { loadTerminologyLibrary } from '../services/referenceLibrariesService';

vi.mock('../services/referenceLibrariesService', () => {
  return {
    loadTerminologyLibrary: vi.fn(async () => defaultTerminology)
  };
});

vi.mock('../services/psychTestsLibraryService', () => {
  return {
    loadEffectivePsychTestsLibrary: vi.fn(async () => testLibraryData)
  };
});

const mockedLoadTerminologyLibrary = vi.mocked(loadTerminologyLibrary);

describe('buildDefinitionsBlockFromText', () => {
  it('injects score interpretation guide when tests appear in measures text', async () => {
    const authorNotes = '16-year-old male. Referred for evaluation.';
    const measuresText = 'Testing completed included WAIS-V and MMPI-A-RF.';

    const built = await buildDefinitionsBlockFromText(authorNotes, measuresText);

    expect(built.definitionsText).toContain('# SCORE INTERPRETATION GUIDE');
    expect(built.definitionsText).toContain('## Standard Scores');
    expect(built.definitionsText).toContain('## T-Scores');
  });

  it('prefers structured scoreTypes over scoring text heuristics', () => {
    const detected: DetectedTest[] = [
      {
        testKey: 'EXAMPLE',
        category: 'example',
        matchedPattern: 'EXAMPLE',
        isFuzzyMatch: false,
        metadata: {
          name: 'Example Instrument',
          aliases: ['EXAMPLE'],
          description: 'Example',
          indices: {},
          subtests: {},
          scoring: {}, // intentionally unhelpful
          scoreTypes: ['standard', 'tscore']
        }
      }
    ];

    const ctx = buildTestContextSection(detected);
    expect(ctx).toContain('## Standard Scores');
    expect(ctx).toContain('## T-Scores');
  });

  it('matches the preferred term itself when an explanation is present', async () => {
    mockedLoadTerminologyLibrary.mockResolvedValueOnce({
      terminology: [
        {
          id: 'coreg_music',
          aliases: ['coreg'],
          canonical: 'Co-regulation through music',
          definition: 'Use therapist-led musical pacing to support regulation.'
        }
      ]
    } as any);

    const built = await buildDefinitionsBlockFromText(
      'Co-regulation through music was used to support regulation in session.',
      undefined,
      { includePsychTests: false }
    );

    expect(built.definitionsText).toContain('Co-regulation through music. Use therapist-led musical pacing to support regulation.');
  });

  it('keeps alias-only entries as shorthand expansion only', async () => {
    mockedLoadTerminologyLibrary.mockResolvedValue({
      terminology: [
        {
          id: 'music_therapy',
          aliases: ['MT'],
          canonical: 'Music Therapy'
        }
      ]
    } as any);

    const fullTermOnly = await buildDefinitionsBlockFromText(
      'Music Therapy interventions supported engagement.',
      undefined,
      { includePsychTests: false }
    );
    expect(fullTermOnly.definitionsText).toBe('');

    const aliasMatch = await buildDefinitionsBlockFromText(
      'MT interventions supported engagement.',
      undefined,
      { includePsychTests: false }
    );
    expect(aliasMatch.definitionsText).toContain('MT = Music Therapy');
  });

  it('supports explanation entries that rely on the preferred term without aliases', async () => {
    mockedLoadTerminologyLibrary.mockResolvedValueOnce({
      terminology: [
        {
          id: 'balance_training',
          aliases: [],
          canonical: 'Balance training',
          definition: 'Activities designed to improve postural stability and fall safety.'
        }
      ]
    } as any);

    const built = await buildDefinitionsBlockFromText(
      'Balance training focused on postural control and safety today.',
      undefined,
      { includePsychTests: false }
    );

    expect(built.definitionsText).toContain('Balance training. Activities designed to improve postural stability and fall safety.');
  });
});
