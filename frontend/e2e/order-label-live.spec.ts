import { test, expect } from '@playwright/test';
import { captureEvidenceScreenshot, getEvidenceDir } from './helpers/evidence';
import { E2E_BASE_URL as BASE, E2E_KDS_BASE_URL as KDS } from './helpers/urls';
import { getE2eToken, loginWithPassword } from './helpers/test-auth';

test('an order label typed in POS shows on Orders, in search and on the kitchen screen', async ({
  page,
  request,
}) => {
  test.setTimeout(90_000);
  const headers = {
    Authorization: `Bearer ${getE2eToken('e2e-manager', 'manager@flo.local', 'manager')}`,
  };
  const label = `Red cap ${Date.now()}`;
  const shot = async (name: string) => {
    if (getEvidenceDir()) await captureEvidenceScreenshot(page, name);
  };
  let orderId = 0;

  try {
    await loginWithPassword(page, 'owner@flo.local');
    await page.goto(`${BASE}/pos`);
    await expect(page.getByTestId('pos-product-grid')).toBeVisible({ timeout: 20_000 });
    const cart = page.getByTestId('cart-shell');
    await page.getByTestId('pos-product-card').first().click();
    await cart.getByRole('button', { name: 'Takeaway', exact: true }).click();
    await shot('label-toggle.png');
    await cart.getByTestId('pos-order-label-toggle-btn').click();
    await cart.getByTestId('pos-cart-order-label-input').fill(label);
    await shot('label-cart.png');

    const created = page.waitForResponse(
      (res) => res.request().method() === 'POST' && new URL(res.url()).pathname === '/api/orders',
    );
    await cart.getByRole('button', { name: 'Place Order' }).click();
    await expect(page.getByRole('button', { name: /Confirm Payment/ })).toBeVisible();
    await page.getByRole('button', { name: 'Cash', exact: true }).click();
    await page.getByRole('button', { name: /Confirm Payment/ }).click();
    const response = await created;
    expect(response.status()).toBe(201);
    orderId = Number((await response.json()).order.id);

    await page.goto(`${BASE}/orders`);
    await page.getByPlaceholder('Search by order number, name, or phone…').fill(label);
    await expect(
      page.getByTestId('order-label-badge').filter({ hasText: label }).first(),
    ).toBeVisible();
    await shot('label-orders.png');

    await page.goto(`${KDS}/kds-standalone`);
    const loginForm = page.getByTestId('kds-login-form');
    await expect(loginForm.or(page.getByTestId('kds-workspace'))).toBeVisible({ timeout: 20_000 });
    if (await loginForm.isVisible()) {
      await page.getByTestId('kds-login-email').fill('manager@flo.local');
      await page.getByTestId('kds-login-password').fill('E2ePass123!');
      await page.getByTestId('kds-login-submit').click();
    }
    await expect(page.getByText(label).first()).toBeVisible({ timeout: 20_000 });
    await shot('label-kds.png');
  } finally {
    if (orderId)
      await request.post(`${BASE}/api/orders/${orderId}/cancel`, { headers }).catch(() => {});
  }
});
