import React, { useEffect, useState } from 'react';
import { observer } from 'mobx-react-lite';
import './UndoTemplateSwitchToast.css';

interface UndoTemplateSwitchToastProps {
  isVisible: boolean;
  onUndo: () => void;
  onDismiss: () => void;
  oldTemplateName: string;
  newTemplateName: string;
}

export const UndoTemplateSwitchToast: React.FC<UndoTemplateSwitchToastProps> = observer(({
  isVisible,
  onUndo,
  onDismiss,
  oldTemplateName,
  newTemplateName
}) => {
  const [timeLeft, setTimeLeft] = useState(10);
  const [isPaused, setIsPaused] = useState(false);

  useEffect(() => {
    if (!isVisible) return;

    let interval: ReturnType<typeof setInterval> | null = null;
    
    if (!isPaused && timeLeft > 0) {
      interval = setInterval(() => {
        setTimeLeft(prev => {
          if (prev <= 1) {
            onDismiss();
            return 0;
          }
          return prev - 1;
        });
      }, 1000);
    }

    return () => {
      if (interval) clearInterval(interval);
    };
  }, [isVisible, timeLeft, isPaused, onDismiss]);

  useEffect(() => {
    if (isVisible) {
      setTimeLeft(10);
      setIsPaused(false);
    }
  }, [isVisible]);

  if (!isVisible) return null;

  const handleUndo = () => {
    onUndo();
    onDismiss();
  };

  const handlePause = () => {
    setIsPaused(!isPaused);
  };

  const formatTime = (seconds: number) => {
    return `${seconds}s`;
  };

  return (
    <div className="undo-toast">
      <div className="toast-content">
        <div className="toast-icon">🔄</div>
        <div className="toast-text">
          <div className="toast-title">Template Switched</div>
          <div className="toast-description">
            Changed from <strong>{oldTemplateName}</strong> to <strong>{newTemplateName}</strong>
          </div>
        </div>
        <div className="toast-actions">
          <button
            className="pause-btn"
            onClick={handlePause}
            title={isPaused ? 'Resume countdown' : 'Pause countdown'}
          >
            {isPaused ? '▶️' : '⏸️'}
          </button>
          <button className="undo-btn" onClick={handleUndo}>
            Undo
          </button>
          <button className="dismiss-btn" onClick={onDismiss}>
            ×
          </button>
        </div>
      </div>
      
      <div className="toast-progress">
        <div 
          className="progress-bar" 
          style={{ '--progress-width': `${(timeLeft / 10) * 100}%` } as React.CSSProperties}
        />
        <div className="time-left">{formatTime(timeLeft)}</div>
      </div>
    </div>
  );
});
