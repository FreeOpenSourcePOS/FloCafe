import { expect, test, type Page } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { E2E_PASSWORD, getE2eToken } from './helpers/test-auth';
import { E2E_BASE_URL } from './helpers/urls';

async function openInventory(page: Page) {
  await page.goto('/auth/login');
  await page.getByLabel('Email').fill('owner@flo.local');
  await page.getByLabel('Password').fill(E2E_PASSWORD);
  await page.getByRole('button', { name: 'Sign In' }).click();
  await page.waitForURL(/\/(pos|orders)/);
  await page.goto('/inventory');
}

const csvFile = (name: string, lines: string[]) => ({
  name,
  mimeType: 'text/csv',
  buffer: Buffer.from(lines.join('\n')),
});

test('reviews, imports and undoes a supplies CSV', async ({ page }) => {
  const suffix = randomUUID().slice(0, 8);
  const beans = `Beans ${suffix}`;
  await openInventory(page);
  await page.getByRole('button', { name: 'CSV', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Import supplies' });

  const downloadText = async (button: string) => {
    const [download] = await Promise.all([
      page.waitForEvent('download'),
      dialog.getByRole('button', { name: button }).click(),
    ]);
    return {
      name: download.suggestedFilename(),
      text: await readFile(await download.path(), 'utf8'),
    };
  };
  const header = 'name,base_unit,opening_stock,low_stock_threshold,is_active';
  expect(await downloadText('Blank template')).toEqual({
    name: 'supplies-template.csv',
    text: `${header}\n`,
  });
  const sample = await downloadText('Sample file');
  expect(sample.name).toBe('supplies-sample.csv');
  expect(sample.text).toContain('Espresso Beans,kg,5,1,yes');
  expect((await downloadText('Current data')).text).toContain(header);

  await dialog
    .locator('input[type=file]')
    .setInputFiles(
      csvFile('supplies.csv', ['name,base_unit,opening_stock', `${beans},kg,5`, 'Bad,cup,1']),
    );
  await dialog.getByRole('button', { name: 'Review import' }).click();
  await expect(dialog.getByRole('status')).toContainText('Supplies to add: 1');
  await expect(dialog.getByRole('alert')).toContainText('Row 3: base_unit must be one of');
  await expect(page.getByRole('cell', { name: beans })).toHaveCount(0);

  await dialog.getByRole('button', { name: 'Confirm import' }).click();
  await expect(dialog.getByText('Supplies added: 1')).toBeVisible();

  const history = dialog.getByRole('region', { name: 'CSV imports' });
  await history.getByRole('button', { name: 'Undo', exact: true }).first().click();
  await history.getByRole('button', { name: 'Undo import' }).click();
  await expect(history.getByRole('listitem').first()).toContainText('Undone');
  await dialog.getByRole('button', { name: 'Close' }).click();
  await expect(page.getByRole('cell', { name: beans })).toHaveCount(0);
});

test('reviews a recipes CSV with its options and imports it', async ({ page, request }) => {
  const suffix = randomUUID().slice(0, 8);
  const product = `Flat White ${suffix}`;
  const supply = `Milk ${suffix}`;
  const headers = { Authorization: `Bearer ${getE2eToken()}` };
  const created = await request.post(`${E2E_BASE_URL}/api/products`, {
    headers,
    data: { name: product, price: 5 },
  });
  expect(created.status()).toBe(201);
  const productId = (await created.json()).product.id as string;

  try {
    await openInventory(page);
    await page.getByRole('tab', { name: 'Recipes' }).click();
    await page.getByRole('button', { name: 'CSV', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Import recipes' });
    await dialog
      .locator('input[type=file]')
      .setInputFiles(
        csvFile('recipes.csv', ['product,supply,quantity,unit', `${product},${supply},150,ml`]),
      );

    await dialog.getByRole('button', { name: 'Review import' }).click();
    await expect(dialog.getByRole('alert')).toContainText(`supply "${supply}" was not found`);
    await expect(dialog.getByRole('button', { name: 'Confirm import' })).toBeDisabled();

    // Changing an option drops the old review, so the file is reviewed again.
    await dialog.getByLabel('Create supplies that do not exist yet, with no stock').check();
    await dialog.getByRole('button', { name: 'Review import' }).click();
    await expect(dialog.getByRole('status')).toContainText('Recipes to save: 1');
    await dialog.getByRole('button', { name: 'Confirm import' }).click();
    await expect(dialog.getByText('Recipes added: 1')).toBeVisible();
    await dialog.getByRole('button', { name: 'Close' }).click();
    await expect(page.getByRole('row', { name: new RegExp(product) })).toContainText(supply);

    await page.getByRole('button', { name: 'CSV', exact: true }).click();
    const history = dialog.getByRole('region', { name: 'CSV imports' });
    await history.getByRole('button', { name: 'Undo', exact: true }).first().click();
    await history.getByRole('button', { name: 'Undo import' }).click();
    await expect(history.getByRole('listitem').first()).toContainText('Undone');
    await dialog.getByRole('button', { name: 'Close' }).click();
    await expect(page.getByRole('row', { name: new RegExp(product) })).toHaveCount(0);
  } finally {
    await request.delete(`${E2E_BASE_URL}/api/products/${productId}`, { headers });
  }
});
