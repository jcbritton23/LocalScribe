import React from 'react';
import { observer } from 'mobx-react-lite';
import { useStyleCardsStore, type StyleCard } from '../stores/styleCardsStore';
import { useNotesStore } from '../stores/notesStore';
import { useSessionStore } from '../stores/sessionStore';
import { StyleCardPanel } from '../components/StyleCardPanel';
import { Icon } from '../components/Icon';
import { useBodyScrollLock } from '../utils/bodyScroll';
import { useOverlayClickGuard, animatedCloseFromElement } from '../utils/overlayGuards';
import './WritingStyleModal.css';

interface WritingStyleModalProps {
  isOpen: boolean;
  onClose: () => void;
}

export const WritingStyleModal: React.FC<WritingStyleModalProps> = observer(({ isOpen, onClose }) => {
  const styleCardsStore = useStyleCardsStore();
  const notesStore = useNotesStore();
  const sessionStore = useSessionStore();

  // Call hooks unconditionally to preserve order across renders
  useBodyScrollLock(isOpen);
  const overlayHandlers = useOverlayClickGuard(onClose);

  if (!isOpen) return null;

  const handleStyleChange = (styleCard: StyleCard) => {
    // Update the current style card in the store
    styleCardsStore.setCurrentStyleCard(styleCard);
  };

  const activeNote = notesStore.notes.find(note => note.id === sessionStore.activeNoteId);

  return (
    <div className="r-modal-overlay" onMouseDown={overlayHandlers.onMouseDown} onClick={overlayHandlers.onClick}>
      <div className="r-modal" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <h2>Writing Style</h2>
          <button className="modal-close-btn" onClick={(e) => animatedCloseFromElement(e.currentTarget as HTMLElement, onClose)} aria-label="Close">
            <Icon name="x" size={16} aria-hidden />
          </button>
        </div>

        <div className="modal-body">
          {/* Style Cards Panel with custom text at bottom */}
          <StyleCardPanel
            onStyleChange={handleStyleChange}
            showTemplatePairingControls
            initialPairingTemplateKey={activeNote?.templateKey || ''}
          />
        </div>
      </div>
    </div>
  );
});
