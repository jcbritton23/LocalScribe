import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { store, queue } = vi.hoisted(() => ({
  store: {
    legacyModels: [] as Array<{ name: string; path: string; size_mb: number }>,
    legacyModelCleanupBusy: false, legacyModelCleanupReady: false, modelUpgradeError: null,
    hasLocalModel: true, replacementInstalled: false, downloading: false,
    hasAnyLocalInferenceModel() { return this.hasLocalModel; },
    isRepoModelInstalledLocally(id: string) { return id === 'qwen35-4b' && this.replacementInstalled; },
    hasActiveInferenceModelDownload() { return this.downloading; },
  },
  queue: { activeJob: null as object | null },
}));
vi.mock('../stores/modelSettingsStore', () => ({ modelSettingsStore: store }));
vi.mock('../stores/generationQueueStore', () => ({ generationQueueStore: queue }));
vi.mock('../modals/ConfirmModal', () => ({ ConfirmModal: () => null }));
import { LegacyModelUpgradePane } from '../components/settings/LegacyModelUpgradePane';
import { shouldPromptForModelDownload } from '../services/modelUpgradePrompt';
const render = () => renderToStaticMarkup(<LegacyModelUpgradePane onDownload={() => undefined} />);

beforeEach(() => {
  store.legacyModels = [{ name: 'Qwen3.5-2B-Q4_K_M.gguf', path: '/synthetic/models/Qwen3.5-2B-Q4_K_M.gguf', size_mb: 2048 }];
  store.hasLocalModel = true; store.replacementInstalled = false; store.downloading = false;
  store.legacyModelCleanupReady = false; store.legacyModelCleanupBusy = false;
  queue.activeJob = null;
});
describe('existing-user model transition', () => {
  it('prompts existing users with only a legacy model and suppresses the prompt once the replacement exists', () => {
    expect(shouldPromptForModelDownload({ hasLocalModel: true, legacyModelCount: 1, replacementInstalled: false })).toBe(true);
    expect(shouldPromptForModelDownload({ hasLocalModel: true, legacyModelCount: 1, replacementInstalled: true })).toBe(false);
  });
  it('prompts fresh installs without a model but leaves other configured installs alone', () => {
    expect(shouldPromptForModelDownload({ hasLocalModel: false, legacyModelCount: 0, replacementInstalled: false })).toBe(true);
    expect(shouldPromptForModelDownload({ hasLocalModel: true, legacyModelCount: 0, replacementInstalled: false })).toBe(false);
  });
  it('explains the replacement and preserves old files before download', () => {
    const html = render();
    expect(html).toContain('Update your drafting model');
    expect(html).toContain('Download updated model');
    expect(html).toContain('2.00 GiB');
    expect(html).toContain('Your notes, templates, and settings stay in place');
    expect(html).not.toContain('Remove older models');
    expect(html).not.toContain('The new model is downloaded');
  });
  it('routes pause and retry to the existing progress controls without offering deletion', () => {
    store.downloading = true;
    expect(render()).toContain('Progress, pause, and retry controls are below');
    expect(render()).not.toContain('Download updated model</button>');
    expect(render()).not.toContain('Remove older models');
  });
  it('allows cleanup only after the replacement is ready and no generation is active', () => {
    store.replacementInstalled = true;
    expect(render()).toContain('Load the new model below before removing older files.');
    expect(render()).toContain('disabled=""');
    store.legacyModelCleanupReady = true;
    expect(render()).not.toContain('disabled=""');
    expect(render()).toContain('Remove older models');
    queue.activeJob = {};
    expect(render()).toContain('disabled=""');
  });
  it('shows no legacy migration panel for a fresh install or a fully cleaned update', () => {
    store.legacyModels = [];
    expect(render()).toBe('');
  });
});
