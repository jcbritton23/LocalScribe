import React from 'react';
import { COPY, renderPlaceholders } from '../privacy/copy';
import { settingsStore } from '../stores/settingsStore';
import { openExternalLink } from '../services/externalLinkService';
import CopyHint from '../components/CopyHint';
import './About.css';

const About: React.FC = () => {
  const unifiedSettings = settingsStore.getUnifiedSettings();
  const openGuarded = async (url: string, actionLabel: string) => {
    const result = await openExternalLink(url, actionLabel);
    if (!result.success) {
      alert(result.message || 'Internet access is blocked right now.');
    }
  };

  return (
    <div className="about">
      <div className="about-content">
        {/* Local-only Information */}
        <section className="about-section r-panel panel-3d">
          <h2>Privacy by Design</h2>
          <p className="local-only-text">
            {renderPlaceholders(COPY.localOnlyBadge, { practiceName: unifiedSettings.practiceName })}
          </p>
        </section>

        {/* BAA Scope */}
        <section className="about-section r-panel panel-3d">
          <h2>BAA Scope</h2>
          <CopyHint
            text={renderPlaceholders(COPY.baaScopeClarity, { practiceName: unifiedSettings.practiceName })}
            className="baa-scope-hint"
          />
        </section>

        {/* Version Information */}
        <section className="about-section r-panel panel-3d">
          <h2>Version Information</h2>
          <div className="version-info">
            <div className="version-item">
              <span className="version-label">LocalScribe Version:</span>
              <span className="version-value">1.0.0</span>
            </div>
            <div className="version-item">
              <span className="version-label">Privacy Framework:</span>
              <span className="version-value">HIPAA Compliant</span>
            </div>
            <div className="version-item">
              <span className="version-label">Architecture:</span>
              <span className="version-value">Local-only, Offline-first</span>
            </div>
          </div>
        </section>

        {/* Links */}
        <section className="about-section r-panel panel-3d">
          <h2>Resources</h2>
          <div className="resource-links">
            <a
              href="https://www.localscribe.co/assets/docs/LocalScribe_Privacy_Policy.pdf"
              target="_blank"
              rel="noopener noreferrer"
              className="resource-link"
              onClick={(e) => {
                e.preventDefault();
                void openGuarded('https://www.localscribe.co/assets/docs/LocalScribe_Privacy_Policy.pdf', 'open privacy policy');
              }}
            >
              Privacy Policy
            </a>
            <a
              href="https://www.localscribe.co/support-hub/"
              target="_blank"
              rel="noopener noreferrer"
              className="resource-link"
              onClick={(e) => {
                e.preventDefault();
                void openGuarded('https://www.localscribe.co/support-hub/', 'open support');
              }}
            >
              Support & Documentation
            </a>
            <a
              href="https://www.localscribe.co/#privacy"
              target="_blank"
              rel="noopener noreferrer"
              className="resource-link"
              onClick={(e) => {
                e.preventDefault();
                void openGuarded('https://www.localscribe.co/#privacy', 'open security guidelines');
              }}
            >
              Security Guidelines
            </a>
          </div>
        </section>
      </div>
    </div>
  );
};

export default About;
