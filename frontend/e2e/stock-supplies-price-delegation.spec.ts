import { test, expect, type APIRequestContext } from '@playwright/test';
import { E2E_BASE_URL as BASE } from './helpers/urls';
import { E2E_PASSWORD, getE2eToken, loginWithPassword } from './helpers/test-auth';

const run = Date.now().toString(36).toUpperCase();
const PRODUCT = `Cola ${run}`;
const SUPPLY = `Oil ${run}`;
const PRICE_OVERRIDE = 'orders.item.price_override';
let categoryId = '';
let productId = '';
let supplyId = '';
let linkedId = '';

const as = (id: string, email: string, role: string) => ({
  Authorization: `Bearer ${getE2eToken(id, email, role)}`,
});
const manager = () => as('e2e-manager', 'manager@flo.local', 'manager');
const owner = () => as('e2e-owner', 'owner@flo.local', 'owner');

async function create(request: APIRequestContext, path: string, data: object) {
  const response = await request.post(`${BASE}/api${path}`, {
    headers: manager(),
    data,
  });
  expect(response.ok(), await response.text()).toBeTruthy();
  return response.json();
}

/** Grants or takes back price overrides for managers, keeping the role's other settings. */
async function setManagerPriceOverride(request: APIRequestContext, allowed: boolean) {
  const { roles } = await (
    await request.get(`${BASE}/api/authorization/roles`, { headers: owner() })
  ).json();
  const role = roles.find((entry: { role: string }) => entry.role === 'manager');
  const overrides = role.overrides.filter(
    (entry: { permission_id: string }) => entry.permission_id !== PRICE_OVERRIDE,
  );
  if (allowed) overrides.push({ permission_id: PRICE_OVERRIDE, effect: 'allow' });
  const response = await request.put(`${BASE}/api/authorization/roles/manager`, {
    headers: owner(),
    data: { revision: role.revision, overrides },
  });
  expect(response.ok(), await response.text()).toBeTruthy();
}

test.beforeAll(async ({ request }) => {
  categoryId = (await create(request, '/categories', { name: `Stock ${run}` })).category.id;
  productId = (
    await create(request, '/products', {
      name: PRODUCT,
      category_id: categoryId,
      price: 200,
      track_inventory: true,
      stock_quantity: 10,
    })
  ).product.id;
  const supply = {
    name: SUPPLY,
    base_unit: 'l',
    stock_quantity: 5,
    unit_cost: 100,
  };
  supplyId = (await create(request, '/supplies', supply)).supply.id;
  const recipe = await request.put(`${BASE}/api/recipes/product/${productId}`, {
    headers: manager(),
    data: {
      yield_quantity: 1,
      items: [{ supply_id: supplyId, quantity: 100, unit: 'ml' }],
    },
  });
  expect(recipe.ok(), await recipe.text()).toBeTruthy();
});

test.afterAll(async ({ request }) => {
  await setManagerPriceOverride(request, false);
  await request.delete(`${BASE}/api/recipes/product/${productId}`, {
    headers: manager(),
  });
  await request.delete(`${BASE}/api/supplies/${supplyId}`, {
    headers: manager(),
  });
  if (linkedId) {
    await request.delete(`${BASE}/api/products/${linkedId}`, { headers: manager() });
  }
  await request.delete(`${BASE}/api/products/${productId}`, {
    headers: manager(),
  });
  await request.delete(`${BASE}/api/categories/${categoryId}`, {
    headers: manager(),
  });
});

test('stock can be changed from the Products list', async ({ page, request }) => {
  // Sales of a linked product use the other product's stock, so its own count is not editable.
  const linked = { name: `Linked ${run}`, category_id: categoryId, price: 50 };
  linkedId = (
    await create(request, '/products', {
      ...linked,
      track_inventory: true,
      stock_quantity: 7,
      inventory_product_id: productId,
      inventory_deduction_quantity: 1,
    })
  ).product.id;
  await loginWithPassword(page, 'manager@flo.local', E2E_PASSWORD);
  await page.goto(`${BASE}/products`);
  const stock = page.getByRole('button', { name: `Change stock: ${PRODUCT}` });
  const dialog = page.getByRole('dialog', { name: 'Change stock' });
  await expect(stock).toHaveText('10');
  await expect(page.getByRole('row').filter({ hasText: linked.name })).toBeVisible();
  await expect(page.getByRole('button', { name: `Change stock: ${linked.name}` })).toHaveCount(0);

  await stock.click();
  await dialog.getByLabel('Quantity').fill('5');
  await expect(dialog.getByRole('status')).toContainText('Stock after: 15');
  await page.keyboard.press('Enter');
  await expect(dialog).toHaveCount(0);
  await expect(stock).toHaveText('15');

  await stock.click();
  await dialog.getByRole('button', { name: 'Remove' }).click();
  await dialog.getByLabel('Quantity').fill('16');
  await expect(dialog.getByRole('status')).toHaveText('Only 15 in stock');
  await expect(dialog.getByRole('button', { name: 'Save' })).toBeDisabled();
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(stock).toHaveText('15');
});

test('daily use lowers a supply and shows in its history', async ({ page }) => {
  await loginWithPassword(page, 'manager@flo.local', E2E_PASSWORD);
  await page.goto(`${BASE}/inventory`);
  const row = page.getByRole('row').filter({ hasText: SUPPLY });
  await row.getByTitle('Record movement').click();
  const form = page.locator('form').filter({ has: page.getByPlaceholder('Quantity') });
  await form.getByRole('combobox').first().selectOption('consumption');
  await form.getByPlaceholder('Quantity').fill('2');
  await form.getByRole('button', { name: 'Save' }).click();
  await expect(form).toHaveCount(0);

  await row.getByRole('button', { name: SUPPLY }).click();
  const details = page.getByRole('dialog', { name: SUPPLY });
  await expect(details.getByText('3 l', { exact: true })).toBeVisible();
  await expect(details.getByText(PRODUCT)).toBeVisible();
  await expect(details.getByRole('listitem').filter({ hasText: 'Daily use' })).toContainText(
    '-2 l',
  );
});

test('a manager sees the price control only after an owner grants it', async ({
  page,
  request,
}) => {
  const openCart = async () => {
    await page.goto(`${BASE}/pos`);
    const grid = page.getByTestId('pos-product-grid');
    await grid.getByPlaceholder(/Search/).fill(run);
    await grid.getByTestId('pos-product-card').filter({ hasText: PRODUCT }).click();
    await expect(page.getByRole('button', { name: 'Place Order' }).first()).toBeEnabled();
  };
  const control = page.getByRole('button', { name: 'Override price' });
  await loginWithPassword(page, 'manager@flo.local', E2E_PASSWORD);
  await openCart();
  await expect(control).toHaveCount(0);

  await setManagerPriceOverride(request, true);
  await openCart();
  await control.first().click();
  const dialog = page.getByRole('dialog', { name: 'Override item price' });
  await dialog.getByLabel('New unit price').fill('150');
  await dialog.getByLabel('Reason').fill('Regular guest');
  await dialog.getByRole('button', { name: 'Apply price' }).click();
  const placed = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === '/api/orders' && response.request().method() === 'POST',
  );
  await page.getByRole('button', { name: 'Place Order' }).first().click();
  await expect(page.getByRole('button', { name: 'Confirm Payment · ฿150.00' })).toBeVisible();
  await page.getByRole('button', { name: 'Cash', exact: true }).click();
  await page.getByRole('button', { name: /^Confirm Payment/ }).click();
  const response = await placed;
  expect(response.status(), await response.text()).toBe(201);
  expect((await response.json()).order.items[0].unit_price).toBe(150);
});
