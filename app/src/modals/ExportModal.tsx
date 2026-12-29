import React, { useEffect, useMemo, useRef, useState } from 'react';
import { observer } from 'mobx-react-lite';
import { ValidationStatus } from '../types';
import { ExportService, DocumentExportOptions, buildPreviewPdfBytes, sanitizeExportRichHtml } from '../services/exportService';
import { settingsStore } from '../stores/settingsStore';
import { usageStore } from '../stores/usageStore';
import { useBodyScrollLock } from '../utils/bodyScroll';
import { useOverlayClickGuard, animatedCloseFromElement } from '../utils/overlayGuards';
import { openDialogWithPrivacyGuard } from '../lib/dialogWithPrivacyGuard';
import { invoke } from '@tauri-apps/api/core';
import './ExportModal.css';
import { getDocument, GlobalWorkerOptions } from 'pdfjs-dist';
import { logger } from '../lib/logger';
import { hipaaComplianceHooks } from '../services/hipaaComplianceHooks';

import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
GlobalWorkerOptions.workerSrc = workerUrl;

interface ExportModalProps {
  isOpen: boolean;
  onClose: () => void;
  validationStatus?: ValidationStatus;
  validationSummary?: string;
  draftContent: string;
  templateKey?: string;
}

const LEGACY_DEFAULT_HEADER_HTML =
  '<div style="display: flex; justify-content: space-between; align-items: center; width: 100%; border-bottom: 2px solid #333; padding-bottom: 10px; margin-bottom: 20px;">' +
  '<div><div style="font-weight: bold; font-size: 16pt;">Clinical Document</div></div>' +
  '<div style="font-size: 14pt; color: #666;">LocalScribe</div>' +
  '</div>';

function getCurrentHeaderDate(): string {
  return new Date().toLocaleDateString('en-US', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  });
}

function buildHeaderRowHtml(dateText = getCurrentHeaderDate()): string {
  return '<table data-ls-header-row="true" style="width: 100%; border-collapse: collapse; table-layout: fixed;">' +
    '<tbody><tr>' +
    '<td data-ls-header-cell="left" style="text-align: left; vertical-align: top; padding-right: 8pt; border-right: 1px solid #d0d7de;">Practice Name</td>' +
    '<td data-ls-header-cell="center" style="text-align: center; vertical-align: top; padding: 0 8pt; border-right: 1px solid #d0d7de;"></td>' +
    `<td data-ls-header-cell="right" style="text-align: right; vertical-align: top; padding-left: 8pt;">Date: <span data-ls-header-date="true">${dateText}</span></td>` +
    '</tr></tbody></table>';
}

function buildFooterRowHtml(): string {
  return '<table data-ls-footer-row="true" style="width: 100%; border-collapse: collapse; table-layout: fixed;">' +
    '<tbody><tr>' +
    '<td data-ls-footer-cell="left" style="text-align: left; vertical-align: top; padding-right: 8pt; border-right: 1px solid #d0d7de;"></td>' +
    '<td data-ls-footer-cell="center" style="text-align: center; vertical-align: top; padding: 0 8pt; border-right: 1px solid #d0d7de;"></td>' +
    '<td data-ls-footer-cell="right" style="text-align: right; vertical-align: top; padding-left: 8pt;"></td>' +
    '</tr></tbody></table>';
}

function ensureHeaderDateVisible(html: string): string {
  const today = getCurrentHeaderDate();
  return html
    .replace(/<span\s+data-ls-header-date=(?:"true"|'true')\s*><\/span>/gi, `<span data-ls-header-date="true">${today}</span>`)
    .replace(/<span\s+data-ls-header-date=(?:"true"|'true')\s*\/>/gi, `<span data-ls-header-date="true">${today}</span>`)
    .replace(/<span\s+data-ls-header-date=(?:"true"|'true')\s*>[\s\S]*?<\/span>/gi, `<span data-ls-header-date="true">${today}</span>`);
}

const DEFAULT_HEADER_HTML = buildHeaderRowHtml();

function normalizeStoredHeaderHtml(value?: string): string {
  const trimmed = (value || '').trim();
  if (!trimmed) return DEFAULT_HEADER_HTML;
  const looksLikeLegacyDefault =
    trimmed.includes('Clinical Document') &&
    trimmed.includes('LocalScribe') &&
    /display\s*:\s*flex/i.test(trimmed) &&
    /justify-content\s*:\s*space-between/i.test(trimmed);
  const looksLikePlaceholderGrid =
    /left\s*text/i.test(trimmed) &&
    /center\s*text/i.test(trimmed) &&
    /right\s*text/i.test(trimmed);
  if (trimmed === LEGACY_DEFAULT_HEADER_HTML || looksLikeLegacyDefault || looksLikePlaceholderGrid) {
    return DEFAULT_HEADER_HTML;
  }
  return ensureHeaderDateVisible(value || DEFAULT_HEADER_HTML);
}

function isPlaceholderGridHeader(value?: string): boolean {
  const normalized = (value || '').toLowerCase().replace(/\s+/g, ' ');
  return normalized.includes('left text') && normalized.includes('center text') && normalized.includes('right text');
}

function countVisibleColumns(html: string, attrName: string): number {
  try {
    const doc = new DOMParser().parseFromString(`<div>${html || ''}</div>`, 'text/html');
    const cells = Array.from(doc.querySelectorAll(`td[${attrName}]`)) as HTMLElement[];
    return cells.filter((cell) => !(cell.getAttribute('style') || '').toLowerCase().includes('display: none')).length;
  } catch {
    return 3;
  }
}

function normalizeStoredFooterHtml(value?: string): string {
  const trimmed = (value || '').trim();
  if (!trimmed) return buildFooterRowHtml();
  const alreadyRow = /data-ls-footer-row\s*=\s*["']true["']/i.test(trimmed);
  if (alreadyRow) return value || buildFooterRowHtml();
  const looksLikePlaceholderGrid =
    /left\s*text/i.test(trimmed) &&
    /center\s*text/i.test(trimmed) &&
    /right\s*text/i.test(trimmed);
  if (looksLikePlaceholderGrid) {
    return buildFooterRowHtml();
  }
  // Migrate legacy/freeform footer html into the left column of the fixed 3-column layout.
  return '<table data-ls-footer-row="true" style="width: 100%; border-collapse: collapse; table-layout: fixed;">' +
    '<tbody><tr>' +
    `<td data-ls-footer-cell="left" style="text-align: left; vertical-align: top; padding-right: 8pt; border-right: 1px solid #d0d7de;">${value || ''}</td>` +
    '<td data-ls-footer-cell="center" style="text-align: center; vertical-align: top; padding: 0 8pt; border-right: 1px solid #d0d7de;"></td>' +
    '<td data-ls-footer-cell="right" style="text-align: right; vertical-align: top; padding-left: 8pt;"></td>' +
    '</tr></tbody></table>';
}

export const ExportModal: React.FC<ExportModalProps> = observer(({
  isOpen,
  onClose,
  validationStatus,
  validationSummary,
  draftContent,
  templateKey
}) => {
  useBodyScrollLock(isOpen);
  const overlayHandlers = useOverlayClickGuard(onClose);
  const legacySettings = settingsStore.getLegacySettings();
  const logoFileInputRef = useRef<HTMLInputElement | null>(null);

  const [exportOptions, setExportOptions] = useState<DocumentExportOptions>(() => {
    const ls = settingsStore.getLegacySettings();
    const normalizedHeader = normalizeStoredHeaderHtml(ls.exportHeaderHtml);
    return {
      logo: ls.exportIncludeLogo ?? true,
      header: ls.exportIncludeHeader ?? true,
      footer: ls.exportIncludeFooter ?? true,
      pageNumbers: ls.exportIncludePageNumbers ?? true,
      fileType: 'pdf',
      password: '',
      auditLoggingEnabled: false,
      templateKey,
      logoDataUrl: ls.exportLogoDataUrl || '',
      headerHtml: normalizedHeader,
      footerHtml: normalizeStoredFooterHtml(ls.exportFooterHtml)
    };
  });

  const [isExporting, setIsExporting] = useState(false);
  const [showPasswordPrompt, setShowPasswordPrompt] = useState(false);
  const [encryptionPassword, setEncryptionPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [exportMessage, setExportMessage] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [isHeaderEditing, setIsHeaderEditing] = useState(false);
  const [isFooterEditing, setIsFooterEditing] = useState(false);
  const headerEditorRef = useRef<HTMLDivElement | null>(null);
  const footerEditorRef = useRef<HTMLDivElement | null>(null);
  const activeEditorRef = useRef<'header' | 'footer' | null>(null);
  const activeHeaderColumnRef = useRef<'left' | 'center' | 'right' | null>(null);
  const activeFooterColumnRef = useRef<'left' | 'center' | 'right' | null>(null);
  const selectedHeaderLogoRef = useRef<HTMLImageElement | null>(null);

  const [headerDraftHtml, setHeaderDraftHtml] = useState(() => {
    const ls = settingsStore.getLegacySettings();
    return normalizeStoredHeaderHtml(ls.exportHeaderHtml);
  });

  const [footerDraftHtml, setFooterDraftHtml] = useState(() => {
    const ls = settingsStore.getLegacySettings();
    return normalizeStoredFooterHtml(ls.exportFooterHtml);
  });
  const sanitizedHeaderDraftHtml = useMemo(
    () => sanitizeExportRichHtml(headerDraftHtml, 'header'),
    [headerDraftHtml]
  );
  const sanitizedFooterDraftHtml = useMemo(
    () => sanitizeExportRichHtml(footerDraftHtml, 'footer'),
    [footerDraftHtml]
  );

  useEffect(() => {
    const ls = settingsStore.getLegacySettings();
    const normalizedHeader = normalizeStoredHeaderHtml(ls.exportHeaderHtml);
    setExportOptions((prev) => ({
      ...prev,
      templateKey,
      logoDataUrl: ls.exportLogoDataUrl || '',
      headerHtml: normalizedHeader,
      footerHtml: normalizeStoredFooterHtml(ls.exportFooterHtml)
    }));
    if (!isHeaderEditing) {
      setHeaderDraftHtml(normalizedHeader);
    }
    if (!isFooterEditing) {
      setFooterDraftHtml(normalizeStoredFooterHtml(ls.exportFooterHtml));
    }
  }, [templateKey, isHeaderEditing, isFooterEditing]);

  useEffect(() => {
    if (!isOpen) return;
    const stored = settingsStore.getLegacySettings().exportHeaderHtml || '';
    if (!isPlaceholderGridHeader(stored)) return;
    const migrated = normalizeStoredHeaderHtml(stored);
    setExportOptions((prev) => ({ ...prev, headerHtml: migrated }));
    if (!isHeaderEditing) {
      setHeaderDraftHtml(migrated);
    }
    void settingsStore.updateLegacySettings({ exportHeaderHtml: migrated });
  }, [isOpen, isHeaderEditing]);

  const [previewBytes, setPreviewBytes] = useState<Uint8Array | null>(null);
  const [previewPageCount, setPreviewPageCount] = useState(1);
  const [previewPageIndex, setPreviewPageIndex] = useState(1);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [previewPageWidth, setPreviewPageWidth] = useState<number | null>(null);
  const [previewPageHeight, setPreviewPageHeight] = useState<number | null>(null);
  const previewCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const previewContainerRef = useRef<HTMLDivElement | null>(null);
  const [previewPdf, setPreviewPdf] = useState<any>(null);
  const previewRenderTaskRef = useRef<any>(null);
  const [previewContainerSize, setPreviewContainerSize] = useState<{ width: number; height: number }>({
    width: 0,
    height: 0
  });

  const handleOptionChange = async (key: keyof Pick<DocumentExportOptions, 'logo' | 'header' | 'footer' | 'pageNumbers'>, value: boolean) => {
    setExportOptions((prev) => ({ ...prev, [key]: value }));
    const updateMap: Record<string, string> = {
      logo: 'exportIncludeLogo',
      header: 'exportIncludeHeader',
      footer: 'exportIncludeFooter',
      pageNumbers: 'exportIncludePageNumbers'
    };
    await settingsStore.updateLegacySettings({ [updateMap[key]]: value });
  };

  const persistExportBranding = async (next: Partial<Pick<DocumentExportOptions, 'logoDataUrl' | 'headerHtml' | 'footerHtml'>>) => {
    await settingsStore.updateLegacySettings({
      exportLogoDataUrl: next.logoDataUrl ?? exportOptions.logoDataUrl ?? '',
      exportHeaderHtml: next.headerHtml ?? exportOptions.headerHtml ?? '',
      exportFooterHtml: next.footerHtml ?? exportOptions.footerHtml ?? ''
    });
  };

  const handleLogoUpload = async (file: File | null) => {
    if (!file) return;
    const reader = new FileReader();
    reader.onload = async () => {
      const dataUrl = typeof reader.result === 'string' ? reader.result : '';
      setExportOptions((prev) => ({ ...prev, logoDataUrl: dataUrl }));
      await persistExportBranding({ logoDataUrl: dataUrl });
    };
    reader.readAsDataURL(file);
  };

  const handleChooseLogo = async () => {
    const bridgeReady = typeof window !== 'undefined'
      && Boolean((window as any).__TAURI_INTERNALS__ || (window as any).__TAURI__);

    if (bridgeReady) {
      try {
        const selection = await openDialogWithPrivacyGuard({
          multiple: false,
          filters: [
            {
              name: 'Images',
              extensions: ['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'svg'],
            },
          ],
        });

        const selectedPath = typeof selection === 'string'
          ? selection
          : (Array.isArray(selection) ? selection[0] : null);
        if (!selectedPath) return;

        const bytes = await invoke<number[]>('read_binary_file', { path: selectedPath });
        const normalized = selectedPath.replace(/\\/g, '/');
        const fileName = normalized.split('/').pop() || 'logo';
        const file = new File([new Uint8Array(bytes)], fileName);
        await handleLogoUpload(file);
        return;
      } catch (error) {
        console.warn('[ExportModal] Native logo picker failed; falling back to HTML input', error);
      }
    }

    const fileInput = logoFileInputRef.current;
    if (!fileInput) return;
    fileInput.value = '';
    fileInput.click();
  };

  const handleClearLogo = async () => {
    setExportOptions((prev) => ({ ...prev, logoDataUrl: '' }));
    await persistExportBranding({ logoDataUrl: '' });
  };

  const getEditorElement = (target: 'header' | 'footer' | 'active') => {
    if (target === 'header') return headerEditorRef.current;
    if (target === 'footer') return footerEditorRef.current;
    if (activeEditorRef.current === 'header') return headerEditorRef.current;
    if (activeEditorRef.current === 'footer') return footerEditorRef.current;
    return null;
  };

  const updateRowBorders = (editor: HTMLDivElement, rowSelector: string, cellAttr: string) => {
    const row = editor.querySelector(rowSelector) as HTMLTableElement | null;
    if (!row) return;
    const cells = Array.from(row.querySelectorAll(`td[${cellAttr}]`)) as HTMLTableCellElement[];
    const visibleCells = cells.filter((cell) => cell.style.display !== 'none');
    cells.forEach((cell) => {
      cell.style.borderRight = 'none';
      cell.contentEditable = 'true';
    });
    visibleCells.forEach((cell, idx) => {
      cell.style.borderRight = idx < visibleCells.length - 1 ? '1px solid #d0d7de' : 'none';
    });
  };

  const configureLayoutEditor = (target: 'header' | 'footer') => {
    const editor = getEditorElement(target) as HTMLDivElement | null;
    if (!editor) return;
    editor.contentEditable = 'false';
    if (target === 'header') {
      updateRowBorders(editor, '[data-ls-header-row="true"]', 'data-ls-header-cell');
      return;
    }
    updateRowBorders(editor, '[data-ls-footer-row="true"]', 'data-ls-footer-cell');
  };

  const execFormat = (command: string, value?: string, target: 'header' | 'footer' | 'active' = 'active') => {
    const editor = getEditorElement(target);
    if (!editor) return;
    document.execCommand(command, false, value);
  };

  const handleToolbarMouseDown = (event: React.MouseEvent<HTMLButtonElement>, target: 'header' | 'footer') => {
    event.preventDefault();
    activeEditorRef.current = target;
  };

  const handleInsertHeaderLogo = () => {
    if (!exportOptions.logoDataUrl) return;
    const safeDataUrl = exportOptions.logoDataUrl.replace(/"/g, '%22');
    const logoHtml = `<img src="${safeDataUrl}" alt="Practice logo" style="height: 28pt; width: auto; max-width: 100%; vertical-align: middle;" />`;
    execFormat('insertHTML', logoHtml, 'header');
  };

  const handleResetHeaderLayout = () => {
    const editor = headerEditorRef.current;
    if (!editor) return;
    editor.innerHTML = buildHeaderRowHtml();
    selectedHeaderLogoRef.current = null;
    activeHeaderColumnRef.current = null;
    configureLayoutEditor('header');
    setHeaderDraftHtml(editor.innerHTML);
  };

  const handleResetFooterLayout = () => {
    const editor = footerEditorRef.current;
    if (!editor) return;
    editor.innerHTML = buildFooterRowHtml();
    activeFooterColumnRef.current = null;
    configureLayoutEditor('footer');
    setFooterDraftHtml(editor.innerHTML);
  };

  const handleDeleteActiveColumn = (target: 'header' | 'footer') => {
    const editor = getEditorElement(target) as HTMLDivElement | null;
    if (!editor) return;
    const activeColumn = target === 'header' ? activeHeaderColumnRef.current : activeFooterColumnRef.current;
    if (!activeColumn) return;
    const rowSelector = target === 'header' ? '[data-ls-header-row="true"]' : '[data-ls-footer-row="true"]';
    const cellAttr = target === 'header' ? 'data-ls-header-cell' : 'data-ls-footer-cell';
    const row = editor.querySelector(rowSelector) as HTMLTableElement | null;
    if (!row) return;
    const cells = Array.from(row.querySelectorAll(`td[${cellAttr}]`)) as HTMLTableCellElement[];
    const visibleCount = cells.filter((cell) => cell.style.display !== 'none').length;
    if (visibleCount <= 1) return;
    const cell = row.querySelector(`td[${cellAttr}="${activeColumn}"]`) as HTMLTableCellElement | null;
    if (!cell) return;
    cell.style.display = 'none';
    updateRowBorders(editor, rowSelector, cellAttr);
    if (target === 'header') {
      setHeaderDraftHtml(editor.innerHTML);
      return;
    }
    setFooterDraftHtml(editor.innerHTML);
  };

  const applyHeaderLogoSize = (heightPt: number) => {
    const editor = headerEditorRef.current;
    if (!editor) return;
    const active = selectedHeaderLogoRef.current && editor.contains(selectedHeaderLogoRef.current)
      ? selectedHeaderLogoRef.current
      : (editor.querySelector('img') as HTMLImageElement | null);
    if (!active) return;
    active.style.height = `${heightPt}pt`;
    active.style.width = 'auto';
    active.style.maxWidth = '100%';
    setHeaderDraftHtml(editor.innerHTML);
  };

  const handleHeaderEditorClick = (event: React.MouseEvent<HTMLDivElement>) => {
    const editor = headerEditorRef.current;
    if (!editor) return;
    const target = event.target as HTMLElement | null;
    const cell = target?.closest('td[data-ls-header-cell]');
    activeHeaderColumnRef.current = (cell?.getAttribute('data-ls-header-cell') as 'left' | 'center' | 'right' | null) || null;
    const next = target instanceof HTMLImageElement ? target : null;

    if (selectedHeaderLogoRef.current && selectedHeaderLogoRef.current !== next) {
      selectedHeaderLogoRef.current.classList.remove('rich-editor-logo-selected');
    }
    selectedHeaderLogoRef.current = next;
    if (next) {
      next.classList.add('rich-editor-logo-selected');
    }
  };

  const handleFooterEditorClick = (event: React.MouseEvent<HTMLDivElement>) => {
    const target = event.target as HTMLElement | null;
    const cell = target?.closest('td[data-ls-footer-cell]');
    activeFooterColumnRef.current = (cell?.getAttribute('data-ls-footer-cell') as 'left' | 'center' | 'right' | null) || null;
  };

  const handleHeaderInput = (html: string) => {
    setHeaderDraftHtml(html);
  };

  const handleFooterInput = (html: string) => {
    setFooterDraftHtml(html);
  };

  const handleHeaderBlur = () => {
    if (!headerEditorRef.current) return;
    setHeaderDraftHtml(headerEditorRef.current.innerHTML);
  };

  const handleFooterBlur = () => {
    if (!footerEditorRef.current) return;
    setFooterDraftHtml(footerEditorRef.current.innerHTML);
  };

  const handleHeaderSave = async () => {
    const nextHeaderHtml = sanitizeExportRichHtml(
      headerEditorRef.current?.innerHTML ?? headerDraftHtml,
      'header'
    );
    if (headerEditorRef.current) {
      headerEditorRef.current.innerHTML = nextHeaderHtml;
    }
    setHeaderDraftHtml(nextHeaderHtml);
    setExportOptions((prev) => ({ ...prev, headerHtml: nextHeaderHtml }));
    await persistExportBranding({ headerHtml: nextHeaderHtml });
    setIsHeaderEditing(false);
  };

  const handleFooterSave = async () => {
    const nextFooterHtml = sanitizeExportRichHtml(
      footerEditorRef.current?.innerHTML ?? footerDraftHtml,
      'footer'
    );
    if (footerEditorRef.current) {
      footerEditorRef.current.innerHTML = nextFooterHtml;
    }
    setFooterDraftHtml(nextFooterHtml);
    setExportOptions((prev) => ({ ...prev, footerHtml: nextFooterHtml }));
    await persistExportBranding({ footerHtml: nextFooterHtml });
    setIsFooterEditing(false);
  };

  const handleExport = async () => {
    if (!exportOptions.password) {
      setShowPasswordPrompt(true);
      return;
    }
    await performExport(exportOptions.password);
  };

  const performExport = async (password: string) => {
    if (isExporting) return;
    setIsExporting(true);
    setExportMessage(null);
    try {
      hipaaComplianceHooks.exportPdfStarted();

      const result = await ExportService.exportDocument(draftContent, {
        ...exportOptions,
        password
      });

      if (result.success) {
        setExportMessage({ type: 'success', text: `Document exported to ${result.fileName}` });
        usageStore.recordExportDetail({
          at: Date.now(),
          event: 'result',
          type: 'pdf',
          success: true,
          fileName: result.fileName
        } as any);

        hipaaComplianceHooks.exportPdfCompleted();
        setExportOptions((prev) => ({ ...prev, password })); // Moved here
        setTimeout(() => onClose(), 1500); // Moved here
      } else if (result.cancelled) {
        setExportMessage(null);
        usageStore.recordExportDetail({
          at: Date.now(),
          event: 'result',
          type: 'pdf',
          cancelled: true
        });
      } else {
        setExportMessage({ type: 'error', text: result.error || 'Export failed' });
        console.error('[ExportModal] Export failed:', result.error);
        usageStore.recordExportDetail({
          at: Date.now(),
          event: 'result',
          type: 'pdf',
          success: false
        });
      }
    } catch (error) {
      console.error('[ExportModal] performExport caught exception:', error);
      const msg = error instanceof Error ? error.message : String(error);
      setExportMessage({ type: 'error', text: `Export failed: ${msg}` });
      usageStore.recordExportDetail({
        at: Date.now(),
        event: 'result',
        type: 'pdf',
        success: false
      });
    } finally {
      setIsExporting(false);
    }
  };

  const handlePasswordSubmit = async () => {
    if (encryptionPassword.length < 4) {
      alert('Password must be at least 4 characters long.');
      return;
    }
    if (encryptionPassword !== confirmPassword) {
      alert('Passwords do not match.');
      return;
    }

    setEncryptionPassword('');
    setConfirmPassword('');
    setShowPasswordPrompt(false);
    await performExport(encryptionPassword);
  };

  const handlePasswordCancel = () => {
    setEncryptionPassword('');
    setConfirmPassword('');
    setShowPasswordPrompt(false);
  };

  const passwordOverlayHandlers = useOverlayClickGuard(handlePasswordCancel);

  const getValidationWarningClass = () => {
    if (validationStatus === 'warnings') return 'warning';
    if (validationStatus === 'issues') return 'error';
    return '';
  };

  const getValidationIcon = () => {
    if (validationStatus === 'warnings') return '!';
    if (validationStatus === 'issues') return 'x';
    return '';
  };

  const getValidationMessage = () => {
    if (validationStatus === 'warnings') {
      return 'Validation warnings detected. Please review before exporting.';
    }
    if (validationStatus === 'issues') {
      return 'Validation issues detected. Please review before exporting.';
    }
    return '';
  };

  const getQualityWarningMessage = () => {
    if (validationStatus === 'warnings' || validationStatus === 'issues') {
      return 'Quality checks flagged items. Review details before sharing externally.';
    }
    return '';
  };

  const previewOptions = useMemo(() => ({
    logo: exportOptions.logo,
    header: exportOptions.header,
    footer: exportOptions.footer,
    pageNumbers: exportOptions.pageNumbers,
    fileType: 'pdf' as const,
    password: exportOptions.password,
    auditLoggingEnabled: false,
    templateKey,
    logoDataUrl: exportOptions.logoDataUrl,
    headerHtml: exportOptions.headerHtml,
    footerHtml: exportOptions.footerHtml
  }), [
    exportOptions.logo,
    exportOptions.header,
    exportOptions.footer,
    exportOptions.pageNumbers,
    exportOptions.password,
    exportOptions.logoDataUrl,
    exportOptions.headerHtml,
    exportOptions.footerHtml,
    templateKey
  ]);

  const previewPaneWidthStyle = useMemo<React.CSSProperties>(() => {
    // Match controls to the rendered PDF page width (canvas CSS width).
    // Falls back to full width until we've rendered a page and measured viewport width.
    const w = previewPageWidth ? Math.max(0, Math.floor(previewPageWidth)) : 0;
    return w
      ? { width: w, maxWidth: '100%', margin: '0 auto' }
      : { width: '100%' };
  }, [previewPageWidth]);

  const headerHasLogo = useMemo(() => /<img[\s>]/i.test(headerDraftHtml || ''), [headerDraftHtml]);
  const headerVisibleColumnCount = useMemo(() => countVisibleColumns(headerDraftHtml || '', 'data-ls-header-cell'), [headerDraftHtml]);
  const footerVisibleColumnCount = useMemo(() => countVisibleColumns(footerDraftHtml || '', 'data-ls-footer-cell'), [footerDraftHtml]);

  useEffect(() => {
    if (isHeaderEditing) configureLayoutEditor('header');
  }, [isHeaderEditing, headerDraftHtml]);

  useEffect(() => {
    if (isFooterEditing) configureLayoutEditor('footer');
  }, [isFooterEditing, footerDraftHtml]);

  // Separate effect to trigger PDF generation when modal opens or options change
  useEffect(() => {
    if (isOpen && draftContent) {
      // Trigger PDF generation with a debounce
      let isActive = true;
      const timer = window.setTimeout(async () => {
        setPreviewLoading(true);
        setPreviewError(null);
        try {
          console.log('[ExportModal] Generating preview PDF...');
          const bytes = await buildPreviewPdfBytes(draftContent, previewOptions);
          if (!isActive) return;
          setPreviewBytes(new Uint8Array(bytes));
          console.log('[ExportModal] PDF generation completed, bytes:', bytes.length);
        } catch (error) {
          console.error('[ExportModal] PDF generation failed:', error);
          if (!isActive) return;
          setPreviewBytes(null);
          setPreviewError('Preview failed to render.');
        } finally {
          if (isActive) {
            setPreviewLoading(false);
          }
        }
      }, 400); // Debounce to avoid rapid regeneration
      return () => {
        isActive = false;
        window.clearTimeout(timer);
      };
    }
  }, [isOpen, draftContent, previewOptions]); // Update when options change

  useEffect(() => {
    let cancelled = false;
    const loadPdf = async () => {
      if (!previewBytes) {
        setPreviewPdf(null);
        return;
      }
      try {
        console.log('[ExportModal] Loading PDF from bytes, length:', previewBytes.length);
        const data = new Uint8Array(previewBytes);
        const pdf = await getDocument({ data }).promise;
        if (cancelled) return;

        console.log('[ExportModal] PDF loaded successfully, pages:', pdf.numPages);

        // Debug: Check first page content
        const page = await pdf.getPage(1);
        const textContent = await page.getTextContent();
        console.log('[ExportModal] First page text content items:', textContent.items);
        textContent.items.forEach((item: any, index: number) => {
          console.log(`[ExportModal] Text item ${index}:`, item.str, 'at', item.transform);
        });

        setPreviewPdf(pdf);
        setPreviewPageCount(pdf.numPages || 1);
        setPreviewPageIndex(1);
      } catch (error) {
        console.error('[ExportModal] PDF loading failed with error:', error);
        if (cancelled) return;
        setPreviewPdf(null);
        setPreviewError('Preview failed to render.');
        console.error('[ExportModal] Preview load failed', error);
      }
    };
    loadPdf();
    return () => {
      cancelled = true;
    };
  }, [previewBytes]);

  // Clear preview and export state when modal opens
  useEffect(() => {
    if (isOpen) {
      setPreviewBytes(null);
      setPreviewPdf(null);
      setPreviewPageCount(1);
      setPreviewPageIndex(1);
      setPreviewError(null);
      setPreviewLoading(false);
      setExportMessage(null);
      setIsExporting(false);
    }
  }, [isOpen]);

  useEffect(() => {
    const container = previewContainerRef.current;
    if (!container) return;
    const observer = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const width = entry.contentRect.width;
        const height = entry.contentRect.height;
        if (width > 0 && height > 0) {
          setPreviewContainerSize({ width, height });
        }
      }
    });
    observer.observe(container);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const renderPage = async () => {
      // Wait a bit for DOM to be ready
      await new Promise(resolve => setTimeout(resolve, 100));

      const pdf = previewPdf;
      const canvas = previewCanvasRef.current;
      const container = previewContainerRef.current;

      if (!pdf || !canvas || !container) {
        return;
      }

      try {
        // Cancel any existing render task
        if (previewRenderTaskRef.current) {
          try {
            previewRenderTaskRef.current.cancel();
            await previewRenderTaskRef.current.promise.catch(() => { });
          } catch { }
          previewRenderTaskRef.current = null;
        }

        const page = await pdf.getPage(previewPageIndex);
        const baseViewport = page.getViewport({ scale: 1 });
        const containerWidth = previewContainerSize.width || container.clientWidth;
        if (!containerWidth) return;

        // Base scale to fit container width
        const scale = (containerWidth && baseViewport.width) ? (containerWidth / baseViewport.width) : 1;
        const outputScale = window.devicePixelRatio || 1;

        // Final viewport for rendering (high DPI)
        const viewport = page.getViewport({ scale: scale * outputScale });

        const context = canvas.getContext('2d', { willReadFrequently: true });
        if (!context) return;

        // Logic dimensions (CSS pixels)
        const newWidth = Math.floor(viewport.width / outputScale);
        const newHeight = Math.floor(viewport.height / outputScale);

        // Stabilize dimensions to avoid layout loops
        if (Math.abs((previewPageWidth || 0) - newWidth) > 2) setPreviewPageWidth(newWidth);
        if (Math.abs((previewPageHeight || 0) - newHeight) > 2) setPreviewPageHeight(newHeight);

        canvas.width = Math.floor(viewport.width);
        canvas.height = Math.floor(viewport.height);
        canvas.style.width = `${newWidth}px`;
        canvas.style.height = `${newHeight}px`;

        context.clearRect(0, 0, canvas.width, canvas.height);
        const renderTask = page.render({ canvasContext: context, viewport });
        previewRenderTaskRef.current = renderTask;

        await renderTask.promise;
        previewRenderTaskRef.current = null;
        await renderTask.promise;
        previewRenderTaskRef.current = null;
      } catch (error) {
        // Don't set error state if this is just a cancellation
        if (error instanceof Error && error.message && error.message.includes('cancelled')) {
          return;
        }
        setPreviewError('Preview failed to render.');
        console.error('[ExportModal] Preview render failed', error);
      }
    };

    renderPage();
  }, [previewPageIndex, previewPageCount, previewBytes, previewContainerSize, previewPdf]);

  if (!isOpen) return null;

  return (
    <div className="modal-overlay" onMouseDown={overlayHandlers.onMouseDown} onClick={overlayHandlers.onClick}>
      <div className="modal-content export-modal r-modal" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <div className="modal-header-left">
            <h2>Export Encrypted PDF</h2>
          </div>
          <div className="modal-header-right">
            <div className="phi-notice-inline" title="PHI Responsibility Notice">
              <span className="phi-icon" aria-hidden></span>
              <span className="phi-inline-text">Reminder: You are responsible for any PHI contained in exported files and its secure storage.</span>
            </div>
          </div>
          <button className="modal-close-btn" onClick={(e) => animatedCloseFromElement(e.currentTarget as HTMLElement, onClose)} aria-label="Close">×</button>
        </div>

        <div className="modal-body">
          <div className="export-body-grid">
            <div className="export-body-left">
              {(validationStatus === 'warnings' || validationStatus === 'issues') && (
                <div className={`validation-warning ${getValidationWarningClass()}`}>
                  <div className="validation-warning-header">
                    <span className="validation-icon">{getValidationIcon()}</span>
                    <h4>Validation {validationStatus === 'warnings' ? 'Warnings' : 'Issues'}</h4>
                  </div>
                  <p className="validation-message">{getValidationMessage()}</p>
                  {validationSummary && (
                    <div className="validation-summary">
                      <strong>Summary:</strong> {validationSummary}
                    </div>
                  )}
                  <p className="validation-note">
                    You may proceed with export, but please review the content for accuracy and completeness.
                  </p>
                </div>
              )}

              {(validationStatus === 'warnings' || validationStatus === 'issues') && (
                <div className="quality-warning-line">{getQualityWarningMessage()}</div>
              )}

              <div className="export-options">
                <h3>Document Formatting</h3>
                <div className="options-grid">
                  <div className="option-group">
                    <div className="option-row option-row-with-action">
                      <label className="option-label">
                        <input
                          type="checkbox"
                          checked={exportOptions.header}
                          onChange={(e) => handleOptionChange('header', e.target.checked)}
                          className="option-checkbox"
                        />
                        <span className="option-text">Header</span>
                      </label>
                      {exportOptions.header && !isHeaderEditing && (
                        <button
                          className="btn btn-secondary btn-sm"
                          type="button"
                          onClick={() => {
                            setHeaderDraftHtml(exportOptions.headerHtml || '');
                            setIsHeaderEditing(true);
                          }}
                          data-help="Open rich editor for PDF header content."
                        >
                          Edit
                        </button>
                      )}
                    </div>
                    {exportOptions.header && isHeaderEditing && (
                      <div className="option-row rich-editor-row">
                        <div className="rich-editor">
                          <div className="rich-editor-logo-upload">
                            <div className="option-label">
                              <span className="option-text">Logo file</span>
                            </div>
                            <div className="logo-upload-row">
                              {exportOptions.logoDataUrl ? (
                                <img className="logo-preview" src={exportOptions.logoDataUrl} alt="Logo preview" />
                              ) : (
                                <div className="logo-placeholder">No logo</div>
                              )}
                              <button
                                type="button"
                                className="btn btn-secondary btn-sm logo-action-btn"
                                onClick={() => { void handleChooseLogo(); }}
                              >
                                Upload
                              </button>
                              <input
                                ref={logoFileInputRef}
                                type="file"
                                accept="image/*"
                                className="logo-file-input"
                                data-help="Upload a logo image, then insert it from the header editor toolbar."
                                onChange={(e) => handleLogoUpload(e.target.files?.[0] || null)}
                              />
                              {exportOptions.logoDataUrl && (
                                <button className="btn btn-secondary btn-sm logo-action-btn" onClick={handleClearLogo} data-help="Remove the currently selected export logo.">
                                  Remove
                                </button>
                              )}
                              <button
                                type="button"
                                className="btn btn-secondary btn-sm logo-action-btn"
                                onMouseDown={(e) => handleToolbarMouseDown(e, 'header')}
                                onClick={handleInsertHeaderLogo}
                                disabled={!exportOptions.logoDataUrl}
                                title={exportOptions.logoDataUrl ? 'Insert uploaded logo' : 'Upload a logo first'}
                              >
                                Insert Logo
                              </button>
                              <span className="rich-editor-toolbar-label">Size</span>
                              <button
                                type="button"
                                className="btn btn-secondary btn-sm"
                                onMouseDown={(e) => handleToolbarMouseDown(e, 'header')}
                                onClick={() => applyHeaderLogoSize(18)}
                                disabled={!headerHasLogo}
                              >
                                S
                              </button>
                              <button
                                type="button"
                                className="btn btn-secondary btn-sm"
                                onMouseDown={(e) => handleToolbarMouseDown(e, 'header')}
                                onClick={() => applyHeaderLogoSize(28)}
                                disabled={!headerHasLogo}
                              >
                                M
                              </button>
                              <button
                                type="button"
                                className="btn btn-secondary btn-sm"
                                onMouseDown={(e) => handleToolbarMouseDown(e, 'header')}
                                onClick={() => applyHeaderLogoSize(36)}
                                disabled={!headerHasLogo}
                              >
                                L
                              </button>
                            </div>
                          </div>
                          <div className="rich-editor-toolbar">
                            <button type="button" onMouseDown={(e) => handleToolbarMouseDown(e, 'header')} onClick={() => execFormat('bold', undefined, 'header')}>B</button>
                            <button type="button" onMouseDown={(e) => handleToolbarMouseDown(e, 'header')} onClick={() => execFormat('italic', undefined, 'header')}>I</button>
                            <button type="button" onMouseDown={(e) => handleToolbarMouseDown(e, 'header')} onClick={() => execFormat('underline', undefined, 'header')}>U</button>
                            <button type="button" onMouseDown={(e) => handleToolbarMouseDown(e, 'header')} onClick={() => execFormat('justifyLeft', undefined, 'header')}>Left</button>
                            <button type="button" onMouseDown={(e) => handleToolbarMouseDown(e, 'header')} onClick={() => execFormat('justifyCenter', undefined, 'header')}>Center</button>
                            <button type="button" onMouseDown={(e) => handleToolbarMouseDown(e, 'header')} onClick={() => execFormat('justifyRight', undefined, 'header')}>Right</button>
                            <button type="button" onMouseDown={(e) => handleToolbarMouseDown(e, 'header')} onClick={() => handleDeleteActiveColumn('header')} disabled={headerVisibleColumnCount <= 1}>
                              Delete Column
                            </button>
                            <button type="button" onMouseDown={(e) => handleToolbarMouseDown(e, 'header')} onClick={handleResetHeaderLayout}>
                              Reset Layout
                            </button>
                          </div>
                          <div
                            className="rich-editor-body"
                            contentEditable
                            ref={headerEditorRef}
                            suppressContentEditableWarning
                            onBlur={handleHeaderBlur}
                            onClick={handleHeaderEditorClick}
                            onFocus={() => {
                              activeEditorRef.current = 'header';
                            }}
                            dangerouslySetInnerHTML={{ __html: sanitizedHeaderDraftHtml }}
                          />
                          <div className="rich-editor-actions">
                            <button
                              className="btn btn-secondary btn-sm"
                              type="button"
                              onClick={() => setIsHeaderEditing(false)}
                              data-help="Discard unsaved header edits."
                            >
                              Cancel
                            </button>
                            <button
                              className="btn btn-primary btn-sm"
                              type="button"
                              onClick={handleHeaderSave}
                              data-help="Save header formatting changes."
                            >
                              Save
                            </button>
                          </div>
                        </div>
                      </div>
                    )}

                    <div className="option-row option-row-with-action">
                      <label className="option-label">
                        <input
                          type="checkbox"
                          checked={exportOptions.footer}
                          onChange={(e) => handleOptionChange('footer', e.target.checked)}
                          className="option-checkbox"
                        />
                        <span className="option-text">Footer</span>
                      </label>
                      {exportOptions.footer && !isFooterEditing && (
                        <button
                          className="btn btn-secondary btn-sm"
                          type="button"
                          onClick={() => {
                            setFooterDraftHtml(normalizeStoredFooterHtml(exportOptions.footerHtml));
                            setIsFooterEditing(true);
                          }}
                          data-help="Open rich editor for PDF footer content."
                        >
                          Edit
                        </button>
                      )}
                    </div>
                    {exportOptions.footer && isFooterEditing && (
                      <div className="option-row rich-editor-row">
                        <div className="rich-editor">
                          <div className="rich-editor-toolbar">
                            <button type="button" onMouseDown={(e) => handleToolbarMouseDown(e, 'footer')} onClick={() => execFormat('bold', undefined, 'footer')}>B</button>
                            <button type="button" onMouseDown={(e) => handleToolbarMouseDown(e, 'footer')} onClick={() => execFormat('italic', undefined, 'footer')}>I</button>
                            <button type="button" onMouseDown={(e) => handleToolbarMouseDown(e, 'footer')} onClick={() => execFormat('underline', undefined, 'footer')}>U</button>
                            <button type="button" onMouseDown={(e) => handleToolbarMouseDown(e, 'footer')} onClick={() => execFormat('justifyLeft', undefined, 'footer')}>Left</button>
                            <button type="button" onMouseDown={(e) => handleToolbarMouseDown(e, 'footer')} onClick={() => execFormat('justifyCenter', undefined, 'footer')}>Center</button>
                            <button type="button" onMouseDown={(e) => handleToolbarMouseDown(e, 'footer')} onClick={() => execFormat('justifyRight', undefined, 'footer')}>Right</button>
                            <button type="button" onMouseDown={(e) => handleToolbarMouseDown(e, 'footer')} onClick={() => handleDeleteActiveColumn('footer')} disabled={footerVisibleColumnCount <= 1}>
                              Delete Column
                            </button>
                            <button type="button" onMouseDown={(e) => handleToolbarMouseDown(e, 'footer')} onClick={handleResetFooterLayout}>
                              Reset Layout
                            </button>
                          </div>
                          <div
                            className="rich-editor-body"
                            contentEditable
                            ref={footerEditorRef}
                            suppressContentEditableWarning
                            onBlur={handleFooterBlur}
                            onClick={handleFooterEditorClick}
                            onFocus={() => {
                              activeEditorRef.current = 'footer';
                            }}
                            dangerouslySetInnerHTML={{ __html: sanitizedFooterDraftHtml }}
                          />
                          <div className="rich-editor-actions">
                            <button
                              className="btn btn-secondary btn-sm"
                              type="button"
                              onClick={() => setIsFooterEditing(false)}
                              data-help="Discard unsaved footer edits."
                            >
                              Cancel
                            </button>
                            <button
                              className="btn btn-primary btn-sm"
                              type="button"
                              onClick={handleFooterSave}
                              data-help="Save footer formatting changes."
                            >
                              Save
                            </button>
                          </div>
                        </div>
                      </div>
                    )}

                    <div className="option-row">
                      <label className="option-label">
                        <input
                          type="checkbox"
                          checked={exportOptions.pageNumbers}
                          onChange={(e) => handleOptionChange('pageNumbers', e.target.checked)}
                          className="option-checkbox"
                        />
                        <span className="option-text">Include Page Numbers</span>
                      </label>
                    </div>
                  </div>
                </div>
              </div>
            </div>

            <div className="export-body-right">
              <div className="content-preview">
                <div className="preview-shell">
                  <div className="preview-header">
                    <h3>Preview</h3>
                    {previewLoading ? (
                      <span className="preview-info">Rendering…</span>
                    ) : null}
                  </div>
                  <div
                    className="preview-content expanded export-preview-html"
                    ref={previewContainerRef}
                  >
                    {previewError && (
                      <div className="preview-error">
                        <div>{previewError}</div>
                        <button
                          className="btn btn-secondary btn-sm"
                          type="button"
                          onClick={() => {
                            setPreviewBytes(null);
                            setPreviewError(null);
                          }}
                          data-help="Retry generating export preview."
                        >
                          Retry
                        </button>
                      </div>
                    )}
                    <canvas className="preview-canvas" ref={previewCanvasRef} />
                  </div>
                  <div className="preview-pagination">
                    <button
                      className="btn btn-secondary btn-sm"
                      onClick={() => setPreviewPageIndex((prev) => Math.max(1, prev - 1))}
                      disabled={previewPageIndex <= 1}
                      data-help="Show previous preview page."
                    >
                      ← Prev
                    </button>
                    <div className="preview-page-count">Page {previewPageIndex} of {previewPageCount}</div>
                    <button
                      className="btn btn-secondary btn-sm"
                      onClick={() => setPreviewPageIndex((prev) => Math.min(previewPageCount, prev + 1))}
                      disabled={previewPageIndex >= previewPageCount}
                      data-help="Show next preview page."
                    >
                      Next →
                    </button>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>

        <div className="modal-footer">
          {exportMessage && (
            <div className={`export-message ${exportMessage.type}`}>
              {exportMessage.type === 'success' ? 'OK' : 'Error'} {exportMessage.text}
            </div>
          )}
          <div className="footer-buttons">
            <button className="btn btn-secondary" onClick={onClose} disabled={isExporting} data-help="Close export modal without exporting.">
              Cancel
            </button>
            <button className="btn btn-primary export-btn" onClick={handleExport} disabled={isExporting} data-help="Start encrypted PDF export.">
              {isExporting ? (
                <>
                  <span className="loading-spinner"></span>
                  Exporting...
                </>
              ) : (
                'Export Encrypted PDF'
              )}
            </button>
          </div>
        </div>
      </div>

      {showPasswordPrompt && (
        <div className="modal-overlay" onMouseDown={passwordOverlayHandlers.onMouseDown} onClick={passwordOverlayHandlers.onClick}>
          <div className="modal-content password-modal r-modal" onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <h2>Set PDF Password</h2>
              <button className="modal-close-btn" onClick={handlePasswordCancel} aria-label="Close">×</button>
            </div>

            <div className="modal-body">
              <div className="password-explanation">
                <div className="explanation-icon">PDF</div>
                <div className="explanation-content">
                  <h3>Encrypted PDF</h3>
                  <p>This password will be required to open the exported PDF.</p>
                </div>
              </div>

              <div className="password-form">
                <div className="form-group">
                  <label htmlFor="encryption-password">Password:</label>
                  <input
                    id="encryption-password"
                    type="password"
                    value={encryptionPassword}
                    onChange={(e) => setEncryptionPassword(e.target.value)}
                    placeholder="Enter password (minimum 4 characters)"
                    className="password-input"
                    data-help="Set PDF open password (minimum 4 characters)."
                  />
                </div>

                <div className="form-group">
                  <label htmlFor="confirm-password">Confirm Password:</label>
                  <input
                    id="confirm-password"
                    type="password"
                    value={confirmPassword}
                    onChange={(e) => setConfirmPassword(e.target.value)}
                    placeholder="Confirm password"
                    className="password-input"
                    data-help="Re-enter password to confirm."
                  />
                </div>
              </div>
            </div>

            <div className="modal-footer">
              <button className="btn btn-secondary" onClick={handlePasswordCancel} data-help="Cancel password entry and return to export options.">
                Cancel
              </button>
              <button className="btn btn-primary" onClick={handlePasswordSubmit} disabled={!encryptionPassword || !confirmPassword} data-help="Create password-protected PDF export now.">
                Encrypt & Export
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
});
