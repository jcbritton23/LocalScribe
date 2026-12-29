import React from 'react';
import { createPortal } from 'react-dom';
import { Icon } from './Icon';
import { useBodyScrollLock } from '../utils/bodyScroll';
import { useOverlayClickGuard } from '../utils/overlayGuards';

interface ConfirmCloseModalProps {
  isOpen: boolean;
  onConfirm: () => void;
  onCancel: () => void;
  noteTitle: string;
}

export const ConfirmCloseModal: React.FC<ConfirmCloseModalProps> = ({
  isOpen,
  onConfirm,
  onCancel,
  noteTitle
}) => {
  useBodyScrollLock(isOpen);
  const overlayHandlers = useOverlayClickGuard(onCancel);
  if (!isOpen) return null;

  return createPortal(
    <div className="modal-overlay" style={{ zIndex: 2000 }} onMouseDown={overlayHandlers.onMouseDown} onClick={overlayHandlers.onClick}>
      <div className="confirm-close-modal" onClick={(e) => e.stopPropagation()}>
        <div className="confirm-close-body">
          <span style={{ color: 'var(--color-warn)', display: 'flex' }} aria-hidden><Icon name="alert-triangle" size={22} /></span>
          <h3 className="confirm-close-title">Close Note?</h3>
          <p className="confirm-close-message">
            <strong>"{noteTitle}"</strong> has content that will be permanently removed. Export the note or copy it to your EHR before closing.
          </p>
        </div>
        <div className="confirm-close-actions">
          <button className="btn btn-secondary" onClick={onCancel}>Keep Note</button>
          <button className="btn btn-primary" onClick={onConfirm}>Close & Remove</button>
        </div>
      </div>
    </div>,
    document.body
  );
};
