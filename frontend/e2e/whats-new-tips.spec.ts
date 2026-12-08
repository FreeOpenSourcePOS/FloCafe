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

  test('yields during onboarding, syncs same-tab onboarding dismiss, clears PageTourButton, stays absent on /pos, and persists dismiss across reload', async ({
    page,
  }) => {
    // 1. Fresh browser with incomplete initial onboarding must NOT auto-show What's New.
    await page.goto(`${BASE}/dashboard`);
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible({ timeout: 15_000 });
    const onboardingUi = page
      .locator('[data-testid="onboarding-pill"], [data-testid="onboarding-card"]')
      .first();
    await expect(onboardingUi).toBeVisible({ timeout: 10_000 });
    const card = page.getByTestId('whats-new-card');
    await expect(card).toHaveCount(0);

    // 2. Dismissing onboarding in the SAME tab immediately unlocks What's New without reload.
    const onboardingPill = page.getByTestId('onboarding-pill');
    if (await onboardingPill.isVisible()) {
      await onboardingPill.click();
    }
    await expect(page.getByTestId('onboarding-card')).toBeVisible({ timeout: 10_000 });
    await page.getByTestId('onboarding-skip-btn').click();
    await expect(page.getByTestId('onboarding-card')).toHaveCount(0);
    await expect(card).toBeVisible({ timeout: 10_000 });

    await expect(page.getByTestId('whats-new-tip-command-palette')).toBeVisible();
    await expect(page.getByTestId('whats-new-tip-store-doctor')).toBeVisible();
    await expect(page.getByTestId('whats-new-tip-ai-slash-recipes')).toBeVisible();

    // Verify version number is LTR-isolated and interactive buttons meet the 44px touch-target floor.
    const releaseVersion = await card.getAttribute('data-release-version');
    expect(releaseVersion).toBeTruthy();
    await expect(card.locator('h2 [dir="ltr"]')).toHaveText(releaseVersion!);

    const closeBtnBox = await page.getByTestId('whats-new-close-btn').boundingBox();
    const dismissBtnBox = await page.getByTestId('whats-new-dismiss-btn').boundingBox();
    const tryBtnBox = await page.getByTestId('whats-new-try-command-palette').boundingBox();
    expect(closeBtnBox).not.toBeNull();
    expect(dismissBtnBox).not.toBeNull();
    expect(tryBtnBox).not.toBeNull();
    expect(closeBtnBox!.width).toBeGreaterThanOrEqual(44);
    expect(closeBtnBox!.height).toBeGreaterThanOrEqual(44);
    expect(dismissBtnBox!.height).toBeGreaterThanOrEqual(44);
    expect(tryBtnBox!.height).toBeGreaterThanOrEqual(44);

    // 3. Verify card docks cleanly below page-content inside the viewport without horizontal overflow,
    // and leaves unobstructed clearance around PageTourButton.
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

    const pageTourBtn = page.locator('[data-tour="tour-page-button"]');
    await expect(pageTourBtn).toBeVisible({ timeout: 10_000 });
    const pageTourBox = await pageTourBtn.boundingBox();
    const trailingTipBox = await page.getByTestId('whats-new-tip-ai-slash-recipes').boundingBox();
    expect(pageTourBox).not.toBeNull();
    expect(trailingTipBox).not.toBeNull();
    expect(closeBtnBox!.x + closeBtnBox!.width).toBeLessThanOrEqual(pageTourBox!.x + 1);
    expect(trailingTipBox!.x + trailingTipBox!.width).toBeLessThanOrEqual(pageTourBox!.x + 1);

    const tourBtnClickable = await pageTourBtn.evaluate((btn) => {
      const rect = btn.getBoundingClientRect();
      const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
      return Boolean(hit && (hit === btn || btn.contains(hit)));
    });
    expect(tourBtnClickable).toBe(true);

    // 4. Client-side navigate /dashboard -> /pos, wait for POS workspace readiness, confirm strictly absent.
    await page.locator('[data-tour="nav-pos"]').click();
    await page.waitForURL(/\/pos/, { timeout: 15_000 });
    await expect(page.locator('[data-tour="pos-cart"]')).toBeVisible({ timeout: 15_000 });
    await expect(page.getByTestId('status-bar-cashier')).toBeVisible({ timeout: 15_000 });
    await expect(card).toHaveCount(0);

    // 5. Client-side navigate /pos -> /dashboard; undismissed card reappears and dismiss persists across reload.
    await page.locator('[data-tour="nav-dashboard"]').click();
    await page.waitForURL(/\/dashboard/, { timeout: 15_000 });
    await expect(card).toBeVisible({ timeout: 10_000 });
    await page.getByTestId('whats-new-dismiss-btn').click();
    await expect(card).toHaveCount(0);

    await page.reload();
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible({ timeout: 15_000 });
    await expect(card).toHaveCount(0);
  });

  test('Try it triggers Store Doctor, Command Palette, and AI Assistant, yields to open dialogs, and scopes Escape to card focus', async ({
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

    // 4. Reset dismissal to verify "Try it" on AI Slash Recipes opens AiAssistantPanel.
    await clearFeatureTipsDismissal(page);
    await page.reload();
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible({ timeout: 15_000 });
    await expect(card).toBeVisible({ timeout: 10_000 });

    await page.getByTestId('whats-new-try-ai-slash-recipes').click();
    await expect(card).toHaveCount(0);
    const aiDialog = page.getByRole('dialog', { name: /AI assistant/i });
    await expect(aiDialog).toBeVisible({ timeout: 10_000 });

    await page.keyboard.press('Escape');
    await expect(aiDialog).toHaveCount(0);

    // 5. Reset dismissal and verify Escape in a page input does NOT dismiss the card,
    // while focusing inside the card and pressing Escape DOES dismiss it.
    await clearFeatureTipsDismissal(page);
    await page.goto(`${BASE}/settings`);
    const settingsSearch = page.getByTestId('settings-search-input');
    await expect(settingsSearch).toBeVisible({ timeout: 15_000 });
    await expect(card).toBeVisible({ timeout: 10_000 });

    await settingsSearch.focus();
    await settingsSearch.fill('printer');
    await page.keyboard.press('Escape');
    await expect(card).toBeVisible();

    await page.getByTestId('whats-new-dismiss-btn').focus();
    await page.keyboard.press('Escape');
    await expect(card).toHaveCount(0);

    await page.reload();
    await expect(settingsSearch).toBeVisible({ timeout: 15_000 });
    await expect(card).toHaveCount(0);
  });
});
