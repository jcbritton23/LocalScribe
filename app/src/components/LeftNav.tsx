import React, { useEffect, useMemo, useState } from 'react';
import { observer } from 'mobx-react-lite';
import { useNavigate } from 'react-router-dom';
import { miniWidgetStore } from '../stores/miniWidgetStore';
import { securityStore } from '../stores/SecurityStore';

import { ActivityMetrics } from './ActivityMetrics';
import { ReferenceLibrariesModal } from '../modals/ReferenceLibrariesModal';
import { TemplateEditorModal } from '../modals/TemplateEditorModal';
import { WritingStyleModal } from '../modals/WritingStyleModal';
import { UsageDashboard } from '../modals/UsageDashboard';
import { SettingsModal } from '../modals/SettingsModal';
import { HelpModal } from '../modals/HelpModal';
import { Icon } from './Icon';
import { getIconComponent } from '../utils/iconMapping';
import { logger } from '../lib/logger';
import { dictationStore } from '../stores/dictationStore';
import { licenseStore } from '../stores/licenseStore';
import { getModelTier, modelSettingsStore } from '../stores/modelSettingsStore';
import { generationQueueStore } from '../stores/generationQueueStore';
import { notesStore } from '../stores/notesStore';
import { ConfirmModal } from '../modals/ConfirmModal';
import { TabType as SettingsTabType } from '../modals/SettingsModal';
import { settingsStore } from '../stores/settingsStore';
import { helpModeStore } from '../stores/helpModeStore';
import { useToast } from '../contexts/ToastContext';

import './ActivityMetrics.css';

interface DictationQuickControlsProps {
  isCollapsed: boolean;
}

// Inline quick controls for dictation in left nav
const DictationQuickControls: React.FC<DictationQuickControlsProps> = observer(({ isCollapsed }) => {
  const [showSessionConsentConfirm, setShowSessionConsentConfirm] = useState(false);
  const { showToast } = useToast();
  const isLiveRecording = dictationStore.state.isRecording;
  const isSessionRecording = dictationStore.state.isSessionRecording;
  const isSessionPaused = dictationStore.state.isSessionPaused;
  const isSessionStopping = dictationStore.state.isSessionStopping;
  const isModelStatusLoading = dictationStore.state.sttWarming || dictationStore.state.modelStatusLoading;
  const hasLiveModel = Boolean(dictationStore.state.modelStatus.live_stt);
  const hasSessionModel = Boolean(
    dictationStore.state.modelStatus.session_stt || dictationStore.state.modelStatus.faster_whisper
  );
  const isBackendOnline = dictationStore.state.backendOnline;
  const canUseSessionRecording = licenseStore.canUseFeature('session_recording');
  const showSessionControls = canUseSessionRecording || isSessionRecording;
  const liveStartBlocked = isSessionRecording || !isBackendOnline || isModelStatusLoading || !hasLiveModel;
  const isLiveDisabled = !isLiveRecording && liveStartBlocked;
  const isSessionStartDisabled = isLiveRecording || isSessionStopping || isModelStatusLoading || !hasSessionModel;

  const handleLiveToggle = async () => {
    if (isLiveRecording) {
      await dictationStore.stopRecording();
    } else {
      await dictationStore.startRecording();
    }
  };

  const handleSessionToggle = async () => {
    if (isSessionStopping) return;
    if (!canUseSessionRecording && !isSessionRecording) return;
    if (isSessionRecording) {
      if (isSessionPaused) {
        await dictationStore.resumeSessionRecording();
      } else {
        await dictationStore.pauseSessionRecording();
      }
    } else {
      setShowSessionConsentConfirm(true);
    }
  };

  const handleSessionStartConfirmed = async () => {
    setShowSessionConsentConfirm(false);
    try {
      await dictationStore.startSessionRecording();
      dictationStore.setSessionConsentAcknowledged(true);
    } catch (error) {
      dictationStore.setSessionConsentAcknowledged(false);
      const message = error instanceof Error && error.message
        ? error.message
        : 'Failed to start session recording.';
      showToast(message, 'error', 5000);
    }
  };

  const handleSessionStop = async () => {
    if (isSessionStopping) return;
    if (!canUseSessionRecording && !isSessionRecording) return;
    await dictationStore.stopSessionRecording();
    dictationStore.setSessionConsentAcknowledged(false);
  };

  return (
    <>
    <div className={`dictation-quick-buttons${isCollapsed ? ' dictation-quick-buttons-collapsed' : ''}`}>
      {/* Live Dictation Control */}
      <button
        className={`quick-btn ${isLiveRecording ? 'active pulsing' : ''}`}
        onClick={handleLiveToggle}
        disabled={isLiveDisabled}
        title={
          isLiveRecording
            ? 'Stop live dictation'
            : isSessionRecording
              ? 'Stop session recording first'
              : !isBackendOnline
                ? 'Dictation backend is offline'
                : isModelStatusLoading
                  ? 'Preparing live dictation...'
                  : !hasLiveModel
                    ? 'No live dictation model available'
                    : 'Start live dictation'
        }
        data-help="Start or stop live dictation for immediate transcription."
      >
        <Icon name={isLiveRecording ? 'square' : 'mic'} size={14} />
        {!isCollapsed && <span>{isLiveRecording ? 'Stop' : 'Live'}</span>}
      </button>

      {/* Session Recording Control */}
      {showSessionControls && !isSessionRecording ? (
        <button
          className="quick-btn"
          onClick={handleSessionToggle}
          disabled={isSessionStartDisabled}
          title={
            isLiveRecording
              ? 'Stop live dictation first'
              : isModelStatusLoading
                ? 'Preparing session recording...'
                : !hasSessionModel
                  ? 'No session recording model available'
                  : 'Start session recording'
          }
          data-help="Start session recording for longer capture workflows."
        >
          <Icon name="circle" size={14} />
          {!isCollapsed && <span>Session</span>}
        </button>
      ) : showSessionControls ? (
        <>
          <button
            className={`quick-btn ${isSessionPaused ? '' : 'active pulsing'}`}
            onClick={handleSessionToggle}
            disabled={isSessionStopping}
            title={isSessionPaused ? 'Resume session' : 'Pause session'}
            data-help="Pause or resume active session recording."
          >
            <Icon name={isSessionPaused ? 'play' : 'pause'} size={14} />
          </button>
          <button
            className="quick-btn stop"
            onClick={handleSessionStop}
            disabled={isSessionStopping}
            title={isSessionStopping ? 'Stopping session...' : 'Stop and save session'}
            data-help="Stop session recording and save the transcript attachment."
          >
            <Icon name="square" size={14} />
          </button>
        </>
      ) : null}
    </div>
    {isSessionRecording && dictationStore.state.sessionConsentAcknowledged ? (
      <div
        className={`dictation-consent-cue${isCollapsed ? ' dictation-consent-cue-collapsed' : ''}`}
        title="Consent given during the duration of this recording."
      >
        <Icon name="check" size={12} aria-hidden />
        <span>{isCollapsed ? 'Consent' : 'Consent given for this recording'}</span>
      </div>
    ) : null}
    <ConfirmModal
      isOpen={showSessionConsentConfirm}
      onClose={() => setShowSessionConsentConfirm(false)}
      onConfirm={() => { void handleSessionStartConfirmed(); }}
      title="Start session recording?"
      message="Before recording begins, did you obtain client/patient consent?"
      confirmText="Yes"
      cancelText="No"
      variant="warning"
      icon="mic"
    />
    </>
  );
});

interface LeftNavProps {
  isCollapsed: boolean;
  onToggleCollapse: () => void;
}

export const LeftNav: React.FC<LeftNavProps> = observer(({ isCollapsed, onToggleCollapse }) => {
  const navigate = useNavigate();
  const [activityMetricsCollapsed, setActivityMetricsCollapsed] = useState(true);
  const [isReferenceLibrariesOpen, setIsReferenceLibrariesOpen] = useState(false);
  const [isTemplateEditorOpen, setIsTemplateEditorOpen] = useState(false);
  const [isWritingStyleOpen, setIsWritingStyleOpen] = useState(false);
  const [isUsageDashboardOpen, setIsUsageDashboardOpen] = useState(false);
  const [isSettingsOpen, setIsSettingsOpen] = useState(false);
  const [settingsInitialTab, setSettingsInitialTab] = useState<SettingsTabType | undefined>(undefined);
  const [isHelpOpen, setIsHelpOpen] = useState(false);
  const [helpInitialSection, setHelpInitialSection] = useState<'general' | 'report-ai-content'>('general');
  const [showDictationSetupConfirm, setShowDictationSetupConfirm] = useState(false);
  const canEditTemplates = licenseStore.entitlementTier === 'trial' || licenseStore.entitlementTier === 'studio';

  useEffect(() => {
    if (!canEditTemplates && isTemplateEditorOpen) {
      setIsTemplateEditorOpen(false);
    }
  }, [canEditTemplates, isTemplateEditorOpen]);

  // Allow other components (e.g. onboarding tutorial) to open Settings to a specific tab
  useEffect(() => {
    const handleOpenSettingsTab = (e: Event) => {
      const tab = (e as CustomEvent<string>).detail;
      if (tab) setSettingsInitialTab(tab as SettingsTabType);
      setIsSettingsOpen(true);
    };
    window.addEventListener('open-settings-tab', handleOpenSettingsTab);
    return () => window.removeEventListener('open-settings-tab', handleOpenSettingsTab);
  }, []);

  // Handle help modal section requests
  useEffect(() => {
    const handleOpenHelpModal = (e: Event) => {
      const section = (e as CustomEvent<'general' | 'report-ai-content'>).detail;
      if (section) setHelpInitialSection(section);
      setIsHelpOpen(true);
    };
    window.addEventListener('open-help-modal', handleOpenHelpModal);
    return () => window.removeEventListener('open-help-modal', handleOpenHelpModal);
  }, []);

  // Allow tutorial to expand the Draft Queue section
  useEffect(() => {
    const handleExpandDraftQueue = () => {
      setActivityMetricsCollapsed(false);
    };
    window.addEventListener('tutorial-expand-draft-queue', handleExpandDraftQueue);
    return () => window.removeEventListener('tutorial-expand-draft-queue', handleExpandDraftQueue);
  }, []);

  const hasAnyDictationModelLocal = useMemo(() => {
    const repoSignal = modelSettingsStore.repoModels.some((m) => m.type === 'stt' && m.is_downloaded);
    const liveReady = Boolean(dictationStore.state.modelStatus.live_stt);
    const runtimeSignal = Boolean(
      liveReady ||
      dictationStore.state.modelStatus.session_stt ||
      dictationStore.state.modelStatus.faster_whisper
    );
    return repoSignal || runtimeSignal;
  }, [
    modelSettingsStore.repoModels,
    dictationStore.state.modelStatus.live_stt,
    dictationStore.state.modelStatus.session_stt,
    dictationStore.state.modelStatus.faster_whisper
  ]);

  const handleDictationClick = async () => {
    if (hasAnyDictationModelLocal) {
      if (miniWidgetStore.state.isMinimized) {
        miniWidgetStore.restoreMiniWidget();
        return;
      }

      miniWidgetStore.showMiniWidget();
      return;
    }

    const runtimeSignal = Boolean(
      dictationStore.state.modelStatus.live_stt ||
      dictationStore.state.modelStatus.session_stt ||
      dictationStore.state.modelStatus.faster_whisper
    );

    if (!runtimeSignal) {
      void modelSettingsStore.fetchRepoModels({ force: true, silent: true }).catch((error) => {
        console.warn('Failed to refresh dictation model availability before opening dictation UI:', error);
      });
    }

    const hasAnyDictationModel = Boolean(
      runtimeSignal ||
      modelSettingsStore.repoModels.some((m) => m.type === 'stt' && m.is_downloaded)
    );

    if (!hasAnyDictationModel) {
      setShowDictationSetupConfirm(true);
    }

    if (miniWidgetStore.state.isMinimized) {
      miniWidgetStore.restoreMiniWidget();
      return;
    }

    miniWidgetStore.showMiniWidget();
  };

  const handleNavigation = (path: string) => {
    navigate(path);
  };

  const toggleActivityMetrics = () => {
    setActivityMetricsCollapsed(!activityMetricsCollapsed);
  };
  const preferredDefaultModel = settingsStore.getLegacySettings().defaultModel;

  const activeModelCue = useMemo(() => {
    const current = modelSettingsStore.currentModel;
    const activeModelLabel = modelSettingsStore.activeModelLabel;
    const preferred = preferredDefaultModel;
    const preferredLabel = preferred === 'pro' ? 'Pro' : 'Studio';
    const modelState = modelSettingsStore.status;
    const hasActiveGeneration = Boolean(generationQueueStore.activeJob);

    if (modelState === 'loading') {
      return {
        title: 'Model loading',
        line1: 'Loading AI model...',
        line2: activeModelLabel
      };
    }

    if (modelState === 'error') {
      if (hasActiveGeneration) {
        return {
          title: 'Model active during generation',
          line1: 'Active: In use (generation running)',
          line2: activeModelLabel
        };
      }
      return {
        title: modelSettingsStore.errorMessage || 'Model load failed',
        line1: 'Model status: Error',
        line2: activeModelLabel
      };
    }

    if (!current) {
      if (hasActiveGeneration) {
        return {
          title: 'Model active during generation',
          line1: 'Active: In use (generation running)',
          line2: activeModelLabel
        };
      }
      return {
        title: 'No model loaded',
        line1: 'Active Model: None',
        line2: activeModelLabel
      };
    }

    return {
      title: current.name,
      line1: `Active Model: ${activeModelLabel}`,
      line2: modelSettingsStore.isCustomModelActive ? 'Model you chose' : 'LocalScribe drafting model'
    };
  }, [
    modelSettingsStore.status,
    modelSettingsStore.errorMessage,
    modelSettingsStore.currentModel?.name,
    modelSettingsStore.currentModel?.path,
    modelSettingsStore.activeModelLabel,
    generationQueueStore.activeJobId,
    preferredDefaultModel
  ]);

  const queuePreview = (() => {
    const activeJob = generationQueueStore.activeJob;
    const activeNote = activeJob
      ? notesStore.notes.find((n) => n.id === activeJob.noteId)
      : null;
    const activeTitle = (activeNote?.title || '').trim();
    const compactTitle = activeTitle.length > 18 ? `${activeTitle.slice(0, 18)}...` : activeTitle;
    const pendingCount = generationQueueStore.pendingJobs.length;
    const blockedCount = generationQueueStore.blockedJobs.length;
    const activeCount = activeJob ? 1 : 0;
    const totalCount = generationQueueStore.jobs.filter(
      (j) => j.status === 'active' || j.status === 'pending' || j.status === 'blocked'
    ).length;

    if (totalCount === 0) {
      return { detail: 'No queued drafts' };
    }

    if (!activeTitle && blockedCount > 0 && pendingCount === 0) {
      return {
        detail: `Waiting on attachments: ${blockedCount}`
      };
    }

    return {
      detail: activeTitle
        ? `Now: ${compactTitle}${pendingCount > 0 || blockedCount > 0 ? ` (+${pendingCount + blockedCount})` : ''}`
        : `Active: ${activeCount} | Pending: ${pendingCount}${blockedCount > 0 ? ` | Waiting: ${blockedCount}` : ''}`
    };
  })();

  return (
    <nav className={`left-nav nav-gradient ${isCollapsed ? 'collapsed' : 'expanded'}`}>
      {/* Logo/Brand */}
      <div className="nav-brand">
        <div className="nav-brand-main">
          <img
            src="/assets/localscribe-logo.png"
            alt="LocalScribe"
            className="brand-logo-img"
            style={{
              width: '48px',
              height: '48px',
              objectFit: 'contain',
              marginBottom: '0'
            }}
          />
          {!isCollapsed && <span className="brand-title">LocalScribe</span>}
        </div>
        <button
          type="button"
          className="nav-collapse-toggle"
          onClick={onToggleCollapse}
          aria-label={isCollapsed ? 'Expand navigation' : 'Collapse navigation'}
          aria-expanded={!isCollapsed}
          title={isCollapsed ? 'Expand sidebar' : 'Collapse sidebar'}
        >
          <span className="nav-collapse-toggle-icon">
            <Icon name={isCollapsed ? 'chevron-right' : 'chevron-left'} size={14} aria-hidden />
          </span>
        </button>
      </div>

      {/* Navigation Items */}
      <div className="nav-items">
        <div className="nav-section">
          {!isCollapsed && <h3 className="nav-section-title">Workspace</h3>}
          <ul className="nav-list">
            <li className="nav-item">
              <button
                className="nav-button"
                onClick={() => setIsReferenceLibrariesOpen(true)}
                data-help="Manage terminology and test libraries used to improve drafting context."
              >
                <span className="nav-icon">
                  <Icon name="library" size={16} aria-hidden />
                </span>
                {!isCollapsed && <span className="nav-label">Reference Libraries</span>}
              </button>
            </li>

            <li className="nav-item">
              <button
                className="nav-button"
                onClick={() => setIsWritingStyleOpen(true)}
                data-help="Set your default writing style and tone preferences for generated drafts."
              >
                <span className="nav-icon">
                  <Icon name="sliders-horizontal" size={16} aria-hidden />
                </span>
                {!isCollapsed && <span className="nav-label">Writing Style</span>}
              </button>
            </li>

            {canEditTemplates && (
              <li className="nav-item">
                <button
                  className="nav-button"
                  onClick={() => setIsTemplateEditorOpen(true)}
                  data-help="Create and edit templates used for document generation."
                >
                  <span className="nav-icon">
                    <Icon name="layout-template" size={16} aria-hidden />
                  </span>
                  {!isCollapsed && <span className="nav-label">Edit Templates</span>}
                </button>
              </li>
            )}
          </ul>
        </div>

        <div className="nav-section">
          <ul className="nav-list">
            <li className="nav-item">
              <button
                className={`nav-button ${miniWidgetStore.state.isMinimized ? 'active' : ''}`}
                onClick={() => { void handleDictationClick(); }}
                data-help="Open or hide the dictation mini widget for live speech input."
              >
                <span className="nav-icon">
                  <Icon name="mic" size={16} aria-hidden />
                </span>
                {!isCollapsed && <span className="nav-label">Dictation</span>}
              </button>
            </li>
            {/* Quick controls when minimized */}
            {miniWidgetStore.state.isMinimized && (
              <li className="nav-item dictation-quick-controls">
                <DictationQuickControls isCollapsed={isCollapsed} />
              </li>
            )}
            <li className="nav-item">
              <button
                className="nav-button"
                onClick={() => setIsUsageDashboardOpen(true)}
                data-help="View local usage metrics and activity summaries."
              >
                <span className="nav-icon">
                  <Icon name="bar-chart-3" size={16} aria-hidden />
                </span>
                {!isCollapsed && <span className="nav-label">Usage Dashboard</span>}
              </button>
            </li>
          </ul>
        </div>

        <div className="nav-section">
          {!isCollapsed && <h3 className="nav-section-title">Settings</h3>}
          <ul className="nav-list">
            <li className="nav-item">
              <button
                className="nav-button"
                onClick={() => {
                  if (typeof logger.breadcrumb === 'function') {
                    logger.breadcrumb('Opened Settings');
                  }
                  setSettingsInitialTab(undefined);
                  setIsSettingsOpen(true);
                }}
                data-onboarding-target="settings-button"
                data-help="Open settings for models, privacy, dictation, and app behavior."
              >
                <span className="nav-icon">
                  <Icon name="settings" size={16} aria-hidden />
                </span>
                {!isCollapsed && <span className="nav-label">Settings</span>}
              </button>
            </li>
            <li className="nav-item">
              <button
                className={`nav-button ${helpModeStore.enabled ? 'active help-mode-toggle-on' : ''}`}
                onClick={() => {
                  setHelpInitialSection('general');
                  setIsHelpOpen(true);
                }}
                data-help="Open Help & Learn — features list, hover descriptions toggle, and support resources."
              >
                <span className="nav-icon">
                  {React.createElement(getIconComponent('help-circle'), { size: 16 })}
                </span>
                {!isCollapsed && <span className="nav-label">Help</span>}
                {helpModeStore.enabled && (
                  <span className="help-mode-pill">On</span>
                )}
              </button>
            </li>
          </ul>
        </div>

        {/* Activity Metrics Section / Draft Queue */}
        <div className="nav-section">
          <div className="nav-section-header" onClick={toggleActivityMetrics} data-help="Expand or collapse the Draft Queue. Drafts from all sessions appear here and run one at a time.">
            {!isCollapsed && <h3 className="nav-section-title">Draft Queue</h3>}
            <button className="nav-section-toggle">
              <span className={`toggle-arrow ${activityMetricsCollapsed ? 'collapsed' : 'expanded'}`}>
                <Icon name="chevron-down" size={14} aria-hidden />
              </span>
            </button>
          </div>
          {isCollapsed && (
            <button
              className={`draft-queue-compact ${activityMetricsCollapsed ? '' : 'expanded'}`}
              onClick={toggleActivityMetrics}
              title={queuePreview.detail}
              data-help="Quick queue preview when sidebar is collapsed."
            >
              <div className="draft-queue-compact-line draft-queue-compact-badge">
                <Icon name="list-ordered" size={14} aria-hidden />
                <span>Queue</span>
              </div>
              {!activityMetricsCollapsed && (
                <div className="draft-queue-compact-line draft-queue-compact-detail">{queuePreview.detail}</div>
              )}
            </button>
          )}
          {!isCollapsed && (
            <button
              className="active-model-cue"
              title={activeModelCue.title}
              onClick={() => {
                setSettingsInitialTab('models');
                setIsSettingsOpen(true);
              }}
              data-help="Open Model Settings to review or change the active draft model."
            >
              <div className="active-model-cue-line">{activeModelCue.line1}</div>
              <div className="active-model-cue-sub">{activeModelCue.line2}</div>
            </button>
          )}
          {!isCollapsed && !activityMetricsCollapsed && (
            <div className="nav-section-content">
              <ActivityMetrics />
            </div>
          )}
        </div>


      </div>

      {/* Modals */}
      <ReferenceLibrariesModal
        isOpen={isReferenceLibrariesOpen}
        onClose={() => setIsReferenceLibrariesOpen(false)}
        onOpenTransfer={() => {
          setIsReferenceLibrariesOpen(false);
          setSettingsInitialTab('transfer');
          setIsSettingsOpen(true);
        }}
      />

      <TemplateEditorModal
        isOpen={isTemplateEditorOpen}
        onClose={() => setIsTemplateEditorOpen(false)}
        onOpenTransfer={() => {
          setIsTemplateEditorOpen(false);
          setSettingsInitialTab('transfer');
          setIsSettingsOpen(true);
        }}
      />

      <WritingStyleModal
        isOpen={isWritingStyleOpen}
        onClose={() => setIsWritingStyleOpen(false)}
      />

      <UsageDashboard
        isOpen={isUsageDashboardOpen}
        onClose={() => setIsUsageDashboardOpen(false)}
      />

      <SettingsModal
        isOpen={isSettingsOpen}
        initialTab={settingsInitialTab}
        onClose={() => setIsSettingsOpen(false)}
      />

      <ConfirmModal
        isOpen={showDictationSetupConfirm}
        onClose={() => setShowDictationSetupConfirm(false)}
        onConfirm={() => {
          setShowDictationSetupConfirm(false);
          setSettingsInitialTab('dictation');
          setIsSettingsOpen(true);
        }}
        title="Dictation setup required"
        message="No dictation model is installed yet. Open Settings to download dictation models."
        confirmText="Open Dictation Settings"
        cancelText="Not now"
        variant="info"
        icon="mic"
      />

      <HelpModal
        isOpen={isHelpOpen}
        initialSection={helpInitialSection}
        onClose={() => setIsHelpOpen(false)}
      />
    </nav>
  );
});
