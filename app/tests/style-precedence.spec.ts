import { test, expect } from '@playwright/test';
import { buildPrompt } from '../src/prompting/buildPrompt';

test.describe('Style precedence and guardrails', () => {
  test('style card and instruction override are preserved in prompt constraints', async () => {
    const env = buildPrompt({
      templateKey: 'SOAP Note',
      sectionKey: 'Assessment',
      styleCard: { name: 'Direct', sliders: { tone: 70 }, customText: 'Avoid hedging; be direct.' },
      instructionOverride: 'Focus on differential diagnosis and next steps.'
    } as any);

    expect(env.instruction).toContain('Generate a clinical note');
    expect(env.constraints?.style).toBeDefined();
    expect((env.constraints as any)?.style?.customText).toContain('Avoid hedging; be direct.');
    expect((env.constraints as any)?.instruction).toContain('Focus on differential diagnosis');
  });
});

