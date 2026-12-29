import React from 'react';
import { observer } from 'mobx-react-lite';
import { ValidationResult, QualityCheck, ValidationStatus } from '../types';
import { Icon } from '../components/Icon';
import { useBodyScrollLock } from '../utils/bodyScroll';
import { useOverlayClickGuard, animatedCloseFromElement } from '../utils/overlayGuards';
import './ValidationReportModal.css';

interface ValidationReportModalProps {
  isOpen: boolean;
  onClose: () => void;
  validation: ValidationResult;
}

export const ValidationReportModal: React.FC<ValidationReportModalProps> = observer(({
  isOpen,
  onClose,
  validation
}) => {
  useBodyScrollLock(isOpen);
  const overlayHandlers = useOverlayClickGuard(onClose);
  if (!isOpen) return null;

  const getStatusColor = (status: ValidationStatus) => {
    switch (status) {
      case 'ready': return 'var(--color-ok)';
      case 'warnings': return 'var(--color-warn)';
      case 'issues': return 'var(--color-error)';
      default: return 'var(--color-text-muted)';
    }
  };

  const getStatusLabel = (status: ValidationStatus) => {
    switch (status) {
      case 'ready': return 'Ready to Export';
      case 'warnings': return 'Warnings Found';
      case 'issues': return 'Issues Found';
      default: return 'Not Validated';
    }
  };

  return (
    <div className="modal-overlay" onMouseDown={overlayHandlers.onMouseDown} onClick={overlayHandlers.onClick}>
      <div className="modal-content validation-modal r-modal" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <div className="header-content">
            <h2>Validation Report</h2>
            <div className="validation-summary">
              <div
                className="summary-dot"
                style={{ '--status-bg-color': getStatusColor(validation.status) } as React.CSSProperties}
              />
              <span className="summary-status">{getStatusLabel(validation.status)}</span>
            </div>
          </div>
          <button className="modal-close-btn" onClick={(e) => animatedCloseFromElement(e.currentTarget as HTMLElement, onClose)} aria-label="Close"><Icon name="x" size={16} aria-hidden /></button>
        </div>

        <div className="modal-body">
          <div className="validation-overview">
            <div className="overview-stats">
              {validation.validationTime && (
                <div className="stat-item">
                  <span className="stat-label">Validation Time:</span>
                  <span className="stat-value">{validation.validationTime}ms</span>
                </div>
              )}
              {validation.targetTokenCount && validation.actualTokenCount && (
                <div className="stat-item">
                  <span className="stat-label">Token Count:</span>
                  <span className="stat-value">
                    {validation.actualTokenCount} / {validation.targetTokenCount}
                  </span>
                </div>
              )}
            </div>
          </div>

          <div className="validation-section">
            <h3>Section Validation</h3>
            <table className="validation-table">
              <thead>
                <tr>
                  <th>Section</th>
                  <th>Result</th>
                  <th>Notes</th>
                </tr>
              </thead>
              <tbody>
                {validation.sectionMatches.map((match, index) => (
                  <tr key={index} className={match.ok ? 'valid' : 'invalid'}>
                    <td className="section-name">{match.section}</td>
                    <td>
                      <span className={`status-badge ${match.ok ? 'valid' : 'invalid'}`}>
                        {match.ok ? 'OK' : 'FAIL'}
                      </span>
                    </td>
                    <td className="section-notes">
                      {match.notes && (
                        <div className="validation-notes">
                          {match.notes}
                        </div>
                      )}
                      {!match.ok && match.missing && (
                        <div className="validation-notes error">
                          <strong>Missing:</strong> {match.missing.join(', ')}
                        </div>
                      )}
                      {match.extra && (
                        <div className="validation-notes warning">
                          <strong>Extra:</strong> {match.extra.join(', ')}
                        </div>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className="validation-section">
            <h3>Quality Checks</h3>
            <table className="validation-table">
              <thead>
                <tr>
                  <th>Check</th>
                  <th>Status</th>
                  <th>Details</th>
                </tr>
              </thead>
              <tbody>
                {(validation.qualityChecks || []).map((qc: QualityCheck, i: number) => (
                  <tr key={i} className={qc.pass ? 'valid' : 'invalid'}>
                    <td className="section-name">{qc.label}</td>
                    <td>
                      <span className={`status-badge ${qc.pass ? 'valid' : 'invalid'}`}>
                        {qc.pass ? 'OK' : 'FAIL'}
                      </span>
                    </td>
                    <td className="section-notes">{qc.note || ''}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </div>
  );
});
