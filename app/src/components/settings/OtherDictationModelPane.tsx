import React, { useState } from 'react';
import { observer } from 'mobx-react-lite';
import { Icon } from '../Icon';
import { dictationStore, type SttRole } from '../../stores/dictationStore';
import { openDialogWithPrivacyGuard } from '../../lib/dialogWithPrivacyGuard';
import { openExternalLink } from '../../services/externalLinkService';
import { chooseDictationModel, useRecommendedDictationModel } from '../../services/customDictationModels';

const MODELS_URL = 'https://huggingface.co/ggerganov/whisper.cpp/tree/main';
const ROLES: Array<{ role: SttRole; label: string }> = [
  { role: 'live', label: 'Live dictation' },
  { role: 'session', label: 'Session recording and attachments' },
];
const displayName = (fileName: string) => fileName.replace(/\.bin$/i, '');
const formatSize = (mb: number) => (mb >= 1024 ? `${(mb / 1024).toFixed(1)} GB` : `${mb} MB`);

/** Secondary Settings > Dictation section: use another whisper.cpp model already on this computer. */
export const OtherDictationModelPane = observer(() => {
  const [working, setWorking] = useState(false);
  const [notice, setNotice] = useState<{ tone: 'info' | 'warning'; text: string } | null>(null);
  const { customSttModels, isSessionRecording, isProcessing } = dictationStore.state;
  const recording = dictationStore.liveBusy || isSessionRecording || isProcessing;
  const disabled = working || recording;

  const run = async (action: () => Promise<string | null>) => {
    setWorking(true);
    setNotice(null);
    try {
      const text = await action();
      await dictationStore.checkModelStatus();
      if (text) setNotice({ tone: 'info', text });
    } catch (error) {
      setNotice({ tone: 'warning', text: error instanceof Error ? error.message : 'The dictation model could not be changed.' });
    } finally {
      setWorking(false);
    }
  };

  const chooseFile = (role: SttRole, label: string) => run(async () => {
    const picked = await openDialogWithPrivacyGuard({
      multiple: false,
      directory: false,
      title: `Choose a model for ${label.toLowerCase()}`,
      filters: [{ name: 'Dictation models (.bin)', extensions: ['bin'] }],
    });
    const path = Array.isArray(picked) ? picked[0] : picked;
    if (!path) return null;
    const result = await chooseDictationModel(role, String(path));
    return result && `${label} will use ${displayName(result.file.name)}. Try a short recording to check its speed and accuracy.`;
  });

  const openModelsPage = async () => {
    const result = await openExternalLink(MODELS_URL, 'open the model download page');
    if (!result.success) setNotice({ tone: 'warning', text: result.message || 'The page could not be opened.' });
  };

  return (
    <section
      aria-label="Use a different dictation model"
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
          <div style={{ fontSize: '0.9rem', fontWeight: 500 }}>Use a different dictation model</div>
          <div style={{ fontSize: '0.8rem', color: 'var(--color-text-muted)' }}>
            Advanced. Download a Whisper model (ggml .bin) in your browser, then choose the file here. Larger models are slower.
          </div>
        </div>
        <button className="r-button btn-sm" onClick={() => void openModelsPage()} title="Opens huggingface.co in your browser">
          Find models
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
      {recording && (
        <div role="status" style={{ marginTop: '0.75rem', fontSize: '0.8rem', color: 'var(--color-text-muted)' }}>
          Finish recording before changing models.
        </div>
      )}

      <ul style={{ listStyle: 'none', margin: '0.75rem 0 0', padding: 0, display: 'flex', flexDirection: 'column', gap: '0.4rem' }}>
        {ROLES.map(({ role, label }) => {
          const custom = customSttModels[role];
          return (
            <li key={role} style={{
              padding: '0.6rem 0.75rem', background: 'var(--color-bg-secondary)', border: '1px solid var(--color-border)',
              borderRadius: 'var(--radius-md)', display: 'flex', alignItems: 'center', justifyContent: 'space-between',
              flexWrap: 'wrap', gap: '0.5rem 0.75rem',
            }}>
              <div style={{ minWidth: 0, flex: '1 1 14rem' }}>
                <div style={{ fontSize: '0.85rem', fontWeight: 500 }}>{label}</div>
                <div style={{
                  fontSize: '0.78rem', overflowWrap: 'anywhere',
                  color: custom?.missing ? 'var(--color-error)' : 'var(--color-text-muted)',
                }}>
                  {!custom && 'Using the recommended model'}
                  {custom && !custom.missing && `Using ${displayName(custom.name)}${custom.size_mb ? ` · ${formatSize(custom.size_mb)}` : ''}. LocalScribe has not tested it.`}
                  {custom?.missing && `${displayName(custom.name)} was not found, so the recommended model is used.`}
                </div>
              </div>
              <div style={{ display: 'flex', gap: '0.5rem' }}>
                {custom && (
                  <button className="r-button btn-sm" disabled={disabled} aria-label={`Use the recommended model for ${label.toLowerCase()}`}
                    onClick={() => void run(async () => { await useRecommendedDictationModel(role); return `${label} is back to the recommended model.`; })}>
                    Use recommended
                  </button>
                )}
                <button className="r-button btn-sm" disabled={disabled} aria-label={`Choose a model file for ${label.toLowerCase()}`}
                  onClick={() => void chooseFile(role, label)}>
                  <span style={{ marginRight: '6px', display: 'inline-flex' }}><Icon name="folder" size={12} /></span>
                  Choose file…
                </button>
              </div>
            </li>
          );
        })}
      </ul>
    </section>
  );
});
