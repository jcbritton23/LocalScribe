import { test as setup } from '@playwright/test';

// This setup test ensures the app is ready for testing
setup('setup app for testing', async ({ page }) => {
  // Navigate to the app
  await page.goto('/');

  // Wait for the app to load
  await page.waitForSelector('.app-shell');

  // Verify basic elements are present
  await page.waitForSelector('.left-nav');
  await page.waitForSelector('.main-content');
  await page.waitForSelector('.content-area');

  // Verify some interactive elements exist
  const interactiveCount = await page.locator('.interactive').count();
  if (interactiveCount === 0) {
    throw new Error('No interactive elements found - app may not be properly loaded');
  }

  console.log(`✅ Setup complete: Found ${interactiveCount} interactive elements`);
});
