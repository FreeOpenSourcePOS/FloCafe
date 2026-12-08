import { test, expect, type Page } from '@playwright/test';
import { E2E_PASSWORD, loginWithPassword } from './helpers/test-auth';
import { E2E_BASE_URL as BASE } from './helpers/urls';

async function stubQuietDiagnosticsPrompt(page: Page): Promise<void> {
  await page.route('**/api/settings/diagnostics-prompt', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        enabled: false,
        dismissed: true,
        prompt_count: 0,
        last_asked_at: null,
        problems_since: 0,
      }),
    }),
  );
}

async function markPostOnboardingStore(page: Page): Promise<void> {
  await page.evaluate(() => {
    localStorage.setItem(
      'flo-onboarding-live-v1',
      JSON.stringify({ dismissed: true, collapsed: false, completedSteps: [] }),
    );
    localStorage.setItem('flo-tour-offered', 'true');
  });
}

async function clearFeatureTipsDismissal(page: Page): Promise<void> {
  await page.evaluate(() => {
    for (const key of Object.keys(localStorage)) {
      if (key.startsWith('flo:feature-tips-dismissed:v1:')) {
        localStorage.removeItem(key);
      }
    }
  });
}

test.describe("What's New Feature Discovery Card", () => {
  test.beforeEach(async ({ page }) => {
    await stubQuietDiagnosticsPrompt(page);
    await loginWithPassword(page, 'owner@flo.local', E2E_PASSWORD);
  });

  test('yields on brand-new onboarding stores, appears on /dashboard post-onboarding, stays absent on /pos, and persists dismiss across reload', async ({
    page,
  }) => {
    // 1. Fresh browser with incomplete initial onboarding must NOT auto-show What's New.
    await page.goto(`${BASE}/dashboard`);
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible({ timeout: 15_000 });
    const card = page.getByTestId('whats-new-card');
    await expect(card).toHaveCount(0);

    // 2. Post-onboarding store sees the quiet in-flow bottom dock on /dashboard.
    await markPostOnboardingStore(page);
    await page.reload();
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible({ timeout: 15_000 });
    await expect(card).toBeVisible({ timeout: 10_000 });

    await expect(page.getByTestId('whats-new-tip-command-palette')).toBeVisible();
    await expect(page.getByTestId('whats-new-tip-store-doctor')).toBeVisible();
    await expect(page.getByTestId('whats-new-tip-ai-slash-recipes')).toBeVisible();

    // Verify card docks cleanly below page-content inside the viewport without horizontal overflow.
    const geometry = await card.evaluate((el) => {
      const rect = el.getBoundingClientRect();
      const pageContent = document.querySelector('[data-tour="page-content"]');
      const pageRect = pageContent ? pageContent.getBoundingClientRect() : null;
      return {
        left: rect.left,
        right: rect.right,
        top: rect.top,
        bottom: rect.bottom,
        pageBottom: pageRect ? pageRect.bottom : null,
        viewportW: window.innerWidth,
        viewportH: window.innerHeight,
        overflowX: el.scrollWidth > el.clientWidth + 1,
      };
    });
    expect(geometry.overflowX).toBe(false);
    expect(geometry.left).toBeGreaterThanOrEqual(0);
    expect(geometry.right).toBeLessThanOrEqual(geometry.viewportW + 1);
    expect(geometry.top).toBeGreaterThanOrEqual(0);
    expect(geometry.bottom).toBeLessThanOrEqual(geometry.viewportH + 1);
    expect(geometry.pageBottom).not.toBeNull();
    expect(geometry.top).toBeGreaterThanOrEqual(geometry.pageBottom! - 1);

    // 3. Strictly absent on /pos frontline route.
    await page.goto(`${BASE}/pos`);
    await page.waitForURL(/\/pos/, { timeout: 15_000 });
    await expect(card).toHaveCount(0);

    // 4. Returning to /dashboard still shows the undismissed card; dismissing persists across reload.
    await page.goto(`${BASE}/dashboard`);
    await expect(card).toBeVisible({ timeout: 10_000 });
    await page.getByTestId('whats-new-dismiss-btn').click();
    await expect(card).toHaveCount(0);

    await page.reload();
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible({ timeout: 15_000 });
    await expect(card).toHaveCount(0);
  });

  test('Try it triggers Store Doctor and Command Palette cleanly, yields to open dialogs, and Escape dismisses', async ({
    page,
  }) => {
    await markPostOnboardingStore(page);
    await page.goto(`${BASE}/dashboard`);
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible({ timeout: 15_000 });

    const card = page.getByTestId('whats-new-card');
    await expect(card).toBeVisible({ timeout: 10_000 });

    // 1. Opening a blocking dialog (Command Palette) hides the card without dismissing it.
    await page.keyboard.press('Control+k');
    const paletteDialog = page.getByTestId('command-palette-dialog');
    await expect(paletteDialog).toBeVisible();
    await expect(card).toHaveCount(0);

    // Closing Command Palette brings the undismissed card back.
    await page.keyboard.press('Escape');
    await expect(paletteDialog).toHaveCount(0);
    await expect(card).toBeVisible();

    // 2. "Try it" on Store Doctor dismisses the card and opens StoreDoctorDialog directly.
    await page.getByTestId('whats-new-try-store-doctor').click();
    await expect(card).toHaveCount(0);
    const doctorDialog = page.getByTestId('store-doctor-dialog');
    await expect(doctorDialog).toBeVisible({ timeout: 10_000 });

    await page.keyboard.press('Escape');
    await expect(doctorDialog).toHaveCount(0);
    await expect(card).toHaveCount(0);

    // 3. Reset dismissal to verify "Try it" on Command Palette opens and focuses the palette.
    await clearFeatureTipsDismissal(page);
    await page.reload();
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible({ timeout: 15_000 });
    await expect(card).toBeVisible({ timeout: 10_000 });

    await page.getByTestId('whats-new-try-command-palette').click();
    await expect(card).toHaveCount(0);
    await expect(paletteDialog).toBeVisible({ timeout: 10_000 });
    await expect(page.getByTestId('command-palette-input')).toBeFocused();

    await page.keyboard.press('Escape');
    await expect(paletteDialog).toHaveCount(0);

    // 4. Reset dismissal and confirm Escape dismisses the card cleanly.
    await clearFeatureTipsDismissal(page);
    await page.reload();
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible({ timeout: 15_000 });
    await expect(card).toBeVisible({ timeout: 10_000 });
    await page.keyboard.press('Escape');
    await expect(card).toHaveCount(0);
  });
});
