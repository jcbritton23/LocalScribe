import { test, expect } from '@playwright/test';
import { seedStableAppState } from './helpers/bootstrap';

test.describe('Reduced Motion Behavior', () => {
  test.beforeEach(async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await seedStableAppState(page);
    await page.goto('/');
    await page.waitForSelector('.app-shell');
  });

  test('app respects prefers-reduced-motion setting', async ({ page }) => {
    const reducedMotionEnabled = await page.evaluate(() =>
      window.matchMedia('(prefers-reduced-motion: reduce)').matches
    );
    expect(reducedMotionEnabled).toBe(true);
  });

  test('output pane disables animation and transitions in reduced motion', async ({ page }) => {
    const outputPane = page.locator('.output-pane').first();
    await expect(outputPane).toBeVisible();

    const styles = await outputPane.evaluate((el) => {
      const computed = getComputedStyle(el);
      return {
        transitionDuration: computed.transitionDuration,
        animationName: computed.animationName,
      };
    });

    expect(styles.transitionDuration).toBe('0s');
    expect(styles.animationName).toBe('none');
  });

  test('reduced-motion scoping preserves nav/tab transitions', async ({ page }) => {
    const noteTab = page.locator('.note-tab').first();
    await expect(noteTab).toBeVisible();

    const transitionDuration = await noteTab.evaluate((el) => getComputedStyle(el).transitionDuration);
    expect(transitionDuration).not.toBe('0s');
  });

  test('color hover states remain with reduced motion', async ({ page }) => {
    const addSession = page.locator('.add-note-tab');
    await expect(addSession).toBeVisible();

    const initialBg = await addSession.evaluate((el) => getComputedStyle(el).backgroundColor);
    await addSession.hover();
    await page.waitForTimeout(100);
    const hoverBg = await addSession.evaluate((el) => getComputedStyle(el).backgroundColor);

    expect(initialBg).not.toBe(hoverBg);
  });
});
