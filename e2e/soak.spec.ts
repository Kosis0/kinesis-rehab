import { expect, test } from '@playwright/test';
import { attachMockSupabase, signInViaUi } from './mockSupabase';

const SOAK_DURATION_MS = Number(process.env.SOAK_DURATION_MS ?? '6000');

test('Virtual Preview live canvas soak stays leak-free with zero runtime errors', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (err) => errors.push(err.message));
  page.on('console', (msg) => {
    if (msg.type() === 'error') {
      errors.push(msg.text());
    }
  });

  await attachMockSupabase(page, {
    email: 'alex@example.com',
    password: 'SafeMove123!',
    displayName: 'Alex',
    onboarded: true,
    withSampleSessions: true,
  });

  await page.goto('/');
  await expect(page.locator('.splash-overlay')).toHaveCount(0, { timeout: 3000 });
  await signInViaUi(page, 'alex@example.com', 'SafeMove123!');

  await page.getByRole('button', { name: 'Practice Guide' }).click();
  const canvas = page.locator('canvas[aria-label*="tracking overlay"]');
  await expect(canvas).toBeVisible();

  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Performance.enable');
  const getHeapUsedBytes = async () => {
    const { metrics } = await cdp.send('Performance.getMetrics');
    return metrics.find((m) => m.name === 'JSHeapUsedSize')?.value ?? 0;
  };

  const initialDomCount = await page.evaluate(() => document.querySelectorAll('*').length);
  const initialHeapBytes = await getHeapUsedBytes();
  await page.waitForTimeout(Math.max(2000, SOAK_DURATION_MS));
  const finalDomCount = await page.evaluate(() => document.querySelectorAll('*').length);
  const finalHeapBytes = await getHeapUsedBytes();

  const heapDeltaMb = (finalHeapBytes - initialHeapBytes) / (1024 * 1024);
  expect(Math.abs(finalDomCount - initialDomCount)).toBeLessThan(80);
  expect(heapDeltaMb).toBeLessThan(40);
  expect(errors).toEqual([]);
});
