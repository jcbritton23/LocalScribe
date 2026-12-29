// app/src/prompting/cache.ts
import type { Chunk } from './chunker';

// Lightweight hashing for block cache keys
function djb2(str: string): string {
  let h = 5381 >>> 0;
  for (let i = 0; i < str.length; i++) {
    h = ((h << 5) + h + str.charCodeAt(i)) >>> 0;
  }
  return h.toString(36);
}

type Key = string; // `${attachmentId}:${versionHash}`

interface Entry<T> {
  key: Key;
  value: T;
  size: number; // measured as text length where applicable
  ts: number;
}

class LRU<T> {
  private map = new Map<Key, Entry<T>>();
  private maxEntries: number;
  private maxText: number;
  private totalText = 0;

  constructor(maxEntries = 50, maxText = 2_000_000) {
    this.maxEntries = maxEntries;
    this.maxText = maxText;
  }

  get(key: Key): T | undefined {
    const e = this.map.get(key);
    if (!e) return undefined;
    e.ts = Date.now();
    // refresh LRU order
    this.map.delete(key);
    this.map.set(key, e);
    return e.value;
  }

  set(key: Key, value: T, size: number) {
    const ts = Date.now();
    if (this.map.has(key)) {
      const old = this.map.get(key)!;
      this.totalText -= old.size;
      this.map.delete(key);
    }
    this.map.set(key, { key, value, size, ts });
    this.totalText += size;
    this.trim();
  }

  private trim() {
    while (this.map.size > this.maxEntries || this.totalText > this.maxText) {
      // evict oldest
      let oldestKey: Key | null = null;
      let oldestTs = Infinity;
      for (const [k, e] of this.map.entries()) {
        if (e.ts < oldestTs) { oldestTs = e.ts; oldestKey = k; }
      }
      if (oldestKey === null) break;
      const old = this.map.get(oldestKey)!;
      this.totalText -= old.size;
      this.map.delete(oldestKey);
    }
  }
}

const chunkCache = new LRU<Chunk[]>();
const scoreCache = new LRU<Array<Chunk & { score: number }>>();
const blockCache = new LRU<{ text: string; tokens: number }>();

export function chunksKey(attachmentId: string, versionHash: string) {
  return `${attachmentId}:${versionHash}:chunks`;
}

export function scoreKey(attachmentId: string, versionHash: string, secKey: string) {
  return `${attachmentId}:${versionHash}:score:${secKey}`;
}

export function getCachedChunks(attachmentId: string, versionHash: string): Chunk[] | undefined {
  return chunkCache.get(chunksKey(attachmentId, versionHash));
}

export function putCachedChunks(attachmentId: string, versionHash: string, chunks: Chunk[]) {
  const textSize = chunks.reduce((n, c) => n + (c.text?.length || 0), 0);
  chunkCache.set(chunksKey(attachmentId, versionHash), chunks, textSize);
}

export function getCachedScores(attachmentId: string, versionHash: string, secKey: string): Array<Chunk & { score: number }> | undefined {
  return scoreCache.get(scoreKey(attachmentId, versionHash, secKey));
}

export function putCachedScores(attachmentId: string, versionHash: string, secKey: string, scored: Array<Chunk & { score: number }>) {
  const textSize = scored.reduce((n, c) => n + (c.text?.length || 0), 0);
  scoreCache.set(scoreKey(attachmentId, versionHash, secKey), scored, textSize);
}

// --- Block-level memoization ---
export type BlockName = 'authorNotes' | 'measuresTable' | 'rubricExcerpt' | 'styleCard' | 'phrasebookHints' | 'styleExamples' | 'sectionInstruction';

export function makeBlockKey(
  templateKey: string,
  sectionKey: string,
  block: BlockName,
  inputHashSeed: string,
  cap: number
): string {
  const seed = `${templateKey}|${sectionKey}|${block}|${cap}|${inputHashSeed}`;
  return `blk:${djb2(seed)}`;
}

export function getCachedBlock(key: string): { text: string; tokens: number } | undefined {
  return blockCache.get(key);
}

export function putCachedBlock(key: string, text: string, tokens: number) {
  blockCache.set(key, { text, tokens }, text.length);
}
