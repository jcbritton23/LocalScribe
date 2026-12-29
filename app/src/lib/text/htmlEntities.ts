const NAMED_ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  ensp: ' ',
  emsp: ' ',
  thinsp: ' ',
  ndash: '–',
  mdash: '—',
  lsquo: '‘',
  rsquo: '’',
  ldquo: '“',
  rdquo: '”',
  hellip: '…',
  middot: '·',
  bull: '•',
  copy: '©',
  reg: '®',
  trade: '™',
  laquo: '«',
  raquo: '»'
};

function decodeSingleEntity(entity: string): string | null {
  if (!entity) return null;

  if (entity.startsWith('#x') || entity.startsWith('#X')) {
    const codePoint = Number.parseInt(entity.slice(2), 16);
    return Number.isFinite(codePoint) ? String.fromCodePoint(codePoint) : null;
  }

  if (entity.startsWith('#')) {
    const codePoint = Number.parseInt(entity.slice(1), 10);
    return Number.isFinite(codePoint) ? String.fromCodePoint(codePoint) : null;
  }

  return NAMED_ENTITIES[entity.toLowerCase()] ?? null;
}

export function repairMalformedEntityFragments(text: string): string {
  if (!text || !text.includes('&')) return text;

  return text
    .replace(
      /&\s+(#x[0-9a-fA-F]+|#\d+|[a-zA-Z][a-zA-Z0-9]+)\s*;/g,
      '&$1;'
    )
    .replace(
      /&\s+(#x[0-9a-fA-F]+|#\d+|[a-zA-Z][a-zA-Z0-9]+)(?=($|[\s<>"')\]}:,.!?-]))/g,
      '&$1;'
    )
    .replace(
      /&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z][a-zA-Z0-9]+)(?=($|[\s<>"')\]}:,.!?-]))/g,
      '&$1;'
    );
}

export function decodeHtmlEntities(text: string): string {
  if (!text || !text.includes('&')) return text;
  let decoded = text;
  for (let i = 0; i < 3; i += 1) {
    const next = decoded.replace(/&([a-zA-Z]+|#\d+|#x[0-9a-fA-F]+);/g, (match, entity: string) => {
      const value = decodeSingleEntity(entity);
      return value ?? match;
    });
    if (next === decoded) break;
    decoded = next;
  }
  return decoded;
}
