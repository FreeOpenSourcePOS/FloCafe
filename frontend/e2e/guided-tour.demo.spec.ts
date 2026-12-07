import { test, expect, type APIRequestContext, type Page } from '@playwright/test';
import { DEMO_OWNER_EMAIL, DEMO_PASSWORD } from '../../shared/demo';
import { loginWithPassword } from './helpers/test-auth';
import { E2E_BASE_URL as BASE } from './helpers/urls';

async function signIn(page: Page): Promise<void> {
  await loginWithPassword(page, DEMO_OWNER_EMAIL, DEMO_PASSWORD);
  await page.evaluate(() => localStorage.setItem('flo-tour-offered', '1'));
  await page.goto(`${BASE}/pos`);
}

async function ownerHeaders(page: Page): Promise<{ Authorization: string }> {
  const token = await page.evaluate(() => localStorage.getItem('token'));
  expect(token, 'the signed-in owner holds a token').toBeTruthy();
  return { Authorization: `Bearer ${token}` };
}

/** A product without add-ons, so one tap puts it in the cart even after other specs added customizable ones. */
async function createPlainProduct(
  page: Page,
  request: APIRequestContext,
  name: string,
): Promise<void> {
  const headers = await ownerHeaders(page);
  const categories = await request.get(`${BASE}/api/categories`, { headers });
  const categoryId = (await categories.json()).categories[0].id as string;
  const product = await request.post(`${BASE}/api/products`, {
    headers,
    data: { name, category_id: categoryId, price: 50 },
  });
  expect(product.status()).toBe(201);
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

    await skipTo(page, 'Fill the order');
    await page.getByTestId('pos-product-card').first().click();
    await expect(page.locator('[data-tour="pos-cart-item"]')).toHaveCount(1);
    await expect(next).toBeEnabled();
    await next.click();
    await expect(title).toHaveText('Place the order');
    await page.locator('[data-tour="pos-place-order"]').first().click();
    await expect(next).toBeEnabled();
    await next.click();

    await expect(title).toHaveText('Apply a discount');
    await expect(page.locator('[data-tour="pos-discount"]')).toBeVisible();
    await expect(page.locator('[data-tour="pos-payment-modal"]')).toBeVisible();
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
  test('Practice tours the table picker and moves on once it closes', async ({ page, request }) => {
    test.setTimeout(120_000);
    await signIn(page);
    const headers = await ownerHeaders(page);
    const saved = await request.put(`${BASE}/api/settings/tables_required`, {
      headers,
      data: { value: 'true' },
    });
    expect(saved.ok()).toBeTruthy();
    await startPractice(page, 'pos', '/pos');
    const popover = page.locator('[data-tour="tour-popover"]');
    const title = popover.locator('h2');
    const next = popover.getByRole('button', { name: 'Next' });
    const picker = page.locator('[data-tour="pos-table-picker"]');

    await skipTo(page, 'Choose a table');
    await expect(next).toBeDisabled();
    await page.locator('[data-tour="pos-table-button"]').click();
    await expect(picker).toBeVisible();
    await expect(next).toBeEnabled();
    await next.click();

    await expect(title).toHaveText('Pick a table');
    await expect(picker).toBeVisible();
    await expect(next).toBeDisabled();
    // Using the popover must not dismiss the picker underneath it.
    await popover.getByRole('button', { name: 'Back' }).focus();
    await expect(picker).toBeVisible();
    await expect(next).toBeDisabled();
    await page
      .getByRole('dialog', { name: /table/i })
      .getByRole('button', { name: 'Close' })
      .click();
    await expect(picker).toHaveCount(0);
    await expect(next).toBeEnabled();
    await next.click();
    await expect(title).toHaveText('Fill the order');
  });

  test('Practice tours the add-on dialog, Hold and the discount control', async ({
    page,
    request,
  }) => {
    test.setTimeout(180_000);
    await signIn(page);
    const headers = await ownerHeaders(page);
    const suffix = Date.now().toString(36);
    const productName = `Tour Latte ${suffix}`;
    expect(
      (
        await request.put(`${BASE}/api/settings/tables_required`, {
          headers,
          data: { value: 'true' },
        })
      ).ok(),
    ).toBeTruthy();
    // Hold is offered on postpaid dine-in orders only.
    expect(
      (
        await request.put(`${BASE}/api/settings/billing_type`, {
          headers,
          data: { value: 'postpaid' },
        })
      ).ok(),
    ).toBeTruthy();
    const categories = await request.get(`${BASE}/api/categories`, { headers });
    const categoryId = (await categories.json()).categories[0].id as string;
    const group = await request.post(`${BASE}/api/addon-groups`, {
      headers,
      data: {
        name: `Tour Syrups ${suffix}`,
        is_required: false,
        min_selection: 0,
        max_selection: 2,
        addons: [{ name: 'Vanilla Syrup', price: 10 }],
      },
    });
    expect(group.status()).toBe(201);
    const groupId = (await group.json()).addon_group.id as string;
    const product = await request.post(`${BASE}/api/products`, {
      headers,
      data: { name: productName, category_id: categoryId, price: 80, addon_group_ids: [groupId] },
    });
    expect(product.status()).toBe(201);

    await page.goto(`${BASE}/pos`);
    await startPractice(page, 'pos', '/pos');
    const popover = page.locator('[data-tour="tour-popover"]');
    const title = popover.locator('h2');
    const next = popover.getByRole('button', { name: 'Next' });
    const dialog = page.locator('[data-tour="pos-addon-modal"]');

    await skipTo(page, 'Add items');
    await page.getByTestId('pos-product-card').filter({ hasText: productName }).click();
    await expect(dialog).toBeVisible();
    await expect(next).toBeEnabled();
    await next.click();

    await expect(title).toHaveText('Variants and add-ons');
    await expect(next).toBeDisabled();
    await popover.getByRole('button', { name: 'Back' }).focus();
    await expect(dialog).toBeVisible();
    await dialog.getByText('Vanilla Syrup').click();
    await dialog.getByRole('button', { name: /^Add to Cart/i }).click();
    await expect(dialog).toHaveCount(0);
    await expect(page.locator('[data-tour="pos-cart-item"]')).toHaveCount(1);
    await expect(next).toBeEnabled();
    await next.click();
    await expect(title).toHaveText('The cart');

    // Hold needs a dine-in order with a table and an item.
    await skipTo(page, 'Choose a table');
    await page.locator('[data-tour="pos-table-button"]').click();
    const tableButtons = page.locator('[data-tour="pos-table-picker"] .grid button');
    await expect(tableButtons.first()).toBeVisible();
    await tableButtons.first().click();
    await expect(page.locator('[data-tour="pos-table-picker"]')).toHaveCount(0);
    await skipTo(page, 'Hold the order');
    await expect(page.locator('[data-tour="pos-hold"]')).toBeVisible();
    await expect(next).toBeEnabled();
  });

  test('Practice asks for an item when the add-on dialog is closed on an empty cart', async ({
    page,
    request,
  }) => {
    test.setTimeout(120_000);
    await signIn(page);
    const headers = await ownerHeaders(page);
    const suffix = Date.now().toString(36);
    const productName = `Tour Mocha ${suffix}`;
    const categories = await request.get(`${BASE}/api/categories`, { headers });
    const categoryId = (await categories.json()).categories[0].id as string;
    const group = await request.post(`${BASE}/api/addon-groups`, {
      headers,
      data: {
        name: `Tour Toppings ${suffix}`,
        is_required: false,
        min_selection: 0,
        max_selection: 2,
        addons: [{ name: 'Cream', price: 10 }],
      },
    });
    expect(group.status()).toBe(201);
    const groupId = (await group.json()).addon_group.id as string;
    const product = await request.post(`${BASE}/api/products`, {
      headers,
      data: { name: productName, category_id: categoryId, price: 80, addon_group_ids: [groupId] },
    });
    expect(product.status()).toBe(201);
    const plainName = `Tour Plain ${suffix}`;
    await createPlainProduct(page, request, plainName);

    await page.goto(`${BASE}/pos`);
    await startPractice(page, 'pos', '/pos');
    const popover = page.locator('[data-tour="tour-popover"]');
    const title = popover.locator('h2');
    const next = popover.getByRole('button', { name: 'Next' });
    const dialog = page.locator('[data-tour="pos-addon-modal"]');

    await skipTo(page, 'Add items');
    await page
      .getByTestId('pos-product-card')
      .filter({ hasText: productName })
      .dispatchEvent('click');
    await expect(dialog).toBeVisible();
    await expect(next).toBeEnabled();
    await next.click();
    await expect(title).toHaveText('Variants and add-ons');
    await dialog.getByRole('button', { name: 'Close' }).first().click();
    await expect(dialog).toHaveCount(0);
    await expect(page.locator('[data-tour="pos-cart-item"]')).toHaveCount(0);
    await expect(next).toBeEnabled();
    await next.click();

    await expect(title).toHaveText('Fill the cart');
    await expect(next).toBeDisabled();
    await page
      .getByTestId('pos-product-card')
      .filter({ hasText: plainName })
      .dispatchEvent('click');
    await expect(page.locator('[data-tour="pos-cart-item"]')).toHaveCount(1);
    await expect(next).toBeEnabled();
    await next.click();
    await expect(title).toHaveText('The cart');
  });

  test('Practice reveals the discount control on a narrow checkout dialog', async ({
    page,
    request,
  }) => {
    test.setTimeout(150_000);
    // Below the lg breakpoint the checkout dialogs hide their details panel; the cart is still shown.
    await page.setViewportSize({ width: 900, height: 900 });
    await signIn(page);
    const plainName = `Tour Plain ${Date.now().toString(36)}`;
    await createPlainProduct(page, request, plainName);
    // Other specs may leave table selection required, which adds Practice steps before the order is placed.
    const headers = await ownerHeaders(page);
    expect(
      (
        await request.put(`${BASE}/api/settings/tables_required`, {
          headers,
          data: { value: 'false' },
        })
      ).ok(),
    ).toBeTruthy();
    expect(
      (
        await request.put(`${BASE}/api/settings/billing_type`, {
          headers,
          data: { value: 'prepaid' },
        })
      ).ok(),
    ).toBeTruthy();
    await startPractice(page, 'pos', '/pos');
    const popover = page.locator('[data-tour="tour-popover"]');
    const title = popover.locator('h2');
    const next = popover.getByRole('button', { name: 'Next' });

    await skipTo(page, 'Fill the order');
    await page
      .getByTestId('pos-product-card')
      .filter({ hasText: plainName })
      .dispatchEvent('click');
    await expect(page.locator('[data-tour="pos-cart-item"]')).toHaveCount(1);
    await next.click();
    await expect(title).toHaveText('Place the order');
    await page.locator('[data-tour="pos-place-order"]').first().click();
    await next.click();

    await expect(title).toHaveText('Apply a discount');
    await expect(page.locator('[data-tour="pos-checkout-details"]')).toHaveAttribute(
      'aria-expanded',
      'true',
    );
    await expect(page.locator('[data-tour="pos-discount"]')).toBeVisible();
    await next.click();

    await expect(title).toHaveText('Take payment');
    await expect(page.locator('[data-tour="pos-checkout-details"]')).toHaveAttribute(
      'aria-expanded',
      'false',
    );
    await expect(page.locator('[data-tour="pos-pay"]')).toBeVisible();
  });
});
