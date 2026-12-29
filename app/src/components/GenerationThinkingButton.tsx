import React, { useEffect, useRef } from 'react';
import { Brain, X } from 'lucide-react';
import { observer } from 'mobx-react-lite';
import { generationThinkingStore } from '../stores/generationThinkingStore';
import { useModal } from './ModalProvider';
import { useBodyScrollLock } from '../utils/bodyScroll';
import { useOverlayClickGuard } from '../utils/overlayGuards';

const GenerationThinkingDialog = observer(({ noteId, versionId, close }: { noteId: string; versionId: string; close: () => void }) => {
  const trace = generationThinkingStore.get(noteId, versionId);
  const closeRef = useRef<HTMLButtonElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const previousFocus = useRef(document.activeElement as HTMLElement | null);
  const overlayHandlers = useOverlayClickGuard(close);
  useBodyScrollLock(true);
  useEffect(() => {
    closeRef.current?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') { event.stopPropagation(); close(); }
      if (event.key === 'Tab' && event.shiftKey && document.activeElement === closeRef.current) {
        event.preventDefault(); bodyRef.current?.focus();
      } else if (event.key === 'Tab' && !event.shiftKey && document.activeElement === bodyRef.current) {
        event.preventDefault(); closeRef.current?.focus();
      }
    };
    document.addEventListener('keydown', onKey);
    return () => { document.removeEventListener('keydown', onKey); previousFocus.current?.focus(); };
  }, [close]);
  return <div className="r-modal-overlay" {...overlayHandlers}>
    <div className="r-modal" role="dialog" aria-modal="true" aria-labelledby="generation-thinking-title"
      style={{ width: 'min(720px, 90vw)', maxHeight: '80vh', display: 'flex', flexDirection: 'column', color: 'var(--color-text)', background: 'var(--color-bg)' }}>
      <div className="modal-header">
        <h2 id="generation-thinking-title">Model thinking</h2>
        <button ref={closeRef} className="modal-close-btn" aria-label="Close model thinking" onClick={close}><X size={16} /></button>
      </div>
      <div ref={bodyRef} tabIndex={0} role="region" aria-label="Model thinking text" className="modal-body" style={{ overflowY: 'auto', minHeight: 0 }}>
        <p className="helper-text">Model-generated thinking text for this draft. Available only in this app session.</p>
        {trace?.text ? <pre style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', font: 'inherit', color: 'var(--color-text)', background: 'var(--color-bg-secondary)', padding: '1rem', borderRadius: 'var(--radius-md)' }}>{trace.text}</pre>
          : <p>{trace ? 'No thinking text has been returned for this generation.' : 'Thinking text is unavailable for this draft in the current app session.'}</p>}
        {trace?.truncated && <p className="helper-text">The thinking preview reached its display limit. The remaining text was not retained.</p>}
      </div>
    </div>
  </div>;
});

export const GenerationThinkingButton = ({ noteId, versionId }: { noteId: string; versionId: string }) => {
  const modal = useModal();
  return <button type="button" className="output-drawer-rename-action" title="View model thinking" aria-label="View model thinking"
    onClick={(event) => { event.stopPropagation(); modal.open(({ close }) => <GenerationThinkingDialog noteId={noteId} versionId={versionId} close={close} />); }}>
    <Brain size={14} />
  </button>;
};
