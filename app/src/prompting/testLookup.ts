/**
 * Deterministic Test Lookup Utility
 * 
 * Detects test names and aliases in clinical content using fuzzy matching
 * and builds formatted TEST CONTEXT sections for prompt injection.
 */

import testLibraryData from '../data/test_reference_library.json';

export interface TestMetadata {
  name: string;
  aliases: string[];
  description: string;
  indices: Record<string, string>;
  subtests: Record<string, string>;
  scoring?: Record<string, string>;
  /**
   * Optional explicit score types used by the instrument.
   * Prefer this over parsing `scoring` free-text when present.
   */
  scoreTypes?: Array<'standard' | 'tscore' | 'scaled' | 'percentile' | 'raw' | 'custom'>;
}

export interface TestLibrary {
  [category: string]: {
    [testKey: string]: TestMetadata;
  };
}

// Type assertion for JSON import
const testLibrary = testLibraryData as unknown as TestLibrary;

const TEST_LOOKUP_DEBUG = false;
const debugLog = (...args: any[]) => {
  if (TEST_LOOKUP_DEBUG) console.log(...args);
};

export interface DetectedTest {
  testKey: string;
  category: string;
  metadata: TestMetadata;
  matchedPattern: string;
  isFuzzyMatch: boolean;
}

/**
 * Calculate Levenshtein distance between two strings.
 */
function levenshteinDistance(a: string, b: string): number {
  const matrix: number[][] = [];
  const lenA = a.length;
  const lenB = b.length;

  // Initialize matrix
  for (let i = 0; i <= lenA; i++) {
    matrix[i] = [i];
  }
  for (let j = 0; j <= lenB; j++) {
    matrix[0][j] = j;
  }

  // Fill matrix
  for (let i = 1; i <= lenA; i++) {
    for (let j = 1; j <= lenB; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      matrix[i][j] = Math.min(
        matrix[i - 1][j] + 1,        // deletion
        matrix[i][j - 1] + 1,        // insertion
        matrix[i - 1][j - 1] + cost  // substitution
      );
    }
  }

  return matrix[lenA][lenB];
}

/**
 * Calculate similarity between two strings (0-1 scale).
 * Higher values indicate more similarity.
 */
function calculateSimilarity(str1: string, str2: string): number {
  const maxLen = Math.max(str1.length, str2.length);
  if (maxLen === 0) return 1.0;
  
  const distance = levenshteinDistance(str1.toLowerCase(), str2.toLowerCase());
  return 1 - (distance / maxLen);
}

/**
 * Extract all test patterns (keys + aliases) from the library.
 */
function extractTestPatterns(library: TestLibrary): Array<{
  pattern: string;
  testKey: string;
  category: string;
  metadata: TestMetadata;
}> {
  const patterns: Array<{
    pattern: string;
    testKey: string;
    category: string;
    metadata: TestMetadata;
  }> = [];

  const seen = new Set<string>();
  const pushUnique = (
    pattern: string,
    testKey: string,
    category: string,
    metadata: TestMetadata
  ) => {
    const normalized = String(pattern || '').trim();
    if (!normalized) return;
    const key = `${category}::${testKey}::${normalized.toLowerCase()}`;
    if (seen.has(key)) return;
    seen.add(key);
    patterns.push({ pattern: normalized, testKey, category, metadata });
  };

  for (const [category, tests] of Object.entries(library)) {
    if (category === 'meta') continue; // Skip metadata
    
    for (const [testKey, metadata] of Object.entries(tests)) {
      // Add the test key itself
      pushUnique(testKey, testKey, category, metadata);
      
      // Add all aliases
      if (metadata.aliases && Array.isArray(metadata.aliases)) {
        for (const alias of metadata.aliases) {
          pushUnique(alias, testKey, category, metadata);
          const editionless = stripTrailingNumericSuffix(alias);
          if (editionless && editionless.toLowerCase() !== String(alias).trim().toLowerCase()) {
            pushUnique(editionless, testKey, category, metadata);
          }
        }
      }
    }
  }

  return patterns;
}

function escapeRegex(input: string): string {
  return input.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function stripTrailingNumericSuffix(pattern: string): string {
  const trimmed = String(pattern || '').trim();
  if (!trimmed) return '';
  // Example: "SDT-2" -> "SDT", "WISC 5" -> "WISC"
  const stripped = trimmed.replace(/[\s/_-]+\d+[a-zA-Z]?$/i, '').trim();
  if (!stripped || stripped.length < 3) return trimmed;
  return stripped;
}

function buildSeparatorFlexiblePattern(pattern: string): string {
  const parts = String(pattern || '')
    .trim()
    .split(/[^a-zA-Z0-9]+/)
    .filter(Boolean)
    .map(escapeRegex);
  if (parts.length === 0) return '';
  // Treat common separators as equivalent.
  return parts.join('[\\s/_-]*');
}

function findDeterministicExactMatches(
  text: string,
  patterns: Array<{ pattern: string; testKey: string; category: string; metadata: TestMetadata }>
): Array<{ pattern: string; testKey: string; category: string; metadata: TestMetadata; similarity: number }> {
  const matches: Array<{ pattern: string; testKey: string; category: string; metadata: TestMetadata; similarity: number }> = [];
  for (const { pattern, testKey, category, metadata } of patterns) {
    const p = String(pattern || '').trim();
    if (!p) continue;
    const flexible = buildSeparatorFlexiblePattern(p);
    const body = flexible || escapeRegex(p);
    // Use alnum boundaries so punctuation separators can vary.
    const exact = new RegExp(`(?<![A-Za-z0-9])${body}(?![A-Za-z0-9])`, 'i');
    if (exact.test(text)) {
      matches.push({ pattern, testKey, category, metadata, similarity: 1.0 });
    }
  }
  return matches;
}

/**
 * Find fuzzy matches in text using similarity threshold.
 */
function findFuzzyMatches(
  text: string,
  patterns: Array<{ pattern: string; testKey: string; category: string; metadata: TestMetadata }>
): Array<{ pattern: string; testKey: string; category: string; metadata: TestMetadata; similarity: number }> {
  const matches: Array<{ pattern: string; testKey: string; category: string; metadata: TestMetadata; similarity: number }> = [];
  const textLower = text.toLowerCase();
  
  // Use word boundaries for better matching
  const words = textLower.split(/\b/).filter(w => w.trim().length > 0);
  
  // Debug: Track all match attempts
  const debugMatches: Array<{
    pattern: string;
    testKey: string;
    matchType: 'exact' | 'fuzzy';
    matchedWord?: string;
    similarity?: number;
    threshold: number | null;
  }> = [];
  
  // Debug: Track close but non-matching words (similarity > 0.6 but < threshold)
  const debugNearMisses: Array<{
    pattern: string;
    testKey: string;
    word: string;
    similarity: number;
    threshold: number | null;
  }> = [];
  
  debugLog('[TEST LOOKUP DEBUG] Checking against patterns', {
    totalPatterns: patterns.length,
    textWordCount: words.length
  });
  
  for (const { pattern, testKey, category, metadata } of patterns) {
    const patternLower = pattern.toLowerCase();
    const normalizedPattern = patternLower.replace(/[^a-z0-9]/g, '');
    const effectiveLength = normalizedPattern.length || patternLower.length;
    const threshold =
      effectiveLength <= 3
        ? null   // exact-only
        : effectiveLength <= 7
          ? 0.8
          : 0.72;
    
    // Check for exact match (case-insensitive) - must be a whole word (not embedded in another word)
    // Handles any capitalization: "FAS", "fas", "Fas" all match pattern "FAS"
    // Escape special regex characters in the pattern
    const escapedPattern = patternLower.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const wordBoundaryRegex = new RegExp(`\\b${escapedPattern}\\b`, 'i'); // 'i' flag for case-insensitive (redundant here but kept for clarity)
    const exactMatch = wordBoundaryRegex.exec(textLower);
    
    if (exactMatch) {
      const matchIndex = exactMatch.index;
      const context = textLower.substring(Math.max(0, matchIndex - 50), Math.min(textLower.length, matchIndex + patternLower.length + 50));
      debugMatches.push({
        pattern,
        testKey,
        matchType: 'exact',
        similarity: 1.0,
        threshold
      });
      debugLog('[TEST LOOKUP DEBUG] EXACT MATCH:', {
        pattern,
        testKey,
        category,
        context: `...${context}...`
      });
      matches.push({ pattern, testKey, category, metadata, similarity: 1.0 });
      continue;
    }
    
    // Short aliases are exact-only to avoid false positives.
    if (threshold == null) {
      continue;
    }

    // Check fuzzy match against words
    for (const word of words) {
      if (word.length < 3) continue; // Skip very short words
      
      const similarity = calculateSimilarity(word, patternLower);
      
      // Track near misses for debugging
      if (similarity >= 0.6 && similarity < threshold) {
        debugNearMisses.push({
          pattern,
          testKey,
          word,
          similarity,
          threshold
        });
      }
      
      if (similarity >= threshold) {
        // Find context around this word - get all occurrences
        let wordIndex = textLower.indexOf(word);
        const contexts: string[] = [];
        let occurrenceCount = 0;
        while (wordIndex !== -1 && occurrenceCount < 3) {
          const context = textLower.substring(
            Math.max(0, wordIndex - 50), 
            Math.min(textLower.length, wordIndex + word.length + 50)
          );
          contexts.push(context);
          wordIndex = textLower.indexOf(word, wordIndex + 1);
          occurrenceCount++;
        }
        
        debugMatches.push({
          pattern,
          testKey,
          matchType: 'fuzzy',
          matchedWord: word,
          similarity,
          threshold
        });
        
        debugLog('[TEST LOOKUP DEBUG] FUZZY MATCH:', {
          pattern,
          testKey,
          category,
          matchedWord: word,
          similarity: similarity.toFixed(4),
          threshold: threshold.toFixed(2),
          occurrences: occurrenceCount,
          contexts: contexts.map(ctx => `...${ctx}...`)
        });
        
        matches.push({ pattern, testKey, category, metadata, similarity });
        break; // Found a match, move to next pattern
      }
    }
  }
  
  // Summary debug output
  if (debugMatches.length > 0) {
    debugLog('[TEST LOOKUP DEBUG] SUMMARY:', {
      totalMatches: debugMatches.length,
      exactMatches: debugMatches.filter(m => m.matchType === 'exact').length,
      fuzzyMatches: debugMatches.filter(m => m.matchType === 'fuzzy').length,
      matches: debugMatches.map(m => ({
        testKey: m.testKey,
        pattern: m.pattern,
        matchType: m.matchType,
        matchedWord: m.matchedWord,
        similarity: m.similarity?.toFixed(4)
      }))
    });
  } else {
    debugLog('[TEST LOOKUP DEBUG] No matches found');
  }
  
  // Show near misses if there are any (useful for understanding false positives or why matches didn't occur)
  if (debugNearMisses.length > 0) {
    debugLog('[TEST LOOKUP DEBUG] NEAR MISSES (close but below threshold):', {
      count: debugNearMisses.length,
      examples: debugNearMisses.slice(0, 20).map(m => ({
        pattern: m.pattern,
        testKey: m.testKey,
        word: m.word,
        similarity: m.similarity.toFixed(4),
        threshold: m.threshold == null ? 'exact-only' : m.threshold.toFixed(2)
      }))
    });
  }
  
  return matches;
}

/**
 * Detect tests in text using fuzzy matching.
 * Returns unique detected tests (deduplicated by testKey).
 */
export function detectTestsInText(text: string, library: TestLibrary = testLibrary as TestLibrary): DetectedTest[] {
  if (!text || text.trim().length === 0) {
    debugLog('[TEST LOOKUP DEBUG] Empty text input');
    return [];
  }

  debugLog('[TEST LOOKUP DEBUG] Starting detection', {
    textLength: text.length,
    textPreview: text.substring(0, 200) + (text.length > 200 ? '...' : '')
  });

  const patterns = extractTestPatterns(library);
  debugLog('[TEST LOOKUP DEBUG] Extracted patterns', {
    totalPatterns: patterns.length,
    uniqueTestKeys: new Set(patterns.map(p => p.testKey)).size
  });

  const deterministicExact = findDeterministicExactMatches(text, patterns);
  const fuzzyMatches = findFuzzyMatches(text, patterns);
  const matches = [...deterministicExact, ...fuzzyMatches];
  
  // Deduplicate by testKey, keeping the best match (highest similarity, then exact match)
  const detectedMap = new Map<string, DetectedTest>();
  
  for (const match of matches) {
    const existing = detectedMap.get(match.testKey);
    
    if (!existing) {
      detectedMap.set(match.testKey, {
        testKey: match.testKey,
        category: match.category,
        metadata: match.metadata,
        matchedPattern: match.pattern,
        isFuzzyMatch: match.similarity < 1.0
      });
    } else {
      // Prefer exact matches over fuzzy, and higher similarity over lower
      if (
        match.similarity === 1.0 && existing.isFuzzyMatch ||
        (match.similarity > 0.95 && existing.isFuzzyMatch && match.similarity > 0.95)
      ) {
        detectedMap.set(match.testKey, {
          testKey: match.testKey,
          category: match.category,
          metadata: match.metadata,
          matchedPattern: match.pattern,
          isFuzzyMatch: match.similarity < 1.0
        });
      }
    }
  }
  
  const detectedTests = Array.from(detectedMap.values());
  
  debugLog('[TEST LOOKUP DEBUG] Final detected tests', {
    count: detectedTests.length,
    tests: detectedTests.map(t => ({
      testKey: t.testKey,
      category: t.category,
      matchedPattern: t.matchedPattern,
      isFuzzyMatch: t.isFuzzyMatch
    }))
  });
  
  return detectedTests;
}

/**
 * Score interpretation guide sections.
 */
const SCORE_INTERPRETATION_GUIDES = {
  standard: `## Standard Scores (Mean=100, SD=15)
Used by: WAIS, WISC, most IQ tests, FSIQ, Index scores
| Range | Descriptor |
|-------|------------|
| 130+ | Very Superior |
| 120-129 | Superior |
| 110-119 | High Average |
| 90-109 | Average |
| 80-89 | Low Average |
| 70-79 | Borderline |
| <70 | Extremely Low |`,

  tscore: `## T-Scores (Mean=50, SD=10)
Used by: MMPI, BASC, PAI, most behavior rating scales
| Range | Descriptor |
|-------|------------|
| 70+ | Very Elevated / Clinically Significant |
| 60-69 | Elevated / At-Risk |
| 40-59 | Average |
| 30-39 | Low |
| <30 | Very Low |`,

  scaled: `## Scaled Scores (Mean=10, SD=3)
Used by: WAIS/WISC subtests, NEPSY-II
| Range | Descriptor |
|-------|------------|
| 16+ | Very Superior |
| 13-15 | Superior |
| 8-12 | Average |
| 5-7 | Low Average |
| 1-4 | Extremely Low |`,

  percentile: `## Percentiles
| Range | Descriptor |
|-------|------------|
| 98+ | Very Superior |
| 91-97 | Superior |
| 75-90 | High Average |
| 25-74 | Average |
| 9-24 | Low Average |
| 2-8 | Borderline |
| <2 | Extremely Low |`
  ,
  raw: `## Raw / Cut Scores
Raw scores and pass/fail cutoffs are measure-specific; interpret using the instrument’s published scoring rules and cut points.`,
  custom: `## Measure-Specific Scoring
Some measures use measure-specific or system-specific scoring (e.g., algorithm totals, qualitative coding); interpret using the instrument’s published guidelines.`
};

/**
 * Deterministic fallback: detect explicit score-type markers in free text.
 * Used only when detected tests do not provide explicit `scoreTypes`.
 */
function detectExplicitScoreTypesFromText(text: string | undefined): Set<string> {
  const scoreTypes = new Set<string>();

  const scoringText = (text || '').toLowerCase();
  if (!scoringText.trim()) return scoreTypes;

  // T-scores: explicit labels or compact notation (e.g., "T=38")
  if (
    /\bt[\s-]?score\b/.test(scoringText) ||
    /\bt\s*[:=]\s*-?\d/.test(scoringText)
  ) {
    scoreTypes.add('tscore');
  }

  // Standard scores: explicit labels
  if (/\bstandard\s*score(s)?\b/.test(scoringText) || /\bss\s*[:=]\s*-?\d/.test(scoringText)) {
    scoreTypes.add('standard');
  }

  // Scaled scores: explicit labels
  if (/\bscaled\s*score(s)?\b/.test(scoringText)) {
    scoreTypes.add('scaled');
  }

  // Percentiles: explicit labels
  if (/\bpercentile(\s*rank)?\b/.test(scoringText) || /%ile\b/.test(scoringText)) {
    scoreTypes.add('percentile');
  }

  // Raw/custom: explicit labels
  if (/\braw\s*score(s)?\b/.test(scoringText)) {
    scoreTypes.add('raw');
  }
  if (/\b(custom|measure[-\s]?specific)\b/.test(scoringText)) {
    scoreTypes.add('custom');
  }

  return scoreTypes;
}

/**
 * Build formatted TEST CONTEXT section from detected tests.
 */
export function buildTestContextSection(
  detectedTests: DetectedTest[],
  options?: { fallbackText?: string }
): string {
  if (detectedTests.length === 0) {
    return '';
  }

  const parts: string[] = [];
  parts.push('# TEST CONTEXT (informational only)\n');
  parts.push('Informational only: do not infer or add any scores/subtests beyond user-provided content.\n\n');

  // Collect all score types used across all detected tests
  const allScoreTypes = new Set<string>();
  
  for (const test of detectedTests) {
    const explicit = test.metadata.scoreTypes || [];
    explicit.forEach(type => allScoreTypes.add(type));
  }

  // Fallback only when no detected test contributed explicit score types.
  // This covers cases where clinical input has score-type labels but the mapped test
  // metadata is missing scoreTypes.
  if (allScoreTypes.size === 0 && options?.fallbackText) {
    detectExplicitScoreTypesFromText(options.fallbackText).forEach(type => allScoreTypes.add(type));
  }

  // Add score interpretation guide if any score types were detected
  if (allScoreTypes.size > 0) {
    parts.push('# SCORE INTERPRETATION GUIDE\n');
    if (allScoreTypes.has('standard')) {
      parts.push(SCORE_INTERPRETATION_GUIDES.standard);
      parts.push('\n');
    }
    if (allScoreTypes.has('tscore')) {
      parts.push(SCORE_INTERPRETATION_GUIDES.tscore);
      parts.push('\n');
    }
    if (allScoreTypes.has('scaled')) {
      parts.push(SCORE_INTERPRETATION_GUIDES.scaled);
      parts.push('\n');
    }
    if (allScoreTypes.has('percentile')) {
      parts.push(SCORE_INTERPRETATION_GUIDES.percentile);
      parts.push('\n');
    }
    if (allScoreTypes.has('raw')) {
      parts.push(SCORE_INTERPRETATION_GUIDES.raw);
      parts.push('\n');
    }
    if (allScoreTypes.has('custom')) {
      parts.push(SCORE_INTERPRETATION_GUIDES.custom);
      parts.push('\n');
    }
  }

  // Add test-specific information
  for (const test of detectedTests) {
    parts.push(`\n## ${test.metadata.name}\n`);
    
    if (test.metadata.description) {
      parts.push(`Description: ${test.metadata.description}\n`);
    }
    
    if (test.metadata.scoring) {
      const scoringEntries = Object.entries(test.metadata.scoring)
        .map(([key, value]) => `  - ${key}: ${value}`)
        .join('\n');
      parts.push(`Scoring:\n${scoringEntries}\n`);
    }
    
    if (test.metadata.indices && Object.keys(test.metadata.indices).length > 0) {
      const indexEntries = Object.entries(test.metadata.indices)
        .map(([key, value]) => `  - ${key}: ${value}`)
        .join('\n');
      parts.push(`Indices:\n${indexEntries}\n`);
    }
    
    if (test.metadata.subtests && Object.keys(test.metadata.subtests).length > 0) {
      const subtestEntries = Object.entries(test.metadata.subtests)
        .map(([key, value]) => `  - ${key}: ${value}`)
        .join('\n');
      parts.push(`Subtests:\n${subtestEntries}\n`);
    }
  }

  return parts.join('');
}


