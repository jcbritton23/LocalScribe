import React, { useState } from 'react';
import { Icon } from './Icon';
import { useBodyScrollLock } from '../utils/bodyScroll';
import { useOverlayClickGuard, animatedCloseFromElement } from '../utils/overlayGuards';
import { useToast } from '../contexts/ToastContext';
import { invoke } from '@tauri-apps/api/core';
import '../modals/ConfirmModal.css';
import './UninstallWarningModal.css';

interface UninstallWarningModalProps {
  isOpen: boolean;
  onClose: () => void;
  onUninstall: () => void;
  onExportData: () => Promise<boolean> | boolean;
}

interface UninstallInfo {
  platform: string;
  data_paths: string[];
  has_license: boolean;
  trial_anchor_present?: boolean;
}

export const UninstallWarningModal: React.FC<UninstallWarningModalProps> = ({
  isOpen,
  onClose,
  onUninstall,
  onExportData
}) => {
  const [isUninstalling, setIsUninstalling] = useState(false);
  const [isExporting, setIsExporting] = useState(false);
  const [acknowledgedLogDeletion, setAcknowledgedLogDeletion] = useState(false);
  const [hasExportedAuditLogs, setHasExportedAuditLogs] = useState(false);
  const [uninstallInfo, setUninstallInfo] = useState<UninstallInfo | null>(null);
  const [statusMessage, setStatusMessage] = useState<{ variant: 'warning' | 'error'; message: string } | null>(null);
  const { showToast } = useToast();

  useBodyScrollLock(isOpen);
  const overlayHandlers = useOverlayClickGuard(onClose);

  React.useEffect(() => {
    if (isOpen) {
      setAcknowledgedLogDeletion(false);
      setHasExportedAuditLogs(false);
      setStatusMessage(null);
      loadUninstallInfo();
    }
  }, [isOpen]);

  const loadUninstallInfo = async () => {
    try {
      const result = await invoke('get_uninstall_info') as string;
      const info = JSON.parse(result) as UninstallInfo;
      setUninstallInfo(info);
    } catch (error) {
      console.error('Failed to load uninstall info:', error);
      // Fallback info
      setUninstallInfo({
        platform: 'Unknown',
        data_paths: ['App data directory', 'Local cache directory'],
        has_license: false
      });
    }
  };

  const handleUninstall = async () => {
    if (!acknowledgedLogDeletion && !hasExportedAuditLogs) {
      showToast('Please confirm that audit logs will be deleted on uninstall.', 'warning', 5000);
      return;
    }

    setIsUninstalling(true);
    setStatusMessage(null);
    
    try {
      const result = await invoke('initiate_uninstall', {
        method: 'application_settings',
        deactivateLicense: false,
        exportPath: null
      }) as string;

      const event = JSON.parse(result);
      
      if (event.completion_status === 'Success') {
        showToast('Local data removed. Finish uninstall in system settings.', 'success', 4000);
        onUninstall();
      } else {
        const rawWarningMessage = String(event.error_details || 'Some data may remain.');
        const lockedFilesWarning = rawWarningMessage.toLowerCase().includes('some files could not be deleted');
        const warningMessage = lockedFilesWarning
          ? 'Close LocalScribe, then uninstall it from Windows Settings > Installed apps.'
          : 'Close LocalScribe, then finish uninstall from Windows Settings > Installed apps.';
        setStatusMessage({
          variant: 'warning',
          message: warningMessage
        });
        showToast(warningMessage, 'warning', 6000);
      }
    } catch (error) {
      console.error('Uninstall failed:', error);
      const message = 'Could not start uninstall cleanup. Close LocalScribe and try again from Windows Settings > Installed apps.';
      setStatusMessage({
        variant: 'error',
        message
      });
      showToast(message, 'error', 5000);
    } finally {
      setIsUninstalling(false);
    }
  };

  const handleExportFirst = () => {
    void (async () => {
      setIsExporting(true);
      try {
        const exported = await onExportData();
        if (exported) {
          setHasExportedAuditLogs(true);
          setAcknowledgedLogDeletion(true);
          showToast('Audit log export completed.', 'success', 4000);
        }
      } finally {
        setIsExporting(false);
      }
    })();
  };

  if (!isOpen) return null;

  return (
    <div className="r-modal-overlay" onMouseDown={overlayHandlers.onMouseDown} onClick={overlayHandlers.onClick}>
      <div className="r-modal confirm-modal uninstall-warning-modal" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <div className="header-content">
            <div className="modal-icon danger">
              <Icon name="alert-triangle" size={24} />
            </div>
            <h2>Uninstall LocalScribe</h2>
          </div>
          <button className="modal-close-btn" onClick={(e) => animatedCloseFromElement(e.currentTarget as HTMLElement, onClose)} aria-label="Close">
            <Icon name="x" size={16} aria-hidden />
          </button>
        </div>
        
        <div className="modal-body">
          <p className="modal-message">
            This removes LocalScribe's local data from this device. To uninstall the app itself, use system settings after cleanup:
          </p>
          
          <div className="data-list">
            <div className="data-item">
              <Icon name="file-text" size={16} />
              <span>Clinical notes and documents</span>
            </div>
            <div className="data-item">
              <Icon name="mic" size={16} />
              <span>Audio recordings and transcriptions</span>
            </div>
            <div className="data-item">
              <Icon name="cpu" size={16} />
              <span>AI model responses and settings</span>
            </div>
            <div className="data-item">
              <Icon name="shield" size={16} />
              <span>Compliance logs and audit trails (deleted unless exported first)</span>
            </div>
          </div>

          {uninstallInfo?.data_paths?.length ? (
            <details className="uninstall-paths">
              <summary>Data locations</summary>
              <div className="uninstall-paths-meta">
                Platform: <span className="mono">{uninstallInfo.platform || 'Unknown'}</span>
              </div>
              <ul>
                {uninstallInfo.data_paths.map((p) => (
                  <li key={p}>
                    <span className="mono">{p}</span>
                  </li>
                ))}
              </ul>
            </details>
          ) : null}
          
          
          <div className="warning-box">
            <Icon name="alert-triangle" size={16} color="var(--color-error)" />
            <span>This action cannot be undone. All data will be permanently deleted.</span>
          </div>

          {statusMessage && (
            <div className={`uninstall-status-box uninstall-status-${statusMessage.variant}`}>
              <Icon
                name={statusMessage.variant === 'error' ? 'alert-circle' : 'alert-triangle'}
                size={16}
              />
              <span>{statusMessage.message}</span>
            </div>
          )}

          {!hasExportedAuditLogs ? (
            <label className="uninstall-ack">
              <input
                type="checkbox"
                checked={acknowledgedLogDeletion}
                onChange={(e) => setAcknowledgedLogDeletion(e.target.checked)}
              />
              <span>I understand audit logs on this device will be deleted during uninstall unless I export first.</span>
            </label>
          ) : (
            <div className="uninstall-status-box uninstall-status-warning">
              <Icon name="check-circle" size={16} />
              <span>Audit logs were exported in this session. You do not need to confirm deletion again.</span>
            </div>
          )}
        </div>
        
        <div className="modal-actions">
          <button className="btn btn-secondary" onClick={handleExportFirst} disabled={isUninstalling || isExporting}>
            <Icon name="download" size={16} />
            {isExporting ? 'Exporting...' : 'Export Audit Logs First'}
          </button>
          <button 
            className="btn btn-danger" 
            onClick={handleUninstall}
            disabled={isUninstalling || isExporting}
          >
            <Icon name="trash-2" size={16} />
            {isUninstalling ? 'Uninstalling...' : 'Uninstall Anyway'}
          </button>
          <button className="btn btn-secondary" onClick={onClose}>
            Cancel
          </button>
        </div>
      </div>
    </div>
  );
};
