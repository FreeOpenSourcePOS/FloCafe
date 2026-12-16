/**
 * Partner money and partner state on screen: the channel sales card, the tracking link, the
 * offline notice and the printer logo warning. Partner responses are mocked; no partner,
 * printer or network is needed.
 */
import { test, expect } from '@playwright/test';
import { E2E_BASE_URL as BASE } from './helpers/urls';
import {
  getE2eToken,
  loginWithPassword,
  readOrdersLayout,
  setLanguage,
  setOrdersLayout,
  type E2EOrdersLayout,
} from './helpers/test-auth';

test.describe('@ci-tier2 partner money and state', () => {
  let ordersLayoutBefore: E2EOrdersLayout;

  test.beforeEach(async ({ page }) => {
    ordersLayoutBefore = await readOrdersLayout(page, BASE);
    await loginWithPassword(page, 'owner@flo.local');
    await setLanguage(page, 'en');
  });

  test.afterEach(async ({ page }) => {
    await setOrdersLayout(page, ordersLayoutBefore);
  });

  test('dashboard lists sales and fees by partner', async ({ page }) => {
    await page.route('**/api/reports/partners?**', (route) =>
      route.fulfill({
        json: {
          channels: [
            {
              channel: 'partner:mock',
              provider: 'mock',
              orders: 2,
              sales_minor: 15000,
              commission_minor: 2000,
              delivery_cost_minor: 500,
              rider_cash_returned_minor: 300,
              net_minor: 12500,
              payout_expected_minor: 12500,
            },
          ],
        },
      }),
    );
    await page.goto(`${BASE}/dashboard`);
    const card = page.getByTestId('channel-sales-card');
    await expect(card).toContainText('mock');
    await expect(card).toContainText('Commission');
    await expect(card).toContainText('Cash returned by riders');
  });

  test('order card links only a web tracking address', async ({ page }) => {
    let trackingUrl = 'https://track.example.com/abc';
    await page.route('**/api/partners/orders/*/deliveries', (route) =>
      route.fulfill({
        json: {
          deliveries: [
            {
              id: 'job-1',
              provider: 'mock',
              status: 'assigned',
              rider_name: 'Sam',
              tracking_url: trackingUrl,
            },
          ],
        },
      }),
    );
    const token = getE2eToken();
    const created = await page.request.post(`${BASE}/api/orders`, {
      headers: { Authorization: `Bearer ${token}` },
      data: {
        type: 'delivery',
        delivery_address: '1 Track Lane',
        items: [{ product_id: 'e2e-product', quantity: 1 }],
      },
    });
    expect(created.ok()).toBeTruthy();
    await setOrdersLayout(page, 'split');
    await page.goto(`${BASE}/orders`);
    const openOrder = () =>
      page
        .getByRole('button', { name: /Delivery/ })
        .first()
        .click();
    await openOrder();
    const link = page.getByRole('link', { name: 'Track delivery' });
    await expect(link).toHaveAttribute('href', 'https://track.example.com/abc');
    await expect(link).toHaveAttribute('rel', 'noopener noreferrer');

    trackingUrl = 'javascript:alert(1)';
    await page.reload();
    await openOrder();
    await expect(page.getByTestId('partner-dispatch').first()).toContainText('Sam');
    await expect(page.getByRole('link', { name: 'Track delivery' })).toHaveCount(0);
  });

  test('staff record the cash a rider brought back on the delivery order', async ({ page }) => {
    let sent: unknown;
    const state = {
      eligible: true,
      amount_minor: 0,
      paid_cash_minor: 0,
      drawer_minor: 0,
      recorded_only: false,
    };
    await page.route('**/api/partners/orders/*/rider-cash', (route) => {
      if (route.request().method() !== 'PUT') return route.fulfill({ json: state });
      sent = route.request().postDataJSON();
      Object.assign(state, { amount_minor: 12550, drawer_minor: 12550 });
      return route.fulfill({ json: state });
    });
    const created = await page.request.post(`${BASE}/api/orders`, {
      headers: { Authorization: `Bearer ${getE2eToken()}` },
      data: {
        type: 'delivery',
        delivery_address: '2 Rider Lane',
        items: [{ product_id: 'e2e-product', quantity: 1 }],
      },
    });
    expect(created.ok()).toBeTruthy();
    await setOrdersLayout(page, 'split');
    await page.goto(`${BASE}/orders`);
    await page
      .getByRole('button', { name: /Delivery/ })
      .first()
      .click();
    const control = page.getByTestId('rider-cash');
    await control.getByRole('button', { name: 'Rider cash' }).click();
    await control.getByLabel('Cash returned by the rider').fill('125.50');
    await control.getByRole('button', { name: 'Save' }).click();
    await expect.poll(() => sent).toEqual({ amount_minor: 12550 });
    await expect(control).toContainText('125.50');
  });

  for (const [currency, amount] of [
    ['KWD', /12\.345/],
    ['JPY', /12,345/],
  ] as const) {
    test(`delivery quotes use the ${currency} minor unit`, async ({ page }) => {
      await page.route('**/api/partners/orders/*/deliveries', (route) =>
        route.fulfill({ json: { deliveries: [] } }),
      );
      await page.route('**/api/partners/orders/*/quotes', (route) =>
        route.fulfill({
          json: { quotes: [{ provider: 'mock', fee_minor: 12345, eta_minutes: 20 }] },
        }),
      );
      const created = await page.request.post(`${BASE}/api/orders`, {
        headers: { Authorization: `Bearer ${getE2eToken()}` },
        data: {
          type: 'delivery',
          delivery_address: '3 Quote Lane',
          items: [{ product_id: 'e2e-product', quantity: 1 }],
        },
      });
      expect(created.ok()).toBeTruthy();
      await setOrdersLayout(page, 'split');
      // The signed-in tenant supplies the currency; nothing is changed in the store.
      await page.route('**/api/auth/me', async (route) => {
        const response = await route.fetch();
        const body = (await response.text()).replace(
          /"currency":"[A-Z]{3}"/g,
          `"currency":"${currency}"`,
        );
        await route.fulfill({ response, body });
      });
      await page.goto(`${BASE}/orders`);
      await page
        .getByRole('button', { name: /Delivery/ })
        .first()
        .click();
      const dispatch = page.getByTestId('partner-dispatch').first();
      await dispatch.getByRole('button', { name: 'Send to delivery partner' }).click();
      await expect(dispatch.getByRole('listitem')).toContainText(amount);
    });
  }

  test('channel orders say partner orders are paused while offline', async ({ page }) => {
    await page.route('**/api/partners/offline', (route) =>
      route.fulfill({ json: { paused: true } }),
    );
    await page.goto(`${BASE}/channel-orders`);
    await expect(page.getByText('Partner orders paused: offline.')).toBeVisible();
  });

  test('the offline notice follows the internet connection while the screen is open', async ({
    page,
    context,
  }) => {
    await page.route('**/api/partners/offline', (route) =>
      route.fulfill({ json: { connected: true, paused: false } }),
    );
    await page.goto(`${BASE}/channel-orders`);
    await expect(page.getByRole('heading').first()).toBeVisible();
    const notice = page.getByText('Partner orders paused: offline.');
    await expect(notice).toHaveCount(0);
    await context.setOffline(true);
    await expect(notice).toBeVisible();
    await context.setOffline(false);
    await expect(notice).toHaveCount(0);
  });

  test('printer settings warn when the default printer cannot print the logo', async ({ page }) => {
    let raster = false;
    await page.route(/\/api\/printers$/, (route) =>
      route.fulfill({
        json: {
          printers: [
            {
              id: 'impact',
              name: 'Kitchen Impact',
              connection_type: 'network',
              ip_address: '192.0.2.1',
              port: 9100,
              is_default: 1,
              paper_width: 'cols-32',
              capabilities: {
                raster: {
                  enabled: raster,
                  widthDots: raster ? 384 : 0,
                  maxBandHeight: raster ? 200 : 0,
                  modes: raster ? ['mixed'] : [],
                },
              },
            },
          ],
        },
      }),
    );
    await page.route('**/api/printers/*/status', (route) => route.fulfill({ json: {} }));
    const openAndEnableLogo = async () => {
      await page.goto(`${BASE}/settings?tab=receipts-printers`);
      const toggle = page.getByRole('switch', { name: 'Store Logo', exact: true });
      await expect(toggle).toBeEnabled({ timeout: 30_000 });
      if ((await toggle.getAttribute('aria-checked')) !== 'true') await toggle.click();
    };
    const warning = page.getByTestId('logo-unsupported-warning');
    await openAndEnableLogo();
    await expect(warning).toContainText('Kitchen Impact cannot print images');

    raster = true;
    await openAndEnableLogo();
    await expect(warning).toHaveCount(0);
  });
});
