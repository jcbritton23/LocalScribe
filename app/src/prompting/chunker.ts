// app/src/prompting/chunker.ts
import { approxTokens } from './tokenizer';

// Small worker pool for planning heavy chunk/score tasks
type PlanPayload = {
  input: { byPage?: Record<number, string>; raw?: string };
  sectionInstruction: string;
  instrumentHints?: string[];
  userPins?: string[];
  budgetTokens: number;
};
type ProgressHandler = (nChunks: number) => void;

class WorkerPool {
  private maxWorkers = 2;
  private workers: Worker[] = [];
  private busy: (string | null)[] = []; // job id per worker
  private queue: Array<{
    id: string;
    payload: PlanPayload;
    resolve: (v: { text: string; usedIds: string[]; chunksCount: number }) => void;
    reject: (e: any) => void;
    onProgress?: ProgressHandler;
    signal?: AbortSignal;
    taskKey?: string;
  }> = [];

  private ensureWorker(idx: number) {
    if (this.workers[idx]) return;
    const w = new Worker(new URL('../workers/promptWorker.ts', import.meta.url), { type: 'module' });
    w.onmessage = (ev: MessageEvent<any>) => this.handleMessage(idx, ev.data);
    this.workers[idx] = w;
    this.busy[idx] = null;
  }

  private handleMessage(idx: number, msg: any) {
    const jobId = this.busy[idx];
    if (!jobId) return;
    const job = this.queue.find(j => j.id === jobId);
    if (!job) return;
    if (msg?.type === 'progress') {
      if (msg.phase === 'chunk' && typeof job.onProgress === 'function') {
        try { job.onProgress(msg.value || 0); } catch {}
      }
      return;
    }
    if (msg?.type === 'result') {
      // resolve
      try { job.resolve({ text: msg.pickedText, usedIds: msg.usedIds || [], chunksCount: msg.chunksCount || 0 }); } catch (e) { job.reject(e); }
      this.finishJob(idx, jobId);
      return;
    }
    if (msg?.type === 'cancelled') {
      try { job.reject(new Error('Cancelled')); } catch {}
      this.finishJob(idx, jobId);
      return;
    }
  }

  private finishJob(idx: number, jobId: string) {
    if (this.busy[idx] === jobId) this.busy[idx] = null;
    // remove job from queue
    this.queue = this.queue.filter(j => j.id !== jobId);
    this.schedule();
  }

  private schedule() {
    for (let i = 0; i < this.maxWorkers; i++) {
      this.ensureWorker(i);
      if (this.busy[i]) continue;
      const next = this.queue.find(j => !this.queue.some(k => this.busy.includes(k.id)));
      if (!next) continue;
      // claim this job
      this.busy[i] = next.id;
      // wire abort
      if (next.signal) {
        const workerRef = this.workers[i];
        const abortHandler = () => {
          try { workerRef.postMessage({ type: 'cancel', id: next.id }); } catch {}
        };
        if (next.signal.aborted) abortHandler(); else next.signal.addEventListener('abort', abortHandler, { once: true });
      }
      // post
      this.workers[i].postMessage({ type: 'plan', id: next.id, payload: next.payload });
    }
  }

  plan(payload: PlanPayload, opts: { onProgress?: ProgressHandler; signal?: AbortSignal; taskKey?: string } = {}) {
    const id = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    return new Promise<{ text: string; usedIds: string[]; chunksCount: number }>((resolve, reject) => {
      this.queue.push({ id, payload, resolve, reject, onProgress: opts.onProgress, signal: opts.signal, taskKey: opts.taskKey });
      this.schedule();
    });
  }
}

const pool = new WorkerPool();

export interface Chunk {
  id: string;
  text: string;
  size: number; // approximate tokens
  page?: number;
  heading?: string;
}

export function chunkByStructure(input: { byPage?: Record<number, string>; raw?: string }): Chunk[] {
  const chunks: Chunk[] = [];
  const pushChunk = (text: string, page?: number, heading?: string) => {
    const clean = (text || '').trim();
    if (!clean) return;
    chunks.push({ id: `${chunks.length}`, text: clean, size: approxTokens(clean), page, heading });
  };

  const splitIntoParas = (s: string) => s.split(/\n{2,}/g).map(x => x.trim()).filter(Boolean);
  const maybeSplitLong = (para: string): string[] => {
    const maxTokens = 220; // aim for ~220 tokens per chunk
    const toks = approxTokens(para);
    if (toks <= maxTokens) return [para];
    // split by sentence boundaries
    const sentences = para.split(/(?<=[.!?])\s+/g);
    const out: string[] = [];
    let cur = '';
    for (const s of sentences) {
      if (approxTokens(cur + ' ' + s) > maxTokens && cur) {
        out.push(cur.trim());
        cur = s;
      } else {
        cur = (cur ? cur + ' ' : '') + s;
      }
    }
    if (cur.trim()) out.push(cur.trim());
    return out;
  };

  if (input.byPage && Object.keys(input.byPage).length > 0) {
    const pages = Object.keys(input.byPage).map(n => parseInt(n, 10)).sort((a, b) => a - b);
    for (const pg of pages) {
      const raw = input.byPage[pg] || '';
      const paras = splitIntoParas(raw);
      for (const para of paras) {
        const parts = maybeSplitLong(para);
        for (const part of parts) pushChunk(part, pg, detectHeading(part));
      }
    }
    return reindex(chunks);
  }

  const raw = input.raw || '';
  const paras = splitIntoParas(raw);
  for (const para of paras) {
    const parts = maybeSplitLong(para);
    for (const part of parts) pushChunk(part, undefined, detectHeading(part));
  }
  return reindex(chunks);
}

export function scoreChunks(
  chunks: Chunk[],
  ctx: { sectionInstruction: string; instrumentHints?: string[]; userPins?: string[] }
): Array<Chunk & { score: number }> {
  const keywords = extractKeywords(ctx.sectionInstruction, 24);
  const hints = (ctx.instrumentHints || []).map(s => s.toLowerCase());
  const pins = (ctx.userPins || []).map(s => s.toLowerCase());

  const scored = chunks.map(ch => {
    const txt = ch.text.toLowerCase();
    let score = 0;

    // keyword coverage
    for (const kw of keywords) {
      if (txt.includes(kw)) score += 2;
    }

    // hints boost
    for (const h of hints) {
      if (h && txt.includes(h)) score += 1.5;
    }

    // user pins boost
    for (const p of pins) {
      if (p && txt.includes(p)) score += 2.5;
    }

    // heading presence / structure bonus
    if (ch.heading && ch.heading.length > 0) score += 1;

    // prefer moderate length
    const t = ch.size;
    if (t > 40 && t < 260) score += 1;

    return { ...ch, score };
  });

  return scored.sort((a, b) => b.score - a.score);
}

export function pickTopAndCompress(
  scored: ReturnType<typeof scoreChunks>,
  budgetTokens: number
): { text: string; usedIds: string[] } {
  const used: string[] = [];
  let usedToks = 0;
  const lines: string[] = [];

  for (const ch of scored) {
    if (usedToks + ch.size <= budgetTokens) {
      used.push(ch.id);
      usedToks += ch.size;
      lines.push(renderLine(ch));
    }
    if (usedToks >= budgetTokens) break;
  }

  if (lines.length > 0) return { text: lines.join('\n'), usedIds: used };

  // If nothing fits, create a compact summary from the top few chunks
  const top = scored.slice(0, 3);
  const summaryPieces = top.map(ch => compactSummary(ch.text, Math.max(60, Math.floor(budgetTokens * 2))));
  const text = summaryPieces.map((s, i) => `Summary ${i + 1}: ${s}`).join('\n');
  return { text, usedIds: top.map(ch => ch.id) };
}

function reindex(chs: Chunk[]): Chunk[] {
  return chs.map((c, i) => ({ ...c, id: String(i) }));
}

function detectHeading(text: string): string | undefined {
  const firstLine = (text || '').split('\n')[0]?.trim() || '';
  if (/^#{1,6}\s+/.test(firstLine)) return firstLine.replace(/^#{1,6}\s+/, '').trim();
  if (/^[A-Z][A-Z\s\-]{3,}$/.test(firstLine)) return firstLine;
  return undefined;
}

function extractKeywords(text: string, max = 24): string[] {
  const stop = new Set(['the','and','for','with','that','have','this','from','are','was','were','will','into','about','your','you','our','their','him','her','his','she','they','them','but','not','all','any','can','could','should','would','as','on','in','of','to','a','an']);
  const words = (text || '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter(w => w.length > 2 && !stop.has(w));
  // simple frequency top terms
  const freq = new Map<string, number>();
  for (const w of words) freq.set(w, (freq.get(w) || 0) + 1);
  return Array.from(freq.entries()).sort((a, b) => b[1] - a[1]).slice(0, max).map(([w]) => w);
}

function renderLine(ch: Chunk): string {
  const prefix = ch.page ? `(p.${ch.page})` : '';
  const head = ch.heading ? `[${ch.heading}] ` : '';
  // Keep line reasonably short
  const limitChars = 420;
  const t = ch.text.length > limitChars ? ch.text.slice(0, limitChars - 3) + '…' : ch.text;
  return `${prefix} ${head}${t}`.trim();
}

function compactSummary(text: string, maxTokens: number): string {
  if (approxTokens(text) <= maxTokens) return text;
  // sentence-level truncation
  const sentences = text.split(/(?<=[.!?])\s+/g);
  const out: string[] = [];
  let used = 0;
  for (const s of sentences) {
    const t = approxTokens(s);
    if (used + t > maxTokens) break;
    out.push(s);
    used += t;
  }
  return out.join(' ');
}

// High-level planner that may offload to worker for large inputs
export async function planChunks(
  input: { byPage?: Record<number, string>; raw?: string },
  sectionInstruction: string,
  budgetTokens: number,
  options: { instrumentHints?: string[]; userPins?: string[]; onProgress?: ProgressHandler; signal?: AbortSignal; taskKey?: string } = {}
): Promise<{ text: string; usedIds: string[]; chunksCount: number }> {
  const raw = input.raw || Object.values(input.byPage || {}).join('\n');
  const size = approxTokens(raw || '');
  const THRESHOLD = 2500; // tokens; above this, offload to worker

  if (size > THRESHOLD && typeof Worker !== 'undefined') {
    // Use worker pool
    return pool.plan({ input, sectionInstruction, budgetTokens, instrumentHints: options.instrumentHints, userPins: options.userPins }, { onProgress: options.onProgress, signal: options.signal, taskKey: options.taskKey });
  }

  // Inline fast path
  const chunks = chunkByStructure(input);
  options.onProgress?.(chunks.length);
  const scored = scoreChunks(chunks, { sectionInstruction, instrumentHints: options.instrumentHints, userPins: options.userPins });
  const picked = pickTopAndCompress(scored, budgetTokens);
  return { text: picked.text, usedIds: picked.usedIds, chunksCount: chunks.length };
}
