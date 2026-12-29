import React from 'react';
import { invoke } from '@tauri-apps/api/core';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { LEGAL_DOCUMENTS } from '../config/legalDocuments';
import { acceptCurrentLegalDocuments } from '../services/legalAgreementService';
import eulaText from '../legal/LocalScribe-EULA.txt?raw';
import privacyPolicyText from '../legal/LocalScribe-Privacy-Policy.txt?raw';
import './LegalAgreementGate.css';

type Props = {
  onAccepted: () => void;
};

export const LegalAgreementGate: React.FC<Props> = ({ onAccepted }) => {
  const [isChecked, setIsChecked] = React.useState(false);
  const [isSubmitting, setIsSubmitting] = React.useState(false);
  const [hasScrolledEula, setHasScrolledEula] = React.useState(false);
  const [hasScrolledPrivacy, setHasScrolledPrivacy] = React.useState(false);
  const eulaRef = React.useRef<HTMLDivElement | null>(null);
  const privacyRef = React.useRef<HTMLDivElement | null>(null);

  const markAsReadIfAtBottom = React.useCallback(
    (element: HTMLDivElement | null, setFlag: React.Dispatch<React.SetStateAction<boolean>>) => {
      if (!element) return;
      const threshold = 16;
      const distanceToBottom = element.scrollHeight - element.scrollTop - element.clientHeight;
      if (distanceToBottom <= threshold) {
        setFlag(true);
      }
    },
    []
  );

  React.useEffect(() => {
    markAsReadIfAtBottom(eulaRef.current, setHasScrolledEula);
    markAsReadIfAtBottom(privacyRef.current, setHasScrolledPrivacy);
  }, [markAsReadIfAtBottom]);

  const canContinue = hasScrolledEula && hasScrolledPrivacy && isChecked && !isSubmitting;

  const handleAccept = () => {
    if (!canContinue) return;
    setIsSubmitting(true);
    acceptCurrentLegalDocuments();
    onAccepted();
  };

  const handleDecline = async () => {
    try {
      await invoke('force_app_exit');
    } catch {
      try {
        await getCurrentWindow().destroy();
      } catch {
        window.close();
      }
    }
  };

  return (
    <div className="legal-gate">
      <div className="legal-gate-card">
        <h1>Before You Continue</h1>
        <p>
          Please review and accept the latest legal documents to use LocalScribe.
        </p>

        <div className="legal-gate-documents">
          <section className="legal-gate-document">
            <div className="legal-gate-document-header">
              <h2>{LEGAL_DOCUMENTS.eula.label}</h2>
              <div className="legal-gate-document-meta">
                <span>Version {LEGAL_DOCUMENTS.eula.version}</span>
                <a href={LEGAL_DOCUMENTS.eula.href} target="_blank" rel="noreferrer">Download .docx</a>
              </div>
            </div>
            <div
              ref={eulaRef}
              className="legal-gate-scroll"
              onScroll={(event) => markAsReadIfAtBottom(event.currentTarget, setHasScrolledEula)}
            >
              <pre className="legal-gate-text">{eulaText}</pre>
            </div>
            <p className={`legal-gate-read-state ${hasScrolledEula ? 'is-read' : ''}`}>
              {hasScrolledEula ? 'Reviewed to the end.' : 'Scroll to the end to mark as reviewed.'}
            </p>
          </section>

          <section className="legal-gate-document">
            <div className="legal-gate-document-header">
              <h2>{LEGAL_DOCUMENTS.privacyPolicy.label}</h2>
              <div className="legal-gate-document-meta">
                <span>Version {LEGAL_DOCUMENTS.privacyPolicy.version}</span>
                <a href={LEGAL_DOCUMENTS.privacyPolicy.href} target="_blank" rel="noreferrer">Download .docx</a>
              </div>
            </div>
            <div
              ref={privacyRef}
              className="legal-gate-scroll"
              onScroll={(event) => markAsReadIfAtBottom(event.currentTarget, setHasScrolledPrivacy)}
            >
              <pre className="legal-gate-text">{privacyPolicyText}</pre>
            </div>
            <p className={`legal-gate-read-state ${hasScrolledPrivacy ? 'is-read' : ''}`}>
              {hasScrolledPrivacy ? 'Reviewed to the end.' : 'Scroll to the end to mark as reviewed.'}
            </p>
          </section>
        </div>

        <label className="legal-gate-checkbox">
          <input
            type="checkbox"
            checked={isChecked}
            onChange={(event) => setIsChecked(event.target.checked)}
            disabled={!hasScrolledEula || !hasScrolledPrivacy}
          />
          <span>
            I agree to the Terms of Use and acknowledge that I have read the Privacy Policy.
          </span>
        </label>

        <div className="legal-gate-actions">
          <button className="r-button secondary" onClick={handleDecline}>
            Decline and Exit
          </button>
          <button
            className="r-button primary legal-gate-continue"
            disabled={!canContinue}
            onClick={handleAccept}
          >
            I Agree and Continue
          </button>
        </div>
      </div>
    </div>
  );
};
