window.addEventListener('error', (event) => {
  console.error('[LocalScribe] Uncaught error:', event.error || event.message);
});

window.addEventListener('unhandledrejection', (event) => {
  const reason = event.reason;
  if (
    typeof reason === 'string' &&
    (reason.includes('not allowed') || reason.includes('Command not found'))
  ) {
    // Tauri permission denials are expected in some contexts; avoid noisy unhandled logs.
    console.warn('[LocalScribe] Permission warning (non-critical):', reason);
    event.preventDefault();
    return;
  }
  console.error('[LocalScribe] Unhandled rejection:', reason);
});

// Show a visible banner if root fails to render
export function mountGuard(id = 'root') {
  const el = document.getElementById(id);
  if (!el) {
    const banner = document.createElement('div');
    banner.style.cssText =
      'position:fixed;inset:0;background:#111;color:#fff;padding:16px;font:14px/1.4 monospace;z-index:999999;';
    banner.innerText = 'UI failed to mount: #root not found';
    document.body.appendChild(banner);
  }
}

