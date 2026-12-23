import { test, expect, type Page } from '@playwright/test';
import { E2E_BASE_URL as BASE } from './helpers/urls';
import { E2E_PASSWORD, getE2eToken, loginWithPassword } from './helpers/test-auth';

const run = Date.now().toString(36).toUpperCase();
const headers = () => ({
  Authorization: `Bearer ${getE2eToken('e2e-manager', 'manager@flo.local', 'manager')}`,
});

async function tablesOn(page: Page, floor: string) {
  const response = await page.request.get(`${BASE}/api/tables?active=all`, { headers: headers() });
  const body = await response.json();
  return (
    body.tables as { id: string; number: string; floor: string; shape: string | null }[]
  ).filter((table) => table.floor === floor);
}

test('creates three batches of tables, edits a selection and deletes one', async ({ page }) => {
  test.setTimeout(90_000);
  const floors = [`Main ${run}`, `Upstairs ${run}`, `Garden ${run}`];
  await loginWithPassword(page, 'manager@flo.local', E2E_PASSWORD);
  await page.goto(`${BASE}/tables`);
  await page.getByRole('button', { name: 'Bulk add tables' }).click();
  const dialog = page.getByRole('dialog', { name: 'Bulk add tables' });
  const preview = dialog.getByTestId('bulk-tables-preview');

  const batch = async (floor: string, prefix: string, end: number, exclude = '') => {
    await dialog.getByLabel('Floor', { exact: true }).selectOption('__new__');
    await dialog.getByLabel('Floor name').fill(floor);
    await dialog.getByLabel('Prefix (optional)').fill(prefix);
    await dialog.getByLabel('First number').fill('1');
    await dialog.getByLabel('Last number').fill(String(end));
    await dialog.getByLabel('Numbers to leave out (optional)').fill(exclude);
  };

  try {
    for (const [floor, prefix, end] of [
      [floors[0], `M${run}-`, 30],
      [floors[1], `U${run}-`, 15],
      [floors[2], `G${run}-`, 20],
    ] as const) {
      await batch(floor, prefix, end);
      await expect(preview).toContainText(`Tables to create: ${end}`);
      await dialog.getByRole('button', { name: 'Create', exact: true }).click();
      await expect(dialog.getByRole('status')).toContainText(`Tables created: ${end}`);
      expect(await tablesOn(page, floor)).toHaveLength(end);
    }

    // The preview names what it leaves out.
    await dialog.getByLabel('Last number').fill('22');
    await dialog.getByLabel('Numbers to leave out (optional)').fill('21');
    await expect(preview).toContainText('Tables to create: 1');
    await expect(preview).toContainText('Skipped, the name is already in use');
    await expect(preview).toContainText('Left out');
    await page.screenshot({ path: test.info().outputPath('preview.png') });
    await dialog.getByRole('button', { name: 'Close' }).first().click();
    await expect(dialog).toBeHidden();

    const [first, second] = [`G${run}-1`, `G${run}-2`];
    await page.getByRole('checkbox', { name: `Select ${first}`, exact: true }).check();
    await page.getByRole('checkbox', { name: `Select ${second}`, exact: true }).check();
    const bar = page.getByTestId('table-bulk-bar');
    await expect(bar).toContainText('Tables selected: 2');
    await page.screenshot({ path: test.info().outputPath('selection.png') });
    await bar.getByRole('button', { name: 'Edit selected' }).click();
    const edit = page.getByRole('dialog', { name: 'Edit selected' });
    await edit.getByLabel('Shape').selectOption('round');
    await edit.getByRole('button', { name: 'Save Changes' }).click();
    await expect(edit).toBeHidden();
    await expect
      .poll(async () => (await tablesOn(page, floors[2])).filter((t) => t.shape === 'round').length)
      .toBe(2);

    await page.getByRole('checkbox', { name: `Select ${first}`, exact: true }).check();
    await bar.getByRole('button', { name: 'Delete' }).click();
    await expect(page.getByTestId('bulk-removal-names')).toHaveText(first);
    const removal = page.getByRole('dialog');
    await expect(removal).toContainText('printed QR code will stop working');
    await page.screenshot({ path: test.info().outputPath('delete.png') });
    await removal.getByRole('textbox').first().fill('1');
    await removal.getByRole('button', { name: 'Confirm' }).click();
    await expect
      .poll(async () => (await tablesOn(page, floors[2])).some((t) => t.number === first))
      .toBe(false);

    await page.keyboard.press('Escape');
    await page
      .getByRole('button', { name: /floor plan/i })
      .first()
      .click();
    await page.getByText(floors[1], { exact: false }).first().click();
    await expect(page.getByText(`U${run}-15`).first()).toBeVisible();
    await page.screenshot({ path: test.info().outputPath('floorplan.png') });
  } finally {
    for (const floor of floors) {
      const ids = (await tablesOn(page, floor)).map((table) => table.id);
      if (ids.length === 0) continue;
      await page.request.post(`${BASE}/api/removal/table/bulk`, {
        headers: headers(),
        data: { ids, action: 'delete', confirmation: String(ids.length) },
      });
    }
  }
});
