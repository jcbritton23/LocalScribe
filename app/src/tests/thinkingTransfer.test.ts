import { describe, expect, it, vi } from 'vitest';
vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));
vi.mock('../lib/dialogWithPrivacyGuard', () => ({ openDialogWithPrivacyGuard: vi.fn(), saveDialogWithPrivacyGuard: vi.fn() }));
vi.mock('../services/referenceLibrariesService', () => ({
  loadTerminologyLibrary: vi.fn(async () => ({ terminology: [] })), saveTerminologyLibrary: vi.fn(),
}));
vi.mock('../services/psychTestsLibraryService', () => ({
  loadEffectivePsychTestsLibrary: vi.fn(async () => ({})), saveActivePsychTestsLibrary: vi.fn(),
}));
import { buildTransferFile, previewTransferImport, importTransferSelection, buildRecommendedExportSelection, type TransferInventory } from '../services/localScribeTransferService';
import { STARTER_TEMPLATES } from '../templates/seeds';
import type { Template } from '../stores/templateStore';

describe('thinking template transfers', () => {
  it.each([true, false, undefined])('preserves an explicit %s setting through export, preview, and import', async (thinkingEnabled) => {
    const template = { key: 'synthetic', name: 'Synthetic template', category: 'Reports' as const, sections: [], thinkingEnabled };
    const inventory: TransferInventory = { templates: [template], terminologyCategories: [], testMeasures: [], writingStyles: [], templateStylePairings: [] };
    const selection = { templateKeys: ['synthetic'], terminologyCategoryNames: [], testMeasureIds: [], writingStyleIds: [], templateStylePairingIds: [] };
    const pack = buildTransferFile(inventory, selection);
    const preview = previewTransferImport(JSON.stringify(pack), [], []);
    expect(preview.inventory.templates[0].thinkingEnabled).toBe(thinkingEnabled);
    const addTemplate = vi.fn((spec) => ({ ...spec, id: 'imported', isCustom: true }));
    await importTransferSelection(preview, selection, [], [], addTemplate, async () => {}, vi.fn(), vi.fn(), async () => {});
    expect(addTemplate).toHaveBeenCalledWith(expect.objectContaining({ thinkingEnabled }));
  });

  it('recommends exporting a seed whose only change is thinking', () => {
    const seed = STARTER_TEMPLATES.find((template) => template.category === 'Reports')!;
    const modified: Template = { ...seed, id: 'synthetic-seed', thinkingEnabled: false };
    const inventory: TransferInventory = { templates: [modified], terminologyCategories: [], testMeasures: [], writingStyles: [], templateStylePairings: [] };
    expect(buildRecommendedExportSelection(inventory, [modified], []).templateKeys).toContain(seed.key);
  });
});
