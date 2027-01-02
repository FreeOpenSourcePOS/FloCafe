import { test, expect, type APIRequestContext, type Page } from '@playwright/test';
import { E2E_BASE_URL, E2E_KDS_BASE_URL, E2E_SERVER_APP_BASE_URL } from './helpers/urls';
import { E2E_PASSWORD, getE2eToken } from './helpers/test-auth';
import { mockRoadmap } from './helpers/roadmap-mock';

/** The roadmap on the screens without a title bar: the kitchen display and the Server App. */

const VOTE_FAILED = 'Your vote was not saved. Please try again.';

const managerHeaders = () => ({
  Authorization: `Bearer ${getE2eToken('e2e-manager', 'manager@flo.local', 'manager')}`,
});
const ownerHeaders = () => ({ Authorization: `Bearer ${getE2eToken()}` });

const panel = (page: Page) => page.getByTestId('roadmap-panel');
const upvote = (page: Page, id: string) =>
  page.getByTestId(`roadmap-item-${id}`).getByRole('button', { name: `Vote for Feature ${id}` });
const bodyPointerEvents = (page: Page) => page.evaluate(() => document.body.style.pointerEvents);

async function createOk(
  request: APIRequestContext,
  path: string,
  headers: Record<string, string>,
  data: unknown,
) {
  const res = await request.post(`${E2E_BASE_URL}${path}`, { headers, data });
  expect(res.status(), `POST ${path}`).toBe(201);
  return res.json();
}

async function signInKds(page: Page, email = 'owner@flo.local') {
  await page.goto(`${E2E_KDS_BASE_URL}/kds-standalone`);
  await page.getByTestId('kds-login-email').fill(email);
  await page.getByTestId('kds-login-password').fill(E2E_PASSWORD);
  await page.getByTestId('kds-login-submit').click();
  await expect(page.getByTestId('kds-workspace')).toBeVisible();
}

async function openKdsRoadmap(page: Page) {
  await page.getByTestId('roadmap-button').click();
  await expect(panel(page)).toBeVisible();
}

async function openServerApp(page: Page, token: string) {
  await page.goto(`${E2E_SERVER_APP_BASE_URL}/server-standalone`);
  await page.evaluate((tok) => {
    localStorage.setItem('flocafe:server-app-token', tok);
    localStorage.setItem('pos-settings', JSON.stringify({ state: { language: 'en' } }));
  }, token);
  await page.reload();
  await expect(page.getByTestId('server-app-menu-button')).toBeVisible();
}

const serverToken = () => getE2eToken('e2e-server', 'server@flo.local', 'server');

async function openCaptainRoadmap(page: Page) {
  await page.getByTestId('server-app-menu-button').click();
  await page.getByTestId('server-app-roadmap-item').click();
  await expect(panel(page)).toBeVisible();
}

test.beforeEach(async ({ request }) => {
  await request.put(`${E2E_BASE_URL}/api/settings/language`, {
    headers: managerHeaders(),
    data: { value: 'en' },
  });
});

test.describe('Roadmap on the kitchen display', () => {
  test('lists and votes through its own origin, and closes on one tap', async ({ page }) => {
    const mock = await mockRoadmap(page);
    await signInKds(page);
    expect(mock.lists).toEqual([]);

    await openKdsRoadmap(page);
    await upvote(page, 'one').click();
    await expect(upvote(page, 'one')).toContainText('9 stores');
    expect(mock.votes).toEqual([{ id: 'one', body: { voted: true } }]);
    expect(new Set(mock.origins)).toEqual(new Set([new URL(E2E_KDS_BASE_URL).origin]));

    await panel(page).getByRole('button', { name: 'Close' }).click();
    await expect(panel(page)).toHaveCount(0);
    await openKdsRoadmap(page);
    await expect(upvote(page, 'one')).toBeVisible();
    await page.mouse.click(10, 300);
    await expect(panel(page)).toHaveCount(0);
    expect(await bodyPointerEvents(page)).not.toBe('none');
  });

  test('closes by itself after a minute without activity', async ({ page }) => {
    await page.clock.install();
    await mockRoadmap(page);
    await signInKds(page);
    await openKdsRoadmap(page);
    await expect(upvote(page, 'one')).toBeVisible();

    await page.clock.fastForward('00:59');
    const box = (await panel(page).boundingBox())!;
    await page.mouse.move(box.x + 100, box.y + 200);
    await page.clock.fastForward('00:59');
    await expect(panel(page)).toBeVisible();
    await page.keyboard.press('Shift');
    await page.clock.fastForward('00:59');
    await expect(panel(page)).toBeVisible();

    await page.clock.fastForward('00:02');
    await expect(panel(page)).toHaveCount(0);
  });

  test('keeps new orders arriving behind the open panel', async ({ page, request }) => {
    await mockRoadmap(page);
    await signInKds(page);
    await openKdsRoadmap(page);

    const { order } = await createOk(request, '/api/orders', managerHeaders(), {
      type: 'takeaway',
      items: [{ product_id: 'e2e-product', quantity: 1 }],
    });

    await expect(
      page.getByTestId('kds-workspace').getByText(String(order.order_number)).first(),
    ).toBeVisible({ timeout: 15_000 });
    await expect(panel(page)).toBeVisible();
  });

  test('cloud off offers the owner no settings button', async ({ page }) => {
    await mockRoadmap(page, { access: 'cloud_off' });
    await signInKds(page);
    await openKdsRoadmap(page);

    const notice = panel(page).getByTestId('roadmap-notice');
    await expect(notice).toContainText('Turn on cloud services to vote');
    await expect(notice).not.toContainText('Ask the owner');
    await expect(notice.getByRole('button')).toHaveCount(0);
    await expect(upvote(page, 'one')).toBeDisabled();
  });

  test('cloud off asks kitchen staff to speak to the owner', async ({ page, request }) => {
    const email = `roadmap-chef-${Date.now()}@flo.local`;
    const { staff } = await createOk(request, '/api/staff', ownerHeaders(), {
      name: 'Roadmap Chef',
      email,
      password: E2E_PASSWORD,
      role: 'chef',
    });
    try {
      await mockRoadmap(page, { access: 'cloud_off' });
      await signInKds(page, email);
      await openKdsRoadmap(page);

      const notice = panel(page).getByTestId('roadmap-notice');
      await expect(notice).toContainText('Ask the owner to turn on cloud services to vote');
      await expect(notice.getByRole('button')).toHaveCount(0);
    } finally {
      await request.post(`${E2E_BASE_URL}/api/staff/${staff.id}/deactivate`, {
        headers: ownerHeaders(),
      });
    }
  });

  test('says when a vote fails', async ({ page }) => {
    await mockRoadmap(page, { voteFails: true });
    await signInKds(page);
    await openKdsRoadmap(page);

    await upvote(page, 'one').click();
    await expect(page.getByText(VOTE_FAILED)).toBeVisible();
    await expect(upvote(page, 'one')).toHaveAttribute('aria-pressed', 'false');
  });

  test('fits the header at 768px', async ({ page }) => {
    await mockRoadmap(page);
    await page.setViewportSize({ width: 768, height: 1024 });
    await signInKds(page);

    const button = page.getByTestId('roadmap-button');
    const box = (await button.boundingBox())!;
    expect(box.width).toBeGreaterThanOrEqual(44);
    expect(box.height).toBeGreaterThanOrEqual(44);

    const row = page.locator('[data-tour="kds-header"] > div');
    expect(await row.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);
    // One line: the 44px controls plus the view switch's padding.
    expect((await row.boundingBox())!.height).toBeLessThanOrEqual(52);
    const logout = (await row.getByRole('button', { name: 'Logout' }).boundingBox())!;
    expect(logout.x + logout.width).toBeLessThanOrEqual(768);
  });
});

test.describe('Roadmap in the Server App', () => {
  test('votes from the menu and leaves the draft alone', async ({ page, request }) => {
    const tableName = `Roadmap ${Date.now()}`;
    await createOk(request, '/api/tables', managerHeaders(), { number: tableName, capacity: 2 });
    const mock = await mockRoadmap(page);
    await openServerApp(page, serverToken());
    await page.getByRole('button', { name: new RegExp(tableName) }).click();
    const search = page.getByTestId('pos-product-grid').getByPlaceholder('Search menu');
    await search.fill('E2E Coffee');
    await search.press('Enter');
    const note = page.getByPlaceholder('Order notes (optional)').first();
    await note.fill('Window seat');
    const ticket = page.locator('main > section').last();
    await expect(ticket).toContainText('E2E Coffee');
    const before = await ticket.innerText();

    await openCaptainRoadmap(page);
    await upvote(page, 'one').click();
    await expect(upvote(page, 'one')).toContainText('9 stores');
    expect(new Set(mock.origins)).toEqual(new Set([new URL(E2E_SERVER_APP_BASE_URL).origin]));
    await panel(page).getByRole('button', { name: 'Close' }).click();
    await expect(panel(page)).toHaveCount(0);

    await expect(note).toHaveValue('Window seat');
    expect(await ticket.innerText()).toBe(before);
    expect(await bodyPointerEvents(page)).not.toBe('none');

    // The menu still reaches the credentials dialog afterwards, and it stays open.
    await page.getByTestId('server-app-menu-button').click();
    await page.getByTestId('server-app-change-credentials-button').click();
    const dialog = page.getByTestId('account-credentials-dialog');
    await expect(dialog).toBeVisible();
    await page.getByTestId('self-current-password').fill('typed');
    await expect(dialog).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    expect(await bodyPointerEvents(page)).not.toBe('none');
  });

  test('typing a search holds off the auto-lock, which later closes the panel', async ({
    page,
  }) => {
    await page.clock.install();
    await page.route('**/api/settings/auto_lock_minutes', (route) =>
      route.fulfill({ json: { setting: { value: '1' } } }),
    );
    await page.route('**/api/auth/logout', (route) => route.fulfill({ json: {} }));
    await mockRoadmap(page);
    const autoLockLoaded = page.waitForResponse((res) =>
      res.url().includes('/api/settings/auto_lock_minutes'),
    );
    await openServerApp(page, serverToken());
    await autoLockLoaded;
    await openCaptainRoadmap(page);
    await panel(page).getByRole('searchbox').click();

    await page.clock.fastForward('00:59');
    await page.keyboard.press('a');
    await page.clock.fastForward('00:59');
    await expect(panel(page)).toBeVisible();

    await page.clock.fastForward('00:02');
    await expect(page.getByRole('button', { name: /sign in/i })).toBeVisible();
    await expect(panel(page)).toHaveCount(0);
    expect(await bodyPointerEvents(page)).not.toBe('none');
  });

  test('fits a 375px phone', async ({ page }) => {
    await mockRoadmap(page, { totalPages: 2 });
    await page.setViewportSize({ width: 375, height: 760 });
    await openServerApp(page, serverToken());
    const noOverflow = () =>
      page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);
    expect(await noOverflow()).toBe(true);

    await page.getByTestId('server-app-menu-button').click();
    for (const id of ['server-app-roadmap-item', 'server-app-change-credentials-button']) {
      // Polled: the menu zooms in, which briefly shrinks its boxes.
      await expect
        .poll(async () => (await page.getByTestId(id).boundingBox())!.height)
        .toBeGreaterThanOrEqual(44);
    }
    await page.getByTestId('server-app-roadmap-item').click();

    await expect(upvote(page, 'two')).toBeVisible();
    await expect.poll(async () => (await panel(page).boundingBox())!.x).toBe(0);
    expect((await panel(page).boundingBox())!.width).toBe(375);
    expect(
      await page.getByTestId('roadmap-list').evaluate((el) => el.scrollWidth - el.clientWidth),
    ).toBeLessThanOrEqual(0);
  });

  test('says when a vote fails', async ({ page }) => {
    await mockRoadmap(page, { voteFails: true });
    await openServerApp(page, serverToken());
    await openCaptainRoadmap(page);

    await upvote(page, 'one').click();
    await expect(page.getByText(VOTE_FAILED)).toBeVisible();
    // Exactly one: a second toaster on the page would announce every message twice.
    await expect(page.getByText(VOTE_FAILED)).toHaveCount(1);
    await expect(upvote(page, 'one')).toHaveAttribute('aria-pressed', 'false');
  });
});
