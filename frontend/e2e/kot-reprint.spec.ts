import { expect, test } from '@playwright/test';
import { E2E_BASE_URL as BASE } from './helpers/urls';
import {
  E2E_PASSWORD,
  getE2eToken,
  readOrdersLayout,
  setOrdersLayout,
  type E2EOrdersLayout,
} from './helpers/test-auth';

const ownerToken = getE2eToken();
let layoutBefore: E2EOrdersLayout = 'split';

test.beforeEach(async ({ page }) => {
  layoutBefore = await readOrdersLayout(page, BASE, ownerToken);
  await setOrdersLayout(page, 'cards', BASE, ownerToken);
});

test.afterEach(async ({ page }) => {
  await setOrdersLayout(page, layoutBefore, BASE, ownerToken);
});

test('staff can reprint a kitchen ticket for the items and station they pick', async ({ page }) => {
  const headers = {
    Authorization: `Bearer ${getE2eToken('e2e-manager', 'manager@flo.local', 'manager')}`,
  };
  const printer = await page.request.post(`${BASE}/api/printers`, {
    headers,
    data: {
      name: 'E2E Reprint Printer',
      connection_type: 'network',
      ip_address: '127.0.0.1',
      port: 9100,
    },
  });
  expect(printer.ok()).toBeTruthy();
  const created = await page.request.post(`${BASE}/api/orders`, {
    headers,
    data: { type: 'takeaway', items: [{ product_id: 'e2e-product', quantity: 2 }] },
  });
  expect(created.ok()).toBeTruthy();
  const { order } = await created.json();
  const itemId = order.items[0].id;

  await page.route(`**/api/printers/kot-stations/${order.id}`, (route) =>
    route.fulfill({
      json: {
        stations: [
          { id: 'bar', name: 'Bar', item_ids: [] },
          { id: null, name: 'Kitchen', item_ids: [itemId] },
        ],
      },
    }),
  );
  let body: Record<string, unknown> | null = null;
  await page.route('**/api/printers/print-kot', (route) => {
    body = route.request().postDataJSON();
    return route.fulfill({ json: { success: true, warnings: [] } });
  });

  await page.goto(`${BASE}/auth/login`);
  await page.locator('#email').fill('manager@flo.local');
  await page.locator('#password').fill(E2E_PASSWORD);
  await page.locator('button[type="submit"]').click();
  await page.waitForURL('**/pos/**', { timeout: 20000 });
  await page.goto(`${BASE}/orders/`);

  await page
    .getByRole('searchbox')
    .or(page.getByPlaceholder(/search/i))
    .first()
    .fill(order.order_number);
  await expect(page.getByTestId('reprint-kitchen-ticket')).toHaveCount(1);
  await page.getByTestId('reprint-kitchen-ticket').click();
  const dialog = page.getByTestId('reprint-kitchen-dialog');
  await expect(dialog.getByRole('checkbox')).toBeChecked();
  const reprint = dialog.getByRole('button', { name: 'Reprint', exact: true });

  await dialog.getByLabel('Station').selectOption({ label: 'Bar' });
  await expect(reprint).toBeDisabled();
  await dialog.getByLabel('Station').selectOption({ label: 'Kitchen' });
  await reprint.click();

  await expect(page.getByText('Kitchen ticket reprinted')).toBeVisible();
  await expect(dialog).toBeHidden();
  expect(body).toMatchObject({
    orderId: order.id,
    reprint: true,
    itemIds: [itemId],
    stationId: null,
  });
});
