import React from 'react';
import { Icon } from './Icon';
import { useBodyScrollLock } from '../utils/bodyScroll';
import { useOverlayClickGuard, animatedCloseFromElement } from '../utils/overlayGuards';
import '../modals/ConfirmModal.css';

interface UpdateNotificationModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSkipVersion: () => void;
  onViewReleaseNotes: () => void;
  onDownloadUpdate: () => void;
  version: string;
  currentVersion: string;
  releaseSummary?: string;
  isCritical?: boolean;
  platform?: string;
}

export const UpdateNotificationModal: React.FC<UpdateNotificationModalProps> = ({
  isOpen,
  onClose,
  onSkipVersion,
  onViewReleaseNotes,
  onDownloadUpdate,
  version,
  currentVersion,
  releaseSummary,
  isCritical = false,
  platform = 'Unknown'
}) => {
  useBodyScrollLock(isOpen);
  const overlayHandlers = useOverlayClickGuard(onClose);

  if (!isOpen) return null;

  const handleOpenUpdatePage = () => {
    if (platform === 'Windows') {
      onDownloadUpdate();
    } else {
      onViewReleaseNotes();
    }
    onClose();
  };

  return (
    <div className="r-modal-overlay" onMouseDown={overlayHandlers.onMouseDown} onClick={overlayHandlers.onClick}>
      <div className="r-modal confirm-modal" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <div className="header-content">
            <div className={`modal-icon ${isCritical ? 'danger' : 'info'}`}>
              <Icon name={isCritical ? 'alert-triangle' : 'download-cloud'} size={24} />
            </div>
            <h2>
              {isCritical ? 'Critical Update Available' : 'LocalScribe Update Available'}
            </h2>
          </div>
          <button className="modal-close-btn" onClick={(e) => animatedCloseFromElement(e.currentTarget as HTMLElement, onClose)} aria-label="Close">
            <Icon name="x" size={16} aria-hidden />
          </button>
        </div>
        
        <div className="modal-body">
          <p className="modal-message">
            {releaseSummary || 'A newer version of LocalScribe is available.'}
          </p>
          <div style={{ 
            background: 'var(--color-surface)', 
            padding: 'var(--space-md)', 
            borderRadius: 'var(--radius-md)',
            marginTop: 'var(--space-sm)',
            marginBottom: 'var(--space-md)',
            border: '1px solid var(--color-border)'
          }}>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-xs)' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-sm)' }}>
                <Icon name="tag" size={16} color="var(--color-text-muted)" />
                <strong>You have Version {currentVersion}</strong>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-sm)' }}>
                <Icon name="download-cloud" size={16} color="var(--color-text-muted)" />
                <strong>Version {version} is available</strong>
              </div>
              {isCritical && (
                <span style={{ 
                  background: 'var(--color-error)', 
                  color: 'var(--color-accent-contrast)', 
                  padding: '2px 8px', 
                  borderRadius: 'var(--radius-sm)', 
                  fontSize: '11px',
                  fontWeight: '600'
                }}>
                  CRITICAL
                </span>
              )}
            </div>
          </div>
          
          {isCritical && (
            <div style={{ 
              background: 'var(--color-error-bg)', 
              color: 'var(--color-text)', 
              padding: 'var(--space-md)', 
              borderRadius: 'var(--radius-md)',
              marginTop: 'var(--space-md)',
              fontSize: '13px',
              display: 'flex',
              alignItems: 'flex-start',
              gap: 'var(--space-sm)',
              border: '1px solid var(--color-error-border)'
            }}>
              <Icon name="alert-triangle" size={16} color="var(--color-error)" />
              <span>This update contains important security fixes and is highly recommended.</span>
            </div>
          )}
        </div>
        
        <div className="modal-actions">
          <button className="btn btn-secondary" onClick={isCritical ? onClose : onSkipVersion}>
            {isCritical ? 'Remind Me Later' : 'Skip This Version'}
          </button>
          <button
            className={`btn ${isCritical ? 'btn-danger' : 'btn-primary'}`}
            onClick={handleOpenUpdatePage}
          >
            {platform === 'Windows' 
              ? 'Open Microsoft Store Updates'
              : 'Open Mac Updates Page'
            }
          </button>
        </div>
      </div>
    </div>
  );
};
