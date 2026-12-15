import { expect, test } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { E2E_PASSWORD, getE2eToken } from './helpers/test-auth';
import { E2E_BASE_URL } from './helpers/urls';

test('reviews and imports items with a new category from one CSV', async ({ page, request }) => {
  const suffix = randomUUID().slice(0, 8);
  const source = `Pizza ${suffix}`;
  const category = `Pizzas ${suffix}`;
  const firstItem = `Margherita ${suffix}`;
  const secondItem = `Pepperoni ${suffix}`;

  const menuFile = {
    name: 'menu.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from(
      [
        'name,category,price',
        `${firstItem},${source},10`,
        `${secondItem},${source.toUpperCase()},11`,
      ].join('\n'),
    ),
  };

  try {
    await page.goto('/auth/login');
    await page.getByLabel('Email').fill('owner@flo.local');
    await page.getByLabel('Password').fill(E2E_PASSWORD);
    await page.getByRole('button', { name: 'Sign In' }).click();
    await page.waitForURL(/\/(pos|orders)/);
    await page.goto('/products');
    await page.getByRole('button', { name: 'CSV', exact: true }).click();

    const dialog = page.getByRole('dialog', { name: 'Import menu' });
    await dialog.getByLabel('Click to choose a CSV file').setInputFiles(menuFile);
    await dialog.getByRole('button', { name: 'Review import' }).click();
    await expect(dialog.getByRole('status')).toContainText('New categories: 1');
    await expect(dialog.getByRole('group', { name: `${source} · Items: 2` })).toBeVisible();
    await expect(page.getByRole('row', { name: new RegExp(firstItem) })).toHaveCount(0);

    await dialog.getByRole('button', { name: 'Edit', exact: true }).click();
    await dialog.getByRole('textbox', { name: 'Name', exact: true }).fill(category);
    await dialog.getByRole('button', { name: 'Update review' }).click();
    await expect(dialog.getByRole('status')).toContainText(category);

    await dialog.getByRole('button', { name: 'Confirm import' }).click();
    await expect(dialog.getByText('Import complete')).toBeVisible();
    await dialog.getByRole('button', { name: 'Close' }).click();
    await expect(page.getByRole('row', { name: new RegExp(firstItem) })).toContainText(category);
    await expect(page.getByRole('row', { name: new RegExp(secondItem) })).toContainText(category);

    // Importing the same file again explains why there is nothing to confirm.
    await page.getByRole('button', { name: 'CSV', exact: true }).click();
    await dialog.getByLabel('Click to choose a CSV file').setInputFiles({
      ...menuFile,
      buffer: Buffer.from(
        ['name,category,price', `${firstItem},${category},10`, `${secondItem},${category},11`].join(
          '\n',
        ),
      ),
    });
    await dialog.getByRole('button', { name: 'Review import' }).click();
    await expect(dialog.getByText('Nothing new to import')).toBeVisible();
    await dialog
      .getByText('Duplicates of an item on your menu or earlier in the file, skipped: 2')
      .click();
    await expect(dialog.getByText(`2. ${firstItem}`)).toBeVisible();
    await expect(dialog.getByText(`3. ${secondItem}`)).toBeVisible();
    await expect(dialog.getByRole('button', { name: 'Confirm import' })).toBeDisabled();
  } finally {
    const headers = { Authorization: `Bearer ${getE2eToken()}` };
    const response = await request.get(`${E2E_BASE_URL}/api/categories`, { headers });
    expect(response.status()).toBe(200);
    const { categories } = (await response.json()) as {
      categories: Array<{ id: string; name: string }>;
    };
    for (const fixture of categories.filter(({ name }) => name === category || name === source)) {
      const removed = await request.delete(
        `${E2E_BASE_URL}/api/categories/${fixture.id}?action=delete_all`,
        { headers },
      );
      expect(removed.status(), 'the imported category and its test items are removed').toBe(200);
    }
  }
});

test('checks a menu CSV before upload and blocks files the importer rejects', async ({ page }) => {
  await page.goto('/auth/login');
  await page.getByLabel('Email').fill('owner@flo.local');
  await page.getByLabel('Password').fill(E2E_PASSWORD);
  await page.getByRole('button', { name: 'Sign In' }).click();
  await page.waitForURL(/\/(pos|orders)/);
  await page.goto('/products');
  await page.getByRole('button', { name: 'CSV', exact: true }).click();

  const dialog = page.getByRole('dialog', { name: 'Import menu' });
  const picker = dialog.locator('input[type=file]');
  const importButton = dialog.getByRole('button', { name: /^(Review import|Confirm import)$/ });

  await picker.setInputFiles({
    name: 'no-price.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from('name,category\nTea,Drinks\n'),
  });
  await expect(dialog.getByRole('alert')).toContainText('The required column “price” is missing.');
  await expect(importButton).toBeDisabled();

  await picker.setInputFiles({
    name: 'bad-row.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from('name,price\nTea,10\nCoffee,abc\n'),
  });
  await expect(dialog.getByRole('alert')).toContainText('Row 3: “abc” in “price” is not a number.');
  await expect(importButton, 'a bad row only warns; the other rows can still import').toBeEnabled();

  await picker.setInputFiles({
    name: 'good.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from('name,price\nTea,10\n'),
  });
  await expect(dialog.getByText('No problems found. The file is ready to import.')).toBeVisible();
});
