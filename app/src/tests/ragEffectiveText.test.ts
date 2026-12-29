import { beforeEach, describe, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => ({
  indexAttachmentForRag: vi.fn(),
  retrieveRagContext: vi.fn(),
  getRagStatus: vi.fn(),
}));
vi.mock('../lib/api/rag', async (orig) => ({ ...(await orig<typeof import('../lib/api/rag')>()), ...api }));

import { RagEmbeddingModelMissingError } from '../lib/api/rag';
import { buildAttachmentContext, buildEffectiveAttachmentPages } from '../prompting/attachmentsContextBuilder';
import { getTwoQueryRagForAttachments } from '../prompting/sectionOrchestrator';

function att(over: Record<string, any> = {}) {
  return {
    id: 'a1', name: 'report.pdf', type: 'pdf', includeInContext: true, useWith: 'All Templates',
    text: { byPage: { 1: 'Total Score: 28 on retest.', 2: 'ZEBRAQUARTZ collateral incident.', 3: 'Plan: weekly sessions.' }, charCount: 80 },
    excludedPages: [] as number[],
    ...over,
  };
}
const TEMPLATE = { name: 'SOAP Note', sections: [{ key: 'content', title: 'Note' }] };
const plan = (attachments: any[]) => ({ noteId: 'n1', attachments, forceIndexScope: 'note' as const });

let events: any[] = [];
beforeEach(() => {
  for (const f of Object.values(api)) f.mockReset();
  events = [];
  const target = new EventTarget();
  (globalThis as any).window = Object.assign(target, {});
  target.addEventListener('rag-attachments-skipped', (e) => events.push((e as CustomEvent).detail));
  api.indexAttachmentForRag.mockResolvedValue({ rag_ready: true, chunks: 3, tokens: 10, text_hash: 'h1' });
  api.retrieveRagContext.mockResolvedValue({ chunks: [{ text: 'x', score: 1, chunk_id: '0' }], total_tokens: 1, retrieval_time_s: 0, section_key: 's' });
  api.getRagStatus.mockResolvedValue({ rag_ready: true, chunks: 3, tokens: 10, status: 'completed' });
});

describe('effective pages: same source as the prompt text', () => {
  it('drops excluded pages and uses the corrected text', () => {
    const pages = buildEffectiveAttachmentPages(att({ excludedPages: [2] }));
    expect(Object.keys(pages).map(Number)).toEqual([1, 3]);
    expect(JSON.stringify(pages)).not.toContain('ZEBRAQUARTZ');
    expect(pages[1]).toContain('Total Score: 28');
  });

  it('matches what buildAttachmentContext puts in the prompt, page for page', () => {
    const a = att({ excludedPages: [2] });
    const pages = buildEffectiveAttachmentPages(a);
    const ctx = buildAttachmentContext([a as any], { templateKey: 'SOAP Note' });
    for (const [n, text] of Object.entries(pages)) expect(ctx.content).toContain(`[Page ${n}]\n${text}`);
    expect(ctx.content).not.toContain('ZEBRAQUARTZ');
  });
});

describe('Smart Retrieval sends the effective text and never reuses a stale index', () => {
  it('sends exactly the effective pages in the index request', async () => {
    await getTwoQueryRagForAttachments(['a1'], TEMPLATE, false, plan([att({ excludedPages: [2] })]));
    expect(api.indexAttachmentForRag).toHaveBeenCalledTimes(1);
    const [, opts] = api.indexAttachmentForRag.mock.calls[0];
    expect(Object.keys(opts.pages).map(Number)).toEqual([1, 3]);
    expect(JSON.stringify(opts.pages)).not.toContain('ZEBRAQUARTZ');
  });

  it('indexes again after an exclusion, an edit and a re-inclusion, even though the server already reports ready', async () => {
    const a = att();
    await getTwoQueryRagForAttachments(['a1'], TEMPLATE, false, plan([a]));
    a.excludedPages = [2];
    await getTwoQueryRagForAttachments(['a1'], TEMPLATE, false, plan([a]));
    a.text.byPage[1] = 'Total Score: 29 on retest.';
    await getTwoQueryRagForAttachments(['a1'], TEMPLATE, false, plan([a]));
    a.excludedPages = [];
    await getTwoQueryRagForAttachments(['a1'], TEMPLATE, false, plan([a]));
    expect(api.indexAttachmentForRag).toHaveBeenCalledTimes(4);
    const sent = api.indexAttachmentForRag.mock.calls.map((c) => JSON.stringify(c[1].pages));
    expect(sent[1]).not.toContain('ZEBRAQUARTZ');
    expect(sent[2]).toContain('Score: 29');
    expect(sent[3]).toContain('ZEBRAQUARTZ');
    expect(api.getRagStatus).not.toHaveBeenCalledWith('a1');
  });

  it('retrieves only with the hash of the text just indexed', async () => {
    await getTwoQueryRagForAttachments(['a1'], TEMPLATE, false, plan([att()]));
    expect(api.retrieveRagContext).toHaveBeenCalled();
    for (const call of api.retrieveRagContext.mock.calls) expect(call[5]).toBe('h1');
  });

  it('does not retrieve when a current index cannot be confirmed', async () => {
    api.indexAttachmentForRag.mockResolvedValue({ rag_ready: true, chunks: 3, tokens: 10 }); // no hash
    const out = await getTwoQueryRagForAttachments(['a1'], TEMPLATE, false, plan([att()]));
    expect(api.retrieveRagContext).not.toHaveBeenCalled();
    expect(out).toEqual({ summary: [], detailed: [] });
    api.indexAttachmentForRag.mockRejectedValue(new Error('boom'));
    await getTwoQueryRagForAttachments(['a1'], TEMPLATE, false, plan([att()]));
    expect(api.retrieveRagContext).not.toHaveBeenCalled();
  });

  it('retrieves nothing from an attachment whose pages are all excluded or that the app cannot describe', async () => {
    api.indexAttachmentForRag.mockResolvedValue({ rag_ready: false, chunks: 0, tokens: 0, reason: 'no_text', text_hash: 'h0' });
    await getTwoQueryRagForAttachments(['a1'], TEMPLATE, false, plan([att({ excludedPages: [1, 2, 3] })]));
    expect(api.retrieveRagContext).not.toHaveBeenCalled();
    await getTwoQueryRagForAttachments(['unknown'], TEMPLATE, false, plan([att()]));
    expect(api.indexAttachmentForRag).toHaveBeenCalledTimes(1); // unknown id: nothing was even sent
    expect(api.retrieveRagContext).not.toHaveBeenCalled();
  });
});

describe('missing document search model', () => {
  beforeEach(() => { api.indexAttachmentForRag.mockRejectedValue(new RagEmbeddingModelMissingError()); });

  it('falls back without retrying or polling, and reports it', async () => {
    const out = await getTwoQueryRagForAttachments(['a1', 'a2'], TEMPLATE, false,
      plan([att(), att({ id: 'a2', name: 'b.pdf' })]));
    expect(out).toEqual({ summary: [], detailed: [] });
    expect(api.indexAttachmentForRag).toHaveBeenCalledTimes(1); // second attachment is not even tried
    expect(api.getRagStatus).not.toHaveBeenCalled();
    expect(api.retrieveRagContext).not.toHaveBeenCalled();
    expect(events).toHaveLength(1);
    expect(events[0].embeddingModelMissing).toBe(true);
  });
});

describe('what the clinician is told about long attachments', () => {
  const big = att({ text: { byPage: { 1: 'word '.repeat(120000) }, charCount: 600000 } });
  it('says the beginning was used when retrieval was not used', () => {
    const ctx = buildAttachmentContext([big as any], { templateKey: 'SOAP Note' });
    expect(ctx.summary).toMatch(/beginning/i);
    expect(ctx.summary).not.toMatch(/most relevant/i);
  });
  it('only claims the most relevant parts when retrieval supplied them', () => {
    const ctx = buildAttachmentContext([big as any], { templateKey: 'SOAP Note', retrievalUsed: true });
    expect(ctx.summary).toMatch(/most relevant/i);
  });
});
