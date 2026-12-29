// app/src/lib/logger.ts

// Force rebuild: Update logger definition
export type LogLevel = 'off' | 'minimal' | 'verbose';

export interface LogEntry {
  timestamp: string;
  level: 'info' | 'warn' | 'error' | 'debug';
  category: string;
  message: string;
  metadata?: Record<string, any>;
}

export interface LoggerSettings {
  level: LogLevel;
  retention: number; // days, 0 = ephemeral (memory only)
  practiceFooter?: string;
  auditLoggingEnabled?: boolean;
  auditRetentionDays?: number;
  persistenceEnabled?: boolean;
}

export interface SystemInfo {
  appVersion: string;
  platform: string;
  timestamp: string;
  settings: Record<string, any>;
}

export class Logger {
  private settings: LoggerSettings;
  private ringBuffer: LogEntry[] = [];
  private maxBufferSize = 1000; // Maximum entries in memory
  private auditBuffer: LogEntry[] = [];
  private maxAuditBufferSize = 2000; // Maximum entries in memory for audit/activity log
  private static readonly STORAGE_KEY = 'localscribe_debug_logs';
  private static readonly AUDIT_STORAGE_KEY = 'localscribe_activity_log';

  constructor() {
    this.settings = {
      level: 'off',
      retention: -1,
      auditRetentionDays: 30,
      // Default to memory-only logs unless the user explicitly opts in.
      persistenceEnabled: false
    };
    this.loadSettings();

    if (this.settings.persistenceEnabled) {
      this.loadLogsFromStorage();
      this.loadAuditLogsFromStorage();
    }
  }

  private loadSettings() {
    try {
      const saved = localStorage.getItem('privacySettings');
      const general = localStorage.getItem('settings');
      let persistenceEnabled = false;

      // Check general settings for the new toggle
      if (general) {
        const parsedGeneral = JSON.parse(general);
        if (typeof parsedGeneral.persistentLogging === 'boolean') {
          persistenceEnabled = parsedGeneral.persistentLogging;
        }
      }

      if (saved) {
        const parsed = JSON.parse(saved);
        const auditLoggingEnabled =
          typeof parsed.auditLogging === 'boolean' ? parsed.auditLogging : (parsed.auditLoggingEnabled ?? false);
        this.settings = {
          level: parsed.logLevel ?? 'off',
          retention: parsed.logRetention ?? -1,
          practiceFooter: parsed.practiceFooter ?? '',
          auditLoggingEnabled,
          auditRetentionDays: parsed.activityLogRetentionDays ?? 30,
          persistenceEnabled
        };
      } else {
        this.settings.persistenceEnabled = persistenceEnabled;
      }
    } catch (e) {
      console.warn('Failed to load logger settings');
    }
  }

  public updateSettings(settings: Partial<LoggerSettings>) {
    // If enabling persistence, load existing logs
    if (settings.persistenceEnabled && !this.settings.persistenceEnabled) {
      this.loadLogsFromStorage();
      this.loadAuditLogsFromStorage();
    }
    // If disabling, clear storage (optional, but safer for "turning it off")
    if (settings.persistenceEnabled === false && this.settings.persistenceEnabled) {
      localStorage.removeItem(Logger.STORAGE_KEY);
      localStorage.removeItem(Logger.AUDIT_STORAGE_KEY);
    }

    this.settings = { ...this.settings, ...settings };
    // Not reloading all settings here to avoid overwriting passed args, but ensures consistency
  }

  private loadLogsFromStorage() {
    try {
      const stored = localStorage.getItem(Logger.STORAGE_KEY);
      if (stored) {
        const logs = JSON.parse(stored);
        if (Array.isArray(logs)) {
          // Merge? Or just set? For simplicity, we prepend stored logs if buffer is empty,
          // but usually loadLogs happens at startup.
          this.ringBuffer = [...logs, ...this.ringBuffer].slice(-this.maxBufferSize);
        }
      }
    } catch (e) {
      console.warn('Failed to load logs from storage', e);
    }
  }

  private loadAuditLogsFromStorage() {
    try {
      const stored = localStorage.getItem(Logger.AUDIT_STORAGE_KEY);
      if (stored) {
        const logs = JSON.parse(stored);
        if (Array.isArray(logs)) {
          this.auditBuffer = logs.slice(-this.maxAuditBufferSize);
          this.purgeOldAuditLogs();
        }
      }
    } catch (e) {
      console.warn('Failed to load audit logs from storage', e);
    }
  }

  private saveLogsToStorage() {
    if (!this.settings.persistenceEnabled) return;
    try {
      // Debounce could be good, but for now direct save.
      // We only save the last 50-100 to avoid hitting localStorage 5MB limit too fast with big metadata
      const subset = this.ringBuffer.slice(-100);
      localStorage.setItem(Logger.STORAGE_KEY, JSON.stringify(subset));
    } catch (e) {
      console.warn('Failed to save logs to storage', e);
    }
  }

  private saveAuditLogsToStorage() {
    if (!this.settings.persistenceEnabled) return;
    try {
      const subset = this.auditBuffer.slice(-this.maxAuditBufferSize);
      localStorage.setItem(Logger.AUDIT_STORAGE_KEY, JSON.stringify(subset));
    } catch (e) {
      console.warn('Failed to save audit logs to storage', e);
    }
  }

  private shouldLog(level: LogEntry['level']): boolean {
    // Automatic safe logging: Always capture Info, Warn, Error (unless explicitly OFF)
    // Debug requires verbose mode
    if (this.settings.level === 'off') return false;
    if (level === 'debug' && this.settings.level !== 'verbose') return false;
    return true;
  }

  private addToBuffer(entry: LogEntry) {
    this.ringBuffer.push(entry);

    // Maintain ring buffer size
    if (this.ringBuffer.length > this.maxBufferSize) {
      this.ringBuffer.shift();
    }

    this.saveLogsToStorage();
  }

  private purgeOldAuditLogs() {
    const days = this.settings.auditRetentionDays ?? 30;
    if (!Number.isFinite(days) || days <= 0) return;
    const cutoff = Date.now() - days * 24 * 60 * 60 * 1000;
    this.auditBuffer = this.auditBuffer.filter(entry => new Date(entry.timestamp).getTime() >= cutoff);
  }

  private addToAuditBuffer(entry: LogEntry) {
    this.auditBuffer.push(entry);
    if (this.auditBuffer.length > this.maxAuditBufferSize) {
      this.auditBuffer = this.auditBuffer.slice(-this.maxAuditBufferSize);
    }
    this.purgeOldAuditLogs();
    this.saveAuditLogsToStorage();
  }

  private getSettingsForLogging(): Record<string, any> {
    try {
      const privacySettings = localStorage.getItem('privacySettings');
      const generalSettings = localStorage.getItem('settings');

      const settings: Record<string, any> = {};

      if (privacySettings) {
        const parsed = JSON.parse(privacySettings);
        // Only include non-sensitive settings
        settings.privacy = {
          logLevel: parsed.logLevel,
          logRetention: parsed.logRetention,
          encryptLanguageLibrary: parsed.encryptLanguageLibrary,
          useSecureTempDirectory: parsed.useSecureTempDirectory,
          offlineOnlyMode: parsed.offlineOnlyMode
        };
      }

      if (generalSettings) {
        const parsed = JSON.parse(generalSettings);
        // Only include non-sensitive settings
        settings.general = {
          theme: parsed.theme,
          density: parsed.density,
          tooltips: parsed.tooltips,
          processingEngine: parsed.processingEngine,
          selectedGpuDevice: parsed.selectedGpuDevice,
          streamChunkSize: parsed.streamChunkSize,
          maxConcurrentJobs: parsed.maxConcurrentJobs
        };
      }

      return settings;
    } catch (e) {
      return { error: 'Failed to parse settings' };
    }
  }

  public info(category: string, message: string, metadata?: Record<string, any>) {
    if (!this.shouldLog('info')) return;

    const entry: LogEntry = {
      timestamp: new Date().toISOString(),
      level: 'info',
      category,
      message,
      metadata
    };

    this.addToBuffer(entry);
    console.log(`[INFO] [${category}] ${message}`, metadata);
  }

  public warn(category: string, message: string, metadata?: Record<string, any>) {
    if (!this.shouldLog('warn')) return;

    const entry: LogEntry = {
      timestamp: new Date().toISOString(),
      level: 'warn',
      category,
      message,
      metadata
    };

    this.addToBuffer(entry);
    console.warn(`[WARN] [${category}] ${message}`, metadata);
  }

  public error(category: string, message: string, metadata?: Record<string, any>) {
    if (!this.shouldLog('error')) return;

    const entry: LogEntry = {
      timestamp: new Date().toISOString(),
      level: 'error',
      category,
      message,
      metadata
    };

    this.addToBuffer(entry);
    console.error(`[ERROR] [${category}] ${message}`, metadata);
  }

  public debug(category: string, message: string, metadata?: Record<string, any>) {
    if (!this.shouldLog('debug')) return;

    const entry: LogEntry = {
      timestamp: new Date().toISOString(),
      level: 'debug',
      category,
      message,
      metadata
    };

    this.addToBuffer(entry);
    console.debug(`[DEBUG] [${category}] ${message}`, metadata);
  }

  // Special method for system events (never logs draft content)
  public system(category: string, message: string, metadata?: Record<string, any>) {
    if (!this.shouldLog('info')) return;

    const entry: LogEntry = {
      timestamp: new Date().toISOString(),
      level: 'info',
      category: `SYSTEM:${category}`,
      message,
      metadata
    };

    this.addToBuffer(entry);
    console.log(`[SYSTEM] [${category}] ${message}`, metadata);
  }

  // Compliance Audit Log - dedicated stream for security events
  public audit(category: 'AUTH' | 'SECURITY' | 'EXPORT' | 'PROOF', message: string, metadata?: Record<string, any>) {
    if (!this.settings.auditLoggingEnabled) return;

    // Audit logs are always preserved if enabled, essentially FORCE INFO level for these categories
    const entry: LogEntry = {
      timestamp: new Date().toISOString(),
      level: 'info', // Stored as info, but conceptually critical
      category: `AUDIT:${category}`,
      message,
      metadata
    };

    this.addToAuditBuffer(entry);
    console.info(`[AUDIT] [${category}] ${message}`, metadata);
  }

  // Get current logs (for debugging/testing)
  public getLogs(): LogEntry[] {
    return [...this.ringBuffer];
  }

  // Get logs as formatted text (for export)
  public getLogsAsText(): string {
    const lines = this.ringBuffer.map(entry => {
      const meta = entry.metadata ? ` ${JSON.stringify(entry.metadata)}` : '';
      return `[${entry.timestamp}] [${entry.level.toUpperCase()}] [${entry.category}] ${entry.message}${meta}`;
    });

    let output = lines.join('\n');

    if (this.settings.practiceFooter) {
      output += `\n\n--- Practice Footer ---\n${this.settings.practiceFooter}`;
    }

    return output;
  }

  // Clear all logs (for testing)
  public clearLogs() {
    this.ringBuffer = [];
  }

  // Get current settings
  public getSettings(): LoggerSettings {
    return { ...this.settings };
  }

  // Export logs to file (for user download)
  public exportLogs(): void {
    const content = this.getLogsAsText();
    const blob = new Blob([content], { type: 'text/plain' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `localscribe-logs-${new Date().toISOString().split('T')[0]}.txt`;
    a.click();
    URL.revokeObjectURL(url);
  }

  private breadcrumbs: string[] = [];
  private maxBreadcrumbs = 100;

  // Track UI interactions without data
  public breadcrumb(message: string) {
    this.breadcrumbs.push(`[${new Date().toISOString().split('T')[1].slice(0, 8)}] ${message}`);
    if (this.breadcrumbs.length > this.maxBreadcrumbs) {
      this.breadcrumbs.shift();
    }
  }

  public getBreadcrumbs(): string[] {
    return this.breadcrumbs;
  }

  // Generate a comprehensive troubleshooting report
  public async generateTroubleshootingReport(additionalContext?: Record<string, any>) {
    const { createTroubleshootingReport } = await import('./troubleshooting');
    return createTroubleshootingReport(this as any, additionalContext);
  }


  // Get recent audit logs for preview
  public getRecentAuditLogs(count: number = 3): LogEntry[] {
    return this.auditBuffer
      .sort((a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime())
      .slice(0, count);
  }

  // Get all audit logs
  public getAuditLogs(): LogEntry[] {
    return [...this.auditBuffer];
  }

  // Clear only audit logs
  public clearAuditLogs() {
    this.auditBuffer = [];
    if (this.settings.persistenceEnabled) {
      localStorage.removeItem(Logger.AUDIT_STORAGE_KEY);
    }
  }

  // Set retention period
  public setRetention(days: number) {
    this.updateSettings({ retention: days });
  }

  // Set audit/activity log retention period
  public setAuditRetention(days: number) {
    this.updateSettings({ auditRetentionDays: days });
    this.purgeOldAuditLogs();
    this.saveAuditLogsToStorage();
  }

  // Export audit logs with filtering
  public exportAuditLogs(options: {
    timeRange: '24h' | '7d' | '30d' | 'all';
    format: 'csv' | 'json';
  }): void {
    let logs = this.getAuditLogs();

    // Filter by time range
    if (options.timeRange !== 'all') {
      const now = new Date();
      const cutoff = new Date();
      if (options.timeRange === '24h') cutoff.setHours(now.getHours() - 24);
      if (options.timeRange === '7d') cutoff.setDate(now.getDate() - 7);
      if (options.timeRange === '30d') cutoff.setDate(now.getDate() - 30);

      logs = logs.filter(entry => new Date(entry.timestamp) >= cutoff);
    }

    let content = '';
    let mimeType = '';
    let extension = '';

    if (options.format === 'json') {
      content = JSON.stringify(logs, null, 2);
      mimeType = 'application/json';
      extension = 'json';
    } else {
      // CSV Format
      const headers = ['Timestamp', 'Level', 'Category', 'Message', 'Metadata'];
      const rows = logs.map(log => {
        const meta = log.metadata ? JSON.stringify(log.metadata).replace(/"/g, '""') : '';
        return [
          `"${log.timestamp}"`,
          `"${log.level}"`,
          `"${log.category}"`,
          `"${log.message.replace(/"/g, '""')}"`,
          `"${meta}"`
        ].join(',');
      });
      content = [headers.join(','), ...rows].join('\n');
      mimeType = 'text/csv';
      extension = 'csv';
    }

    const blob = new Blob([content], { type: mimeType });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `localscribe-activity-log-${options.timeRange}-${new Date().toISOString().split('T')[0]}.${extension}`;
    a.click();
    URL.revokeObjectURL(url);
  }
}

// Convenience functions for common logging patterns
export function logInfo(category: string, message: string, metadata?: Record<string, any>) {
  logger.info(category, message, metadata);
}

export function logWarn(category: string, message: string, metadata?: Record<string, any>) {
  logger.warn(category, message, metadata);
}

export function logError(category: string, message: string, metadata?: Record<string, any>) {
  logger.error(category, message, metadata);
}

export function logDebug(category: string, message: string, metadata?: Record<string, any>) {
  logger.debug(category, message, metadata);
}

export function logSystem(category: string, message: string, metadata?: Record<string, any>) {
  logger.system(category, message, metadata);
}

export function logAudit(category: 'AUTH' | 'SECURITY' | 'EXPORT' | 'PROOF', message: string, metadata?: Record<string, any>) {
  logger.audit(category, message, metadata);
}

// Create and export singleton instance
export const logger = new Logger();
