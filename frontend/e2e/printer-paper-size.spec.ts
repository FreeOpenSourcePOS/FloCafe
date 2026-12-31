import { test, expect, type APIRequestContext, type Page } from '@playwright/test';
import { E2E_BASE_URL as BASE } from './helpers/urls';
import { E2E_PASSWORD, getE2eToken, loginWithPassword } from './helpers/test-auth';

const run = Date.now().toString(36).toUpperCase();
const headers = () => ({ Authorization: `Bearer ${getE2eToken()}` });

type Printer = {
  id: string;
  name: string;
  paper_width: string;
  configured_profile_id: string | null;
};

async function listPrinters(request: APIRequestContext): Promise<Printer[]> {
  const response = await request.get(`${BASE}/api/printers`, {
    headers: headers(),
  });
  expect(response.ok()).toBeTruthy();
  return (await response.json()).printers;
}

async function findPrinter(request: APIRequestContext, name: string) {
  return (await listPrinters(request)).find((printer) => printer.name === name);
}

async function createPrinter(request: APIRequestContext, data: object) {
  const response = await request.post(`${BASE}/api/printers`, {
    headers: headers(),
    data: { connection_type: 'usb', ...data },
  });
  expect(response.ok(), await response.text()).toBeTruthy();
}

test.afterAll(async ({ request }) => {
  for (const printer of await listPrinters(request)) {
    if (!printer.name.endsWith(run)) continue;
    // The server never deletes the last printer; the test database is thrown away.
    if ((await listPrinters(request)).length === 1) break;
    const response = await request.delete(`${BASE}/api/printers/${printer.id}`, {
      headers: headers(),
    });
    expect(response.ok(), await response.text()).toBeTruthy();
  }
});

test.beforeEach(async ({ page }) => {
  await loginWithPassword(page, 'owner@flo.local', E2E_PASSWORD);
  await page.goto(`${BASE}/settings?tab=receipts-printers`);
});

const formOf = (page: Page, title: string) =>
  page.getByRole('heading', { name: title, exact: true }).locator('..');

async function openNewPrinter(page: Page, name: string) {
  await page.getByRole('button', { name: 'Add Manually', exact: true }).click();
  const form = formOf(page, 'Add Printer');
  await form.getByPlaceholder('e.g. Kitchen Printer').fill(name);
  await form.locator('select').first().selectOption('usb');
  return form;
}

async function openSavedPrinter(page: Page, name: string) {
  await page
    .locator('div.rounded-xl')
    .filter({ has: page.getByText(name, { exact: true }) })
    .getByTitle('Edit', { exact: true })
    .click();
  return formOf(page, 'Edit Printer');
}

async function save(page: Page, button: string) {
  const request = page.waitForRequest(
    (req) => ['POST', 'PUT'].includes(req.method()) && req.url().includes('/api/printers'),
  );
  await page.getByRole('button', { name: button, exact: true }).last().click();
  const sent = await request;
  expect((await sent.response())?.ok()).toBeTruthy();
  return sent.postDataJSON() as {
    paper_width?: string;
    profile_id: string | null;
  };
}

for (const [size, width] of [
  ['58mm', 'cols-32'],
  ['80mm', 'cols-48'],
] as const) {
  test(`a new ${size} Epson printer saves ${width}`, async ({ page, request }) => {
    const name = `Epson ${size} ${run}`;
    const form = await openNewPrinter(page, name);
    const button = form.getByRole('button', { name: new RegExp(`^${size}`) });
    await button.click();
    await expect(button).toHaveAttribute('aria-pressed', 'true');
    await form.getByLabel('Printer type').selectOption('epson-tm-series');
    await expect(form.getByText(`Characters per line: ${width.slice(5)}`)).toBeVisible();
    await save(page, 'Add Printer');
    expect(await findPrinter(request, name)).toMatchObject({
      paper_width: width,
      configured_profile_id: 'epson-tm-series',
    });
  });
}

test('changing the type of a saved printer keeps its paper width', async ({ page, request }) => {
  const name = `Saved ${run}`;
  await createPrinter(request, {
    name,
    profile_id: 'generic-escpos-80',
    paper_width: 'cols-42',
  });
  await page.reload();
  const form = await openSavedPrinter(page, name);
  const type = form.getByLabel('Printer type');
  await type.selectOption('escpos-impact-76');
  await expect(form.getByRole('group', { name: 'Paper Size' })).toHaveCount(0);
  await expect(form.getByText('Characters per line: 42')).toBeVisible();
  const columns = form.getByLabel('Characters per line', { exact: true });
  await expect(columns).toBeVisible();
  await type.selectOption('epson-tm-series');
  await save(page, 'Update');
  expect(await findPrinter(request, name)).toMatchObject({
    paper_width: 'cols-42',
    configured_profile_id: 'epson-tm-series',
  });
});

test('an unedited save keeps an unusual type and width pair', async ({ page, request }) => {
  const name = `Odd pair ${run}`;
  await createPrinter(request, {
    name,
    profile_id: 'generic-escpos-58',
    paper_width: 'cols-48',
  });
  await page.reload();
  const form = await openSavedPrinter(page, name);
  await expect(form.getByLabel('Printer type')).toHaveValue('generic');
  expect(await save(page, 'Update')).toMatchObject({
    profile_id: 'generic-escpos-58',
    paper_width: 'cols-48',
  });
  expect(await findPrinter(request, name)).toMatchObject({
    paper_width: 'cols-48',
    configured_profile_id: 'generic-escpos-58',
  });
});

test('hand-picked characters per line survive a type change', async ({ page, request }) => {
  const name = `Manual ${run}`;
  const form = await openNewPrinter(page, name);
  const columns = form.getByLabel('Characters per line', { exact: true });
  await expect(columns).toBeHidden();
  await form.getByText('Advanced', { exact: true }).click();
  await columns.selectOption('cols-40');
  await form.getByLabel('Printer type').selectOption('xprinter-xp-v320m-v330m');
  await expect(columns).toHaveValue('cols-40');
  await save(page, 'Add Printer');
  expect(await findPrinter(request, name)).toMatchObject({
    paper_width: 'cols-40',
  });
});
