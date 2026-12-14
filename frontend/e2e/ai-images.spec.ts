import { test, expect, type APIRequestContext, type Page } from '@playwright/test';
import { E2E_BASE_URL as BASE } from './helpers/urls';
import { E2E_PASSWORD, getE2eToken } from './helpers/test-auth';

async function openAssistant(page: Page) {
  await page.goto(`${BASE}/auth/login`);
  await page.locator('#email').fill('owner@flo.local');
  await page.locator('#password').fill(E2E_PASSWORD);
  await page.locator('button[type="submit"]').click();
  await page.waitForURL(/\/(pos|orders|dashboard|settings)/, { timeout: 20000 });
  await page.evaluate(() => localStorage.setItem('flo-tour-offered', '1'));
  return showAssistant(page);
}

async function showAssistant(page: Page) {
  await page.goto(`${BASE}/orders`);
  const dialog = page.getByRole('dialog', { name: 'AI assistant' });
  await expect(async () => {
    if (!(await dialog.isVisible())) {
      await page.evaluate(() => window.dispatchEvent(new Event('flo:open-ai-assistant')));
    }
    await expect(dialog).toBeVisible({ timeout: 2_000 });
  }).toPass({ timeout: 20_000 });
  return dialog;
}

async function openImageStudio(page: Page) {
  const dialog = await openAssistant(page);
  await dialog.getByTestId('ai-images-toggle').click();
  return dialog;
}

async function assignMockImages(request: APIRequestContext, headers: Record<string, string>) {
  const provider = await request.post(`${BASE}/api/ai/providers`, {
    headers,
    data: { name: 'Mock images', kind: 'mock', consent: true },
  });
  expect(provider.status()).toBeLessThan(300);
  const { provider: created } = await provider.json();
  const assigned = await request.put(`${BASE}/api/ai/assignments/image_generation`, {
    headers,
    data: { providerId: created.id, model: 'demo/flo-image', acknowledged: true },
  });
  expect(assigned.status()).toBe(200);
  return created.id as string;
}

async function removeProviders(request: APIRequestContext, headers: Record<string, string>) {
  const response = await request.get(`${BASE}/api/ai/providers`, { headers });
  const { providers = [] } = response.ok() ? await response.json() : {};
  for (const p of providers) {
    await request.delete(`${BASE}/api/ai/providers/${p.id}?confirm=true`, { headers });
  }
}

test('an unknown price must be acknowledged before Generate, and the call carries it', async ({
  page,
  request,
}) => {
  const headers = { Authorization: `Bearer ${getE2eToken()}` };
  const bodies: Record<string, unknown>[] = [];
  try {
    await assignMockImages(request, headers);
    await page.route('**/api/ai/images/estimate', async (route) => {
      const response = await route.fetch();
      const json = await response.json();
      await route.fulfill({
        response,
        json: { estimate: { ...json.estimate, costMicros: null, basis: 'unknown' } },
      });
    });
    await page.route('**/api/ai/images/generate', (route) => {
      bodies.push(route.request().postDataJSON());
      return route.continue();
    });
    const dialog = await openImageStudio(page);
    const studio = dialog.getByTestId('ai-image-studio');
    await studio.getByLabel('Describe the image').fill('A plain white mug');
    await expect(dialog.getByTestId('ai-image-estimate')).toContainText('unknown');
    const generate = studio.getByRole('button', { name: 'Generate', exact: true });
    await expect(generate).toBeDisabled();
    await studio.getByLabel(/price of this image is unknown/).check();
    await expect(generate).toBeEnabled();
    const generated = page.waitForResponse((res) => res.url().includes('/ai/images/generate'));
    await generate.click();
    expect((await generated).status()).toBe(201);
    await expect(dialog.getByTestId('ai-image-card').first().locator('img')).toBeVisible({
      timeout: 30_000,
    });
    expect(bodies[0]).toMatchObject({ confirmed: true, acknowledgeUnknownCost: true });
  } finally {
    await removeProviders(request, headers);
  }
});

// Acceptance check 14: a generated image is saved, attached to a product as a proposal, and undone.
test('generate, attach to a product as a proposal, apply and undo', async ({ page, request }) => {
  const headers = { Authorization: `Bearer ${getE2eToken()}` };
  const productName = `Image Tea ${Date.now()}`;
  let productId = '';

  try {
    const provider = await request.post(`${BASE}/api/ai/providers`, {
      headers,
      data: { name: 'Mock images', kind: 'mock', consent: true },
    });
    expect(provider.status()).toBeLessThan(300);
    const { provider: created } = await provider.json();
    const assigned = await request.put(`${BASE}/api/ai/assignments/image_generation`, {
      headers,
      data: { providerId: created.id, model: 'demo/flo-image', acknowledged: true },
    });
    expect(assigned.status()).toBe(200);
    const product = await request.post(`${BASE}/api/products`, {
      headers,
      data: { name: productName, category_id: 'e2e-category', price: 50 },
    });
    expect(product.status()).toBe(201);
    productId = (await product.json()).product.id as string;

    await page.goto(`${BASE}/auth/login`);
    await page.locator('#email').fill('owner@flo.local');
    await page.locator('#password').fill(E2E_PASSWORD);
    await page.locator('button[type="submit"]').click();
    await page.waitForURL(/\/(pos|orders|dashboard|settings)/, { timeout: 20000 });
    await page.evaluate(() => localStorage.setItem('flo-tour-offered', '1'));
    await page.goto(`${BASE}/orders`);
    const dialog = page.getByRole('dialog', { name: 'AI assistant' });
    await expect(async () => {
      if (!(await dialog.isVisible())) {
        await page.evaluate(() => window.dispatchEvent(new Event('flo:open-ai-assistant')));
      }
      await expect(dialog).toBeVisible({ timeout: 2_000 });
    }).toPass({ timeout: 20_000 });

    await dialog.getByTestId('ai-images-toggle').click();
    const studio = dialog.getByTestId('ai-image-studio');
    await studio.getByLabel('Describe the image').fill('A cup of masala tea on a wooden table');
    await expect(dialog.getByTestId('ai-image-estimate')).toContainText('Estimated cost');
    const generated = page.waitForResponse((res) => res.url().includes('/ai/images/generate'));
    await studio.getByRole('button', { name: 'Generate', exact: true }).click();
    expect((await generated).status()).toBe(201);

    const card = dialog.getByTestId('ai-image-card').first();
    await expect(card.locator('img')).toBeVisible({ timeout: 30_000 });
    await card.getByRole('button', { name: 'Attach to product' }).click();
    const attach = card.getByTestId('ai-image-attach');
    await attach.getByRole('searchbox', { name: 'Search products' }).fill(productName);
    await attach.getByRole('button', { name: productName }).click();
    await attach.getByRole('button', { name: 'Review as a proposal' }).click();

    // Nothing changes until the proposal is applied.
    const proposal = dialog.getByTestId('ai-proposal-card');
    await expect(proposal.getByTestId('ai-image-diff')).toBeVisible();
    const before = await request.get(`${BASE}/api/products/${productId}`, { headers });
    expect((await before.json()).product?.image_url ?? null).toBeNull();

    await proposal.getByRole('button').first().click();
    await expect(dialog.getByTestId('ai-batch-undo-card')).toBeVisible();
    await expect(async () => {
      const res = await request.get(`${BASE}/api/products/${productId}`, { headers });
      expect(String((await res.json()).product?.image_url ?? '')).toMatch(/^data:image\//);
    }).toPass({ timeout: 10_000 });

    await dialog.getByTestId('ai-batch-undo-card').getByRole('button', { name: 'Undo' }).click();
    await expect(async () => {
      const res = await request.get(`${BASE}/api/products/${productId}`, { headers });
      expect((await res.json()).product?.image_url ?? null).toBeNull();
    }).toPass({ timeout: 10_000 });
  } finally {
    if (productId) await request.delete(`${BASE}/api/products/${productId}`, { headers });
    const response = await request.get(`${BASE}/api/ai/providers`, { headers });
    const { providers = [] } = response.ok() ? await response.json() : {};
    for (const p of providers) {
      await request.delete(`${BASE}/api/ai/providers/${p.id}?confirm=true`, { headers });
    }
  }
});

test('regenerating with the same inputs still offers Generate', async ({ page, request }) => {
  const headers = { Authorization: `Bearer ${getE2eToken()}` };
  try {
    await assignMockImages(request, headers);
    const dialog = await openImageStudio(page);
    const studio = dialog.getByTestId('ai-image-studio');
    await studio.getByLabel('Describe the image').fill('A copper kettle');
    await expect(dialog.getByTestId('ai-image-estimate')).toContainText('Estimated cost');
    await studio.getByRole('button', { name: 'Generate', exact: true }).click();
    // Earlier runs leave recent pictures below, so pick the card of this prompt.
    const card = studio.getByTestId('ai-image-card').filter({ hasText: 'A copper kettle' }).first();
    await expect(card.locator('img')).toBeVisible({ timeout: 30_000 });

    // The card seeds the form with the very inputs it already holds.
    await card.getByRole('button', { name: 'Regenerate' }).click();
    await expect(studio.getByLabel('Describe the image')).toHaveValue('A copper kettle');
    await expect(dialog.getByTestId('ai-image-estimate')).toContainText('Estimated cost');
    await expect(studio.getByRole('button', { name: 'Generate', exact: true })).toBeEnabled();
  } finally {
    await removeProviders(request, headers);
  }
});

// The mock provider cannot call tools, so the executed confirmation is served by the list route
// the panel really reads on reopen; the pictures it points at are real stored assets.
test('image cards come back when a conversation is reopened', async ({ page, request }) => {
  const headers = { Authorization: `Bearer ${getE2eToken()}` };
  try {
    const providerId = await assignMockImages(request, headers);
    const chat = await request.put(`${BASE}/api/ai/assignments/chat`, {
      headers,
      data: { providerId, model: 'flo-demo', acknowledged: true },
    });
    expect(chat.status()).toBe(200);
    const made = await request.post(`${BASE}/api/ai/images/generate`, {
      headers,
      data: { operation: 'generate', prompt: 'A reopened teapot', count: 2, confirmed: true },
    });
    expect(made.status()).toBe(201);
    const assetIds = ((await made.json()).assets as { id: string }[]).map((a) => a.id);
    expect(assetIds).toHaveLength(2);

    const dialog = await openAssistant(page);
    await dialog.getByRole('combobox', { name: 'Ask FloCafe assistant…' }).fill('hello');
    await dialog.getByRole('button', { name: 'Send', exact: true }).click();
    await expect(dialog.getByText('Demo assistant response', { exact: false })).toBeVisible({
      timeout: 20_000,
    });
    const history = await request.get(`${BASE}/api/ai/history`, { headers });
    const conversationId = (await history.json()).conversations[0].id as string;

    await page.route(/\/api\/ai\/confirmations\?/, (route) =>
      route.fulfill({
        json: {
          confirmations: [
            {
              id: 'cf-images',
              toolId: 'images.generate',
              status: 'executed',
              conversationId,
              messageId: null,
              createdAt: '2026-01-02 10:00:00',
              expiresAt: '2099-01-02 10:10:00',
              decidedAt: '2026-01-02 10:01:00',
              available: false,
              preview: {
                kind: 'images.generate',
                operation: 'generate',
                prompt: 'A reopened teapot',
                count: 2,
                aspect: null,
                productName: null,
                provider: 'Mock images',
                model: 'demo/flo-image',
                estimatedCostMicros: 0,
              },
              result: { count: 2, assetId: assetIds[0], assetIds: assetIds.join(',') },
              error: null,
            },
          ],
        },
      }),
    );

    const reopened = await showAssistant(page);
    await reopened.getByRole('button', { name: 'Conversations' }).click();
    await reopened.getByTestId('ai-conversation-item').first().click();
    const cards = reopened.getByTestId('ai-confirmation-card').getByTestId('ai-image-card');
    await expect(cards).toHaveCount(2);
    await expect(cards.nth(0).locator('img')).toBeVisible({ timeout: 20_000 });
    await expect(cards.nth(1).locator('img')).toBeVisible();
    await expect(cards.first()).toContainText('A reopened teapot');
  } finally {
    // Later specs open the latest conversation, so none may be left behind.
    await request.delete(`${BASE}/api/ai/history`, { headers });
    await removeProviders(request, headers);
  }
});

const ONE_PIXEL_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);

test('an edit is priced only once a photo is chosen, without re-sending the photo', async ({
  page,
  request,
}) => {
  const headers = { Authorization: `Bearer ${getE2eToken()}` };
  const estimates: Record<string, unknown>[] = [];
  try {
    await assignMockImages(request, headers);
    await page.route('**/api/ai/images/estimate', (route) => {
      estimates.push(route.request().postDataJSON());
      return route.continue();
    });
    const dialog = await openImageStudio(page);
    const studio = dialog.getByTestId('ai-image-studio');
    await studio.getByLabel('What to do').selectOption('edit');
    await studio.getByLabel('Describe the image').fill('Brighten the background');
    // No photo yet: nothing is estimated and no error is raised.
    await expect(dialog.getByTestId('ai-image-estimate')).toContainText('Choose a photo');
    await expect(dialog.getByTestId('ai-image-error')).toHaveCount(0);
    expect(estimates).toHaveLength(0);

    await studio.locator('input[type="file"]').setInputFiles({
      name: 'cup.png',
      mimeType: 'image/png',
      buffer: ONE_PIXEL_PNG,
    });
    await expect(dialog.getByTestId('ai-image-estimate')).toContainText('Estimated cost');
    await expect(dialog.getByTestId('ai-image-error')).toHaveCount(0);
    expect(estimates).toHaveLength(1);
    expect(JSON.stringify(estimates[0])).not.toContain('data:image');
    await expect(studio.getByRole('button', { name: 'Generate', exact: true })).toBeEnabled();
  } finally {
    await removeProviders(request, headers);
  }
});
