import React, { useMemo, useState } from 'react';
import { observer } from 'mobx-react-lite';
import { phrasebookStore } from '../stores/phrasebookStore';
import { settingsStore } from '../stores/settingsStore';
import { useNotesStore } from '../stores/notesStore';

interface PhrasebookModalProps {
  isOpen: boolean;
  onClose: () => void;
}

import { Icon } from '../components/Icon';
import { useBodyScrollLock } from '../utils/bodyScroll';
import { useOverlayClickGuard, animatedCloseFromElement } from '../utils/overlayGuards';

export const PhrasebookModal: React.FC<PhrasebookModalProps> = observer(({ isOpen, onClose }) => {
  const notesStore = useNotesStore?.() as any;
  const activeNote = notesStore?.activeNote;
  const [useInput, setUseInput] = useState('');
  const [avoidInput, setAvoidInput] = useState('');

  const useList = useMemo(() => phrasebookStore.prefer, [phrasebookStore.prefer]);
  const avoidList = useMemo(() => phrasebookStore.avoid, [phrasebookStore.avoid]);

  useBodyScrollLock(isOpen);
  const overlayHandlers = useOverlayClickGuard(onClose);
  if (!isOpen) return null;

  const addUse = () => {
    const val = useInput.trim();
    if (!val) return;
    phrasebookStore.setPrefer([...useList, val]);
    settingsStore.updateLegacyPrivacySettings({ phrasebookUse: [...phrasebookStore.prefer] }).catch(() => {});
    setUseInput('');
  };
  const addAvoid = () => {
    const val = avoidInput.trim();
    if (!val) return;
    phrasebookStore.setAvoid([...avoidList, val]);
    settingsStore.updateLegacyPrivacySettings({ phrasebookAvoid: [...phrasebookStore.avoid] }).catch(() => {});
    setAvoidInput('');
  };

  const removeUse = (idx: number) => {
    phrasebookStore.removePrefer(idx);
  };
  const removeAvoid = (idx: number) => {
    phrasebookStore.removeAvoid(idx);
  };

  return (
    <div className="modal-overlay" onMouseDown={overlayHandlers.onMouseDown} onClick={overlayHandlers.onClick}>
      <div className="modal-content r-modal" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <h2>Terminology Guide</h2>
          <button className="modal-close-btn" onClick={(e) => animatedCloseFromElement(e.currentTarget as HTMLElement, onClose)} aria-label="Close"><Icon name="x" size={16} aria-hidden /></button>
        </div>

        <div className="modal-body">
          <p className="text-muted" style={{ marginTop: 0 }}>
            Manage preferred and avoided words/phrases. Drafts follow these; dictation autocorrects preferred and flags avoided terms.
          </p>
          {/* Per-note toggle lives in Prompt Lab Attachments section */}

          <div className="control-group" style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '16px' }}>
            <div className="list-panel">
              <div className="control-header" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <h3>Use</h3>
              </div>
              <div className="list-add-row" style={{ display: 'flex', gap: '8px' }}>
                <input
                  type="text"
                  className="text-input"
                  placeholder="Add preferred term..."
                  value={useInput}
                  onChange={(e) => setUseInput(e.target.value)}
                  onKeyDown={(e) => { if (e.key === 'Enter') addUse(); }}
                />
                <button className="btn btn-sm btn-primary" onClick={addUse}>Add</button>
              </div>
              <ul className="simple-list" style={{ marginTop: 8 }}>
                {useList.map((item, idx) => (
                  <li key={`${item}-${idx}`} className="list-item" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                    <span className="list-text">{item}</span>
                    <button className="btn btn-sm btn-secondary" onClick={() => removeUse(idx)} title="Remove">Remove</button>
                  </li>
                ))}
                {useList.length === 0 && (
                  <li className="list-item text-muted">No preferred terms yet</li>
                )}
              </ul>
            </div>

            <div className="list-panel">
              <div className="control-header" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <h3>Avoid</h3>
              </div>
              <div className="list-add-row" style={{ display: 'flex', gap: '8px' }}>
                <input
                  type="text"
                  className="text-input"
                  placeholder="Add term to avoid..."
                  value={avoidInput}
                  onChange={(e) => setAvoidInput(e.target.value)}
                  onKeyDown={(e) => { if (e.key === 'Enter') addAvoid(); }}
                />
                <button className="btn btn-sm btn-primary" onClick={addAvoid}>Add</button>
              </div>
              <ul className="simple-list" style={{ marginTop: 8 }}>
                {avoidList.map((item, idx) => (
                  <li key={`${item}-${idx}`} className="list-item" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                    <span className="list-text">{item}</span>
                    <button className="btn btn-sm btn-secondary" onClick={() => removeAvoid(idx)} title="Remove">Remove</button>
                  </li>
                ))}
                {avoidList.length === 0 && (
                  <li className="list-item text-muted">No avoided terms yet</li>
                )}
              </ul>
            </div>
          </div>
        </div>

        <div className="modal-footer">
          <button className="btn btn-secondary" onClick={onClose}>Close</button>
        </div>
      </div>
    </div>
  );
});
