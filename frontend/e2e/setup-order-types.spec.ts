/**
 * The last setup step asks how the store serves customers and posts the answer. Setup status,
 * initialize and the language write are mocked, so the shared store is never touched.
 */
import { test, expect, type Page } from '@playwright/test';
import { captureEvidenceScreenshot } from './helpers/evidence';
import { E2E_BASE_URL as BASE } from './helpers/urls';

async function openLastStep(page: Page, language = 'en') {
  const posted: { service_model?: string; order_types?: unknown }[] = [];
  await page.addInitScript((lang) => {
    if (localStorage.getItem('pos-settings')) return;
    localStorage.setItem('pos-settings', JSON.stringify({ state: { language: lang }, version: 3 }));
    // Choices left behind by an earlier database on this computer.
    localStorage.setItem(
      'flo-order-types',
      JSON.stringify({ state: { enabled: ['online'], default: 'online' }, version: 0 }),
    );
  }, language);
  await page.route('**/api/auth/setup/status', (route) =>
    route.fulfill({ json: { needsSetup: posted.length === 0, masterPinAvailable: true } }),
  );
  await page.route('**/api/auth/setup/initialize', (route) => {
    posted.push(route.request().postDataJSON());
    return route.fulfill({ json: {} });
  });
  await page.route('**/api/settings/language', (route) => route.fulfill({ json: {} }));

  await page.goto(`${BASE}/setup`);
  const next = page.locator('[data-slot="card"] button:has(.rtl-flip)').last();
  await page.locator('.max-h-72 button').first().click();
  await next.click();
  for (const id of ['master-pin', 'master-pin-confirm', 'owner-approval-pin'])
    await page.locator(`#${id}`).fill('1234');
  await page.locator('#owner-approval-pin-confirm').fill('1234');
  await next.click();
  await page.locator('#name').fill('Owner');
  await page.locator('#email').fill('owner@example.com');
  await page.locator('#password').fill('TestPass123');
  await page.locator('#confirmPassword').fill('TestPass123');
  await page.locator('form input[type="checkbox"]').first().check();
  await page.locator('input[name="setup-analytics-level"][value="off"]').check();
  await page.locator('form button[type="submit"]').click();
  await expect(page.locator('#name')).toHaveCount(0);
  await next.click(); // starting data
  await expect(page.locator('#cloud-server-url')).toBeVisible();
  await next.click(); // cloud
  await expect(page.getByTestId('setup-order-types')).toBeVisible();

  const type = (id: string) => page.getByTestId(`setup-order-type-${id}`);
  const finish = async () => {
    await next.click();
    await expect.poll(() => posted.length).toBe(1);
    return posted[0];
  };
  return { type, finish, next };
}

const ALL = ['dine_in', 'takeaway', 'delivery', 'online', 'drive_through'];

const storedChoice = (page: Page) =>
  page.evaluate(() => JSON.parse(localStorage.getItem('flo-order-types') || '{}').state);

test('untouched answers post dine-in and takeaway, paid first', async ({ page }) => {
  const { type, finish } = await openLastStep(page);
  for (const id of ALL) {
    await expect(type(id)).toBeChecked({ checked: id === 'dine_in' || id === 'takeaway' });
  }
  await expect(page.getByTestId('setup-dine-in-pay-first')).toBeChecked();
  await expect(page.getByTestId('setup-default-order-type')).toHaveValue('dine_in');
  await expect(page.getByRole('group', { name: 'When do dine-in guests pay?' })).toBeVisible();

  // The answers survive going back.
  await type('delivery').check();
  await page.getByRole('button', { name: 'Back', exact: true }).click();
  await page.locator('[data-slot="card"] button:has(.rtl-flip)').last().click();
  await expect(type('delivery')).toBeChecked();
  await type('delivery').uncheck();

  const body = await finish();
  expect(body.service_model).toBe('qsr');
  expect(body.order_types).toEqual({ enabled: ['dine_in', 'takeaway'], default: 'dine_in' });
  // The first sign-in opens on these choices, not on the ones left behind.
  await page.waitForURL(/\/auth\/login/);
  expect(await storedChoice(page)).toEqual(body.order_types);
});

test('takeaway and drive-through only', async ({ page }) => {
  const { type, finish } = await openLastStep(page);
  await type('drive_through').check();
  await type('dine_in').uncheck();
  await expect(page.getByTestId('setup-dine-in-pay-first')).toHaveCount(0);
  await expect(page.getByTestId('setup-default-order-type')).toHaveValue('takeaway');
  await expect(page.getByTestId('setup-default-order-type').locator('option')).toHaveCount(2);

  const body = await finish();
  expect(body.service_model).toBe('qsr');
  expect(body.order_types).toEqual({
    enabled: ['takeaway', 'drive_through'],
    default: 'takeaway',
  });
});

test('dine-in only, paid after', async ({ page }) => {
  const { type, finish } = await openLastStep(page);
  await type('takeaway').uncheck();
  await expect(type('dine_in')).toBeDisabled();
  await page.getByTestId('setup-dine-in-pay-after').check();
  await expect(page.getByTestId('setup-default-order-type')).toHaveCount(0);
  await expect(page.getByText('Your other orders are paid')).toHaveCount(0);

  const body = await finish();
  expect(body.service_model).toBe('finedine');
  expect(body.order_types).toEqual({ enabled: ['dine_in'], default: 'dine_in' });
});

test('dine-in and delivery, paid after, delivery first', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  const { type, finish } = await openLastStep(page);
  await type('delivery').check();
  await type('takeaway').uncheck();
  await page.getByTestId('setup-dine-in-pay-after').check();
  await expect(page.getByText('Your other orders are paid')).toBeVisible();
  await page.getByTestId('setup-default-order-type').selectOption('delivery');
  await captureEvidenceScreenshot(page, 'setup-order-types-desktop.png', { fullPage: true });

  const body = await finish();
  expect(body.service_model).toBe('hybrid');
  expect(body.order_types).toEqual({ enabled: ['dine_in', 'delivery'], default: 'delivery' });
});

for (const language of ['en', 'fa']) {
  test(`the last step fits a phone (${language})`, async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 800 });
    const { type } = await openLastStep(page, language);
    for (const id of ALL) await type(id).check();
    await page.getByTestId('setup-dine-in-pay-after').check();
    await expect(page.locator('html')).toHaveAttribute('dir', language === 'fa' ? 'rtl' : 'ltr');
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      ),
    ).toBeLessThanOrEqual(0);
    for (const target of await page
      .getByTestId('setup-order-types')
      .locator('label:has(input)')
      .all())
      expect((await target.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    await captureEvidenceScreenshot(page, `setup-order-types-phone-${language}.png`, {
      fullPage: true,
    });
  });
}
