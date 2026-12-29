// app/src/modals/UsageDashboard.tsx
import React, { useEffect } from 'react';
import { createPortal } from 'react-dom';
import { observer } from 'mobx-react-lite';
import { usageStore } from '../stores/usageStore';
import { privacyStore } from '../stores/privacyStore';
import { settingsStore } from '../stores/settingsStore';
import { licenseStore } from '../stores/licenseStore';
import { getDeviceProfile, getDetailedDeviceInfo } from '../lib/device';
import { fmtMs, fmtInt, fmtMinutes } from '../lib/formatters';
import { CreditsRing, BarDaily, StackedByTemplate, DonutEngineMix } from '../components/usage/Charts';
import { Icon } from '../components/Icon';
import { Select } from '../components/Select';
import { useBodyScrollLock } from '../utils/bodyScroll';
import { useOverlayClickGuard, animatedCloseFromElement } from '../utils/overlayGuards';
import { useToast } from '../contexts/ToastContext';
import { FREE_PRODUCT_MODE } from '../licensing/productMode';
import './UsageDashboard.css';

interface UsageDashboardProps {
  isOpen: boolean;
  onClose: () => void;
}

export const UsageDashboard: React.FC<UsageDashboardProps> = observer(({
  isOpen,
  onClose
}) => {
  const { showToast } = useToast();
  const [queueHealthFilter, setQueueHealthFilter] = React.useState<string>('all');
  const [isEditingEstimates, setIsEditingEstimates] = React.useState(false);
  const [tempEstimates, setTempEstimates] = React.useState<{ note: number; report: number; letter: number }>({
    note: 10,
    report: 30,
    letter: 15
  });

  useBodyScrollLock(isOpen);
  const overlayHandlers = useOverlayClickGuard(onClose);

  useEffect(() => {
    if (isOpen) {
      if ((import.meta as any).env.DEV_SEED === 'true') {
        usageStore.seedDemoData();
      }
    }
  }, [isOpen]);

  if (!isOpen) return null;

  const rollups = usageStore.rollups;
  const statusPills = privacyStore.statusPills;
  const deviceProfile = getDeviceProfile();

  const trialUsed = usageStore.trialGenerationsUsed;
  const trialTotal = usageStore.totalGenerationLimit;
  const trialRemaining = usageStore.remainingTrialGenerations;

  // Prepare chart data
  const dailyData = Object.entries(rollups.byDay)
    .map(([day, data]) => ({
      day,
      gens: data.gens,
      msTotalAvg: data.gens > 0 ? data.msTotal / data.gens : 0
    }))
    .sort((a, b) => new Date(a.day).getTime() - new Date(b.day).getTime())
    .slice(-14);

  const templateData = Object.entries(rollups.byTemplate)
    .map(([template, data]) => ({
      template: template.charAt(0).toUpperCase() + template.slice(1),
      gens: data.gens
    }))
    .filter(item => item.gens > 0);

  const throughputRows = rollups.throughputByTemplate
    ? (Object.entries(rollups.throughputByTemplate) as Array<[string, number]>)
      .map(([template, tokensPerSec]) => ({
        template: template.charAt(0).toUpperCase() + template.slice(1),
        tokensPerSec
      }))
      .filter(row => row.tokensPerSec > 0)
    : [];

  const engineData = [
    { name: 'Standard (CPU)', value: rollups.engineMix.fast },
    { name: 'Accelerated (GPU)', value: rollups.engineMix.performance }
  ].filter(item => item.value > 0);

  const handleResetEstimates = () => {
    if (confirm('Are you sure you want to reset all speed and throughput estimates? This will recalculate based on future generations.')) {
      usageStore.reset();
    }
  };


  const handleStartEditingEstimates = () => {
    const current = settingsStore.getLegacySettings().timeSavedEstimates || { note: 10, report: 30, letter: 15 };
    setTempEstimates({ ...current });
    setIsEditingEstimates(true);
  };

  const handleSaveEstimates = async () => {
    await settingsStore.updateLegacySettings({
      timeSavedEstimates: tempEstimates
    });
    setIsEditingEstimates(false);
    showToast('Time estimates updated', 'success');
  };

  const handleCancelEstimates = () => {
    setIsEditingEstimates(false);
  };

  const handleClearUsageData = () => {
    usageStore.clearUsageData();
    showToast('Local usage data cleared', 'success');
  };

  const handleOpenSettings = (tab: string) => {
    onClose();
    // Dispatch custom event that Settings window listens for
    window.dispatchEvent(new CustomEvent('open-settings', { detail: { tab } }));
  };

  const enableLocalMetrics = async () => {
    try {
      await settingsStore.updateLegacyPrivacySettings({ usageMetrics: 'persisted' });
      privacyStore.setLocalMetrics('PERSISTED');
    } catch (error) {
      showToast('Failed to enable usage metrics', 'error');
    }
  };

  if (privacyStore.localMetrics === 'OFF') {
    return createPortal(
      <div className="r-modal-overlay" onMouseDown={overlayHandlers.onMouseDown} onClick={overlayHandlers.onClick}>
        <div className="r-modal usage-dashboard-modal" onClick={(e) => e.stopPropagation()}>
          <div className="modal-header">
            <div className="header-content">
              <h2>Usage Dashboard</h2>
              <div className="status-pills">
                <span className="status-pill warning">Metrics Disabled</span>
              </div>
            </div>
            <button className="modal-close-btn" onClick={(e) => animatedCloseFromElement(e.currentTarget as HTMLElement, onClose)} aria-label="Close">
              <Icon name="x" size={16} aria-hidden />
            </button>
          </div>

          <div className="modal-body">
            <div className="summary-strip no-metrics">
              {!FREE_PRODUCT_MODE && !licenseStore.isLicensed && (
                <div className="credits-section">
                  <CreditsRing
                    size={120}
                    used={trialUsed}
                    total={trialTotal}
                  />
                  <div className="credits-info">
                    <span className="credits-label">Free Trial</span>
                    <div className="credits-count">
                      <strong>{trialRemaining}</strong>
                      <span>{' create-new-draft generations left'}</span>
                    </div>
                  </div>
                </div>
              )}
            </div>

            <div className="blank-state-inline">
              <div className="blank-state-icon">
                <Icon name="bar-chart-3" size={32} />
              </div>
              <div className="blank-state-content">
                <h3>Detailed usage metrics are off</h3>
                <p>Turn them on to see charts and trends. Nothing leaves your device unless you opt in.</p>

                <div className="tracked-items-preview">
                  <h4>What would be tracked:</h4>
                  <ul className="tracking-list">
                    <li>Draft generation counts and timestamps</li>
                    <li>Tokens per second (speed performance)</li>
                    <li>Time to first token (responsive metrics)</li>
                    <li>Success rates of PDF exports</li>
                    <li>Template usage patterns</li>
                  </ul>
                  <p className="privacy-note">Patient data, notes, and specific clinical content are <strong>never</strong> tracked.</p>
                </div>

                <button className="btn btn-primary btn-sm" onClick={enableLocalMetrics}>
                  Enable local metrics
                </button>
              </div>
            </div>
          </div>
        </div>
      </div>,
      document.body
    );
  }

  return createPortal(
    <div className="r-modal-overlay" onMouseDown={overlayHandlers.onMouseDown} onClick={overlayHandlers.onClick}>
      <div className="r-modal usage-dashboard-modal" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <div className="header-content">
            <h2>Usage Dashboard</h2>
              {statusPills.filter(p => p.text.trim() && !p.text.includes('Local - persisted')).length > 0 && (
                <div className="status-pills">
                  {statusPills.filter(p => p.text.trim() && !p.text.includes('Local - persisted')).map((pill, index) => (
                    <span key={index} className={`status-pill ${pill.variant}`}>
                      {pill.text}
                    </span>
                  ))}
                </div>
              )}
          </div>
          <div className="dashboard-header-actions">
            <button className="modal-close-btn" onClick={(e) => animatedCloseFromElement(e.currentTarget as HTMLElement, onClose)} aria-label="Close">
              <Icon name="x" size={16} aria-hidden />
            </button>
          </div>
        </div>

        <div className="modal-body">
          {!FREE_PRODUCT_MODE && !licenseStore.isLicensed && (
            <div className="summary-strip">
              <div className="credits-section">
                <CreditsRing
                  size={120}
                  used={trialUsed}
                  total={trialTotal}
                />
                <div className="credits-info">
                  <span className="credits-label">Free Trial</span>
                  <div className="credits-count">
                    <strong>{trialRemaining}</strong>
                    <span>{' create-new-draft generations left'}</span>
                  </div>
                </div>
              </div>
            </div>
          )}

          <div className="dashboard-grid">
            <div className="dashboard-column">
              <div className="dashboard-card">
                <div className="card-header">
                  <h3>Activity (last 14 days)</h3>
                </div>
                <div className="card-content">
                  <BarDaily data={dailyData} />
                </div>
              </div>

              <div className="dashboard-card">
                <div className="card-header">
                  <h3>By template</h3>
                </div>
                <div className="card-content">
                  <StackedByTemplate data={templateData} />
                  {throughputRows.length > 0 && (
                    <div className="template-throughput">
                      <div className="throughput-title">Typical speed (generation speed)</div>
                      <div className="throughput-grid">
                        {throughputRows.map(row => (
                          <div key={row.template} className="throughput-row">
                            <span className="throughput-label">{row.template}</span>
                            <span className="throughput-value">{fmtInt(row.tokensPerSec)}</span>
                          </div>
                        ))}
                      </div>
                      <button className="btn btn-ghost btn-xs reset-throughput-btn" onClick={handleResetEstimates}>
                        Reset speed estimates
                      </button>
                    </div>
                  )}
                </div>
              </div>

              <div className="dashboard-card">
                <div className="card-header">
                  <div className="card-header-with-info">
                    <h3>Dictation & uploads (this session)</h3>
                    <div className="header-info-icon" title="Live Dictation uses Whisper Distil Small for real-time capture. Session & Media uses Whisper Distil Medium for high-accuracy processing of full sessions and audio attachments.">
                      <Icon name="info" size={14} />
                    </div>
                  </div>
                </div>
                <div className="card-content">
                  <div className="dictation-stats">
                    <div className="dictation-item">
                      <span className="dictation-label">Live Dictation (Whisper Distil Small):</span>
                      <span className="dictation-value">{fmtMinutes(rollups.dictationMins.live)}</span>
                    </div>
                    <div className="dictation-item">
                      <span className="dictation-label">Session & Media (Whisper Distil Medium):</span>
                      <span className="dictation-value">{fmtMinutes(rollups.dictationMins.session)}</span>
                    </div>
                  </div>
                  <div className="session-note">
                    Session uploads live in memory and are purged when you close the session.
                  </div>
                  <div className="session-files">
                    <div className="file-count">
                      <Icon name="file-text" size={16} />
                      <span>{rollups.sessionFiles.transcripts} transcripts</span>
                    </div>
                    <div className="file-count">
                      <Icon name="file" size={16} />
                      <span>{rollups.sessionFiles.pdfs} PDFs</span>
                    </div>
                  </div>
                </div>
              </div>
            </div>

            <div className="dashboard-column">
              <div className="dashboard-card">
                <div className="card-header">
                  <h3>Inference Performance</h3>
                </div>
                <div className="card-content">
                  <DonutEngineMix data={engineData} />
                </div>
              </div>

              <div className="dashboard-card">
                <div className="card-header">
                  <h3>Queue health</h3>
                  <Select
                    items={[
                      { id: 'all', label: 'All Templates', value: 'all' },
                      ...Object.keys(rollups.byTemplate).map(key => ({
                        id: key,
                        label: key.charAt(0).toUpperCase() + key.slice(1),
                        value: key
                      }))
                    ]}
                    value={queueHealthFilter}
                    onChange={(val) => setQueueHealthFilter(val)}
                    width="180px"
                    grouped={false}
                    className="header-filter-select-custom"
                  />
                </div>
                <div className="card-content">
                  <div className="health-grid">
                    <div className="health-item">
                      <div className="health-value">
                        {fmtMs(
                          queueHealthFilter === 'all'
                            ? (rollups.byDay ? Object.values(rollups.byDay).reduce((sum, day) => sum + day.msFirstToken, 0) / Math.max(Object.values(rollups.byDay).length, 1) : 0)
                            : (rollups.byTemplate[queueHealthFilter] ? rollups.byTemplate[queueHealthFilter].msFirstToken / Math.max(rollups.byTemplate[queueHealthFilter].gens, 1) : 0)
                        )}
                      </div>
                      <div className="health-label">
                        Avg first token
                        <div className="inline-info-icon" title="Time until the first word appears. Lower is snappier.">
                          <Icon name="info" size={10} />
                        </div>
                      </div>
                    </div>
                    <div className="health-item">
                      <div className="health-value">
                        {fmtMs(
                          queueHealthFilter === 'all'
                            ? (rollups.byDay ? Object.values(rollups.byDay).reduce((sum, day) => sum + day.msTotal, 0) / Math.max(Object.values(rollups.byDay).length, 1) : 0)
                            : (rollups.byTemplate[queueHealthFilter] ? rollups.byTemplate[queueHealthFilter].msTotal / Math.max(rollups.byTemplate[queueHealthFilter].gens, 1) : 0)
                        )}
                      </div>
                      <div className="health-label">
                        Avg total
                        <div className="inline-info-icon" title="Total time to generate the full document.">
                          <Icon name="info" size={10} />
                        </div>
                      </div>
                    </div>

                    <div className="health-item">
                      <div className="health-value">
                        {queueHealthFilter === 'all'
                          ? Object.values(rollups.byDay).reduce((sum, day) => sum + (day.refines || 0), 0)
                          : (rollups.byTemplate[queueHealthFilter]?.refines || 0)
                        }
                      </div>
                      <div className="health-label">
                        Refinements
                        <div className="inline-info-icon" title="Number of times you asked the AI to polish or change a draft.">
                          <Icon name="info" size={10} />
                        </div>
                      </div>
                    </div>
                    <div className="health-item">
                      <div className="health-value">
                        {fmtInt(
                          queueHealthFilter === 'all'
                            ? (rollups.byDay ?
                              (Object.values(rollups.byDay).reduce((sum, day) => sum + day.tokensOut, 0) /
                                Math.max(Object.values(rollups.byDay).reduce((sum, day) => sum + (day.msTotal / 1000), 0), 0.001))
                              : 0)
                            : (rollups.byTemplate[queueHealthFilter] ?
                              (rollups.byTemplate[queueHealthFilter].tokensOut / Math.max(rollups.byTemplate[queueHealthFilter].msTotal / 1000, 0.001))
                              : 0)
                        )}
                      </div>
                      <div className="health-label">
                        Speed (tok/s)
                        <div className="inline-info-icon" title="Average generation speed in tokens per second. Higher is better.">
                          <Icon name="info" size={10} />
                        </div>
                      </div>
                    </div>
                  </div>
                </div>
              </div>

              <div className="dashboard-card">
                <div className="card-header">
                  <h3>Impact & Efficiency</h3>
                </div>
                <div className="card-content">
                  <div className="health-grid">
                    <div className="health-item">
                      <div className="impact-value">
                        {usageStore.rollups.timeSaved
                          ? `${Math.floor(usageStore.rollups.timeSaved.total / 60)}h ${usageStore.rollups.timeSaved.total % 60}m`
                          : '0h 0m'}
                      </div>
                      <div className="impact-label">Estimated time saved</div>
                      {usageStore.rollups.timeSaved && (
                        <div className="time-saved-breakdown">
                          {!isEditingEstimates ? (
                            <>
                              <div className="breakdown-item">
                                <span>Notes:</span> <strong>{usageStore.rollups.timeSaved.totalNote}m</strong>
                              </div>
                              <div className="breakdown-item">
                                <span>Reports:</span> <strong>{usageStore.rollups.timeSaved.totalReport}m</strong>
                              </div>
                              <div className="breakdown-item">
                                <span>Letters:</span> <strong>{usageStore.rollups.timeSaved.totalLetter}m</strong>
                              </div>
                              <button
                                className="edit-estimates-link"
                                onClick={handleStartEditingEstimates}
                              >
                                <Icon name="settings" size={12} />
                                Edit estimates
                              </button>
                            </>
                          ) : (
                            <div className="estimates-edit-form">
                              <div className="estimate-field">
                                <label>Notes</label>
                                <input
                                  type="number"
                                  value={tempEstimates.note}
                                  onChange={(e) => setTempEstimates({ ...tempEstimates, note: parseInt(e.target.value) || 0 })}
                                  min="0"
                                />
                              </div>
                              <div className="estimate-field">
                                <label>Reports</label>
                                <input
                                  type="number"
                                  value={tempEstimates.report}
                                  onChange={(e) => setTempEstimates({ ...tempEstimates, report: parseInt(e.target.value) || 0 })}
                                  min="0"
                                />
                              </div>
                              <div className="estimate-field">
                                <label>Letters</label>
                                <input
                                  type="number"
                                  value={tempEstimates.letter}
                                  onChange={(e) => setTempEstimates({ ...tempEstimates, letter: parseInt(e.target.value) || 0 })}
                                  min="0"
                                />
                              </div>
                              <div className="estimate-actions">
                                <button className="btn btn-primary btn-xs" onClick={handleSaveEstimates}>Save</button>
                                <button className="btn btn-ghost btn-xs" onClick={handleCancelEstimates}>Cancel</button>
                              </div>
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                    <div className="health-item">
                      <div className="health-value">{rollups.exports?.success || 0}</div>
                      <div className="health-label">PDF Exports</div>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </div>

          <div className="dashboard-footer">
            <div className="footer-left">
              <div className="footer-action-group">
                <button className="btn btn-secondary btn-sm btn-clear-session" onClick={handleClearUsageData}>
                  Clear local usage data
                </button>
                <div className="footer-action-info">
                  <Icon name="info" size={14} />
                  <span>This permanently clears the usage data shown in this dashboard on this device.</span>
                </div>
              </div>
            </div>

            <div className="footer-right" />
          </div>
        </div>
      </div>
    </div>,
    document.body
  );
});
