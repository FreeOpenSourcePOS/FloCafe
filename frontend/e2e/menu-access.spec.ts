import { test, expect, type APIRequestContext, type Page } from '@playwright/test';
import { E2E_BASE_URL as BASE, E2E_SERVER_APP_BASE_URL } from './helpers/urls';
import { E2E_PASSWORD, getE2eToken, loginWithPassword } from './helpers/test-auth';

const run = Date.now().toString(36).toUpperCase();
const DRINKS = `Drinks ${run}`;
const FOOD = `Food ${run}`;
const LAGER = `Lager ${run}`;
const BURGER = `Burger ${run}`;
const PIN = '4826';
const names = { bartender: `Bartender ${run}`, waiter: `Waiter ${run}` };
const ids: Record<string, string> = {};
const categories: string[] = [];
const products: string[] = [];
let tableId = '';

const headers = () => ({
  Authorization: `Bearer ${getE2eToken('e2e-owner', 'owner@flo.local', 'owner')}`,
});

async function create(request: APIRequestContext, path: string, data: object) {
  const response = await request.post(`${BASE}/api${path}`, { headers: headers(), data });
  expect(response.ok(), await response.text()).toBeTruthy();
  return response.json();
}

test.beforeAll(async ({ request }) => {
  const drinks = (await create(request, '/categories', { name: DRINKS })).category.id;
  const beer = (await create(request, '/categories', { name: `Beer ${run}`, parent_id: drinks }))
    .category.id;
  const food = (await create(request, '/categories', { name: FOOD })).category.id;
  categories.push(beer, drinks, food);
  for (const [name, category_id, barcode] of [
    [LAGER, beer, `77${Date.now()}`],
    [BURGER, food, `88${Date.now()}`],
  ]) {
    const { product } = await create(request, '/products', {
      name,
      category_id,
      price: 10,
      barcode,
    });
    products.push(product.id);
  }
  for (const [key, role] of [
    ['bartender', 'cashier'],
    ['waiter', 'server'],
  ] as const) {
    const { staff } = await create(request, '/staff', {
      name: names[key],
      email: `${key}-${run.toLowerCase()}@flo.local`,
      password: E2E_PASSWORD,
      role,
      pin: PIN,
    });
    ids[key] = staff.id;
  }
});

test.afterAll(async ({ request }) => {
  if (tableId) await request.delete(`${BASE}/api/tables/${tableId}`, { headers: headers() });
  for (const id of Object.values(ids)) {
    await request.post(`${BASE}/api/staff/${id}/deactivate`, { headers: headers() });
  }
  for (const id of products) {
    await request.delete(`${BASE}/api/products/${id}`, { headers: headers() });
  }
  for (const id of categories) {
    await request.delete(`${BASE}/api/categories/${id}`, { headers: headers() });
  }
});

async function pinSignIn(page: Page, id: string) {
  await page.getByTestId(`pin-user-tile-${id}`).click();
  for (const digit of PIN) await page.getByTestId(`pin-pad-digit-${digit}`).click();
  await page.getByTestId('pin-login-submit').click();
}

test('an owner limits a staff member, and the POS menu follows the signed-in person', async ({
  page,
}) => {
  test.setTimeout(90_000);
  await loginWithPassword(page, 'owner@flo.local', E2E_PASSWORD);
  await page.goto(`${BASE}/staff`);
  const card = page.getByRole('region', { name: 'Allowed menu categories' });
  await card.getByLabel('Role or staff member').selectOption(`user:${ids.bartender}`);
  await expect(card.getByLabel('Use the role setting')).toBeChecked();
  await card.getByLabel('Selected categories only').check();
  await expect(card.getByRole('button', { name: 'Save' })).toBeDisabled();
  await card.getByRole('button', { name: 'Select all' }).click();
  await expect(card.getByLabel(FOOD)).toBeChecked();
  await card.getByRole('button', { name: 'Clear' }).click();
  await card.getByLabel(DRINKS).check();
  await expect(card.getByLabel(`Beer ${run}`)).toBeChecked();
  await expect(card.getByLabel(`Beer ${run}`)).toBeDisabled();
  // Saving another account reloads the staff list; the edit in progress stays.
  await page
    .getByRole('paragraph')
    .filter({ hasText: names.waiter })
    .locator('xpath=ancestor::div[.//button][1]')
    .getByRole('button', { name: 'Edit', exact: true })
    .click();
  const reloaded = page.waitForResponse((r) => r.url().endsWith('/authorization/menu-access'));
  await page.getByRole('dialog').locator('button[type="submit"]').click();
  await (await reloaded).finished();
  await expect(page.getByRole('dialog')).toBeHidden();
  await expect(card.getByLabel(DRINKS)).toBeChecked();
  await card.screenshot({ path: test.info().outputPath('card.png') });
  await card.getByRole('button', { name: 'Save' }).click();
  await expect(card.getByRole('button', { name: 'Save' })).toBeEnabled();

  await page.reload();
  await card.getByLabel('Role or staff member').selectOption(`user:${ids.bartender}`);
  await expect(card.getByLabel(DRINKS)).toBeChecked();
  await expect(card.getByLabel(FOOD)).not.toBeChecked();

  // The owner sees everything and leaves food in the cart.
  await page.goto(`${BASE}/pos`);
  const grid = page.getByTestId('pos-product-grid');
  await grid.getByPlaceholder(/Search/).fill(run);
  await expect(grid.getByTestId('pos-product-card')).toHaveCount(2);
  await grid.getByTestId('pos-product-card').filter({ hasText: BURGER }).click();
  await expect(page.getByTestId('cart-item')).toHaveCount(1);

  // Switching to the bartender reloads the menu without food.
  await page.getByTestId('pos-lock-button').click();
  await page.waitForURL('**/auth/login**');
  await pinSignIn(page, ids.bartender);
  await page.waitForURL('**/pos/**');
  await expect(grid.getByText(DRINKS, { exact: true }).first()).toBeVisible();
  await expect(grid.getByText(FOOD, { exact: true })).toHaveCount(0);
  await grid.getByPlaceholder(/Search/).fill(run);
  await expect(grid.getByTestId('pos-product-card')).toHaveCount(1);
  await expect(grid.getByTestId('pos-product-card')).toContainText(LAGER);
  await page.screenshot({ path: test.info().outputPath('bartender.png') });

  // Food left in the cart by someone else is refused by the server.
  const refused = page.waitForResponse(
    (response) =>
      response.request().method() === 'POST' && new URL(response.url()).pathname === '/api/orders',
  );
  await page.getByRole('button', { name: 'Place Order' }).first().click();
  await expect(page.getByRole('button', { name: 'Confirm Payment · ฿10.00' })).toBeVisible();
  await page.getByRole('button', { name: 'Cash', exact: true }).click();
  await page.getByRole('button', { name: /^Confirm Payment/ }).click();
  expect((await refused).status()).toBe(403);
  await expect(page.getByText(/is not in the menu categories you can sell/).first()).toBeVisible();
});

test('the Server App shows a limited waiter only their categories', async ({ page }) => {
  const all = await (
    await page.request.get(`${BASE}/api/authorization/menu-access`, { headers: headers() })
  ).json();
  const setting = all.users.find((user: { user_id: string }) => user.user_id === ids.waiter);
  const saved = await page.request.put(
    `${BASE}/api/authorization/menu-access/users/${ids.waiter}`,
    {
      headers: headers(),
      data: { revision: setting.revision, mode: 'selected', category_ids: [categories[2]] },
    },
  );
  expect(saved.ok()).toBeTruthy();

  const tableName = `Limits ${run}`;
  const { table } = await create(page.request, '/tables', { number: tableName, capacity: 2 });
  tableId = table.id;

  const token = getE2eToken(ids.waiter, `waiter-${run.toLowerCase()}@flo.local`, 'server');
  await page.goto(`${E2E_SERVER_APP_BASE_URL}/server-standalone`);
  await page.evaluate((value) => localStorage.setItem('flocafe:server-app-token', value), token);
  const loaded = page.waitForResponse((response) => response.url().includes('/api/products?'));
  await page.reload();
  const body = await (await loaded).json();
  expect(body.products.map((product: { name: string }) => product.name)).toEqual([BURGER]);
  await page.getByRole('button', { name: new RegExp(tableName) }).click();
  const grid = page.getByTestId('pos-product-grid');
  await expect(grid.getByText(BURGER).first()).toBeVisible();
  await expect(grid.getByText(LAGER)).toHaveCount(0);
});
