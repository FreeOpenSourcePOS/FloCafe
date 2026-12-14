import { test, expect, type Page } from '@playwright/test';
import { E2E_BASE_URL as BASE } from './helpers/urls';
import { loginWithPassword, setLanguage } from './helpers/test-auth';

// Shift state is mocked so the live DB never gains an open shift other specs would see.
async function mockShiftApi(page: Page) {
  const state: { open: boolean } = { open: false };
  const nowSql = new Date().toISOString().replace('T', ' ').slice(0, 19);
  const session = () => ({
    id: 41,
    opened_by: 'owner',
    opened_by_name: 'Owner',
    opened_at: nowSql,
    opening_float_cents: 10000,
    status: 'open',
    expected_cash_cents: 10000,
  });
  await page.route('**/api/cash-sessions/current', (route) =>
    route.fulfill({
      contentType: 'application/json',
      body: JSON.stringify(state.open ? session() : null),
    }),
  );
  await page.route('**/api/cash-sessions/current/close-preview**', (route) =>
    route.fulfill({
      contentType: 'application/json',
      body: JSON.stringify({
        session_id: 41,
        unpaid_in_shift: { count: 0 },
        would_block_close: false,
      }),
    }),
  );
  await page.route('**/api/cash-sessions/open', (route) => {
    if (route.request().method() === 'POST') {
      state.open = true;
      return route.fulfill({
        status: 201,
        contentType: 'application/json',
        body: JSON.stringify(session()),
      });
    }
    return route.fulfill({
      contentType: 'application/json',
      body: JSON.stringify({ sessions: state.open ? [session()] : [] }),
    });
  });
  return state;
}

test.describe('Shift quick actions outside the POS menu', () => {
  test.beforeEach(async ({ page }) => {
    await loginWithPassword(page, 'owner@flo.local');
    await setLanguage(page, 'en');
  });

  test('status-bar badge opens a shift and the dashboard button offers to close it', async ({
    page,
  }) => {
    const state = await mockShiftApi(page);
    await page.goto(`${BASE}/orders`);

    const badge = page.getByTestId('status-bar-shift');
    await expect(badge).toContainText('Open shift');
    await badge.click();

    const openDialog = page.getByRole('dialog', { name: 'Open shift' });
    await expect(openDialog).toBeVisible();
    await openDialog.locator('#shift-opening-float').fill('100');
    await openDialog.getByRole('button', { name: 'Open shift' }).click();
    await expect(openDialog).toBeHidden();
    expect(state.open).toBe(true);
    await expect(badge).toContainText('Shift opened');

    await page.goto(`${BASE}/dashboard`);
    const dashboardAction = page.getByTestId('dashboard-shift-action');
    await expect(dashboardAction).toHaveText('Close shift');
    await dashboardAction.click();
    await expect(page.getByRole('dialog', { name: 'Close shift' })).toBeVisible();
  });
});
