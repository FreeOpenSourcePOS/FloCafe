import { test, expect, type Page } from '@playwright/test';
import { E2E_BASE_URL as BASE } from './helpers/urls';

const OLD_EMAIL = 'owner@flo.local';
const NEW_EMAIL = 'new-owner@flo.local';

async function startSession(page: Page, permissions: string[]) {
  let email = OLD_EMAIL;
  const saved: Record<string, unknown>[] = [];
  const self = () => ({ id: 'e2e-owner', name: 'E2E Owner', email, role: 'owner', is_active: 1 });
  await page.addInitScript(() => localStorage.setItem('token', 'change-own-email-token'));
  await page.route('**/api/**', async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    const json = (body: unknown) =>
      route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
    if (path === '/api/auth/me') {
      return json({
        user: { ...self(), category_ids: [] },
        tenants: [
          {
            id: 1,
            business_name: 'E2E Cafe',
            role: 'owner',
            permission_ids: permissions,
            plan: 'free',
            status: 'active',
            business_type: 'restaurant',
            language: 'en',
          },
        ],
      });
    }
    if (path === '/api/staff/e2e-owner' && request.method() === 'PUT') {
      const body = request.postDataJSON() as { email: string };
      saved.push(body);
      email = body.email;
      return json({ staff: self() });
    }
    if (path === '/api/staff') {
      const other = { ...self(), id: 'e2e-other', name: 'Other Owner', email: 'other@flo.local' };
      return json({ staff: [other, self()] });
    }
    return json({});
  });
  return saved;
}

const OWNER_PERMISSIONS = [
  'settings.view',
  'settings.manage',
  'staff.view',
  'staff.operational.manage',
  'staff.privileged.manage',
];

test('an owner changes their own email from Settings, Account', async ({ page }) => {
  const saved = await startSession(page, OWNER_PERMISSIONS);
  await page.goto(`${BASE}/settings?tab=account`);
  await page.getByRole('link', { name: 'Change email' }).click();

  const field = page.getByRole('dialog').getByLabel('Email');
  await expect(field).toHaveValue(OLD_EMAIL);
  await expect(field).toBeFocused();
  await expect(page).toHaveURL(/\/staff\/?$/);
  await field.fill(NEW_EMAIL);
  await page.getByRole('dialog').locator('button[type="submit"]').click();

  await expect(page.getByRole('dialog')).toHaveCount(0);
  expect(saved.map((body) => body.email)).toEqual([NEW_EMAIL]);
  await page.goto(`${BASE}/settings?tab=account`);
  await expect(page.locator('[data-setting-section="account-details"]')).toContainText(NEW_EMAIL);
});

test('the link is hidden from staff who cannot edit owner accounts', async ({ page }) => {
  await startSession(page, OWNER_PERMISSIONS.slice(0, 4));
  await page.goto(`${BASE}/settings?tab=account`);
  await expect(page.locator('[data-setting-section="account-details"]')).toContainText(OLD_EMAIL);
  await expect(page.getByRole('link', { name: 'Change email' })).toHaveCount(0);
});
