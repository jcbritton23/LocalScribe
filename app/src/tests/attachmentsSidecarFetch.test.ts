import { beforeEach, describe, expect, it, vi } from 'vitest';

const { invokeMock } = vi.hoisted(() => ({
  invokeMock: vi.fn(),
}));

vi.mock('@tauri-apps/api/core', () => ({
  invoke: invokeMock,
}));

describe('sidecarFetch auth header behavior', () => {
  beforeEach(() => {
    vi.resetModules();
    invokeMock.mockReset();
    (globalThis as any).fetch = vi.fn(async () => new Response('{}', { status: 200 }));
    if (!(globalThis as any).window) {
      (globalThis as any).window = globalThis as any;
    }
    delete (globalThis as any).window.__TAURI_INTERNALS__;
    delete (globalThis as any).window.__TAURI__;
  });

  it('does not attach sidecar auth header without a tauri bridge', async () => {
    const { sidecarFetch } = await import('../lib/api/attachments');
    await sidecarFetch('/health/heartbeat', { method: 'POST' });

    const fetchMock = (globalThis as any).fetch as ReturnType<typeof vi.fn>;
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [requestUrl, requestInit] = fetchMock.mock.calls[0];
    expect(requestUrl).toBe('http://127.0.0.1:43319/health/heartbeat');
    const headers = new Headers((requestInit as RequestInit).headers);
    expect(headers.has('x-localscribe-sidecar-token')).toBe(false);
  });

  it('attaches sidecar auth header when tauri bridge is available', async () => {
    (globalThis as any).window.__TAURI_INTERNALS__ = {};
    invokeMock.mockResolvedValue('secure-token');

    const { sidecarFetch } = await import('../lib/api/attachments');
    await sidecarFetch('/stt/probe');

    const fetchMock = (globalThis as any).fetch as ReturnType<typeof vi.fn>;
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const requestInit = fetchMock.mock.calls[0][1] as RequestInit;
    const headers = new Headers(requestInit.headers);
    expect(headers.get('x-localscribe-sidecar-token')).toBe('secure-token');
  });

  it('keeps caller supplied sidecar header value', async () => {
    (globalThis as any).window.__TAURI_INTERNALS__ = {};
    invokeMock.mockResolvedValue('secure-token');

    const { sidecarFetch } = await import('../lib/api/attachments');
    await sidecarFetch('/stt/probe', {
      headers: {
        'x-localscribe-sidecar-token': 'override-token',
      },
    });

    const fetchMock = (globalThis as any).fetch as ReturnType<typeof vi.fn>;
    const requestInit = fetchMock.mock.calls[0][1] as RequestInit;
    const headers = new Headers(requestInit.headers);
    expect(headers.get('x-localscribe-sidecar-token')).toBe('override-token');
  });

  it('rejects non-local absolute URLs to avoid sidecar token leakage', async () => {
    (globalThis as any).window.__TAURI_INTERNALS__ = {};
    invokeMock.mockResolvedValue('secure-token');

    const { sidecarFetch } = await import('../lib/api/attachments');
    await expect(sidecarFetch('https://example.com/health')).rejects.toThrow('localhost only');
  });

  it('allows absolute localhost sidecar URLs', async () => {
    (globalThis as any).window.__TAURI_INTERNALS__ = {};
    invokeMock.mockResolvedValue('secure-token');

    const { sidecarFetch } = await import('../lib/api/attachments');
    await sidecarFetch('http://127.0.0.1:43319/stt/probe');

    const fetchMock = (globalThis as any).fetch as ReturnType<typeof vi.fn>;
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][0]).toBe('http://127.0.0.1:43319/stt/probe');
    const requestInit = fetchMock.mock.calls[0][1] as RequestInit;
    const headers = new Headers(requestInit.headers);
    expect(headers.get('x-localscribe-sidecar-token')).toBe('secure-token');
  });

  it('retries transient network failures for fetchPageCount', async () => {
    const fetchMock = vi.fn()
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockResolvedValueOnce(new Response(JSON.stringify({ pages: 3 }), { status: 200 }));
    (globalThis as any).fetch = fetchMock;

    const { fetchPageCount } = await import('../lib/api/attachments');
    const pages = await fetchPageCount('abc-123');

    expect(pages).toBe(3);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('restarts the sidecar after a direct network failure in sidecarFetch', async () => {
    (globalThis as any).window.__TAURI_INTERNALS__ = {};
    invokeMock
      .mockResolvedValueOnce('secure-token')
      .mockResolvedValueOnce(true)
      .mockResolvedValueOnce('secure-token-2');

    const fetchMock = vi.fn()
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockResolvedValueOnce(new Response('{}', { status: 503 }))
      .mockResolvedValueOnce(new Response('{}', { status: 200 }));
    (globalThis as any).fetch = fetchMock;

    const { sidecarFetch } = await import('../lib/api/attachments');
    const response = await sidecarFetch('/attachments/demo/pages/1/text');

    expect(response.ok).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(invokeMock).toHaveBeenCalledWith('get_attachments_sidecar_token');
    expect(invokeMock).toHaveBeenCalledWith('restart_attachments_sidecar');
  });

  it('does not restart the sidecar when network recovery is disabled', async () => {
    (globalThis as any).window.__TAURI_INTERNALS__ = {};
    invokeMock.mockResolvedValue('secure-token');

    const fetchMock = vi.fn()
      .mockRejectedValueOnce(new TypeError('Failed to fetch'));
    (globalThis as any).fetch = fetchMock;

    const { sidecarFetch } = await import('../lib/api/attachments');
    await expect(sidecarFetch('/stt/stream', {
      method: 'POST',
      recoverOnNetworkError: false,
    })).rejects.toThrow('Failed to fetch');

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(invokeMock).toHaveBeenCalledTimes(1);
    expect(invokeMock).not.toHaveBeenCalledWith('restart_attachments_sidecar');
  });

  it('retries transient network failures for fetchTables', async () => {
    const fetchMock = vi.fn()
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({ tables: [{ headers: ['a'], rows: [['1']] }], count: 1, file_type: 'docx' }),
          { status: 200 }
        )
      );
    (globalThis as any).fetch = fetchMock;

    const { fetchTables } = await import('../lib/api/attachments');
    const result = await fetchTables('abc-123');

    expect(result?.count).toBe(1);
    expect(Array.isArray(result?.tables)).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('retries transient network failures for fetchFacts', async () => {
    const fetchMock = vi.fn()
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockResolvedValueOnce(new Response(JSON.stringify({ facts: [] }), { status: 200 }));
    (globalThis as any).fetch = fetchMock;

    const { fetchFacts } = await import('../lib/api/attachments');
    const result = await fetchFacts('abc-123');

    expect(result?.facts).toEqual([]);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('retries transient network failures for fetchPageText', async () => {
    const fetchMock = vi.fn()
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockResolvedValueOnce(new Response(JSON.stringify({ text: 'page text' }), { status: 200 }));
    (globalThis as any).fetch = fetchMock;

    const { fetchPageText } = await import('../lib/api/attachments');
    const result = await fetchPageText('abc-123', 1);

    expect(result?.text).toBe('page text');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});
