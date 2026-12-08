/** Tests persisted tax settings, pack registry data, audit history, and catalog refresh. */
import { test, expect, type Page } from '@playwright/test';
import { E2E_BASE_URL as BASE } from './helpers/urls';
import { E2E_PASSWORD, setLanguage } from './helpers/test-auth';

type EnabledSetting = { setting: { key: string; value: string } };
type PackList = {
  store_country: string;
  packs: Array<{ id: string; status: string; active_for_store: boolean; override_count: number }>;
};
type AuditList = { audit: Array<{ id: number; action: string; pack_id: string | null }> };

async function api<T>(
  page: Page,
  path: string,
  init?: { method?: string; data?: unknown },
): Promise<T> {
  const token = await page.evaluate(() => localStorage.getItem('token'));
  const method = init?.method ?? 'GET';
  const res = await page.request.fetch(`${BASE}/api${path}`, {
    method,
    headers: { Authorization: `Bearer ${token}` },
    data: init?.data as never,
  });
  expect(res.ok(), `${method} ${path} must succeed (got ${res.status()})`).toBeTruthy();
  return (await res.json()) as T;
}

async function login(page: Page): Promise<void> {
  await page.goto(`${BASE}/auth/login`);
  await page.getByLabel('Email').fill('owner@flo.local');
  await page.getByLabel('Password').fill(E2E_PASSWORD);
  await page.getByRole('button', { name: 'Sign In' }).click();
  await page.waitForURL((u) => !u.pathname.includes('/auth/login'), { timeout: 30_000 });
}

async function openTaxTab(page: Page): Promise<void> {
  await page.goto(`${BASE}/settings?tab=tax`);
  await expect(page.getByRole('heading', { name: 'Tax configuration', exact: true })).toBeVisible({
    timeout: 30_000,
  });
  await page.waitForLoadState('networkidle');
}

test.describe('@ci-tier2 Settings > Tax configuration', () => {
  test.beforeEach(async ({ page }) => {
    await login(page);
    await setLanguage(page, 'en');
  });

  test('the global tax switch persists across a reload and is owner-reachable', async ({
    page,
  }) => {
    await openTaxTab(page);

    const before = await api<EnabledSetting>(page, '/settings/taxes_enabled');
    expect(before.setting.key).toBe('taxes_enabled');
    // The fixture turns taxes on. Assert that as a precondition instead of
    // branching: the only way back on through the UI is "Official Tax Pack",
    // which calls /tax-packs/ensure-country and can fetch/install a pack. That
    // is a pack operation, not a settings change, so the restore below goes
    // through the settings API instead.
    expect(before.setting.value, 'fixture must start with taxes enabled').toBe('true');

    // Tax mode is a three-way segment switch; the active segment is the one
    // carrying the active-segment styling, which is how the UI reflects the
    // persisted row rather than local state.
    const offSegment = page.getByRole('button', { name: 'Turn Off Tax', exact: true });
    const officialSegment = page.getByRole('button', { name: 'Official Tax Pack', exact: true });
    const manualSegment = page.getByRole('button', { name: 'Manual Tax Rates', exact: true });
    for (const segment of [offSegment, officialSegment, manualSegment]) {
      await expect(segment).toBeVisible();
    }
    await expect(officialSegment).toHaveClass(/shadow-sm/);
    await expect(offSegment).not.toHaveClass(/shadow-sm/);

    try {
      await offSegment.click();

      await expect
        .poll(
          async () => (await api<EnabledSetting>(page, '/settings/taxes_enabled')).setting.value,
          { timeout: 20_000 },
        )
        .toBe('false');

      await openTaxTab(page);
      await expect(page.getByRole('button', { name: 'Turn Off Tax', exact: true })).toHaveClass(
        /shadow-sm/,
      );
      await expect(
        page.getByRole('button', { name: 'Official Tax Pack', exact: true }),
      ).not.toHaveClass(/shadow-sm/);
    } finally {
      await api(page, '/settings/taxes_enabled', { method: 'PUT', data: { value: 'true' } });
      await openTaxTab(page);
      expect((await api<EnabledSetting>(page, '/settings/taxes_enabled')).setting.value).toBe(
        'true',
      );
      await expect(
        page.getByRole('button', { name: 'Official Tax Pack', exact: true }),
      ).toHaveClass(/shadow-sm/);
    }
  });

  test('the active tax pack for the store country is real and matches the registry', async ({
    page,
  }) => {
    await openTaxTab(page);

    const packs = await api<PackList>(page, '/tax-packs');
    const active = packs.packs.filter((entry) => entry.active_for_store);
    expect(active.length, 'exactly one pack may be active for the store').toBe(1);
    expect(packs.store_country).toBeTruthy();

    await expect(
      page.getByRole('button', { name: 'Official Tax Pack', exact: true }),
    ).toBeVisible();
    // Advanced tools is collapsed by default; expanding it must reveal real
    // override tooling rather than a placeholder.
    const advanced = page.getByRole('button', { name: /Advanced tax tools/ });
    await expect(advanced).toBeVisible();
    await advanced.click();
    await expect(
      page.getByRole('heading', { name: 'Advanced tax tools', exact: true }),
    ).toBeVisible();
  });

  test('the tax pack audit history renders an entry returned by the API', async ({ page }) => {
    const audit = await api<AuditList>(page, '/tax-packs/audit?limit=100');
    expect(audit.audit.length, 'pack installs must be auditable').toBeGreaterThan(0);
    for (const entry of audit.audit) {
      expect(entry.action, 'every audit row names an action').toBeTruthy();
    }
    const entry = audit.audit.find((row) => /install|activate|update/i.test(row.action));
    expect(entry, 'the API must return an install, activation, or update entry').toBeTruthy();
    if (!entry) return;
    const actionLabels: Record<string, string> = {
      install_bundled_pack: 'Bundled pack installed',
      install_downloaded_pack: 'Downloaded pack installed',
      activate_pack: 'Pack activated',
      rollback_pack: 'Pack rolled back',
      create_override: 'Override added',
      update_override: 'Override edited',
      reset_override: 'Override removed',
    };
    const expectedAction = actionLabels[entry.action] ?? entry.action;

    await openTaxTab(page);
    const advanced = page.getByRole('button', { name: /Advanced tax tools/ });
    await expect(advanced).toBeVisible();
    await advanced.click();
    const history = page.locator('section').filter({
      has: page.getByRole('heading', { name: 'Audit history', exact: true }),
    });
    await expect(history).toBeVisible();
    await expect(history.getByText(expectedAction, { exact: true })).toBeVisible();
  });

  test('the tax pack catalog is reachable without installing anything', async ({ page }) => {
    await openTaxTab(page);
    // "Check for updates" is a read-only catalog refresh.
    await page.getByRole('button', { name: 'Check for updates', exact: true }).click();
    await page.waitForLoadState('networkidle');

    const packs = await api<PackList>(page, '/tax-packs');
    // A catalog refresh must not have activated or removed anything.
    expect(packs.packs.filter((entry) => entry.active_for_store).length).toBe(1);
  });

  test('document tax rounding applies across transaction documents and preserves rounding consistency', async ({
    page,
  }) => {
    // Configure store for official-india (document-scoped pack: 2.5% CGST + 2.5% SGST, largest remainder)
    await api(page, '/settings/country', { method: 'PUT', data: { value: 'IN' } });

    let categoryId: string | null = null;
    let prod1Id: string | null = null;
    let prod2Id: string | null = null;

    try {
      const catRes = await api<{ category: { id: string } }>(page, '/categories', {
        method: 'POST',
        data: { name: 'Tax Rounding Category' },
      });
      categoryId = catRes.category.id;

      const prod1Res = await api<{ product: { id: string } }>(page, '/products', {
        method: 'POST',
        data: {
          category_id: categoryId,
          name: 'Rounding Item 1',
          price: 100.1,
          tax_category_id: 'standard',
          tax_behavior: 'exclusive',
        },
      });
      prod1Id = prod1Res.product.id;

      const prod2Res = await api<{ product: { id: string } }>(page, '/products', {
        method: 'POST',
        data: {
          category_id: categoryId,
          name: 'Rounding Item 2',
          price: 100.1,
          tax_category_id: 'standard',
          tax_behavior: 'exclusive',
        },
      });
      prod2Id = prod2Res.product.id;

      await openTaxTab(page);

      // Expand advanced tax tools
      const advanced = page.getByRole('button', { name: /Advanced tax tools/ });
      await expect(advanced).toBeVisible();
      await advanced.click();

      // Verify test calculation panel is available and performs calculation
      const calcSection = page.locator('section').filter({
        has: page.getByRole('heading', { name: 'Test calculation', exact: true }),
      });
      await expect(calcSection).toBeVisible();

      const amountInput = calcSection.getByPlaceholder('Amount');
      await expect(amountInput).toBeVisible();
      await amountInput.fill('100.10');

      const calcButton = calcSection.getByRole('button', { name: 'Calculate', exact: true });
      await calcButton.click();
      await expect(calcSection.getByText('Taxable Base')).toBeVisible();

      // Verify multi-item document preview allocates and rounds across the document:
      // Two 100.10 items at 2.5% CGST + 2.5% SGST produce document tax 10.01 and total 210.21
      // (line-by-line rounding would produce 5.01 + 5.01 = 10.02 and 210.22)
      const preview = await api<{
        summary: { subtotal: number; tax_amount: number; total: number };
        items: Array<{ subtotal: number; tax_amount: number; total: number }>;
      }>(page, '/tax/preview', {
        method: 'POST',
        data: {
          items: [
            { product_id: prod1Id, quantity: 1, addons: [] },
            { product_id: prod2Id, quantity: 1, addons: [] },
          ],
        },
      });
      expect(preview.summary.subtotal).toBe(200.2);
      expect(preview.summary.tax_amount).toBe(10.01);
      expect(preview.summary.total).toBe(210.21);

      // Verify order creation retains the document-calculated tax
      const orderRes = await api<{
        order: { id: string; subtotal: number; tax_amount: number; total: number };
      }>(page, '/orders', {
        method: 'POST',
        data: {
          type: 'takeaway',
          items: [
            { product_id: prod1Id, quantity: 1 },
            { product_id: prod2Id, quantity: 1 },
          ],
        },
      });
      expect(orderRes.order.subtotal).toBe(200.2);
      expect(orderRes.order.tax_amount).toBe(10.01);
      expect(orderRes.order.total).toBe(210.21);

      // Verify bill generation matches order
      const billRes = await api<{
        bill: { id: string; subtotal: number; tax_amount: number; total: number };
      }>(page, '/bills/generate', {
        method: 'POST',
        data: { order_id: orderRes.order.id },
      });
      expect(billRes.bill.subtotal).toBe(200.2);
      expect(billRes.bill.tax_amount).toBe(10.01);
      expect(billRes.bill.total).toBe(210.21);
    } finally {
      if (prod1Id) {
        await api(page, `/products/${prod1Id}`, { method: 'DELETE' }).catch(() => {});
      }
      if (prod2Id) {
        await api(page, `/products/${prod2Id}`, { method: 'DELETE' }).catch(() => {});
      }
      if (categoryId) {
        await api(page, `/categories/${categoryId}`, { method: 'DELETE' }).catch(() => {});
      }
      // Restore default store country
      await api(page, '/settings/country', { method: 'PUT', data: { value: 'TH' } });
    }
  });

  test('an unsupported country shows the missing-pack notice with a working manual-tax setup action', async ({
    page,
  }) => {
    // Route-mock the tax-pack and taxes_enabled endpoints for this unsupported-country UI test
    // so saving a manual tax config never mutates shared catalog product/addon tax assignments.
    let manualSaved = false;
    const savedManualPayloads: Array<{ categories?: unknown[] }> = [];
    const manualVersion = {
      id: 'manual-is@1.0.0',
      version: '1.0.0',
      schema_version: 1,
      effective_from: '2026-01-01',
      effective_to: null,
      published_at: '2026-01-01T00:00:00.000Z',
      status: 'active',
    };
    const manualPackSummary = {
      id: 'manual-is',
      publisher: 'local',
      country: 'IS',
      jurisdiction: '*',
      active_version_id: manualVersion.id,
      status: 'active',
      active_for_store: true,
      trust_status: 'local',
      override_count: 0,
      versions: [manualVersion],
    };
    const manualPackDetail = {
      pack: manualPackSummary,
      versions: [manualVersion],
      active_version: {
        ...manualVersion,
        definition: {
          currency: 'ISK',
          inclusivePricingDefault: true,
          unclassifiedCategoryId: 'unclassified',
          defaultCategories: {
            product: 'standard',
            packaging: 'standard',
            delivery: 'standard',
            service_charge: 'standard',
          },
          categories: [{ id: 'standard', label: 'Standard', ruleIds: ['rule-vat'] }],
          rules: [{ id: 'rule-vat', label: 'VAT', type: 'percent', rate: '24' }],
          taxRounding: { method: 'half_up', scope: 'line', decimalPlaces: 0 },
          payableRounding: { method: 'none', increment: '1' },
        },
        validation: { valid: true, checks: [] },
      },
      categories: [
        {
          category_id: 'standard',
          label: 'Standard',
          default_behavior: 'default',
          definition: { ruleIds: ['rule-vat'] },
        },
      ],
      rules: [
        {
          rule_id: 'rule-vat',
          label: 'VAT',
          calculation_type: 'percent',
          rate: '24',
          amount: null,
          applies_per: 'unit',
          base_rule_ids: [],
          definition: { categoryIds: ['standard'] },
        },
      ],
      overrides: [],
      targets: { products: [], addons: [] },
    };

    const fulfillJson = (route: Parameters<Parameters<typeof page.route>[1]>[0], body: unknown) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(body),
      });

    await page.route('**/api/tax-packs**', (route) => {
      const req = route.request();
      const pathname = new URL(req.url()).pathname;
      if (req.method() === 'GET' && pathname === '/api/tax-packs') {
        return fulfillJson(route, {
          store_country: 'IS',
          packs: manualSaved ? [manualPackSummary] : [],
        });
      }
      if (req.method() === 'GET' && pathname === '/api/tax-packs/catalog') {
        return fulfillJson(route, { available: [] });
      }
      if (req.method() === 'GET' && pathname === '/api/tax-packs/audit') {
        return fulfillJson(route, { audit: [] });
      }
      if (req.method() === 'GET' && pathname === '/api/tax-packs/updates') {
        return fulfillJson(route, { updates: [] });
      }
      if (req.method() === 'POST' && pathname === '/api/tax-packs/manual-config') {
        savedManualPayloads.push(req.postDataJSON() as { categories?: unknown[] });
        manualSaved = true;
        return fulfillJson(route, { pack: manualPackSummary, remapped: [] });
      }
      if (req.method() === 'GET' && pathname === '/api/tax-packs/manual-is') {
        return fulfillJson(route, manualPackDetail);
      }
      return route.continue();
    });
    await page.route('**/api/settings/taxes_enabled', (route) => {
      if (route.request().method() === 'GET') {
        return fulfillJson(route, {
          setting: { key: 'taxes_enabled', value: manualSaved ? 'true' : 'false' },
        });
      }
      return route.continue();
    });

    try {
      await openTaxTab(page);

      await expect(
        page.getByRole('button', { name: 'Official Tax Pack', exact: true }),
      ).toBeDisabled();

      const notice = page.getByRole('status').filter({
        hasText: 'No official tax pack found for IS',
      });
      await expect(notice).toBeVisible();
      await expect(notice).toContainText('In the meantime, you can enter your own tax rates:');

      const manualBuilderHeading = page.getByRole('heading', {
        name: 'Manual tax builder',
        exact: true,
      });
      await expect(manualBuilderHeading).toBeHidden();

      await notice.getByRole('button', { name: 'Manual Tax Rates', exact: true }).click();
      await expect(manualBuilderHeading).toBeVisible();

      // Activate manual taxes and verify the notice keeps noOfficialPack without repeating
      // the manual-setup prompt or action button once taxMode === 'manual'.
      const saveManualButton = page.getByRole('button', {
        name: /^(Create|Save) manual tax configuration$/,
      });
      await expect(saveManualButton).toBeVisible();
      await saveManualButton.click();

      await expect(
        notice.getByRole('button', { name: 'Manual Tax Rates', exact: true }),
      ).toHaveCount(0, { timeout: 20_000 });
      expect(savedManualPayloads[0]?.categories?.length).toBeGreaterThan(0);
      await expect(notice).toBeVisible();
      await expect(notice).toContainText('No official tax pack found for IS');
      await expect(notice).not.toContainText('In the meantime, you can enter your own tax rates:');
      await expect(page.getByRole('button', { name: 'Manual Tax Rates', exact: true })).toHaveClass(
        /shadow-sm/,
      );
    } finally {
      await page.unroute('**/api/tax-packs**');
      await page.unroute('**/api/settings/taxes_enabled');
    }
  });
});
