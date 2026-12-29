import { makeAutoObservable, runInAction } from "mobx";
import { authenticate } from "@choochmeque/tauri-plugin-biometry-api";
import { invoke } from '@tauri-apps/api/core';
import { getCurrentWindow } from '@tauri-apps/api/window';

const STORAGE_KEY = 'localscribe_security_settings';
const FORCE_UNAVAILABLE_TEST_KEY = 'LS_SECURITY_FORCE_UNAVAILABLE';

class SecurityStore {
    isLocked = false;
    isBlurred = false; // Visual privacy only
    isInitialLaunch = false;
    lastActivity = Date.now();
    isConfigured = false;
    secureLockEnabled = false;
    username: string | null = null;
    pendingSecurityNotice: string | null = null;

    // Settings
    privacyBlurEnabled = true; // Default to visual privacy
    lockOnFocusLoss = false;   // Default to convenience (no lock)
    inactivityTimeoutMinutes = 10;
    devModeBypass = false;

    private isDebugLoggingEnabled(): boolean {
        try {
            return localStorage.getItem('LS_SECURITY_DEBUG') === '1';
        } catch {
            return false;
        }
    }

    private isForcedUnavailableForTesting(): boolean {
        try {
            return localStorage.getItem(FORCE_UNAVAILABLE_TEST_KEY) === '1';
        } catch {
            return false;
        }
    }

    constructor() {
        makeAutoObservable(this);
        this.loadSettings();
        this.setupListeners();
        void this.syncAutoLockFromSecureStorage();
    }

    private async syncAutoLockFromSecureStorage() {
        // Some parts of the app store auto-lock minutes in secure storage (tauri),
        // while the runtime lock logic uses this store. Sync so the UI matches behavior.
        try {
            const raw = await invoke('get_secure_data', { key: 'auto_lock_minutes' }) as string;
            const minutes = Number.parseInt(String(raw), 10);
            if (!Number.isFinite(minutes)) return;
            if (minutes < 1 || minutes > 24 * 60) return;

            // Secure storage is treated as the source of truth because other parts of the app
            // (and future native code) can depend on it.
            if (minutes !== this.inactivityTimeoutMinutes) {
                runInAction(() => {
                    this.inactivityTimeoutMinutes = minutes;
                    this.saveSettings();
                });
            }
        } catch {
            // Ignore: secure storage might not be available in dev/web contexts.
        }
    }

    private setupListeners() {
        let filePickerFlowActive = false;
        let filePickerClosePending = false;
        let filePickerFlowStartedAt = 0;
        let filePickerFlowTimeout: number | null = null;
        // Keep blur suppression active long enough for slow network shares / user navigation
        // inside OS-native file/folder dialogs.
        const FILE_PICKER_GRACE_MS = 5 * 60_000;
        const FILE_PICKER_CLOSE_SETTLE_MS = 1_500;

        const clearFilePickerFlow = () => {
            filePickerFlowActive = false;
            filePickerClosePending = false;
            filePickerFlowStartedAt = 0;
            if (filePickerFlowTimeout !== null) {
                window.clearTimeout(filePickerFlowTimeout);
                filePickerFlowTimeout = null;
            }
        };

        const markFilePickerFlowActive = () => {
            filePickerFlowActive = true;
            filePickerClosePending = false;
            filePickerFlowStartedAt = Date.now();
            if (filePickerFlowTimeout !== null) {
                window.clearTimeout(filePickerFlowTimeout);
            }
            filePickerFlowTimeout = window.setTimeout(() => {
                clearFilePickerFlow();
            }, FILE_PICKER_GRACE_MS);
        };

        const handleFilePickerOpen = () => {
            markFilePickerFlowActive();
        };

        const handleFilePickerClose = () => {
            if (!filePickerFlowActive) return;
            if (document.hasFocus()) {
                clearFilePickerFlow();
                return;
            }

            filePickerClosePending = true;
            if (filePickerFlowTimeout !== null) {
                window.clearTimeout(filePickerFlowTimeout);
            }
            filePickerFlowTimeout = window.setTimeout(() => {
                clearFilePickerFlow();
            }, FILE_PICKER_CLOSE_SETTLE_MS);
        };

        const isFilePickerFlowActive = () => {
            if (!filePickerFlowActive) return false;
            return (Date.now() - filePickerFlowStartedAt) <= FILE_PICKER_GRACE_MS;
        };

        const reblurIfWindowNotFocused = () => {
            if (!this.isConfigured || this.devModeBypass || this.isLocked) return;
            if (!this.privacyBlurEnabled) return;
            if (document.hasFocus()) return;

            if (!this.isBlurred) {
                runInAction(() => {
                    this.isBlurred = true;
                });
            }
        };

        // Activity tracking
        const resetActivity = (e?: Event) => {
            this.lastActivity = Date.now();
            // Answering a quit prompt is not a request to reveal the workspace.
            if (this.isBlurred && document.querySelector('[data-quit-confirm]')) return;
            // Auto-unblur on activity if not secured, but ignore hover/scroll events
            // We want explicit window selection (focus/click) to unblur
            const isHoverOrScroll = e && (e.type === 'mousemove' || e.type === 'scroll' || e.type === 'wheel');

            if (this.isBlurred && !this.isLocked && !isHoverOrScroll) {
                runInAction(() => {
                    this.isBlurred = false;
                });
            }
        };

        // Prefer pointer events; some WebView contexts don't emit traditional mouse events reliably.
        const opts: AddEventListenerOptions = { passive: true, capture: true };

        document.addEventListener('pointerdown', resetActivity, opts);
        document.addEventListener('pointermove', resetActivity, opts);
        document.addEventListener('keydown', resetActivity, { capture: true });
        document.addEventListener('wheel', resetActivity, opts);
        document.addEventListener('scroll', resetActivity, opts);
        document.addEventListener('pointerleave', reblurIfWindowNotFocused, { capture: true });
        window.addEventListener('mouseout', (event) => {
            // `relatedTarget === null` means the pointer left the app/webview surface.
            if ((event as MouseEvent).relatedTarget) return;
            reblurIfWindowNotFocused();
        }, { capture: true });

        window.addEventListener('focus', (event) => {
            resetActivity(event);
            if (filePickerClosePending) {
                clearFilePickerFlow();
            }
        }); // Resume on tab focus
        window.addEventListener('localscribe:file-picker-open', handleFilePickerOpen as EventListener);
        window.addEventListener('localscribe:file-picker-close', handleFilePickerClose as EventListener);

        // Inactivity Check Loop
        setInterval(() => {
            this.checkInactivity();
        }, 1000 * 30); // Check every 30 seconds

        // Focus Loss (Window Blur)
        window.addEventListener('blur', () => {
            const securityDebug = this.isDebugLoggingEnabled();
            if (securityDebug) {
                console.log("SecurityStore: Window blur event detected");
                console.log("  isConfigured:", this.isConfigured);
                console.log("  devModeBypass:", this.devModeBypass);
                console.log("  isLocked:", this.isLocked);
                console.log("  privacyBlurEnabled:", this.privacyBlurEnabled);
            }
            
            if (!this.isConfigured || this.devModeBypass || this.isLocked) {
                if (securityDebug) {
                    console.log("SecurityStore: Skipping blur due to config/bypass/lock");
                }
                return;
            }

            // Don't blur if user is actively selecting a file
            const activeElement = document.activeElement as HTMLInputElement;
            if (securityDebug) {
                console.log("SecurityStore: Active element:", activeElement?.tagName, activeElement?.type);
            }
            if (activeElement && activeElement.tagName === 'INPUT' && activeElement.type === 'file') {
                if (securityDebug) {
                    console.log("SecurityStore: Skipping privacy blur during file upload (active element)");
                }
                return;
            }

            // Don't blur if any file upload inputs are present and being used
            const fileInputs = document.querySelectorAll('input[type="file"]');
            if (securityDebug) {
                console.log("SecurityStore: File inputs found:", fileInputs.length);
            }
            if (fileInputs.length > 0) {
                if (securityDebug) {
                    console.log("SecurityStore: Skipping privacy blur - file inputs detected");
                }
                return;
            }

            if (isFilePickerFlowActive()) {
                if (securityDebug) {
                    console.log("SecurityStore: Skipping privacy blur during in-app file picker flow");
                }
                return;
            }

            if (securityDebug) {
                console.log("SecurityStore: Proceeding with privacy blur...");
            }
            runInAction(() => {
                if (this.privacyBlurEnabled) {
                    if (securityDebug) {
                        console.log("SecurityStore: Privacy blur triggered on focus loss");
                    }
                    this.isBlurred = true;
                }
                if (this.lockOnFocusLoss) {
                    if (securityDebug) {
                        console.log("SecurityStore: Lock on focus loss triggered");
                    }
                    this.lock("Window lost focus");
                }
            });
        });
    }

    checkInactivity() {
        if (this.isLocked) return;
        if (!this.isConfigured) return;
        if (!this.secureLockEnabled) return;
        if (this.devModeBypass) return;

        const now = Date.now();
        const elapsedMinutes = (now - this.lastActivity) / 1000 / 60;

        if (elapsedMinutes >= this.inactivityTimeoutMinutes) {
            this.lock("Inactivity timeout");
        }
    }

    lock(reason?: string) {
        if (!this.secureLockEnabled) {
            return;
        }
        if (this.devModeBypass) {
            console.log(`Security: Would have locked due to ${reason}, but Dev Mode is active.`);
            return;
        }
        console.log(`Security: Locking app due to ${reason}`);
        this.isLocked = true;
        this.isBlurred = false; // Lock supersedes blur
        // If a biometric prompt was pending, ensure the UI isn't stuck in a "busy" state.
        this.isAuthenticating = false;
        this.authStartedAt = 0;
        this.authError = null;
    }

    isAuthenticating = false;
    authError: string | null = null;
    private authStartedAt = 0;

    async unlock() {
        // Always allow a fresh auth attempt on click; stale pending state after refresh can block prompts.
        runInAction(() => {
            this.isAuthenticating = false;
            this.authStartedAt = 0;
        });
        if (this.devModeBypass) {
            console.log("SecurityStore: devModeBypass active, unlocking immediately");
            this.isLocked = false;
            this.isInitialLaunch = false;
            this.isBlurred = false;
            this.lastActivity = Date.now();
            return;
        }

        runInAction(() => {
            this.isAuthenticating = true;
            this.authStartedAt = Date.now();
            this.authError = null;
        });

        try {
            await this.requestAuthentication("Unlock LocalScribe");
            runInAction(() => {
                this.isLocked = false;
                this.isInitialLaunch = false;
                this.isBlurred = false;
                this.lastActivity = Date.now();
                this.isAuthenticating = false;
                this.authStartedAt = 0;
            });
        } catch (e: any) {
            const authFailure = this.describeAuthenticationFailure(e);
            if (authFailure.kind === 'unavailable') {
                console.warn("Secure Lock unavailable during unlock; keeping app locked", e);
                runInAction(() => {
                    this.isAuthenticating = false;
                    this.authStartedAt = 0;
                    this.authError = 'Secure Lock is unavailable on this device, so LocalScribe will remain locked. Use "Reset device" only if this is your device and you need to start setup again.';
                });
                return;
            }

            runInAction(() => {
                this.isAuthenticating = false;
                this.authStartedAt = 0;
                this.authError = authFailure.message;
            });
        }
    }

    async completeSetup(username: string) {
        if (this.devModeBypass) {
            runInAction(() => {
                this.username = username;
                this.isConfigured = true;
                this.secureLockEnabled = false;
                this.saveSettings();
            });
            return;
        }

        try {
            await this.requestAuthentication("Verify identity to enable Secure Lock", {
                allowForcedUnavailableTest: true,
            });
            runInAction(() => {
                this.username = username;
                this.isConfigured = true;
                this.secureLockEnabled = true;
                this.isLocked = false;
                this.pendingSecurityNotice = null;
                this.saveSettings();
            });
        } catch (e) {
            const authFailure = this.describeAuthenticationFailure(e);
            if (authFailure.kind === 'unavailable') {
                console.warn("Secure Lock unavailable during setup; continuing without OS auth lock", e);
                runInAction(() => {
                    this.username = username;
                    this.isConfigured = true;
                    this.secureLockEnabled = false;
                    this.isLocked = false;
                    this.isInitialLaunch = false;
                    this.authError = null;
                    this.pendingSecurityNotice = 'We could not detect an OS sign-in method for Secure Lock on this device. LocalScribe will continue without app lock. Please keep your OS session locked when unattended. In-app lock controls are disabled until Secure Lock can be enabled.';
                    this.saveSettings();
                });
                return;
            }

            console.error("Setup auth failed", e);
            throw new Error(authFailure.message);
        }
    }

    async enableSecureLock() {
        if (!this.isConfigured) {
            throw new Error('Finish setup before enabling Secure Lock.');
        }

        await this.requestAuthentication("Verify identity to enable Secure Lock", {
            allowForcedUnavailableTest: true,
        });
        runInAction(() => {
            this.secureLockEnabled = true;
            this.authError = null;
            this.pendingSecurityNotice = null;
            this.saveSettings();
        });
    }

    // Settings Actions
    setPrivacyBlurEnabled(value: boolean) {
        this.privacyBlurEnabled = value;
        this.saveSettings();
    }

    setLockOnFocusLoss(value: boolean) {
        this.lockOnFocusLoss = value;
        this.saveSettings();
    }

    setInactivityTimeout(minutes: number) {
        this.inactivityTimeoutMinutes = minutes;
        this.saveSettings();
        // Keep secure storage in sync so other flows (e.g. account/settings services) match behavior.
        void invoke('store_secure_data', { key: 'auto_lock_minutes', value: String(minutes) });
    }

    setDevModeBypass(value: boolean) {
        this.devModeBypass = value;
        this.saveSettings();
        // If we just enabled bypass, unlock immediately
        if (value && this.isLocked) {
            this.isLocked = false;
        }
    }

    acknowledgePendingSecurityNotice() {
        this.pendingSecurityNotice = null;
        this.saveSettings();
    }

    resetToDefaults() {
        this.privacyBlurEnabled = true;
        this.lockOnFocusLoss = false;
        this.inactivityTimeoutMinutes = 10;
        this.devModeBypass = false;
        this.saveSettings();
        void invoke('store_secure_data', { key: 'auto_lock_minutes', value: String(this.inactivityTimeoutMinutes) });
    }

    private loadSettings() {
        try {
            const stored = localStorage.getItem(STORAGE_KEY);
            if (stored) {
                const data = JSON.parse(stored);
                // Migration: old 'blurOnFocusLoss' maps to privacyBlurEnabled
                this.privacyBlurEnabled = data.privacyBlurEnabled ?? data.blurOnFocusLoss ?? true;

                this.lockOnFocusLoss = data.lockOnFocusLoss ?? false;
                this.inactivityTimeoutMinutes = data.inactivityTimeoutMinutes ?? 10;
                this.devModeBypass = data.devModeBypass ?? false;
                this.isConfigured = data.isConfigured ?? false;
                this.secureLockEnabled = data.secureLockEnabled ?? this.isConfigured;
                this.username = data.username ?? null;
                this.pendingSecurityNotice = data.pendingSecurityNotice ?? null;

                // Start locked if configured and not in dev mode
                if (this.isConfigured && this.secureLockEnabled && !this.devModeBypass) {
                    this.isLocked = true;
                    this.isInitialLaunch = true;
                }
            }
        } catch (e) {
            console.error("Failed to load security settings", e);
        }
    }

    // Public alias used by UI flows that need an identity check (e.g. exports).
    // Keeps the API stable while the underlying implementation lives in `requestAuthentication`.
    authenticate(reason: string): Promise<boolean> {
        return this.requestAuthentication(reason);
    }

    private describeAuthenticationFailure(error: unknown): { kind: 'cancelled' | 'unavailable' | 'other'; message: string } {
        const errorObj = (error ?? {}) as any;
        const rawMessage = String(
            errorObj?.message ??
            errorObj?.error ??
            errorObj?.reason ??
            error ??
            'Authentication failed'
        ).trim();
        const rawCode = String(
            errorObj?.code ??
            errorObj?.errorCode ??
            errorObj?.name ??
            ''
        ).trim();
        const normalized = `${rawCode} ${rawMessage}`.toLowerCase();
        const isWindows = navigator.userAgent.toLowerCase().includes('windows');
        const includesAny = (tokens: string[]) => tokens.some((token) => normalized.includes(token));

        if (includesAny(['usercancel', 'user cancel', 'cancelled', 'canceled'])) {
            return {
                kind: 'cancelled',
                message: 'Identity verification was cancelled.',
            };
        }

        if (includesAny(['passcodenotset', 'passcode not set', 'device sign-in method is not configured'])) {
            return {
                kind: 'unavailable',
                message: 'Your device sign-in method is not configured. Set a Windows Hello PIN, Windows account password, or macOS password and try again.',
            };
        }

        if (
            includesAny([
                'biometrynotavailable',
                'biometrynotenrolled',
                'notconfiguredforuser',
                'devicenotpresent',
                'disabledbypolicy',
                'notsupported',
                'not supported',
                'not paired',
                'no biometric device found',
                'biometric authentication is not configured for the user',
                'biometric authentication not configured',
                'biometric authentication is disabled by policy',
                'windows hello is unavailable',
                'windows hello is not set up',
                'touch id is unavailable',
                'touch id is not set up'
            ])
        ) {
            return {
                kind: 'unavailable',
                message: isWindows
                    ? 'Windows Hello is unavailable on this device. LocalScribe will continue without Secure Lock.'
                    : 'Touch ID is unavailable on this device. LocalScribe will continue without Secure Lock.',
            };
        }

        const fallbackMessage = rawMessage && rawMessage !== '[object Object]'
            ? rawMessage
            : 'Authentication failed. Please try again.';

        return {
            kind: 'other',
            message: fallbackMessage,
        };
    }

    async requestAuthentication(
        reason: string,
        options?: { allowForcedUnavailableTest?: boolean }
    ): Promise<boolean> {
        if (this.devModeBypass) return true;

        if (options?.allowForcedUnavailableTest && this.isForcedUnavailableForTesting()) {
            throw new Error('biometryNotAvailable (forced for testing)');
        }

        // Hard refresh can briefly race Tauri bridge setup; fail fast instead of hanging auth state.
        const bridgeReady = Boolean((window as any).__TAURI_INTERNALS__ || (window as any).__TAURI__);
        if (!bridgeReady) {
            throw new Error("Desktop auth bridge not ready yet. Please click Unlock again.");
        }

        // Keep pre-auth focus minimal so macOS can anchor the native prompt to the active app window.
        void getCurrentWindow().setFocus().catch(() => undefined);
        window.focus();

        try {
            await authenticate(reason, {
                allowDeviceCredential: true,
                cancelTitle: 'Cancel',
                fallbackTitle: 'Use Device Password',
            });
            return true;
        } catch (e: any) {
            const authFailure = this.describeAuthenticationFailure(e);
            throw new Error(authFailure.message);
        }
    }
    async resetApp() {
        try {
            // Require authentication to perform a destructive reset
            await this.requestAuthentication("Verify identity to reset LocalScribe. This will clear all local configuration and disconnect the current user.");

            runInAction(() => {
                this.isConfigured = false;
                this.secureLockEnabled = false;
                this.username = null;
                this.isLocked = false;
                this.isBlurred = false;
                this.isInitialLaunch = false;
                this.saveSettings();
            });
        } catch (e) {
            const authFailure = this.describeAuthenticationFailure(e);
            if (authFailure.kind !== 'unavailable') {
                console.error("Reset authentication failed", e);
                return;
            }

            console.warn("Reset proceeding without OS authentication because Secure Lock is unavailable", e);
            runInAction(() => {
                this.isConfigured = false;
                this.secureLockEnabled = false;
                this.username = null;
                this.isLocked = false;
                this.isBlurred = false;
                this.isInitialLaunch = false;
                this.authError = null;
                this.saveSettings();
            });
        }
    }

    private saveSettings() {
        const data = {
            privacyBlurEnabled: this.privacyBlurEnabled,
            lockOnFocusLoss: this.lockOnFocusLoss,
            inactivityTimeoutMinutes: this.inactivityTimeoutMinutes,
            devModeBypass: this.devModeBypass,
            isConfigured: this.isConfigured,
            secureLockEnabled: this.secureLockEnabled,
            username: this.username,
            pendingSecurityNotice: this.pendingSecurityNotice
        };
        localStorage.setItem(STORAGE_KEY, JSON.stringify(data));
    }
}

export const securityStore = new SecurityStore();


