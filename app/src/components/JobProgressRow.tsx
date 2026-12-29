import React from 'react';

export interface JobProgressRowProps {
  progress: number;
  className?: string;
}

export const JobProgressRow: React.FC<JobProgressRowProps> = ({ progress, className = '' }) => {
  const percent = Math.round(progress * 100);
  return (
    <div className={`queue-progress-row ${className}`}>
      <div className="queue-progress-track" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent}>
        <div
          className="queue-progress-fill"
          style={{ width: `${percent}%` }}
        />
      </div>
      <div className="queue-progress-percent">{percent}%</div>
    </div>
  );
};
