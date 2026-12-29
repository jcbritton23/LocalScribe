// app/src/utils/asyncGuards.ts
// Global async safety utilities: timeouts, cancellable tasks, and debounced calls

export function withTimeout<T>(p: Promise<T>, ms: number, label: string = ''): Promise<T> {
  let to: any;
  const timeout = new Promise<never>((_, reject) => {
    to = setTimeout(() => {
      const name = label ? ` (${label})` : '';
      reject(new Error(`Operation timed out after ${ms}ms${name}`));
    }, ms);
  });
  return Promise.race([p, timeout]).finally(() => clearTimeout(to));
}

export function cancellable<T>(
  fn: (signal: AbortSignal) => Promise<T>
): { run: () => Promise<T>; cancel: () => void; signal: AbortSignal } {
  let controller = new AbortController();

  const run = () => {
    // If a previous run exists (and wasn't cancelled), cancel it now
    if (controller.signal.aborted) {
      controller = new AbortController();
    }
    return fn(controller.signal);
  };

  const cancel = () => {
    try { controller.abort(); } catch {}
  };

  return { run, cancel, signal: controller.signal };
}

export function debounceLeading<T extends (...args: any[]) => any>(fn: T, ms: number): T {
  let lastCalled = 0;
  let timer: any = null;
  let pendingArgs: any[] | null = null;

  const wrapper = function (this: any, ...args: any[]) {
    const now = Date.now();
    const elapsed = now - lastCalled;

    if (elapsed >= ms) {
      lastCalled = now;
      return fn.apply(this, args);
    }

    // Coalesce calls within the window; schedule a trailing no-op reset
    pendingArgs = args;
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      lastCalled = Date.now();
      pendingArgs = null;
      timer = null;
      // Leading debounce: no trailing invoke, only reset the window
    }, ms - elapsed);

    return undefined as any;
  } as T;

  return wrapper;
}

