// app/src/modals/ConfirmModal.tsx
import React from 'react';
import { createPortal } from 'react-dom';
import { Icon } from '../components/Icon';
import { useBodyScrollLock } from '../utils/bodyScroll';
import { useOverlayClickGuard, animatedCloseFromElement } from '../utils/overlayGuards';
import './ConfirmModal.css';

interface ConfirmModalProps {
  isOpen: boolean;
  onClose: () => void;
  onConfirm: () => void;
  title: string;
  message: string;
  confirmText?: string;
  cancelText?: string;
  variant?: 'danger' | 'warning' | 'info';
  icon?: string | null;
  overlayStyle?: React.CSSProperties;
  portalToBody?: boolean;
  quitConfirm?: boolean;
}

export const ConfirmModal: React.FC<ConfirmModalProps> = ({
  isOpen,
  onClose,
  onConfirm,
  title,
  message,
  confirmText = 'Confirm',
  cancelText = 'Cancel',
  variant = 'info',
  icon = 'help-circle',
  overlayStyle,
  quitConfirm = false,
  portalToBody = false
}) => {
  useBodyScrollLock(isOpen);
  const overlayHandlers = useOverlayClickGuard(onClose);

  if (!isOpen) return null;

  const normalizedMessage = message.replace(/\\n/g, '\n').replace(/\/n/g, '\n');

  const handleConfirm = () => {
    onConfirm();
    onClose();
  };

  const modal = (
    <div className="r-modal-overlay" data-quit-confirm={quitConfirm || undefined} style={overlayStyle} onMouseDown={overlayHandlers.onMouseDown} onClick={overlayHandlers.onClick}>
      <div className="r-modal confirm-modal" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <div className="header-content">
            {icon ? (
              <div className={`modal-icon ${variant}`}>
                <Icon name={icon} size={24} />
              </div>
            ) : null}
            <h2>{title}</h2>
          </div>
          <button className="modal-close-btn" onClick={(e) => animatedCloseFromElement(e.currentTarget as HTMLElement, onClose)} aria-label="Close">
            <Icon name="x" size={16} aria-hidden />
          </button>
        </div>
        
        <div className="modal-body">
          <p className="modal-message">{normalizedMessage}</p>
        </div>
        
        <div className="modal-actions">
          <button className="btn btn-secondary" onClick={(e) => animatedCloseFromElement(e.currentTarget as HTMLElement, onClose)}>
            {cancelText}
          </button>
          <button 
            className={`btn ${variant === 'danger' ? 'btn-danger' : variant === 'warning' ? 'btn-warning' : 'btn-primary'}`}
            onClick={handleConfirm}
          >
            {confirmText}
          </button>
        </div>
      </div>
    </div>
  );

  if (portalToBody && typeof document !== 'undefined') {
    return createPortal(modal, document.body);
  }

  return modal;
};
