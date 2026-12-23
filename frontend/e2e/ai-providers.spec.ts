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
    // With no cached list (Offline mode) the picker falls back to typing a model id.
    await expect(card.getByTestId('ai-model-picker')).toHaveCount(0);
    await card.getByLabel('Chat model').fill('house-model');
    await card.getByLabel(/not confirmed to work for chat/).check();
    const saved = page.waitForResponse((res) => res.url().includes('/ai/assignments/chat'));
    await card
      .getByTestId('ai-assignment-chat')
      .getByRole('button', { name: 'Save', exact: true })
      .click();
    expect((await saved).status()).toBe(200);

    await page.reload();
    await expect(card.getByLabel('Chat model')).toHaveValue('house-model');
    await expect(consent).toBeChecked();
    await expect(card.getByLabel(/not confirmed to work for chat/)).toHaveCount(0);

    // The one-message test respects Offline mode too.
    await card.getByRole('button', { name: 'Test this model' }).click();
    await expect(card.getByRole('alert')).toContainText('unavailable offline');
    expect(calls).toBe(0);
    await card.screenshot({ path: test.info().outputPath('ai-providers.png') });

    await card.getByRole('button', { name: 'Remove' }).click();
    await expect(card.getByText(/is used for chat/)).toBeVisible();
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

test('owner filters a cached model list, picks a model and sees a vanished saved model', async ({
  page,
  request,
}) => {
  const headers = { Authorization: `Bearer ${getE2eToken()}` };
  const info = (id: string, name: string, extra: Record<string, unknown> = {}) => ({
    id,
    name,
    description: null,
    contextLength: 32000,
    inputPrice: 1,
    outputPrice: 2,
    capabilities: { chat: 'supported', reasoning: 'supported', vision: 'unsupported' },
    tools: 'supported',
    structuredOutput: 'unsupported',
    evidence: 'metadata',
    ...extra,
  });
  const list = [
    info('acme/free-chat', 'Free Chat', { inputPrice: 0, outputPrice: 0 }),
    info('acme/eye', 'Eye Model', {
      contextLength: 200000,
      capabilities: { chat: 'supported', reasoning: 'supported', vision: 'supported' },
    }),
    info('other/plain', 'Plain Model', { tools: 'unsupported' }),
  ];

  try {
    const created = await request.post(`${BASE}/api/ai/providers`, {
      headers,
      data: { name: 'Catalogue', kind: 'local', baseUrl: 'http://127.0.0.1:9/v1' },
    });
    const { provider } = await created.json();
    await request.put(`${BASE}/api/ai/assignments/chat`, {
      headers,
      data: { providerId: provider.id, model: 'acme/gone', acknowledged: true },
    });
    await page.route(`**/api/ai/providers/${provider.id}/models`, (route) =>
      route.fulfill({ json: { models: list, updatedAt: '2026-01-01T00:00:00.000Z' } }),
    );

    await page.goto(`${BASE}/auth/login`);
    await page.locator('#email').fill('owner@flo.local');
    await page.locator('#password').fill(E2E_PASSWORD);
    await page.locator('button[type="submit"]').click();
    await page.waitForURL(/\/(pos|orders|dashboard|settings)/, { timeout: 20000 });
    await page.goto(`${BASE}/settings?tab=ai`);

    const card = page.getByTestId('ai-providers');
    await expect(card.getByRole('alert')).toContainText('acme/gone');
    await card.getByRole('button', { name: /Use .* instead/ }).click();

    const picker = card.getByTestId('ai-model-picker');
    await expect(picker.getByRole('button', { name: /Plain Model/ })).toBeVisible();
    await picker.getByLabel('Free only').check();
    await expect(picker.getByRole('button', { name: /Free Chat/ })).toBeVisible();
    await expect(picker.getByRole('button', { name: /Eye Model/ })).toHaveCount(0);
    await picker.getByLabel('Free only').uncheck();
    await picker.getByLabel('Accepts images').check();
    await expect(picker.getByRole('button', { name: /Eye Model/ })).toBeVisible();
    await expect(picker.getByRole('button', { name: /Plain Model/ })).toHaveCount(0);
    await picker.getByLabel('Accepts images').uncheck();
    await picker.getByRole('button', { name: /Plain Model/ }).click();
    await expect(card.getByText(/does not support tools/)).toBeVisible();
    await picker.getByRole('button', { name: /Eye Model/ }).click();
    await expect(card.getByText(/does not support tools/)).toHaveCount(0);
  } finally {
    const response = await request.get(`${BASE}/api/ai/providers`, { headers });
    const { providers = [] } = response.ok() ? await response.json() : {};
    for (const provider of providers) {
      await request.delete(`${BASE}/api/ai/providers/${provider.id}?confirm=true`, { headers });
    }
  }
});

test('owner adds Cloudflare with an account ID and picks from the loaded models', async ({
  page,
}) => {
  const id = 'cf-1';
  const provider = {
    id,
    name: 'Cloudflare Workers AI',
    kind: 'cloudflare',
    consented: false,
    hasKey: true,
    keyLastFour: '3456',
  };
  const model = {
    id: '@cf/acme/chat',
    name: '@cf/acme/chat',
    description: null,
    contextLength: 24000,
    inputPrice: null,
    outputPrice: null,
    capabilities: { chat: 'supported', reasoning: 'supported', vision: 'unsupported' },
    tools: 'supported',
    structuredOutput: 'unverified',
    evidence: 'metadata',
  };
  let posted: Record<string, unknown> | null = null;
  // The shared E2E store is offline and has no key storage, so the provider routes are answered here.
  await page.route('**/api/ai/providers', async (route) => {
    if (route.request().method() === 'POST') {
      posted = route.request().postDataJSON();
      return route.fulfill({ status: 201, json: { provider } });
    }
    return route.fulfill({ json: { providers: posted ? [provider] : [], assignments: [] } });
  });
  await page.route(`**/api/ai/providers/${id}/models/refresh`, (route) =>
    route.fulfill({ json: { models: [model] } }),
  );
  await page.route(`**/api/ai/providers/${id}/models`, (route) =>
    route.fulfill({ json: { models: [model], updatedAt: '2026-01-01T00:00:00.000Z' } }),
  );

  await page.goto(`${BASE}/auth/login`);
  await page.locator('#email').fill('owner@flo.local');
  await page.locator('#password').fill(E2E_PASSWORD);
  await page.locator('button[type="submit"]').click();
  await page.waitForURL(/\/(pos|orders|dashboard|settings)/, { timeout: 20000 });
  await page.goto(`${BASE}/settings?tab=ai`);

  const card = page.getByTestId('ai-providers');
  await card.getByRole('combobox').first().selectOption('cloudflare');
  await expect(card.getByLabel('Base URL')).toHaveCount(0);
  await expect(card.getByRole('link', { name: /Workers AI API token/ })).toHaveAttribute(
    'href',
    /^https:\/\/dash\.cloudflare\.com\//,
  );
  await card.getByLabel('Cloudflare Account ID').fill('0123456789abcdef0123456789abcdef');
  await card.getByLabel('API key').fill('cf-token-123456');
  await card.screenshot({ path: test.info().outputPath('ai-cloudflare-form.png') });
  await card.getByRole('button', { name: 'Add provider' }).click();

  await expect(page.getByText('Models loaded: 1')).toBeVisible();
  expect(posted).toMatchObject({
    kind: 'cloudflare',
    accountId: '0123456789abcdef0123456789abcdef',
    apiKey: 'cf-token-123456',
  });
  expect(posted).not.toHaveProperty('baseUrl');
  await card
    .getByTestId('ai-assignment-chat')
    .getByRole('combobox')
    .first()
    .selectOption({ label: 'Cloudflare Workers AI' });
  await card.getByRole('button', { name: /@cf\/acme\/chat/ }).click();
  await expect(card.getByText(/not confirmed to work for chat/)).toHaveCount(0);
  await card.screenshot({ path: test.info().outputPath('ai-cloudflare-models.png') });
});
