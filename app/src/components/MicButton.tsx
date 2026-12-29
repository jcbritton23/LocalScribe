import React, { useState, useEffect, useRef } from 'react';
import { observer } from 'mobx-react-lite';
import { dictationStore } from '../stores/dictationStore';
import { getIconComponent } from '../utils/iconMapping';
import './MicButton.css';

interface MicButtonProps {
  onPartialText?: (text: string) => void;
  onFinalText?: (text: string) => void;
  className?: string;
  size?: 'small' | 'medium' | 'large';
}

export const MicButton: React.FC<MicButtonProps> = observer(({
  onPartialText,
  onFinalText,
  className = '',
  size = 'medium'
}) => {
  // Use dictationStore directly (it's a singleton)
  const [isPressed, setIsPressed] = useState(false);
  const [isHovered, setIsHovered] = useState(false);
  const buttonRef = useRef<HTMLButtonElement>(null);

  // Handle partial text updates
  useEffect(() => {
    if (onPartialText && dictationStore.state.partialTranscript) {
      onPartialText(dictationStore.state.partialTranscript);
    }
  }, [dictationStore.state.partialTranscript, onPartialText]);

  // Handle final text updates
  useEffect(() => {
    if (onFinalText && dictationStore.state.currentTranscript) {
      onFinalText(dictationStore.state.currentTranscript);
    }
  }, [dictationStore.state.currentTranscript, onFinalText]);

  // Handle mouse down (hold to talk mode)
  const handleMouseDown = () => {
    if (dictationStore.settings.engine !== undefined) { // Check if dictation is configured
      setIsPressed(true);
      dictationStore.startRecording();
    }
  };

  // Handle mouse up (hold to talk mode)
  const handleMouseUp = () => {
    if (dictationStore.settings.engine !== undefined) {
      setIsPressed(false);
      dictationStore.stopRecording();
    }
  };

  // Handle mouse leave (hold to talk mode)
  const handleMouseLeave = () => {
    if (dictationStore.settings.engine !== undefined && isPressed) {
      setIsPressed(false);
      dictationStore.stopRecording();
    }
  };

  // Handle click (tap to start/stop mode)
  const handleClick = () => {
    if (dictationStore.settings.engine !== undefined) {
      if (dictationStore.state.isRecording) {
        dictationStore.stopRecording();
      } else {
        dictationStore.startRecording();
      }
    }
  };

  // Handle key down for push-to-talk
  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      const isTypingTarget = !!target && (
        target.tagName === 'INPUT' ||
        target.tagName === 'TEXTAREA' ||
        (target as HTMLElement).isContentEditable === true
      );
      if (isTypingTarget) return;
      // Use Space as default PTT key
      if (event.code === 'Space') {
        setIsPressed(true);
        dictationStore.startRecording();
      }
    };

    const handleKeyUp = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      const isTypingTarget = !!target && (
        target.tagName === 'INPUT' ||
        target.tagName === 'TEXTAREA' ||
        (target as HTMLElement).isContentEditable === true
      );
      if (isTypingTarget) return;
      if (event.code === 'Space') {
        setIsPressed(false);
        dictationStore.stopRecording();
      }
    };

    // Always enable keyboard events for now
    document.addEventListener('keydown', handleKeyDown);
    document.addEventListener('keyup', handleKeyUp);

    return () => {
      document.removeEventListener('keydown', handleKeyDown);
      document.removeEventListener('keyup', handleKeyUp);
    };
  }, []);

  // Get button size classes
  const getSizeClasses = () => {
    switch (size) {
      case 'small':
        return 'w-8 h-8 text-sm';
      case 'large':
        return 'w-16 h-16 text-2xl';
      default:
        return 'w-12 h-12 text-lg';
    }
  };

  // Get status indicator
  const getStatusIndicator = () => {
    const MicIcon = getIconComponent('mic');
    // Check if any STT models are available
    const hasModels = dictationStore.state.modelStatus.live_stt;

    if (!hasModels) {
      return <MicIcon className="text-muted" />; // No models available
    }
    if (dictationStore.state.isRecording) {
      return <MicIcon className="text-red-500" />; // Recording
    }
    if (isPressed) {
      return <MicIcon className="text-blue-500" />; // Pressed
    }
    if (isHovered) {
      return <MicIcon className="text-blue-400" />; // Hovered
    }
    return <MicIcon />; // Default
  };

  // Get button state classes
  const getButtonStateClasses = () => {
    let classes = 'transition-all duration-200 ease-in-out';

    // Check if any STT models are available
    const hasModels = dictationStore.state.modelStatus.live_stt;

    if (!hasModels) {
      classes += ' opacity-50 cursor-not-allowed';
    } else if (dictationStore.state.isRecording) {
      classes += ' bg-red-500 text-white shadow-lg scale-105';
    } else if (isPressed) {
      classes += ' bg-blue-500 text-white shadow-md scale-95';
    } else if (isHovered) {
      classes += ' bg-blue-400 text-white shadow-md';
    } else {
      classes += ' bg-gray-200 text-gray-700 hover:bg-gray-300';
    }

    return classes;
  };

  // Get tooltip text
  const getTooltipText = () => {
    // Check if any STT models are available
    const hasModels = dictationStore.state.modelStatus.live_stt;

    if (!hasModels) {
      return 'No speech-to-text models available';
    }

    if (dictationStore.state.isRecording) {
      return 'Recording... Click to stop';
    }

    return 'Click to start recording • Spacebar: Push-to-talk';
  };

  return (
    <div className="relative inline-block">
      <button
        ref={buttonRef}
        className={`
          ${getSizeClasses()}
          ${getButtonStateClasses()}
          rounded-full border-2 border-gray-300
          flex items-center justify-center
          focus:outline-none focus:ring-2 focus:ring-blue-500 focus:ring-offset-2
          ${className}
        `}
        onMouseDown={handleMouseDown}
        onMouseUp={handleMouseUp}
        onMouseLeave={() => {
          handleMouseLeave();
          setIsHovered(false);
        }}
        onClick={handleClick}
        onMouseEnter={() => setIsHovered(true)}
        disabled={!dictationStore.state.modelStatus.live_stt}
        title={getTooltipText()}
        aria-label="Microphone button for dictation"
        aria-pressed={dictationStore.state.isRecording}
      >
        <span className="select-none">{getStatusIndicator()}</span>
      </button>

      {/* Mic Level Meter - Disabled for now since mic level isn't implemented */}
      {false && (
        <div className="absolute -bottom-2 left-1/2 transform -translate-x-1/2">
          <div className="w-full h-1 bg-gray-200 rounded-full overflow-hidden">
            <div
              className="h-full bg-green-500 transition-all duration-100 ease-out mic-level-fill"
              style={{ width: '50%' }}
            />
          </div>
        </div>
      )}

      {/* Recording Indicator */}
      {dictationStore.state.isRecording && (
        <div className="absolute -top-2 -right-2">
          <div className="w-3 h-3 bg-red-500 rounded-full animate-pulse" />
        </div>
      )}

      {/* Connection Status */}
      <div className="absolute -bottom-6 left-1/2 transform -translate-x-1/2">
        <span className="text-xs text-gray-500 whitespace-nowrap">
          {dictationStore.getEngineStatusText()}
        </span>
      </div>
    </div>
  );
});
