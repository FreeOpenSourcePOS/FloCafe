import { test, expect, type Page, type Route } from '@playwright/test';
import type { RoadmapAccess, RoadmapItem, RoadmapPage } from '../../shared/roadmap';
import { E2E_BASE_URL as BASE } from './helpers/urls';
import { loginWithPassword } from './helpers/test-auth';
import { stubDesktop } from './helpers/desktop-stub';

/** The roadmap API is mocked; FloAdmin, offline mode and vote storage are the backend suites' job. */

const API = /\/api\/roadmap(\/|\?|$)/;

type ListRequest = { group: string; q: string; page: string };
type VoteRequest = { id: string; body: unknown };

type Mock = {
  access: RoadmapAccess;
  totalPages: number;
  voteFails: boolean;
  countsFrom: string | null;
  lists: ListRequest[];
  votes: VoteRequest[];
  /** Holds the reply until released, to order replies in a test. */
  holdSearch: Map<string, Promise<void>>;
  holdVote: Promise<void> | null;
};

function item(id: string, patch: Partial<RoadmapItem> = {}): RoadmapItem {
  return {
    id,
    title: `Feature ${id}`,
    summary: `Summary of ${id}`,
    category: 'Orders',
    status: 'under_review',
    note: null,
    issue_number: null,
    issue_url: null,
    can_vote: true,
    voted: false,
    store_count: 4,
    ...patch,
  };
}

function itemsFor({ group, q, page }: ListRequest): RoadmapItem[] {
  if (q === 'nothing') return [];
  if (q) return [item(`match-${q}`)];
  if (group === 'planned') return [item('planned', { status: 'in_progress', can_vote: false })];
  if (group === 'shipped') return [item('shipped', { status: 'shipped', can_vote: false })];
  if (page !== '1') return [item(`page-${page}`)];
  return [item('one'), item('two', { note: 'A note about two', store_count: 1 })];
}

async function mockRoadmap(page: Page, options: Partial<Mock> = {}): Promise<Mock> {
  const mock: Mock = {
    access: 'open',
    totalPages: 1,
    voteFails: false,
    countsFrom: null,
    lists: [],
    votes: [],
    holdSearch: new Map(),
    holdVote: null,
    ...options,
  };
  await page.route(API, async (route: Route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (request.method() === 'PUT') {
      const id = url.pathname.split('/').at(-2)!;
      const body = request.postDataJSON() as { voted: boolean };
      mock.votes.push({ id, body });
      await mock.holdVote;
      if (mock.voteFails) {
        await route.fulfill({ status: 500, json: { error: 'server text', code: 'unknown' } });
        return;
      }
      // Deliberately not the optimistic +1, to show the server's number wins.
      await route.fulfill({ json: { id, voted: body.voted, store_count: body.voted ? 9 : 4 } });
      return;
    }
    const query = {
      group: url.searchParams.get('group') ?? '',
      q: url.searchParams.get('q') ?? '',
      page: url.searchParams.get('page') ?? '',
    };
    mock.lists.push(query);
    await mock.holdSearch.get(query.q);
    const items = itemsFor(query);
    const json: RoadmapPage = {
      access: mock.access,
      items,
      page: Number(query.page),
      total: items.length,
      total_pages: mock.totalPages,
      votes_count_from: mock.countsFrom,
    };
    await route.fulfill({ json });
  });
  return mock;
}

function gate(): { wait: Promise<void>; release: () => void } {
  let release = () => {};
  const wait = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { wait, release };
}

async function signIn(page: Page, path = '/orders', email = 'owner@flo.local') {
  await loginWithPassword(page, email);
  await stubDesktop(page, 'direct');
  await page.goto(`${BASE}${path}`);
}

const button = (page: Page) => page.getByTestId('desktop-title-bar').getByTestId('roadmap-button');
const panel = (page: Page) => page.getByTestId('roadmap-panel');
const row = (page: Page, id: string) => page.getByTestId(`roadmap-item-${id}`);
const upvote = (page: Page, id: string) =>
  row(page, id).getByRole('button', { name: `Vote for Feature ${id}` });

async function openPanel(page: Page) {
  await button(page).click();
  await expect(panel(page)).toBeVisible();
}

test.describe('Roadmap', () => {
  test('sits beside Support and loads nothing until opened', async ({ page }) => {
    const mock = await mockRoadmap(page);
    await signIn(page);

    const bar = page.getByTestId('desktop-title-bar');
    await expect(button(page)).toBeVisible({ timeout: 20_000 });
    await expect(bar.locator('[data-tour="support-flo-cafe"]')).toBeVisible();
    await page.waitForLoadState('networkidle');
    expect(mock.lists).toEqual([]);

    await openPanel(page);
    await expect(row(page, 'one')).toBeVisible();
    expect(mock.lists).toEqual([{ group: 'vote', q: '', page: '1' }]);

    await page.keyboard.press('Escape');
    await expect(panel(page)).toHaveCount(0);
    await expect(button(page)).toBeFocused();
    await openPanel(page);
    await expect.poll(() => mock.lists.length).toBe(2);
  });

  test('is absent on the kitchen screen', async ({ page }) => {
    await mockRoadmap(page);
    await signIn(page, '/kds');
    await expect(page.getByTestId('desktop-title-bar')).toBeVisible({ timeout: 20_000 });
    await expect(page.getByTestId('roadmap-button')).toHaveCount(0);
  });

  test('votes and takes the vote back, keeping the order', async ({ page }) => {
    const mock = await mockRoadmap(page);
    await signIn(page);
    await openPanel(page);

    await expect(upvote(page, 'one')).toHaveAttribute('aria-pressed', 'false');
    await expect(upvote(page, 'one')).toContainText('4 stores');
    await expect(upvote(page, 'two')).toContainText('1 store');
    const size = await upvote(page, 'one').boundingBox();
    expect(size!.height).toBeGreaterThanOrEqual(44);
    expect(size!.width).toBeGreaterThanOrEqual(44);

    await upvote(page, 'one').click();
    await expect(upvote(page, 'one')).toContainText('9 stores');
    await expect(upvote(page, 'one')).toHaveAttribute('aria-pressed', 'true');
    await upvote(page, 'one').click();
    await expect(upvote(page, 'one')).toContainText('4 stores');
    await expect(upvote(page, 'one')).toHaveAttribute('aria-pressed', 'false');
    expect(mock.votes).toEqual([
      { id: 'one', body: { voted: true } },
      { id: 'one', body: { voted: false } },
    ]);
    await expect(panel(page).getByRole('listitem').first()).toContainText('Feature one');
    expect(mock.lists).toHaveLength(1);
  });

  test('updates at once, then rolls back with a plain message on failure', async ({ page }) => {
    const hold = gate();
    await mockRoadmap(page, { voteFails: true, holdVote: hold.wait });
    await signIn(page);
    await openPanel(page);

    await upvote(page, 'one').click();
    await expect(upvote(page, 'one')).toContainText('5 stores');
    await expect(upvote(page, 'one')).toHaveAttribute('aria-pressed', 'true');
    hold.release();

    await expect(page.getByText('Your vote was not saved. Please try again.')).toBeVisible();
    await expect(upvote(page, 'one')).toContainText('4 stores');
    await expect(upvote(page, 'one')).toHaveAttribute('aria-pressed', 'false');
    await expect(page.getByText('server text')).toHaveCount(0);
  });

  test('a double tap sends one request', async ({ page }) => {
    const hold = gate();
    const mock = await mockRoadmap(page, { holdVote: hold.wait });
    await signIn(page);
    await openPanel(page);

    await upvote(page, 'one').dblclick();
    await upvote(page, 'one').click({ force: true });
    hold.release();
    await expect(upvote(page, 'one')).toContainText('9 stores');
    expect(mock.votes).toEqual([{ id: 'one', body: { voted: true } }]);
  });

  test('tabs show their own items and restart at page one', async ({ page }) => {
    const mock = await mockRoadmap(page, { totalPages: 3 });
    await signIn(page);
    await openPanel(page);

    await panel(page).getByRole('button', { name: 'Next' }).click();
    await expect(row(page, 'page-2')).toBeVisible();

    await panel(page).getByRole('tab', { name: 'Planned' }).click();
    await expect(row(page, 'planned')).toContainText('In progress');
    expect(mock.lists.at(-1)).toEqual({ group: 'planned', q: '', page: '1' });

    await panel(page).getByRole('tab', { name: 'Shipped' }).click();
    await expect(row(page, 'shipped')).toContainText('4 stores');
    await expect(row(page, 'shipped').getByRole('button')).toHaveCount(0);
    expect(mock.lists.at(-1)).toEqual({ group: 'shipped', q: '', page: '1' });
  });

  test('search keeps focus, returns to page one and ignores a slow old reply', async ({ page }) => {
    const slow = gate();
    const mock = await mockRoadmap(page, {
      totalPages: 2,
      holdSearch: new Map([['slow', slow.wait]]),
    });
    await signIn(page);
    await openPanel(page);
    await panel(page).getByRole('button', { name: 'Next' }).click();
    await expect(row(page, 'page-2')).toBeVisible();

    const search = panel(page).getByRole('searchbox');
    await search.fill('slow');
    await expect.poll(() => mock.lists.at(-1)).toEqual({ group: 'vote', q: 'slow', page: '1' });
    await search.fill('fast');
    await expect(row(page, 'match-fast')).toBeVisible();
    await expect(search).toBeFocused();

    const lateReply = page.waitForResponse((res) => res.url().includes('q=slow'));
    slow.release();
    await lateReply;
    await page.waitForTimeout(500); // give a wrongly applied reply time to render
    await expect(row(page, 'match-fast')).toBeVisible();
    await expect(row(page, 'match-slow')).toHaveCount(0);

    await search.fill('nothing');
    await expect(panel(page).getByText('Nothing found for your search.')).toBeVisible();
  });

  test('pages through the list and starts each page at the top', async ({ page }) => {
    const mock = await mockRoadmap(page, { totalPages: 2 });
    await page.setViewportSize({ width: 1024, height: 420 });
    await signIn(page);
    await openPanel(page);

    const previous = panel(page).getByRole('button', { name: 'Previous' });
    const next = panel(page).getByRole('button', { name: 'Next' });
    await expect(previous).toBeDisabled();
    await next.click();
    await expect(row(page, 'page-2')).toBeVisible();
    await expect(next).toBeDisabled();
    expect(await page.getByTestId('roadmap-list').evaluate((el) => el.scrollTop)).toBe(0);
    await previous.click();
    await expect(row(page, 'one')).toBeVisible();
    expect(mock.lists.map((list) => list.page)).toEqual(['1', '2', '1']);
  });

  test('says when saved votes start counting', async ({ page }) => {
    await mockRoadmap(page, { countsFrom: '2999-06-15T00:00:00.000Z' });
    await signIn(page);
    await openPanel(page);
    // An earlier spec may leave the store on the Buddhist calendar, where 2999 is 3542.
    await expect(panel(page).getByText(/will count from .*(2999|3542)/)).toBeVisible();
    await expect(panel(page).getByText("They aren't a promise.")).toBeVisible();
  });

  test('cloud off leads the owner to the Cloud Services setting', async ({ page }) => {
    const mock = await mockRoadmap(page, { access: 'cloud_off' });
    await signIn(page);
    await openPanel(page);

    await expect(panel(page).getByText('Turn on cloud services to vote')).toBeVisible();
    await expect(upvote(page, 'one')).toBeDisabled();
    await panel(page).getByRole('button', { name: 'Open settings' }).click();

    await expect(page).toHaveURL(/tab=privacy/);
    await expect(panel(page)).toHaveCount(0);
    await expect(page.locator('[data-setting-section="cloud-services"]')).toBeVisible();
    expect(mock.votes).toEqual([]);
  });

  test('cloud off asks a waiter to speak to the owner', async ({ page }) => {
    await mockRoadmap(page, { access: 'cloud_off' });
    await signIn(page, '/orders', 'server@flo.local');
    await openPanel(page);

    await expect(
      panel(page).getByText('Ask the owner to turn on cloud services to vote'),
    ).toBeVisible();
    await expect(panel(page).getByRole('button', { name: 'Open settings' })).toHaveCount(0);
    await expect(upvote(page, 'one')).toBeDisabled();
  });

  test('offline mode locks voting and offers no way to turn it off', async ({ page }) => {
    await mockRoadmap(page, { access: 'offline' });
    await signIn(page);
    await openPanel(page);

    const notice = panel(page).getByTestId('roadmap-notice');
    await expect(notice).toHaveText('Voting is not available while Offline mode is on.');
    await expect(notice.getByRole('button')).toHaveCount(0);
    await expect(upvote(page, 'one')).toBeDisabled();
  });

  test('an unreachable server locks voting until Try again works', async ({ page }) => {
    const mock = await mockRoadmap(page, { access: 'unreachable' });
    await signIn(page);
    await openPanel(page);

    await expect(panel(page).getByText(/could not be reached/)).toBeVisible();
    await expect(upvote(page, 'one')).toBeDisabled();
    mock.access = 'open';
    await panel(page).getByRole('button', { name: 'Try again' }).click();
    await expect(upvote(page, 'one')).toBeEnabled();
    expect(mock.lists).toHaveLength(2);
  });

  test('leaves the cart alone and keeps scans and shortcuts out', async ({ page }) => {
    await mockRoadmap(page);
    await signIn(page, '/pos');
    await page.getByTestId('pos-product-card').first().click();
    await expect(page.getByTestId('cart-item')).toHaveCount(1);
    const cart = await page.getByTestId('cart-item').first().innerText();
    const unknownBarcode = page.getByText('No product found for barcode 99999999');

    await openPanel(page);
    await page.keyboard.type('99999999');
    await page.keyboard.press('Enter');
    await page.keyboard.press('?');
    await panel(page).getByRole('searchbox').click();
    await page.keyboard.type('+-/');
    await expect(panel(page).getByRole('searchbox')).toHaveValue('+-/');
    await expect(unknownBarcode).toHaveCount(0);
    await expect(page.getByTestId('keyboard-shortcuts-modal')).toHaveCount(0);

    await page.keyboard.press('Escape');
    // A search field swallows the first Escape to clear itself in some browsers.
    if (await panel(page).isVisible()) await page.keyboard.press('Escape');
    await expect(panel(page)).toHaveCount(0);
    await expect(page.getByTestId('cart-item')).toHaveCount(1);
    expect(await page.getByTestId('cart-item').first().innerText()).toBe(cart);

    // The same scan does reach the POS once the panel is closed.
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await page.keyboard.type('99999999');
    await page.keyboard.press('Enter');
    await expect(unknownBarcode).toBeVisible();
  });

  test('fits a 390px phone', async ({ page }) => {
    await mockRoadmap(page, { totalPages: 2 });
    await page.setViewportSize({ width: 390, height: 780 });
    await loginWithPassword(page, 'owner@flo.local');
    await page.goto(`${BASE}/orders`);

    const trigger = page.getByTestId('roadmap-button');
    await expect(trigger).toBeVisible({ timeout: 20_000 });
    const target = await trigger.boundingBox();
    expect(target!.width).toBeGreaterThanOrEqual(44);
    expect(target!.height).toBeGreaterThanOrEqual(44);
    expect(target!.x + target!.width).toBeLessThanOrEqual(390);

    await trigger.click();
    await expect(row(page, 'two')).toBeVisible();
    await expect.poll(async () => (await panel(page).boundingBox())!.x).toBe(0);
    expect((await panel(page).boundingBox())!.width).toBe(390);
    const overflow = await page
      .getByTestId('roadmap-list')
      .evaluate((el) => el.scrollWidth - el.clientWidth);
    expect(overflow).toBeLessThanOrEqual(0);
  });
});
