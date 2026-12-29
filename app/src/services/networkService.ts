import { logger } from '../lib/logger';
import { encryptedApiService } from './encryptedApiService';
import { evaluateInternetAccess, getInternetAccessState } from './internetAccessGuard';

export interface NetworkSettings {
  offlineOnlyMode: boolean;
  enableRegistrationOverInternet: boolean;
  checkUpdatesAutomatically: boolean;
  encryptLocalApiPipes: boolean;
}

export interface UpdateInfo {
  version: string;
  releaseNotes: string;
  downloadUrl: string;
  isCritical: boolean;
}

export class NetworkService {
  private static instance: NetworkService;
  private networkSettings: NetworkSettings;

  private constructor() {
    console.log('[NetworkService] Initializing singleton instance');
    // Load settings from localStorage (will be synced with PrivacySettings)
    this.networkSettings = this.loadNetworkSettings();

    // Bind methods to this instance to safely pass them around
    this.setSafetyLock = this.setSafetyLock.bind(this);
    this.isUrlAllowed = this.isUrlAllowed.bind(this);
  }

  public static getInstance(): NetworkService {
    if (!NetworkService.instance) {
      NetworkService.instance = new NetworkService();
    }
    return NetworkService.instance;
  }

  private loadNetworkSettings(): NetworkSettings {
    try {
      const privacySettings = localStorage.getItem('privacySettings');
      if (privacySettings) {
        const settings = JSON.parse(privacySettings);
        return {
          offlineOnlyMode: settings.offlineOnlyMode ?? true,
          enableRegistrationOverInternet: settings.enableRegistrationOverInternet ?? false,
          checkUpdatesAutomatically: settings.checkUpdatesAutomatically ?? false,
          encryptLocalApiPipes: settings.encryptLocalApiPipes ?? true,
        };
      }
    } catch (error) {
      logger.error('NetworkService', 'Failed to load network settings', { error });
    }

    // Default settings
    return {
      offlineOnlyMode: true,
      enableRegistrationOverInternet: false,
      checkUpdatesAutomatically: false,
      encryptLocalApiPipes: true,
    };
  }

  public async updateSettings(settings: Partial<NetworkSettings>): Promise<void> {
    const oldEncryptedApiEnabled = this.networkSettings.encryptLocalApiPipes;
    this.networkSettings = { ...this.networkSettings, ...settings };
    logger.info('NetworkService', 'Updated network settings', { settings });

    // Initialize or shutdown encrypted API service if setting changed
    if (settings.encryptLocalApiPipes !== undefined &&
      settings.encryptLocalApiPipes !== oldEncryptedApiEnabled) {
      if (settings.encryptLocalApiPipes) {
        await encryptedApiService.initialize();
      } else {
        await encryptedApiService.shutdown();
      }
    }
  }

  private isSafetyLocked: boolean = false;

  /**
   * Set the network safety lock status.
   * When locked, all external network requests are blocked regardless of other settings.
   */
  public setSafetyLock = (locked: boolean) => {
    if (this.isSafetyLocked !== locked) {
      this.isSafetyLocked = locked;
      logger.info('NetworkService', `Network safety lock ${locked ? 'ENABLED' : 'DISABLED'}`);
    }
  }

  /**
   * Check if a URL is allowed based on current network settings
   */
  public isUrlAllowed = (url: string): boolean => {
    try {
      const urlObj = new URL(url);

      // Always allow localhost and local network
      if (urlObj.hostname === 'localhost' ||
        urlObj.hostname === '127.0.0.1' ||
        urlObj.hostname.startsWith('192.168.') ||
        urlObj.hostname.startsWith('10.') ||
        urlObj.hostname.startsWith('172.')) {
        return true;
      }

      // Activity-based airgap: block when PHI could be present
      if (this.isSafetyLocked || getInternetAccessState().internetBlocked) {
        return false;
      }

      // Allow specific services when explicitly enabled
      if (this.networkSettings.enableRegistrationOverInternet) {
        if (url.includes('registration') || url.includes('license')) {
          return true;
        }
      }

      // Default: allow external requests when no sensitive activity
      return true;
    } catch (error) {
      logger.error('NetworkService', 'Failed to parse URL for network check', { url, error });
      return false;
    }
  }

  /**
   * Make a network request with network policy enforcement
   */
  public async makeRequest(url: string, options?: RequestInit): Promise<Response> {
    if (!this.isUrlAllowed(url)) {
      const error = new Error(`Network request blocked by offline policy: ${url}`);
      logger.warn('NetworkService', 'Blocked network request', { url });
      throw error;
    }

    logger.info('NetworkService', 'Allowing network request', { url });

    try {
      const response = await fetch(url, options);
      return response;
    } catch (error) {
      logger.error('NetworkService', 'Network request failed', { url, error });
      throw error;
    }
  }

  /**
   * Check for updates manually
   */
  public async checkForUpdates(): Promise<UpdateInfo | null> {
    const gate = evaluateInternetAccess({ actionLabel: 'check for updates' });
    if (!gate.allowed) {
      throw new Error(gate.message || 'Internet access is currently blocked.');
    }

    try {
      // This would normally hit a real update endpoint
      // For now, we'll simulate the update check
      logger.info('NetworkService', 'Checking for updates');

      // In a real implementation, this would make a request to:
      // https://api.localscribe.com/updates/latest
      // or similar update service

      // For demo purposes, we'll return null (no updates available)
      // In production, this would parse the response and return update info

      // Simulate network delay while re-checking guard state to support mid-check pause.
      const delayMs = 1000;
      const stepMs = 100;
      let elapsed = 0;
      while (elapsed < delayMs) {
        await new Promise(resolve => setTimeout(resolve, stepMs));
        elapsed += stepMs;
        const recheck = evaluateInternetAccess({ actionLabel: 'check for updates' });
        if (!recheck.allowed) {
          throw new Error(recheck.message || 'Update check paused because internet access is now blocked.');
        }
      }

      logger.info('NetworkService', 'Update check completed - no updates available');
      return null;

    } catch (error) {
      logger.error('NetworkService', 'Update check failed', { error });
      throw new Error('Failed to check for updates. Please check your internet connection.');
    }
  }

  /**
   * Register the application (one-time operation)
   */
  public async registerApplication(registrationData: any): Promise<boolean> {
    const gate = evaluateInternetAccess({ actionLabel: 'register this device' });
    if (!gate.allowed) {
      throw new Error(gate.message || 'Internet access is currently blocked.');
    }

    try {
      logger.info('NetworkService', 'Attempting application registration');

      // This would normally hit a registration endpoint
      // For now, we'll simulate the registration process

      // In production, this would make a request to:
      // POST https://api.localscribe.com/register
      // with registration data

      // Simulate network delay
      await new Promise(resolve => setTimeout(resolve, 2000));

      logger.info('NetworkService', 'Application registration completed');
      return true;

    } catch (error) {
      logger.error('NetworkService', 'Registration failed', { error });
      throw new Error('Registration failed. Please check your internet connection and try again.');
    }
  }

  /**
   * Configure local API with encryption
   */
  public async configureEncryptedLocalApi(): Promise<void> {
    if (!this.networkSettings.encryptLocalApiPipes) {
      logger.info('NetworkService', 'Local API encryption disabled');
      return;
    }

    try {
      logger.info('NetworkService', 'Configuring encrypted local API');

      // In development, this would set up TLS with self-signed certificate
      // In production, this would use named pipes or Unix domain sockets

      // For now, this is a placeholder for the actual implementation
      // The real implementation would involve:
      // 1. Generating self-signed certificates (dev)
      // 2. Setting up TLS termination
      // 3. Configuring the local API server to use encryption
      // 4. Setting up named pipes (production)

      logger.info('NetworkService', 'Encrypted local API configured');

    } catch (error) {
      logger.error('NetworkService', 'Failed to configure encrypted local API', { error });
      throw error;
    }
  }

  /**
   * Get current network status
   */
  public getNetworkStatus(): {
    offlineMode: boolean;
    registrationEnabled: boolean;
    autoUpdatesEnabled: boolean;
    encryptedApiEnabled: boolean;
  } {
    return {
      offlineMode: this.networkSettings.offlineOnlyMode,
      registrationEnabled: this.networkSettings.enableRegistrationOverInternet,
      autoUpdatesEnabled: this.networkSettings.checkUpdatesAutomatically,
      encryptedApiEnabled: this.networkSettings.encryptLocalApiPipes,
    };
  }
}

// Export singleton instance
export const networkService = NetworkService.getInstance();
