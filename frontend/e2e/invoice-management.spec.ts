import { expect, test } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { getE2eToken, loginWithPassword } from './helpers/test-auth';

test('owners can archive, restore, and permanently delete an eligible invoice', async ({
  page,
}) => {
  await loginWithPassword(page, 'owner@flo.local');
  const headers = { Authorization: `Bearer ${getE2eToken()}` };
  const orderResponse = await page.request.post('/api/orders', {
    headers,
    data: { type: 'takeaway', items: [{ product_id: 'e2e-product', quantity: 1 }] },
  });
  expect(orderResponse.ok()).toBeTruthy();
  const { order } = await orderResponse.json();
  const billResponse = await page.request.post('/api/bills/generate', {
    headers,
    data: { order_id: order.id },
  });
  expect(billResponse.ok()).toBeTruthy();
  const { bill } = await billResponse.json();
  const cancelResponse = await page.request.patch(`/api/orders/${order.id}/status`, {
    headers,
    data: { status: 'cancelled', reason: 'Invoice management test' },
  });
  expect(cancelResponse.ok()).toBeTruthy();

  await page.goto('/orders');
  await page.getByRole('button', { name: 'Manage invoices' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('button', { name: new RegExp(bill.bill_number) }).click();
  await dialog.getByRole('button', { name: 'Soft delete' }).click();
  await dialog.getByRole('button', { name: 'Archived invoices' }).click();
  await dialog.getByRole('button', { name: new RegExp(bill.bill_number) }).click();
  await dialog.getByRole('button', { name: 'Restore' }).click();

  await dialog.getByRole('button', { name: 'Active', exact: true }).click();
  await dialog.getByRole('button', { name: new RegExp(bill.bill_number) }).click();
  await dialog.getByRole('radio', { name: 'Delete', exact: true }).check();
  await expect(dialog.getByRole('button', { name: 'Delete', exact: true })).toBeDisabled();
  await dialog.getByRole('textbox', { name: /Confirm/ }).fill(bill.bill_number);
  await dialog.getByRole('button', { name: 'Delete', exact: true }).click();
  await expect(dialog.getByRole('heading', { name: 'Manage invoices' })).toBeVisible();
  const deleted = await page.request.get(`/api/bills/${bill.id}`, { headers });
  expect(deleted.status()).toBe(404);
});

test('owners can preview, save, and activate a custom invoice layout', async ({ page }) => {
  await loginWithPassword(page, 'owner@flo.local');
  await page.goto('/settings?tab=receipts-printers');
  await page.getByRole('button', { name: 'Design invoice' }).click();
  const dialog = page.getByRole('dialog');
  const designName = `Invoice ${randomUUID().slice(0, 8)}`;
  await dialog.getByRole('textbox', { name: 'Name', exact: true }).fill(designName);
  await dialog.getByRole('textbox', { name: 'INVOICE', exact: true }).fill('SALES DOCUMENT');
  await expect(dialog.getByText('SALES DOCUMENT', { exact: true })).toBeVisible();
  await dialog.getByRole('button', { name: 'Customer Details ↑' }).click();
  await dialog.getByRole('checkbox', { name: 'Customer Details' }).uncheck();
  await expect(dialog.getByText('Avery Lee', { exact: true })).toHaveCount(0);
  await dialog.getByRole('button', { name: 'Save', exact: true }).click();
  await dialog.getByRole('button', { name: 'Activate layout' }).click();
  await expect(dialog.getByRole('button', { name: 'Activate layout' })).toHaveCount(0);
  await dialog.getByRole('button', { name: 'Close', exact: true }).first().click();
  await expect(page.getByRole('button', { name: new RegExp(designName) })).toBeVisible();

  const headers = { Authorization: `Bearer ${getE2eToken()}` };
  const list = await page.request.get('/api/print-templates', { headers });
  const data = await list.json();
  const design = data.templates.find((template: { name: string }) => template.name === designName);
  expect(design.status).toBe('active');
  const readBack = await page.request.get(`/api/print-templates/${design.id}/payload`, { headers });
  const { payload } = await readBack.json();
  expect(payload.blocks[1]).toMatchObject({ kind: 'customer', visible: false });
  expect(payload.blocks[2]).toMatchObject({ labels: { title: 'SALES DOCUMENT' } });
});
