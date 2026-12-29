import { invoke } from '@tauri-apps/api/core';
import { readText, writeText, writeHTML, writeRTF } from 'tauri-plugin-clipboard-x-api';
import { logger } from '../lib/logger';
import { hipaaComplianceHooks } from './hipaaComplianceHooks';

export interface ClipboardGuardSettings {
  enabled: boolean;
  threshold: number; // legacy large-copy threshold
  autoClearSeconds: number;
  blurClearSeconds: number;
  auditLoggingEnabled: boolean;
}

export interface ClipboardAuditContext {
  source: 'clinical-input' | 'clinical-output' | 'copy-button' | 'other';
  templateKey?: string;
  masked?: boolean;
}

export interface ClipboardGuardToast {
  id: string;
  message: string;
  showClearButton: boolean;
  showContinueButton: boolean;
}

interface ClipboardRiskFlags {
  supported: boolean;
  history_enabled: boolean;
  cloud_sync_enabled: boolean;
}

const DEFAULT_AUTO_CLEAR_SECONDS = 120;
const DEFAULT_BLUR_CLEAR_SECONDS = 20;
const MIN_AUTO_CLEAR_SECONDS = 10;
const MIN_BLUR_CLEAR_SECONDS = 10;

function hashText(text: string): string {
  let hash = 2166136261;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(16);
}

function maskText(text: string): string {
  return (text || '').replace(/[A-Za-z0-9]/g, 'x');
}

function escapeRtf(text: string): string {
  return (text || '')
    .replace(/\\/g, '\\\\')
    .replace(/{/g, '\\{')
    .replace(/}/g, '\\}')
    .replace(/\r?\n/g, '\\line ');
}

function htmlToRtfBasic(html: string): string {
  if (!html) return '';
  if (typeof window === 'undefined' || !window.DOMParser) {
    return `{\\rtf1 ${escapeRtf(html)}}`;
  }

  const parser = new DOMParser();
  const doc = parser.parseFromString(html, 'text/html');

  const flattenCellContent = (rtf: string): string => {
    return rtf.replace(/\\par\s+/g, ' ').replace(/\s+/g, ' ').trim();
  };

  const renderTable = (tableEl: HTMLElement): string => {
    const rows = Array.from(tableEl.querySelectorAll('tr'));
    if (rows.length === 0) return '';

    const colCount = rows.reduce((max, row) => {
      const cells = row.querySelectorAll('th, td');
      return Math.max(max, cells.length);
    }, 0);
    const cellWidth = 2000;
    const cellX = Array.from({ length: colCount }, (_, i) => `\\cellx${(i + 1) * cellWidth}`).join('');

    const rowRtf = rows.map((row) => {
      const cells = Array.from(row.querySelectorAll('th, td'));
      const cellRtf = cells.map((cell) => {
        const isHeader = cell.tagName.toLowerCase() === 'th';
        const content = flattenCellContent(traverse(cell));
        const wrapped = isHeader ? `\\b ${content}\\b0` : content;
        return `\\intbl ${wrapped}\\cell `;
      }).join('');
      return `\\trowd${cellX} ${cellRtf}\\row `;
    }).join('');

    return `\\par ${rowRtf}\\par `;
  };

  const traverse = (node: Node, listState?: { ordered: boolean; index: number }): string => {
    if (node.nodeType === Node.TEXT_NODE) {
      return escapeRtf(node.textContent || '');
    }

    if (node.nodeType !== Node.ELEMENT_NODE) return '';
    const el = node as HTMLElement;
    const tag = el.tagName.toLowerCase();

    const children = Array.from(el.childNodes).map((child) => traverse(child, listState)).join('');

    switch (tag) {
      case 'br':
        return '\\line ';
      case 'p':
      case 'div':
        return `${children}\\par `;
      case 'strong':
      case 'b':
        return `\\b ${children}\\b0 `;
      case 'em':
      case 'i':
        return `\\i ${children}\\i0 `;
      case 'u':
        return `\\ul ${children}\\ul0 `;
      case 'table':
        return renderTable(el);
      case 'h1':
      case 'h2':
      case 'h3':
      case 'h4':
      case 'h5':
      case 'h6': {
        const sizes: Record<string, number> = { h1: 32, h2: 28, h3: 24, h4: 22, h5: 20, h6: 18 };
        const size = sizes[tag] || 20;
        return `\\b\\fs${size * 2} ${children}\\b0\\fs20\\line `;
      }
      case 'li': {
        if (listState?.ordered) {
          const idx = listState.index++;
          return `\\par ${idx}.\\tab ${children}`;
        }
        return `\\par\\bullet\\tab ${children}`;
      }
      case 'ol': {
        const state = { ordered: true, index: 1 };
        return Array.from(el.children).map((child) => traverse(child, state)).join('') + '\\par ';
      }
      case 'ul': {
        const state = { ordered: false, index: 1 };
        return Array.from(el.children).map((child) => traverse(child, state)).join('') + '\\par ';
      }
      case 'span':
      default:
        return children;
    }
  };

  const body = traverse(doc.body);
  return `{\\rtf1 ${body.trim()}}`;
}

function toCfHtml(html: string): string {
  const doc =
    html.includes('<html') || html.includes('<body')
      ? html
      : `<!DOCTYPE html><html><body>${html}</body></html>`;
  const fragmentStart = '<!--StartFragment-->';
  const fragmentEnd = '<!--EndFragment-->';
  const withFragment = doc.includes(fragmentStart)
    ? doc
    : doc.replace('<body>', `<body>${fragmentStart}`) + fragmentEnd;

  const startHtml = 0;
  const endHtml = withFragment.length;
  const startFragment = withFragment.indexOf(fragmentStart) + fragmentStart.length;
  const endFragment = withFragment.indexOf(fragmentEnd);

  const header =
    'Version:0.9\r\n' +
    `StartHTML:${String(startHtml).padStart(10, '0')}\r\n` +
    `EndHTML:${String(endHtml).padStart(10, '0')}\r\n` +
    `StartFragment:${String(startFragment).padStart(10, '0')}\r\n` +
    `EndFragment:${String(endFragment).padStart(10, '0')}\r\n`;

  return header + withFragment;
}

async function writeWithTauriClipboard(text: string, html?: string): Promise<boolean> {
  try {
    if (html) {
      const rtf = htmlToRtfBasic(html);
      const cfHtml = toCfHtml(html);
      const hasTable = /<table[\s>]/i.test(html);
      const hasList = /<(ol|ul)[\s>]/i.test(html);
      console.log('[Clipboard] writeWithTauriClipboard: html+rtf', {
        textLen: text.length,
        htmlLen: html.length,
        cfHtmlLen: cfHtml.length,
        rtfLen: rtf.length,
        hasTable,
        hasList
      });
      try {
        await writeHTML(text, cfHtml);
        console.log('[Clipboard] writeHTML ok');
      } catch (error) {
        console.error('[Clipboard] writeHTML failed', error);
        return false;
      }
      if (rtf && !hasTable && !hasList) {
        try {
          await writeRTF(text, rtf);
          console.log('[Clipboard] writeRTF ok');
        } catch (error) {
          console.error('[Clipboard] writeRTF failed', error);
          return false;
        }
      }
      return true;
    }
    console.log('[Clipboard] writeWithTauriClipboard: text-only', { textLen: text.length });
    try {
      await writeText(text);
      console.log('[Clipboard] writeText ok');
    } catch (error) {
      console.error('[Clipboard] writeText failed', error);
      return false;
    }
    return true;
  } catch {
    console.error('[Clipboard] writeWithTauriClipboard failed');
    return false;
  }
}

export class ClipboardGuardService {
  private settings: ClipboardGuardSettings;
  private onToastShow?: (toast: ClipboardGuardToast) => void;
  private onClearClipboard?: () => void;

  private autoClearTimer: number | null = null;
  private blurClearTimer: number | null = null;
  private monitorTimer: number | null = null;
  private sensitiveActive = false;
  private lastClipboardHash: string | null = null;
  private riskFlags: ClipboardRiskFlags | null = null;
  private warnedAboutHistory = false;
  private initialized = false;

  constructor() {
    this.settings = {
      enabled: true,
      threshold: 500,
      autoClearSeconds: DEFAULT_AUTO_CLEAR_SECONDS,
      blurClearSeconds: DEFAULT_BLUR_CLEAR_SECONDS,
      auditLoggingEnabled: false
    };
    this.loadSettings();
  }

  private loadSettings() {
    try {
      const saved = localStorage.getItem('privacySettings');
      if (!saved) return;
      const parsed = JSON.parse(saved);
      const parsedAutoClear = Number(parsed.clipboardAutoClearSeconds);
      const parsedBlurClear = Number(parsed.clipboardBlurClearSeconds);
      const autoClearSeconds = Number.isFinite(parsedAutoClear) ? parsedAutoClear : DEFAULT_AUTO_CLEAR_SECONDS;
      const blurClearSeconds = Number.isFinite(parsedBlurClear) ? parsedBlurClear : DEFAULT_BLUR_CLEAR_SECONDS;
      this.settings = {
        enabled: parsed.warnLargeCopy ?? true,
        threshold: parsed.largeCopyThreshold ?? 500,
        autoClearSeconds: Math.max(MIN_AUTO_CLEAR_SECONDS, autoClearSeconds),
        blurClearSeconds: Math.max(MIN_BLUR_CLEAR_SECONDS, blurClearSeconds),
        auditLoggingEnabled: parsed.clipboardAuditLoggingEnabled ?? false
      };
    } catch {
      console.warn('Failed to load clipboard guard settings');
    }
  }

  public updateSettings(settings: Partial<ClipboardGuardSettings>) {
    this.settings = { ...this.settings, ...settings };
  }

  private audit(event: string, data: Record<string, unknown>) {
    if (!this.settings.auditLoggingEnabled) return;
    logger.info('ClipboardAudit', event, data);
  }

  private ensureInitialized() {
    if (this.initialized) return;
    this.initialized = true;

    window.addEventListener('blur', () => {
      if (!this.sensitiveActive) return;
      this.scheduleBlurClear();
    });
    window.addEventListener('beforeunload', () => {
      if (!this.sensitiveActive) return;
      void this.clearClipboard('app-close');
    });
    window.addEventListener('pagehide', () => {
      if (!this.sensitiveActive) return;
      void this.clearClipboard('app-close');
    });

    this.monitorTimer = window.setInterval(() => {
      void this.detectClipboardOverwrite();
    }, 2000);
  }

  public setToastHandlers(
    onToastShow: (toast: ClipboardGuardToast) => void,
    onClearClipboard: () => void
  ) {
    this.onToastShow = onToastShow;
    this.onClearClipboard = onClearClipboard;
    this.ensureInitialized();
  }

  private showToast(message: string) {
    if (!this.onToastShow) return;
    this.onToastShow({
      id: `clipboard-${Date.now()}`,
      message,
      showClearButton: true,
      showContinueButton: true
    });
  }

  private async loadRiskFlags(): Promise<ClipboardRiskFlags> {
    if (this.riskFlags) return this.riskFlags;
    try {
      const flags = await invoke<ClipboardRiskFlags>('get_clipboard_risk_flags');
      this.riskFlags = flags;
    } catch {
      this.riskFlags = { supported: false, history_enabled: false, cloud_sync_enabled: false };
    }
    return this.riskFlags;
  }

  private async warnIfClipboardHistoryEnabled() {
    if (this.warnedAboutHistory) return;
    const flags = await this.loadRiskFlags();
    if (!flags.supported) return;
    if (!flags.history_enabled && !flags.cloud_sync_enabled) return;

    const parts: string[] = [];
    if (flags.history_enabled) parts.push('Clipboard history is enabled');
    if (flags.cloud_sync_enabled) parts.push('Cloud clipboard sync is enabled');
    const msg = `${parts.join(' and ')}. Consider disabling for PHI workflows.`;
    this.showToast(msg);
    this.warnedAboutHistory = true;
  }

  private scheduleAutoClear() {
    if (this.autoClearTimer !== null) {
      clearTimeout(this.autoClearTimer);
    }
    const ms = Math.max(MIN_AUTO_CLEAR_SECONDS, this.settings.autoClearSeconds) * 1000;
    this.autoClearTimer = window.setTimeout(() => {
      void this.clearClipboard('auto-clear');
    }, ms);
  }

  private scheduleBlurClear() {
    if (this.blurClearTimer !== null) {
      clearTimeout(this.blurClearTimer);
    }
    const ms = Math.max(MIN_BLUR_CLEAR_SECONDS, this.settings.blurClearSeconds) * 1000;
    this.blurClearTimer = window.setTimeout(() => {
      void this.clearClipboard('blur-clear');
    }, ms);
  }

  private cancelTimers() {
    if (this.autoClearTimer !== null) {
      clearTimeout(this.autoClearTimer);
      this.autoClearTimer = null;
    }
    if (this.blurClearTimer !== null) {
      clearTimeout(this.blurClearTimer);
      this.blurClearTimer = null;
    }
  }

  private async detectClipboardOverwrite() {
    if (!this.sensitiveActive || !this.lastClipboardHash) return;
    try {
      const current = await readText();
      const currentHash = hashText(current || '');
      if (currentHash !== this.lastClipboardHash) {
        this.cancelTimers();
        this.sensitiveActive = false;
        this.lastClipboardHash = null;
        this.audit('Clipboard overwritten', { when: new Date().toISOString() });
      }
    } catch {
      // Silent failure - clipboard reads can fail depending on OS permissions.
    }
  }

  private async registerCopy(text: string, context: ClipboardAuditContext, sensitive: boolean) {
    if (!this.settings.enabled) return;
    this.sensitiveActive = true;
    this.lastClipboardHash = hashText(text || '');
    this.scheduleAutoClear();
    if (sensitive) {
      await this.warnIfClipboardHistoryEnabled();
    }
    hipaaComplianceHooks.clipboardCopy();
    this.audit('Copy', {
      when: new Date().toISOString(),
      source: context.source,
      templateKey: context.templateKey || 'unknown',
      masked: context.masked === true
    });
  }

  public async handleCopyEvent(
    event: ClipboardEvent,
    selectedText: string,
    context: ClipboardAuditContext,
    html?: string
  ): Promise<boolean> {
    if (!selectedText) return false;
    console.log('[Clipboard] handleCopyEvent', {
      source: context.source,
      templateKey: context.templateKey || 'unknown',
      textLen: selectedText.length,
      htmlLen: html?.length || 0,
      hasHtml: Boolean(html)
    });
    event.preventDefault();
    event.clipboardData?.setData('text/plain', selectedText);
    if (html) {
      event.clipboardData?.setData('text/html', html);
    }
    const wroteTauri = await writeWithTauriClipboard(selectedText, html);
    console.log('[Clipboard] handleCopyEvent wroteTauri', wroteTauri);
    if (!wroteTauri) return false;
    await this.registerCopy(selectedText, context, true);
    return true;
  }

  public async handlePasteEvent(context: ClipboardAuditContext) {
    if (!this.settings.enabled) return;
    hipaaComplianceHooks.draftSessionStartPaste();
    await this.warnIfClipboardHistoryEnabled();
    this.audit('Paste', {
      when: new Date().toISOString(),
      source: context.source,
      templateKey: context.templateKey || 'unknown'
    });
  }

  public async copyMasked(text: string, context: ClipboardAuditContext): Promise<boolean> {
    const masked = maskText(text);
    try {
      const ok = await writeWithTauriClipboard(masked);
      if (!ok) return false;
      await this.registerCopy(masked, { ...context, masked: true }, false);
      return true;
    } catch {
      return false;
    }
  }

  public async copyFullWithConfirm(text: string, context: ClipboardAuditContext): Promise<boolean> {
    const proceed = window.confirm('Copy full PHI to clipboard?');
    if (!proceed) return false;
    return this.copyFull(text, context);
  }

  public async copyFull(text: string, context: ClipboardAuditContext): Promise<boolean> {
    try {
      console.log('[Clipboard] copyFull', {
        source: context.source,
        templateKey: context.templateKey || 'unknown',
        textLen: text.length
      });
      const ok = await writeWithTauriClipboard(text);
      console.log('[Clipboard] copyFull wroteTauri', ok);
      if (!ok) return false;
      await this.registerCopy(text, { ...context, masked: false }, true);
      return true;
    } catch {
      return false;
    }
  }

  public async copyFullWithHtml(text: string, html: string, context: ClipboardAuditContext): Promise<boolean> {
    try {
      console.log('[Clipboard] copyFullWithHtml', {
        source: context.source,
        templateKey: context.templateKey || 'unknown',
        textLen: text.length,
        htmlLen: html?.length || 0,
        hasHtml: Boolean(html)
      });
      const wroteTauri = await writeWithTauriClipboard(text, html);
      console.log('[Clipboard] copyFullWithHtml wroteTauri', wroteTauri);
      if (!wroteTauri) return false;
      await this.registerCopy(text, { ...context, masked: false }, true);
      return true;
    } catch {
      try {
        return false;
      } catch {
        return false;
      }
    }
  }

  public async clearClipboard(reason: string = 'user-clear') {
    this.cancelTimers();
    this.sensitiveActive = false;
    this.lastClipboardHash = null;
    try {
      await writeText('');
    } catch {
      // ignore
    }
    if (this.onClearClipboard) {
      this.onClearClipboard();
    }
    this.audit('Clear clipboard', { when: new Date().toISOString(), reason });
  }

  public continueWithCopy() {
    this.cancelTimers();
    this.audit('Keep clipboard', { when: new Date().toISOString() });
  }

  public getSettings(): ClipboardGuardSettings {
    return { ...this.settings };
  }
}

export const clipboardGuardService = new ClipboardGuardService();
