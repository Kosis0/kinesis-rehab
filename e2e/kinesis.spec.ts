import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';

const THEMES = ['light', 'dark', 'photophobia', 'high_contrast'] as const;
const WCAG_TAGS = ['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa', 'wcag2aaa'];

function attachZeroNetworkGuard(page: Page): string[] {
  const externalRequests: string[] = [];
  page.on('request', (req) => {
    const url = req.url();
    if (
      url.startsWith('http://127.0.0.1:4173') ||
      url.startsWith('http://localhost:4173') ||
      url.startsWith('data:') ||
      url.startsWith('blob:')
    ) {
      return;
    }
    externalRequests.push(url);
  });
  return externalRequests;
}

async function dismissOnboardingWithSampleData(page: Page) {
  const exploreBtn = page.getByRole('button', { name: 'Explore with Sample Data' });
  if (await exploreBtn.isVisible({ timeout: 3000 }).catch(() => false)) {
    await exploreBtn.click();
    await expect(page.locator('dialog[open]')).toHaveCount(0);
    await expect(exploreBtn).toBeHidden();
  }
}

async function assertNoAxeViolations(page: Page, contextLabel: string) {
  const results = await new AxeBuilder({ page })
    .withTags(WCAG_TAGS)
    .analyze();
  expect(
    results.violations,
    `Accessibility violations (${contextLabel}):\n${JSON.stringify(results.violations.map((v) => ({ id: v.id, impact: v.impact, help: v.help, nodes: v.nodes.length })), null, 2)}`,
  ).toEqual([]);
}

test.describe('KINESIS Phase 5 E2E, Zero-Network & WCAG 2.2 AAA Audit', () => {
  test('zero external network requests across onboarding, workouts, progress, and practice lab', async ({
    page,
  }) => {
    const externalRequests = attachZeroNetworkGuard(page);

    await page.goto('/');
    await expect(page.getByRole('heading', { name: 'Personalize your movement plan' })).toBeVisible();
    await page.getByRole('button', { name: 'Explore with Sample Data' }).click();
    await expect(page.locator('dialog[open]')).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Explore with Sample Data' })).toBeHidden();

    const nav = page.getByRole('navigation');

    // Today view + 15-sec daily check-in
    await expect(page.getByRole('heading', { name: /Good (morning|afternoon|evening)/i })).toBeVisible();
    await expect(page.getByText(/First 2 weeks habit milestone|14-day habit milestone reached/i)).toBeVisible();
    await page.getByRole('button', { name: 'Between Visits', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Between Appointments' })).toBeVisible();

    // Exercise Studio: Preview -> No-Camera Paced Timer -> Pause -> Safety Pause -> Settings Drawer -> Escape
    await nav.getByRole('button', { name: 'Exercise', exact: true }).click();
    await expect(page.getByRole('button', { name: 'No-Camera Paced Timer' })).toBeVisible();
    await page.getByRole('button', { name: 'No-Camera Paced Timer' }).click();
    await expect(page.getByRole('button', { name: 'I Feel Pain' })).toBeVisible();
    await page.getByRole('button', { name: 'Pause' }).click();
    await expect(page.getByRole('button', { name: 'Resume' })).toBeVisible();
    await page.getByRole('button', { name: 'I Feel Pain' }).click();
    await expect(page.getByRole('alertdialog')).toBeVisible();
    await page.getByRole('button', { name: 'Resume Gently' }).click();

    await page.getByRole('button', { name: /Open session settings/i }).click();
    await expect(page.getByRole('heading', { name: 'Settings & Clinician Tools' })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('heading', { name: 'Settings & Clinician Tools' })).toBeHidden();

    // Progress & Care tabs + SOAP preview + QR
    await nav.getByRole('button', { name: 'Progress', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Progress & Care' })).toBeVisible();
    await page.getByRole('tab', { name: 'Symptom Check-Ins' }).click();
    await page.getByRole('button', { name: /Save PSFS Check-In/i }).click();
    await page.getByRole('tab', { name: 'Clinician & Rx' }).click();
    await expect(page.getByText(/Choose Exercise Protocol \(10 Available\)/i)).toBeVisible();
    await expect(page.getByRole('img', { name: /QR code/i })).toBeVisible();
    await page.getByRole('button', { name: 'Preview Summary' }).click();
    await expect(page.locator('iframe[title="Progress Summary Report Preview"]')).toBeVisible();

    // Practice Lab
    await nav.getByRole('button', { name: 'Practice Lab', exact: true }).click();
    await expect(page.getByRole('main')).toBeVisible();

    expect(externalRequests).toEqual([]);
  });

  test('fresh clean onboarding flow creates zero fake history and saves baseline goal', async ({
    page,
  }) => {
    const externalRequests = attachZeroNetworkGuard(page);
    await page.goto('/');

    const onboarding = page.locator('dialog[open]');
    await expect(onboarding).toBeVisible();
    await onboarding.getByLabel(/Local profile name/i).fill('Alex');
    await onboarding.getByRole('button', { name: /Hands & Fingers/i }).click();
    await onboarding.getByRole('button', { name: 'Start My Clean Plan' }).click();
    await expect(onboarding).toHaveCount(0);

    await expect(page.getByText('Viewing sample progress')).toBeHidden();
    await expect(page.getByText(/0 \/ 6 sessions/i)).toBeVisible();
    await expect(page.getByRole('heading', { name: /Thumb-to-Finger|Finger Opposition/i })).toBeVisible();
    expect(externalRequests).toEqual([]);
  });

  test('passes WCAG 2.2 AAA axe-core audit across all 4 themes and Hemineglect anchor', async ({
    page,
  }) => {
    await page.goto('/');
    await dismissOnboardingWithSampleData(page);

    for (const theme of THEMES) {
      await page.evaluate((t) => {
        window.localStorage.setItem(
          'kinesis-a11y-v4',
          JSON.stringify({
            theme: t,
            textScale: '100',
            calmMotion: false,
            solidSurfaces: false,
            hemineglect: t === 'photophobia' ? 'left' : 'off',
          }),
        );
      }, theme);
      await page.reload();
      await dismissOnboardingWithSampleData(page);
      await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
      await assertNoAxeViolations(page, `Today (${theme})`);
    }
  });
});
