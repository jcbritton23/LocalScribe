import React from 'react';
import { getIconComponent } from '../utils/iconMapping';
import './ClipboardGuardToast.css';

export interface ClipboardGuardToastProps {
  message: string;
  onClearClipboard: () => void;
  onContinue: () => void;
  onClose: () => void;
}

export const ClipboardGuardToast: React.FC<ClipboardGuardToastProps> = ({
  message,
  onClearClipboard,
  onContinue,
  onClose
}) => {
  return (
    <div className="clipboard-guard-toast">
      <div className="toast-header">
        <div className="toast-icon">
          {React.createElement(getIconComponent('alert-triangle'), { size: 20 })}
        </div>
        <span className="toast-message">{message}</span>
        <button className="toast-close" onClick={onClose}>
          ×
        </button>
      </div>
      
      <div className="toast-actions">
        <button
          className="btn btn-secondary clear-btn"
          onClick={onClearClipboard}
        >
          Clear clipboard
        </button>
        <button
          className="btn btn-primary continue-btn"
          onClick={onContinue}
        >
          Continue
        </button>
      </div>
    </div>
  );
};
