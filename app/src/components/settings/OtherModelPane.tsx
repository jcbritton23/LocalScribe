import React, { useEffect, useState } from 'react';
import { observer } from 'mobx-react-lite';
import { Icon } from '../Icon';
import { modelSettingsStore } from '../../stores/modelSettingsStore';
import { generationQueueStore } from '../../stores/generationQueueStore';
import { openDialogWithPrivacyGuard } from '../../lib/dialogWithPrivacyGuard';
import { modelFitLabel, describeModelFit, type ModelFit } from '../../services/memoryHeadroom';
import { modelDisplayName, pathKey, samePath } from '../../services/customModelPaths';

const fitColor = (fit: ModelFit) =>
  fit === 'too_large' ? 'var(--color-error)' : fit === 'tight' ? 'var(--color-warning)' : 'var(--color-text-muted)';

const formatGiB = (mb: number) => `${(mb / 1024).toFixed(1)} GB`;

/** Secondary Settings > Models section: use another .gguf already on this computer. */
export const OtherModelPane = observer(() => {
  const [picking, setPicking] = useState(false);
  const store = modelSettingsStore;
  const customActive = store.isCustomModelActive;
  const busy = store.modelSwitchBusy || store.status === 'loading' || Boolean(generationQueueStore.activeJob);
  const current = store.currentModel;
  const others = store.otherModels;
  const notice = store.modelNotice;

  const listKey = others.map((m) => m.path).join('|');
  useEffect(() => { void store.refreshModelFits(); }, [listKey, current?.path]);

  const chooseFile = async () => {
    setPicking(true);
    try {
      const picked = await openDialogWithPrivacyGuard({
        multiple: false,
        directory: false,
        title: 'Choose a model file',
        filters: [{ name: 'Model files (.gguf)', extensions: ['gguf'] }],
      });
      const path = Array.isArray(picked) ? picked[0] : picked;
      if (path) {
        // Show the memory verdict first; the clinician then presses Use.
        const info = await store.addPickedModel(String(path));
        const fit = info ? store.modelFits[pathKey(info.path)] : undefined;
        if (info && fit) store.setModelNotice('info', `${modelDisplayName(info.name)}: ${modelFitLabel(fit)}. Press Use to load it.`);
      }
    } catch {
      store.setModelNotice('warning', 'The file picker could not be opened.');
    } finally {
      setPicking(false);
    }
  };

  return (
    <section
      aria-label="Use a different model"
      style={{
        marginTop: '1.5rem',
        padding: '0.9rem 1rem',
        background: 'var(--color-bg-muted)',
        borderRadius: 'var(--radius-md)',
        border: '1px dashed var(--color-border)',
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '0.75rem' }}>
        <div style={{ minWidth: 0 }}>
          <div style={{ fontSize: '0.9rem', fontWeight: 500 }}>Use a different model</div>
          <div style={{ fontSize: '0.8rem', color: 'var(--color-text-muted)' }}>
            Advanced. Choose another .gguf model already on this computer. The recommended model above stays the default.
          </div>
        </div>
        <button className="r-button btn-sm" onClick={() => void chooseFile()} disabled={busy || picking}
          title="Pick a .gguf model file from this computer">
          <span style={{ marginRight: '6px', display: 'inline-flex' }}><Icon name="folder" size={12} /></span>
          Choose file…
        </button>
      </div>

      {notice && (
        <div role={notice.tone === 'warning' ? 'alert' : 'status'} style={{
          marginTop: '0.75rem', fontSize: '0.8rem',
          color: notice.tone === 'warning' ? 'var(--color-error)' : 'var(--color-text-muted)',
        }}>
          {notice.text}
        </div>
      )}
      {customActive && current && (
        <div style={{
          marginTop: '0.75rem', padding: '0.6rem 0.75rem', background: 'var(--color-bg-secondary)',
          border: '1px solid var(--color-border)', borderRadius: 'var(--radius-md)',
          display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '0.75rem',
        }}>
          <div style={{ minWidth: 0 }}>
            <div style={{ fontSize: '0.85rem', fontWeight: 500, overflowWrap: 'anywhere' }}>
              Using: {modelDisplayName(current.name || current.path)}
            </div>
            <div style={{ fontSize: '0.78rem', color: 'var(--color-text-muted)' }}>
              LocalScribe has not tested this model. It may add details or misread shorthand like SI, so check every line against your notes.
            </div>
          </div>
          <button className="r-button btn-sm" onClick={() => void store.useRecommendedModel()} disabled={busy}>
            Use recommended model
          </button>
        </div>
      )}

      {others.length > 0 && (
        <ul style={{ listStyle: 'none', margin: '0.75rem 0 0', padding: 0, display: 'flex', flexDirection: 'column', gap: '0.4rem' }}>
          {others.map((model) => {
            const isActive = samePath(current?.path, model.path);
            const fit = store.modelFits[pathKey(model.path)];
            return (
              <li key={model.path} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '0.75rem', fontSize: '0.82rem' }}>
                <span style={{ minWidth: 0, overflowWrap: 'anywhere' }}>
                  {modelDisplayName(model.name)}
                  {model.size_mb > 0 && <span style={{ color: 'var(--color-text-muted)' }}> · {formatGiB(model.size_mb)}</span>}
                  {fit && (
                    <span title={fit.fit === 'fits' ? undefined : describeModelFit(fit).body}
                      style={{ color: fitColor(fit.fit), display: 'block', fontSize: '0.75rem' }}>
                      {modelFitLabel(fit)}
                    </span>
                  )}
                </span>
                <button className="r-button btn-sm" disabled={busy || isActive}
                  onClick={() => void store.selectOtherModel(model)}>
                  {isActive ? 'In use' : 'Use'}
                </button>
              </li>
            );
          })}
        </ul>
      )}

    </section>
  );
});
