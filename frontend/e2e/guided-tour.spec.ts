import { test, expect, type Page } from '@playwright/test';
import { loginWithPassword, setLanguage } from './helpers/test-auth';
import { E2E_BASE_URL as BASE } from './helpers/urls';
import { PAGE_TOURS } from '../src/lib/tour/tours';
import { runExplainTour, stepTitle } from './helpers/guided-tour';

const OPERATIONAL_TOURS = PAGE_TOURS.filter((tour) => tour.id !== 'settings');

test.describe('Guided tour (Explain mode)', () => {
  for (const tour of OPERATIONAL_TOURS) {
    test(`tour "${tour.id}" reaches every ungated step and writes nothing`, async ({
      page,
      request,
    }) => {
      test.setTimeout(90_000);
      test.skip(
        tour.route === '/kds',
        'The browser server reserves /kds for the KDS WebSocket; the board page only loads inside Electron.',
      );
      await runExplainTour(page, request, tour);
    });
  }

  test('keyboard shortcuts stay inert, typing keeps its arrows, and Back from the first step never strands', async ({
    page,
  }) => {
    test.setTimeout(90_000);
    await loginWithPassword(page, 'owner@flo.local');
    await setLanguage(page, 'en');
    await page.evaluate(() => localStorage.setItem('flo-tour-offered', '1'));
    await page.goto(`${BASE}/staff`);

    const popover = page.locator('[data-tour="tour-popover"]');
    const spotlight = page.locator('[data-tour="tour-spotlight"]');
    const counter = async () => (await popover.locator('p').first().innerText()).trim();
    await expect(page.locator('[data-tour="page-content"]')).toBeVisible({ timeout: 20_000 });
    await expect(async () => {
      if ((await spotlight.count()) === 0) {
        await page.evaluate(() =>
          window.dispatchEvent(
            new CustomEvent('flo:start-tour', { detail: { id: 'staff', mode: 'explain' } }),
          ),
        );
      }
      await expect(spotlight).toHaveCount(1, { timeout: 1_000 });
    }).toPass({ timeout: 20_000 });
    await expect(popover).toBeVisible({ timeout: 20_000 });

    await page.evaluate(() => {
      const w = window as unknown as { __keys: string[] };
      w.__keys = [];
      window.addEventListener('keydown', (event) => w.__keys.push(event.key));
      const input = document.createElement('input');
      input.id = 'tour-test-input';
      document.body.appendChild(input);
    });
    for (const key of ['F4', 'F8', '/', '+']) await page.keyboard.press(key);
    expect(
      await page.evaluate(() => (window as unknown as { __keys: string[] }).__keys),
      'no app shortcut may see a key during an Explain tour',
    ).toEqual([]);

    await page.evaluate(() => {
      const button = document.createElement('button');
      button.id = 'tour-test-button';
      button.addEventListener('click', () => (button.dataset.clicked = 'true'));
      document.body.appendChild(button);
      button.focus();
    });
    await page.keyboard.press('Enter');
    await page.keyboard.press('Space');
    await expect(page.locator('#tour-test-button')).not.toHaveAttribute('data-clicked', 'true');

    const first = await counter();
    await page.locator('#tour-test-input').focus();
    await page.keyboard.press('ArrowRight');
    expect(await counter(), 'arrows belong to a focused field').toBe(first);
    await page.locator('#tour-test-input').evaluate((el) => el.blur());

    await page.keyboard.press('ArrowRight');
    await expect.poll(counter).not.toBe(first);
    const second = await counter();

    await page.evaluate(() => {
      for (const el of document.querySelectorAll<HTMLElement>('[data-tour="nav-staff"]')) {
        el.style.display = 'none';
      }
    });
    await popover.getByRole('button', { name: 'Back' }).click();
    await expect(popover).toBeVisible({ timeout: 10_000 });
    await expect.poll(counter, { timeout: 10_000 }).toBe(second);
  });
});

test.describe('Guided tour behaviour', () => {
  const popoverOf = (page: Page) => page.locator('[data-tour="tour-popover"]');

  async function signIn(page: Page): Promise<void> {
    await loginWithPassword(page, 'owner@flo.local');
    await setLanguage(page, 'en');
    await page.evaluate(() => localStorage.setItem('flo-tour-offered', '1'));
  }

  async function start(page: Page, id: string, mode: 'explain' | 'practice'): Promise<void> {
    const spotlight = page.locator('[data-tour="tour-spotlight"]');
    await expect(page.locator('[data-tour="page-content"]')).toBeVisible({ timeout: 20_000 });
    await expect(async () => {
      if ((await spotlight.count()) === 0) {
        await page.evaluate(
          (detail) => window.dispatchEvent(new CustomEvent('flo:start-tour', { detail })),
          { id, mode },
        );
      }
      await expect(spotlight).toHaveCount(1, { timeout: 1_000 });
    }).toPass({ timeout: 20_000 });
    await expect(popoverOf(page)).toBeVisible({ timeout: 20_000 });
  }

  // Only the browser is told this is Demo mode; the shared server and its data are untouched.
  async function answerDemo(page: Page, demo: () => boolean): Promise<void> {
    await page.route('**/api/health', (route) =>
      route.fulfill({ json: { status: 'ok', demo: demo() } }),
    );
  }

  test('browser Back and Forward close the tour and keep its place', async ({ page }) => {
    test.setTimeout(90_000);
    await signIn(page);
    await page.goto(`${BASE}/pos`);
    const popover = popoverOf(page);

    // The tour's own navigation to /staff is the history entry that Back then leaves.
    await start(page, 'staff', 'explain');
    await popover.getByRole('button', { name: 'Next' }).click();
    await page.waitForURL(/\/staff\/?$/);
    await expect(popover).toBeVisible();

    await page.goBack();
    await page.waitForURL(/\/pos\/?$/);
    await expect(popover).toBeHidden();
    expect(
      await page.evaluate(() =>
        Object.keys(localStorage).some(
          (key) => key.startsWith('flo-tour-progress:') && key.endsWith(':staff'),
        ),
      ),
      'the place is saved for resuming',
    ).toBe(true);

    await start(page, 'pos', 'explain');
    await page.goForward();
    await page.waitForURL(/\/staff\/?$/);
    await expect(popover).toBeHidden();
  });

  test('the Demo training entry appears when the Demo answer arrives late', async ({ page }) => {
    await signIn(page);
    // Held rather than re-asked: a focus or poll would re-render the sidebar and hide the bug.
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    await page.route('**/api/health', async (route) => {
      await held;
      await route.fulfill({ json: { status: 'ok', demo: true } });
    });
    try {
      await page.goto(`${BASE}/staff`);
      const userMenu = page.locator('[data-slot="sidebar-footer"] [aria-haspopup="menu"]');
      await expect(userMenu).toBeVisible();
      // Wait for the page's own data to render while the health request is still held.
      await expect(page.getByText('owner@flo.local')).toBeVisible();
      await expect(page.locator('html')).not.toHaveAttribute('data-demo', 'true');

      release();
      await expect(page.locator('html')).toHaveAttribute('data-demo', 'true');
      await userMenu.click();
      await expect(page.getByRole('menuitem', { name: 'Start training tour' })).toBeVisible();
    } finally {
      release();
    }
  });

  test('the Practice order-type task needs an enabled button', async ({ page }) => {
    test.setTimeout(90_000);
    await answerDemo(page, () => true);
    await signIn(page);
    await page.goto(`${BASE}/pos`);
    await expect(page.locator('html')).toHaveAttribute('data-demo', 'true');
    const popover = popoverOf(page);
    const next = popover.getByRole('button', { name: 'Next' });
    const task = page.locator('[data-tour="tour-practice-task"]');

    await page.evaluate(() => {
      for (const key of Object.keys(localStorage)) {
        if (key.startsWith('flo-tour-progress:')) localStorage.removeItem(key);
      }
    });
    await start(page, 'pos', 'practice');
    for (let i = 0; i < 4 && !(await task.isVisible()); i += 1) {
      const counter = await popover.locator('p').first().innerText();
      await next.click();
      await expect(popover.locator('p').first()).not.toHaveText(counter);
    }
    await expect(task).toBeVisible();

    const group = page.locator('[data-tour="pos-order-types"]');
    // The 2px padding left of the first button is background: inside the group, on no control.
    const height = await group.evaluate((el) => el.clientHeight);
    await group.click({ position: { x: 1, y: height / 2 } });
    await expect(next).toBeDisabled();

    await group.locator('button:enabled').first().click();
    await expect(next).toBeEnabled();
  });
  async function startPosPractice(page: Page): Promise<void> {
    await answerDemo(page, () => true);
    await signIn(page);
    await page.goto(`${BASE}/pos`);
    await expect(page.locator('html')).toHaveAttribute('data-demo', 'true');
    await page.evaluate(() => {
      for (const key of Object.keys(localStorage)) {
        if (key.startsWith('flo-tour-progress:')) localStorage.removeItem(key);
      }
    });
    await start(page, 'pos', 'practice');
  }

  async function reachStep(page: Page, title: string): Promise<void> {
    const popover = popoverOf(page);
    for (let i = 0; i < 8 && (await stepTitle(page)) !== title; i += 1) {
      const counter = await popover.locator('p').first().innerText();
      await popover.getByRole('button', { name: 'Next' }).click();
      await expect(popover.locator('p').first()).not.toHaveText(counter, { timeout: 10_000 });
    }
    await expect(popover.locator('h2')).toHaveText(title);
  }

  test('Practice lists its tasks and ticks each one only when it really happened', async ({
    page,
  }) => {
    test.setTimeout(120_000);
    await startPosPractice(page);
    const popover = popoverOf(page);
    const next = popover.getByRole('button', { name: 'Next' });
    const ticked = popover.locator('[data-tour="tour-practice-checklist"] [data-state="done"]');

    await reachStep(page, 'Order type');
    await page.locator('[data-tour="pos-order-types"] button:enabled').first().click();
    await expect(next).toBeEnabled();
    await next.click();

    await reachStep(page, 'Add items');
    await expect(next).toBeDisabled();
    await page.getByTestId('pos-product-card').first().click();
    await expect(page.getByTestId('cart-item')).toHaveCount(1);
    await expect(next).toBeEnabled();
    await next.click();

    await reachStep(page, 'The cart');
    const items = popover.locator('[data-tour="tour-practice-checklist"] li');
    await expect(items).toHaveCount(2);
    await expect(next).toBeDisabled();
    await page.locator('[data-tour="pos-cart-plus"]').first().click();
    await expect(ticked).toHaveCount(1);
    await expect(next).toBeDisabled();
    await page.getByTestId('cart-item-remove-btn').first().click();
    await expect(page.getByTestId('cart-item')).toHaveCount(0);
    await expect(ticked).toHaveCount(2);
    await expect(next).toBeEnabled();
  });

  test('Skip this task lets a stuck learner move on', async ({ page }) => {
    test.setTimeout(90_000);
    await startPosPractice(page);
    const popover = popoverOf(page);
    const next = popover.getByRole('button', { name: 'Next' });
    const skip = popover.getByRole('button', { name: 'Skip this task' });
    await reachStep(page, 'Order type');
    await expect(next).toBeDisabled();
    await skip.click();
    await expect(next).toBeEnabled();
    await expect(skip).toHaveCount(0);
    await next.click();
    await reachStep(page, 'Add items');
    await expect(next).toBeDisabled();
  });

  test('Practice closes the tour when the learner leaves the step page, and keeps its place', async ({
    page,
  }) => {
    test.setTimeout(90_000);
    await startPosPractice(page);
    await reachStep(page, 'Order type');
    await page.locator('[data-tour="nav-orders"]').first().click();
    await expect(page).toHaveURL(/\/orders/);
    await expect(popoverOf(page)).toHaveCount(0);
    const saved = await page.evaluate(
      () => Object.entries(localStorage).find(([key]) => key.startsWith('flo-tour-progress:'))?.[1],
    );
    expect(saved).toBe('pos-order-types');

    // Resuming from the other page navigates back to the saved step without aborting on stale ready state.
    await start(page, 'pos', 'practice');
    await expect(page).toHaveURL(/\/pos\/?$/);
    await expect(popoverOf(page).locator('h2')).toHaveText('Order type');
    await expect(popoverOf(page).getByRole('button', { name: 'Next' })).toBeDisabled();
  });

  test('Add items ticks when incrementing an existing cart item and on mobile with cart closed', async ({
    page,
  }) => {
    test.setTimeout(120_000);
    await answerDemo(page, () => true);
    await signIn(page);
    await page.goto(`${BASE}/pos`);
    await expect(page.locator('html')).toHaveAttribute('data-demo', 'true');

    // Pre-populate the cart with the first product before starting Practice.
    const firstProduct = page.getByTestId('pos-product-card').first();
    await firstProduct.click();
    await expect(page.getByTestId('cart-item')).toHaveCount(1);

    await page.evaluate(() => {
      for (const key of Object.keys(localStorage)) {
        if (key.startsWith('flo-tour-progress:')) localStorage.removeItem(key);
      }
    });
    await start(page, 'pos', 'practice');
    const popover = popoverOf(page);
    const next = popover.getByRole('button', { name: 'Next' });

    await reachStep(page, 'Order type');
    await page.locator('[data-tour="pos-order-types"] button:enabled').first().click();
    await expect(next).toBeEnabled();
    await next.click();

    await reachStep(page, 'Add items');
    await expect(next).toBeDisabled();
    // Clicking the same product increments its quantity without adding a new cart row.
    await firstProduct.click();
    await expect(page.getByTestId('cart-item')).toHaveCount(1);
    await expect(page.getByTestId('cart-item-qty').first()).toHaveText('2');
    await expect(next).toBeEnabled();
    await page.keyboard.press('Escape');
    await expect(popover).toHaveCount(0);

    // On mobile (< md), the desktop cart is hidden and the drawer is closed; tapping a product still ticks.
    await page.setViewportSize({ width: 390, height: 844 });
    await page.evaluate(() => {
      for (const key of Object.keys(localStorage)) {
        if (key.startsWith('flo-tour-progress:')) localStorage.removeItem(key);
      }
    });
    await start(page, 'pos', 'practice');
    await reachStep(page, 'Add items');
    await expect(next).toBeDisabled();
    await firstProduct.click();
    await expect(next).toBeEnabled();
  });
});
