import { test, expect, type APIRequestContext, type Page } from '@playwright/test';
import { E2E_BASE_URL as BASE } from './helpers/urls';
import {
  E2E_PASSWORD,
  getE2eToken,
  loginWithPassword,
  readOrdersLayout,
  setOrdersLayout,
  type E2EOrdersLayout,
} from './helpers/test-auth';

const run = Date.now().toString(36).toUpperCase();
const PRODUCT = `Platter ${run}`;
const OPEN_CODE = `OPEN${run}`.slice(0, 20);
const PHONE = `08${String(Date.now()).slice(-8)}`;
let categoryId = '';
let productId = '';
let layout: E2EOrdersLayout | undefined;
const ownerToken = () => getE2eToken('e2e-owner', 'owner@flo.local', 'owner');

const headers = () => ({
  Authorization: `Bearer ${getE2eToken('e2e-manager', 'manager@flo.local', 'manager')}`,
});

async function create(request: APIRequestContext, path: string, data: object) {
  const response = await request.post(`${BASE}/api${path}`, { headers: headers(), data });
  expect(response.ok(), await response.text()).toBeTruthy();
  return response.json();
}

test.beforeAll(async ({ request }) => {
  categoryId = (await create(request, '/categories', { name: `Coupons ${run}` })).category.id;
  const product = { name: PRODUCT, category_id: categoryId, price: 200 };
  productId = (await create(request, '/products', product)).product.id;
});

test.afterAll(async ({ request }) => {
  const { coupons } = await (
    await request.get(`${BASE}/api/coupons`, { headers: headers() })
  ).json();
  for (const coupon of coupons.filter((c: { name: string }) => c.name.endsWith(run))) {
    await request.delete(`${BASE}/api/coupons/${coupon.id}`, { headers: headers() });
  }
  await request.delete(`${BASE}/api/products/${productId}`, { headers: headers() });
  await request.delete(`${BASE}/api/categories/${categoryId}`, { headers: headers() });
});

test.afterEach(async ({ page }) => {
  if (layout) await setOrdersLayout(page, layout, BASE, ownerToken());
  layout = undefined;
});

async function openCheckout(page: Page) {
  await page.goto(`${BASE}/pos`);
  const grid = page.getByTestId('pos-product-grid');
  await grid.getByPlaceholder(/Search/).fill(run);
  await grid.getByTestId('pos-product-card').filter({ hasText: PRODUCT }).click();
  await page.getByRole('button', { name: 'Place Order' }).first().click();
  await page.locator('[data-tour="pos-discount"]').click();
  return page.getByTestId('coupon-entry');
}

async function pay(page: Page, total: string) {
  await expect(page.getByRole('button', { name: `Confirm Payment · ฿${total}` })).toBeVisible();
  await page.getByRole('button', { name: 'Cash', exact: true }).click();
  const paid = page.waitForResponse(
    (r) => r.request().method() === 'POST' && /\/bills\/\d+\/payments?$/.test(r.url()),
  );
  await page.getByRole('button', { name: /^Confirm Payment/ }).click();
  expect((await paid).ok()).toBeTruthy();
}

test('a manager issues coupons and the till redeems them by code and by phone', async ({
  page,
}) => {
  test.setTimeout(120_000);
  await loginWithPassword(page, 'manager@flo.local', E2E_PASSWORD);
  await page.goto(`${BASE}/settings?tab=discounts`);
  const card = page.locator('[data-setting-section="coupons"]');

  // An open code everyone can use.
  await card.getByRole('button', { name: 'New coupon' }).click();
  const form = page.getByRole('dialog', { name: 'New coupon' });
  await form.getByLabel('Name customers see').fill(`Open ${run}`);
  await form.getByLabel('Percentage off').fill('20');
  await form.getByLabel('Maximum discount').fill('30');
  await form.getByLabel('Everyone uses the same code').check();
  await form.getByLabel('Coupon code').fill(OPEN_CODE.toLowerCase());
  await page.screenshot({ path: test.info().outputPath('form.png') });
  await form.getByRole('button', { name: 'Save' }).click();
  await expect(form).toBeHidden();
  await expect(card.getByText(OPEN_CODE)).toBeVisible();

  // A personal one, sent to a phone number that is not a customer yet.
  await card.getByRole('button', { name: 'New coupon' }).click();
  await form.getByLabel('Name customers see').fill(`Personal ${run}`);
  await form.getByLabel('Discount type').selectOption('amount');
  await form.getByLabel('Amount', { exact: true }).fill('50');
  await form.getByRole('button', { name: 'Save' }).click();
  const codes = page.getByRole('dialog', { name: `Codes for Personal ${run}` });
  await codes.getByLabel('For these customers').fill(PHONE);
  await codes.getByRole('button', { name: 'Create codes' }).first().click();
  await expect(codes.getByRole('status')).toContainText('Codes created: 1.');
  const personalCode = (await codes.locator('li p').first().innerText()).trim();
  await expect(codes.getByRole('button', { name: 'Copy message' })).toBeVisible();
  await page.screenshot({ path: test.info().outputPath('codes.png') });
  await codes.getByRole('button', { name: 'Close' }).click();
  await expect(card.getByText('Codes issued: 1')).toBeVisible();
  await card.screenshot({ path: test.info().outputPath('settings.png') });

  // Checkout: a manual discount is only replaced after the cashier agrees.
  let entry = await openCheckout(page);
  await page.locator('input[type="number"][max="100"]').fill('10');
  await entry.getByLabel("Coupon code or customer's phone").fill('NOSUCHCODE');
  await entry.getByRole('button', { name: 'Apply' }).click();
  await expect(entry.getByRole('alert')).toHaveText('No coupon has this code.');
  await entry.getByLabel("Coupon code or customer's phone").fill(OPEN_CODE);
  await page.keyboard.press('Enter');
  await expect(entry.getByRole('alert')).toContainText('Replace it with coupon');
  await entry.getByRole('button', { name: 'Replace' }).click();
  await expect(entry).toContainText(OPEN_CODE);
  await expect(entry).toContainText('30.00');
  await expect(page.locator('input[type="number"][max="100"]')).toHaveCount(0);
  await page.screenshot({ path: test.info().outputPath('checkout.png') });
  await pay(page, '170.00');

  // Typing the phone number finds that customer's own coupon.
  entry = await openCheckout(page);
  await entry.getByLabel("Coupon code or customer's phone").fill(PHONE);
  await page.keyboard.press('Enter');
  await expect(entry.getByText(personalCode)).toBeVisible();
  await page.screenshot({ path: test.info().outputPath('phone.png') });
  await entry.getByRole('button', { name: `Apply ${personalCode}` }).click();
  await pay(page, '150.00');

  await page.goto(`${BASE}/settings?tab=discounts`);
  const reportRow = card.getByRole('row', { name: new RegExp(`Open ${run}`) });
  await expect(reportRow).toContainText('30.00');
  await expect(card.getByRole('row', { name: new RegExp(`Personal ${run}`) })).toContainText(
    '50.00',
  );
  await card.screenshot({ path: test.info().outputPath('report.png') });
});

test('a coupon goes on and off an unpaid order', async ({ page, request }) => {
  const code = `LATE${run}`.slice(0, 20);
  const coupon = {
    name: `Late ${run}`,
    discount_type: 'percentage',
    value: 10,
    shared: true,
    code,
  };
  await create(request, '/coupons', { ...coupon, min_subtotal: 300 });
  const { order } = await create(request, '/orders', {
    type: 'takeaway',
    items: [{ product_id: productId, quantity: 2 }],
  });
  layout = await readOrdersLayout(page, BASE, ownerToken());
  await setOrdersLayout(page, 'cards', BASE, ownerToken());
  await loginWithPassword(page, 'manager@flo.local', E2E_PASSWORD);
  await page.goto(`${BASE}/orders`);
  await page
    .getByPlaceholder(/search/i)
    .first()
    .fill(order.order_number);
  await page.getByRole('button', { name: 'Checkout', exact: true }).click();
  await page.getByTestId('col1-tab-discount').click();
  const entry = page.getByTestId('coupon-entry');
  await entry.getByLabel("Coupon code or customer's phone").fill(code);
  await page.keyboard.press('Enter');
  await expect(entry).toContainText('40.00');
  // The keypad goes back to the payment: there is no manual discount to type.
  await expect(page.getByRole('button', { name: '5%', exact: true })).toHaveCount(0);
  await page.screenshot({ path: test.info().outputPath('payment.png') });
  await entry.getByRole('button', { name: 'Remove' }).click();
  await expect(entry).toBeHidden();
  await page.getByTestId('col1-tab-discount').click();
  await expect(entry.getByLabel("Coupon code or customer's phone")).toBeVisible();
  await entry.getByLabel("Coupon code or customer's phone").fill(code);
  await page.keyboard.press('Enter');
  await expect(entry).toContainText('40.00');

  // Dropping below the minimum takes the coupon off, and the cashier is told.
  const saved = await (
    await request.get(`${BASE}/api/orders/${order.id}`, { headers: headers() })
  ).json();
  const item = saved.order.items[0];
  const edited = await request.patch(`${BASE}/api/orders/${order.id}/items/${item.id}/edit`, {
    headers: { Authorization: `Bearer ${ownerToken()}`, 'Idempotency-Key': `coupon-${run}` },
    data: { quantity: 1, expected_edit_version: item.edit_version ?? 0 },
  });
  expect(edited.ok(), await edited.text()).toBeTruthy();
  await page.reload();
  await page
    .getByPlaceholder(/search/i)
    .first()
    .fill(order.order_number);
  await page.getByRole('button', { name: 'Checkout', exact: true }).click();
  await expect(page.getByText(`Coupon ${code} was removed because`)).toBeVisible();
  await page.screenshot({ path: test.info().outputPath('removed.png') });
});
