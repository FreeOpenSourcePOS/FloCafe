import { request, test, expect, type Page } from '@playwright/test';
import { captureEvidenceScreenshot } from './helpers/evidence';
import { E2E_BASE_URL as BASE } from './helpers/urls';
import {
  E2E_PASSWORD,
  getE2eToken,
  readOrdersLayout,
  setLanguage,
  setOrdersLayout,
} from './helpers/test-auth';
import { elementTop, expectPinned, innermostScrollableAncestor } from './helpers/layout';

/**
 * Orders master/detail split view (#639) — DEFAULT layout coverage.
 *
 * `orders_layout` defaults to 'split', so this spec deliberately pins nothing
 * and asserts that a tenant which never chose a layout gets the master/detail
 * screen. It is the counterpart to the card-grid specs that pin 'cards' through
 * the `readOrdersLayout` / `setOrdersLayout` helpers in helpers/test-auth.ts.
 *
 * WHY THE CARD-GRID SPECS PIN 'cards' — keep this paragraph if you touch them.
 * Those specs locate an order with `page.locator('div.bg-card.rounded-xl')`, the
 * OrderCard root class. Under the split layout that selector resolves to the
 * master-pane wrapper instead, so the OrderCard affordances they drive (Link
 * Customer, New Order, Print) are never in scope and each spec fails on a 30s
 * locator timeout. Measured on the #639 branch:
 *
 *   split (the default)        ->  8 failed, 1 passed  (2.9m)
 *   orders_layout pinned cards ->  9 passed             (13.5s)
 *
 * They therefore declare the mode they test rather than inheriting the default.
 * The pin is undone in `test.afterEach`, because the e2e server shares one
 * database with the whole suite.
 */

const PLACEHOLDER = 'Select an order on the left to view details.';

async function login(page: import('@playwright/test').Page, email = 'manager@flo.local') {
  await page.goto(`${BASE}/auth/login`);
  await page.locator('#email').fill(email);
  await page.locator('#password').fill(E2E_PASSWORD);
  await page.locator('button[type="submit"]').click();
  await page.waitForURL('**/pos/**', { timeout: 20000 });
  await setLanguage(page, 'en');
}

async function createTakeaway(page: import('@playwright/test').Page, note: string) {
  const loginResponse = await page.request.post(`${BASE}/api/auth/login`, {
    data: { email: 'manager@flo.local', password: E2E_PASSWORD },
  });
  expect(loginResponse.ok()).toBeTruthy();
  const { access_token: token } = await loginResponse.json();
  const orderResponse = await page.request.post(`${BASE}/api/orders`, {
    headers: { Authorization: `Bearer ${token}` },
    data: {
      type: 'takeaway',
      special_instructions: note,
      items: [{ product_id: 'e2e-product', quantity: 1 }],
    },
  });
  expect(orderResponse.ok()).toBeTruthy();
  return (await orderResponse.json()).order as {
    id: number;
    order_number: string;
    items: { id: number }[];
  };
}

async function seedOwnerItemEdit(page: Page, order: { id: number; items: { id: number }[] }) {
  await page.evaluate(
    ({ orderId, itemId }) => {
      const tenantId = JSON.parse(localStorage.getItem('tenant')!).id;
      const key = `flo.orders.item-edit.attempt.v1:${tenantId}:e2e-owner:${orderId}:${itemId}`;
      localStorage.setItem(
        key,
        JSON.stringify({
          mode: 'quantity',
          path: `/orders/${orderId}/items/${itemId}/edit`,
          orderId,
          itemId,
          actorId: 'e2e-owner',
          tenantId,
          idempotencyKey: crypto.randomUUID(),
          createdAt: new Date().toISOString(),
          body: { expected_edit_version: 0, quantity: 2 },
        }),
      );
    },
    { orderId: order.id, itemId: order.items[0].id },
  );
}

test.describe('orders master/detail is the default layout', () => {
  test('a tenant with no layout preference gets triage rows and a full detail pane', async ({
    page,
  }) => {
    const order = await createTakeaway(page, 'Split default detail check');
    await login(page);

    // The default itself, asserted at the source rather than inferred from the UI.
    expect(await readOrdersLayout(page)).toBe('split');

    await page.goto(`${BASE}/orders`);

    // Left pane: one compact triage row carrying order number, item count and
    // the bold total. OrderCard-only affordances are absent before a selection,
    // which is what makes this the split view and not the cards grid.
    const masterRow = page.getByRole('button').filter({ hasText: `#${order.order_number}` });
    await expect(masterRow).toBeVisible();
    await expect(masterRow).toContainText('1 item');
    await expect(masterRow).toContainText('฿64.20');
    await expect(masterRow.getByRole('button', { name: 'Link Customer' })).toHaveCount(0);

    // Right pane starts on a clean placeholder, per the #639 empty state.
    await expect(page.getByText(PLACEHOLDER)).toBeVisible();

    // Selecting a row moves the order into the detail pane with its items and
    // the actions the cards path exposes. Only the detail pane renders these, so
    // they double as the proof that the detail pane — not a card — took over.
    await masterRow.click();
    await expect(masterRow).toHaveAttribute('aria-current', 'true');
    await expect(page.getByText(PLACEHOLDER)).toBeHidden();
    await expect(page.getByText('E2E Coffee')).toBeVisible();
    await expect(page.getByRole('button', { name: /Checkout|Take Payment/ })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Add Item' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Link Customer' })).toBeVisible();
    const detailPane = page
      .getByRole('button', { name: /Checkout|Take Payment/ })
      .locator('xpath=ancestor::div[contains(@class, "md:flex-1")]');
    const paneBounds = await detailPane.boundingBox();
    const panelBounds = await page.getByTestId('orders-detail-panel').boundingBox();
    expect(paneBounds).not.toBeNull();
    expect(panelBounds).not.toBeNull();
    expect(Math.abs(panelBounds!.x - paneBounds!.x)).toBeLessThanOrEqual(1);
    expect(
      Math.abs(panelBounds!.x + panelBounds!.width - (paneBounds!.x + paneBounds!.width)),
    ).toBeLessThanOrEqual(1);
  });

  test('keeps a selected order open when a live update removes it from the current view', async ({
    page,
  }) => {
    const order = await createTakeaway(page, 'Live filter selection check');
    await login(page);
    await page.goto(`${BASE}/orders`);
    await page.getByRole('button', { name: 'Unpaid' }).click();

    const masterRow = page.getByRole('button').filter({ hasText: `#${order.order_number}` });
    await expect(masterRow).toBeVisible();
    await masterRow.click();
    await expect(page.getByText('E2E Coffee')).toBeVisible();

    const token = await page.evaluate(() => localStorage.getItem('token'));
    expect(token).toBeTruthy();
    const cancelled = await page.request.patch(`${BASE}/api/orders/${order.id}/status`, {
      headers: { Authorization: `Bearer ${token}` },
      data: { status: 'cancelled' },
    });
    expect(cancelled.ok()).toBeTruthy();

    await expect(page.getByText('This order is no longer in the current list.')).toBeVisible({
      timeout: 15000,
    });
    await expect(
      page.getByTestId('orders-detail-panel').getByText(`#${order.order_number}`),
    ).toBeVisible();

    await page.getByRole('button', { name: 'Active' }).click();
    await expect(page.getByText(PLACEHOLDER)).toBeVisible();
    await expect(page.getByText('E2E Coffee')).toBeHidden();

    await page.getByRole('button', { name: 'All' }).click();
    const cancelledOrder = page.getByRole('button').filter({ hasText: `#${order.order_number}` });
    await expect(cancelledOrder).toBeVisible();
    await cancelledOrder.click();
    await expect(
      page.getByTestId('orders-detail-panel').getByText(`#${order.order_number}`),
    ).toBeVisible();
    await expect(page.getByText('This order is no longer in the current list.')).toBeHidden();
  });

  test('ignores an older order search response after a newer filter request completes', async ({
    page,
  }) => {
    const slowOrder = await createTakeaway(page, 'Older filter response fixture');
    const fastOrder = await createTakeaway(page, 'Newer filter response fixture');
    await login(page);
    await page.goto(`${BASE}/orders`);

    let releaseSlowResponse!: () => void;
    let markSlowRequestStarted!: () => void;
    const slowResponseGate = new Promise<void>((resolve) => {
      releaseSlowResponse = resolve;
    });
    const slowRequestStarted = new Promise<void>((resolve) => {
      markSlowRequestStarted = resolve;
    });
    await page.route(`${BASE}/api/orders?*`, async (route) => {
      const url = new URL(route.request().url());
      if (url.searchParams.get('search') === slowOrder.order_number) {
        const response = await route.fetch();
        markSlowRequestStarted();
        await slowResponseGate;
        await route.fulfill({ response });
        return;
      }
      await route.continue();
    });

    try {
      const search = page.getByPlaceholder('Search by order number, name, or phone…');
      await search.fill(slowOrder.order_number);
      await slowRequestStarted;
      await search.fill(fastOrder.order_number);

      const fastRow = page.getByRole('button').filter({ hasText: `#${fastOrder.order_number}` });
      const slowRow = page.getByRole('button').filter({ hasText: `#${slowOrder.order_number}` });
      await expect(fastRow).toBeVisible();
      releaseSlowResponse();
      await expect(slowRow).toBeHidden();
      await expect(fastRow).toBeVisible();
    } finally {
      releaseSlowResponse();
      await page.unroute(`${BASE}/api/orders?*`);
    }
  });

  test('loads older matches inside the master pane without closing the selected detail', async ({
    page,
  }) => {
    const token = getE2eToken('e2e-manager', 'manager@flo.local', 'manager');
    const orders: Array<{ id: number; order_number: string }> = [];
    for (let index = 0; index < 16; index += 1) {
      const response = await page.request.post(`${BASE}/api/orders`, {
        headers: { Authorization: `Bearer ${token}` },
        data: {
          type: 'takeaway',
          special_instructions: `Orders page fixture ${index}`,
          items: [{ product_id: 'e2e-product', quantity: 1 }],
        },
      });
      expect(response.status()).toBe(201);
      const { order } = (await response.json()) as { order: { id: number; order_number: string } };
      orders.push(order);
    }

    await login(page);
    await page.goto(`${BASE}/orders`);
    const selectedRow = page.getByRole('button').filter({ hasText: `#${orders[15].order_number}` });
    await expect(selectedRow).toBeVisible();
    await selectedRow.click();

    const masterPane = page.getByTestId('orders-master-pane');
    await masterPane.getByRole('button', { name: 'Load more' }).click();
    await expect(
      page.getByRole('button').filter({ hasText: `#${orders[0].order_number}` }),
    ).toBeVisible();
    await expect(page.getByText('E2E Coffee')).toBeVisible();
  });

  test('Load more restores a displaced selection and ignores its late detail response', async ({
    page,
  }) => {
    const headers = {
      Authorization: `Bearer ${getE2eToken('e2e-manager', 'manager@flo.local', 'manager')}`,
    };
    const orders: Array<{ id: number; order_number: string }> = [];
    for (let index = 0; index < 15; index += 1) {
      const response = await page.request.post(`${BASE}/api/orders`, {
        headers,
        data: {
          type: 'takeaway',
          special_instructions: `Live pagination race ${index}`,
          items: [{ product_id: 'e2e-product', quantity: 1 }],
        },
      });
      expect(response.status()).toBe(201);
      const { order } = (await response.json()) as { order: { id: number; order_number: string } };
      orders.push(order);
    }

    const selected = orders[0];
    await login(page);
    await page.goto(`${BASE}/orders`);
    const selectedRow = page.getByRole('button').filter({ hasText: `#${selected.order_number}` });
    await expect(selectedRow).toBeVisible();
    await selectedRow.click();

    const detail = page.getByTestId('orders-detail-panel');
    await expect(detail).toContainText(`#${selected.order_number}`);
    await expect(detail.getByText('Pending', { exact: true })).toBeVisible();

    let releaseLookup!: () => void;
    let markLookupStarted!: () => void;
    let finishLookup!: () => void;
    const lookupGate = new Promise<void>((resolve) => {
      releaseLookup = resolve;
    });
    const lookupStarted = new Promise<void>((resolve) => {
      markLookupStarted = resolve;
    });
    const lookupFinished = new Promise<void>((resolve) => {
      finishLookup = resolve;
    });
    let heldLookups = 0;

    await page.route('**/api/orders/*', async (route) => {
      const request = route.request();
      const url = new URL(request.url());
      if (request.method() !== 'GET' || url.pathname !== `/api/orders/${selected.id}`) {
        await route.continue();
        return;
      }

      try {
        const response = await route.fetch();
        const body = (await response.json()) as { order: { status: string } };
        expect(body.order.status).toBe('pending');
        heldLookups += 1;
        markLookupStarted();
        await lookupGate;
        await route.fulfill({ response, body: JSON.stringify(body) });
      } finally {
        finishLookup();
      }
    });

    try {
      const newOrder = await page.request.post(`${BASE}/api/orders`, {
        headers,
        data: {
          type: 'takeaway',
          special_instructions: 'New order displaces the selected row',
          items: [{ product_id: 'e2e-product', quantity: 1 }],
        },
      });
      expect(newOrder.status()).toBe(201);

      const outsideListNotice = page.getByText('This order is no longer in the current list.');
      await expect(outsideListNotice).toBeVisible({ timeout: 20000 });
      await lookupStarted;

      const refreshedPage = page.waitForResponse((response) => {
        const url = new URL(response.url());
        return (
          response.request().method() === 'GET' &&
          url.pathname === '/api/orders' &&
          !url.searchParams.has('before_id')
        );
      });
      const statusResponse = await page.request.patch(`${BASE}/api/orders/${selected.id}/status`, {
        headers,
        data: { status: 'preparing' },
      });
      expect(statusResponse.ok()).toBeTruthy();
      await refreshedPage;

      await page
        .getByTestId('orders-master-pane')
        .getByRole('button', { name: 'Load more' })
        .click();
      await expect(selectedRow).toBeVisible();
      await expect(detail.getByText('Preparing', { exact: true })).toBeVisible();
      await expect(outsideListNotice).toBeHidden();

      const lateLookupResponse = page.waitForResponse((response) => {
        const url = new URL(response.url());
        return (
          response.request().method() === 'GET' && url.pathname === `/api/orders/${selected.id}`
        );
      });
      releaseLookup();
      await lookupFinished;
      const staleResponse = await lateLookupResponse;
      await staleResponse.finished();
      await page.evaluate(
        () =>
          new Promise<void>((resolve) =>
            requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
          ),
      );
      await expect(detail.getByText('Preparing', { exact: true })).toBeVisible();
      await expect(outsideListNotice).toBeHidden();
      expect(heldLookups).toBe(1);
    } finally {
      releaseLookup();
      if (heldLookups > 0) await lookupFinished;
      await page.unroute('**/api/orders/*');
    }
  });

  test('the detail pane carries applied charges and the pre-bill print action', async ({
    page,
  }) => {
    const headers = {
      Authorization: `Bearer ${getE2eToken('e2e-manager', 'manager@flo.local', 'manager')}`,
    };
    const chargeName = 'E2E Detail Fee';
    const originalCharges = await page.request.get(`${BASE}/api/settings/charges`, { headers });
    expect(originalCharges.ok()).toBeTruthy();
    const restoreCharges = (await originalCharges.json()).charges as unknown[];

    try {
      // An auto-applied charge is exactly what the detail pane has to account
      // for, otherwise staff cannot explain the total they are about to collect.
      const charges = await page.request.put(`${BASE}/api/settings/charges`, {
        headers,
        data: {
          charges: [
            {
              id: 'e2e_detail_charge',
              name: chargeName,
              type: 'fixed',
              value: 3,
              calculation_basis: 'gross',
              order_types: ['dine_in', 'takeaway', 'delivery', 'online'],
              is_optional: false,
              is_default_active: true,
              is_active: true,
            },
          ],
        },
      });
      expect(charges.ok()).toBeTruthy();

      // Dine-in and bill-less: the Print action has to generate the bill rather
      // than wait for checkout.
      const orderResponse = await page.request.post(`${BASE}/api/orders`, {
        headers,
        data: { type: 'dine_in', items: [{ product_id: 'e2e-product', quantity: 1 }] },
      });
      expect(orderResponse.status()).toBe(201);
      const order = (await orderResponse.json()).order as { id: number; order_number: string };

      await login(page);
      await page.goto(`${BASE}/orders`);

      const masterRow = page.getByRole('button').filter({ hasText: `#${order.order_number}` });
      await expect(masterRow).toBeVisible();
      await masterRow.click();

      await expect(page.getByText(chargeName, { exact: true })).toBeVisible();

      const printAction = page.getByRole('button', { name: 'Print', exact: true });
      await expect(printAction).toBeVisible();
      await printAction.click();
      await expect(page.getByRole('heading', { name: 'Print Receipt' })).toBeVisible();
    } finally {
      const restored = await page.request.put(`${BASE}/api/settings/charges`, {
        headers,
        data: { charges: restoreCharges },
      });
      expect(restored.ok()).toBeTruthy();
    }
  });

  test('below the md breakpoint the detail pane takes over and back returns to the list', async ({
    page,
  }) => {
    const order = await createTakeaway(page, 'Split default responsive check');
    await login(page);

    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`${BASE}/orders`);

    // Single column: the list owns the screen and the detail pane is not offered.
    const masterRow = page.getByRole('button').filter({ hasText: `#${order.order_number}` });
    await expect(masterRow).toBeVisible();
    await expect(page.getByText(PLACEHOLDER)).toBeHidden();

    await masterRow.click();
    await expect(masterRow).toBeHidden();
    await expect(page.getByText('E2E Coffee')).toBeVisible();

    // Back navigation returns to the list and the placeholder comes back.
    await page.getByRole('button', { name: 'Back' }).click();
    await expect(masterRow).toBeVisible();
    await expect(page.getByText(PLACEHOLDER)).toBeHidden();
  });
});

/**
 * The cards layout is the mode where the merchant report applies: its content
 * used to share the dashboard page scroll, so the title, status tabs, search
 * and filters left the screen as soon as an order list grew. These tests hold
 * the controls in place and prove the cards region owns the scroll.
 */
test.describe('orders cards layout keeps controls visible while order cards scroll', () => {
  let originalLayout: 'split' | 'cards' | null = null;

  test.afterEach(async ({ page }) => {
    if (!originalLayout) return;
    await setOrdersLayout(page, originalLayout);
    originalLayout = null;
  });

  /** A dozen takeaway orders overflow one desktop card panel; six overflow a phone. */
  async function createScrollFixtureOrders(page: Page, count: number): Promise<void> {
    const loginResponse = await page.request.post(`${BASE}/api/auth/login`, {
      data: { email: 'manager@flo.local', password: E2E_PASSWORD },
    });
    expect(loginResponse.ok(), 'fixture login succeeds').toBeTruthy();
    const { access_token: token } = await loginResponse.json();
    for (let index = 0; index < count; index += 1) {
      const response = await page.request.post(`${BASE}/api/orders`, {
        headers: { Authorization: `Bearer ${token}` },
        data: {
          type: 'takeaway',
          special_instructions: `Card scroll fixture ${index}`,
          items: [{ product_id: 'e2e-product', quantity: 1 }],
        },
      });
      expect(response.ok(), `scroll fixture order ${index} is created`).toBeTruthy();
    }
  }

  async function expectControlsPinnedWhileCardsScroll(page: Page, label: string): Promise<void> {
    const title = page.getByRole('heading', { name: 'Orders' });
    const search = page.getByPlaceholder('Search by order number, name, or phone…');
    const statusTab = page.getByRole('button', { name: 'All', exact: true });
    await expect(title, `${label}: title renders`).toBeVisible();
    await expect(search, `${label}: search renders`).toBeVisible();
    await expect(statusTab, `${label}: status tabs render`).toBeVisible();

    const pinned = {
      title: await elementTop(title, `${label} Orders title`),
      search: await elementTop(search, `${label} search field`),
      tab: await elementTop(statusTab, `${label} status tab`),
    };

    const cards = page.locator('div.bg-card.rounded-xl');
    await expect(cards.first(), `${label}: order cards render`).toBeVisible();
    const lastCard = cards.last();

    const scroller = await innermostScrollableAncestor(lastCard);
    const scrolled = await scroller.evaluate((element) => {
      element.scrollTop = element.scrollHeight;
      return element.scrollTop;
    });
    expect(
      scrolled,
      `${label}: order cards scroll inside a bounded content region`,
    ).toBeGreaterThan(0);

    expectPinned(
      await elementTop(title, `${label} Orders title`),
      pinned.title,
      `${label} Orders title`,
    );
    expectPinned(
      await elementTop(search, `${label} search field`),
      pinned.search,
      `${label} search field`,
    );
    expectPinned(
      await elementTop(statusTab, `${label} status tab`),
      pinned.tab,
      `${label} status tab`,
    );

    const viewport = page.viewportSize();
    expect(viewport, `${label}: viewport is set`).not.toBeNull();
    const lastBox = await lastCard.boundingBox();
    expect(lastBox, `${label}: last order card has bounds`).not.toBeNull();
    expect(lastBox!.y, `${label}: last order card is inside the viewport`).toBeGreaterThanOrEqual(
      -1,
    );
    expect(
      lastBox!.y + lastBox!.height,
      `${label}: the last order card is reachable`,
    ).toBeLessThanOrEqual(viewport!.height + 1);

    // The filters remain usable after the scroll, and the pinned row stays put
    // while the filter refetches the list.
    await search.fill('scroll fixture');
    await expect(search, `${label}: search accepts input after scrolling`).toHaveValue(
      'scroll fixture',
    );
    await search.fill('');
    expectPinned(
      await elementTop(title, `${label} Orders title`),
      pinned.title,
      `${label} Orders title`,
    );
  }

  test('desktop: the title, tabs, search and filters stay pinned while cards scroll', async ({
    page,
  }) => {
    await login(page);
    originalLayout = await readOrdersLayout(page);
    await setOrdersLayout(page, 'cards');
    await page.setViewportSize({ width: 1440, height: 900 });
    await createScrollFixtureOrders(page, 12);
    await page.goto(`${BASE}/orders`);
    await expectControlsPinnedWhileCardsScroll(page, 'desktop');
  });

  test('phone: the title, tabs, search and filters stay pinned while cards scroll', async ({
    page,
  }) => {
    await login(page);
    originalLayout = await readOrdersLayout(page);
    await setOrdersLayout(page, 'cards');
    await page.setViewportSize({ width: 390, height: 844 });
    await createScrollFixtureOrders(page, 8);
    await page.goto(`${BASE}/orders`);
    await expectControlsPinnedWhileCardsScroll(page, 'phone');
  });
});

/**
 * A held cart remembers the charge choices the cashier made. Resuming it from
 * the Orders screen runs the restore handler while the cart still holds another
 * order type, and a real type change clears those choices by design — so the
 * handler has to settle the target type before it installs the saved
 * selections. Loading first then switching un-waives the automatic fee and drops
 * the opted-in optional fee, changing the amount the cashier would collect.
 */
test.describe('a held cart resumed from another order type keeps its charge selections', () => {
  const AUTO_CHARGE = { id: 'e2e_resume_auto', name: 'E2E Resume Auto Fee' };
  const OPT_CHARGE = { id: 'e2e_resume_opt', name: 'E2E Resume Optional Fee' };
  let table: { id: string; number: string };
  let chargesBefore: unknown[] = [];
  let businessBefore: Record<string, unknown> = {};

  const headers = () => ({
    Authorization: `Bearer ${getE2eToken('e2e-manager', 'manager@flo.local', 'manager')}`,
  });

  test.beforeAll(async () => {
    const api = await request.newContext();
    try {
      const chargesResponse = await api.get(`${BASE}/api/settings/charges`, { headers: headers() });
      expect(chargesResponse.ok(), 'the charge settings are readable').toBeTruthy();
      chargesBefore = (await chargesResponse.json()).charges as unknown[];
      const saved = await api.put(`${BASE}/api/settings/charges`, {
        headers: headers(),
        data: {
          charges: [
            {
              id: AUTO_CHARGE.id,
              name: AUTO_CHARGE.name,
              type: 'fixed',
              value: 3,
              calculation_basis: 'gross',
              order_types: ['dine_in', 'takeaway', 'delivery', 'online'],
              is_optional: true,
              is_default_active: true,
              is_active: true,
            },
            {
              id: OPT_CHARGE.id,
              name: OPT_CHARGE.name,
              type: 'fixed',
              value: 5,
              calculation_basis: 'gross',
              order_types: ['dine_in', 'takeaway', 'delivery', 'online'],
              is_optional: true,
              is_default_active: false,
              is_active: true,
            },
          ],
        },
      });
      expect(saved.ok(), 'the two fixture charges are saved').toBeTruthy();

      const businessResponse = await api.get(`${BASE}/api/settings/business`, {
        headers: headers(),
      });
      expect(businessResponse.ok(), 'the business settings are readable').toBeTruthy();
      const business = await businessResponse.json();
      businessBefore = {
        billing_type: business.billing_type,
        tables_required: business.tables_required,
      };
      const switched = await api.put(`${BASE}/api/settings/business`, {
        headers: headers(),
        data: { billing_type: 'postpaid', tables_required: true },
      });
      expect(
        switched.ok(),
        `holding needs postpaid table service (got ${switched.status()})`,
      ).toBeTruthy();

      const number = `Rsm${Math.random().toString(36).slice(2, 6).toUpperCase()}`;
      const tableResponse = await api.post(`${BASE}/api/tables`, {
        headers: headers(),
        data: { number, name: number, capacity: 4, floor: 'Ground' },
      });
      expect(tableResponse.status(), 'the fixture table is created').toBe(201);
      table = { id: (await tableResponse.json()).table.id as string, number };
    } finally {
      await api.dispose();
    }
  });

  test.afterAll(async () => {
    const api = await request.newContext();
    try {
      await api.put(`${BASE}/api/settings/charges`, {
        headers: headers(),
        data: { charges: chargesBefore },
      });
      await api.put(`${BASE}/api/settings/business`, { headers: headers(), data: businessBefore });
      if (table)
        await api
          .post(`${BASE}/api/tables/${table.id}/deactivate`, { headers: headers() })
          .catch(() => undefined);
    } finally {
      await api.dispose();
    }
  });

  test('the waived automatic fee and the opted-in optional fee come back with the resumed cart', async ({
    page,
  }) => {
    await login(page);
    await page.goto(`${BASE}/pos`);

    // Dine-in on the fixture table, with the fixture fees offered on the cart.
    await page
      .getByRole('button', { name: /Dine in/i })
      .first()
      .click();
    await page
      .getByRole('button', { name: /Select Table|Table: /i })
      .first()
      .click();
    const picker = page.locator('.fixed.inset-0').last();
    await expect(picker).toBeVisible();
    await picker
      .getByRole('button')
      .filter({ hasText: new RegExp(table.number) })
      .first()
      .click();

    // E2E Coffee is a simple product, so the card tap lands it on the cart.
    await page.getByTestId('pos-product-card').filter({ hasText: 'E2E Coffee' }).first().click();

    // The cashier waives the automatic fee and opts in to the optional one.
    const chargeRows = page.getByTestId('cart-charges');
    await expect(chargeRows).toBeVisible();
    await chargeRows.getByRole('button', { name: 'Waive', exact: true }).click();
    await chargeRows.getByRole('button', { name: 'Add', exact: true }).click();
    const autoRow = chargeRows.locator(':scope > div').filter({ hasText: AUTO_CHARGE.name });
    const optRow = chargeRows.locator(':scope > div').filter({ hasText: OPT_CHARGE.name });
    await expect(autoRow.getByRole('button', { name: 'Apply', exact: true })).toBeVisible();
    await expect(optRow.getByRole('button', { name: 'Remove', exact: true })).toBeVisible();

    // Park the cart on the held table, then start a fresh cart on another type.
    await page.getByRole('button', { name: 'Hold', exact: true }).click();
    await expect(page.getByText(`Order held for ${table.number}`)).toBeVisible({ timeout: 15_000 });
    await page.getByRole('button', { name: 'Takeaway', exact: true }).click();

    // Resume from Orders over client-side navigation, so the in-memory
    // takeaway cart survives into the restore handler (a full page load would
    // rebuild the cart as dine-in and hide the ordering hazard).
    await page.getByRole('link', { name: 'Orders', exact: true }).first().click();
    await expect(page).toHaveURL(/\/orders/);
    await page.getByRole('button', { name: 'Held', exact: true }).first().click();
    const resume = page.getByRole('button', { name: /Resume in POS/i }).first();
    await expect(resume, 'the held order offers a resume action').toBeVisible({ timeout: 20_000 });
    await resume.click();
    await expect(page).toHaveURL(/\/pos/);

    // The saved choices are back: the type change must not have cleared them.
    const resumedCharges = page.getByTestId('cart-charges');
    await expect(resumedCharges).toBeVisible();
    await expect(
      resumedCharges
        .locator(':scope > div')
        .filter({ hasText: AUTO_CHARGE.name })
        .getByRole('button', { name: 'Apply', exact: true }),
      'the waived automatic fee comes back waived',
    ).toBeVisible();
    await expect(
      resumedCharges
        .locator(':scope > div')
        .filter({ hasText: OPT_CHARGE.name })
        .getByRole('button', { name: 'Remove', exact: true }),
      'the opted-in optional fee comes back applied',
    ).toBeVisible();

    // Placing the order proves the same choices reached the backend total.
    await page.getByRole('button', { name: 'Place Order', exact: true }).click();
    await expect(page.getByText(/Order #.* placed!/).first()).toBeVisible({ timeout: 15_000 });

    const listResponse = await page.request.get(`${BASE}/api/orders?table_id=${table.id}`, {
      headers: headers(),
    });
    expect(listResponse.ok(), 'the placed order is readable').toBeTruthy();
    const orders = (await listResponse.json()).orders as { charges_breakdown: string | null }[];
    expect(orders, 'exactly one order was placed on the fixture table').toHaveLength(1);
    const applied = JSON.parse(orders[0].charges_breakdown || '[]') as {
      id: string;
      amount: number;
      waived: boolean;
    }[];
    const auto = applied.find((charge) => charge.id === AUTO_CHARGE.id);
    const opt = applied.find((charge) => charge.id === OPT_CHARGE.id);
    expect(auto, 'the automatic fee is part of the order charges').toBeTruthy();
    expect(auto!.waived, 'the automatic fee stays waived on the placed order').toBe(true);
    expect(Number(auto!.amount), 'a waived fee contributes nothing').toBe(0);
    expect(opt, 'the optional fee is part of the order charges').toBeTruthy();
    expect(opt!.waived, 'the optional fee stays applied on the placed order').toBe(false);
    expect(Number(opt!.amount), 'the optional fee keeps its configured amount').toBe(5);
  });
});

test.describe('owner live order item edit and superseded cancellation handling', () => {
  test('persists attempt with Idempotency-Key and expected_edit_version, reuses key on 503 retry, and hides restore on superseded line', async ({
    page,
  }) => {
    const ownerHeaders = {
      Authorization: `Bearer ${getE2eToken('e2e-owner', 'owner@flo.local', 'owner')}`,
    };
    const orderResponse = await page.request.post(`${BASE}/api/orders`, {
      headers: ownerHeaders,
      data: {
        type: 'takeaway',
        special_instructions: 'E2E item edit test',
        items: [{ product_id: 'e2e-product', quantity: 3 }],
      },
    });
    expect(orderResponse.status()).toBe(201);
    const order = (await orderResponse.json()).order as { id: number; order_number: string };

    await page.goto(`${BASE}/auth/login`);
    await page.locator('#email').fill('owner@flo.local');
    await page.locator('#password').fill(E2E_PASSWORD);
    await page.locator('button[type="submit"]').click();
    await page.waitForURL('**/pos/**', { timeout: 20000 });
    await setLanguage(page, 'en');

    await page.goto(`${BASE}/orders`);
    const masterRow = page.getByRole('button').filter({ hasText: `#${order.order_number}` });
    await expect(masterRow).toBeVisible();
    await masterRow.click();

    const editButton = page.getByTitle('Edit item').first();
    await expect(editButton).toBeVisible();
    await editButton.click();

    const qtyInput = page.locator('input[type="number"]');
    await expect(qtyInput).toBeVisible();
    await qtyInput.fill('2');

    const capturedRequests: { key: string | undefined; body: Record<string, unknown> }[] = [];
    let shouldFailFirst = true;
    await page.route(`**/api/orders/${order.id}/items/*/edit`, async (route) => {
      const req = route.request();
      capturedRequests.push({
        key: req.headers()['idempotency-key'],
        body: req.postDataJSON() as Record<string, unknown>,
      });
      if (shouldFailFirst) {
        shouldFailFirst = false;
        await route.fulfill({
          status: 503,
          contentType: 'application/json',
          body: JSON.stringify({ error: 'Temporary server failure' }),
        });
        return;
      }
      await route.continue();
    });

    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await expect.poll(() => capturedRequests.length).toBe(1);
    expect(capturedRequests[0].key).toBeTruthy();
    expect(capturedRequests[0].body).toEqual({
      expected_edit_version: 0,
      quantity: 2,
    });

    // After uncertain 503 failure, the quantity input is locked to the persisted attempt
    await expect(qtyInput).toBeDisabled();

    // Retry reuses the exact same Idempotency-Key and payload
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await expect.poll(() => capturedRequests.length).toBe(2);
    expect(capturedRequests[1].key).toBe(capturedRequests[0].key);
    expect(capturedRequests[1].body).toEqual(capturedRequests[0].body);

    // Modal closes after commit; anchor on the refetched order (the new 2x
    // line) so the superseded line's absence from the voided-items toggle is
    // asserted against post-refresh state, not the stale pre-edit order
    await expect(qtyInput).toBeHidden();
    await expect(page.getByText('2x', { exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: /voided item/i })).toHaveCount(0);
  });

  test('a rate-limited attempt keeps the saved record and its payload intact', async ({ page }) => {
    const ownerHeaders = {
      Authorization: `Bearer ${getE2eToken('e2e-owner', 'owner@flo.local', 'owner')}`,
    };
    const orderResponse = await page.request.post(`${BASE}/api/orders`, {
      headers: ownerHeaders,
      data: {
        type: 'takeaway',
        special_instructions: 'E2E edit 429 test',
        items: [{ product_id: 'e2e-product', quantity: 3 }],
      },
    });
    expect(orderResponse.status()).toBe(201);
    const order = (await orderResponse.json()).order as { id: number; order_number: string };

    await page.goto(`${BASE}/auth/login`);
    await page.locator('#email').fill('owner@flo.local');
    await page.locator('#password').fill(E2E_PASSWORD);
    await page.locator('button[type="submit"]').click();
    await page.waitForURL('**/pos/**', { timeout: 20000 });
    await setLanguage(page, 'en');

    await page.goto(`${BASE}/orders`);
    const masterRow = page.getByRole('button').filter({ hasText: `#${order.order_number}` });
    await expect(masterRow).toBeVisible();
    await masterRow.click();

    const editButton = page.getByTitle('Edit item').first();
    await expect(editButton).toBeVisible();
    await editButton.click();
    const qtyInput = page.locator('input[type="number"]');
    await expect(qtyInput).toBeVisible();
    await qtyInput.fill('1');

    const rejected = page.waitForResponse(
      (response) =>
        response.url().includes(`/api/orders/${order.id}/items/`) &&
        response.request().method() === 'PATCH',
    );
    await page.route(`**/api/orders/${order.id}/items/*/edit`, (route) => {
      if (route.request().method() !== 'PATCH') return route.continue();
      return route.fulfill({
        status: 429,
        contentType: 'application/json',
        body: JSON.stringify({ error: 'Too many requests' }),
      });
    });

    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await rejected;

    const savedBodies = await page.evaluate(() => {
      const storage = window.localStorage;
      const entries: Array<{ key: string; value: string }> = [];
      for (let i = 0; i < storage.length; i += 1) {
        const key = storage.key(i);
        if (key) entries.push({ key, value: storage.getItem(key) ?? '' });
      }
      return entries
        .filter((entry) => entry.key.startsWith('flo.orders.item-edit.attempt.v1:'))
        .map((entry) => JSON.parse(entry.value));
    });
    expect(savedBodies, 'the 429 response preserves exactly one saved attempt').toHaveLength(1);
    expect(savedBodies[0].body).toEqual({ expected_edit_version: 0, quantity: 1 });
    expect(savedBodies[0].path).toEqual(`/orders/${order.id}/items/${savedBodies[0].itemId}/edit`);
  });

  test('a definitive 409 rejection clears the saved attempt and refetches the order', async ({
    page,
  }) => {
    const ownerHeaders = {
      Authorization: `Bearer ${getE2eToken('e2e-owner', 'owner@flo.local', 'owner')}`,
    };
    const orderResponse = await page.request.post(`${BASE}/api/orders`, {
      headers: ownerHeaders,
      data: {
        type: 'takeaway',
        special_instructions: 'E2E edit conflict test',
        items: [{ product_id: 'e2e-product', quantity: 1 }],
      },
    });
    expect(orderResponse.status()).toBe(201);
    const order = (await orderResponse.json()).order as { id: number; order_number: string };

    await page.goto(`${BASE}/auth/login`);
    await page.locator('#email').fill('owner@flo.local');
    await page.locator('#password').fill(E2E_PASSWORD);
    await page.locator('button[type="submit"]').click();
    await page.waitForURL('**/pos/**', { timeout: 20000 });
    await setLanguage(page, 'en');

    await page.goto(`${BASE}/orders`);
    const masterRow = page.getByRole('button').filter({ hasText: `#${order.order_number}` });
    await expect(masterRow).toBeVisible();
    await masterRow.click();

    const editButton = page.getByTitle('Edit item').first();
    await expect(editButton).toBeVisible();
    await editButton.click();
    const qtyInput = page.locator('input[type="number"]');
    await expect(qtyInput).toBeVisible();
    await qtyInput.fill('2');

    await page.route(`**/api/orders/${order.id}/items/*/edit`, (route) => {
      if (route.request().method() !== 'PATCH') return route.continue();
      return route.fulfill({
        status: 409,
        contentType: 'application/json',
        body: JSON.stringify({ error: 'edit version conflict' }),
      });
    });

    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(qtyInput).toBeHidden({ timeout: 15000 });

    const remainingAttempts = await page.evaluate(() => {
      const storage = window.localStorage;
      const keys: string[] = [];
      for (let i = 0; i < storage.length; i += 1) {
        const key = storage.key(i);
        if (key) keys.push(key);
      }
      return keys.filter((key) => key.startsWith('flo.orders.item-edit.attempt.v1:'));
    });
    expect(remainingAttempts, 'a definitive conflict clears the matching record').toHaveLength(0);
  });

  test('a committed edit whose response was dropped stays resolvable after reload without auto-patching', async ({
    page,
  }) => {
    const ownerHeaders = {
      Authorization: `Bearer ${getE2eToken('e2e-owner', 'owner@flo.local', 'owner')}`,
    };
    const orderResponse = await page.request.post(`${BASE}/api/orders`, {
      headers: ownerHeaders,
      data: {
        type: 'takeaway',
        special_instructions: 'E2E edit recovery test',
        items: [{ product_id: 'e2e-product', quantity: 3 }],
      },
    });
    expect(orderResponse.status()).toBe(201);
    const order = (await orderResponse.json()).order as { id: number; order_number: string };

    await page.goto(`${BASE}/auth/login`);
    await page.locator('#email').fill('owner@flo.local');
    await page.locator('#password').fill(E2E_PASSWORD);
    await page.locator('button[type="submit"]').click();
    await page.waitForURL('**/pos/**', { timeout: 20000 });
    await setLanguage(page, 'en');

    await page.goto(`${BASE}/orders`);
    const masterRow = page.getByRole('button').filter({ hasText: `#${order.order_number}` });
    await expect(masterRow).toBeVisible();
    await masterRow.click();

    const editButton = page.getByTitle('Edit item').first();
    await expect(editButton).toBeVisible();
    await editButton.click();
    const qtyInput = page.locator('input[type="number"]');
    await expect(qtyInput).toBeVisible();
    await qtyInput.fill('2');

    // Forward a real commit through route.fetch() so the backend registers the
    // edit, then abort the browser response so the page sees an uncertain one.
    let forwardCalls = 0;
    await page.route(`**/api/orders/${order.id}/items/*/edit`, async (route) => {
      if (route.request().method() !== 'PATCH') return route.continue();
      forwardCalls += 1;
      const response = await route.fetch();
      await route.abort();
      void response;
    });

    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await expect.poll(() => forwardCalls).toBe(1);

    // The edit really reached the server before the response was dropped.
    const apiOrder = await page.request.get(`${BASE}/api/orders/${order.id}`, {
      headers: ownerHeaders,
    });
    expect(apiOrder.ok()).toBeTruthy();
    const committedItems = (await apiOrder.json()).order.items as {
      quantity: number;
      superseded?: boolean;
    }[];
    const activeCommitted = committedItems.filter((i) => !i.superseded);
    expect(activeCommitted.some((i) => i.quantity === 2)).toBe(true);

    await page.unroute(`**/api/orders/${order.id}/items/*/edit`);

    // Reload never replays a saved edit silently: opening the order with the
    // now-hidden original line still exposes the pending edit notice.
    let recoveryPatches = 0;
    await page.route(`**/api/orders/${order.id}/items/*/edit`, (route) => {
      if (route.request().method() === 'PATCH') recoveryPatches += 1;
      return route.continue();
    });

    // Return to a clean page state, then reload the orders screen.
    await page.goto(`${BASE}/pos`);
    await page.reload();
    await setLanguage(page, 'en');
    await page.goto(`${BASE}/orders`);
    await masterRow.click();

    await expect(page.getByRole('button', { name: 'Resolve pending edit' }).first()).toBeVisible({
      timeout: 15000,
    });
    expect(recoveryPatches, 'discovery alone never sends a PATCH').toBe(0);

    // Manual resolve replays the exact stored request (same key and body) and
    // then refreshes the loaded order to its latest state.
    const resolvedPatches: { key?: string; body: Record<string, unknown> }[] = [];
    await page.unroute(`**/api/orders/${order.id}/items/*/edit`);
    await page.route(`**/api/orders/${order.id}/items/*/edit`, async (route) => {
      if (route.request().method() === 'PATCH') {
        resolvedPatches.push({
          key: route.request().headers()['idempotency-key'],
          body: route.request().postDataJSON() as Record<string, unknown>,
        });
      }
      await route.continue();
    });

    await page.getByRole('button', { name: 'Resolve pending edit' }).first().click();
    await expect
      .poll(() => resolvedPatches.length, 'the resolve action sends one replayed PATCH')
      .toBeGreaterThanOrEqual(1);
    expect(resolvedPatches[0].key).toBeTruthy();
    expect(resolvedPatches[0].body).toEqual({ expected_edit_version: 0, quantity: 2 });

    // The notice clears and the reloaded order reflects the committed edit.
    await expect(page.getByText('2x', { exact: true })).toBeVisible({ timeout: 15000 });
    await expect(page.getByRole('button', { name: 'Resolve pending edit' })).toHaveCount(0);
  });

  for (const clearFails of [false, true]) {
    test(`manual recovery with a definitive 409 rejection reports a failed clear: ${clearFails}`, async ({
      page,
    }) => {
      const ownerHeaders = {
        Authorization: `Bearer ${getE2eToken('e2e-owner', 'owner@flo.local', 'owner')}`,
      };
      const orderResponse = await page.request.post(`${BASE}/api/orders`, {
        headers: ownerHeaders,
        data: {
          type: 'takeaway',
          special_instructions: 'E2E recovery 409 rejection test',
          items: [{ product_id: 'e2e-product', quantity: 3 }],
        },
      });
      expect(orderResponse.status()).toBe(201);
      const order = (await orderResponse.json()).order as { id: number; order_number: string };

      await page.goto(`${BASE}/auth/login`);
      await page.locator('#email').fill('owner@flo.local');
      await page.locator('#password').fill(E2E_PASSWORD);
      await page.locator('button[type="submit"]').click();
      await page.waitForURL('**/pos/**', { timeout: 20000 });
      await setLanguage(page, 'en');

      await page.goto(`${BASE}/orders`);
      const masterRow = page.getByRole('button').filter({ hasText: `#${order.order_number}` });
      await expect(masterRow).toBeVisible();
      await masterRow.click();

      const editButton = page.getByTitle('Edit item').first();
      await expect(editButton).toBeVisible();
      await editButton.click();
      const qtyInput = page.locator('input[type="number"]');
      await expect(qtyInput).toBeVisible();
      await qtyInput.fill('2');

      // Abort the response on edit to leave a saved attempt
      let aborted = false;
      await page.route(`**/api/orders/${order.id}/items/*/edit`, async (route) => {
        if (route.request().method() !== 'PATCH') return route.continue();
        await route.abort();
        aborted = true;
      });

      await page.getByRole('button', { name: 'Save', exact: true }).click();
      await expect.poll(() => aborted).toBe(true);
      await page.unroute(`**/api/orders/${order.id}/items/*/edit`);

      // Reload the orders screen to discover the saved attempt
      await page.goto(`${BASE}/pos`);
      await page.reload();
      await setLanguage(page, 'en');
      await page.goto(`${BASE}/orders`);
      await masterRow.click();

      const resolveBtn = page.getByRole('button', { name: 'Resolve pending edit' }).first();
      await expect(resolveBtn).toBeVisible({ timeout: 15000 });

      // Mock 409 conflict when clicking Resolve
      await page.route(`**/api/orders/${order.id}/items/*/edit`, (route) => {
        if (route.request().method() !== 'PATCH') return route.continue();
        return route.fulfill({
          status: 409,
          contentType: 'application/json',
          body: JSON.stringify({ error: 'edit version conflict' }),
        });
      });

      let failRefresh = true;
      await page.route(`**/api/orders/${order.id}`, (route) => {
        if (failRefresh && route.request().method() === 'GET') {
          return route.fulfill({ status: 503, json: { error: 'Temporarily unavailable' } });
        }
        return route.continue();
      });
      if (clearFails) {
        await page.evaluate(() => {
          const removeItem = Storage.prototype.removeItem;
          Storage.prototype.removeItem = function (key: string) {
            if (key.startsWith('flo.orders.item-edit.attempt.v1:'))
              throw new Error('Storage unavailable');
            return removeItem.call(this, key);
          };
        });
      }
      await resolveBtn.click();

      // Rejection notice is displayed and the attempt is cleared from localStorage
      const rejectionNotice = page.getByTestId('pending-item-edit-rejection');
      await expect(rejectionNotice).toBeVisible({ timeout: 15000 });
      await expect(rejectionNotice).toContainText('edit version conflict');
      const refreshWarning = page.getByTestId('pending-item-edit-refresh-failed');
      await expect(refreshWarning).toBeVisible();
      await expect(refreshWarning).toHaveText(/Failed to load order/);
      await expect(refreshWarning).not.toContainText('confirmed');

      const remainingAttempts = await page.evaluate(() => {
        const storage = window.localStorage;
        const keys: string[] = [];
        for (let i = 0; i < storage.length; i += 1) {
          const key = storage.key(i);
          if (key && key.startsWith('flo.orders.item-edit.attempt.v1:')) keys.push(key);
        }
        return keys;
      });
      expect(
        remainingAttempts,
        'only a successful clear removes the rejected attempt',
      ).toHaveLength(clearFails ? 1 : 0);
      if (clearFails)
        await expect(page.getByTestId('pending-item-edit-storage-warning')).toBeVisible();

      // Close button dismisses the rejection notice
      await rejectionNotice.getByRole('button', { name: 'Close' }).click();
      await expect(rejectionNotice).toBeHidden();
      await expect(refreshWarning).toBeVisible();
      failRefresh = false;
      await refreshWarning.getByRole('button', { name: 'Retry', exact: true }).click();
      await expect(refreshWarning).toBeHidden();
    });
  }

  for (const status of ['pending', 'preparing'] as const) {
    test(`card layout blocks ${status} item mutations until its saved edit is resolved`, async ({
      page,
    }) => {
      const order = await createTakeaway(page, `Card mutation gate ${status}`);
      await login(page, 'owner@flo.local');
      const originalLayout = await readOrdersLayout(page);
      try {
        await setOrdersLayout(page, 'cards');
        if (status === 'preparing') {
          const started = await page.request.patch(
            `${BASE}/api/kds/items/${order.items[0].id}/status`,
            {
              headers: {
                Authorization: `Bearer ${getE2eToken('e2e-owner', 'owner@flo.local', 'owner')}`,
              },
              data: { status },
            },
          );
          expect(started.ok()).toBeTruthy();
        }
        await page.goto(`${BASE}/orders`);
        const items = page.locator(`#order-items-${order.id}`);
        const mutation = items.getByTitle(status === 'pending' ? 'Remove item' : 'Void item', {
          exact: true,
        });
        await expect(mutation).toBeVisible();
        await seedOwnerItemEdit(page, order);
        await page.reload();
        await expect(
          items.getByRole('button', { name: 'Resolve pending edit', exact: true }),
        ).toBeVisible();
        await expect(mutation).toBeHidden();
        await page.evaluate(() => {
          const key = Object.keys(localStorage).find((key) =>
            key.startsWith('flo.orders.item-edit.attempt.v1:'),
          )!;
          localStorage.removeItem(key);
          window.dispatchEvent(new StorageEvent('storage', { key }));
        });
        await expect(mutation).toBeVisible();
      } finally {
        await setOrdersLayout(page, originalLayout);
      }
    });
  }

  for (const context of ['orders', 'table'] as const) {
    test(`a committed edit closes the stale ${context} view after identity changes`, async ({
      page,
    }) => {
      const headers = {
        Authorization: `Bearer ${getE2eToken('e2e-owner', 'owner@flo.local', 'owner')}`,
      };
      const cleanupRequest = await request.newContext();
      let originalBusiness: Record<string, unknown> | undefined;
      let tableId: string | undefined;
      const tableName = `Identity change ${context} ${Date.now()}`;
      let release!: () => void;
      const held = new Promise<void>((resolve) => {
        release = resolve;
      });
      let orderId: number | undefined;
      try {
        if (context === 'table') {
          const business = await page.request.get(`${BASE}/api/settings/business`, { headers });
          expect(business.ok()).toBeTruthy();
          originalBusiness = await business.json();
          const settings = await page.request.put(`${BASE}/api/settings/business`, {
            headers,
            data: { ...originalBusiness, billing_type: 'postpaid', tables_required: true },
          });
          expect(settings.ok()).toBeTruthy();
          const table = await page.request.post(`${BASE}/api/tables`, {
            headers,
            data: { number: tableName },
          });
          expect(table.ok()).toBeTruthy();
          tableId = (await table.json()).table.id;
        }
        const created = await page.request.post(`${BASE}/api/orders`, {
          headers,
          data: {
            type: context === 'table' ? 'dine_in' : 'takeaway',
            ...(tableId !== undefined ? { table_id: tableId } : {}),
            items: [{ product_id: 'e2e-product', quantity: 1 }],
          },
        });
        expect(created.status()).toBe(201);
        const order = (await created.json()).order;
        orderId = order.id;
        await login(page, 'owner@flo.local');
        if (context === 'orders') {
          await page.goto(`${BASE}/orders`);
          await page
            .getByRole('button')
            .filter({ hasText: `#${order.order_number}` })
            .click();
        } else {
          await page.getByRole('button', { name: /Select Table|Table: / }).click();
          await page.getByRole('button').filter({ hasText: tableName }).click();
          await expect(
            page.getByText('Previous Items (already ordered)', { exact: true }),
          ).toBeVisible();
        }
        await page.getByTitle('Edit item', { exact: true }).first().click();
        await page.getByRole('spinbutton', { name: 'New quantity', exact: true }).fill('2');
        let committed!: () => void;
        const committedResponse = new Promise<void>((resolve) => {
          committed = resolve;
        });
        await page.route(`**/api/orders/${order.id}/items/*/edit`, async (route) => {
          const response = await route.fetch();
          expect(response.ok()).toBeTruthy();
          committed();
          await held;
          return route.fulfill({ response });
        });
        await page.getByRole('button', { name: 'Save', exact: true }).click();
        await committedResponse;
        await page.route('**/api/auth/me', async (route) => {
          const response = await route.fetch();
          const data = await response.json();
          data.user = { ...data.user, id: 'switched-actor', name: 'Switched actor' };
          return route.fulfill({ response, json: data });
        });
        await page.evaluate(() => window.dispatchEvent(new Event('focus')));
        await expect(page.getByTestId('status-bar-cashier-name')).toHaveText('Switched actor');
        let listRefreshes = 0;
        let oldOrderReads = 0;
        page.on('request', (request) => {
          if (request.method() !== 'GET') return;
          const path = new URL(request.url()).pathname;
          if (path === (context === 'orders' ? '/api/orders' : '/api/tables')) listRefreshes += 1;
          if (path === `/api/orders/${order.id}`) oldOrderReads += 1;
        });
        release();
        await expect(page.getByRole('heading', { name: 'Edit E2E Coffee' })).toBeHidden();
        await expect(page.getByRole('button', { name: 'Save', exact: true })).toBeHidden();
        await expect.poll(() => listRefreshes).toBeGreaterThan(0);
        if (context === 'table') {
          await expect(
            page.getByText('Previous Items (already ordered)', { exact: true }),
          ).toBeHidden();
          expect(oldOrderReads, 'identity-change cleanup cannot reload the previous checkout').toBe(
            0,
          );
        }
      } finally {
        release();
        try {
          if (originalBusiness) {
            const restored = await cleanupRequest.put(`${BASE}/api/settings/business`, {
              headers,
              data: originalBusiness,
            });
            expect(restored.ok()).toBeTruthy();
          }
          if (tableId !== undefined && orderId !== undefined) {
            const cancelled = await cleanupRequest.patch(`${BASE}/api/orders/${orderId}/status`, {
              headers,
              data: { status: 'cancelled' },
            });
            expect(cancelled.ok()).toBeTruthy();
          }
        } finally {
          await cleanupRequest.dispose();
        }
      }
    });
  }

  test('queued recovery does not send after item-edit permission is revoked', async ({ page }) => {
    const ownerHeaders = {
      Authorization: `Bearer ${getE2eToken('e2e-owner', 'owner@flo.local', 'owner')}`,
    };
    const response = await page.request.post(`${BASE}/api/orders`, {
      headers: ownerHeaders,
      data: { type: 'takeaway', items: [{ product_id: 'e2e-product', quantity: 3 }] },
    });
    expect(response.status()).toBe(201);
    const order = (await response.json()).order;
    await page.goto(`${BASE}/auth/login`);
    await page.locator('#email').fill('owner@flo.local');
    await page.locator('#password').fill(E2E_PASSWORD);
    await page.locator('button[type="submit"]').click();
    await page.waitForURL('**/pos/**', { timeout: 20000 });
    await setLanguage(page, 'en');
    const itemId = order.items[0].id as number;
    const key = await page.evaluate(
      ({ orderId, itemId }) => {
        const tenantId = JSON.parse(localStorage.getItem('tenant')!).id;
        const key = `flo.orders.item-edit.attempt.v1:${tenantId}:e2e-owner:${orderId}:${itemId}`;
        localStorage.setItem(
          key,
          JSON.stringify({
            mode: 'quantity',
            path: `/orders/${orderId}/items/${itemId}/edit`,
            orderId,
            itemId,
            actorId: 'e2e-owner',
            tenantId,
            idempotencyKey: crypto.randomUUID(),
            createdAt: new Date().toISOString(),
            body: { expected_edit_version: 0, quantity: 2 },
          }),
        );
        return key;
      },
      { orderId: order.id, itemId },
    );
    await page.goto(`${BASE}/orders`);
    await page
      .getByRole('button')
      .filter({ hasText: `#${order.order_number}` })
      .click();
    const resolve = page.getByRole('button', { name: 'Resolve pending edit', exact: true });
    await expect(resolve).toBeVisible();
    let patchCount = 0;
    await page.route(`**/api/orders/${order.id}/items/${itemId}/edit`, (route) => {
      patchCount += 1;
      return route.fulfill({ status: 503, json: { error: 'Must not dispatch' } });
    });
    await page.evaluate(async (key) => {
      await new Promise<void>((ready) => {
        void navigator.locks.request(
          key,
          () =>
            new Promise<void>((release) => {
              (window as Window & { releaseRecoveryLock?: () => void }).releaseRecoveryLock =
                release;
              ready();
            }),
        );
      });
    }, key);
    try {
      await resolve.click();
      await expect
        .poll(() => page.evaluate(async () => (await navigator.locks.query()).pending?.length ?? 0))
        .toBeGreaterThan(0);
      await page.route('**/api/auth/me', async (route) => {
        const original = await route.fetch();
        const data = await original.json();
        for (const tenant of data.tenants) {
          expect(Array.isArray(tenant.permission_ids)).toBe(true);
          tenant.permission_ids = tenant.permission_ids.filter(
            (id: string) => id !== 'orders.item.edit',
          );
        }
        return route.fulfill({ response: original, json: data });
      });
      await page.evaluate(() => window.dispatchEvent(new Event('focus')));
      await expect(
        page.getByRole('button', { name: 'Resolving edit...', exact: true }),
      ).toBeHidden();
      await page.evaluate(() =>
        (window as Window & { releaseRecoveryLock?: () => void }).releaseRecoveryLock?.(),
      );
      await expect
        .poll(() =>
          page.evaluate(async () => {
            const locks = await navigator.locks.query();
            return (locks.pending?.length ?? 0) + (locks.held?.length ?? 0);
          }),
        )
        .toBe(0);
      expect(patchCount, 'revoked permission aborts the queued replay before HTTP dispatch').toBe(
        0,
      );
      expect(await page.evaluate((key) => localStorage.getItem(key), key)).not.toBeNull();
    } finally {
      await page.evaluate(() =>
        (window as Window & { releaseRecoveryLock?: () => void }).releaseRecoveryLock?.(),
      );
    }
  });

  test('a committed recovery whose current-order refresh fails keeps the refresh retry visible', async ({
    page,
  }) => {
    const ownerHeaders = {
      Authorization: `Bearer ${getE2eToken('e2e-owner', 'owner@flo.local', 'owner')}`,
    };
    const orderResponse = await page.request.post(`${BASE}/api/orders`, {
      headers: ownerHeaders,
      data: {
        type: 'takeaway',
        special_instructions: 'E2E recovery refresh fail test',
        items: [{ product_id: 'e2e-product', quantity: 3 }],
      },
    });
    expect(orderResponse.status()).toBe(201);
    const order = (await orderResponse.json()).order as { id: number; order_number: string };

    await page.goto(`${BASE}/auth/login`);
    await page.locator('#email').fill('owner@flo.local');
    await page.locator('#password').fill(E2E_PASSWORD);
    await page.locator('button[type="submit"]').click();
    await page.waitForURL('**/pos/**', { timeout: 20000 });
    await setLanguage(page, 'en');

    await page.goto(`${BASE}/orders`);
    const masterRow = page.getByRole('button').filter({ hasText: `#${order.order_number}` });
    await expect(masterRow).toBeVisible();
    await masterRow.click();

    const editButton = page.getByTitle('Edit item').first();
    await expect(editButton).toBeVisible();
    await editButton.click();
    const qtyInput = page.locator('input[type="number"]');
    await expect(qtyInput).toBeVisible();
    await qtyInput.fill('2');

    // Forward the real commit then abort so the attempt stays in storage
    let committed = false;
    await page.route(`**/api/orders/${order.id}/items/*/edit`, async (route) => {
      if (route.request().method() !== 'PATCH') return route.continue();
      const res = await route.fetch();
      await route.abort();
      void res;
      committed = true;
    });

    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await expect.poll(() => committed).toBe(true);
    await page.unroute(`**/api/orders/${order.id}/items/*/edit`);

    // Reload the orders screen
    await page.goto(`${BASE}/pos`);
    await page.reload();
    await setLanguage(page, 'en');
    await page.goto(`${BASE}/orders`);
    await masterRow.click();

    const resolveBtn = page.getByRole('button', { name: 'Resolve pending edit' }).first();
    await expect(resolveBtn).toBeVisible({ timeout: 15000 });
    await expect(page.getByTestId('pending-order-item-edits').first()).toContainText(
      'Pending item edit (E2E Coffee)',
    );

    // Mock GET order refresh to fail
    let failGet = true;
    await page.route(`**/api/orders/${order.id}`, (route) => {
      if (failGet && route.request().method() === 'GET') {
        return route.fulfill({ status: 500, body: 'Refresh Failed' });
      }
      return route.continue();
    });

    await resolveBtn.click();

    // The refresh warning and retry button appear
    const refreshWarning = page.getByTestId('pending-item-edit-refresh-failed');
    await expect(refreshWarning).toBeVisible({ timeout: 15000 });
    await expect(refreshWarning).toContainText('The edit was confirmed');
    const retryBtn = page.getByTestId('retry-refresh-button');
    await expect(retryBtn).toBeVisible();

    // The attempt is cleared from localStorage despite the refresh failure
    const remainingAttempts = await page.evaluate(() => {
      const storage = window.localStorage;
      const keys: string[] = [];
      for (let i = 0; i < storage.length; i += 1) {
        const key = storage.key(i);
        if (key && key.startsWith('flo.orders.item-edit.attempt.v1:')) keys.push(key);
      }
      return keys;
    });
    expect(remainingAttempts, 'the committed edit is cleared from local storage').toHaveLength(0);

    // Unblock GET and click Retry
    failGet = false;
    await retryBtn.click();
    await expect(refreshWarning).toBeHidden({ timeout: 15000 });
  });

  test('an uncertainless 403 keeps the saved attempt so a permitted reveal can resolve it', async ({
    page,
  }) => {
    const ownerHeaders = {
      Authorization: `Bearer ${getE2eToken('e2e-owner', 'owner@flo.local', 'owner')}`,
    };
    const orderResponse = await page.request.post(`${BASE}/api/orders`, {
      headers: ownerHeaders,
      data: {
        type: 'takeaway',
        special_instructions: 'E2E edit 403 test',
        items: [{ product_id: 'e2e-product', quantity: 3 }],
      },
    });
    expect(orderResponse.status()).toBe(201);
    const order = (await orderResponse.json()).order as { id: number; order_number: string };

    await page.goto(`${BASE}/auth/login`);
    await page.locator('#email').fill('owner@flo.local');
    await page.locator('#password').fill(E2E_PASSWORD);
    await page.locator('button[type="submit"]').click();
    await page.waitForURL('**/pos/**', { timeout: 20000 });
    await setLanguage(page, 'en');

    await page.goto(`${BASE}/orders`);
    const masterRow = page.getByRole('button').filter({ hasText: `#${order.order_number}` });
    await expect(masterRow).toBeVisible();
    await masterRow.click();

    const editButton = page.getByTitle('Edit item').first();
    await expect(editButton).toBeVisible();
    await editButton.click();
    const qtyInput = page.locator('input[type="number"]');
    await expect(qtyInput).toBeVisible();
    await qtyInput.fill('1');

    const rejected = page.waitForResponse(
      (response) =>
        response.url().includes(`/api/orders/${order.id}/items/`) &&
        response.request().method() === 'PATCH',
    );
    await page.route(`**/api/orders/${order.id}/items/*/edit`, (route) => {
      if (route.request().method() !== 'PATCH') return route.continue();
      return route.fulfill({
        status: 403,
        contentType: 'application/json',
        body: JSON.stringify({ error: 'Forbidden' }),
      });
    });

    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await rejected;

    // A 403 cannot establish whether an earlier attempt committed, so the
    // saved record must survive for the same actor's next attempt.
    const survivingAttempt = await page.evaluate(() => {
      const storage = window.localStorage;
      const keys: string[] = [];
      for (let i = 0; i < storage.length; i += 1) {
        const key = storage.key(i);
        if (key) keys.push(key);
      }
      return keys.filter((key) => key.startsWith('flo.orders.item-edit.attempt.v1:'));
    });
    expect(survivingAttempt, 'the 403 response preserves the saved attempt').toHaveLength(1);
  });
  test('a started item says increases and decreases are allowed while replacement stays blocked', async ({
    page,
  }) => {
    const ownerHeaders = {
      Authorization: `Bearer ${getE2eToken('e2e-owner', 'owner@flo.local', 'owner')}`,
    };
    const orderResponse = await page.request.post(`${BASE}/api/orders`, {
      headers: ownerHeaders,
      data: {
        type: 'takeaway',
        special_instructions: 'E2E kitchen hint test',
        items: [{ product_id: 'e2e-product', quantity: 2 }],
      },
    });
    expect(orderResponse.status()).toBe(201);
    const order = (await orderResponse.json()).order as {
      id: number;
      order_number: string;
      items: { id: number }[];
    };
    const started = await page.request.patch(`${BASE}/api/kds/items/${order.items[0].id}/status`, {
      headers: ownerHeaders,
      data: { status: 'preparing' },
    });
    expect(started.ok(), 'the fixture item is sent to the kitchen').toBeTruthy();

    await page.goto(`${BASE}/auth/login`);
    await page.locator('#email').fill('owner@flo.local');
    await page.locator('#password').fill(E2E_PASSWORD);
    await page.locator('button[type="submit"]').click();
    await page.waitForURL('**/pos/**', { timeout: 20000 });
    await setLanguage(page, 'en');

    await page.goto(`${BASE}/orders`);
    const masterRow = page.getByRole('button').filter({ hasText: `#${order.order_number}` });
    await expect(masterRow).toBeVisible();
    await masterRow.click();

    await page.getByTitle('Edit item').first().click();

    // The hint matches what the backend actually permits.
    await expect(
      page.getByText(
        'Preparation has started. You can increase or reduce the quantity. Replacing the product is unavailable.',
      ),
    ).toBeVisible();
    await expect(page.getByRole('button', { name: 'Replace item' })).toBeDisabled();

    // A quantity reduction on a started item needs the waste reason.
    const qtyInput = page.locator('input[type="number"]');
    await qtyInput.fill('1');
    await expect(page.getByText('Waste reason (required)')).toBeVisible();
    await expect(page.getByPlaceholder('Reason for kitchen waste')).toBeVisible();

    // Increasing keeps the reason optional.
    await qtyInput.fill('3');
    await expect(page.getByText('Waste reason (required)')).toBeHidden();
  });
});

test.describe('owner order item editing on an online platform quotes platform prices', () => {
  const headers = () => ({
    Authorization: `Bearer ${getE2eToken('e2e-owner', 'owner@flo.local', 'owner')}`,
  });

  test('the replacement customizer and selected preview quote the variant online price', async ({
    page,
  }) => {
    const variantName = 'LatteLarge';
    const productResponse = await page.request.post(`${BASE}/api/products`, {
      headers: headers(),
      data: {
        name: 'E2E Online Latte',
        price: 100,
        tax_type: 'none',
        variants: [{ name: variantName, price: 100, online_price: 140 }],
      },
    });
    expect(productResponse.status(), 'fixture product created').toBe(201);
    const fixture = (await productResponse.json()).product as {
      id: string;
      variants: { id: string }[];
    };
    const variantId = fixture.variants[0].id;

    // The suite shares one disposable database: remove the test-owned product afterwards.
    // Later spec files see only the seeded menu cards on the POS grid.
    try {
      const orderResponse = await page.request.post(`${BASE}/api/orders`, {
        headers: headers(),
        data: {
          type: 'takeaway',
          online_platform: 'grab',
          special_instructions: 'E2E online pricing test',
          items: [
            { product_id: 'e2e-product', quantity: 1 },
            { product_id: fixture.id, variant_id: variantId, quantity: 1 },
          ],
        },
      });
      expect(orderResponse.status(), 'online order created').toBe(201);
      const order = (await orderResponse.json()).order as { id: number; order_number: string };

      await page.goto(`${BASE}/auth/login`);
      await page.locator('#email').fill('owner@flo.local');
      await page.locator('#password').fill(E2E_PASSWORD);
      await page.locator('button[type="submit"]').click();
      await page.waitForURL('**/pos/**', { timeout: 20000 });
      await setLanguage(page, 'en');

      await page.goto(`${BASE}/orders`);
      const masterRow = page.getByRole('button').filter({ hasText: `#${order.order_number}` });
      await expect(masterRow).toBeVisible();
      await masterRow.click();

      // Identify the latte line by its product name inside the detail pane.
      const latteRow = page
        .getByTestId('orders-detail-panel')
        .locator('div')
        .filter({ hasText: 'E2E Online Latte' })
        .getByTitle('Edit item')
        .first();
      await expect(latteRow).toBeVisible();
      await latteRow.click();

      await page.getByRole('button', { name: 'Replace item' }).click();
      const search = page.getByPlaceholder('Search products');
      await expect(search).toBeVisible();
      await search.fill('E2E Online Latte');
      const match = page.locator('button').filter({ hasText: 'E2E Online Latte' }).last();
      await expect(match).toBeVisible();
      await match.click();

      // The customizer quotes the platform price for the order's platform.
      const customizerHeading = page.getByRole('heading', { name: 'E2E Online Latte' });
      await expect(customizerHeading).toBeVisible();
      const quotedPrice = customizerHeading.locator('xpath=following-sibling::p');
      await expect(quotedPrice).toBeVisible();
      await expect(quotedPrice, 'customizer (AddonModal) shows the online price').toContainText(
        '140',
      );

      // Confirm the customizer; the selected replacement preview also quotes the
      // platform price basis, not the counter price.
      await page.getByRole('button', { name: /Save changes/ }).click();
      const preview = page
        .locator('div.rounded-lg.border.p-3')
        .filter({ hasText: 'E2E Online Latte' });
      await expect(preview).toBeVisible();
      await expect(preview, 'selected replacement preview shows the online price').toContainText(
        '140',
      );
    } finally {
      await page.request.delete(`${BASE}/api/products/${fixture.id}`, {
        headers: headers(),
      });
    }
  });
});

test('payment correction waits for fresh eligibility and preserves mixed line indices', async ({
  page,
}) => {
  const order = await createTakeaway(page, 'Correction eligibility');
  await login(page, 'owner@flo.local');
  const bill = {
    id: 987654,
    bill_number: 'ELIGIBILITY',
    order_id: order.id,
    total: 64.2,
    payment_status: 'paid',
    paid_amount: 64.2,
    balance: 0,
    payment_details: [
      { method: 'wallet', amount: 30 },
      { method: 'cash', amount: 34.2 },
    ],
    payment_method_correction: {
      correctable: true,
      reason: null,
      lines: [
        { index: 0, correctable: false, reason: 'wallet_method_immutable' },
        { index: 1, correctable: true, reason: null },
      ],
    },
  };
  await page.route('**/api/orders**', async (route) => {
    const req = route.request();
    if (req.method() !== 'GET') return route.continue();
    const response = await route.fetch();
    if (!response.ok()) return route.fulfill({ response });
    const body = await response.json();
    const attachBill = (candidate: { id: number; bill?: unknown; bills?: unknown[] }) => {
      if (candidate?.id === order.id) {
        candidate.bill = bill;
        candidate.bills = [bill];
      }
    };
    if (body.order) attachBill(body.order);
    if (Array.isArray(body.orders)) body.orders.forEach(attachBill);
    await route.fulfill({ response, json: body });
  });
  let releaseBill!: () => void;
  let billRequested!: () => void;
  const billGate = new Promise<void>((resolve) => {
    releaseBill = resolve;
  });
  const requested = new Promise<void>((resolve) => {
    billRequested = resolve;
  });
  let billReads = 0;
  await page.route(`**/api/bills/${bill.id}`, async (route) => {
    billReads += 1;
    billRequested();
    await billGate;
    const currentBill =
      billReads === 1
        ? bill
        : {
            ...bill,
            payment_method_correction: {
              correctable: false,
              reason: 'shift_closed',
              lines: [
                { index: 0, correctable: false, reason: 'shift_closed' },
                { index: 1, correctable: false, reason: 'shift_closed' },
              ],
            },
          };
    await route.fulfill({ json: { bill: currentBill } });
  });
  let correctionPath = '';
  await page.route(`**/api/bills/${bill.id}/payments/*/method`, (route) => {
    correctionPath = new URL(route.request().url()).pathname;
    return route.fulfill({ status: 409, json: { error: 'Shift closed', reason: 'shift_closed' } });
  });
  await page.route('**/api/settings/card_transaction_id_required', (route) =>
    route.fulfill({ json: { setting: { value: 'false' } } }),
  );
  await page.route('**/api/staff/approvers', (route) =>
    route.fulfill({
      json: {
        approvers: [{ id: 'e2e-owner', name: 'Owner', role: 'owner', is_active: 1, has_pin: true }],
      },
    }),
  );
  try {
    await page.goto(`${BASE}/orders`);
    await page
      .getByRole('button')
      .filter({ hasText: `#${order.order_number}` })
      .click();
    await page.getByTestId('correct-payment-method-button').click();
    await requested;
    await expect(page.getByTestId('correct-payment-pin-input')).toBeDisabled();
    await expect(page.getByTestId('correct-payment-submit-button')).toBeDisabled();
    releaseBill();
    await expect(page.locator('#correctPaymentLineSelect')).toHaveValue('1');
    await expect(page.locator('#correctPaymentLineSelect option[value="0"]')).toBeDisabled();
    await expect(page.getByTestId('correct-payment-pin-input')).toBeEnabled();
    await page.getByTestId('correct-payment-pin-input').fill('1234');
    await page.getByTestId('correct-payment-submit-button').click();
    await expect.poll(() => correctionPath).toBe(`/api/bills/${bill.id}/payments/1/method`);
    await expect(page.getByText('Shift closed', { exact: true })).toBeVisible();
    await expect(page.getByTestId('correct-payment-pin-input')).toBeDisabled();
    await expect(page.getByTestId('correct-payment-submit-button')).toBeDisabled();
    await expect.poll(() => billReads).toBe(2);
  } finally {
    releaseBill();
  }
});

test('shiftless paid order allows payment correction and closed-shift order hides footer button with single-reason menu copy', async ({
  page,
}) => {
  const auth = () => ({
    Authorization: `Bearer ${getE2eToken('e2e-owner', 'owner@flo.local', 'owner')}`,
  });

  // Ensure no cash shift is open before creating the shiftless paid order
  const currentRes = await page.request.get(`${BASE}/api/cash-sessions/current`, {
    headers: auth(),
  });
  expect(currentRes.ok()).toBeTruthy();
  const currentBody = await currentRes.json();
  const activeSession = currentBody?.session ?? (currentBody?.id ? currentBody : null);
  if (activeSession?.id) {
    const closeExisting = await page.request.post(
      `${BASE}/api/cash-sessions/${activeSession.id}/close`,
      {
        headers: auth(),
        data: { counted_cash_cents: activeSession.expected_cash_cents ?? 0 },
      },
    );
    expect(closeExisting.ok()).toBeTruthy();
  }

  // Provision owner PIN for payment method correction approval
  const setPinRes = await page.request.put(`${BASE}/api/staff/e2e-owner`, {
    headers: auth(),
    data: { pin: '1234' },
  });
  expect(setPinRes.ok()).toBeTruthy();

  try {
    // 1. Shiftless paid order (card, cash_session_id = 0)
    const shiftlessOrder = await createTakeaway(page, 'Shiftless payment correction E2E');
    const shiftlessBillRes = await page.request.post(`${BASE}/api/bills/generate`, {
      headers: auth(),
      data: { order_id: shiftlessOrder.id },
    });
    expect(shiftlessBillRes.ok()).toBeTruthy();
    const { bill: shiftlessBill } = await shiftlessBillRes.json();
    const payShiftlessRes = await page.request.post(
      `${BASE}/api/bills/${shiftlessBill.id}/payment`,
      {
        headers: auth(),
        data: { method: 'card', amount: null, transaction_id: 'TX-E2E-SHIFTLESS-01' },
      },
    );
    expect(payShiftlessRes.ok()).toBeTruthy();
    const paidShiftless = (await payShiftlessRes.json()).bill;
    expect(paidShiftless.payment_details[0].cash_session_id).toBe(0);

    // 2. Closed-shift paid order
    const openShiftRes = await page.request.post(`${BASE}/api/cash-sessions/open`, {
      headers: auth(),
      data: { opening_float_cents: 0 },
    });
    expect(openShiftRes.ok()).toBeTruthy();
    const openedShift = await openShiftRes.json();
    const closedShiftOrder = await createTakeaway(page, 'Closed-shift payment correction E2E');
    const closedShiftBillRes = await page.request.post(`${BASE}/api/bills/generate`, {
      headers: auth(),
      data: { order_id: closedShiftOrder.id },
    });
    expect(closedShiftBillRes.ok()).toBeTruthy();
    const { bill: closedShiftBill } = await closedShiftBillRes.json();
    const payClosedShiftRes = await page.request.post(
      `${BASE}/api/bills/${closedShiftBill.id}/payment`,
      {
        headers: auth(),
        data: { method: 'cash', amount: null },
      },
    );
    expect(payClosedShiftRes.ok()).toBeTruthy();
    const closeShiftRes = await page.request.post(
      `${BASE}/api/cash-sessions/${openedShift.id}/close`,
      {
        headers: auth(),
        data: { counted_cash_cents: Math.round(Number(closedShiftBill.total) * 100) },
      },
    );
    expect(closeShiftRes.ok()).toBeTruthy();

    const pinUsersFetched = page
      .waitForResponse((res) => res.url().includes('/api/auth/pin-users'), { timeout: 5_000 })
      .catch(() => null);
    await page.goto(`${BASE}/auth/login`);
    await pinUsersFetched;
    const passwordTab = page.getByTestId('signin-mode-password');
    if (await passwordTab.isVisible()) {
      await passwordTab.click();
    }
    await page.locator('#email').fill('owner@flo.local');
    await page.locator('#password').fill(E2E_PASSWORD);
    await page.locator('button[type="submit"]').click();
    await page.waitForURL('**/pos/**', { timeout: 20000 });
    await setLanguage(page, 'en');
    await page.goto(`${BASE}/orders`);

    // Verify shiftless paid order exposes working Correct payment method button
    await page
      .getByRole('button')
      .filter({ hasText: `#${shiftlessOrder.order_number}` })
      .click();
    const detailPanel = page.getByTestId('orders-detail-panel');
    await expect(detailPanel.getByTestId('correct-payment-method-button')).toBeVisible();
    await expect(detailPanel.getByTestId('correct-payment-method-button')).toBeEnabled();
    await detailPanel.getByTestId('correct-payment-method-button').click();

    await expect(page.getByTestId('correct-payment-method-modal')).toBeVisible();
    await page.getByTestId('correct-payment-method-select').selectOption('cash');
    await page.getByTestId('correct-payment-pin-input').fill('1234');
    await page.getByTestId('correct-payment-submit-button').click();
    await expect(page.getByTestId('correct-payment-method-modal')).toBeHidden();

    // Confirm persisted method switched to cash
    const updatedShiftlessRes = await page.request.get(`${BASE}/api/bills/${shiftlessBill.id}`, {
      headers: auth(),
    });
    expect(updatedShiftlessRes.ok()).toBeTruthy();
    const updatedShiftless = (await updatedShiftlessRes.json()).bill;
    expect(updatedShiftless.payment_details[0].method).toBe('cash');
    expect(updatedShiftless.payment_details[0].cash_session_id).toBe(0);

    // Verify closed-shift paid order hides footer button and shows concise single-reason in overflow menu
    await page
      .getByRole('button')
      .filter({ hasText: `#${closedShiftOrder.order_number}` })
      .click();
    await expect(detailPanel.getByTestId('correct-payment-method-button')).toHaveCount(0);
    await expect(detailPanel).not.toContainText('Unavailable: check refunds');

    // Open the overflow menu (second button in the header actions, right after the Print icon button)
    const overflowTrigger = detailPanel.locator('button[aria-haspopup="menu"]');
    await overflowTrigger.click();
    const menuItem = page.getByTestId('correct-payment-method-menu-item');
    await expect(menuItem).toBeVisible();
    await expect(menuItem).toHaveAttribute('aria-disabled', 'true');
    await expect(menuItem).toContainText('Cash shift is closed');
  } finally {
    await page.request.put(`${BASE}/api/staff/e2e-owner`, {
      headers: auth(),
      data: { pin: null },
    });
  }
});

test('post-checkout completion banner supports Print, Next Order, and View in Completed in split layout', async ({
  page,
}) => {
  const auth = () => ({
    Authorization: `Bearer ${getE2eToken('e2e-owner', 'owner@flo.local', 'owner')}`,
  });

  // Create two takeaway orders that settle immediately upon full payment (no KDS hold).
  const firstOrder = await createTakeaway(page, 'Post-pay transition primary');
  const secondOrder = await createTakeaway(page, 'Post-pay transition next');

  await login(page, 'owner@flo.local');
  await page.goto(`${BASE}/orders`);

  const firstRow = page.getByRole('button').filter({ hasText: `#${firstOrder.order_number}` });
  const secondRow = page.getByRole('button').filter({ hasText: `#${secondOrder.order_number}` });
  await expect(firstRow).toBeVisible();
  await expect(secondRow).toBeVisible();

  await firstRow.click();
  const detailPanel = page.getByTestId('orders-detail-panel');
  await expect(detailPanel.getByText(`#${firstOrder.order_number}`)).toBeVisible();

  // Checkout and pay the first order in full via PaymentModal.
  await detailPanel.getByRole('button', { name: /Checkout|Take Payment/ }).click();
  const modal = page.locator('.fixed.inset-0').last();
  await expect(modal).toBeVisible();
  await modal.getByRole('button', { name: /^Cash/ }).click();
  await modal.getByRole('button', { name: /^(Confirm Payment|Pay\s)/ }).click();
  const modalDone = modal.getByRole('button', { name: 'Done', exact: true });
  await expect(modalDone).toBeVisible({ timeout: 20_000 });
  await modalDone.click();

  // Emerald completion banner replaces the amber displacement banner and keeps receipt actions live.
  const settledBanner = detailPanel.getByTestId('order-settled-banner');
  await expect(settledBanner).toBeVisible({ timeout: 15_000 });
  await expect(settledBanner).toContainText('Payment complete');
  await expect(detailPanel.getByText('This order is no longer in the current list.')).toHaveCount(
    0,
  );

  // Clicking Print -> Confirm Print on the just-paid snapshot resolves the bill instead of "Bill not found".
  const printBtn = detailPanel.getByRole('button', { name: /^(Print|Reprint)$/ }).last();
  await expect(printBtn).toBeVisible();
  await printBtn.click();
  const confirmPrintHeading = page.getByRole('heading', { name: /Print Receipt|Reprint Receipt/ });
  await expect(confirmPrintHeading).toBeVisible();
  const billReadPromise = page.waitForResponse(
    (res) =>
      res.request().method() === 'GET' && /^\/api\/bills\/\d+$/.test(new URL(res.url()).pathname),
  );
  await page.getByRole('button', { name: /Confirm Print|Confirm Reprint/ }).click();
  expect((await billReadPromise).ok()).toBeTruthy();
  await expect(page.getByText('Bill not found')).toHaveCount(0);

  // 1-tap Next Order advances directly to an active order and clears the completion banner.
  await detailPanel.getByTestId('next-active-order-button').click();
  await expect(settledBanner).toHaveCount(0);
  await expect(detailPanel.getByText(`#${firstOrder.order_number}`)).toHaveCount(0);

  // Also verify View in Completed carries the settled order straight into the Completed tab.
  await page
    .getByRole('button')
    .filter({ hasText: `#${secondOrder.order_number}` })
    .click();
  await expect(detailPanel.getByText(`#${secondOrder.order_number}`)).toBeVisible();
  await detailPanel.getByRole('button', { name: /Checkout|Take Payment/ }).click();
  const modal2 = page.locator('.fixed.inset-0').last();
  await expect(modal2).toBeVisible();
  await modal2.getByRole('button', { name: /^Cash/ }).click();
  await modal2.getByRole('button', { name: /^(Confirm Payment|Pay\s)/ }).click();
  const modal2Done = modal2.getByRole('button', { name: 'Done', exact: true });
  await expect(modal2Done).toBeVisible({ timeout: 20_000 });
  await modal2Done.click();

  await expect(detailPanel.getByTestId('order-settled-banner')).toBeVisible({ timeout: 15_000 });
  await detailPanel.getByTestId('view-in-completed-button').click();
  await expect(page.getByRole('button', { name: 'Completed', exact: true })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await expect(detailPanel.getByText(`#${secondOrder.order_number}`)).toBeVisible();

  // A printer left by another spec can fail this print. The toast stays while the pointer is on it.
  await page.mouse.move(0, 0);
  // Cross-status search fallback: searching a paid order while on Unpaid offers "Show matching orders in All".
  await page.getByRole('button', { name: 'Unpaid', exact: true }).click();
  const searchInput = page.getByPlaceholder('Search by order number, name, or phone…');
  await searchInput.fill(firstOrder.order_number);
  const fallbackButton = page.getByTestId('orders-search-all-fallback');
  await expect(fallbackButton).toBeVisible({ timeout: 15_000 });
  await expect(page.getByText('No matching orders in Unpaid.')).toBeVisible();
  await fallbackButton.click();
  await expect(page.getByRole('button', { name: 'All', exact: true })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await expect(
    page
      .getByRole('button')
      .filter({ hasText: `#${firstOrder.order_number}` })
      .first(),
  ).toBeVisible();
  await expect(detailPanel.getByText(`#${firstOrder.order_number}`)).toBeVisible();

  // Confirm orders remain settled on the backend.
  const verifyRes = await page.request.get(`${BASE}/api/orders/${firstOrder.id}`, {
    headers: auth(),
  });
  expect(verifyRes.ok()).toBeTruthy();
});

test('master list selection stays inset with rounded corners and is never clipped by the outer pane', async ({
  page,
}) => {
  const token = getE2eToken('e2e-manager', 'manager@flo.local', 'manager');
  for (let index = 0; index < 10; index += 1) {
    const response = await page.request.post(`${BASE}/api/orders`, {
      headers: { Authorization: `Bearer ${token}` },
      data: {
        type: 'takeaway',
        special_instructions: `Corner clip fixture ${index}`,
        items: [{ product_id: 'e2e-product', quantity: 1 }],
      },
    });
    expect(response.status()).toBe(201);
  }
  await login(page);
  await page.goto(`${BASE}/orders`);

  const masterPane = page.getByTestId('orders-master-pane');
  const list = masterPane.locator('ul');
  const rows = list.locator('li button');
  await expect(rows.first()).toBeVisible();
  expect(await rows.count()).toBeGreaterThanOrEqual(10);

  for (const { row, edge } of [
    { row: rows.first(), edge: 'top' as const },
    { row: rows.last(), edge: 'bottom' as const },
  ]) {
    if (edge === 'top') {
      await list.evaluate((el) => {
        el.scrollTop = 0;
      });
    } else {
      await list.evaluate((el) => {
        el.scrollTop = el.scrollHeight;
      });
    }
    await row.click();
    await expect(row).toHaveAttribute('aria-current', 'true');
    if (edge === 'top') {
      await list.evaluate((el) => {
        el.scrollTop = 0;
      });
    } else {
      const scrolled = await list.evaluate((el) => {
        el.scrollTop = el.scrollHeight;
        return el.scrollTop;
      });
      expect(scrolled).toBeGreaterThan(0);
    }

    const paneBox = await masterPane.boundingBox();
    const listBox = await list.boundingBox();
    const rowBox = await row.boundingBox();
    expect(paneBox).not.toBeNull();
    expect(listBox).not.toBeNull();
    expect(rowBox).not.toBeNull();

    expect(rowBox!.x).toBeGreaterThan(listBox!.x + 3);
    expect(rowBox!.x).toBeGreaterThan(paneBox!.x + 3);
    expect(rowBox!.x + rowBox!.width).toBeLessThan(listBox!.x + listBox!.width - 3);
    expect(rowBox!.x + rowBox!.width).toBeLessThan(paneBox!.x + paneBox!.width - 3);
    expect(rowBox!.y).toBeGreaterThan(listBox!.y + 3);
    expect(rowBox!.y).toBeGreaterThan(paneBox!.y + 3);
    expect(rowBox!.y + rowBox!.height).toBeLessThan(listBox!.y + listBox!.height - 3);
    expect(rowBox!.y + rowBox!.height).toBeLessThan(paneBox!.y + paneBox!.height - 3);

    const radii = await row.evaluate((el) => {
      const style = window.getComputedStyle(el);
      return {
        tl: Number.parseFloat(style.borderTopLeftRadius),
        tr: Number.parseFloat(style.borderTopRightRadius),
        bl: Number.parseFloat(style.borderBottomLeftRadius),
        br: Number.parseFloat(style.borderBottomRightRadius),
      };
    });
    expect(radii.tl).toBeGreaterThanOrEqual(6);
    expect(radii.tr).toBeGreaterThanOrEqual(6);
    expect(radii.bl).toBeGreaterThanOrEqual(6);
    expect(radii.br).toBeGreaterThanOrEqual(6);
  }
});

test('narrow split detail panel wraps paid-order actions inside card bounds and preserves forced-colors focus outline', async ({
  page,
}) => {
  const token = getE2eToken('e2e-manager', 'manager@flo.local', 'manager');
  const order = await createTakeaway(page, 'Narrow split footer wrap check');
  const billRes = await page.request.post(`${BASE}/api/bills/generate`, {
    headers: { Authorization: `Bearer ${token}` },
    data: { order_id: order.id },
  });
  expect(billRes.ok()).toBeTruthy();
  const { bill } = await billRes.json();
  const payRes = await page.request.post(`${BASE}/api/bills/${bill.id}/payment`, {
    headers: { Authorization: `Bearer ${token}` },
    data: { method: 'card', amount: null, transaction_id: `TX-NARROW-WRAP-${bill.id}` },
  });
  expect(payRes.ok()).toBeTruthy();

  await page.setViewportSize({ width: 768, height: 900 });
  await login(page);
  await page.goto(`${BASE}/orders`);

  await page.getByRole('button', { name: 'Completed', exact: true }).click();
  const row = page
    .getByTestId('orders-master-pane')
    .locator('ul li button')
    .filter({ hasText: `#${order.order_number}` })
    .first();
  await expect(row).toBeVisible();
  await row.click();

  const detailPanel = page.getByTestId('orders-detail-panel');
  const printBtn = detailPanel.getByRole('button', { name: /^(Print|Reprint)$/ }).last();
  const correctBtn = detailPanel.getByTestId('correct-payment-method-button');
  const refundBtn = detailPanel.getByRole('button', { name: 'Refund', exact: true });

  await expect(printBtn).toBeVisible();
  await expect(correctBtn).toBeVisible();
  await expect(refundBtn).toBeVisible();

  const panelBox = await detailPanel.boundingBox();
  expect(panelBox).not.toBeNull();
  for (const btn of [printBtn, correctBtn, refundBtn]) {
    const btnBox = await btn.boundingBox();
    expect(btnBox).not.toBeNull();
    expect(btnBox!.x).toBeGreaterThanOrEqual(panelBox!.x);
    expect(btnBox!.x + btnBox!.width).toBeLessThanOrEqual(panelBox!.x + panelBox!.width + 0.5);
    expect(btnBox!.y + btnBox!.height).toBeLessThanOrEqual(panelBox!.y + panelBox!.height + 0.5);
  }

  // Verify keyboard focus preserves a visible native outline in forced-colors mode.
  await page.emulateMedia({ forcedColors: 'active' });
  await row.focus();
  await page.keyboard.press('Tab');
  await page.keyboard.press('Shift+Tab');
  await expect(row).toBeFocused();
  const focusOutline = await row.evaluate((el) => {
    const style = window.getComputedStyle(el);
    return {
      outlineStyle: style.outlineStyle,
      outlineWidth: Number.parseFloat(style.outlineWidth),
    };
  });
  expect(focusOutline.outlineStyle).not.toBe('none');
  expect(focusOutline.outlineWidth).toBeGreaterThanOrEqual(1);

  // Verify post-checkout order-settled-banner actions also stay within the narrow 768px detail card.
  await page.emulateMedia({ forcedColors: 'none' });
  const activeOrder = await createTakeaway(page, 'Narrow settled banner wrap check');
  await page.getByRole('button', { name: 'Active', exact: true }).click();
  const activeRow = page
    .getByTestId('orders-master-pane')
    .locator('ul li button')
    .filter({ hasText: `#${activeOrder.order_number}` })
    .first();
  await expect(activeRow).toBeVisible();
  await activeRow.click();
  await detailPanel.getByRole('button', { name: /Checkout|Take Payment/ }).click();
  const payModal = page.locator('.fixed.inset-0').last();
  await expect(payModal).toBeVisible();
  await payModal.getByRole('button', { name: /^Cash/ }).click();
  await payModal.getByRole('button', { name: /^(Confirm Payment|Pay\s)/ }).click();
  const doneBtn = payModal.getByRole('button', { name: 'Done', exact: true });
  await expect(doneBtn).toBeVisible({ timeout: 20_000 });
  await doneBtn.click();

  const settledBanner = detailPanel.getByTestId('order-settled-banner');
  await expect(settledBanner).toBeVisible({ timeout: 15_000 });
  const viewCompletedBtn = detailPanel.getByTestId('view-in-completed-button');
  const nextActiveBtn = detailPanel.getByTestId('next-active-order-button');
  await expect(viewCompletedBtn).toBeVisible();
  await expect(nextActiveBtn).toBeVisible();
  const settledPanelBox = await detailPanel.boundingBox();
  expect(settledPanelBox).not.toBeNull();
  for (const btn of [viewCompletedBtn, nextActiveBtn]) {
    const btnBox = await btn.boundingBox();
    expect(btnBox).not.toBeNull();
    expect(btnBox!.x).toBeGreaterThanOrEqual(settledPanelBox!.x);
    expect(btnBox!.x + btnBox!.width).toBeLessThanOrEqual(
      settledPanelBox!.x + settledPanelBox!.width + 0.5,
    );
    expect(btnBox!.y + btnBox!.height).toBeLessThanOrEqual(
      settledPanelBox!.y + settledPanelBox!.height + 0.5,
    );
  }
});

test('many split checks remain scrollable and reachable inside the rounded detail panel', async ({
  page,
}) => {
  const token = getE2eToken('e2e-manager', 'manager@flo.local', 'manager');
  const headers = { Authorization: `Bearer ${token}` };

  const prevSettingRes = await page.request.get(`${BASE}/api/settings/split_checks_enabled`, {
    headers,
  });
  const prevSettingBody = prevSettingRes.ok() ? await prevSettingRes.json() : null;
  const prevSplitEnabled = prevSettingBody?.value ?? 'false';

  const enableRes = await page.request.put(`${BASE}/api/settings/split_checks_enabled`, {
    headers,
    data: { value: 'true' },
  });
  expect(enableRes.ok()).toBeTruthy();

  try {
    const orderRes = await page.request.post(`${BASE}/api/orders`, {
      headers,
      data: {
        type: 'dine_in',
        special_instructions: 'Many split checks scrollability check',
        items: [{ product_id: 'e2e-product', quantity: 12 }],
      },
    });
    expect(orderRes.status()).toBe(201);
    const { order } = await orderRes.json();

    const billRes = await page.request.post(`${BASE}/api/bills/generate`, {
      headers,
      data: { order_id: order.id },
    });
    expect(billRes.ok()).toBeTruthy();
    const { bill } = await billRes.json();

    const splitRes = await page.request.post(`${BASE}/api/bills/${bill.id}/split-check`, {
      headers,
      data: {
        checks: Array.from({ length: 12 }, (_, index) => ({
          label: `Guest ${index + 1}`,
          items: [{ order_item_id: order.items[0].id, quantity: 1 }],
        })),
      },
    });
    expect(splitRes.status()).toBe(201);

    await page.setViewportSize({ width: 1024, height: 700 });
    await login(page);
    await page.goto(`${BASE}/orders`);

    const row = page
      .getByTestId('orders-master-pane')
      .locator('ul li button')
      .filter({ hasText: `#${order.order_number}` })
      .first();
    await expect(row).toBeVisible();
    await row.click();

    const detailPanel = page.getByTestId('orders-detail-panel');
    const splitList = detailPanel.getByTestId('order-detail-split-bills-list');
    await expect(splitList).toBeVisible();

    const metrics = await splitList.evaluate((el) => ({
      scrollHeight: el.scrollHeight,
      clientHeight: el.clientHeight,
    }));
    expect(metrics.scrollHeight).toBeGreaterThan(metrics.clientHeight);

    await splitList.evaluate((el) => {
      el.scrollTop = el.scrollHeight;
    });

    const lastCheckRow = splitList.locator('> div').last();
    await expect(lastCheckRow).toContainText('Guest 12');
    const lastPayBtn = lastCheckRow.getByRole('button', { name: 'Pay', exact: true });
    await expect(lastPayBtn).toBeVisible();

    const panelBox = await detailPanel.boundingBox();
    const listBox = await splitList.boundingBox();
    const payBtnBox = await lastPayBtn.boundingBox();
    expect(panelBox).not.toBeNull();
    expect(listBox).not.toBeNull();
    expect(payBtnBox).not.toBeNull();

    expect(payBtnBox!.y).toBeGreaterThanOrEqual(listBox!.y - 1);
    expect(payBtnBox!.y + payBtnBox!.height).toBeLessThanOrEqual(listBox!.y + listBox!.height + 1);
    expect(payBtnBox!.y + payBtnBox!.height).toBeLessThanOrEqual(
      panelBox!.y + panelBox!.height + 0.5,
    );
    expect(payBtnBox!.x + payBtnBox!.width).toBeLessThanOrEqual(
      panelBox!.x + panelBox!.width + 0.5,
    );

    await lastPayBtn.click();
    await expect(page.locator('.fixed.inset-0').last()).toBeVisible();
  } finally {
    await page.request.put(`${BASE}/api/settings/split_checks_enabled`, {
      headers,
      data: { value: String(prevSplitEnabled) },
    });
  }
});

test('Orders page creates a customer and links it to an active order', async ({ page }) => {
  const ordersLayoutBefore = await readOrdersLayout(page);
  await setOrdersLayout(page, 'cards');

  try {
    const loginResponse = await page.request.post(`${BASE}/api/auth/login`, {
      data: { email: 'manager@flo.local', password: E2E_PASSWORD },
    });
    expect(loginResponse.ok()).toBeTruthy();
    const { access_token: token } = await loginResponse.json();

    const orderResponse = await page.request.post(`${BASE}/api/orders`, {
      headers: { Authorization: `Bearer ${token}` },
      data: {
        type: 'takeaway',
        items: [{ product_id: 'e2e-product', quantity: 1 }],
      },
    });
    expect(orderResponse.ok()).toBeTruthy();
    const { order } = await orderResponse.json();

    await page.goto(`${BASE}/auth/login`);
    await page.locator('#email').fill('manager@flo.local');
    await page.locator('#password').fill(E2E_PASSWORD);
    await page.locator('button[type="submit"]').click();
    await page.waitForURL('**/pos/**', { timeout: 20_000 });

    await page.goto(`${BASE}/orders`);
    const orderCard = page
      .locator('div.bg-card.rounded-xl')
      .filter({ hasText: `#${order.order_number}` })
      .first();
    await expect(orderCard).toBeVisible();

    await orderCard.getByRole('button', { name: 'Link Customer' }).click();
    const attemptId = Date.now();
    const customerName = `Quick Customer ${attemptId}`;
    const customerPhone = `+66 82 234 ${String(attemptId).slice(-4)}`;
    const searchInput = orderCard.getByPlaceholder('Search by phone or name…');
    await searchInput.fill(customerName);

    const addCustomerButton = orderCard.getByRole('button', {
      name: new RegExp(`^Add Customer "${customerName}"$`),
    });
    await expect(addCustomerButton).toBeVisible({ timeout: 5_000 });
    await addCustomerButton.click();

    const modal = page
      .locator('div.fixed.inset-0')
      .filter({ has: page.getByRole('heading', { name: 'Add Customer' }) });
    await expect(modal).toBeVisible();
    await modal.getByRole('textbox').first().fill(customerName);
    await modal.locator('input[type="tel"]').fill(customerPhone);

    await captureEvidenceScreenshot(page, 'orders-quick-customer-create-modal.png', {
      fullPage: true,
    });

    const createdResponse = page.waitForResponse((response) => {
      const url = new URL(response.url());
      return response.request().method() === 'POST' && url.pathname === '/api/customers';
    });
    const linkResponse = page.waitForResponse((response) => {
      const url = new URL(response.url());
      return (
        response.request().method() === 'PATCH' &&
        url.pathname === `/api/orders/${order.id}/customer`
      );
    });

    await modal.getByRole('button', { name: 'Save' }).click();
    const createdPayload = await (await createdResponse).json();
    const linkedPayload = await (await linkResponse).json();
    expect(createdPayload.customer.name).toBe(customerName);
    expect(createdPayload.customer.phone).toBe(`+6682234${String(attemptId).slice(-4)}`);
    expect(linkedPayload.order.customer_id).toBe(createdPayload.customer.id);

    await expect(orderCard).toContainText(customerName, { timeout: 10_000 });
    await expect(orderCard.getByRole('button', { name: 'New Order' })).toBeVisible();

    const persistedResponse = await page.request.get(`${BASE}/api/orders/${order.id}`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(persistedResponse.ok()).toBeTruthy();
    const persistedPayload = await persistedResponse.json();
    expect(persistedPayload.order.customer.id).toBe(createdPayload.customer.id);
    expect(persistedPayload.order.customer.name).toBe(customerName);

    await captureEvidenceScreenshot(page, 'orders-quick-customer-linked.png', { fullPage: true });
  } finally {
    await setOrdersLayout(page, ordersLayoutBefore);
  }
});
