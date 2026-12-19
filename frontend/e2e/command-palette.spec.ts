import { test, expect, request as playwrightRequest } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { E2E_PASSWORD, getE2eToken, loginWithPassword, setLanguage } from './helpers/test-auth';
import { E2E_BASE_URL as BASE } from './helpers/urls';

const EVIDENCE_DIR = process.env.E2E_EVIDENCE_DIR || '';
const ownerHeaders = {
  Authorization: `Bearer ${getE2eToken('e2e-owner', 'owner@flo.local', 'owner')}`,
};

let originalThemeMode: string | null = null;
let originalLanguage: string | null = null;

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
      const themeRes = await req.get(`${BASE}/api/settings/theme_mode`, { headers: ownerHeaders });
      expect(
        themeRes.ok(),
        `reading original theme_mode must succeed (status ${themeRes.status()})`,
      ).toBe(true);
      const themeData = await themeRes.json();
      originalThemeMode =
        typeof themeData?.setting?.value === 'string' ? themeData.setting.value : 'system';

      const businessRes = await req.get(`${BASE}/api/settings/business`, { headers: ownerHeaders });
      expect(
        businessRes.ok(),
        `reading original business settings for language must succeed (status ${businessRes.status()})`,
      ).toBe(true);
      const businessData = await businessRes.json();
      expect(
        typeof businessData?.language === 'string' && businessData.language.length > 0,
        'original tenant language must be a non-empty string',
      ).toBe(true);
      originalLanguage = businessData.language;
    } finally {
      await req.dispose();
    }
  });

  test.afterAll(async () => {
    const req = await playwrightRequest.newContext();
    const failures: string[] = [];
    try {
      if (originalThemeMode !== null) {
        try {
          const res = await req.put(`${BASE}/api/settings/theme_mode`, {
            headers: ownerHeaders,
            data: { value: originalThemeMode },
          });
          if (!res.ok()) {
            failures.push(`theme_mode restore failed (status ${res.status()})`);
          }
        } catch (err) {
          failures.push(`theme_mode restore threw: ${String(err)}`);
        }
      }

      if (originalLanguage !== null) {
        try {
          const res = await req.put(`${BASE}/api/settings/language`, {
            headers: ownerHeaders,
            data: { value: originalLanguage },
          });
          if (!res.ok()) {
            failures.push(`language restore failed (status ${res.status()})`);
          }
        } catch (err) {
          failures.push(`language restore threw: ${String(err)}`);
        }
      }
    } finally {
      await req.dispose();
    }
    if (failures.length > 0) {
      throw new Error(`Command palette E2E teardown failed: ${failures.join('; ')}`);
    }
  });

  test.beforeEach(async ({ page }) => {
    await loginWithPassword(page, 'owner@flo.local', E2E_PASSWORD);
    await setLanguage(page, 'en');
  });

  test('Cmd/Ctrl+K opens palette outside /pos, filters by chip, and deep-links + highlights Settings section', async ({
    page,
  }) => {
    // Pin light theme first for clean Light-mode verification
    const token = await page.evaluate(() => localStorage.getItem('token'));
    const themePut = await page.request.put(`${BASE}/api/settings/theme_mode`, {
      headers: { Authorization: `Bearer ${token}` },
      data: { value: 'light' },
    });
    expect(themePut.ok()).toBe(true);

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

    // Verify WAI-ARIA listbox child structure in grouped browse mode, ungrouped mode, and empty state
    const listbox = page.getByTestId('command-palette-listbox');
    await expect(input).toHaveAttribute('aria-expanded', 'true');
    const browseChildRoles = await listbox.evaluate((el) =>
      Array.from(el.children).map((child) => child.getAttribute('role')),
    );
    expect(browseChildRoles.length).toBeGreaterThan(0);
    expect(browseChildRoles.every((role) => role === 'group')).toBe(true);

    // Verify no horizontal overflow inside dialog
    const overflowLight = await dialog.evaluate((el) => el.scrollWidth > el.clientWidth + 1);
    expect(overflowLight).toBe(false);
    await saveEvidenceScreenshot(page, 'command-palette-light.png');

    // Switch to Pages chip via click and verify direct role="option" children
    await pagesChip.click();
    await expect(pagesChip).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByTestId('command-palette-item-page-orders')).toBeVisible();
    const pagesChildRoles = await listbox.evaluate((el) =>
      Array.from(el.children).map((child) => child.getAttribute('role')),
    );
    expect(pagesChildRoles.length).toBeGreaterThan(0);
    expect(pagesChildRoles.every((role) => role === 'option')).toBe(true);

    // Empty state renders outside role="listbox" with aria-expanded="false"
    await input.focus();
    await input.fill('zzzz-no-palette-match-9999');
    await expect(page.getByTestId('command-palette-empty')).toBeVisible();
    await expect(listbox).toHaveCount(0);
    await expect(input).toHaveAttribute('aria-expanded', 'false');
    await page.getByTestId('command-palette-clear').click();
    await expect(input).toHaveValue('');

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
    const printersSection = page.locator('[data-setting-section="printers-hardware"]');
    await expect(printersSection).toBeVisible();
    await expect(printersSection).toHaveAttribute('data-setting-highlighted', 'true');
    // settings/page.tsx consumes ?section=&fallback= and strips them from the URL
    await expect(page).toHaveURL(/\/settings\/?\?tab=receipts-printers$/);

    // Switching to another Settings tab does not leak section/fallback query params
    await page.locator('[data-tour="settings-tab-tax"]').click();
    await expect(page).toHaveURL(/\/settings\/?\?tab=tax$/);
    expect(new URL(page.url()).searchParams.has('section')).toBe(false);
    expect(new URL(page.url()).searchParams.has('fallback')).toBe(false);

    // Direct URL navigation / reload with ?section=&fallback= highlights target and strips params
    await page.goto(`${BASE}/settings?tab=pos&section=pos-auto-lock&fallback=pos-workflow`);
    const autoLockSection = page.locator('[data-setting-section="pos-auto-lock"]');
    await expect(autoLockSection).toBeVisible();
    await expect(autoLockSection).toHaveAttribute('data-setting-highlighted', 'true');
    await expect(page).toHaveURL(/\/settings\/?\?tab=pos$/);

    // On /settings, Ctrl+K defers to settings-search-input while Ctrl+J opens palette with J-only badge
    const settingsSearch = page.getByTestId('settings-search-input');
    await expect(settingsSearch).toBeVisible();
    await page.locator('body').click({ position: { x: 10, y: 10 } });
    await page.keyboard.press('Control+k');
    await expect(settingsSearch).toBeFocused();
    await expect(dialog).not.toBeVisible();

    await page.keyboard.press('Control+j');
    await expect(dialog).toBeVisible();
    await expect(page.getByTestId('command-palette-shortcut-badge')).toHaveText(/^(⌘J|Ctrl\+J)$/);
    await page.keyboard.press('Escape');
    await expect(dialog).not.toBeVisible();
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

    // Pressing Ctrl+K while palette is open on /pos is contained and keeps focus in palette input
    await page.keyboard.press('Control+k');
    await expect(dialog).toBeVisible();
    await expect(page.getByTestId('command-palette-input')).toBeFocused();

    // Escape closes Command Palette AND restores focus cleanly back to POS product search
    await page.keyboard.press('Escape');
    await expect(dialog).not.toBeVisible();
    await expect(posSearch).toBeFocused();
  });

  test('Dark mode toggle action, live OS scheme change, and RTL Arabic layout render cleanly', async ({
    page,
  }) => {
    const token = await page.evaluate(() => localStorage.getItem('token'));
    const themePut = await page.request.put(`${BASE}/api/settings/theme_mode`, {
      headers: { Authorization: `Bearer ${token}` },
      data: { value: 'light' },
    });
    expect(themePut.ok()).toBe(true);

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

    // Live OS color scheme change while palette is open in 'system' mode flips to opposite theme
    await page.emulateMedia({ colorScheme: 'light' });
    const systemPut = await page.request.put(`${BASE}/api/settings/theme_mode`, {
      headers: { Authorization: `Bearer ${token}` },
      data: { value: 'system' },
    });
    expect(systemPut.ok()).toBe(true);
    await page.reload();
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible({ timeout: 15_000 });
    await expect(page.locator('html')).not.toHaveClass(/\bdark\b/);

    await page.keyboard.press('Control+k');
    await expect(dialog).toBeVisible();
    await page.emulateMedia({ colorScheme: 'dark' });
    await expect(page.locator('html')).toHaveClass(/\bdark\b/);

    await input.fill('dark theme');
    await page.getByTestId('command-palette-item-action-toggle-theme').click();
    await expect(dialog).not.toBeVisible();
    await expect(page.locator('html')).not.toHaveClass(/\bdark\b/);

    // RTL Arabic + Dark mode check
    const darkRtlPut = await page.request.put(`${BASE}/api/settings/theme_mode`, {
      headers: { Authorization: `Bearer ${token}` },
      data: { value: 'dark' },
    });
    expect(darkRtlPut.ok()).toBe(true);
    await setLanguage(page, 'ar');
    await page.reload();
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible({ timeout: 15_000 });
    await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
    await expect(page.locator('html')).toHaveClass(/\bdark\b/);

    await page.keyboard.press('Control+j');
    await expect(dialog).toBeVisible();
    await expect(page.getByTestId('command-palette-chip-all')).toContainText('الكل');
    const overflowRtl = await dialog.evaluate((el) => el.scrollWidth > el.clientWidth + 1);
    expect(overflowRtl).toBe(false);
    await saveEvidenceScreenshot(page, 'command-palette-rtl-dark.png');
  });

  test('Browser Back dismisses open palette, desktop cmd-k event toggles palette, and loyalty ledger blocks shortcuts', async ({
    page,
  }) => {
    const dialog = page.getByTestId('command-palette-dialog');

    // Visit /dashboard -> /orders, open palette, then navigate Back
    await page.goto(`${BASE}/dashboard`);
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible({ timeout: 15_000 });

    await page.getByRole('link', { name: 'Orders', exact: true }).click();
    await expect(page).toHaveURL(/\/orders\/?$/);
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible({ timeout: 15_000 });

    // Focus a persistent Sidebar link before opening palette so we can verify focus behavior
    const sidebarOrdersLink = page.getByRole('link', { name: 'Orders', exact: true });
    await sidebarOrdersLink.focus();
    await expect(sidebarOrdersLink).toBeFocused();

    // Desktop Cmd/Ctrl+K accelerator bridge event opens AND toggles closed on second dispatch
    await page.evaluate(() => {
      window.dispatchEvent(new CustomEvent('flo:command-palette-cmd-k'));
    });
    await expect(dialog).toBeVisible();

    await page.evaluate(() => {
      window.dispatchEvent(new CustomEvent('flo:command-palette-cmd-k'));
    });
    await expect(dialog).not.toBeVisible();
    await expect(sidebarOrdersLink).toBeFocused();

    // Reopen from the focused Sidebar link, then navigate Back: palette closes and must NOT steal focus back
    await page.evaluate(() => {
      window.dispatchEvent(new CustomEvent('flo:command-palette-cmd-k'));
    });
    await expect(dialog).toBeVisible();

    await page.goBack();
    await expect(page).toHaveURL(/\/dashboard\/?$/);
    await expect(dialog).not.toBeVisible();
    await expect(sidebarOrdersLink).not.toBeFocused();

    // Loyalty ledger modal on /customers blocks both Ctrl+J and Ctrl+K
    await page.goto(`${BASE}/customers`);
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible({ timeout: 15_000 });

    // Ensure at least one customer exists so we can open its loyalty ledger
    const hasRow = await page
      .locator('tbody tr')
      .first()
      .isVisible()
      .catch(() => false);
    if (!hasRow) {
      const token = await page.evaluate(() => localStorage.getItem('token'));
      const createRes = await page.request.post(`${BASE}/api/customers`, {
        headers: { Authorization: `Bearer ${token}` },
        data: { name: 'E2E Palette Ledger Guest', phone: '+66812345678' },
      });
      expect(createRes.ok()).toBe(true);
      await page.reload();
      await expect(page.locator('tbody tr').first()).toBeVisible({ timeout: 15_000 });
    }

    await page
      .locator('tbody tr')
      .first()
      .getByRole('button', { name: /loyalty|ledger/i })
      .first()
      .click();
    const ledgerModal = page.getByTestId('loyalty-ledger-modal');
    await expect(ledgerModal).toBeVisible();

    await page.keyboard.press('Control+j');
    await expect(dialog).not.toBeVisible();
    await page.keyboard.press('Control+k');
    await expect(dialog).not.toBeVisible();

    await page.keyboard.press('Escape');
    await expect(ledgerModal).not.toBeVisible();
  });
});

test.describe('Global Command Palette - non-owner RBAC', () => {
  test('server role sees permitted routes and excludes admin-only pages, settings, and actions', async ({
    page,
  }) => {
    const serverToken = getE2eToken('e2e-server', 'server@flo.local', 'server');
    await page.addInitScript((token: string) => {
      window.localStorage.setItem('token', token);
    }, serverToken);

    await page.goto(`${BASE}/orders`);
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible({ timeout: 15_000 });

    await page.keyboard.press('Control+k');
    const dialog = page.getByTestId('command-palette-dialog');
    await expect(dialog).toBeVisible();

    // Permitted pages and actions for server role are shown
    await expect(page.getByTestId('command-palette-item-page-orders')).toBeVisible();
    await expect(page.getByTestId('command-palette-item-page-customers')).toBeVisible();
    await expect(page.getByTestId('command-palette-item-action-test-print')).toBeVisible();
    await expect(page.getByTestId('command-palette-item-action-lock-terminal')).toBeVisible();

    // Disallowed pages and admin/owner-only actions are hidden for server role
    await expect(page.getByTestId('command-palette-item-page-pos')).toHaveCount(0);
    await expect(page.getByTestId('command-palette-item-page-dashboard')).toHaveCount(0);
    await expect(page.getByTestId('command-palette-item-page-staff')).toHaveCount(0);
    await expect(page.getByTestId('command-palette-item-page-audit')).toHaveCount(0);
    await expect(page.getByTestId('command-palette-item-action-toggle-theme')).toHaveCount(0);
    await expect(page.getByTestId('sidebar-theme-toggle')).toHaveCount(0);
    await expect(page.getByTestId('command-palette-item-action-kick-drawer')).toHaveCount(0);
    await expect(page.getByTestId('command-palette-item-action-open-day-close')).toHaveCount(0);

    // Admin-only settings tabs (e.g. Demo mode, Appearance, Database) are hidden for server role
    await page.getByTestId('command-palette-chip-settings').click();
    await expect(page.getByTestId('command-palette-item-setting-demo-mode')).toHaveCount(0);
    await expect(page.getByTestId('command-palette-item-setting-tax-config')).toHaveCount(0);
    await expect(page.getByTestId('command-palette-item-setting-backup-data')).toHaveCount(0);
  });
});
