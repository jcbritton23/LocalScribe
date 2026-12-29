import { detectTestsInText, buildTestContextSection } from './testLookup';
import { loadTerminologyLibrary, type TerminologyEntry } from '../services/referenceLibrariesService';
import { loadEffectivePsychTestsLibrary } from '../services/psychTestsLibraryService';

function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function trimText(value: string | undefined | null): string {
  return String(value || '').trim();
}

function endsWithTerminalPunctuation(value: string): boolean {
  return /[.!?]$/.test(value.trim());
}

export function formatTerminologyEntryForDefinitions(entry: TerminologyEntry, matchedText?: string): string {
  const canonical = trimText(entry.canonical);
  const definition = trimText(entry.definition);
  const label = trimText(matchedText);
  if (!canonical) return '';

  if (definition) {
    const canonicalSentence = endsWithTerminalPunctuation(canonical) ? canonical : `${canonical}.`;
    if (label && label.toLowerCase() !== canonical.toLowerCase()) {
      return `${label} = ${canonicalSentence} ${definition}`.trim();
    }
    return `${canonicalSentence} ${definition}`.trim();
  }

  if (!label) return '';
  return `${label} = ${canonical}`;
}

function buildAliasRegex(alias: string): RegExp {
  const escaped = escapeRegex(alias.trim());
  // Use lookarounds instead of \b so aliases like "w/" or "r/t" match.
  // Rule: alias must not be immediately preceded/followed by a word character.
  return new RegExp(`(?<!\\w)${escaped}(?!\\w)`, 'i');
}

type AliasMatch = {
  entry: TerminologyEntry;
  matchedText: string;
  start: number;
  end: number;
};

function findAllAliasMatches(input: string, entry: TerminologyEntry): AliasMatch[] {
  const matches: AliasMatch[] = [];
  const aliases = (entry.aliases || []).map(a => String(a || '').trim()).filter(Boolean);
  for (const alias of aliases) {
    const re = buildAliasRegex(alias);
    // Find all matches in a case-insensitive way.
    // Use a global regex over the same pattern.
    const global = new RegExp(re.source, 'gi');
    let m: RegExpExecArray | null;
    while ((m = global.exec(input)) !== null) {
      matches.push({
        entry,
        matchedText: alias,
        start: m.index,
        end: m.index + m[0].length
      });

      // Avoid infinite loops on zero-length matches (shouldn't happen here, but keep safe)
      if (m.index === global.lastIndex) global.lastIndex++;
    }
  }

  const definition = trimText(entry.definition);
  const canonical = trimText(entry.canonical);
  if (definition && canonical) {
    const re = buildAliasRegex(canonical);
    const global = new RegExp(re.source, 'gi');
    let m: RegExpExecArray | null;
    while ((m = global.exec(input)) !== null) {
      matches.push({
        entry,
        matchedText: canonical,
        start: m.index,
        end: m.index + m[0].length
      });

      if (m.index === global.lastIndex) global.lastIndex++;
    }
  }

  return matches;
}

function resolveOverlapsLongestWins(all: AliasMatch[]): AliasMatch[] {
  if (all.length === 0) return [];

  // Sort primarily by start position, and for ties pick the longer alias first.
  const sorted = [...all].sort((a, b) => {
    if (a.start !== b.start) return a.start - b.start;
    const lenA = a.end - a.start;
    const lenB = b.end - b.start;
    return lenB - lenA;
  });

  const chosen: AliasMatch[] = [];
  for (const m of sorted) {
    const last = chosen[chosen.length - 1];
    if (!last) {
      chosen.push(m);
      continue;
    }

    // No overlap
    if (m.start >= last.end) {
      chosen.push(m);
      continue;
    }

    // Overlap: keep the longer match (and if equal, keep the earlier one which is already chosen)
    const lastLen = last.end - last.start;
    const mLen = m.end - m.start;
    if (mLen > lastLen) {
      chosen[chosen.length - 1] = m;
    }
  }

  return chosen;
}

export interface BuiltDefinitions {
  definitionsText: string;
  matchedTerminologyIds: string[];
  matchedTestKeys: string[];
}

interface DefinitionsOptions {
  includePsychTests?: boolean;
}

/**
 * Build a # DEFINITIONS block from clinical text.
 *
 * Note: test detection depends on test names being present somewhere in the input.
 * Callers may pass additionalText (e.g., measures text) so score interpretation
 * guides and test context are injected even when the shorthand omits test names.
 */
export async function buildDefinitionsBlockFromText(
  text: string,
  additionalText?: string,
  options?: DefinitionsOptions
): Promise<BuiltDefinitions> {
  const input = [text || '', additionalText || ''].join('\n\n').trim();
  if (!input) {
    return { definitionsText: '', matchedTerminologyIds: [], matchedTestKeys: [] };
  }

  const terminologyLibrary = await loadTerminologyLibrary();
  const entries: TerminologyEntry[] = terminologyLibrary.terminology || [];

  // 1) Gather all alias matches across all entries
  const allMatches: AliasMatch[] = [];
  for (const entry of entries) {
    if (!entry?.id) continue;
    allMatches.push(...findAllAliasMatches(input, entry));
  }

  // 2) Resolve overlaps in the input: longest alias wins (per match span)
  const chosenMatches = resolveOverlapsLongestWins(allMatches);

  // 3) Dedupe per entry: pick the longest alias that matched for that entry (label)
  const bestMatchByEntryId = new Map<string, AliasMatch>();
  for (const m of chosenMatches) {
    const prev = bestMatchByEntryId.get(m.entry.id);
    if (!prev) {
      bestMatchByEntryId.set(m.entry.id, m);
      continue;
    }
    const prevLen = prev.end - prev.start;
    const mLen = m.end - m.start;
    if (mLen > prevLen) bestMatchByEntryId.set(m.entry.id, m);
  }

  const matchedTerminology = Array.from(bestMatchByEntryId.values());

  const terminologyLines = matchedTerminology
    .map(m => {
      return formatTerminologyEntryForDefinitions(m.entry, m.matchedText);
    })
    .filter(Boolean);

  const includePsychTests = options?.includePsychTests !== false;
  const detectedTests = includePsychTests
    ? detectTestsInText(input, await loadEffectivePsychTestsLibrary())
    : [];
  const testContext = includePsychTests
    ? buildTestContextSection(detectedTests, { fallbackText: input }).trim()
    : '';

  const bodyParts: string[] = [];
  if (terminologyLines.length > 0) bodyParts.push(terminologyLines.join('\n'));
  if (testContext) bodyParts.push(testContext);

  if (bodyParts.length === 0) {
    return {
      definitionsText: '',
      matchedTerminologyIds: [],
      matchedTestKeys: []
    };
  }

  const definitionsText = `# DEFINITIONS\n\n${bodyParts.join('\n\n')}`;

  return {
    definitionsText,
    matchedTerminologyIds: matchedTerminology.map(m => m.entry.id),
    matchedTestKeys: detectedTests.map(t => t.testKey)
  };
}
