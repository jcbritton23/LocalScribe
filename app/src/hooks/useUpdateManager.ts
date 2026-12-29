import { useState, useEffect, useCallback, useRef } from 'react';
import { updateService, UpdateStatus } from '../services/updateService';
import { useToast } from '../contexts/ToastContext';
import { settingsStore } from '../stores/settingsStore';
import { logger } from '../lib/logger';
import { getCurrentAppVersion } from '../services/appVersionService';
import { troubleshootingStore } from '../stores/troubleshootingStore';

interface UpdateInfo {
  version: string;
  currentVersion: string;
  releaseSummary?: string;
  releaseNotesUrl?: string;
  downloadUrl?: string;
  isCritical?: boolean;
}

const SKIPPED_UPDATE_VERSION_KEY = 'localscribe_skipped_update_version';

function getSkippedUpdateVersion(): string {
  try {
    return localStorage.getItem(SKIPPED_UPDATE_VERSION_KEY) || '';
  } catch {
    return '';
  }
}

function setSkippedUpdateVersion(version: string): void {
  try {
    localStorage.setItem(SKIPPED_UPDATE_VERSION_KEY, version);
  } catch {
    // Ignore storage failures and keep current-session behavior only.
  }
}

export const useUpdateManager = () => {
  const [updateNotification, setUpdateNotification] = useState<UpdateInfo | null>(null);
  const [showNotification, setShowNotification] = useState(false);
  const [isChecking, setIsChecking] = useState(false);
  const [platform, setPlatform] = useState<string>('Unknown');
  const [currentVersion, setCurrentVersion] = useState<string>('');
  const stateRef = useRef<{ isChecking: boolean; shownVersions: Set<string> }>({
    isChecking: false,
    shownVersions: new Set<string>(),
  });
  const { showToast } = useToast();
  const autoCheckUpdates = settingsStore.getLegacySettings().autoCheckUpdates;

  const checkForUpdates = useCallback(async (silent = false) => {
    if (stateRef.current.isChecking) return;

    stateRef.current.isChecking = true;
    setIsChecking(true);
    
    try {
      const result = await updateService.checkForUpdates();
      
      if (result.status === UpdateStatus.UpdateAvailable && result.update) {
        const resolvedCurrentVersion = currentVersion || await getCurrentAppVersion();
        if (resolvedCurrentVersion !== currentVersion) {
          setCurrentVersion(resolvedCurrentVersion);
        }

        const updateInfo: UpdateInfo = {
          version: result.update.version,
          currentVersion: resolvedCurrentVersion || 'Unknown',
          releaseSummary: result.update.release_notes?.trim() || undefined,
          releaseNotesUrl: result.update.release_notes_url,
          downloadUrl: result.update.download_url,
          isCritical: result.update.is_critical
        };
        const alreadyShownThisSession = stateRef.current.shownVersions.has(updateInfo.version);
        const skippedVersion = getSkippedUpdateVersion();
        setUpdateNotification(updateInfo);
        
        if (!silent) {
          showToast(`Update available: version ${result.update.version}`, 'info', 4000);
        }
        
        if (!alreadyShownThisSession && skippedVersion !== updateInfo.version) {
          stateRef.current.shownVersions.add(updateInfo.version);
          setShowNotification(true);
          troubleshootingStore.addEvent(
            'UPDATE_AVAILABLE',
            'update',
            `Update popup shown for version ${updateInfo.version}.`,
            'info',
            { version: updateInfo.version }
          );
        } else {
          setShowNotification(false);
        }
        
      } else {
        setUpdateNotification(null);
        setShowNotification(false);
      }
      
    } catch (error) {
      console.error('[UpdateManager] Update check failed:', error);
      if (!silent) logger.warn('UpdateManager', 'Update check failed', { error });
    } finally {
      stateRef.current.isChecking = false;
      setIsChecking(false);
    }
  }, [currentVersion, showToast]);

  // Get platform info on mount
  useEffect(() => {
    updateService.getPlatformInfo().then(setPlatform);
    void getCurrentAppVersion().then(setCurrentVersion).catch(() => setCurrentVersion(''));
  }, []);

  // Check for updates on app startup (after a delay to not interfere with initial loading)
  useEffect(() => {
    if (!settingsStore.isLoaded) return;
    if (!autoCheckUpdates) return;
    if (platform === 'Windows') return;

    const timer = setTimeout(() => {
      void checkForUpdates(true); // silent = true for startup check
    }, 5000); // Check 5 seconds after app start

    return () => clearTimeout(timer);
  }, [autoCheckUpdates, checkForUpdates, platform, settingsStore.isLoaded]);

  const downloadUpdate = useCallback(async () => {
    if (!updateNotification) return;

    try {
      if (platform === 'Windows') {
        const result = await updateService.openStoreUpdates();
        if (result.success) {
          showToast('Microsoft Store opened.', 'success', 3000);
        } else {
          showToast(result.error || 'Failed to open Microsoft Store', 'error', 4000);
        }
      } else if (updateNotification.downloadUrl) {
        const result = await updateService.openMacDownload(updateNotification.downloadUrl);
        if (result.success) {
          showToast('Download page opened.', 'success', 3000);
        } else {
          showToast(result.error || 'Failed to open download link', 'error', 4000);
        }
      } else if (!updateNotification.downloadUrl) {
        showToast('No download URL provided for this update.', 'warning', 3000);
      } else {
        showToast('Failed to open update link', 'error', 4000);
      }
      
    } catch (error) {
      console.error('[UpdateManager] Update download failed:', error);
      showToast('Failed to open update link', 'error', 4000);
    }
  }, [platform, showToast, updateNotification]);

  const viewReleaseNotes = useCallback(async () => {
    if (!updateNotification?.releaseNotesUrl) return;
    try {
      const result = await updateService.openMacReleaseNotes(updateNotification.releaseNotesUrl);
      if (!result.success) {
        showToast(result.error || 'Failed to open release notes', 'error', 4000);
      }
    } catch (error) {
      console.error('[UpdateManager] Failed to open release notes:', error);
      showToast('Failed to open release notes', 'error', 4000);
    }
  }, [showToast, updateNotification?.releaseNotesUrl]);

  const dismissUpdate = useCallback(() => {
    setShowNotification(false);
    if (updateNotification?.version) {
      troubleshootingStore.addEvent(
        'UPDATE_DEFER',
        'update',
        `Update popup dismissed for version ${updateNotification.version}.`,
        'info',
        { version: updateNotification.version, action: 'dismiss' }
      );
    }
  }, [updateNotification?.version]);

  const skipVersion = useCallback(() => {
    if (updateNotification?.version) {
      setSkippedUpdateVersion(updateNotification.version);
      stateRef.current.shownVersions.add(updateNotification.version);
      troubleshootingStore.addEvent(
        'UPDATE_DEFER',
        'update',
        `Update popup skipped for version ${updateNotification.version}.`,
        'info',
        { version: updateNotification.version, action: 'skip' }
      );
    }
    setShowNotification(false);
    showToast(
      updateNotification?.version ? `Skipped version ${updateNotification.version}` : 'Update skipped',
      'info',
      3000
    );
  }, [showToast, updateNotification]);

  return {
    // State
    updateAvailable: !!updateNotification,
    updateInfo: updateNotification,
    showNotification,
    isChecking,
    platform,
    
    // Actions
    checkForUpdates,
    downloadUpdate,
    viewReleaseNotes,
    dismissUpdate,
    skipVersion,
    
    // Modal control
    showUpdateModal: () => {
      const version = updateNotification?.version;
      if (version) {
        stateRef.current.shownVersions.add(version);
      }
      setShowNotification(true);
    },
    hideUpdateModal: () => setShowNotification(false)
  };
};
