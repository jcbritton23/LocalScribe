import MarkdownIt from 'markdown-it';
import { convertCsvSectionsToMarkdownTables } from './csvTables';
import { decodeHtmlEntities, repairMalformedEntityFragments } from './htmlEntities';

const markdownIt = new MarkdownIt({
  html: false,
  breaks: true,
  linkify: true
});

function isPipeHeavyLine(line: string): boolean {
  return (line.match(/\|/g) || []).length >= 2;
}

function isTableSeparatorLine(line: string): boolean {
  const trimmed = String(line || '').trim();
  if (!trimmed) return false;
  return /^\|?\s*:?-{3,}:?(?:\s*\|\s*:?-{3,}:?)+\s*\|?$/.test(trimmed);
}

function splitPipeCells(line: string): string[] {
  const trimmed = String(line || '').trim();
  const withoutOuterPipes = trimmed
    .replace(/^\|/, '')
    .replace(/\|$/, '');
  return withoutOuterPipes.split('|').map((cell) => cell.trim());
}

function normalizePipeRow(line: string, columnCount: number): string[] | null {
  const rawCells = splitPipeCells(line);
  if (rawCells.length < 2 || columnCount < 2) return null;

  if (rawCells.length === columnCount) return rawCells;

  if (rawCells.length < columnCount) {
    return [...rawCells, ...Array.from({ length: columnCount - rawCells.length }, () => '')];
  }

  const head = rawCells.slice(0, columnCount - 1);
  const tail = rawCells.slice(columnCount - 1).join(' | ').trim();
  return [...head, tail];
}

function normalizeSeparatorCell(cell: string): string {
  const trimmed = String(cell || '').trim();
  const left = trimmed.startsWith(':');
  const right = trimmed.endsWith(':');
  if (left && right) return ':---:';
  if (left) return ':---';
  if (right) return '---:';
  return '---';
}

function repairPipeTables(text: string): string {
  if (!text || !text.includes('|')) return text;

  const lines = text.split('\n');
  const out: string[] = [];

  let i = 0;
  while (i < lines.length) {
    const headerLine = lines[i];
    const separatorLine = lines[i + 1];

    if (!isPipeHeavyLine(headerLine) || !isTableSeparatorLine(separatorLine)) {
      out.push(headerLine);
      i += 1;
      continue;
    }

    const headerCells = splitPipeCells(headerLine);
    if (headerCells.length < 2) {
      out.push(headerLine);
      i += 1;
      continue;
    }

    let j = i + 2;
    const bodyLines: string[] = [];
    while (j < lines.length) {
      const candidate = lines[j];
      if (!candidate.trim()) break;
      if (!isPipeHeavyLine(candidate)) break;
      bodyLines.push(candidate);
      j += 1;
    }

    if (bodyLines.length === 0) {
      out.push(headerLine);
      i += 1;
      continue;
    }

    const normalizedHeader = normalizePipeRow(headerLine, headerCells.length);
    if (!normalizedHeader) {
      out.push(headerLine);
      i += 1;
      continue;
    }

    const separatorCells = splitPipeCells(separatorLine);
    const normalizedSeparator = Array.from({ length: normalizedHeader.length }, (_, idx) =>
      normalizeSeparatorCell(separatorCells[idx] || '')
    );

    const normalizedBody = bodyLines
      .map((line) => normalizePipeRow(line, normalizedHeader.length))
      .filter((row): row is string[] => Array.isArray(row) && row.length === normalizedHeader.length);

    if (normalizedBody.length === 0) {
      out.push(headerLine);
      i += 1;
      continue;
    }

    if (out.length > 0 && out[out.length - 1].trim()) {
      out.push('');
    }

    out.push(`| ${normalizedHeader.join(' | ')} |`);
    out.push(`| ${normalizedSeparator.join(' | ')} |`);
    normalizedBody.forEach((row) => {
      out.push(`| ${row.join(' | ')} |`);
    });

    if (j < lines.length && lines[j].trim()) {
      out.push('');
    }

    i = j;
  }

  return out.join('\n');
}

function normalizeHeadingLinePrefix(line: string): string {
  if (!line) return line;

  const withoutInvisiblePrefix = line.replace(/^[\u200B-\u200D\uFEFF]+/, '');
  if (!/^[\t \u00A0]{0,4}#{1,6}(?:\s|[A-Za-z])/.test(withoutInvisiblePrefix)) {
    return withoutInvisiblePrefix;
  }

  return withoutInvisiblePrefix
    .replace(/^[\t \u00A0]{1,4}(?=#{1,6}(?:\s|[A-Za-z]))/, '')
    .replace(/^(#{1,6})(?=[A-Za-z])/, '$1 ');
}

export function stripEndNoteSentinel(text: string): string {
  if (!text) return text;
  let cleaned = text;
  cleaned = cleaned.replace(/<<<END_NOTE>>>/g, '');
  cleaned = cleaned.replace(/\s*<?<?END_NOTE>{3,}\s*$/g, '');
  return cleaned;
}

function wrapTablesForScroll(html: string): string {
  if (!html || !html.includes('<table')) return html;
  return html.replace(
    /<table[\s\S]*?<\/table>/g,
    (tableHtml) => `<div class="output-table-scroll">${tableHtml}</div>`
  );
}

export function normalizeMarkdown(text: string): string {
  let normalized = stripEndNoteSentinel(text || '');

  // Remove invisible leading characters that can prevent the first markdown
  // heading from being recognized as a heading block.
  normalized = normalized
    .split('\n')
    .map((line) => normalizeHeadingLinePrefix(line))
    .join('\n');

  // Fix missing space after colons before capital letters (but not in markdown headers)
  normalized = normalized.replace(/:([A-Z])(?!\n)/g, ': $1');

  // Fix missing space after bold label that includes colon inside the bold span
  normalized = normalized.replace(/(\*\*[^*\n]+:\*\*)(?!\s)([^\n])/g, '$1 $2');

  // Fix missing space after periods before capital letters
  normalized = normalized.replace(/([.!?])([A-Z])(?![#\d])/g, '$1 $2');

  // Fix lowercase-to-uppercase word boundaries (camelCase artifacts)
  normalized = normalized.replace(/([a-z])([A-Z][a-z])/g, '$1 $2');

  // Ensure markdown headers have a space after # marks (models sometimes emit "##Header")
  normalized = normalized.replace(/(#{1,6})(?=[A-Za-z])/g, '$1 ');

  // Ensure markdown headers have proper spacing (newline before # headers)
  normalized = normalized.replace(/([^\n#])(\n?)(#{1,6}\s)/g, (match, before, newline, header) => {
    if (newline) return match;
    return before + '\n\n' + header;
  });

  // Ensure proper spacing after headers
  normalized = normalized.replace(/(#{1,6}\s+[^\n]+)(\n)([^\n#])/g, '$1\n\n$3');

  // Split headers glued to bold/italic subheadings or body text
  normalized = normalized.replace(/(#{1,6}\s*[^\n]+?)(\*\*|__|\*|_)([A-Z])/g, '$1\n\n$2$3');
  normalized = normalized.replace(/(#{1,6}\s*)([A-Z][a-zA-Z\s]*[a-z])([A-Z])/g, '$1$2\n\n$3');
  normalized = normalized.replace(/(\*\*[^*\n]+\*\*|__[^_\n]+__|\*[^*\n]+\*|_[^_\n]+_)([A-Z])/g, '$1\n\n$2');

  // Tighten whitespace inside bold spans (never across newlines).
  normalized = normalized
    .split('\n')
    .map((line) => {
      let out = line;
      out = out.replace(/\*\*\s+(?=[^*\n]*\*\*)/g, '**');
      out = out.replace(/(\*\*[^*\n]+?)\s+\*\*/g, '$1**');
      return out;
    })
    .join('\n');

  // Replace multiple consecutive spaces with single space (preserve line indentation)
  normalized = normalized
    .split('\n')
    .map((line) => {
      const match = line.match(/^([ \t]*)(.*)$/);
      if (!match) return line;
      const indent = match[1];
      const rest = match[2].replace(/[ \t]+/g, ' ');
      return indent + rest;
    })
    .join('\n');

  // Normalize excessive newlines
  normalized = normalized.replace(/\n{3,}/g, '\n\n');

  // Fix accidental markdown tables inside list items (often from pipes used as separators).
  const lines = normalized.split('\n');
  const isListItem = (line: string) => /^\s*(\d+\.\s+|[-*]\s+)/.test(line);
  const isTableSep = (line: string) => /^\s*\|?\s*-{3,}(\s*\|\s*-{3,})+\s*\|?\s*$/.test(line);
  const stripPipes = (line: string) =>
    line
      .replace(/^\s*\|/, '')
      .replace(/\|\s*$/, '')
      .replace(/\s*\|\s*/g, ', ')
      .replace(/\s{2,}/g, ' ')
      .trim();

  for (let i = 0; i < lines.length; i++) {
    if (!isListItem(lines[i])) continue;

    if ((lines[i].match(/\|/g) || []).length >= 2) {
      lines[i] = stripPipes(lines[i]);
    }

    let j = i + 1;
    while (j < lines.length && (lines[j].trim().startsWith('|') || isTableSep(lines[j]))) {
      if (!isTableSep(lines[j])) {
        const continuation = stripPipes(lines[j]);
        if (continuation) {
          lines[i] = `${lines[i]} ${continuation}`.trim();
        }
      }
      lines.splice(j, 1);
    }
  }

  normalized = lines.join('\n');
  normalized = repairPipeTables(normalized);
  return normalized.trim();
}

export function renderMarkdownToHtml(text: string): string {
  if (!text) return '';
  try {
    const tryUnfence = (input: string): string => {
      const trimmed = (input || '').trim();
      if (!trimmed.startsWith('```')) return input;
      const lines = trimmed.split(/\r?\n/);
      if (lines.length < 2) return input;
      if (!lines[0].trim().startsWith('```')) return input;
      let lastFenceIdx = -1;
      for (let i = lines.length - 1; i >= 1; i--) {
        if (lines[i].trim().startsWith('```')) {
          lastFenceIdx = i;
          break;
        }
      }
      if (lastFenceIdx <= 0) return input;
      return lines.slice(1, lastFenceIdx).join('\n').trim();
    };

    const repairedEntities = repairMalformedEntityFragments(decodeHtmlEntities(text));
    const unfenced = tryUnfence(repairedEntities);
    const csvAsTables = convertCsvSectionsToMarkdownTables(unfenced);
    const normalized = normalizeMarkdown(csvAsTables);
    return wrapTablesForScroll(markdownIt.render(normalized));
  } catch (err) {
    console.error('[markdownRender] Markdown render error:', err);
    return text
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/\n/g, '<br>');
  }
}

