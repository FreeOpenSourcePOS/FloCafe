import { test, expect, type Page } from '@playwright/test';
import { E2E_BASE_URL as BASE } from './helpers/urls';
import { loginWithPassword } from './helpers/test-auth';

/**
 * The review card and button only render inside the desktop app, so these specs stub
 * `window.electronAPI` as a store install after signing in (the login page needs the browser
 * build) and mock the review-prompt API.
 */

type Recorded = { events: string[] };

async function stubDesktop(page: Page, channel: string) {
  await page.addInitScript((distributionChannel) => {
    const w = window as unknown as Record<string, unknown>;
    w.__reviewOpened = [] as string[];
    // A fresh store offers the guided tour, which the card must yield to.
    localStorage.setItem('flo-tour-offered', '1');
    const known: Record<string, unknown> = {
      getAppInfo: async () => ({ version: '0.0.0-e2e', distributionChannel }),
      openReviewLink: async (destination: string) => {
        (w.__reviewOpened as string[]).push(destination);
        return { success: true };
      },
    };
    // Every other desktop method the shell calls is a no-op that can be awaited or used as an
    // unsubscribe function.
    const noop = () => {
      const settled = Promise.resolve(undefined);
      return Object.assign(() => undefined, {
        then: settled.then.bind(settled),
        catch: settled.catch.bind(settled),
      });
    };
    w.electronAPI = new Proxy(known, {
      get: (target, key) => (typeof key === 'string' && key in target ? target[key] : noop),
    });
  }, channel);
}

async function mockReviewApi(
  page: Page,
  options: { show: boolean; failDeclinedOnce?: boolean },
): Promise<Recorded> {
  const recorded: Recorded = { events: [] };
  // The e2e backend runs in offline mode, which is a store-health veto for the card.
  await page.route('**/api/diagnostics/runtime-summary', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        generatedAt: new Date().toISOString(),
        overallStatus: 'pass',
        services: [],
        attention: {
          offlineMode: false,
          backupOverdue: false,
          backupFailed: false,
          lanIpChanged: false,
          lanTlsAttention: false,
          lanTlsSeverity: null,
          servicesDegraded: false,
          integrationAttention: [],
        },
      }),
    }),
  );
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
