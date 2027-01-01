import { test, expect, type Page } from '@playwright/test';
import { E2E_BASE_URL as BASE } from './helpers/urls';
import { loginWithPassword } from './helpers/test-auth';
import { mockHealthyStore, stubDesktop } from './helpers/desktop-stub';

/**
 * The review card and button only render inside the desktop app, so these specs stub
 * `window.electronAPI` as a store install after signing in (the login page needs the browser
 * build) and mock the review-prompt API.
 */

type Recorded = { events: string[] };

async function mockReviewApi(
  page: Page,
  options: { show: boolean; failDeclinedOnce?: boolean },
): Promise<Recorded> {
  const recorded: Recorded = { events: [] };
  await mockHealthyStore(page);
  await page.route('**/api/review-prompt/eligibility', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        decision: options.show ? { show: true, variant: 'dayClose' } : { show: false },
        destination: 'msstore',
        orders: 240,
        days: 12,
      }),
    }),
  );
  let failDeclined = options.failDeclinedOnce ?? false;
  await page.route('**/api/review-prompt/events', async (route) => {
    const body = route.request().postDataJSON() as { event?: string };
    recorded.events.push(body?.event ?? '');
    if (body?.event === 'declined' && failDeclined) {
      failDeclined = false;
      await route.fulfill({ status: 500, contentType: 'application/json', body: '{}' });
      return;
    }
    await route.fulfill({ status: 200, contentType: 'application/json', body: '{"ok":true}' });
  });
  return recorded;
}

async function openedDestinations(page: Page): Promise<string[]> {
  return page.evaluate(() => (window as unknown as { __reviewOpened: string[] }).__reviewOpened);
}

test.describe('review prompt', () => {
  test('owner on a store install sees the card; snooze keeps the button', async ({ page }) => {
    await loginWithPassword(page, 'owner@flo.local');
    await stubDesktop(page, 'msstore');
    const recorded = await mockReviewApi(page, { show: true });
    await page.goto(`${BASE}/orders`);

    const card = page.getByTestId('review-prompt');
    await expect(card).toBeVisible({ timeout: 20_000 });
    await expect(card).toContainText('Another day in the books.');
    expect(recorded.events).toContain('shown');

    await page.getByTestId('review-prompt-later').click();
    await expect(card).toHaveCount(0);
    await expect.poll(() => recorded.events).toContain('snoozed');
    await expect(page.getByTestId('review-flo-cafe-button').first()).toBeVisible();
  });

  test('"Don\'t ask again" records the opt-out and the button stays', async ({ page }) => {
    await loginWithPassword(page, 'owner@flo.local');
    await stubDesktop(page, 'msstore');
    const recorded = await mockReviewApi(page, { show: true });
    await page.goto(`${BASE}/orders`);

    await expect(page.getByTestId('review-prompt')).toBeVisible({ timeout: 20_000 });
    await page.getByTestId('review-prompt-never').click();
    await expect(page.getByTestId('review-prompt')).toHaveCount(0);
    await expect.poll(() => recorded.events).toContain('declined');
    await expect(page.getByTestId('review-flo-cafe-button').first()).toBeVisible();
  });

  test('a failed opt-out keeps the card so it can be retried', async ({ page }) => {
    await loginWithPassword(page, 'owner@flo.local');
    await stubDesktop(page, 'msstore');
    const recorded = await mockReviewApi(page, { show: true, failDeclinedOnce: true });
    await page.goto(`${BASE}/orders`);

    const card = page.getByTestId('review-prompt');
    await expect(card).toBeVisible({ timeout: 20_000 });
    await page.getByTestId('review-prompt-never').click();
    await expect.poll(() => recorded.events.filter((e) => e === 'declined').length).toBe(1);
    await expect(card).toBeVisible();

    await page.getByTestId('review-prompt-never').click();
    await expect(card).toHaveCount(0);
    expect(recorded.events.filter((e) => e === 'declined')).toHaveLength(2);
  });

  test('accepting opens only the channel destination id', async ({ page }) => {
    await loginWithPassword(page, 'owner@flo.local');
    await stubDesktop(page, 'msstore');
    const recorded = await mockReviewApi(page, { show: true });
    await page.goto(`${BASE}/orders`);

    await expect(page.getByTestId('review-prompt')).toBeVisible({ timeout: 20_000 });
    await page.getByTestId('review-prompt-write').click();
    await expect.poll(() => openedDestinations(page)).toEqual(['msstore']);
    await expect.poll(() => recorded.events).toContain('accepted');
  });

  test('the title-bar button works without the card being eligible', async ({ page }) => {
    await loginWithPassword(page, 'owner@flo.local');
    await stubDesktop(page, 'msstore');
    const recorded = await mockReviewApi(page, { show: false });
    await page.goto(`${BASE}/orders`);

    const button = page.getByTestId('review-flo-cafe-button').first();
    await expect(button).toBeVisible({ timeout: 20_000 });
    await expect(page.getByTestId('review-prompt')).toHaveCount(0);
    await button.click();
    await expect.poll(() => openedDestinations(page)).toEqual(['msstore']);
    await expect.poll(() => recorded.events).toContain('accepted');
  });

  test('the Mac App Store gets the button but never the card', async ({ page }) => {
    await loginWithPassword(page, 'owner@flo.local');
    await stubDesktop(page, 'mas');
    const recorded = await mockReviewApi(page, { show: true });
    await page.goto(`${BASE}/orders`);

    await expect(page.getByTestId('review-flo-cafe-button').first()).toBeVisible({
      timeout: 20_000,
    });
    await page.waitForTimeout(3_000); // longer than the host's settle delay
    await expect(page.getByTestId('review-prompt')).toHaveCount(0);
    expect(recorded.events).not.toContain('shown');
  });

  test('direct installs show neither surface', async ({ page }) => {
    await loginWithPassword(page, 'owner@flo.local');
    await stubDesktop(page, 'direct');
    const recorded = await mockReviewApi(page, { show: true });
    await page.goto(`${BASE}/orders`);

    await page.waitForTimeout(3_000);
    await expect(page.getByTestId('review-flo-cafe-button')).toHaveCount(0);
    await expect(page.getByTestId('review-prompt')).toHaveCount(0);
    expect(recorded.events).toEqual([]);
  });

  test('staff without settings.manage see neither surface', async ({ page }) => {
    await loginWithPassword(page, 'server@flo.local');
    await stubDesktop(page, 'msstore');
    const recorded = await mockReviewApi(page, { show: true });
    await page.goto(`${BASE}/orders`);

    await page.waitForTimeout(3_000);
    await expect(page.getByTestId('review-flo-cafe-button')).toHaveCount(0);
    await expect(page.getByTestId('review-prompt')).toHaveCount(0);
    expect(recorded.events).toEqual([]);
  });

  test('the card never appears on the POS screen', async ({ page }) => {
    await loginWithPassword(page, 'owner@flo.local');
    await stubDesktop(page, 'msstore');
    const recorded = await mockReviewApi(page, { show: true });
    await page.goto(`${BASE}/pos`);

    await page.waitForTimeout(3_000);
    await expect(page.getByTestId('review-prompt')).toHaveCount(0);
    expect(recorded.events).not.toContain('shown');
  });
});
