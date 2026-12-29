export type CsvTableParseResult =
  | { kind: 'none' }
  | { kind: 'table'; markdown: string };

const CSV_TABLE_CONFIDENCE_THRESHOLD = 0.68;

function splitCsvLine(line: string): string[] | null {
  // Minimal RFC4180-ish parser (quotes + escaped quotes). Returns null on mismatched quotes.
  const out: string[] = [];
  let current = '';
  let inQuotes = false;

  for (let i = 0; i < line.length; i++) {
    const ch = line[i];

    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        current += '"';
        i++;
        continue;
      }
      inQuotes = !inQuotes;
      continue;
    }

    if (ch === ',' && !inQuotes) {
      out.push(current.trim());
      current = '';
      continue;
    }

    current += ch;
  }

  if (inQuotes) return null;
  out.push(current.trim());
  return out.map((v) => v.replace(/^"(.*)"$/, '$1').trim());
}

function isLikelyCsvRow(line: string): boolean {
  const t = line.trim();
  if (!t) return false;
  if (t.startsWith('|') || t.includes('```')) return false;
  if (!t.includes(',')) return false;
  return true;
}

function escapeMdCell(text: string): string {
  return String(text ?? '')
    .replace(/\r?\n/g, ' ')
    .replace(/\|/g, '\\|')
    .trim();
}

function countWords(text: string): number {
  const m = String(text || '').trim().match(/[A-Za-z0-9]+/g);
  return m ? m.length : 0;
}

function isSentenceLikeCell(cell: string): boolean {
  const t = String(cell || '').trim();
  if (!t) return false;
  const words = countWords(t);
  const hasSentencePunct = /[.!?;:]\s*$/.test(t) || /[.!?;:]/.test(t);
  return (words >= 6 && t.length >= 35) || (hasSentencePunct && words >= 5);
}

function proseStopwordRatio(cell: string): number {
  const stopwords = new Set([
    'the', 'and', 'or', 'of', 'to', 'in', 'for', 'with', 'on', 'at', 'by',
    'is', 'are', 'was', 'were', 'be', 'been', 'being', 'that', 'this', 'it',
    'as', 'from', 'an', 'a', 'but', 'if', 'then', 'than', 'when', 'while'
  ]);
  const tokens = (String(cell || '').toLowerCase().match(/[a-z]+/g) || []);
  if (tokens.length === 0) return 0;
  const stopCount = tokens.filter(t => stopwords.has(t)).length;
  return stopCount / tokens.length;
}

function clamp01(n: number): number {
  if (n < 0) return 0;
  if (n > 1) return 1;
  return n;
}

function computeTableConfidence(rows: string[][]): number {
  const rowCount = rows.length;
  const width = rows[0]?.length || 0;
  if (rowCount < 3 || width < 2) return 0;
  if (!rows.every(r => r.length === width)) return 0;

  const header = rows[0];
  const body = rows.slice(1);

  const headerFilledRatio = header.filter(c => String(c || '').trim().length > 0).length / width;
  const headerShortRatio = header.filter(c => String(c || '').trim().length <= 40).length / width;
  const headerSentenceRatio = header.filter(c => isSentenceLikeCell(c)).length / width;

  const allBodyCells = body.flat();
  const nonEmptyBodyCells = allBodyCells.filter(c => String(c || '').trim().length > 0);
  const bodyShortRatio = nonEmptyBodyCells.length > 0
    ? nonEmptyBodyCells.filter(c => String(c || '').trim().length <= 60).length / nonEmptyBodyCells.length
    : 0;
  const bodySentenceRatio = nonEmptyBodyCells.length > 0
    ? nonEmptyBodyCells.filter(c => isSentenceLikeCell(c)).length / nonEmptyBodyCells.length
    : 0;

  const proseLikeRatio = nonEmptyBodyCells.length > 0
    ? nonEmptyBodyCells.filter(c => proseStopwordRatio(c) > 0.35).length / nonEmptyBodyCells.length
    : 0;

  const numericRowRatio = body.length > 0
    ? body.filter(r => r.some(c => /\d/.test(String(c || '')))).length / body.length
    : 0;

  // Weighted confidence model.
  // High score requires consistent tabular shape and low prose characteristics.
  let score = 0;
  score += 0.15; // baseline once row/width/consistency checks pass
  score += 0.15 * clamp01((rowCount - 2) / 4); // stronger with >=6 rows
  score += 0.15 * clamp01(headerFilledRatio);
  score += 0.15 * clamp01(headerShortRatio);
  score += 0.15 * clamp01(bodyShortRatio);
  score += 0.10 * clamp01(numericRowRatio);

  // Penalties for narrative-like content
  score -= 0.15 * clamp01(headerSentenceRatio);
  score -= 0.20 * clamp01(bodySentenceRatio);
  score -= 0.20 * clamp01(proseLikeRatio);

  return clamp01(score);
}

export function tryConvertCsvBlockToMarkdown(lines: string[]): CsvTableParseResult {
  const nonEmpty = lines.filter((l) => l.trim().length > 0);
  if (nonEmpty.length < 3) return { kind: 'none' };
  if (!nonEmpty.every(isLikelyCsvRow)) return { kind: 'none' };

  const parsed = nonEmpty.map(splitCsvLine);
  if (parsed.some((r) => r == null)) return { kind: 'none' };

  const rows = parsed as string[][];
  const width = rows[0]?.length ?? 0;
  if (width < 2) return { kind: 'none' };
  if (!rows.every((r) => r.length === width)) return { kind: 'none' };

  const confidence = computeTableConfidence(rows);
  if (confidence < CSV_TABLE_CONFIDENCE_THRESHOLD) return { kind: 'none' };

  const header = rows[0].map(escapeMdCell);
  const body = rows.slice(1).map((r) => r.map(escapeMdCell));

  const mdLines: string[] = [];
  mdLines.push(`| ${header.join(' | ')} |`);
  mdLines.push(`| ${header.map(() => '---').join(' | ')} |`);
  for (const r of body) mdLines.push(`| ${r.join(' | ')} |`);

  return { kind: 'table', markdown: mdLines.join('\n') };
}

function splitTabDelimitedLine(line: string): string[] | null {
  if (!/\t/.test(line)) return null;
  const cells = String(line || '')
    .trim()
    .split(/\t+/)
    .map((cell) => cell.trim());
  return cells.length >= 2 ? cells : null;
}

function splitAlignedColumnLine(line: string): string[] | null {
  if (!/\s{2,}/.test(line)) return null;
  const cells = String(line || '')
    .trim()
    .split(/\s{2,}/)
    .map((cell) => cell.trim());
  return cells.length >= 2 ? cells : null;
}

function isSeparatorOnlyCell(cell: string): boolean {
  return /^:?(?:-{3,}|={3,}):?$/.test(String(cell || '').trim());
}

function isSeparatorOnlyRow(cells: string[], width: number): boolean {
  return cells.length === width && cells.every(isSeparatorOnlyCell);
}

function isLikelyExplicitHeaderRow(cells: string[]): boolean {
  if (cells.length < 2) return false;
  const nonEmpty = cells.filter((cell) => String(cell || '').trim().length > 0);
  if (nonEmpty.length < 2) return false;

  const shortRatio = nonEmpty.filter((cell) => cell.trim().length <= 40).length / nonEmpty.length;
  const sentenceRatio = nonEmpty.filter((cell) => isSentenceLikeCell(cell)).length / nonEmpty.length;
  const alphaRatio = nonEmpty.filter((cell) => /[A-Za-z]/.test(cell)).length / nonEmpty.length;

  return shortRatio >= 0.8 && sentenceRatio <= 0.2 && alphaRatio >= 0.6;
}

function buildMarkdownTable(rows: string[][]): string {
  const [header, ...body] = rows;
  const mdLines: string[] = [];
  mdLines.push(`| ${header.map(escapeMdCell).join(' | ')} |`);
  mdLines.push(`| ${header.map(() => '---').join(' | ')} |`);
  for (const row of body) {
    mdLines.push(`| ${row.map(escapeMdCell).join(' | ')} |`);
  }
  return mdLines.join('\n');
}

function tryConvertExplicitDelimitedBlockToMarkdownTable(
  blockLines: string[],
  splitLine: (line: string) => string[] | null
): CsvTableParseResult {
  const nonEmpty = blockLines.map((line) => line.trim()).filter(Boolean);
  if (nonEmpty.length < 3) return { kind: 'none' };
  if (nonEmpty.some((line) => line.startsWith('|') || line.includes('```'))) {
    return { kind: 'none' };
  }

  const parsedRows = nonEmpty.map(splitLine);
  if (parsedRows.some((row) => !row)) return { kind: 'none' };

  const rows = parsedRows as string[][];
  const width = rows[0]?.length ?? 0;
  if (width < 2) return { kind: 'none' };
  if (!rows.every((row) => row.length === width)) return { kind: 'none' };
  if (!isLikelyExplicitHeaderRow(rows[0])) return { kind: 'none' };

  const hasSeparatorRow = rows.length >= 3 && isSeparatorOnlyRow(rows[1], width);
  const tableRows = hasSeparatorRow ? [rows[0], ...rows.slice(2)] : rows;
  const bodyRows = tableRows.slice(1);
  if (bodyRows.length < 2) return { kind: 'none' };

  const confidence = computeTableConfidence(tableRows);
  if (confidence < CSV_TABLE_CONFIDENCE_THRESHOLD) return { kind: 'none' };

  return { kind: 'table', markdown: buildMarkdownTable(tableRows) };
}

export function convertCsvSectionsToMarkdownTables(input: string): string {
  if (!input) return input;

  const lines = input.split(/\r?\n/);
  const out: string[] = [];

  // Convert contiguous non-empty blocks separated by blank lines.
  let buffer: string[] = [];
  const flush = () => {
    if (buffer.length === 0) return;
    const res = tryConvertCsvBlockToMarkdown(buffer);
    if (res.kind === 'table') {
      out.push(res.markdown);
    } else {
      const tabDelimitedRes = tryConvertExplicitDelimitedBlockToMarkdownTable(buffer, splitTabDelimitedLine);
      if (tabDelimitedRes.kind === 'table') {
        out.push(tabDelimitedRes.markdown);
      } else {
        const alignedColumnRes = tryConvertExplicitDelimitedBlockToMarkdownTable(buffer, splitAlignedColumnLine);
        if (alignedColumnRes.kind === 'table') out.push(alignedColumnRes.markdown);
        else out.push(buffer.join('\n'));
      }
    }
    buffer = [];
  };

  for (const line of lines) {
    if (line.trim().length === 0) {
      flush();
      out.push(line);
      continue;
    }
    buffer.push(line);
  }

  flush();
  return out.join('\n');
}
