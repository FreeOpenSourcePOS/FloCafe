import { expect, test } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { E2E_PASSWORD } from './helpers/test-auth';

test('imports a Google Contacts CSV from Settings Customers', async ({ page }) => {
  await page.goto('/auth/login');
  await page.getByLabel('Email').fill('manager@flo.local');
  await page.getByLabel('Password').fill(E2E_PASSWORD);
  await page.getByRole('button', { name: 'Sign In' }).click();
  await page.waitForURL('**/pos/**');
  await page.goto('/settings');
  await page.getByRole('button', { name: 'Customers', exact: true }).click();
  const email = `import-${randomUUID()}@example.com`;
  const form = page.locator('[data-setting-section="customer-csv-import"]');
  const file = {
    name: 'contacts.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from(`First Name,Last Name,Email 1 - Value\nAvery,Lee,${email}\n`),
  };
  await form.getByLabel('Click to choose a CSV file').setInputFiles(file);
  await form.getByRole('button', { name: 'Import', exact: true }).click();
  await expect(form.getByRole('status')).toContainText('Created: 1');

  await form.getByLabel('Click to choose a CSV file').setInputFiles(file);
  await form.getByRole('button', { name: 'Import', exact: true }).click();
  await expect(form.getByRole('status')).toContainText('Skipped (already exists): 1');
});
