import { test, expect, type APIRequestContext, type Page, type Response } from '@playwright/test';
import { E2E_BASE_URL as BASE } from './helpers/urls';
import { E2E_PASSWORD, getE2eToken, loginWithPassword } from './helpers/test-auth';

const run = Date.now().toString(36).toUpperCase();
const FREE = `Welcome drink ${run}`;
const PRICED = `Lunch plate ${run}`;
const COUPON = `FREE${run}`.slice(0, 20);
const PAYMENT_PATH = /^\/api\/bills\/[^/]+\/payments?$/;
const productIds: string[] = [];
let categoryId = '';
let couponId = '';
let discountSettings: unknown;

const headers = () => ({
  Authorization: `Bearer ${getE2eToken('e2e-manager', 'manager@flo.local', 'manager')}`,
});

async function create(request: APIRequestContext, path: string, data: object) {
  const response = await request.post(`${BASE}/api${path}`, { headers: headers(), data });
  expect(response.ok(), await response.text()).toBeTruthy();
  return response.json();
}

test.beforeAll(async ({ request }) => {
  const settings = await request.get(`${BASE}/api/settings/discount`, { headers: headers() });
  expect(settings.ok()).toBeTruthy();
  discountSettings = await settings.json();
  const enabled = await request.put(`${BASE}/api/settings/discount`, {
    headers: headers(),
    data: {
      discount_mode: 'both',
      discount_requires_approval: false,
      discount_max_percentage: 100,
    },
  });
  expect(enabled.ok()).toBeTruthy();
  categoryId = (await create(request, '/categories', { name: `Zero ${run}` })).category.id;
  for (const [name, price] of [
    [FREE, 0],
    [PRICED, 200],
  ] as const) {
    const { product } = await create(request, '/products', {
      name,
      price,
      category_id: categoryId,
    });
    productIds.push(product.id);
  }
});

test.afterAll(async ({ request }) => {
  await request.put(`${BASE}/api/settings/discount`, {
    headers: headers(),
    data: discountSettings as object,
  });
  if (couponId) await request.delete(`${BASE}/api/coupons/${couponId}`, { headers: headers() });
  for (const id of productIds)
    await request.delete(`${BASE}/api/products/${id}`, { headers: headers() });
  await request.delete(`${BASE}/api/categories/${categoryId}`, { headers: headers() });
});

test.beforeEach(async ({ page }) => {
  await loginWithPassword(page, 'manager@flo.local', E2E_PASSWORD);
});

async function openCheckout(page: Page, product: string) {
  await page.goto(`${BASE}/pos`);
  const grid = page.getByTestId('pos-product-grid');
  await grid.getByPlaceholder(/Search/).fill(run);
  await grid.getByTestId('pos-product-card').filter({ hasText: product }).click();
  await page.getByRole('button', { name: 'Place Order' }).first().click();
}

const isPost = (response: Response, path: RegExp) =>
  response.request().method() === 'POST' && path.test(new URL(response.url()).pathname);

const confirmZero = (page: Page) =>
  page.getByRole('button', { name: 'Confirm Payment · ฿0.00' }).click();

/** Confirms, then checks the server's own record of the sale. */
async function settleAtZero(page: Page, request: APIRequestContext) {
  const orderResponse = page.waitForResponse((r) => isPost(r, /^\/api\/orders$/));
  const paymentResponse = page.waitForResponse((r) => isPost(r, PAYMENT_PATH));
  await confirmZero(page);
  const { order } = await (await orderResponse).json();
  const payment = await paymentResponse;
  expect(payment.status(), await payment.text()).toBe(200);
  await expectSettled(page, request, order.id);
}

async function expectSettled(page: Page, request: APIRequestContext, orderId: number | string) {
  await expect(page.getByText(/Order #ORD-\d+-\d+ paid!/)).toBeVisible();
  const response = await request.get(`${BASE}/api/orders/${orderId}`, { headers: headers() });
  const { order } = await response.json();
  expect(order.bill ?? order.bills?.[0]).toMatchObject({ payment_status: 'paid', balance: 0 });
}

test('a free item is settled without a payment', async ({ page, request }) => {
  await openCheckout(page, FREE);
  await settleAtZero(page, request);
});

test('a 100% discount is settled without a payment', async ({ page, request }) => {
  await openCheckout(page, PRICED);
  await page.getByRole('button', { name: 'Discounts' }).click();
  await page.locator('input[type="number"][max="100"]').fill('100');
  await settleAtZero(page, request);
});

test('cash typed for a free item does not block the sale', async ({ page, request }) => {
  await openCheckout(page, FREE);
  await page.getByRole('button', { name: 'Cash', exact: true }).click();
  await page.keyboard.press('5');
  await expect(page.getByText(/Change/).first()).toBeVisible();
  await settleAtZero(page, request);
});

test('a coupon for the full price is settled without a payment', async ({ page, request }) => {
  const coupon = await create(request, '/coupons', {
    name: `Full ${run}`,
    discount_type: 'percentage',
    value: 100,
    shared: true,
    code: COUPON,
  });
  couponId = coupon.id;
  await openCheckout(page, PRICED);
  await page.locator('[data-tour="pos-discount"]').click();
  const entry = page.getByTestId('coupon-entry');
  await entry.getByLabel("Coupon code or customer's phone").fill(COUPON);
  await page.keyboard.press('Enter');
  await expect(entry).toContainText(COUPON);
  await settleAtZero(page, request);
});

for (const committed of [true, false]) {
  test(`a lost reply is retried once ${committed ? 'after' : 'before'} the server settled`, async ({
    page,
    request,
  }) => {
    const orders: string[] = [];
    const keys: string[] = [];
    page.on('request', (sent) => {
      const { pathname } = new URL(sent.url());
      if (sent.method() !== 'POST') return;
      if (pathname === '/api/orders') orders.push(pathname);
      if (PAYMENT_PATH.test(pathname)) keys.push(sent.headers()['idempotency-key']);
    });
    await openCheckout(page, FREE);
    await page.route(
      (url) => PAYMENT_PATH.test(url.pathname),
      async (route) => {
        if (committed) expect((await route.fetch()).status()).toBe(200);
        await route.abort('failed');
      },
      { times: 1 },
    );
    const orderResponse = page.waitForResponse((r) => isPost(r, /^\/api\/orders$/));
    await confirmZero(page);
    const { order } = await (await orderResponse).json();

    const check = page.getByRole('button', { name: 'Check payment status' });
    const retry = page.getByRole('button', { name: 'Send same payment' });
    await expect(check.or(retry)).toBeVisible();
    if (await check.isVisible()) await check.click();
    await retry.click();
    await expectSettled(page, request, order.id);
    expect(orders).toHaveLength(1);
    expect(new Set(keys).size).toBe(1);
  });
}
