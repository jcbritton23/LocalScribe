import React, { useState } from 'react';
import { observer } from 'mobx-react-lite';
import { modelSettingsStore, type ModelInfo } from '../../stores/modelSettingsStore';
import { generationQueueStore } from '../../stores/generationQueueStore';
import { ConfirmModal } from '../../modals/ConfirmModal';

export const LegacyModelUpgradePane = observer(({ onDownload }: { onDownload: () => void }) => {
  const [selection, setSelection] = useState<ModelInfo[] | null>(null);
  const [notice, setNotice] = useState<{ error: boolean; text: string } | null>(null);
  const models = modelSettingsStore.legacyModels;
  const totalMb = models.reduce((sum, model) => sum + model.size_mb, 0);
  const busy = modelSettingsStore.legacyModelCleanupBusy;
  const downloaded = modelSettingsStore.isRepoModelInstalledLocally('qwen35-4b');
  const downloading = modelSettingsStore.hasActiveInferenceModelDownload();
  const ready = modelSettingsStore.legacyModelCleanupReady;

  const removeSelected = async () => {
    if (!selection) return;
    const paths = selection.map((model) => model.path);
    setNotice(null);
    try {
      const result = await modelSettingsStore.removeLegacyModels(paths);
      setNotice({ error: result.failed.length > 0, text: result.failed.length
        ? `${result.removed_paths.length} older model file(s) removed. ${result.failed.length} could not be removed; close other apps using them and try again.`
        : `Older models removed. ${(result.freed_mb / 1024).toFixed(2)} GiB reclaimed.` });
    } catch (error) {
      setNotice({ error: true, text: error instanceof Error ? error.message : String(error) });
    }
  };

  if (!models.length && !notice && !modelSettingsStore.modelUpgradeError) return null;
  return <section aria-label="Model update" className="setting-group" style={{ padding: '1rem', marginBottom: '1rem', border: '1px solid var(--color-border)', borderRadius: 'var(--radius-md)', background: 'var(--color-bg-secondary)', color: 'var(--color-text)' }}>
    {models.length > 0 && <>
      <h4>{downloaded ? 'Reclaim space from older models' : 'Update your drafting model'}</h4>
      <p>{downloaded
        ? 'The new model is downloaded. You can remove the older drafting files below to reclaim space, or keep them for now.'
        : 'This update uses a new LocalScribe drafting model. Download it once (about 1.85 GiB) to generate new drafts. Your notes, templates, and settings stay in place. Older model files will be kept until the new model is ready and you choose to remove them.'}</p>
      <ul>{models.map((model) => <li key={model.path} style={{ overflowWrap: 'anywhere' }}>
        {model.name} — {(model.size_mb / 1024).toFixed(2)} GiB
        <small style={{ display: 'block', color: 'var(--color-text-muted)' }}>{model.path}</small>
      </li>)}</ul>
      <p>Older files use {(totalMb / 1024).toFixed(2)} GiB. Cleanup removes only these model files.</p>
      {!downloaded && !downloading && <button className="r-button" onClick={onDownload}>Download updated model</button>}
      {downloading && <p role="status">The new model is downloading. Progress, pause, and retry controls are below. Older files are being kept.</p>}
      {downloaded && <>
        {!ready && <p>Load the new model below before removing older files.</p>}
        <button className="r-button" disabled={!ready || busy || Boolean(generationQueueStore.activeJob)}
          onClick={() => { setNotice(null); setSelection(models.map((model) => ({ ...model }))); }}>
          {busy ? 'Verifying new model and removing older files...' : 'Remove older models'}
        </button>
      </>}
    </>}
    {notice && <p role={notice.error ? 'alert' : 'status'}>{notice.text}</p>}
    {modelSettingsStore.modelUpgradeError && <p role="alert">Could not check older models: {modelSettingsStore.modelUpgradeError} <button className="r-button btn-sm" onClick={() => void modelSettingsStore.fetchModelUpgradeInventory()}>Retry</button></p>}
    <ConfirmModal isOpen={Boolean(selection)} onClose={() => setSelection(null)} onConfirm={() => void removeSelected()}
      title="Remove these older models?" variant="danger" confirmText="Remove older models" cancelText="Keep files"
      message={`Remove only these files:\n${(selection || []).map((model) => `${model.name} — ${model.path}`).join('\n')}\n\nThe new model will be verified before removal. Notes, templates, settings, the new model, and speech models are kept. Removed files would need to be downloaded again.`} />
  </section>;
});
