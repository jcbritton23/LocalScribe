import { test, expect, type Page } from '@playwright/test';
import { seedStableAppState } from './helpers/bootstrap';

const input = '[data-onboarding-target="clinical-input"]';

async function openWorkspace(page: Page) {
  // Use the exact modules loaded by Vite, including any hot-reload timestamps.
  await page.addInitScript(() => {
    performance.setResourceTimingBufferSize(3000);
    (window as any).loadStore = (name: string) => {
      const path = '/src/stores/' + name + '.ts';
      const url = performance.getEntriesByType('resource').reverse()
        .find(entry => new URL(entry.name).pathname === path)?.name;
      return import(url || path);
    };
  });
  await seedStableAppState(page);
  await page.goto('/');
  await expect(page.locator(input)).toBeVisible();
}

test('closing a populated tab keeps the confirmation above the tutorial', async ({ page }) => {
  await openWorkspace(page);
  await page.locator(input).fill('Synthetic example');
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('replay-onboarding-tutorial')));
  await expect(page.locator('.onboarding-popover')).toBeVisible();
  await page.locator('.note-tab.active').hover();
  await page.locator('.note-tab.active .note-close').click();
  await page.getByRole('button', { name: 'Keep Note' }).click();
  await expect(page.locator(input)).toHaveText('Synthetic example');
});

test('live finals respect edits and stay with their original session', async ({ page }) => {
  await openWorkspace(page);
  // Replace the devices only. Exercise the recording lifecycle and message handler.
  await page.evaluate(async () => {
    const { dictationStore: store } = await (window as any).loadStore('dictationStore');
    store.state.modelStatus.live_stt = true;
    store.requestMicrophoneStream = async () => ({ getTracks: () => [] });
    store.setupAudioPipeline = () => {};
    const original = window.WebSocket;
    class TestSocket {
      readyState = 1;
      constructor() { (window as any).testSocket = this; }
      send() {}
      close() { this.readyState = 3; }
    }
    window.WebSocket = TestSocket as any;
    await store.startRecording();
    (window as any).stopLive = () => store.stopRecording();
    (window as any).restoreSocket = () => { window.WebSocket = original; };
  });
  await page.waitForFunction(() => !!(window as any).testSocket?.onmessage);
  const final = (text: string) => page.evaluate(value => {
    (window as any).testSocket.onmessage({ data: JSON.stringify({ type: 'final', text: value }) });
  }, text);
  const editor = page.locator(input);
  await final('Original synthetic phrase');
  await expect(editor).toHaveText('Original synthetic phrase');
  await editor.fill('Edited');
  await final('new words');
  await expect(editor).toHaveText('Edited new words');
  await editor.fill('');
  await final('Fresh start');
  await expect(editor).toHaveText('Fresh start');
  await page.locator('.add-note-tab').click();
  await expect(page.locator('.note-tab').first()).toContainText('Dictation');
  await page.locator('.note-tab.active').hover();
  await page.locator('.note-tab.active .note-close').click();
  await expect(page.locator('.note-tab')).toHaveCount(1);
  await expect(page.locator('.note-tab')).toContainText('Dictation');
  await page.locator('.add-note-tab').click();
  await expect(editor).toBeEmpty();
  await page.evaluate(() => { (window as any).stopping = (window as any).stopLive(); });
  await final('delayed result');
  await page.evaluate(async () => { await (window as any).stopping; (window as any).restoreSocket(); });
  await final('stale result');
  await expect(editor).toBeEmpty();
  await page.locator('.note-tab').first().click();
  await expect(editor).toHaveText('Fresh start delayed result');
});

for (const mode of ['isLocked', 'isBlurred']) {
  test('quit can be canceled without exposing note details under ' + mode, async ({ page }) => {
    await page.addInitScript(() => {
      const w = window as any;
      w.__TAURI_INTERNALS__ = {
        metadata: { currentWindow: { label: 'main' }, currentWebview: { label: 'main' } },
        transformCallback: (fn: unknown) => fn,
        invoke: async (command: string, args: any) => {
          if (command === 'plugin:event|listen') {
            if (args.event === 'tauri://close-requested') w.requestClose = args.handler;
            return 1;
          }
          if (command === 'force_app_exit' || command === 'plugin:window|destroy') w.quit = true;
          throw new Error('Unavailable in browser test');
        },
      };
    });
    await openWorkspace(page);
    await page.locator(input).fill('Synthetic example');
    await page.evaluate(async name => {
      const { securityStore } = await (window as any).loadStore('SecurityStore');
      securityStore[name] = true;
    }, mode);
    await page.waitForFunction(() => !!(window as any).requestClose);
    await page.evaluate(() => (window as any).requestClose({ event: 'tauri://close-requested' }));
    const dialog = page.locator('.confirm-modal').filter({ hasText: 'Quit LocalScribe?' });
    await expect(dialog).toContainText('discard all unsaved work');
    await expect(dialog).not.toContainText('Synthetic example');
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await expect(dialog).toBeHidden();
    expect(await page.evaluate(() => !!(window as any).quit)).toBe(false);
    expect(await page.evaluate(async name => {
      return (await (window as any).loadStore('SecurityStore')).securityStore[name];
    }, mode)).toBe(true);
    await expect(page.locator(input)).toHaveText('Synthetic example');
  });
}
