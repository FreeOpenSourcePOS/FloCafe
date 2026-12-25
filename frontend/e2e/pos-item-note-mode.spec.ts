import { test, expect, type Page } from '@playwright/test';
import { E2E_BASE_URL as BASE } from './helpers/urls';
import { E2E_PASSWORD, getE2eToken, setLanguage } from './helpers/test-auth';

const NOTE_PLACEHOLDER = /no onions/i;

test('the middle item note mode hides the input on products with options only', async ({
  page,
}) => {
  const headers = { Authorization: `Bearer ${getE2eToken()}` };
  const suffix = Math.random().toString(36).slice(2, 8);
  const drinkName = `Option Cola ${suffix}`;
  const plainName = `Plain Toast ${suffix}`;
  const productIds: string[] = [];

  const setMode = async (value: string) => {
    const response = await page.request.put(`${BASE}/api/settings/item_note_mode`, {
      headers,
      data: { value },
    });
    expect(response.status(), `mode ${value} is saved`).toBe(200);
  };
  const createProduct = async (data: Record<string, unknown>) => {
    const response = await page.request.post(`${BASE}/api/products`, {
      headers,
      data: { category_id: 'e2e-category', price: 100, ...data },
    });
    expect(response.status(), 'product is created').toBe(201);
    productIds.push((await response.json()).product.id as string);
  };

  try {
    await setMode('without_options');
    await createProduct({
      name: drinkName,
      variants: [
        { name: 'Small', price: 100 },
        { name: 'Large', price: 140 },
      ],
    });
    await createProduct({ name: plainName });

    await page.goto(`${BASE}/auth/login`);
    await page.locator('#email').fill('manager@flo.local');
    await page.locator('#password').fill(E2E_PASSWORD);
    await page.locator('button[type="submit"]').click();
    await page.waitForURL('**/pos/**', { timeout: 20000 });
    await setLanguage(page, 'en');

    const dialog = page.getByRole('dialog');
    const noteInput = dialog.getByPlaceholder(NOTE_PLACEHOLDER);
    const cart = page.getByTestId('cart-shell');
    const editLine = (name: string) =>
      cart.getByTestId('cart-item').filter({ hasText: name }).getByRole('button', { name: 'Edit' });

    await openModal(page, () =>
      page.getByTestId('pos-product-card').filter({ hasText: drinkName }).click(),
    );
    await expect(dialog.getByRole('radio', { name: /Large/ })).toBeVisible();
    await expect(noteInput, 'a drink with variants has no note input').toHaveCount(0);
    await dialog.getByRole('button', { name: /^Add to Cart/ }).click();

    await page.getByTestId('pos-product-card').filter({ hasText: plainName }).click();
    await openModal(page, () => editLine(plainName).click());
    await expect(noteInput, 'a plain item keeps its note input').toBeVisible();
    await dialog.getByRole('button', { name: 'Close' }).click();

    // A note written while the input was offered stays editable after it is turned off.
    await setMode('always');
    await openModal(page, () => editLine(drinkName).click());
    await noteInput.fill('less ice');
    await dialog.getByRole('button', { name: /^Save/ }).click();
    await expect(cart.getByText('less ice')).toBeVisible();

    await setMode('never');
    await openModal(page, () => editLine(drinkName).click());
    await expect(noteInput, 'the existing note stays visible').toHaveValue('less ice');
    await noteInput.fill('');
    await expect(noteInput, 'clearing it does not remove the field').toBeVisible();
    await noteInput.fill('less ice');
    await dialog.getByRole('button', { name: 'Close' }).click();
    await expect(cart.getByText('less ice')).toBeVisible();

    await openModal(page, () => editLine(plainName).click());
    await expect(noteInput, '"never" hides it on a plain item too').toHaveCount(0);
  } finally {
    await setMode('always');
    for (const id of productIds) {
      await page.request.delete(`${BASE}/api/products/${id}`, { headers });
    }
  }
});

/** Opens the customizer and waits for the mode it reads on the way up. */
async function openModal(page: Page, open: () => Promise<void>): Promise<void> {
  const read = page.waitForResponse((res) => res.url().includes('/api/settings/item-notes'));
  await open();
  await read;
  await expect(page.getByRole('dialog')).toBeVisible();
}

test('the POS workflow settings save the item note mode', async ({ page }) => {
  const headers = { Authorization: `Bearer ${getE2eToken()}` };
  try {
    await page.goto(`${BASE}/auth/login`);
    await page.locator('#email').fill('owner@flo.local');
    await page.locator('#password').fill(E2E_PASSWORD);
    await page.locator('button[type="submit"]').click();
    await page.waitForURL('**/pos/**', { timeout: 20000 });
    await setLanguage(page, 'en');
    const select = page.getByTestId('setting-item-note-mode');

    // A mode that could not be read is never shown as one the manager might save over.
    await page.route('**/api/settings/item-notes', (route) => route.abort());
    await page.goto(`${BASE}/settings?tab=pos`);
    await expect(select).toHaveValue('');
    await expect(select, 'the manager can still choose one').toBeEnabled();
    await page.unroute('**/api/settings/item-notes');
    await page.reload();

    await expect(select).toHaveValue('always');
    const saved = page.waitForResponse(
      (res) =>
        res.url().includes('/api/settings/item_note_mode') && res.request().method() === 'PUT',
    );
    await select.selectOption('without_options');
    expect((await saved).status()).toBe(200);
    await page.reload();
    await expect(select).toHaveValue('without_options');
  } finally {
    await page.request.put(`${BASE}/api/settings/item_note_mode`, {
      headers,
      data: { value: 'always' },
    });
  }
});
