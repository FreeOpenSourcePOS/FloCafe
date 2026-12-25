/**
 * Partner add-on matching, delivery dispatch settings and the customer fee on dispatch. Partner
 * responses are mocked; no partner or network is needed.
 */
import { test, expect } from '@playwright/test';
import { E2E_BASE_URL as BASE } from './helpers/urls';
import {
  getE2eToken,
  loginWithPassword,
  readOrdersLayout,
  setLanguage,
  setOrdersLayout,
  type E2EOrdersLayout,
} from './helpers/test-auth';

const partner = (id: string, name: string) => ({
  id,
  name,
  countries: ['*'],
  level: 'automated',
  status: 'verified',
  capabilities: { outboundDispatch: true },
  credentialFields: [],
  onboarding: '',
  connection: {
    enabled: true,
    capabilities: { outboundDispatch: true },
    status: 'connected',
    last_error: null,
  },
  credentials: {},
});

test.describe('@ci-tier2 partner add-ons and dispatch', () => {
  let ordersLayoutBefore: E2EOrdersLayout;

  test.beforeEach(async ({ page }) => {
    ordersLayoutBefore = await readOrdersLayout(page, BASE);
    await loginWithPassword(page, 'owner@flo.local');
    await setLanguage(page, 'en');
  });

  test.afterEach(async ({ page }) => {
    await setOrdersLayout(page, ordersLayoutBefore);
  });

  test('staff match an unmatched add-on and release the order', async ({ page }) => {
    let resolved: unknown;
    await page.route('**/api/partners', (route) =>
      route.fulfill({ json: { partners: [partner('mock', 'Mock partner')] } }),
    );
    await page.route('**/api/partners/mappings/pending', (route) =>
      route.fulfill({
        json: {
          pending: resolved
            ? []
            : [
                {
                  id: 'held-1',
                  provider: 'mock',
                  external_order_id: 'A-1',
                  unmapped: [
                    { kind: 'item', external_id: 'ext-latte', name: 'Partner latte' },
                    {
                      kind: 'modifier',
                      external_id: 'ext-shot',
                      name: 'Partner shot',
                      items: [{ external_id: 'ext-latte', product_id: null }],
                    },
                  ],
                },
              ],
        },
      }),
    );
    await page.route('**/api/partners/mappings/pending/suggestions', (route) =>
      route.fulfill({ json: { suggestions: [] } }),
    );
    await page.route('**/api/partners/mappings/pending/held-1/resolve', (route) => {
      resolved = route.request().postDataJSON();
      return route.fulfill({ json: { result: { state: 'received' } } });
    });
    await page.route('**/api/products', (route) =>
      route.fulfill({
        json: {
          products: [
            {
              id: 'p-latte',
              name: 'Latte',
              addon_groups: [{ id: 'g', name: 'Extras', addons: [{ id: 'a-shot', name: 'Shot' }] }],
            },
          ],
        },
      }),
    );
    await page.goto(`${BASE}/settings?tab=integrations`);
    const addon = page.getByRole('combobox', { name: 'Partner shot' });
    await expect(addon).toBeDisabled();
    const release = page.getByRole('button', { name: 'Match and release' });
    await page.getByRole('combobox', { name: 'Partner latte' }).selectOption('p-latte');
    await expect(release).toBeDisabled();
    await addon.selectOption({ label: 'Extras: Shot' });
    await release.click();
    await expect
      .poll(() => resolved)
      .toEqual({
        mappings: [
          { kind: 'item', external_id: 'ext-latte', product_id: 'p-latte' },
          { kind: 'modifier', external_id: 'ext-shot', addon_id: 'a-shot' },
        ],
      });
    await expect(release).toHaveCount(0);
  });

  test('staff link a sized product by size, or discard the held order', async ({ page }) => {
    let resolved: unknown;
    let discarded = '';
    let attempts = 0;
    let answer: () => void = () => {};
    let waiting = 0;
    const waitForAnswer = () =>
      new Promise<void>((resolve) => {
        waiting += 1;
        answer = resolve;
      });
    const held = (id: string) => ({
      id,
      provider: 'rappi',
      external_order_id: id.toUpperCase(),
      unmapped: [{ kind: 'item', external_id: `ext-${id}`, name: `Partner tea ${id}` }],
    });
    await page.route('**/api/partners', (route) =>
      route.fulfill({ json: { partners: [partner('mock', 'Mock partner')] } }),
    );
    await page.route('**/api/partners/mappings/pending', (route) =>
      route.fulfill({
        json: {
          pending: [...(resolved ? [] : [held('a-1')]), ...(discarded ? [] : [held('b-2')])],
        },
      }),
    );
    await page.route('**/api/partners/mappings/pending/suggestions', (route) =>
      route.fulfill({ json: { suggestions: [] } }),
    );
    await page.route('**/api/partners/mappings/pending/a-1/resolve', async (route) => {
      await waitForAnswer();
      resolved = route.request().postDataJSON();
      return route.fulfill({ json: { result: { state: 'received' } } });
    });
    await page.route('**/api/partners/mappings/pending/b-2/discard', async (route) => {
      attempts += 1;
      if (attempts === 1) {
        await waitForAnswer();
        return route.fulfill({
          status: 409,
          json: { error: 'This order is already in the inbox', code: 'already_received' },
        });
      }
      discarded = route.request().method();
      return route.fulfill({ json: { discarded: true } });
    });
    await page.route('**/api/products', (route) =>
      route.fulfill({
        json: {
          products: [
            {
              id: 'p-tea',
              name: 'Tea',
              variants: [
                { id: 'v-small', name: 'Small' },
                { id: 'v-large', name: 'Large' },
              ],
            },
          ],
        },
      }),
    );
    await page.goto(`${BASE}/settings?tab=integrations`);
    const release = page.getByRole('button', { name: 'Match and release' });
    const discard = page.getByRole('button', { name: 'Discard order' });
    await expect(page.getByRole('combobox', { name: /Choose a variant/ })).toHaveCount(0);
    await page
      .getByRole('combobox', { name: 'Partner tea a-1', exact: true })
      .selectOption('p-tea');
    await expect(release.first()).toBeDisabled();
    await page
      .getByRole('combobox', { name: 'Partner tea a-1: Choose a variant' })
      .selectOption({ label: 'Large' });
    await release.first().click();
    // Nothing else can be sent while the answer is on its way.
    await expect(discard.first()).toBeDisabled();
    await expect(release.first()).toBeDisabled();
    await expect.poll(() => waiting).toBe(1);
    answer();
    await expect
      .poll(() => resolved)
      .toEqual({
        mappings: [
          { kind: 'item', external_id: 'ext-a-1', product_id: 'p-tea', variant_id: 'v-large' },
        ],
      });

    await expect(discard).toHaveCount(1);
    await expect(discard).toHaveAccessibleName('Discard order: B-2');
    await discard.click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toContainText('B-2');
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await expect(dialog).toHaveCount(0);
    expect(discarded).toBe('');
    await discard.click();
    await dialog.getByRole('button', { name: 'Discard order' }).click();
    await expect.poll(() => waiting).toBe(2);
    await expect(discard).toBeDisabled();
    answer();
    await expect(page.getByText('This order is already in the inbox')).toBeVisible();
    await expect(discard).toBeEnabled();
    await discard.click();
    await dialog.getByRole('button', { name: 'Discard order' }).click();
    await expect.poll(() => discarded).toBe('POST');
    await expect(discard).toHaveCount(0);
  });

  test('a refused release reloads the held list', async ({ page }) => {
    let refused = false;
    await page.route('**/api/partners', (route) =>
      route.fulfill({ json: { partners: [partner('mock', 'Mock partner')] } }),
    );
    await page.route('**/api/partners/mappings/pending', (route) =>
      route.fulfill({
        json: {
          pending: refused
            ? []
            : [
                {
                  id: 'gone-1',
                  provider: 'rappi',
                  external_order_id: 'GONE-1',
                  unmapped: [{ kind: 'item', external_id: 'ext-gone', name: 'Partner gone' }],
                },
              ],
        },
      }),
    );
    await page.route('**/api/partners/mappings/pending/suggestions', (route) =>
      route.fulfill({ json: { suggestions: [] } }),
    );
    await page.route('**/api/partners/mappings/pending/gone-1/resolve', (route) => {
      refused = true;
      return route.fulfill({ status: 404, json: { error: 'No held order to fix' } });
    });
    await page.route('**/api/products', (route) =>
      route.fulfill({ json: { products: [{ id: 'p-latte', name: 'Latte' }] } }),
    );
    await page.goto(`${BASE}/settings?tab=integrations`);
    await page.getByRole('combobox', { name: 'Partner gone' }).selectOption('p-latte');
    const release = page.getByRole('button', { name: 'Match and release' });
    await release.click();
    await expect(page.getByText('No held order to fix')).toBeVisible();
    await expect(release).toHaveCount(0);
  });

  test('the owner sets the default, fallback and dispatch policy', async ({ page }) => {
    let saved: unknown;
    await page.route('**/api/partners', (route) =>
      route.fulfill({
        json: { partners: [partner('mock', 'Mock partner'), partner('custom_api', 'Own system')] },
      }),
    );
    await page.route('**/api/partners/dispatch-settings', (route) => {
      if (route.request().method() === 'PUT') saved = route.request().postDataJSON();
      return route.fulfill({
        json: {
          settings: saved ?? {
            default_provider: '',
            fallback_provider: '',
            policy: 'manual',
            auto_dispatch_unpaid: false,
          },
        },
      });
    });
    await page.goto(`${BASE}/settings?tab=integrations`);
    const form = page.getByTestId('partner-dispatch-settings');
    await form.getByLabel('Default delivery partner').selectOption('mock');
    await form.getByLabel('Fallback delivery partner').selectOption('custom_api');
    await form.getByLabel('When to request a rider').selectOption('when_ready');
    await form.getByLabel('Also request riders for unpaid orders').check();
    await form.getByRole('button', { name: 'Save' }).click();
    await expect
      .poll(() => saved)
      .toEqual({
        default_provider: 'mock',
        fallback_provider: 'custom_api',
        policy: 'when_ready',
        auto_dispatch_unpaid: true,
      });
  });

  test('a disabled saved partner stays visible instead of None', async ({ page }) => {
    await page.route('**/api/partners', (route) =>
      route.fulfill({ json: { partners: [partner('mock', 'Mock partner')] } }),
    );
    await page.route('**/api/partners/dispatch-settings', (route) =>
      route.fulfill({
        json: {
          settings: {
            default_provider: 'custom_api',
            fallback_provider: '',
            policy: 'manual',
            auto_dispatch_unpaid: false,
          },
        },
      }),
    );
    await page.goto(`${BASE}/settings?tab=integrations`);
    const select = page
      .getByTestId('partner-dispatch-settings')
      .getByLabel('Default delivery partner');
    await expect(select).toHaveValue('custom_api');
    await expect(select.locator('option:checked')).toHaveText('custom_api (Unavailable)');
  });

  test('staff are warned about an unconfirmed rider request', async ({ page }) => {
    await page.route('**/api/partners/orders/*/deliveries', (route) =>
      route.fulfill({
        json: {
          deliveries: [
            {
              id: 'j1',
              provider: 'mock',
              status: 'failed',
              failure_reason: 'Unconfirmed, check with the partner before retrying: timeout',
            },
          ],
        },
      }),
    );
    const created = await page.request.post(`${BASE}/api/orders`, {
      headers: { Authorization: `Bearer ${getE2eToken()}` },
      data: {
        type: 'delivery',
        delivery_address: '5 Fee Lane',
        items: [{ product_id: 'e2e-product', quantity: 1 }],
      },
    });
    expect(created.ok()).toBeTruthy();
    await setOrdersLayout(page, 'split');
    await page.goto(`${BASE}/orders`);
    await page
      .getByRole('button', { name: /Delivery/ })
      .first()
      .click();
    await expect(page.getByTestId('partner-dispatch').first().getByRole('alert')).toHaveText(
      'The partner did not confirm. Check with them before sending another rider.',
    );
  });

  test('staff send a rider with the fee the customer pays', async ({ page }) => {
    let sent: unknown;
    await page.route('**/api/partners/orders/*/deliveries', (route) =>
      route.fulfill({ json: { deliveries: [] } }),
    );
    await page.route('**/api/partners/orders/*/quotes', (route) =>
      route.fulfill({ json: { quotes: [{ provider: 'mock', fee_minor: 300, eta_minutes: 20 }] } }),
    );
    await page.route('**/api/partners/orders/*/dispatch', (route) => {
      sent = route.request().postDataJSON();
      return route.fulfill({ status: 201, json: { delivery: {} } });
    });
    const created = await page.request.post(`${BASE}/api/orders`, {
      headers: { Authorization: `Bearer ${getE2eToken()}` },
      data: {
        type: 'delivery',
        delivery_address: '4 Fee Lane',
        items: [{ product_id: 'e2e-product', quantity: 1 }],
      },
    });
    expect(created.ok()).toBeTruthy();
    await setOrdersLayout(page, 'split');
    await page.goto(`${BASE}/orders`);
    await page
      .getByRole('button', { name: /Delivery/ })
      .first()
      .click();
    const dispatch = page.getByTestId('partner-dispatch').first();
    await dispatch.getByRole('button', { name: 'Send to delivery partner' }).click();
    await dispatch.getByLabel('Delivery fee paid by the customer').fill('2.50');
    await dispatch.getByRole('button', { name: 'Send rider' }).click();
    await expect.poll(() => sent).toEqual({ provider: 'mock', customer_fee_minor: 250 });
  });
});
