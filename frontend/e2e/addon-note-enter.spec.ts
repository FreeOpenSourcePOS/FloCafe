import { test, expect } from '@playwright/test';
import { E2E_BASE_URL as BASE } from './helpers/urls';
import { E2E_PASSWORD, getE2eToken, setLanguage } from './helpers/test-auth';

test('Enter in the item note adds the item once, and only when the button could', async ({
  page,
}) => {
  const headers = { Authorization: `Bearer ${getE2eToken()}` };
  const suffix = Math.random().toString(36).slice(2, 8);
  const addonName = `Note Milk ${suffix}`;
  const productName = `Note Latte ${suffix}`;
  let groupId: string | undefined;
  let productId: string | undefined;

  try {
    const groupResponse = await page.request.post(`${BASE}/api/addon-groups`, {
      headers,
      data: {
        name: `Milk ${suffix}`,
        is_required: true,
        min_selection: 1,
        max_selection: 1,
        allow_multiple_quantities: true,
        addons: [{ name: addonName, price: 10 }],
      },
    });
    expect(groupResponse.status(), 'add-on group is created').toBe(201);
    groupId = (await groupResponse.json()).addon_group.id as string;
    const productResponse = await page.request.post(`${BASE}/api/products`, {
      headers,
      data: {
        name: productName,
        category_id: 'e2e-category',
        price: 100,
        addon_group_ids: [groupId],
      },
    });
    expect(productResponse.status(), 'product is created').toBe(201);
    productId = (await productResponse.json()).product.id as string;

    await page.goto(`${BASE}/auth/login`);
    await page.locator('#email').fill('manager@flo.local');
    await page.locator('#password').fill(E2E_PASSWORD);
    await page.locator('button[type="submit"]').click();
    await page.waitForURL('**/pos/**', { timeout: 20000 });
    await setLanguage(page, 'en');

    await page.getByTestId('pos-product-card').filter({ hasText: productName }).click();
    const note = page.getByPlaceholder(/no onions|special|note/i);
    const addButton = page.getByRole('button', { name: /^Add to Cart/ });
    await note.fill('No sugar');

    await note.press('Enter');
    await expect(addButton, 'a pending required choice keeps the window open').toBeVisible();

    await page.getByRole('button', { name: `Increase ${addonName} quantity` }).click();
    await note.dispatchEvent('keydown', { key: 'Enter', keyCode: 229, isComposing: true });
    await expect(addButton, 'Enter that confirms IME text does not add').toBeVisible();

    await note.press('Enter');
    await page.screenshot({ path: test.info().outputPath('after-enter.png') });
    await expect(addButton, 'Enter adds the item and closes the window').toBeHidden();
    const cart = page.getByTestId('cart-shell');
    await expect(cart.getByText('No sugar'), 'one line with the note').toHaveCount(1);
    await expect(cart.getByText(productName)).toHaveCount(1);
  } finally {
    if (productId) await page.request.delete(`${BASE}/api/products/${productId}`, { headers });
    if (groupId) await page.request.delete(`${BASE}/api/addon-groups/${groupId}`, { headers });
  }
});
