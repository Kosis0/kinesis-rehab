import { expect, test } from '@playwright/test';

const SOAK_DURATION_MS = Number(process.env.SOAK_DURATION_MS ?? '6000');

test('Virtual Preview live canvas soak stays leak-free with zero runtime errors', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (err) => errors.push(err.message));
  page.on('console', (msg) => {
    if (msg.type() === 'error') {
      errors.push(msg.text());
    }
  });

  await page.goto('/');
  const exploreBtn = page.getByRole('button', { name: 'Explore with Sample Data' });
  if (await exploreBtn.isVisible({ timeout: 3000 }).catch(() => false)) {
    await exploreBtn.click();
  }

  await page.getByRole('button', { name: 'Try Virtual Guide' }).click();
  const canvas = page.locator('canvas');
  await expect(canvas).toBeVisible();

  const initialDomCount = await page.evaluate(() => document.querySelectorAll('*').length);
  await page.waitForTimeout(Math.max(2000, SOAK_DURATION_MS));
  const finalDomCount = await page.evaluate(() => document.querySelectorAll('*').length);

  // DOM node count should stay stable (no accumulating nodes per frame)
  expect(Math.abs(finalDomCount - initialDomCount)).toBeLessThan(80);
  expect(errors).toEqual([]);
});
