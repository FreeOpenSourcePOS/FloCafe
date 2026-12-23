import { test, expect } from '@playwright/test';
import { E2E_BASE_URL as BASE } from './helpers/urls';
import { SENSITIVE_SCOPES } from '../../shared/integrations';
import { getE2eToken, loginWithPassword, setLanguage } from './helpers/test-auth';

test('Select all grants every scope except sensitive ones, and Clear empties the list', async ({
  page,
  request,
}) => {
  const headers = { Authorization: `Bearer ${getE2eToken()}` };
  let keyId: string | undefined;
  try {
    await loginWithPassword(page, 'owner@flo.local');
    await setLanguage(page, 'en');
    // The test server has no encrypted storage, which hides the webhook form.
    await page.route('**/api/integrations/settings', async (route) => {
      const response = await route.fetch();
      const { settings } = await response.json();
      await route.fulfill({
        response,
        json: { settings: { ...settings, webhooks_supported: true } },
      });
    });
    await page.goto(`${BASE}/settings?tab=integrations`);

    const scopes = page.getByRole('group', { name: 'What the key may do' });
    const all = scopes.getByRole('button', { name: 'Select all' });
    const clear = scopes.getByRole('button', { name: 'Clear' });
    const payments = scopes.locator('input[name="payments:record"]');
    await expect(payments).toBeVisible();
    const total = await scopes.getByRole('checkbox').count();
    await expect(clear).toBeDisabled();

    await all.click();
    await expect(scopes.locator('input:checked')).toHaveCount(total - SENSITIVE_SCOPES.length);
    for (const scope of SENSITIVE_SCOPES) {
      await expect(scopes.locator(`input[name="${scope}"]`)).not.toBeChecked();
    }
    await expect(all).toBeDisabled();
    await scopes.screenshot({ path: test.info().outputPath('scopes.png') });

    // A sensitive scope ticked by hand survives Select all.
    for (const scope of SENSITIVE_SCOPES) {
      await scopes.locator(`input[name="${scope}"]`).check();
    }
    await scopes.locator('input[name="menu:read"]').uncheck();
    await all.click();
    await expect(scopes.locator('input:checked')).toHaveCount(total);
    await clear.click();
    await expect(scopes.locator('input:checked')).toHaveCount(0);

    await all.click();
    const form = page.locator('form').filter({ has: scopes });
    await form.getByLabel('Name', { exact: true }).fill('Select all key');
    await form.locator('input[pattern]').fill('select-all');
    const created = page.waitForResponse(
      (res) => res.url().endsWith('/integrations/keys') && res.request().method() === 'POST',
    );
    await form.locator('button[type="submit"]').click();
    const response = await created;
    expect(response.ok()).toBe(true);
    const sent = response.request().postDataJSON().scopes as string[];
    expect(sent).toHaveLength(total - SENSITIVE_SCOPES.length);
    expect(sent.filter((scope) => SENSITIVE_SCOPES.some((entry) => entry === scope))).toEqual([]);
    const list = await (await request.get(`${BASE}/api/integrations/keys`, { headers })).json();
    keyId = list.keys.find((key: { label: string }) => key.label === 'Select all key')?.id;
    expect(keyId).toBeTruthy();

    const events = page.getByRole('group', { name: 'Events' });
    await expect(events.getByRole('checkbox').first()).toBeVisible();
    const eventTotal = await events.getByRole('checkbox').count();
    await events.getByRole('button', { name: 'Select all' }).click();
    await expect(events.locator('input:checked')).toHaveCount(eventTotal);
    await events.screenshot({ path: test.info().outputPath('events.png') });
    await events.getByRole('button', { name: 'Clear' }).click();
    await expect(events.locator('input:checked')).toHaveCount(0);
  } finally {
    if (keyId) await request.delete(`${BASE}/api/integrations/keys/${keyId}`, { headers });
  }
});

test('Select all leaves out scopes the person may not grant', async ({ page }) => {
  await page.route('**/api/auth/{me,login}', async (route) => {
    const response = await route.fetch();
    const data = await response.json();
    for (const tenant of data.tenants ?? []) {
      tenant.permission_ids = tenant.permission_ids.filter(
        (id: string) => id !== 'inventory.manage',
      );
    }
    await route.fulfill({ response, json: data });
  });
  await loginWithPassword(page, 'owner@flo.local');
  await setLanguage(page, 'en');
  await page.goto(`${BASE}/settings?tab=integrations`);
  const scopes = page.getByRole('group', { name: 'What the key may do' });
  await scopes.getByRole('button', { name: 'Select all' }).click();
  await expect(scopes.locator('input[name="inventory:read"]')).toBeChecked();
  const refused = scopes.locator('input[name="inventory:write"]');
  await expect(refused).not.toBeChecked();
  await expect(refused).toBeDisabled();
});
