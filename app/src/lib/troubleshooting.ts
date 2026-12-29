import type { Logger, SystemInfo } from './logger';

import { writeTextFile } from '@tauri-apps/plugin-fs';
import { saveDialogWithPrivacyGuard } from './dialogWithPrivacyGuard';

// Helper to safely stringify objects with circular references
const safeStringify = (obj: any) => {
    const cache = new Set();
    return JSON.stringify(obj, (key, value) => {
        if (typeof value === 'object' && value !== null) {
            if (cache.has(value)) {
                // Circular reference found, discard key
                return '[Circular]';
            }
            // Store value in our collection
            cache.add(value);
        }
        return value;
    }, 2);
};

// Standalone report generator to ensure availability
// Moved here to avoid import cycles and build caching issues
export const createTroubleshootingReport = async (loggerInstance: Logger, additionalContext?: Record<string, any>) => {
    try {
        const breadcrumbs = (typeof loggerInstance.getBreadcrumbs === 'function')
            ? loggerInstance.getBreadcrumbs()
            : ((loggerInstance as any).breadcrumbs || []);

        const logs = loggerInstance.getLogs();
        const settings = loggerInstance.getSettings();

        const memoryUsage = (performance as any).memory ? {
            jsHeapSizeLimit: (performance as any).memory.jsHeapSizeLimit,
            totalJSHeapSize: (performance as any).memory.totalJSHeapSize,
            usedJSHeapSize: (performance as any).memory.usedJSHeapSize
        } : 'Not available';

        const systemInfo: SystemInfo = {
            appVersion: '1.0.0',
            platform: navigator.userAgent,
            timestamp: new Date().toISOString(),
            settings: settings
        };

        const diagnosticLogs = logs.filter(entry =>
            entry.level === 'error' ||
            entry.level === 'warn' ||
            entry.category.startsWith('SYSTEM')
        );

        // Export only explicitly allowlisted technical fields. Audio transcripts,
        // filenames, device names, URLs, and arbitrary event messages stay out.
        const { troubleshootingStore } = await import('../stores/troubleshootingStore');
        const allowedAudioMetadata = new Set([
            'engine', 'wsSeq', 'closeCode', 'wasClean', 'chunkIntervalMs',
            'cycleId', 'trigger', 'reason', 'blobBytes', 'textChars',
            'segmentCount', 'durationSec', 'coverageRatio', 'fallbackUsed',
            'recordedSeconds', 'transcribedSeconds', 'transcriptChars',
            'successfulChunks', 'transcriptionErrors', 'framesSent',
            'wsMessages', 'partials', 'finals', 'sendErrors', 'pass',
            'pendingChunks', 'inFlight', 'drainRequested', 'recentVoiceMs'
        ]);
        const audioDiagnostics = troubleshootingStore.getEventsByBucket('audio').slice(-50).map((event) => ({
            timestamp: event.timestamp,
            code: event.code,
            severity: event.severity,
            metadata: Object.fromEntries(
                Object.entries(event.metadata || {}).filter(([key, value]) =>
                    allowedAudioMetadata.has(key) &&
                    (value === null || ['string', 'number', 'boolean'].includes(typeof value))
                )
            )
        }));

        const report = {
            _meta: {
                title: "LocalScribe Troubleshooting Report",
                generatedAt: new Date().toISOString(),
                scope: "Recent application lifecycle events, system health, and PHI-safe dictation/session recording diagnostics",
                note: "This report contains sanitized configuration and diagnostic logs. No transcript text, audio, PHI, filenames, microphone names, or authentication URLs are included."
            },
            system: {
                ...systemInfo,
                screen: {
                    width: window.screen.width,
                    height: window.screen.height,
                    dpr: window.devicePixelRatio
                },
                memory: memoryUsage
            },
            ...additionalContext,
            sessionHistory: {
                breadcrumbs: breadcrumbs,
                recentErrors: diagnosticLogs.slice(-50),
                audioDiagnostics
            },
            config: {
                privacyMode: settings.level,
                retentionDays: settings.retention,
                auditEnabled: settings.auditLoggingEnabled ?? false
            }
        };

        const content = safeStringify(report);
        const filename = `localscribe-diagnostics-${new Date().toISOString().split('T')[0]}.json`;

        try {
            const path = await saveDialogWithPrivacyGuard({
                defaultPath: filename,
                filters: [{
                    name: 'JSON',
                    extensions: ['json']
                }]
            });

            if (path) {
                await writeTextFile(path, content);
                return true;
            }
            return false;
        } catch (tauriError) {
            console.error('[Troubleshoot] Tauri save/write failed, falling back to browser download:', tauriError);
            const blob = new Blob([content], { type: 'application/json' });
            const url = URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url;
            a.download = filename;
            a.click();
            URL.revokeObjectURL(url);
            return true;
        }
    } catch (e) {
        console.error('[Troubleshoot] CRITICAL ERROR in createTroubleshootingReport:', e);
        throw e;
    }
};
