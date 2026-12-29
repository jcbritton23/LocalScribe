import React from 'react';
import './QuickActionPromptToast.css';

interface QuickActionPromptToastProps {
  title?: string;
  message: string;
  confirmLabel?: string;
  cancelLabel?: string;
  onConfirm: () => void;
  onCancel: () => void;
}

export const QuickActionPromptToast: React.FC<QuickActionPromptToastProps> = ({
  title = 'Quick Action Applied',
  message,
  confirmLabel = 'Regenerate now',
  cancelLabel = 'Not now',
  onConfirm,
  onCancel,
}) => {
  return (
    <div className="qa-prompt-toast" role="dialog" aria-live="polite">
      <div className="qa-toast-header">
        <div className="qa-toast-title">{title}</div>
        <button className="qa-toast-close" onClick={onCancel} aria-label="Close">×</button>
      </div>
      <div className="qa-toast-body">{message}</div>
      <div className="qa-toast-actions">
        <button className="r-button secondary" onClick={onCancel}>{cancelLabel}</button>
        <button className="r-button primary" onClick={onConfirm}>{confirmLabel}</button>
      </div>
    </div>
  );
};

