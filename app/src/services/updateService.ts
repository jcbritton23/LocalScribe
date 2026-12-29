import { invoke } from '@tauri-apps/api/core';
import { logger } from '../lib/logger';
import { openExternalLink } from './externalLinkService';
import { evaluateInternetAccess } from './internetAccessGuard';
import { getCurrentAppVersion } from './appVersionService';

export interface UpdateInfo {
  version: string;
  release_notes: string;
  release_notes_url: string;
  download_url: string;
  is_critical: boolean;
  platform: string;
}

export enum UpdateStatus {
  UpdateAvailable = 'UpdateAvailable',
  UpToDate = 'UpToDate', 
  CheckFailed = 'CheckFailed',
  NotSupported = 'NotSupported',
}

export interface UpdateResult {
  status: UpdateStatus;
  update?: UpdateInfo;
  error?: string;
}

export interface InstallUpdateResult {
  success: boolean;
  error?: string;
  started?: boolean;
}

type RawUpdateResponse =
  | string
  | {
      status?: string;
      result?: string;
      UpdateAvailable?: UpdateInfo;
      CheckFailed?: string;
      error?: string;
    };

export class UpdateService {
  private static instance: UpdateService;
  private static readonly MAC_VERSION_FEED_URL = 'https://localscribe.co/version.json';
  private cachedMacUpdate: UpdateInfo | null = null;

  private constructor() {}

  public static getInstance(): UpdateService {
    if (!UpdateService.instance) {
      UpdateService.instance = new UpdateService();
    }
    return UpdateService.instance;
  }

  /**
   * Check for updates respecting airgap logic
   */
  public async checkForUpdates(): Promise<UpdateResult> {
    try {
      logger.info('UpdateService', 'Starting update check');

      // Check airgap logic first
      const gate = evaluateInternetAccess({ actionLabel: 'check for updates' });
      if (!gate.allowed) {
        logger.warn('UpdateService', 'Update check blocked by airgap logic', { 
          reason: gate.reason, 
          message: gate.message 
        });
        return {
          status: UpdateStatus.CheckFailed,
          error: gate.message || 'Internet access is currently blocked by airgap settings'
        };
      }

      const platform = await this.getPlatformInfo();
      if (platform === 'macOS') {
        return await this.checkForUpdatesWithVersionFeed();
      }

      // Call backend updater
      const result = await invoke<RawUpdateResponse>('check_for_updates');
      const normalized = this.normalizeUpdateResponse(result);
      const status = normalized.status;

      switch (status) {
        case 'UpdateAvailable':
          logger.info('UpdateService', 'Update available', { update: normalized.update });
          return {
            status: UpdateStatus.UpdateAvailable,
            update: normalized.update
          };
          
        case 'UpToDate':
          logger.info('UpdateService', 'Application is up to date');
          return {
            status: UpdateStatus.UpToDate
          };
          
        case 'CheckFailed':
          logger.error('UpdateService', 'Update check failed', { error: normalized.error });
          return {
            status: UpdateStatus.CheckFailed,
            error: normalized.error || 'Update check failed'
          };
          
        case 'NotSupported':
          logger.info('UpdateService', 'Updates not supported on this platform');
          return {
            status: UpdateStatus.NotSupported,
            error: 'Automatic updates are not supported on this platform'
          };
          
        default:
          logger.warn('UpdateService', 'Unexpected update status payload', { status, result });
          return {
            status: UpdateStatus.CheckFailed,
            error: 'Unknown update status received'
          };
      }

    } catch (error) {
      logger.error('UpdateService', 'Update check exception', { error });
      return {
        status: UpdateStatus.CheckFailed,
        error: error instanceof Error ? error.message : 'Unknown error occurred'
      };
    }
  }

  /**
   * Install available update respecting airgap logic
   */
  public async installUpdate(): Promise<InstallUpdateResult> {
    try {
      logger.info('UpdateService', 'Starting update installation');

      // Check airgap logic first
      const gate = evaluateInternetAccess({ actionLabel: 'install update' });
      if (!gate.allowed) {
        logger.warn('UpdateService', 'Update installation blocked by airgap logic', { 
          reason: gate.reason, 
          message: gate.message 
        });
        return {
          success: false,
          error: gate.message || 'Internet access is currently blocked by airgap settings'
        };
      }

      const platform = await this.getPlatformInfo();
      if (platform === 'macOS') {
        if (!this.cachedMacUpdate?.download_url) {
          return {
            success: false,
            error: 'No update download URL is available yet. Check for updates first.',
          };
        }
        const openResult = await openExternalLink(this.cachedMacUpdate.download_url, 'download update');
        return openResult.success
          ? { success: true, started: true }
          : { success: false, error: openResult.message || 'Failed to open update download.' };
      }

      // Call backend installer
      await invoke('install_update');
      
      logger.info('UpdateService', 'Update installation initiated successfully');
      return { success: true };

    } catch (error) {
      logger.error('UpdateService', 'Update installation exception', { error });
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Unknown error occurred'
      }
    }
  }

  private async checkForUpdatesWithVersionFeed(): Promise<UpdateResult> {
    try {
      const response = await fetch(UpdateService.MAC_VERSION_FEED_URL, {
        cache: 'no-store',
      });
      if (!response.ok) {
        this.cachedMacUpdate = null;
        return {
          status: UpdateStatus.CheckFailed,
          error: `Version feed request failed (${response.status} ${response.statusText})`,
        };
      }

      const payload = (await response.json()) as {
        version?: string;
        notes?: string;
        release_notes?: string;
        release_notes_url?: string;
        download_url?: string;
      };
      if (!payload.version || !payload.download_url) {
        this.cachedMacUpdate = null;
        return {
          status: UpdateStatus.CheckFailed,
          error: 'Version feed is missing required fields (version and download_url).',
        };
      }

      const currentVersion = await getCurrentAppVersion();
      if (!this.hasComparableVersion(currentVersion)) {
        this.cachedMacUpdate = null;
        return {
          status: UpdateStatus.CheckFailed,
          error: 'Current app version is unavailable, so the update check could not be completed safely.',
        };
      }

      const hasUpdate = this.compareVersions(payload.version, currentVersion) > 0;
      if (!hasUpdate) {
        this.cachedMacUpdate = null;
        return { status: UpdateStatus.UpToDate };
      }

      const update: UpdateInfo = {
        version: payload.version,
        release_notes: (payload.notes || payload.release_notes || '').trim(),
        release_notes_url: payload.release_notes_url || '',
        download_url: payload.download_url,
        is_critical: false,
        platform: 'macOS',
      };
      this.cachedMacUpdate = update;
      return { status: UpdateStatus.UpdateAvailable, update };
    } catch (error) {
      logger.warn('UpdateService', 'macOS version feed update check failed silently', { error });
      this.cachedMacUpdate = null;
      return {
        status: UpdateStatus.CheckFailed,
        error: this.formatUnknownError(error, 'Failed to fetch version feed.'),
      };
    }
  }

  public async openMacReleaseNotes(url: string): Promise<{ success: boolean; error?: string }> {
    const result = await openExternalLink(url, 'view release notes');
    return result.success
      ? { success: true }
      : { success: false, error: result.message || 'Failed to open release notes.' };
  }

  public async openMacDownload(url: string): Promise<{ success: boolean; error?: string }> {
    const result = await openExternalLink(url, 'download update');
    return result.success
      ? { success: true }
      : { success: false, error: result.message || 'Failed to open update download.' };
  }

  private formatUnknownError(error: unknown, fallback: string): string {
    if (error instanceof Error && error.message.trim().length > 0) {
      return error.message;
    }
    if (typeof error === 'string' && error.trim().length > 0) {
      return error;
    }
    if (error && typeof error === 'object') {
      const maybeMessage = (error as { message?: unknown }).message;
      if (typeof maybeMessage === 'string' && maybeMessage.trim().length > 0) {
        return maybeMessage;
      }
      try {
        return JSON.stringify(error);
      } catch {}
    }
    return fallback;
  }

  /**
   * Open Microsoft Store updates page on Windows.
   */
  public async openStoreUpdates(): Promise<{ success: boolean; error?: string }> {
    try {
      logger.info('UpdateService', 'Opening Microsoft Store updates page');

      const gate = evaluateInternetAccess({ actionLabel: 'open Microsoft Store updates' });
      if (!gate.allowed) {
        logger.warn('UpdateService', 'Opening Store blocked by airgap logic', {
          reason: gate.reason,
          message: gate.message
        });
        return {
          success: false,
          error: gate.message || 'Internet access is currently blocked by airgap settings'
        };
      }

      await invoke('open_store_updates');
      return { success: true };
    } catch (error) {
      logger.error('UpdateService', 'Failed to open Microsoft Store updates', { error });
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Unknown error occurred'
      };
    }
  }

  /**
   * Get platform information
   */
  public async getPlatformInfo(): Promise<string> {
    try {
      const platform = await invoke<string>('get_platform_info');
      return platform;
    } catch (error) {
      logger.error('UpdateService', 'Failed to get platform info', { error });
      return 'Unknown';
    }
  }

  /**
   * Check if automatic updates are supported on current platform
   */
  public async isUpdateSupported(): Promise<boolean> {
    const platform = await this.getPlatformInfo();
    return platform === 'macOS' || platform === 'Windows';
  }

  /**
   * Get user-friendly update instructions for platforms without auto-updates
   */
  public getUpdateInstructions(platform: string): string {
    switch (platform) {
      case 'macOS':
        return 'Use Check for Updates to open release notes and download links when a new version is available.';
      
      case 'Windows':
        return 'Windows updates are delivered through the Microsoft Store.';
      
      case 'Linux':
        return 'Please download the latest version from GitHub Releases and install manually.';
      
      default:
        return 'Check the GitHub Releases page for the latest version.';
    }
  }

  private normalizeUpdateResponse(result: RawUpdateResponse): {
    status?: string;
    update?: UpdateInfo;
    error?: string;
  } {
    if (typeof result === 'string') {
      return { status: result };
    }

    if (!result || typeof result !== 'object') {
      return {};
    }

    if (typeof result.status === 'string' || typeof result.result === 'string') {
      return {
        status: result.status ?? result.result,
        update: result.UpdateAvailable,
        error: result.error,
      };
    }

    if (result.UpdateAvailable) {
      return {
        status: 'UpdateAvailable',
        update: result.UpdateAvailable,
      };
    }

    if (typeof result.CheckFailed === 'string') {
      return {
        status: 'CheckFailed',
        error: result.CheckFailed,
      };
    }

    const taggedStatus = Object.keys(result).find((key) =>
      ['UpToDate', 'NotSupported'].includes(key)
    );
    if (taggedStatus) {
      return { status: taggedStatus };
    }

    return {};
  }

  private compareVersions(nextVersion: string, currentVersion: string): number {
    const nextParts = this.parseVersionParts(nextVersion);
    const currentParts = this.parseVersionParts(currentVersion);
    const maxLength = Math.max(nextParts.length, currentParts.length);

    for (let i = 0; i < maxLength; i += 1) {
      const next = nextParts[i] ?? 0;
      const current = currentParts[i] ?? 0;
      if (next > current) return 1;
      if (next < current) return -1;
    }

    return 0;
  }

  private hasComparableVersion(version: string): boolean {
    return this.parseVersionParts(version).length > 0;
  }

  private parseVersionParts(version: string): number[] {
    const normalized = String(version || '')
      .trim()
      .replace(/^[vV]/, '')
      .split(/[+-]/, 1)[0];

    if (!normalized) return [];

    return normalized
      .split('.')
      .map((part) => {
        const match = part.match(/^(\d+)/);
        return match ? Number.parseInt(match[1], 10) : Number.NaN;
      })
      .filter((part) => Number.isFinite(part));
  }
}

// Export singleton instance
export const updateService = UpdateService.getInstance();
