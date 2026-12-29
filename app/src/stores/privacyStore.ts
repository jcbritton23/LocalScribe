// app/src/stores/privacyStore.ts
import { makeAutoObservable } from "mobx";
import { usageStore } from "./usageStore";

export type LocalMetrics = 'OFF' | 'SESSION' | 'PERSISTED';

export type PrivacyState = {
  localMetrics: LocalMetrics;
  includeThroughputByTemplate: boolean;
  auditLogging: boolean;
  lastAuditExport: number | null;
  setLocalMetrics: (value: LocalMetrics) => void;
  setIncludeThroughputByTemplate: (value: boolean) => void;
  setAuditLogging: (value: boolean) => void;
  setLastAuditExport: (value: number) => void;
};

class PrivacyStore {
  localMetrics: LocalMetrics = 'OFF';
  includeThroughputByTemplate: boolean = false;
  auditLogging: boolean = true;
  lastAuditExport: number | null = null;

  private readonly STORAGE_KEY = 'localscribe_privacy_settings';

  private hasStorage(): boolean {
    return typeof globalThis !== 'undefined' && 'localStorage' in globalThis;
  }

  constructor() {
    makeAutoObservable(this);
    this.loadSettings();
  }

  setLocalMetrics(value: LocalMetrics) {
    this.localMetrics = value;
    this.saveSettings();

    // Update usage store privacy state
    usageStore.setPrivacyState({
      localMetrics: this.localMetrics,
      includeThroughputByTemplate: this.includeThroughputByTemplate
    });
  }

  setIncludeThroughputByTemplate(value: boolean) {
    this.includeThroughputByTemplate = value;
    this.saveSettings();

    usageStore.setPrivacyState({
      localMetrics: this.localMetrics,
      includeThroughputByTemplate: this.includeThroughputByTemplate
    });
  }

  setAuditLogging(value: boolean) {
    this.auditLogging = value;
    this.saveSettings();
  }

  setLastAuditExport(value: number) {
    this.lastAuditExport = value;
    this.saveSettings();
  }

  resetToDefaults(opts?: { preserveAuditLogging?: boolean }) {
    const preserveAuditLogging = opts?.preserveAuditLogging ?? true;
    const auditLogging = preserveAuditLogging ? this.auditLogging : true;
    this.localMetrics = 'OFF';
    this.includeThroughputByTemplate = false;
    this.auditLogging = auditLogging;
    this.lastAuditExport = null;
    this.saveSettings();
    usageStore.setPrivacyState({
      localMetrics: this.localMetrics,
      includeThroughputByTemplate: this.includeThroughputByTemplate
    });
  }

  get statusPills() {
    const pills = [];

    if (this.localMetrics === 'SESSION') {
      pills.push({ text: 'Local - not saved after quit', variant: 'info' as const });
    } else if (this.localMetrics === 'PERSISTED') {
      pills.push({ text: 'Local - persisted', variant: 'success' as const });
    }

    return pills;
  }

  private loadSettings() {
    if (!this.hasStorage()) {
      usageStore.setPrivacyState({
        localMetrics: this.localMetrics,
        includeThroughputByTemplate: this.includeThroughputByTemplate
      });
      return;
    }
    try {
      const stored = localStorage.getItem(this.STORAGE_KEY);
      if (stored) {
        const settings = JSON.parse(stored);
        this.localMetrics = settings.localMetrics || 'OFF';
        this.includeThroughputByTemplate = settings.includeThroughputByTemplate || false;
        this.auditLogging = settings.auditLogging || false;
        this.lastAuditExport = settings.lastAuditExport || null;
      }
    } catch (e) {
      console.warn('Failed to load privacy settings:', e);
    }

    // Initialize usage store with current settings
    usageStore.setPrivacyState({
      localMetrics: this.localMetrics,
      includeThroughputByTemplate: this.includeThroughputByTemplate
    });
  }

  private saveSettings() {
    if (!this.hasStorage()) {
      return;
    }
    try {
      const settings = {
        localMetrics: this.localMetrics,
        includeThroughputByTemplate: this.includeThroughputByTemplate,
        auditLogging: this.auditLogging,
        lastAuditExport: this.lastAuditExport
      };
      localStorage.setItem(this.STORAGE_KEY, JSON.stringify(settings));
    } catch (e) {
      console.warn('Failed to save privacy settings:', e);
    }
  }
}

export const privacyStore = new PrivacyStore();
