import { test, expect, type Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { E2E_BASE_URL as BASE } from './helpers/urls';
import { E2E_PASSWORD } from './helpers/test-auth';

/** Item sales by staff and category on the product sales page, against mocked report APIs. */
const RANGE = 'start=2026-01-01&end=2026-01-31';

const STAFF_ROWS = [
  { id: 'u-ana', name: 'Ana, "A"', total_quantity: 7, total_revenue: 700, order_count: 4 },
  { id: 'u-eq', name: '=1+1', total_quantity: 3, total_revenue: 200, order_count: 2 },
  { id: 'unassigned', name: '', total_quantity: 2, total_revenue: 150, order_count: 2 },
];

async function mockApis(page: Page, masked = false) {
  const requests: URL[] = [];
  const money = (value: number) => (masked ? null : value);
  await page.route('**/api/categories', (route) =>
    route.fulfill({ json: { categories: [{ id: 'c-burger', name: 'Burgers' }] } }),
  );
  await page.route('**/api/products', (route) =>
    route.fulfill({
      json: {
        products: [
          { id: 'p-classic', name: 'Classic Burger' },
          { id: 'p-double', name: 'Double Burger' },
          { id: 'p-cola', name: 'Cola' },
        ],
      },
    }),
  );
  await page.route('**/api/item-sales**', (route) => {
    const url = new URL(route.request().url());
    if (url.pathname.endsWith('/options')) {
      return route.fulfill({ json: { staff: [{ id: 'u-ana', name: 'Ana, "A"' }] } });
    }
    requests.push(url);
    return route.fulfill({
      json: {
        group_by: url.searchParams.get('group_by'),
        money_masked: masked,
        rows: STAFF_ROWS.map((row) => ({ ...row, total_revenue: money(row.total_revenue) })),
        totals: { total_quantity: 12, total_revenue: money(1050), order_count: 7 },
      },
    });
  });
  await page.route('**/api/reports/topProducts**', (route) => {
    const url = new URL(route.request().url());
    requests.push(url);
    return route.fulfill({
      json: {
        topProducts: [
          {
            product_id: 'p-classic',
            product_name: 'Classic Burger',
            total_quantity: 7,
            total_revenue: money(700),
            order_count: 4,
          },
        ],
        total_count: 1,
        money_masked: masked,
      },
    });
  });
  return requests;
}

async function openPage(page: Page, query: string) {
  await page.goto(`${BASE}/auth/login`);
  await page.locator('#email').fill('owner@flo.local');
  await page.locator('#password').fill(E2E_PASSWORD);
  await page.locator('button[type="submit"]').click();
  await page.waitForURL((url) => !url.pathname.startsWith('/auth/login'), { timeout: 20000 });
  await page.goto(`${BASE}/dashboard/product-sales?${query}`);
}

const lastParams = (requests: URL[], path: string) =>
  Object.fromEntries(
    requests.filter((url) => url.pathname.endsWith(path)).at(-1)?.searchParams ?? [],
  );

test('groups by staff and drills into one person from the keyboard', async ({ page }) => {
  const requests = await mockApis(page);
  await openPage(page, `group=staff&${RANGE}`);

  const rows = page.getByTestId('item-sales-row');
  await expect(rows).toHaveCount(3);
  await expect(rows.first()).toContainText('Ana, "A"');
  await expect(rows.nth(2)).toContainText('Unassigned');
  await expect(page.getByTestId('item-sales-totals')).toContainText('1,050');
  await expect(page.getByText(/credited to the person who added it/)).toBeVisible();
  expect(lastParams(requests, '/item-sales')).toEqual({
    group_by: 'staff',
    start_date: '2026-01-01',
    end_date: '2026-01-31',
  });

  await rows.first().focus();
  await page.keyboard.press('Enter');
  await expect(page.getByText('Classic Burger')).toBeVisible();
  await expect(page.getByRole('combobox', { name: 'Staff' })).toHaveValue('u-ana');
  expect(lastParams(requests, '/topProducts')).toMatchObject({
    staff_id: 'u-ana',
    start_date: '2026-01-01',
    end_date: '2026-01-31',
  });
});

test('sends several products and a minimum price, then clears them', async ({ page }) => {
  const requests = await mockApis(page);
  await openPage(page, RANGE);

  // The search box must not collapse when the filters share its row.
  const searchBox = await page.getByRole('searchbox', { name: 'Search' }).boundingBox();
  expect(searchBox?.width).toBeGreaterThan(150);
  await page.getByRole('button', { name: 'Choose products' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('searchbox').fill('burger');
  await expect(dialog.getByRole('checkbox')).toHaveCount(2);
  await dialog.getByRole('checkbox', { name: 'Classic Burger' }).check();
  await dialog.getByRole('checkbox', { name: 'Double Burger' }).check();
  await dialog.getByRole('button', { name: 'Done' }).click();
  await page.getByRole('spinbutton', { name: /Minimum price/ }).fill('50');

  await expect
    .poll(() => lastParams(requests, '/topProducts'))
    .toMatchObject({ product_ids: 'p-classic,p-double', min_price: '50' });

  await page.getByRole('button', { name: 'Clear filters' }).click();
  await expect.poll(() => lastParams(requests, '/topProducts').product_ids).toBeUndefined();
  await expect.poll(() => lastParams(requests, '/topProducts').min_price).toBeUndefined();
});

test('shows a dash and no sales sort when money is hidden', async ({ page }) => {
  await mockApis(page, true);
  await openPage(page, `group=staff&${RANGE}`);

  await expect(page.getByTestId('item-sales-masked')).toBeVisible();
  await expect(page.getByTestId('item-sales-row').first()).toContainText('—');
  await expect(page.getByTestId('item-sales-totals')).toContainText('—');
  await expect(page.getByRole('button', { name: 'Sales', exact: true })).toHaveCount(0);
});

test('exports the current staff view as CSV', async ({ page }) => {
  await mockApis(page);
  await openPage(page, `group=staff&${RANGE}`);
  await expect(page.getByTestId('item-sales-row')).toHaveCount(3);

  const downloading = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Export CSV' }).click();
  const download = await downloading;

  expect(download.suggestedFilename()).toBe('item-sales-staff-2026-01-01_2026-01-31.csv');
  expect(await readFile(await download.path(), 'utf8')).toBe(
    [
      '"Staff","Quantity","Sales","Orders"',
      '"Ana, ""A""","7","700","4"',
      `"'=1+1","3","200","2"`,
      '"Unassigned","2","150","2"',
      '"Total","12","1050","7"',
    ].join('\r\n'),
  );
});
