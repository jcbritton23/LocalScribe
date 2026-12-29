import html2pdf from 'html2pdf.js';
import { invoke } from '@tauri-apps/api/core';
import { logger } from '../lib/logger';
import { renderMarkdownToHtml } from '../lib/text/markdownRender';
import { sessionAttachmentsStore } from '../stores/sessionAttachmentsStore';
import { saveDialogWithPrivacyGuard } from '../lib/dialogWithPrivacyGuard';

export interface ExportOptions {
  format: 'pdf';
  includeAttachments: boolean;
  exportPath?: string;
  password?: string;
}

export interface DocumentExportOptions {
  logo: boolean;
  header: boolean;
  footer: boolean;
  pageNumbers: boolean;
  fileType: 'pdf';
  password: string;
  auditLoggingEnabled?: boolean;
  templateKey?: string;
  logoDataUrl?: string;
  headerHtml?: string;
  footerHtml?: string;
  /** If provided, skip the file-save dialog and write directly to this path. */
  exportPath?: string;
}

export interface ExportDocumentResult {
  success: boolean;
  fileUrl?: string;
  fileName?: string;
  filePath?: string;
  error?: string;
  cancelled?: boolean;
}

export interface ExportResult {
  success: boolean;
  message: string;
  filePath?: string;
  attachmentCount?: number;
  processedAttachments?: number;
}

const PDF_FILTER = [{ name: 'Encrypted PDF Document', extensions: ['pdf'] }];

const EXPORT_ALLOWED_TAGS = new Set([
  'div', 'span', 'p', 'br', 'table', 'thead', 'tbody', 'tfoot', 'tr', 'td', 'th', 'img', 'strong', 'b', 'em', 'i', 'u'
]);
const EXPORT_ALLOWED_ATTRS = new Set(['style', 'alt', 'src', 'colspan', 'rowspan']);
const EXPORT_ALLOWED_STYLE_PROPS = new Set([
  'display', 'justify-content', 'align-items', 'width', 'height', 'max-width', 'min-width',
  'text-align', 'vertical-align',
  'padding', 'padding-left', 'padding-right', 'padding-top', 'padding-bottom',
  'margin', 'margin-left', 'margin-right', 'margin-top', 'margin-bottom',
  'border', 'border-left', 'border-right', 'border-top', 'border-bottom',
  'border-collapse', 'table-layout',
  'font-size', 'font-weight', 'line-height', 'color'
]);

function sanitizeImageDataUrl(raw: string | undefined): string {
  const value = (raw || '').trim();
  if (!value) return '';
  if (/^data:image\/[a-z0-9.+-]+;base64,[a-z0-9+/=]+$/i.test(value)) return value;
  if (/^blob:/i.test(value)) return value;
  return '';
}

function sanitizeInlineStyle(style: string): string {
  const declarations = style.split(';');
  const kept: string[] = [];
  for (const decl of declarations) {
    const idx = decl.indexOf(':');
    if (idx <= 0) continue;
    const prop = decl.slice(0, idx).trim().toLowerCase();
    const value = decl.slice(idx + 1).trim();
    if (!EXPORT_ALLOWED_STYLE_PROPS.has(prop)) continue;
    if (!value) continue;
    const lower = value.toLowerCase();
    if (lower.includes('expression(') || lower.includes('javascript:') || lower.includes('url(') || lower.includes('@import')) {
      continue;
    }
    kept.push(`${prop}: ${value}`);
  }
  return kept.join('; ');
}

export function sanitizeExportRichHtml(html: string, context: 'header' | 'footer'): string {
  if (!html) return '';

  const allowedDataAttrs = new Set(
    context === 'header'
      ? ['data-ls-header-row', 'data-ls-header-cell', 'data-ls-header-date', 'data-ls-header-separator']
      : ['data-ls-footer-row', 'data-ls-footer-cell']
  );

  const doc = new DOMParser().parseFromString(`<div id="root">${html}</div>`, 'text/html');
  const root = doc.getElementById('root');
  if (!root) return '';

  const walk = (node: Node): void => {
    const children = Array.from(node.childNodes);
    for (const child of children) {
      if (child.nodeType === Node.ELEMENT_NODE) {
        const el = child as HTMLElement;
        const tag = el.tagName.toLowerCase();

        if (!EXPORT_ALLOWED_TAGS.has(tag)) {
          if (['script', 'iframe', 'object', 'embed', 'link', 'meta', 'style'].includes(tag)) {
            node.removeChild(el);
            continue;
          }
          while (el.firstChild) node.insertBefore(el.firstChild, el);
          node.removeChild(el);
          continue;
        }

        const attrs = Array.from(el.attributes);
        for (const attr of attrs) {
          const name = attr.name.toLowerCase();
          const value = attr.value;

          if (name.startsWith('on')) {
            el.removeAttribute(attr.name);
            continue;
          }

          if (name === 'style') {
            const safeStyle = sanitizeInlineStyle(value);
            if (safeStyle) el.setAttribute('style', safeStyle);
            else el.removeAttribute('style');
            continue;
          }

          if (name === 'src') {
            if (tag !== 'img') {
              el.removeAttribute(attr.name);
              continue;
            }
            const safeSrc = sanitizeImageDataUrl(value);
            if (safeSrc) el.setAttribute('src', safeSrc);
            else el.removeAttribute('src');
            continue;
          }

          if (name.startsWith('data-ls-')) {
            if (!allowedDataAttrs.has(name)) {
              el.removeAttribute(attr.name);
            }
            continue;
          }

          if (!EXPORT_ALLOWED_ATTRS.has(name)) {
            el.removeAttribute(attr.name);
          }
        }
      } else if (child.nodeType === Node.COMMENT_NODE) {
        node.removeChild(child);
        continue;
      }

      walk(child);
    }
  };

  walk(root);
  return root.innerHTML;
}

function stripEditorGuides(html: string, rowAttr: 'data-ls-header-row' | 'data-ls-footer-row'): string {
  if (!html) return html;
  try {
    const doc = new DOMParser().parseFromString(`<div id="root">${html}</div>`, 'text/html');
    const root = doc.getElementById('root');
    if (!root) return html;
    const row = root.querySelector(`[${rowAttr}="true"]`) as HTMLElement | null;
    if (row) {
      row.style.borderTop = 'none';
      row.style.borderBottom = 'none';
      row.style.padding = '0';
      const cells = row.querySelectorAll('td');
      cells.forEach((cell) => {
        const td = cell as HTMLElement;
        td.style.borderRight = 'none';
        td.style.borderLeft = 'none';
        td.style.borderTop = 'none';
        td.style.borderBottom = 'none';
        td.style.paddingLeft = '0';
        td.style.paddingRight = '0';
      });
    }
    return root.innerHTML;
  } catch {
    return html;
  }
}

function buildHeader(options: DocumentExportOptions): string {
  if (!options.header) return '';
  const today = new Date().toLocaleDateString('en-US', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  });
  const customHeaderRaw = (options.headerHtml || '').trim();
  const customHeader = customHeaderRaw
    .replace(/<span\s+data-ls-header-date=(?:"true"|'true')\s*><\/span>/gi, today)
    .replace(/<span\s+data-ls-header-date=(?:"true"|'true')\s*\/>/gi, today)
    .replace(/<span\s+data-ls-header-date=(?:"true"|'true')\s*>[\s\S]*?<\/span>/gi, today);
  const sanitizedHeader = stripEditorGuides(sanitizeExportRichHtml(customHeader, 'header'), 'data-ls-header-row');
  const hasInlineImage = /<img[\s>]/i.test(sanitizedHeader);
  const safeLogoDataUrl = sanitizeImageDataUrl(options.logoDataUrl);
  const legacyLogo = options.logo && safeLogoDataUrl && !hasInlineImage
    ? `<img class="ls-export-logo-image" src="${safeLogoDataUrl}" alt="Practice logo" />`
    : '';
  const headerContent = sanitizedHeader || legacyLogo;
  return `
    <header class="ls-export-header">
      <div class="ls-export-header-custom">${headerContent}</div>
    </header>
  `;
}

function buildFooter(options: DocumentExportOptions): string {
  if (!options.footer) return '';
  const customFooter = stripEditorGuides(
    sanitizeExportRichHtml((options.footerHtml || '').trim(), 'footer'),
    'data-ls-footer-row'
  );
  const footerLeft = customFooter
    ? `<div class="ls-export-footer-custom">${customFooter}</div>`
    : ''; // No fallback text
  const pageNumbers = options.pageNumbers ? '<span class="ls-export-page"></span>' : '';
  return `
    <footer class="ls-export-footer">
      ${footerLeft}
      ${pageNumbers}
    </footer>
  `;
}

function buildStyles(): string {
  return `
    <style>
      @page {
        size: letter;
        margin: 0;
      }
      /* Force variables to light mode values */
      :root, body, .ls-export-container {
        --color-text: #000000 !important;
        --color-text-muted: #666666 !important;
        --color-bg: #ffffff !important;
        --color-card: #ffffff !important;
        --color-border: #e1e4e8 !important;
        color-scheme: light !important;
      }
      body {
        margin: 0;
        padding: 0;
        background: #ffffff !important;
        color: #000000 !important;
      }
      .ls-export-container {
        width: 504pt; /* 7 inches (exact Letter - 1.5" total margins) */
        min-height: 100%;
        padding: 0;
        box-sizing: border-box;
        font-family: 'Times New Roman', Times, serif;
        font-size: 11pt;
        line-height: 1.5;
        color: #000000 !important;
        background: #ffffff !important;
      }
      /* Enforce black text on all children to override any dark mode classes */
      .ls-export-container * {
        color: #000000 !important;
        border-color: #e1e4e8; /* Don't force !important on border color to allow no-border */
      }
      /* Exception for specific UI elements if needed, though export shouldn't have them */
      
      .ls-export-header {
        margin-bottom: 30pt;
        border-bottom: 1px solid #c4c9d4;
        padding-bottom: 10pt;
      }
      .ls-export-logo-image {
        max-height: 36pt;
        width: auto;
        max-width: 100%;
      }
      .ls-export-header-custom {
        width: 100%;
      }
      .ls-export-header-custom img {
        max-height: 36pt;
        width: auto;
        max-width: 100%;
      }
      .ls-export-header-custom [data-ls-header-row="true"] {
        border-top: none !important;
        border-bottom: none !important;
        padding: 0 !important;
      }
      .ls-export-header-custom [data-ls-header-row="true"] td {
        border-right: none !important;
        padding-left: 0 !important;
        padding-right: 0 !important;
      }
      .ls-export-header-custom [data-ls-header-separator="true"] {
        display: none !important;
      }
      .ls-export-footer-custom [data-ls-footer-row="true"] {
        border-top: none !important;
        border-bottom: none !important;
      }
      .ls-export-footer-custom [data-ls-footer-row="true"] td {
        border-right: none !important;
        padding-left: 0 !important;
        padding-right: 0 !important;
      }
      .ls-export-header-custom > *:first-child {
        margin-top: 0;
      }
      .ls-export-header-custom > *:last-child {
        margin-bottom: 0;
      }
      .ls-export-title {
        font-size: 16pt;
        font-weight: bold;
        color: #000000 !important;
      }
      .ls-main-content {
        min-height: 600pt;
      }
      .ls-main-content h1, .ls-main-content h2, .ls-main-content h3 {
        color: #000000 !important;
        margin-top: 1.5em;
        margin-bottom: 0.5em;
      }
      .ls-main-content p {
        margin-bottom: 1em;
      }
      /* Specific override for page numbers placeholder to ensure it's not hidden if empty */
      .ls-export-page {
        min-width: 20px;
      }
      
      .ls-main-content table {
        width: 100%;
        border-collapse: collapse;
        margin-bottom: 1em;
        table-layout: fixed;
        font-size: 9.5pt;
      }
      .ls-main-content thead {
        display: table-header-group;
      }
      .ls-main-content th {
        background-color: #f6f8fa !important;
        font-weight: bold;
      }
      .ls-main-content th, .ls-main-content td {
        border: 1px solid #000000;
        padding: 4pt;
        color: #000000 !important;
        text-align: left;
        vertical-align: top;
        overflow-wrap: anywhere;
        word-break: normal;
        hyphens: auto;
      }
      .ls-export-footer {
        margin-top: 40pt;
        border-top: 1px solid #c4c9d4;
        padding-top: 10pt;
        display: flex;
        justify-content: space-between;
        align-items: flex-end;
        gap: 12pt;
        font-size: 9pt;
        color: #57606a !important;
      }
      .ls-export-footer-custom {
        flex: 1;
        width: 100%;
      }
      .ls-export-footer-custom > *:first-child {
        margin-top: 0;
      }
      .ls-export-footer-custom > *:last-child {
        margin-bottom: 0;
      }
    </style>
  `;
}

export function buildExportHtml(content: string, options: DocumentExportOptions): string {
  // Never log clinical content (even in dev). Length-only is sufficient for debugging layout issues.
  console.log('[ExportService] buildExportHtml - input content length:', content?.length || 0);
  const bodyHtml = renderMarkdownToHtml(content || '');
  const styles = buildStyles();
  const header = options.header ? buildHeader(options) : '';
  const footer = options.footer ? buildFooter(options) : '';

  return `
    ${styles}
    <div class="ls-export-container">
      ${header}
      <main class="ls-main-content">
        ${bodyHtml}
      </main>
      ${footer}
    </div>
  `;
}

async function htmlToPdfBytes(html: string, options: DocumentExportOptions): Promise<Uint8Array> {
  console.log('[ExportService] Starting HTML to PDF conversion...');
  // Use an iframe for better isolation from app styles and layout
  const iframe = document.createElement('iframe');
  iframe.className = 'ls-pdf-render-frame';
  iframe.style.position = 'fixed';
  iframe.style.left = '-10000px';
  iframe.style.top = '0';
  iframe.style.width = '1000pt';
  iframe.style.height = '1500pt';
  iframe.style.border = 'none';
  iframe.style.visibility = 'visible'; // Must be visible for rendering
  iframe.style.zIndex = '-9999';
  document.body.appendChild(iframe);

  // Write content into the iframe
  const doc = iframe.contentWindow?.document;
  if (!doc) {
    throw new Error('Could not access iframe document');
  }

  // Extract styles string from html if present, or just use the html content
  // Note: html variable contains the entire body content including <style> tags from buildStyles()

  doc.open();
  doc.write(`
    <!DOCTYPE html>
    <html>
      <head>
        <meta charset="utf-8">
        <title>Export Render</title>
        <style>
          /* Base reset */
          body { margin: 0; padding: 0; background: white; }
          * { box-sizing: border-box; }
        </style>
      </head>
      <body>
        ${html}
      </body>
    </html>
  `);
  doc.close();

  // Important: waiting for the iframe to load is safer than immediately accessing it
  await new Promise(resolve => {
    if (doc.readyState === 'complete') resolve(null);
    else iframe.onload = () => resolve(null);
  });

  const container = doc.querySelector('.ls-export-container') as HTMLElement;
  if (!container) {
    // Do not dump HTML: it can contain clinical text.
    console.error('[ExportService] Container .ls-export-container not found in iframe');
    throw new Error('Container .ls-export-container not found in iframe');
  }

  // NOTE: We do NOT clone global stylesheets here because appending them to the DOM
  // (even inside the container) applies them globally, causing layout shifts and conflicts
  // in the main application. Instead, we rely on the robust internal styles defined in buildStyles().

  try {
    // Wait for internal styles and layout to settle
    await new Promise(resolve => setTimeout(resolve, 200));

    // Log the container state before rendering
    const rect = container.getBoundingClientRect();
    console.log('[ExportService Debug] Container dimensions:', {
      width: container.style.width,
      rectWidth: rect.width,
      rectHeight: rect.height,
      childCount: container.childElementCount,
      htmlLength: container.innerHTML.length,
      hasStyles: doc.getElementsByTagName('style').length > 0
    });

    const opt = {
      margin: 54, // 0.75 inch margin (54pt)
      filename: 'clinical-export.pdf',
      image: { type: 'jpeg', quality: 0.98 },
      html2canvas: {
        scale: 2,
        useCORS: true,
        // windowWidth must match container width to prevent scaling artifact
        windowWidth: 504,
        backgroundColor: '#ffffff',
        logging: true, // Enable html2canvas logging
        letterRendering: true,
        removeContainer: false, // We handle cleanup
        onclone: (clonedDoc: Document) => {
          console.log('[ExportService Debug] html2canvas cloned document in iframe context');
          const clonedContainer = clonedDoc.querySelector('.ls-export-container');
          console.log('[ExportService Debug] Cloned container found:', !!clonedContainer);
          if (clonedContainer) {
            const cRect = clonedContainer.getBoundingClientRect();
            console.log('[ExportService Debug] Cloned container rect:', cRect);
            console.log('[ExportService Debug] Cloned container innerHTML length:', clonedContainer.innerHTML.length);
          } else {
            console.warn('[ExportService Debug] Cloned container NOT found in clone. Body children:', clonedDoc.body.children.length);
          }
        }
      },
      jsPDF: { unit: 'pt', format: 'letter', orientation: 'portrait' }
    };

    console.log('[ExportService Debug] Calling html2pdf().set().from()...');

    // Use current html2pdf call pattern
    let worker = (html2pdf as any)().set(opt).from(container);

    if (options.pageNumbers) {
      console.log('[ExportService Debug] Adding page numbers to worker chain...');
      worker = worker.toPdf().get('pdf').then((pdf: any) => {
        console.log('[ExportService Debug] PDF object created for page numbers');
        try {
          const totalPages = pdf.internal.getNumberOfPages();
          console.log('[ExportService Debug] Total pages generated:', totalPages);
          const fontSize = 9;
          const horizontalMargin = 36; // 1/2 inch from right
          const verticalMargin = 36;   // 1/2 inch from top
          for (let page = 1; page <= totalPages; page += 1) {
            pdf.setPage(page);
            pdf.setFontSize(fontSize);
            pdf.setTextColor(110, 118, 129);
            const width = pdf.internal.pageSize.getWidth();
            // Move to top right: width - margin, verticalMargin
            pdf.text(`${page}`, width - horizontalMargin, verticalMargin, { align: 'right' });
          }
        } catch (e) {
          console.error('[ExportService Debug] Error adding page numbers:', e);
          throw e;
        }
      });
    }

    console.log('[ExportService Debug] Awaiting final PDF output...');
    const arrayBuffer: ArrayBuffer = await worker.output('arraybuffer');
    console.log('[ExportService Debug] PDF generated successfully. Buffer size:', arrayBuffer.byteLength);

    if (arrayBuffer.byteLength < 1000) {
      console.warn('[ExportService Debug] WARNING: Generated PDF is suspiciously small (< 1KB)');
    }

    return new Uint8Array(arrayBuffer);
  } catch (error) {
    console.error('[ExportService Debug] HTML to PDF conversion failed with error:', error);
    if (error instanceof Error) {
      console.error('[ExportService Debug] Stack trace:', error.stack);
    }
    throw error;
  } finally {
    if (iframe.parentNode) {
      document.body.removeChild(iframe);
      console.log('[ExportService Debug] Cleaned up cleanup frame');
    }
  }
}

export class ExportService {
  static async exportNote(noteContent: string, options: ExportOptions): Promise<ExportResult> {
    if (!options.password) {
      return {
        success: false,
        message: 'Password required for encrypted PDF export.'
      };
    }

    const result = await this.exportDocument(noteContent, {
      logo: true,
      header: true,
      footer: true,
      pageNumbers: true,
      fileType: 'pdf',
      password: options.password,
      auditLoggingEnabled: false
    });

    return {
      success: result.success,
      message: result.success ? 'Export completed successfully.' : result.error || 'Export failed',
      filePath: result.filePath
    };
  }

  static async exportDocument(content: string, options: DocumentExportOptions): Promise<ExportDocumentResult> {
    try {
      const password = (options.password || '').trim();
      if (password.length < 4) {
        return { success: false, error: 'Password must be at least 4 characters.' };
      }

      const html = buildExportHtml(content, options);

      const timestamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
      const defaultFileName = `localscribe-export-${timestamp}.pdf`;

      // If an explicit exportPath was provided, skip the file-save dialog.
      let filePath: string | null;
      if (options.exportPath) {
        filePath = options.exportPath;
      } else {
        filePath = await saveDialogWithPrivacyGuard({
          defaultPath: defaultFileName,
          filters: PDF_FILTER,
          title: 'Export Encrypted PDF'
        });
      }

      if (!filePath) {
        return { success: false, cancelled: true };
      }

      let pdfBytes: Uint8Array;
      try {
        pdfBytes = await htmlToPdfBytes(html, options);
      } catch (e) {
        throw new Error(`PDF generation failed: ${e instanceof Error ? e.message : String(e)}`);
      }

      try {
        await invoke('encrypt_pdf_with_qpdf', {
          password,
          pdfBytes: Array.from(pdfBytes), // Matched camelCase expected by Tauri
          outputPath: filePath            // Matched camelCase expected by Tauri
        });
      } catch (e) {
        throw new Error(`Encryption failed (check if qpdf is installed): ${e instanceof Error ? e.message : String(e)}`);
      }

      if (options.auditLoggingEnabled) {
        logger.info('ExportAudit', 'Encrypted PDF export', {
          when: new Date().toISOString(),
          templateKey: options.templateKey || 'unknown',
          filePath
        });
      }

      return {
        success: true,
        filePath,
        fileName: filePath.split(/[\\/]/).pop() || defaultFileName
      };
    } catch (error) {
      const errorMsg = error instanceof Error ? error.message : String(error);
      logger.error('ExportService', 'Encrypted PDF export failed', {
        error: errorMsg
      });
      return {
        success: false,
        error: errorMsg || 'Export failed'
      };
    }
  }

  static getExportStats() {
    const totalAttachments = sessionAttachmentsStore.totalCount;
    const processedAttachments = sessionAttachmentsStore.getProcessedAttachments().length;
    const unprocessedAttachments = sessionAttachmentsStore.getUnprocessedAttachments().length;
    const totalMemoryUsage = sessionAttachmentsStore.totalMemoryUsage;

    return {
      totalAttachments,
      processedAttachments,
      unprocessedAttachments,
      totalMemoryUsage,
      canExport: processedAttachments > 0 || totalAttachments === 0
    };
  }
}

export async function buildPreviewPdfBytes(content: string, options: DocumentExportOptions): Promise<Uint8Array> {
  const html = buildExportHtml(content, options);
  console.log('[ExportService] Generated HTML length:', html.length);
  return htmlToPdfBytes(html, options);
}
