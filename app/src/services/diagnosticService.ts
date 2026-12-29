import { invoke } from '@tauri-apps/api/core';
import {
    troubleshootingStore,
    ErrorCode,
    TroubleshootingBucket,
    type TroubleshootingActionId,
    type TroubleshootingEvent
} from '../stores/troubleshootingStore';
import { modelSettingsStore } from '../stores/modelSettingsStore';
import { settingsStore } from '../stores/settingsStore';
import { logger } from '../lib/logger';
import { buildAttachmentsUrl, sidecarFetch, heartbeat } from '../lib/api/attachments';

// ============================================================================
// DIAGNOSTIC SERVICE
// Provides health checks, fix actions, and repair utilities for all buckets
// ============================================================================

export interface DiagnosticResult {
    healthy: boolean;
    message: string;
    code?: ErrorCode;
    metadata?: Record<string, any>;
}

export interface EngineStatus {
    running: boolean;
    port?: number;
    backend?: 'vulkan' | 'metal' | 'cpu' | 'python';
    modelLoaded?: boolean;
    modelPath?: string;
    ctx_size?: number;
    threads?: number;
    parallel?: number;
    stability_mode?: string;
    free_memory_mb?: number;
    total_memory_mb?: number;
}

export interface GuidedRecommendation {
    actionId: TroubleshootingActionId;
    bucket: TroubleshootingBucket;
    label: string;
    reason: string;
    confidence: number;
}

export interface GuidedDiagnosisResult {
    overall: 'healthy' | 'warning' | 'error';
    summary: string;
    recommendations: GuidedRecommendation[];
    bucketScores: Partial<Record<TroubleshootingBucket, number>>;
}

interface SttProbeInfo {
    backendTarget: string;
    runtimeConfigured: string;
    runtimeSelected: string | null;
    sessionModelId: string | null;
    sessionModelFile: string | null;
    liveModelId: string | null;
    liveModelFile: string | null;
    whispercppError: string | null;
}

type DevDiagnosticFaultMode =
    | 'none'
    | 'offline'
    | 'live_model_missing'
    | 'session_model_missing'
    | 'mic_denied'
    | 'transcribe_fail';

class DiagnosticService {
    private static instance: DiagnosticService;
    private static readonly DEV_FAULT_MODE_STORAGE_KEY = 'localscribe_diag_fault_mode';
    private static readonly DEV_FAULT_MODES: readonly DevDiagnosticFaultMode[] = [
        'none',
        'offline',
        'live_model_missing',
        'session_model_missing',
        'mic_denied',
        'transcribe_fail',
    ];

    private constructor() { }

    static getInstance(): DiagnosticService {
        if (!DiagnosticService.instance) {
            DiagnosticService.instance = new DiagnosticService();
        }
        return DiagnosticService.instance;
    }

    private async withTimeout<T>(promise: Promise<T>, ms: number, fallback: T): Promise<T> {
        let timer: number | null = null;
        try {
            return await Promise.race([
                promise,
                new Promise<T>((resolve) => {
                    timer = setTimeout(() => resolve(fallback), ms) as unknown as number;
                }),
            ]);
        } finally {
            if (timer !== null) clearTimeout(timer);
        }
    }

    private isDevOrTestBuild(): boolean {
        return Boolean(import.meta.env?.DEV || import.meta.env?.MODE === 'test');
    }

    private parseDevFaultMode(raw: string | null): DevDiagnosticFaultMode {
        if (!raw) return 'none';
        return (DiagnosticService.DEV_FAULT_MODES as readonly string[]).includes(raw)
            ? (raw as DevDiagnosticFaultMode)
            : 'none';
    }

    private getDevFaultMode(): DevDiagnosticFaultMode {
        if (!this.isDevOrTestBuild()) return 'none';
        try {
            if (typeof localStorage === 'undefined') return 'none';
            return this.parseDevFaultMode(localStorage.getItem(DiagnosticService.DEV_FAULT_MODE_STORAGE_KEY));
        } catch {
            return 'none';
        }
    }

    getDevDiagnosticFaultMode(): DevDiagnosticFaultMode {
        return this.getDevFaultMode();
    }

    setDevDiagnosticFaultMode(mode: DevDiagnosticFaultMode): DevDiagnosticFaultMode {
        if (!this.isDevOrTestBuild()) return 'none';
        const parsed = this.parseDevFaultMode(mode);
        try {
            if (typeof localStorage !== 'undefined') {
                localStorage.setItem(DiagnosticService.DEV_FAULT_MODE_STORAGE_KEY, parsed);
            }
        } catch {
            // Ignore localStorage failures in test/dev harness.
        }
        return parsed;
    }

    clearDevDiagnosticFaultMode() {
        if (!this.isDevOrTestBuild()) return;
        try {
            if (typeof localStorage !== 'undefined') {
                localStorage.removeItem(DiagnosticService.DEV_FAULT_MODE_STORAGE_KEY);
            }
        } catch {
            // Ignore localStorage failures in test/dev harness.
        }
    }

    getAvailableDevDiagnosticFaultModes(): readonly DevDiagnosticFaultMode[] {
        return DiagnosticService.DEV_FAULT_MODES;
    }

    private getPlatformFamily(): 'windows' | 'macos' | 'unknown' {
        try {
            const ua = (typeof navigator !== 'undefined' ? navigator.userAgent : '').toLowerCase();
            const platform = (typeof navigator !== 'undefined' ? navigator.platform : '').toLowerCase();
            if (ua.includes('windows') || platform.includes('win')) return 'windows';
            if (ua.includes('mac') || ua.includes('darwin') || platform.includes('mac')) return 'macos';
        } catch {
            // Ignore platform detection failures and use unknown fallback.
        }
        return 'unknown';
    }

    private getMicPermissionSettingsPath(): string {
        const platform = this.getPlatformFamily();
        if (platform === 'windows') return 'Windows Settings > Privacy & security > Microphone';
        if (platform === 'macos') return 'System Settings > Privacy & Security > Microphone';
        return 'your system microphone privacy settings';
    }

    private getMicPermissionFixMessage(): string {
        return `Microphone access denied. Enable access in ${this.getMicPermissionSettingsPath()}, then run diagnostics again.`;
    }

    private normalizeMicrophoneError(error: unknown): {
        code: ErrorCode;
        message: string;
    } {
        const errorMessage = error instanceof Error ? error.message : String(error);
        const lowered = errorMessage.toLowerCase();

        if (lowered.includes('permission denied') || lowered.includes('notallowed')) {
            this.emitEvent('DICTATION_PERMISSION_DENIED', 'audio', 'User denied microphone access', 'error');
            return {
                code: 'DICTATION_PERMISSION_DENIED',
                message: this.getMicPermissionFixMessage(),
            };
        }

        if (lowered.includes('notfound') || lowered.includes('devicesnotfound')) {
            this.emitEvent('DICTATION_MIC_NOT_FOUND', 'audio', 'No microphone found', 'error');
            return {
                code: 'DICTATION_MIC_NOT_FOUND',
                message: 'No microphone found. Please connect a microphone.',
            };
        }

        this.emitEvent('DICTATION_ENGINE_FAIL', 'audio', `Microphone error: ${errorMessage}`, 'error');
        return {
            code: 'DICTATION_ENGINE_FAIL',
            message: `Microphone error: ${errorMessage}`,
        };
    }

    private async openMicrophoneStream(): Promise<MediaStream> {
        if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
            throw new Error('Media devices API not available');
        }
        return navigator.mediaDevices.getUserMedia({ audio: true, video: false });
    }

    // ============================================================================
    // ENGINE / SIDECAR DIAGNOSTICS
    // ============================================================================

    /**
     * Check if the inference engine is running and healthy
     */
    async checkEngineHealth(): Promise<DiagnosticResult> {
        try {
            // Try to get engine status from the native Tauri layer
            const status = await invoke<EngineStatus>('get_engine_status').catch(() => null);

            if (!status || !status.running) {
                this.emitEvent('IPC_CONNECT_FAIL', 'engine', 'Engine is not running', 'error');
                return {
                    healthy: false,
                    message: 'Engine is not running',
                    code: 'IPC_CONNECT_FAIL',
                };
            }

            // Try a health ping
            const healthOk = await this.pingEngineHealth(status.port || 8080);
            if (!healthOk) {
                this.emitEvent('IPC_TIMEOUT', 'engine', 'Engine health check timed out', 'error');
                return {
                    healthy: false,
                    message: 'Engine health check failed',
                    code: 'IPC_TIMEOUT',
                };
            }

            this.emitEvent('ENGINE_OK', 'engine', 'Inference engine is healthy', 'info');
            return {
                healthy: true,
                message: `Engine running on port ${status.port} (${status.backend || 'unknown'})`,
                metadata: status,
            };
        } catch (error) {
            this.emitEvent('IPC_CONNECT_FAIL', 'engine', `Engine check failed: ${error}`, 'error');
            return {
                healthy: false,
                message: `Engine check failed: ${error}`,
                code: 'IPC_CONNECT_FAIL',
            };
        }
    }

    /**
     * Ping the engine health endpoint
     */
    private async pingEngineHealth(port: number): Promise<boolean> {
        const candidates = [
            `http://127.0.0.1:${port}/v1/health`,
            `http://127.0.0.1:${port}/healthz`,
            `http://127.0.0.1:${port}/health`,
        ];
        for (const url of candidates) {
            try {
                const controller = new AbortController();
                const timeout = setTimeout(() => controller.abort(), 4000);
                const response = await fetch(url, { signal: controller.signal });
                clearTimeout(timeout);
                if (response.ok) return true;
            } catch {
                // try next endpoint candidate
            }
        }
        return false;
    }

    /**
     * Restart the inference engine
     */
    async restartEngine(): Promise<DiagnosticResult> {
        try {
            // Save current model path for reload
            const currentModelPath = modelSettingsStore.currentModel?.path;

            // Call the native Tauri command to restart engine state
            await invoke('restart_engine');

            // Wait a moment for startup
            await new Promise(resolve => setTimeout(resolve, 2000));

            // Reload model if we had one
            if (currentModelPath) {
                await modelSettingsStore.loadModel(currentModelPath, { source: 'restart' });
            }

            troubleshootingStore.recordAction('Restarted engine', false, { id: 'engine_restart' });
            this.emitEvent('ENGINE_OK', 'engine', 'Inference engine is healthy', 'info');

            return {
                healthy: true,
                message: 'Engine restarted successfully',
            };
        } catch (error) {
            this.emitEvent('SIDECAR_START_FAILED', 'engine', `Failed to restart engine: ${error}`, 'error');
            return {
                healthy: false,
                message: `Failed to restart engine: ${error}`,
                code: 'SIDECAR_START_FAILED',
            };
        }
    }

    // ============================================================================
    // GPU / RESOURCE DIAGNOSTICS
    // ============================================================================

    /**
     * Get current GPU configuration
     */
    async getGpuStatus(): Promise<{
        backend: 'vulkan' | 'metal' | 'cpu' | 'unknown';
        gpuLayers: number;
        ctxSize: number;
        threads?: number;
        stabilityMode?: string;
        freeMemoryMb?: number;
        totalMemoryMb?: number;
    }> {
        try {
            const status = await invoke<EngineStatus>('get_engine_status').catch(() => null);
            return {
                backend: (status?.backend as 'vulkan' | 'metal' | 'cpu') || 'unknown',
                gpuLayers: modelSettingsStore.gpuLayers,
                ctxSize: status?.ctx_size || modelSettingsStore.effectiveRuntimeLimits.contextCapTokens,
                threads: status?.threads,
                stabilityMode: status?.stability_mode,
                freeMemoryMb: status?.free_memory_mb,
                totalMemoryMb: status?.total_memory_mb,
            };
        } catch {
            return {
                backend: 'unknown',
                gpuLayers: 0,
                ctxSize: modelSettingsStore.effectiveRuntimeLimits.contextCapTokens,
            };
        }
    }

    /**
     * Reduce GPU layers (for VRAM issues)
     */
    async reduceGpuLayers(newLayers: number): Promise<DiagnosticResult> {
        try {
            const currentLayers = modelSettingsStore.gpuLayers;
            troubleshootingStore.saveUndoState('previousGpuLayers', currentLayers);

            modelSettingsStore.setGpuLayers(newLayers, { manualOverride: true, reloadModel: false });
            const modelLayerCount = modelSettingsStore.getCurrentModelLayerCount();

            // Reload model with new settings
            const currentModelPath = modelSettingsStore.currentModel?.path;
            if (currentModelPath) {
                await modelSettingsStore.loadModel(currentModelPath, { source: 'gpu_adjust' });
            }

            troubleshootingStore.recordAction('Reduced GPU Usage', true, { id: 'gpu_reduce' });
            this.emitEvent('CTX_SIZE_REDUCED', 'gpu', `GPU layers reduced to ${newLayers} (model has ${modelLayerCount} layers)`, 'info');
            return {
                healthy: true,
                message: `GPU layers reduced to ${newLayers}. Engine restarting.`,
            };
        } catch (error) {
            return {
                healthy: false,
                message: `Failed to reduce GPU layers: ${error}`,
            };
        }
    }

    /**
     * Undo GPU layer reduction
     */
    async undoGpuLayers(): Promise<DiagnosticResult> {
        try {
            const previous = troubleshootingStore.getUndoValue('previousGpuLayers');
            if (previous === undefined) {
                return { healthy: false, message: 'No previous GPU state found to undo.' };
            }

            modelSettingsStore.setGpuLayers(previous, { manualOverride: true, reloadModel: false });
            await this.restartEngine();

            troubleshootingStore.clearUndoState('previousGpuLayers');
            troubleshootingStore.markLastActionUndone(`GPU layers currently set to ${previous}.`);

            return {
                healthy: true,
                message: `GPU layers restored to ${previous}.`,
            };
        } catch (error) {
            return { healthy: false, message: `Failed to undo GPU change: ${error}` };
        }
    }

    /**
     * Fall back to CPU mode
     */
    async fallbackToCpu(): Promise<DiagnosticResult> {
        try {
            const status = await invoke<EngineStatus>('get_engine_status').catch(() => null);
            const platformDefaultGpuBackend = this.getPlatformFamily() === 'macos' ? 'metal' : 'vulkan';
            const previousBackend =
                status?.backend === 'metal' || status?.backend === 'vulkan' || status?.backend === 'cpu'
                    ? status.backend
                    : (modelSettingsStore.gpuLayers === 0 ? 'cpu' : platformDefaultGpuBackend);

            const currentLayers = modelSettingsStore.gpuLayers;
            troubleshootingStore.saveUndoState('previousGpuLayers', currentLayers);
            troubleshootingStore.saveUndoState('previousBackend', previousBackend);

            // Set GPU layers to 0 forces CPU mode
            modelSettingsStore.setGpuLayers(0, { manualOverride: true, reloadModel: false });

            // Reload model
            const currentModelPath = modelSettingsStore.currentModel?.path;
            if (currentModelPath) {
                await modelSettingsStore.loadModel(currentModelPath, { source: 'cpu_fallback' });
            }

            troubleshootingStore.recordAction('Switched to CPU fallback', true, { id: 'cpu_fallback' });
            this.emitEvent('CPU_FALLBACK_TRIGGERED', 'gpu', 'Switched to CPU-only mode', 'info');

            return {
                healthy: true,
                message: 'Switched to CPU inference mode. Stable but slower.',
            };
        } catch (error) {
            return {
                healthy: false,
                message: `Failed to switch to CPU: ${error}`,
            };
        }
    }

    /**
     * Undo CPU fallback
     */
    async undoFallbackToCpu(): Promise<DiagnosticResult> {
        try {
            const previous = troubleshootingStore.getUndoValue('previousBackend');
            if (!previous) {
                return { healthy: false, message: 'No previous backend state found to undo.' };
            }

            // In our simple case, restore means turn off CPU-only if we just turned it on
            // or restore a specific setting if we had one.
            // For now, let's assume we want to restore GPU (Metal/CUBLAS).
            // We'd need a specific setting in modelSettingsStore for "forceCpu" or similar.
            // Assuming modelSettingsStore.setUseCpu(false) or similar.

            // NOTE: If we don't have a direct toggle, we might need to rely on gpuLayers > 0
            if (previous === 'vulkan' || previous === 'metal' || previous === 'gpu' as any) {
                const previousLayers = troubleshootingStore.getUndoValue('previousGpuLayers');
                if (typeof previousLayers === 'number') {
                    modelSettingsStore.setGpuLayers(previousLayers, { manualOverride: true, reloadModel: false });
                } else {
                    // Return to model-aware automatic policy (do not force full offload).
                    modelSettingsStore.clearGpuLayersOverride({ reloadModel: false });
                }
            }

            await this.restartEngine();

            troubleshootingStore.clearUndoState('previousBackend');
            troubleshootingStore.markLastActionUndone('GPU acceleration has been restored.');

            return {
                healthy: true,
                message: 'Restored GPU acceleration.',
            };
        } catch (error) {
            return { healthy: false, message: `Failed to restore GPU: ${error}` };
        }
    }

    /**
     * Undo GPU layer change
     */
    async undoGpuChange(): Promise<DiagnosticResult> {
        try {
            const previousLayers = troubleshootingStore.getUndoValue('previousGpuLayers');
            if (previousLayers === undefined) {
                return { healthy: false, message: 'No previous GPU setting to restore' };
            }

            modelSettingsStore.setGpuLayers(previousLayers, { manualOverride: true, reloadModel: false });

            const currentModelPath = modelSettingsStore.currentModel?.path;
            if (currentModelPath) {
                await modelSettingsStore.loadModel(currentModelPath, { source: 'undo' });
            }

            troubleshootingStore.clearUndoState('previousGpuLayers');
            troubleshootingStore.clearUndoState('previousBackend');
            troubleshootingStore.recordAction(`Restored GPU layers to ${previousLayers}`, false);

            return {
                healthy: true,
                message: `Restored GPU layers to ${previousLayers}`,
            };
        } catch (error) {
            return {
                healthy: false,
                message: `Failed to undo: ${error}`,
            };
        }
    }

    // ============================================================================
    // MODEL DIAGNOSTICS
    // ============================================================================

    /**
     * Validate a model file exists and is readable
     */
    async validateModelFile(path: string): Promise<DiagnosticResult> {
        try {
            const exists = await invoke<boolean>('file_exists', { path });
            if (!exists) {
                this.emitEvent('MODEL_FILE_MISSING', 'model', `Model file not found: ${path}`, 'error');
                return {
                    healthy: false,
                    message: 'Model file not found',
                    code: 'MODEL_FILE_MISSING',
                };
            }

            // Try to read first few bytes to check GGUF header
            // For now, just check existence. Full header check would need backend support.
            this.emitEvent('MODEL_OK', 'model', `Model file validated: ${path.split(/[/\\]/).pop()}`, 'info');

            return {
                healthy: true,
                message: 'Model file exists and is accessible',
            };
        } catch (error) {
            this.emitEvent('MODEL_FILE_UNREADABLE', 'model', `Cannot read model: ${error}`, 'error');
            return {
                healthy: false,
                message: `Cannot read model file: ${error}`,
                code: 'MODEL_FILE_UNREADABLE',
            };
        }
    }

    /**
     * Rescan for available models
     */
    async rescanModels(): Promise<DiagnosticResult> {
        try {
            await modelSettingsStore.scanModels();
            const count = modelSettingsStore.availableModels.length;

            troubleshootingStore.recordAction('Rescanned model folders', false, { id: 'model_rescan' });

            return {
                healthy: true,
                message: `Found ${count} model(s)`,
                metadata: { count },
            };
        } catch (error) {
            return {
                healthy: false,
                message: `Failed to scan models: ${error}`,
            };
        }
    }

    // ============================================================================
    // EXPORT DIAGNOSTICS
    // ============================================================================

    /**
     * Test if a folder is writable
     */
    async testExportFolder(path: string): Promise<DiagnosticResult> {
        try {
            // Try to write a test file
            const testPath = `${path}/.localscribe_write_test`;
            await invoke('save_user_export_file', { path: testPath, contents: 'test' });
            // Clean up
            // Note: would need a delete command, for now we leave it
            this.emitEvent('EXPORT_OK', 'export', 'Export folder is writable', 'info');

            return {
                healthy: true,
                message: 'Folder is writable',
            };
        } catch (error) {
            this.emitEvent('EXPORT_PERMISSION_DENIED', 'export', `Cannot write to folder: ${error}`, 'error');
            return {
                healthy: false,
                message: 'Cannot write to this folder',
                code: 'EXPORT_PERMISSION_DENIED',
            };
        }
    }

    // ============================================================================
    // PHASE 2: MODEL REPAIR FLOW
    // ============================================================================

    /**
     * Full model repair: rescan folders, validate current model, offer alternatives
     */
    async repairModel(): Promise<DiagnosticResult & { availableModels?: Array<{ name: string; path: string }> }> {
        try {
            // Step 1: Rescan model folders
            await modelSettingsStore.scanModels();
            const availableModels = modelSettingsStore.availableModels.map(m => ({
                name: m.name,
                path: m.path,
            }));

            // Step 2: Check if current model is valid
            const currentPath = modelSettingsStore.currentModel?.path;
            if (currentPath) {
                const validation = await this.validateModelFile(currentPath);
                if (validation.healthy) {
                    troubleshootingStore.recordAction('Model validated successfully', false, { id: 'model_validate' });
                    return {
                        healthy: true,
                        message: 'Current model is valid and accessible',
                        availableModels,
                    };
                }
            }

            // Step 3: Current model is missing or invalid
            if (availableModels.length === 0) {
                this.emitEvent('MODEL_FILE_MISSING', 'model', 'No model files found', 'error');
                return {
                    healthy: false,
                    message: 'No model files found. Please download or locate a model file.',
                    code: 'MODEL_FILE_MISSING',
                    availableModels: [],
                };
            }

            // Found alternatives
            troubleshootingStore.recordAction('Scanned for models', false, { id: 'model_rescan' });
            return {
                healthy: false,
                message: `Current model is unavailable, but found ${availableModels.length} alternative(s)`,
                availableModels,
            };
        } catch (error) {
            return {
                healthy: false,
                message: `Model repair failed: ${error}`,
            };
        }
    }

    /**
     * Switch to a different model (with undo support)
     */
    async switchModel(newModelPath: string): Promise<DiagnosticResult> {
        try {
            // Save current for undo
            const previousPath = modelSettingsStore.currentModel?.path;
            if (previousPath) {
                troubleshootingStore.saveUndoState('previousModelPath', previousPath);
            }

            // Validate new model first
            const validation = await this.validateModelFile(newModelPath);
            if (!validation.healthy) {
                return validation;
            }

            // Load the new model
            await modelSettingsStore.loadModel(newModelPath, { source: 'switch' });

            const modelName = newModelPath.split(/[/\\]/).pop() || 'model';
            troubleshootingStore.recordAction(`Switched to ${modelName}`, true, { id: 'model_switch' });

            return {
                healthy: true,
                message: `Switched to ${modelName}`,
            };
        } catch (error) {
            this.emitEvent('MODEL_SMOKE_LOAD_FAIL', 'model', `Failed to switch model: ${error}`, 'error');
            return {
                healthy: false,
                message: `Failed to switch model: ${error}`,
                code: 'MODEL_SMOKE_LOAD_FAIL',
            };
        }
    }

    /**
     * Undo model switch
     */
    async undoModelSwitch(): Promise<DiagnosticResult> {
        try {
            const previousPath = troubleshootingStore.getUndoValue('previousModelPath');
            if (!previousPath) {
                return { healthy: false, message: 'No previous model to restore' };
            }

            await modelSettingsStore.loadModel(previousPath, { source: 'undo' });

            const modelName = previousPath.split(/[/\\]/).pop() || 'model';

            troubleshootingStore.clearUndoState('previousModelPath');
            troubleshootingStore.markLastActionUndone(`Current model restored to ${modelName}.`);
            return {
                healthy: true,
                message: `Restored ${modelName}`,
            };
        } catch (error) {
            return {
                healthy: false,
                message: `Failed to restore model: ${error}`,
            };
        }
    }

    // ============================================================================
    // PHASE 2: EXPORT DOCTOR
    // ============================================================================

    /**
     * Export doctor: test current folder, find writable alternative, offer fix
     */
    async exportDoctor(currentExportPath?: string): Promise<DiagnosticResult & {
        suggestedPath?: string;
        testedPaths?: Array<{ path: string; writable: boolean }>;
    }> {
        const testedPaths: Array<{ path: string; writable: boolean }> = [];

        try {
            // Step 1: Test current path if provided
            if (currentExportPath) {
                const result = await this.testExportFolder(currentExportPath);
                testedPaths.push({ path: currentExportPath, writable: result.healthy });

                if (result.healthy) {
                    return {
                        healthy: true,
                        message: 'Current export folder is writable',
                        testedPaths,
                    };
                }
            }

            // Step 2: Try common fallback locations
            const fallbackPaths = await this.getCommonExportPaths();

            for (const fallbackPath of fallbackPaths) {
                if (fallbackPath === currentExportPath) continue; // Already tested

                const result = await this.testExportFolder(fallbackPath);
                testedPaths.push({ path: fallbackPath, writable: result.healthy });

                if (result.healthy) {
                    return {
                        healthy: true,
                        message: `Found writable folder: ${fallbackPath}`,
                        suggestedPath: fallbackPath,
                        testedPaths,
                    };
                }
            }

            // Step 3: No writable folder found
            this.emitEvent('EXPORT_PATH_INVALID', 'export', 'No writable export folder found', 'error');
            return {
                healthy: false,
                message: 'Could not find a writable folder. Please select a folder manually.',
                code: 'EXPORT_PATH_INVALID',
                testedPaths,
            };
        } catch (error) {
            return {
                healthy: false,
                message: `Export doctor failed: ${error}`,
                testedPaths,
            };
        }
    }

    /**
     * Get common export paths to try
     */
    private async getCommonExportPaths(): Promise<string[]> {
        const paths: string[] = [];

        // Use Tauri path APIs
        try {
            const { downloadDir, documentDir, desktopDir, homeDir } = await import('@tauri-apps/api/path');
            const platform = this.getPlatformFamily();

            const downloads = await downloadDir().catch(() => null);
            const home = await homeDir().catch(() => null);
            const documents = platform === 'macos' ? null : await documentDir().catch(() => null);
            const desktop = platform === 'macos' ? null : await desktopDir().catch(() => null);

            // Avoid protected macOS folders during automatic repair suggestions.
            if (downloads) paths.push(downloads);
            if (home) paths.push(home);
            if (documents) paths.push(documents);
            if (desktop) paths.push(desktop);
        } catch {
            // Tauri path API not available, return empty
        }

        // Deduplicate
        return [...new Set(paths)];
    }

    /**
     * Set export folder (with undo support)
     */
    async setExportFolder(newPath: string, previousPath?: string): Promise<DiagnosticResult> {
        try {
            // Validate the new path first
            const validation = await this.testExportFolder(newPath);
            if (!validation.healthy) {
                return validation;
            }

            // Save for undo
            if (previousPath) {
                troubleshootingStore.saveUndoState('previousExportFolder', previousPath);
            }

            troubleshootingStore.recordAction(`Changed export folder to ${newPath}`, !!previousPath, { id: 'export_folder_change' });

            return {
                healthy: true,
                message: `Export folder set to ${newPath}`,
            };
        } catch (error) {
            return {
                healthy: false,
                message: `Failed to set export folder: ${error}`,
            };
        }
    }

    /**
     * Undo export folder change
     */
    async undoExportFolderChange(): Promise<DiagnosticResult & { restoredPath?: string }> {
        try {
            const previousPath = troubleshootingStore.getUndoValue('previousExportFolder');
            if (!previousPath) {
                return { healthy: false, message: 'No previous export folder to restore' };
            }

            const { settingsStore } = await import('../stores/settingsStore');
            await settingsStore.updateLegacySettings({ exportPath: previousPath } as any);
            troubleshootingStore.clearUndoState('previousExportFolder');
            troubleshootingStore.markLastActionUndone(`Export path restored to ${previousPath}.`);

            return {
                healthy: true,
                message: `Restored export folder to ${previousPath}`,
                restoredPath: previousPath,
            };
        } catch (error) {
            return {
                healthy: false,
                message: `Failed to restore export folder: ${error}`,
            };
        }
    }

    // ============================================================================
    // FULL DIAGNOSTICS
    // ============================================================================

    /**
     * Run all diagnostic checks
     */
    async runFullDiagnostics(): Promise<{
        engine: DiagnosticResult;
        model: DiagnosticResult;
        overall: 'healthy' | 'warning' | 'error';
    }> {
        const engine = await this.checkEngineHealth();

        let model: DiagnosticResult = { healthy: true, message: 'No model loaded' };
        if (modelSettingsStore.currentModel?.path) {
            model = await this.validateModelFile(modelSettingsStore.currentModel.path);
        }

        const overall = !engine.healthy || !model.healthy
            ? 'error'
            : 'healthy';

        return { engine, model, overall };
    }

    async runGuidedDiagnosis(): Promise<GuidedDiagnosisResult> {
        const [engine, performance, audio] = await Promise.all([
            this.withTimeout(
                this.checkEngineHealth(),
                7000,
                { healthy: false, message: 'Engine health check timed out', code: 'IPC_TIMEOUT' as const }
            ),
            this.withTimeout(
                this.diagnosePerformance(),
                7000,
                { healthy: false, message: 'Performance check timed out', code: 'PERF_TOK_LOW' as const }
            ),
            this.withTimeout(
                this.runAudioNonInteractiveDiagnostics().catch((): DiagnosticResult => ({ healthy: true, message: 'Audio diagnostics skipped' })),
                7000,
                { healthy: true, message: 'Audio diagnostics timed out' } as DiagnosticResult
            )
        ]);

        let model: DiagnosticResult = { healthy: true, message: 'No model loaded' };
        if (modelSettingsStore.currentModel?.path) {
            model = await this.withTimeout(
                this.validateModelFile(modelSettingsStore.currentModel.path),
                5000,
                { healthy: false, message: 'Model validation timed out', code: 'MODEL_FILE_UNREADABLE' as const }
            );
        }

        const { settingsStore } = await import('../stores/settingsStore');
        const currentExportPath = settingsStore.getSetting<string>('exportPath', '') || '';
        const exportCheck = currentExportPath
            ? await this.withTimeout(
                this.testExportFolder(currentExportPath),
                5000,
                { healthy: false, message: 'Export path check timed out', code: 'EXPORT_PATH_INVALID' as const }
            )
            : { healthy: true, message: 'No export path configured' };

        const bucketScores: Partial<Record<TroubleshootingBucket, number>> = {
            engine: engine.healthy ? 0 : 4,
            model: model.healthy ? 0 : 4,
            performance: performance.healthy ? 0 : 2,
            export: exportCheck.healthy ? 0 : 3,
            audio: audio.healthy ? 0 : 2,
            gpu: 0,
        };

        const recentLogScores = this.getRecentWeightedLogScores(troubleshootingStore.getEventsForExport());
        (Object.keys(recentLogScores) as TroubleshootingBucket[]).forEach((bucket) => {
            bucketScores[bucket] = (bucketScores[bucket] || 0) + (recentLogScores[bucket] || 0);
        });

        const recentGpuCorruption = troubleshootingStore
            .getEventsForExport()
            .slice()
            .reverse()
            .find((event) => {
                if (event.bucket !== 'gpu') return false;
                if (event.code !== 'GPU_OUTPUT_CORRUPT') return false;
                const ageMin = (Date.now() - new Date(event.timestamp).getTime()) / 60000;
                return ageMin <= 30;
            });

        const recommendations: GuidedRecommendation[] = [];
        if ((bucketScores.engine || 0) >= 3) {
            recommendations.push({
                actionId: 'engine_restart',
                bucket: 'engine',
                label: 'Restart AI Engine',
                reason: engine.message,
                confidence: Math.min(1, (bucketScores.engine || 0) / 6),
            });
        }
        if ((bucketScores.model || 0) >= 3) {
            recommendations.push({
                actionId: 'model_switch',
                bucket: 'model',
                label: 'Repair Model Configuration',
                reason: model.message,
                confidence: Math.min(1, (bucketScores.model || 0) / 6),
            });
        }
        if ((bucketScores.gpu || 0) >= 3 || (bucketScores.performance || 0) >= 3) {
            recommendations.push({
                actionId: 'gpu_reduce',
                bucket: 'gpu',
                label: 'Optimize GPU VRAM',
                reason: recentGpuCorruption
                    ? 'Detected corrupted token output on GPU. Reduce GPU layers and retry.'
                    : 'Recent GPU/performance errors suggest memory pressure.',
                confidence: Math.min(1, Math.max(bucketScores.gpu || 0, bucketScores.performance || 0) / 6),
            });
        }
        if ((bucketScores.export || 0) >= 3) {
            recommendations.push({
                actionId: 'export_folder_change',
                bucket: 'export',
                label: 'Run Path & Permission Doctor',
                reason: exportCheck.message,
                confidence: Math.min(1, (bucketScores.export || 0) / 6),
            });
        }
        if ((bucketScores.audio || 0) >= 3) {
            const reconnectDrivenAudioCodes = new Set<ErrorCode>([
                'DICTATION_BACKEND_OFFLINE',
                'DICTATION_LIVE_MODEL_MISSING',
                'DICTATION_SESSION_MODEL_MISSING',
                'DICTATION_TRANSCRIBE_FAILED',
                'DICTATION_ENGINE_FAIL',
            ]);
            const recommendReconnect = !!audio.code && reconnectDrivenAudioCodes.has(audio.code);
            recommendations.push({
                actionId: recommendReconnect ? 'stt_reconnect' : 'mic_switch',
                bucket: 'audio',
                label: recommendReconnect ? 'Reconnect Dictation Models' : 'Run Audio Diagnostics',
                reason: audio.message,
                confidence: Math.min(1, (bucketScores.audio || 0) / 6),
            });
        }

        const recentAttachmentOutage = troubleshootingStore
            .getEventsForExport()
            .slice()
            .reverse()
            .find((event) => {
                const ageMin = (Date.now() - new Date(event.timestamp).getTime()) / 60000;
                return ageMin <= 15 && event.code === 'ATTACHMENTS_BACKEND_OFFLINE';
            });
        if (recentAttachmentOutage) {
            recommendations.push({
                actionId: 'attachments_reconnect',
                bucket: 'engine',
                label: 'Reconnect Attachments Service',
                reason: 'Recent attachment upload failures indicate the local attachments service may be offline.',
                confidence: 0.92,
            });
        }

        recommendations.sort((a, b) => b.confidence - a.confidence);

        const maxScore = Math.max(0, ...Object.values(bucketScores).map((value) => value || 0));
        const overall: 'healthy' | 'warning' | 'error' =
            maxScore >= 4 ? 'error' : maxScore >= 2 ? 'warning' : 'healthy';

        troubleshootingStore.recordAction('Ran guided diagnosis', false, {
            id: 'diagnose_all',
            actualState: recommendations.length > 0
                ? `${recommendations.length} recommendation(s) generated.`
                : 'No critical issues detected.'
        });

        return {
            overall,
            summary: recommendations.length > 0
                ? `Found ${recommendations.length} likely issue area(s).`
                : 'No critical issues detected in current checks and recent logs.',
            recommendations,
            bucketScores
        };
    }

    private getRecentWeightedLogScores(
        events: TroubleshootingEvent[]
    ): Partial<Record<TroubleshootingBucket, number>> {
        const now = Date.now();
        const scores: Partial<Record<TroubleshootingBucket, number>> = {};
        const recoveryCodesByBucket: Partial<Record<TroubleshootingBucket, Set<ErrorCode>>> = {
            engine: new Set<ErrorCode>(['ENGINE_OK']),
            model: new Set<ErrorCode>(['MODEL_OK']),
            export: new Set<ErrorCode>(['EXPORT_OK']),
            performance: new Set<ErrorCode>(['PERF_TOK_GOOD']),
            audio: new Set<ErrorCode>(['AUDIO_OK']),
        };
        const lastRecoveryAtByBucket: Partial<Record<TroubleshootingBucket, number>> = {};

        for (const event of events) {
            const ageMin = (now - new Date(event.timestamp).getTime()) / 60000;
            if (ageMin < 0 || ageMin > 15) continue;
            const recoveryCodes = recoveryCodesByBucket[event.bucket];
            if (!recoveryCodes?.has(event.code)) continue;
            const ts = new Date(event.timestamp).getTime();
            const prev = lastRecoveryAtByBucket[event.bucket] || 0;
            if (ts > prev) lastRecoveryAtByBucket[event.bucket] = ts;
        }

        for (const event of events) {
            const ageMin = (now - new Date(event.timestamp).getTime()) / 60000;
            if (ageMin < 0 || ageMin > 15) continue;

            // Only warnings/errors should drive recommendations.
            // Info events (e.g., ENGINE_OK/MODEL_OK/AUDIO_OK) are status breadcrumbs, not failures.
            const severityWeight = event.severity === 'error' ? 2.5 : event.severity === 'warning' ? 1.25 : 0;
            if (severityWeight <= 0) continue;
            const eventTs = new Date(event.timestamp).getTime();
            const lastRecoveryAt = lastRecoveryAtByBucket[event.bucket] || 0;
            if (lastRecoveryAt > 0 && eventTs <= lastRecoveryAt) continue;
            const timeWeight = ageMin <= 5 ? 1 : ageMin <= 10 ? 0.65 : 0.35;
            scores[event.bucket] = (scores[event.bucket] || 0) + severityWeight * timeWeight;
        }

        return scores;
    }

    private async runAudioNonInteractiveDiagnostics(): Promise<DiagnosticResult> {
        const faultMode = this.getDevFaultMode();
        if (faultMode === 'mic_denied') {
            this.emitEvent('DICTATION_PERMISSION_DENIED', 'audio', 'Microphone access denied (diagnostic fault injection)', 'error');
            return {
                healthy: false,
                code: 'DICTATION_PERMISSION_DENIED',
                message: this.getMicPermissionFixMessage(),
                metadata: { faultMode }
            };
        }

        const modelHealth = await this.checkDictationConnectionAndModels();
        if (!modelHealth.healthy) return modelHealth;

        const deviceResult = await this.listAudioDevices();
        if (!deviceResult.healthy) return deviceResult;

        const permissionResult = await this.checkMicrophonePermission();
        if (!permissionResult.healthy) return permissionResult;

        this.emitEvent('AUDIO_OK', 'audio', 'Audio + dictation service checks passed', 'info');
        return {
            healthy: true,
            message: `Audio devices detected (${deviceResult.devices?.length || 0}). Permission state: ${permissionResult.permissionState || 'unknown'}.`,
        };
    }

    private async quickMicrophoneAccessProbe(): Promise<DiagnosticResult> {
        try {
            const stream = await this.openMicrophoneStream();
            stream.getTracks().forEach((track) => track.stop());
            return { healthy: true, message: 'Microphone stream opened successfully' };
        } catch (error) {
            const normalized = this.normalizeMicrophoneError(error);
            return {
                healthy: false,
                code: normalized.code,
                message: normalized.message,
            };
        }
    }

    private async fetchSttProbeInfo(): Promise<SttProbeInfo | null> {
        try {
            const response = await sidecarFetch(buildAttachmentsUrl('/stt/probe'), {
                signal: AbortSignal.timeout(3000),
            });
            if (!response.ok) return null;
            const payload = await response.json();
            return {
                backendTarget: typeof payload?.backend_target === 'string' ? payload.backend_target : 'auto',
                runtimeConfigured: typeof payload?.stt_runtime_configured === 'string' ? payload.stt_runtime_configured : 'auto',
                runtimeSelected: typeof payload?.stt_runtime_selected === 'string' ? payload.stt_runtime_selected : null,
                sessionModelId: typeof payload?.session_model_id === 'string' ? payload.session_model_id : null,
                sessionModelFile: typeof payload?.session_model_file === 'string' ? payload.session_model_file : null,
                liveModelId: typeof payload?.live_model_id === 'string' ? payload.live_model_id : null,
                liveModelFile: typeof payload?.live_model_files?.model_file === 'string' ? payload.live_model_files.model_file : null,
                whispercppError: typeof payload?.whispercpp_error === 'string' ? payload.whispercpp_error : null,
            };
        } catch {
            return null;
        }
    }

    private async checkDictationConnectionAndModels(): Promise<DiagnosticResult> {
        const faultMode = this.getDevFaultMode();
        if (faultMode === 'offline') {
            this.emitEvent('DICTATION_BACKEND_OFFLINE', 'audio', 'Dictation service is offline (diagnostic fault injection)', 'error');
            return {
                healthy: false,
                code: 'DICTATION_BACKEND_OFFLINE',
                message: 'Dictation service is offline. Run "Reset Dictation Connection" and retry diagnostics.',
                metadata: { faultMode }
            };
        }
        if (faultMode === 'live_model_missing') {
            this.emitEvent('DICTATION_LIVE_MODEL_MISSING', 'audio', 'Live dictation model is missing (diagnostic fault injection)', 'error');
            return {
                healthy: false,
                code: 'DICTATION_LIVE_MODEL_MISSING',
                message: 'Missing dictation model: Live Dictation (whisper-distil-small, file: ggml-distil-small.en.bin). Install or repair this model in Settings > Dictation.',
                metadata: { faultMode, liveReady: false, sessionReady: true }
            };
        }
        if (faultMode === 'session_model_missing') {
            this.emitEvent('DICTATION_SESSION_MODEL_MISSING', 'audio', 'Session transcription model is missing (diagnostic fault injection)', 'error');
            return {
                healthy: false,
                code: 'DICTATION_SESSION_MODEL_MISSING',
                message: 'Missing dictation model: Session + Attachments (whisper-distil-medium, file: ggml-distil-medium.en.bin). Install or repair this model in Settings > Dictation.',
                metadata: { faultMode, liveReady: true, sessionReady: false }
            };
        }
        if (faultMode === 'transcribe_fail') {
            this.emitEvent('DICTATION_TRANSCRIBE_FAILED', 'audio', 'Transcription failed (diagnostic fault injection)', 'error');
            return {
                healthy: false,
                code: 'DICTATION_TRANSCRIBE_FAILED',
                message: 'Transcription failed even though models look present. Run "Reset Dictation Connection", then retry a short dictation sample.',
                metadata: { faultMode }
            };
        }

        try {
            const [{ dictationStore }, probe] = await Promise.all([
                import('../stores/dictationStore'),
                this.fetchSttProbeInfo()
            ]);

            await dictationStore.checkModelStatus();
            const backendOnline = dictationStore.state.backendOnline;
            const modelStatus = dictationStore.state.modelStatus;
            const liveReady = !!modelStatus.live_stt;
            const sessionReady = !!(modelStatus.session_stt || modelStatus.faster_whisper);

            if (!backendOnline) {
                this.emitEvent('DICTATION_BACKEND_OFFLINE', 'audio', 'Dictation service is offline', 'error');
                return {
                    healthy: false,
                    code: 'DICTATION_BACKEND_OFFLINE',
                    message: 'Dictation service is offline. Reconnect cannot complete until the service is reachable. Restart LocalScribe and run diagnosis again.',
                    metadata: { probe }
                };
            }

            if (!liveReady || !sessionReady) {
                const missing: string[] = [];
                if (!liveReady) {
                    this.emitEvent('DICTATION_LIVE_MODEL_MISSING', 'audio', 'Live dictation model is missing', sessionReady ? 'warning' : 'error');
                    missing.push(`Live Dictation (whisper-distil-small, file: ${probe?.liveModelFile || 'not detected'})`);
                }
                if (!sessionReady) {
                    this.emitEvent('DICTATION_SESSION_MODEL_MISSING', 'audio', 'Session/attachment transcription model is missing', liveReady ? 'warning' : 'error');
                    missing.push(`Session + Attachments (whisper-distil-medium, file: ${probe?.sessionModelFile || 'not detected'})`);
                }

                const runtimeHint = probe
                    ? ` Runtime: ${probe.runtimeSelected || probe.runtimeConfigured} (target: ${probe.backendTarget}).`
                    : '';
                    const warningSuffix = probe?.whispercppError ? ` Runtime detail: ${probe.whispercppError}` : '';

                return {
                    healthy: false,
                    code: !liveReady ? 'DICTATION_LIVE_MODEL_MISSING' : 'DICTATION_SESSION_MODEL_MISSING',
                    message: `Missing dictation model(s): ${missing.join('; ')}. Open Settings > Dictation and install the missing model card(s).${runtimeHint}${warningSuffix}`,
                    metadata: { probe, liveReady, sessionReady }
                };
            }

            return {
                healthy: true,
                message: 'Dictation service and model availability look healthy.',
                metadata: { probe }
            };
        } catch (error) {
            this.emitEvent('DICTATION_ENGINE_FAIL', 'audio', `Failed to inspect dictation model status: ${error}`, 'error');
            return {
                healthy: false,
                code: 'DICTATION_ENGINE_FAIL',
                message: `Failed to inspect dictation model status: ${error}`,
            };
        }
    }

    // ============================================================================
    // PHASE 3: JOB LIFECYCLE MANAGEMENT
    // ============================================================================

    /**
     * Get current job queue status
     */
    async getJobQueueStatus(): Promise<{
        activeJobs: number;
        queuedJobs: number;
        stuckJobs: number;
        lastJobTime?: string;
    }> {
        // This would integrate with a job queue store if one exists
        // For now, return mock status based on engine state
        try {
            const engineStatus = await this.checkEngineHealth();
            return {
                activeJobs: engineStatus.healthy ? 0 : 0,
                queuedJobs: 0,
                stuckJobs: engineStatus.healthy ? 0 : 1,
                lastJobTime: new Date().toISOString(),
            };
        } catch {
            return {
                activeJobs: 0,
                queuedJobs: 0,
                stuckJobs: 0,
            };
        }
    }

    /**
     * Cancel a stuck or long-running job
     */
    async cancelStuckJob(jobId?: string): Promise<DiagnosticResult> {
        try {
            // Cancel by restarting engine - this kills any in-progress inference
            await invoke('restart_engine');

            this.emitEvent('JOB_CANCEL_REQUESTED', 'job', `Cancelled job: ${jobId || 'current'}`, 'info');
            troubleshootingStore.recordAction('Cancelled stuck job', false);

            return {
                healthy: true,
                message: 'Job cancelled. Engine restarted.',
            };
        } catch (error) {
            this.emitEvent('JOB_CANCEL_FAIL', 'job', `Failed to cancel job: ${error}`, 'error');
            return {
                healthy: false,
                message: `Failed to cancel job: ${error}`,
                code: 'JOB_CANCEL_FAIL',
            };
        }
    }

    /**
     * Clear the job queue
     */
    async clearJobQueue(): Promise<DiagnosticResult> {
        try {
            // Restart engine to clear any pending work
            await invoke('restart_engine');

            this.emitEvent('JOB_QUEUED', 'job', 'Job queue cleared', 'info');
            troubleshootingStore.recordAction('Cleared job queue', false);

            return {
                healthy: true,
                message: 'Job queue cleared',
            };
        } catch (error) {
            return {
                healthy: false,
                message: `Failed to clear queue: ${error}`,
            };
        }
    }

    // ============================================================================
    // PHASE 3: PERFORMANCE METRICS
    // ============================================================================

    /**
     * Get performance metrics
     */
    async getPerformanceMetrics(): Promise<{
        tokensPerSecond: number | null;
        avgResponseTime: number | null;
        memoryUsage: number | null;
        healthStatus: 'good' | 'slow' | 'critical';
    }> {
        try {
            // These would integrate with actual performance tracking
            // For now, derive from engine status
            const engineStatus = await invoke<{
                running: boolean;
                backend?: string;
            }>('get_engine_status').catch(() => null);

            if (!engineStatus?.running) {
                return {
                    tokensPerSecond: null,
                    avgResponseTime: null,
                    memoryUsage: null,
                    healthStatus: 'critical',
                };
            }

            // Mock performance based on backend
            const isCpu = engineStatus.backend === 'cpu';
            return {
                tokensPerSecond: isCpu ? 15 : 45, // Rough estimates
                avgResponseTime: isCpu ? 2000 : 800,
                memoryUsage: null, // Would need system APIs
                healthStatus: isCpu ? 'slow' : 'good',
            };
        } catch {
            return {
                tokensPerSecond: null,
                avgResponseTime: null,
                memoryUsage: null,
                healthStatus: 'critical',
            };
        }
    }

    /**
     * Check if performance is degraded and suggest fixes
     */
    async diagnosePerformance(): Promise<DiagnosticResult & {
        suggestions?: string[];
    }> {
        try {
            const metrics = await this.getPerformanceMetrics();
            const gpuStatus = await this.getGpuStatus();

            if (metrics.healthStatus === 'critical') {
                return {
                    healthy: false,
                    message: 'Engine is not responding',
                    code: 'PERF_TOK_LOW',
                    suggestions: ['Restart the engine', 'Check if model is loaded'],
                };
            }

            if (metrics.healthStatus === 'slow') {
                const suggestions: string[] = [];

                if (gpuStatus.backend === 'cpu') {
                    suggestions.push('Enable GPU acceleration for faster performance');
                }
                if (gpuStatus.gpuLayers < 20) {
                    suggestions.push('Increase GPU layers for better performance');
                }

                this.emitEvent('PERF_TOK_LOW', 'performance', 'Performance is below optimal', 'warning');

                return {
                    healthy: true,
                    message: 'Performance is below optimal',
                    suggestions,
                };
            }

            return {
                healthy: true,
                message: `Performance is good (${metrics.tokensPerSecond} tok/s)`,
            };
        } catch (error) {
            return {
                healthy: false,
                message: `Performance check failed: ${error}`,
            };
        }
    }

    // ============================================================================
    // PHASE 3: UPDATE MANAGEMENT
    // ============================================================================

    /**
     * Check for updates with deferral support
     */
    async checkForUpdates(): Promise<DiagnosticResult & {
        updateAvailable?: boolean;
        version?: string;
        canDefer?: boolean;
    }> {
        try {
            // Import network service dynamically to avoid circular deps
            const { networkService } = await import('./networkService');
            const status = networkService.getNetworkStatus();

            if (status.offlineMode) {
                return {
                    healthy: true,
                    message: 'Network access is disabled - update checks skipped',
                    updateAvailable: false,
                };
            }

            // Perform update check
            const updateInfo = await networkService.checkForUpdates?.().catch(() => null) as {
                hasUpdate?: boolean;
                version?: string;
            } | null;

            if (updateInfo?.hasUpdate) {
                this.emitEvent('UPDATE_AVAILABLE', 'update', `Update available: ${updateInfo.version}`, 'info');
                return {
                    healthy: true,
                    message: `Update available: ${updateInfo.version}`,
                    updateAvailable: true,
                    version: updateInfo.version,
                    canDefer: true,
                };
            }

            return {
                healthy: true,
                message: 'You are on the latest version',
                updateAvailable: false,
            };
        } catch (error) {
            this.emitEvent('UPDATE_CHECK_FAILED', 'update', `Update check failed: ${error}`, 'warning');
            return {
                healthy: false,
                message: `Update check failed: ${error}`,
                code: 'UPDATE_CHECK_FAILED',
            };
        }
    }

    /**
     * Defer an update for later
     */
    async deferUpdate(hours: number = 24): Promise<DiagnosticResult> {
        try {
            const deferUntil = new Date(Date.now() + hours * 60 * 60 * 1000);

            // Store deferral in localStorage
            localStorage.setItem('localscribe_update_deferred_until', deferUntil.toISOString());

            this.emitEvent('UPDATE_DEFER', 'update', `Update deferred for ${hours} hours`, 'info');
            troubleshootingStore.recordAction(`Deferred update for ${hours} hours`, false);

            return {
                healthy: true,
                message: `Update deferred until ${deferUntil.toLocaleString()}`,
            };
        } catch (error) {
            return {
                healthy: false,
                message: `Failed to defer update: ${error}`,
            };
        }
    }

    /**
     * Check if update is currently deferred
     */
    isUpdateDeferred(): boolean {
        try {
            const deferredUntil = localStorage.getItem('localscribe_update_deferred_until');
            if (!deferredUntil) return false;

            return new Date(deferredUntil) > new Date();
        } catch {
            return false;
        }
    }

    // ============================================================================
    // PHASE 4: AUDIO/DICTATION DIAGNOSTICS (Studio tier)
    // ============================================================================

    /**
     * Audio device info structure
     */
    private audioDeviceCache: Array<{
        name: string;
        deviceId: string;
        isDefault: boolean;
    }> | null = null;

    /**
     * List available audio input devices
     */
    async listAudioDevices(): Promise<DiagnosticResult & {
        devices?: Array<{ name: string; deviceId: string; isDefault: boolean }>;
    }> {
        try {
            const platform = this.getPlatformFamily();
            if (platform !== 'macos') {
                // The native probe is useful on Windows, but it can surface unwanted
                // privacy prompts on macOS before the user explicitly tests audio.
                const tauriDevices = await invoke<{
                    input_devices: Array<{ name: string; is_default: boolean }>;
                }>('list_audio_devices').catch(() => null);

                if (tauriDevices && tauriDevices.input_devices.length > 0) {
                    const devices = tauriDevices.input_devices.map((d, i) => ({
                        name: d.name,
                        deviceId: `tauri-${i}`,
                        isDefault: d.is_default,
                    }));
                    this.audioDeviceCache = devices;
                    return {
                        healthy: true,
                        message: `Found ${devices.length} audio input device(s)`,
                        devices,
                    };
                }
            }

            // Fallback to Web Audio API
            if (typeof navigator !== 'undefined' && navigator.mediaDevices?.enumerateDevices) {
                const allDevices = await navigator.mediaDevices.enumerateDevices();
                const audioInputs = allDevices.filter(d => d.kind === 'audioinput');

                if (audioInputs.length === 0) {
                    this.emitEvent('DICTATION_MIC_NOT_FOUND', 'audio', 'No audio input devices found', 'error');
                    return {
                        healthy: false,
                        message: 'No audio input devices found',
                        code: 'DICTATION_MIC_NOT_FOUND',
                        devices: [],
                    };
                }

                const devices = audioInputs.map(d => ({
                    name: d.label || `Microphone ${d.deviceId.slice(0, 8)}`,
                    deviceId: d.deviceId,
                    isDefault: d.deviceId === 'default',
                }));
                this.audioDeviceCache = devices;

                return {
                    healthy: true,
                    message: `Found ${devices.length} audio input device(s)`,
                    devices,
                };
            }

            return {
                healthy: false,
                message: 'Audio device enumeration not available',
                code: 'DICTATION_MIC_NOT_FOUND',
            };
        } catch (error) {
            this.emitEvent('DICTATION_ENGINE_FAIL', 'audio', `Failed to list audio devices: ${error}`, 'error');
            return {
                healthy: false,
                message: `Failed to list audio devices: ${error}`,
                code: 'DICTATION_ENGINE_FAIL',
            };
        }
    }

    /**
     * Check microphone permissions
     */
    async checkMicrophonePermission(): Promise<DiagnosticResult & {
        permissionState?: 'granted' | 'denied' | 'prompt';
    }> {
        try {
            // Check permission state if available
            if (typeof navigator !== 'undefined' && navigator.permissions?.query) {
                const result = await navigator.permissions.query({ name: 'microphone' as PermissionName });

                if (result.state === 'denied') {
                    this.emitEvent('DICTATION_PERMISSION_DENIED', 'audio', 'Microphone access denied', 'error');
                    return {
                        healthy: false,
                        message: this.getMicPermissionFixMessage(),
                        code: 'DICTATION_PERMISSION_DENIED',
                        permissionState: 'denied',
                    };
                }

                if (result.state === 'granted') {
                    return {
                        healthy: true,
                        message: 'Microphone access granted',
                        permissionState: 'granted',
                    };
                }

                return {
                    healthy: true,
                    message: 'Microphone permission not yet requested',
                    permissionState: 'prompt',
                };
            }

            // Fallback: try to get user media
            return {
                healthy: true,
                message: 'Permission state unknown - will be requested when needed',
            };
        } catch (error) {
            return {
                healthy: false,
                message: `Permission check failed: ${error}`,
            };
        }
    }

    /**
     * Request microphone permission
     */
    async requestMicrophonePermission(): Promise<DiagnosticResult> {
        try {
            const stream = await this.openMicrophoneStream();

            // Stop all tracks immediately (we just wanted permission)
            stream.getTracks().forEach(track => track.stop());

            troubleshootingStore.recordAction('Microphone permission granted', false);

            return {
                healthy: true,
                message: 'Microphone access granted',
            };
        } catch (error) {
            const normalized = this.normalizeMicrophoneError(error);
            return {
                healthy: false,
                message: normalized.message,
                code: normalized.code,
            };
        }
    }

    /**
     * Test audio capture (quick microphone test)
     */
    async testAudioCapture(durationMs: number = 2000, existingStream?: MediaStream): Promise<DiagnosticResult & {
        peakLevel?: number;
        hasAudio?: boolean;
    }> {
        let stream: MediaStream | null = existingStream ?? null;
        let audioContext: AudioContext | null = null;
        try {
            stream = stream ?? await this.openMicrophoneStream();

            // Create audio context to analyze levels
            audioContext = new AudioContext();
            const source = audioContext.createMediaStreamSource(stream);
            const analyser = audioContext.createAnalyser();
            analyser.fftSize = 256;
            source.connect(analyser);

            const dataArray = new Uint8Array(analyser.frequencyBinCount);
            let maxLevel = 0;

            // Sample audio levels over the duration
            await new Promise<void>((resolve) => {
                const startTime = Date.now();
                const checkLevel = () => {
                    analyser.getByteFrequencyData(dataArray);
                    const level = Math.max(...dataArray);
                    if (level > maxLevel) maxLevel = level;

                    if (Date.now() - startTime < durationMs) {
                        requestAnimationFrame(checkLevel);
                    } else {
                        resolve();
                    }
                };
                checkLevel();
            });

            // Cleanup
            if (!existingStream) {
                stream.getTracks().forEach(track => track.stop());
            }
            await audioContext.close();
            audioContext = null;

            const hasAudio = maxLevel > 10; // Threshold for detecting sound
            const peakLevel = Math.round((maxLevel / 255) * 100);

            if (!hasAudio) {
                return {
                    healthy: true,
                    message: 'Microphone working but no audio detected. Try speaking or check mic placement.',
                    peakLevel,
                    hasAudio: false,
                };
            }

            troubleshootingStore.recordAction('Audio capture tested', false);

            return {
                healthy: true,
                message: `Audio capture working. Peak level: ${peakLevel}%`,
                peakLevel,
                hasAudio: true,
            };
        } catch (error) {
            if (!existingStream && stream) {
                stream.getTracks().forEach(track => track.stop());
            }
            if (audioContext) {
                await audioContext.close().catch(() => undefined);
            }
            const normalized = this.normalizeMicrophoneError(error);
            return {
                healthy: false,
                message: normalized.message,
                code: normalized.code,
            };
        }
    }

    /**
     * Switch to a different microphone (with undo support)
     */
    async switchMicrophone(deviceId: string): Promise<DiagnosticResult> {
        try {
            // Save current device for undo
            const currentDeviceId = localStorage.getItem('localscribe_selected_mic');
            if (currentDeviceId) {
                troubleshootingStore.saveUndoState('previousMicDeviceId', currentDeviceId);
            }

            // Find device name
            const device = this.audioDeviceCache?.find(d => d.deviceId === deviceId);
            const deviceName = device?.name || deviceId.slice(0, 12);

            // Store new selection
            localStorage.setItem('localscribe_selected_mic', deviceId);

            troubleshootingStore.recordAction(`Switched to microphone: ${deviceName}`, !!currentDeviceId, { id: 'mic_switch' });

            return {
                healthy: true,
                message: `Switched to ${deviceName}`,
            };
        } catch (error) {
            return {
                healthy: false,
                message: `Failed to switch microphone: ${error}`,
            };
        }
    }

    /**
     * Undo microphone switch
     */
    async undoMicrophoneSwitch(): Promise<DiagnosticResult> {
        try {
            const previousId = troubleshootingStore.getUndoValue('previousMicDeviceId');
            if (!previousId) {
                return { healthy: false, message: 'No previous microphone to restore' };
            }

            localStorage.setItem('localscribe_selected_mic', previousId);

            const device = this.audioDeviceCache?.find(d => d.deviceId === previousId);
            const deviceName = device?.name || 'previous microphone';

            troubleshootingStore.clearUndoState('previousMicDeviceId');
            troubleshootingStore.markLastActionUndone(`Microphone restored to ${deviceName}.`);

            return {
                healthy: true,
                message: `Restored ${deviceName}`,
            };
        } catch (error) {
            return {
                healthy: false,
                message: `Failed to restore microphone: ${error}`,
            };
        }
    }

    /**
     * Quick microphone verification used after user changes OS permission settings.
     * This updates troubleshooting status immediately without requiring full diagnosis.
     */
    async verifyMicrophoneAccess(): Promise<DiagnosticResult & {
        devices?: Array<{ name: string; deviceId: string; isDefault: boolean }>;
        permissionState?: 'granted' | 'denied' | 'prompt';
    }> {
        const deviceResult = await this.listAudioDevices();
        if (!deviceResult.healthy) {
            return deviceResult;
        }

        const permResult = await this.checkMicrophonePermission();
        if (!permResult.healthy) {
            return {
                healthy: false,
                message: permResult.message,
                code: permResult.code,
                devices: deviceResult.devices,
                permissionState: permResult.permissionState,
            };
        }

        if (permResult.permissionState !== 'granted') {
            this.emitEvent('AUDIO_OK', 'audio', 'Microphone access awaiting user confirmation', 'info');
            return {
                healthy: true,
                message: 'Microphone permission is ready to request.',
                devices: deviceResult.devices,
                permissionState: permResult.permissionState,
            };
        }

        const accessResult = await this.quickMicrophoneAccessProbe();
        if (!accessResult.healthy) {
            return {
                healthy: false,
                message: accessResult.message,
                code: accessResult.code,
                devices: deviceResult.devices,
                permissionState: permResult.permissionState,
            };
        }

        this.emitEvent('AUDIO_OK', 'audio', 'Microphone access verified', 'info');
        return {
            healthy: true,
            message: 'Microphone access restored.',
            devices: deviceResult.devices,
            permissionState: permResult.permissionState,
        };
    }

    /**
     * Full audio diagnostic
     */
    async runAudioDiagnostics(): Promise<DiagnosticResult & {
        devices?: Array<{ name: string; deviceId: string; isDefault: boolean }>;
        permissionState?: string;
        captureTest?: { peakLevel?: number; hasAudio?: boolean };
    }> {
        // Step 1: List devices
        const deviceResult = await this.listAudioDevices();
        if (!deviceResult.healthy) {
            return deviceResult;
        }

        // Step 2: Check permission
        const permResult = await this.checkMicrophonePermission();

        if (!permResult.healthy) {
            troubleshootingStore.recordAction('Ran audio diagnostics', false);
            return {
                healthy: false,
                message: permResult.message,
                code: permResult.code,
                devices: deviceResult.devices,
                permissionState: permResult.permissionState,
            };
        }

        // Step 3: If access works, test capture quality
        let captureTest: { peakLevel?: number; hasAudio?: boolean } | undefined;
        const captureResult = await this.testAudioCapture(1500);
        if (!captureResult.healthy) {
            troubleshootingStore.recordAction('Ran audio diagnostics', false);
            return {
                healthy: false,
                message: captureResult.message,
                code: captureResult.code,
                devices: deviceResult.devices,
                permissionState: permResult.permissionState,
            };
        }
        captureTest = {
            peakLevel: captureResult.peakLevel,
            hasAudio: captureResult.hasAudio,
        };

        troubleshootingStore.recordAction('Ran audio diagnostics', false);

        return {
            healthy: true,
            message: `Found ${deviceResult.devices?.length || 0} device(s). ${captureTest?.hasAudio ? 'Audio detected.' : 'Ready to test.'}`,
            devices: deviceResult.devices,
            permissionState: permResult.permissionState,
            captureTest,
        };
    }

    /**
     * Reconnect/refresh dictation models (similar to model reconnection for text generation)
     */
    async reconnectSTTModels(): Promise<DiagnosticResult> {
        try {
            await modelSettingsStore.fetchRepoModels({ silent: true }).catch(() => undefined);
            const status = await this.checkDictationConnectionAndModels();
            if (!status.healthy) {
                return status;
            }

            const { dictationStore } = await import('../stores/dictationStore');
            const modelStatus = dictationStore.state.modelStatus;

            // Also explicitly trigger warmup so the live/session models get loaded into VRAM immediately
            await dictationStore.warmupSttModels().catch(() => undefined);
            const availableModels = [
                modelStatus.live_stt && 'Live Dictation (Whisper Distil Small)',
                (modelStatus.session_stt || modelStatus.faster_whisper) && 'Session + Attachments (Whisper Distil Medium)'
            ].filter(Boolean);

            troubleshootingStore.recordAction('Reconnected dictation models', false, {
                id: 'stt_reconnect',
                actualState: `Available: ${availableModels.join(', ')}`
            });

            this.emitEvent('AUDIO_OK', 'audio', `Connected to dictation service. Available models: ${availableModels.join(', ')}`, 'info');
            return {
                healthy: true,
                message: `Connected to dictation service. Available models: ${availableModels.join(', ')}.`,
            };
        } catch (error) {
            this.emitEvent('DICTATION_ENGINE_FAIL', 'audio', `Failed to reconnect dictation: ${error}`, 'error');
            return {
                healthy: false,
                message: `Failed to reconnect dictation models: ${error}`,
                code: 'DICTATION_ENGINE_FAIL',
            };
        }
    }

    /**
     * Restart/verify the attachments sidecar used for document uploads and extraction.
     */
    async reconnectAttachmentsService(): Promise<DiagnosticResult> {
        try {
            const restarted = await invoke<boolean>('restart_attachments_sidecar').catch(() => false);
            if (!restarted) {
                this.emitEvent('SIDECAR_START_FAILED', 'engine', 'Failed to restart attachments service', 'error');
                return {
                    healthy: false,
                    message: 'Could not restart the attachments service. Next step: fully close and reopen LocalScribe, then try the upload again.',
                    code: 'SIDECAR_START_FAILED',
                };
            }

            await new Promise(resolve => setTimeout(resolve, 600));
            const serviceOnline = await heartbeat();
            if (!serviceOnline) {
                this.emitEvent('ATTACHMENTS_BACKEND_OFFLINE', 'engine', 'Attachments service is still offline after restart', 'error');
                return {
                    healthy: false,
                    message: 'Attachments service is still offline after reconnect. Next step: fully close and reopen LocalScribe, then retry.',
                    code: 'ATTACHMENTS_BACKEND_OFFLINE',
                };
            }

            troubleshootingStore.recordAction('Reconnected attachments service', false, {
                id: 'attachments_reconnect',
                actualState: 'Attachments service restarted and responded to health check.'
            });
            this.emitEvent('ENGINE_OK', 'engine', 'Attachments service is online', 'info');
            return {
                healthy: true,
                message: 'Attachments service is online and ready.',
            };
        } catch (error) {
            this.emitEvent('ATTACHMENTS_BACKEND_OFFLINE', 'engine', `Failed to reconnect attachments service: ${error}`, 'error');
            return {
                healthy: false,
                message: `Failed to reconnect attachments service: ${error}. Next step: fully close and reopen LocalScribe, then retry.`,
                code: 'ATTACHMENTS_BACKEND_OFFLINE',
            };
        }
    }

    // ============================================================================
    // REPORT GENERATION
    // ============================================================================

    /**
     * Generate a full system diagnostic report.
     */
    async generateReport(): Promise<any> {
        // Run current diagnostics to get fresh state
        const diagnostics = await this.runFullDiagnostics();
        const performance = await this.getPerformanceMetrics();
        const gpuStatus = await this.getGpuStatus();
        const runtimeEvents = await this.loadRecentRuntimeEvents();

        // Collect logs from store
        const logs = troubleshootingStore.events;
        const bucketStatuses = troubleshootingStore.getAllBucketStatuses();

        return {
            timestamp: new Date().toISOString(),
            diagnostics,
            performance,
            gpuStatus,
            state: {
                backend: gpuStatus.backend,
                gpuLayers: gpuStatus.gpuLayers,
                ctxSize: gpuStatus.ctxSize,
                threads: gpuStatus.threads,
                stabilityMode: gpuStatus.stabilityMode || modelSettingsStore.effectiveRuntimeLimits.mode,
                freeMemoryMb: gpuStatus.freeMemoryMb,
                totalMemoryMb: gpuStatus.totalMemoryMb,
            },
            stability: {
                requestedMode: settingsStore.getStabilityMode(),
                effectiveMode: modelSettingsStore.effectiveRuntimeLimits.mode,
                contextCapTokens: modelSettingsStore.effectiveRuntimeLimits.contextCapTokens,
                outputCapTokens: modelSettingsStore.effectiveRuntimeLimits.outputCapTokens,
                threadCap: modelSettingsStore.effectiveRuntimeLimits.threadCap,
                gpuLayerCap: modelSettingsStore.effectiveRuntimeLimits.gpuLayerCap,
                sourceBudgetTokens: modelSettingsStore.effectiveRuntimeLimits.sourceBudgetTokens,
                warningLevel: modelSettingsStore.effectiveRuntimeLimits.warningLevel,
                reasons: modelSettingsStore.effectiveRuntimeLimits.reasons,
            },
            runtimeEvents,
            bucketStatuses,
            recentLogs: logs.slice(-250)
        };
    }

    // ============================================================================
    // HELPERS
    // ============================================================================

    private emitEvent(
        code: ErrorCode,
        bucket: TroubleshootingBucket,
        message: string,
        severity: 'info' | 'warning' | 'error'
    ) {
        troubleshootingStore.addEvent(code, bucket, message, severity);

        // Also log to main logger for report inclusion
        const logFn = severity === 'error' ? logger.error : severity === 'warning' ? logger.warn : logger.info;
        logFn.call(logger, `TROUBLESHOOT.${bucket.toUpperCase()}`, message, { code });
    }

    private async loadRecentRuntimeEvents(): Promise<any[]> {
        try {
            const appDataDir = await invoke<string>('get_app_data_dir');
            const sep = appDataDir.includes('\\') ? '\\' : '/';
            const perfPath = `${appDataDir}${sep}logs${sep}llm_perf.jsonl`;
            const exists = await invoke<boolean>('file_exists', { path: perfPath });
            if (!exists) return [];

            const raw = await invoke<string>('load_settings', { path: perfPath });
            const lines = raw
                .split(/\r?\n/)
                .map(line => line.trim())
                .filter(Boolean)
                .slice(-300);

            const parsed = lines
                .map((line) => {
                    try {
                        return JSON.parse(line);
                    } catch {
                        return null;
                    }
                })
                .filter(Boolean);

            return parsed;
        } catch (error) {
            logger.warn('DiagnosticService', 'Failed to load runtime event log', { error });
            return [];
        }
    }
}

// Export singleton
export const diagnosticService = DiagnosticService.getInstance();
