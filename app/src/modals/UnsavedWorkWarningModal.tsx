import React from 'react';
import { observer } from 'mobx-react-lite';
import { Icon } from '../components/Icon';
import './UnsavedWorkWarningModal.css';

interface UnsavedWorkWarningModalProps {
  isOpen: boolean;
  onContinue: () => void;
  onCancel: () => void;
  workType?: 'measures' | 'tables' | 'general';
  workCount?: number;
  context?: 'note' | 'app'; // Whether closing a note or the entire app
}

export const UnsavedWorkWarningModal: React.FC<UnsavedWorkWarningModalProps> = observer(({
  isOpen,
  onContinue,
  onCancel,
  workType = 'general',
  workCount = 0,
  context = 'app'
}) => {
  if (!isOpen) return null;

  const getWorkDescription = () => {
    switch (workType) {
      case 'measures':
        return workCount > 1 
          ? `${workCount} extracted measures with your edits`
          : 'extracted measures with your edits';
      case 'tables':
        return workCount > 1
          ? `${workCount} imported tables with your changes`
          : 'imported tables with your changes';
      default:
        return 'your unsaved work';
    }
  };

  const getDetailMessage = () => {
    switch (workType) {
      case 'measures':
        return 'Your measure extractions, edits, and any corrections you\'ve made in this note will be permanently lost. This includes any scales, scores, and interpretations you\'ve reviewed or modified.';
      case 'tables':
        return 'Your imported tables and any modifications you\'ve made in this note will be permanently lost. This includes any data you\'ve edited or formatted.';
      default:
        return 'Any unsaved changes, extractions, or edits you\'ve made in this note will be permanently lost.';
    }
  };

  const getSuggestion = () => {
    switch (workType) {
      case 'measures':
        return 'Consider using "Export CSV" or "Copy JSON" to download your measures, or "Use as Facts" to include them in your current session before closing.';
      case 'tables':
        return 'Consider exporting your tables or copying the data you need before closing.';
      default:
        return 'Consider exporting or copying any important work before closing.';
    }
  };

  return (
    <div className="unsaved-work-modal-overlay" role="dialog" aria-modal="true">
      <div className="unsaved-work-modal">
        {/* Header */}
        <div className="unsaved-work-modal-header">
          <div className="unsaved-work-icon-container">
            <Icon name="alert-triangle" size={24} className="unsaved-work-icon" />
          </div>
          <div className="unsaved-work-header-content">
            <h2 className="unsaved-work-title">
              You're about to lose {getWorkDescription()}
            </h2>
            <p className="unsaved-work-subtitle">
              This action cannot be undone
            </p>
          </div>
        </div>

        {/* Body */}
        <div className="unsaved-work-modal-body">
          <div className="unsaved-work-warning-box">
            <div className="unsaved-work-warning-content">
              <p className="unsaved-work-detail">
                {getDetailMessage()}
              </p>
              
              <div className="unsaved-work-suggestion">
                <Icon name="lightbulb" size={16} className="suggestion-icon" />
                <span>{getSuggestion()}</span>
              </div>
            </div>
          </div>

          <div className="unsaved-work-privacy-note">
            <Icon name="shield" size={14} className="privacy-icon" />
            <span>
              For PHI safety, LocalScribe never persists extracted measures, tables, or facts beyond your current session. 
              All data exists only in memory and disappears when you close the app.
            </span>
          </div>
        </div>

        {/* Footer */}
        <div className="unsaved-work-modal-footer">
          <button 
            className="btn btn-secondary unsaved-work-cancel-btn"
            onClick={onCancel}
            autoFocus
          >
            <Icon name="arrow-left" size={16} />
            {context === 'note' ? 'Keep Note Open' : 'Keep Working'}
          </button>
          
          <button 
            className="btn btn-danger unsaved-work-continue-btn"
            onClick={onContinue}
          >
            <Icon name="x" size={16} />
            {context === 'note' ? 'Close Note Anyway' : 'Close App Anyway'}
          </button>
        </div>
      </div>
    </div>
  );
});

export default UnsavedWorkWarningModal;
