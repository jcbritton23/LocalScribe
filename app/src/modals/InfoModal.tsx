// app/src/modals/InfoModal.tsx
// A simple informational modal that replaces browser alert() calls
// Can be used for success messages, diagnostic results, etc.

import React from 'react';
import { Icon } from '../components/Icon';
import { useBodyScrollLock } from '../utils/bodyScroll';
import { useOverlayClickGuard, animatedCloseFromElement } from '../utils/overlayGuards';
import './InfoModal.css';

export interface InfoModalProps {
  isOpen: boolean;
  onClose: () => void;
  title: string;
  message: string;
  /** Optional subtitle/secondary message */
  details?: string | string[];
  /** Button text - defaults to 'OK' */
  buttonText?: string;
  /** Variant for icon coloring */
  variant?: 'success' | 'info' | 'warning' | 'error';
  /** Icon name - auto-selected based on variant if not provided */
  icon?: string | null;
}

export const InfoModal: React.FC<InfoModalProps> = ({
  isOpen,
  onClose,
  title,
  message,
  details,
  buttonText = 'OK',
  variant = 'info',
  icon
}) => {
  useBodyScrollLock(isOpen);
  const overlayHandlers = useOverlayClickGuard(onClose);

  if (!isOpen) return null;

  // Auto-select icon based on variant if not provided
  const effectiveIcon = icon !== undefined ? icon : (
    variant === 'success' ? 'check-circle' :
    variant === 'warning' ? 'alert-triangle' :
    variant === 'error' ? 'alert-circle' :
    'info'
  );

  const normalizeMessageText = (value: string): string =>
    value.replace(/\\n/g, '\n').replace(/\/n/g, '\n');

  // Normalize details to array
  const detailsList = details
    ? (Array.isArray(details) ? details : [details]).map(normalizeMessageText)
    : [];

  return (
    <div className="r-modal-overlay" onMouseDown={overlayHandlers.onMouseDown} onClick={overlayHandlers.onClick}>
      <div className="r-modal info-modal" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <div className="header-content">
            {effectiveIcon ? (
              <div className={`modal-icon ${variant}`}>
                <Icon name={effectiveIcon} size={24} />
              </div>
            ) : null}
            <h2>{title}</h2>
          </div>
          <button className="modal-close-btn" onClick={(e) => animatedCloseFromElement(e.currentTarget as HTMLElement, onClose)} aria-label="Close">
            <Icon name="x" size={16} aria-hidden />
          </button>
        </div>
        
        <div className="modal-body">
          <p className="modal-message">{normalizeMessageText(message)}</p>
          {detailsList.length > 0 && (
            <div className="modal-details">
              {detailsList.map((detail, idx) => (
                <p key={idx} className="detail-line">{detail}</p>
              ))}
            </div>
          )}
        </div>
        
        <div className="modal-actions">
          <button 
            className={`btn ${
              variant === 'success' ? 'btn-primary' :
              variant === 'warning' ? 'btn-warning' :
              variant === 'error' ? 'btn-danger' :
              'btn-primary'
            }`}
            onClick={onClose}
          >
            {buttonText}
          </button>
        </div>
      </div>
    </div>
  );
};

export default InfoModal;
