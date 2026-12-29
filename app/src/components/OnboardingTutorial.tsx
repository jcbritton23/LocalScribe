import React, { useState, useCallback, useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { observer } from 'mobx-react-lite';
import { ChevronLeft, ChevronRight, Download, Edit3, Zap, Copy, Sparkles, FileText, Clock } from 'lucide-react';
import { Icon } from './Icon';
import { settingsStore } from '../stores/settingsStore';
import './OnboardingTutorial.css';

/* ------------------------------------------------------------------ */
/*  Slide definitions                                                  */
/* ------------------------------------------------------------------ */

type CaretDirection = 'left' | 'right' | 'top' | 'bottom' | 'none';

interface SlidePosition {
  top?: string;
  bottom?: string;
  left?: string;
  right?: string;
  caret: CaretDirection;
}

interface Slide {
  title: string;
  icon: React.ReactNode;
  body: React.ReactNode;
  position: SlidePosition;
  actionLabel?: string;
  onAction?: () => void;
  /** CSS selector to highlight when this slide is active */
  highlightSelector?: string;
  /** If true, the highlighted element will be scrolled into view */
  scrollToHighlight?: boolean;
  /** Side-effect to run when entering this slide (e.g. expand a section) */
  onEnter?: () => void;
  /** Cleanup when leaving this slide */
  onLeave?: () => void;
}

/* ------------------------------------------------------------------ */
/*  Highlight helpers                                                  */
/* ------------------------------------------------------------------ */

const HIGHLIGHT_CLASS = 'onboarding-highlight-target';
const HIGHLIGHT_FLASH_CLASS = 'onboarding-highlight-flash';

/** Add persistent highlight + a one-shot color flash, and optionally scroll into view */
function addHighlight(selector?: string, scrollIntoView?: boolean) {
  if (!selector) return;
  const els = document.querySelectorAll(selector);
  if (els.length === 0) return;

  els.forEach((el) => {
    el.classList.add(HIGHLIGHT_CLASS);
    // Trigger the color flash (runs once, ~1.5s)
    el.classList.add(HIGHLIGHT_FLASH_CLASS);
    const onEnd = () => {
      el.classList.remove(HIGHLIGHT_FLASH_CLASS);
      el.removeEventListener('animationend', onEnd);
    };
    el.addEventListener('animationend', onEnd);
  });

  if (scrollIntoView) {
    // Prioritize scrolling to the compose button if present
    const primary = Array.from(els).find((el) => el.classList.contains('compose-btn')) || els[0];
    primary.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }
}

function removeHighlight(selector?: string) {
  if (!selector) return;
  document.querySelectorAll(selector).forEach((el) => {
    el.classList.remove(HIGHLIGHT_CLASS);
    el.classList.remove(HIGHLIGHT_FLASH_CLASS);
  });
}

function removeAllHighlights() {
  document.querySelectorAll(`.${HIGHLIGHT_CLASS}, .${HIGHLIGHT_FLASH_CLASS}`).forEach((el) => {
    el.classList.remove(HIGHLIGHT_CLASS);
    el.classList.remove(HIGHLIGHT_FLASH_CLASS);
  });
}

/* ------------------------------------------------------------------ */
/*  Component                                                          */
/* ------------------------------------------------------------------ */

interface OnboardingTutorialProps {
  isOpen: boolean;
  onClose: () => void;
  onOpenSettingsTab?: (tab: string) => void;
}

export const OnboardingTutorial: React.FC<OnboardingTutorialProps> = observer(({
  isOpen,
  onClose,
  onOpenSettingsTab,
}) => {
  const [currentSlide, setCurrentSlide] = useState(0);
  const [isFading, setIsFading] = useState(false);
  const prevSlideRef = useRef<number>(-1);

  const settings = settingsStore.getUnifiedSettings();
  const [showOnStartup, setShowOnStartup] = useState(settings.showTutorialOnStartup);

  useEffect(() => {
    setShowOnStartup(settings.showTutorialOnStartup);
  }, [settings.showTutorialOnStartup]);

  // Reset slide to 0 when tutorial opens
  useEffect(() => {
    if (isOpen) {
      setCurrentSlide(0);
      prevSlideRef.current = -1;
    } else {
      removeAllHighlights();
    }
  }, [isOpen]);

  useEffect(() => {
    if (typeof document === 'undefined') return;
    document.body.classList.toggle('onboarding-open', isOpen);
    return () => {
      document.body.classList.remove('onboarding-open');
    };
  }, [isOpen]);

  /* ---- Slide side-effects ---- */

  const handleOpenModels = useCallback(() => {
    if (onOpenSettingsTab) {
      onOpenSettingsTab('models');
    }
  }, [onOpenSettingsTab]);

  const expandDraftQueue = useCallback(() => {
    // Dispatch event so LeftNav can expand the Draft Queue section
    window.dispatchEvent(new CustomEvent('tutorial-expand-draft-queue'));
  }, []);

  /* ---- Build slides ---- */

  const slides: Slide[] = [
    // 1 — Welcome (centered)
    {
      title: 'Welcome to LocalScribe',
      icon: <Sparkles size={20} />,
      body: (
        <>
          <p>
            AI-assisted clinical note-taking that runs entirely on your device.
            Your patient data never leaves this machine.
          </p>
          <p>
            Let's walk through the basics to get you started.
          </p>
        </>
      ),
      position: { top: '50%', left: '50%', caret: 'none' },
    },
    // 2 — Download Models
    {
      title: 'Download Models',
      icon: <Download size={20} />,
      body: (
        <>
          <p>
            To generate notes, you'll need to download at least one AI language model
            and one audio model for dictation.
          </p>
          <p>
            Click below to open Model Settings, or find it in the left sidebar under Settings.
          </p>
        </>
      ),
      position: { top: '35%', left: '300px', caret: 'left' },
      actionLabel: 'Open Model Settings',
      onAction: handleOpenModels,
      highlightSelector: '[data-onboarding-target="settings-button"]',
    },
    // 3 — Clinical Input
    {
      title: 'Clinical Input',
      icon: <FileText size={20} />,
      body: (
        <>
          <p>
            Type, paste, or use the dictation widget to record your clinical content
            in the input area.
          </p>
          <p>
            You can also attach reference documents for extra context.
          </p>
        </>
      ),
      position: { top: '120px', left: '50%', caret: 'top' },
      highlightSelector: '[data-onboarding-target="clinical-input-panel"]',
    },
    // 4 — Generate a Draft + Draft Queue
    {
      title: 'Generate a Draft',
      icon: <Zap size={20} />,
      body: (
        <>
          <p>
            Click <strong>"Create New Draft"</strong> to generate a clinical note
            from your input and template.
          </p>
          <p>
            Track generation progress in the <strong>Draft Queue</strong> in the left sidebar.
          </p>
        </>
      ),
      position: { bottom: '55%', left: '50%', caret: 'bottom' },
      highlightSelector: '[data-onboarding-target="create-draft-button"]',
      scrollToHighlight: true,
      onEnter: expandDraftQueue,
    },
    // 5 — Clinical Output
    {
      title: 'Clinical Output',
      icon: <Edit3 size={20} />,
      body: (
        <>
          <p>
            Review and edit the generated draft directly in the output pane.
            Use the <strong>Refine</strong> tools to adjust tone, length, or formatting.
          </p>
        </>
      ),
      position: { bottom: '180px', left: '50%', caret: 'bottom' },
      highlightSelector: '[data-onboarding-target="output-panel"]',
      scrollToHighlight: true,
    },
    // 6 — Export or Copy
    {
      title: 'Copy & Export',
      icon: <Copy size={20} />,
      body: (
        <>
          <p>
            Copy your finished note to paste into your EHR, or export it as an
            encrypted PDF.
          </p>
          <p>
            <strong>Important:</strong> Draft content is not saved when you close a
            note or quit the app, so always copy or export first.
          </p>
        </>
      ),
      position: { bottom: '120px', left: '50%', caret: 'bottom' },
      highlightSelector: '[data-onboarding-target="copy-document"], [data-onboarding-target="export-document"]',
      scrollToHighlight: true,
    },
    // 7 — Product access
    {
      title: 'All Features Included',
      icon: <Clock size={20} />,
      body: (
        <>
          <p>
            LocalScribe is currently <strong>free to use</strong>, and all core
            drafting features are available in the app.
          </p>
          <p>
            Use <strong>Create New Draft</strong>, <strong>Refine</strong>, and
            <strong> Create New Document From</strong> as part of your normal workflow.
          </p>
        </>
      ),
      position: { top: '50%', left: '50%', caret: 'none' },
    },
    // 8 — There's More to Explore
    {
      title: "There's More to Explore",
      icon: <Sparkles size={20} />,
      body: (
        <>
          <p>
            Customize your experience with <strong>writing styles</strong>,{' '}
            <strong>custom templates</strong>, <strong>reference libraries</strong>,{' '}
            <strong>dictation settings</strong>, and more.
          </p>
          <p>
            Visit our Support Hub for detailed guides and tips.
          </p>
          <a
            className="onboarding-link"
            href="https://www.localscribe.co/support-hub"
            target="_blank"
            rel="noopener noreferrer"
          >
            <Icon name="external-link" size={14} />
            Open Support Hub
          </a>
        </>
      ),
      position: { top: '50%', left: '50%', caret: 'none' },
    },
  ];

  const totalSlides = slides.length;
  const slide = slides[currentSlide];
  const isFirst = currentSlide === 0;
  const isLast = currentSlide === totalSlides - 1;

  /* ---- Run slide enter/leave + highlight ---- */

  useEffect(() => {
    if (!isOpen) return;

    const prevIdx = prevSlideRef.current;
    const prevSlide = prevIdx >= 0 && prevIdx < slides.length ? slides[prevIdx] : null;

    // Leave previous slide
    if (prevSlide) {
      removeHighlight(prevSlide.highlightSelector);
      prevSlide.onLeave?.();
    }

    // If the previous slide scrolled down but the current one does not,
    // scroll the main content area back to the top so the user isn't stranded.
    if (prevSlide?.scrollToHighlight && !slide.scrollToHighlight) {
      const mainContent = document.querySelector('.editor-main');
      if (mainContent) {
        mainContent.scrollTo({ top: 0, behavior: 'smooth' });
      }
    }

    // Enter current slide
    addHighlight(slide.highlightSelector, slide.scrollToHighlight);
    slide.onEnter?.();

    prevSlideRef.current = currentSlide;

    return () => {
      removeHighlight(slide.highlightSelector);
    };
  }, [currentSlide, isOpen]);

  /* ---- Navigation ---- */

  const animateToSlide = useCallback((next: number) => {
    setIsFading(true);
    setTimeout(() => {
      setCurrentSlide(next);
      setIsFading(false);
    }, 180);
  }, []);

  const handlePrev = useCallback(() => {
    if (currentSlide > 0) animateToSlide(currentSlide - 1);
  }, [currentSlide, animateToSlide]);

  const handleNext = useCallback(() => {
    if (currentSlide < totalSlides - 1) {
      animateToSlide(currentSlide + 1);
    }
  }, [currentSlide, totalSlides, animateToSlide]);

  const handleFinish = useCallback(() => {
    removeAllHighlights();
    onClose();
  }, [onClose]);

  const handleClose = useCallback(() => {
    removeAllHighlights();
    onClose();
  }, [onClose]);

  /* ---- Show on startup toggle ---- */

  const handleToggleStartup = useCallback((checked: boolean) => {
    setShowOnStartup(checked);
    void settingsStore.updateLegacySettings({ showTutorialOnStartup: checked });
  }, []);

  /* ---- Keyboard nav ---- */

  useEffect(() => {
    if (!isOpen) return;
    const handler = (e: KeyboardEvent) => {
      if (e.key === 'ArrowRight') {
        if (isLast) handleFinish();
        else handleNext();
      } else if (e.key === 'ArrowLeft') {
        handlePrev();
      }
      // No Escape close — only X button closes the tutorial
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [isOpen, isLast, handleNext, handlePrev, handleFinish]);

  /* ---- Positioning ---- */

  const getPopoverStyle = (): React.CSSProperties => {
    const pos = slide.position;
    const style: React.CSSProperties = { position: 'fixed' };

    if (pos.caret === 'none') {
      style.top = '50%';
      style.left = '50%';
      style.transform = 'translate(-50%, -50%)';
      return style;
    }

    if (pos.top) style.top = pos.top;
    if (pos.bottom) style.bottom = pos.bottom;
    if (pos.left) style.left = pos.left;
    if (pos.right) style.right = pos.right;

    switch (pos.caret) {
      case 'left':
        style.transform = 'translateY(-50%)';
        break;
      case 'right':
        style.transform = 'translateY(-50%)';
        break;
      case 'top':
        style.transform = 'translateX(-50%)';
        break;
      case 'bottom':
        style.transform = 'translateX(-50%)';
        break;
    }

    return style;
  };

  /* ---- Render ---- */

  if (!isOpen) return null;

  return createPortal(
    <>
      {/* Transparent overlay — blocks nothing, no blur, no scrim */}
      <div className="onboarding-overlay" />

      {/* Popover */}
      <div
        className="onboarding-popover"
        data-caret={slide.position.caret}
        style={getPopoverStyle()}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header row: icon badge + title + close */}
        <div className="onboarding-header-row">
          <div className="onboarding-icon-badge">
            {slide.icon}
          </div>
          <div className="onboarding-header-text">
            <h3>{slide.title}</h3>
            <button
              className="onboarding-close-btn"
              onClick={handleClose}
              aria-label="Close tutorial"
            >
              <Icon name="x" size={16} aria-hidden />
            </button>
          </div>
        </div>

        {/* Body */}
        <div className={`onboarding-body onboarding-slide-content${isFading ? ' fading' : ''}`}>
          {slide.body}

          {slide.actionLabel && slide.onAction && (
            <button className="onboarding-action-btn" onClick={slide.onAction}>
              {slide.actionLabel}
            </button>
          )}
        </div>

        {/* Footer */}
        <div className="onboarding-footer">
          <label className="onboarding-startup-check">
            <input
              type="checkbox"
              checked={showOnStartup}
              onChange={(e) => handleToggleStartup(e.target.checked)}
            />
            Show on startup
          </label>

          <div className="onboarding-nav">
            <button
              className="onboarding-nav-btn"
              onClick={handlePrev}
              disabled={isFirst}
              aria-label="Previous slide"
            >
              <ChevronLeft size={16} />
            </button>

            <span className="onboarding-counter">
              {currentSlide + 1} / {totalSlides}
            </span>

            {isLast ? (
              <button className="onboarding-finish-btn" onClick={handleFinish}>
                Get Started
              </button>
            ) : (
              <button
                className="onboarding-nav-btn"
                onClick={handleNext}
                aria-label="Next slide"
              >
                <ChevronRight size={16} />
              </button>
            )}
          </div>
        </div>
      </div>
    </>,
    document.body
  );
});
