/**
 * Settings offers to save a time zone it shows but the store never saved.
 */
import { test, expect } from '@playwright/test';
import { E2E_BASE_URL as BASE } from './helpers/urls';
import { getE2eToken } from './helpers/test-auth';

test('a shown but unsaved time zone can be saved as it is', async ({ page }) => {
  await page.addInitScript((token) => localStorage.setItem('token', token), getE2eToken());
  await page.route('**/api/settings/business', async (route) => {
    if (route.request().method() !== 'GET') return route.fulfill({ json: {} });
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...(await response.json()), timezone_saved: false } });
  });

  await page.goto(`${BASE}/settings`);
  const bar = page.getByTestId('settings-unsaved-bar');
  await expect(bar).toBeVisible({ timeout: 20_000 });
  await expect(bar.getByRole('button', { name: 'Discard' })).toHaveCount(0);

  const write = page.waitForRequest(
    (req) => req.method() === 'PUT' && req.url().endsWith('/api/settings/business'),
  );
  await bar.getByRole('button', { name: 'Save Changes' }).click();
  expect((await write).postDataJSON().timezone).toBeTruthy();
  await expect(bar).toHaveCount(0);
});
