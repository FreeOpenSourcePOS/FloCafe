/**
 * Settings offers to save a time zone it shows but the store never saved.
 */
import { test, expect, type Page } from '@playwright/test';
import { E2E_BASE_URL as BASE } from './helpers/urls';
import { getE2eToken } from './helpers/test-auth';

/** Opens Settings on a store whose business read is patched; writes are swallowed. */
async function openSettings(page: Page, patch: Record<string, unknown>) {
  await page.addInitScript((token) => localStorage.setItem('token', token), getE2eToken());
  await page.route('**/api/settings/business', async (route) => {
    if (route.request().method() !== 'GET') return route.fulfill({ json: {} });
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...(await response.json()), ...patch } });
  });
  await page.goto(`${BASE}/settings`);
}

test('a shown but unsaved time zone can be saved as it is', async ({ page }) => {
  await openSettings(page, { timezone_saved: false });
  const bar = page.getByTestId('settings-unsaved-bar');
  await expect(bar).toBeVisible({ timeout: 20_000 });
  await expect(bar).toContainText('The time zone shown is not saved yet');
  await expect(bar.getByRole('button', { name: 'Discard' })).toHaveCount(0);

  const write = page.waitForRequest(
    (req) => req.method() === 'PUT' && req.url().endsWith('/api/settings/business'),
  );
  await bar.getByRole('button', { name: 'Save Changes' }).click();
  expect((await write).postDataJSON().timezone).toBeTruthy();
  await expect(bar).toHaveCount(0);
});

test('a store with no time zone to show offers nothing to save', async ({ page }) => {
  await openSettings(page, { timezone: '', country: '', timezone_saved: false });
  await expect(page.getByRole('combobox', { name: /time ?zone/i }).first()).toBeVisible({
    timeout: 20_000,
  });
  await page.waitForLoadState('networkidle');
  await expect(page.getByTestId('settings-unsaved-bar')).toHaveCount(0);
});

test.describe('first-run setup', () => {
  test.use({ timezoneId: 'America/Manaus' });

  test('suggests the computer time zone in a country with several', async ({ page }) => {
    await page.route('**/api/auth/setup/status', (route) =>
      route.fulfill({ json: { needsSetup: true, masterPinAvailable: true } }),
    );
    await page.goto(`${BASE}/setup`);
    await page
      .getByPlaceholder(/search/i)
      .first()
      .fill('Brazil');
    await page.getByRole('button', { name: /^Brazil/ }).click();
    await expect(page.locator('#setup-timezone')).toHaveValue('America/Manaus');
  });
});
