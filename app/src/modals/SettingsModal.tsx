import React, { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { observer } from 'mobx-react-lite';
import { getVersion as getAppVersion } from '@tauri-apps/api/app';
import { useTemplateStore } from '../stores/templateStore';
import { useStyleCardsStore } from '../stores/styleCardsStore';
import { OtherModelPane } from '../components/settings/OtherModelPane';
import { isQwen35ProModel, isQwen35StudioModel, isUserManagedInferenceModel, modelSettingsStore, type NativeSystemHardwareInfo } from '../stores/modelSettingsStore';
import { logger } from '../lib/logger';
import { securityStore } from '../stores/SecurityStore';
import { updateService, UpdateStatus, type UpdateInfo } from '../services/updateService';
import { troubleshootingStore } from '../stores/troubleshootingStore';
import { settingsStore } from '../stores/settingsStore';
import { generationQueueStore } from '../stores/generationQueueStore';
import { privacyStore } from '../stores/privacyStore';
import { usageStore } from '../stores/usageStore';
import { licenseStore } from '../stores/licenseStore';
import { invoke } from '@tauri-apps/api/core';
import { writeTextFile } from '@tauri-apps/plugin-fs';
import { openDialogWithPrivacyGuard, saveDialogWithPrivacyGuard } from '../lib/dialogWithPrivacyGuard';
import {
  autoUnlockComplianceLog,
  archiveComplianceQuarantineBackups,
  clearComplianceLog,
  deleteComplianceQuarantineBackups,
  inspectComplianceQuarantineBackups,
  listComplianceQuarantineBackups,
  mergeComplianceQuarantineBackups,
  openComplianceQuarantineFolder,
  restoreComplianceQuarantineBackups,
  revealComplianceQuarantineBackup,
  type ComplianceQuarantineBackup,
  type ComplianceQuarantineBackupInspection,
  eventLabel,
  getArchiveLocation,
  integrityCheck,
  isComplianceLogUnlocked,
  listComplianceLog,
  setArchiveLocation,
  type HipaaComplianceLogEntry,
} from '../services/hipaaComplianceLog';
import { Icon } from '../components/Icon';
import { Select, DropdownItem } from '../components/Select';
import { GroupedSelect } from '../components/GroupedSelect';
import { COPY } from '../privacy/copy';
import { getDeviceProfile, getDetailedDeviceInfo, loadDetailedDeviceInfo, type DetailedDeviceInfo } from '../lib/device';
import './SettingsModal.css';
import { setTheme as applyTheme, getCurrentTheme, getAvailableThemes, getThemeLabel, getThemePreview, isDarkTheme, type ThemeName } from '../utils/themeManager';
import { ConfirmModal } from '../modals/ConfirmModal';
import { InfoModal } from '../modals/InfoModal';
import { useBodyScrollLock } from '../utils/bodyScroll';
import { useOverlayClickGuard, animatedCloseFromElement } from '../utils/overlayGuards';
import { DictationPane } from '../components/settings/DictationPane';
import { ModelLibraryCards } from '../components/settings/ModelLibraryCards';
import { LegacyModelUpgradePane } from '../components/settings/LegacyModelUpgradePane';
import { TemplateLibraryTransferPane } from '../components/settings/TemplateLibraryTransferPane';
import { evaluateInternetAccess, getInternetAccessState } from '../services/internetAccessGuard';
import { openExternalLink } from '../services/externalLinkService';
import { runComplianceAudit } from '../services/complianceTestHarness';
import { generatePrivacyReportHtml } from '../services/complianceReportGenerator';
import { UninstallWarningModal } from '../components/UninstallWarningModal';
import { useToast } from '../contexts/ToastContext';
import licenseText from '../../../LICENSE?raw';
import licensesText from '../../../LICENSES.md?raw';
import dependenciesText from '../../../DEPENDENCIES.md?raw';

const ABOUT_DOCUMENT_CONTENT: Record<'LICENSE' | 'LICENSES.md' | 'DEPENDENCIES.md', string> = {
  LICENSE: licenseText,
  'LICENSES.md': licensesText,
  'DEPENDENCIES.md': dependenciesText,
};


interface Settings {
  // General
  confirmOnQuit: boolean;
  autoScrollToGeneratedOutput: boolean;
  defaultTemplate: string;
  defaultStyleCard: string;
  suppressModelDownloadReminder?: boolean;
  defaultModel: 'pro' | 'studio';
  defaultExportType: 'pdf';
  exportPath: string;
  showTutorialOnStartup: boolean;

  // Performance/Hardware
  processingEngine: 'auto' | 'gpu' | 'cpu';
  selectedGpuDevice: string | null;
  modelLoadingDepth: 'conservative' | 'balanced' | 'aggressive';
  stabilityMode: 'auto' | 'normal' | 'safer' | 'safest';
  allowLargeContextOnLightMac: boolean;

  // Editor
  appendByDefault: boolean;
  spellcheck: boolean;
  quickActions: {
    plain: boolean;
    concise: boolean;
    bulletize: boolean;
    paragraphize: boolean;
    reduceHedges: boolean;
    increaseFormality: boolean;
  };

  // Appearance
  theme: ThemeName;
  tooltips: boolean;

  // Shortcuts
  shortcuts: {
    generate: string;
    export: string;
    nextSection: string;
    prevSection: string;
    plain: string;
    concise: string;
    bulletize: string;
    paragraphize: string;
  };

  // Advanced
  showDevTools: boolean;
  persistentLogging?: boolean;

  // Updates
  autoCheckUpdates: boolean;

  // Custom Quick Actions
  customQuickActions?: Array<{
    id: string;
    label: string;
    scope: 'selection' | 'paragraph' | 'all';
    mode: 'preset' | 'prompt';
    preset?: 'formalize' | 'shorten' | 'simplify' | 'bulletize';
    prompt?: string;
  }>;

  // Usage
  timeSavedEstimates: {
    note: number;
    report: number;
    letter: number;
  };
}

export type TabType = 'general' | 'privacy' | 'appearance' | 'shortcuts' | 'models' | 'hardware' | 'usage' | 'updates' | 'troubleshoot' | 'editor' | 'dictation' | 'quickActions' | 'about' | 'transfer';

interface SettingsModalProps {
  isOpen: boolean;
  onClose: () => void;
  initialTab?: TabType;
}

interface ModelMemoryWarningState {
  action: 'download' | 'select';
  modelId: string;
  modelName: string;
  modelPath?: string;
  title: string;
  message: string;
}

const VERIFICATION_TIMEOUT_MS = 90_000;
const AUDIT_EXPORT_PAGE_SIZE = 1000;

type VerificationStatusState = {
  status: 'idle' | 'failed' | 'success';
  title?: string;
  message?: string;
  details?: string[];
};

function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  return Promise.race([
    promise,
    new Promise<T>((_, reject) => {
      setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms);
    })
  ]);
}

function getMaxDedicatedGpuMemoryMb(gpuDevices: Array<{ vram_total_mb: number }> | null | undefined): number {
  const devices = Array.isArray(gpuDevices) ? gpuDevices : [];
  return devices.reduce((max, device) => {
    const value = typeof device?.vram_total_mb === 'number' ? device.vram_total_mb : 0;
    return value > max ? value : max;
  }, 0);
}

function getNormalizedDedicatedGpuBucketGb(gpuDevices: Array<{ vram_total_mb: number }> | null | undefined): number {
  const maxDedicatedGpuMb = getMaxDedicatedGpuMemoryMb(gpuDevices);
  if (maxDedicatedGpuMb <= 0) return 0;
  return Math.max(1, Math.round(maxDedicatedGpuMb / 1024));
}

function getNormalizedSystemMemoryBucketGb(totalMemoryMb: number | null | undefined): number {
  if (typeof totalMemoryMb !== 'number' || totalMemoryMb <= 0) return 0;
  return Math.max(1, Math.round(totalMemoryMb / 1024));
}

function getInferenceModelMemoryAdvisory(
  systemInfo: NativeSystemHardwareInfo | null | undefined,
  gpuDevices: Array<{ vram_total_mb: number }> | null | undefined,
  tier: 'pro' | 'studio',
): {
  level: 'normal' | 'risky' | 'extreme';
  inlineMessage?: string;
  inlineTone?: 'neutral' | 'warning' | 'danger';
  popupTitle?: string;
  popupMessage?: string;
} {
  // Live headroom is checked before loading and generation, rather than total installed RAM.
  return { level: 'normal' };

}

export const SettingsModal: React.FC<SettingsModalProps> = observer(({ isOpen, onClose, initialTab = 'general' }) => {
  useBodyScrollLock(isOpen);
  const overlayHandlers = useOverlayClickGuard(onClose);

  const [activeTab, setActiveTab] = useState<TabType>(initialTab);
  const [editingShortcut, setEditingShortcut] = useState<string | null>(null);
  const [shortcutValue, setShortcutValue] = useState('');
  const [updateCheckStatus, setUpdateCheckStatus] = useState<'idle' | 'checking' | 'success' | 'error'>('idle');
  const [updateMessage, setUpdateMessage] = useState<string>('');
  const [availableUpdate, setAvailableUpdate] = useState<UpdateInfo | null>(null);
  const [appVersion, setAppVersion] = useState<string>('Unknown');
  const [secureLockStatus, setSecureLockStatus] = useState<string>('');
  const [isEnablingSecureLock, setIsEnablingSecureLock] = useState(false);
  const [showResetConfirm, setShowResetConfirm] = useState(false);
  const [isReloadingModel, setIsReloadingModel] = useState(false);
  const [reloadModelNotice, setReloadModelNotice] = useState<string | null>(null);
  const [showUninstallWarning, setShowUninstallWarning] = useState(false);
  const [updatePlatform, setUpdatePlatform] = useState<string>('Unknown');
  const [aboutDocViewer, setAboutDocViewer] = useState<{ title: string; content: string } | null>(null);
  const { showToast } = useToast();
  const updateStatusResetTimerRef = useRef<number | null>(null);

  const clearUpdateStatusResetTimer = () => {
    if (updateStatusResetTimerRef.current !== null) {
      window.clearTimeout(updateStatusResetTimerRef.current);
      updateStatusResetTimerRef.current = null;
    }
  };

  const scheduleUpdateStatusReset = () => {
    clearUpdateStatusResetTimer();
    updateStatusResetTimerRef.current = window.setTimeout(() => {
      setUpdateCheckStatus('idle');
      setUpdateMessage('');
      updateStatusResetTimerRef.current = null;
    }, 5000);
  };

  const getMacUpdateFallbackMessage = () =>
    'We could not check for updates right now. You can still download the latest version at www.localscribe.co/download. Reinstalling LocalScribe will keep your templates and settings on this device.';

  // Get settings from the centralized store with safety checks
  const settings = settingsStore.getLegacySettings() || {};
  const unifiedSettings = settingsStore.getUnifiedSettings() || {};
  const privacySettings = settingsStore.getLegacyPrivacySettings() || {};
  const canChooseStudioModel = true; // One shared model; feature entitlements remain separate.
  const canDownloadSessionAudioModel = licenseStore.canUseFeature('session_recording');
  const effectiveDefaultModel: 'pro' | 'studio' =
    canChooseStudioModel ? (settings.defaultModel || 'pro') : 'pro';
  const activeGeneration = Boolean(generationQueueStore.activeJob);
  const usageMetricsValue = (privacySettings as any).usageMetrics || 'off';
  const usageThroughputValue = Boolean((privacySettings as any).usageThroughputByTemplate);
  const hasAnyInferenceModelLocal = modelSettingsStore.hasAnyLocalInferenceModel();
  const internetAccessState = getInternetAccessState();
  const formatStabilityModeLabel = (mode: 'auto' | 'normal' | 'safer' | 'safest') =>
    mode === 'auto' ? 'Auto' : mode === 'safest' ? 'Safest' : mode === 'safer' ? 'Safer' : 'Normal';
  const selectedManualStabilityMode =
    settings.stabilityMode === 'normal' || settings.stabilityMode === 'safer' || settings.stabilityMode === 'safest'
      ? settings.stabilityMode
      : null;
  const selectedStabilityModeLabel =
    selectedManualStabilityMode ? formatStabilityModeLabel(selectedManualStabilityMode) : 'Auto';
  const runtimeStabilityModeLabel = formatStabilityModeLabel(modelSettingsStore.effectiveRuntimeLimits.mode);
  const autoRecommendationDecision = settings.stabilityMode === 'auto'
    ? (activeGeneration
      ? (modelSettingsStore.projectedStabilityDecision || modelSettingsStore.stableAutoRecommendation || null)
      : (modelSettingsStore.stableAutoRecommendation || null))
    : null;
  const displayedStabilityMode = autoRecommendationDecision?.effectiveMode || modelSettingsStore.effectiveRuntimeLimits.mode;
  const displayedStabilityModeLabel = formatStabilityModeLabel(displayedStabilityMode);
  const displayedStabilityReasons = autoRecommendationDecision?.reasons || modelSettingsStore.effectiveRuntimeLimits.reasons;
  const displayedContextCapTokens = autoRecommendationDecision?.contextCapTokens || modelSettingsStore.effectiveRuntimeLimits.contextCapTokens;
  const displayedOutputCapTokens = autoRecommendationDecision?.effectiveOutputTokens || modelSettingsStore.effectiveRuntimeLimits.outputCapTokens;
  const displayedThreadCap = autoRecommendationDecision?.threadCap || modelSettingsStore.effectiveRuntimeLimits.threadCap;
  const displayedGpuLayerCap = autoRecommendationDecision?.gpuLayerCap || modelSettingsStore.effectiveRuntimeLimits.gpuLayerCap;
  const displayedSourceBudgetTokens = autoRecommendationDecision?.sourceBudgetTokens || modelSettingsStore.effectiveRuntimeLimits.sourceBudgetTokens;
  const autoRecommendationDiffersFromRuntime = Boolean(
    autoRecommendationDecision &&
    autoRecommendationDecision.effectiveMode !== modelSettingsStore.effectiveRuntimeLimits.mode,
  );
  const pendingStabilityModeLabel = modelSettingsStore.pendingStabilityModeSetting
    ? (modelSettingsStore.pendingStabilityModeSetting === 'auto'
      ? 'Auto'
      : formatStabilityModeLabel(modelSettingsStore.pendingStabilityModeSetting))
    : null;

  const templateStore = useTemplateStore();
  const styleCardsStore = useStyleCardsStore();

  useEffect(() => {
    if (isOpen) {
      setActiveTab(initialTab);
      void updateService.getPlatformInfo().then(setUpdatePlatform);
      void getAppVersion()
        .then(setAppVersion)
        .catch(() => setAppVersion('Unknown'));
    }
  }, [isOpen, initialTab]);

  useEffect(() => () => clearUpdateStatusResetTimer(), []);

  // Privacy State
  const [showPosture, setShowPosture] = useState(false);
  const [recentEntries, setRecentEntries] = useState<HipaaComplianceLogEntry[]>([]);
  const [hipaaUnlocked, setHipaaUnlocked] = useState(false);
  const [hipaaArchiveLocation, setHipaaArchiveLocation] = useState<string | null>(null);
  const [exportRange, setExportRange] = useState<'24h' | '7d' | '30d' | 'all'>('7d');
  const [exportFormat, setExportFormat] = useState<'csv' | 'json'>('csv');
  const [showFullLog, setShowFullLog] = useState(false);
  const [fullLog, setFullLog] = useState<HipaaComplianceLogEntry[]>([]);
  const [integrityStatus, setIntegrityStatus] = useState<{ valid: boolean; message: string } | null>(null);
  const [showDisableAuditConfirm, setShowDisableAuditConfirm] = useState(false);
  const [quarantineBackups, setQuarantineBackups] = useState<ComplianceQuarantineBackup[]>([]);
  const [quarantineBackupInspections, setQuarantineBackupInspections] = useState<Record<string, ComplianceQuarantineBackupInspection>>({});
  const [loadingQuarantineBackups, setLoadingQuarantineBackups] = useState(false);
  const [selectedQuarantineBackupNames, setSelectedQuarantineBackupNames] = useState<string[]>([]);
  const [archivingQuarantineBackups, setArchivingQuarantineBackups] = useState(false);
  const [mergingQuarantineBackups, setMergingQuarantineBackups] = useState(false);
  const [showArchivedQuarantineBackups, setShowArchivedQuarantineBackups] = useState(false);
  const [pendingDeleteQuarantineBackup, setPendingDeleteQuarantineBackup] = useState<string | null>(null);
  const [auditInlineAlert, setAuditInlineAlert] = useState<{
    title: string;
    message: string;
    details?: string[];
    variant: 'warning' | 'error';
  } | null>(null);

  // Hardware State
  const [gpuDevices, setGpuDevices] = useState<{ id: string; name: string; vram_total_mb: number; vram_free_mb: number; }[]>([]);
  const [nativeHardwareInfo, setNativeHardwareInfo] = useState<NativeSystemHardwareInfo | null>(null);
  const [hasLoadedModelAdvisoryHardware, setHasLoadedModelAdvisoryHardware] = useState(false);
  const [fetchingGpus, setFetchingGpus] = useState(false);
  const [gpuCommandError, setGpuCommandError] = useState(false);
  const [hardwareScanStatus, setHardwareScanStatus] = useState<string | null>(null);
  const [showCpuConfirm, setShowCpuConfirm] = useState(false);
  const [showAdvancedStabilityDetails, setShowAdvancedStabilityDetails] = useState(false);
  const [isSwitchingEngine, setIsSwitchingEngine] = useState(false);
  const [switchSuccess, setSwitchSuccess] = useState(false);
  const [runningGuidedDiagnosis, setRunningGuidedDiagnosis] = useState(false);
  const [guidedDiagnosis, setGuidedDiagnosis] = useState<{
    overall: 'healthy' | 'warning' | 'error';
    summary: string;
    recommendations: Array<{
      actionId: string;
      bucket: string;
      label: string;
      reason: string;
      confidence: number;
    }>;
  } | null>(null);

  // Troubleshooting Modal States (replacing browser alert/confirm)
  const [troubleshootInfo, setTroubleshootInfo] = useState<{
    isOpen: boolean;
    title: string;
    message: string;
    details?: string[];
    variant?: 'success' | 'info' | 'warning' | 'error';
  }>({ isOpen: false, title: '', message: '' });

  const [troubleshootConfirm, setTroubleshootConfirm] = useState<{
    isOpen: boolean;
    title: string;
    message: string;
    confirmText?: string;
    variant?: 'danger' | 'warning' | 'info';
    onConfirm: () => void;
  }>({ isOpen: false, title: '', message: '', onConfirm: () => { } });

  // HIPAA Modal States (for security-critical actions)
  const [hipaaExportConfirm, setHipaaExportConfirm] = useState<{
    isOpen: boolean;
    onConfirm: () => void;
  }>({ isOpen: false, onConfirm: () => { } });

  const [hipaaClearConfirm, setHipaaClearConfirm] = useState(false);

  // Troubleshooting Loading State
  const [troubleshootLoading, setTroubleshootLoading] = useState<string | null>(null); // Action ID currently running
  const [generatingReport, setGeneratingReport] = useState(false);
  const [verificationStatus, setVerificationStatus] = useState<VerificationStatusState>({ status: 'idle' });

  const resetVerificationStatus = () => {
    setVerificationStatus({ status: 'idle' });
  };

  const markVerificationFailure = (title: string, message: string, details?: string[]) => {
    setVerificationStatus({
      status: 'failed',
      title,
      message,
      details,
    });
  };

  const markVerificationSuccess = (details?: string[]) => {
    setVerificationStatus({
      status: 'success',
      title: 'Verification Ready',
      message: 'Privacy verification completed. You can rerun it at any time.',
      details,
    });
  };
  const refreshNativeHardwareInfoSilently = useCallback(async () => {
    try {
      const [systemInfo, devices] = await Promise.all([
        invoke<NativeSystemHardwareInfo>('get_system_hardware_info').catch((error) => {
          console.warn('[SettingsModal] Failed to fetch native system hardware info:', error);
          return null;
        }),
        invoke<Array<{ id: string; name: string; vram_total_mb: number; vram_free_mb: number }>>('list_gpu_devices').catch((error) => {
          console.warn('[SettingsModal] Failed to fetch GPU device list for model advisories:', error);
          return [];
        }),
      ]);
      setNativeHardwareInfo(systemInfo);
      setGpuDevices(Array.isArray(devices) ? devices : []);
      setHasLoadedModelAdvisoryHardware(true);
      return {
        systemInfo,
        gpuDevices: Array.isArray(devices) ? devices : [],
      };
    } catch (error) {
      console.warn('[SettingsModal] Silent hardware advisory refresh failed:', error);
      setHasLoadedModelAdvisoryHardware(true);
      return {
        systemInfo: null,
        gpuDevices: [] as Array<{ id: string; name: string; vram_total_mb: number; vram_free_mb: number }>,
      };
    }
  }, []);

  useEffect(() => {
    if (!isOpen) return;
    if (activeTab !== 'models' && activeTab !== 'hardware') return;
    if (hasLoadedModelAdvisoryHardware) return;
    void refreshNativeHardwareInfoSilently();
  }, [activeTab, hasLoadedModelAdvisoryHardware, isOpen, refreshNativeHardwareInfoSilently]);

  // Fetch GPUs when Hardware tab opens
  const runHardwareRescan = async () => {
    setFetchingGpus(true);
    setGpuCommandError(false);
    setHardwareScanStatus('Scanning hardware...');

    try {
      const [devices, systemInfo] = await Promise.all([
        invoke<any>('list_gpu_devices'),
        invoke<NativeSystemHardwareInfo>('get_system_hardware_info').catch(() => null),
      ]);
      console.log('[SettingsModal] Manual Rescan GPU Devices:', devices);
      setGpuDevices(Array.isArray(devices) ? devices : []);
      setNativeHardwareInfo(systemInfo);
      setHasLoadedModelAdvisoryHardware(true);

      const runtimeDecision = await modelSettingsStore.getEffectiveStabilityDecision({ forceHardwareRefresh: true });
      const autoDecision = settingsStore.getStabilityMode() === 'auto'
        ? await modelSettingsStore.refreshStableAutoRecommendation({ forceHardwareRefresh: true })
        : null;
      const statusDecision = autoDecision || runtimeDecision;
      const modeLabel = statusDecision.effectiveMode === 'safest'
        ? 'Safest'
        : statusDecision.effectiveMode === 'safer'
          ? 'Safer'
          : 'Normal';

      setHardwareScanStatus(
        autoDecision && autoDecision.effectiveMode !== runtimeDecision.effectiveMode
          ? `Hardware updated. Auto would choose ${modeLabel}; current runtime is ${formatStabilityModeLabel(runtimeDecision.effectiveMode)} until reload.`
          : `Hardware updated. Current mode: ${modeLabel}.`,
      );
    } catch (err) {
      if (typeof err === 'string' && err.includes('Command not found')) {
        console.warn('[SettingsModal] list_gpu_devices command not found. Backend may need restart.');
        setGpuCommandError(true);
        setHardwareScanStatus('Hardware scan failed. Restart the app and try again.');
      } else {
        console.error('Failed to list GPU devices:', err);
        setGpuDevices([]);
        setHardwareScanStatus('Hardware scan failed.');
      }
    } finally {
      setFetchingGpus(false);
    }
  };

  useEffect(() => {
    if (isOpen && activeTab === 'hardware') {
      void runHardwareRescan();
    }
  }, [isOpen, activeTab]);

  const handleEngineSwitch = async (engine: 'auto' | 'cpu') => {
    setIsSwitchingEngine(true);
    setSwitchSuccess(false);
    try {
      // 1. Save setting
      await saveSettings({ processingEngine: engine, selectedGpuDevice: null });

      // 2. Restart Engine (if applicable)
      try {
        await invoke('restart_engine');
      } catch (err) {
        console.warn('Engine restart command failed or not available:', err);
      }

      // 3. Minimum visual delay + success state
      await new Promise(resolve => setTimeout(resolve, 1000));
      setSwitchSuccess(true);
      await new Promise(resolve => setTimeout(resolve, 800)); // Show success briefly
    } catch (error) {
      logger.error('Settings', `Failed to switch to ${engine}`, { error });
    } finally {
      setIsSwitchingEngine(false);
      setShowCpuConfirm(false);
      setTimeout(() => setSwitchSuccess(false), 500); // Cleanup
    }
  };

  // HIPAA compliance log preview (Privacy tab)
  useEffect(() => {
    if (isOpen && activeTab === 'privacy' && (privacySettings as any).auditLogging) {
      let cancelled = false;
      const refresh = async () => {
        try {
          const unlocked = await isComplianceLogUnlocked();
          if (cancelled) return;
          setHipaaUnlocked(unlocked);
          const loc = await getArchiveLocation();
          if (cancelled) return;
          setHipaaArchiveLocation(loc);
          if (!unlocked) {
            setRecentEntries([]);
            return;
          }
          const entries = await listComplianceLog({ limit: 3, offset: 0 });
          if (cancelled) return;
          setRecentEntries(entries);
          setAuditInlineAlert(null);
        } catch {
          if (!cancelled) {
            setHipaaUnlocked(false);
            setRecentEntries([]);
          }
        }
      };
      void refresh();
      const interval = setInterval(() => void refresh(), 2000);
      return () => {
        cancelled = true;
        clearInterval(interval);
      };
    }
  }, [isOpen, activeTab, (privacySettings as any).auditLogging]);

  useEffect(() => {
    if (!isOpen || activeTab !== 'privacy' || !(privacySettings as any).auditLogging) return;
    void refreshQuarantineBackups();
  }, [isOpen, activeTab, (privacySettings as any).auditLogging]);

  useEffect(() => {
    if (!isOpen || activeTab !== 'privacy' || !(privacySettings as any).auditLogging) return;
    void refreshQuarantineBackups();
  }, [hipaaUnlocked]);

  const refreshQuarantineBackupInspections = async (backups: ComplianceQuarantineBackup[]) => {
    if (!hipaaUnlocked || backups.length === 0) {
      setQuarantineBackupInspections({});
      return;
    }

    try {
      const inspections = await inspectComplianceQuarantineBackups(backups.map((backup) => backup.filename));
      setQuarantineBackupInspections(
        Object.fromEntries(inspections.map((inspection) => [inspection.filename, inspection]))
      );
    } catch (error: any) {
      const message = error?.message || String(error);
      if (!String(message).includes('Command not found')) {
        console.warn('[SettingsModal] Recovery backup inspection unavailable:', message);
      }
      setQuarantineBackupInspections({});
    }
  };

  const refreshQuarantineBackups = async () => {
    setLoadingQuarantineBackups(true);
    try {
      const backups = await listComplianceQuarantineBackups();
      setQuarantineBackups(backups);
      setSelectedQuarantineBackupNames((prev) =>
        prev.filter((name) => backups.some((b) => b.filename === name && !b.archived))
      );
      await refreshQuarantineBackupInspections(backups);
    } catch (error: any) {
      // Best-effort only: backup listing should never interrupt core audit workflows.
      console.warn('[SettingsModal] Recovery backup listing unavailable:', error?.message || String(error));
      setQuarantineBackups([]);
      setSelectedQuarantineBackupNames([]);
      setQuarantineBackupInspections({});
    } finally {
      setLoadingQuarantineBackups(false);
    }
  };

  const toggleQuarantineBackupSelection = (filename: string, checked: boolean) => {
    setSelectedQuarantineBackupNames((prev) => {
      if (checked) {
        if (prev.includes(filename)) return prev;
        return [...prev, filename];
      }
      return prev.filter((name) => name !== filename);
    });
  };

  const archiveSelectedQuarantineBackups = async () => {
    if (selectedQuarantineBackupNames.length === 0) return;

    try {
      setArchivingQuarantineBackups(true);
      const archivedCount = await archiveComplianceQuarantineBackups(selectedQuarantineBackupNames);
      await refreshQuarantineBackups();
      showToast(
        `Moved ${archivedCount} vault${archivedCount === 1 ? '' : 's'} to Archived Vaults.`,
        'success'
      );
    } catch (error: any) {
      setTroubleshootInfo({
        isOpen: true,
        title: 'Archive Failed',
        message: 'Could not move the selected recovery vaults into Archived Vaults.',
        details: [error?.message || String(error)],
        variant: 'error'
      });
    } finally {
      setArchivingQuarantineBackups(false);
    }
  };

  const mergeSelectedQuarantineBackups = async () => {
    if (selectedQuarantineBackupNames.length === 0) return;

    try {
      setMergingQuarantineBackups(true);
      const result = await mergeComplianceQuarantineBackups(selectedQuarantineBackupNames);
      await refreshQuarantineBackups();
      const entries = await listComplianceLog({ limit: 3, offset: 0 });
      setRecentEntries(entries);
      if (showFullLog) {
        const fullEntries = await listComplianceLog({ limit: 200, offset: 0 });
        setFullLog(fullEntries);
      }
      const details = [
        `Merged ${result.merged_backup_count} recovery vault${result.merged_backup_count === 1 ? '' : 's'} into the active audit log.`,
        `Active audit log now contains ${result.merged_entry_count} entr${result.merged_entry_count === 1 ? 'y' : 'ies'}.`
      ];
      if (result.unreadable_filenames.length > 0) {
        details.push(`Skipped unreadable vaults: ${result.unreadable_filenames.join(', ')}`);
      }
      setTroubleshootInfo({
        isOpen: true,
        title: 'Recovery Vaults Merged',
        message: 'Selected readable recovery vaults were merged into the active audit log.',
        details,
        variant: 'success'
      });
    } catch (error: any) {
      const message = error?.message || String(error);
      const detail = String(message).includes('Command not found')
        ? 'LocalScribe cannot access the selected recovered vaults in this session. If they remain unavailable after restarting the app, treat them as unreadable on this device and archive or delete them.'
        : message;
      setTroubleshootInfo({
        isOpen: true,
        title: 'Merge Failed',
        message: 'Could not merge the selected recovery vaults into the active audit log.',
        details: [detail],
        variant: 'error'
      });
    } finally {
      setMergingQuarantineBackups(false);
    }
  };

  const restoreArchivedQuarantineBackup = async (filename: string) => {
    try {
      await restoreComplianceQuarantineBackups([filename]);
      await refreshQuarantineBackups();
      showToast('Moved vault back to Recovered Vaults.', 'success');
    } catch (error: any) {
      setTroubleshootInfo({
        isOpen: true,
        title: 'Restore Failed',
        message: 'Could not move the archived vault back to Recovered Vaults.',
        details: [error?.message || String(error)],
        variant: 'error'
      });
    }
  };

  const revealArchivedQuarantineBackup = async (filename: string) => {
    try {
      const path = await revealComplianceQuarantineBackup(filename);
      showToast(`Opened in Finder/Explorer: ${path}`, 'info');
    } catch (error: any) {
      setTroubleshootInfo({
        isOpen: true,
        title: 'Open File Failed',
        message: 'Could not reveal the archived vault in Finder/Explorer.',
        details: [error?.message || String(error)],
        variant: 'error'
      });
    }
  };

  const confirmDeleteArchivedQuarantineBackup = async () => {
    if (!pendingDeleteQuarantineBackup) return;

    try {
      await deleteComplianceQuarantineBackups([pendingDeleteQuarantineBackup]);
      await refreshQuarantineBackups();
      showToast('Archived vault deleted.', 'success');
    } catch (error: any) {
      setTroubleshootInfo({
        isOpen: true,
        title: 'Delete Failed',
        message: 'Could not delete the archived vault.',
        details: [error?.message || String(error)],
        variant: 'error'
      });
    } finally {
      setPendingDeleteQuarantineBackup(null);
    }
  };

  const formatBytes = (bytes: number): string => {
    if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
    const units = ['B', 'KB', 'MB', 'GB'];
    let value = bytes;
    let unitIndex = 0;
    while (value >= 1024 && unitIndex < units.length - 1) {
      value /= 1024;
      unitIndex += 1;
    }
    const fixed = unitIndex === 0 ? 0 : 1;
    return `${value.toFixed(fixed)} ${units[unitIndex]}`;
  };

  const runAuditLogSelfRepair = async (): Promise<{ healthy: boolean; message: string }> => {
    try {
      const unlocked = await autoUnlockComplianceLog();
      if (!unlocked) {
        return { healthy: false, message: 'Audit log remains locked after auto-repair attempt.' };
      }
      const integrity = await integrityCheck();
      setIntegrityStatus(integrity);
      setHipaaUnlocked(true);
      try {
        const entries = await listComplianceLog({ limit: 3, offset: 0 });
        setRecentEntries(entries);
      } catch {
        // ignore list failure; integrity result is primary
      }
      void refreshQuarantineBackups();
      if (!integrity.valid) {
        return { healthy: false, message: `Integrity check failed after repair: ${integrity.message}` };
      }
      setAuditInlineAlert(null);
      return { healthy: true, message: 'Audit log repair completed. Integrity check passed.' };
    } catch (error: any) {
      return { healthy: false, message: error?.message || String(error) };
    }
  };

  const [showDeleteConfirm, setShowDeleteConfirm] = useState<{ modelName: string; modelSize: number; path: string } | null>(null);
  const [showRepoDeleteConfirm, setShowRepoDeleteConfirm] = useState<{
    id: string;
    modelName: string;
    modelSize: number;
    warning: string;
  } | null>(null);
  const [modelMemoryWarning, setModelMemoryWarning] = useState<ModelMemoryWarningState | null>(null);
  const [internetBlockedModal, setInternetBlockedModal] = useState<{ title: string; message: string } | null>(null);

  useEffect(() => {
    if (!isOpen || activeTab !== 'models') return;
    if (modelSettingsStore.repoModels.length > 0 || modelSettingsStore.isFetchingRepoModels) return;
    void modelSettingsStore.fetchRepoModels({ silent: true });
  }, [isOpen, activeTab]);

  useEffect(() => {
    if (isOpen && activeTab === 'troubleshoot') {
      modelSettingsStore.fetchRepoModels();
    }

    if (isOpen && activeTab === 'troubleshoot') {
      // Proactively sync known system state to resolve "Unknown" statuses without a full scan
      if (modelSettingsStore.status === 'ready' && troubleshootingStore.getBucketStatus('engine').health === 'unknown') {
        troubleshootingStore.addEvent('ENGINE_OK', 'engine', 'Inference engine is ready', 'info');
      }
      if (modelSettingsStore.currentModel && troubleshootingStore.getBucketStatus('model').health === 'unknown') {
        troubleshootingStore.addEvent('MODEL_OK', 'model', `Model file active: ${modelSettingsStore.currentModel.name}`, 'info');
      }
    }
  }, [isOpen, activeTab, modelSettingsStore.status, modelSettingsStore.currentModel]);

  useEffect(() => {
    if (!isOpen) return;
    if (!canChooseStudioModel && settings.defaultModel !== 'pro') {
      void saveSettings({ defaultModel: 'pro' });
    }
  }, [isOpen, canChooseStudioModel, settings.defaultModel]);

  const confirmDeleteModel = async () => {
    if (showDeleteConfirm) {
      try {
        await invoke('delete_model', { path: showDeleteConfirm.path });
        await modelSettingsStore.scanModels();
      } catch (error) {
        logger.error('Settings', 'Failed to delete model', { error });
      } finally {
        setShowDeleteConfirm(null);
      }
    }
  };

  const getInferenceModelTier = (id: string): 'pro' | 'studio' | null => {
    if (id === 'qwen35-2b') return 'pro';
    if (id === 'qwen35-4b') return 'pro';
    return null;
  };

  const getInferenceModelDisplayName = (model: { id: string; name: string }): string => {
    if (model.id === 'qwen35-2b') return 'Qwen 3.5 2B Pro Model';
    if (model.id === 'qwen35-4b') return 'LocalScribe Model · Qwen 3.5 4B (IQ3_XXS)';
    return model.name;
  };

  const resolveInferenceModelPath = (id: string, fallbackPath?: string): string | null => {
    if (fallbackPath) return fallbackPath;
    const fromScan = modelSettingsStore.availableModels.find((m) => {
      const key = `${m.name} ${m.path}`;
      if (id === 'qwen35-2b') return isQwen35ProModel(key);
      if (id === 'qwen35-4b') return /iq3_xxs/i.test(key) && isQwen35StudioModel(key);
      return false;
    });
    return fromScan?.path || null;
  };

  const performSelectInferenceModel = async (model: { id: string; path?: string }) => {
    const tier = getInferenceModelTier(model.id);
    if (!tier) return;
    if (tier === 'studio' && !canChooseStudioModel) {
      return;
    }

    await saveSettings({ defaultModel: tier });
    const modelPath = resolveInferenceModelPath(model.id, model.path);
    if (modelPath) {
      await modelSettingsStore.loadModel(modelPath);
    } else {
      await modelSettingsStore.scanModels();
      const retriedPath = resolveInferenceModelPath(model.id, model.path);
      if (retriedPath) await modelSettingsStore.loadModel(retriedPath);
    }
  };

  const selectInferenceModel = async (model: { id: string; path?: string }) => {
    const tier = getInferenceModelTier(model.id);
    if (!tier) return;
    const refreshedHardware = nativeHardwareInfo ? null : await refreshNativeHardwareInfoSilently();
    const hardwareInfo = nativeHardwareInfo || refreshedHardware?.systemInfo || null;
    const advisoryGpuDevices = refreshedHardware?.gpuDevices?.length ? refreshedHardware.gpuDevices : gpuDevices;
    const advisory = getInferenceModelMemoryAdvisory(hardwareInfo, advisoryGpuDevices, tier);
    if (advisory.level === 'extreme' && advisory.popupTitle && advisory.popupMessage) {
      const target = modelSettingsStore.repoModels.find((repoModel) => repoModel.id === model.id);
      setModelMemoryWarning({
        action: 'select',
        modelId: model.id,
        modelName: target ? getInferenceModelDisplayName(target) : model.id,
        modelPath: model.path,
        title: advisory.popupTitle,
        message: advisory.popupMessage,
      });
      return;
    }
    await performSelectInferenceModel(model);
  };

  const selectInferenceModelTier = async (tier: 'pro' | 'studio') => {
    if (tier === 'studio' && !canChooseStudioModel) return;
    await saveSettings({ defaultModel: tier });

    const candidate = modelSettingsStore.availableModels.find((m) => {
      const key = `${m.name} ${m.path}`;
      if (tier === 'pro') return isQwen35ProModel(key);
      return isQwen35StudioModel(key);
    });

    if (candidate?.path) {
      await modelSettingsStore.loadModel(candidate.path, { source: 'settings_default_model_change' });
      return;
    }

    // Model may have been downloaded moments ago; refresh and retry once.
    await modelSettingsStore.scanModels();
    const retry = modelSettingsStore.availableModels.find((m) => {
      const key = `${m.name} ${m.path}`;
      if (tier === 'pro') return isQwen35ProModel(key);
      return isQwen35StudioModel(key);
    });
    if (retry?.path) {
      await modelSettingsStore.loadModel(retry.path, { source: 'settings_default_model_change_retry' });
    }
  };

  const reloadCurrentModel = async () => {
    setReloadModelNotice(null);
    setIsReloadingModel(true);
    try {
      await modelSettingsStore.reloadCurrentModel({ source: 'settings_reload_button' });
      if (modelSettingsStore.status === 'ready') {
        setReloadModelNotice('Model runtime reloaded successfully.');
      } else {
        setReloadModelNotice('Reload requested. If generation still fails, open Troubleshooting and restart the engine.');
      }
    } catch (error: any) {
      const message = error?.message || String(error);
      setReloadModelNotice(`Reload failed: ${message}`);
    } finally {
      setIsReloadingModel(false);
    }
  };

  const confirmDeleteRepoModel = async () => {
    if (!showRepoDeleteConfirm) return;
    try {
      await modelSettingsStore.deleteRepoModel(showRepoDeleteConfirm.id);
      await modelSettingsStore.fetchRepoModels();
      await modelSettingsStore.scanModels();
      // Removing picture reading never changes which drafting model is loaded or the default.
      if (showRepoDeleteConfirm.id === 'picture-reader') return;

      const downloadedInference = modelSettingsStore.repoModels.filter((m) =>
        m.type === 'llm' && m.is_downloaded
      );
      const removedTier = getInferenceModelTier(showRepoDeleteConfirm.id);
      const currentDefault = effectiveDefaultModel;

      // Keep default model aligned with what remains available.
      if (downloadedInference.length === 0) {
        if (modelSettingsStore.currentModel?.path) {
          modelSettingsStore.currentModel = null;
        }
      } else if (removedTier && currentDefault === removedTier) {
        const hasPro = downloadedInference.some((m) => getInferenceModelTier(m.id) === 'pro');
        const hasStudio = downloadedInference.some((m) => getInferenceModelTier(m.id) === 'studio');
        if (hasPro && !hasStudio) {
          await saveSettings({ defaultModel: 'pro' });
        } else if (hasStudio && !hasPro) {
          await saveSettings({ defaultModel: 'studio' });
        }
      }
    } catch (error) {
      logger.error('Settings', 'Failed to delete repo model', { error });
    } finally {
      setShowRepoDeleteConfirm(null);
    }
  };

  const saveSettings = async (newSettings: Partial<Settings>) => {
    try {
      const isStabilityModeChange = newSettings.stabilityMode !== undefined;
      const forceHardwareRefresh =
        newSettings.processingEngine !== undefined ||
        newSettings.selectedGpuDevice !== undefined;
      const updatesRuntimeDecision =
        isStabilityModeChange ||
        newSettings.processingEngine !== undefined ||
        newSettings.selectedGpuDevice !== undefined;
      const updatesRuntimeLoad =
        updatesRuntimeDecision ||
        newSettings.modelLoadingDepth !== undefined;

      await settingsStore.updateLegacySettings(newSettings as any);

      // If hardware auto-tuning settings changed, return to automatic layer policy.
      if (newSettings.modelLoadingDepth !== undefined) {
        modelSettingsStore.clearGpuLayersOverride({ reloadModel: false });
      }

      if (updatesRuntimeDecision) {
        const stabilityModeAfterSave = newSettings.stabilityMode ?? settingsStore.getStabilityMode();
        if (activeGeneration) {
          modelSettingsStore.setPendingStabilityModeSetting(stabilityModeAfterSave);
          await modelSettingsStore.getProjectedStabilityDecision({
            forceHardwareRefresh,
          });
        } else if (stabilityModeAfterSave === 'auto') {
          modelSettingsStore.setPendingStabilityModeSetting(null);
          await modelSettingsStore.refreshStableAutoRecommendation({
            forceHardwareRefresh,
          });
          await modelSettingsStore.getEffectiveStabilityDecision({
            forceHardwareRefresh,
          });
        } else {
          modelSettingsStore.setPendingStabilityModeSetting(null);
          await modelSettingsStore.getEffectiveStabilityDecision({
            forceHardwareRefresh,
          });
        }
      } else if (newSettings.allowLargeContextOnLightMac !== undefined) {
        await modelSettingsStore.getEffectiveStabilityDecision({
          forceHardwareRefresh: false,
        });
      }

      const stabilityModeAfterSave = newSettings.stabilityMode ?? settingsStore.getStabilityMode();
      const runtimeDecisionOverride =
        updatesRuntimeDecision && stabilityModeAfterSave === 'auto'
          ? (modelSettingsStore.stableAutoRecommendation || modelSettingsStore.projectedStabilityDecision || null)
          : null;

      if (updatesRuntimeLoad && modelSettingsStore.currentModel?.path) {
        await modelSettingsStore.reloadCurrentModel({
          source: 'settings_runtime_change',
          forceReload: true,
          stabilityDecisionOverride: runtimeDecisionOverride || undefined,
        });

        if (activeGeneration) {
          const nextModeLabel = stabilityModeAfterSave === 'auto'
            ? (runtimeDecisionOverride ? formatStabilityModeLabel(runtimeDecisionOverride.effectiveMode) : 'updated runtime')
            : formatStabilityModeLabel(stabilityModeAfterSave);
          setReloadModelNotice(`Current generation stays in ${runtimeStabilityModeLabel}. Loading ${nextModeLabel} after this generation finishes.`);
        } else if (modelSettingsStore.status === 'ready') {
          setReloadModelNotice('Model runtime reloaded successfully.');
        } else {
          setReloadModelNotice('Reload requested. If generation still fails, open Troubleshooting and restart the engine.');
        }
      }

      // Log setting changes
      Object.entries(newSettings).forEach(([key, value]) => {
        logger.info('Settings', `Setting changed: ${key}`, {
          key,
          oldValue: settings[key as keyof typeof settings],
          newValue: value
        });
        // Log breadcrumb for debugging
        if (typeof logger.breadcrumb === 'function') {
          logger.breadcrumb(`Changed setting: ${key}`);
        }
      });
    } catch (error) {
      logger.error('Settings', 'Failed to save settings', { error });
    }
  };

  const savePrivacySettings = async (newSettings: Partial<typeof privacySettings>) => {
    try {
      await settingsStore.updateLegacyPrivacySettings(newSettings as any);

      // Sync specialized stores
      if (newSettings.auditLogging !== undefined) {
        privacyStore.setAuditLogging(newSettings.auditLogging);
        if (newSettings.auditLogging) {
          try {
            // Auto-unlock with OS-protected secret so recording is silent and automatic.
            await autoUnlockComplianceLog();
            setHipaaUnlocked(true);
          } catch (e) {
            console.error('[SettingsModal] Failed to auto-unlock compliance log:', e);
            setHipaaUnlocked(false);
          }
        } else {
          setHipaaUnlocked(false);
          setRecentEntries([]);
        }
      }
    } catch (error) {
      logger.error('Settings', 'Failed to save privacy settings', { error });
    }
  };

  const requestToggleAuditLogging = (nextEnabled: boolean) => {
    if (nextEnabled) {
      void savePrivacySettings({ auditLogging: true } as any);
      return;
    }
    setShowDisableAuditConfirm(true);
  };

  const syncUsageMetrics = (value: 'off' | 'session' | 'persisted') => {
    const mapped = value === 'off' ? 'OFF' : value === 'session' ? 'SESSION' : 'PERSISTED';
    privacyStore.setLocalMetrics(mapped);
  };

  const syncThroughputToggle = (value: boolean) => {
    privacyStore.setIncludeThroughputByTemplate(value);
  };

  // Helper functions for dropdown items

  const getStyleCardItems = (): DropdownItem[] => {
    const items: DropdownItem[] = [];

    styleCardsStore.styleCards.forEach(card => {
      items.push({
        id: card.id,
        label: card.name,
        value: card.id,
        description: card.description
      });
    });

    return items;
  };

  const getExportTypeItems = (): DropdownItem[] => [
    { id: 'pdf', label: 'Encrypted PDF', value: 'pdf', description: 'Password-protected PDF export' }
  ];

  const handleShortcutEdit = (shortcutKey: string) => {
    setEditingShortcut(shortcutKey);
    setShortcutValue(settings.shortcuts[shortcutKey as keyof typeof settings.shortcuts] || '');
  };

  const handleShortcutSave = (shortcutKey: string) => {
    if (shortcutValue.trim()) {
      saveSettings({
        shortcuts: {
          ...settings.shortcuts,
          [shortcutKey]: shortcutValue.trim()
        }
      });
    }
    setEditingShortcut(null);
    setShortcutValue('');
  };

  const handleShortcutCancel = () => {
    setEditingShortcut(null);
    setShortcutValue('');
  };

  const toCsvCell = (value: unknown): string => {
    const raw = String(value ?? '');
    // Spreadsheet formula hardening for exported audit CSV files.
    const hardened = /^[=+\-@]/.test(raw) ? `'${raw}` : raw;
    return `"${hardened.replace(/\"/g, '""')}"`;
  };

  const ensureComplianceLogReady = async (): Promise<boolean> => {
    try {
      let unlocked = await isComplianceLogUnlocked();
      if (!unlocked) {
        unlocked = await autoUnlockComplianceLog();
      }
      if (!unlocked) {
        setActiveTab('privacy');
        setAuditInlineAlert({
          title: 'Audit Log Locked',
          message: 'Audit log is locked. Use Troubleshooting > Repair Audit Log, then retry.',
          variant: 'warning'
        });
        return false;
      }
      setHipaaUnlocked(true);
      setAuditInlineAlert(null);
      return true;
    } catch (error: any) {
      const repair = await runAuditLogSelfRepair();
      if (repair.healthy) return true;
      setActiveTab('privacy');
      setAuditInlineAlert({
        title: 'Audit Log Unavailable',
        message: 'Auto-repair could not restore audit log access. Open Troubleshooting to run Repair Audit Log.',
        details: [error?.message || String(error), repair.message],
        variant: 'error'
      });
      return false;
    }
  };

  const exportComplianceLogToFile = async (
    range: '24h' | '7d' | '30d' | 'all',
    format: 'csv' | 'json'
  ): Promise<boolean> => {
    const ready = await ensureComplianceLogReady();
    if (!ready) return false;

    try {
      try {
        await securityStore.authenticate('Verify identity to export audit logs.');
      } catch {
        return false;
      }

      const now = new Date();
      const cutoff = (() => {
        if (range === '24h') return new Date(now.getTime() - 24 * 60 * 60 * 1000);
        if (range === '7d') return new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
        if (range === '30d') return new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);
        return null;
      })();
      const fromIso = cutoff ? cutoff.toISOString() : undefined;
      const entries = await loadComplianceLogForExport(fromIso);

      const content =
        format === 'json'
          ? JSON.stringify(entries, null, 2)
          : [
            ['timestamp', 'event_code', 'user_id', 'session_uuid', 'software_version', 'integrity_hash'].join(','),
            ...entries.map((r) => [
              r.timestamp,
              r.event_code,
              r.user_id,
              r.session_uuid,
              r.software_version,
              r.integrity_hash
            ].map(toCsvCell).join(','))
          ].join('\n');

      const ext = format === 'json' ? 'json' : 'csv';
      const defaultName = `localscribe-audit-log-${range}-${new Date().toISOString().split('T')[0]}.${ext}`;
      const path = await saveDialogWithPrivacyGuard({
        defaultPath: defaultName,
        filters: [{ name: ext.toUpperCase(), extensions: [ext] }]
      });
      if (!path) return false;

      await writeTextFile(path, content);
      setTroubleshootInfo({
        isOpen: true,
        title: 'Audit Export Complete',
        message: 'Audit log export was saved successfully.',
        details: [path],
        variant: 'success'
      });
      return true;
    } catch (error: any) {
      setTroubleshootInfo({
        isOpen: true,
        title: 'Audit Export Failed',
        message: 'Could not export audit logs.',
        details: [error?.message || String(error)],
        variant: 'error'
      });
      return false;
    }
  };

  const handlePurgeSessionData = () => {
    usageStore.setSessionFiles({ transcripts: 0, pdfs: 0 });
    // showToast('Session memory cleared', 'success'); // Toast not available in Settings?
  };

  // Modal visibility state
  const [showDeviceCheckModal, setShowDeviceCheckModal] = useState(false);

  const loadComplianceLogForExport = async (fromIso?: string): Promise<HipaaComplianceLogEntry[]> => {
    const allEntries: HipaaComplianceLogEntry[] = [];
    let offset = 0;

    while (true) {
      const page = await listComplianceLog({
        limit: AUDIT_EXPORT_PAGE_SIZE,
        offset,
        fromIso
      });
      allEntries.push(...page);

      if (page.length < AUDIT_EXPORT_PAGE_SIZE) {
        return allEntries;
      }

      offset += page.length;
    }
  };

  const handleDeviceCheck = () => {
    setShowDeviceCheckModal(true);
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (editingShortcut) {
      e.preventDefault();
      const keys = [];
      if (e.ctrlKey) keys.push('Ctrl');
      if (e.metaKey) keys.push('Cmd');
      if (e.altKey) keys.push('Alt');
      if (e.shiftKey) keys.push('Shift');

      if (e.key !== 'Control' && e.key !== 'Meta' && e.key !== 'Alt' && e.key !== 'Shift') {
        keys.push(e.key.toUpperCase());
      }

      if (keys.length > 0) {
        setShortcutValue(keys.join('+'));
      }
    }
  };

  const checkForUpdates = async () => {
    const gate = evaluateInternetAccess({ actionLabel: 'check for updates' });
    if (!gate.allowed) {
      setInternetBlockedModal({
        title: gate.title || 'Internet access blocked',
        message: gate.message || 'This action is not available right now.'
      });
      return;
    }

    setUpdateCheckStatus('checking');
    setUpdateMessage('Checking for updates...');
    setAvailableUpdate(null);
    clearUpdateStatusResetTimer();
    let foundAvailableUpdate = false;

    try {
      const result = await updateService.checkForUpdates();
      if (result.status === UpdateStatus.UpdateAvailable && result.update) {
        setUpdateCheckStatus('success');
        setUpdateMessage(`Update available: ${result.update.version}`);
        setAvailableUpdate(result.update);
        foundAvailableUpdate = true;
      } else if (updatePlatform === 'Windows' && result.status === UpdateStatus.UpToDate) {
        setUpdateCheckStatus('success');
        setUpdateMessage('No updates available. You\'re running the latest version.');
        setAvailableUpdate(null);
      } else if (updatePlatform !== 'Windows' && result.status === UpdateStatus.UpToDate) {
        setUpdateCheckStatus('success');
        setUpdateMessage('No updates available. You\'re running the latest version.');
        setAvailableUpdate(null);
      } else if (updatePlatform === 'Windows' && result.status === UpdateStatus.NotSupported) {
        const platform = await updateService.getPlatformInfo();
        setUpdateCheckStatus('error');
        setUpdateMessage(updateService.getUpdateInstructions(platform));
        setAvailableUpdate(null);
      } else if (updatePlatform === 'Windows') {
        setUpdateCheckStatus('error');
        setUpdateMessage(result.error || 'Failed to check for updates');
        setAvailableUpdate(null);
      } else {
        setUpdateCheckStatus('error');
        setUpdateMessage(getMacUpdateFallbackMessage());
        setAvailableUpdate(null);
        logger.warn('Settings', 'macOS update check fallback shown', { error: result.error });
      }
    } catch (error) {
      if (updatePlatform === 'Windows') {
        setUpdateCheckStatus('error');
        setUpdateMessage(error instanceof Error ? error.message : 'Failed to check for updates');
        setAvailableUpdate(null);
        logger.error('Settings', 'Update check failed', { error });
      } else {
        setUpdateCheckStatus('error');
        setUpdateMessage(getMacUpdateFallbackMessage());
        setAvailableUpdate(null);
        logger.error('Settings', 'Update check failed', { error });
      }
    }

    if (updatePlatform === 'Windows' && !foundAvailableUpdate) {
      scheduleUpdateStatusReset();
    }
  };

  const openAvailableReleaseNotes = async () => {
    if (!availableUpdate?.release_notes_url) return;
    const result = await updateService.openMacReleaseNotes(availableUpdate.release_notes_url);
    if (!result.success) {
      setUpdateCheckStatus('error');
      setUpdateMessage(result.error || 'Failed to open release notes');
      scheduleUpdateStatusReset();
    }
  };

  const openAvailableDownload = async () => {
    if (!availableUpdate?.download_url) return;
    const result = await updateService.openMacDownload(availableUpdate.download_url);
    if (!result.success) {
      setUpdateCheckStatus('error');
      setUpdateMessage(result.error || 'Failed to open download link');
      scheduleUpdateStatusReset();
      return;
    }
    setUpdateCheckStatus('success');
    setUpdateMessage(`Download opened for version ${availableUpdate.version}.`);
    scheduleUpdateStatusReset();
  };

  const openMicrosoftStoreUpdates = async () => {
    clearUpdateStatusResetTimer();
    setUpdateCheckStatus('checking');
    setUpdateMessage('Opening Microsoft Store...');
    try {
      const result = await updateService.openStoreUpdates();
      if (result.success) {
        setUpdateCheckStatus('success');
        setUpdateMessage('Microsoft Store opened. Check for LocalScribe updates there.');
      } else {
        setUpdateCheckStatus('error');
        setUpdateMessage(result.error || 'Failed to open Microsoft Store');
      }
    } catch (error) {
      setUpdateCheckStatus('error');
      setUpdateMessage(error instanceof Error ? error.message : 'Failed to open Microsoft Store');
    }

    scheduleUpdateStatusReset();
  };

  const performDownloadModel = async (id: string) => {
    if (id === 'whisper-distil-medium' && !canDownloadSessionAudioModel) {
      setInternetBlockedModal({
        title: 'Feature unavailable',
        message: 'Session recording and attachment transcription model downloads are unavailable in the current test plan override.'
      });
      return;
    }
    const result = await modelSettingsStore.downloadRepoModel(id);
    if (!result.allowed) {
      setInternetBlockedModal({
        title: result.title || 'Internet access blocked',
        message: result.message || 'This action is not available right now.'
      });
    }
  };

  const handleDownloadModel = async (id: string) => {
    const tier = getInferenceModelTier(id);
    if (tier) {
      const refreshedHardware = nativeHardwareInfo ? null : await refreshNativeHardwareInfoSilently();
      const hardwareInfo = nativeHardwareInfo || refreshedHardware?.systemInfo || null;
      const advisoryGpuDevices = refreshedHardware?.gpuDevices?.length ? refreshedHardware.gpuDevices : gpuDevices;
      const advisory = getInferenceModelMemoryAdvisory(hardwareInfo, advisoryGpuDevices, tier);
      if (advisory.level === 'extreme' && advisory.popupTitle && advisory.popupMessage) {
        const target = modelSettingsStore.repoModels.find((repoModel) => repoModel.id === id);
        setModelMemoryWarning({
          action: 'download',
          modelId: id,
          modelName: target ? getInferenceModelDisplayName(target) : id,
          title: advisory.popupTitle,
          message: advisory.popupMessage,
        });
        return;
      }
    }
    await performDownloadModel(id);
  };

  const openExternalGuarded = async (url: string, actionLabel: string) => {
    const result = await openExternalLink(url, actionLabel);
    if (!result.success) {
      setInternetBlockedModal({
        title: result.title || 'Internet access blocked',
        message: result.message || 'This action is not available right now.'
      });
    }
  };

  const openBundledAboutDoc = async (filename: 'LICENSE' | 'LICENSES.md' | 'DEPENDENCIES.md', title: string) => {
    try {
      const content = await invoke<string>('read_packaged_document', { name: filename });
      setAboutDocViewer({ title, content });
    } catch (error) {
      setAboutDocViewer({ title, content: `Unable to load ${filename}.` });
    }
  };

  const openManualDownloadPage = async () => {
    await openExternalGuarded('https://www.localscribe.co/download', 'open manual download page');
  };

  const resetAllSettings = () => {
    setShowResetConfirm(true);
  };

  const handleResetConfirm = async () => {
    try {
      await settingsStore.resetAllToDefaults();
      securityStore.resetToDefaults();
      privacyStore.resetToDefaults({ preserveAuditLogging: true });
      modelSettingsStore.resetToDefaults({ reloadModel: false });
      logger.info('Settings', 'All settings reset to defaults');
      setShowResetConfirm(false);
    } catch (error) {
      logger.error('Settings', 'Failed to reset settings', { error });
    }
  };

  const dismissFirstRun = async () => {
    try {
      await settingsStore.updateLegacySettings({ firstRunDismissed: true });
      logger.info('Settings', 'First-run panel dismissed');
    } catch (error) {
      logger.error('Settings', 'Failed to dismiss first-run panel', { error });
    }
  };

  const handleUninstall = () => {
    setShowUninstallWarning(true);
  };

  const handleUninstallComplete = () => {
    setShowUninstallWarning(false);
    onClose();
  };

  const handleUninstallExportFirst = async (): Promise<boolean> => {
    const ready = await ensureComplianceLogReady();
    if (!ready) return false;
    return exportComplianceLogToFile('all', 'json');
  };

  const runGuidedTroubleshooting = async () => {
    setRunningGuidedDiagnosis(true);
    try {
      const { diagnosticService } = await import('../services/diagnosticService');
      const result = await diagnosticService.runGuidedDiagnosis();
      setGuidedDiagnosis(result);
    } catch (error) {
      logger.error('Settings', 'Guided diagnosis failed', { error });
      setGuidedDiagnosis({
        overall: 'error',
        summary: error instanceof Error ? error.message : 'Guided diagnosis failed.',
        recommendations: []
      });
    } finally {
      setRunningGuidedDiagnosis(false);
    }
  };

  const refreshTroubleshootingSnapshot = async () => {
    try {
      await runGuidedTroubleshooting();
    } catch (error) {
      logger.warn('Settings', 'Failed to refresh troubleshooting snapshot', { error });
    }
  };

  const executeTroubleshootingAction = async (actionId: string): Promise<{ healthy: boolean; message: string }> => {
    const { diagnosticService } = await import('../services/diagnosticService');
    switch (actionId) {
      case 'engine_restart': {
        const result = await diagnosticService.restartEngine();
        return { healthy: result.healthy, message: result.message };
      }
      case 'gpu_reduce': {
        const modelLayers = modelSettingsStore.getCurrentModelLayerCount();
        const currentLayers = modelSettingsStore.gpuLayers < 0 ? modelLayers : modelSettingsStore.gpuLayers;
        const newLayers = Math.max(0, Math.floor(currentLayers * 0.5));
        const result = await diagnosticService.reduceGpuLayers(newLayers);
        return { healthy: result.healthy, message: result.message };
      }
      case 'cpu_fallback': {
        const result = await diagnosticService.fallbackToCpu();
        return { healthy: result.healthy, message: result.message };
      }
      case 'model_switch': {
        const repair = await diagnosticService.repairModel();
        if (repair.healthy) {
          return { healthy: true, message: repair.message };
        }

        const managedDownloadedPaths = new Set(
          modelSettingsStore.getLocallyInstalledInferenceModels().map((m) => m.path)
        );

        const switchCandidate = (repair.availableModels || []).find((m) => managedDownloadedPaths.has(m.path));
        if (!switchCandidate) {
          return {
            healthy: false,
            message: 'Model file not found and no managed downloaded replacement was available. Open Model Library to download/repair.',
          };
        }

        const switched = await diagnosticService.switchModel(switchCandidate.path);
        if (!switched.healthy) {
          return { healthy: false, message: switched.message };
        }

        const postCheck = await diagnosticService.validateModelFile(switchCandidate.path);
        if (!postCheck.healthy) {
          return { healthy: false, message: postCheck.message };
        }

        return {
          healthy: true,
          message: `Switched to ${switchCandidate.name} and repaired model configuration.`,
        };
      }
      case 'export_folder_change': {
        const currentPath = settings.exportPath || '';
        const result = await diagnosticService.exportDoctor(currentPath);
        if (result.healthy && result.suggestedPath) {
          const applyResult = await diagnosticService.setExportFolder(result.suggestedPath, currentPath || undefined);
          if (!applyResult.healthy) {
            return { healthy: false, message: applyResult.message };
          }
          await saveSettings({ exportPath: result.suggestedPath });
          return { healthy: true, message: `Export folder changed to ${result.suggestedPath}` };
        }
        return { healthy: result.healthy, message: result.message };
      }
      case 'mic_switch': {
        const deviceScan = await diagnosticService.listAudioDevices();
        if (deviceScan.healthy && Array.isArray(deviceScan.devices) && deviceScan.devices.length > 0) {
          const selectedMicId = localStorage.getItem('localscribe_selected_mic') || '';
          const selectedExists = selectedMicId
            ? deviceScan.devices.some((d) => d.deviceId === selectedMicId)
            : true;

          if (!selectedExists) {
            const fallback =
              deviceScan.devices.find((d) => d.isDefault && d.deviceId) ||
              deviceScan.devices.find((d) => d.deviceId);
            if (fallback?.deviceId) {
              const switched = await diagnosticService.switchMicrophone(fallback.deviceId);
              if (!switched.healthy) {
                return { healthy: false, message: switched.message };
              }

              const verify = await diagnosticService.verifyMicrophoneAccess();
              return {
                healthy: verify.healthy,
                message: verify.healthy
                  ? `Microphone repaired by switching to ${fallback.name}.`
                  : verify.message,
              };
            }
          }
        }

        const result = await diagnosticService.runAudioDiagnostics();
        return { healthy: result.healthy, message: result.message };
      }
      case 'stt_reconnect': {
        const result = await diagnosticService.reconnectSTTModels();
        return { healthy: result.healthy, message: result.message };
      }
      case 'attachments_reconnect': {
        const result = await diagnosticService.reconnectAttachmentsService();
        return { healthy: result.healthy, message: result.message };
      }
      default:
        return { healthy: false, message: 'No mapped action available.' };
    }
  };

  const undoLastTroubleshootingAction = async () => {
    const action = troubleshootingStore.lastAction;
    if (!action?.undoable || action.status !== 'applied') return;
    const { diagnosticService } = await import('../services/diagnosticService');

    let result: { healthy: boolean; message: string } | null = null;
    if (action.id === 'gpu_reduce') result = await diagnosticService.undoGpuLayers();
    else if (action.id === 'cpu_fallback') result = await diagnosticService.undoFallbackToCpu();
    else if (action.id === 'model_switch') result = await diagnosticService.undoModelSwitch();
    else if (action.id === 'export_folder_change') result = await diagnosticService.undoExportFolderChange();
    else if (action.id === 'mic_switch') result = await diagnosticService.undoMicrophoneSwitch();

    if (result) {
      if ((result as any).restoredPath) {
        await saveSettings({ exportPath: (result as any).restoredPath });
      }
      if (!result.healthy) {
        troubleshootingStore.markLastActionFailed(result.message);
      }
      setTroubleshootInfo({
        isOpen: true,
        title: result.healthy ? 'Action Undone' : 'Undo Failed',
        message: result.message,
        variant: result.healthy ? 'success' : 'error'
      });
      await refreshTroubleshootingSnapshot();
    }
  };

  // Troubleshooting action help information
  const actionHelpInfo: Record<string, { title: string; details: string[] }> = {
    engine_restart: {
      title: 'Restart AI Engine',
      details: [
        'Completely stops and restarts the local native inference engine',
        'Clears memory caches and reloads the current model',
        'Safe to run - no settings or data will be lost',
        'Use when: generation gets stuck, responses become garbled, or after system sleep'
      ]
    },
    rescan_models: {
      title: 'Rescan Model Folders',
      details: [
        'Searches the model directories for .gguf (LLM) and .bin (STT) files',
        'Updates the available models list in the UI',
        'Use when: you\'ve manually added or removed model files',
        'Safe to run anytime - just refreshes the file listing'
      ]
    },
    gpu_reduce: {
      title: 'Optimize GPU VRAM',
      details: [
        'Reduces the number of model layers loaded onto your GPU',
        'Trades speed for stability on GPUs with limited VRAM',
        'Current layers will be halved (e.g., 36 → 18)',
        'Use when: experiencing GPU memory errors or crashes during generation',
        'Undoable - can restore previous layer count'
      ]
    },
    cpu_fallback: {
      title: 'Force CPU Mode',
      details: [
        'Disables all GPU acceleration and runs the model on CPU only',
        'Significantly slower but guaranteed to avoid GPU-related crashes',
        'Use when: all GPU troubleshooting steps have failed',
        'Undoable - can restore GPU acceleration'
      ]
    },
    model_switch: {
      title: 'Repair Model Configuration',
      details: [
        'Validates the current model file for corruption',
        'Checks that all required model assets are present',
        'May suggest switching to a different model if issues are found',
        'Use when: model fails to load or produces corrupted output',
        'Undoable - can restore previous model'
      ]
    },
    export_folder_change: {
      title: 'Path & Permission Doctor',
      details: [
        'Checks if your export folder is accessible and writable',
        'Validates folder permissions for saving notes and exports',
        'Can suggest alternative locations if issues are found',
        'Use when: exports fail or notes won\'t save',
        'Undoable - can restore previous export path'
      ]
    },
    mic_switch: {
      title: 'Audio Interface Diagnostics',
      details: [
        'Tests microphone input and audio device configuration',
        'Checks for common audio driver issues',
        'Use when: dictation or voice input isn\'t working',
        'Undoable - can restore previous audio settings'
      ]
    },
    stt_reconnect: {
      title: 'Reconnect Dictation Models',
      details: [
        'Refreshes the dictation service connection and model status',
        'Checks live dictation and session/attachment transcription model availability',
        'Reports model/runtime hints from /stt/probe for path and runtime troubleshooting',
        'Use when: live dictation suddenly stops, session transcription fails, or model paths look broken'
      ]
    },
    attachments_reconnect: {
      title: 'Reconnect Attachments Service',
      details: [
        'Restarts the local attachments sidecar used for document uploads and extraction',
        'Runs a health check after restart to confirm the service is responding',
        'Safe to run - does not change templates, notes, or settings',
        'Use when: uploads fail with service unavailable/failed-to-fetch errors'
      ]
    }
  };

  const showActionHelp = (actionId: string) => {
    const help = actionHelpInfo[actionId];
    if (help) {
      setTroubleshootInfo({
        isOpen: true,
        title: help.title,
        message: 'What this action does:',
        details: help.details,
        variant: 'info'
      });
    }
  };

  const recentGpuCorruptionEvent = troubleshootingStore
    .getEventsForExport()
    .slice()
    .reverse()
    .find((event) => event.code === 'GPU_OUTPUT_CORRUPT');

  const statusCodeLabels: Record<string, string> = {
    DICTATION_BACKEND_OFFLINE: 'Backend offline',
    DICTATION_LIVE_MODEL_MISSING: 'Live model missing',
    DICTATION_SESSION_MODEL_MISSING: 'Session model missing',
    DICTATION_TRANSCRIBE_PARTIAL: 'Transcription partial',
    DICTATION_TRANSCRIBE_FAILED: 'Transcription failed',
    DICTATION_PERMISSION_DENIED: 'Mic permission denied',
    DICTATION_MIC_NOT_FOUND: 'Mic not found',
    DICTATION_ENGINE_FAIL: 'Dictation error',
    ATTACHMENTS_BACKEND_OFFLINE: 'Attachments service offline',
    ATTACHMENTS_UPLOAD_FAILED: 'Attachment upload failed',
    ATTACHMENTS_PROCESSING_FAILED: 'Attachment processing failed',
  };

  const getCompactStatusCodeLabel = (code?: string): string => {
    if (!code) return '';
    if (statusCodeLabels[code]) return statusCodeLabels[code];
    return code
      .toLowerCase()
      .replace(/_/g, ' ')
      .replace(/\b\w/g, (c) => c.toUpperCase());
  };

  const renderTabContent = () => {
    switch (activeTab) {
      case 'general':
        return (
          <div className="tab-content">
            {/* Section 1: Workflow Defaults */}
            <div className="setting-group" style={{ marginBottom: '2.5rem' }}>
              <h4 style={{ fontSize: '1rem', fontWeight: 500, marginBottom: '1.25rem' }}>Workflow Defaults</h4>

              <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
                {/* Note Template Row */}
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <div style={{ flex: 1 }}>
                    <div style={{ fontWeight: 500, fontSize: '0.95rem' }}>Default Note Template</div>
                    <div style={{ fontSize: '0.825rem', color: 'var(--color-text-muted)' }}>Auto-loads when starting a new patient session</div>
                  </div>
                  <div style={{ marginLeft: '2rem' }}>
                    <GroupedSelect
                      value={settings.defaultTemplate}
                      onChange={(value) => saveSettings({ defaultTemplate: value })}
                      placeholder="Choose template"
                      className="template-select"
                    />
                  </div>
                </div>

                {/* Writing Style Row */}
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <div style={{ flex: 1 }}>
                    <div style={{ fontWeight: 500, fontSize: '0.95rem' }}>Default Writing Style</div>
                    <div style={{ fontSize: '0.825rem', color: 'var(--color-text-muted)' }}>Preferred tone and structure for summaries</div>
                  </div>
                  <div style={{ marginLeft: '2rem' }}>
                    <Select
                      items={getStyleCardItems()}
                      value={settings.defaultStyleCard}
                      onChange={(value) => saveSettings({ defaultStyleCard: value })}
                      placeholder="Select style"
                      width={220}
                      className="template-select"
                    />
                  </div>
                </div>

                <div className="helper-text" style={{ marginBottom: '1rem' }}>
                  LocalScribe recommends Qwen 3.5 4B (IQ3_XXS) for notes and reports. Manage models in Settings &gt; Models.
                </div>

                {/* Export Folder Row */}
                <div style={{ marginTop: '0.5rem' }}>
                  <div style={{ fontWeight: 500, fontSize: '0.95rem', marginBottom: '0.75rem' }}>Export Destination</div>
                  <div style={{
                    display: 'flex',
                    gap: '0.75rem',
                    padding: '0.75rem',
                    background: 'var(--color-bg-secondary)',
                    border: '1px solid var(--color-border)',
                    borderRadius: 'var(--radius-lg)',
                    alignItems: 'center'
                  }}>
                    <input
                      type="text"
                      value={settings.exportPath}
                      readOnly
                      placeholder="No folder selected (will prompt on export)"
                      style={{
                        flex: 1,
                        background: 'transparent',
                        border: 'none',
                        padding: '0 0.5rem',
                        fontSize: '0.9rem',
                        color: settings.exportPath ? 'var(--color-text)' : 'var(--color-text-muted)',
                        outline: 'none'
                      }}
                    />
                    <button
                      className="r-button btn-sm"
                      onClick={async () => {
                        try {
                          const selected = await openDialogWithPrivacyGuard({
                            directory: true,
                            multiple: false,
                            defaultPath: settings.exportPath || undefined
                          });
                          if (selected) {
                            saveSettings({ exportPath: selected as string });
                          }
                        } catch (e) {
                          logger.error('Settings', 'Failed to open folder picker', { error: e });
                        }
                      }}
                    >
                      Browse
                    </button>
                  </div>
                </div>
              </div>
            </div>

            {/* Section 2: Application Behavior */}
            <div className="setting-group" style={{ borderTop: '1px solid var(--color-border)', paddingTop: '2rem' }}>
              <h4 style={{ fontSize: '1rem', fontWeight: 500, marginBottom: '1.25rem' }}>Application Behavior</h4>

              <div style={{ display: 'flex', flexDirection: 'column', gap: '1.25rem' }}>
                <label className="setting-item" style={{ display: 'flex', alignItems: 'center', cursor: 'pointer' }}>
                  <input
                    type="checkbox"
                    checked={settings.confirmOnQuit}
                    onChange={(e) => saveSettings({ confirmOnQuit: e.target.checked })}
                    style={{ width: '18px', height: '18px', marginRight: '12px', cursor: 'pointer' }}
                  />
                  <div>
                    <div style={{ fontWeight: 500, fontSize: '0.95rem' }}>Confirm before quitting</div>
                    <div style={{ fontSize: '0.825rem', color: 'var(--color-text-muted)' }}>Prevents accidental loss of unsaved draft text</div>
                  </div>
                </label>

                <label className="setting-item" style={{ display: 'flex', alignItems: 'center', cursor: 'pointer' }}>
                  <input
                    type="checkbox"
                    checked={settings.showTutorialOnStartup}
                    onChange={(e) => saveSettings({ showTutorialOnStartup: e.target.checked })}
                    style={{ width: '18px', height: '18px', marginRight: '12px', cursor: 'pointer' }}
                  />
                  <div>
                    <div style={{ fontWeight: 500, fontSize: '0.95rem' }}>Show onboarding tutorial on startup</div>
                    <div style={{ fontSize: '0.825rem', color: 'var(--color-text-muted)' }}>Display the getting-started walkthrough when the app opens</div>
                  </div>
                </label>

                <label className="setting-item" style={{ display: 'flex', alignItems: 'center', cursor: 'pointer' }}>
                  <input
                    type="checkbox"
                    checked={securityStore.privacyBlurEnabled}
                    onChange={(e) => securityStore.setPrivacyBlurEnabled(e.target.checked)}
                    style={{ width: '18px', height: '18px', marginRight: '12px', cursor: 'pointer' }}
                  />
                  <div>
                    <div style={{ fontWeight: 500, fontSize: '0.95rem' }}>Privacy Blur</div>
                    <div style={{ fontSize: '0.825rem', color: 'var(--color-text-muted)' }}>Blur note text when LocalScribe is not the active window.</div>
                  </div>
                </label>

                {!securityStore.secureLockEnabled && (
                  <div
                    style={{
                      padding: '1rem 1.125rem',
                      borderRadius: 'var(--radius-lg)',
                      border: '1px solid var(--color-border)',
                      background: 'var(--color-bg-secondary)',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: '0.75rem'
                    }}
                  >
                    <div>
                      <div style={{ fontWeight: 600, fontSize: '0.95rem', marginBottom: '0.25rem' }}>Secure Lock unavailable on this device</div>
                      <div style={{ fontSize: '0.825rem', color: 'var(--color-text-muted)', lineHeight: 1.5 }}>
                        LocalScribe is currently relying on your operating system session for privacy. Lock your computer when stepping away, or quit LocalScribe on shared and virtualized devices.
                      </div>
                    </div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem', flexWrap: 'wrap' }}>
                      <button
                        className="r-button"
                        disabled={isEnablingSecureLock}
                        onClick={async () => {
                          setIsEnablingSecureLock(true);
                          setSecureLockStatus('');
                          try {
                            await securityStore.enableSecureLock();
                            setSecureLockStatus('Secure Lock is now enabled for this device.');
                          } catch (error: any) {
                            setSecureLockStatus(error?.message || 'Secure Lock could not be enabled on this device.');
                          } finally {
                            setIsEnablingSecureLock(false);
                          }
                        }}
                      >
                        {isEnablingSecureLock ? 'Checking...' : 'Enable Secure Lock'}
                      </button>
                      <div style={{ fontSize: '0.8rem', color: 'var(--color-text-muted)' }}>
                        After you set up Windows Hello, Touch ID, or your supported OS auth method, try again here.
                      </div>
                    </div>
                    {secureLockStatus && (
                      <div style={{ fontSize: '0.825rem', color: securityStore.secureLockEnabled ? 'var(--color-success)' : 'var(--color-warning)' }}>
                        {secureLockStatus}
                      </div>
                    )}
                  </div>
                )}

                <label className="setting-item" style={{ display: 'flex', alignItems: 'center', cursor: 'pointer' }}>
                  <input
                    type="checkbox"
                    checked={Boolean((privacySettings as any).warnLargeCopy)}
                    onChange={(e) => savePrivacySettings({ warnLargeCopy: e.target.checked } as any)}
                    style={{ width: '18px', height: '18px', marginRight: '12px', cursor: 'pointer' }}
                  />
                  <div>
                    <div style={{ fontWeight: 500, fontSize: '0.95rem' }}>Warn before copying large text</div>
                    <div style={{ fontSize: '0.825rem', color: 'var(--color-text-muted)' }}>
                      Shows a confirmation before copying a large amount of note text to your clipboard.
                    </div>
                  </div>
                </label>

                <label className="setting-item" style={{ display: 'flex', alignItems: 'center', cursor: 'pointer' }}>
                  <input
                    type="checkbox"
                    checked={settings.autoScrollToGeneratedOutput !== false}
                    onChange={(e) => saveSettings({ autoScrollToGeneratedOutput: e.target.checked })}
                    style={{ width: '18px', height: '18px', marginRight: '12px', cursor: 'pointer' }}
                  />
                  <div>
                    <div style={{ fontWeight: 500, fontSize: '0.95rem' }}>Auto-scroll to generated output</div>
                    <div style={{ fontSize: '0.825rem', color: 'var(--color-text-muted)' }}>
                      Automatically scroll to the generated draft when you click Generate Draft.
                    </div>
                  </div>
                </label>

                <label className="setting-item" style={{ display: 'flex', alignItems: 'center', cursor: 'pointer' }}>
                  <input
                    type="checkbox"
                    checked={securityStore.lockOnFocusLoss}
                    onChange={(e) => securityStore.setLockOnFocusLoss(e.target.checked)}
                    disabled={!securityStore.secureLockEnabled}
                    style={{ width: '18px', height: '18px', marginRight: '12px', cursor: 'pointer' }}
                  />
                  <div>
                    <div style={{ fontWeight: 500, fontSize: '0.95rem' }}>Instant Lock on Focus Loss</div>
                    <div style={{ fontSize: '0.825rem', color: 'var(--color-text-muted)' }}>
                      {securityStore.secureLockEnabled
                        ? 'Require authentication to resume whenever you switch windows.'
                        : 'Unavailable until Secure Lock is enabled on this device.'}
                    </div>
                  </div>
                </label>

                <div style={{ marginTop: '0.25rem' }}>
                  <div style={{ fontWeight: 500, fontSize: '0.95rem', marginBottom: '0.5rem' }}>Auto-lock Inactivity Timer</div>
                  <div style={{ fontSize: '0.825rem', color: 'var(--color-text-muted)', marginBottom: '0.5rem' }}>
                    {securityStore.secureLockEnabled
                      ? 'Lock the app after this many minutes of idle time.'
                      : 'Unavailable until Secure Lock is enabled on this device.'}
                  </div>
                  <select
                    value={securityStore.inactivityTimeoutMinutes}
                    onChange={(e) => securityStore.setInactivityTimeout(Number(e.target.value))}
                    disabled={!securityStore.secureLockEnabled}
                    style={{
                      padding: '0.5rem',
                      borderRadius: '6px',
                      border: '1px solid var(--color-border)',
                      background: 'var(--color-bg-secondary)',
                      color: 'var(--color-text)',
                      width: '100%',
                      maxWidth: '300px'
                    }}
                  >
                    <option value={1}>1 Minute</option>
                    <option value={5}>5 Minutes</option>
                    <option value={10}>10 Minutes (Default)</option>
                    <option value={15}>15 Minutes</option>
                    <option value={30}>30 Minutes</option>
                    <option value={60}>1 Hour</option>
                  </select>
                </div>

                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: '1rem', padding: '1.25rem', background: 'var(--color-bg-secondary)', borderRadius: 'var(--radius-lg)', border: '1px solid var(--color-border)' }}>
                  <div>
                    <div style={{ fontWeight: 500, fontSize: '0.95rem' }}>Factory Reset</div>
                    <div style={{ fontSize: '0.825rem', color: 'var(--color-text-muted)' }}>Revert all system preferences to original state</div>
                  </div>
                  <button
                    className="r-button danger btn-sm"
                    onClick={resetAllSettings}
                    style={{ minWidth: '120px' }}
                  >
                    Reset Defaults
                  </button>
                </div>

                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: '1rem', padding: '1.25rem', background: 'var(--color-bg-secondary)', borderRadius: 'var(--radius-lg)', border: '1px solid var(--color-border)' }}>
                  <div>
                    <div style={{ fontWeight: 500, fontSize: '0.95rem' }}>Uninstall</div>
                    <div style={{ fontSize: '0.825rem', color: 'var(--color-text-muted)' }}>Remove LocalScribe and all local data</div>
                  </div>
                  <button
                    className="r-button danger btn-sm"
                    onClick={handleUninstall}
                    style={{ minWidth: '120px' }}
                  >
                    <span style={{ marginRight: 6, display: 'inline-flex' }}><Icon name="trash-2" size={14} /></span> Uninstall
                  </button>
                </div>
              </div>
            </div>
          </div>
        );

      case 'dictation':
        return (
          <div className="tab-content">
            <DictationPane onDownloadModel={handleDownloadModel} />
          </div>
        );

      case 'transfer':
        return <TemplateLibraryTransferPane />;

      case 'privacy':
        return (

          <div className="tab-content">
            {/* Security Lock Section */}
            <div className="privacy-section" style={{ marginBottom: '0.75rem' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '1rem' }}>
                <h4 style={{ fontSize: '1rem', fontWeight: 500, margin: 0 }}>Security Lock</h4>
              </div>

              <div style={{
                padding: '1.25rem',
                background: 'var(--color-bg-muted)',
                borderRadius: 'var(--radius-xl)',
                border: '1px solid var(--color-border)',
                borderLeft: securityStore.secureLockEnabled ? '4px solid var(--color-success)' : '4px solid var(--color-warning)'
              }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.75rem', gap: '0.75rem', flexWrap: 'wrap' }}>
                  <div style={{ fontWeight: 500, fontSize: '0.95rem' }}>
                    {securityStore.secureLockEnabled ? 'Device sign-in is enabled for app lock' : 'Device sign-in is not enabled yet'}
                  </div>
                  <div className={`model-status-pill ${securityStore.secureLockEnabled ? 'model-status-pill--downloaded' : 'model-status-pill--missing'}`}>
                    {securityStore.secureLockEnabled ? 'Enabled' : 'Disabled'}
                  </div>
                </div>

                <div style={{ fontSize: '0.875rem', lineHeight: '1.5', color: 'var(--color-text)', marginBottom: '0.75rem' }}>
                  {securityStore.secureLockEnabled
                    ? 'LocalScribe can lock and require OS authentication. The Lock button and auto-lock controls are available.'
                    : 'If you just enabled Touch ID, Windows Hello, or another supported OS sign-in method, click Enable now to turn on app lock features.'}
                </div>

                {!securityStore.secureLockEnabled && (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem', flexWrap: 'wrap' }}>
                      <button
                        className="r-button"
                        disabled={isEnablingSecureLock}
                        onClick={async () => {
                          setIsEnablingSecureLock(true);
                          setSecureLockStatus('');
                          try {
                            await securityStore.enableSecureLock();
                            setSecureLockStatus('Secure Lock is enabled. Restart LocalScribe to require sign-in on launch, or lock now from the top bar.');
                          } catch (error: any) {
                            setSecureLockStatus(error?.message || 'Secure Lock could not be enabled on this device.');
                          } finally {
                            setIsEnablingSecureLock(false);
                          }
                        }}
                      >
                        {isEnablingSecureLock ? 'Checking...' : 'Enable Device Sign-In for App Lock'}
                      </button>
                    </div>
                    {secureLockStatus && (
                      <div style={{ fontSize: '0.825rem', color: securityStore.secureLockEnabled ? 'var(--color-success)' : 'var(--color-warning)' }}>
                        {secureLockStatus}
                      </div>
                    )}
                  </div>
                )}
              </div>
            </div>

            <div className="privacy-section-divider" style={{ margin: '0.75rem 0', borderTop: '1px solid var(--color-border)' }} />

            {/* Automatic Network Safety Section */}
            <div className="privacy-section" style={{ marginBottom: '0.75rem' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '1rem' }}>
                <h4 style={{ fontSize: '1rem', fontWeight: 500, margin: 0 }}>Network Safety</h4>
              </div>

              <div className="network-safety-card" style={{
                padding: '1.25rem',
                background: 'var(--color-bg-muted)',
                borderRadius: 'var(--radius-xl)',
                border: '1px solid var(--color-border)',
                borderLeft: '4px solid var(--color-accent)'
              }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.75rem' }}>
                  <div style={{ fontWeight: 500, fontSize: '0.95rem' }}>App internet access</div>
                  <div className={`model-status-pill ${internetAccessState.internetBlocked ? 'model-status-pill--missing' : 'model-status-pill--downloaded'}`}>
                    {internetAccessState.internetBlocked ? 'Blocked' : 'Allowed'}
                  </div>
                </div>

                <p className="safety-desc" style={{ fontSize: '0.875rem', lineHeight: '1.5', color: 'var(--color-text)', margin: '0 0 0.75rem 0' }}>
                  This status is about LocalScribe only, not your computer's internet connection.
                </p>
                <div style={{ fontSize: '0.875rem', color: 'var(--color-text)', marginBottom: '0.25rem' }}>
                  {internetAccessState.hasActiveDictation
                    ? 'Blocked because the dictation window is open, or live/session dictation is active.'
                    : (internetAccessState.hasActiveGeneration
                      ? 'Blocked because draft generation is currently active.'
                      : (internetAccessState.hasSensitiveNoteContent
                        ? 'Blocked because an open note has draft content, clinical input, or attachments.'
                        : 'Allowed. Internet is automatically blocked when clinical content, attachments, dictation, or generation become active.'))}
                </div>
              </div>
            </div>

            <div className="privacy-section-divider" style={{ margin: '0.75rem 0', borderTop: '1px solid var(--color-border)' }} />

            {/* HIPAA Compliance Log */}
            <div className="privacy-section" style={{ marginBottom: '0.75rem' }}>
              <h4 style={{ fontSize: '1rem', fontWeight: 500, marginBottom: '0.75rem' }}>HIPAA Compliance Log</h4>

              <div className="setting-group" style={{ marginBottom: '1rem' }}>
                <label className="setting-item" style={{ display: 'flex', gap: '0.875rem', alignItems: 'center', cursor: 'pointer' }}>
                  <div className="toggle-control-wrapper">
                    <input
                      type="checkbox"
                      className="toggle-checkbox"
                      checked={(privacySettings as any).auditLogging}
                      onChange={(e) => requestToggleAuditLogging(e.target.checked)}
                      style={{ width: '18px', height: '18px', cursor: 'pointer' }}
                    />
                  </div>
                  <div className="setting-info">
                    <div style={{ fontWeight: 500, fontSize: '0.95rem' }}>Enable HIPAA Compliance Log</div>
                    <p className="setting-desc" style={{ fontSize: '0.85rem', color: 'var(--color-text-muted)', margin: '2px 0 0 0' }}>Writes a local-only, encrypted, tamper-evident audit trail (no PHI).</p>
                  </div>
                </label>
              </div>

              {(privacySettings as any).auditLogging && (
                <div className="audit-log-panel" style={{
                  marginTop: '1.25rem',
                  padding: '1.25rem',
                  background: 'var(--color-bg-secondary)',
                  borderRadius: 'var(--radius-lg)',
                  border: '1px solid var(--color-border)',
                  boxShadow: '0 2px 8px rgba(0,0,0,0.04)'
                }}>
                  {auditInlineAlert && (
                    <div
                      style={{
                        marginBottom: '0.9rem',
                        padding: '0.75rem',
                        borderRadius: 'var(--radius-md)',
                        border: `1px solid ${auditInlineAlert.variant === 'error' ? 'var(--color-error)' : 'var(--color-warning)'}`,
                        background: auditInlineAlert.variant === 'error' ? 'rgba(239,68,68,0.08)' : 'rgba(245,158,11,0.08)',
                        display: 'flex',
                        flexDirection: 'column',
                        gap: '0.5rem'
                      }}
                    >
                      <div style={{ fontWeight: 600, fontSize: '0.86rem' }}>{auditInlineAlert.title}</div>
                      <div style={{ fontSize: '0.82rem', lineHeight: '1.45' }}>{auditInlineAlert.message}</div>
                      {auditInlineAlert.details && auditInlineAlert.details.length > 0 && (
                        <div style={{ fontSize: '0.76rem', color: 'var(--color-text-muted)' }}>
                          {auditInlineAlert.details[0]}
                        </div>
                      )}
                      <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
                        <button className="r-button btn-sm" onClick={() => setActiveTab('troubleshoot')}>
                          Open Troubleshooting
                        </button>
                        <button
                          className="r-button btn-sm"
                          onClick={async () => {
                            const result = await runAuditLogSelfRepair();
                            if (result.healthy) {
                              showToast('Audit log repair completed.', 'success');
                              return;
                            }
                            setAuditInlineAlert({
                              title: 'Audit Log Unavailable',
                              message: 'Repair attempt failed. Use Troubleshooting for guided fix steps.',
                              details: [result.message],
                              variant: 'error'
                            });
                          }}
                        >
                          Retry Auto-Repair
                        </button>
                      </div>
                    </div>
                  )}

                  <div className="audit-preview" style={{ marginBottom: '1.25rem' }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.75rem' }}>
                      <h4 style={{ margin: 0, fontSize: '0.85rem', fontWeight: 600, color: 'var(--color-text-muted)', textTransform: 'uppercase', letterSpacing: '0.04em' }}>Recent Activity</h4>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem' }}>
                        <div style={{ fontSize: '0.75rem', color: 'var(--color-text-muted)' }}>Status: {hipaaUnlocked ? 'Unlocked' : 'Locked'}</div>
                        {hipaaUnlocked && (
                          <button className="btn-link" style={{ fontSize: '0.75rem' }} onClick={async () => {
                            const next = !showFullLog;
                            setShowFullLog(next);
                            if (next) {
                              try {
                                const entries = await listComplianceLog({ limit: 200, offset: 0 });
                                setFullLog(entries);
                                setAuditInlineAlert(null);
                              } catch (error: any) {
                                setShowFullLog(false);
                                setAuditInlineAlert({
                                  title: 'Unable to Load Audit Log',
                                  message: 'Failed to load full audit entries. Open Troubleshooting > Repair Audit Log.',
                                  details: [error?.message || String(error)],
                                  variant: 'error'
                                });
                              }
                            }
                          }}>
                            {showFullLog ? 'Hide full log' : 'View full log'}
                          </button>
                        )}
                      </div>
                    </div>

                    {!hipaaUnlocked ? (
                      <div style={{ display: 'flex', gap: '0.5rem', alignItems: 'center', flexWrap: 'wrap' }}>
                        <div style={{ fontSize: '0.85rem', color: 'var(--color-text-muted)' }}>
                          Audit log is locked. Unlock to preview and export.
                        </div>
                        <button
                          className="r-button btn-sm"
                          onClick={async () => {
                            await ensureComplianceLogReady();
                          }}
                        >
                          Unlock log
                        </button>
                      </div>
                    ) : recentEntries.length === 0 ? (
                      <div style={{ padding: '1rem', background: 'var(--color-bg-muted)', borderRadius: 'var(--radius-md)', textAlign: 'center', fontSize: '0.85rem', color: 'var(--color-text-muted)' }}>
                        No recent activity recorded.
                      </div>
                    ) : (
                      <ul className="audit-list" style={{ listStyle: 'none', padding: 0, margin: 0, display: 'flex', flexDirection: 'column', gap: '6px' }}>
                        {recentEntries.map((log, i) => (
                          <li key={i} className="audit-item" style={{
                            display: 'flex',
                            gap: '12px',
                            fontSize: '0.85rem',
                            padding: '8px 10px',
                            background: 'var(--color-bg-muted)',
                            borderRadius: 'var(--radius-sm)',
                            border: '1px solid var(--color-border)'
                          }}>
                            <span className="audit-time" style={{ fontFamily: 'var(--font-mono)', color: 'var(--color-accent)', fontWeight: 500, whiteSpace: 'nowrap' }}>
                              {new Date(log.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                            </span>
                            <span className="audit-msg" style={{ flex: 1, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                              {eventLabel(log.event_code)}
                            </span>
                          </li>
                        ))}
                      </ul>
                    )}

                    {showFullLog && (
                      <div style={{ maxHeight: 220, overflow: 'auto', border: '1px solid var(--color-border)', borderRadius: 'var(--radius-md)', padding: '0.75rem', background: 'var(--color-bg-muted)', marginTop: '0.75rem' }}>
                        {fullLog.length === 0 ? (
                          <div style={{ fontSize: '0.85rem', color: 'var(--color-text-muted)' }}>No entries.</div>
                        ) : (
                          <ul style={{ listStyle: 'none', padding: 0, margin: 0, display: 'flex', flexDirection: 'column', gap: 6 }}>
                            {fullLog.map((e, idx) => (
                              <li key={idx} style={{ display: 'flex', gap: 10, fontSize: '0.85rem' }}>
                                <span style={{ fontFamily: 'var(--font-mono)', color: 'var(--color-text-muted)', whiteSpace: 'nowrap' }}>{new Date(e.timestamp).toLocaleString()}</span>
                                <span style={{ flex: 1 }}>{eventLabel(e.event_code)}</span>
                              </li>
                            ))}
                          </ul>
                        )}
                      </div>
                    )}
                  </div>

                  <div className="audit-controls" style={{ display: 'flex', flexDirection: 'column', gap: '1rem', borderTop: '1px solid var(--color-border)', paddingTop: '1.25rem' }}>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '0.4rem' }}>
                      <div style={{ fontSize: '0.8rem', color: 'var(--color-text-muted)' }}>
                        Retention: 6 years (2190 days) — per HIPAA §164.530(j) requirements
                      </div>
                      <div style={{ fontSize: '0.8rem', color: 'var(--color-text-muted)', display: 'flex', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap' }}>
                        <span>Archive copy:</span>
                        <span style={{ fontFamily: 'var(--font-mono)', fontSize: '0.75rem', color: 'var(--color-text)' }}>
                          {hipaaArchiveLocation || 'Not set'}
                        </span>
                        <button className="r-button btn-sm" style={{ padding: '1px 8px', fontSize: '0.75rem' }} onClick={async () => {
                          try {
                            const chosen = await openDialogWithPrivacyGuard({ directory: true, multiple: false });
                            if (!chosen) return;
                            const p = Array.isArray(chosen) ? chosen[0] : chosen;
                            await setArchiveLocation(p);
                            setHipaaArchiveLocation(p);
                          } catch (error: any) {
                            setTroubleshootInfo({
                              isOpen: true,
                              title: 'Archive Location Update Failed',
                              message: 'Could not set compliance log archive location.',
                              details: [error?.message || String(error)],
                              variant: 'error'
                            });
                          }
                        }}>Change…</button>
                      </div>
                    </div>

                    {shouldShowQuarantineVaultManager && (
                      <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem', padding: '0.75rem', border: '1px solid var(--color-border)', borderRadius: 'var(--radius-md)', background: 'var(--color-bg-muted)' }}>
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap' }}>
                          <div style={{ display: 'flex', flexDirection: 'column', gap: '0.2rem' }}>
                            <div style={{ fontSize: '0.85rem', fontWeight: 600 }}>Recovered Vaults</div>
                            <div style={{ fontSize: '0.78rem', color: 'var(--color-text-muted)' }}>
                              Only vaults that still need action stay here. Archive moves selected vaults into Archived Vaults. Merge combines readable selected vaults into the active audit log used going forward.
                            </div>
                            {hipaaUnlocked && (
                              <div style={{ fontSize: '0.76rem', color: 'var(--color-text-muted)' }}>
                                {Object.keys(quarantineBackupInspections).length > 0
                                  ? `Readable now: ${readableQuarantineBackupCount} vault${readableQuarantineBackupCount === 1 ? '' : 's'}${unreadableQuarantineBackupCount > 0 ? ` · unreadable on this device: ${unreadableQuarantineBackupCount}` : ''}`
                                  : 'Select recovered vaults to merge into the active audit log or move into Archived Vaults.'}
                              </div>
                            )}
                          </div>
                          <div style={{ display: 'flex', alignItems: 'center', gap: '0.4rem', flexWrap: 'wrap' }}>
                            <button
                              className="r-button btn-sm"
                              disabled={loadingQuarantineBackups || archivingQuarantineBackups || mergingQuarantineBackups || selectedQuarantineBackupNames.length === 0}
                              onClick={() => { void archiveSelectedQuarantineBackups(); }}
                            >
                              {archivingQuarantineBackups ? 'Archiving...' : 'Archive Selected'}
                            </button>
                            <button
                              className="r-button btn-sm"
                              disabled={!hipaaUnlocked || mergingQuarantineBackups || selectedQuarantineBackupNames.length === 0}
                              onClick={() => { void mergeSelectedQuarantineBackups(); }}
                            >
                              {mergingQuarantineBackups ? 'Merging...' : 'Merge Into Active Vault'}
                            </button>
                          </div>
                        </div>
                        <div style={{ fontSize: '0.78rem', color: 'var(--color-text-muted)' }}>
                          Unreadable recovered vaults can be archived after the user decides not to merge them. Readable recovered vaults can be merged into the live audit log used going forward.
                          <button
                            type="button"
                            className="btn-link"
                            style={{ marginLeft: '0.5rem', fontSize: '0.78rem' }}
                            onClick={async () => {
                              try {
                                const path = await openComplianceQuarantineFolder();
                                showToast(`Opened recovery folder: ${path}`, 'info');
                              } catch (error: any) {
                                setTroubleshootInfo({
                                  isOpen: true,
                                  title: 'Open Folder Failed',
                                  message: 'Could not open the recovery backup folder.',
                                  details: [error?.message || String(error)],
                                  variant: 'error'
                                });
                              }
                            }}
                          >
                            Open recovery folder
                          </button>
                        </div>
                        {recoveredQuarantineBackups.length === 0 ? (
                          <div style={{ fontSize: '0.78rem', color: 'var(--color-text-muted)' }}>
                            No recovered vaults currently need action.
                          </div>
                        ) : (
                          <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: '0.35rem', maxHeight: 180, overflowY: 'auto' }}>
                            {recoveredQuarantineBackups.map((backup, idx) => (
                              <li key={`${backup.filename}-${idx}`} style={{ display: 'flex', justifyContent: 'space-between', gap: '0.75rem', fontSize: '0.8rem', alignItems: 'flex-start' }}>
                                <label style={{ display: 'flex', alignItems: 'flex-start', gap: '0.5rem', overflow: 'hidden', flex: 1, cursor: 'pointer' }}>
                                  <input
                                    type="checkbox"
                                    checked={selectedQuarantineBackupNames.includes(backup.filename)}
                                    onChange={(e) => toggleQuarantineBackupSelection(backup.filename, e.target.checked)}
                                  />
                                  <span style={{ display: 'flex', flexDirection: 'column', gap: '0.2rem', minWidth: 0 }}>
                                    <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{backup.filename}</span>
                                    {quarantineBackupInspections[backup.filename] && (
                                      <span style={{ fontSize: '0.74rem', color: quarantineBackupInspections[backup.filename].readable ? 'var(--color-success)' : 'var(--color-warning)' }}>
                                        {quarantineBackupInspections[backup.filename].readable
                                          ? `${quarantineBackupInspections[backup.filename].entry_count ?? 0} entries · ${quarantineBackupInspections[backup.filename].first_timestamp ? new Date(quarantineBackupInspections[backup.filename].first_timestamp as string).toLocaleDateString() : 'unknown start'} to ${quarantineBackupInspections[backup.filename].last_timestamp ? new Date(quarantineBackupInspections[backup.filename].last_timestamp as string).toLocaleDateString() : 'unknown end'}`
                                          : quarantineBackupInspections[backup.filename].status_message}
                                      </span>
                                    )}
                                  </span>
                                </label>
                                <span style={{ color: 'var(--color-text-muted)', whiteSpace: 'nowrap' }}>
                                  {formatBytes(backup.size_bytes)} · {backup.modified_unix_ms ? new Date(backup.modified_unix_ms).toLocaleString() : 'Unknown time'}
                                </span>
                              </li>
                            ))}
                          </ul>
                        )}
                        {archivedQuarantineBackups.length > 0 && (
                          <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem', borderTop: '1px solid var(--color-border)', paddingTop: '0.75rem' }}>
                            <button
                              type="button"
                              className="btn-link"
                              style={{ alignSelf: 'flex-start', fontSize: '0.8rem' }}
                              onClick={() => setShowArchivedQuarantineBackups((prev) => !prev)}
                            >
                              {showArchivedQuarantineBackups ? 'Hide Archived Vaults' : `Show Archived Vaults (${archivedQuarantineBackups.length})`}
                            </button>
                            {showArchivedQuarantineBackups && (
                              <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: '0.5rem', maxHeight: 180, overflowY: 'auto' }}>
                                {archivedQuarantineBackups.map((backup, idx) => (
                                  <li key={`${backup.filename}-archived-${idx}`} style={{ display: 'flex', justifyContent: 'space-between', gap: '0.75rem', fontSize: '0.8rem', alignItems: 'flex-start', padding: '0.5rem 0', borderTop: idx === 0 ? 'none' : '1px solid var(--color-border-subtle)' }}>
                                    <div style={{ display: 'flex', flexDirection: 'column', gap: '0.2rem', minWidth: 0, flex: 1 }}>
                                      <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{backup.filename}</span>
                                      <span style={{ fontSize: '0.74rem', color: 'var(--color-text-muted)' }}>
                                        {formatBytes(backup.size_bytes)} · {backup.modified_unix_ms ? new Date(backup.modified_unix_ms).toLocaleString() : 'Unknown time'}
                                      </span>
                                    </div>
                                    <div style={{ display: 'flex', gap: '0.35rem', flexWrap: 'wrap', justifyContent: 'flex-end' }}>
                                      <button className="r-button btn-sm" onClick={() => { void revealArchivedQuarantineBackup(backup.filename); }}>
                                        View in Finder/Explorer
                                      </button>
                                      <button className="r-button btn-sm" onClick={() => { void restoreArchivedQuarantineBackup(backup.filename); }}>
                                        Restore
                                      </button>
                                      <button className="r-button btn-sm" onClick={() => setPendingDeleteQuarantineBackup(backup.filename)}>
                                        Delete
                                      </button>
                                    </div>
                                  </li>
                                ))}
                              </ul>
                            )}
                          </div>
                        )}
                      </div>
                    )}

                    <div style={{ display: 'flex', gap: '0.5rem', alignItems: 'center', flexWrap: 'wrap' }}>
                      <button className="btn btn-primary btn-sm" onClick={() => {
                        if (!hipaaUnlocked) {
                          setAuditInlineAlert({
                            title: 'Audit Log Locked',
                            message: 'Unlock or repair the audit log before exporting.',
                            variant: 'warning'
                          });
                          return;
                        }
                        setHipaaExportConfirm({ isOpen: true, onConfirm: async () => { await exportComplianceLogToFile(exportRange, exportFormat); } });
                      }}>
                        <span style={{ marginRight: 6, display: 'inline-flex' }}><Icon name="download" size={14} /></span> Export Log
                      </button>
                      <select
                        value={exportRange}
                        onChange={(e) => setExportRange(e.target.value as any)}
                        style={{ padding: '0.35rem 0.5rem', borderRadius: '6px', border: '1px solid var(--color-border)', background: 'var(--color-bg-secondary)', color: 'var(--color-text)', fontSize: '0.85rem' }}
                      >
                        <option value="24h">Last 24 hours</option>
                        <option value="7d">Last 7 days</option>
                        <option value="30d">Last 30 days</option>
                        <option value="all">All time</option>
                      </select>
                      <select
                        value={exportFormat}
                        onChange={(e) => setExportFormat(e.target.value as any)}
                        style={{ padding: '0.35rem 0.5rem', borderRadius: '6px', border: '1px solid var(--color-border)', background: 'var(--color-bg-secondary)', color: 'var(--color-text)', fontSize: '0.85rem' }}
                      >
                        <option value="csv">CSV</option>
                        <option value="json">JSON</option>
                      </select>
                    </div>

                    <div style={{ borderTop: '1px solid var(--color-border)', paddingTop: '1rem', marginTop: '0.25rem' }}>
                      <button className="r-button btn-sm" style={{ borderColor: 'var(--color-error)', color: 'var(--color-error)' }} onClick={() => {
                        if (!hipaaUnlocked) {
                          setAuditInlineAlert({
                            title: 'Audit Log Locked',
                            message: 'Unlock or repair the audit log before clearing entries.',
                            variant: 'warning'
                          });
                          return;
                        }
                        setHipaaClearConfirm(true);
                      }}>Clear Audit Log</button>
                    </div>

                  </div>
                </div>
              )}

              <div className="posture-toggle-container" style={{ marginTop: '1rem' }}>
                <button
                  className="btn-link"
                  onClick={() => setShowPosture(!showPosture)}
                >
                  What logging includes/doesn't include
                </button>

                {showPosture && (
                  <div className="posture-details">
                    <div className="posture-col">
                      <h4>What we log (PHI-free)</h4>
                      <ul>
                        <li>App activity: start/exit, lock/unlock (planned).</li>
                        <li>Draft session markers: paste/dictation start, AI draft complete.</li>
                        <li>Export/clipboard: export started/completed, clipboard copy.</li>
                        <li>Safeguards: secure memory wipe (note close / app close).</li>
                      </ul>
                    </div>
                    <div className="posture-col">
                      <h4>What we never log</h4>
                      <ul>
                        <li>Clinical notes, raw text input, or clipboard contents.</li>
                        <li>Patient names, identifiers, filenames, or paths.</li>
                        <li>Audio recordings or transcripts.</li>
                        <li>Model outputs, attachments, or prompt history.</li>
                      </ul>
                    </div>
                  </div>
                )}
              </div>
            </div>

            <div className="privacy-section-divider" style={{ margin: '0.75rem 0', borderTop: '1px solid var(--color-border)' }} />

            {/* Privacy Integrity Report */}
            <div className="privacy-report-card">
              <div className="privacy-report-title">
                <Icon name="shield" size={18} color="var(--color-success)" />
                Privacy Integrity Verification
              </div>
              <p className="privacy-report-desc">
                Run a comprehensive self-audit to verify LocalScribe's airgap, disk hygiene, and encryption controls.
                Generates a technical report (HTML + JSON) for your HIPAA Security Risk Analysis.
              </p>

              <div className="privacy-report-actions">
                <button
                  className="r-button"
                  disabled={generatingReport}
                  onClick={async () => {
                    if (generatingReport) return;
                    resetVerificationStatus();
                    setGeneratingReport(true);
                    try {
                      // 1. Run the audit (this runs the tests and saves JSONs to AppData invisible to user)
                      const results = await withTimeout(
                        runComplianceAudit(),
                        VERIFICATION_TIMEOUT_MS,
                        'Privacy verification'
                      );

                      // 2. Generate HTML content
                      const htmlContent = await generatePrivacyReportHtml(results);

                      // 3. Prompt user where to save the report
                      const defaultName = `LocalScribe_Privacy_Report_${new Date().toISOString().split('T')[0]}.html`;
                      const savePath = await saveDialogWithPrivacyGuard({
                        defaultPath: defaultName,
                        filters: [{ name: 'HTML Report', extensions: ['html'] }]
                      });

                      if (savePath) {
                        // 4. Save the HTML file
                        await invoke('save_user_export_file', {
                          path: savePath,
                          contents: htmlContent
                        });

                        // 5. Also save the JSON artifacts alongside the HTML file
                        const sep = savePath.includes('\\') ? '\\' : '/';
                        const dir = savePath.substring(0, savePath.lastIndexOf(sep));

                        if (dir) {
                          const baseName = `LocalScribe_Evidence_${new Date().toISOString().split('T')[0]}`;
                          await invoke('save_user_export_file', {
                            path: `${dir}${sep}${baseName}_NetworkIsolation.json`,
                            contents: JSON.stringify(results.networkReport, null, 2)
                          });
                          await invoke('save_user_export_file', {
                            path: `${dir}${sep}${baseName}_DiskHygiene.json`,
                            contents: JSON.stringify(results.diskReport, null, 2)
                          });
                          await invoke('save_user_export_file', {
                            path: `${dir}${sep}${baseName}_ConfigSnapshot.json`,
                            contents: JSON.stringify(results.configSnapshot, null, 2)
                          });
                        }

                        setTroubleshootInfo({
                          isOpen: true,
                          title: 'Verification Report Saved',
                          message: 'The Privacy Integrity Report has been generated and saved to your disk.',
                          details: [
                            'You can now open the HTML file to view the full report.',
                            savePath
                          ],
                          variant: 'success'
                        });
                        markVerificationSuccess([savePath]);
                      }
                    } catch (err: any) {
                      console.error('Failed to generate report:', err);
                      const rawMessage = String(err?.message || err || 'Unknown error');
                      const lowerMessage = rawMessage.toLowerCase();
                      const isTimeoutOrLockIssue =
                        lowerMessage.includes('timed out') ||
                        lowerMessage.includes('locked') ||
                        lowerMessage.includes('decryption failed') ||
                        lowerMessage.includes('aead::error');
                      const isCspOrScriptPolicyIssue =
                        lowerMessage.includes('content security policy') ||
                        lowerMessage.includes('script-src') ||
                        lowerMessage.includes('blob:http://tauri.localhost') ||
                        lowerMessage.includes('violates the following content security policy');
                      const isInterruptedIssue =
                        lowerMessage.includes('aborted') ||
                        lowerMessage.includes('cancelled') ||
                        lowerMessage.includes('canceled') ||
                        lowerMessage.includes('interrupted');

                      if (isTimeoutOrLockIssue) {
                        let repairMessage = 'Repair could not be completed automatically.';
                        try {
                          const unlocked = await withTimeout(
                            autoUnlockComplianceLog(),
                            30_000,
                            'Compliance log auto-unlock'
                          );
                          if (unlocked) {
                            const integrity = await withTimeout(
                              integrityCheck(),
                              15_000,
                              'Compliance log integrity check'
                            );
                            repairMessage = integrity.valid
                              ? 'Repair check passed. Please retry verification.'
                              : `Repair attempt finished, but integrity is still failing: ${integrity.message}`;
                          } else {
                            repairMessage = 'Compliance log remained locked. Please retry verification.';
                          }
                        } catch (repairErr: any) {
                          repairMessage = `Repair attempt failed: ${repairErr?.message || String(repairErr)}`;
                        }

                        setTroubleshootInfo({
                          isOpen: true,
                          title: 'Verification Timed Out',
                          message: 'Verification did not finish. Stop active generation, dictation, and attachment processing, then rerun from a clean note.',
                          details: [rawMessage, repairMessage],
                          variant: 'warning'
                        });
                        markVerificationFailure(
                          'Verification Timed Out',
                          'Use Reset Verification State, then rerun the report after active generation, dictation, attachments, and output processing are idle. For the cleanest run, use an empty note.',
                          [rawMessage, repairMessage]
                        );
                        return;
                      }

                      if (isCspOrScriptPolicyIssue || isInterruptedIssue) {
                        const followUp = isCspOrScriptPolicyIssue
                          ? 'The saved-report export path hit a script/CSP restriction. Reset verification state and rerun the report.'
                          : 'Verification was interrupted before the report could be saved. Reset verification state and rerun the report.';
                        setTroubleshootInfo({
                          isOpen: true,
                          title: 'Verification Interrupted',
                          message: 'Privacy verification did not finish. Stop active generation, dictation, and attachment processing, then rerun from a clean note.',
                          details: [rawMessage, followUp],
                          variant: 'warning'
                        });
                        markVerificationFailure(
                          'Verification Interrupted',
                          'Reset verification state, then rerun the report after active generation, dictation, attachments, and output processing are idle. For the cleanest run, use an empty note.',
                          [rawMessage, followUp]
                        );
                        return;
                      }

                      setTroubleshootInfo({
                        isOpen: true,
                        title: 'Generation Failed',
                        message: 'Failed to generate privacy report.',
                        details: [rawMessage],
                        variant: 'error'
                      });
                      markVerificationFailure(
                        'Verification Failed',
                        'Privacy verification failed before the report could be saved.',
                        [rawMessage]
                      );
                    } finally {
                      setGeneratingReport(false);
                    }
                  }}
                >
                  {generatingReport ? (
                    <>
                      <span className="spinner-sm" style={{ marginRight: 8 }}></span>
                      Running Verification...
                    </>
                  ) : (
                    <>
                      <span style={{ marginRight: 8, display: 'inline-flex' }}><Icon name="file-text" size={16} /></span>
                      {verificationStatus.status === 'failed' ? 'Run Verification Again' : 'Generate Verification Report'}
                    </>
                  )}
                </button>
                {verificationStatus.status === 'failed' && (
                  <button
                    className="r-button secondary"
                    type="button"
                    onClick={resetVerificationStatus}
                  >
                    Reset Verification State
                  </button>
                )}
                {generatingReport && <span className="privacy-report-hint">This usually takes about 20-40 seconds...</span>}
              </div>
              {verificationStatus.status !== 'idle' && !generatingReport && (
                <div
                  style={{
                    marginTop: '0.85rem',
                    padding: '0.85rem 1rem',
                    borderRadius: 'var(--radius-md)',
                    border: `1px solid ${verificationStatus.status === 'failed' ? 'var(--color-warning)' : 'var(--color-success)'}`,
                    background: verificationStatus.status === 'failed' ? 'rgba(245, 158, 11, 0.08)' : 'rgba(34, 197, 94, 0.08)',
                    color: 'var(--color-text-primary)'
                  }}
                >
                  <div style={{ fontWeight: 600, marginBottom: '0.25rem' }}>
                    {verificationStatus.title}
                  </div>
                  <div style={{ fontSize: '0.9rem' }}>{verificationStatus.message}</div>
                  {verificationStatus.details && verificationStatus.details.length > 0 && (
                    <div style={{ marginTop: '0.5rem', fontSize: '0.82rem', color: 'var(--color-text-muted)' }}>
                      {verificationStatus.details.join(' ')}
                    </div>
                  )}
                </div>
              )}
            </div>

            <div className="privacy-section-divider" style={{ margin: '0.75rem 0', borderTop: '1px solid var(--color-border)' }} />

            <div style={{ fontSize: '0.825rem', color: 'var(--color-text-muted)', marginBottom: '0.75rem', padding: '0.75rem 1rem', background: 'var(--color-bg-muted)', borderRadius: 'var(--radius-md)', border: '1px solid var(--color-border)' }}>
              When you switch away from LocalScribe, the clipboard is cleared after 20 seconds to reduce the risk of accidental data exposure.
            </div>

            {/* HIPAA & Privacy Resources */}
            <div className="privacy-section">
              <h4 style={{ fontSize: '1rem', fontWeight: 500, marginBottom: '1rem' }}>Patient Privacy Resources</h4>
              <div className="resources-grid" style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '1rem' }}>
                <button
                  type="button"
                  className="resource-card"
                  onClick={() => {
                    openExternalGuarded('https://www.hhs.gov/hipaa/for-individuals/index.html', 'open HIPAA overview');
                  }}
                  style={{
                    padding: '1rem',
                    background: 'var(--color-bg-secondary)',
                    borderRadius: 'var(--radius-lg)',
                    border: '1px solid var(--color-border)',
                    textAlign: 'left',
                    color: 'inherit',
                    display: 'flex',
                    gap: '12px',
                    transition: 'all 0.2s ease',
                    cursor: 'pointer'
                  }}>
                  <div style={{ color: 'var(--color-accent)', marginTop: '2px', display: 'inline-flex' }}><Icon name="external-link" size={18} /></div>
                  <div>
                    <div style={{ fontWeight: 600, fontSize: '0.9rem' }}>HHS HIPAA Overview</div>
                    <div style={{ fontSize: '0.8rem', color: 'var(--color-text-muted)', lineHeight: '1.4' }}>Official guide to your rights under the Privacy Rule.</div>
                  </div>
                </button>
                <button
                  type="button"
                  className="resource-card"
                  onClick={() => {
                    openExternalGuarded('https://www.hhs.gov/hipaa/for-professionals/privacy/special-topics/de-identification/index.html', 'open PHI guidance');
                  }}
                  style={{
                    padding: '1rem',
                    background: 'var(--color-bg-secondary)',
                    borderRadius: 'var(--radius-lg)',
                    border: '1px solid var(--color-border)',
                    textAlign: 'left',
                    color: 'inherit',
                    display: 'flex',
                    gap: '12px',
                    transition: 'all 0.2s ease',
                    cursor: 'pointer'
                  }}>
                  <div style={{ color: 'var(--color-accent)', marginTop: '2px', display: 'inline-flex' }}><Icon name="file-text" size={18} /></div>
                  <div>
                    <div style={{ fontWeight: 600, fontSize: '0.9rem' }}>PHI Guidance</div>
                    <div style={{ fontSize: '0.8rem', color: 'var(--color-text-muted)', lineHeight: '1.4' }}>Best practices for de-identification and security.</div>
                  </div>
                </button>
              </div>
            </div>
          </div>
        );

      case 'appearance':
        return (
          <div className="tab-content">
            <div className="setting-group" style={{ marginBottom: '2.5rem' }}>
              <h4 style={{ fontSize: '1rem', fontWeight: 500, marginBottom: '0.75rem' }}>Visual Interface</h4>

              <div style={{ marginBottom: '1.5rem' }}>
                <label style={{ display: 'block', marginBottom: '0.5rem', fontWeight: 500, fontSize: '0.95rem' }}>
                  Application Theme
                </label>
                <div className="appearance-theme-list">
                  {(['Light Modes', 'Dark Modes'] as const).map((groupLabel) => {
                    const themes = getAvailableThemes().filter((themeName) =>
                      groupLabel === 'Light Modes' ? !isDarkTheme(themeName) : isDarkTheme(themeName)
                    );

                    return (
                      <div key={groupLabel} className="appearance-theme-group">
                        <div className="appearance-theme-group-label">{groupLabel}</div>
                        <div className="appearance-theme-group-list">
                          {themes.map((themeName) => {
                            const preview = getThemePreview(themeName);
                            if (!preview) return null;

                            const selected = getCurrentTheme() === themeName;
                            const darkMode = isDarkTheme(themeName);
                            const label = getThemeLabel(themeName).replace(/\s*\((Dark Mode|Light)\)$/i, '');
                            return (
                              <button
                                key={themeName}
                                type="button"
                                className={`appearance-theme-option ${selected ? 'is-selected' : ''}`}
                                onClick={async () => {
                                  await applyTheme(themeName);
                                  void saveSettings({ theme: themeName });
                                }}
                                aria-pressed={selected}
                                aria-label={`Use ${getThemeLabel(themeName)} theme`}
                              >
                                <span className="appearance-theme-title">{label}</span>
                                <span className="appearance-theme-meta">
                                  <span className={`appearance-theme-mode ${darkMode ? 'is-dark' : 'is-light'}`}>
                                    {darkMode ? 'Dark' : 'Light'}
                                  </span>
                                  <span className="appearance-theme-swatches" aria-hidden="true">
                                    <span className="appearance-swatch" style={{ background: preview.bg }} />
                                    <span className="appearance-swatch" style={{ background: preview.card }} />
                                    <span className="appearance-swatch" style={{ background: preview.text }} />
                                    <span className="appearance-swatch" style={{ background: preview.accent }} />
                                  </span>
                                </span>
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>

              <div style={{ marginBottom: '1rem' }}>
                <label className="setting-item" style={{ display: 'flex', alignItems: 'center', cursor: 'pointer' }}>
                  <input
                    type="checkbox"
                    checked={settings.tooltips}
                    onChange={(e) => saveSettings({ tooltips: e.target.checked })}
                    style={{ width: '18px', height: '18px', marginRight: '10px', cursor: 'pointer' }}
                  />
                  <span style={{ fontWeight: 400, fontSize: '0.95rem' }}>Show helpful tooltips & onboarding hints</span>
                </label>
              </div>
            </div>
          </div>
        );

      case 'shortcuts':
        return (
          <div className="tab-content">
            <div className="setting-group" style={{ marginBottom: '2.5rem' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '1.25rem' }}>
                <h4 style={{ fontSize: '1rem', fontWeight: 500, margin: 0 }}>Global Hotkeys</h4>
                <div style={{ fontSize: '0.8rem', color: 'var(--color-text-muted)' }}>Click "Edit" to customize</div>
              </div>

              <div className="shortcuts-list" style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                {Object.entries(settings.shortcuts)
                  .filter(([key]) => !['plain', 'concise', 'bulletize', 'paragraphize'].includes(key))
                  .map(([key, value]) => (
                    <div key={key} className="troubleshoot-row" style={{
                      padding: '0.875rem 1.25rem',
                      background: 'var(--color-bg-secondary)',
                      borderRadius: 'var(--radius-lg)',
                      border: '1px solid var(--color-border)',
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center'
                    }}>
                      <label style={{ fontWeight: 500, fontSize: '0.95rem', textTransform: 'capitalize' }}>{key.replace(/([A-Z])/g, ' $1')}:</label>
                      {editingShortcut === key ? (
                        <div className="shortcut-edit" style={{ display: 'flex', gap: '8px' }}>
                          <input
                            type="text"
                            value={shortcutValue}
                            onChange={(e) => setShortcutValue(e.target.value)}
                            onKeyDown={handleKeyDown}
                            className="shortcut-input"
                            placeholder="Press keys..."
                            autoFocus
                            style={{
                              padding: '0.4rem 0.75rem',
                              borderRadius: 'var(--radius-md)',
                              border: '1px solid var(--color-accent)',
                              background: 'var(--color-bg-muted)',
                              fontSize: '0.9rem',
                              textAlign: 'center',
                              width: '140px',
                              outline: 'none'
                            }}
                          />
                          <button className="r-button primary btn-sm" onClick={() => handleShortcutSave(key)}>Save</button>
                          <button className="r-button btn-sm" onClick={handleShortcutCancel}>Cancel</button>
                        </div>
                      ) : (
                        <div className="shortcut-display" style={{ display: 'flex', gap: '12px', alignItems: 'center' }}>
                          <span style={{
                            padding: '4px 10px',
                            background: 'var(--color-bg-muted)',
                            borderRadius: 'var(--radius-md)',
                            border: '1px solid var(--color-border)',
                            fontFamily: 'var(--font-mono)',
                            fontSize: '0.85rem',
                            color: 'var(--color-accent)',
                            minWidth: '60px',
                            textAlign: 'center',
                            fontWeight: 600,
                            letterSpacing: '0.05em'
                          }}>{value}</span>
                          <button
                            className="r-button btn-sm"
                            onClick={() => handleShortcutEdit(key)}
                            style={{ padding: '0.3rem 1rem' }}
                          >
                            Edit
                          </button>
                        </div>
                      )}
                    </div>
                  ))}
              </div>
            </div>
          </div>
        );

      case 'usage': {
        const tierLabel = licenseStore.planLabel;

        return (
          <div className="tab-content">
            <div className="setting-group" style={{ marginBottom: '1.5rem' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', marginBottom: '1rem' }}>
                <h4 style={{ fontSize: '1rem', fontWeight: 500, margin: 0 }}>Service & Usage</h4>
                <div style={{ fontSize: '0.8rem', color: 'var(--color-text-muted)', fontWeight: 500 }}>
                  TIER: <span style={{ color: 'var(--color-accent)', textTransform: 'uppercase' }}>{tierLabel}</span>
                </div>
              </div>

              <div className="billing-section" style={{
                padding: '1.5rem',
                background: 'var(--color-bg-secondary)',
                borderRadius: 'var(--radius-xl)',
                border: '1px solid var(--color-border)'
              }}>
                <div className="billing-header" style={{ display: 'flex', gap: '1.25rem', alignItems: 'start', marginBottom: '1.5rem' }}>
                  <div style={{
                    width: '44px',
                    height: '44px',
                    borderRadius: 'var(--radius-md)',
                    background: 'rgba(var(--color-accent-rgb, 59, 130, 246), 0.1)',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    color: 'var(--color-accent)'
                  }}>
                    <Icon name="zap" size={24} />
                  </div>
                  <div style={{ flex: 1 }}>
                    <h4 style={{ margin: '0 0 4px 0', fontSize: '1.05rem', fontWeight: 600 }}>LocalScribe Access</h4>
                    <p style={{ margin: 0, fontSize: '0.85rem', color: 'var(--color-text-muted)', lineHeight: '1.5' }}>
                      All LocalScribe features are available on this device. You can manage local usage metrics below.
                    </p>
                  </div>
                </div>

                <div style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  padding: '1rem 1.25rem',
                  background: 'var(--color-bg-secondary)',
                  borderRadius: 'var(--radius-lg)',
                  border: '1px solid var(--color-border)'
                }}>
                  <div>
                    <div style={{ fontSize: '0.75rem', color: 'var(--color-text-muted)', textTransform: 'uppercase', letterSpacing: '0.04em', marginBottom: '4px', fontWeight: 500 }}>
                      ACCESS
                    </div>
                    <div style={{ fontSize: '1.25rem', fontWeight: 700, display: 'flex', alignItems: 'baseline', gap: '6px' }}>
                      Free
                      <span style={{ fontSize: '0.9rem', color: 'var(--color-text-muted)', fontWeight: 400 }}>
                        All features enabled
                      </span>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </div>
        );
      }

      case 'about':
        return (
          <div style={{ display: 'grid', gap: '1.25rem' }}>
            <div className="settings-section">
              <h3>About LocalScribe</h3>
              <div style={{
                padding: '1rem 1.1rem',
                borderRadius: 'var(--radius-lg)',
                border: '1px solid var(--color-border)',
                background: 'var(--color-bg-secondary)'
              }}>
                <div style={{ fontSize: '1rem', fontWeight: 600, color: 'var(--color-text)' }}>Version {appVersion}</div>
                <div style={{ fontSize: '0.88rem', color: 'var(--color-text-muted)', marginTop: '0.25rem' }}>
                  Local, privacy-first clinical drafting and dictation.
                </div>
              </div>
            </div>

            <div className="settings-section">
              <h3>Legal & Open Source</h3>
              <div style={{ display: 'grid', gap: '0.85rem' }}>
                <div style={{ display: 'grid', gap: '0.65rem' }}>
                  <button className="r-button secondary" type="button" onClick={() => void openBundledAboutDoc('LICENSE', 'License')}>
                    View License
                  </button>
                  <button className="r-button secondary" type="button" onClick={() => void openBundledAboutDoc('LICENSES.md', 'Third-Party Licenses')}>
                    View Third-Party Licenses
                  </button>
                  <button className="r-button secondary" type="button" onClick={() => void openBundledAboutDoc('DEPENDENCIES.md', 'Included Open-Source Components')}>
                    View Included Open-Source Components
                  </button>
                </div>

                <div style={{ display: 'grid', gap: '0.65rem' }}>
                  <button
                    type="button"
                    className="r-button secondary"
                    onClick={() => {
                      void openExternalGuarded('https://www.localscribe.co/assets/docs/LocalScribe_Privacy_Policy.pdf', 'open privacy policy');
                    }}
                  >
                    Privacy Policy
                  </button>
                  <button
                    type="button"
                    className="r-button secondary"
                    onClick={() => {
                      void openExternalGuarded('https://www.localscribe.co/assets/docs/LocalScribe_EULA.pdf', 'open terms of use');
                    }}
                  >
                    Terms of Use
                  </button>
                </div>
              </div>
            </div>
          </div>
        );

      case 'models':
        const inferenceRepoModels = modelSettingsStore.repoModels.filter((m) =>
          m.type === 'llm' && m.id === 'qwen35-4b'
        );
        const pictureAddon = modelSettingsStore.repoModels.find((m) => m.id === 'picture-reader');
        return (
          <div className="tab-content" style={{ paddingBottom: '2rem' }}>
            <label style={{ display: 'flex', gap: '0.5rem', marginBottom: '1rem' }}>
              <input type="checkbox" checked={settings.suppressModelDownloadReminder ?? false}
                onChange={(event) => void saveSettings({ suppressModelDownloadReminder: event.target.checked })} />
              Don’t remind me to download the model when LocalScribe starts
            </label>
            <LegacyModelUpgradePane onDownload={() => void handleDownloadModel('qwen35-4b')} />
            {/* Model Selection Section */}
            <div className="setting-group" style={{ marginBottom: '1.5rem' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '1.25rem' }}>
                <h4 style={{ fontSize: '1rem', fontWeight: 500, margin: 0 }}>Model Library</h4>
              </div>

              <div style={{
                marginBottom: '1rem',
                padding: '0.9rem 1rem',
                border: '1px solid var(--color-border)',
                borderRadius: 'var(--radius-md)',
                background: 'var(--color-bg-secondary)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: '0.75rem'
              }}>
                <div style={{ minWidth: 0 }}>
                  <div style={{ fontSize: '0.82rem', color: 'var(--color-text-muted)' }}>Runtime status</div>
                  <div style={{ fontSize: '0.9rem', fontWeight: 500 }}>
                    {modelSettingsStore.status === 'ready'
                      ? `Loaded: ${modelSettingsStore.currentModel?.name || 'Unknown model'}`
                      : hasAnyInferenceModelLocal
                        ? 'Model is downloaded but not active'
                        : 'No downloaded model found'}
                  </div>
                  {reloadModelNotice && (
                    <div style={{
                      marginTop: '0.35rem',
                      fontSize: '0.78rem',
                      color: reloadModelNotice.toLowerCase().startsWith('reload failed') ? 'var(--color-error)' : 'var(--color-text-muted)'
                    }}>
                      {reloadModelNotice}
                    </div>
                  )}
                </div>
                <button
                  className="r-button btn-sm"
                  onClick={() => void reloadCurrentModel()}
                  disabled={isReloadingModel || !hasAnyInferenceModelLocal}
                  title={hasAnyInferenceModelLocal ? 'Reload the currently selected/downloaded model' : 'Download a model first'}
                >
                  <span style={{ marginRight: '6px', display: 'inline-flex' }}><Icon name={isReloadingModel ? 'loader' : 'refresh-cw'} size={12} className={isReloadingModel ? 'spin' : ''} /></span>
                  {isReloadingModel ? 'Reloading...' : 'Reload Model'}
                </button>
              </div>

              {/* Dynamic Model Cards */}
              <div style={{ marginBottom: '1rem' }}>
                {/* Fallback if no models fetched yet */}
                {inferenceRepoModels.length === 0 && (
                  <div style={{ gridColumn: '1 / -1', padding: '2rem', textAlign: 'center', color: 'var(--color-text-muted)', background: 'var(--color-bg-secondary)', borderRadius: 'var(--radius-lg)' }}>
                    {modelSettingsStore.isFetchingRepoModels ? (
                      <>
                        <div style={{ marginBottom: '0.75rem' }}>
                          <span style={{ marginRight: '6px', display: 'inline-flex' }}>
                            <Icon name="loader" size={12} className="spin" />
                          </span>
                          Starting model library...
                        </div>
                        <div style={{ fontSize: '0.82rem' }}>
                          Downloaded models will appear automatically when the library is ready.
                        </div>
                      </>
                    ) : modelSettingsStore.repoErrorMessage ? (
                      <>
                        <div style={{ color: 'var(--color-error)', marginBottom: '0.75rem' }}>Error loading manifest: {modelSettingsStore.repoErrorMessage}</div>
                        <button
                          className="r-button btn-sm"
                          onClick={() => void modelSettingsStore.fetchRepoModels({ force: true })}
                          disabled={modelSettingsStore.isDownloading}
                        >
                          <span style={{ marginRight: '6px', display: 'inline-flex' }}><Icon name="refresh-cw" size={12} /></span>
                          Retry Library Scan
                        </button>
                      </>
                    ) : (
                      <>
                        <div style={{ marginBottom: '0.75rem' }}>Load the model library to check downloads and available models.</div>
                        <button
                          className="r-button btn-sm"
                          onClick={() => void modelSettingsStore.fetchRepoModels({ force: true })}
                          disabled={modelSettingsStore.isDownloading}
                        >
                          <span style={{ marginRight: '6px', display: 'inline-flex' }}><Icon name="refresh-cw" size={12} /></span>
                          Load Model Library
                        </button>
                      </>
                    )}
                  </div>
                )}

                <ModelLibraryCards
                  items={inferenceRepoModels.map((model) => {
                    const lockedByPlan = model.id === 'qwen35-4b' && !canChooseStudioModel;
                    const isDownloaded = modelSettingsStore.isRepoModelInstalledLocally(model);
                    const tier = getInferenceModelTier(model.id) || 'pro';
                    const memoryAdvisory = getInferenceModelMemoryAdvisory(nativeHardwareInfo, gpuDevices, tier);
                    return {
                      model: {
                        ...model,
                        name: getInferenceModelDisplayName(model)
                      },
                      disabled: lockedByPlan,
                      disabledReason: lockedByPlan ? 'Unavailable in current test plan override' : undefined,
                      advisoryMessage: memoryAdvisory.inlineMessage,
                      advisoryTone: memoryAdvisory.inlineTone,
                      downloaded: isDownloaded,
                      removalDisabled: modelSettingsStore.legacyModelCleanupBusy,
                      isCurrent: isDownloaded && modelSettingsStore.status === 'ready' && model.path === modelSettingsStore.currentModel?.path,
                      onDownload: (id: string) => {
                        void handleDownloadModel(id);
                      },
                      onPause: ((id: string) => {
                        void modelSettingsStore.cancelRepoModelDownload(id);
                      }),
                      onRemove: ((id: string) => {
                        const target = inferenceRepoModels.find((m) => m.id === id);
                        if (!target) return;
                        const downloadedInference = inferenceRepoModels.filter((m) =>
                          m.type === 'llm' && m.is_downloaded
                        );
                        const inferenceRemainingAfterDelete = downloadedInference.filter((m) => m.id !== id);
                        const warning = target.type === 'llm'
                          ? (inferenceRemainingAfterDelete.length === 0
                            ? 'If you remove this, new drafts cannot be generated until you download at least one model.'
                            : 'If you remove this, new drafts will use your other downloaded model.')
                          : 'If you remove this, the related dictation feature will be unavailable until you download it again.';
                        setShowRepoDeleteConfirm({
                          id: target.id,
                          modelName: getInferenceModelDisplayName(target),
                          modelSize: target.size_mb,
                          warning
                        });
                      }),
                      onSelect: model.type === 'llm'
                        ? (m) => {
                          void selectInferenceModel(m);
                        }
                        : undefined
                    };
                  })}
                  getDownloadState={(id) => modelSettingsStore.getDownloadState(id)}
                />
              </div>

              {pictureAddon && (
                <div style={{ marginBottom: '1rem' }}>
                  <ModelLibraryCards
                    items={[{
                      model: pictureAddon,
                      downloaded: pictureAddon.is_downloaded,
                      advisoryMessage: 'Uses about 2.3 GB of memory while it reads a picture, then gives it back. Open an attached picture and choose Read with drafting model.',
                      onDownload: (id: string) => { void handleDownloadModel(id); },
                      onPause: (id: string) => { void modelSettingsStore.cancelRepoModelDownload(id); },
                      onRemove: () => setShowRepoDeleteConfirm({
                        id: pictureAddon.id,
                        modelName: pictureAddon.name,
                        modelSize: pictureAddon.size_mb,
                        warning: 'If you remove this, pictures are read by the standard text reader only.',
                      }),
                    }]}
                    getDownloadState={(id) => modelSettingsStore.getDownloadState(id)}
                  />
                </div>
              )}

              <OtherModelPane />

              {/* Cross-link to Dictation */}
              <div style={{
                marginTop: '1.5rem',
                padding: '0.75rem 1rem',
                background: 'var(--color-bg-muted)',
                borderRadius: 'var(--radius-md)',
                border: '1px dashed var(--color-border)',
                display: 'flex',
                alignItems: 'center',
                gap: '12px'
              }}>
                <Icon name="mic" size={16} color="var(--color-accent)" />
                <div style={{ flex: 1, fontSize: '0.85rem' }}>
                  Looking for <strong>Speech-to-Text</strong> models? Setup languages and speech models in Dictation settings.
                </div>
                <button
                  className="r-button btn-sm"
                  onClick={() => setActiveTab('dictation')}
                  style={{ fontSize: '0.85rem', fontWeight: 500, color: 'var(--color-accent)', cursor: 'pointer', background: 'var(--color-bg-secondary)' }}
                >
                  Go to Dictation &rarr;
                </button>
              </div>
            </div>

            {/* Generation Settings Section */}
            <div className="setting-group" style={{ marginBottom: '2.5rem' }}>
              <h4 style={{ fontSize: '1rem', fontWeight: 500, marginBottom: '1.25rem' }}>Generation Settings</h4>

              {/* Creativity Control */}
              <div style={{
                padding: '1.25rem',
                background: 'var(--color-bg-secondary)',
                border: '1px solid var(--color-border)',
                borderRadius: 'var(--radius-lg)',
                marginBottom: '1rem'
              }}>
                <div style={{ fontWeight: 500, fontSize: '0.95rem', marginBottom: '4px' }}>Creativity Profile</div>
                <div style={{ fontSize: '0.825rem', color: 'var(--color-text-muted)', marginBottom: '12px' }}>
                  Controls how closely the model follows the source wording.
                </div>

                <div style={{ display: 'flex', gap: '0.75rem' }}>
                  {/* Low */}
                  <label style={{
                    flex: 1,
                    padding: '0.875rem',
                    background: modelSettingsStore.creativityPreset === 'low' ? 'var(--color-accent-bg)' : 'var(--color-bg-muted)',
                    border: modelSettingsStore.creativityPreset === 'low' ? '2px solid var(--color-accent)' : '1px solid var(--color-border)',
                    borderRadius: 'var(--radius-md)',
                    cursor: 'pointer',
                    textAlign: 'center'
                  }}>
                    <input
                      type="radio"
                      name="creativity"
                      value="low"
                      checked={modelSettingsStore.creativityPreset === 'low'}
                      onChange={() => modelSettingsStore.setCreativityPreset('low')}
                      style={{ display: 'none' }}
                    />
                    <div style={{ fontWeight: 600, fontSize: '0.9rem' }}>Literal</div>
                    <div style={{ fontSize: '0.75rem', color: 'var(--color-text-muted)' }}>Strictly clinical and direct</div>
                  </label>

                  {/* Standard */}
                  <label style={{
                    flex: 1,
                    padding: '0.875rem',
                    background: modelSettingsStore.creativityPreset === 'standard' ? 'var(--color-accent-bg)' : 'var(--color-bg-muted)',
                    border: modelSettingsStore.creativityPreset === 'standard' ? '2px solid var(--color-accent)' : '1px solid var(--color-border)',
                    borderRadius: 'var(--radius-md)',
                    cursor: 'pointer',
                    textAlign: 'center'
                  }}>
                    <input
                      type="radio"
                      name="creativity"
                      value="standard"
                      checked={modelSettingsStore.creativityPreset === 'standard'}
                      onChange={() => modelSettingsStore.setCreativityPreset('standard')}
                      style={{ display: 'none' }}
                    />
                    <div style={{ fontWeight: 600, fontSize: '0.9rem' }}>Balanced</div>
                    <div style={{ fontSize: '0.75rem', color: 'var(--color-text-muted)' }}>Professional and accurate</div>
                  </label>

                  {/* Higher */}
                  <label style={{
                    flex: 1,
                    padding: '0.875rem',
                    background: modelSettingsStore.creativityPreset === 'higher' ? 'var(--color-accent-bg)' : 'var(--color-bg-muted)',
                    border: modelSettingsStore.creativityPreset === 'higher' ? '2px solid var(--color-accent)' : '1px solid var(--color-border)',
                    borderRadius: 'var(--radius-md)',
                    cursor: 'pointer',
                    textAlign: 'center'
                  }}>
                    <input
                      type="radio"
                      name="creativity"
                      value="higher"
                      checked={modelSettingsStore.creativityPreset === 'higher'}
                      onChange={() => modelSettingsStore.setCreativityPreset('higher')}
                      style={{ display: 'none' }}
                    />
                    <div style={{ fontWeight: 600, fontSize: '0.9rem' }}>Creative</div>
                    <div style={{ fontSize: '0.75rem', color: 'var(--color-text-muted)' }}>Natural flow and variety</div>
                  </label>
                </div>
              </div>

              {/* Output Length Control */}
              <div style={{
                padding: '1.25rem',
                background: 'var(--color-bg-secondary)',
                border: '1px solid var(--color-border)',
                borderRadius: 'var(--radius-lg)'
              }}>
                <div style={{ fontWeight: 500, fontSize: '0.95rem', marginBottom: '4px' }}>Output Length</div>
                <div style={{ fontSize: '0.825rem', color: 'var(--color-text-muted)', marginBottom: '12px' }}>
                  Sets the requested output length. Templates with thinking enabled request up to 2x this token budget to leave room for both reasoning and draft text; device stability and remaining model context may lower it.
                </div>

                <div style={{ display: 'flex', gap: '0.75rem' }}>
                  {/* Shorter */}
                  <label style={{
                    flex: 1,
                    padding: '0.875rem',
                    background: modelSettingsStore.outputLengthPreset === 'shorter' ? 'var(--color-accent-bg)' : 'var(--color-bg-muted)',
                    border: modelSettingsStore.outputLengthPreset === 'shorter' ? '2px solid var(--color-accent)' : '1px solid var(--color-border)',
                    borderRadius: 'var(--radius-md)',
                    cursor: 'pointer',
                    textAlign: 'center'
                  }}>
                    <input
                      type="radio"
                      name="outputLength"
                      value="shorter"
                      checked={modelSettingsStore.outputLengthPreset === 'shorter'}
                      onChange={() => modelSettingsStore.setOutputLengthPreset('shorter')}
                      style={{ display: 'none' }}
                    />
                    <div style={{ fontWeight: 500, fontSize: '0.9rem' }}>Shorter</div>
                    <div style={{ fontSize: '0.75rem', color: 'var(--color-text-muted)' }}>~4k tokens</div>
                  </label>

                  {/* Standard */}
                  <label style={{
                    flex: 1,
                    padding: '0.875rem',
                    background: modelSettingsStore.outputLengthPreset === 'standard' ? 'var(--color-accent-bg)' : 'var(--color-bg-muted)',
                    border: modelSettingsStore.outputLengthPreset === 'standard' ? '2px solid var(--color-accent)' : '1px solid var(--color-border)',
                    borderRadius: 'var(--radius-md)',
                    cursor: 'pointer',
                    textAlign: 'center'
                  }}>
                    <input
                      type="radio"
                      name="outputLength"
                      value="standard"
                      checked={modelSettingsStore.outputLengthPreset === 'standard'}
                      onChange={() => modelSettingsStore.setOutputLengthPreset('standard')}
                      style={{ display: 'none' }}
                    />
                    <div style={{ fontWeight: 500, fontSize: '0.9rem' }}>Standard</div>
                    <div style={{ fontSize: '0.75rem', color: 'var(--color-text-muted)' }}>~8k tokens</div>
                  </label>

                  {/* Longer */}
                  <label style={{
                    flex: 1,
                    padding: '0.875rem',
                    background: modelSettingsStore.outputLengthPreset === 'longer' ? 'var(--color-accent-bg)' : 'var(--color-bg-muted)',
                    border: modelSettingsStore.outputLengthPreset === 'longer' ? '2px solid var(--color-accent)' : '1px solid var(--color-border)',
                    borderRadius: 'var(--radius-md)',
                    cursor: 'pointer',
                    textAlign: 'center'
                  }}>
                    <input
                      type="radio"
                      name="outputLength"
                      value="longer"
                      checked={modelSettingsStore.outputLengthPreset === 'longer'}
                      onChange={() => modelSettingsStore.setOutputLengthPreset('longer')}
                      style={{ display: 'none' }}
                    />
                    <div style={{ fontWeight: 500, fontSize: '0.9rem' }}>Longer</div>
                    <div style={{ fontSize: '0.75rem', color: 'var(--color-text-muted)' }}>~12k tokens</div>
                  </label>
                </div>

                {modelSettingsStore.outputLengthPreset === 'longer' && (
                  <div style={{
                    marginTop: '12px',
                    padding: '8px 12px',
                    background: 'rgba(255, 193, 7, 0.1)',
                    borderRadius: 'var(--radius-sm)',
                    fontSize: '0.8rem',
                    color: 'var(--color-text-muted)',
                    display: 'flex',
                    alignItems: 'center',
                    gap: '6px'
                  }}>
                    <Icon name="info" size={12} />
                    Creativity is automatically clamped to reduce drift on longer outputs
                  </div>
                )}

                <div style={{
                  marginTop: '12px',
                  padding: '10px 12px',
                  background: 'var(--color-bg-muted)',
                  borderRadius: 'var(--radius-sm)',
                  fontSize: '0.8rem',
                  color: 'var(--color-text-muted)',
                  lineHeight: '1.5'
                }}>
                  Base output allowance (thinking off): {modelSettingsStore.requestedOutputTokens.toLocaleString()} tokens.
                  {modelSettingsStore.effectiveOutputTokens !== modelSettingsStore.requestedOutputTokens && (
                    <> Effective base output cap: {modelSettingsStore.effectiveOutputTokens.toLocaleString()} tokens via {modelSettingsStore.effectiveRuntimeLimits.mode === 'safest' ? 'Safest' : modelSettingsStore.effectiveRuntimeLimits.mode === 'safer' ? 'Safer' : 'Normal'} mode.</>
                  )}
                </div>
              </div>
            </div>

            <div style={{
              padding: '1rem 1.25rem',
              background: 'var(--color-bg-muted)',
              border: '1px solid var(--color-border)',
              borderRadius: 'var(--radius-lg)',
              fontSize: '0.825rem',
              color: 'var(--color-text-muted)',
              lineHeight: '1.6'
            }}>
              <strong style={{ color: 'var(--color-text)' }}>About the model:</strong> LocalScribe recommends Qwen 3.5 4B with IQ3_XXS quantization to reduce model storage and memory use. Drafting runs locally after the model is downloaded.
            </div>
          </div>
        );

      case 'hardware':
        return (
          <div className="tab-content" style={{ paddingBottom: '2rem' }}>
            {/* Processing Engine Section */}
            <div className="setting-group" style={{ marginBottom: '2.5rem' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '1.25rem' }}>
                <h4 style={{ fontSize: '1rem', fontWeight: 500, margin: 0 }}>Processing Engine</h4>
              </div>

              <div style={{ display: 'flex', flexDirection: 'column', gap: '1.25rem' }}>
                {/* Auto Detection - Primary Option */}
                <div style={{
                  padding: '1.25rem',
                  background: settings.processingEngine === 'auto' ? 'var(--color-accent-bg)' : 'var(--color-bg-secondary)',
                  border: settings.processingEngine === 'auto' ? '2px solid var(--color-accent)' : '1px solid var(--color-border)',
                  borderRadius: 'var(--radius-xl)',
                  position: 'relative'
                }}>
                  <div style={{ display: 'flex', alignItems: 'flex-start', gap: '16px' }}>
                    <div style={{
                      marginTop: '4px',
                      width: '20px',
                      height: '20px',
                      borderRadius: '50%',
                      border: '2px solid var(--color-accent)',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      cursor: 'pointer'
                    }} onClick={() => handleEngineSwitch('auto')}>
                      {settings.processingEngine === 'auto' && <div style={{ width: '10px', height: '10px', borderRadius: '50%', background: 'var(--color-accent)' }} />}
                    </div>
                    <div style={{ flex: 1, cursor: 'pointer' }} onClick={() => handleEngineSwitch('auto')}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                        {isSwitchingEngine && settings.processingEngine !== 'auto' ? (
                          <span style={{ fontWeight: 600, fontSize: '1rem', display: 'flex', alignItems: 'center', gap: '8px' }}>
                            Scanning Hardware... <Icon name="loader" size={16} className="spin" />
                          </span>
                        ) : (
                          <>
                            <span style={{ fontWeight: 600, fontSize: '1rem' }}>Automatic Detection</span>
                            <span style={{ fontSize: '0.7rem', background: 'var(--color-accent)', color: 'var(--color-accent-contrast)', padding: '2px 8px', borderRadius: 'var(--radius-pill)', fontWeight: 700 }}>DEFAULT</span>
                          </>
                        )}
                      </div>
                      <p style={{ fontSize: '0.875rem', color: 'var(--color-text-muted)', margin: '4px 0 12px 0' }}>
                        LocalScribe will analyze your hardware and pick the best graphics engine (Vulkan/Metal) automatically.
                      </p>

                      <div style={{
                        padding: '12px',
                        background: 'rgba(0,0,0,0.1)',
                        borderRadius: 'var(--radius-lg)',
                        display: 'flex',
                        alignItems: 'center',
                        gap: '12px',
                        border: '1px solid rgba(255,255,255,0.05)'
                      }}>
                        <div style={{ color: 'var(--color-accent)' }}><Icon name="cpu" size={20} /></div>
                        <div>
                          <div style={{ fontSize: '0.75rem', color: 'var(--color-text-muted)', textTransform: 'uppercase', letterSpacing: '0.04em' }}>Detected Hardware</div>
                          <div style={{ fontWeight: 600, fontSize: '0.95rem' }}>{getDeviceProfile()}</div>
                        </div>
                      </div>
                    </div>
                  </div>
                </div>

                {/* Manual Options / Overrides */}
                <div style={{ padding: '0 0.5rem' }}>
                  <div style={{ fontSize: '0.75rem', color: 'var(--color-text-muted)', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.05em', marginBottom: '1rem' }}>Manual Overrides</div>

                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '1rem' }}>
                    {/* Manual GPU with Dropdown */}
                    <div
                      onClick={() => {
                        if (settings.processingEngine !== 'gpu') {
                          saveSettings({ processingEngine: 'gpu', selectedGpuDevice: null });
                        }
                      }}
                      style={{
                        padding: '1.25rem',
                        background: settings.processingEngine === 'gpu' ? 'var(--color-accent-bg)' : 'var(--color-bg-secondary)',
                        border: settings.processingEngine === 'gpu' ? '2px solid var(--color-accent)' : '1px solid var(--color-border)',
                        borderRadius: 'var(--radius-lg)',
                        transition: 'all 0.15s ease',
                        display: 'flex',
                        flexDirection: 'column',
                        justifyContent: 'center',
                        cursor: 'pointer'
                      }}
                    >
                      <div style={{ display: 'flex', alignItems: 'center', gap: '10px', marginBottom: '12px' }}>
                        <Icon name="zap" size={18} color={settings.processingEngine === 'gpu' ? 'var(--color-accent)' : 'currentColor'} />
                        <span style={{ fontWeight: 600 }}>Graphics Card (GPU)</span>
                      </div>

                      {/* Always show dropdown if GPU is selected, or if user is hovering/interacting (simplified: always render if selected) */}
                      {settings.processingEngine === 'gpu' ? (
                        fetchingGpus ? (
                          <div style={{ display: 'flex', alignItems: 'center', gap: '8px', fontSize: '0.9rem', color: 'var(--color-text-muted)', padding: '0.6rem' }}>
                            <Icon name="loader" size={14} className="spin" /> Scanning for GPUs...
                          </div>
                        ) : (
                          <select
                            value={settings.selectedGpuDevice || ''}
                            onChange={(e) => {
                              saveSettings({
                                processingEngine: 'gpu',
                                selectedGpuDevice: e.target.value || null
                              });
                            }}
                            onClick={(e) => e.stopPropagation()}
                            style={{
                              width: '100%',
                              padding: '0.6rem',
                              borderRadius: 'var(--radius-md)',
                              border: '1px solid var(--color-border)',
                              background: 'var(--color-bg)',
                              fontSize: '0.9rem',
                              outline: 'none',
                              cursor: 'pointer',
                              color: 'var(--color-text)'
                            }}
                          >
                            <option value="">Default / Auto-Select</option>
                            {gpuDevices.length > 0 ? (
                              gpuDevices.map((dev) => (
                                <option key={dev.id} value={dev.id}>
                                  {dev.name ? dev.name.split(' (')[0] : 'Unknown GPU'} {dev.vram_total_mb > 0 ? `(${Math.round(dev.vram_total_mb / 1024)}GB)` : ''}
                                </option>
                              ))
                            ) : (
                              <option value="" disabled>
                                {gpuCommandError ? '⚠ Restart Required (Backend Update)' : 'No specific devices detected (Using System Default)'}
                              </option>
                            )}
                          </select>
                        )
                      ) : (
                        <div style={{ fontSize: '0.8rem', color: 'var(--color-text-muted)' }}>
                          {fetchingGpus ? 'Scanning hardware...' : (gpuCommandError ? '⚠ Restart App to Detect GPUs' : (gpuDevices.length > 0 ? `${gpuDevices.length} device(s) available` : 'Click to enable GPU mode'))}
                        </div>
                      )}
                    </div>

                    {/* Manual CPU */}
                    <div
                      onClick={() => setShowCpuConfirm(true)}
                      style={{
                        padding: '1.25rem',
                        background: settings.processingEngine === 'cpu' ? 'var(--color-accent-bg)' : 'var(--color-bg-secondary)',
                        border: settings.processingEngine === 'cpu' ? '2px solid var(--color-accent)' : '1px solid var(--color-border)',
                        borderRadius: 'var(--radius-lg)',
                        cursor: 'pointer',
                        transition: 'all 0.15s ease',
                        display: 'flex',
                        flexDirection: 'column',
                        justifyContent: 'center',
                        position: 'relative',
                        opacity: 1 // Ensure not grayed out
                      }}
                    >
                      {isSwitchingEngine && settings.processingEngine !== 'cpu' ? (
                        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', height: '100%', gap: '10px' }}>
                          <Icon name="loader" size={20} className="spin" />
                          <span style={{ fontSize: '0.9rem', fontWeight: 500 }}>Switching to CPU...</span>
                        </div>
                      ) : (
                        <>
                          <div style={{ display: 'flex', alignItems: 'center', gap: '10px', marginBottom: '8px' }}>
                            <Icon name="processor" size={18} color={settings.processingEngine === 'cpu' ? 'var(--color-accent)' : 'currentColor'} />
                            <span style={{ fontWeight: 600 }}>Use Processor (CPU)</span>
                          </div>
                          <div style={{ fontSize: '0.8rem', color: 'var(--color-text-muted)', lineHeight: '1.4' }}>
                            Runs on CPU only. Quieter but slower.
                          </div>
                        </>
                      )}
                    </div>
                  </div>

                  {/* CPU Switch Confirmation */}
                  <ConfirmModal
                    isOpen={showCpuConfirm}
                    onClose={() => !isSwitchingEngine && setShowCpuConfirm(false)}
                    onConfirm={() => handleEngineSwitch('cpu')}
                    title="Switch to Processor Mode?"
                    message="Using the CPU is significantly slower than using a Graphics Card. You may encounter slower generation speeds."
                    confirmText={isSwitchingEngine ? (switchSuccess ? "Success!" : "Applying...") : "Yes, Use Processor"}
                    variant="warning"
                    icon={switchSuccess ? "check" : "cpu"}
                  />

                  <div style={{
                    marginTop: '1.5rem',
                    background: 'linear-gradient(180deg, var(--color-card) 0%, var(--color-bg-muted) 100%)',
                    borderRadius: 'var(--radius-lg)',
                    padding: '1.25rem',
                    border: '1px solid var(--color-card-border)',
                    boxShadow: 'var(--shadow-sm)'
                  }}>
                    <div style={{
                      fontSize: '0.8rem',
                      fontWeight: 600,
                      marginBottom: '1rem',
                      textTransform: 'uppercase',
                      letterSpacing: '0.05em',
                      color: 'var(--color-text-muted)',
                      display: 'flex',
                      alignItems: 'center',
                      gap: '8px'
                    }}>
                      <Icon name="shield" size={14} />
                      Stability Mode
                    </div>

                    <div style={{
                      marginBottom: '1rem',
                      padding: '1rem',
                      background: modelSettingsStore.effectiveRuntimeLimits.warningLevel === 'none'
                        ? 'var(--color-card-hover)'
                        : 'var(--color-warning-bg)',
                      border: modelSettingsStore.effectiveRuntimeLimits.warningLevel === 'none'
                        ? '1px solid var(--color-card-border)'
                        : '1px solid var(--color-warning-border)',
                      borderRadius: 'var(--radius-lg)',
                      display: 'flex',
                      flexDirection: 'column',
                      alignItems: 'flex-start',
                      gap: '0.75rem'
                    }}>
                      <div style={{ width: '100%', minWidth: 0 }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '0.6rem', marginBottom: '0.4rem', flexWrap: 'wrap' }}>
                          <span style={{ fontWeight: 700, fontSize: '0.95rem', color: 'var(--color-text)' }}>
                            {activeGeneration ? 'Selected next mode' : 'Selected mode'}: {pendingStabilityModeLabel || selectedStabilityModeLabel}
                          </span>
                          <span style={{
                            fontSize: '0.72rem',
                            padding: '0.2rem 0.55rem',
                            borderRadius: 'var(--radius-pill)',
                            background: modelSettingsStore.effectiveRuntimeLimits.mode === 'safest'
                              ? 'var(--color-warning-bg)'
                              : modelSettingsStore.effectiveRuntimeLimits.mode === 'safer'
                                ? 'var(--color-accent-subtle)'
                                : 'var(--color-card)',
                            color: modelSettingsStore.effectiveRuntimeLimits.mode === 'safest'
                              ? 'var(--color-warning)'
                              : modelSettingsStore.effectiveRuntimeLimits.mode === 'safer'
                                ? 'var(--color-accent)'
                                : 'var(--color-text)',
                            border: `1px solid ${modelSettingsStore.effectiveRuntimeLimits.mode === 'safest'
                              ? 'var(--color-warning-border)'
                              : modelSettingsStore.effectiveRuntimeLimits.mode === 'safer'
                                ? 'var(--color-border-hover)'
                                : 'var(--color-card-border)'}`,
                            fontWeight: 600,
                            textTransform: 'uppercase',
                            letterSpacing: '0.05em'
                          }}>
                            Current runtime: {runtimeStabilityModeLabel}
                          </span>
                          {settings.stabilityMode === 'auto' && autoRecommendationDiffersFromRuntime && (
                            <span style={{
                              fontSize: '0.72rem',
                              padding: '0.2rem 0.55rem',
                              borderRadius: 'var(--radius-pill)',
                              background: displayedStabilityMode === 'safest'
                                ? 'var(--color-warning-bg)'
                                : displayedStabilityMode === 'safer'
                                  ? 'var(--color-accent-subtle)'
                                  : 'var(--color-card)',
                              color: displayedStabilityMode === 'safest'
                                ? 'var(--color-warning)'
                                : displayedStabilityMode === 'safer'
                                  ? 'var(--color-accent)'
                                  : 'var(--color-text)',
                              border: `1px solid ${displayedStabilityMode === 'safest'
                                ? 'var(--color-warning-border)'
                                : displayedStabilityMode === 'safer'
                                  ? 'var(--color-border-hover)'
                                  : 'var(--color-card-border)'}`,
                              fontWeight: 600,
                              textTransform: 'uppercase',
                              letterSpacing: '0.05em'
                            }}>
                              Auto would choose: {displayedStabilityModeLabel}
                            </span>
                          )}
                        </div>
                        <div style={{ fontSize: '0.86rem', color: 'var(--color-text-muted)', lineHeight: '1.55' }}>
                          {activeGeneration
                            ? `Current generation stays in ${runtimeStabilityModeLabel}.`
                            : settings.stabilityMode !== 'auto'
                              ? `Current runtime is ${runtimeStabilityModeLabel}. Manual mode stays fixed until you switch it back.`
                              : autoRecommendationDiffersFromRuntime
                                ? `Current runtime is ${runtimeStabilityModeLabel}. Auto would choose ${displayedStabilityModeLabel} on the latest hardware snapshot; reload to apply it.`
                                : `Current runtime and the latest Auto recommendation are both ${runtimeStabilityModeLabel}.`}
                          {activeGeneration
                            ? (pendingStabilityModeLabel
                              ? ` Loading ${pendingStabilityModeLabel} after this generation finishes.`
                              : ' Choose a mode once to load it after this generation finishes.')
                            : ''}
                        </div>
                        {settings.stabilityMode === 'auto' && displayedStabilityReasons[0] && (
                          <div style={{ marginTop: '0.5rem', fontSize: '0.82rem', color: 'var(--color-text)' }}>
                            {displayedStabilityReasons[0]}
                          </div>
                        )}
                        <button
                          type="button"
                          className="r-button btn-sm"
                          onClick={() => setShowAdvancedStabilityDetails((value) => !value)}
                          style={{
                            marginTop: '0.75rem',
                            background: showAdvancedStabilityDetails ? 'var(--color-accent-subtle)' : 'var(--color-card)',
                            border: '1px solid var(--color-card-border)',
                            color: 'var(--color-text)'
                          }}
                        >
                          {showAdvancedStabilityDetails ? 'Hide runtime details' : 'Show runtime details'}
                        </button>
                      </div>
                    </div>

                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, minmax(0, 1fr))', gap: '0.75rem' }}>
                      {[
                        { value: 'auto', title: 'Auto', description: 'Device-aware default' },
                        { value: 'normal', title: 'Normal', description: 'Fastest standard run' },
                        { value: 'safer', title: 'Safer', description: 'Lower pressure, still capable' },
                        { value: 'safest', title: 'Safest', description: 'Rescue mode for risky states' },
                      ].map((mode) => (
                        <button
                          key={mode.value}
                          type="button"
                          onClick={() => saveSettings({ stabilityMode: mode.value as Settings['stabilityMode'] })}
                          style={{
                            padding: '0.9rem',
                            background: settings.stabilityMode === mode.value ? 'var(--color-accent-subtle)' : 'var(--color-card)',
                            border: settings.stabilityMode === mode.value ? '2px solid var(--color-accent)' : '1px solid var(--color-card-border)',
                            borderRadius: 'var(--radius-md)',
                            textAlign: 'left',
                            cursor: 'pointer',
                            color: 'var(--color-text)',
                            boxShadow: settings.stabilityMode === mode.value ? 'var(--shadow-sm)' : 'none'
                          }}
                        >
                          <div style={{ fontWeight: 600, fontSize: '0.9rem', marginBottom: '4px' }}>{mode.title}</div>
                          <div style={{ fontSize: '0.75rem', color: 'var(--color-text-muted)', lineHeight: '1.4' }}>{mode.description}</div>
                        </button>
                      ))}
                    </div>

                    <div style={{
                      marginTop: '1rem',
                      padding: '0.9rem 1rem',
                      background: 'var(--color-card-hover)',
                      borderRadius: 'var(--radius-md)',
                      border: '1px solid var(--color-card-border)',
                      fontSize: '0.8rem',
                      color: 'var(--color-text-muted)',
                      lineHeight: '1.6'
                    }}>
                      LocalScribe uses one shared Stability Mode system across devices. `Auto` chooses between Normal, Safer, and Safest using the current hardware snapshot, free memory, and prior device history.
                    </div>

                    {modelSettingsStore.effectiveRuntimeLimits.deviceClass === 'mac-light' && (
                      <div style={{
                        marginTop: '1rem',
                        padding: '1rem',
                        background: settings.allowLargeContextOnLightMac ? 'var(--color-accent-subtle)' : 'var(--color-card)',
                        borderRadius: 'var(--radius-md)',
                        border: settings.allowLargeContextOnLightMac ? '1px solid var(--color-accent)' : '1px solid var(--color-card-border)',
                      }}>
                        <label style={{ display: 'flex', gap: '0.85rem', alignItems: 'flex-start', cursor: 'pointer' }}>
                          <input
                            type="checkbox"
                            checked={settings.allowLargeContextOnLightMac === true}
                            onChange={(e) => void saveSettings({ allowLargeContextOnLightMac: e.target.checked })}
                            style={{ marginTop: '0.2rem' }}
                          />
                          <div>
                            <div style={{ fontWeight: 600, fontSize: '0.9rem', color: 'var(--color-text)' }}>
                              Larger Report Context for 8 GB Macs
                            </div>
                            <div style={{ marginTop: '0.3rem', fontSize: '0.8rem', color: 'var(--color-text-muted)', lineHeight: '1.55' }}>
                              Keeps more source material available for big reports on this Mac when Normal or Auto can handle it. This does not raise the output-length cap, and it may increase first-token time on longer runs.
                            </div>
                          </div>
                        </label>
                      </div>
                    )}

                    {showAdvancedStabilityDetails && (
                      <div style={{ marginTop: '1rem', display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: '0.75rem' }}>
                        <div style={{ padding: '0.85rem', background: 'var(--color-card)', borderRadius: 'var(--radius-md)', border: '1px solid var(--color-card-border)' }}>
                          <div style={{ fontSize: '0.72rem', color: 'var(--color-text-muted)', textTransform: 'uppercase', letterSpacing: '0.04em' }}>Effective Context Cap</div>
                          <div style={{ fontWeight: 600 }}>{displayedContextCapTokens.toLocaleString()} tokens</div>
                        </div>
                        <div style={{ padding: '0.85rem', background: 'var(--color-card)', borderRadius: 'var(--radius-md)', border: '1px solid var(--color-card-border)' }}>
                          <div style={{ fontSize: '0.72rem', color: 'var(--color-text-muted)', textTransform: 'uppercase', letterSpacing: '0.04em' }}>Effective Output Cap</div>
                          <div style={{ fontWeight: 600 }}>{displayedOutputCapTokens.toLocaleString()} tokens</div>
                        </div>
                        <div style={{ padding: '0.85rem', background: 'var(--color-card)', borderRadius: 'var(--radius-md)', border: '1px solid var(--color-card-border)' }}>
                          <div style={{ fontSize: '0.72rem', color: 'var(--color-text-muted)', textTransform: 'uppercase', letterSpacing: '0.04em' }}>Thread Cap</div>
                          <div style={{ fontWeight: 600 }}>{displayedThreadCap}</div>
                        </div>
                        <div style={{ padding: '0.85rem', background: 'var(--color-card)', borderRadius: 'var(--radius-md)', border: '1px solid var(--color-card-border)' }}>
                          <div style={{ fontSize: '0.72rem', color: 'var(--color-text-muted)', textTransform: 'uppercase', letterSpacing: '0.04em' }}>GPU Layer Cap</div>
                          <div style={{ fontWeight: 600 }}>{displayedGpuLayerCap}</div>
                        </div>
                        <div style={{ padding: '0.85rem', background: 'var(--color-card)', borderRadius: 'var(--radius-md)', border: '1px solid var(--color-card-border)' }}>
                          <div style={{ fontSize: '0.72rem', color: 'var(--color-text-muted)', textTransform: 'uppercase', letterSpacing: '0.04em' }}>Source Budget</div>
                          <div style={{ fontWeight: 600 }}>{displayedSourceBudgetTokens.toLocaleString()} tokens</div>
                        </div>
                      </div>
                    )}

                    {showAdvancedStabilityDetails && displayedStabilityReasons.length > 0 && settings.stabilityMode === 'auto' && (
                      <div style={{
                        marginTop: '1rem',
                        padding: '1rem',
                        background: 'var(--color-card-hover)',
                        borderRadius: 'var(--radius-md)',
                        border: '1px solid var(--color-card-border)'
                      }}>
                        <div style={{ fontWeight: 600, fontSize: '0.88rem', marginBottom: '8px' }}>Why this mode was chosen</div>
                        <div style={{ display: 'flex', flexDirection: 'column', gap: '6px', fontSize: '0.8rem', color: 'var(--color-text-muted)' }}>
                          {displayedStabilityReasons.map((reason) => (
                            <div key={reason}>• {reason}</div>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>

                </div>
              </div>
            </div>

            {/* System Diagnostics Section */}
            <div className="setting-group" style={{ marginBottom: '2.5rem' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '1.25rem' }}>
                <div>
                  <h4 style={{ fontSize: '1rem', fontWeight: 500, margin: 0 }}>Hardware Information</h4>
                  {hardwareScanStatus && (
                    <div style={{ marginTop: '4px', fontSize: '0.8rem', color: 'var(--color-text-muted)' }}>
                      {hardwareScanStatus}
                    </div>
                  )}
                </div>
                <button
                  className="r-button btn-sm"
                  onClick={() => void runHardwareRescan()}
                  disabled={fetchingGpus}
                >
                  <span style={{ marginRight: '6px', display: 'inline-flex' }}><Icon name="refresh-cw" size={12} className={fetchingGpus ? 'spin' : ''} /></span>
                  {fetchingGpus ? 'Scanning...' : 'Re-scan Hardware'}
                </button>
              </div>

              <div style={{
                padding: '1.25rem',
                background: 'var(--color-bg-secondary)',
                border: '1px solid var(--color-border)',
                borderRadius: 'var(--radius-lg)'
              }}>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: '1.25rem' }}>
                  <div>
                    <div style={{ fontSize: '0.75rem', color: 'var(--color-text-muted)', textTransform: 'uppercase', letterSpacing: '0.04em', marginBottom: '4px' }}>Active Configuration</div>
                    <div style={{ fontWeight: 500, fontSize: '0.95rem' }}>
                      {settings.processingEngine === 'auto'
                        ? `${getDeviceProfile()} (Auto)`
                        : settings.processingEngine === 'cpu'
                          ? 'Processor Only (CPU)'
                          : (gpuDevices.find(d => d.id === settings.selectedGpuDevice)?.name || 'Custom GPU')}
                    </div>
                  </div>
                  <div>
                    <div style={{ fontSize: '0.75rem', color: 'var(--color-text-muted)', textTransform: 'uppercase', letterSpacing: '0.04em', marginBottom: '4px' }}>Active Runner</div>
                    <div style={{ fontWeight: 500, fontSize: '0.95rem' }}>
                      {settings.processingEngine === 'auto' ? 'Auto-detected' : settings.processingEngine === 'gpu' ? 'Graphics Card (Manual)' : 'Processor Only (Manual)'}
                    </div>
                  </div>
                  <div>
                    <div style={{ fontSize: '0.75rem', color: 'var(--color-text-muted)', textTransform: 'uppercase', letterSpacing: '0.04em', marginBottom: '4px' }}>Effective Stability</div>
                    <div style={{ fontWeight: 500, fontSize: '0.95rem' }}>
                      {settings.stabilityMode === 'auto'
                        ? `Auto -> ${displayedStabilityModeLabel}`
                        : (settings.stabilityMode === 'safest' ? 'Safest' : settings.stabilityMode === 'safer' ? 'Safer' : settings.stabilityMode === 'normal' ? 'Normal' : 'Auto')}
                    </div>
                  </div>
                  <div>
                    <div style={{ fontSize: '0.75rem', color: 'var(--color-text-muted)', textTransform: 'uppercase', letterSpacing: '0.04em', marginBottom: '4px' }}>GPU Layer Policy</div>
                    <div style={{ fontWeight: 500, fontSize: '0.95rem' }}>
                      {modelSettingsStore.hasGpuLayersOverride
                        ? (modelSettingsStore.gpuLayers === -1 ? 'Manual: Full/Auto' : modelSettingsStore.gpuLayers === 0 ? 'Manual: Disabled' : `Manual: ${modelSettingsStore.gpuLayers} layers`)
                        : (modelSettingsStore.gpuLayers === -1 ? 'Automatic (Model-Aware)' : modelSettingsStore.gpuLayers === 0 ? 'Disabled' : `${modelSettingsStore.gpuLayers} layers`)}
                    </div>
                  </div>
                </div>
                <div style={{ marginTop: '1rem', paddingTop: '1rem', borderTop: '1px solid var(--color-border)' }}>
                  <button className="r-button btn-sm" onClick={handleDeviceCheck}>
                    <span style={{ marginRight: '6px', display: 'inline-flex' }}><Icon name="activity" size={12} /></span>
                    View Hardware Details
                  </button>
                </div>
              </div>
            </div>
          </div>
        );

      case 'updates':
        return (
          <div className="tab-content">
            <div className="setting-group" style={{ marginBottom: '2.5rem' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '1.25rem' }}>
                <h4 style={{ fontSize: '1rem', fontWeight: 500, margin: 0 }}>Application Updates</h4>
                <div style={{ fontSize: '0.85rem', color: 'var(--color-text-muted)', fontWeight: 500 }}>
                  CURRENT VERSION: <span style={{ color: 'var(--color-accent)' }}>v{appVersion}</span>
                </div>
              </div>

              <div style={{
                padding: '1.5rem',
                background: 'var(--color-bg-secondary)',
                borderRadius: 'var(--radius-xl)',
                border: '1px solid var(--color-border)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: '2rem'
              }}>
                <div style={{ flex: 1 }}>
                  <div style={{ fontWeight: 600, fontSize: '1.05rem', marginBottom: '4px' }}>Keep LocalScribe up to date</div>
                  <p style={{ margin: 0, fontSize: '0.875rem', color: 'var(--color-text-muted)', lineHeight: '1.5' }}>
                    {updatePlatform === 'Windows'
                      ? 'Windows updates are delivered through the Microsoft Store.'
                      : 'Stay on the latest version for the best performance and fixes.'}
                  </p>
                  {updatePlatform !== 'Windows' && (
                    <label style={{ display: 'inline-flex', alignItems: 'center', gap: '8px', marginTop: '12px', fontSize: '0.85rem', color: 'var(--color-text-muted)', cursor: 'pointer' }}>
                      <input
                        type="checkbox"
                        checked={Boolean(settings.autoCheckUpdates)}
                        onChange={(e) => {
                          void saveSettings({ autoCheckUpdates: e.target.checked });
                        }}
                      />
                      Check automatically on app launch
                    </label>
                  )}
                </div>
                {updatePlatform !== 'Windows' && (
                  <button
                    className="r-button primary settings-update-button"
                    onClick={checkForUpdates}
                    disabled={updateCheckStatus === 'checking'}
                    style={{ minWidth: '180px' }}
                  >
                    <span className="settings-update-button__content">
                      <span style={{ display: 'inline-flex' }}><Icon name="refresh-cw" size={16} /></span>
                      <span>{updateCheckStatus === 'checking' ? 'Checking...' : 'Check for Updates'}</span>
                      {updateCheckStatus === 'checking' && <span className="loading-spinner settings-update-button__spinner" />}
                    </span>
                  </button>
                )}
                {updatePlatform === 'Windows' && (
                  <button
                    className="r-button primary"
                    onClick={openMicrosoftStoreUpdates}
                    style={{ minWidth: '240px' }}
                  >
                    <span style={{ marginRight: '8px', display: 'inline-flex' }}><Icon name="external-link" size={16} /></span>
                    Open LocalScribe in Microsoft Store
                  </button>
                )}
              </div>
              {updateMessage && (
                <div style={{ marginTop: '1.25rem' }}>
                  <div className={`update-status ${updateCheckStatus}`}>
                    <span style={{ display: 'inline-flex' }}>
                      <Icon
                        name={updateCheckStatus === 'success' ? 'check-circle' : updateCheckStatus === 'checking' ? 'refresh-cw' : 'alert-triangle'}
                        size={18}
                      />
                    </span>
                    {updateMessage}
                  </div>
                  {updateCheckStatus === 'error' && updatePlatform !== 'Windows' && (
                    <div style={{ marginTop: '0.75rem', display: 'flex', justifyContent: 'flex-start' }}>
                      <button
                        type="button"
                        className="r-button secondary"
                        onClick={() => {
                          void openManualDownloadPage();
                        }}
                      >
                        <span style={{ display: 'inline-flex' }}><Icon name="external-link" size={16} /></span>
                        <span>Download Latest Version</span>
                      </button>
                    </div>
                  )}
                  {updateCheckStatus === 'error' && updatePlatform !== 'Windows' && (
                    <div style={{ marginTop: '0.6rem', fontSize: '0.82rem', color: 'var(--color-text-muted)', lineHeight: '1.45' }}>
                      Updating LocalScribe will not remove your custom templates or settings.
                    </div>
                  )}
                </div>
              )}
              {updatePlatform !== 'Windows' && availableUpdate && (
                <div style={{
                  marginTop: '0.85rem',
                  padding: '1rem 1.25rem',
                  borderRadius: 'var(--radius-lg)',
                  border: '1px solid var(--color-border)',
                  background: 'var(--color-bg-secondary)',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: '1rem'
                }}>
                  <div style={{ minWidth: 0 }}>
                    <div style={{ fontWeight: 600, fontSize: '0.95rem' }}>
                      {`Update ${availableUpdate.version} is available`}
                    </div>
                    {availableUpdate.release_notes_url && (
                      <div style={{
                        marginTop: '0.35rem',
                        fontSize: '0.82rem',
                        color: 'var(--color-text-muted)',
                        lineHeight: '1.45',
                        whiteSpace: 'pre-wrap'
                      }}>
                        {availableUpdate.release_notes_url}
                      </div>
                    )}
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', flexShrink: 0 }}>
                    {availableUpdate.release_notes_url && (
                      <button
                        className="r-button secondary"
                        onClick={openAvailableReleaseNotes}
                        style={{ minWidth: '160px' }}
                      >
                        <span style={{ display: 'inline-flex' }}><Icon name="external-link" size={16} /></span>
                        <span>View Release Notes</span>
                      </button>
                    )}
                    <button
                      className="r-button primary settings-update-button"
                      onClick={openAvailableDownload}
                      style={{ minWidth: '160px' }}
                    >
                      <span className="settings-update-button__content">
                        <span style={{ display: 'inline-flex' }}><Icon name="download-cloud" size={16} /></span>
                        <span>Download Update</span>
                      </span>
                    </button>
                  </div>
                </div>
              )}
            </div>
          </div>
        );

      case 'troubleshoot':
        return (
          <div className="tab-content">
            {/* System Status Overview */}
            <div className="setting-group" style={{ marginBottom: '2.5rem' }}>
              <div style={{ marginBottom: '1.25rem' }}>
                <div>
                  <h4 style={{ fontSize: '1rem', fontWeight: 600, margin: 0 }}>System Health</h4>
                  <div style={{ marginTop: '4px', fontSize: '0.82rem', color: 'var(--color-text-muted)' }}>
                    Run diagnosis to check engine, model, GPU, export, and audio. It won&apos;t change settings unless you run a recommended action.
                  </div>
                </div>
                <button
                  className="r-button primary"
                  disabled={runningGuidedDiagnosis}
                  onClick={runGuidedTroubleshooting}
                  style={{ marginTop: '0.75rem', minWidth: '170px', fontWeight: 500 }}
                >
                  <span style={{ marginRight: '6px', display: 'inline-flex' }}>
                    <Icon name="activity" size={14} />
                  </span>
                  {runningGuidedDiagnosis ? 'Running Diagnosis...' : 'Run Full Diagnosis'}
                </button>
              </div>

              <div style={{
                marginBottom: '1.25rem',
                padding: '1.25rem 1.5rem',
                borderRadius: 'var(--radius-lg)',
                border: '1px solid var(--color-border)',
                background: 'var(--color-bg-secondary)',
                boxShadow: '0 2px 8px rgba(0,0,0,0.02)'
              }}>
                <div style={{ fontSize: '0.7rem', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.1em', color: 'var(--color-accent)', marginBottom: '0.75rem' }}>
                  Diagnostic Summary
                </div>
                {guidedDiagnosis ? (
                  <>
                    <div style={{ fontWeight: 600, fontSize: '1rem', marginBottom: '1rem', color: 'var(--color-text)', lineHeight: '1.5' }}>
                      {guidedDiagnosis.summary}
                    </div>
                    {guidedDiagnosis.recommendations.length > 0 && (
                      <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
                        {guidedDiagnosis.recommendations.slice(0, 3).map((recommendation, idx) => (
                          <div key={`${recommendation.actionId}-${idx}`} style={{
                            display: 'flex',
                            justifyContent: 'space-between',
                            gap: '1.5rem',
                            alignItems: 'center',
                            padding: '0.75rem 0',
                            borderTop: idx > 0 ? '1px solid var(--color-border)' : 'none'
                          }}>
                            <div style={{ minWidth: 0, flex: 1 }}>
                              <div style={{ fontSize: '0.9rem', fontWeight: 600, color: 'var(--color-text)' }}>{recommendation.label}</div>
                              <div style={{ fontSize: '0.82rem', color: 'var(--color-text-muted)', marginTop: '2px', lineHeight: '1.4' }}>{recommendation.reason}</div>
                            </div>
                            <button
                              className="r-button secondary"
                              style={{ minWidth: '94px', padding: '6px 16px' }}
                              disabled={troubleshootLoading === recommendation.actionId}
                              onClick={() => {
                                setTroubleshootConfirm({
                                  isOpen: true,
                                  title: recommendation.label,
                                  message: `${recommendation.reason}\n\nDo you want to run this action?`,
                                  confirmText: 'Run',
                                  variant: 'info',
                                onConfirm: async () => {
                                  setTroubleshootLoading(recommendation.actionId);
                                  try {
                                    const result = await executeTroubleshootingAction(recommendation.actionId);
                                    setTroubleshootInfo({
                                      isOpen: true,
                                      title: result.healthy ? 'Action Completed' : 'Action Could Not Fix Issue',
                                      message: result.message,
                                      variant: result.healthy ? 'success' : 'warning'
                                    });
                                    // Refresh summary/cards immediately so repaired issues clear without a manual rerun.
                                    await refreshTroubleshootingSnapshot();
                                  } finally {
                                    setTroubleshootLoading(null);
                                  }
                                }
                                });
                              }}
                            >
                              {troubleshootLoading === recommendation.actionId ? 'Running...' : 'Run Action'}
                            </button>
                          </div>
                        ))}
                      </div>
                    )}
                  </>
                ) : (
                  <div style={{ fontSize: '0.88rem', color: 'var(--color-text-muted)', lineHeight: '1.5' }}>
                    Run Full Diagnosis to generate a summary and recommended fixes.
                  </div>
                )}
              </div>

              {/* Bucket Status Grid */}
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(180px, 1fr))', gap: '0.75rem', marginBottom: '1rem' }}>
                {[
                  { id: 'engine', label: 'AI Engine', icon: 'terminal' },
                  { id: 'model', label: 'Model File', icon: 'cpu' },
                  { id: 'gpu', label: 'Hardware/GPU', icon: 'zap' },
                  { id: 'export', label: 'Export Service', icon: 'download' },
                  { id: 'audio', label: 'Audio/Dictation', icon: 'mic' },
                ].map(bucket => (
                  (() => {
                    const status = troubleshootingStore.getBucketStatus(bucket.id as any);
                    const color = status.health === 'error'
                      ? 'var(--color-error)'
                      : status.health === 'warning'
                        ? 'var(--color-warning)'
                        : status.health === 'unknown'
                          ? 'var(--color-text-muted)'
                          : '#22c55e';
                    const label = status.health === 'error'
                      ? 'Error'
                      : status.health === 'warning'
                        ? 'Warning'
                        : status.health === 'unknown'
                          ? 'Unknown'
                          : 'Healthy';
                    const eventCode = status.lastEvent?.code;
                    const codeLabel = getCompactStatusCodeLabel(eventCode);
                    return (
                      <div
                        key={bucket.id}
                        style={{
                          padding: '0.875rem 1rem',
                          background: 'var(--color-bg-secondary)',
                          borderRadius: 'var(--radius-lg)',
                          border: `1px solid ${color}`,
                          display: 'flex',
                          alignItems: 'center',
                          gap: '0.875rem',
                          boxShadow: '0 2px 4px rgba(0,0,0,0.04)'
                        }}
                      >
                        <div style={{
                          width: '32px',
                          height: '32px',
                          borderRadius: 'var(--radius-md)',
                          background: `rgba(${status.health === 'error' ? '239, 68, 68' : status.health === 'warning' ? '245, 158, 11' : status.health === 'healthy' ? '34, 197, 94' : '100, 100, 100'}, 0.1)`,
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          flexShrink: 0
                        }}>
                          <span style={{ color, display: 'flex' }}>
                            <Icon name={bucket.icon as any} size={16} />
                          </span>
                        </div>
                        <div style={{ minWidth: 0 }}>
                          <div style={{ fontWeight: 500, fontSize: '0.9rem' }}>{bucket.label}</div>
                          <div
                            style={{
                              fontSize: '0.75rem',
                              color,
                              fontWeight: 500,
                              whiteSpace: 'nowrap',
                              overflow: 'hidden',
                              textOverflow: 'ellipsis',
                              maxWidth: '170px'
                            }}
                            title={eventCode && status.health !== 'healthy'
                              ? `${status.health === 'unknown' ? 'Not checked' : label} - ${eventCode}`
                              : (status.health === 'unknown' ? 'Not checked' : label)}
                          >
                            {status.health === 'unknown' ? 'Not checked' : label}
                            {eventCode && status.health !== 'healthy' ? ` - ${codeLabel}` : ''}
                          </div>
                        </div>
                      </div>
                    );
                  })()
                ))}
              </div>

              {recentGpuCorruptionEvent && (
                <div style={{
                  marginBottom: '1.5rem',
                  padding: '1.25rem 1.5rem',
                  borderRadius: 'var(--radius-lg)',
                  border: '1px solid var(--color-warning)',
                  background: 'rgba(245, 158, 11, 0.04)',
                  boxShadow: '0 2px 8px rgba(0,0,0,0.02)'
                }}>
                  <div style={{ fontSize: '0.7rem', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.1em', color: 'var(--color-warning)', marginBottom: '0.75rem' }}>
                    Last Detected Processing Issue
                  </div>
                  <div style={{
                    display: 'grid',
                    gridTemplateColumns: 'repeat(auto-fit, minmax(140px, 1fr))',
                    gap: '0.75rem',
                    fontSize: '0.84rem'
                  }}>
                    <div><span style={{ color: 'var(--color-text-muted)', fontSize: '0.75rem' }}>Detected</span><div style={{ fontWeight: 500 }}>{new Date(recentGpuCorruptionEvent.timestamp).toLocaleString([], { dateStyle: 'short', timeStyle: 'short' })}</div></div>
                    <div><span style={{ color: 'var(--color-text-muted)', fontSize: '0.75rem' }}>Active Model</span><div style={{ fontWeight: 500 }}>{String((recentGpuCorruptionEvent.metadata as any)?.model || 'unknown')}</div></div>
                    <div><span style={{ color: 'var(--color-text-muted)', fontSize: '0.75rem' }}>Engine Mode</span><div style={{ fontWeight: 500 }}>{String((recentGpuCorruptionEvent.metadata as any)?.backend || 'unknown')}</div></div>
                    <div><span style={{ color: 'var(--color-text-muted)', fontSize: '0.75rem' }}>GPU Layers</span><div style={{ fontWeight: 500 }}>{String((recentGpuCorruptionEvent.metadata as any)?.nGpuLayersArg ?? 'unknown')}</div></div>
                  </div>
                </div>
              )}

              {/* Recent Activity / Undo Bar */}
              {troubleshootingStore.lastAction && (
                <div style={{ marginBottom: '2rem' }}>
                  <div style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    padding: '1.25rem 1.75rem',
                    background: 'var(--color-bg-secondary)',
                    borderRadius: 'var(--radius-lg)',
                    border: '1px solid var(--color-border)',
                    borderLeft: '4px solid var(--color-accent)',
                    boxShadow: '0 4px 12px rgba(0,0,0,0.04)',
                    animation: 'fadeIn 0.4s ease-out'
                  }}>
                    <div style={{ flex: 1 }}>
                      <div style={{ fontSize: '0.7rem', color: 'var(--color-accent)', textTransform: 'uppercase', letterSpacing: '0.1em', marginBottom: '6px', fontWeight: 700 }}>
                        Most Recent Action
                      </div>
                      <div style={{ fontWeight: 600, fontSize: '1rem', display: 'flex', alignItems: 'center', gap: '10px', color: 'var(--color-text)' }}>
                        <span style={{ color: troubleshootingStore.lastAction.status === 'failed' ? 'var(--color-error)' : 'var(--color-accent)', display: 'inline-flex' }}>
                          <Icon name={troubleshootingStore.lastAction.status === 'failed' ? 'alert-triangle' : 'check-circle-2'} size={18} />
                        </span>
                        {troubleshootingStore.lastAction.label}
                        <span style={{ fontSize: '0.8rem', color: 'var(--color-text-muted)', fontWeight: 400 }}>
                          • {new Date(troubleshootingStore.lastAction.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                        </span>
                      </div>
                      {troubleshootingStore.lastAction.status === 'undone' && (
                        <div style={{ marginTop: '8px', fontSize: '0.85rem', color: '#10b981', fontWeight: 500, display: 'flex', alignItems: 'center', gap: '6px' }}>
                          <Icon name="rotate-ccw" size={12} />
                          Action reverted successfully.
                        </div>
                      )}
                      {troubleshootingStore.lastAction.status === 'failed' && (
                        <div style={{ marginTop: '8px', fontSize: '0.85rem', color: 'var(--color-error)', fontWeight: 500 }}>
                          {troubleshootingStore.lastAction.actualState || 'This action could not be completed.'}
                        </div>
                      )}
                    </div>
                    {troubleshootingStore.lastAction.undoable && troubleshootingStore.lastAction.status === 'applied' && (
                      <button
                        className="r-button secondary btn-sm"
                        style={{
                          padding: '10px 24px',
                          fontSize: '0.875rem',
                          fontWeight: 600,
                          borderRadius: 'var(--radius-md)'
                        }}
                        onClick={undoLastTroubleshootingAction}
                      >
                        Undo Changes
                      </button>
                    )}
                  </div>
                </div>
              )}
            </div>

            {/* Quick Fixes Section */}
            <div className="setting-group" style={{ marginBottom: '2.5rem' }}>
              <h4 style={{ fontSize: '1rem', fontWeight: 500, marginBottom: '0.5rem' }}>Recommended Actions</h4>
              <p className="text-muted" style={{ marginBottom: '1.25rem', fontSize: '0.875rem' }}>
                Apply these after running diagnosis. Start with the top recommendation in the summary above.
              </p>

              <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
                {/* Repair Audit Log */}
                <div className="troubleshoot-row" style={{ padding: '1rem 1.25rem', background: 'var(--color-bg-secondary)', border: '1px solid var(--color-border)', borderRadius: 'var(--radius-lg)', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <div style={{ flex: 1 }}>
                    <div style={{ fontWeight: 500, fontSize: '0.95rem', display: 'flex', alignItems: 'center', gap: '6px' }}>
                      Repair Audit Log
                    </div>
                    <div style={{ fontSize: '0.85rem', color: 'var(--color-text-muted)', marginTop: '2px' }}>
                      Re-runs auto-unlock and integrity checks when audit log access fails.
                    </div>
                  </div>
                  <button
                    className="r-button"
                    style={{ minWidth: '100px' }}
                    disabled={troubleshootLoading === 'audit_log_repair'}
                    onClick={async () => {
                      setTroubleshootLoading('audit_log_repair');
                      try {
                        const result = await runAuditLogSelfRepair();
                        setTroubleshootInfo({
                          isOpen: true,
                          title: result.healthy ? 'Audit Log Repaired' : 'Audit Repair Incomplete',
                          message: result.message,
                          variant: result.healthy ? 'success' : 'warning'
                        });
                        setActiveTab('privacy');
                      } finally {
                        setTroubleshootLoading(null);
                      }
                    }}
                  >
                    {troubleshootLoading === 'audit_log_repair' ? 'Repairing...' : 'Repair'}
                  </button>
                </div>

                {/* Restart Engine */}
                <div className="troubleshoot-row" style={{ padding: '1rem 1.25rem', background: 'var(--color-bg-secondary)', border: '1px solid var(--color-border)', borderRadius: 'var(--radius-lg)', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <div style={{ flex: 1 }}>
                    <div style={{ fontWeight: 500, fontSize: '0.95rem', display: 'flex', alignItems: 'center', gap: '6px' }}>
                      Restart AI Engine
                      <button
                        type="button"
                        style={{ background: 'none', border: 'none', padding: 0, cursor: 'pointer', color: 'var(--color-text-muted)', display: 'flex' }}
                        onClick={(e) => { e.stopPropagation(); showActionHelp('engine_restart'); }}
                        title="Learn more about this action"
                      >
                        <Icon name="info" size={14} />
                      </button>
                    </div>
                    <div style={{ fontSize: '0.85rem', color: 'var(--color-text-muted)', marginTop: '2px' }}>
                      Restarts the local native inference engine. Fixes most "stuck" generation errors.
                    </div>
                  </div>
                  <button
                    className="r-button"
                    style={{ minWidth: '100px' }}
                    disabled={troubleshootLoading === 'engine_restart'}
                    onClick={() => {
                      setTroubleshootConfirm({
                        isOpen: true,
                        title: 'Restart AI Engine',
                        message: 'Any in-progress generation will be cancelled. The engine will reload the current model.',
                        confirmText: 'Restart',
                        variant: 'warning',
                        onConfirm: async () => {
                          setTroubleshootLoading('engine_restart');
                          try {
                            const { diagnosticService } = await import('../services/diagnosticService');
                            const result = await diagnosticService.restartEngine();
                            setTroubleshootInfo({
                              isOpen: true,
                              title: result.healthy ? 'Engine Restarted' : 'Restart Failed',
                              message: result.message,
                              variant: result.healthy ? 'success' : 'error'
                            });
                            await refreshTroubleshootingSnapshot();
                          } finally {
                            setTroubleshootLoading(null);
                          }
                        }
                      });
                    }}
                  >
                    {troubleshootLoading === 'engine_restart' ? 'Restarting...' : 'Restart'}
                  </button>
                </div>

                {/* Reconnect Attachments Service */}
                <div className="troubleshoot-row" style={{ padding: '1rem 1.25rem', background: 'var(--color-bg-secondary)', border: '1px solid var(--color-border)', borderRadius: 'var(--radius-lg)', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <div style={{ flex: 1 }}>
                    <div style={{ fontWeight: 500, fontSize: '0.95rem', display: 'flex', alignItems: 'center', gap: '6px' }}>
                      Reconnect Attachments Service
                      <button
                        type="button"
                        style={{ background: 'none', border: 'none', padding: 0, cursor: 'pointer', color: 'var(--color-text-muted)', display: 'flex' }}
                        onClick={(e) => { e.stopPropagation(); showActionHelp('attachments_reconnect'); }}
                        title="Learn more about this action"
                      >
                        <Icon name="info" size={14} />
                      </button>
                    </div>
                    <div style={{ fontSize: '0.85rem', color: 'var(--color-text-muted)', marginTop: '2px' }}>
                      Restarts the local attachments sidecar used for upload and extraction.
                    </div>
                  </div>
                  <button
                    className="r-button"
                    style={{ minWidth: '100px' }}
                    disabled={troubleshootLoading === 'attachments_reconnect'}
                    onClick={() => {
                      setTroubleshootConfirm({
                        isOpen: true,
                        title: 'Reconnect Attachments Service',
                        message: 'This will restart the local attachments service. Current uploads may need to be retried.',
                        confirmText: 'Reconnect',
                        variant: 'warning',
                        onConfirm: async () => {
                          setTroubleshootLoading('attachments_reconnect');
                          try {
                            const result = await executeTroubleshootingAction('attachments_reconnect');
                            setTroubleshootInfo({
                              isOpen: true,
                              title: result.healthy ? 'Attachments Service Reconnected' : 'Reconnect Failed',
                              message: result.message,
                              variant: result.healthy ? 'success' : 'error'
                            });
                            await refreshTroubleshootingSnapshot();
                          } finally {
                            setTroubleshootLoading(null);
                          }
                        }
                      });
                    }}
                  >
                    {troubleshootLoading === 'attachments_reconnect' ? 'Reconnecting...' : 'Reconnect'}
                  </button>
                </div>

                {/* Rescan Models */}
                <div className="troubleshoot-row" style={{ padding: '1rem 1.25rem', background: 'var(--color-bg-secondary)', border: '1px solid var(--color-border)', borderRadius: 'var(--radius-lg)', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <div style={{ flex: 1 }}>
                    <div style={{ fontWeight: 500, fontSize: '0.95rem', display: 'flex', alignItems: 'center', gap: '6px' }}>
                      Rescan Model Folders
                      <button
                        type="button"
                        style={{ background: 'none', border: 'none', padding: 0, cursor: 'pointer', color: 'var(--color-text-muted)', display: 'flex' }}
                        onClick={(e) => { e.stopPropagation(); showActionHelp('rescan_models'); }}
                        title="Learn more about this action"
                      >
                        <Icon name="info" size={14} />
                      </button>
                    </div>
                    <div style={{ fontSize: '0.85rem', color: 'var(--color-text-muted)', marginTop: '2px' }}>
                      Sync local LLM (.gguf) and STT model folders after downloads or manual changes.
                    </div>
                  </div>
                  <button
                    className="r-button"
                    style={{ minWidth: '100px' }}
                    disabled={troubleshootLoading === 'rescan_models'}
                    onClick={async () => {
                      setTroubleshootLoading('rescan_models');
                      try {
                        await modelSettingsStore.scanModels();
                        setTroubleshootInfo({
                          isOpen: true,
                          title: 'Models Rescanned',
                          message: `Found ${modelSettingsStore.availableModels.length} model(s). The library is up to date.`,
                          variant: 'success'
                        });
                        await refreshTroubleshootingSnapshot();
                      } finally {
                        setTroubleshootLoading(null);
                      }
                    }}
                  >
                    {troubleshootLoading === 'rescan_models' ? 'Scanning...' : 'Rescan'}
                  </button>
                </div>

                {/* Reduce GPU Usage */}
                <div className="troubleshoot-row" style={{ padding: '1rem 1.25rem', background: 'var(--color-bg-secondary)', border: '1px solid var(--color-border)', borderRadius: 'var(--radius-lg)', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <div style={{ flex: 1 }}>
                    <div style={{ fontWeight: 500, fontSize: '0.95rem', display: 'flex', alignItems: 'center', gap: '6px' }}>
                      Optimize GPU VRAM
                      <button
                        type="button"
                        style={{ background: 'none', border: 'none', padding: 0, cursor: 'pointer', color: 'var(--color-text-muted)', display: 'flex' }}
                        onClick={(e) => { e.stopPropagation(); showActionHelp('gpu_reduce'); }}
                        title="Learn more about this action"
                      >
                        <Icon name="info" size={14} />
                      </button>
                    </div>
                    <div style={{ fontSize: '0.85rem', color: 'var(--color-text-muted)', marginTop: '2px' }}>
                      Lower memory overhead to prevent crashes on older graphics cards.
                    </div>
                    {troubleshootingStore.undoState.previousGpuLayers !== undefined ? (
                      <button
                        className="r-button btn-sm"
                        style={{ background: 'transparent', border: 'none', color: 'var(--color-accent)', padding: 0, fontSize: '0.75rem', textDecoration: 'underline', minWidth: 'auto', display: 'flex', alignItems: 'center', gap: '4px', marginTop: '4px', fontWeight: 500 }}
                        onClick={async () => {
                          const { diagnosticService } = await import('../services/diagnosticService');
                          const result = await diagnosticService.undoGpuLayers();
                          if (!result.healthy) troubleshootingStore.markLastActionFailed(result.message);
                          setTroubleshootInfo({
                            isOpen: true,
                            title: result.healthy ? 'GPU Layers Restored' : 'Restore Failed',
                            message: result.message,
                            variant: result.healthy ? 'success' : 'error'
                          });
                          await refreshTroubleshootingSnapshot();
                        }}
                      >
                        <Icon name="rotate-ccw" size={12} />
                        Restore previous layers
                      </button>
                    ) : (
                      troubleshootingStore.lastAction?.id === 'gpu_reduce' && troubleshootingStore.lastAction.status === 'undone' && (
                        <div style={{ marginTop: '4px', fontSize: '0.75rem', color: '#22c55e', fontWeight: 500 }}>
                          Action undone. {troubleshootingStore.lastAction.actualState || ''}
                        </div>
                      )
                    )}
                  </div>
                  <button
                    className="r-button"
                    style={{ minWidth: '100px' }}
                    onClick={() => {
                      // Use actual model layer count instead of hardcoded 36
                      const modelLayers = modelSettingsStore.getCurrentModelLayerCount();
                      const currentLayers = modelSettingsStore.gpuLayers < 0 ? modelLayers : modelSettingsStore.gpuLayers;
                      const newLayers = Math.max(0, Math.floor(currentLayers * 0.5));
                      setTroubleshootConfirm({
                        isOpen: true,
                        title: 'Reduce GPU VRAM Usage',
                        message: `This will lower offloaded layers from ${currentLayers} to ${newLayers} (model has ${modelLayers} total layers). This may slow down generation but reduce crashes on older GPUs.`,
                        confirmText: 'Reduce',
                        variant: 'warning',
                        onConfirm: async () => {
                          const { diagnosticService } = await import('../services/diagnosticService');
                          const result = await diagnosticService.reduceGpuLayers(newLayers);
                          setTroubleshootInfo({
                            isOpen: true,
                            title: result.healthy ? 'GPU Layers Reduced' : 'Reduction Failed',
                            message: result.message,
                            variant: result.healthy ? 'success' : 'error'
                          });
                          await refreshTroubleshootingSnapshot();
                        }
                      });
                    }}
                  >
                    Reduce
                  </button>
                </div>

                {/* Fall Back to CPU */}
                <div className="troubleshoot-row" style={{ padding: '1rem 1.25rem', background: 'var(--color-bg-secondary)', border: '1px solid var(--color-border)', borderRadius: 'var(--radius-lg)', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <div style={{ flex: 1 }}>
                    <div style={{ fontWeight: 500, fontSize: '0.95rem', display: 'flex', alignItems: 'center', gap: '6px' }}>
                      Force Compatibility (CPU) Mode
                      <button
                        type="button"
                        style={{ background: 'none', border: 'none', padding: 0, cursor: 'pointer', color: 'var(--color-text-muted)', display: 'flex' }}
                        onClick={(e) => { e.stopPropagation(); showActionHelp('cpu_fallback'); }}
                        title="Learn more about this action"
                      >
                        <Icon name="info" size={14} />
                      </button>
                    </div>
                    <div style={{ fontSize: '0.85rem', color: 'var(--color-text-muted)', marginTop: '2px' }}>
                      Disables GPU acceleration. Slower, but guaranteed to stop GPU-specific crashes.
                    </div>
                    {troubleshootingStore.undoState.previousBackend ? (
                      <button
                        className="r-button btn-sm"
                        style={{ background: 'transparent', border: 'none', color: 'var(--color-accent)', padding: 0, fontSize: '0.75rem', textDecoration: 'underline', minWidth: 'auto', display: 'flex', alignItems: 'center', gap: '4px', marginTop: '4px', fontWeight: 500 }}
                        onClick={async () => {
                          const { diagnosticService } = await import('../services/diagnosticService');
                          const result = await diagnosticService.undoFallbackToCpu();
                          if (!result.healthy) troubleshootingStore.markLastActionFailed(result.message);
                          setTroubleshootInfo({
                            isOpen: true,
                            title: result.healthy ? 'GPU Restored' : 'Restore Failed',
                            message: result.message,
                            variant: result.healthy ? 'success' : 'error'
                          });
                          await refreshTroubleshootingSnapshot();
                        }}
                      >
                        <Icon name="rotate-ccw" size={12} />
                        Restore GPU Acceleration
                      </button>
                    ) : (
                      troubleshootingStore.lastAction?.id === 'cpu_fallback' && troubleshootingStore.lastAction.status === 'undone' && (
                        <div style={{ marginTop: '4px', fontSize: '0.75rem', color: '#22c55e', fontWeight: 500 }}>
                          Action undone. {troubleshootingStore.lastAction.actualState || ''}
                        </div>
                      )
                    )}
                  </div>
                  <button
                    className="r-button"
                    style={{ minWidth: '100px' }}
                    onClick={() => {
                      setTroubleshootConfirm({
                        isOpen: true,
                        title: 'Switch to CPU Mode',
                        message: 'This disables GPU acceleration entirely. Generation will be slower but more stable. This is recommended if you experience consistent crashes.',
                        confirmText: 'Use CPU Only',
                        variant: 'warning',
                        onConfirm: async () => {
                          const { diagnosticService } = await import('../services/diagnosticService');
                          const result = await diagnosticService.fallbackToCpu();
                          setTroubleshootInfo({
                            isOpen: true,
                            title: result.healthy ? 'CPU Mode Enabled' : 'Switch Failed',
                            message: result.message,
                            variant: result.healthy ? 'success' : 'error'
                          });
                          await refreshTroubleshootingSnapshot();
                        }
                      });
                    }}
                  >
                    Use CPU
                  </button>
                </div>

                {/* Repair Model */}
                <div className="troubleshoot-row" style={{ padding: '1rem 1.25rem', background: 'var(--color-bg-secondary)', border: '1px solid var(--color-border)', borderRadius: 'var(--radius-lg)', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <div style={{ flex: 1 }}>
                    <div style={{ fontWeight: 500, fontSize: '0.95rem', display: 'flex', alignItems: 'center', gap: '6px' }}>
                      Repair Model Configuration
                      <button
                        type="button"
                        style={{ background: 'none', border: 'none', padding: 0, cursor: 'pointer', color: 'var(--color-text-muted)', display: 'flex' }}
                        onClick={(e) => { e.stopPropagation(); showActionHelp('model_switch'); }}
                        title="Learn more about this action"
                      >
                        <Icon name="info" size={14} />
                      </button>
                    </div>
                    <div style={{ fontSize: '0.85rem', color: 'var(--color-text-muted)', marginTop: '2px' }}>
                      Checks for corruption or missing assets in your current active model.
                    </div>
                    {troubleshootingStore.undoState.previousModelPath ? (
                      <button
                        className="r-button btn-sm"
                        style={{ background: 'transparent', border: 'none', color: 'var(--color-accent)', padding: 0, fontSize: '0.75rem', textDecoration: 'underline', minWidth: 'auto', display: 'flex', alignItems: 'center', gap: '4px', marginTop: '4px', fontWeight: 500 }}
                        onClick={async () => {
                          const { diagnosticService } = await import('../services/diagnosticService');
                          const result = await diagnosticService.undoModelSwitch();
                          if (!result.healthy) troubleshootingStore.markLastActionFailed(result.message);
                          setTroubleshootInfo({
                            isOpen: true,
                            title: result.healthy ? 'Model Restored' : 'Restore Failed',
                            message: result.message,
                            variant: result.healthy ? 'success' : 'error'
                          });
                          await refreshTroubleshootingSnapshot();
                        }}
                      >
                        <Icon name="rotate-ccw" size={12} />
                        Restore previous model
                      </button>
                    ) : (
                      troubleshootingStore.lastAction?.id === 'model_switch' && troubleshootingStore.lastAction.status === 'undone' && (
                        <div style={{ marginTop: '4px', fontSize: '0.75rem', color: '#22c55e', fontWeight: 500 }}>
                          Action undone. {troubleshootingStore.lastAction.actualState || ''}
                        </div>
                      )
                    )}
                  </div>
                  <button
                    className="r-button"
                    style={{ minWidth: '100px' }}
                    onClick={() => {
                      setTroubleshootConfirm({
                        isOpen: true,
                        title: 'Repair Model Configuration',
                        message: 'We will validate your current model and help you pick a new one if needed.',
                        confirmText: 'Run Repair',
                        variant: 'info',
                        onConfirm: async () => {
                          const { diagnosticService } = await import('../services/diagnosticService');
                          const result = await diagnosticService.repairModel();
                          if (result.availableModels && result.availableModels.length > 0 && !result.healthy) {
                            const modelList = result.availableModels.map(m => m.name).join(', ');
                            // Show a second confirm to switch model
                            setTroubleshootConfirm({
                              isOpen: true,
                              title: 'Model Issue Detected',
                              message: `${result.message}\n\nAvailable models: ${modelList}\n\nWould you like to switch to a different model?`,
                              confirmText: 'Switch Model',
                              variant: 'warning',
                              onConfirm: async () => {
                                if (result.availableModels && result.availableModels[0]) {
                                  const switchResult = await diagnosticService.switchModel(result.availableModels[0].path);
                                  setTroubleshootInfo({
                                    isOpen: true,
                                    title: switchResult.healthy ? 'Model Switched' : 'Switch Failed',
                                    message: switchResult.message,
                                    variant: switchResult.healthy ? 'success' : 'error'
                                  });
                                  await refreshTroubleshootingSnapshot();
                                }
                              }
                            });
                          } else {
                            setTroubleshootInfo({
                              isOpen: true,
                              title: result.healthy ? 'Model Valid' : 'Model Issue',
                              message: result.message,
                              variant: result.healthy ? 'success' : 'warning'
                            });
                            await refreshTroubleshootingSnapshot();
                          }
                        }
                      });
                    }}
                  >
                    Repair
                  </button>
                </div>
              </div>
            </div>

            <div className="setting-group" style={{ marginBottom: '2.5rem' }}>
              <h4 style={{ fontSize: '1.1rem', fontWeight: 600, marginBottom: '0.4rem', color: 'var(--color-text)' }}>Advanced Diagnostics</h4>
              <p className="text-muted" style={{ marginBottom: '1.5rem', fontSize: '0.875rem', lineHeight: '1.4' }}>
                Secondary tools to verify system integrity and find hardware-specific issues.
              </p>

              <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
                {/* Export Doctor */}
                <div className="troubleshoot-row" style={{
                  padding: '1rem 1.25rem',
                  background: 'var(--color-bg-secondary)',
                  border: '1px solid var(--color-border)',
                  borderRadius: 'var(--radius-lg)',
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  boxShadow: '0 1px 2px rgba(0,0,0,0.02)'
                }}>
                  <div style={{ flex: 1, paddingRight: '1rem' }}>
                    <div style={{ fontWeight: 600, fontSize: '0.95rem', display: 'flex', alignItems: 'center', gap: '8px', color: 'var(--color-text)' }}>
                      Storage Path Check
                      <button
                        type="button"
                        className="icon-button-subtle"
                        style={{ padding: '2px', opacity: 0.6 }}
                        onClick={(e) => { e.stopPropagation(); showActionHelp('export_folder_change'); }}
                        title="What does this do?"
                      >
                        <Icon name="info" size={14} />
                      </button>
                    </div>
                    <div style={{ fontSize: '0.85rem', color: 'var(--color-text-muted)', marginTop: '4px', lineHeight: '1.5' }}>
                      Tests if your export folder is writable and fixes permission errors.
                    </div>
                    {troubleshootingStore.undoState.previousExportFolder && (
                      <button
                        className="r-button btn-sm"
                        style={{ background: 'transparent', border: 'none', color: 'var(--color-accent)', padding: 0, fontSize: '0.75rem', textDecoration: 'underline', minWidth: 'auto', display: 'flex', alignItems: 'center', gap: '4px', marginTop: '6px', fontWeight: 600 }}
                        onClick={async () => {
                          const { diagnosticService } = await import('../services/diagnosticService');
                          const result = await diagnosticService.undoExportFolderChange();
                          if ((result as any).restoredPath) {
                            await saveSettings({ exportPath: (result as any).restoredPath });
                          }
                          if (!result.healthy) troubleshootingStore.markLastActionFailed(result.message);
                          setTroubleshootInfo({
                            isOpen: true,
                            title: result.healthy ? 'Folder Restored' : 'Restore Failed',
                            message: result.message,
                            variant: result.healthy ? 'success' : 'error'
                          });
                          await refreshTroubleshootingSnapshot();
                        }}
                      >
                        <Icon name="rotate-ccw" size={12} />
                        Restore previous folder
                      </button>
                    )}
                  </div>
                  <button
                    className="r-button"
                    style={{ minWidth: '100px' }}
                    onClick={async () => {
                      const { diagnosticService } = await import('../services/diagnosticService');
                      const currentPath = settings.exportPath || '';
                      const result = await diagnosticService.exportDoctor(currentPath);
                      if (result.suggestedPath && result.suggestedPath !== currentPath) {
                        setTroubleshootConfirm({
                          isOpen: true,
                          title: 'Storage Path Issue',
                          message: `${result.message}\n\nWould you like to use ${result.suggestedPath} as your export folder?`,
                          confirmText: 'Use Suggested',
                          variant: 'warning',
                          onConfirm: async () => {
                            const setResult = await diagnosticService.setExportFolder(result.suggestedPath!, currentPath || undefined);
                            if (setResult.healthy) {
                              saveSettings({ exportPath: result.suggestedPath });
                            }
                            setTroubleshootInfo({
                              isOpen: true,
                              title: setResult.healthy ? 'Path Updated' : 'Update Failed',
                              message: setResult.message,
                              variant: setResult.healthy ? 'success' : 'error'
                            });
                            await refreshTroubleshootingSnapshot();
                          }
                        });
                      } else {
                        setTroubleshootInfo({
                          isOpen: true,
                          title: result.healthy ? 'Path Valid' : 'Path Check',
                          message: result.message,
                          variant: result.healthy ? 'success' : 'warning'
                        });
                        await refreshTroubleshootingSnapshot();
                      }
                    }}
                  >
                    Check
                  </button>
                </div>

                {/* Performance Diagnosis */}
                <div className="troubleshoot-row" style={{
                  padding: '1rem 1.25rem',
                  background: 'var(--color-bg-secondary)',
                  border: '1px solid var(--color-border)',
                  borderRadius: 'var(--radius-lg)',
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  boxShadow: '0 1px 2px rgba(0,0,0,0.02)'
                }}>
                  <div style={{ flex: 1, paddingRight: '1rem' }}>
                    <div style={{ fontWeight: 600, fontSize: '0.95rem', color: 'var(--color-text)' }}>Benchmark System</div>
                    <div style={{ fontSize: '0.85rem', color: 'var(--color-text-muted)', marginTop: '4px', lineHeight: '1.5' }}>
                      Tests generation speed to see if your hardware is performing as expected.
                    </div>
                  </div>
                  <button
                    className="r-button"
                    style={{ minWidth: '100px' }}
                    onClick={async () => {
                      const { diagnosticService } = await import('../services/diagnosticService');
                      const result = await diagnosticService.diagnosePerformance();
                      const details = result.suggestions && result.suggestions.length > 0
                        ? result.suggestions.map(s => `• ${s}`)
                        : undefined;
                      setTroubleshootInfo({
                        isOpen: true,
                        title: 'Benchmark Results',
                        message: result.message,
                        details,
                        variant: result.healthy ? 'success' : 'warning'
                      });
                    }}
                  >
                    Run
                  </button>
                </div>

                {/* Audio Diagnostics (Studio) */}
                <div className="troubleshoot-row" style={{
                  padding: '1rem 1.25rem',
                  background: 'var(--color-bg-secondary)',
                  border: '1px solid var(--color-border)',
                  borderRadius: 'var(--radius-lg)',
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  boxShadow: '0 1px 2px rgba(0,0,0,0.02)'
                }}>
                  <div style={{ flex: 1, paddingRight: '1rem' }}>
                    <div style={{ fontWeight: 600, fontSize: '0.95rem', display: 'flex', alignItems: 'center', gap: '8px', color: 'var(--color-text)' }}>
                      Test Microphone Setup
                      <button
                        type="button"
                        className="icon-button-subtle"
                        style={{ padding: '2px', opacity: 0.6 }}
                        onClick={(e) => { e.stopPropagation(); showActionHelp('mic_switch'); }}
                        title="What does this do?"
                      >
                        <Icon name="info" size={14} />
                      </button>
                      <span className="studio-tag" style={{ fontSize: '0.65rem', marginLeft: '4px', color: 'var(--color-accent)', fontWeight: 700, textTransform: 'uppercase', padding: '2px 6px', background: 'rgba(var(--color-accent-rgb, 59, 130, 246), 0.1)', borderRadius: '4px' }}>Studio</span>
                    </div>
                    <div style={{ fontSize: '0.85rem', color: 'var(--color-text-muted)', marginTop: '4px', lineHeight: '1.5' }}>
                      Verifies microphone access and tests input levels for dictated notes.
                    </div>
                    {troubleshootingStore.undoState.previousMicDeviceId && (
                      <button
                        className="r-button btn-sm"
                        style={{ background: 'transparent', border: 'none', color: 'var(--color-accent)', padding: 0, fontSize: '0.75rem', textDecoration: 'underline', minWidth: 'auto', display: 'flex', alignItems: 'center', gap: '4px', marginTop: '6px', fontWeight: 600 }}
                        onClick={async () => {
                          const { diagnosticService } = await import('../services/diagnosticService');
                          const result = await diagnosticService.undoMicrophoneSwitch();
                          if (!result.healthy) troubleshootingStore.markLastActionFailed(result.message);
                          setTroubleshootInfo({
                            isOpen: true,
                            title: 'Input Restored',
                            message: result.message,
                            variant: result.healthy ? 'success' : 'error'
                          });
                          await refreshTroubleshootingSnapshot();
                        }}
                      >
                        <Icon name="rotate-ccw" size={12} />
                        Restore previous microphone
                      </button>
                    )}
                  </div>
                  <button
                    className="r-button"
                    style={{ minWidth: '100px' }}
                    onClick={async () => {
                      const { diagnosticService } = await import('../services/diagnosticService');
                      const result = await diagnosticService.runAudioDiagnostics();
                      const details = result.devices && result.devices.length > 0
                        ? result.devices.map(d => `• ${d.name}${d.isDefault ? ' (default)' : ''}`)
                        : undefined;
                      setTroubleshootInfo({
                        isOpen: true,
                        title: 'Audio Check',
                        message: result.message,
                        details,
                        variant: result.healthy ? 'success' : 'warning'
                      });
                      await refreshTroubleshootingSnapshot();
                    }}
                  >
                    Test
                  </button>
                </div>

                {/* Dictation Model Reconnect (Studio) */}
                <div className="troubleshoot-row" style={{
                  padding: '1rem 1.25rem',
                  background: 'var(--color-bg-secondary)',
                  border: '1px solid var(--color-border)',
                  borderRadius: 'var(--radius-lg)',
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  boxShadow: '0 1px 2px rgba(0,0,0,0.02)'
                }}>
                  <div style={{ flex: 1, paddingRight: '1rem' }}>
                    <div style={{ fontWeight: 600, fontSize: '0.95rem', display: 'flex', alignItems: 'center', gap: '8px', color: 'var(--color-text)' }}>
                      Reset Dictation Connection
                      <span className="studio-tag" style={{ fontSize: '0.65rem', marginLeft: '4px', color: 'var(--color-accent)', fontWeight: 700, textTransform: 'uppercase', padding: '2px 6px', background: 'rgba(var(--color-accent-rgb, 59, 130, 246), 0.1)', borderRadius: '4px' }}>Studio</span>
                    </div>
                    <div style={{ fontSize: '0.85rem', color: 'var(--color-text-muted)', marginTop: '4px', lineHeight: '1.5' }}>
                      Refreshes the dictation service connection, verifies live/session models, and checks current runtime hints. Use if dictation suddenly stops or transcription fails.
                    </div>
                  </div>
                  <button
                    className="r-button"
                    style={{ minWidth: '100px' }}
                    onClick={async () => {
                      const { diagnosticService } = await import('../services/diagnosticService');
                      const result = await diagnosticService.reconnectSTTModels();
                      setTroubleshootInfo({
                        isOpen: true,
                        title: result.healthy ? 'Dictation Reset' : 'Reset Failed',
                        message: result.message,
                        variant: result.healthy ? 'success' : 'error'
                      });
                      await refreshTroubleshootingSnapshot();
                    }}
                  >
                    Reset
                  </button>
                </div>
              </div>
            </div>

            {/* Diagnostic Report Section */}
            <div className="setting-group" style={{
              padding: '1.5rem 1.75rem',
              background: 'var(--color-bg-muted)',
              borderRadius: 'var(--radius-xl)',
              border: '1px solid var(--color-border)',
              marginTop: '1rem'
            }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '12px', marginBottom: '0.75rem' }}>
                <div style={{
                  width: '32px',
                  height: '32px',
                  borderRadius: '50%',
                  background: 'rgba(var(--color-accent-rgb, 59, 130, 246), 0.1)',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  color: 'var(--color-accent)'
                }}>
                  <Icon name="file-text" size={16} />
                </div>
                <h4 style={{ fontSize: '1.1rem', margin: 0, fontWeight: 600, color: 'var(--color-text)' }}>System Diagnostic Report</h4>
              </div>

              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '2rem' }}>
                <p className="text-muted" style={{ margin: 0, fontSize: '0.9rem', lineHeight: '1.6', flex: 1 }}>
                  Generate a technical snapshot of your environment to help our team resolve complex issues.
                  This report includes system specs and performance logs, but <strong>never</strong> includes clinical text or patient data.
                </p>
                <button
                  className="r-button secondary"
                  style={{ minWidth: '160px', fontWeight: 600 }}
                  onClick={async () => {
                    const { diagnosticService } = await import('../services/diagnosticService');
                    const report = await diagnosticService.generateReport();
                    const path = await saveDialogWithPrivacyGuard({
                      defaultPath: `LocalScribe_Report_${new Date().toISOString().split('T')[0]}.json`,
                      filters: [{ name: 'JSON', extensions: ['json'] }]
                    });
                    if (path) {
                      await writeTextFile(path, JSON.stringify(report, null, 2));
                      setTroubleshootInfo({
                        isOpen: true,
                        title: 'Report Generated',
                        message: `Successfully saved to ${path}`,
                        variant: 'success'
                      });
                    }
                  }}
                >
                  Download Report
                </button>
              </div>
            </div>

            <div style={{ marginTop: '1.5rem', display: 'flex', alignItems: 'flex-start', gap: '10px' }}>
              <input
                id="persistent-logging"
                type="checkbox"
                checked={settings.persistentLogging ?? false}
                onChange={(e) => {
                  saveSettings({ persistentLogging: e.target.checked });
                  logger.updateSettings({ persistenceEnabled: e.target.checked });
                }}
                style={{ cursor: 'pointer', width: '16px', height: '16px', marginTop: '3px' }}
              />
              <div>
                <label htmlFor="persistent-logging" style={{ fontWeight: 600, fontSize: '0.9rem', cursor: 'pointer', color: 'var(--color-text)' }}>
                  Keep local logs to help troubleshoot issues
                </label>
                <div style={{ fontSize: '0.8rem', color: 'var(--color-text-muted)', marginTop: '2px' }}>
                  Recommended. Saves technical logs so they aren&apos;t lost if the application restarts.
                </div>
              </div>
            </div>
          </div>
        );

      default:
        return null;
    }
  };

  const tabs: { key: TabType; label: string; icon: string }[] = [
    { key: 'general', label: 'General', icon: 'settings' },
    { key: 'models', label: 'Models', icon: 'cpu' },
    { key: 'dictation', label: 'Dictation', icon: 'mic' },
    { key: 'transfer', label: 'Sharing & Transfer', icon: 'share-2' },
    { key: 'privacy', label: 'Privacy & Security', icon: 'shield' },
    { key: 'appearance', label: 'Appearance', icon: 'palette' },
    { key: 'usage', label: 'Usage', icon: 'bar-chart-3' },
    { key: 'about', label: 'About', icon: 'info' },
    { key: 'updates', label: 'Updates', icon: 'refresh-cw' },
    { key: 'hardware', label: 'Hardware', icon: 'server' },
    { key: 'troubleshoot', label: 'Troubleshooting/Help', icon: 'help-circle' },
  ];

  const recoveredQuarantineBackups = quarantineBackups.filter((backup) => !backup.archived);
  const archivedQuarantineBackups = quarantineBackups.filter((backup) => backup.archived);
  const shouldShowQuarantineVaultManager = quarantineBackups.length > 1;
  const readableQuarantineBackupCount = recoveredQuarantineBackups.filter(
    (backup) => quarantineBackupInspections[backup.filename]?.readable
  ).length;
  const unreadableQuarantineBackupCount = recoveredQuarantineBackups.filter(
    (backup) => quarantineBackupInspections[backup.filename] && !quarantineBackupInspections[backup.filename].readable
  ).length;

  if (!isOpen) return null;

  return createPortal(
    <div className="r-modal-overlay" onMouseDown={overlayHandlers.onMouseDown} onClick={overlayHandlers.onClick}>
      <div className="r-modal settings-modal" style={{ maxWidth: '940px', width: '90vw', height: '85vh', display: 'flex', flexDirection: 'column', overflow: 'hidden' }} onClick={(e) => e.stopPropagation()}>
        <div className="modal-header" style={{ padding: '1.25rem 1.5rem', borderBottom: '1px solid var(--color-border)', background: 'var(--color-bg-secondary)' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
            <div style={{ color: 'var(--color-accent)', display: 'inline-flex' }}><Icon name="settings" size={24} /></div>
            <h2 style={{ fontSize: '1.2rem', fontWeight: 550, letterSpacing: '-0.02em', margin: 0 }}>Settings</h2>
          </div>
          <button className="modal-close-btn" onClick={(e) => animatedCloseFromElement(e.currentTarget as HTMLElement, onClose)} aria-label="Close" style={{ display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
            <Icon name="x" size={18} aria-hidden />
          </button>
        </div>

        <div className="modal-body settings" onKeyDown={handleKeyDown} style={{ display: 'flex', flexDirection: 'column', flex: 1, padding: 0, overflow: 'hidden' }}>
          <div className="settings-content" style={{ display: 'flex', flex: 1, overflow: 'hidden' }}>
            <div className="settings-tabs" style={{
              width: '240px',
              borderRight: '1px solid var(--color-border)',
              background: 'var(--color-bg-muted)',
              padding: '1.5rem 1rem',
              display: 'flex',
              flexDirection: 'column',
              gap: '6px'
            }}>
              {tabs.map(tab => (
                <button
                  key={tab.key}
                  className={`tab-button ${activeTab === tab.key ? 'active' : ''}`}
                  data-help={`Open ${tab.label} settings.`}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: '12px',
                    padding: '0.8rem 1rem',
                    borderRadius: '14px',
                    border: 'none',
                    background: activeTab === tab.key ? 'color-mix(in oklab, var(--color-accent) 16%, var(--color-card))' : 'transparent',
                    color: activeTab === tab.key ? 'var(--color-text)' : 'var(--color-text)',
                    fontSize: '0.9rem',
                    fontWeight: activeTab === tab.key ? 550 : 450,
                    cursor: 'pointer',
                    textAlign: 'left',
                    letterSpacing: '0.01em',
                    transition: 'all 0.15s ease'
                  }}
                  onClick={() => {
                    if (typeof logger.breadcrumb === 'function') {
                      logger.breadcrumb(`Switched to Settings tab: ${tab.key}`);
                    }
                    setActiveTab(tab.key);
                  }}
                >
                  <span style={{ display: 'inline-flex', opacity: activeTab === tab.key ? 1 : 0.68, color: activeTab === tab.key ? 'var(--color-accent)' : 'inherit' }}><Icon name={tab.icon} size={18} /></span>
                  <span>{tab.label}</span>
                </button>
              ))}
            </div>

            <div
              className="tab-panel"
              style={{
                flex: 1,
                padding: '2rem 2rem 2rem 1.25rem',
                overflowY: 'auto',
                background: 'transparent',
                border: 'none',
                borderRadius: 0,
                minHeight: 'auto',
                maxHeight: 'none'
              }}
            >
              {renderTabContent()}
            </div>
          </div>
        </div>

        {/* Modals triggered from within Settings */}
        <ConfirmModal
          isOpen={showResetConfirm}
          onClose={() => setShowResetConfirm(false)}
          onConfirm={handleResetConfirm}
          title="Reset All Settings"
          message="Are you sure you want to reset all settings to defaults? HIPAA Compliance Logging will be preserved. This cannot be undone."
          confirmText="Reset All"
          cancelText="Cancel"
          variant="danger"
          icon="alert-triangle"
        />
        {showDeleteConfirm && (
          <ConfirmModal
            isOpen={true}
            onClose={() => setShowDeleteConfirm(null)}
            onConfirm={confirmDeleteModel}
            title="Delete Model"
            message={`Are you sure you want to delete "${showDeleteConfirm.modelName}" (${(Number(showDeleteConfirm.modelSize) || 0).toFixed(2)} MB)? This action cannot be undone and it may take a while to re-download if needed.`}
            confirmText="Delete Model"
            cancelText="Cancel"
            variant="danger"
            icon="trash-2"
          />
        )}
        {showRepoDeleteConfirm && (
          <ConfirmModal
            isOpen={true}
            onClose={() => setShowRepoDeleteConfirm(null)}
            onConfirm={confirmDeleteRepoModel}
            title={`Remove ${showRepoDeleteConfirm.modelName}?`}
            message={`${showRepoDeleteConfirm.warning}\n\nThis will remove the local model files from your device. You can download it again later.`}
            confirmText="Remove Model"
            cancelText="Keep Model"
            variant="warning"
            icon="trash-2"
          />
        )}
        {modelMemoryWarning && (
          <ConfirmModal
            isOpen={true}
            onClose={() => setModelMemoryWarning(null)}
            onConfirm={() => {
              const pending = modelMemoryWarning;
              if (!pending) return;
              if (pending.action === 'download') {
                void performDownloadModel(pending.modelId);
                return;
              }
              void performSelectInferenceModel({ id: pending.modelId, path: pending.modelPath });
            }}
            title={modelMemoryWarning.title}
            message={modelMemoryWarning.message}
            confirmText={modelMemoryWarning.action === 'download' ? 'Download Anyway' : 'Select Anyway'}
            cancelText="Cancel"
            variant="warning"
            icon="alert-triangle"
          />
        )}
        {aboutDocViewer && (
          <div
            className="r-modal-overlay"
            style={{ zIndex: 10001 }}
            onClick={() => setAboutDocViewer(null)}
          >
            <div
              className="r-modal"
              style={{ maxWidth: 700, maxHeight: '80vh', display: 'flex', flexDirection: 'column' }}
              onClick={(e) => e.stopPropagation()}
            >
              <div className="modal-header">
                <div className="header-content">
                  <div className="modal-icon info"><Icon name="file-text" size={24} /></div>
                  <h2>{aboutDocViewer.title}</h2>
                </div>
                <button className="modal-close-btn" onClick={() => setAboutDocViewer(null)} aria-label="Close">
                  <Icon name="x" size={16} aria-hidden />
                </button>
              </div>
              <div className="modal-body" style={{ flex: 1, overflow: 'auto', padding: '1.5rem' }}>
                <pre style={{
                  whiteSpace: 'pre-wrap',
                  wordBreak: 'break-word',
                  fontFamily: 'var(--font-mono)',
                  fontSize: '0.8rem',
                  lineHeight: 1.6,
                  margin: 0,
                  color: 'var(--color-text)',
                }}>{aboutDocViewer.content}</pre>
              </div>
            </div>
          </div>
        )}
        {internetBlockedModal && (
          <ConfirmModal
            isOpen={true}
            onClose={() => setInternetBlockedModal(null)}
            onConfirm={() => setInternetBlockedModal(null)}
            title={internetBlockedModal.title}
            message={internetBlockedModal.message}
            confirmText="OK"
            cancelText="Close"
            variant="warning"
            icon="shield-alert"
          />
        )}
        <DeviceCheckModal
          isOpen={showDeviceCheckModal}
          onClose={() => setShowDeviceCheckModal(false)}
          onRescan={() => {
            void runHardwareRescan();
          }}
          isScanning={fetchingGpus}
        />
        <ConfirmModal
          isOpen={showDisableAuditConfirm}
          onClose={() => setShowDisableAuditConfirm(false)}
          onConfirm={async () => {
            setShowDisableAuditConfirm(false);
            await savePrivacySettings({ auditLogging: false } as any);
          }}
          title="Security Warning"
          message={`Disabling Audit Logs may prevent you from meeting HIPAA Security Rule (45 CFR § 164.312(b)) requirements. Without these logs, you cannot provide an official 'Accounting of Disclosures' during an audit.\n\nAre you sure you want to proceed at your own risk?`}
          confirmText="Disable"
          cancelText="Cancel"
          variant="warning"
        />

        {/* Troubleshooting Result InfoModal */}
        <InfoModal
          isOpen={troubleshootInfo.isOpen}
          onClose={() => setTroubleshootInfo({ ...troubleshootInfo, isOpen: false })}
          title={troubleshootInfo.title}
          message={troubleshootInfo.message}
          details={troubleshootInfo.details}
          variant={troubleshootInfo.variant}
        />

        {/* Troubleshooting Confirm Modal */}
        <ConfirmModal
          isOpen={troubleshootConfirm.isOpen}
          onClose={() => setTroubleshootConfirm({ ...troubleshootConfirm, isOpen: false })}
          onConfirm={() => {
            setTroubleshootConfirm({ ...troubleshootConfirm, isOpen: false });
            troubleshootConfirm.onConfirm();
          }}
          title={troubleshootConfirm.title}
          message={troubleshootConfirm.message}
          confirmText={troubleshootConfirm.confirmText}
          variant={troubleshootConfirm.variant}
          icon={troubleshootConfirm.variant === 'danger' ? 'alert-triangle' : troubleshootConfirm.variant === 'warning' ? 'alert-circle' : 'help-circle'}
        />

        {/* HIPAA Export Warning Modal */}
        <ConfirmModal
          isOpen={hipaaExportConfirm.isOpen}
          onClose={() => setHipaaExportConfirm({ ...hipaaExportConfirm, isOpen: false })}
          onConfirm={() => {
            setHipaaExportConfirm({ ...hipaaExportConfirm, isOpen: false });
            hipaaExportConfirm.onConfirm();
          }}
          title="Security Warning"
          message="You are exporting decrypted audit metadata.\n\nSave it only to an encrypted or policy-approved location.\n\nProceed?"
          confirmText="Export"
          cancelText="Cancel"
          variant="warning"
          icon="shield-alert"
        />

        {/* HIPAA Clear Log Confirmation Modal */}
        <ConfirmModal
          isOpen={hipaaClearConfirm}
          onClose={() => setHipaaClearConfirm(false)}
          onConfirm={async () => {
            setHipaaClearConfirm(false);
            await clearComplianceLog();
            setRecentEntries([]);
            setFullLog([]);
            setIntegrityStatus(null);
          }}
          title="Clear Compliance Log"
          message={`HIPAA §164.530(j) requires audit logs be retained for a minimum of 6 years. Only proceed if you have already exported and archived a copy.\n\nThis will permanently delete all local HIPAA audit log entries and cannot be undone.`}
          confirmText="Clear Log"
          cancelText="Cancel"
          variant="danger"
          icon="trash-2"
        />

        <ConfirmModal
          isOpen={Boolean(pendingDeleteQuarantineBackup)}
          onClose={() => setPendingDeleteQuarantineBackup(null)}
          onConfirm={confirmDeleteArchivedQuarantineBackup}
          title="Delete Archived Vault"
          message={`Delete "${pendingDeleteQuarantineBackup || ''}" from Archived Vaults? This permanently removes the encrypted recovery vault file.`}
          confirmText="Delete"
          cancelText="Cancel"
          variant="danger"
          icon="trash-2"
        />

        <UninstallWarningModal
          isOpen={showUninstallWarning}
          onClose={() => setShowUninstallWarning(false)}
          onUninstall={handleUninstallComplete}
          onExportData={handleUninstallExportFirst}
        />
      </div>
    </div>,
    document.body
  );
});

// Internal Modal for Device Details
const DeviceCheckModal: React.FC<{
  isOpen: boolean;
  onClose: () => void;
  onRescan: () => void;
  isScanning: boolean;
}> = ({ isOpen, onClose, onRescan, isScanning }) => {
  const [detailedInfo, setDetailedInfo] = useState<DetailedDeviceInfo>(() => getDetailedDeviceInfo());
  const [isRefreshingDetails, setIsRefreshingDetails] = useState(false);

  useEffect(() => {
    if (!isOpen) return;

    setDetailedInfo(getDetailedDeviceInfo());
    setIsRefreshingDetails(true);
    void loadDetailedDeviceInfo()
      .then((info) => setDetailedInfo(info))
      .finally(() => setIsRefreshingDetails(false));
  }, [isOpen]);

  const isRescanning = isScanning || isRefreshingDetails;
  const memoryValue = typeof detailedInfo.memory === 'number' ? `${detailedInfo.memory} GB` : detailedInfo.memory;

  if (!isOpen) return null;

  return (
    <div className="r-modal-overlay" onMouseDown={onClose}>
      <div className="r-modal" onMouseDown={(e) => e.stopPropagation()} onClick={(e) => e.stopPropagation()} style={{ maxWidth: '600px' }}>
        <div className="modal-header">
          <h2>Device Check Results</h2>
          <button className="modal-close-btn" onClick={(e) => animatedCloseFromElement(e.currentTarget as HTMLElement, onClose)}>
            <Icon name="x" size={16} />
          </button>
        </div>

        <div className="modal-body">
          <div style={{ padding: 'var(--space-md)', background: 'var(--color-bg)', borderRadius: 'var(--radius-md)', border: '1px solid var(--color-border)', marginBottom: 'var(--space-md)' }}>
            <h4 style={{ margin: '0 0 var(--space-sm) 0', color: 'var(--color-text)', fontWeight: 400 }}>Device Profile</h4>
            <p style={{ margin: 0, fontFamily: 'var(--font-mono)', fontSize: '14px', color: 'var(--color-text-muted)' }}>{getDeviceProfile()}</p>
          </div>

          <div style={{ display: 'grid', gap: 'var(--space-sm)' }}>
            {[
              { label: 'Screen Resolution', value: detailedInfo.screenResolution },
              { label: 'CPU Cores', value: detailedInfo.hardwareConcurrency },
              { label: 'Memory', value: memoryValue },
              { label: 'Connection', value: detailedInfo.connection },
              { label: 'WebGL', value: detailedInfo.webgl.supported ? 'Supported' : 'Not Supported' },
              { label: 'Timezone', value: detailedInfo.timezone },
            ].map((item, i) => (
              <div key={i} style={{ display: 'flex', justifyContent: 'space-between', padding: 'var(--space-sm)', background: 'var(--color-bg)', borderRadius: 'var(--radius-sm)' }}>
                <span style={{ fontWeight: 400, color: 'var(--color-text)' }}>{item.label}:</span>
                <span style={{ fontFamily: 'var(--font-mono)', color: 'var(--color-text-muted)' }}>{item.value}</span>
              </div>
            ))}
          </div>

          <div style={{ marginTop: '1.5rem', paddingTop: '1rem', borderTop: '1px solid var(--color-border)', display: 'flex', justifyContent: 'flex-end' }}>
            <button
              type="button"
              className="r-button btn-sm"
              onClick={(e) => {
                e.stopPropagation();
                onRescan();
                setDetailedInfo(getDetailedDeviceInfo());
                setIsRefreshingDetails(true);
                void loadDetailedDeviceInfo()
                  .then((info) => setDetailedInfo(info))
                  .finally(() => setIsRefreshingDetails(false));
              }}
              disabled={isRescanning}
            >
              <span style={{ marginRight: '6px', display: 'inline-flex' }}><Icon name="refresh-cw" size={12} className={isRescanning ? 'spin' : ''} /></span>
              {isRescanning ? 'Scanning...' : 'Re-scan Hardware'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
