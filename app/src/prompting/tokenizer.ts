/**
 * Fast approximate token counting for prompt budgeting.
 * Uses conservative heuristics so local prompt assembly stays below runtime limits.
 */

/**
 * Approximates token count for a given string.
 * Uses a conservative character-based heuristic for OCR-heavy and markdown-rich input.
 *
 * This is a fast approximation suitable for budgeting, not exact counting.
 * Typical accuracy: ±15-20% for English text.
 *
 * @param s Input string to count tokens for
 * @returns Approximate token count
 */
const _tokCache = new Map<string, number>();

export function approxTokens(s: string): number {
  if (!s || s.trim().length === 0) {
    return 0;
  }

  const key = s.length < 4096 ? s : s.slice(0, 1024) + '…' + s.length;
  const cached = _tokCache.get(key);
  if (cached !== undefined) return cached;

  // Char-based estimate is intentionally conservative because OCR-heavy clinical text,
  // markdown tables, bullets, and punctuation tokenize denser than plain prose.
  let tokens = s.length / 2;

  // Add a small penalty for numeric-heavy content and markdown tables.
  const numberCount = (s.match(/\d+/g) || []).length;
  const pipeCount = (s.match(/\|/g) || []).length;
  tokens += numberCount * 0.35;
  tokens += pipeCount * 0.2;

  // Round to nearest integer
  const out = Math.round(tokens);
  // Tiny LRU behavior: cap cache size
  if (_tokCache.size > 2000) {
    _tokCache.clear();
  }
  _tokCache.set(key, out);
  return out;
}

/**
 * Calculates token budget utilization percentage.
 * Useful for monitoring prompt size against limits.
 *
 * @param used Current token usage
 * @param budget Total token budget
 * @returns Utilization percentage (0-100)
 */
export function calculateUtilization(used: number, budget: number): number {
  if (budget <= 0) return 0;
  return Math.min(100, (used / budget) * 100);
}

/**
 * Checks if token usage exceeds budget.
 *
 * @param used Current token usage
 * @param budget Total token budget
 * @returns True if over budget
 */
export function isOverBudget(used: number, budget: number): boolean {
  return used > budget;
}

/**
 * Gets recommended truncation length to fit within budget.
 * This is a rough estimate for content trimming.
 *
 * @param text Text to potentially truncate
 * @param budget Target token budget
 * @returns Recommended character length
 */
export function getTruncationLength(text: string, budget: number): number {
  const currentTokens = approxTokens(text);
  if (currentTokens <= budget) {
    return text.length;
  }

  // Estimate character reduction needed
  const reductionRatio = budget / currentTokens;
  return Math.floor(text.length * reductionRatio);
}
