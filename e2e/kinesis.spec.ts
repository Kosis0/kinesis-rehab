import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { attachMockSupabase, signInViaUi } from './mockSupabase';

const THEMES = ['light', 'dark', 'photophobia', 'high_contrast'] as const;
const WCAG_TAGS = ['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa', 'wcag2aaa'];

function attachAllowedOriginGuard(page: Page): string[] {
  const disallowedRequests: string[] = [];
  page.on('request', (req) => {
    const url = req.url();
    if (
      url.startsWith('http://127.0.0.1:4173') ||
      url.startsWith('http://localhost:4173') ||
      url.startsWith('data:') ||
      url.startsWith('blob:') ||
      /^https:\/\/[a-z0-9-]+\.supabase\.co\//.test(url)
    ) {
      return;
    }
    disallowedRequests.push(url);
  });
  return disallowedRequests;
}

async function assertNoAxeViolations(page: Page, contextLabel: string) {
  await page.evaluate(async () => {
    const finiteAnimations = document
      .getAnimations({ subtree: true })
      .filter((a) => {
        const timing = a.effect?.getComputedTiming();
        return Boolean(timing && Number.isFinite(timing.iterations) && a.playState === 'running');
      });
    await Promise.allSettled(finiteAnimations.map((a) => a.finished));
  });
  const results = await new AxeBuilder({ page })
    .withTags(WCAG_TAGS)
    .analyze();
  expect(
    results.violations,
    `Accessibility violations (${contextLabel}):\n${JSON.stringify(results.violations.map((v) => ({ id: v.id, impact: v.impact, help: v.help, nodes: v.nodes.length })), null, 2)}`,
  ).toEqual([]);
}

test.describe('KINESIS Accounts, Sync, E2E & WCAG 2.2 AAA Audit', () => {
  test('intro walkthrough -> sign up -> personalize -> sign out -> sign in -> delete account', async ({
    page,
  }) => {
    const disallowedRequests = attachAllowedOriginGuard(page);
    const mock = await attachMockSupabase(page);

    await page.goto('/');
    await expect(page.locator('.splash-overlay')).toHaveCount(0, { timeout: 3000 });

    // 3-slide intro carousel
    await expect(page.getByRole('heading', { name: 'Move with ease, at your own pace' })).toBeVisible();
    await assertNoAxeViolations(page, 'Intro Slide 1 (light)');

    await page.getByRole('button', { name: 'Next slide' }).click();
    await expect(page.getByRole('heading', { name: 'Gentle feedback, never overwhelming' })).toBeVisible();
    await page.getByRole('button', { name: 'Next slide' }).click();
    await expect(page.getByRole('heading', { name: 'Your camera stays on your device' })).toBeVisible();

    // Sign-up form (verify autocomplete attributes, consent gate & show/hide password toggle)
    await page.getByRole('button', { name: 'Create Account' }).click();
    await expect(page.locator('#signup-password')).toHaveAttribute('autocomplete', 'new-password');
    await assertNoAxeViolations(page, 'Create Account form (light)');

    await page.locator('#signup-name').fill('Alex Morgan');
    await page.locator('#signup-email').fill('alex@example.com');
    await page.locator('#signup-password').fill('SafeMove123!');
    await page.getByRole('button', { name: 'Show password' }).click();
    await expect(page.locator('#signup-password')).toHaveAttribute('type', 'text');
    await page.getByRole('button', { name: 'Hide password' }).click();
    await expect(page.locator('form').getByRole('button', { name: 'Create Account' })).toBeDisabled();
    await page.getByRole('checkbox', { name: /consent to KINESIS securely syncing/i }).check();
    await page.locator('form').getByRole('button', { name: 'Create Account' }).click();

    // Post-signup 2-step personalization flow
    await expect(page.getByRole('heading', { name: 'Choose your focus' })).toBeVisible();
    await page.getByRole('button', { name: /Hands & Fingers/i }).click();
    await page.getByRole('button', { name: 'Continue' }).click();
    await expect(page.locator('#display-name, input[placeholder*="Alex"]').first()).toHaveValue('Alex Morgan');
    await page.getByRole('button', { name: 'Start My Plan' }).click();

    // Lands directly on Today with personalized plan
    await expect(page.getByRole('heading', { name: /Good (morning|afternoon|evening)/i })).toBeVisible();
    await expect(page.getByRole('heading', { name: /Thumb-to-Finger/i })).toBeVisible();

    // Open Settings -> Account -> Sign Out
    await page.getByRole('button', { name: /Alex Morgan/i }).click();
    await page.getByRole('tab', { name: 'Account' }).click();
    await expect(page.getByText('alex@example.com')).toBeVisible();
    await assertNoAxeViolations(page, 'Settings Account tab (light)');
    await page.getByRole('button', { name: 'Sign Out' }).click();

    // Returns to intro/auth & Sign In skips onboarding straight back to Today
    await expect(page.getByRole('button', { name: 'Create Account' })).toBeVisible();
    await signInViaUi(page, 'alex@example.com', 'SafeMove123!');
    await expect(page.getByRole('heading', { name: /Thumb-to-Finger/i })).toBeVisible();

    // Forgot password view check
    await page.getByRole('button', { name: /Alex Morgan/i }).click();
    await page.getByRole('tab', { name: 'Account' }).click();
    await page.getByRole('button', { name: 'Sign Out' }).click();
    await page.locator('header').getByRole('button', { name: 'Sign In' }).click();
    await page.getByRole('button', { name: 'Forgot password?' }).click();
    await page.locator('#reset-email').fill('alex@example.com');
    await page.getByRole('button', { name: 'Send Reset Email' }).click();
    await expect(page.getByText(/password reset link is on its way/i)).toBeVisible();

    // Sign back in and exercise GDPR Art. 17 Delete Account two-step confirmation
    await page.getByRole('button', { name: 'Back to Sign In' }).click();
    await signInViaUi(page, 'alex@example.com', 'SafeMove123!');
    await expect(page.getByRole('heading', { name: /Thumb-to-Finger/i })).toBeVisible();
    await page.getByRole('button', { name: /Alex Morgan/i }).click();
    await page.getByRole('tab', { name: 'Account' }).click();
    await page.getByRole('button', { name: /Delete Account & Cloud Data/i }).click();
    await page.getByPlaceholder('DELETE').fill('DELETE');
    await page.getByRole('button', { name: 'Permanently Delete Account' }).click();
    await expect(page.getByRole('button', { name: 'Create Account' })).toBeVisible();
    expect(mock.getDeletedUserIds()).toHaveLength(1);

    expect(disallowedRequests).toEqual([]);
  });

  test('signed-in flow allows only app/cloud origins, desktop CustomSelect keyboard nav & AAA sweep', async ({
    page,
  }) => {
    const disallowedRequests = attachAllowedOriginGuard(page);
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

    const nav = page.getByRole('navigation');

    await expect(page.getByRole('heading', { name: /Good (morning|afternoon|evening)/i })).toBeVisible();
    await assertNoAxeViolations(page, 'Desktop Today (light)');

    // Desktop CustomSelect keyboard navigation (ArrowDown / Enter / Escape)
    await page.getByRole('button', { name: /Alex/i }).click();
    await page.getByRole('tab', { name: 'Camera' }).click();
    const cameraTrigger = page.getByRole('button', { name: 'Preferred Camera' });
    await cameraTrigger.focus();
    await page.keyboard.press('Enter');
    const listbox = page.getByRole('listbox', { name: 'Preferred Camera' });
    await expect(listbox).toBeVisible();
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Escape');
    await expect(listbox).toBeHidden();
    await page.keyboard.press('Escape');

    await page.getByRole('button', { name: 'Between Visits', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Between Appointments' })).toBeVisible();

    await nav.getByRole('button', { name: 'Exercise', exact: true }).click();
    await page.getByRole('button', { name: 'Switch Exercise' }).click();
    await expect(page.getByRole('heading', { name: 'Choose Exercise' })).toBeVisible();
    await page.getByRole('tab', { name: 'Hands' }).click();
    await page.getByRole('button', { name: /Thumb-to-Finger Taps/i }).click();
    await expect(page.getByRole('heading', { name: 'Thumb-to-Finger Taps' })).toBeVisible();

    await page.getByRole('button', { name: 'No-Camera Paced Timer' }).click();
    await expect(page.getByRole('button', { name: 'I Feel Pain' })).toBeVisible();
    await page.getByRole('button', { name: 'Pause' }).click();
    await expect(page.getByRole('button', { name: 'Resume' })).toBeVisible();
    await page.getByRole('button', { name: 'I Feel Pain' }).click();
    await expect(page.getByRole('alertdialog')).toBeVisible();
    await page.getByRole('button', { name: 'Resume Gently' }).click();

    await page.getByRole('button', { name: /Open session settings/i }).click();
    await expect(page.getByRole('heading', { name: 'Workout Options' })).toBeVisible();
    await page.keyboard.press('Escape');

    await nav.getByRole('button', { name: 'Progress', exact: true }).click();
    await expect(page.getByRole('heading', { name: /You're moving more freely/i })).toBeVisible();
    await assertNoAxeViolations(page, 'Desktop Progress (light)');
    await page.getByRole('tab', { name: 'Body Check-In' }).click();
    await page.getByRole('button', { name: /Save Daily Tasks Check-In/i }).click();
    await page.getByRole('tab', { name: /Plan & Export|Clinician & Plan/i }).click();
    await expect(page.getByRole('heading', { name: /All 10 Exercises/i })).toBeVisible();
    await expect(page.getByRole('img', { name: /QR code/i })).toBeVisible();
    await page.getByRole('button', { name: 'Preview Summary' }).click();
    await expect(page.locator('iframe[title="Progress Summary Report Preview"]')).toBeVisible();

    await nav.getByRole('button', { name: 'Practice', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Practice', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: /Watch Demo/i }).first()).toBeVisible();
    await assertNoAxeViolations(page, 'Desktop Practice (light)');

    expect(disallowedRequests).toEqual([]);
  });

  test('mobile 390x844 nested CustomSelect keeps Settings open, studio animations work, zero blank gap, AAA', async ({
    page,
  }) => {
    test.setTimeout(90_000);
    await attachMockSupabase(page, {
      email: 'alex@example.com',
      password: 'SafeMove123!',
      displayName: 'Alex',
      onboarded: true,
      withSampleSessions: true,
    });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/');
    await expect(page.locator('.splash-overlay')).toHaveCount(0, { timeout: 3000 });
    await signInViaUi(page, 'alex@example.com', 'SafeMove123!');

    await expect(page.locator('header.mobile-top-header')).toHaveCount(0);
    await expect(page.locator('.status-pulse')).toHaveCount(0);

    const startBtn = page.getByRole('button', { name: 'Start Session' });
    await expect(startBtn).toBeVisible();
    const startBox = await startBtn.boundingBox();
    expect(startBox).not.toBeNull();
    expect(startBox!.y + startBox!.height).toBeLessThan(760);

    // Unified Settings sheet (Account | Display | Voice | Camera) + nested CustomSelect test
    await page.getByRole('button', { name: /Open display and comfort settings/i }).click();
    await expect(page.getByRole('heading', { name: 'Settings' })).toBeVisible();
    await expect(page.getByRole('tab', { name: 'Account' })).toBeVisible();
    await expect(page.getByRole('tab', { name: 'Display' })).toBeVisible();
    await expect(page.getByRole('tab', { name: 'Voice' })).toBeVisible();
    await expect(page.getByRole('tab', { name: 'Camera' })).toBeVisible();

    await page.getByRole('tab', { name: 'Camera' }).click();
    await page.getByRole('button', { name: 'Preferred Camera' }).click();
    const nestedSheet = page.locator('dialog[open]', {
      has: page.getByRole('heading', { name: 'Preferred Camera' }),
    });
    await expect(nestedSheet).toBeVisible();
    await nestedSheet.getByRole('button', { name: 'Done' }).click();
    await expect(nestedSheet).toBeHidden();
    await expect(page.getByRole('heading', { name: 'Settings' })).toBeVisible();
    await page.locator('dialog[open]').getByRole('button', { name: 'Done' }).click();

    await assertNoAxeViolations(page, 'Mobile Today (light)');

    const nav = page.getByRole('navigation');
    await nav.getByRole('button', { name: 'Exercise', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Start with Camera' })).toBeVisible();
    const hiddenStageHeight = await page.evaluate(() => {
      const overlay = document.querySelector('canvas[aria-label*="tracking overlay"]');
      return overlay?.parentElement?.getBoundingClientRect().height ?? 0;
    });
    expect(hiddenStageHeight).toBe(0);
    await assertNoAxeViolations(page, 'Mobile Exercise Preview (light)');

    await page.getByRole('button', { name: 'Switch Exercise' }).click();
    await page.getByRole('tab', { name: 'Hands' }).click();
    await page.getByRole('button', { name: /Soft Fist & Spread/i }).click();
    await expect(page.getByRole('heading', { name: 'Soft Fist & Spread' })).toBeVisible();

    const animCanvas = page.getByRole('img', {
      name: /Animated exercise demonstration of Soft Fist & Spread/i,
    });
    await expect(animCanvas).toBeVisible();
    await expect(page.getByText('Focus: Hand & Forearm')).toBeVisible();
    const animBox = await animCanvas.boundingBox();
    const startCamBox = await page.getByRole('button', { name: 'Start with Camera' }).boundingBox();
    expect(animBox!.y).toBeLessThan(startCamBox!.y);

    await page.getByRole('button', { name: 'No-Camera Paced Timer' }).click();
    await page.getByRole('button', { name: /Open session settings/i }).click();
    await expect(page.locator('select')).toHaveCount(0);
    await page.getByRole('button', { name: 'End Session' }).click();

    await nav.getByRole('button', { name: 'Today', exact: true }).click();
    await page.getByRole('button', { name: 'Hands & Fingers' }).click();
    await expect(page.getByRole('button', { name: 'Start with Camera' })).toBeVisible();

    await nav.getByRole('button', { name: 'Progress', exact: true }).click();
    await expect(page.getByRole('heading', { name: /You're moving more freely/i })).toBeVisible();
    await assertNoAxeViolations(page, 'Mobile Progress (light)');

    await nav.getByRole('button', { name: 'Practice', exact: true }).click();
    await page.getByRole('button', { name: /Stiff Shoulder/i }).click();
    await expect(page.getByText(/Soft amber guide appears/i)).toBeVisible();
    await assertNoAxeViolations(page, 'Mobile Practice (light)');
  });

  test('passes WCAG 2.2 AAA axe-core audit across all 4 themes and Hemineglect anchor', async ({
    page,
  }) => {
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
      await expect(page.locator('.splash-overlay')).toHaveCount(0, { timeout: 3000 });
      await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
      await assertNoAxeViolations(page, `Today (${theme})`);
    }
  });
});
