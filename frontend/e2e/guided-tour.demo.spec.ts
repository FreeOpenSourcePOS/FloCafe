import { test, expect, type Page } from '@playwright/test';
import { DEMO_OWNER_EMAIL, DEMO_PASSWORD } from '../../shared/demo';
import { loginWithPassword } from './helpers/test-auth';
import { E2E_BASE_URL as BASE } from './helpers/urls';

async function signIn(page: Page): Promise<void> {
  await loginWithPassword(page, DEMO_OWNER_EMAIL, DEMO_PASSWORD);
  await page.evaluate(() => localStorage.setItem('flo-tour-offered', '1'));
  await page.goto(`${BASE}/pos`);
}

async function startPractice(page: Page, tourId: string, path: string): Promise<void> {
  await page.goto(`${BASE}${path}`);
  await page.evaluate(() => {
    for (const key of Object.keys(localStorage)) {
      if (key.startsWith('flo-tour-progress:')) localStorage.removeItem(key);
    }
  });
  const popover = page.locator('[data-tour="tour-popover"]');
  // The tour host listens only once the page has hydrated; its spotlight shows as soon as a run starts.
  await expect(async () => {
    await page.evaluate((id) => {
      window.dispatchEvent(new CustomEvent('flo:start-tour', { detail: { id, mode: 'practice' } }));
    }, tourId);
    await expect(page.locator('[data-tour="tour-spotlight"]')).toHaveCount(1, { timeout: 1_500 });
  }).toPass({ timeout: 20_000 });
  await expect(popover).toBeVisible({ timeout: 30_000 });
}

/** Moves along a practice tour, skipping tasks, until a step with this title is shown. */
async function skipTo(page: Page, title: string): Promise<void> {
  const popover = page.locator('[data-tour="tour-popover"]');
  const next = popover.getByRole('button', { name: 'Next' });
  for (let i = 0; i < 20; i += 1) {
    if ((await popover.locator('h2').innerText()) === title) return;
    const counter = await popover.locator('p').first().innerText();
    const skip = popover.getByRole('button', { name: 'Skip this task' });
    while (await skip.isVisible()) await skip.click();
    await next.click();
    await expect(popover.locator('p').first()).not.toHaveText(counter, { timeout: 30_000 });
  }
  await expect(popover.locator('h2')).toHaveText(title);
}

test.describe('Guided tour (Demo mode)', () => {
  test('the server under test is really in Demo mode', async ({ request }) => {
    const health = await request.get(`${BASE}/api/health`);
    expect((await health.json()).demo).toBe(true);
  });

  test('the training tour runs in Practice and its first task completes', async ({ page }) => {
    test.setTimeout(90_000);
    await signIn(page);
    const popover = page.locator('[data-tour="tour-popover"]');
    const task = page.locator('[data-tour="tour-practice-task"]');
    const next = popover.getByRole('button', { name: 'Next' });

    await page.locator('[data-slot="sidebar-footer"] [aria-haspopup="menu"]').click();
    await page.getByRole('menuitem', { name: 'Start training tour' }).click();
    await expect(popover).toBeVisible({ timeout: 20_000 });
    await expect(page.locator('[data-tour="tour-blocker"]')).toHaveCount(0);

    for (let i = 0; i < 4 && !(await task.isVisible()); i += 1) {
      const counter = await popover.locator('p').first().innerText();
      await next.click();
      await expect(popover.locator('p').first()).not.toHaveText(counter);
    }
    await expect(task).toBeVisible();
    await expect(next).toBeDisabled();
    await page.locator('[data-tour="pos-order-types"] button:enabled').last().click();
    await expect(next).toBeEnabled();
  });

  test('Practice goes through the checkout dialogs to the receipt', async ({ page }) => {
    test.setTimeout(150_000);
    await signIn(page);
    await startPractice(page, 'pos', '/pos');
    const popover = page.locator('[data-tour="tour-popover"]');
    const title = popover.locator('h2');
    const next = popover.getByRole('button', { name: 'Next' });

    await skipTo(page, 'Place the order');
    await page.getByTestId('pos-product-card').first().click();
    await expect(page.locator('[data-tour="pos-cart-item"]')).toHaveCount(1);
    await page.locator('[data-tour="pos-place-order"]').first().click();
    await expect(next).toBeEnabled();
    await next.click();

    await expect(title).toHaveText('Take payment');
    await expect(page.locator('[data-tour="pos-payment-modal"]')).toBeVisible();
    await next.focus();
    await expect(page.locator('[data-tour="pos-payment-modal"]')).toBeVisible();
    await page.getByRole('button', { name: 'Cash', exact: true }).click();
    await page.getByRole('button', { name: 'Exact due' }).first().click();
    await expect(page.locator('[data-tour="pos-pay"]')).toBeEnabled();
    await page.locator('[data-tour="pos-pay"]').click();

    await expect(next).toBeEnabled();
    await next.click();

    await expect(title).toHaveText('Print the receipt');
    await page.locator('[data-tour="pos-receipt"]').click();
    await expect(popover.getByRole('button', { name: 'Done' })).toBeEnabled();
  });

  test('Practice shows the Support FloCafe dialog and closes it afterwards', async ({ page }) => {
    test.setTimeout(90_000);
    // The heart button sits in the title bar on desktop builds and in the mobile app bar in a browser.
    await page.setViewportSize({ width: 700, height: 900 });
    await signIn(page);
    await startPractice(page, 'dashboard', '/dashboard');
    const popover = page.locator('[data-tour="tour-popover"]');
    const dialog = page.locator('[data-tour="support-flo-cafe-dialog"]');

    await skipTo(page, 'Support FloCafe');
    await page.locator('[data-tour="support-flo-cafe"]').click();
    await popover.getByRole('button', { name: 'Next' }).click();
    await expect(popover.locator('h2')).toHaveText('Why support FloCafe');
    await expect(dialog).toBeVisible();
    // Using the popover must not dismiss the dialog underneath it.
    await popover.getByRole('button', { name: 'Back' }).focus();
    await expect(dialog).toBeVisible();
    await popover.getByRole('button', { name: 'Done' }).click();
    await expect(dialog).toHaveCount(0);
  });
});
