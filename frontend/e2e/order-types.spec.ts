import { test, expect } from '@playwright/test';
import { E2E_BASE_URL as BASE } from './helpers/urls';
import { E2E_PASSWORD, getE2eToken, setLanguage } from './helpers/test-auth';

test('the owner picks the order types and the POS follows', async ({ page }) => {
  const headers = { Authorization: `Bearer ${getE2eToken()}` };
  const before = (
    await (await page.request.get(`${BASE}/api/settings/order-types`, { headers })).json()
  ).order_types;
  const tabs = page.getByTestId('pos-order-type-tabs').first();
  try {
    await page.goto(`${BASE}/auth/login`);
    await page.locator('#email').fill('owner@flo.local');
    await page.locator('#password').fill(E2E_PASSWORD);
    await page.locator('button[type="submit"]').click();
    await page.waitForURL('**/pos/**', { timeout: 20000 });
    await setLanguage(page, 'en');
    await expect(tabs.getByRole('button')).toHaveCount(4);
    await expect(tabs.getByRole('button', { name: 'Dine in' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );

    await page.goto(`${BASE}/settings?tab=pos`);
    const card = page.getByTestId('order-types-settings');
    const type = (id: string) => card.getByTestId(`setting-order-type-${id}`);
    const flip = async (id: string, on: boolean) => {
      await type(id).click();
      await expect(type(id)).toHaveAttribute('aria-checked', String(on));
      await expect(type(id)).toBeEnabled();
    };
    await expect(page.getByTestId('drive-through-settings')).toHaveCount(0);
    await flip('drive_through', true);
    await expect(page.getByTestId('drive-through-settings')).toBeVisible();
    await card.getByTestId('setting-default-order-type').selectOption('drive_through');
    await expect(card.getByTestId('setting-default-order-type')).toBeEnabled();
    for (const id of ['dine_in', 'delivery', 'online']) await flip(id, false);
    await card.screenshot({ path: test.info().outputPath('order-types-settings.png') });

    await page.goto(`${BASE}/pos`);
    await expect(tabs.getByRole('button')).toHaveCount(2);
    await expect(tabs.getByRole('button', { name: 'Drive-through' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await expect(page.locator('a[href^="/tables"]')).toHaveCount(0);
    await page.screenshot({ path: test.info().outputPath('pos-two-types.png') });

    // One type left: its switch locks and the POS needs no tabs.
    await page.goto(`${BASE}/settings?tab=pos`);
    // The switch flips before the save returns, and leaving the page would cancel it.
    const saved = page.waitForResponse(
      (r) => r.request().method() === 'PUT' && r.url().endsWith('/api/settings/order-types'),
    );
    await type('drive_through').click();
    expect((await saved).status()).toBe(200);
    await expect(type('drive_through')).toHaveAttribute('aria-checked', 'false');
    await expect(type('takeaway')).toBeDisabled();
    await expect(card.getByTestId('setting-default-order-type')).toHaveValue('takeaway');
    await page.goto(`${BASE}/pos`);
    await expect(page.getByTestId('cart-shell').first()).toBeVisible();
    await expect(page.getByTestId('pos-order-type-tabs')).toHaveCount(0);
  } finally {
    const restored = await page.request.put(`${BASE}/api/settings/order-types`, {
      headers,
      data: before,
    });
    expect(restored.status()).toBe(200);
  }
});
