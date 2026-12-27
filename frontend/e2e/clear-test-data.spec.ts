import { test, expect } from '@playwright/test';
import { E2E_PASSWORD } from './helpers/test-auth';
import { E2E_BASE_URL as BASE } from './helpers/urls';

// The purge itself is mocked: it would empty the database the other specs share.
test('owner clears test transactions after typing the phrase and the Master PIN', async ({
  page,
}) => {
  let body: Record<string, unknown> | null = null;
  await page.route('**/api/db-tools/purge-transactions-impact', (route) =>
    route.fulfill({
      json: { orders: 12, bills: 9, first_order_at: '2026-03-05 10:00:00' },
    }),
  );
  await page.route('**/api/db-tools/purge-transactions', (route) => {
    body = route.request().postDataJSON();
    return body?.master_pin === '1234'
      ? route.fulfill({ json: { success: true, localBackupFailed: false } })
      : route.fulfill({ status: 403, json: { error: 'Incorrect PIN' } });
  });

  await page.goto(`${BASE}/auth/login`);
  await page.locator('#email').fill('owner@flo.local');
  await page.locator('#password').fill(E2E_PASSWORD);
  await page.locator('button[type="submit"]').click();
  await page.waitForURL(/\/(pos|orders|dashboard|settings)/);
  await page.goto(`${BASE}/settings?tab=data`);

  await page.getByTestId('clear-test-data-card').getByRole('button').click();
  const counts = page.getByTestId('clear-test-data-counts');
  await expect(counts).toContainText('12');
  await expect(counts).toContainText('9');
  await expect(counts).toContainText('Mar 5');

  const proceed = page.getByRole('button', { name: 'Continue' });
  await expect(proceed).toBeDisabled();
  await page.locator('#clear-test-data-confirm').fill('clear test data');
  await expect(proceed).toBeDisabled();
  await page.locator('#clear-test-data-confirm').fill('CLEAR TEST DATA');
  await proceed.click();

  await page.locator('#master-pin').fill('0000');
  await page.locator('#master-pin').press('Enter');
  await expect(page.getByText('Incorrect PIN')).toBeVisible();

  await page.locator('#master-pin').fill('1234');
  const reloaded = page.waitForEvent('load');
  await page.locator('#master-pin').press('Enter');
  await expect(page.getByText('Test transactions cleared.')).toBeVisible();
  await reloaded;
  expect(body).toEqual({
    confirmation_phrase: 'CLEAR TEST DATA',
    master_pin: '1234',
  });
});
