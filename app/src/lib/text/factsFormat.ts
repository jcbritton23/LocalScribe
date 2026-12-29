// Utilities to normalize and render "Facts" text with heuristics for
// paragraphization, headers, lists, and simple anchors for outline.

export type OutlineItem = { id: string; text: string };

// Import MarkdownIt as ES module
// @ts-ignore - markdown-it types not available
import MarkdownIt from 'markdown-it';

// Optional lightweight Markdown renderer (GFM-ish). HTML disabled for safety.
let mdRender: ((s: string) => string) | null = null;

// Initialize MarkdownIt
try {
  const mdi = new MarkdownIt({ 
    html: false, 
    linkify: true, 
    breaks: true, 
    typographer: true,
    tables: true  // Enable table support
  });
  mdRender = (s: string) => {
    const result = mdi.render(String(s || ''));
    return result;
  };
} catch (error) {
  mdRender = null;
}

const BULLET_CHARS = `[\-\u2022\u00B7\u2014\u2013]`;
const ORDER_PREFIX = `(?:[0-9]+|[A-Za-z])`;

const bulletRe = new RegExp(`^\\s*${BULLET_CHARS}\\s+`);
const orderedRe = new RegExp(`^\\s*(?:${ORDER_PREFIX}[.)]|\\(${ORDER_PREFIX}\\))\\s+`);

function isBullet(line: string) {
  return bulletRe.test(line);
}

function isOrdered(line: string) {
  return orderedRe.test(line);
}

function hasEndPunct(s: string) {
  return /[.!?;:]$/.test(s.trim());
}

function isVeryShortWord(s: string) {
  return /^[A-Za-z]{1,2}$/.test(s);
}

function startsLower(s: string) {
  const m = s.trim().match(/^[A-Za-z]/);
  return !!(m && m[0] === m[0].toLowerCase());
}

function headerScore(line: string) {
  const s = line.trim();
  if (!s) return 0;
  
  // More conservative header detection
  const noPunct = s.replace(/[.:]$/, '');
  
  // Strong indicators (2+ points each)
  const strongCues = [
    // Explicit section markers
    /^(Section|Chapter|Part|Appendix|Chapter|Table|Figure)\s+\d+/i.test(s) ? 3 : 0,
    // ALL CAPS with multiple words (likely headers)
    noPunct === noPunct.toUpperCase() && /[A-Z]/.test(noPunct) && noPunct.split(/\s+/).length >= 2 ? 2 : 0,
    // Very short lines that are clearly headers
    noPunct.length <= 40 && s.endsWith(':') && /^[A-Z]/.test(noPunct) ? 2 : 0,
  ];
  
  // Weak indicators (1 point each)
  const weakCues = [
    // Title case with no ending punctuation and reasonable length
    /^[A-Z][A-Za-z0-9\-\s]*$/.test(noPunct) && !/[.!?]$/.test(s) && noPunct.length >= 10 && noPunct.length <= 60 ? 1 : 0,
    // Lines ending with colon that look like headers
    s.endsWith(':') && /^[A-Z]/.test(noPunct) && noPunct.length >= 8 && noPunct.length <= 50 ? 1 : 0,
  ];
  
  const strongScore = strongCues.reduce((a, b) => a + b, 0);
  const weakScore = weakCues.reduce((a, b) => a + b, 0);
  
  // Need at least 3 points to be considered a header (was 2)
  return strongScore + weakScore;
}

export function isHeaderLine(line: string) {
  return headerScore(line) >= 3;
}

// Join short, soft-wrapped lines into paragraphs while avoiding lists/headers.
export function shortLineJoiner(src: string, opts?: { maxLen?: number }) {
  const maxLen = opts?.maxLen ?? 72;
  let t = String(src || '');
  
  
  // Light normalization: quotes, dashes, bullets
  t = t
    .replace(/[\u2018\u2019\u201B\u2032]/g, "'") // smart single quotes â†’ straight
    .replace(/[\u201C\u201D\u2033]/g, '"')       // smart double quotes â†’ straight
    .replace(/[\u2010\u2011\u2012\u2013\u2014\u2212]/g, '-') // dashes â†’ hyphen-minus
    ;
  // Normalize leading bullets to a simple dash
  try {
    const BUL_HEAD = new RegExp(`^\\s*${BULLET_CHARS}\\s+`);
    t = t.split(/\n/).map(l => l.replace(BUL_HEAD, '- ')).join('\n');
  } catch {}
  // Unwrap hyphenated breaks: beha-\nvior â†’ behavior
  t = t.replace(/([A-Za-z])[\-\u2010-\u2015\u2212]\s*\n\s*([A-Za-z])/g, '$1$2');
  // Drop common journal footer/header noise lines
  t = t
    .split(/\n/)
    .filter(l => !/^Downloaded from\b/i.test(l))
    .join('\n');
    

  // Pass 1: remove "soft" blank lines that likely came from column/wrap artifacts.
  // If a single blank line sits between two non-list lines where the previous line
  // doesn't end a sentence and the next starts lowercase or is very short, drop it.
  {
    const lines = t.split(/\n/);
    const out: string[] = [];
    const startsPunctish = (s: string) => /^(\(|\[|\"|'|\u201C|\u201D|\u2018|\u2019|\u2014|\u2013|-)\S/.test(s.trim());
    for (let i = 0; i < lines.length; i++) {
      const cur = lines[i];
      if (cur.trim() === '' && i > 0 && i < lines.length - 1) {
        const prev = (lines[i - 1] || '').trim();
        const next = (lines[i + 1] || '').trim();
        const soft = (
          !!prev && !!next &&
          !isBullet(prev) && !isOrdered(prev) &&
          !isBullet(next) && !isOrdered(next) &&
          !hasEndPunct(prev) && (startsLower(next) || startsPunctish(next) || next.length < Math.floor(maxLen / 2))
        );
        if (soft) continue; // drop this blank line
      }
      out.push(cur);
    }
    t = out.join('\n');
  }


  const outParas: string[] = [];
  // Heuristic: if average line length is significantly below maxLen, the block is likely soft-wrapped
  const allLinesForAvg = t.split(/\n/).map(s => s.trim()).filter(Boolean);
  const avgLen = allLinesForAvg.length ? Math.round(allLinesForAvg.reduce((a, b) => a + b.length, 0) / allLinesForAvg.length) : 0;
  const joinLenFactor = avgLen && avgLen < Math.floor(maxLen * 0.9) ? 1.5 : 1.35;
  
  
  // Check for bullet lists before splitting by double newlines
  const lines = t.split(/\n/);
  
  const blocks = t.split(/\n\s*\n+/g);
  
  for (const blk of blocks) {
    const rawLines = blk.split(/\n/g).map(s => s.replace(/[\t ]+/g, ' ').trim()).filter(Boolean);
    if (!rawLines.length) continue;


    // If the whole block looks like bullets or ordered list, keep as is
    const allBullets = rawLines.length >= 2 && rawLines.every(isBullet);
    const allOrdered = rawLines.length >= 2 && rawLines.every(isOrdered);
    
    if (allBullets || allOrdered) {
      outParas.push(rawLines.join('\n'));
      continue;
    }

    // Special case: if block contains any bullet points, preserve them as separate lines
    const hasBullets = rawLines.some(isBullet);
    if (hasBullets) {
      outParas.push(rawLines.join('\n'));
      continue;
    }

    let buf: string[] = [];
    const flush = () => { if (buf.length) { outParas.push(buf.join(' ')); buf = []; } };
    for (let i = 0; i < rawLines.length; i++) {
      const line = rawLines[i];
      if (!line) { flush(); continue; }

      // Guard: list items start a new paragraph
      if (isBullet(line) || isOrdered(line)) {
        flush();
        outParas.push(line);
        continue;
      }

      // Join heuristics for soft wraps
      const next = rawLines[i + 1] || '';
      const weakEnd = /[,:;)]$/.test(line);
      const shortPair = line.length < Math.floor(maxLen * 0.75) && next.length < Math.floor(maxLen * 0.95);
      const lastWord = (line.match(/([A-Za-z]+)\s*$/) || [,''])[1];
      // Handle uppercase-start continuation when the current line clearly doesn't end a sentence
      const uppercaseContinuation = (/^[A-Z][a-z]/.test(next) && !hasEndPunct(line) && (
        isVeryShortWord(lastWord || '') || line.length < Math.floor(maxLen * 0.9)
      ));
      // Conversation/opening punctuation continuation (e.g., opening quotes, apostrophes, or dashes) after non-terminal line
      const punctContinuation = (/^[\(\[\"'\u201C\u201D\u2018\u2019\u2014\u2013-]/.test(next) && !hasEndPunct(line));
      // Be slightly more aggressive about joining soft-wrapped journal lines:
      // - allow join when line doesn't end a sentence and next starts lowercase, or
      // - the pair is reasonably short, or
      // - the next begins with a weak connective
      const join = (
        (line.length < Math.floor(maxLen * joinLenFactor)) &&
        (!hasEndPunct(line) || weakEnd) &&
        !!next &&
        !isBullet(next) && !isOrdered(next) &&
        !isHeaderLine(next) &&
        (
          startsLower(next) ||
          shortPair ||
          /^(and|or|but|the|a|an|of|in|to|for|with|on|at|from|by|as|that|which|this|these|those|because|since|thus|therefore|hence|where|when|while)\b/i.test(next) ||
          uppercaseContinuation ||
          punctContinuation ||
          // Extra: allow join when both lines are moderately short even if next starts uppercase
          (line.length < Math.floor(maxLen * 0.9) && next.length < Math.floor(maxLen * 0.9))
        )
      );

      // If the line ends with a 1-2 char word or connective and next starts lowercase/punct, prefer join
      const forceJoin = (isVeryShortWord(lastWord || '') || /\b(?:and|or|as|of|to|for|with|on|at|from|by|in|that)$/i.test(line)) && (startsLower(next) || punctContinuation);

      buf.push(line);
      if (!(join || forceJoin)) {
        flush();
      }
    }
    flush();
  }
  // De-duplicate exact duplicate paragraphs
  const deduped: string[] = [];
  const seen = new Set<string>();
  for (const p of outParas) {
    const key = p.trim();
    if (!key) continue;
    if (key.length > 60 && seen.has(key)) continue; // short repeats such as "Denies." are real answers
    seen.add(key);
    deduped.push(p);
  }
  return deduped.join('\n\n').trim();
}

export function buildFactsHtml(src: string): { html: string; outline: OutlineItem[] } {
  
  // Prefer Markdown rendering when available; safe (HTML disabled), enhances plain text when present
  if (mdRender) {
    const raw = String(src || '').trim();
    const html = mdRender(raw);
    // Build a simple outline from leading Markdown headers in the raw text
    const outline: OutlineItem[] = [];
    const lines = raw.split(/\r?\n/);
    let idx = 0;
    for (const ln of lines) {
      const m = ln.match(/^(#{1,6})\s+(.+?)\s*$/);
      if (m) {
        outline.push({ id: `h${idx}`, text: m[2].trim() });
        idx++;
      }
    }
    return { html, outline };
  }
  

  const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const markdownify = (s: string) => s
    // Links first (URLs and DOIs)
    .replace(/\b(https?:\/\/[\w.-]+(?:\/[\w\-./?%#&=]*)?)/gi, '<a href="$1" target="_blank" rel="noopener">$1<\/a>')
    .replace(/\b(?:doi:)?(10\.[0-9]{4,9}\/[\S]+)\b/gi, '<a href="https://doi.org/$1" target="_blank" rel="noopener">doi:$1<\/a>')
    // Bold: **text** or __text__
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/__([^_]+)__/g, '<strong>$1</strong>')
    // Italic: *text* or _text_ (but not if part of bold)
    .replace(/(?<!\*)\*([^*]+)\*(?!\*)/g, '<em>$1</em>')
    .replace(/(?<!_)_([^_]+)_(?!_)/g, '<em>$1</em>')
    // Code: `code`
    .replace(/`([^`]+)`/g, '<code>$1</code>');
  const out: string[] = [];
  const outline: OutlineItem[] = [];

  // Split into blocks by double newlines, but also split on headers and major content changes
  let blocks = (src || '').split(/\n\s*\n/).filter(block => block.trim());
  
  // If we have a very large block with mixed content, try to split it further
  if (blocks.length === 1 && blocks[0].length > 200) {
    const content = blocks[0];
    const lines = content.split(/\n/);
    const newBlocks: string[] = [];
    let currentBlock: string[] = [];
    
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      const isHeader = /^#{1,6}\s+/.test(line);
      const isTableLine = line.includes('|') && line.split('|').length >= 3;
      const isListLine = isBullet(line) || isOrdered(line);
      
      // Start a new block on headers or when switching between different content types
      if (isHeader || (currentBlock.length > 0 && (isTableLine || isListLine))) {
        if (currentBlock.length > 0) {
          newBlocks.push(currentBlock.join('\n'));
          currentBlock = [];
        }
      }
      
      currentBlock.push(line);
    }
    
    if (currentBlock.length > 0) {
      newBlocks.push(currentBlock.join('\n'));
    }
    
    if (newBlocks.length > 1) {
      blocks = newBlocks;
    }
  }


  let paraIndex = 0;

  for (const blk of blocks) {
    const lines = blk.split(/\r?\n/).map(s => s.trim()).filter(Boolean);
    if (!lines.length) continue;


    // Check for mixed content (headers, lists, tables) within the block
    const hasHeaders = lines.some(line => /^#{1,6}\s+/.test(line));
    const hasBulletList = lines.some(isBullet);
    const hasOrderedList = lines.some(isOrdered);
    const hasTable = lines.some(line => line.includes('|') && line.split('|').length >= 3);
    
    if (hasHeaders || hasBulletList || hasOrderedList || hasTable) {
      
      // Process each line individually to handle mixed content properly
      let currentListItems: string[] = [];
      let inList = false;
      let listType: 'ul' | 'ol' | null = null;
      
      const flushList = () => {
        if (currentListItems.length > 0 && listType) {
          const items = currentListItems.map(item => `<li>${markdownify(esc(item))}</li>`).join('');
          out.push(`<${listType}>${items}</${listType}>`);
          paraIndex++;
          currentListItems = [];
          inList = false;
          listType = null;
        }
      };
      
      for (const line of lines) {
        const atx = line.match(/^(#{1,6})\s+(.+?)\s*$/);
        const isBulletLine = isBullet(line);
        const isOrderedLine = isOrdered(line);
        const isTableLine = line.includes('|') && line.split('|').length >= 3;
        
        if (atx) {
          // Header - flush any current list first
          flushList();
          const level = Math.max(1, Math.min(6, atx[1].length));
          const text = atx[2];
          const id = `p${paraIndex}`;
          outline.push({ id, text });
          out.push(`<h${level} id="${id}">${esc(text)}</h${level}>`);
          paraIndex++;
        } else if (isBulletLine || isOrderedLine) {
          // List item
          if (!inList || (isBulletLine && listType !== 'ul') || (isOrderedLine && listType !== 'ol')) {
            // Start new list or switch list type
            flushList();
            listType = isBulletLine ? 'ul' : 'ol';
            inList = true;
          }
          const cleanLine = line.replace(isBulletLine ? bulletRe : orderedRe, '');
          currentListItems.push(cleanLine);
        } else if (isTableLine) {
          // Table line - flush any current list first
          flushList();
          const ptxt = markdownify(esc(line));
          const id = `p${paraIndex}`;
          const chunkClass = (paraIndex > 0 && paraIndex % 5 === 0) ? ' chunk-div' : '';
          out.push(`<p id="${id}" class="table-line ${chunkClass}">${ptxt}</p>`);
          paraIndex++;
        } else {
          // Regular line - flush any current list first
          flushList();
          const ptxt = markdownify(esc(line));
          const id = `p${paraIndex}`;
          const chunkClass = (paraIndex > 0 && paraIndex % 5 === 0) ? ' chunk-div' : '';
          out.push(`<p id="${id}" class="${chunkClass}">${ptxt}</p>`);
          paraIndex++;
        }
      }
      
      // Flush any remaining list items
      flushList();
      continue;
    }

    // Treat as a list only if there are at least 2 items;
    // avoids stripping markers from single-line headers like "1. Introduction" or "A) Methods".
    const allBullets = lines.length >= 2 && lines.every(isBullet);
    const allOrdered = lines.length >= 2 && lines.every(isOrdered);
    
    if (allBullets || allOrdered) {
      const tag = allOrdered ? 'ol' : 'ul';
      const items: string[] = [];
      // Merge multi-line list items: collect subsequent non-list lines as part of current <li>
      let current: string[] = [];
      const pushItem = () => { if (current.length) { items.push(`<li>${markdownify(esc(current.join(' ')))}</li>`); current = []; } };
      for (const l of lines) {
        if ((allBullets && isBullet(l)) || (allOrdered && isOrdered(l))) {
          pushItem();
          current.push(l.replace(allBullets ? bulletRe : orderedRe, ''));
        } else {
          current.push(l);
        }
      }
      pushItem();
      out.push(`<${tag}>${items.join('')}</${tag}>`);
      paraIndex++;
      continue;
    }

    // Markdown-style ATX headers (#, ##, ### ...) at start of block
    const atx = lines[0].match(/^(#{1,6})\s+(.+?)\s*$/);
    if (atx) {
      const level = Math.max(1, Math.min(6, atx[1].length));
      const text = atx[2];
      const id = `p${paraIndex}`;
      outline.push({ id, text });
      out.push(`<h${level} id="${id}">${esc(text)}</h${level}>`);
      paraIndex++;
      continue;
    }

    // Normal paragraph: preserve single line breaks to avoid a "tile" of text
    const paraRaw = lines.join('\n');
    let ptxt = markdownify(esc(paraRaw));
    ptxt = ptxt.replace(/\n/g, '<br>');
    const isH = isHeaderLine(blk);
    const id = `p${paraIndex}`;
    if (isH) {
      outline.push({ id, text: blk.replace(/\s+/g, ' ').trim() });
    }
    const chunkClass = (paraIndex > 0 && paraIndex % 5 === 0) ? ' chunk-div' : '';
    out.push(`<p id="${id}" class="${isH ? 'fmt-h' : ''}${chunkClass}">${ptxt}</p>`);
    paraIndex++;
  }

  return { html: out.join(''), outline };
}

export function normalizePageText(src: string) {
  // Remove repeated watermark lines if they dominate
  let t = String(src || '');
  for (const w of ['confidential', 'sample', 'draft']) {
    const re = new RegExp(`(^|\n)\s*${w}\s*($|\n)`, 'ig');
    const matches = t.match(re);
    if (matches && matches.length >= 5) {
      t = t.replace(re, '\n');
    }
  }
  
  // Enhanced OCR text cleaning
  t = cleanOcrText(t);
  
  t = shortLineJoiner(t);
  // Collapse excessive whitespace but preserve paragraph spacing
  t = t.replace(/[\t ]+/g, ' ').replace(/\n{4,}/g, '\n\n\n').trim();
  return t;
}

// Tidies characters and spacing only. Never remove words or lines here: this text is clinical
// source material, and dropping a line or an all-caps phrase can reverse its meaning.
function cleanOcrText(text: string): string {
  if (!text) return text;

  const characterFixes: Array<[RegExp, string]> = [
    [/[\u2010-\u2015\u2212]/g, "-"], // dash variants to hyphen-minus
    [/[\u2018\u2019\u201B\u2032]/g, "'"], // smart single quotes to straight
    [/[\u201C\u201D\u2033]/g, "\""], // smart double quotes to straight
    [/\u2026/g, "..."], // ellipsis to three dots
    [/\u2022/g, "-"], // bullet to dash
    [/[\u2122\u00AE\u00A9]/g, ""], // trademark, registered and copyright symbols
  ];
  for (const [pattern, replacement] of characterFixes) {
    text = text.replace(pattern, replacement);
  }

  return text
    .replace(/\r\n|\r/g, '\n')
    .split('\n')
    .filter(line => !/^\s*[_=*~-]{3,}\s*$/.test(line)) // horizontal rules
    .join('\n')
    .replace(/ +/g, ' ')
    .replace(/\n\s*\n\s*\n+/g, '\n\n')
    .trim();
}

export function normalizeHtmlText(src: string) {
  // Light normalization for HTML text that's already clean from backend
  let t = String(src || '').trim();
  
  // Basic cleanup without heavy processing
  t = t
    // Normalize quotes and dashes
    .replace(/[\u2018\u2019\u201B\u2032]/g, "'") // smart single quotes â†’ straight
    .replace(/[\u201C\u201D\u2033]/g, '"')       // smart double quotes â†’ straight
    .replace(/[\u2010\u2011\u2012\u2013\u2014\u2212]/g, '-') // dashes â†’ hyphen-minus
    // Clean up excessive whitespace but preserve structure
    .replace(/[\t ]+/g, ' ') // normalize spaces
    .replace(/\n{3,}/g, '\n\n') // max 2 newlines
    .trim();
  
  return t;
}
