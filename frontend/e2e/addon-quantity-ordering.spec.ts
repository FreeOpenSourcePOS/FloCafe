import { test, expect } from '@playwright/test';
import { E2E_BASE_URL as BASE } from './helpers/urls';
import { E2E_PASSWORD, getE2eToken, setLanguage } from './helpers/test-auth';

test('a cashier raises an add-on to 3 from the modal and from the cart', async ({ page }) => {
  const headers = { Authorization: `Bearer ${getE2eToken()}` };
  const suffix = Math.random().toString(36).slice(2, 8);
  const addonName = `Extra Shot ${suffix}`;
  const productName = `Quantity Latte ${suffix}`;
  let groupId: string | undefined;
  let productId: string | undefined;

  try {
    const groupResponse = await page.request.post(`${BASE}/api/addon-groups`, {
      headers,
      data: {
        name: `Shots ${suffix}`,
        is_required: false,
        min_selection: 0,
        max_selection: 5,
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

    const increase = page.getByRole('button', { name: `Increase ${addonName} quantity` });
    await increase.click();
    await increase.click();
    await increase.click();
    await expect(
      page.locator('span[role="spinbutton"]'),
      'the modal count reads 3 after three taps',
    ).toHaveText('3');
    await page.getByRole('button', { name: /^Add to Cart/ }).click();

    const cart = page.getByTestId('cart-shell');
    await expect(cart.getByText(new RegExp(`\\+ ${addonName} ×3`))).toBeVisible();

    const decrease = cart.getByRole('button', { name: `Decrease ${addonName} quantity` });
    await decrease.click();
    await expect(cart.getByText(new RegExp(`\\+ ${addonName} ×2`))).toBeVisible();
    await cart.getByRole('button', { name: `Increase ${addonName} quantity` }).click();
    await expect(
      cart.getByText(new RegExp(`\\+ ${addonName} ×3`)),
      'the cart stepper raises the add-on back to 3 without reopening the modal',
    ).toBeVisible();
  } finally {
    if (productId) await page.request.delete(`${BASE}/api/products/${productId}`, { headers });
    if (groupId) await page.request.delete(`${BASE}/api/addon-groups/${groupId}`, { headers });
  }
});

test('holding an add-on plus repeats, and the cart keeps a required minimum', async ({ page }) => {
  const headers = { Authorization: `Bearer ${getE2eToken()}` };
  const suffix = Math.random().toString(36).slice(2, 8);
  const addonName = `Held Shot ${suffix}`;
  const productName = `Required Latte ${suffix}`;
  let groupId: string | undefined;
  let productId: string | undefined;

  try {
    const groupResponse = await page.request.post(`${BASE}/api/addon-groups`, {
      headers,
      data: {
        name: `Required Shots ${suffix}`,
        is_required: true,
        min_selection: 2,
        max_selection: 6,
        allow_multiple_quantities: true,
        addons: [
          { name: addonName, price: 10 },
          { name: `Other ${suffix}`, price: 5 },
        ],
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
    const increase = page.getByRole('button', {
      name: `Increase ${addonName} quantity`,
    });
    await increase.click();
    const count = page.locator('span[role="spinbutton"]');
    await expect(count).toHaveText('1');

    await increase.hover();
    await page.mouse.down();
    await expect(count, 'holding plus keeps stepping up to the cap').toHaveText('6', {
      timeout: 5000,
    });
    await page.mouse.up();
    await expect(count, 'releasing the hold adds no extra step').toHaveText('6');

    const decrease = page.getByRole('button', {
      name: `Decrease ${addonName} quantity`,
    });
    for (let step = 0; step < 4; step += 1) await decrease.click();
    await expect(count).toHaveText('2');
    await page.getByRole('button', { name: /^Add to Cart/ }).click();

    const cart = page.getByTestId('cart-shell');
    await expect(cart.getByText(new RegExp(`\\+ ${addonName} ×2`))).toBeVisible();
    const cartDecrease = cart.getByRole('button', {
      name: `Decrease ${addonName} quantity`,
    });
    await expect(cartDecrease, 'the required minimum disables the cart minus').toBeDisabled();
    await cart.getByRole('button', { name: `Increase ${addonName} quantity` }).click();
    await expect(cart.getByText(new RegExp(`\\+ ${addonName} ×3`))).toBeVisible();
    await expect(cartDecrease).toBeEnabled();
  } finally {
    if (productId)
      await page.request.delete(`${BASE}/api/products/${productId}`, {
        headers,
      });
    if (groupId)
      await page.request.delete(`${BASE}/api/addon-groups/${groupId}`, {
        headers,
      });
  }
});
