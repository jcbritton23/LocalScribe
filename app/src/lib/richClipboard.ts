import { readHTML, readRTF, readText } from 'tauri-plugin-clipboard-x-api';

function escapeHtml(input: string): string {
  return (input || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

export function textToRichHtml(input: string): string {
  const safe = escapeHtml(input || '');
  return safe.replace(/\n/g, '<br>');
}

function normalizeClipboardHtml(input: string): string {
  let html = (input || '').trim();
  if (!html) return '';

  const fragmentStart = '<!--StartFragment-->';
  const fragmentEnd = '<!--EndFragment-->';
  const startIdx = html.indexOf(fragmentStart);
  if (startIdx >= 0) {
    html = html.slice(startIdx + fragmentStart.length);
    const endIdx = html.indexOf(fragmentEnd);
    if (endIdx >= 0) {
      html = html.slice(0, endIdx);
    }
  } else if (/^version:\s*\d/i.test(html) && /starthtml:/i.test(html)) {
    const firstTag = html.search(/<(?:!doctype|html|body|meta|style|div|p|span|table|ul|ol|h1|h2|h3|h4|h5|h6)\b/i);
    if (firstTag >= 0) {
      html = html.slice(firstTag);
    }
  }

  return html
    .replace(/<!--StartFragment-->/gi, '')
    .replace(/<!--EndFragment-->/gi, '')
    .trim();
}

function looksLikeHeading(text: string): boolean {
  const trimmed = (text || '').trim();
  if (!trimmed) return false;
  if (trimmed.length > 60) return false;
  if (/[.?!]$/.test(trimmed)) return false;
  const wordCount = trimmed.split(/\s+/).filter(Boolean).length;
  if (wordCount > 6) return false;
  if (/:$/.test(trimmed)) return true;
  const letters = trimmed.replace(/[^a-zA-Z]/g, '');
  if (!letters) return false;
  const upper = letters.replace(/[^A-Z]/g, '').length;
  return upper / letters.length >= 0.75;
}

function parseFontSizePx(styleAttr: string): number {
  const match = (styleAttr || '').match(/font-size\s*:\s*([0-9.]+)\s*(pt|px|rem|em)\b/i);
  if (!match) return 0;

  const value = Number(match[1]);
  const unit = match[2].toLowerCase();
  if (!Number.isFinite(value) || value <= 0) return 0;

  switch (unit) {
    case 'pt':
      return value * (96 / 72);
    case 'rem':
    case 'em':
      return value * 16;
    case 'px':
    default:
      return value;
  }
}

function detectHeadingLevel(classAttr: string, styleAttr: string, text: string): 1 | 2 | 3 | null {
  const classValue = (classAttr || '').toLowerCase();
  const styleValue = (styleAttr || '').toLowerCase();
  let level: 1 | 2 | 3 | null = null;

  const explicitMatch =
    classValue.match(/(?:^|\s)(?:heading|header|h)[\s_-]*([1-6])(?:\s|$)/) ||
    styleValue.match(/mso-style-name\s*:\s*\"?heading\s*([1-6])\"?/);
  if (explicitMatch) {
    return Math.min(3, Number(explicitMatch[1])) as 1 | 2 | 3;
  }

  if (!looksLikeHeading(text)) return null;

  if (/(?:^|\s)title(?:\s|$)/.test(classValue)) return 1;
  if (/(?:^|\s)(?:subtitle|subheading|subheader)(?:\s|$)/.test(classValue)) return 2;

  const fontSizePx = parseFontSizePx(styleValue);
  const boldish =
    /font-weight\s*:\s*bold\b/.test(styleValue) ||
    /font-weight\s*:\s*([6-9]00)\b/.test(styleValue);

  if (!boldish && fontSizePx < 20) return null;
  if (fontSizePx >= 24) level = 1;
  else if (fontSizePx >= 18) level = 2;
  else if (fontSizePx >= 15) level = 3;

  return level;
}

export function sanitizeRichHtml(input: string): string {
  const normalized = normalizeClipboardHtml(input);
  if (!normalized) return '';

  const parser = new DOMParser();
  const doc = parser.parseFromString(normalized, 'text/html');
  const allowed = new Set(['P', 'DIV', 'BR', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'UL', 'OL', 'LI', 'STRONG', 'B', 'EM', 'I', 'U', 'TABLE', 'THEAD', 'TBODY', 'TR', 'TH', 'TD']);
  const suppressed = new Set(['STYLE', 'SCRIPT', 'NOSCRIPT', 'HEAD', 'TITLE', 'META', 'LINK', 'XML', 'O:P', 'V:SHAPETYPE', 'V:SHAPE', 'SVG', 'PATH', 'OBJECT', 'EMBED', 'IFRAME']);

  const promoteListHeadings = () => {
    if (doc.querySelector('h1, h2, h3, h4, h5, h6')) return;
    const listItems = Array.from(doc.querySelectorAll('li'));
    for (const li of listItems) {
      if (li.querySelector('ul, ol')) continue;
      const text = (li.textContent || '').replace(/\u00a0/g, ' ').trim();
      if (!looksLikeHeading(text)) continue;

      const childEls = Array.from(li.children);
      if (childEls.length > 1) continue;
      const firstEl = childEls[0] as HTMLElement | undefined;
      if (firstEl && !['P', 'SPAN', 'STRONG', 'B', 'EM', 'I', 'U'].includes(firstEl.tagName)) continue;

      const heading = doc.createElement('h2');
      heading.textContent = text.replace(/:$/, '');
      const parentList = li.parentElement;
      parentList?.insertBefore(heading, li);
      li.remove();
      if (parentList && parentList.querySelectorAll('li').length === 0) {
        parentList.remove();
      }
    }
  };

  const promoteStyledHeadings = () => {
    const candidates = Array.from(doc.querySelectorAll('p, div, span'));
    for (const el of candidates) {
      if (el.closest('li')) continue;
      const text = (el.textContent || '').replace(/\u00a0/g, ' ').trim();
      if (!text) continue;

      const classAttr = (el.getAttribute('class') || '').toLowerCase();
      const styleAttr = (el.getAttribute('style') || '').toLowerCase();

      const level = detectHeadingLevel(classAttr, styleAttr, text);

      if (!level) continue;

      const heading = doc.createElement(`h${level}`) as HTMLHeadingElement;
      heading.textContent = text.replace(/:$/, '');
      el.replaceWith(heading);
    }
  };

  const classStyles = new Map<string, { bold?: boolean; italic?: boolean; underline?: boolean }>();
  try {
    const styleEls = Array.from(doc.querySelectorAll('style'));
    for (const el of styleEls) {
      const css = (el.textContent || '').toLowerCase();
      if (!css) continue;

      const ruleRe = /([^\{]+)\{([^\}]*)\}/g;
      let rm: RegExpExecArray | null;
      while ((rm = ruleRe.exec(css)) !== null) {
        const selector = (rm[1] || '').trim();
        const body = (rm[2] || '').trim();
        if (!selector || !body) continue;

        const hasWeightBold = /font-weight\s*:\s*bold\b/.test(body) || /mso-bidi-font-weight\s*:\s*bold\b/.test(body);
        const weightNumMatch = body.match(/(?:font-weight|mso-bidi-font-weight)\s*:\s*([0-9]{3})\b/);
        const weightNum = weightNumMatch ? Number(weightNumMatch[1]) : 0;
        const isBold = hasWeightBold || weightNum >= 700;

        const isItalic = /font-style\s*:\s*italic\b/.test(body) || /mso-bidi-font-style\s*:\s*italic\b/.test(body);
        const isUnderline = /text-decoration\s*:\s*underline\b/.test(body) || /text-decoration-line\s*:\s*underline\b/.test(body);

        if (!isBold && !isItalic && !isUnderline) continue;

        const classRe = /\.([a-z0-9_-]+)/g;
        let cm: RegExpExecArray | null;
        while ((cm = classRe.exec(selector)) !== null) {
          const cls = cm[1];
          if (!cls) continue;
          const prev = classStyles.get(cls) || {};
          classStyles.set(cls, {
            bold: prev.bold || isBold,
            italic: prev.italic || isItalic,
            underline: prev.underline || isUnderline
          });
        }
      }
    }
  } catch {
  }

  promoteStyledHeadings();
  promoteListHeadings();

  const serialize = (node: Node): string => {
    if (node.nodeType === Node.TEXT_NODE) {
      const parentTag = node.parentNode && node.parentNode.nodeType === Node.ELEMENT_NODE
        ? (node.parentNode as HTMLElement).tagName.toUpperCase()
        : '';
      if (suppressed.has(parentTag)) return '';
      return escapeHtml(node.textContent || '');
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return '';
    const el = node as HTMLElement;
    const tagName = el.tagName.toUpperCase();
    if (suppressed.has(tagName) || tagName.includes(':')) return '';

    const style = (el.getAttribute('style') || '').toLowerCase();
    const fontWeightMatch = style.match(/font-weight\s*:\s*([0-9]+)/);
    const fontWeight = fontWeightMatch ? Number(fontWeightMatch[1]) : 0;

    const classFlags = (() => {
      const classAttr = (el.getAttribute('class') || '').toLowerCase();
      if (!classAttr) return { bold: false, italic: false, underline: false };
      const classes = classAttr.split(/\s+/).filter(Boolean);
      let bold = false;
      let italic = false;
      let underline = false;
      for (const c of classes) {
        const cs = classStyles.get(c);
        if (cs?.bold) bold = true;
        if (cs?.italic) italic = true;
        if (cs?.underline) underline = true;
      }
      return { bold, italic, underline };
    })();

    const inlineIsBold =
      /font-weight\s*:\s*bold\b/.test(style) ||
      /mso-bidi-font-weight\s*:\s*bold\b/.test(style) ||
      fontWeight >= 700 ||
      (tagName === 'SPAN' && fontWeight >= 600);

    const inlineIsItalic =
      /font-style\s*:\s*italic\b/.test(style) ||
      /mso-bidi-font-style\s*:\s*italic\b/.test(style);

    const inlineIsUnderline =
      /text-decoration\s*:\s*underline\b/.test(style) ||
      /text-decoration-line\s*:\s*underline\b/.test(style);

    const isBold =
      tagName === 'B' ||
      tagName === 'STRONG' ||
      inlineIsBold ||
      classFlags.bold;
    const isItalic = inlineIsItalic || classFlags.italic;
    const isUnderline = inlineIsUnderline || classFlags.underline;
    let tag = tagName;
    const children = Array.from(el.childNodes).map(serialize).join('');
    let content = children;

    if (isUnderline) content = `<u>${content}</u>`;
    if (isItalic) content = `<em>${content}</em>`;
    if (isBold) content = `<strong>${content}</strong>`;

    if (!allowed.has(tag)) {
      return content;
    }
    if (tag === 'BR') return '<br>';
    if (tag === 'B') tag = 'STRONG';
    if (tag === 'I') tag = 'EM';
    return `<${tag.toLowerCase()}>${content}</${tag.toLowerCase()}>`;
  };

  return Array.from(doc.body.childNodes).map(serialize).join('').trim();
}

export function rtfToHtmlBasic(rtf: string): string {
  if (!rtf) return '';
  let output = '';
  let i = 0;
  const stack: Array<{ bold: boolean; italic: boolean; underline: boolean }> = [];
  let state = { bold: false, italic: false, underline: false };

  const emitStyleDiff = (next: typeof state) => {
    if (state.bold && !next.bold) output += '</strong>';
    if (state.italic && !next.italic) output += '</em>';
    if (state.underline && !next.underline) output += '</u>';
    if (!state.underline && next.underline) output += '<u>';
    if (!state.italic && next.italic) output += '<em>';
    if (!state.bold && next.bold) output += '<strong>';
    state = { ...next };
  };

  const emitText = (text: string) => {
    output += escapeHtml(text);
  };

  while (i < rtf.length) {
    const ch = rtf[i];
    if (ch === '{') {
      stack.push({ ...state });
      i += 1;
      continue;
    }
    if (ch === '}') {
      const prev = stack.pop();
      if (prev) emitStyleDiff(prev);
      i += 1;
      continue;
    }
    if (ch === '\\') {
      const next = rtf[i + 1];
      if (next === '\\' || next === '{' || next === '}') {
        emitText(next);
        i += 2;
        continue;
      }
      if (next === "'") {
        const hex = rtf.slice(i + 2, i + 4);
        if (/^[0-9a-fA-F]{2}$/.test(hex)) {
          emitText(String.fromCharCode(parseInt(hex, 16)));
          i += 4;
          continue;
        }
      }
      if (next === 'u') {
        let j = i + 2;
        let sign = 1;
        if (rtf[j] === '-') {
          sign = -1;
          j += 1;
        }
        let num = '';
        while (j < rtf.length && /[0-9]/.test(rtf[j])) {
          num += rtf[j];
          j += 1;
        }
        if (num) {
          const code = sign * parseInt(num, 10);
          emitText(String.fromCharCode(code < 0 ? code + 65536 : code));
        }
        if (rtf[j] === '?') j += 1;
        i = j;
        continue;
      }
      let j = i + 1;
      while (j < rtf.length && /[a-zA-Z]/.test(rtf[j])) j += 1;
      const word = rtf.slice(i + 1, j);
      let param = '';
      let k = j;
      while (k < rtf.length && /[-0-9]/.test(rtf[k])) {
        param += rtf[k];
        k += 1;
      }
      if (rtf[k] === ' ') k += 1;
      if (word === 'b') {
        emitStyleDiff({ ...state, bold: param === '0' ? false : true });
      } else if (word === 'i') {
        emitStyleDiff({ ...state, italic: param === '0' ? false : true });
      } else if (word === 'ul') {
        emitStyleDiff({ ...state, underline: param === '0' ? false : true });
      } else if (word === 'par' || word === 'line') {
        output += '<br>';
      } else if (word === 'tab') {
        emitText('  ');
      }
      i = k;
      continue;
    }
    emitText(ch);
    i += 1;
  }

  return output.trim();
}

function htmlLooksUnstyled(html: string): boolean {
  try {
    const doc = new DOMParser().parseFromString(html || '', 'text/html');
    const hasSemantic = !!doc.querySelector('strong, b, em, i, u, ul, ol, li, table, th, td');
    const hasStyleTags = doc.querySelectorAll('style').length > 0;
    const hasInlineSignals = Array.from(doc.querySelectorAll('[style]')).some((el) => {
      const s = (el.getAttribute('style') || '').toLowerCase();
      return (
        /(?:font-weight\s*:\s*(?:bold|[6-9]00)|mso-bidi-font-weight\s*:\s*(?:bold|[6-9]00))\b/.test(s) ||
        /(?:font-style\s*:\s*italic|mso-bidi-font-style\s*:\s*italic)\b/.test(s) ||
        /(?:text-decoration(?:-line)?\s*:\s*underline)\b/.test(s)
      );
    });
    return !hasSemantic && !hasStyleTags && !hasInlineSignals;
  } catch {
    return false;
  }
}

export async function getSanitizedClipboardPayload(clipboardData?: DataTransfer | null): Promise<{ html: string; plainText: string }> {
  let html = normalizeClipboardHtml(clipboardData?.getData('text/html') || '');
  let plainText = clipboardData?.getData('text/plain') || '';

  if (!html) {
    try {
      html = normalizeClipboardHtml(await readHTML());
    } catch {
    }
  }

  if (!html) {
    try {
      const rtf = await readRTF();
      if (rtf) {
        html = rtfToHtmlBasic(rtf);
      }
    } catch {
    }
  }

  if (html && htmlLooksUnstyled(html)) {
    try {
      const rtf = await readRTF();
      if (rtf) {
        const htmlFromRtf = rtfToHtmlBasic(rtf);
        if (htmlFromRtf && htmlFromRtf.trim()) {
          html = htmlFromRtf;
        }
      }
    } catch {
    }
  }

  if (!html && !plainText) {
    try {
      plainText = await readText();
    } catch {
    }
  }

  const sanitized = html ? sanitizeRichHtml(html) : '';
  const safeText = plainText ? `<p>${textToRichHtml(plainText)}</p>` : '';

  return {
    html: sanitized || safeText,
    plainText
  };
}

export function insertHtmlAtSelection(target: HTMLElement | null, html: string): void {
  if (!target || !html) return;
  target.focus();
  const selection = window.getSelection();
  if (selection && selection.rangeCount > 0) {
    const range = selection.getRangeAt(0);
    range.deleteContents();
    const container = document.createElement('div');
    container.innerHTML = html;
    const frag = document.createDocumentFragment();
    let node = container.firstChild;
    let lastNode: ChildNode | null = null;
    while (node) {
      lastNode = frag.appendChild(node);
      node = container.firstChild;
    }
    range.insertNode(frag);
    if (lastNode) {
      const newRange = document.createRange();
      newRange.setStartAfter(lastNode);
      newRange.collapse(true);
      selection.removeAllRanges();
      selection.addRange(newRange);
    }
  } else if (document.queryCommandSupported('insertHTML')) {
    document.execCommand('insertHTML', false, html);
  } else {
    target.innerHTML += html;
  }
}
