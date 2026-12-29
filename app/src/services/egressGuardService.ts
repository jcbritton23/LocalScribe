import { getInternetAccessState } from './internetAccessGuard';
import { logger } from '../lib/logger';
import { usageStore } from '../stores/usageStore';

type GuardTarget = 'fetch' | 'xhr' | 'websocket' | 'window.open' | 'anchor';

interface EgressAttempt {
  target: GuardTarget;
  url: string;
}

class EgressGuardService {
  private installed = false;
  private originalFetch: typeof window.fetch | null = null;
  private originalOpen: typeof window.open | null = null;
  private originalXhrOpen: typeof XMLHttpRequest.prototype.open | null = null;
  private originalWs: typeof window.WebSocket | null = null;
  private blockedCount = 0;
  private allowedCount = 0;
  private removeAnchorListener: (() => void) | null = null;

  private isPrivateIpv4Host(hostname: string): boolean {
    if (/^10\./.test(hostname)) return true;
    if (/^192\.168\./.test(hostname)) return true;
    const m = hostname.match(/^172\.(\d{1,3})\./);
    if (m) {
      const second = Number(m[1]);
      return second >= 16 && second <= 31;
    }
    return false;
  }

  private isLocalHost(hostname: string): boolean {
    return hostname === 'localhost'
      || hostname === 'ipc.localhost'
      || hostname.endsWith('.localhost')
      || hostname === '127.0.0.1'
      || hostname === '::1'
      || this.isPrivateIpv4Host(hostname);
  }

  private resolveUrl(input: string | URL): URL | null {
    try {
      if (typeof input === 'string') {
        return new URL(input, window.location.href);
      }
      return input;
    } catch {
      return null;
    }
  }

  private shouldBlock(url: URL | null): boolean {
    if (!url) return false;

    // Only enforce egress blocking in activity-driven airgap mode.
    if (!getInternetAccessState().activityAirgapActive) return false;

    if (url.protocol === 'mailto:') return true;
    if (url.protocol !== 'http:' && url.protocol !== 'https:' && url.protocol !== 'ws:' && url.protocol !== 'wss:') {
      return false;
    }
    return !this.isLocalHost(url.hostname);
  }

  private recordAttempt(attempt: EgressAttempt, blocked: boolean): void {
    if (blocked) {
      this.blockedCount += 1;
      usageStore.recordNetworkEvent({ at: Date.now(), event: 'blocked' });
      logger.audit('PROOF', 'External egress blocked by airgap mode', {
        target: attempt.target,
        url: attempt.url,
        blockedCount: this.blockedCount
      });
      return;
    }

    this.allowedCount += 1;
    usageStore.recordNetworkEvent({ at: Date.now(), event: 'allowed' });
  }

  install(): void {
    if (this.installed) return;
    this.installed = true;

    this.originalFetch = window.fetch.bind(window);
    window.fetch = (async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      const requestUrl = (() => {
        if (typeof input === 'string' || input instanceof URL) return String(input);
        return input.url;
      })();
      const resolved = this.resolveUrl(typeof input === 'string' || input instanceof URL ? input : input.url);
      const blocked = this.shouldBlock(resolved);
      this.recordAttempt({ target: 'fetch', url: requestUrl }, blocked);
      if (blocked) {
        throw new Error(`Blocked by airgap egress guard: ${requestUrl}`);
      }
      return this.originalFetch!(input as any, init);
    }) as typeof window.fetch;

    this.originalOpen = window.open.bind(window);
    window.open = ((url?: string | URL, target?: string, features?: string): Window | null => {
      const resolved = this.resolveUrl(url ? String(url) : '');
      const blocked = this.shouldBlock(resolved);
      this.recordAttempt({ target: 'window.open', url: url ? String(url) : '' }, blocked);
      if (blocked) return null;
      return this.originalOpen!(url as any, target, features);
    }) as typeof window.open;

    this.originalXhrOpen = XMLHttpRequest.prototype.open;
    const service = this;
    XMLHttpRequest.prototype.open = function (
      method: string,
      url: string | URL,
      asyncFlag?: boolean,
      username?: string | null,
      password?: string | null
    ): void {
      const resolved = service.resolveUrl(typeof url === 'string' ? url : String(url));
      const blocked = service.shouldBlock(resolved);
      service.recordAttempt({ target: 'xhr', url: String(url) }, blocked);
      if (blocked) {
        throw new Error(`Blocked by airgap egress guard: ${String(url)}`);
      }
      service.originalXhrOpen!.call(this, method, url as any, asyncFlag as any, username as any, password as any);
    };

    this.originalWs = window.WebSocket;
    const OriginalWebSocket = this.originalWs;
    (window as any).WebSocket = function(url: string | URL, protocols?: string | string[]) {
      const resolved = service.resolveUrl(typeof url === 'string' ? url : String(url));
      const blocked = service.shouldBlock(resolved);
      service.recordAttempt({ target: 'websocket', url: String(url) }, blocked);
      if (blocked) {
        throw new Error(`Blocked by airgap egress guard: ${String(url)}`);
      }
      return protocols ? new OriginalWebSocket(url, protocols) : new OriginalWebSocket(url);
    };
    // Preserve static readyState constants expected by app code.
    (window as any).WebSocket.CONNECTING = OriginalWebSocket.CONNECTING;
    (window as any).WebSocket.OPEN = OriginalWebSocket.OPEN;
    (window as any).WebSocket.CLOSING = OriginalWebSocket.CLOSING;
    (window as any).WebSocket.CLOSED = OriginalWebSocket.CLOSED;
    (window as any).WebSocket.prototype = OriginalWebSocket.prototype;

    const anchorHandler = (ev: MouseEvent) => {
      const target = ev.target as HTMLElement | null;
      const anchor = target?.closest?.('a[href]') as HTMLAnchorElement | null;
      if (!anchor) return;
      const href = anchor.getAttribute('href') || '';
      const resolved = this.resolveUrl(anchor.href || href);
      const blocked = this.shouldBlock(resolved);
      this.recordAttempt({ target: 'anchor', url: anchor.href || href }, blocked);
      if (blocked) {
        ev.preventDefault();
        ev.stopPropagation();
      }
    };
    document.addEventListener('click', anchorHandler, true);
    this.removeAnchorListener = () => document.removeEventListener('click', anchorHandler, true);
  }

  uninstall(): void {
    if (!this.installed) return;
    this.installed = false;

    if (this.originalFetch) {
      window.fetch = this.originalFetch;
      this.originalFetch = null;
    }
    if (this.originalOpen) {
      window.open = this.originalOpen;
      this.originalOpen = null;
    }
    if (this.originalXhrOpen) {
      XMLHttpRequest.prototype.open = this.originalXhrOpen;
      this.originalXhrOpen = null;
    }
    if (this.originalWs) {
      window.WebSocket = this.originalWs;
      this.originalWs = null;
    }
    if (this.removeAnchorListener) {
      this.removeAnchorListener();
      this.removeAnchorListener = null;
    }
  }

  getStats() {
    return {
      installed: this.installed,
      blockedCount: this.blockedCount,
      allowedCount: this.allowedCount
    };
  }
}

export const egressGuardService = new EgressGuardService();
