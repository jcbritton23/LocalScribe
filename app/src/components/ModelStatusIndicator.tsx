import React from 'react';
import { observer } from 'mobx-react-lite';
import { modelSettingsStore } from '../stores/modelSettingsStore';
import './ModelStatusIndicator.css';

interface ModelStatusIndicatorProps {
  className?: string;
}

export const ModelStatusIndicator: React.FC<ModelStatusIndicatorProps> = observer(({ className = '' }) => {
  const getStatusInfo = () => {
    const status = modelSettingsStore.status;
    const currentModel = modelSettingsStore.currentModel;
    
    switch (status) {
      case 'ready':
        return {
          stateClass: 'ready',
          label: currentModel ? currentModel.name : 'Ready'
        };
      case 'loading':
        return {
          stateClass: 'loading',
          label: 'Warming up...'
        };
      case 'error':
        return {
          stateClass: 'error',
          label: 'Error'
        };
      case 'idle':
      default:
        return {
          stateClass: 'error',
          label: 'No Model'
        };
    }
  };

  const statusInfo = getStatusInfo();

  return (
    <div className={`model-status-indicator ${className}`}>
      <span className="model-chip" title={`Status: ${statusInfo.label}`} aria-label={`Status: ${statusInfo.label}`}>
        <span className={`model-dot ${statusInfo.stateClass}`} />
        <span className="model-label">{statusInfo.label}</span>
      </span>
    </div>
  );
});
