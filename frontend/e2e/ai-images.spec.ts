import { test, expect, type APIRequestContext, type Page } from '@playwright/test';
import { E2E_BASE_URL as BASE } from './helpers/urls';
import { E2E_PASSWORD, getE2eToken } from './helpers/test-auth';

async function openImageStudio(page: Page) {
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
    await generate.click();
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
