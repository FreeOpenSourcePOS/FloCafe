import { test, expect, type Page } from '@playwright/test';
import { E2E_BASE_URL as BASE } from './helpers/urls';

interface MockSessionOptions {
  role?: 'owner' | 'manager' | 'cashier' | 'server' | 'chef';
  permissionIds?: string[];
  demo?: boolean;
  language?: 'en' | 'fa';
  billingType?: 'prepaid' | 'postpaid';
  virtualPrints?: Array<{
    id: string;
    target: string;
    text: string;
    drawer_pulse: boolean;
    has_graphics: boolean;
    pdf: boolean;
  }>;
  orders?: Array<Record<string, unknown>>;
  showDiagnosticsPrompt?: boolean;
  /** The 30-day question for a store that chose off. */
  reaskProductAnalytics?: boolean;
}

const productAnalyticsAnswers: Array<Record<string, unknown>> = [];

const DEFAULT_VIRTUAL_PRINTS = [
  {
    id: 'vp-1',
    target: 'Counter Printer',
    text: 'DEMO BEAN CAFE\nEspresso x1  $3.50\nTOTAL        $3.50',
    drawer_pulse: true,
    has_graphics: false,
    pdf: false,
  },
];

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
  const {
    role = 'owner',
    permissionIds,
    demo = false,
    language = 'en',
    billingType = 'prepaid',
    virtualPrints = DEFAULT_VIRTUAL_PRINTS,
    orders = [],
    showDiagnosticsPrompt = false,
    reaskProductAnalytics = false,
  } = options;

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
              ...(permissionIds ? { permission_ids: permissionIds } : {}),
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

    if (path === '/api/orders' && method === 'GET') {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ orders, nextCursor: null }),
      });
      return;
    }

    if (path === '/api/bills/601' && method === 'GET') {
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
            balance: 3.5,
            paid_amount: 0,
            payment_status: 'unpaid',
            payments: [],
          },
        }),
      });
      return;
    }

    if (path === '/api/demo/virtual-prints' && method === 'GET') {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ prints: virtualPrints }),
      });
      return;
    }

    if (path === '/api/settings/product-analytics') {
      if (method === 'PUT') {
        productAnalyticsAnswers.push(route.request().postDataJSON() as Record<string, unknown>);
      }
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          level: reaskProductAnalytics ? 'off' : 'anonymous',
          choice_pending: reaskProductAnalytics,
          reask: reaskProductAnalytics,
          asked_before: true,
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
        body: JSON.stringify(
          showDiagnosticsPrompt
            ? {
                enabled: false,
                dismissed: false,
                prompt_count: 0,
                last_asked_at: null,
                problems_since: 2,
              }
            : {
                enabled: false,
                dismissed: true,
                prompt_count: 0,
                last_asked_at: null,
                problems_since: 0,
              },
        ),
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

  // On a short 1024x600 viewport, POS collapses step grid into a compact single-row strip
  // with a "Show steps" toggle so Row 1 products and CartPanel (>= 300px) stay unobstructed.
  await page.setViewportSize({ width: 1024, height: 600 });
  await expect(page.getByTestId('onboarding-show-steps-btn')).toBeVisible();
  await expect(page.getByTestId('onboarding-step-explore_pos')).toHaveCount(0);
  await page
    .getByTestId('cart-shell')
    .getByRole('button', { name: 'Delivery', exact: true })
    .click();
  await assertWithinViewport(page, 'onboarding-card');
  const shortCartScrollBox = await page.getByTestId('cart-items-scroll').boundingBox();
  expect(shortCartScrollBox).not.toBeNull();
  expect(shortCartScrollBox!.height).toBeGreaterThanOrEqual(300);
  await page.getByTestId('onboarding-show-steps-btn').click();
  await expect(page.getByTestId('onboarding-step-explore_pos')).toBeVisible();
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

test('Getting Started launches shared guided tour, yields while tour or POS modal is open, and prevents first-login tour-offer collision', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await startMockedSession(page, { role: 'owner', demo: false });

  await page.goto(`${BASE}/pos`);
  const card = page.getByTestId('onboarding-card');
  await expect(card).toBeVisible();

  // First-login coordination: TourOffer (1.5s delay) must NOT stack on top of GettingStartedHost.
  await page.waitForTimeout(1700);
  await expect(page.locator('[data-tour="tour-offer"]')).toHaveCount(0);

  // Clicking "Take 60-second tour" launches the shared POS guided tour in Explain mode
  // and GettingStartedHost yields cleanly while TourHost is active.
  await page.getByTestId('onboarding-start-tour-btn').click();
  const popover = page.locator('[data-tour="tour-popover"]');
  await expect(popover).toBeVisible({ timeout: 10000 });
  await expect(card).toHaveCount(0);
  await expect(popover.locator('p').first()).toContainText('1');

  // Step Next and Back inside the shared TourHost.
  await popover.getByRole('button', { name: 'Next', exact: true }).click();
  await expect(popover.locator('p').first()).toContainText('2');
  await popover.getByRole('button', { name: 'Back', exact: true }).click();
  await expect(popover.locator('p').first()).toContainText('1');

  // Escape closes the shared tour, brings GettingStartedHost back, and restores keyboard focus.
  await page.keyboard.press('Escape');
  await expect(popover).toHaveCount(0);
  await expect(card).toBeVisible();
  await expect(page.getByTestId('onboarding-start-tour-btn')).toBeFocused();

  // Opening a POS modal via keyboard shortcut (?) yields the Getting Started card, exposes an
  // accessible dialog name, and closing that modal must not steal focus onto the onboarding button.
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await page.keyboard.press('Shift+?');
  const shortcutsModal = page.getByTestId('keyboard-shortcuts-modal');
  await expect(shortcutsModal).toBeVisible();
  await expect(shortcutsModal).toHaveAccessibleName('Keyboard Shortcuts');
  await expect(card).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(shortcutsModal).toHaveCount(0);
  await expect(card).toBeVisible();
  await page.evaluate(async () => {
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
  });
  await expect(page.getByTestId('onboarding-start-tour-btn')).not.toBeFocused();

  // Verify RTL direction keeps Getting Started card and shared guided tour free of horizontal overflow.
  await page.setViewportSize({ width: 1024, height: 768 });
  await page.evaluate(() => {
    document.documentElement.setAttribute('dir', 'rtl');
  });
  await page.getByTestId('onboarding-start-tour-btn').click();
  await expect(popover).toBeVisible({ timeout: 10000 });
  const overflow = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    clientWidth: document.documentElement.clientWidth,
  }));
  expect(overflow.scrollWidth).toBeLessThanOrEqual(overflow.clientWidth + 1);
  await popover.getByRole('button', { name: 'Skip tour', exact: true }).click();
  await expect(popover).toHaveCount(0);
});

test('Skip / Don’t show again persists across reload, reopening completed checklist resets steps, and Settings restarts shared tour', async ({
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

  // Settings search indexes "Getting Started & Quick Tour" under General -> Store Details.
  await page.goto(`${BASE}/settings`);
  await page.getByTestId('settings-search-input').fill('tour');
  const searchResult = page.getByTestId('settings-search-result-getting-started');
  await expect(searchResult).toBeVisible();
  await searchResult.click();

  // Reopen guide from Settings.
  await expect(page.getByTestId('onboarding-replay-card')).toBeVisible();
  await page.getByTestId('settings-show-onboarding-btn').click();
  await expect(card).toBeVisible();

  // Complete all 4 live steps, dismiss via Done, then reopen from Settings -> checklist resets
  // so the user can actually walk the checklist again cleanly.
  await page.evaluate(() => {
    localStorage.setItem(
      'flo-onboarding-live-v1',
      JSON.stringify({
        dismissed: true,
        collapsed: false,
        completedSteps: ['explore_pos', 'customize_menu', 'connect_printer', 'try_demo'],
      }),
    );
  });
  await page.reload();
  await expect(page.getByTestId('onboarding-replay-card')).toBeVisible();
  await page.getByTestId('settings-show-onboarding-btn').click();
  await expect(card).toBeVisible();
  await expect(page.getByTestId('onboarding-complete-banner')).toHaveCount(0);
  await expect(page.getByTestId('onboarding-step-explore_pos')).toBeVisible();
  await expect(page.getByTestId('onboarding-step-explore_pos')).toHaveAttribute(
    'data-completed',
    'false',
  );

  // Dismiss again and restart the guided tour directly from Settings -> launches the shared POS tour
  // from Step 1 and navigates to /pos on Step 2.
  await page.getByTestId('onboarding-skip-btn').click();
  await expect(card).toHaveCount(0);
  await page.getByTestId('settings-restart-tour-btn').click();
  const tourPopover = page.locator('[data-tour="tour-popover"]');
  await expect(tourPopover).toBeVisible({ timeout: 10000 });
  await expect(tourPopover.locator('p').first()).toContainText('1');
  await tourPopover.getByRole('button', { name: 'Next', exact: true }).click();
  await page.waitForURL(/\/pos(?:\/|$)/, { timeout: 15000 });
  await expect(tourPopover.locator('p').first()).toContainText('2');
  await page.keyboard.press('Escape');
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

  // Step 2: Complete a demo payment via the real POS checkout UI -> auto-checks demo_complete_payment,
  // and verify both checkout and success dialog views expose accessible names.
  await page.getByRole('button', { name: /Place Order/ }).click();
  const checkout = page.getByTestId('prepaid-checkout-modal');
  await expect(checkout).toHaveAccessibleName('Checkout');
  await expect(checkout.getByRole('button', { name: /^Tax / })).toBeVisible();
  await checkout.getByRole('button', { name: 'Cash', exact: true }).click();
  await checkout.getByRole('button', { name: /Confirm Payment/ }).click();
  await expect(checkout.getByText('Payment recorded!', { exact: true })).toBeVisible();
  await expect(checkout).toHaveAccessibleName('Payment recorded!');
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

  // Step 4: Navigate to Products / Settings -> auto-checks demo_explore_settings and enters
  // the 4/4 completion state ("All set" badge, celebration banner, and Done action).
  await page.getByTestId('onboarding-step-demo_explore_settings').click();
  await page.waitForURL(/\/products(?:\/|$)/, { timeout: 15000 });
  await expect(page.getByTestId('onboarding-complete-banner')).toBeVisible();
  await expect(page.getByTestId('onboarding-progress')).toContainText('4/4');
  await page.getByTestId('onboarding-done-btn').click();
  await expect(card).toHaveCount(0);
});

test('Demo Mode virtual receipt step waits for an actual receipt before completing', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  const printsState: typeof DEFAULT_VIRTUAL_PRINTS = [];
  await startMockedSession(page, { role: 'owner', demo: true, virtualPrints: printsState });

  await page.goto(`${BASE}/pos`);
  await expect(page.getByTestId('onboarding-card')).toBeVisible();

  // Opening virtual printer when no receipts exist must NOT complete demo_view_receipt.
  await page.getByTestId('onboarding-step-demo_view_receipt').click();
  await expect(page.getByText('Nothing has been printed yet', { exact: false })).toBeVisible();
  await expect(page.getByTestId('onboarding-step-demo_view_receipt')).toHaveAttribute(
    'data-completed',
    'false',
  );

  // Once a receipt exists in /api/demo/virtual-prints, inspecting it completes the step.
  printsState.push(DEFAULT_VIRTUAL_PRINTS[0]);
  await expect(page.getByText('DEMO BEAN CAFE', { exact: false })).toBeVisible({ timeout: 6000 });
  await expect(page.getByTestId('onboarding-step-demo_view_receipt')).toHaveAttribute(
    'data-completed',
    'true',
  );
});

test('Mobile 390x844, tablet 1024x768, dark mode, and SPA revisit collapse stay clean', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await startMockedSession(page, { role: 'owner', demo: false });

  await page.goto(`${BASE}/pos`);
  const card = page.getByTestId('onboarding-card');
  await expect(card).toBeVisible();

  // Collapse button must stay fully inside onboarding-card and viewport on mobile 390x844,
  // and onboarding-card must not overlap the floating mobile Cart FAB.
  const cardBox = await card.boundingBox();
  const collapseBox = await page.getByTestId('onboarding-collapse-btn').boundingBox();
  const cartFabBox = await page.getByRole('button', { name: 'Cart', exact: true }).boundingBox();
  expect(cardBox).not.toBeNull();
  expect(collapseBox).not.toBeNull();
  expect(cartFabBox).not.toBeNull();
  expect(collapseBox!.x + collapseBox!.width).toBeLessThanOrEqual(cardBox!.x + cardBox!.width + 1);
  expect(collapseBox!.x + collapseBox!.width).toBeLessThanOrEqual(390);
  expect(cardBox!.y + cardBox!.height).toBeLessThanOrEqual(cartFabBox!.y + 1);

  // Tablet 1024x768 step titles remain untruncated (scrollWidth <= clientWidth) in both light and dark modes.
  await page.setViewportSize({ width: 1024, height: 768 });
  await page.evaluate(() => {
    document.documentElement.classList.add('dark');
  });
  await expect(card).toBeVisible();
  const firstStepTitleClipped = await page
    .getByTestId('onboarding-step-explore_pos')
    .evaluate((btn) => {
      const spans = btn.querySelectorAll('span');
      const titleSpan = spans[1];
      return titleSpan ? titleSpan.scrollWidth > titleSpan.clientWidth + 1 : false;
    });
  expect(firstStepTitleClipped).toBe(false);
  await page.evaluate(() => {
    document.documentElement.classList.remove('dark');
  });

  // SPA revisit: expand pill on /products -> sidebar navigate to /orders -> return to /products
  // must stay collapsed in the StatusBar pill instead of re-expanding.
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.goto(`${BASE}/products`);
  const statusBar = page.locator('footer').filter({ has: page.getByTestId('status-bar-cashier') });
  await expect(card).toHaveCount(0);
  await statusBar.getByTestId('onboarding-pill').click();
  await expect(card).toBeVisible();

  const pageTourBtn = page.locator('[data-tour="tour-page-button"]');
  await expect(pageTourBtn).toBeVisible();
  const pageTourBtnBox = await pageTourBtn.boundingBox();
  const productsCollapseBox = await page.getByTestId('onboarding-collapse-btn').boundingBox();
  const trailingStepBox = await page.getByTestId('onboarding-step-try_demo').boundingBox();
  expect(pageTourBtnBox).not.toBeNull();
  expect(productsCollapseBox).not.toBeNull();
  expect(trailingStepBox).not.toBeNull();
  expect(productsCollapseBox!.x + productsCollapseBox!.width).toBeLessThanOrEqual(
    pageTourBtnBox!.x + 1,
  );
  expect(trailingStepBox!.x + trailingStepBox!.width).toBeLessThanOrEqual(pageTourBtnBox!.x + 1);

  await page
    .getByRole('navigation', { name: 'Menu' })
    .getByRole('link', { name: 'Orders', exact: true })
    .click();
  await page.waitForURL(/\/orders(?:\/|$)/, { timeout: 15000 });
  await expect(card).toHaveCount(0);

  await page
    .getByRole('navigation', { name: 'Menu' })
    .getByRole('link', { name: 'Products', exact: true })
    .click();
  await page.waitForURL(/\/products(?:\/|$)/, { timeout: 15000 });
  await expect(card).toHaveCount(0);
  await expect(statusBar.getByTestId('onboarding-pill')).toBeVisible();
});

test('Demo Mode gates non-POS roles, scopes Cashier tour/steps, and tracks postpaid PaymentModal settlement', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 720 });

  // 1. Demo chef without pos.use never sees onboarding card or Settings/Support replay card.
  await startMockedSession(page, { role: 'chef', demo: true });
  await page.goto(`${BASE}/support`);
  await page.waitForTimeout(300);
  await expect(page.getByTestId('onboarding-card')).toHaveCount(0);
  await expect(page.getByTestId('onboarding-replay-card')).toHaveCount(0);

  // 2. Restricted Demo cashier (pos.use + orders.read only; payments.take & printing.execute denied)
  // omits payment/receipt steps, shows Orders-specific Explore copy, reaches 100% completion (2/2)
  // without issuing any forbidden /api/demo/virtual-prints request, and launches the shared POS tour.
  const cashierContext = await page
    .context()
    .browser()!
    .newContext({ viewport: { width: 1280, height: 720 } });
  const cashierPage = await cashierContext.newPage();
  try {
    let forbiddenVirtualPrintRequests = 0;
    await startMockedSession(cashierPage, {
      role: 'cashier',
      permissionIds: ['pos.use', 'orders.read'],
      demo: true,
    });
    await cashierPage.route('**/api/demo/virtual-prints**', async (route) => {
      forbiddenVirtualPrintRequests += 1;
      await route.fulfill({
        status: 403,
        contentType: 'application/json',
        body: JSON.stringify({ error: 'Forbidden' }),
      });
    });
    await cashierPage.goto(`${BASE}/pos`);
    await cashierPage.evaluate(() => {
      localStorage.setItem('flo-tour-progress:e2e-cashier:pos', 'pos-cart');
    });
    await expect(cashierPage.getByTestId('onboarding-card')).toBeVisible();
    await expect(cashierPage.getByTestId('onboarding-step-demo_complete_payment')).toHaveCount(0);
    await expect(cashierPage.getByTestId('onboarding-step-demo_view_receipt')).toHaveCount(0);
    await expect(cashierPage.getByTestId('onboarding-step-demo_explore_settings')).toContainText(
      'Review demo orders',
    );
    await cashierPage.getByTestId('onboarding-start-tour-btn').click();
    const cashierPopover = cashierPage.locator('[data-tour="tour-popover"]');
    await expect(cashierPopover).toBeVisible({ timeout: 10000 });
    await expect(cashierPopover.locator('p').first()).toContainText(/Step 1 of \d+/i);
    await cashierPage.keyboard.press('Escape');
    await expect(cashierPopover).toHaveCount(0);

    await cashierPage.getByText('Espresso', { exact: true }).first().click();
    await expect(cashierPage.getByTestId('onboarding-step-demo_add_item')).toHaveAttribute(
      'data-completed',
      'true',
    );
    await cashierPage.getByTestId('onboarding-step-demo_explore_settings').click();
    await cashierPage.waitForURL(/\/orders(?:\/|$)/, { timeout: 15000 });
    await expect(cashierPage.getByTestId('onboarding-complete-banner')).toBeVisible();
    await expect(cashierPage.getByTestId('onboarding-progress')).toContainText('2/2');
    expect(forbiddenVirtualPrintRequests).toBe(0);
  } finally {
    await cashierContext.close();
  }

  // 2b. Default Demo cashier can discover Getting Started & Quick Tour in Settings search (matching OnboardingReplayCard).
  const demoCashierSettingsContext = await page
    .context()
    .browser()!
    .newContext({ viewport: { width: 1280, height: 720 } });
  const demoCashierSettingsPage = await demoCashierSettingsContext.newPage();
  try {
    await startMockedSession(demoCashierSettingsPage, { role: 'cashier', demo: true });
    await demoCashierSettingsPage.goto(`${BASE}/settings`);
    await expect(demoCashierSettingsPage.getByTestId('onboarding-replay-card')).toBeVisible();
    await demoCashierSettingsPage.getByTestId('settings-search-input').fill('tour');
    await expect(
      demoCashierSettingsPage.getByTestId('settings-search-result-getting-started'),
    ).toBeVisible();
  } finally {
    await demoCashierSettingsContext.close();
  }

  // 3. Postpaid Demo payment settlement via PaymentModal on /orders auto-checks demo_complete_payment.
  const postpaidContext = await page
    .context()
    .browser()!
    .newContext({ viewport: { width: 1280, height: 720 } });
  const postpaidPage = await postpaidContext.newPage();
  try {
    await startMockedSession(postpaidPage, {
      role: 'owner',
      demo: true,
      billingType: 'postpaid',
      orders: [
        {
          id: 501,
          order_number: 'D-101',
          type: 'takeaway',
          status: 'served',
          total: 3.5,
          subtotal: 3.5,
          tax_amount: 0,
          created_at: new Date().toISOString(),
          items: [
            {
              id: 1,
              product_id: 101,
              product_name: 'Espresso',
              quantity: 1,
              price: 3.5,
              status: 'served',
            },
          ],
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
          bills: [
            {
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
          ],
        },
      ],
    });
    await postpaidPage.goto(`${BASE}/orders`);
    const orderRow = postpaidPage.getByText('D-101').first();
    await expect(orderRow).toBeVisible();
    await orderRow.click();
    const checkoutBtn = postpaidPage
      .getByRole('button', { name: /Checkout|Take Payment/i })
      .first();
    await expect(checkoutBtn).toBeVisible();
    await checkoutBtn.click();
    const payDialog = postpaidPage.locator('[role="dialog"][aria-modal="true"]').first();
    await expect(payDialog).toBeVisible();
    await expect(payDialog).toHaveAccessibleName('Payment');
    await payDialog.getByRole('button', { name: 'Cash', exact: true }).click();
    await payDialog.getByRole('button', { name: /^Pay\s+\$3\.50/i }).click();
    await expect(payDialog.getByText(/Payment recorded|Paid/i).first()).toBeVisible({
      timeout: 10000,
    });
    const doneBtn = payDialog.getByRole('button', { name: 'Done', exact: true });
    if (await doneBtn.isVisible().catch(() => false)) {
      await doneBtn.click();
    }
    await expect(payDialog).toHaveCount(0, { timeout: 10000 });
    const statusBar = postpaidPage
      .locator('footer')
      .filter({ has: postpaidPage.getByTestId('status-bar-cashier') });
    await statusBar.getByTestId('onboarding-pill').click();
    await expect(postpaidPage.getByTestId('onboarding-step-demo_complete_payment')).toHaveAttribute(
      'data-completed',
      'true',
    );
  } finally {
    await postpaidContext.close();
  }
});

test('DiagnosticsPromptCard keeps non-POS guide collapsed by default but allows explicit expand without overlap', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await startMockedSession(page, { role: 'owner', demo: false, showDiagnosticsPrompt: true });

  await page.goto(`${BASE}/settings`);
  const diagnosticsPrompt = page.getByTestId('diagnostics-prompt');
  await expect(diagnosticsPrompt).toBeVisible();

  const card = page.getByTestId('onboarding-card');
  const statusBar = page.locator('footer').filter({ has: page.getByTestId('status-bar-cashier') });
  await expect(card).toHaveCount(0);
  await expect(statusBar.getByTestId('onboarding-pill')).toBeVisible();

  await statusBar.getByTestId('onboarding-pill').click();
  await expect(card).toBeVisible();

  const collapseBox = await page.getByTestId('onboarding-collapse-btn').boundingBox();
  const promptBox = await diagnosticsPrompt.boundingBox();
  expect(collapseBox).not.toBeNull();
  expect(promptBox).not.toBeNull();
  expect(collapseBox!.y + collapseBox!.height).toBeLessThanOrEqual(promptBox!.y + 1);

  await page.getByTestId('onboarding-skip-btn').click();
  await expect(card).toHaveCount(0);

  await page.getByTestId('settings-show-onboarding-btn').click();
  await expect(card).toBeVisible();
});

test('a short screen keeps the status bar in view with the guide and the report prompt open', async ({
  page,
}) => {
  await page.setViewportSize({ width: 844, height: 390 });
  await startMockedSession(page, { role: 'owner', demo: false, showDiagnosticsPrompt: true });
  await page.goto(`${BASE}/settings`);
  await expect(page.getByTestId('diagnostics-prompt')).toBeVisible();

  const statusBar = page.locator('footer').filter({ has: page.getByTestId('status-bar-cashier') });
  await statusBar.getByTestId('onboarding-pill').click();
  await expect(page.getByTestId('onboarding-card')).toBeVisible();

  await expect(statusBar).toBeInViewport({ ratio: 1 });
  await page.getByTestId('diagnostics-prompt-dont-ask').click({ trial: true });
  await expect(page.getByTestId('diagnostics-prompt-dont-ask')).toBeInViewport({ ratio: 1 });
});

test('the 30-day question says what it is and a refusal is kept', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  productAnalyticsAnswers.length = 0;
  await startMockedSession(page, { role: 'owner', demo: false, reaskProductAnalytics: true });
  await page.goto(`${BASE}/settings`);

  const dialog = page.getByTestId('product-analytics-dialog');
  await expect(dialog).toBeVisible();
  await expect(page.getByTestId('product-analytics-off')).toBeVisible();
  await expect(page.getByTestId('product-analytics-reask-note')).toBeVisible();
  // Nothing is being sent at `off`, so the badge from the first-time question must be gone.
  await expect(dialog.getByText('Already on')).toHaveCount(0);

  // A dismiss keeps `off` and restarts the 30 days instead of asking on every launch.
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  expect(productAnalyticsAnswers.at(-1)).toMatchObject({ level: 'off' });

  // Saying no keeps `off` as well.
  productAnalyticsAnswers.length = 0;
  await page.reload();
  await expect(page.getByTestId('product-analytics-dialog')).toBeVisible();
  await page.getByTestId('product-analytics-off').click();
  await expect(page.getByTestId('product-analytics-dialog')).toHaveCount(0);
  expect(productAnalyticsAnswers.at(-1)).toMatchObject({ level: 'off' });
});
