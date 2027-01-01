import { test, expect, type Page } from '@playwright/test';
import { E2E_BASE_URL as BASE } from './helpers/urls';
import { loginWithPassword } from './helpers/test-auth';
import { mockHealthyStore, stubDesktop } from './helpers/desktop-stub';

/** The eligibility API is mocked; the rules and activation are covered by the backend suites. */

type Mock = { paired: boolean; events: string[] };

async function mockRevflo(page: Page, options: { show: boolean; paired?: boolean }): Promise<Mock> {
  const mock: Mock = { paired: options.paired ?? false, events: [] };
  await mockHealthyStore(page);
  await page.route('**/api/revflo-nudge/eligibility', (route) =>
    route.fulfill({
      json: {
        activated: mock.paired,
        show: options.show && !mock.paired,
        buttonVisible: !mock.paired,
      },
    }),
  );
  await page.route('**/api/revflo-nudge/events', async (route) => {
    mock.events.push((route.request().postDataJSON() as { event: string }).event);
    await route.fulfill({ json: { success: true } });
  });
  return mock;
}

async function open(page: Page, path: string, channel = 'direct') {
  await loginWithPassword(page, 'owner@flo.local');
  await stubDesktop(page, channel);
  await page.goto(`${BASE}${path}`);
}

const card = (page: Page) => page.getByTestId('revflo-nudge');
const titleBarButton = (page: Page) =>
  page.getByTestId('desktop-title-bar').getByTestId('revflo-nudge-button');
const revfloCard = (page: Page) => page.locator('[data-setting-section="revflo-mobile"]');

test.describe('RevFlo nudge', () => {
  test('the card leads to the RevFlo card and records an accept', async ({ page }) => {
    const mock = await mockRevflo(page, { show: true });
    await open(page, '/orders');

    await expect(card(page)).toBeVisible({ timeout: 20_000 });
    expect(mock.events).toContain('shown');
    await page.getByTestId('revflo-nudge-setup').click();

    await expect(page).toHaveURL(/tab=mobile-access/);
    await expect(revfloCard(page)).toBeVisible();
    await expect(revfloCard(page)).toHaveAttribute('data-setting-highlighted', 'true');
    await expect(card(page)).toHaveCount(0);
    await expect.poll(() => mock.events).toContain('accepted');
  });

  test('"Don\'t ask again" removes the card and keeps the button', async ({ page }) => {
    const mock = await mockRevflo(page, { show: true });
    await open(page, '/orders');

    await expect(card(page)).toBeVisible({ timeout: 20_000 });
    await page.getByTestId('revflo-nudge-never').click();
    await expect(card(page)).toHaveCount(0);
    expect(mock.events).toContain('declined');
    await expect(titleBarButton(page)).toBeVisible();
  });

  test('the button switches Settings tabs and keeps an unsaved edit', async ({ page }) => {
    await mockRevflo(page, { show: false });
    await open(page, '/settings');

    // The business name is the first field; it has no accessible name to select by.
    const name = page.getByRole('tabpanel').getByRole('textbox').first();
    await expect(name).toBeVisible({ timeout: 20_000 });
    await page.waitForLoadState('networkidle'); // late hydration must not race the edit
    await name.fill('Unsaved RevFlo Draft');
    await titleBarButton(page).click();

    await expect(page).toHaveURL(/tab=mobile-access/);
    await expect(revfloCard(page)).toBeVisible();
    await page.getByRole('button', { name: 'Store Details', exact: true }).click();
    await expect(name).toHaveValue('Unsaved RevFlo Draft');
  });

  test('both nudges go once a phone pairs, without a reload', async ({ page }) => {
    const mock = await mockRevflo(page, { show: true });
    await page.route('**/api/connect/status', (route) =>
      route.fulfill({
        json: {
          enabled: true,
          connection: 'connected',
          server_url: 'https://connect.flo.best',
          default_server_url: 'https://connect.flo.best',
          store_id: 'e2e',
          last_error: null,
          retry_at: null,
          last_connected_at: null,
          pairing: mock.paired
            ? null
            : { code: '123456', qr: 'e2e', expires_at: Date.now() + 600_000 },
          attempt: null,
        },
      }),
    );
    await page.route('**/api/connect/devices', (route) => route.fulfill({ json: { devices: [] } }));
    await open(page, '/orders');
    await expect(card(page)).toBeVisible({ timeout: 20_000 });
    await titleBarButton(page).click();
    await expect(revfloCard(page)).toBeVisible();

    mock.paired = true; // the next status poll shows the code was used
    await expect(page.getByTestId('revflo-nudge-button')).toHaveCount(0, { timeout: 10_000 });
    await expect(card(page)).toHaveCount(0);
  });

  test('a paired store sees neither surface', async ({ page }) => {
    const mock = await mockRevflo(page, { show: true, paired: true });
    await open(page, '/orders');

    await page.waitForTimeout(3_000); // longer than the card's settle delay
    await expect(page.getByTestId('revflo-nudge-button')).toHaveCount(0);
    await expect(card(page)).toHaveCount(0);
    expect(mock.events).toEqual([]);
  });

  test('page changes do not repeat the review eligibility check', async ({ page }) => {
    await mockRevflo(page, { show: false });
    let checks = 0;
    await page.route('**/api/review-prompt/eligibility', (route) => {
      checks += 1;
      return route.fulfill({ json: { decision: { show: false, reason: 'below_orders' } } });
    });
    await open(page, '/orders', 'msstore');
    await expect.poll(() => checks, { timeout: 20_000 }).toBe(1);

    await page.locator('a[href^="/customers"]').first().click();
    await expect(page).toHaveURL(/customers/);
    await page.waitForTimeout(3_000); // longer than the settle delay
    expect(checks).toBe(1);
  });

  test('never shares the screen with the review card', async ({ page }) => {
    const mock = await mockRevflo(page, { show: true });
    const reviewEvents: string[] = [];
    await page.route('**/api/review-prompt/eligibility', (route) =>
      route.fulfill({
        json: {
          decision: { show: true, variant: 'dayClose' },
          destination: 'msstore',
          orders: 240,
          days: 12,
        },
      }),
    );
    await page.route('**/api/review-prompt/events', async (route) => {
      reviewEvents.push((route.request().postDataJSON() as { event: string }).event);
      await route.fulfill({ json: { success: true } });
    });
    await open(page, '/orders', 'msstore');

    const either = page.locator('[data-testid="revflo-nudge"], [data-testid="review-prompt"]');
    await expect(either).toHaveCount(1, { timeout: 20_000 });
    await page.waitForTimeout(3_000);
    await expect(either).toHaveCount(1);
    // Only the one on screen used up an ask.
    expect([...mock.events, ...reviewEvents].filter((e) => e === 'shown')).toHaveLength(1);
  });

  for (const width of [1024, 1280]) {
    test(`the title bar fits three pills at ${width}px`, async ({ page }, testInfo) => {
      await page.setViewportSize({ width, height: 800 });
      await mockRevflo(page, { show: true });
      await open(page, '/orders', 'msstore');
      await expect(titleBarButton(page)).toBeVisible({ timeout: 20_000 });
      const bar = page.getByTestId('desktop-title-bar');
      await expect(bar.getByTestId('review-flo-cafe-button')).toBeVisible();
      await expect(bar.locator('[data-tour="support-flo-cafe"]')).toBeVisible();
      await expect(card(page)).toBeVisible({ timeout: 20_000 });

      const name = await bar.locator('.flo-title-bar__identity > span').boundingBox();
      const pill = await titleBarButton(page).boundingBox();
      const last = await bar.locator('[data-tour="support-flo-cafe"]').boundingBox();
      expect(name!.x + name!.width).toBeLessThanOrEqual(pill!.x);
      expect(last!.x + last!.width).toBeLessThanOrEqual(width);

      await page.screenshot({ path: testInfo.outputPath(`revflo-card-${width}.png`) });
      await bar.screenshot({ path: testInfo.outputPath(`revflo-titlebar-${width}.png`) });
    });
  }
});
