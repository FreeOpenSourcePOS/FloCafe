import { test, expect } from '@playwright/test';
import { E2E_BASE_URL as BASE } from './helpers/urls';
import { E2E_PASSWORD, getE2eToken, setLanguage } from './helpers/test-auth';

test('the kitchen ticket layout saves on change and survives a reload', async ({ page }) => {
  const headers = { Authorization: `Bearer ${getE2eToken()}` };
  const url = `${BASE}/api/settings/kot_layout`;
  const stored = async () =>
    (await (await page.request.get(url, { headers })).json()).setting.value;
  const reset = () => page.request.put(url, { headers, data: { value: 'classic' } });

  expect((await reset()).status()).toBe(200);
  try {
    await page.goto(`${BASE}/auth/login`);
    await page.locator('#email').fill('manager@flo.local');
    await page.locator('#password').fill(E2E_PASSWORD);
    await page.locator('button[type="submit"]').click();
    await page.waitForURL('**/pos/**', { timeout: 20000 });
    await setLanguage(page, 'en');

    await page.goto(`${BASE}/settings/?tab=receipts-printers`);
    const layout = page.getByRole('combobox', { name: 'Kitchen ticket layout' });
    await expect(layout).toBeEnabled();
    await expect(layout).toHaveValue('classic');
    await layout.selectOption('compact');
    await expect.poll(stored).toBe('compact');
    await expect(layout).toBeEnabled();

    // Drop the client's cached copy so the value has to come from the server.
    await page.evaluate(() => localStorage.removeItem('pos-settings'));
    await page.reload();
    await expect(layout).toHaveValue('compact');
    await layout.scrollIntoViewIfNeeded();
    if (process.env.KOT_SHOT) await page.screenshot({ path: process.env.KOT_SHOT });
  } finally {
    await reset();
  }
});

test('the staff name switches save separately and survive a reload', async ({ page }) => {
  const headers = { Authorization: `Bearer ${getE2eToken()}` };
  const keys = ['kot_show_staff_name', 'bill_show_staff_name'] as const;
  const url = (key: string) => `${BASE}/api/settings/${key}`;
  const stored = async () =>
    Promise.all(
      keys.map(
        async (key) => (await (await page.request.get(url(key), { headers })).json()).setting.value,
      ),
    );
  const reset = async () => {
    for (const key of keys) {
      const response = await page.request.put(url(key), { headers, data: { value: false } });
      expect(response.status()).toBe(200);
    }
  };

  await reset();
  try {
    await page.goto(`${BASE}/auth/login`);
    await page.locator('#email').fill('manager@flo.local');
    await page.locator('#password').fill(E2E_PASSWORD);
    await page.locator('button[type="submit"]').click();
    await page.waitForURL('**/pos/**', { timeout: 20000 });
    await setLanguage(page, 'en');

    await page.goto(`${BASE}/settings/?tab=receipts-printers`);
    const all = page.getByRole('switch', { name: 'Show who took the order', exact: true });
    const kitchen = page.getByTestId('setting-kot-staff-name').getByRole('switch');
    await expect(all).toHaveCount(2);
    await expect(kitchen).toBeEnabled();
    await expect(kitchen).toHaveAttribute('aria-checked', 'false');
    await kitchen.click();
    await expect.poll(stored).toEqual(['true', 'false']);

    const receipt = all.and(page.locator(':not([data-testid="setting-kot-staff-name"] *)'));
    await expect(receipt).toHaveCount(1);
    await receipt.click();
    await page.getByRole('button', { name: 'Save Changes', exact: true }).click();
    await expect.poll(stored).toEqual(['true', 'true']);

    // Drop the client's cached copy so the values have to come from the server.
    await page.evaluate(() => localStorage.removeItem('pos-settings'));
    await page.reload();
    await expect(kitchen).toHaveAttribute('aria-checked', 'true');
    await expect(receipt).toHaveAttribute('aria-checked', 'true');
    await receipt.scrollIntoViewIfNeeded();
    if (process.env.KOT_SHOT) await page.screenshot({ path: process.env.KOT_SHOT, fullPage: true });
  } finally {
    await reset();
  }
});
