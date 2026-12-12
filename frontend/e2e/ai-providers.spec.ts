import { test, expect } from '@playwright/test';
import * as http from 'http';
import type { AddressInfo } from 'net';
import { E2E_BASE_URL as BASE } from './helpers/urls';
import { E2E_PASSWORD, getE2eToken } from './helpers/test-auth';

test('owner adds a provider, consents, picks a chat model, and removes it', async ({
  page,
  request,
}) => {
  let calls = 0;
  const upstream = http.createServer((_req, res) => {
    calls += 1;
    res.end('{}');
  });
  await new Promise<void>((resolve) => upstream.listen(0, '127.0.0.1', resolve));
  const address = `http://127.0.0.1:${(upstream.address() as AddressInfo).port}/v1`;
  const headers = { Authorization: `Bearer ${getE2eToken()}` };

  try {
    await page.goto(`${BASE}/auth/login`);
    await page.locator('#email').fill('owner@flo.local');
    await page.locator('#password').fill(E2E_PASSWORD);
    await page.locator('button[type="submit"]').click();
    await page.waitForURL(/\/(pos|orders|dashboard|settings)/, { timeout: 20000 });
    await page.goto(`${BASE}/settings?tab=ai`);

    const card = page.getByTestId('ai-providers');
    await card.getByRole('combobox').first().selectOption('local');
    await card.getByLabel('Name').fill('Back office');
    await card.getByLabel('Base URL').fill(address);
    await card.getByRole('button', { name: 'Add provider' }).click();

    const consent = card.getByLabel(/I agree to send store data to Back office/);
    await expect(consent).not.toBeChecked();
    await consent.click();
    await expect(consent).toBeChecked();

    await card.getByRole('button', { name: 'Load model list' }).click();
    // The shared E2E store runs in Offline mode, so nothing may leave the device.
    await expect(page.getByText('AI network calls are unavailable offline')).toBeVisible();

    await card.getByRole('combobox').nth(1).selectOption({ label: 'Back office' });
    await card.getByRole('combobox', { name: 'Chat model' }).fill('house-model');
    await card.getByLabel(/not confirmed to work for chat/).check();
    const chatSection = card
      .getByRole('combobox', { name: 'Chat model' })
      .locator('xpath=ancestor::div[2]');
    const saved = page.waitForResponse((res) => res.url().includes('/ai/assignments/chat'));
    await chatSection.getByRole('button', { name: 'Save', exact: true }).click();
    expect((await saved).status()).toBe(200);

    await page.reload();
    await expect(card.getByRole('combobox', { name: 'Chat model' })).toHaveValue('house-model');
    await expect(consent).toBeChecked();
    await expect(card.getByLabel(/not confirmed to work for chat/)).toHaveCount(0);
    expect(calls).toBe(0);
    await card.screenshot({ path: test.info().outputPath('ai-providers.png') });

    await card.getByRole('button', { name: 'Remove' }).click();
    await expect(card.getByRole('alert')).toContainText('used for chat');
    await card.getByRole('button', { name: 'Remove' }).click();
    await expect(consent).toHaveCount(0);
  } finally {
    const response = await request.get(`${BASE}/api/ai/providers`, { headers });
    const { providers = [] } = response.ok() ? await response.json() : {};
    for (const provider of providers) {
      await request.delete(`${BASE}/api/ai/providers/${provider.id}?confirm=true`, { headers });
    }
    upstream.close();
  }
});
