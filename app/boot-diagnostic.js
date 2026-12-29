const root = document.getElementById('root');
const placeholder = root ? root.querySelector('.boot-placeholder') : null;

// Keep this outside index.html so production CSP can stay on script-src 'self'.
window.addEventListener('vite:preloadError', (e) => {
  e.preventDefault();
});

window.process = { env: { NODE_ENV: 'development' } };

function ensureDetailsPanel() {
  if (!root) return null;
  let panel = document.getElementById('boot-diagnostic-panel');
  if (panel) return panel;

  panel = document.createElement('pre');
  panel.id = 'boot-diagnostic-panel';
  panel.style.whiteSpace = 'pre-wrap';
  panel.style.wordBreak = 'break-word';
  panel.style.font = '12px/1.4 Consolas, monospace';
  panel.style.color = '#7f1d1d';
  panel.style.background = '#fef2f2';
  panel.style.border = '1px solid #fecaca';
  panel.style.padding = '10px';
  panel.style.margin = '10px';
  panel.style.borderRadius = '8px';
  root.appendChild(panel);
  return panel;
}

function setStatus(message) {
  if (placeholder) placeholder.textContent = message;
}

function appendDiagnostic(message) {
  const panel = ensureDetailsPanel();
  if (!panel) return;
  const prefix = panel.textContent ? '\n' : '';
  panel.textContent += `${prefix}${message}`;
}

function formatError(err) {
  if (!err) return 'Unknown error';
  if (typeof err === 'string') return err;
  const msg = err.message || String(err);
  const stack = err.stack ? `\n${err.stack}` : '';
  return `${msg}${stack}`;
}

setStatus('Loading LocalScribe (boot probe running)...');
appendDiagnostic(`Boot URL: ${window.location.href}`);
appendDiagnostic(`Time: ${new Date().toISOString()}`);

window.addEventListener('error', (event) => {
  appendDiagnostic(`window.error: ${event.message || formatError(event.error)}`);
});

window.addEventListener('unhandledrejection', (event) => {
  appendDiagnostic(`unhandledrejection: ${formatError(event.reason)}`);
});

(async () => {
  try {
    setStatus('Loading LocalScribe (importing app module)...');
    const IMPORT_TIMEOUT_MS = 12000;
    let timedOut = false;
    const timer = window.setTimeout(() => {
      timedOut = true;
      appendDiagnostic(`import timeout after ${IMPORT_TIMEOUT_MS}ms (module request appears stalled)`);
    }, IMPORT_TIMEOUT_MS);

    await import('./src/main.tsx');
    window.clearTimeout(timer);

    // If main module imports but React mount still stalls, show a hint after delay.
    window.setTimeout(() => {
      if (!window.__LS_MAIN_STARTED) {
        appendDiagnostic('main.tsx imported but startup flag was not set. App bootstrap likely failed before render.');
      }
    }, 4000);

    if (timedOut) {
      appendDiagnostic('import eventually resolved after timeout threshold.');
    }
  } catch (err) {
    setStatus('LocalScribe failed to start.');
    const detail = `main import failed: ${formatError(err)}`;
    appendDiagnostic(detail);
    try { window.alert(detail); } catch (_) {}
  }
})();

// Secondary probe: fetch main module directly to reveal Vite response status/body.
(async () => {
  const FETCH_TIMEOUT_MS = 9000;
  const controller = new AbortController();
  const t = window.setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    const url = `./src/main.tsx?boot_probe=${Date.now()}`;
    const res = await fetch(url, { signal: controller.signal, cache: 'no-store' });
    const text = await res.text();
    appendDiagnostic(`fetch main.tsx: HTTP ${res.status}`);
    if (!res.ok) {
      appendDiagnostic(`fetch error body (first 300 chars): ${text.slice(0, 300)}`);
    }
  } catch (err) {
    appendDiagnostic(`fetch main.tsx failed: ${formatError(err)}`);
  } finally {
    window.clearTimeout(t);
  }
})();
