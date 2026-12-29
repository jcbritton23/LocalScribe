import React from 'react';
import { createPortal } from 'react-dom';
import { observer } from 'mobx-react-lite';
import { Icon } from '../components/Icon';
import { helpModeStore } from '../stores/helpModeStore';
import { useBodyScrollLock } from '../utils/bodyScroll';
import { useOverlayClickGuard, animatedCloseFromElement } from '../utils/overlayGuards';
import { openExternalLink } from '../services/externalLinkService';
import { InfoModal } from './InfoModal';
import './HelpModal.css';

/* ------------------------------------------------------------------ */
/*  Features list data                                                 */
/* ------------------------------------------------------------------ */

interface Feature {
  icon: string;
  title: string;
  description: string;
}

const FEATURES: Feature[] = [
  {
    icon: 'file-text',
    title: 'Clinical Input',
    description: 'Type, paste, or dictate your clinical content. You can also attach files like prior notes or test reports for extra context.',
  },
  {
    icon: 'zap',
    title: 'Create New Draft',
    description: 'Turn your clinical input into a structured note with one click. You can start drafts in multiple sessions, and they will queue automatically in the Draft Queue on the left.',
  },
  {
    icon: 'layout-template',
    title: 'Templates',
    description: 'Choose from built-in templates (SOAP, DAP, Intake, and more) or create your own with custom sections.',
  },
  {
    icon: 'sliders-horizontal',
    title: 'Writing Styles',
    description: 'Adjust tone, formality, detail level, and structure. Save your preferences as presets or tweak them per note.',
  },
  {
    icon: 'mic',
    title: 'Dictation',
    description: 'Speak instead of typing. Live dictation and session recording are fully offline using local audio models.',
  },
  {
    icon: 'edit-3',
    title: 'Refine & Quick Actions',
    description: 'Edit your draft with one-click tools: shorten, simplify, bulletize, change pronouns, de-identify, and more.',
  },
  {
    icon: 'file',
    title: 'Follow-up Document',
    description: 'Generate a new document (referral letter, report, etc.) from your clinical input and the current draft.',
  },
  {
    icon: 'library',
    title: 'Reference Libraries',
    description: 'Add your own terminology, abbreviations, and test references so the AI uses the right language.',
  },
  {
    icon: 'copy',
    title: 'Copy & Export',
    description: 'Copy your finished note to paste into your EHR, or export it as an encrypted PDF.',
  },
  {
    icon: 'shield',
    title: 'Privacy & Security',
    description: 'Everything stays on your device. Auto-lock, privacy blur, and encrypted exports keep patient data safe.',
  },
];

/* ------------------------------------------------------------------ */
/*  Component                                                          */
/* ------------------------------------------------------------------ */

interface HelpModalProps {
  isOpen: boolean;
  initialSection?: 'general' | 'report-ai-content';
  onClose: () => void;
}

export const HelpModal: React.FC<HelpModalProps> = observer(({ isOpen, initialSection = 'general', onClose }) => {
  useBodyScrollLock(isOpen);
  const overlayHandlers = useOverlayClickGuard(onClose);
  const reportSectionRef = React.useRef<HTMLDivElement | null>(null);
  const [internetBlockedModal, setInternetBlockedModal] = React.useState<{
    title: string;
    message: string;
  } | null>(null);

  const openGuarded = async (url: string, actionLabel: string) => {
    const result = await openExternalLink(url, actionLabel);
    if (!result.success) {
      const reportingBlockedMessage = 'To open the reporting page, close all open session notes first. No content is sent automatically.';
      setInternetBlockedModal({
        title: actionLabel === 'open AI content reporting page'
          ? 'Open reporting page unavailable'
          : (result.title || 'Internet access blocked'),
        message: actionLabel === 'open AI content reporting page'
          ? reportingBlockedMessage
          : (result.message || 'This action is not available right now.')
      });
    }
  };

  React.useEffect(() => {
    if (!isOpen || initialSection !== 'report-ai-content') return;
    const id = window.setTimeout(() => {
      reportSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }, 0);
    return () => window.clearTimeout(id);
  }, [isOpen, initialSection]);

  const handleReplayTutorial = () => {
    onClose();
    setTimeout(() => {
      window.dispatchEvent(new CustomEvent('replay-onboarding-tutorial'));
    }, 200);
  };

  const handleOpenTroubleshoot = () => {
    onClose();
    setTimeout(() => {
      window.dispatchEvent(new CustomEvent('open-settings-tab', { detail: 'troubleshoot' }));
    }, 200);
  };

  if (!isOpen) return null;

  return createPortal(
    <div className="r-modal-overlay" onMouseDown={overlayHandlers.onMouseDown} onClick={overlayHandlers.onClick}>
      <div className="r-modal help-modal" onClick={(e) => e.stopPropagation()}>
        {/* Header */}
        <div className="modal-header">
          <div className="header-content">
            <div className="modal-icon info">
              <Icon name="help-circle" size={24} />
            </div>
            <h2>Help & Learn</h2>
          </div>
          <button className="modal-close-btn" onClick={(e) => animatedCloseFromElement(e.currentTarget as HTMLElement, onClose)} aria-label="Close">
            <Icon name="x" size={16} aria-hidden />
          </button>
        </div>

        {/* Body */}
        <div className="modal-body help-modal-body">
          {/* Help Mode toggle + Replay tutorial */}
          <div className="help-modal-actions">
            <label className="help-mode-toggle-row">
              <input
                type="checkbox"
                checked={helpModeStore.enabled}
                onChange={(e) => helpModeStore.setEnabled(e.target.checked)}
              />
              <div>
                <div className="help-action-title">Help Mode</div>
                <div className="help-action-desc">
                  Hover over any button or control to see a description of what it does
                </div>
              </div>
            </label>

            <button className="help-action-btn" onClick={handleReplayTutorial}>
              <Icon name="play" size={16} />
              <div>
                <div className="help-action-title">Replay Getting Started Tutorial</div>
                <div className="help-action-desc">
                  Walk through the basics of using LocalScribe
                </div>
              </div>
            </button>

            <button className="help-action-btn help-action-btn--warn" onClick={handleOpenTroubleshoot}>
              <Icon name="alert-triangle" size={16} />
              <div>
                <div className="help-action-title">Troubleshooting</div>
                <div className="help-action-desc">
                  Diagnose and fix issues with models, hardware, or the app
                </div>
              </div>
            </button>
          </div>

          <div
            ref={reportSectionRef}
            className={`help-report-section ${initialSection === 'report-ai-content' ? 'help-report-section--focused' : ''}`}
          >
            <h3 className="help-section-heading">Report harmful or inappropriate AI content</h3>
            <div className="help-report-card">
              <p className="help-report-copy">
                If LocalScribe generates harmful or inappropriate AI content, you may report it through our contact page.
                Use the contact form and select <strong>Report harmful or inappropriate AI content</strong> from the topic list.
              </p>
              <p className="help-report-copy help-report-copy--muted">
                Reports are user-initiated. No note content is sent automatically.
              </p>
              <p className="help-report-copy help-report-copy--muted">
                Do not include any PHI or sensitive patient information when submitting your report.
              </p>
              <button
                type="button"
                className="help-action-btn help-action-btn--report"
                onClick={() => {
                  void openGuarded('https://www.localscribe.co/contact', 'open AI content reporting page');
                }}
              >
                <Icon name="external-link" size={16} />
                <div>
                  <div className="help-action-title">Open reporting page</div>
                  <div className="help-action-desc">
                    Opens localscribe.co/contact so you can use the contact form to submit a report.
                  </div>
                </div>
              </button>
            </div>
          </div>

          {/* Features list */}
          <div className="help-features-section">
            <h3 className="help-section-heading">Features</h3>
            <div className="help-features-grid">
              {FEATURES.map((feature) => (
                <div key={feature.title} className="help-feature-card">
                  <div className="help-feature-icon">
                    <Icon name={feature.icon} size={18} />
                  </div>
                  <div className="help-feature-text">
                    <div className="help-feature-title">{feature.title}</div>
                    <div className="help-feature-desc">{feature.description}</div>
                  </div>
                </div>
              ))}
            </div>
          </div>

          {/* Resources */}
          <div className="help-resources-section">
            <h3 className="help-section-heading">Resources</h3>
            <div className="help-resource-links">
              <a
                href="https://www.localscribe.co/support-hub/"
                className="help-resource-link"
                onClick={(e) => {
                  e.preventDefault();
                  openGuarded('https://www.localscribe.co/support-hub/', 'open support hub');
                }}
              >
                <Icon name="external-link" size={14} />
                Support Hub & Documentation
              </a>
            </div>
          </div>

        </div>
      </div>

      <InfoModal
        isOpen={Boolean(internetBlockedModal)}
        onClose={() => setInternetBlockedModal(null)}
        title={internetBlockedModal?.title || 'Internet access blocked'}
        message={internetBlockedModal?.message || 'This action is not available right now.'}
        variant="warning"
      />
    </div>,
    document.body
  );
});
