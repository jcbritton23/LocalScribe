import { describe, expect, it } from 'vitest';
import { buildV2StyleBlock } from '../prompting/styleCompiler';
import { useStyleCardsStore } from '../stores/styleCardsStore';

describe('writing style presets', () => {
  const presets = useStyleCardsStore().presetStyleCards;

  it('starts with Standard, the default', () => {
    expect(presets.map(card => card.name)).toEqual(['Standard', 'Concise', 'Detailed', 'Clinical (Technical)']);
  });

  it('gives the model different instructions for every preset', () => {
    const blocks = presets.map(card => buildV2StyleBlock({ ...card.dimensions }, { ...card.enabled } as any));
    expect(new Set(blocks).size).toBe(presets.length);
    expect(blocks[1]).toContain('Keep sections concise');
    expect(blocks[2]).toContain('Use fuller clinical synthesis');
  });
});
