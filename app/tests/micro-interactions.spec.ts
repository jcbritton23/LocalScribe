import { test, expect } from '@playwright/test';
import { seedStableAppState } from './helpers/bootstrap';

test.describe('Micro-interactions QA', () => {
  test.beforeEach(async ({ page }) => {
    await seedStableAppState(page);
    await page.goto('/');
    await page.waitForSelector('.app-shell');
  });

  test('nav buttons lift on hover', async ({ page }) => {
    const button = page.locator('.nav-button').first();
    await expect(button).toBeVisible();

    const before = await button.evaluate((el) => getComputedStyle(el).transform);
    await button.hover();
    await page.waitForTimeout(150);
    const after = await button.evaluate((el) => getComputedStyle(el).transform);

    expect(before).not.toBe(after);
  });

  test('add-session control tints on hover', async ({ page }) => {
    const addSession = page.locator('.add-note-tab');
    await expect(addSession).toBeVisible();

    const beforeBg = await addSession.evaluate((el) => getComputedStyle(el).backgroundColor);

    await addSession.hover();
    await page.waitForTimeout(150);

    const afterBg = await addSession.evaluate((el) => getComputedStyle(el).backgroundColor);

    expect(beforeBg).not.toBe(afterBg);
  });

  test('core controls are keyboard focusable', async ({ page }) => {
    const targets = [page.locator('.add-note-tab'), page.locator('.nav-button').first()];

    for (const target of targets) {
      await expect(target).toBeVisible();
      await target.focus();
      const isFocused = await target.evaluate((el) => document.activeElement === el);
      expect(isFocused).toBe(true);
    }
  });

  test('transition durations are non-zero on primary interactive elements', async ({ page }) => {
    const selectors = ['.note-tab', '.nav-button', '.add-note-tab'];

    for (const selector of selectors) {
      const el = page.locator(selector).first();
      await expect(el).toBeVisible();
      const duration = await el.evaluate((node) => getComputedStyle(node).transitionDuration);
      expect(duration).not.toBe('0s');
    }
  });
});
