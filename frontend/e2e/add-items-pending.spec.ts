import { test, expect, type Page } from '@playwright/test';
import { E2E_BASE_URL as BASE } from './helpers/urls';
import { E2E_PASSWORD, getE2eToken, readOrdersLayout, setOrdersLayout } from './helpers/test-auth';

// An add-items reply that cannot be trusted stays stored; the cashier can discard it and add again.

async function login(page: Page) {
  await page.goto(`${BASE}/auth/login`);
  await page.locator('#email').fill('manager@flo.local');
  await page.locator('#password').fill(E2E_PASSWORD);
  await page.locator('button[type="submit"]').click();
  await page.waitForURL('**/pos/**', { timeout: 20000 });
  await expect(page.getByTestId('pos-product-grid')).toBeVisible();
}

/** The first add gets an unstructured 400; later ones reach the server. */
async function refuseFirstAppend(page: Page) {
  const keys: string[] = [];
  await page.route('**/api/orders/*/items', async (route) => {
    if (route.request().method() !== 'POST') return route.continue();
    keys.push(route.request().headers()['idempotency-key']);
    if (keys.length > 1) return route.continue();
    await route.fulfill({ status: 400, json: { error: 'Some reason' } });
  });
  return keys;
}

async function discardFromDialog(page: Page) {
  const dialog = page.getByRole('dialog').filter({ hasText: 'Items not confirmed' });
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: 'Discard' }).click();
  await expect(dialog).toContainText('may already be on it');
  await dialog.getByRole('button', { name: 'Yes, discard' }).click();
  await expect(dialog).toBeHidden();
}

async function seedTableOrder(page: Page) {
  const headers = {
    Authorization: `Bearer ${getE2eToken('e2e-manager', 'manager@flo.local', 'manager')}`,
  };
  const number = `E2E-PEND-${Date.now()}`;
  // A table without a floor would change which floor the shared floor plan opens on.
  const table = await page.request.post(`${BASE}/api/tables`, {
    headers,
    data: { number, floor: 'Ground' },
  });
  expect(table.ok()).toBeTruthy();
  const order = await page.request.post(`${BASE}/api/orders`, {
    headers,
    data: {
      table_id: (await table.json()).table.id,
      type: 'dine_in',
      guest_count: 2,
      items: [{ product_id: 'e2e-product', quantity: 1 }],
    },
  });
  expect(order.ok()).toBeTruthy();
  return { headers, tableNumber: number, order: (await order.json()).order };
}

async function withDineIn(page: Page, run: () => Promise<void>) {
  const headers = {
    Authorization: `Bearer ${getE2eToken('e2e-manager', 'manager@flo.local', 'manager')}`,
  };
  const url = `${BASE}/api/settings/business`;
  const original = await (await page.request.get(url, { headers })).json();
  try {
    const put = await page.request.put(url, {
      headers,
      data: { ...original, billing_type: 'postpaid', tables_required: true },
    });
    expect(put.ok()).toBeTruthy();
    await run();
  } finally {
    await page.request.put(url, { headers, data: original });
  }
}

test('POS: discard an unconfirmed add, then the next add goes through', async ({ page }) => {
  await withDineIn(page, async () => {
    const { tableNumber } = await seedTableOrder(page);
    const keys = await refuseFirstAppend(page);
    await login(page);
    await page.getByTestId('pos-product-card').first().click();
    const addToTable = async () => {
      await page.getByRole('button', { name: /Select Table|Table: / }).click();
      await page.getByText(tableNumber, { exact: true }).click();
      await page.getByRole('button', { name: /Add 1 item to order/i }).click();
    };
    await addToTable();
    await discardFromDialog(page);
    const add = page.getByRole('button', { name: /Add 1 item to order/i });
    if (await add.isVisible()) await add.click();
    else await addToTable();
    await expect(page.getByText(/Items added to order/)).toBeVisible();
    expect(keys).toHaveLength(2);
    expect(keys[1]).not.toBe(keys[0]);
  });
});

test('Orders: discard an unconfirmed add, then the next add goes through', async ({ page }) => {
  const token = getE2eToken();
  const layout = await readOrdersLayout(page, BASE, token);
  await setOrdersLayout(page, 'cards', BASE, token);
  try {
    await withDineIn(page, async () => {
      const { order } = await seedTableOrder(page);
      const keys = await refuseFirstAppend(page);
      await login(page);
      await page.goto(`${BASE}/orders/?search=${encodeURIComponent(order.order_number)}`);
      await page.getByRole('button', { name: 'Add Item', exact: true }).click();
      await page.getByPlaceholder('Search menu items…').fill('');
      await page.locator('.max-h-48 button').first().click();
      const submit = page.getByRole('button', { name: /Add 1 Item/ });
      await submit.click();

      // Closing keeps it; the next blocked add opens it again.
      const dialog = page.getByRole('dialog').filter({ hasText: 'Items not confirmed' });
      await dialog.getByRole('button', { name: 'Close' }).click();
      await expect(dialog).toBeHidden();
      await submit.click();
      await discardFromDialog(page);

      await submit.click();
      await expect(page.getByText(/added/i).last()).toBeVisible();
      await expect.poll(() => keys.length).toBe(2);
      expect(keys[1]).not.toBe(keys[0]);
    });
  } finally {
    await setOrdersLayout(page, layout, BASE, token);
  }
});

test('POS: try again resends the same add once', async ({ page }) => {
  await withDineIn(page, async () => {
    const { tableNumber } = await seedTableOrder(page);
    const keys = await refuseFirstAppend(page);
    await login(page);
    await page.getByTestId('pos-product-card').first().click();
    await page.getByRole('button', { name: /Select Table|Table: / }).click();
    await page.getByText(tableNumber, { exact: true }).click();
    await page.getByRole('button', { name: /Add 1 item to order/i }).click();

    const dialog = page.getByRole('dialog').filter({ hasText: 'Items not confirmed' });
    await dialog.getByRole('button', { name: 'Try again' }).click();
    await expect(dialog).toContainText('The items are on the order');
    await expect(dialog.getByRole('button', { name: 'Try again' })).toBeHidden();
    expect(keys).toHaveLength(2);
    expect(keys[1]).toBe(keys[0]);
    await dialog.getByRole('button', { name: 'Open order' }).click();
    await page.waitForURL(/\/orders\/?\?search=/);
  });
});

test('Orders: a refused add stored without an operation id is cleared on load', async ({
  page,
}) => {
  await withDineIn(page, async () => {
    const { headers, order } = await seedTableOrder(page);
    const cancelled = await page.request.patch(`${BASE}/api/orders/${order.id}/status`, {
      headers,
      data: { status: 'cancelled', reason: 'test' },
    });
    expect(cancelled.ok()).toBeTruthy();
    await login(page);
    const key = 'flo.pos.append-items.attempt.user.e2e-manager';
    await page.evaluate(
      ([storageKey, orderId]) =>
        localStorage.setItem(
          storageKey,
          JSON.stringify({
            userId: 'e2e-manager',
            orderId,
            fingerprint: '{}',
            idempotencyKey: `e2e-${Date.now()}`,
            items: [{ product_id: 'e2e-product', quantity: 1 }],
            createdAt: Date.now(),
          }),
        ),
      [key, String(order.id)],
    );
    await page.goto(`${BASE}/orders/`);
    await expect(
      page.getByText(/Cannot add items to a completed or cancelled order/),
    ).toBeVisible();
    await expect.poll(() => page.evaluate((k) => localStorage.getItem(k), key)).toBeNull();
  });
});
