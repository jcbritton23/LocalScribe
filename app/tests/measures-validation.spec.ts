import { test, expect } from '@playwright/test';
import { ValidationService } from '../src/services/validationService';
import { templateStore } from '../src/stores/templateStore';
import type { MeasuresResult } from '../src/types/measures';

test.describe('Measures Validation', () => {
  const originalGetTemplateByKey = templateStore.getTemplateByKey.bind(templateStore);
  const originalFetch = globalThis.fetch;

  test.beforeEach(() => {
    (templateStore as any).getTemplateByKey = (templateKey: string) => {
      if (templateKey === 'SOAP Note') return { needsMeasures: true };
      return { needsMeasures: false };
    };

    globalThis.fetch = (async () =>
      ({
        ok: false,
        statusText: 'not available in playwright-node test',
        json: async () => ({}),
      } as any)) as typeof fetch;
  });

  test.afterEach(() => {
    (templateStore as any).getTemplateByKey = originalGetTemplateByKey;
    globalThis.fetch = originalFetch;
  });

  test('should return issues status when template requires measures but none are present', async () => {
    const draft = `Subjective:
Patient reports severe headache that started this morning and has been constant throughout the day.

Objective:
Vital signs are normal. Physical exam shows no focal neurological deficits. Patient appears in mild distress.

Assessment:
Primary diagnosis is tension headache. Differential diagnosis includes migraine and cluster headache.

Plan:
Prescribe ibuprofen 600mg every 8 hours as needed for pain. Follow up in 1 week if symptoms persist.`;
    const templateKey = 'SOAP Note'; // This template now requires measures

    const result = await ValidationService.validateContent(draft, templateKey);

    expect(result.status).toBe('issues');
    expect(result.measuresValidation).toBeDefined();
    expect(result.measuresValidation?.hasMeasures).toBe(false);
  });

  test('should return ready status when template requires measures and measures are present', async () => {
    const draft = `Subjective:
Patient reports severe headache that started this morning and has been constant throughout the day.

Objective:
Vital signs are normal. Physical exam shows no focal neurological deficits. Patient appears in mild distress.

Assessment:
Primary diagnosis is tension headache. Differential diagnosis includes migraine and cluster headache.

Plan:
Prescribe ibuprofen 600mg every 8 hours as needed for pain. Follow up in 1 week if symptoms persist.`;
    const templateKey = 'SOAP Note';

    // Mock measures data
    const mockMeasuresResult: MeasuresResult = {
      rows: [
        {
          instrument: 'PHQ-9',
          subscale: 'Total',
          scoreType: 'raw',
          value: 12,
          unit: 'score',
          confidence: 'high'
        }
      ],
      computedAt: new Date().toISOString()
    };

    const result = await ValidationService.validateContent(draft, templateKey, undefined, mockMeasuresResult);

    expect(result.status).toBe('ready');
    expect(result.measuresValidation).toBeDefined();
    expect(result.measuresValidation?.hasMeasures).toBe(true);
    expect(result.measuresValidation?.presentSubscales).toContain('Total');
  });

  test('should not include measures validation when template does not require measures', async () => {
    const draft = 'This is free text content without specific sections.';
    const templateKey = 'Free Text'; // This template does not require measures

    const result = await ValidationService.validateContent(draft, templateKey);

    expect(result.status).toBe('ready');
    expect(result.measuresValidation).toBeUndefined();
  });

  test('should extract subscale information from measures data', async () => {
    const draft = `Subjective:
Patient reports feeling anxious and worried for the past several weeks with difficulty sleeping and concentrating.

Objective:
Patient appears anxious with fidgeting and rapid speech. Vital signs show mild tachycardia but otherwise normal.

Assessment:
Generalized anxiety disorder with moderate symptoms. PHQ-9 and GAD-7 scores indicate significant impairment.

Plan:
Start sertraline 50mg daily and refer to cognitive behavioral therapy. Follow up in 2 weeks to assess response.`;
    const templateKey = 'SOAP Note';

    const mockMeasuresResult: MeasuresResult = {
      rows: [
        {
          instrument: 'GAD-7',
          subscale: 'Total',
          scoreType: 'raw',
          value: 15,
          unit: 'score',
          confidence: 'high'
        },
        {
          instrument: 'PHQ-9',
          subscale: 'Depression',
          scoreType: 'raw',
          value: 8,
          unit: 'score',
          confidence: 'high'
        }
      ],
      computedAt: new Date().toISOString()
    };

    const result = await ValidationService.validateContent(draft, templateKey, undefined, mockMeasuresResult);

    expect(result.status).toBe('ready');
    expect(result.measuresValidation?.hasMeasures).toBe(true);
    expect(result.measuresValidation?.presentSubscales).toContain('Total');
    expect(result.measuresValidation?.presentSubscales).toContain('Depression');
  });

  test('should handle empty measures result gracefully', async () => {
    const draft = `Subjective:
Patient reports severe headache that started this morning and has been constant throughout the day.

Objective:
Vital signs are normal. Physical exam shows no focal neurological deficits. Patient appears in mild distress.

Assessment:
Primary diagnosis is tension headache. Differential diagnosis includes migraine and cluster headache.

Plan:
Prescribe ibuprofen 600mg every 8 hours as needed for pain. Follow up in 1 week if symptoms persist.`;
    const templateKey = 'SOAP Note';

    const emptyMeasuresResult: MeasuresResult = {
      rows: [],
      computedAt: new Date().toISOString()
    };

    const result = await ValidationService.validateContent(draft, templateKey, undefined, emptyMeasuresResult);

    expect(result.status).toBe('issues');
    expect(result.measuresValidation?.hasMeasures).toBe(false);
    expect(result.measuresValidation?.presentSubscales).toHaveLength(0);
  });
});
