import { expect, test } from '@playwright/test';
import { loginWithPassword, setLanguage } from './helpers/test-auth';
import { E2E_BASE_URL } from './helpers/urls';

test('appearance applies and reloads a preset and a custom accent', async ({ page }) => {
  await loginWithPassword(page, 'owner@flo.local');
  await page.waitForURL((url) => !url.pathname.includes('/auth/login'));
  await setLanguage(page, 'en');
  await page.goto(`${E2E_BASE_URL}/settings?tab=appearance`);
  const accent = page.getByRole('group', { name: 'Accent color presets' });
  const token = () =>
    page.evaluate(() =>
      getComputedStyle(document.documentElement).getPropertyValue('--flo-accent-source').trim(),
    );

  await accent.getByRole('button', { name: 'Teal' }).click();
  await expect(accent.getByRole('button', { name: 'Teal' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await expect.poll(token).toBe('#007F77');
  await page.getByLabel('Custom color').fill('#a02762');
  await expect.poll(token).toBe('#A02762');

  await page.reload();
  await expect(page.getByLabel('Custom color')).toHaveValue('#a02762');
  await expect.poll(token).toBe('#A02762');
  await page.getByRole('button', { name: 'Reset to Blue' }).click();
  await expect(accent.getByRole('button', { name: 'Blue' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await expect.poll(token).toBe('');
});

test('staff can choose an accent from the account menu', async ({ page }) => {
  await loginWithPassword(page, 'server@flo.local');
  await page.waitForURL((url) => !url.pathname.includes('/auth/login'));
  await page.getByRole('button', { name: 'E2E server' }).click();
  await page.getByRole('menuitem', { name: 'Theme', exact: true }).click();
  const theme = page.getByRole('dialog', { name: 'Theme' });
  await theme.getByRole('button', { name: 'Forest' }).click();
  await expect(theme.getByRole('button', { name: 'Forest' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await expect
    .poll(() =>
      page.evaluate(() =>
        getComputedStyle(document.documentElement).getPropertyValue('--flo-accent-source').trim(),
      ),
    )
    .toBe('#25764A');
});
