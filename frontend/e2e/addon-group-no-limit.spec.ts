import { test, expect } from '@playwright/test';
import { E2E_BASE_URL as BASE } from './helpers/urls';
import { E2E_PASSWORD, getE2eToken } from './helpers/test-auth';

test('a required add-on group can be saved and reopened with no maximum', async ({ page }) => {
  const headers = { Authorization: `Bearer ${getE2eToken()}` };
  const name = `No Limit ${Math.random().toString(36).slice(2, 8)}`;
  const created = await page.request.post(`${BASE}/api/addon-groups`, {
    headers,
    data: {
      name,
      is_required: false,
      min_selection: 0,
      max_selection: 3,
      addons: [{ name: 'Choice', price: 1 }],
    },
  });
  expect(created.status()).toBe(201);
  const { id } = (await created.json()).addon_group;

  await page.goto(`${BASE}/auth/login`);
  await page.getByLabel('Email').fill('owner@flo.local');
  await page.getByLabel('Password').fill(E2E_PASSWORD);
  await page.getByRole('button', { name: 'Sign In' }).click();
  await page.waitForURL(/\/(pos|orders)/, { timeout: 20000 });
  await page.goto(`${BASE}/products`);
  await page.getByRole('tab', { name: 'Addon Groups', exact: true }).click();

  const row = page.getByRole('row').filter({ hasText: name });
  await expect(row).toContainText('0 – 3');
  await row.getByRole('button').first().click();
  const maximum = page.getByLabel('Max Selection', { exact: true });
  await expect(maximum).toHaveAccessibleDescription('0 = no limit');
  await maximum.fill('0');
  await page.getByRole('checkbox', { name: 'Required', exact: true }).check();
  await expect(maximum, 'Required does not turn no limit into 1').toHaveValue('0');

  const saved = page.waitForResponse(
    (res) => res.url().endsWith(`/api/addon-groups/${id}`) && res.request().method() === 'PUT',
  );
  await page.getByRole('button', { name: 'Update', exact: true }).click();
  expect((await saved).status()).toBe(200);
  await expect(row).toContainText('1 – ∞');

  await row.getByRole('button').first().click();
  await expect(maximum).toHaveValue('0');
});
