import { test, expect } from '@playwright/test';
import { captureEvidenceScreenshot, getEvidenceDir } from './helpers/evidence';
import { E2E_BASE_URL as BASE } from './helpers/urls';
import { getE2eToken } from './helpers/test-auth';

test('moves part of a line to an empty table, then a line to an occupied one', async ({
  page,
  request,
}) => {
  test.setTimeout(60_000);
  const headers = {
    Authorization: `Bearer ${getE2eToken('e2e-manager', 'manager@flo.local', 'manager')}`,
  };
  const runId = Date.now();
  const names = [`I1_${runId}`, `I2_${runId}`];
  const tables: string[] = [];
  const orders = new Set<number>();
  const openItems = async (tableId: string) => {
    const { tables: all } = await (
      await request.get(`${BASE}/api/tables?include_items=1`, { headers })
    ).json();
    const order = all.find((table: { id: string }) => table.id === tableId).activeOrder;
    if (order) orders.add(order.id);
    return (order?.items ?? []).map((item: { quantity: number }) => item.quantity);
  };

  try {
    for (const number of names) {
      const created = await request.post(`${BASE}/api/tables`, {
        headers,
        data: { number, capacity: 4 },
      });
      expect(created.ok()).toBeTruthy();
      tables.push((await created.json()).table.id);
    }
    const created = await request.post(`${BASE}/api/orders`, {
      headers,
      data: {
        type: 'dine_in',
        table_id: tables[0],
        items: [{ product_id: 'e2e-product', quantity: 3 }],
      },
    });
    expect(created.status()).toBe(201);

    await page.goto(`${BASE}/auth/login`);
    await page.getByLabel('Email').fill('manager@flo.local');
    await page.getByLabel('Password').fill('E2ePass123!');
    await page.getByRole('button', { name: 'Sign In' }).click();
    await page.waitForURL((url) => !url.pathname.includes('/auth/login'));
    await page.goto(`${BASE}/tables`);

    const modal = page.getByTestId('move-items-modal');
    const openFrom = async (tableId: string) => {
      await page
        .getByTestId(`table-card-${tableId}`)
        .getByRole('button', { name: 'Move Table' })
        .click();
      await page.getByRole('button', { name: 'Move items' }).click();
      await modal.getByRole('checkbox').first().check();
    };

    await openFrom(tables[0]);
    await modal.getByRole('spinbutton').fill('1');
    await modal.getByRole('button', { name: names[1] }).click();
    if (getEvidenceDir()) await captureEvidenceScreenshot(page, 'move-items.png');
    await modal.getByRole('button', { name: `Move to ${names[1]}` }).click();
    await expect(page.getByText(`Items moved from ${names[0]} to ${names[1]}`)).toBeVisible();
    await expect(modal).toBeHidden();
    expect(await openItems(tables[0])).toEqual([2]);
    expect(await openItems(tables[1])).toEqual([1]);

    // The last line joins the other order and frees its own table.
    await openFrom(tables[1]);
    await modal.getByRole('button', { name: names[0] }).click();
    await modal.getByRole('button', { name: `Move to ${names[0]}` }).click();
    await expect(page.getByText(`Items moved from ${names[1]} to ${names[0]}`)).toBeVisible();
    expect(await openItems(tables[0])).toEqual([2, 1]);
    expect(await openItems(tables[1])).toEqual([]);
  } finally {
    for (const id of orders)
      await request.post(`${BASE}/api/orders/${id}/cancel`, { headers }).catch(() => {});
    for (const id of tables)
      await request.post(`${BASE}/api/tables/${id}/deactivate`, { headers }).catch(() => {});
  }
});
