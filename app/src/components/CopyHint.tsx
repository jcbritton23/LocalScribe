import React from 'react';
import { getIconComponent } from '../utils/iconMapping';

interface CopyHintProps {
  title?: string;
  text: string;
  onCopy?: (text: string) => void;
  className?: string;
}

const CopyHint: React.FC<CopyHintProps> = ({
  title,
  text,
  onCopy,
  className = ''
}) => {
  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      if (onCopy) {
        onCopy(text);
      }
      // Optional: Show a brief success indicator
    } catch (error) {
      console.error('Failed to copy text:', error);
    }
  };

  const CopyIcon = getIconComponent('copy');

  return (
    <div className={`r-panel panel-3d copy-hint ${className}`}>
      {title && (
        <h4 className="copy-hint-title">{title}</h4>
      )}
      <p className="copy-hint-text">{text}</p>
      <div className="copy-hint-actions">
        <button
          className="r-button copy-button"
          onClick={handleCopy}
          title="Copy to clipboard"
        >
          {CopyIcon && <CopyIcon size={16} />}
          Copy
        </button>
      </div>
      <div className="text-muted copy-disclaimer">
        These are informational, not legal advice.
      </div>
    </div>
  );
};

export default CopyHint;
