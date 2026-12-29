import React from 'react';
import { observer } from 'mobx-react-lite';
import { ValidationStatus } from '../types';
import './OutputQualityRow.css';

interface OutputQualityRowProps {
  status: ValidationStatus;
  onDetailsClick: () => void;
  className?: string;
}

export const OutputQualityRow: React.FC<OutputQualityRowProps> = observer(({ 
  status, 
  onDetailsClick, 
  className = '' 
}) => {
  const getStatusLabel = (status: ValidationStatus) => {
    switch (status) {
      case 'ready': return 'Ready to Export';
      case 'warnings': return 'Warnings Found';
      case 'issues': return 'Issues Found';
      default: return 'Not Validated';
    }
  };

  return (
    <div className={`output-quality-row ${className}`} data-status={status}>
      <div className="quality-indicator">
        <div className="quality-dot" />
        <span className="quality-label">{getStatusLabel(status)}</span>
      </div>
      <button 
        className="details-button"
        onClick={onDetailsClick}
        type="button"
      >
        Details
      </button>
    </div>
  );
});
