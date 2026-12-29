import { makeAutoObservable, runInAction } from 'mobx';
import { logger } from '../lib/logger';

import { invoke } from '@tauri-apps/api/core';
import { type ThemeName } from '../utils/themeManager';
import type { StabilityDeviceHistory, StabilityModeSetting } from '../lib/stability';

const KNOWN_THEME_NAMES: ThemeName[] = [
  'notebook-sage',
  'midnight-dark',
  'forest-light',
  'forest-dark',
  'warm-neutral-light',
  'warm-neutral-dark',
  'cool-gray-light',
  'cool-gray-dark',
];

const LEGACY_THEME_MIGRATIONS: Record<string, ThemeName> = {
  dark: 'midnight-dark',
  light: 'notebook-sage',
  ocean: 'cool-gray-light',
  plum: 'warm-neutral-light',
  'graphite-dark': 'midnight-dark',
  'midnight-blue': 'midnight-dark',
  'sand-teal': 'forest-light',
  'ocean-teal': 'cool-gray-light',
};

export interface LegacySettings {
  // General
  confirmOnQuit: boolean;
  autoScrollToGeneratedOutput: boolean;
  defaultTemplate: string;
  defaultStyleCard: string;
  suppressModelDownloadReminder: boolean;
  dismissedLegacyModelCleanupReminder: boolean;
  defaultModel: 'pro' | 'studio';  // Legacy preference retained for settings compatibility; drafting uses one shared model.
  defaultExportType: 'pdf';

  // Editor
  appendByDefault: boolean;
  dictationInsertsAtCaret: boolean;
  spellcheck: boolean;
  smartQuotes: boolean;
  // Deprecated: legacy quick action toggles (kept for backward compat)
  quickActions: {
    plain: boolean;
    concise: boolean;
    bulletize: boolean;
    paragraphize: boolean;
    reduceHedges: boolean;
    increaseFormality: boolean;
  };
  // Custom Quick Actions (user-defined)
  customQuickActions?: Array<{
    id: string;
    label: string;
    scope: 'selection' | 'paragraph' | 'all';
    mode: 'preset' | 'prompt';
    preset?: 'formalize' | 'shorten' | 'simplify' | 'bulletize';
    prompt?: string;
  }>;

  // Appearance
  theme: ThemeName;
  density: 'comfortable' | 'compact';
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

  // Files & Storage
  exportPath: string;
  backups: boolean;
  exportLogoDataUrl?: string;
  exportHeaderHtml?: string;
  exportFooterHtml?: string;
  exportIncludeLogo?: boolean;
  exportIncludeHeader?: boolean;
  exportIncludeFooter?: boolean;
  exportIncludePageNumbers?: boolean;

  // Performance
  processingEngine: 'auto' | 'gpu' | 'cpu';  // Auto (Vulkan/Metal), Use GPU, Use CPU
  selectedGpuDevice: string | null;          // Specific GPU device ID (e.g., "Vulkan1") when processingEngine='gpu'
  modelLoadingDepth: 'conservative' | 'balanced' | 'aggressive';  // GPU/CPU layer split
  stabilityMode: StabilityModeSetting;
  allowLargeContextOnLightMac: boolean;
  stabilityDeviceHistory?: Record<string, StabilityDeviceHistory>;
  streamChunkSize: 64 | 128 | 256;
  maxConcurrentJobs: 1 | 2 | 3;

  // Updates
  autoCheckUpdates: boolean;

  // Advanced
  showDevTools: boolean;
  persistentLogging?: boolean;

  // Privacy Notices
  practiceName?: string;
  firstRunDismissed: boolean;

  // Onboarding
  showTutorialOnStartup: boolean;

  // Time Saved Estimates (minutes per generation)
  timeSavedEstimates: {
    note: number;
    report: number;
    letter: number;
  };

  // Licensing
  isLicensed: boolean;
  licenseTier: 'pre' | 'pro' | 'studio';
}

// Legacy Privacy Settings interface (from PrivacySettings.tsx)
export interface LegacyPrivacySettings {
  // PHI Handling
  sessionAttachmentsInMemory: boolean;
  purgeAttachmentsOnClose: boolean;
  requireValidationBeforeExport: boolean;

  // Clipboard Guard
  warnLargeCopy: boolean;
  largeCopyThreshold: number;

  // Logs & Diagnostics
  logLevel: 'minimal' | 'verbose' | 'off';
  auditLogging: boolean;
  activityLogRetentionDays: number;
  logRetention: number;
  usageMetrics: 'off' | 'session' | 'persisted';
  usageThroughputByTemplate: boolean;
  neverLogDraftText: boolean; // hard rule, non-toggle
  crashReportsAnalytics: boolean;
  practiceFooter: string;

  // Storage & Encryption
  useSecureTempDirectory: boolean;
  encryptLanguageLibrary: boolean;

  // Access Control
  requirePasscode: boolean;
  idleLockTimer: number;
  quickHideHotkey: boolean;

  // Network & Model
  offlineOnlyMode: boolean; // always ON
  enableRegistrationOverInternet: boolean;
  checkUpdatesAutomatically: boolean;
  encryptLocalApiPipes: boolean;

  // Dictation Privacy
  insertDictationAtCaret: boolean;    // deprecated, use dictationDestination
  sendAudioToCloud: boolean; // disabled permanently

  // Dictation Settings (modern)
  dictationEngine: 'auto' | 'compact' | 'faster_with_accuracy' | 'accuracy';
  dictationPreferSpeed: boolean;
  dictationDestination: 'cursor' | 'append' | 'scratch' | 'copy';
  dictationPttKey: string;
  dictationAutoPunctCaps: boolean;
  dictationLanguage: string; // e.g., 'en'
  dictationPttMode?: 'hold' | 'tap';
  dictationMicDeviceId?: string;
  dictationShowSessionRecord: boolean;
  dictationSilenceTimeout: boolean;
  dictationSherpaPunctuation?: boolean;
  dictationLoadModelsOnAppStart: boolean;

  // Export Safeguards
  showPhiReminderOnExport: boolean;

  // Terminology / Phrasebook
  phrasebookUse?: string[];
  phrasebookAvoid?: string[];
}

// Unified settings interface
export interface UnifiedSettings extends LegacySettings, LegacyPrivacySettings { }

// Default settings that match existing defaults
const legacySettingsDefaults: LegacySettings = {
  // General
  confirmOnQuit: true,
  autoScrollToGeneratedOutput: true,
  defaultTemplate: 'SOAP Note',
  defaultStyleCard: 'accuracy-first',
  suppressModelDownloadReminder: false,
  dismissedLegacyModelCleanupReminder: false,
  defaultModel: 'studio',  // Legacy value; startup selects the shared IQ3 model.
  defaultExportType: 'pdf',

  // Editor
  appendByDefault: false,
  dictationInsertsAtCaret: true,
  spellcheck: true,
  smartQuotes: false,
  quickActions: {
    plain: true,
    concise: true,
    bulletize: true,
    paragraphize: true,
    reduceHedges: true,
    increaseFormality: true,
  },
  // Default custom quick actions: only "Make More Formal"
  customQuickActions: [
    {
      id: 'formalize',
      label: 'Make More Formal',
      scope: 'selection',
      mode: 'preset',
      preset: 'formalize'
    }
  ],

  // Appearance
  theme: 'notebook-sage',
  density: 'comfortable',
  tooltips: true,

  // Shortcuts
  shortcuts: {
    generate: 'Ctrl+Enter',
    export: 'Ctrl+E',
    nextSection: 'Alt+→',
    prevSection: 'Alt+←',
    plain: 'Ctrl+Shift+P',
    concise: 'Ctrl+Shift+C',
    bulletize: 'Ctrl+Shift+B',
    paragraphize: 'Ctrl+Shift+G',
  },

  // Files & Storage
  exportPath: '',
  backups: false,
  exportLogoDataUrl: '',
  exportHeaderHtml: '',
  exportFooterHtml: '',
  exportIncludeLogo: true,
  exportIncludeHeader: true,
  exportIncludeFooter: true,
  exportIncludePageNumbers: true,

  // Performance
  processingEngine: 'auto',
  selectedGpuDevice: null,
  modelLoadingDepth: 'aggressive',
  stabilityMode: 'auto',
  allowLargeContextOnLightMac: false,
  stabilityDeviceHistory: {},
  streamChunkSize: 128,
  maxConcurrentJobs: 1,

  // Updates
  autoCheckUpdates: true,

  // Advanced
  showDevTools: false,
  persistentLogging: false,

  // Privacy Notices
  practiceName: '',
  firstRunDismissed: false,

  // Onboarding
  showTutorialOnStartup: true,

  // Time Saved Defaults
  timeSavedEstimates: {
    note: 10,
    report: 20,
    letter: 15
  },

  // Licensing Defaults
  isLicensed: false,
  licenseTier: 'pre',
};

const legacyPrivacySettingsDefaults: LegacyPrivacySettings = {
  // PHI Handling
  sessionAttachmentsInMemory: true,
  purgeAttachmentsOnClose: true,
  requireValidationBeforeExport: true,

  // Clipboard Guard
  warnLargeCopy: true,
  largeCopyThreshold: 500,

  // Logs & Diagnostics
  logLevel: 'off',
  auditLogging: true,
  activityLogRetentionDays: 30,
  logRetention: -1,
  usageMetrics: 'off',
  usageThroughputByTemplate: false,
  neverLogDraftText: true,
  crashReportsAnalytics: false,
  practiceFooter: '',

  // Storage & Encryption
  useSecureTempDirectory: true,
  encryptLanguageLibrary: true,

  // Access Control
  requirePasscode: false,
  idleLockTimer: 0,
  quickHideHotkey: false,

  // Network & Model
  offlineOnlyMode: true,
  enableRegistrationOverInternet: false,
  checkUpdatesAutomatically: false,
  encryptLocalApiPipes: true,

  // Dictation Privacy
  insertDictationAtCaret: true,
  sendAudioToCloud: false,

  // Dictation Settings
  dictationEngine: 'auto',
  dictationPreferSpeed: false,
  dictationDestination: 'cursor',
  dictationPttKey: 'Space',
  dictationAutoPunctCaps: true,
  dictationLanguage: 'en',
  dictationPttMode: 'hold',
  dictationMicDeviceId: '',
  dictationShowSessionRecord: true,
  dictationSilenceTimeout: true,
  dictationSherpaPunctuation: true,
  dictationLoadModelsOnAppStart: false,

  // Export Safeguards
  showPhiReminderOnExport: true,

  // Terminology / Phrasebook
  phrasebookUse: [],
  phrasebookAvoid: [],
};

export class SettingsStore {
  private static instance: SettingsStore;

  // Store settings in memory
  private legacySettings: LegacySettings = { ...legacySettingsDefaults };
  private legacyPrivacySettings: LegacyPrivacySettings = { ...legacyPrivacySettingsDefaults };

  // Persistence paths
  private settingsPath: string = '';
  private privacySettingsPath: string = '';

  // Loading state
  isLoaded: boolean = false;

  // Model/context budgeting hints
  modelProfile: 'auto' | 'small' | 'medium' | 'large' = 'auto';
  ctxHint?: number = undefined;   // user-provided context window hint (tokens)
  serverCtx?: number = undefined; // server-provided context window (tokens)

  private hasStorage(): boolean {
    return typeof globalThis !== 'undefined' && 'localStorage' in globalThis;
  }

  private getStoredItem(key: string): string | null {
    if (!this.hasStorage()) return null;
    try {
      return localStorage.getItem(key);
    } catch {
      return null;
    }
  }

  private setStoredItem(key: string, value: string): void {
    if (!this.hasStorage()) return;
    try {
      localStorage.setItem(key, value);
    } catch { }
  }

  private normalizeThemeName(theme: unknown): ThemeName | null {
    if (typeof theme !== 'string') return null;
    const trimmed = theme.trim();
    if (!trimmed) return null;
    if (KNOWN_THEME_NAMES.includes(trimmed as ThemeName)) {
      return trimmed as ThemeName;
    }
    return LEGACY_THEME_MIGRATIONS[trimmed] ?? null;
  }

  private constructor() {
    makeAutoObservable(this);
    this.initializeAsync();
  }

  public static getInstance(): SettingsStore {
    if (!SettingsStore.instance) {
      SettingsStore.instance = new SettingsStore();
    }
    return SettingsStore.instance;
  }

  // Generic getter for simple flags/settings by key (legacy convenience)
  getSetting<T = any>(key: string, defaultValue?: T): T {
    const ls: any = this.legacySettings as any;
    const lp: any = this.legacyPrivacySettings as any;
    if (key in ls) return ls[key] as T;
    if (key in lp) return lp[key] as T;
    return defaultValue as T;
  }

  getStabilityMode(): StabilityModeSetting {
    return this.legacySettings.stabilityMode || 'auto';
  }

  getStabilityDeviceHistory(key: string): StabilityDeviceHistory | undefined {
    return this.legacySettings.stabilityDeviceHistory?.[key];
  }

  async updateStabilityDeviceHistory(
    key: string,
    value: StabilityDeviceHistory,
  ): Promise<void> {
    const nextHistory = {
      ...(this.legacySettings.stabilityDeviceHistory || {}),
      [key]: value,
    };
    await this.updateLegacySettings({ stabilityDeviceHistory: nextHistory });
  }

  // ---- Model/context helpers ----
  setModelProfile(p: 'auto' | 'small' | 'medium' | 'large') {
    this.modelProfile = p;
  }

  setCtxHint(tokens?: number) {
    this.ctxHint = tokens && tokens > 0 ? Math.floor(tokens) : undefined;
  }

  setServerCtx(tokens?: number) {
    this.serverCtx = tokens && tokens > 0 ? Math.floor(tokens) : undefined;
  }

  getEffectiveWindow(): number {
    // Priority: explicit server value -> user hint -> profile defaults
    if (typeof this.serverCtx === 'number' && this.serverCtx > 0) return this.serverCtx;
    if (typeof this.ctxHint === 'number' && this.ctxHint > 0) return this.ctxHint;

    const defaults = {
      small: 4000,
      medium: 8000,
      large: 32000,
    } as const;

    const profile = this.modelProfile === 'auto' ? 'medium' : this.modelProfile;
    return defaults[profile as 'small' | 'medium' | 'large'];
  }

  /**
   * Initialize the settings store asynchronously
   */
  private async initializeAsync(): Promise<void> {
    try {
      if (typeof window === 'undefined') {
        runInAction(() => {
          this.isLoaded = true;
        });
        return;
      }

      // Get the app data directory path via backend command (more reliable in v2)
      const appDataPath = await invoke<string>('get_app_data_dir');
      if (!appDataPath || typeof appDataPath !== 'string') {
        logger.warn('SettingsStore', 'App data path unavailable; using in-memory defaults');
        runInAction(() => {
          this.isLoaded = true;
        });
        return;
      }

      // Basic separator handling for Windows/Unix
      const sep = appDataPath.includes('\\') ? '\\' : '/';
      runInAction(() => {
        this.settingsPath = `${appDataPath}${sep}settings.json`;
        this.privacySettingsPath = `${appDataPath}${sep}privacy-settings.json`;
      });

      logger.info('SettingsStore', `Settings paths: ${this.settingsPath}, ${this.privacySettingsPath}`);

      // Load existing settings
      await this.loadLegacySettings();
      await this.loadLegacyPrivacySettings();

      runInAction(() => {
        this.isLoaded = true;
      });
      logger.info('SettingsStore', 'Settings store initialized successfully');
    } catch (error) {
      // Handle permission errors gracefully - they're warnings, not critical failures
      if (error && typeof error === 'object' && 'message' in error &&
        typeof error.message === 'string' && error.message.includes('not allowed. Permissions')) {
        logger.warn('SettingsStore', 'Permission warning (using defaults):', { error });
      } else {
        logger.error('SettingsStore', 'Failed to initialize settings store', { error });
      }
      // Use defaults if loading fails
      runInAction(() => {
        this.isLoaded = true;
      });
    }
  }

  /**
   * Load legacy settings from localStorage or file system
   */
  private async loadLegacySettings(): Promise<void> {
    try {
      // First try to load from file system
      const settingsExists = await invoke<boolean>('file_exists', { path: this.settingsPath });
      if (settingsExists) {
        const settingsJson = await invoke<string>('load_settings', { path: this.settingsPath });
        const loadedSettings = JSON.parse(settingsJson);
        const hasThemeInLoadedSettings = Object.prototype.hasOwnProperty.call(loadedSettings, 'theme');
        const loadedTheme = this.normalizeThemeName((loadedSettings as any)?.theme);
        const standaloneTheme = this.normalizeThemeName(this.getStoredItem('theme'));
        const resolvedTheme = loadedTheme || standaloneTheme || legacySettingsDefaults.theme;
        const shouldPersistTheme = !hasThemeInLoadedSettings || (loadedTheme !== (loadedSettings as any)?.theme) || (!!standaloneTheme && !loadedTheme);

        runInAction(() => {
          this.legacySettings = { ...legacySettingsDefaults, ...loadedSettings, theme: resolvedTheme };

          // Backfill defaults for critical fields if they are empty
          if (!this.legacySettings.defaultTemplate) {
            this.legacySettings.defaultTemplate = legacySettingsDefaults.defaultTemplate;
          }
          if (!this.legacySettings.defaultStyleCard) {
            this.legacySettings.defaultStyleCard = legacySettingsDefaults.defaultStyleCard;
          }
        });
        if (shouldPersistTheme) {
          try {
            await this.saveLegacySettings();
          } catch (persistError) {
            logger.warn('SettingsStore', 'Theme normalization persistence failed', { persistError });
          }
        }
        logger.info('SettingsStore', 'Legacy settings loaded from file');
      } else {
        // Try to load from localStorage (migration)
        const localStorageSettings = this.getStoredItem('settings');
        if (localStorageSettings) {
          const parsed = JSON.parse(localStorageSettings);
          const parsedTheme = this.normalizeThemeName((parsed as any)?.theme);
          const standaloneTheme = this.normalizeThemeName(this.getStoredItem('theme'));
          const resolvedTheme = parsedTheme || standaloneTheme || legacySettingsDefaults.theme;
          runInAction(() => {
            this.legacySettings = { ...legacySettingsDefaults, ...parsed, theme: resolvedTheme };
          });
          // Save to file system for future use
          await this.saveLegacySettings();
          logger.info('SettingsStore', 'Legacy settings migrated from localStorage');
        } else {
          // Use defaults
          const standaloneTheme = this.normalizeThemeName(this.getStoredItem('theme'));
          runInAction(() => {
            this.legacySettings = {
              ...legacySettingsDefaults,
              ...(standaloneTheme ? { theme: standaloneTheme } : {})
            };
          });
          if (standaloneTheme) {
            try {
              await this.saveLegacySettings();
            } catch (persistError) {
              logger.warn('SettingsStore', 'Standalone theme migration persistence failed', { persistError });
            }
          }
        }
      }
    } catch (error) {
      logger.error('SettingsStore', 'Failed to load legacy settings', { error });
      runInAction(() => {
        this.legacySettings = { ...legacySettingsDefaults };
      });
    }
  }

  /**
   * Load legacy privacy settings from localStorage or file system
   */
  private async loadLegacyPrivacySettings(): Promise<void> {
    try {
      // First try to load from file system
      const privacySettingsExists = await invoke<boolean>('file_exists', { path: this.privacySettingsPath });
      if (privacySettingsExists) {
        const privacySettingsJson = await invoke<string>('load_settings', { path: this.privacySettingsPath });
        const loadedPrivacySettings = JSON.parse(privacySettingsJson);
        runInAction(() => {
          this.legacyPrivacySettings = { ...legacyPrivacySettingsDefaults, ...loadedPrivacySettings };
        });
        logger.info('SettingsStore', 'Legacy privacy settings loaded from file');
        this.setStoredItem('privacySettings', JSON.stringify(this.legacyPrivacySettings));
      } else {
        // Try to load from localStorage (migration)
        const localStoragePrivacySettings = this.getStoredItem('privacySettings');
        if (localStoragePrivacySettings) {
          const parsed = JSON.parse(localStoragePrivacySettings);
          runInAction(() => {
            this.legacyPrivacySettings = { ...legacyPrivacySettingsDefaults, ...parsed };
          });
          // Save to file system for future use
          await this.saveLegacyPrivacySettings();
          logger.info('SettingsStore', 'Legacy privacy settings migrated from localStorage');
        } else {
          // Use defaults
          runInAction(() => {
            this.legacyPrivacySettings = { ...legacyPrivacySettingsDefaults };
          });
          this.setStoredItem('privacySettings', JSON.stringify(this.legacyPrivacySettings));
        }
      }
    } catch (error) {
      logger.error('SettingsStore', 'Failed to load legacy privacy settings', { error });
      runInAction(() => {
        this.legacyPrivacySettings = { ...legacyPrivacySettingsDefaults };
      });
      this.setStoredItem('privacySettings', JSON.stringify(this.legacyPrivacySettings));
    }
  }

  /**
   * Save legacy settings to file system
   */
  private async saveLegacySettings(): Promise<void> {
    try {
      const settingsJson = JSON.stringify(this.legacySettings, null, 2);
      await invoke('save_settings', {
        path: this.settingsPath,
        contents: settingsJson,
      });
    } catch (error) {
      logger.error('SettingsStore', 'Failed to save legacy settings', { error });
      throw error;
    }
  }

  /**
   * Save legacy privacy settings to file system
   */
  private async saveLegacyPrivacySettings(): Promise<void> {
    try {
      const privacySettingsJson = JSON.stringify(this.legacyPrivacySettings, null, 2);
      await invoke('save_settings', {
        path: this.privacySettingsPath,
        contents: privacySettingsJson,
      });
    } catch (error) {
      logger.error('SettingsStore', 'Failed to save legacy privacy settings', { error });
      throw error;
    }
  }

  /**
   * Update legacy settings and persist
   */
  async updateLegacySettings(updates: Partial<LegacySettings>): Promise<void> {
    try {
      runInAction(() => {
        this.legacySettings = { ...this.legacySettings, ...updates, defaultExportType: 'pdf' };
      });
      await this.saveLegacySettings();
      this.emitSettingsChanged('legacySettings', updates);
      logger.info('SettingsStore', 'Legacy settings updated', { updates });
    } catch (error) {
      logger.error('SettingsStore', 'Failed to update legacy settings', { error });
      throw error;
    }
  }

  /**
   * Update legacy privacy settings and persist
   */
  async updateLegacyPrivacySettings(updates: Partial<LegacyPrivacySettings>): Promise<void> {
    try {
      runInAction(() => {
        this.legacyPrivacySettings = { ...this.legacyPrivacySettings, ...updates };
      });
      await this.saveLegacyPrivacySettings();
      this.setStoredItem('privacySettings', JSON.stringify(this.legacyPrivacySettings));
      this.emitSettingsChanged('legacyPrivacySettings', updates);
      logger.info('SettingsStore', 'Legacy privacy settings updated', { updates });
    } catch (error) {
      logger.error('SettingsStore', 'Failed to update legacy privacy settings', { error });
      throw error;
    }
  }

  /**
   * Get legacy settings (for Settings.tsx compatibility)
   */
  getLegacySettings(): LegacySettings {
    return { ...this.legacySettings, defaultExportType: 'pdf' };
  }

  /**
   * Get legacy privacy settings (for PrivacySettings.tsx compatibility)
   */
  getLegacyPrivacySettings(): LegacyPrivacySettings {
    return { ...this.legacyPrivacySettings };
  }

  /**
   * Get unified settings (combines both legacy interfaces)
   */
  getUnifiedSettings(): UnifiedSettings {
    return {
      ...this.legacySettings,
      defaultExportType: 'pdf',
      ...this.legacyPrivacySettings,
    };
  }

  /**
   * Get settings file paths
   */
  getSettingsFilePaths(): { settings: string; privacySettings: string } {
    return {
      settings: this.settingsPath,
      privacySettings: this.privacySettingsPath,
    };
  }

  /**
   * Export all settings as JSON
   */
  exportAllSettings(): string {
    return JSON.stringify({
      legacySettings: this.legacySettings,
      legacyPrivacySettings: this.legacyPrivacySettings,
      exportTimestamp: new Date().toISOString(),
    }, null, 2);
  }

  /**
   * Import settings from JSON (for backup/restore)
   */
  async importAllSettings(settingsJson: string): Promise<void> {
    try {
      const imported = JSON.parse(settingsJson);

      if (imported.legacySettings) {
        runInAction(() => {
          this.legacySettings = { ...legacySettingsDefaults, ...imported.legacySettings };
          this.legacySettings.defaultExportType = 'pdf';
        });
        await this.saveLegacySettings();
      }

      if (imported.legacyPrivacySettings) {
        runInAction(() => {
          this.legacyPrivacySettings = { ...legacyPrivacySettingsDefaults, ...imported.legacyPrivacySettings };
        });
        await this.saveLegacyPrivacySettings();
      }

      logger.info('SettingsStore', 'Settings imported successfully');
    } catch (error) {
      logger.error('SettingsStore', 'Failed to import settings', { error });
      throw new Error('Failed to import settings. Please check the file format.');
    }
  }

  /**
   * Reset all settings to defaults.
   * Note: Preserves auditLogging since HIPAA compliance logs are encrypted,
   * tamper-evident, and retained for 6 years.
   */
  async resetAllToDefaults(): Promise<void> {
    try {
      runInAction(() => {
        this.legacySettings = { ...legacySettingsDefaults };
        this.legacyPrivacySettings = { ...legacyPrivacySettingsDefaults, auditLogging: this.legacyPrivacySettings.auditLogging };
      });

      await this.saveLegacySettings();
      await this.saveLegacyPrivacySettings();

      logger.info('SettingsStore', 'All settings reset to defaults (HIPAA audit logging preserved)');
    } catch (error) {
      logger.error('SettingsStore', 'Failed to reset settings', { error });
      throw error;
    }
  }

  /**
   * Emit settings changed event for live updates
   */
  private emitSettingsChanged(type: string, changes: any): void {
    try {
      // Emit event using Tauri invoke (this will be picked up by other windows)
      invoke('settings_changed', {
        type,
        changes,
        timestamp: Date.now()
      }).catch(error => {
        // Ignore errors if no listeners - this is expected
        logger.debug('SettingsStore', 'No settings change listeners', { error });
      });
    } catch (error) {
      logger.debug('SettingsStore', 'Failed to emit settings change event', { error });
    }
  }

  /**
   * Listen for settings changes from other windows (placeholder)
   */
  async listenForSettingsChanges(): Promise<void> {
    try {
      // This would be implemented with Tauri's event system
      logger.debug('SettingsStore', 'Settings change listener setup');
    } catch (error) {
      logger.error('SettingsStore', 'Failed to setup settings change listener', { error });
    }
  }
}

// Export singleton instance
export const settingsStore = SettingsStore.getInstance();
