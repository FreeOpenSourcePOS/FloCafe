import { test, expect, Page } from '@playwright/test';
import { E2E_BASE_URL, E2E_SERVER_APP_BASE_URL } from './helpers/urls';
import { getE2eToken } from './helpers/test-auth';

const TOKEN_KEY = 'flocafe:server-app-token';

test('Server App explains an empty PIN roster and retries a failed roster request', async ({
  page,
}) => {
  let attempts = 0;
  await page.route('**/api/auth/pin-users', async (route) => {
    attempts += 1;
    if (attempts === 1) {
      await route.fulfill({ status: 503, json: {} });
      return;
    }
    await route.fulfill({ json: { users: [] } });
  });

  await page.goto(`${E2E_SERVER_APP_BASE_URL}/server-standalone`);
  await expect(page.getByText('Failed to load staff')).toBeVisible();
  await expect(page.getByPlaceholder('Password', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Retry', exact: true }).click();
  await expect(page.getByText(/No staff can sign in with a PIN yet/)).toBeVisible();
  await expect(page.getByTestId('signin-mode-pin')).toHaveCount(0);
  expect(attempts).toBe(2);
});

async function openServerApp(page: Page, serverToken: string): Promise<void> {
  await page.goto(`${E2E_SERVER_APP_BASE_URL}/server-standalone`);
  await page.evaluate(
    ([key, tok]) => {
      localStorage.setItem(key, tok);
      const raw = localStorage.getItem('pos-settings');
      const parsed = raw ? JSON.parse(raw) : { state: {} };
      parsed.state = { ...parsed.state, language: 'en' };
      localStorage.setItem('pos-settings', JSON.stringify(parsed));
    },
    [TOKEN_KEY, serverToken],
  );
  await page.reload();
}

test.describe('Server App tableside ordering', () => {
  test('sends the order note with the ticket from the shared POS product grid', async ({
    page,
  }) => {
    const managerToken = getE2eToken('e2e-manager', 'manager@flo.local', 'manager');
    const serverToken = getE2eToken('e2e-server', 'server@flo.local', 'server');
    const headers = { Authorization: `Bearer ${managerToken}` };
    await page.request.put(`${E2E_BASE_URL}/api/settings/language`, {
      headers,
      data: { value: 'en' },
    });

    const tableName = `Notes ${Date.now()}`;
    const tableRes = await page.request.post(`${E2E_BASE_URL}/api/tables`, {
      headers,
      data: { number: tableName, capacity: 2 },
    });
    expect(tableRes.ok()).toBeTruthy();
    const { table } = await tableRes.json();

    await openServerApp(page, serverToken);
    await page.getByRole('button', { name: new RegExp(tableName) }).click();

    const grid = page.getByTestId('pos-product-grid');
    await expect(grid.getByPlaceholder('Search menu')).toBeVisible();
    const search = grid.getByPlaceholder('Search menu');
    await search.fill('2*E2E Coffee');
    await search.press('Enter');

    const note = 'Window seat, birthday';
    await page.getByPlaceholder('Order notes (optional)').first().fill(note);
    await page.getByRole('button', { name: 'Send to kitchen' }).first().click();
    await expect(page.getByText('Order sent').first()).toBeVisible();

    const ordersRes = await page.request.get(`${E2E_BASE_URL}/api/orders`, {
      headers,
      params: { table_id: table.id, type: 'dine_in', per_page: 1 },
    });
    expect(ordersRes.ok()).toBeTruthy();
    const { orders } = await ordersRes.json();
    expect(orders[0]?.special_instructions).toBe(note);
    expect(
      orders[0]?.items?.some(
        (item: { product_name: string; quantity: number }) =>
          item.product_name === 'E2E Coffee' && item.quantity === 2,
      ),
    ).toBeTruthy();
  });

  test('does not open browser print popup when no hardware printer is configured (400)', async ({
    page,
  }) => {
    const managerToken = getE2eToken('e2e-manager', 'manager@flo.local', 'manager');
    const serverToken = getE2eToken('e2e-server', 'server@flo.local', 'server');
    const headers = { Authorization: `Bearer ${managerToken}` };

    const tableName = `NoBrowserPrint ${Date.now()}`;
    const tableRes = await page.request.post(`${E2E_BASE_URL}/api/tables`, {
      headers,
      data: { number: tableName, capacity: 2 },
    });
    expect(tableRes.ok()).toBeTruthy();

    await page.addInitScript(() => {
      const win = window as unknown as { __browserPrintCalls?: number };
      win.__browserPrintCalls = 0;
      window.print = () => {
        win.__browserPrintCalls = (win.__browserPrintCalls ?? 0) + 1;
      };
      const origOpen = window.open.bind(window);
      window.open = (...args: Parameters<typeof window.open>) => {
        win.__browserPrintCalls = (win.__browserPrintCalls ?? 0) + 1;
        return origOpen(...args);
      };
    });

    let kotCalls = 0;
    let billCalls = 0;
    await page.route('**/api/printers/print-kot', async (route) => {
      kotCalls += 1;
      await route.fulfill({
        status: 400,
        contentType: 'application/json',
        body: JSON.stringify({ error: 'No default printer configured' }),
      });
    });
    await page.route('**/api/printers/print-bill', async (route) => {
      billCalls += 1;
      await route.fulfill({
        status: 400,
        contentType: 'application/json',
        body: JSON.stringify({ error: 'No default printer configured' }),
      });
    });

    await openServerApp(page, serverToken);
    await page.getByRole('button', { name: new RegExp(tableName) }).click();

    const search = page.getByTestId('pos-product-grid').getByPlaceholder('Search menu');
    await search.fill('E2E Coffee');
    await search.press('Enter');

    const kotResponsePromise = page.waitForResponse(
      (res) => res.url().includes('/api/printers/print-kot') && res.status() === 400,
    );
    const billResponsePromise = page.waitForResponse(
      (res) => res.url().includes('/api/printers/print-bill') && res.status() === 400,
    );

    await page.getByRole('button', { name: 'Send to kitchen' }).first().click();
    await expect(page.getByText('Order sent', { exact: true }).first()).toBeVisible();

    await Promise.all([kotResponsePromise, billResponsePromise]);
    await page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 0)));

    expect(kotCalls).toBe(1);
    expect(billCalls).toBe(1);

    const browserPrintCalls = await page.evaluate(
      () => (window as unknown as { __browserPrintCalls?: number }).__browserPrintCalls ?? 0,
    );
    expect(browserPrintCalls).toBe(0);
    await expect(page.getByText('No default printer configured')).toHaveCount(0);
    await expect(page.getByText("Order sent, but the kitchen ticket didn't print")).toHaveCount(0);
    await expect(page.getByText("Order sent, but the bill didn't print")).toHaveCount(0);
  });

  test('explains that tables are required when none are set up', async ({ page }) => {
    const serverToken = getE2eToken('e2e-server', 'server@flo.local', 'server');
    await page.route('**/api/tables?*', (route) =>
      route.fulfill({ status: 200, contentType: 'application/json', body: '{"tables":[]}' }),
    );

    await openServerApp(page, serverToken);

    await expect(page.getByRole('heading', { name: 'No tables set up' })).toBeVisible();
    await expect(page.getByTestId('pos-product-grid')).toHaveCount(0);
  });

  test('fits mobile viewports without horizontal overflow', async ({ page }) => {
    const serverToken = getE2eToken(
      'e2e-server',
      `server-${Date.now()}-${Math.random()}@flo.local`,
      'server',
    );
    const viewports = [320, 375, 390, 430, 768];

    await openServerApp(page, serverToken);
    for (const width of viewports) {
      await page.setViewportSize({ width, height: 800 });
      await expect(page.getByTestId('pos-product-grid')).toBeVisible();

      const header = page.locator('header');
      const refreshButton = header.getByRole('button', { name: 'Refresh' });
      const menuButton = page.getByTestId('server-app-menu-button');
      const logoutButton = header.getByRole('button', { name: 'Logout' });
      await expect(refreshButton).toBeVisible();
      await expect(menuButton).toBeVisible();
      await expect(logoutButton).toBeVisible();
      await expect(header.getByRole('button')).toHaveCount(3);

      for (const button of [refreshButton, menuButton, logoutButton]) {
        const box = await button.boundingBox();
        expect(box).not.toBeNull();
        expect(box!.width).toBeGreaterThanOrEqual(44);
        expect(box!.height).toBeGreaterThanOrEqual(44);
      }

      await menuButton.click();
      const credentialsItem = page.getByTestId('server-app-change-credentials-button');
      await expect(credentialsItem).toBeVisible();
      // Polled: the menu zooms in, which briefly shrinks its boxes.
      await expect
        .poll(async () => (await credentialsItem.boundingBox())!.height)
        .toBeGreaterThanOrEqual(44);
      await page.keyboard.press('Escape');
      await expect(credentialsItem).toHaveCount(0);

      const hasOverflow = await page.evaluate(() => {
        return document.documentElement.scrollWidth > window.innerWidth;
      });
      expect(hasOverflow).toBeFalsy();
    }

    await page.setViewportSize({ width: 390, height: 844 });
    const header = page.locator('header');
    const refreshTables = page.waitForResponse(
      (res) => res.url().includes('/api/tables') && res.ok(),
    );
    await header.getByRole('button', { name: 'Refresh' }).click();
    await refreshTables;

    await header.getByRole('button', { name: 'Logout' }).click();
    await expect(page.getByRole('button', { name: 'Sign In' })).toBeVisible();
  });

  test('freezes draft controls, pre-opened customizer, and table switching during a delayed send without blocking on printing', async ({
    page,
  }) => {
    const managerToken = getE2eToken('e2e-manager', 'manager@flo.local', 'manager');
    const serverToken = getE2eToken('e2e-server', 'server@flo.local', 'server');
    const headers = { Authorization: `Bearer ${managerToken}` };

    const tableAName = `Freeze A ${Date.now()}`;
    const tableBName = `Freeze B ${Date.now()}`;
    const [tableARes, tableBRes] = await Promise.all([
      page.request.post(`${E2E_BASE_URL}/api/tables`, {
        headers,
        data: { number: tableAName, capacity: 2 },
      }),
      page.request.post(`${E2E_BASE_URL}/api/tables`, {
        headers,
        data: { number: tableBName, capacity: 2 },
      }),
    ]);
    expect(tableARes.ok()).toBeTruthy();
    expect(tableBRes.ok()).toBeTruthy();
    const { table: tableA } = await tableARes.json();
    const { table: tableB } = await tableBRes.json();

    await openServerApp(page, serverToken);
    await page.getByRole('button', { name: new RegExp(tableAName) }).click();

    const grid = page.getByTestId('pos-product-grid');
    const search = grid.getByPlaceholder('Search menu');
    await search.fill('E2E Coffee');
    await search.press('Enter');

    const notesInput = page.getByPlaceholder('Order notes (optional)').first();
    await notesInput.fill('Initial note');

    // Open the customizer before Send is clicked so its callback is live when Send starts.
    await page.getByRole('button', { name: 'Edit', exact: true }).first().click();
    await expect(page.getByPlaceholder('e.g., no onions, extra spicy...')).toBeVisible();
    await page.getByRole('button', { name: '3', exact: true }).click();

    let markOrderPostInFlight!: () => void;
    const orderPostInFlight = new Promise<void>((resolve) => {
      markOrderPostInFlight = resolve;
    });
    let releaseOrderPost!: () => void;
    const orderPostGate = new Promise<void>((resolve) => {
      releaseOrderPost = resolve;
    });

    await page.route('**/api/orders', async (route) => {
      if (route.request().method() !== 'POST') {
        await route.continue();
        return;
      }
      markOrderPostInFlight();
      await orderPostGate;
      await route.continue();
    });

    const kotPrintPayloads: Array<{
      orderId: number;
      items: Array<{ id: number; quantity: number }>;
    }> = [];
    let releaseKotPrint!: () => void;
    const kotPrintGate = new Promise<void>((resolve) => {
      releaseKotPrint = resolve;
    });
    let firstKotGateUsed = false;
    await page.route('**/api/printers/print-kot', async (route) => {
      kotPrintPayloads.push(route.request().postDataJSON());
      if (!firstKotGateUsed) {
        firstKotGateUsed = true;
        await kotPrintGate;
      }
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ success: true }),
      });
    });

    // Trigger Send while the pre-opened customizer modal is still mounted.
    const sendButton = page.getByRole('button', { name: 'Send to kitchen' }).first();
    await sendButton.dispatchEvent('click');
    await orderPostInFlight;

    await expect(page.getByRole('button', { name: 'Sending...' }).first()).toBeDisabled();

    // Submitting the pre-opened customizer while Send is in flight must not mutate the draft.
    await page.getByRole('button', { name: /Save changes/ }).click();

    const productCard = grid.getByTestId('pos-product-card').first();
    const removeButton = page.getByRole('button', { name: 'Remove item' }).first();
    const editButton = page.getByRole('button', { name: 'Edit', exact: true }).first();
    const tableBButton = page.getByRole('button', { name: new RegExp(tableBName) });
    const refreshButton = page.locator('header').getByRole('button', { name: 'Refresh' });
    const phoneInput = page.getByPlaceholder('Phone').first();
    const nameInput = page.getByPlaceholder('Customer name').first();

    await expect(productCard).toBeDisabled();
    await expect(removeButton).toBeDisabled();
    await expect(editButton).toBeDisabled();
    await expect(tableBButton).toBeDisabled();
    await expect(refreshButton).toBeDisabled();
    await expect(phoneInput).toBeDisabled();
    await expect(nameInput).toBeDisabled();
    await expect(notesInput).toBeDisabled();

    // Bypassing disabled UI via synthetic clicks or search Enter must also be blocked by the in-flight ref.
    await productCard.dispatchEvent('click');
    await removeButton.dispatchEvent('click');
    await editButton.dispatchEvent('click');
    await tableBButton.dispatchEvent('click');
    await refreshButton.dispatchEvent('click');
    await search.fill('E2E Coffee');
    await search.press('Enter');

    await expect(page.locator('header')).toContainText(tableAName);
    await expect(notesInput).toHaveValue('Initial note');

    // Release the order POST while print-kot is still blocked; Send must complete without waiting on printing.
    releaseOrderPost();
    await expect(page.getByText('Order sent').first()).toBeVisible();
    await expect(page.getByText('Tap menu items to add them here.').first()).toBeVisible();
    await expect(page.getByText('1 x E2E Coffee').first()).toBeVisible();
    releaseKotPrint();

    // Now that the first send finished and unlocked the UI, adding and sending a second item must succeed.
    await search.fill('E2E Coffee');
    await search.press('Enter');
    await page.getByRole('button', { name: 'Add to order' }).first().click();
    await expect(page.locator('main').getByText('1 x E2E Coffee')).toHaveCount(2);
    await expect.poll(() => kotPrintPayloads.length).toBe(2);
    expect(kotPrintPayloads[0]?.items).toHaveLength(1);
    expect(kotPrintPayloads[1]?.items).toHaveLength(1);
    expect(kotPrintPayloads[1]?.items[0]?.id).not.toBe(kotPrintPayloads[0]?.items[0]?.id);

    const [ordersARes, ordersBRes] = await Promise.all([
      page.request.get(`${E2E_BASE_URL}/api/orders`, {
        headers,
        params: { table_id: tableA.id, type: 'dine_in', per_page: 5 },
      }),
      page.request.get(`${E2E_BASE_URL}/api/orders`, {
        headers,
        params: { table_id: tableB.id, type: 'dine_in', per_page: 5 },
      }),
    ]);
    const { orders: ordersA } = await ordersARes.json();
    const { orders: ordersB } = await ordersBRes.json();
    const totalCoffeeQty = (ordersA[0]?.items || [])
      .filter((item: { product_name: string }) => item.product_name === 'E2E Coffee')
      .reduce((sum: number, item: { quantity: number }) => sum + item.quantity, 0);
    expect(totalCoffeeQty).toBe(2);
    expect(ordersB).toHaveLength(0);
  });

  test('double Send in the same tick creates only one order mutation', async ({ page }) => {
    const managerToken = getE2eToken('e2e-manager', 'manager@flo.local', 'manager');
    const serverToken = getE2eToken('e2e-server', 'server@flo.local', 'server');
    const headers = { Authorization: `Bearer ${managerToken}` };

    const tableName = `DoubleSend ${Date.now()}`;
    const tableRes = await page.request.post(`${E2E_BASE_URL}/api/tables`, {
      headers,
      data: { number: tableName, capacity: 2 },
    });
    expect(tableRes.ok()).toBeTruthy();
    const { table } = await tableRes.json();

    await openServerApp(page, serverToken);
    await page.getByRole('button', { name: new RegExp(tableName) }).click();

    const search = page.getByTestId('pos-product-grid').getByPlaceholder('Search menu');
    await search.fill('E2E Coffee');
    await search.press('Enter');

    let postCalls = 0;
    await page.route('**/api/orders', async (route) => {
      if (route.request().method() === 'POST') {
        postCalls += 1;
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      await route.continue();
    });

    const sendButton = page.getByRole('button', { name: 'Send to kitchen' }).first();
    await sendButton.evaluate((btn: HTMLButtonElement) => {
      btn.click();
      btn.click();
    });

    await expect(page.getByText('Order sent').first()).toBeVisible();
    expect(postCalls).toBe(1);

    const ordersRes = await page.request.get(`${E2E_BASE_URL}/api/orders`, {
      headers,
      params: { table_id: table.id, type: 'dine_in', per_page: 5 },
    });
    const { orders } = await ordersRes.json();
    expect(orders).toHaveLength(1);
    expect(orders[0]?.items).toHaveLength(1);
    expect(orders[0]?.items[0]?.quantity).toBe(1);
  });

  test('retains draft and idempotency retry key after a failed send, and ignores stale table order responses', async ({
    page,
  }) => {
    const managerToken = getE2eToken('e2e-manager', 'manager@flo.local', 'manager');
    const serverToken = getE2eToken('e2e-server', 'server@flo.local', 'server');
    const headers = { Authorization: `Bearer ${managerToken}` };

    const tableAName = `Retry A ${Date.now()}`;
    const tableBName = `Retry B ${Date.now()}`;
    const [tableARes, tableBRes] = await Promise.all([
      page.request.post(`${E2E_BASE_URL}/api/tables`, {
        headers,
        data: { number: tableAName, capacity: 2 },
      }),
      page.request.post(`${E2E_BASE_URL}/api/tables`, {
        headers,
        data: { number: tableBName, capacity: 2 },
      }),
    ]);
    expect(tableARes.ok()).toBeTruthy();
    expect(tableBRes.ok()).toBeTruthy();
    const { table: tableA } = await tableARes.json();
    const { table: tableB } = await tableBRes.json();

    await openServerApp(page, serverToken);
    await page.getByRole('button', { name: new RegExp(tableAName) }).click();

    const search = page.getByTestId('pos-product-grid').getByPlaceholder('Search menu');
    await search.fill('2*E2E Coffee');
    await search.press('Enter');

    const notesInput = page.getByPlaceholder('Order notes (optional)').first();
    await notesInput.fill('Retry note');

    const idempotencyKeys: string[] = [];
    const postPaths: string[] = [];
    let simulateLostCommitResponse = true;
    await page.route('**/api/orders*', async (route) => {
      if (route.request().method() !== 'POST') {
        await route.continue();
        return;
      }
      const url = new URL(route.request().url());
      postPaths.push(url.pathname);
      const key = route.request().headers()['idempotency-key'] || '';
      idempotencyKeys.push(key);
      if (simulateLostCommitResponse) {
        simulateLostCommitResponse = false;
        const committed = await route.fetch();
        expect(committed.ok()).toBeTruthy();
        await route.fulfill({
          status: 500,
          contentType: 'application/json',
          body: JSON.stringify({ error: 'Temporary failure after commit' }),
        });
        return;
      }
      await route.continue();
    });

    // First send commits on backend, but response is lost: draft and notes must remain intact.
    await page.getByRole('button', { name: 'Send to kitchen' }).first().click();
    await expect(page.getByRole('button', { name: 'Send to kitchen' }).first()).toBeEnabled();
    await expect(notesInput).toHaveValue('Retry note');
    await expect(page.getByRole('button', { name: 'Remove item' }).first()).toBeEnabled();

    // Switch away to Table B and back to Table A so the newly created order loads while the draft remains.
    const reloadTableAOrder = page.waitForResponse(
      (res) =>
        res.request().method() === 'GET' &&
        res.url().includes('/api/orders') &&
        res.url().includes(`table_id=${tableA.id}`),
    );
    await page.getByRole('button', { name: new RegExp(tableBName) }).click();
    await page.getByRole('button', { name: new RegExp(tableAName) }).click();
    await reloadTableAOrder;
    await expect(page.getByText('2 x E2E Coffee').first()).toBeVisible();

    // Retrying the unmodified draft must replay the original POST /api/orders with the same key instead of appending a second time.
    await page.getByRole('button', { name: 'Add to order' }).first().click();
    await expect(page.getByText('Order sent').first()).toBeVisible();
    expect(postPaths).toEqual(['/api/orders', '/api/orders']);
    expect(idempotencyKeys).toHaveLength(2);
    expect(idempotencyKeys[0]).toBeTruthy();
    expect(idempotencyKeys[1]).toBe(idempotencyKeys[0]);

    const ordersAAfterRetryRes = await page.request.get(`${E2E_BASE_URL}/api/orders`, {
      headers,
      params: { table_id: tableA.id, type: 'dine_in', per_page: 5 },
    });
    const { orders: ordersAAfterRetry } = await ordersAAfterRetryRes.json();
    expect(ordersAAfterRetry).toHaveLength(1);
    expect(ordersAAfterRetry[0]?.items).toHaveLength(1);
    expect(ordersAAfterRetry[0]?.items[0]?.quantity).toBe(2);

    // Delay a subsequent GET /api/orders for Table A, wait for interception before switching back to Table B,
    // and wait for its released response to finish before asserting Table A's order does not render on Table B.
    let markTableAOrderGetIntercepted!: () => void;
    const tableAOrderGetIntercepted = new Promise<void>((resolve) => {
      markTableAOrderGetIntercepted = resolve;
    });
    let releaseTableAOrderGet!: () => void;
    const tableAOrderGetGate = new Promise<void>((resolve) => {
      releaseTableAOrderGet = resolve;
    });
    let failNextTableALookup = false;
    let delayedOnce = false;
    await page.route('**/api/orders?*', async (route) => {
      const url = route.request().url();
      if (failNextTableALookup && url.includes(`table_id=${tableA.id}`)) {
        failNextTableALookup = false;
        await route.fulfill({
          status: 500,
          contentType: 'application/json',
          body: JSON.stringify({ error: 'Lookup failed' }),
        });
        return;
      }
      if (!delayedOnce && url.includes(`table_id=${tableA.id}`)) {
        delayedOnce = true;
        markTableAOrderGetIntercepted();
        await tableAOrderGetGate;
      }
      await route.continue();
    });

    const firstTableBOrderGet = page.waitForResponse(
      (res) =>
        res.request().method() === 'GET' &&
        res.url().includes('/api/orders') &&
        res.url().includes(`table_id=${tableB.id}`),
    );
    await page.getByRole('button', { name: new RegExp(tableBName) }).click();
    await firstTableBOrderGet;

    const delayedTableAOrderGet = page.waitForResponse(
      (res) =>
        res.request().method() === 'GET' &&
        res.url().includes('/api/orders') &&
        res.url().includes(`table_id=${tableA.id}`),
    );
    await page.getByRole('button', { name: new RegExp(tableAName) }).click();
    await tableAOrderGetIntercepted;

    const secondTableBOrderGet = page.waitForResponse(
      (res) =>
        res.request().method() === 'GET' &&
        res.url().includes('/api/orders') &&
        res.url().includes(`table_id=${tableB.id}`),
    );
    await page.getByRole('button', { name: new RegExp(tableBName) }).click();
    await secondTableBOrderGet;

    releaseTableAOrderGet();
    const staleTableAResponse = await delayedTableAOrderGet;
    expect(staleTableAResponse.ok()).toBeTruthy();
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => resolve(null))));

    await expect(page.locator('header')).toContainText(tableBName);
    await expect(page.getByText('2 x E2E Coffee')).toHaveCount(0);

    // Prepare a new draft on Table B, then return to occupied Table A while its lookup fails:
    // Send must remain blocked until Table A's lookup succeeds so it cannot create a separate order.
    await search.fill('E2E Coffee');
    await search.press('Enter');
    await expect(page.getByRole('button', { name: 'Send to kitchen' }).first()).toBeEnabled();

    failNextTableALookup = true;
    const failedTableALookup = page.waitForResponse(
      (res) =>
        res.request().method() === 'GET' &&
        res.url().includes('/api/orders') &&
        res.url().includes(`table_id=${tableA.id}`),
    );
    await page.getByRole('button', { name: new RegExp(tableAName) }).click();
    await failedTableALookup;

    const sendOnTableAButton = page.getByRole('button', { name: 'Send to kitchen' }).first();
    await expect(sendOnTableAButton).toBeDisabled();
    await sendOnTableAButton.dispatchEvent('click');
    expect(postPaths).toHaveLength(2);

    // Refreshing recovers Table A's order lookup and switches the action to append ("Add to order").
    const recoveredTableALookup = page.waitForResponse(
      (res) =>
        res.request().method() === 'GET' &&
        res.url().includes('/api/orders') &&
        res.url().includes(`table_id=${tableA.id}`) &&
        res.ok(),
    );
    await page.locator('header').getByRole('button', { name: 'Refresh' }).click();
    await recoveredTableALookup;
    await expect(page.getByRole('button', { name: 'Add to order' }).first()).toBeEnabled();

    const ordersBRes = await page.request.get(`${E2E_BASE_URL}/api/orders`, {
      headers,
      params: { table_id: tableB.id, type: 'dine_in', per_page: 5 },
    });
    const { orders: ordersB } = await ordersBRes.json();
    expect(ordersB).toHaveLength(0);
  });

  test('asks which split check gets the items, keeps the draft on Cancel and saves once', async ({
    page,
  }) => {
    const managerToken = getE2eToken('e2e-manager', 'manager@flo.local', 'manager');
    const serverToken = getE2eToken('e2e-server', 'server@flo.local', 'server');
    const headers = { Authorization: `Bearer ${managerToken}` };
    const api = `${E2E_BASE_URL}/api`;

    const settingRes = await page.request.get(`${api}/settings/split_checks_enabled`, { headers });
    const settingBefore = (await settingRes.json()).setting?.value ?? 'false';
    const writeSplitSetting = async (value: string) => {
      const res = await page.request.put(`${api}/settings/split_checks_enabled`, {
        headers,
        data: { value },
      });
      expect(res.ok()).toBeTruthy();
    };

    const tableName = `SplitAdd ${Date.now()}`;
    const tableRes = await page.request.post(`${api}/tables`, {
      headers,
      data: { number: tableName, capacity: 4 },
    });
    expect(tableRes.ok()).toBeTruthy();
    const { table } = await tableRes.json();

    try {
      await writeSplitSetting('true');
      const orderRes = await page.request.post(`${api}/orders`, {
        headers,
        data: {
          table_id: table.id,
          type: 'dine_in',
          guest_count: 2,
          items: [{ product_id: 'e2e-product', quantity: 2 }],
        },
      });
      expect(orderRes.status()).toBe(201);
      const { order } = await orderRes.json();
      const billRes = await page.request.post(`${api}/bills/generate`, {
        headers,
        data: { order_id: order.id },
      });
      expect(billRes.ok()).toBeTruthy();
      const splitRes = await page.request.post(
        `${api}/bills/${(await billRes.json()).bill.id}/split-check`,
        {
          headers,
          data: {
            checks: [1, 2].map((guest) => ({
              label: `Guest ${guest}`,
              items: [{ order_item_id: order.items[0].id, quantity: 1 }],
            })),
          },
        },
      );
      expect(splitRes.status()).toBe(201);
      const readChecks = async () => {
        const res = await page.request.get(`${api}/bills?order_id=${order.id}`, { headers });
        const { bills } = await res.json();
        return Object.fromEntries(
          bills.map((bill: { split_label: string }) => [bill.split_label, bill]),
        ) as Record<string, { total: number | string; balance: number | string }>;
      };
      const readQuantity = async () => {
        const res = await page.request.get(`${api}/orders/${order.id}`, { headers });
        const items = (await res.json()).order.items as { quantity: number }[];
        return items.reduce((sum, item) => sum + Number(item.quantity), 0);
      };
      const before = await readChecks();

      await openServerApp(page, serverToken);
      await page.getByRole('button', { name: new RegExp(tableName) }).click();
      await expect(page.getByText('2 x E2E Coffee').first()).toBeVisible();
      const search = page.getByTestId('pos-product-grid').getByPlaceholder('Search menu');
      await search.fill('E2E Coffee');
      await search.press('Enter');
      const notes = page.getByPlaceholder('Order notes (optional)').first();
      await notes.fill('Split draft note');

      const send = page.getByRole('button', { name: 'Add to order' }).first();
      await send.click();
      const dialog = page.getByRole('dialog', { name: 'Which check?' });
      await expect(dialog).toBeVisible();
      for (const label of ['Guest 1', 'Guest 2']) {
        const amount = Number(before[label].balance).toFixed(2).replace('.', '\\.');
        await expect(dialog.getByRole('button', { name: new RegExp(label) })).toContainText(
          new RegExp(`(฿|THB)\\s?${amount}`),
        );
      }
      await dialog.getByRole('button', { name: 'Cancel' }).click();
      await expect(dialog).toHaveCount(0);
      await expect(send).toBeEnabled();
      await expect(notes).toHaveValue('Split draft note');
      await expect(page.getByRole('button', { name: 'Remove item' }).first()).toBeEnabled();
      expect(await readQuantity()).toBe(2);
      expect(await readChecks()).toEqual(before);

      await send.click();
      await dialog.getByRole('button', { name: /Guest 2/ }).click();
      await expect(page.getByText('Order sent').first()).toBeVisible();
      await expect(dialog).toHaveCount(0);

      expect(await readQuantity()).toBe(3);
      const after = await readChecks();
      expect(Number(after['Guest 2'].total)).toBeGreaterThan(Number(before['Guest 2'].total));
      expect(Number(after['Guest 1'].total)).toBe(Number(before['Guest 1'].total));
    } finally {
      await writeSplitSetting(settingBefore);
      await page.request.post(`${api}/tables/${table.id}/deactivate`, { headers });
    }
  });

  test('refreshes move-table permission, closes mobile ticket drawer when opening MoveTableModal, and preserves pending send retry key across a table move', async ({
    page,
  }) => {
    const managerToken = getE2eToken('e2e-manager', 'manager@flo.local', 'manager');
    const serverToken = getE2eToken('e2e-server', 'server@flo.local', 'server');
    const headers = { Authorization: `Bearer ${managerToken}` };
    await page.request.put(`${E2E_BASE_URL}/api/settings/language`, {
      headers,
      data: { value: 'en' },
    });

    const stamp = Date.now();
    const tableSrcName = `MoveSrc ${stamp}`;
    const tableDstName = `MoveDst ${stamp}`;
    const [srcRes, dstRes] = await Promise.all([
      page.request.post(`${E2E_BASE_URL}/api/tables`, {
        headers,
        data: { number: tableSrcName, capacity: 4 },
      }),
      page.request.post(`${E2E_BASE_URL}/api/tables`, {
        headers,
        data: { number: tableDstName, capacity: 4 },
      }),
    ]);
    expect(srcRes.ok()).toBeTruthy();
    expect(dstRes.ok()).toBeTruthy();
    const { table: tableSrc } = await srcRes.json();
    const { table: tableDst } = await dstRes.json();

    // Start on a phone viewport with tables.orders.move initially omitted from /api/auth/me.
    await page.setViewportSize({ width: 390, height: 844 });
    let grantMovePermission = false;
    let delayNextAuthMe = false;
    let markAuthMeIntercepted: () => void = () => {};
    let releaseAuthMe: () => void = () => {};
    const authMeIntercepted = new Promise<void>((resolve) => {
      markAuthMeIntercepted = resolve;
    });
    const authMeGate = new Promise<void>((resolve) => {
      releaseAuthMe = resolve;
    });
    await page.route('**/api/auth/me', async (route) => {
      const response = await route.fetch();
      const json = await response.json();
      if (delayNextAuthMe) {
        delayNextAuthMe = false;
        markAuthMeIntercepted();
        await authMeGate;
      }
      if (!grantMovePermission && Array.isArray(json?.user?.permission_ids)) {
        json.user.permission_ids = json.user.permission_ids.filter(
          (id: string) => id !== 'tables.orders.move',
        );
      }
      await route.fulfill({ response, json });
    });

    await openServerApp(page, serverToken);
    await page.getByRole('button', { name: new RegExp(tableSrcName) }).click();

    // Create the initial dine-in order on Table Src.
    const search = page.getByTestId('pos-product-grid').getByPlaceholder('Search menu');
    await search.fill('E2E Coffee');
    await search.press('Enter');
    await page.getByRole('button', { name: 'Current ticket' }).click();
    await page.getByRole('button', { name: 'Send to kitchen' }).last().click();
    await expect(page.getByText('Order sent').first()).toBeVisible();

    // Open mobile ticket drawer: Move Table is hidden while tables.orders.move is not granted.
    await page.getByRole('button', { name: 'Current ticket' }).click();
    await expect(page.getByRole('button', { name: 'Move Table' })).toHaveCount(0);

    // Close drawer, grant tables.orders.move, mark the order as served, and tap Refresh:
    // served orders must remain loaded in currentOrder so Move Table is available.
    await page.keyboard.press('Escape');
    const srcOrdersLookup = await page.request.get(`${E2E_BASE_URL}/api/orders`, {
      headers,
      params: { table_id: tableSrc.id, type: 'dine_in', per_page: 5 },
    });
    const { orders: srcOrdersBeforeMove } = await srcOrdersLookup.json();
    expect(srcOrdersBeforeMove).toHaveLength(1);
    const markServedRes = await page.request.patch(
      `${E2E_BASE_URL}/api/orders/${srcOrdersBeforeMove[0].id}/status`,
      {
        headers,
        data: { status: 'served' },
      },
    );
    expect(markServedRes.ok()).toBeTruthy();

    grantMovePermission = true;
    const authMeRefresh = page.waitForResponse(
      (res) => res.url().includes('/api/auth/me') && res.ok(),
    );
    const servedOrderRefresh = page.waitForResponse(
      (res) =>
        res.url().includes('/api/orders') &&
        res.url().includes(`table_id=${tableSrc.id}`) &&
        res.url().includes('served') &&
        res.ok(),
    );
    await page.locator('header').getByRole('button', { name: 'Refresh' }).click();
    await Promise.all([authMeRefresh, servedOrderRefresh]);

    // Add a second item whose append commits on the backend while its HTTP reply is lost (500).
    await search.fill('E2E Coffee');
    await search.press('Enter');

    const appendIdempotencyKeys: string[] = [];
    let simulateLostAppendReply = true;
    await page.route('**/api/orders/*/items', async (route) => {
      if (route.request().method() !== 'POST') {
        await route.continue();
        return;
      }
      appendIdempotencyKeys.push(route.request().headers()['idempotency-key'] || '');
      if (simulateLostAppendReply) {
        simulateLostAppendReply = false;
        const committed = await route.fetch();
        expect(committed.ok()).toBeTruthy();
        await route.fulfill({
          status: 500,
          contentType: 'application/json',
          body: JSON.stringify({ error: 'Temporary failure after append commit' }),
        });
        return;
      }
      await route.continue();
    });

    await page.getByRole('button', { name: 'Current ticket' }).click();
    const moveTableButton = page.getByRole('button', { name: 'Move Table' }).last();
    await expect(moveTableButton).toBeVisible();
    await page.getByRole('button', { name: 'Add to order' }).last().click();
    await expect(page.getByRole('button', { name: 'Add to order' }).last()).toBeEnabled();
    expect(appendIdempotencyKeys).toHaveLength(1);
    expect(appendIdempotencyKeys[0]).toContain(`server-app-${tableSrc.id}-`);

    let markMoveIntercepted: () => void = () => {};
    let releaseMoveOrder: () => void = () => {};
    const moveIntercepted = new Promise<void>((resolve) => {
      markMoveIntercepted = resolve;
    });
    const moveGate = new Promise<void>((resolve) => {
      releaseMoveOrder = resolve;
    });
    await page.route('**/api/tables/*/move-order', async (route) => {
      markMoveIntercepted();
      await moveGate;
      await route.continue();
    });

    // Tap Move Table inside the mobile ticket drawer: the drawer closes so MoveTableModal is uncovered and clickable.
    await moveTableButton.click();
    const modal = page.getByTestId('move-table-modal');
    await expect(modal).toBeVisible();
    await modal.getByRole('button', { name: new RegExp(tableDstName) }).click();
    await modal.getByRole('button', { name: new RegExp(`Move to ${tableDstName}`) }).click();
    await moveIntercepted;

    // While the move request is in flight, both the header X close button and the footer Cancel button must be disabled.
    const cancelButtons = modal.getByRole('button', { name: 'Cancel' });
    await expect(cancelButtons.first()).toBeDisabled();
    await expect(cancelButtons.last()).toBeDisabled();

    releaseMoveOrder();
    await expect(modal).toBeHidden();
    await expect(page.locator('header')).toContainText(tableDstName);

    // Retry sending the pending draft on Table Dst: must reuse the original Idempotency-Key and not duplicate the item.
    await page.getByRole('button', { name: 'Current ticket' }).click();
    await page.getByRole('button', { name: 'Add to order' }).last().click();
    await expect(page.getByText('Order sent').first()).toBeVisible();
    expect(appendIdempotencyKeys).toHaveLength(2);
    expect(appendIdempotencyKeys[1]).toBe(appendIdempotencyKeys[0]);

    const dstOrdersRes = await page.request.get(`${E2E_BASE_URL}/api/orders`, {
      headers,
      params: { table_id: tableDst.id, type: 'dine_in', per_page: 5 },
    });
    const { orders: dstOrders } = await dstOrdersRes.json();
    expect(dstOrders).toHaveLength(1);
    const totalCoffeeQty = (dstOrders[0]?.items || [])
      .filter((item: { product_name: string }) => item.product_name === 'E2E Coffee')
      .reduce((sum: number, item: { quantity: number }) => sum + item.quantity, 0);
    expect(totalCoffeeQty).toBe(2);

    // A late /api/auth/me reply finishing after logout must not restore the logged-out user.
    await page.keyboard.press('Escape');
    delayNextAuthMe = true;
    const delayedAuthMeResponse = page.waitForResponse((res) => res.url().includes('/api/auth/me'));
    await page.locator('header').getByRole('button', { name: 'Refresh' }).click();
    await authMeIntercepted;
    await page.locator('header').getByRole('button', { name: 'Logout' }).click();
    await expect(page.getByRole('button', { name: 'Sign in' })).toBeVisible();
    releaseAuthMe();
    await delayedAuthMeResponse;
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => resolve(null))));
    await expect(page.getByRole('button', { name: 'Sign in' })).toBeVisible();
  });
});

test('Server App shows each line price, and draft lines add up to the draft total', async ({
  page,
}) => {
  const managerToken = getE2eToken('e2e-manager', 'manager@flo.local', 'manager');
  const serverToken = getE2eToken('e2e-server', 'server@flo.local', 'server');
  const headers = { Authorization: `Bearer ${managerToken}` };
  const suffix = Date.now();
  const tableName = `Prices ${suffix}`;
  expect(
    (
      await page.request.post(`${E2E_BASE_URL}/api/tables`, {
        headers,
        data: { number: tableName, capacity: 2 },
      })
    ).ok(),
  ).toBeTruthy();
  const groupRes = await page.request.post(`${E2E_BASE_URL}/api/addon-groups`, {
    headers,
    data: {
      name: `Extras ${suffix}`,
      is_required: false,
      min_selection: 0,
      max_selection: 1,
      addons: [{ name: 'Extra Shot', price: 15 }],
    },
  });
  expect(groupRes.status()).toBe(201);
  const groupId = (await groupRes.json()).addon_group.id as string;
  let productId: string | undefined;
  try {
    const productRes = await page.request.post(`${E2E_BASE_URL}/api/products`, {
      headers,
      data: {
        name: `Priced Mocha ${suffix}`,
        category_id: 'e2e-category',
        price: 100,
        addon_group_ids: [groupId],
        variants: [{ name: 'Large', price: 130 }],
      },
    });
    expect(productRes.status()).toBe(201);
    productId = (await productRes.json()).product.id as string;

    await page.setViewportSize({ width: 320, height: 720 });
    await openServerApp(page, serverToken);
    await page.getByRole('button', { name: new RegExp(tableName) }).click();
    const grid = page.getByTestId('pos-product-grid');
    await grid
      .getByTestId('pos-product-card')
      .filter({ hasText: `Priced Mocha ${suffix}` })
      .click();
    await page.getByText('Large', { exact: true }).click();
    await page.locator('div.min-h-14').filter({ hasText: 'Extra Shot' }).locator('button').click();
    await page.getByRole('button', { name: /Add to Cart/ }).click();
    const search = grid.getByPlaceholder('Search menu');
    await search.fill('2*E2E Coffee');
    await grid.getByTestId('pos-product-card').filter({ hasText: 'E2E Coffee' }).first().click();
    await expect(search).toHaveValue('');

    await page.getByRole('button', { name: 'Current ticket' }).click();
    const lines = page.getByTestId('server-app-draft-line-total').filter({ visible: true });
    await expect(lines).toHaveCount(2);
    const amount = async (text: Promise<string>) => Number((await text).replace(/[^0-9.]/g, ''));
    const first = await amount(lines.nth(0).innerText());
    const second = await amount(lines.nth(1).innerText());
    expect(first).toBe(145);
    const total = page.getByText('Draft total').filter({ visible: true }).locator('..');
    expect(await amount(total.locator('span').nth(1).innerText())).toBe(first + second);
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
    ).toBeTruthy();

    const created = page.waitForResponse(
      (response) =>
        response.request().method() === 'POST' &&
        new URL(response.url()).pathname === '/api/orders',
    );
    await page.getByRole('button', { name: 'Send to kitchen' }).filter({ visible: true }).click();
    const { order } = await (await created).json();
    await expect(page.getByText('Order sent').first()).toBeVisible();
    // Sending closes the ticket sheet; reopen it so the prices are read at rest.
    const sent = page.getByTestId('server-app-sent-total').filter({ visible: true });
    await expect(sent).toHaveCount(0);
    await page.getByRole('button', { name: 'Current ticket' }).click();
    await expect(sent).toHaveCount(2);
    // Sent lines show the server's amount, which includes any added tax, as on the bill.
    expect(order.items).toHaveLength(2);
    for (const [index, item] of order.items.entries()) {
      expect(await amount(sent.nth(index).innerText())).toBeCloseTo(Number(item.total), 2);
    }
  } finally {
    if (productId) {
      await page.request.delete(`${E2E_BASE_URL}/api/products/${productId}`, { headers });
    }
    await page.request.delete(`${E2E_BASE_URL}/api/addon-groups/${groupId}`, { headers });
  }
});

test.describe('Server App sound button clearance', () => {
  const tableIds: string[] = [];
  let lastTableName = '';
  const managerHeaders = () => ({
    Authorization: `Bearer ${getE2eToken('e2e-manager', 'manager@flo.local', 'manager')}`,
  });

  test.beforeAll(async ({ request }) => {
    const stamp = Date.now();
    for (let i = 10; i < 30; i += 1) {
      // The table list is ordered by number, so these sort after every other table.
      lastTableName = `zz${stamp}-${i}`;
      const res = await request.post(`${E2E_BASE_URL}/api/tables`, {
        headers: managerHeaders(),
        data: { number: lastTableName, capacity: 2 },
      });
      expect(res.ok()).toBeTruthy();
      tableIds.push((await res.json()).table.id);
    }
  });

  // The suite shares one database; do not leave a long table list for other specs.
  test.afterAll(async ({ request }) => {
    for (const id of tableIds) {
      const res = await request.post(`${E2E_BASE_URL}/api/tables/${id}/deactivate`, {
        headers: managerHeaders(),
      });
      expect(res.ok()).toBeTruthy();
    }
  });

  for (const viewport of [
    { name: 'phone', width: 390, height: 844 },
    { name: 'tablet', width: 820, height: 1180 },
    { name: 'small desktop', width: 1024, height: 768 },
    { name: 'desktop', width: 1280, height: 720 },
  ]) {
    for (const language of ['en', 'ar'] as const) {
      test(`keeps the end of the page clear on ${viewport.name} (${language})`, async ({
        page,
      }) => {
        await page.setViewportSize({ width: viewport.width, height: viewport.height });
        // The store language decides the direction; mocked so other specs keep theirs.
        await page.route('**/api/server-app/info', async (route) => {
          const response = await route.fetch();
          await route.fulfill({ response, json: { ...(await response.json()), language } });
        });
        await openServerApp(page, getE2eToken('e2e-server', 'server@flo.local', 'server'));
        await expect(page.locator('html')).toHaveAttribute(
          'dir',
          language === 'ar' ? 'rtl' : 'ltr',
        );

        const soundButton = page.locator('div.fixed.z-30 button[aria-expanded]');
        await expect(soundButton).toBeVisible();
        const lastTable = page.getByRole('button', { name: new RegExp(lastTableName) });
        await expect(lastTable).toBeVisible();

        // Below lg the menu or ticket panel is the last content; from lg the table list
        // is the column beside the button.
        const lastContent =
          viewport.width >= 1024
            ? lastTable
            : page.locator('main > section').filter({ visible: true }).last();
        await expect
          .poll(async () => {
            await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
            const content = await lastContent.boundingBox();
            const button = await soundButton.boundingBox();
            return content && button ? button.y - (content.y + content.height) : null;
          })
          .toBeGreaterThanOrEqual(0);

        await lastTable.click();
        await expect(page.locator('header').getByText(lastTableName)).toBeVisible();
      });
    }
  }
});

test('Server App locks locally on configured inactivity even if logout fails', async ({ page }) => {
  await page.clock.install();
  await page.route('**/api/settings/auto_lock_minutes', (route) =>
    route.fulfill({ json: { setting: { value: '1' } } }),
  );
  let logoutAttempts = 0;
  await page.route('**/api/auth/logout', (route) => {
    logoutAttempts += 1;
    return route.fulfill({ status: 503, json: { error: 'offline' } });
  });
  const serverToken = getE2eToken('e2e-server', 'server@flo.local', 'server');
  const autoLockSettingLoaded = page.waitForResponse((res) =>
    res.url().includes('/api/settings/auto_lock_minutes'),
  );
  await openServerApp(page, serverToken);
  await autoLockSettingLoaded;
  await expect(page.getByTestId('pos-product-grid')).toBeVisible();
  await page.clock.fastForward('00:59');
  await page.keyboard.press('Shift');
  await page.clock.fastForward('00:59');
  await expect(page.getByTestId('pos-product-grid')).toBeVisible();
  await page.clock.fastForward('00:02');
  await expect(page.getByRole('button', { name: /sign in/i })).toBeVisible();
  expect(await page.evaluate((key) => localStorage.getItem(key), TOKEN_KEY)).toBeNull();
  await expect.poll(() => logoutAttempts).toBe(1);
});

test('a lock drops an open split check choice instead of handing it to the next user', async ({
  page,
}) => {
  const managerToken = getE2eToken('e2e-manager', 'manager@flo.local', 'manager');
  const serverToken = getE2eToken('e2e-server', 'server@flo.local', 'server');
  const headers = { Authorization: `Bearer ${managerToken}` };
  const api = `${E2E_BASE_URL}/api`;
  const tableName = `SplitLock ${Date.now()}`;
  const tableRes = await page.request.post(`${api}/tables`, {
    headers,
    data: { number: tableName, capacity: 4 },
  });
  expect(tableRes.ok()).toBeTruthy();
  const { table } = await tableRes.json();

  try {
    const orderRes = await page.request.post(`${api}/orders`, {
      headers,
      data: {
        table_id: table.id,
        type: 'dine_in',
        items: [{ product_id: 'e2e-product', quantity: 1 }],
      },
    });
    expect(orderRes.status()).toBe(201);

    await page.clock.install();
    await page.route('**/api/settings/auto_lock_minutes', (route) =>
      route.fulfill({ json: { setting: { value: '1' } } }),
    );
    await page.route('**/api/auth/logout', (route) =>
      route.fulfill({ status: 503, json: { error: 'offline' } }),
    );
    await page.route('**/api/auth/pin-users', (route) => route.fulfill({ json: { users: [] } }));
    await page.route('**/api/auth/login', (route) =>
      route.fulfill({
        json: {
          access_token: managerToken,
          user: { id: 'e2e-manager', name: 'E2E Manager', role: 'manager' },
        },
      }),
    );
    let sends = 0;
    await page.route('**/api/orders/*/items', (route) => {
      sends += 1;
      return route.fulfill({
        status: 409,
        json: {
          error: 'Choose a check',
          code: 'SPLIT_CHECK_REQUIRED',
          outcome: 'not_applied',
          split_checks: [
            { id: 1, label: 'Guest 1', balance: 5 },
            { id: 2, label: 'Guest 2', balance: 5 },
          ],
        },
      });
    });
    const autoLockSettingLoaded = page.waitForResponse((res) =>
      res.url().includes('/api/settings/auto_lock_minutes'),
    );
    await openServerApp(page, serverToken);
    await autoLockSettingLoaded;
    await page.getByRole('button', { name: new RegExp(tableName) }).click();
    await expect(page.getByText('1 x E2E Coffee').first()).toBeVisible();
    const search = page.getByTestId('pos-product-grid').getByPlaceholder('Search menu');
    await search.fill('E2E Coffee');
    await search.press('Enter');
    await page.getByRole('button', { name: 'Add to order' }).first().click();
    const dialog = page.getByRole('dialog', { name: 'Which check?' });
    await expect(dialog).toBeVisible();

    await page.clock.fastForward('01:01');
    await expect(page.getByRole('button', { name: 'Sign in' })).toBeVisible();
    await page.locator('input[type="email"]').fill('manager@flo.local');
    await page.getByPlaceholder('Password', { exact: true }).fill('not-checked');
    await page.getByRole('button', { name: 'Sign in' }).click();
    await expect(page.getByTestId('pos-product-grid')).toBeVisible();
    await expect(dialog).toHaveCount(0);
    expect(sends).toBe(1);
  } finally {
    await page.request.post(`${api}/tables/${table.id}/deactivate`, { headers });
  }
});
