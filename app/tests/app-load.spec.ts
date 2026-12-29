import { test, expect } from '@playwright/test';
import { seedStableAppState } from './helpers/bootstrap';

test.describe('App Load and Interactive Elements', () => {
  test.beforeEach(async ({ page }) => {
    await seedStableAppState(page);
    await page.goto('/');
    await page.waitForSelector('.app-shell');
  });

  test('app loads successfully', async ({ page }) => {
    await expect(page.locator('.app-shell')).toBeVisible();
    await expect(page.locator('.left-nav')).toBeVisible();
    await expect(page.locator('.main-content')).toBeVisible();
    await expect(page.locator('.content-area')).toBeVisible();
  });

  test('primary navigation and session controls are visible', async ({ page }) => {
    await expect(page.locator('.nav-button').first()).toBeVisible();
    await expect(page.locator('.note-tab').first()).toBeVisible();
    await expect(page.locator('.add-note-tab')).toBeVisible();
  });

  test('layout helper classes are applied', async ({ page }) => {
    await expect(page.locator('.left-nav.nav-gradient')).toBeVisible();
    await expect(page.locator('.tab-bars.panel-3d.nav-gradient')).toBeVisible();
    await expect(page.locator('.content-area.card-3d')).toBeVisible();
  });

  test('note tab state classes are present', async ({ page }) => {
    const activeTab = page.locator('.note-tab.active').first();
    await expect(activeTab).toBeVisible();
    const className = await activeTab.getAttribute('class');
    expect(className).toContain('note-tab');
    expect(className).toContain('active');
  });

  test('nav button hover applies lift transform', async ({ page }) => {
    const navButton = page.locator('.nav-button').first();
    await expect(navButton).toBeVisible();

    const initialTransform = await navButton.evaluate((el) => getComputedStyle(el).transform);
    await navButton.hover();
    await page.waitForTimeout(150);
    const hoverTransform = await navButton.evaluate((el) => getComputedStyle(el).transform);

    expect(initialTransform).not.toBe(hoverTransform);
  });

  test('add-session control responds to hover and focus', async ({ page }) => {
    const addSession = page.locator('.add-note-tab');
    await expect(addSession).toBeVisible();

    const initialBg = await addSession.evaluate((el) => getComputedStyle(el).backgroundColor);
    await addSession.hover();
    await page.waitForTimeout(150);
    const hoverBg = await addSession.evaluate((el) => getComputedStyle(el).backgroundColor);
    expect(initialBg).not.toBe(hoverBg);

    await addSession.focus();
    const isFocused = await addSession.evaluate((el) => document.activeElement === el);
    expect(isFocused).toBe(true);
  });
});
