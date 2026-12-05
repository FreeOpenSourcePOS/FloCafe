import { test, expect, type Page } from '@playwright/test';
import { E2E_BASE_URL as BASE } from './helpers/urls';

interface MockSessionOptions {
  role?: 'owner' | 'manager' | 'cashier' | 'server' | 'chef';
  demo?: boolean;
  language?: 'en' | 'fa';
  billingType?: 'prepaid' | 'postpaid';
}

const SAMPLE_PRODUCTS = [
  {
    id: 101,
    name: 'Espresso',
    price: 3.5,
    category_id: 1,
    is_available: true,
    track_inventory: false,
    addons: [],
    variants: [],
  },
  {
    id: 102,
    name: 'Latte',
    price: 4.25,
    category_id: 1,
    is_available: true,
    track_inventory: false,
    addons: [],
    variants: [],
  },
  {
    id: 103,
    name: 'Cappuccino',
    price: 4.5,
    category_id: 1,
    is_available: true,
    track_inventory: false,
    addons: [],
    variants: [],
  },
  {
    id: 104,
    name: 'Mocha',
    price: 4.75,
    category_id: 1,
    is_available: true,
    track_inventory: false,
    addons: [],
    variants: [],
  },
];

const SAMPLE_CATEGORIES = [{ id: 1, name: 'Coffee', display_order: 1 }];

async function startMockedSession(page: Page, options: MockSessionOptions = {}): Promise<void> {
  const { role = 'owner', demo = false, language = 'en', billingType = 'prepaid' } = options;

  await page.addInitScript(
    ({ isDemo, lang }) => {
      localStorage.setItem('token', 'onboarding-e2e-token');
      localStorage.setItem('flo-demo-mode', String(isDemo));
      localStorage.setItem(
        'pos-settings',
        JSON.stringify({ state: { language: lang }, version: 3 }),
      );
    },
    { isDemo: demo, lang: language },
  );

  await page.route('**/api/**', async (route) => {
    const url = new URL(route.request().url());
    const path = url.pathname;
    const method = route.request().method();

    if (path === '/api/health') {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ status: 'ok', demo }),
      });
      return;
    }

    if (path === '/api/auth/setup/status') {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ needsSetup: false, masterPinAvailable: true }),
      });
      return;
    }

    if (path === '/api/auth/me') {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          user: {
            id: `e2e-${role}`,
            name: `E2E ${role}`,
            email: `${role}@flo.local`,
            role,
            category_ids: [],
          },
          tenants: [
            {
              id: 1,
              business_name: 'Demo Bean Cafe',
              role,
              plan: 'free',
              status: 'active',
              business_type: 'restaurant',
              language,
              currency: 'USD',
              country: 'US',
              timezone: 'UTC',
              billing_type: billingType,
            },
          ],
        }),
      });
      return;
    }

    if (path === '/api/settings/business') {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          business_name: 'Demo Bean Cafe',
          country: 'US',
          currency: 'USD',
          timezone: 'UTC',
          billing_type: billingType,
          service_model: 'qsr',
          tables_required: false,
          language,
        }),
      });
      return;
    }

    if (path === '/api/categories') {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ categories: SAMPLE_CATEGORIES }),
      });
      return;
    }

    if (path === '/api/products') {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ products: SAMPLE_PRODUCTS }),
      });
      return;
    }

    if (path === '/api/tables') {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ tables: [] }),
      });
      return;
    }

    if (path === '/api/payment-methods') {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          methods: [{ id: 1, name: 'Cash', type: 'cash', is_active: true }],
        }),
      });
      return;
    }

    if (path === '/api/tax/preview' && method === 'POST') {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          items: [
            {
              product_id: 101,
              name: 'Espresso',
              quantity: 1,
              tax_type: 'exclusive',
              tax_rate: 0,
              tax_amount: 0,
              tax_breakdown: [],
            },
          ],
          summary: {
            subtotal: 3.5,
            discount_amount: 0,
            discounted_subtotal: 3.5,
            tax_amount: 0,
            tax_breakdown: [],
            packaging_charge: 0,
            delivery_charge: 0,
            service_charge: 0,
            charges_breakdown: [],
            round_off: 0,
            total: 3.5,
          },
        }),
      });
      return;
    }

    if (path === '/api/orders' && method === 'POST') {
      await route.fulfill({
        status: 201,
        contentType: 'application/json',
        body: JSON.stringify({
          order: {
            id: 501,
            order_number: 'D-101',
            type: 'takeaway',
            status: 'pending',
            total: 3.5,
            subtotal: 3.5,
            tax_amount: 0,
            items: [{ id: 1, product_id: 101, product_name: 'Espresso', quantity: 1, price: 3.5 }],
          },
        }),
      });
      return;
    }

    if (path === '/api/bills/generate' && method === 'POST') {
      await route.fulfill({
        status: 201,
        contentType: 'application/json',
        body: JSON.stringify({
          bill: {
            id: 601,
            bill_number: 'B-101',
            order_id: 501,
            subtotal: 3.5,
            tax_amount: 0,
            discount_amount: 0,
            total: 3.5,
            balance: 3.5,
            paid_amount: 0,
            payment_status: 'unpaid',
          },
        }),
      });
      return;
    }

    if (path === '/api/bills/601/payments' && method === 'POST') {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          bill: {
            id: 601,
            bill_number: 'B-101',
            order_id: 501,
            subtotal: 3.5,
            tax_amount: 0,
            discount_amount: 0,
            total: 3.5,
            balance: 0,
            paid_amount: 3.5,
            payment_status: 'paid',
          },
        }),
      });
      return;
    }

    if (path === '/api/demo/virtual-prints' && method === 'GET') {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          prints: [
            {
              id: 'vp-1',
              target: 'Counter Printer',
              text: 'DEMO BEAN CAFE\nEspresso x1  $3.50\nTOTAL        $3.50',
              drawer_pulse: true,
              has_graphics: false,
              pdf: false,
            },
          ],
        }),
      });
      return;
    }

    if (path === '/api/settings/product-analytics') {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          level: 'anonymous',
          choice_pending: false,
          email: null,
          diagnostics_enabled: false,
        }),
      });
      return;
    }

    if (path === '/api/settings/diagnostics-prompt') {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          enabled: false,
          dismissed: true,
          prompt_count: 0,
          last_asked_at: null,
          problems_since: 0,
        }),
      });
      return;
    }

    await route.fulfill({ status: 200, contentType: 'application/json', body: '{}' });
  });
}

async function assertWithinViewport(page: Page, testId: string): Promise<void> {
  const box = await page.getByTestId(testId).boundingBox();
  const viewport = page.viewportSize();
  expect(box, `${testId} must have a visible bounding box`).not.toBeNull();
  expect(viewport).not.toBeNull();
  expect(box!.x).toBeGreaterThanOrEqual(0);
  expect(box!.y).toBeGreaterThanOrEqual(0);
  expect(box!.x + box!.width).toBeLessThanOrEqual(viewport!.width + 1);
  expect(box!.y + box!.height).toBeLessThanOrEqual(viewport!.height + 1);
}

test('Owner first login shows non-blocking Getting Started card and does not block taking an order', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await startMockedSession(page, { role: 'owner', demo: false });

  await page.goto(`${BASE}/pos`);
  const card = page.getByTestId('onboarding-card');
  await expect(card).toBeVisible();
  await expect(card).toHaveAttribute('data-onboarding-mode', 'live');
  await assertWithinViewport(page, 'onboarding-card');

  // Card must not steal focus on mount.
  const activeInsideOnboarding = await page.evaluate(() =>
    Boolean(document.activeElement?.closest('[data-onboarding-ui]')),
  );
  expect(activeInsideOnboarding).toBe(false);

  // Docked card must occupy dedicated in-flow space inside the product-grid column with zero
  // overlap over pos-product-grid or cart-shell, keeping CartPanel at full vertical height.
  const cardBox = await card.boundingBox();
  const productGridBox = await page.getByTestId('pos-product-grid').boundingBox();
  const cartShellBox = await page.getByTestId('cart-shell').boundingBox();
  expect(cardBox).not.toBeNull();
  expect(productGridBox).not.toBeNull();
  expect(cartShellBox).not.toBeNull();
  expect(cardBox!.y).toBeGreaterThanOrEqual(productGridBox!.y + productGridBox!.height - 1);
  expect(cardBox!.x + cardBox!.width).toBeLessThanOrEqual(cartShellBox!.x + 1);

  // Taking an order works across all product-grid columns (including trailing column 4) while card is expanded.
  await page.getByTestId('pos-product-card').filter({ hasText: 'Espresso' }).first().click();
  await page.getByTestId('pos-product-card').filter({ hasText: 'Mocha' }).first().click();
  await expect(page.getByText('$3.50').first()).toBeVisible();
  await expect(page.getByText('$4.75').first()).toBeVisible();

  // On a short 1024x600 viewport, CartPanel keeps >= 300px cart-items-scroll height while card is expanded.
  await page.setViewportSize({ width: 1024, height: 600 });
  await page
    .getByTestId('cart-shell')
    .getByRole('button', { name: 'Delivery', exact: true })
    .click();
  await assertWithinViewport(page, 'onboarding-card');
  const shortCartScrollBox = await page.getByTestId('cart-items-scroll').boundingBox();
  expect(shortCartScrollBox).not.toBeNull();
  expect(shortCartScrollBox!.height).toBeGreaterThanOrEqual(300);
  await page.setViewportSize({ width: 1280, height: 720 });

  // Collapsing to pill in StatusBar and expanding back works cleanly.
  await page.getByTestId('onboarding-collapse-btn').click();
  const statusBar = page.locator('footer').filter({ has: page.getByTestId('status-bar-cashier') });
  await expect(statusBar.getByTestId('onboarding-pill')).toBeVisible();
  await statusBar.getByTestId('onboarding-pill').click();
  await expect(card).toBeVisible();

  // Direct navigation to non-POS routes starts collapsed in StatusBar so page actions stay clear.
  await page.goto(`${BASE}/products`);
  await expect(card).toHaveCount(0);
  await expect(statusBar.getByTestId('onboarding-pill')).toBeVisible();
  await statusBar.getByTestId('onboarding-pill').click();
  await expect(card).toBeVisible();
});

test('60-second spotlight tour steps through all 4 stops with Next/Back/Escape and zero clipping across LTR and RTL', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await startMockedSession(page, { role: 'owner', demo: false });

  await page.goto(`${BASE}/pos`);
  await expect(page.getByTestId('onboarding-card')).toBeVisible();

  // Opt-in launch of the 4-stop spotlight tour.
  await page.getByTestId('onboarding-start-tour-btn').click();
  const popover = page.getByTestId('onboarding-tour-popover');
  await expect(popover).toBeVisible();
  await expect(page.getByTestId('onboarding-tour-progress')).toContainText('1 / 4');
  await assertWithinViewport(page, 'onboarding-tour-popover');

  // Verify >= 44px touch target height on primary tour button.
  const nextBox = await page.getByTestId('onboarding-tour-next-btn').boundingBox();
  expect(nextBox).not.toBeNull();
  expect(nextBox!.height).toBeGreaterThanOrEqual(44);

  // Step 1 -> 2 -> 3 -> 4
  for (const expectedStep of ['2 / 4', '3 / 4', '4 / 4']) {
    await page.getByTestId('onboarding-tour-next-btn').click();
    await expect(page.getByTestId('onboarding-tour-progress')).toContainText(expectedStep);
    await assertWithinViewport(page, 'onboarding-tour-popover');
    if (await page.getByTestId('onboarding-tour-highlight').isVisible()) {
      await assertWithinViewport(page, 'onboarding-tour-highlight');
    }
  }

  // Back button moves 4 -> 3, then forward to 4 and Done.
  await page.getByTestId('onboarding-tour-back-btn').click();
  await expect(page.getByTestId('onboarding-tour-progress')).toContainText('3 / 4');
  await page.getByTestId('onboarding-tour-next-btn').click();
  await expect(page.getByTestId('onboarding-tour-progress')).toContainText('4 / 4');
  await page.getByTestId('onboarding-tour-next-btn').click();
  await expect(popover).toHaveCount(0);

  // Escape immediately dismisses an active tour.
  await page.getByTestId('onboarding-start-tour-btn').click();
  await expect(popover).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(popover).toHaveCount(0);

  // Verify POS tablet viewport (1024x768) and RTL direction have zero clipping.
  await page.setViewportSize({ width: 1024, height: 768 });
  await page.evaluate(() => {
    document.documentElement.setAttribute('dir', 'rtl');
  });
  await page.getByTestId('onboarding-start-tour-btn').click();
  await expect(popover).toBeVisible();
  await assertWithinViewport(page, 'onboarding-tour-popover');
  const overflow = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    clientWidth: document.documentElement.clientWidth,
  }));
  expect(overflow.scrollWidth).toBeLessThanOrEqual(overflow.clientWidth + 1);
  await page.getByTestId('onboarding-tour-skip-btn').click();
  await expect(popover).toHaveCount(0);
});

test('Skip / Don’t show again persists across reload and Settings controls reopen guide & tour', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await startMockedSession(page, { role: 'owner', demo: false });

  await page.goto(`${BASE}/pos`);
  const card = page.getByTestId('onboarding-card');
  await expect(card).toBeVisible();

  await page.getByTestId('onboarding-skip-btn').click();
  await expect(card).toHaveCount(0);

  // Reloading keeps the guide dismissed.
  await page.reload();
  await expect(page.getByText('Espresso', { exact: true }).first()).toBeVisible();
  await expect(card).toHaveCount(0);

  // Reopen guide from Settings.
  await page.goto(`${BASE}/settings`);
  await expect(page.getByTestId('onboarding-replay-card')).toBeVisible();
  await page.getByTestId('settings-show-onboarding-btn').click();
  await expect(card).toBeVisible();

  // Dismiss again and restart the 60-second tour directly from Settings.
  await page.getByTestId('onboarding-skip-btn').click();
  await expect(card).toHaveCount(0);
  await page.getByTestId('settings-restart-tour-btn').click();
  await expect(page.getByTestId('onboarding-tour-popover')).toBeVisible();
  await expect(page.getByTestId('onboarding-tour-progress')).toContainText('1 / 4');
});

test('Onboarding is hidden for Cashier role and on KDS, Customer Display, Setup, and Auth routes', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 720 });

  // 1. Cashier on live store must never see Getting Started card or Settings replay card.
  await startMockedSession(page, { role: 'cashier', demo: false });
  await page.goto(`${BASE}/pos`);
  await expect(page.getByText('Espresso', { exact: true }).first()).toBeVisible();
  await expect(page.getByTestId('onboarding-card')).toHaveCount(0);

  // 2. Owner (even in Demo Mode) on KDS and Customer Display must never see Getting Started card.
  const ownerContext = await page
    .context()
    .browser()!
    .newContext({
      viewport: { width: 1280, height: 720 },
    });
  const ownerPage = await ownerContext.newPage();
  try {
    await startMockedSession(ownerPage, { role: 'owner', demo: true });
    for (const blockedRoute of ['/kds', '/customer-display']) {
      await ownerPage.goto(`${BASE}${blockedRoute}`);
      await ownerPage.waitForTimeout(300);
      await expect(
        ownerPage.getByTestId('onboarding-card'),
        `onboarding must not render on ${blockedRoute}`,
      ).toHaveCount(0);
    }
  } finally {
    await ownerContext.close();
  }

  // 3. Signed-out /setup and /auth/login routes must never render onboarding.
  const publicContext = await page
    .context()
    .browser()!
    .newContext({
      viewport: { width: 1280, height: 720 },
    });
  const publicPage = await publicContext.newPage();
  try {
    await publicPage.route('**/api/auth/setup/status', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ needsSetup: false, masterPinAvailable: true }),
      });
    });
    await publicPage.route('**/api/health', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ status: 'ok', demo: true }),
      });
    });
    await publicPage.goto(`${BASE}/auth/login`);
    await expect(publicPage.locator('#email')).toBeVisible();
    await expect(publicPage.getByTestId('onboarding-card')).toHaveCount(0);

    await publicPage.unroute('**/api/auth/setup/status');
    await publicPage.route('**/api/auth/setup/status', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ needsSetup: true, masterPinAvailable: true }),
      });
    });
    await publicPage.goto(`${BASE}/setup`);
    await publicPage.waitForTimeout(300);
    await expect(publicPage.getByTestId('onboarding-card')).toHaveCount(0);
  } finally {
    await publicContext.close();
  }
});

test('Interactive Demo Mode checklist progresses cleanly via cart, payment, virtual receipt, and navigation', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await startMockedSession(page, { role: 'owner', demo: true });

  await page.goto(`${BASE}/pos`);
  const card = page.getByTestId('onboarding-card');
  await expect(card).toBeVisible();
  await expect(card).toHaveAttribute('data-onboarding-mode', 'demo');

  // Step 1: Add an item to cart -> auto-checks demo_add_item.
  await page.getByText('Espresso', { exact: true }).first().click();
  await expect(page.getByTestId('onboarding-step-demo_add_item')).toHaveAttribute(
    'data-completed',
    'true',
  );

  // Step 2: Complete a demo payment via the real POS checkout UI -> auto-checks demo_complete_payment.
  await page.getByRole('button', { name: /Place Order/ }).click();
  const checkout = page.getByTestId('prepaid-checkout-modal');
  await expect(checkout.getByRole('button', { name: /^Tax / })).toBeVisible();
  await checkout.getByRole('button', { name: 'Cash', exact: true }).click();
  await checkout.getByRole('button', { name: /Confirm Payment/ }).click();
  await expect(checkout.getByText('Payment recorded!', { exact: true })).toBeVisible();
  await checkout.getByRole('button', { name: 'Done', exact: true }).click();
  await expect(checkout).toHaveCount(0);
  await expect(page.getByTestId('onboarding-step-demo_complete_payment')).toHaveAttribute(
    'data-completed',
    'true',
  );

  // Step 3: Click "Inspect the virtual receipt" -> opens Virtual Printer in Demo Banner and auto-checks.
  await page.getByTestId('onboarding-step-demo_view_receipt').click();
  await expect(page.getByText('DEMO BEAN CAFE', { exact: false })).toBeVisible();
  await expect(page.getByTestId('onboarding-step-demo_view_receipt')).toHaveAttribute(
    'data-completed',
    'true',
  );

  // Step 4: Navigate to Products / Settings -> auto-checks demo_explore_settings.
  await page.getByTestId('onboarding-step-demo_explore_settings').click();
  await page.waitForURL(/\/products(?:\/|$)/, { timeout: 15000 });
  await expect(page.getByTestId('onboarding-step-demo_explore_settings')).toHaveAttribute(
    'data-completed',
    'true',
  );
  await expect(page.getByTestId('onboarding-progress')).toContainText('4');
});
