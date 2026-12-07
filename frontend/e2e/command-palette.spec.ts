import { test, expect, request as playwrightRequest } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { E2E_PASSWORD, getE2eToken, loginWithPassword, setLanguage } from './helpers/test-auth';
import { E2E_BASE_URL as BASE } from './helpers/urls';

const EVIDENCE_DIR = process.env.E2E_EVIDENCE_DIR || '';
const ownerHeaders = {
  Authorization: `Bearer ${getE2eToken('e2e-owner', 'owner@flo.local', 'owner')}`,
};

let originalThemeMode = 'system';

async function saveEvidenceScreenshot(page: import('@playwright/test').Page, name: string) {
  if (!EVIDENCE_DIR) return;
  const dialog = page.getByTestId('command-palette-dialog');
  await expect
    .poll(async () => dialog.evaluate((el) => Number(window.getComputedStyle(el).opacity)), {
      timeout: 2_000,
    })
    .toBe(1);
  fs.mkdirSync(EVIDENCE_DIR, { recursive: true });
  await page.screenshot({ path: path.join(EVIDENCE_DIR, name) });
}

test.describe('Global Command Palette', () => {
  test.beforeAll(async () => {
    const req = await playwrightRequest.newContext();
    try {
      const res = await req.get(`${BASE}/api/settings/theme_mode`, { headers: ownerHeaders });
      if (res.ok()) {
        const data = await res.json();
        if (typeof data?.setting?.value === 'string') {
          originalThemeMode = data.setting.value;
        }
      }
    } finally {
      await req.dispose();
    }
  });

  test.afterAll(async () => {
    const req = await playwrightRequest.newContext();
    try {
      await req.put(`${BASE}/api/settings/theme_mode`, {
        headers: ownerHeaders,
        data: { value: originalThemeMode },
      });
      await req.put(`${BASE}/api/settings/language`, {
        headers: ownerHeaders,
        data: { value: 'en' },
      });
    } finally {
      await req.dispose();
    }
  });

  test.beforeEach(async ({ page }) => {
    await loginWithPassword(page, 'owner@flo.local', E2E_PASSWORD);
    await setLanguage(page, 'en');
  });

  test('Cmd/Ctrl+K opens palette outside /pos, filters by chip, and deep-links to Settings tab', async ({
    page,
  }) => {
    // Pin light theme first for clean Light-mode verification
    const token = await page.evaluate(() => localStorage.getItem('token'));
    await page.request.put(`${BASE}/api/settings/theme_mode`, {
      headers: { Authorization: `Bearer ${token}` },
      data: { value: 'light' },
    });

    await page.goto(`${BASE}/dashboard`);
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible({ timeout: 15_000 });
    await expect(page.locator('html')).not.toHaveClass(/\bdark\b/);

    // Open with Ctrl+K outside /pos
    await page.keyboard.press('Control+k');
    const dialog = page.getByTestId('command-palette-dialog');
    await expect(dialog).toBeVisible();

    const input = page.getByTestId('command-palette-input');
    await expect(input).toBeFocused();

    // Verify all 4 filter chips are present and All is pressed by default
    const allChip = page.getByTestId('command-palette-chip-all');
    const pagesChip = page.getByTestId('command-palette-chip-pages');
    const settingsChip = page.getByTestId('command-palette-chip-settings');
    const actionsChip = page.getByTestId('command-palette-chip-actions');

    await expect(allChip).toHaveAttribute('aria-pressed', 'true');
    await expect(pagesChip).toBeVisible();
    await expect(settingsChip).toBeVisible();
    await expect(actionsChip).toBeVisible();

    // Verify no horizontal overflow inside dialog
    const overflowLight = await dialog.evaluate((el) => el.scrollWidth > el.clientWidth + 1);
    expect(overflowLight).toBe(false);
    await saveEvidenceScreenshot(page, 'command-palette-light.png');

    // Switch to Pages chip via click and verify only page items render
    await pagesChip.click();
    await expect(pagesChip).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByTestId('command-palette-item-page-orders')).toBeVisible();

    // Switch to Actions chip and verify real actions render
    await actionsChip.click();
    await expect(actionsChip).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByTestId('command-palette-item-action-toggle-theme')).toBeVisible();
    await expect(page.getByTestId('command-palette-item-action-lock-terminal')).toBeVisible();

    // Switch back to All, search a settings synonym ("58mm"), and navigate via Enter
    await allChip.click();
    await input.focus();
    await input.fill('58mm');

    const printerSetting = page.getByTestId('command-palette-item-setting-printers-hardware');
    await expect(printerSetting).toBeVisible();
    await expect(printerSetting).toHaveAttribute('aria-selected', 'true');

    await input.press('Enter');
    await expect(dialog).not.toBeVisible();
    await expect(page).toHaveURL(/\/settings\/?\?tab=receipts-printers$/);
  });

  test('Cmd/Ctrl+J on /pos restores focus on Escape while /pos Cmd/Ctrl+K and / remain untouched', async ({
    page,
  }) => {
    await page.goto(`${BASE}/pos`);
    await expect(page.getByTestId('pos-product-grid')).toBeVisible();

    const posSearch = page.getByTestId('pos-product-search');
    const dialog = page.getByTestId('command-palette-dialog');

    // Non-regression: '/' on /pos focuses POS product search without opening palette
    await page.locator('body').click({ position: { x: 10, y: 10 } });
    await page.keyboard.press('/');
    await expect(posSearch).toBeFocused();
    await expect(dialog).not.toBeVisible();

    // Non-regression: Ctrl+K on /pos focuses POS product search without opening palette
    await page.locator('body').click({ position: { x: 10, y: 10 } });
    await page.keyboard.press('Control+k');
    await expect(posSearch).toBeFocused();
    await expect(dialog).not.toBeVisible();

    // Cmd/Ctrl+J opens Command Palette on /pos while posSearch is focused
    await page.keyboard.press('Control+j');
    await expect(dialog).toBeVisible();
    await expect(page.getByTestId('command-palette-input')).toBeFocused();

    // ArrowDown updates active option and aria-activedescendant
    const firstActiveId = await page
      .getByTestId('command-palette-input')
      .getAttribute('aria-activedescendant');
    await page.keyboard.press('ArrowDown');
    const secondActiveId = await page
      .getByTestId('command-palette-input')
      .getAttribute('aria-activedescendant');
    expect(firstActiveId).toBeTruthy();
    expect(secondActiveId).toBeTruthy();
    expect(secondActiveId).not.toBe(firstActiveId);

    // Escape closes Command Palette AND restores focus cleanly back to POS product search
    await page.keyboard.press('Escape');
    await expect(dialog).not.toBeVisible();
    await expect(posSearch).toBeFocused();
  });

  test('Dark mode toggle action and RTL Arabic layout render cleanly', async ({ page }) => {
    const token = await page.evaluate(() => localStorage.getItem('token'));
    await page.request.put(`${BASE}/api/settings/theme_mode`, {
      headers: { Authorization: `Bearer ${token}` },
      data: { value: 'light' },
    });

    await page.goto(`${BASE}/orders`);
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible({ timeout: 15_000 });
    await expect(page.locator('html')).not.toHaveClass(/\bdark\b/);

    // Trigger Toggle Light / Dark Theme quick action from Command Palette
    await page.keyboard.press('Control+k');
    const dialog = page.getByTestId('command-palette-dialog');
    await expect(dialog).toBeVisible();

    const input = page.getByTestId('command-palette-input');
    await input.fill('dark theme');
    const themeAction = page.getByTestId('command-palette-item-action-toggle-theme');
    await expect(themeAction).toBeVisible();
    await themeAction.click();

    await expect(dialog).not.toBeVisible();
    await expect(page.locator('html')).toHaveClass(/\bdark\b/);

    // Reopen in Dark mode and verify contrast/layout
    await page.keyboard.press('Control+k');
    await expect(dialog).toBeVisible();
    const darkPaletteStyle = await dialog.evaluate((el) => {
      const s = window.getComputedStyle(el);
      return {
        bg: s.backgroundColor,
        color: s.color,
        overflow: el.scrollWidth > el.clientWidth + 1,
      };
    });
    expect(darkPaletteStyle.overflow).toBe(false);
    expect(darkPaletteStyle.bg).not.toBe(darkPaletteStyle.color);
    await saveEvidenceScreenshot(page, 'command-palette-dark.png');

    await page.keyboard.press('Escape');
    await expect(dialog).not.toBeVisible();

    // RTL Arabic check
    await setLanguage(page, 'ar');
    await page.reload();
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible({ timeout: 15_000 });
    await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');

    await page.keyboard.press('Control+j');
    await expect(dialog).toBeVisible();
    await expect(page.getByTestId('command-palette-chip-all')).toContainText('الكل');
    const overflowRtl = await dialog.evaluate((el) => el.scrollWidth > el.clientWidth + 1);
    expect(overflowRtl).toBe(false);
    await saveEvidenceScreenshot(page, 'command-palette-rtl-dark.png');
  });
});
