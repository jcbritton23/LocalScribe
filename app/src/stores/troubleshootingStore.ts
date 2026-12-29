import { makeAutoObservable, runInAction } from 'mobx';

// ============================================================================
// ERROR CODES - Organized by bucket
// ============================================================================

// Engine/IPC bucket
export type EngineErrorCode =
    | 'SIDECAR_START_FAILED'
    | 'SIDECAR_CRASHED'
    | 'IPC_CONNECT_FAIL'
    | 'IPC_TIMEOUT'
    | 'IPC_BAD_RESPONSE'
    | 'ATTACHMENTS_BACKEND_OFFLINE'
    | 'ENGINE_OK';

// Model bucket
export type ModelErrorCode =
    | 'MODEL_FILE_MISSING'
    | 'MODEL_FILE_UNREADABLE'
    | 'MODEL_FILE_BAD_HEADER'
    | 'MODEL_SMOKE_LOAD_FAIL'
    | 'MODEL_OK';

// Job bucket
export type JobErrorCode =
    | 'JOB_ENQUEUED'
    | 'JOB_QUEUED'
    | 'JOB_STARTED'
    | 'JOB_CANCELLED'
    | 'JOB_CANCEL_REQUESTED'
    | 'JOB_CANCEL_FAIL'
    | 'JOB_FAILED'
    | 'JOB_TIMEOUT'
    | 'JOB_RETRY_STARTED'
    | 'ATTACHMENTS_UPLOAD_FAILED'
    | 'ATTACHMENTS_PROCESSING_FAILED';

// Export bucket
export type ExportErrorCode =
    | 'EXPORT_PERMISSION_DENIED'
    | 'EXPORT_PATH_INVALID'
    | 'EXPORT_FILE_LOCKED'
    | 'EXPORT_ENGINE_FAIL'
    | 'EXPORT_OK';

// Performance bucket
export type PerformanceCode =
    | 'PERF_METRICS'
    | 'PERF_TOK_LOW'
    | 'PERF_TOK_GOOD'
    | 'PERF_NO_FIRST_TOKEN'
    | 'PERF_STALL_WARNING'
    | 'PERF_STALL_ABORT';

// Update bucket
export type UpdateErrorCode =
    | 'UPDATE_DEFERRED_ATTACHMENTS'
    | 'UPDATE_DEFERRED_TEXT'
    | 'UPDATE_CHECK_STARTED'
    | 'UPDATE_CHECK_FAILED'
    | 'UPDATE_CHECK_SUCCESS'
    | 'UPDATE_AVAILABLE'
    | 'UPDATE_DEFER';

// Audio/Dictation bucket (Studio tier)
export type AudioErrorCode =
    | 'DICTATION_MIC_NOT_FOUND'
    | 'DICTATION_PERMISSION_DENIED'
    | 'DICTATION_BACKEND_OFFLINE'
    | 'DICTATION_LIVE_MODEL_MISSING'
    | 'DICTATION_SESSION_MODEL_MISSING'
    | 'DICTATION_TRANSCRIBE_PARTIAL'
    | 'DICTATION_TRANSCRIBE_FAILED'
    | 'DICTATION_ENGINE_FAIL'
    | 'DICTATION_TIMEOUT'
    | 'DICTATION_LIVE_STARTED'
    | 'DICTATION_LIVE_STOPPED'
    | 'DICTATION_LIVE_SOCKET_OPENED'
    | 'DICTATION_LIVE_SOCKET_CLOSED'
    | 'DICTATION_SESSION_STARTED'
    | 'DICTATION_SESSION_PAUSED'
    | 'DICTATION_SESSION_RESUMED'
    | 'DICTATION_SESSION_CHUNK_COMPLETED'
    | 'DICTATION_SESSION_FALLBACK_USED'
    | 'DICTATION_SESSION_FINALIZED'
    | 'DICTATION_SESSION_DRAIN_INCOMPLETE'
    | 'AUDIO_OK';

// GPU/Resources bucket
export type GpuErrorCode =
    | 'GPU_INIT_FAILED'
    | 'GPU_OOM'
    | 'GPU_DRIVER_OUTDATED'
    | 'VULKAN_NOT_AVAILABLE'
    | 'GPU_OUTPUT_CORRUPT'
    | 'MODEL_TOO_LARGE_FOR_VRAM'
    | 'CPU_FALLBACK_TRIGGERED'
    | 'CTX_SIZE_REDUCED';

// Combined error code type
export type ErrorCode =
    | EngineErrorCode
    | ModelErrorCode
    | JobErrorCode
    | ExportErrorCode
    | PerformanceCode
    | UpdateErrorCode
    | AudioErrorCode
    | GpuErrorCode;

// Bucket types
export type TroubleshootingBucket =
    | 'engine'
    | 'model'
    | 'job'
    | 'export'
    | 'performance'
    | 'update'
    | 'audio'
    | 'gpu';

// ============================================================================
// EVENT STRUCTURE
// ============================================================================

export interface TroubleshootingEvent {
    id: string;
    timestamp: string;
    code: ErrorCode;
    bucket: TroubleshootingBucket;
    message: string;
    severity: 'info' | 'warning' | 'error';
    metadata?: Record<string, any>;
}

// ============================================================================
// FIX ACTION DEFINITIONS
// ============================================================================

export interface FixAction {
    id: string;
    label: string;
    description: string;
    bucket: TroubleshootingBucket;
    undoable: boolean;
    execute: () => Promise<FixResult>;
    undo?: () => Promise<void>;
}

export interface FixResult {
    success: boolean;
    message: string;
    undoData?: any;
}

// ============================================================================
// BUCKET STATUS
// ============================================================================

export type BucketHealth = 'healthy' | 'warning' | 'error' | 'unknown';

export interface BucketStatus {
    bucket: TroubleshootingBucket;
    health: BucketHealth;
    lastEvent?: TroubleshootingEvent;
    eventCount: number;
}

export type TroubleshootingActionId =
    | 'gpu_reduce'
    | 'cpu_fallback'
    | 'model_switch'
    | 'model_validate'
    | 'model_rescan'
    | 'export_folder_change'
    | 'mic_switch'
    | 'stt_reconnect'
    | 'attachments_reconnect'
    | 'engine_restart'
    | 'rescan_models'
    | 'diagnose_all'
    | 'other';

export interface LastTroubleshootingAction {
    id: TroubleshootingActionId;
    label: string;
    undoable: boolean;
    timestamp: string;
    status: 'applied' | 'undone' | 'failed';
    actualState?: string;
}

// ============================================================================
// UNDO STATE
// ============================================================================

interface UndoState {
    previousModelPath?: string;
    previousExportFolder?: string;
    previousGpuLayers?: number;
    previousCtxSize?: number;
    previousBackend?: 'vulkan' | 'metal' | 'cpu';
    previousMicDeviceId?: string;
}

// ============================================================================
// STORE
// ============================================================================

const MAX_EVENTS_IN_MEMORY = 50;
const MAX_EVENTS_IN_EXPORT = 200;
const STORAGE_KEY = 'localscribe_troubleshooting_events';
const RECENT_WINDOW_MS = 15 * 60 * 1000;
const SUCCESS_CODES_BY_BUCKET: Partial<Record<TroubleshootingBucket, ErrorCode>> = {
    engine: 'ENGINE_OK',
    model: 'MODEL_OK',
    export: 'EXPORT_OK',
    audio: 'AUDIO_OK',
};

class TroubleshootingStore {
    // Event buffer
    events: TroubleshootingEvent[] = [];

    // Undo state (session-level, not persisted)
    undoState: UndoState = {};

    // Last action taken (for "What changed" display)
    lastAction: LastTroubleshootingAction | null = null;

    // Loading state
    isLoaded = false;

    private hasStorage(): boolean {
        return typeof globalThis !== 'undefined' && 'localStorage' in globalThis;
    }

    constructor() {
        makeAutoObservable(this);
        this.loadFromStorage();
    }

    // ============================================================================
    // EVENT MANAGEMENT
    // ============================================================================

    /**
     * Add a troubleshooting event
     */
    addEvent(
        code: ErrorCode,
        bucket: TroubleshootingBucket,
        message: string,
        severity: 'info' | 'warning' | 'error' = 'info',
        metadata?: Record<string, any>
    ) {
        const event: TroubleshootingEvent = {
            id: `${Date.now()}-${Math.random().toString(36).slice(2, 9)}`,
            timestamp: new Date().toISOString(),
            code,
            bucket,
            message,
            severity,
            metadata,
        };

        runInAction(() => {
            this.events.push(event);
            // Cap in-memory events
            if (this.events.length > MAX_EVENTS_IN_MEMORY) {
                this.events = this.events.slice(-MAX_EVENTS_IN_MEMORY);
            }
        });

        this.saveToStorage();
        return event;
    }

    /**
     * Get events for a specific bucket
     */
    getEventsByBucket(bucket: TroubleshootingBucket): TroubleshootingEvent[] {
        return this.events.filter(e => e.bucket === bucket);
    }

    /**
     * Get recent events (for UI display)
     */
    getRecentEvents(count = 20): TroubleshootingEvent[] {
        return this.events.slice(-count).reverse();
    }

    /**
     * Get events for export (larger cap)
     */
    getEventsForExport(): TroubleshootingEvent[] {
        return this.events.slice(-MAX_EVENTS_IN_EXPORT);
    }

    /**
     * Clear all events
     */
    clearEvents() {
        runInAction(() => {
            this.events = [];
        });
        this.saveToStorage();
    }

    // ============================================================================
    // BUCKET STATUS
    // ============================================================================

    /**
     * Get health status for a bucket
     */
    getBucketStatus(bucket: TroubleshootingBucket): BucketStatus {
        const bucketEvents = this.getEventsByBucket(bucket);
        const recentEvents = bucketEvents.filter(
            e => Date.now() - new Date(e.timestamp).getTime() < RECENT_WINDOW_MS
        );
        let recentErrors = recentEvents.filter(
            e => e.severity === 'error' &&
                Date.now() - new Date(e.timestamp).getTime() < RECENT_WINDOW_MS
        );
        let recentWarnings = recentEvents.filter(
            e => e.severity === 'warning' &&
                Date.now() - new Date(e.timestamp).getTime() < RECENT_WINDOW_MS
        );

        // If we have a newer success event for this bucket, suppress stale warning/error health.
        const successCode = SUCCESS_CODES_BY_BUCKET[bucket];
        if (successCode) {
            const lastSuccess = recentEvents
                .filter(e => e.code === successCode)
                .slice(-1)[0];
            const lastProblem = recentEvents
                .filter(e => e.severity === 'warning' || e.severity === 'error')
                .slice(-1)[0];

            if (lastSuccess && (!lastProblem || new Date(lastSuccess.timestamp) >= new Date(lastProblem.timestamp))) {
                recentErrors = [];
                recentWarnings = [];
            }
        }

        let health: BucketHealth = 'healthy';
        if (recentErrors.length > 0) {
            health = 'error';
        } else if (recentWarnings.length > 0) {
            health = 'warning';
        } else if (bucketEvents.length === 0) {
            health = 'unknown';
        }

        return {
            bucket,
            health,
            lastEvent: bucketEvents[bucketEvents.length - 1],
            eventCount: bucketEvents.length,
        };
    }

    /**
     * Get all bucket statuses
     */
    getAllBucketStatuses(): BucketStatus[] {
        const buckets: TroubleshootingBucket[] = [
            'engine', 'model', 'job', 'export', 'performance', 'update', 'audio', 'gpu'
        ];
        return buckets.map(b => this.getBucketStatus(b));
    }

    // ============================================================================
    // UNDO STATE MANAGEMENT
    // ============================================================================

    /**
     * Save undo data for a specific key
     */
    saveUndoState(key: keyof UndoState, value: any) {
        runInAction(() => {
            (this.undoState as any)[key] = value;
        });
        this.saveToStorage();
    }

    /**
     * Get undo value
     */
    getUndoValue<K extends keyof UndoState>(key: K): UndoState[K] {
        return this.undoState[key];
    }

    /**
     * Clear undo state for a key
     */
    clearUndoState(key: keyof UndoState) {
        runInAction(() => {
            delete (this.undoState as any)[key];
        });
        this.saveToStorage();
    }

    // ============================================================================
    // LAST ACTION TRACKING
    // ============================================================================

    /**
     * Record the last fix action taken
     */
    recordAction(
        label: string,
        undoable: boolean,
        details?: {
            id?: TroubleshootingActionId;
            actualState?: string;
        }
    ) {
        runInAction(() => {
            this.lastAction = {
                id: details?.id || 'other',
                label,
                undoable,
                timestamp: new Date().toISOString(),
                status: 'applied',
                actualState: details?.actualState,
            };
        });
        this.saveToStorage();
    }

    markLastActionUndone(actualState: string) {
        if (!this.lastAction) return;
        runInAction(() => {
            this.lastAction = {
                ...this.lastAction!,
                undoable: false,
                status: 'undone',
                actualState,
                timestamp: new Date().toISOString(),
            };
        });
        this.saveToStorage();
    }

    markLastActionFailed(actualState: string) {
        if (!this.lastAction) return;
        runInAction(() => {
            this.lastAction = {
                ...this.lastAction!,
                status: 'failed',
                actualState,
                timestamp: new Date().toISOString(),
            };
        });
        this.saveToStorage();
    }

    /**
     * Clear last action
     */
    clearLastAction() {
        runInAction(() => {
            this.lastAction = null;
        });
        this.saveToStorage();
    }

    // ============================================================================
    // PERSISTENCE
    // ============================================================================

    private loadFromStorage() {
        if (!this.hasStorage()) {
            runInAction(() => {
                this.isLoaded = true;
            });
            return;
        }
        try {
            const stored = localStorage.getItem(STORAGE_KEY);
            if (stored) {
                const parsed = JSON.parse(stored);

                // Handle legacy array format
                if (Array.isArray(parsed)) {
                    runInAction(() => {
                        this.events = parsed.slice(-MAX_EVENTS_IN_MEMORY);
                    });
                } else if (typeof parsed === 'object' && parsed !== null) {
                    runInAction(() => {
                        this.events = (parsed.events || []).slice(-MAX_EVENTS_IN_MEMORY);
                        this.undoState = parsed.undoState || {};
                        if (parsed.lastAction) {
                            this.lastAction = {
                                id: parsed.lastAction.id || 'other',
                                label: parsed.lastAction.label,
                                undoable: Boolean(parsed.lastAction.undoable),
                                timestamp: parsed.lastAction.timestamp || new Date().toISOString(),
                                status: parsed.lastAction.status || 'applied',
                                actualState: parsed.lastAction.actualState,
                            };
                        } else {
                            this.lastAction = null;
                        }
                    });
                }
            }
        } catch (e) {
            console.warn('[TroubleshootingStore] Failed to load from storage:', e);
        }
        runInAction(() => {
            this.isLoaded = true;
        });
    }

    private saveToStorage() {
        if (!this.hasStorage()) {
            return;
        }
        try {
            const data = {
                events: this.events.slice(-MAX_EVENTS_IN_EXPORT),
                undoState: this.undoState,
                lastAction: this.lastAction
            };
            localStorage.setItem(STORAGE_KEY, JSON.stringify(data));
        } catch (e) {
            console.warn('[TroubleshootingStore] Failed to save to storage:', e);
        }
    }
}

// Export singleton
export const troubleshootingStore = new TroubleshootingStore();
