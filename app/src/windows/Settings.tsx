import React, { useState, useEffect } from 'react';
import { observer } from 'mobx-react-lite';
import { getIconComponent } from '../utils/iconMapping';
import { useTemplateStore } from '../stores/templateStore';
import { useStyleCardsStore } from '../stores/styleCardsStore';
import { modelSettingsStore } from '../stores/modelSettingsStore';
import { logger } from '../lib/logger';
import { networkService } from '../services/networkService';
import { openExternalLink } from '../services/externalLinkService';
import { updateService } from '../services/updateService';
import { settingsStore } from '../stores/settingsStore';
import { securityStore } from '../stores/SecurityStore';
import { privacyStore } from '../stores/privacyStore';
import { usageStore } from '../stores/usageStore';

import { invoke } from '@tauri-apps/api/core';
import { Icon } from '../components/Icon';
import { Select, DropdownItem } from '../components/Select';
import { GroupedSelect } from '../components/GroupedSelect';
import { COPY } from '../privacy/copy';
import { getDeviceProfile, getDetailedDeviceInfo } from '../lib/device';
import './Settings.css';
import { setTheme as applyTheme, getCurrentTheme, getAvailableThemes, getThemeLabel, type ThemeName } from '../utils/themeManager';
import { ConfirmModal } from '../modals/ConfirmModal';
import { SettingsModal } from '../modals/SettingsModal';

interface Settings {
  // General
  confirmOnQuit: boolean;
  autoScrollToGeneratedOutput: boolean;
  defaultTemplate: string;
  defaultStyleCard: string;
  defaultExportType: 'pdf';
  exportPath: string;

  // Editor
  appendByDefault: boolean;
  spellcheck: boolean;
  quickActions: {
    plain: boolean;
    concise: boolean;
    bulletize: boolean;
    paragraphize: boolean;
    reduceHedges: boolean;
    increaseFormality: boolean;
  };

  // Appearance
  theme: ThemeName;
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

  // Advanced
  showDevTools: boolean;

  // Updates
  autoCheckUpdates: boolean;

  // Custom Quick Actions
  customQuickActions?: Array<{
    id: string;
    label: string;
    scope: 'selection' | 'paragraph' | 'all';
    mode: 'preset' | 'prompt';
    preset?: 'formalize' | 'shorten' | 'simplify' | 'bulletize';
    prompt?: string;
  }>;

  // Usage
  timeSavedEstimates: {
    note: number;
    report: number;
    letter: number;
  };
}

const defaultSettings: Settings = {
  // General
  confirmOnQuit: true,
  autoScrollToGeneratedOutput: true,
  defaultTemplate: 'SOAP Note',
  defaultStyleCard: 'accuracy-first',
  defaultExportType: 'pdf',
  exportPath: '',

  // Editor
  appendByDefault: false,
  spellcheck: true,
  quickActions: {
    plain: true,
    concise: true,
    bulletize: true,
    paragraphize: true,
    reduceHedges: true,
    increaseFormality: true,
  },

  // Appearance
  theme: 'notebook-sage',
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

  // Advanced
  showDevTools: false,

  // Updates
  autoCheckUpdates: true,

  // Usage
  timeSavedEstimates: {
    note: 10,
    report: 30,
    letter: 15,
  },
};

export type TabType = 'general' | 'editor' | 'quickActions' | 'appearance' | 'shortcuts' | 'files' | 'performance' | 'privacy' | 'models' | 'usage' | 'updates' | 'advanced' | 'help';

interface SettingsProps {
  initialTab?: TabType;
}

const Settings: React.FC<SettingsProps> = observer(({ initialTab = 'general' }) => {
  const [activeTab, setActiveTab] = useState<TabType>(initialTab);
  const [editingShortcut, setEditingShortcut] = useState<string | null>(null);
  const [shortcutValue, setShortcutValue] = useState('');
  const [updateCheckStatus, setUpdateCheckStatus] = useState<'idle' | 'checking' | 'success' | 'error'>('idle');
  const [updateMessage, setUpdateMessage] = useState<string>('');
  const [updatePlatform, setUpdatePlatform] = useState<string>('Unknown');
  const [showResetConfirm, setShowResetConfirm] = useState(false);

  // Get settings from the centralized store with safety checks
  const settings = settingsStore.getLegacySettings() || {};
  const unifiedSettings = settingsStore.getUnifiedSettings() || {};
  const privacySettings = settingsStore.getLegacyPrivacySettings() || {};
  const usageMetricsValue = (privacySettings as any).usageMetrics || 'off';
  const usageThroughputValue = Boolean((privacySettings as any).usageThroughputByTemplate);

  const templateStore = useTemplateStore();
  const styleCardsStore = useStyleCardsStore();

  // Allow external navigation to a specific tab
  useEffect(() => {
    const handler = (e: any) => {
      if (e?.detail?.tab) {
        setActiveTab(e.detail.tab as TabType);
      }
    };
    window.addEventListener('open-settings', handler as any);
    return () => window.removeEventListener('open-settings', handler as any);
  }, []);

  useEffect(() => {
    void updateService.getPlatformInfo().then(setUpdatePlatform);
  }, []);

  const [showDeleteConfirm, setShowDeleteConfirm] = useState<{ modelName: string; modelSize: number; path: string } | null>(null);

  const confirmDeleteModel = async () => {
    if (showDeleteConfirm) {
      try {
        await invoke('delete_model', { path: showDeleteConfirm.path });
        await modelSettingsStore.scanModels();
      } catch (error) {
        logger.error('Settings', 'Failed to delete model', { error });
      } finally {
        setShowDeleteConfirm(null);
      }
    }
  };

  const saveSettings = async (newSettings: Partial<Settings>) => {
    try {
      await settingsStore.updateLegacySettings(newSettings as any);

      // Log setting changes
      Object.entries(newSettings).forEach(([key, value]) => {
        logger.info('Settings', `Setting changed: ${key}`, {
          key,
          oldValue: settings[key as keyof typeof settings],
          newValue: value
        });
      });
    } catch (error) {
      logger.error('Settings', 'Failed to save settings', { error });
    }
  };

  const savePrivacySettings = async (newSettings: Partial<typeof privacySettings>) => {
    try {
      await settingsStore.updateLegacyPrivacySettings(newSettings as any);
    } catch (error) {
      logger.error('Settings', 'Failed to save privacy settings', { error });
    }
  };

  const syncUsageMetrics = (value: 'off' | 'session' | 'persisted') => {
    const mapped = value === 'off' ? 'OFF' : value === 'session' ? 'SESSION' : 'PERSISTED';
    privacyStore.setLocalMetrics(mapped);
  };

  const syncThroughputToggle = (value: boolean) => {
    privacyStore.setIncludeThroughputByTemplate(value);
  };

  // Helper functions for dropdown items

  const getStyleCardItems = (): DropdownItem[] => {
    const items: DropdownItem[] = [];

    styleCardsStore.styleCards.forEach(card => {
      items.push({
        id: card.id,
        label: card.name,
        value: card.id,
        description: card.description
      });
    });

    return items;
  };

  const getExportTypeItems = (): DropdownItem[] => [
    { id: 'pdf', label: 'Encrypted PDF', value: 'pdf', description: 'Password-protected PDF export' }
  ];

  const getThemeItems = (): DropdownItem[] => {
    return getAvailableThemes().map(t => ({ id: t, label: getThemeLabel(t), value: t }));
  };


  const handleShortcutEdit = (shortcutKey: string) => {
    setEditingShortcut(shortcutKey);
    setShortcutValue(settings.shortcuts[shortcutKey as keyof typeof settings.shortcuts] || '');
  };

  const handleShortcutSave = (shortcutKey: string) => {
    if (shortcutValue.trim()) {
      saveSettings({
        shortcuts: {
          ...settings.shortcuts,
          [shortcutKey]: shortcutValue.trim()
        }
      });
    }
    setEditingShortcut(null);
    setShortcutValue('');
  };

  const handleShortcutCancel = () => {
    setEditingShortcut(null);
    setShortcutValue('');
  };

  const handlePurgeSessionData = () => {
    usageStore.setSessionFiles({ transcripts: 0, pdfs: 0 });
    // showToast('Session memory cleared', 'success'); // Toast not available in Settings?
  };

  const handleDeviceCheck = () => {
    const newDeviceProfile = getDeviceProfile();
    const detailedInfo = getDetailedDeviceInfo();

    const portal = document.createElement('div');
    portal.className = 'r-modal-overlay';
    portal.innerHTML = `
      <div class="r-modal" style="max-width: 600px;">
        <div class="modal-header">
          <h2>Device Check Results</h2>
          <button class="modal-close-btn" onclick="this.closest('.r-modal-overlay').remove()">x</button>
        </div>
        <div class="modal-body">
          <div style="padding: var(--space-md); background: var(--color-bg); border-radius: var(--radius-md); border: 1px solid var(--color-border); margin-bottom: var(--space-md);">
            <h3 style="margin: 0 0 var(--space-sm) 0; color: var(--color-text);">Device Profile</h3>
            <p style="margin: 0; font-family: var(--font-mono); font-size: 14px; color: var(--color-text-muted);">${newDeviceProfile}</p>
          </div>
          
          <div style="display: grid; gap: var(--space-sm);">
            <div style="display: flex; justify-content: space-between; padding: var(--space-sm); background: var(--color-bg); border-radius: var(--radius-sm);">
              <span style="font-weight: 500; color: var(--color-text);">Screen Resolution:</span>
              <span style="font-family: var(--font-mono); color: var(--color-text-muted);">${detailedInfo.screenResolution}</span>
            </div>
            <div style="display: flex; justify-content: space-between; padding: var(--space-sm); background: var(--color-bg); border-radius: var(--radius-sm);">
              <span style="font-weight: 500; color: var(--color-text);">CPU Cores:</span>
              <span style="font-family: var(--font-mono); color: var(--color-text-muted);">${detailedInfo.hardwareConcurrency}</span>
            </div>
            <div style="display: flex; justify-content: space-between; padding: var(--space-sm); background: var(--color-bg); border-radius: var(--radius-sm);">
              <span style="font-weight: 500; color: var(--color-text);">Memory:</span>
              <span style="font-family: var(--font-mono); color: var(--color-text-muted);">${detailedInfo.memory} GB</span>
            </div>
            <div style="display: flex; justify-content: space-between; padding: var(--space-sm); background: var(--color-bg); border-radius: var(--radius-sm);">
              <span style="font-weight: 500; color: var(--color-text);">Connection:</span>
              <span style="font-family: var(--font-mono); color: var(--color-text-muted);">${detailedInfo.connection}</span>
            </div>
            <div style="display: flex; justify-content: space-between; padding: var(--space-sm); background: var(--color-bg); border-radius: var(--radius-sm);">
              <span style="font-weight: 500; color: var(--color-text);">WebGL:</span>
              <span style="font-family: var(--font-mono); color: var(--color-text-muted);">${detailedInfo.webgl.supported ? 'Supported' : 'Not Supported'}</span>
            </div>
            <div style="display: flex; justify-content: space-between; padding: var(--space-sm); background: var(--color-bg); border-radius: var(--radius-sm);">
              <span style="font-weight: 500; color: var(--color-text);">Timezone:</span>
              <span style="font-family: var(--font-mono); color: var(--color-text-muted);">${detailedInfo.timezone}</span>
            </div>
          </div>
        </div>
      </div>
    `;
    document.body.appendChild(portal);
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (editingShortcut) {
      e.preventDefault();
      const keys = [];
      if (e.ctrlKey) keys.push('Ctrl');
      if (e.metaKey) keys.push('Cmd');
      if (e.altKey) keys.push('Alt');
      if (e.shiftKey) keys.push('Shift');

      if (e.key !== 'Control' && e.key !== 'Meta' && e.key !== 'Alt' && e.key !== 'Shift') {
        keys.push(e.key.toUpperCase());
      }

      if (keys.length > 0) {
        setShortcutValue(keys.join('+'));
      }
    }
  };

  const checkForUpdates = async () => {
    setUpdateCheckStatus('checking');
    setUpdateMessage('Checking for updates...');

    try {
      const updateInfo = await networkService.checkForUpdates();

      if (updateInfo) {
        setUpdateCheckStatus('success');
        setUpdateMessage(`Update available: ${updateInfo.version}`);
        // In a real implementation, you might show a dialog here
        // to allow the user to download/install the update
      } else {
        setUpdateCheckStatus('success');
        setUpdateMessage('No updates available. You\'re running the latest version.');
      }
    } catch (error) {
      setUpdateCheckStatus('error');
      setUpdateMessage(error instanceof Error ? error.message : 'Failed to check for updates');
      logger.error('Settings', 'Update check failed', { error });
    }

    // Reset status after 5 seconds
    setTimeout(() => {
      setUpdateCheckStatus('idle');
      setUpdateMessage('');
    }, 5000);
  };

  const openExternalGuarded = async (url: string, actionLabel: string) => {
    const result = await openExternalLink(url, actionLabel);
    if (!result.success) {
      alert(result.message || 'Internet access is blocked right now.');
    }
  };

  const openMicrosoftStoreUpdates = async () => {
    try {
      setUpdateCheckStatus('checking');
      setUpdateMessage('Opening Microsoft Store...');
      const result = await updateService.openStoreUpdates();
      if (result.success) {
        setUpdateCheckStatus('success');
        setUpdateMessage('Microsoft Store opened.');
      } else {
        setUpdateCheckStatus('error');
        setUpdateMessage(result.error || 'Failed to open Microsoft Store');
      }
    } catch (error) {
      setUpdateCheckStatus('error');
      setUpdateMessage(error instanceof Error ? error.message : 'Failed to open Microsoft Store');
    }
  };


  const resetAllSettings = () => {
    setShowResetConfirm(true);
  };

  const handleResetConfirm = async () => {
    try {
      await settingsStore.resetAllToDefaults();
      securityStore.resetToDefaults();
      privacyStore.resetToDefaults({ preserveAuditLogging: true });
      modelSettingsStore.resetToDefaults({ reloadModel: false });
      logger.info('Settings', 'All settings reset to defaults');
      setShowResetConfirm(false);
    } catch (error) {
      logger.error('Settings', 'Failed to reset settings', { error });
    }
  };

  const dismissFirstRun = async () => {
    try {
      await settingsStore.updateLegacySettings({ firstRunDismissed: true });
      logger.info('Settings', 'First-run panel dismissed');
    } catch (error) {
      logger.error('Settings', 'Failed to dismiss first-run panel', { error });
    }
  };

  const openDataFolder = async () => {
    try {
      // Use Tauri command to open the settings folder
      await invoke('open_settings_folder');
      logger.info('Settings', 'Settings folder opened');
    } catch (error) {
      logger.error('Settings', 'Failed to open settings folder', { error });
      // Fallback: show the path
      try {
        const paths = settingsStore.getSettingsFilePaths();
        alert(`Settings folder: ${paths.settings}\n\nTo open manually, navigate to this path in your file explorer.`);
      } catch (fallbackError) {
        logger.error('Settings', 'Failed to get settings path for fallback', { fallbackError });
        alert('Unable to open settings folder. Please check the application logs for the path.');
      }
    }
  };

  const renderTabContent = () => {
    switch (activeTab) {
      case 'general':
        return (
          <div className="tab-content">
            <div className="setting-group">
              <label className="setting-item">
                <input
                  type="checkbox"
                  checked={settings.confirmOnQuit}
                  onChange={(e) => saveSettings({ confirmOnQuit: e.target.checked })}
                />
                <span>Warn me before quitting if I have any draft open.</span>
              </label>
            </div>

            <div className="setting-group">
              <label className="setting-item">
                <input
                  type="checkbox"
                  checked={settings.autoScrollToGeneratedOutput}
                  onChange={(e) => saveSettings({ autoScrollToGeneratedOutput: e.target.checked })}
                />
                <span>Automatically scroll to the generated draft when I click Generate Draft.</span>
              </label>
            </div>

            <div className="setting-group">
              <label>
                Default note template:
                <GroupedSelect
                  value={settings.defaultTemplate}
                  onChange={(value) => saveSettings({ defaultTemplate: value })}
                  placeholder="Choose from available templates"
                  className="template-select"
                />
              </label>
            </div>

            <div className="setting-group">
              <label>
                Default writing style:
                <Select
                  items={getStyleCardItems()}
                  value={settings.defaultStyleCard}
                  onChange={(value) => saveSettings({ defaultStyleCard: value })}
                  placeholder="Select writing style"
                  width={200}
                  className="template-select"
                />
              </label>
            </div>

            <div className="setting-group">
              <label>
                Default export format (encrypted PDF only):
                <Select
                  items={getExportTypeItems()}
                  value={settings.defaultExportType}
                  onChange={(value) => saveSettings({ defaultExportType: value as any })}
                  placeholder="Select export format"
                  width={150}
                  className="template-select"
                  disabled
                />
              </label>
            </div>

            <div className="setting-group">
              <label>
                Default export folder:
                <input
                  type="text"
                  value={settings.exportPath}
                  onChange={(e) => saveSettings({ exportPath: e.target.value })}
                  placeholder="Choose export directory..."
                  className="path-input"
                />
              </label>
            </div>

            <div className="setting-group" style={{ marginTop: '2rem', borderTop: '1px solid var(--color-border)', paddingTop: '1.5rem' }}>
              <h3 style={{ fontSize: '1rem', marginBottom: '0.5rem' }}>Diagnostics</h3>
              <p className="text-muted" style={{ marginBottom: '1rem' }}>
                If you encounter issues, you can generate a technical report for support.
                This report contains error logs, safety signal events, and system configuration.
              </p>
              <button
                className="r-button"
                onClick={() => logger.generateTroubleshootingReport()}
                style={{ display: 'flex', alignItems: 'center', gap: '8px' }}
              >
                <Icon name="arrow-down" size={14} />
                Export Troubleshooting Report
              </button>
            </div>
          </div>
        );

      case 'editor':
        return (
          <div className="tab-content">
            <div className="setting-group">
              <label className="setting-item">
                <input
                  type="checkbox"
                  checked={settings.appendByDefault}
                  onChange={(e) => saveSettings({ appendByDefault: e.target.checked })}
                />
                <span>Append new output instead of replacing (default behavior).</span>
              </label>
            </div>

            <div className="setting-group">
              <p className="text-muted">
                Draft generation is single-pass. Refine tools remain available for manual follow-up edits.
              </p>
            </div>

            <div className="setting-group">
              <label className="setting-item">
                <input
                  type="checkbox"
                  checked={settings.spellcheck}
                  onChange={(e) => saveSettings({ spellcheck: e.target.checked })}
                />
                <span>Spell check while typing</span>
              </label>
            </div>
          </div>
        );

      case 'quickActions':
        return (
          <div className="tab-content">
            <div className="setting-group">
              <h3>Custom Quick Actions</h3>
              <p className="text-muted">Manage a list of one-click transforms.</p>
            </div>
            <div className="setting-group">
              {(settings.customQuickActions || []).map((qa, idx) => (
                <div key={qa.id} className="qa-row">
                  <input
                    type="text"
                    className="qa-input"
                    value={qa.label}
                    placeholder="Action label"
                    onChange={(e) => {
                      const next = [...(settings.customQuickActions || [])];
                      next[idx] = { ...qa, label: e.target.value };
                      saveSettings({ customQuickActions: next as any });
                    }}
                  />
                  <select
                    className="qa-select"
                    value={qa.scope}
                    onChange={(e) => {
                      const next = [...(settings.customQuickActions || [])];
                      next[idx] = { ...qa, scope: e.target.value as any };
                      saveSettings({ customQuickActions: next as any });
                    }}
                  >
                    <option value="selection">Selected text</option>
                    <option value="paragraph">Current section</option>
                    <option value="all">Whole note</option>
                  </select>
                  <select
                    className="qa-select"
                    value={qa.mode}
                    onChange={(e) => {
                      const next = [...(settings.customQuickActions || [])];
                      const mode = e.target.value as 'preset' | 'prompt';
                      next[idx] = { ...qa, mode };
                      saveSettings({ customQuickActions: next as any });
                    }}
                  >
                    <option value="preset">Preset</option>
                    <option value="prompt">Custom prompt</option>
                  </select>
                  {qa.mode === 'preset' ? (
                    <select
                      className="qa-select"
                      value={qa.preset || 'formalize'}
                      onChange={(e) => {
                        const next = [...(settings.customQuickActions || [])];
                        next[idx] = { ...qa, preset: e.target.value as any };
                        saveSettings({ customQuickActions: next as any });
                      }}
                    >
                      <option value="formalize">Make more formal</option>
                      <option value="shorten">Shorten</option>
                      <option value="simplify">Simplify</option>
                      <option value="bulletize">Bullet points</option>
                    </select>
                  ) : (
                    <textarea
                      className="qa-textarea"
                      placeholder="Describe the transformation (e.g., 'Rewrite in plain language')"
                      value={qa.prompt || ''}
                      onChange={(e) => {
                        const next = [...(settings.customQuickActions || [])];
                        next[idx] = { ...qa, prompt: e.target.value };
                        saveSettings({ customQuickActions: next as any });
                      }}
                    />
                  )}
                  <button
                    className="r-button danger"
                    onClick={() => {
                      const next = (settings.customQuickActions || []).filter((_, i) => i !== idx);
                      saveSettings({ customQuickActions: next as any });
                    }}
                    title="Delete action"
                  >
                    Delete
                  </button>
                </div>
              ))}
              <div className="qa-actions">
                <button
                  className="r-button primary"
                  onClick={() => {
                    const next = [...(settings.customQuickActions || [])];
                    next.push({
                      id: `qa_${Date.now()}`,
                      label: 'New Quick Action',
                      scope: 'selection',
                      mode: 'preset',
                      preset: 'formalize'
                    } as any);
                    saveSettings({ customQuickActions: next as any });
                  }}
                >
                  Add action
                </button>
              </div>
            </div>
          </div>
        );

      case 'appearance':
        return (
          <div className="tab-content">
            <div className="setting-group">
              <label>
                App theme:
                <Select
                  items={getThemeItems()}
                  value={getCurrentTheme()}
                  onChange={async (value) => {
                    const theme = value as ThemeName;
                    await applyTheme(theme);
                    saveSettings({ theme });
                  }}
                  placeholder="Select theme"
                  width={220}
                  className="template-select"
                />
              </label>
            </div>

            <div className="setting-group">
              <label className="setting-item">
                <input
                  type="checkbox"
                  checked={settings.tooltips}
                  onChange={(e) => saveSettings({ tooltips: e.target.checked })}
                />
                <span>Show helpful tooltips</span>
              </label>
            </div>
          </div>
        );

      case 'shortcuts':
        return (
          <div className="tab-content">
            <div className="shortcuts-list">
              {Object.entries(settings.shortcuts)
                .filter(([key]) => !['plain', 'concise', 'bulletize', 'paragraphize'].includes(key))
                .map(([key, value]) => (
                  <div key={key} className="shortcut-item">
                    <label>{key.charAt(0).toUpperCase() + key.slice(1)}:</label>
                    {editingShortcut === key ? (
                      <div className="shortcut-edit">
                        <input
                          type="text"
                          value={shortcutValue}
                          onChange={(e) => setShortcutValue(e.target.value)}
                          onKeyDown={handleKeyDown}
                          className="shortcut-input"
                          placeholder="Press keys..."
                          autoFocus
                        />
                        <button
                          className="r-button save-btn"
                          onClick={() => handleShortcutSave(key)}
                        >
                          Save
                        </button>
                        <button
                          className="r-button cancel-btn"
                          onClick={handleShortcutCancel}
                        >
                          Cancel
                        </button>
                      </div>
                    ) : (
                      <div className="shortcut-display">
                        <span className="shortcut-value">{value}</span>
                        <button
                          className="r-button edit-btn"
                          onClick={() => handleShortcutEdit(key)}
                        >
                          Edit
                        </button>
                      </div>
                    )}
                  </div>
                ))}
            </div>
          </div>
        );

      case 'usage':
        return (
          <div className="tab-content">
            <div className="setting-group billing-section r-panel">
              <div className="billing-header">
                <Icon name="zap" size={24} className="billing-icon" />
                <div>
                  <h3>Service & Usage</h3>
                  <p className="text-muted">
                    LocalScribe is free on this device. All features are available.
                  </p>
                </div>
              </div>
              <div className="billing-stats">
                <div className="billing-stat">
                  <span className="label">Access:</span>
                  <span className="value">
                    All features enabled
                  </span>
                </div>
              </div>
            </div>


          </div>
        );

      case 'privacy':
        return (
          <div className="tab-content">
            <div className="setting-group">
              <h3>Usage insights (PHI-free)</h3>
              <p className="text-muted">
                These are small, privacy-safe stats that help you see activity trends and performance on your device.
                We never store note text, filenames, or anything that can identify a patient.
              </p>
            </div>

            <div className="setting-group">
              <h4>Collect usage metrics</h4>
              <div className="radio-group">
                <label className="radio-option">
                  <input
                    type="radio"
                    name="usageMetrics"
                    value="off"
                    checked={usageMetricsValue === 'off'}
                    onChange={(e) => {
                      const value = e.target.value as 'off';
                      savePrivacySettings({ usageMetrics: value });
                      syncUsageMetrics(value);
                    }}
                  />
                  <div className="radio-label">
                    <strong>Off (default)</strong>
                    <span className="radio-description">No usage stats are collected.</span>
                  </div>
                </label>

                <label className="radio-option">
                  <input
                    type="radio"
                    name="usageMetrics"
                    value="session"
                    checked={usageMetricsValue === 'session'}
                    onChange={(e) => {
                      const value = e.target.value as 'session';
                      savePrivacySettings({ usageMetrics: value });
                      syncUsageMetrics(value);
                    }}
                  />
                  <div className="radio-label">
                    <strong>Session-only</strong>
                    <span className="radio-description">Stored in memory and cleared when you quit.</span>
                  </div>
                </label>

                <label className="radio-option">
                  <input
                    type="radio"
                    name="usageMetrics"
                    value="persisted"
                    checked={usageMetricsValue === 'persisted'}
                    onChange={(e) => {
                      const value = e.target.value as 'persisted';
                      savePrivacySettings({ usageMetrics: value });
                      syncUsageMetrics(value);
                    }}
                  />
                  <div className="radio-label">
                    <strong>Keep on this device</strong>
                    <span className="radio-description">Saved locally until you delete it.</span>
                  </div>
                </label>
              </div>
            </div>

            <div className="setting-group">
              <label className="setting-item">
                <input
                  type="checkbox"
                  checked={usageThroughputValue}
                  onChange={(e) => {
                    savePrivacySettings({ usageThroughputByTemplate: e.target.checked });
                    syncThroughputToggle(e.target.checked);
                  }}
                />
                <span>Show speed by template (tokens per second)</span>
              </label>
              <p className="text-muted">Uses only counts and timing — never note content.</p>
            </div>

            <div className="setting-group">
              <h4>What we track (PHI-free)</h4>
              <div className="text-muted">
                Draft counts, time to first token, total generation time, output token counts, template type,
                engine selection, and retry/upgrade counts. No note text, filenames, audio, or clipboard data.
              </div>
            </div>

            <div className="setting-group">
              <h4>Reset usage data</h4>
              <p className="text-muted">Useful while developing. This clears local usage stats on this device.</p>
              <button
                className="r-button danger"
                onClick={() => {
                  if (confirm('Reset all usage stats on this device? This cannot be undone.')) {
                    usageStore.reset();
                    if ((import.meta as any).env ? (import.meta as any).env.DEV_SEED === 'true' : false) {
                      usageStore.seedDemoData();
                    }
                  }
                }}
              >
                Reset usage stats
              </button>
            </div>
          </div>
        );

      case 'updates':
        return (
          <div className="tab-content">
            <div className="setting-group">
              {updatePlatform === 'Windows' ? (
                <div style={{ display: 'flex', flexDirection: 'column', gap: '12px', alignItems: 'flex-start' }}>
                  <div className="setting-item">
                    Windows updates are delivered through the Microsoft Store.
                  </div>
                  <button
                    className="r-button"
                    onClick={openMicrosoftStoreUpdates}
                  >
                    Open LocalScribe in Microsoft Store
                  </button>
                </div>
              ) : (
                <button
                  className={`r-button ${updateCheckStatus === 'checking' ? 'loading' : ''}`}
                  onClick={checkForUpdates}
                  disabled={updateCheckStatus === 'checking'}
                >
                  {updateCheckStatus === 'checking' ? 'Checking...' : 'Check for updates now (manual)'}
                </button>
              )}
              {updateMessage && (
                <div className={`update-status ${updateCheckStatus}`}>
                  {updateMessage}
                </div>
              )}
            </div>
          </div>
        );

      case 'advanced':
        return (
          <div className="tab-content">
            <div className="setting-group">
              <label className="setting-item">
                <input
                  type="checkbox"
                  checked={settings.showDevTools}
                  onChange={(e) => saveSettings({ showDevTools: e.target.checked })}
                />
                <span>Show developer tools</span>
              </label>
            </div>

            <div className="setting-group">
              <button
                className="r-button danger"
                onClick={resetAllSettings}
              >
                Reset all settings to defaults
              </button>
            </div>
          </div>
        );

      case 'models':
        return <SettingsModal isOpen onClose={() => setActiveTab('general')} initialTab="models" />;

      case 'help':
        return (
          <div className="tab-content">
            <div className="setting-group">
              <h3>Support & Help</h3>
              <p className="text-muted">Get help with LocalScribe</p>

              <div className="help-links">
                <button
                  className="r-button help-link"
                  onClick={() => {
                    // Open breach incident modal
                    const modal = document.createElement('div');
                    modal.className = 'modal-overlay';
                    modal.innerHTML = `
                      <div class="modal-content r-modal breach-modal">
                        <div class="modal-header">
                          <h2>Report a security incident</h2>
                          <button class="modal-close" onclick="this.closest('.modal-overlay').remove()">×</button>
                        </div>
                        <div class="modal-body">
                          <p class="breach-text">${COPY.breachIncidentTip.replace(/"/g, '&quot;')}</p>
                          <div class="modal-actions">
                            <button class="r-button copy-button" onclick="navigator.clipboard.writeText('${COPY.breachIncidentTip.replace(/'/g, "\\'")}')">Copy</button>
                          </div>
                        </div>
                      </div>
                    `;
                    document.body.appendChild(modal);

                    // Add close functionality
                    modal.addEventListener('click', (e) => {
                      if (e.target === modal) {
                        modal.remove();
                      }
                    });
                  }}
                >
                  Report a security incident
                </button>

                <button
                  className="r-button help-link"
                  onClick={() => {
                    // Open general help/support
                    void openExternalGuarded('https://www.localscribe.co/support-hub/', 'open support');
                  }}
                >
                  Get support
                </button>
              </div>
            </div>
          </div>
        );

      default:
        return null;
    }
  };

  const tabs: { key: TabType; label: string; icon: string }[] = [
    { key: 'general', label: 'General', icon: 'settings' },
    { key: 'editor', label: 'Editor', icon: 'edit-3' },
    { key: 'quickActions', label: 'Quick Actions', icon: 'zap' },
    { key: 'usage', label: 'Usage', icon: 'bar-chart-3' },
    { key: 'appearance', label: 'Appearance', icon: 'palette' },
    { key: 'privacy', label: 'Privacy', icon: 'shield' },
    { key: 'models', label: 'Models', icon: 'cpu' },
    { key: 'updates', label: 'Updates', icon: 'refresh-cw' },
    { key: 'advanced', label: 'Advanced', icon: 'code' },
    { key: 'help', label: 'Help', icon: 'help-circle' },
  ];

  return (
    <div className="settings" onKeyDown={handleKeyDown}>
      {/* First-run Panel */}
      {!unifiedSettings.firstRunDismissed && (
        <div className="first-run-panel r-panel panel-3d">
          <div className="first-run-header">
            <h3>Welcome to LocalScribe</h3>
            <button
              className="dismiss-first-run"
              onClick={dismissFirstRun}
              title="Don't show this again"
            >
              ×
            </button>
          </div>
          <div className="first-run-content">
            <p className="first-run-text">{COPY.minimumNecessary}</p>
            <div className="first-run-actions">
              <button
                className="r-button first-run-got-it"
                onClick={dismissFirstRun}
              >
                Got it
              </button>
            </div>
          </div>
        </div>
      )}

      <div className="settings-content">
        <div className="settings-tabs">
          {tabs.map(tab => (
            <button
              key={tab.key}
              className={`tab-button ${activeTab === tab.key ? 'active' : ''}`}
              onClick={() => setActiveTab(tab.key)}
            >
              {React.createElement(getIconComponent(tab.icon as any), { size: 16 })}
              <span>{tab.label}</span>
            </button>
          ))}
        </div>

        <div className="tab-panel">
          {renderTabContent()}
        </div>
      </div>

      <ConfirmModal
        isOpen={showResetConfirm}
        onClose={() => setShowResetConfirm(false)}
        onConfirm={handleResetConfirm}
        title="Reset All Settings"
        message="Are you sure you want to reset all settings to defaults? This cannot be undone."
        confirmText="Reset All"
        cancelText="Cancel"
        variant="danger"
        icon="alert-triangle"
      />
      {showDeleteConfirm && (
        <ConfirmModal
          isOpen={true}
          onClose={() => setShowDeleteConfirm(null)}
          onConfirm={confirmDeleteModel}
          title="Delete Model"
          message={`Are you sure you want to delete "${showDeleteConfirm.modelName}" (${(Number(showDeleteConfirm.modelSize) || 0).toFixed(2)} MB)? This action cannot be undone and it may take a while to re-download if needed.`}
          confirmText="Delete Model"
          cancelText="Cancel"
          variant="danger"
          icon="trash-2"
        />
      )}
    </div>
  );
});

export default Settings;
