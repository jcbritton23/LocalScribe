import './bootstrap/productionConsole';
import React from 'react';
import ReactDOM from 'react-dom/client';
import { AppRouter } from './router';
import { ToastProvider } from './contexts/ToastContext';
import '../../packages/ui/tokens/build.css';
import './styles/tokenCompat.css';
import { getCurrentTheme } from './utils/themeManager';

// Import debug tools early
import './debug/boot';
import { mountGuard } from './debug/boot';

// Boot probe flag used by boot-diagnostic.js to verify module execution.
(window as any).__LS_MAIN_STARTED = true;

// Initialize and apply saved theme before first render.
getCurrentTheme();

const mainStart = performance.now();
console.log("[LocalScribe] main.tsx start", { t: mainStart.toFixed(1) });

// Mount guard to show error banner if root element is missing
mountGuard("root");

// Tauri event listener (status chip)
import { listen } from "@tauri-apps/api/event";
(async () => {
  try {
    await listen<string>("backend:starting", (e) => {
      console.log("[LocalScribe] Backend starting on port:", e.payload);
    });
  } catch (err) {
    console.warn("[LocalScribe] Permission warning (non-critical): event.listen not allowed.", err);
  }
})();

ReactDOM.createRoot(document.getElementById('root')!).render(
  <AppRouter />
);

requestAnimationFrame(() => {
  console.log("[LocalScribe] main.tsx first rAF", { t: performance.now().toFixed(1), dt: (performance.now() - mainStart).toFixed(1) });
});
