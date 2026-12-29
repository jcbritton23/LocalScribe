import { generationThinkingStore } from './stores/generationThinkingStore';
import React, { useEffect, useState } from 'react';
import { reaction } from 'mobx';
import { LeftNav } from './components/LeftNav';
// ModeTabs removed in UI overhaul
import { NoteTabs } from './components/NoteTabs';
import { Outlet } from 'react-router-dom';
import { observer } from 'mobx-react-lite';
import { modelSettingsStore } from './stores/modelSettingsStore';
import { getCurrentTheme, setTheme as applyTheme, type ThemeName } from './utils/themeManager';
import './AppShell.css';
import { ModalProvider, useModal } from './components/ModalProvider';
import { MiniWidgetRenderer } from './components/MiniWidgetRenderer';
import { AppLockOverlay } from './components/AppLockOverlay';
import { listen } from '@tauri-apps/api/event';
import { generationQueueStore } from './stores/generationQueueStore';
import { usageStore } from './stores/usageStore';
import { CreditThresholdModal } from './modals/CreditThresholdModal';
import { ConfirmModal } from './modals/ConfirmModal';
import { SettingsModal, type TabType as SettingsTabType } from './modals/SettingsModal';
import { networkService } from './services/networkService';
import { settingsStore } from './stores/settingsStore';
import { unsavedWorkService } from './services/unsavedWorkService';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { invoke } from '@tauri-apps/api/core';
import { hipaaComplianceHooks } from './services/hipaaComplianceHooks';
import { autoUnlockComplianceLog, isComplianceLogUnlocked } from './services/hipaaComplianceLog';
import { SetupScreen } from './components/SetupScreen';
import { securityStore } from './stores/SecurityStore';
import { getInternetAccessState } from './services/internetAccessGuard';
import { egressGuardService } from './services/egressGuardService';
// Side-effect import: registers window.__runComplianceAudit for dev console access
import './services/complianceTestHarness';
import { HelpModeTooltip } from './components/help/HelpModeTooltip';
import { sessionAttachmentsStore } from './stores/sessionAttachmentsStore';
import { notesStore } from './stores/notesStore';
import { sessionStore } from './stores/sessionStore';
import { dictationStore } from './stores/dictationStore';
import { templateStore } from './stores/templateStore';
import {
  heartbeat as attachmentsHeartbeat,
  setSttBackendTarget as setAttachmentsSttBackendTarget,
  waitForAttachmentsSidecarReady,
} from './lib/api/attachments';
import { UpdateNotificationModal } from './components/UpdateNotificationModal';
import { useUpdateManager } from './hooks/useUpdateManager';
import { OnboardingTutorial } from './components/OnboardingTutorial';
import { LegalAgreementGate } from './components/LegalAgreementGate';
import { hasAcceptedCurrentLegalDocuments } from './services/legalAgreementService';
import { ModelUpgradeCleanupReminder } from './components/ModelUpgradeCleanupReminder';

function hasTauriBridge(): boolean {
  if (typeof window === 'undefined') return false;
  return Boolean((window as any).__TAURI_INTERNALS__ || (window as any).__TAURI__);
}

function SettingsEventHandler() {
  const modal = useModal();
  useEffect(() => {
    const open = (event: Event) => {
      const tab = (event as CustomEvent).detail?.tab as SettingsTabType | undefined;
      modal.open(({ close }) => <SettingsModal isOpen onClose={close} initialTab={tab} />);
    };
    window.addEventListener('open-settings-modal', open);
    return () => window.removeEventListener('open-settings-modal', open);
  }, [modal]);
  return null;
}

export const AppShell: React.FC = observer(() => {
  const currentTheme = getCurrentTheme();
  const isExitingRef = React.useRef(false);
  const [creditAlert, setCreditAlert] = useState<{ isOpen: boolean; remaining: number }>({ isOpen: false, remaining: 0 });
  const [showQuitConfirm, setShowQuitConfirm] = useState(false);
  const [modelReminderDismissed, setModelReminderDismissed] = useState(false);
  const [quitMessage, setQuitMessage] = useState('');
  const [isNavCollapsed, setIsNavCollapsed] = useState(false);
  const [hasAcceptedLegalDocs, setHasAcceptedLegalDocs] = useState(() => hasAcceptedCurrentLegalDocuments());

  // Onboarding tutorial — show on first app open (gated on setting).
  // Wait until settingsStore has loaded from disk so we respect the persisted value.
  const [showTutorial, setShowTutorial] = useState(false);
  const [tutorialChecked, setTutorialChecked] = useState(false);
  const [tutorialPending, setTutorialPending] = useState(false);
  const onboardingActive = showTutorial || tutorialPending;

  useEffect(() => {
    if (settingsStore.isLoaded && !tutorialChecked) {
      setTutorialChecked(true);
      if (settingsStore.getUnifiedSettings().showTutorialOnStartup) {
        setTutorialPending(true);
      }
    }
  }, [settingsStore.isLoaded, tutorialChecked]);

  // Keep runtime theme and persisted settings theme in sync.
  // Startup applies the fast localStorage theme first; once settings load we reconcile to persisted settings.
  useEffect(() => {
    const dispose = reaction(
      () => (
        settingsStore.isLoaded
          ? settingsStore.getSetting<ThemeName>('theme', 'notebook-sage')
          : null
      ),
      (settingsTheme) => {
        if (!settingsTheme) return;
        if (settingsTheme !== getCurrentTheme()) {
          void applyTheme(settingsTheme);
        }
      },
      { fireImmediately: true }
    );

    return () => dispose();
  }, []);

  // Allow Help modal (or anything) to replay the onboarding tutorial
  useEffect(() => {
    const handleReplay = () => {
      setTutorialPending(true);
      window.dispatchEvent(new CustomEvent('request-tutorial-surface-ready'));
    };
    window.addEventListener('replay-onboarding-tutorial', handleReplay);
    return () => window.removeEventListener('replay-onboarding-tutorial', handleReplay);
  }, []);

  // Open tutorial only after Editor reports a stable surface (editor pane or template chooser).
  useEffect(() => {
    const handleTutorialSurfaceReady = () => {
      setTutorialPending((pending) => {
        if (!pending) return pending;
        setShowTutorial(true);
        return false;
      });
    };
    window.addEventListener('tutorial-surface-ready', handleTutorialSurfaceReady as EventListener);
    return () => window.removeEventListener('tutorial-surface-ready', handleTutorialSurfaceReady as EventListener);
  }, []);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    (window as any).__LS_ONBOARDING_ACTIVE = onboardingActive;
    window.dispatchEvent(new CustomEvent('onboarding-visibility-changed', {
      detail: {
        active: onboardingActive,
        isOpen: showTutorial,
        pending: tutorialPending,
      },
    }));
  }, [onboardingActive, showTutorial, tutorialPending]);
  
  // Update manager integration
  const { 
    showNotification, 
    updateInfo, 
    platform,
    downloadUpdate,
    viewReleaseNotes,
    skipVersion,
    hideUpdateModal 
  } = useUpdateManager();

  useEffect(() => {
    egressGuardService.install();
    return () => egressGuardService.uninstall();
  }, []);

  // On Windows only, set a runtime window icon for the taskbar without changing
  // packaged desktop/start-menu icon assets.
  useEffect(() => {
    if (!hasTauriBridge()) return;
    const ua = (typeof navigator !== 'undefined' ? navigator.userAgent : '').toLowerCase();
    const platform = (typeof navigator !== 'undefined' ? navigator.platform : '').toLowerCase();
    const isWindows = ua.includes('windows') || platform.includes('win');
    if (!isWindows) return;

    void (async () => {
      try {
        const res = await fetch('/assets/windows-taskbar-icon.png');
        if (!res.ok) return;
        const iconBytes = new Uint8Array(await res.arrayBuffer());
        await getCurrentWindow().setIcon(iconBytes);
      } catch (error) {
        console.warn('[AppShell] Failed to set Windows taskbar icon override:', error);
      }
    })();
  }, []);

  // Crash resilience: if the UI disappears, the attachments sidecar can keep running.
  // We send a lightweight heartbeat so the sidecar can purge in-memory caches shortly after a crash/kill.
  useEffect(() => {
    const interval = window.setInterval(() => {
      void attachmentsHeartbeat();
    }, 15_000);
    return () => window.clearInterval(interval);
  }, []);

  // Keep Whisper.cpp sidecar backend mode aligned with hardware engine setting.
  useEffect(() => {
    const dispose = reaction(
      () => {
        const s = settingsStore.getLegacySettings();
        return [s.processingEngine, s.selectedGpuDevice] as const;
      },
      ([processingEngine, selectedGpuDevice]) => {
        void (async () => {
          const ready = await waitForAttachmentsSidecarReady({ timeoutMs: 2500, intervalMs: 250 });
          if (!ready) return;
          await setAttachmentsSttBackendTarget(processingEngine, selectedGpuDevice);
        })();
      },
      { fireImmediately: false }
    );
    return () => dispose();
  }, []);

  // Safety Lock Monitor: Watch for sensitive content and lock/unlock network accordingly
  useEffect(() => {
    const dispose = reaction(
      () => getInternetAccessState().activityAirgapActive,
      (safetyLockEnabled) => {
        // Ensure the method exists before calling, and log if it doesn't (checking for race conditions)
        if (typeof networkService.setSafetyLock === 'function') {
          networkService.setSafetyLock(safetyLockEnabled);
        } else {
          console.warn("[AppShell] networkService.setSafetyLock is not a function", networkService);
        }

        if (safetyLockEnabled) {
          void modelSettingsStore.cancelAllActiveDownloads('Download paused by airgap mode. You can resume later.');
        }
      },
      { fireImmediately: true }
    );
    return () => dispose();
  }, []);

  // Auto-scan models and load the preferred local draft model on app launch
  useEffect(() => {
    const mountT = performance.now();
    console.log('[AppShell] mounted', { t: mountT.toFixed(1) });
    void (async () => {
      await hipaaComplianceHooks.initializeAuditIdentity().catch(() => { });
      hipaaComplianceHooks.appStart();
    })();

    // If audit logging is enabled, auto-unlock using an OS-protected secret (keychain/credential manager).
    void (async () => {
      try {
        const privacy = settingsStore.getLegacyPrivacySettings();
        if (!(privacy as any)?.auditLogging) return;
        const unlocked = await isComplianceLogUnlocked();
        if (unlocked) return;
        await autoUnlockComplianceLog();
      } catch {
        // Ignore: compliance log may not be available in some dev contexts.
      }
    })();
    // Fire-and-forget model scan/load plus repo catalog fetch so first-run model setup
    // can show download choices without waiting for Settings to initiate the request.
    void modelSettingsStore.scanModels();
    void (async () => {
      const sidecarReady = await waitForAttachmentsSidecarReady({ timeoutMs: 4500, intervalMs: 300 });
      if (!sidecarReady) return;
      await modelSettingsStore.fetchRepoModels({ silent: true });
    })();

    let unlisten: (() => void) | null = null;
    let unlistenThinking: (() => void) | null = null;
    let unlistenToken: (() => void) | null = null;
    let unlistenDone: (() => void) | null = null;

    usageStore.onCreditThresholdReached = (remaining) => {
      setCreditAlert({ isOpen: true, remaining });
    };

    // Listen for model/token lifecycle events only when running inside Tauri.
    if (hasTauriBridge()) {
      listen('llm:ready', (event: any) => {
        const modelName = event.payload;
        console.log('[AppShell] LLM ready event received:', modelName);

        // Find the model in available models and mark as ready
        const model = modelSettingsStore.availableModels.find(m =>
          m.name === modelName || m.path.includes(modelName)
        );
        if (model) {
          modelSettingsStore.currentModel = model;
          modelSettingsStore.status = 'ready';
        }
      }).then((unlistenFn) => {
        unlisten = unlistenFn;
      });

      listen<{ runId?: string; token?: string }>('llm_reasoning', (event) => {
        generationThinkingStore.append(event.payload?.runId, event.payload?.token);
        generationQueueStore.recordReasoningToken(event.payload?.runId, event.payload?.token);
      }).then((unlistenFn) => { unlistenThinking = unlistenFn; });

      listen<{ runId?: string; token?: string }>('llm_token', (event) => {
        const payload = event.payload || {};
        generationQueueStore.recordStreamToken(payload.runId, payload.token);
      }).then((unlistenFn) => {
        unlistenToken = unlistenFn;
      });

      listen<{ runId?: string }>('llm_done', (event) => {
        const payload = event.payload || {};
        generationQueueStore.markStreamDone(payload.runId);
      }).then((unlistenFn) => {
        unlistenDone = unlistenFn;
      });
    }

    return () => {
      console.log('[AppShell] unmounted', { t: performance.now().toFixed(1) });
      hipaaComplianceHooks.appExit();
      if (unlisten) {
        unlisten();
      }
      if (unlistenThinking) unlistenThinking();
      if (unlistenToken) {
        unlistenToken();
      }
      if (unlistenDone) {
        unlistenDone();
      }
    };
  }, []);

  // Handle Close Request (Custom Quit Confirmation)
  useEffect(() => {
    if (!hasTauriBridge()) return;

    let unlisten: (() => void) | undefined;
    let disposed = false;

    const initCloseListener = async () => {
      const off = await getCurrentWindow().onCloseRequested((event) => {
        try {
          // If we confirmed exit, allow it
          if (isExitingRef.current) return;

          event.preventDefault();
          const protectedScreen = securityStore.isLocked || securityStore.isBlurred;
          const settings = settingsStore.getLegacySettings();
          const workInfo = unsavedWorkService.checkUnsavedWork();

          const shouldWarn = protectedScreen || workInfo.hasUnsavedWork ||
            dictationStore.liveBusy || dictationStore.state.isSessionRecording ||
            (securityStore.isConfigured && settings.confirmOnQuit);

          if (shouldWarn) {
            const message = workInfo.hasUnsavedWork
              ? `You have unsaved ${workInfo.description}. All session data will be lost.`
              : 'Are you sure you want to quit? All session data will be cleared.';

            setQuitMessage(message);
            setShowQuitConfirm(true);
            return;
          }

          void performExitCleanupAndQuit(true);
        } catch (error) {
          event.preventDefault();
          console.error('[AppShell] Could not check pending work:', error);
          setQuitMessage('Quit and discard all session data?');
          setShowQuitConfirm(true);
        }
      });

      if (disposed) {
        off();
        return;
      }
      unlisten = off;
    };

    void initCloseListener();

    return () => {
      disposed = true;
      if (unlisten) unlisten();
    };
  }, []);

  /** Clear all notes and clinical data from memory, then exit. */
  const performExitCleanupAndQuit = async (skipModal = false) => {
    if (!skipModal) {
      isExitingRef.current = true;
      setShowQuitConfirm(false);
    }
    try {
      notesStore.clearAllForExit();
      sessionStore.setActiveNoteId(null);
      generationQueueStore.clearAllForExit();
      dictationStore.clearAllDictationData();
      unsavedWorkService.cleanupAllData();
      await sessionAttachmentsStore.purgeAllSidecar();
      sessionAttachmentsStore.clearAll();
      hipaaComplianceHooks.secureMemoryWipeAppClose();
      hipaaComplianceHooks.appExit();
    } catch (error) {
      console.error('[AppShell] Exit cleanup failed:', error);
    }
    await templateStore.flushPersistenceQueue();
    if (!hasTauriBridge()) return;
    invoke('force_app_exit').catch(() => {
      void getCurrentWindow().destroy();
    });
  };

  const handleQuitConfirm = async () => {
    void performExitCleanupAndQuit(false);
  };

  if (!hasAcceptedLegalDocs) {
    return <LegalAgreementGate onAccepted={() => setHasAcceptedLegalDocs(true)} />;
  }

  // BLOCKING SETUP SCREEN
  if (!securityStore.isConfigured) {
    return <SetupScreen />;
  }

  if (securityStore.pendingSecurityNotice) {
    return (
      <div style={{
        position: 'fixed',
        inset: 0,
        background: 'var(--color-bg)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: '1.25rem',
        zIndex: 10001
      }}>
        <div style={{
          maxWidth: '520px',
          width: '100%',
          border: '1px solid var(--color-border)',
          background: 'var(--color-bg-secondary)',
          borderRadius: 'var(--radius-lg)',
          padding: '1.25rem',
          display: 'flex',
          flexDirection: 'column',
          gap: '0.95rem'
        }}>
          <h2 style={{
            margin: 0,
            color: 'var(--color-text)',
            fontFamily: 'var(--font-body)',
            fontSize: '1.25rem',
            fontWeight: 700
          }}>
            Secure Lock is unavailable
          </h2>
          <p style={{
            margin: 0,
            color: 'var(--color-text-muted)',
            fontFamily: 'var(--font-body)',
            fontSize: '0.95rem',
            lineHeight: 1.5
          }}>
            {securityStore.pendingSecurityNotice}
          </p>
          <button
            className="r-button primary"
            style={{ alignSelf: 'flex-end' }}
            onClick={() => securityStore.acknowledgePendingSecurityNotice()}
          >
            Continue to LocalScribe
          </button>
        </div>
      </div>
    );
  }

  // Normal App Render
  return (
    <ModalProvider>
      <SettingsEventHandler />
      <ModelUpgradeCleanupReminder enabled={settingsStore.isLoaded && hasAcceptedLegalDocs && !onboardingActive && !securityStore.isLocked && !securityStore.isBlurred} />
      <div className={`app-shell${isNavCollapsed ? ' nav-collapsed' : ''}`}>
        {/* Left Navigation - Always Visible */}
        <LeftNav
          isCollapsed={isNavCollapsed}
          onToggleCollapse={() => setIsNavCollapsed((prev) => !prev)}
        />

        {/* Main Content Area */}
        <div className="main-content">
          {/* Top Tab Bar - Note Tabs only */}
          <div className="tab-bars panel-3d nav-gradient">
            <NoteTabs />
          </div>

          {/* Content Area */}
          <div className="content-area card-3d scroll-shadow-top">
            <Outlet />
          </div>
        </div>

        {/* Mini Widget Renderer - Always on top */}
        <MiniWidgetRenderer />
        <AppLockOverlay />

        <CreditThresholdModal
          isOpen={creditAlert.isOpen}
          remaining={creditAlert.remaining}
          onClose={() => setCreditAlert({ ...creditAlert, isOpen: false })}
        />

        <ConfirmModal
          isOpen={!modelReminderDismissed && !securityStore.isLocked && !securityStore.isBlurred && settingsStore.isLoaded && hasAcceptedLegalDocs && !onboardingActive
            && !settingsStore.getSetting('suppressModelDownloadReminder', false)
            && modelSettingsStore.hasCompletedInitialModelDiscovery()
            && (modelSettingsStore.modelUpgradeInventoryLoaded || Boolean(modelSettingsStore.modelUpgradeError))
            && modelSettingsStore.needsModelDownloadPrompt()
            && !modelSettingsStore.hasActiveInferenceModelDownload()}
          onClose={() => setModelReminderDismissed(true)}
          onConfirm={() => {
            window.dispatchEvent(new CustomEvent('open-settings-modal', { detail: { tab: 'models' } }));
            void modelSettingsStore.downloadRepoModel('qwen35-4b').then(async (result) => {
              if (!result.allowed) {
                const { message } = await import('@tauri-apps/plugin-dialog');
                await message(result.message || 'Open Settings > Models to download the model.', { title: result.title || 'Download unavailable', kind: 'warning' });
              }
            });
          }}
          title={modelSettingsStore.legacyModels.length ? 'Update your LocalScribe model' : 'Download the LocalScribe model'}
          message={modelSettingsStore.legacyModels.length
            ? 'This app update uses a new drafting model (about 1.85 GiB). Download it to generate new notes and reports. Your notes, templates, and settings stay in place. Older model files will be kept; after the new model is ready, you can review and remove them to reclaim space in Settings > Models.'
            : 'Download the model once to generate notes and reports on this device. After downloading, drafting works offline. You can turn off this startup reminder in Settings > Models.'}
          confirmText={modelSettingsStore.legacyModels.length ? 'Download updated model' : 'Download model'} cancelText="Later"
          portalToBody overlayStyle={{ zIndex: 10002 }}
        />
        <ConfirmModal
          quitConfirm
          isOpen={showQuitConfirm}
          onClose={() => setShowQuitConfirm(false)}
          onConfirm={handleQuitConfirm}
          title="Quit LocalScribe?"
          message={securityStore.isLocked || securityStore.isBlurred
            ? 'Quitting will discard all unsaved work and end any recordings.'
            : quitMessage}
          confirmText="Quit"
          cancelText="Cancel"
          variant="warning"
          icon="alert-triangle"
          overlayStyle={{ zIndex: 2147483647 }}
          portalToBody
        />

        <HelpModeTooltip />

        {/* Update Notification Modal */}
        {showNotification && updateInfo && (
          <UpdateNotificationModal
            isOpen={showNotification}
            onClose={hideUpdateModal}
            onSkipVersion={skipVersion}
            onViewReleaseNotes={viewReleaseNotes}
            onDownloadUpdate={downloadUpdate}
            version={updateInfo.version}
            currentVersion={updateInfo.currentVersion}
            releaseSummary={updateInfo.releaseSummary}
            isCritical={updateInfo.isCritical}
            platform={platform}
          />
        )}

        {/* Onboarding Tutorial */}
        <OnboardingTutorial
          isOpen={showTutorial}
          onClose={() => setShowTutorial(false)}
          onOpenSettingsTab={(tab) => {
            window.dispatchEvent(new CustomEvent('open-settings-tab', { detail: tab }));
          }}
        />
      </div>
    </ModalProvider>
  );
});
