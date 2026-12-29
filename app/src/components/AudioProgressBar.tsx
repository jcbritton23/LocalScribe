import React from 'react';
import './AudioProgressBar.css';

interface AudioProgressBarProps {
  progress: number; // 0-100
  estimatedTimeRemaining?: number; // seconds
  className?: string;
}

export const AudioProgressBar: React.FC<AudioProgressBarProps> = ({
  progress,
  estimatedTimeRemaining,
  className = ''
}) => {
  const formatTime = (seconds: number): string => {
    if (seconds < 60) {
      return `${Math.round(seconds)}s`;
    } else if (seconds < 3600) {
      const minutes = Math.round(seconds / 60);
      return `${minutes}m`;
    } else {
      const hours = Math.round(seconds / 3600);
      return `${hours}h`;
    }
  };

  const getProgressColor = (progress: number): string => {
    // Always use accent color for consistency with project theme
    return 'var(--color-accent)';
  };

  return (
    <div className={`audio-progress-container ${className}`}>
      <div className="audio-progress-header">
        <div className="audio-progress-title">
          <span>Transcribing Audio</span>
        </div>
        <div className="audio-progress-percentage">
          {Math.round(progress)}%
        </div>
      </div>
      
      <div className="audio-progress-bar-wrapper">
        <div 
          className="audio-progress-bar"
          style={{
            '--progress': `${progress}%`,
            '--progress-color': getProgressColor(progress)
          } as React.CSSProperties}
        >
          <div className="audio-progress-fill" />
          <div className="audio-progress-glow" />
        </div>
      </div>
      
      <div className="audio-progress-footer">
        {estimatedTimeRemaining !== undefined && estimatedTimeRemaining > 0 && (
          <div className="audio-progress-time">
            {formatTime(estimatedTimeRemaining)} remaining
          </div>
        )}
      </div>
    </div>
  );
};
