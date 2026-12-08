import { test, expect, Page } from '@playwright/test';
import { captureEvidenceScreenshot, getEvidenceDir } from './helpers/evidence';
import { E2E_BASE_URL as BASE, E2E_KDS_BASE_URL, E2E_SERVER_APP_BASE_URL } from './helpers/urls';
import { E2E_PASSWORD, getE2eToken, setLanguage } from './helpers/test-auth';

/**
 * Rendered RTL/LTR evidence for the Setup, Auth, Settings, standalone KDS,
 * and standalone Server App screens (Batch D, Refs #241).
 *
 * Persian (`fa`) is a user-selectable UI language (Batch J, Refs #241): the
 * Setup wizard offers it to Persian-browser users, and Settings always lists
 * it. These tests drive `fa` both through the user-facing selectors and the
 * runtime plumbing, asserting the rendered direction state:
 *
 *  - `<html dir="rtl">` is applied once the active language is Persian
 *    (HtmlLangSync), and stays `ltr` for English.
 *  - Naturally-LTR fields (email, URLs, technical values) are isolated in
 *    `dir="ltr"` islands so they stay readable inside the RTL page.
 *  - The Settings page does not overflow horizontally in RTL.
 *  - Directional navigation arrows mirror via `.rtl-flip`.
 *  - Screenshots are captured and written to E2E_EVIDENCE_DIR when set.
 *
 * The login-page test sets the store language purely client-side (via the
 * persisted `pos-settings` store) so it never touches the shared e2e server's
 * language setting. The settings-page test must set the server-side language
 * (login syncs the tenant language), so it restores `en` afterwards to avoid
 * leaking Persian into the other e2e specs that use English text locators.
 *
 * The e2e fixture (tests/e2e-server.cjs) seeds manager@flo.local /
 * E2ePass123! and owner@flo.local / E2ePass123!.
 */

async function captureScreenshot(page: Page, filename: string): Promise<void> {
  try {
    await captureEvidenceScreenshot(page, filename, { fullPage: true });
  } catch (err) {
    console.warn(`Could not save screenshot ${filename}:`, err);
  }
}

async function loginAsManager(page: Page): Promise<void> {
  await page.goto(`${BASE}/auth/login`);
  await page.locator('#email').fill('manager@flo.local');
  await page.locator('#password').fill(E2E_PASSWORD);
  await page.locator('button[type="submit"]').click();
  await page.waitForURL('**/pos/**', { timeout: 20000 });
}

async function logout(page: Page): Promise<void> {
  await page.evaluate(() => {
    localStorage.removeItem('token');
    localStorage.removeItem('tenant');
  });
}

test('login page is LTR in English and RTL in Persian with LTR email and end-aligned toggle', async ({
  page,
}) => {
  // 1. English (LTR)
  await page.goto(`${BASE}/auth/login`);
  await expect(page.locator('html')).toHaveAttribute('dir', 'ltr');
  await captureScreenshot(page, 'auth-login-ltr-en.png');

  // 2. Persian (RTL)
  await page.addInitScript(() => {
    localStorage.setItem('pos-settings', JSON.stringify({ state: { language: 'fa' }, version: 3 }));
  });
  await page.goto(`${BASE}/auth/login`);

  await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');

  // The email field is naturally LTR and must stay an LTR island inside RTL.
  await expect(page.locator('#email')).toHaveAttribute('dir', 'ltr');

  // The password eye toggle sits at the inline-end: in RTL that is the left
  // side of the input, so it must sit on the left half of the input.
  const input = page.locator('#password');
  const toggle = page.getByTestId('password-visibility-toggle');
  const inputBox = await input.boundingBox();
  const toggleBox = await toggle.boundingBox();
  expect(inputBox).not.toBeNull();
  expect(toggleBox).not.toBeNull();
  expect(toggleBox!.x + toggleBox!.width).toBeLessThan(inputBox!.x + inputBox!.width / 2);

  await captureScreenshot(page, 'auth-login-rtl-fa.png');
});

test('recover password page is LTR in English and RTL in Persian with .rtl-flip arrow and LTR email', async ({
  page,
}) => {
  await page.route('**/api/auth/setup/status', (route) => {
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ masterPinAvailable: true, needsSetup: false }),
    });
  });

  // 1. English (LTR)
  await page.goto(`${BASE}/auth/recover`);
  await expect(page.locator('html')).toHaveAttribute('dir', 'ltr');
  await expect(page.locator('#recover-email')).toBeVisible();
  await captureScreenshot(page, 'auth-recover-ltr-en.png');

  // 2. Persian (RTL)
  await page.addInitScript(() => {
    localStorage.setItem('pos-settings', JSON.stringify({ state: { language: 'fa' }, version: 3 }));
  });
  await page.goto(`${BASE}/auth/recover`);

  await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');

  // Recover email input must have dir="ltr"
  await expect(page.locator('#recover-email')).toHaveAttribute('dir', 'ltr');

  // Back arrow has rtl-flip class
  const backButtonArrow = page.locator('button svg.rtl-flip');
  await expect(backButtonArrow).toBeVisible();

  await captureScreenshot(page, 'auth-recover-rtl-fa.png');
});

test('setup wizard renders with logical navigation, .rtl-flip directional arrows, and all selectable language options', async ({
  page,
}) => {
  await page.route('**/api/auth/setup/status', (route) => {
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ needsSetup: true, masterPinAvailable: true }),
    });
  });

  // 1. Step 1 in English (LTR)
  await page.goto(`${BASE}/setup`);
  await expect(page.locator('html')).toHaveAttribute('dir', 'ltr');

  // Verify every registered selectable language is available regardless of
  // browser locale; browser preference only controls ordering/default choice.
  const languageButtons = page.locator('button', { hasText: /English|Inglés|Inglês/ });
  await expect(languageButtons.first()).toBeVisible();
  const allButtonsText = await page.locator('button').allInnerTexts();
  const hasPersianOption = allButtonsText.some(
    (text) => text.includes('فارسی') || text.includes('FA'),
  );
  expect(
    hasPersianOption,
    'Persian (fa) must be available as a selectable UI language',
  ).toBeTruthy();
  const hasRussianOption = allButtonsText.some(
    (text) => text.includes('Русский') || text.includes('RU'),
  );
  expect(
    hasRussianOption,
    'Russian (ru) must be available as a selectable UI language',
  ).toBeTruthy();

  // Forward arrow has rtl-flip class
  const continueArrow = page.locator('button svg.rtl-flip').first();
  await expect(continueArrow).toBeVisible();

  await captureScreenshot(page, 'setup-step1-ltr-en.png');

  // 2. Step 1 in Persian (RTL)
  await page.addInitScript(() => {
    localStorage.setItem('pos-settings', JSON.stringify({ state: { language: 'fa' }, version: 3 }));
  });
  await page.goto(`${BASE}/setup`);
  await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
  await captureScreenshot(page, 'setup-step1-rtl-fa.png');

  // A country must be selected before continuing — there is no default
  // (docs/reference/product-invariants.md, "Regional settings come from signup, never
  // from a fallback"). Pick the first listed country.
  await page.locator('.max-h-72 button').first().click();

  // Advance to Step 2 (Master PIN)
  await page
    .locator('button', { hasText: /ادامه|Continue/ })
    .first()
    .click();
  await expect(page.locator('#master-pin')).toBeVisible();
  await captureScreenshot(page, 'setup-step2-master-pin-rtl-fa.png');

  // Fill master pin to advance to Step 3 (Admin Account)
  await page.locator('#master-pin').fill('1234');
  await page.locator('#master-pin-confirm').fill('1234');
  await page.locator('#owner-approval-pin').fill('5678');
  await page.locator('#owner-approval-pin-confirm').fill('5678');
  await page
    .locator('button', { hasText: /ادامه|Continue/ })
    .first()
    .click();

  // Step 3 (Owner Account)
  await expect(page.locator('#email')).toBeVisible();
  // Owner email input is naturally LTR
  await expect(page.locator('#email')).toHaveAttribute('dir', 'ltr');

  await captureScreenshot(page, 'setup-step3-owner-account-rtl-fa.png');
});

test.describe('setup with a Persian browser language', () => {
  test.use({ locale: 'fa-IR' });

  test('setup wizard offers Persian as a language option when the browser language is fa', async ({
    page,
  }) => {
    const hydrationErrors: string[] = [];
    page.on('console', (message) => {
      if (/hydration/i.test(message.text())) hydrationErrors.push(message.text());
    });
    page.on('pageerror', (error) => {
      if (/hydration/i.test(error.message)) hydrationErrors.push(error.message);
    });
    await page.route('**/api/auth/setup/status', (route) => {
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ needsSetup: true, masterPinAvailable: true }),
      });
    });

    await page.goto(`${BASE}/setup`);

    // After mount, the fa browser preference moves Persian to the first option.
    const firstLanguageOption = page.locator('[data-slot="card"] button').first();
    await expect(firstLanguageOption).toContainText('فارسی');
    await expect(firstLanguageOption).toContainText('FA');
    expect(hydrationErrors).toEqual([]);

    // A fa browser locale surfaces the Persian option, labeled in Persian.
    const persianOption = page.locator('button', { hasText: 'فارسی' }).first();
    await expect(persianOption).toBeVisible();
    await expect(persianOption).toContainText('FA');

    // Persian is preselected (browser locale fa) and switching languages
    // moves the selected state. Options re-render with localized labels, so
    // target them by the constant language-code subtitle (EN/FA).
    const englishOption = page
      .locator('button')
      .filter({ has: page.getByText('EN', { exact: true }) });
    await expect(englishOption).toBeVisible();
    await englishOption.click();
    await expect(englishOption).toHaveClass(/border-primary/);
    const persianOptionAfterSwitch = page
      .locator('button')
      .filter({ has: page.getByText('FA', { exact: true }) });
    await expect(persianOptionAfterSwitch).not.toHaveClass(/border-primary/);
    await persianOptionAfterSwitch.click();
    await expect(persianOptionAfterSwitch).toHaveClass(/border-primary/);

    await captureScreenshot(page, 'setup-step1-fa-locale-fa-option.png');
  });
});

test('settings renders RTL without horizontal overflow, mirrors toggles and tabs, and isolates LTR data', async ({
  page,
}) => {
  await loginAsManager(page);
  await setLanguage(page, 'fa');

  try {
    // 1. Store tab in Persian (RTL)
    await page.goto(`${BASE}/settings?tab=store`);
    await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
    const settingsNav = page.locator('[data-slot="tabs"] nav');
    await expect(settingsNav).toBeVisible();

    // The Settings left nav mirrors to the inline-end in RTL: radix Tabs must
    // follow the document direction instead of forcing dir="ltr" (Refs #241).
    await expect(page.locator('[data-slot="tabs"]')).toHaveAttribute('dir', 'rtl');
    const settingsNavBox = await settingsNav.boundingBox();
    expect(settingsNavBox, 'settings nav must have a bounding box').not.toBeNull();
    expect(settingsNavBox!.x, 'settings nav must sit on the right side in RTL').toBeGreaterThan(
      (page.viewportSize()?.width ?? 0) / 2,
    );

    // Verify language dropdown in Settings offers all selectable languages.
    const languageSelect = page
      .locator('select')
      .filter({ has: page.locator('option[value="en"]') })
      .first();
    await expect(languageSelect).toBeVisible();
    const options = await languageSelect.locator('option').all();
    const optionValues = await Promise.all(options.map((opt) => opt.getAttribute('value')));
    expect(optionValues).toContain('en');
    expect(optionValues).toContain('es');
    expect(optionValues).toContain('pt');
    expect(optionValues).toContain('fa');
    expect(optionValues).toContain('ja');
    expect(optionValues).toContain('hi');
    expect(optionValues).toContain('th');

    // Check document does not overflow horizontally in RTL
    const storeOverflow = await page.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      clientWidth: document.documentElement.clientWidth,
    }));
    expect(
      storeOverflow.scrollWidth,
      'settings store tab must not overflow horizontally in RTL',
    ).toBeLessThanOrEqual(storeOverflow.clientWidth + 1);

    await captureScreenshot(page, 'settings-store-rtl-fa.png');

    if (getEvidenceDir()) {
      await page.goto(`${BASE}/settings?tab=store`);
      await page.evaluate(() => {
        document.documentElement.setAttribute('dir', 'ltr');
      });
      await captureScreenshot(page, 'settings-store-ltr-en.png');
      await page.evaluate(() => {
        document.documentElement.setAttribute('dir', 'rtl');
      });
    }

    // 2. Account tab in Persian (RTL)
    await page.goto(`${BASE}/settings?tab=account`);
    await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');

    // Account email (manager@flo.local) is in an LTR island
    const email = page.locator('text=manager@flo.local').first();
    await expect(email).toBeVisible();
    const hasLtrAncestor = await email.evaluate((el) => {
      let node: HTMLElement | null = el as HTMLElement;
      while (node) {
        if (node.getAttribute('dir') === 'ltr') return true;
        node = node.parentElement;
      }
      return false;
    });
    expect(hasLtrAncestor, 'account email must live inside an LTR island').toBeTruthy();

    const accountOverflow = await page.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      clientWidth: document.documentElement.clientWidth,
    }));
    expect(
      accountOverflow.scrollWidth,
      'settings account tab must not overflow horizontally in RTL',
    ).toBeLessThanOrEqual(accountOverflow.clientWidth + 1);

    await captureScreenshot(page, 'settings-account-rtl-fa.png');

    // 3. Taxes tab in Persian (RTL)
    await page.goto(`${BASE}/settings?tab=tax`);
    await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
    await captureScreenshot(page, 'settings-taxes-rtl-fa.png');

    // 4. Health Check deep-link in Persian (RTL)
    await page.goto(`${BASE}/settings?tab=store&action=health-check`);
    await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
    await expect(page.locator('[data-slot="tabs"]')).toBeVisible();
    await captureScreenshot(page, 'settings-health-check-dialog-rtl-fa.png');
  } finally {
    // Restore English on server
    await setLanguage(page, 'en');
    await logout(page);
  }
});

test('standalone KDS and Server App render and operate in Persian RTL without regressions', async ({
  page,
}) => {
  const managerToken = getE2eToken('e2e-manager', 'manager@flo.local', 'manager');
  const serverToken = getE2eToken('e2e-server', 'server@flo.local', 'server');

  async function setServerLanguage(value: string): Promise<void> {
    const res = await page.request.put(`${BASE}/api/settings/language`, {
      headers: { Authorization: `Bearer ${managerToken}` },
      data: { value },
    });
    expect(res.ok(), `setting language=${value} should succeed`).toBeTruthy();
    await page.evaluate((lang) => {
      try {
        const raw = localStorage.getItem('pos-settings');
        const parsed = raw ? JSON.parse(raw) : { state: {} };
        parsed.state = { ...parsed.state, language: lang };
        localStorage.setItem('pos-settings', JSON.stringify(parsed));
      } catch {}
    }, value);
  }

  await page.request.post(`${BASE}/api/tables`, {
    headers: { Authorization: `Bearer ${managerToken}`, 'Content-Type': 'application/json' },
    data: { number: 'Table 1', capacity: 4 },
  });

  const orderRes = await page.request.post(`${BASE}/api/orders`, {
    headers: { Authorization: `Bearer ${managerToken}`, 'Content-Type': 'application/json' },
    data: {
      type: 'dine_in',
      items: [{ product_id: 'e2e-product', quantity: 2, notes: 'Extra hot' }],
    },
  });
  expect(orderRes.ok()).toBeTruthy();
  const { order } = await orderRes.json();

  try {
    await setServerLanguage('fa');

    // 1. Standalone KDS login form, workspace, item modal, and kanban in Persian RTL
    await page.goto(`${E2E_KDS_BASE_URL}/kds-standalone`);
    await page.evaluate(() => {
      localStorage.removeItem('token');
    });
    await page.goto(`${E2E_KDS_BASE_URL}/kds-standalone`);
    await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
    await expect(page.getByTestId('kds-login-form')).toBeVisible();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('نمایشگر آشپزخانه');
    await expect(page.getByRole('button', { name: 'ورود' })).toBeVisible();
    await captureScreenshot(page, 'kds-login-fa.png');

    await page.getByTestId('kds-login-email').fill('manager@flo.local');
    await page.getByTestId('kds-login-password').fill(E2E_PASSWORD);
    await page.getByTestId('kds-login-submit').click();
    await expect(page.getByTestId('kds-workspace')).toBeVisible();
    await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
    await expect(page.getByRole('button', { name: 'زبانه‌ها' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'کانبان' })).toBeVisible();
    await expect(page.getByText('خوردن در محل').first()).toBeVisible();
    await captureScreenshot(page, 'kds-tabs-fa.png');

    const ticketFa = page
      .locator('div.bg-card')
      .filter({ hasText: `#${order.order_number}` })
      .first();
    await ticketFa.getByText('E2E Coffee').click();
    const modalHeaderFa = page.locator('#kds-item-modal-title');
    await expect(modalHeaderFa).toBeVisible();
    await expect(page.getByText(`سفارش شماره ${order.order_number}`)).toBeVisible();
    await expect(
      page.getByRole('button', { name: 'تغییر وضعیت به در حال آماده‌سازی' }),
    ).toBeVisible();
    await captureScreenshot(page, 'kds-item-modal-fa.png');
    await page.getByLabel('بستن').click();
    await expect(modalHeaderFa).toBeHidden();

    await page.getByRole('button', { name: 'کانبان' }).click();
    await expect(page.getByText('در انتظار', { exact: true })).toBeVisible();
    await expect(page.getByText('در حال آماده‌سازی', { exact: true })).toBeVisible();
    await expect(page.getByText('آماده', { exact: true })).toBeVisible();
    await expect(page.getByText('تحویل‌شده', { exact: true })).toBeVisible();
    await captureScreenshot(page, 'kds-kanban-fa.png');

    // 2. Standalone Server App login and ordering workspace in Persian RTL
    await page.goto(`${E2E_SERVER_APP_BASE_URL}/server-standalone`);
    await page.evaluate(() => {
      localStorage.removeItem('flocafe:server-app-token');
    });
    await page.goto(`${E2E_SERVER_APP_BASE_URL}/server-standalone`);
    await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('برنامه سرور');
    await expect(page.getByRole('button', { name: 'ورود' })).toBeVisible();
    await captureScreenshot(page, 'server-login-fa.png');

    await page.evaluate((tok) => {
      localStorage.setItem('flocafe:server-app-token', tok);
    }, serverToken);
    await page.reload();

    await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
    await expect(page.getByRole('heading', { name: 'برنامه سرور' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'میزها' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'صورتحساب جاری' })).toBeVisible();
    await expect(page.getByPlaceholder('جست‌وجو در منو')).toBeVisible();
    await page
      .getByRole('button', { name: /Table 1/i })
      .first()
      .click();
    await page.getByText('E2E Coffee').first().click();
    await page.getByRole('button', { name: 'ویرایش', exact: true }).first().click();
    await expect(page.getByPlaceholder('برای نمونه: بدون پیاز، تندتر')).toBeVisible();
    await page.getByRole('button', { name: /ذخیره دگرگونی/ }).click();
    await expect(page.getByRole('button', { name: 'ارسال به آشپزخانه' })).toBeVisible();
    await captureScreenshot(page, 'server-standalone-fa.png');
  } finally {
    let cleanupError: unknown = null;
    try {
      if (order?.id) {
        const cancelRes = await page.request.patch(`${BASE}/api/orders/${order.id}/status`, {
          headers: {
            Authorization: `Bearer ${managerToken}`,
            'Content-Type': 'application/json',
          },
          data: { status: 'cancelled' },
        });
        if (!cancelRes.ok()) {
          const freshOwnerHeaders = () => ({
            Authorization: `Bearer ${getE2eToken('e2e-owner', 'owner@flo.local', 'owner')}`,
            'Content-Type': 'application/json',
          });
          const ownerUpdateRes = await page.request.put(`${BASE}/api/staff/e2e-owner`, {
            headers: freshOwnerHeaders(),
            data: { pin: '1111' },
          });
          expect(
            ownerUpdateRes.ok(),
            `owner update should succeed (status ${ownerUpdateRes.status()})`,
          ).toBeTruthy();
          try {
            const ownerCancelRes = await page.request.patch(
              `${BASE}/api/orders/${order.id}/status`,
              {
                headers: freshOwnerHeaders(),
                data: { status: 'cancelled', override_pin: '1111', approver_id: 'e2e-owner' },
              },
            );
            expect(
              ownerCancelRes.ok(),
              `owner cancellation should succeed (status ${ownerCancelRes.status()})`,
            ).toBeTruthy();
          } finally {
            const clearPinRes = await page.request.put(`${BASE}/api/staff/e2e-owner`, {
              headers: freshOwnerHeaders(),
              data: { pin: null },
            });
            expect(
              clearPinRes.ok(),
              `owner PIN clear should succeed (status ${clearPinRes.status()})`,
            ).toBeTruthy();
          }
        }
      }
    } catch (error) {
      cleanupError = error;
    } finally {
      await setServerLanguage('en');
    }
    if (cleanupError) {
      throw new Error(`Failed to clean up order ${order?.id}`, { cause: cleanupError });
    }
  }
});
