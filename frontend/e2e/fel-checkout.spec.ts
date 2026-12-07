import { test, expect, type APIRequestContext, type Page, type Route } from '@playwright/test';
import {
  E2E_PASSWORD,
  getE2eToken,
  readOrdersLayout,
  setLanguage,
  setOrdersLayout,
  type E2EOrdersLayout,
} from './helpers/test-auth';
import { E2E_BASE_URL as BASE } from './helpers/urls';

/**
 * FEL (Guatemala electronic invoice) checkout.
 *
 * The backend never reaches the certifier here: `/api/fel/*` and the FEL flag are
 * simulated with page.route, and the paid bill read is patched to say an invoice is
 * required. Receipts go to a stubbed browser print window so the test can read the
 * ticket that was actually printed.
 */

const managerHeaders = {
  Authorization: `Bearer ${getE2eToken('e2e-manager', 'manager@flo.local', 'manager')}`,
};
const layoutToken = getE2eToken();

type PrintProbe = Window & { felPrinted?: string[] };

type FelView = Record<string, unknown>;

function felView(overrides: FelView = {}): FelView {
  return {
    status: 'none',
    documentId: null,
    serie: null,
    preimpreso: null,
    autorizacion: null,
    certifiedAt: null,
    numeroAcceso: null,
    receptorNit: null,
    receptorNombre: null,
    lastError: null,
    needsReview: false,
    contingencyAgeHours: null,
    print: null,
    ...overrides,
  };
}

const emitter = {
  nombreComercial: 'Cafe E2E',
  razonSocial: 'Cafe E2E, S.A.',
  nit: '1234567',
  direccion: 'Ciudad',
};

function certifiedView(receptorNit: string, receptorNombre: string): FelView {
  return felView({
    status: 'certified',
    documentId: 1,
    serie: 'E2ESERIE',
    preimpreso: '4321',
    autorizacion: 'E2E-AUTH-0001',
    certifiedAt: '2026-12-03 18:00:00',
    receptorNit,
    receptorNombre,
    print: {
      mode: 'certified',
      title: 'FACTURA',
      emitter,
      rows: [
        { label: 'Serie', value: 'E2ESERIE' },
        { label: 'Número', value: '4321' },
        { label: 'Autorización', value: 'E2E-AUTH-0001' },
        { label: 'NIT receptor', value: receptorNit },
        { label: 'Nombre receptor', value: receptorNombre },
      ],
      phrases: ['Sujeto a pagos trimestrales ISR'],
      legend: null,
      tipNote: null,
    },
  });
}

const externalView = felView({
  status: 'external',
  print: {
    mode: 'external',
    title: 'COMPROBANTE NO FISCAL',
    emitter,
    rows: [],
    phrases: [],
    legend: null,
    tipNote: null,
  },
});

const pendingView = felView({ status: 'pending', documentId: 1, receptorNit: 'CF' });

const contingencyView = felView({
  status: 'pending',
  documentId: 1,
  numeroAcceso: 100000007,
  receptorNit: 'CF',
  receptorNombre: 'Consumidor Final',
  contingencyAgeHours: 0,
  print: {
    mode: 'contingency',
    title: 'DOCUMENTO EN CONTINGENCIA',
    emitter,
    rows: [
      { label: 'No. de Acceso', value: '100000007' },
      { label: 'NIT receptor', value: 'CF' },
    ],
    phrases: ['Sujeto a pagos trimestrales ISR'],
    legend: 'Emisión en contingencia, obtenga su DTE certificado en el portal de SAT',
    tipNote: null,
  },
});

async function activeCategoryId(request: APIRequestContext): Promise<string> {
  const response = await request.get(`${BASE}/api/categories`, { headers: managerHeaders });
  expect(response.ok()).toBeTruthy();
  const categories = (await response.json()).categories as { id: string; is_active: boolean }[];
  const category = categories.find((candidate) => candidate.is_active);
  expect(category, 'an active category exists for the fixture product').toBeTruthy();
  return category!.id;
}

async function createOrder(
  request: APIRequestContext,
  productId: string,
  note: string,
  quantity = 1,
) {
  const response = await request.post(`${BASE}/api/orders`, {
    headers: managerHeaders,
    data: {
      type: 'dine_in',
      guest_count: 1,
      special_instructions: note,
      items: [{ product_id: productId, quantity }],
    },
  });
  expect(response.status(), 'the fixture order is created').toBe(201);
  return (await response.json()).order as { id: number; order_number: string };
}

/** Auto-print on, browser printing, and a fake print window that keeps each ticket's HTML. */
async function installPrintProbe(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const stored = JSON.parse(localStorage.getItem('pos-settings') || '{"state":{},"version":6}');
    stored.state.autoPrintBill = true;
    localStorage.setItem('pos-settings', JSON.stringify(stored));
    const printer = JSON.parse(
      localStorage.getItem('flo-printer-settings') || '{"state":{},"version":1}',
    );
    printer.state.printMethod = 'browser';
    localStorage.setItem('flo-printer-settings', JSON.stringify(printer));
    const probe = window as PrintProbe;
    probe.felPrinted = [];
    window.open = (() => {
      let html = '';
      const fake = {
        closed: false,
        onload: null,
        document: {
          readyState: 'complete',
          open: () => undefined,
          write: (chunk: string) => {
            html += chunk;
          },
          close: () => {
            probe.felPrinted!.push(html);
          },
        },
        addEventListener: () => undefined,
        focus: () => undefined,
        print: () => undefined,
        close: () => {
          fake.closed = true;
        },
      };
      return fake as unknown as Window;
    }) as typeof window.open;
  });
}

/**
 * FEL flag, plus the paid bill read reporting `paidFel` (by default: an invoice is
 * still required; `null` is what the backend answers when its FEL lookup fails).
 */
async function simulateFel(
  page: Page,
  enabled: boolean,
  paidFel: FelView | null = felView(),
): Promise<void> {
  await page.route('**/api/settings/fel_enabled', (route) =>
    route.fulfill({
      json: { setting: { key: 'fel_enabled', value: enabled ? 'true' : 'false' } },
    }),
  );
  await page.route(
    (url) => /^\/api\/bills\/\d+$/.test(url.pathname),
    async (route) => {
      if (route.request().method() !== 'GET') return route.fallback();
      const response = await route.fetch();
      const body = await response.json();
      if (enabled && body?.bill?.payment_status === 'paid') body.bill.fel = paidFel;
      await route.fulfill({ response, json: body });
    },
  );
}

/** Answers each certify/contingency call with the next queued view, recording the bodies. */
function felEndpoint(page: Page, action: 'certify' | 'contingency' | 'external', views: FelView[]) {
  const bodies: unknown[] = [];
  const gates: Array<Promise<void> | undefined> = [];
  void page.route(`**/api/fel/bills/*/${action}`, async (route: Route) => {
    if (route.request().method() !== 'POST') return route.fallback();
    const index = bodies.length;
    bodies.push(route.request().postDataJSON());
    await gates[index];
    await route.fulfill({ json: views[Math.min(index, views.length - 1)] });
  });
  return {
    bodies,
    /** Holds the nth call open until the returned release function runs. */
    hold(index: number): () => void {
      let release!: () => void;
      gates[index] = new Promise<void>((resolve) => {
        release = resolve;
      });
      return release;
    },
  };
}

async function login(page: Page): Promise<void> {
  await page.goto(`${BASE}/auth/login`);
  await page.locator('#email').fill('manager@flo.local');
  await page.locator('#password').fill(E2E_PASSWORD);
  await page.locator('button[type="submit"]').click();
  await page.waitForURL('**/pos/**', { timeout: 20000 });
  await setLanguage(page, 'en');
}

async function openCheckout(page: Page, orderNumber: string): Promise<void> {
  await page.goto(`${BASE}/orders`);
  const row = page
    .getByRole('button')
    .filter({ hasText: `#${orderNumber}` })
    .first();
  await expect(row).toBeVisible();
  await row.click();
  await page
    .getByRole('button', { name: /Checkout|Take Payment/ })
    .first()
    .click();
  await expect(page.getByRole('heading', { name: 'Payment' })).toBeVisible();
}

async function payViaApi(request: APIRequestContext, orderId: number): Promise<void> {
  const generated = await request.post(`${BASE}/api/bills/generate`, {
    headers: managerHeaders,
    data: { order_id: orderId },
  });
  expect(generated.status()).toBe(201);
  const bill = (await generated.json()).bill as { id: number; total: number };
  const paid = await request.post(`${BASE}/api/bills/${bill.id}/payment`, {
    headers: managerHeaders,
    data: { method: 'cash', amount: Number(bill.total) },
  });
  expect(paid.ok(), await paid.text()).toBeTruthy();
}

/** The FEL panel of a paid order reads `views` in turn (one per GET of the bill's FEL state). */
function felStateReads(page: Page, views: FelView[]): { reads: number } {
  const state = { reads: 0 };
  void page.route(
    (url) => /^\/api\/fel\/bills\/\d+$/.test(url.pathname),
    (route) => {
      if (route.request().method() !== 'GET') return route.fallback();
      const view = views[Math.min(state.reads, views.length - 1)];
      state.reads += 1;
      return route.fulfill({ json: view });
    },
  );
  return state;
}

async function openOrder(page: Page, orderNumber: string): Promise<void> {
  await page.goto(`${BASE}/orders`);
  const row = page
    .getByRole('button')
    .filter({ hasText: `#${orderNumber}` })
    .first();
  await expect(row).toBeVisible();
  await row.click();
}

/** Pays the balance in cash and leaves the completion screen with Done. */
/** Pays the whole bill in cash; `done: false` leaves the success screen open. */
async function payInCash(page: Page, { done = true }: { done?: boolean } = {}): Promise<void> {
  await page.getByTitle('Cash', { exact: true }).click();
  const paid = page.waitForResponse(
    (response) =>
      response.request().method() === 'POST' &&
      /^\/api\/bills\/[^/]+\/payments?$/.test(new URL(response.url()).pathname),
  );
  await page.getByRole('button', { name: /^Pay / }).click();
  const confirm = page.getByRole('button', { name: 'Pay', exact: true });
  if (await confirm.count()) await confirm.click();
  expect((await paid).status()).toBe(200);
  if (done) await page.getByRole('button', { name: 'Done', exact: true }).click();
}

async function setBillingType(request: APIRequestContext, billingType: string): Promise<string> {
  const current = await request.get(`${BASE}/api/settings/business`, { headers: managerHeaders });
  expect(current.ok()).toBeTruthy();
  const business = await current.json();
  const updated = await request.put(`${BASE}/api/settings/business`, {
    headers: managerHeaders,
    data: { ...business, billing_type: billingType },
  });
  expect(updated.ok()).toBeTruthy();
  return business.billing_type as string;
}

function printedTickets(page: Page): Promise<string[]> {
  return page.evaluate(() => (window as PrintProbe).felPrinted ?? []);
}

test.describe('FEL checkout', () => {
  let productId = '';
  let layoutBefore: E2EOrdersLayout = 'split';

  test.beforeAll(async ({ request }) => {
    const suffix = Math.random().toString(36).slice(2, 8);
    const response = await request.post(`${BASE}/api/products`, {
      headers: managerHeaders,
      data: {
        name: `FEL platter ${suffix}`,
        category_id: await activeCategoryId(request),
        price: 100,
        tax_category_id: null,
        tax_behavior: 'exempt',
      },
    });
    expect(response.status()).toBe(201);
    productId = (await response.json()).product.id as string;
  });

  test.afterAll(async ({ request }) => {
    await request.delete(`${BASE}/api/products/${productId}`, { headers: managerHeaders });
  });

  test.beforeEach(async ({ page }) => {
    layoutBefore = await readOrdersLayout(page, BASE, layoutToken);
    await setOrdersLayout(page, 'split', BASE, layoutToken);
    await installPrintProbe(page);
  });

  test.afterEach(async ({ page }) => {
    await setOrdersLayout(page, layoutBefore, BASE, layoutToken);
  });

  test('certified on first try prints without dialog', async ({ page, request }) => {
    const order = await createOrder(request, productId, 'FEL certified first try');
    await simulateFel(page, true);
    const certify = felEndpoint(page, 'certify', [certifiedView('12345679', 'CLIENTE E2E')]);
    const releaseCertify = certify.hold(0);

    await login(page);
    await openCheckout(page, order.order_number);
    await expect(page.getByTestId('fel-nit-required-hint')).toHaveCount(0);
    await page.getByTestId('fel-nit-input').fill('12345679');
    await payInCash(page);

    const dialog = page.getByTestId('fel-certify-dialog');
    await expect(dialog).toContainText('Certifying…');
    expect(await printedTickets(page), 'nothing prints while certifying').toEqual([]);
    releaseCertify();

    await expect.poll(async () => (await printedTickets(page)).length).toBe(1);
    const [ticket] = await printedTickets(page);
    expect(ticket).toContain('FACTURA');
    expect(ticket).toContain('E2E-AUTH-0001');
    expect(certify.bodies).toEqual([{ receptor: '12345679' }]);
    await expect(dialog).toHaveCount(0);
    await expect(page.getByTestId('fel-retry')).toHaveCount(0);
  });

  test('invoiced outside at checkout marks the bill and prints a non-fiscal ticket', async ({
    page,
    request,
  }) => {
    const order = await createOrder(request, productId, 'FEL external checkout');
    await simulateFel(page, true);
    felStateReads(page, [felView()]);
    const certify = felEndpoint(page, 'certify', [certifiedView('CF', 'Consumidor Final')]);
    const external = felEndpoint(page, 'external', [externalView]);

    await login(page);
    await openCheckout(page, order.order_number);
    await expect(page.getByTestId('fel-invoice-here')).toHaveAttribute('aria-checked', 'true');
    await page.getByTestId('fel-invoice-external').click();
    await expect(page.getByTestId('fel-invoice-external')).toHaveAttribute('aria-checked', 'true');
    await expect(page.getByTestId('fel-nit-input')).toHaveCount(0);
    await payInCash(page);

    await expect.poll(async () => (await printedTickets(page)).length).toBe(1);
    const [ticket] = await printedTickets(page);
    expect(ticket).toContain('COMPROBANTE NO FISCAL');
    expect(ticket).not.toContain('FACTURA');
    expect(external.bodies).toHaveLength(1);
    expect(certify.bodies).toEqual([]);
    await expect(page.getByTestId('fel-certify-dialog')).toHaveCount(0);
  });

  test('the outside mark is sent when the payment succeeds, before Done', async ({
    page,
    request,
  }) => {
    const order = await createOrder(request, productId, 'FEL external before done');
    await simulateFel(page, true);
    felStateReads(page, [felView()]);
    const certify = felEndpoint(page, 'certify', [certifiedView('CF', 'Consumidor Final')]);
    const external = felEndpoint(page, 'external', [externalView]);

    await login(page);
    await openCheckout(page, order.order_number);
    await page.getByTestId('fel-invoice-external').click();
    await payInCash(page, { done: false });

    await expect.poll(() => external.bodies.length).toBe(1);
    await expect(page.getByRole('button', { name: 'Done', exact: true })).toBeVisible();
    expect(await printedTickets(page), 'nothing prints before Done').toEqual([]);
    expect(certify.bodies).toEqual([]);

    await page.getByRole('button', { name: 'Done', exact: true }).click();
    await expect.poll(async () => (await printedTickets(page)).length).toBe(1);
    expect((await printedTickets(page))[0]).toContain('COMPROBANTE NO FISCAL');
    expect(external.bodies, 'Done does not mark again').toHaveLength(1);
    expect(certify.bodies).toEqual([]);
  });

  test('a refused outside mark explains why and certifies normally', async ({ page, request }) => {
    const order = await createOrder(request, productId, 'FEL external refused');
    await simulateFel(page, true);
    felStateReads(page, [felView()]);
    const certify = felEndpoint(page, 'certify', [certifiedView('CF', 'Consumidor Final')]);
    let externalCalls = 0;
    await page.route('**/api/fel/bills/*/external', (route) => {
      externalCalls += 1;
      return route.fulfill({
        status: 409,
        json: { code: 'fel_external_not_allowed', error: 'No se puede marcar' },
      });
    });

    await login(page);
    await openCheckout(page, order.order_number);
    await page.getByTestId('fel-invoice-external').click();
    await payInCash(page);

    await expect(
      page.getByText('cannot be marked as invoiced outside FloCafe', { exact: false }),
    ).toBeVisible();
    await expect.poll(async () => (await printedTickets(page)).length).toBe(1);
    expect((await printedTickets(page))[0]).toContain('E2E-AUTH-0001');
    expect(externalCalls).toBe(1);
    expect(certify.bodies).toEqual([{}]);
  });

  for (const choice of ['retry', 'invoice'] as const) {
    test(`a failed outside mark asks the cashier and never certifies on its own (${choice})`, async ({
      page,
      request,
    }) => {
      const order = await createOrder(request, productId, `FEL external failed ${choice}`);
      await simulateFel(page, true);
      felStateReads(page, [felView()]);
      const certify = felEndpoint(page, 'certify', [certifiedView('CF', 'Consumidor Final')]);
      let markCalls = 0;
      await page.route('**/api/fel/bills/*/external', (route) => {
        markCalls += 1;
        return markCalls === 1
          ? route.fulfill({ status: 500, json: { error: 'Internal error' } })
          : route.fulfill({ json: externalView });
      });

      await login(page);
      await openCheckout(page, order.order_number);
      await page.getByTestId('fel-invoice-external').click();
      await payInCash(page, { done: false });

      const dialog = page.getByTestId('fel-certify-dialog');
      await expect(dialog, 'the failure is shown right after payment').toHaveAttribute(
        'data-phase',
        'markFailed',
      );
      await expect(dialog).toContainText('could not be marked as invoiced outside');
      expect(markCalls).toBe(1);
      expect(certify.bodies, 'a failed mark is never followed by certification').toEqual([]);
      expect(await printedTickets(page)).toEqual([]);

      if (choice === 'retry') {
        await dialog.getByTestId('fel-retry-mark').click();
        await expect(dialog).toHaveCount(0);
        await page.getByRole('button', { name: 'Done', exact: true }).click();
        await expect.poll(async () => (await printedTickets(page)).length).toBe(1);
        expect((await printedTickets(page))[0]).toContain('COMPROBANTE NO FISCAL');
        expect(markCalls).toBe(2);
        expect(certify.bodies).toEqual([]);
      } else {
        await dialog.getByTestId('fel-invoice-here-instead').click();
        await expect(dialog).toHaveCount(0);
        await page.getByRole('button', { name: 'Done', exact: true }).click();
        await expect.poll(async () => (await printedTickets(page)).length).toBe(1);
        expect((await printedTickets(page))[0]).toContain('E2E-AUTH-0001');
        expect(markCalls).toBe(1);
        expect(certify.bodies).toEqual([{}]);
      }
      await expect(dialog).toHaveCount(0);
    });
  }

  test('pending shows retry then contingency and prints contingency ticket', async ({
    page,
    request,
  }) => {
    const order = await createOrder(request, productId, 'FEL pending then contingency');
    await simulateFel(page, true);
    const certify = felEndpoint(page, 'certify', [pendingView, pendingView]);
    const contingency = felEndpoint(page, 'contingency', [contingencyView]);

    await login(page);
    await openCheckout(page, order.order_number);
    await payInCash(page);

    const dialog = page.getByTestId('fel-certify-dialog');
    await expect(dialog).toHaveAttribute('data-phase', 'pending');
    await expect(dialog.getByTestId('fel-retry')).toBeVisible();
    await expect(dialog.getByTestId('fel-contingency')).toBeVisible();

    await dialog.getByTestId('fel-retry').click();
    await expect.poll(() => certify.bodies.length).toBe(2);
    await expect(dialog).toHaveAttribute('data-phase', 'pending');
    expect(await printedTickets(page), 'a pending invoice is never handed over').toEqual([]);

    await dialog.getByTestId('fel-contingency').click();
    await expect.poll(async () => (await printedTickets(page)).length).toBe(1);
    const [ticket] = await printedTickets(page);
    expect(ticket).toContain('DOCUMENTO EN CONTINGENCIA');
    expect(ticket).toContain('100000007');
    expect(ticket).not.toContain('Autorización');
    expect(contingency.bodies).toEqual([{}]);
    await expect(dialog).toHaveCount(0);
  });

  test('rejected shows Ainnova message and retry with corrected NIT', async ({ page, request }) => {
    const order = await createOrder(request, productId, 'FEL rejected then corrected');
    await simulateFel(page, true);
    const ainnovaMessage = 'El NIT del receptor no es válido en SAT';
    const certify = felEndpoint(page, 'certify', [
      felView({
        status: 'rejected',
        documentId: 1,
        receptorNit: '9997',
        lastError: ainnovaMessage,
      }),
      certifiedView('1000002K', 'CLIENTE CORREGIDO'),
    ]);

    await login(page);
    await openCheckout(page, order.order_number);
    await page.getByTestId('fel-nit-input').fill('9997');
    await payInCash(page);

    const dialog = page.getByTestId('fel-certify-dialog');
    await expect(dialog).toHaveAttribute('data-phase', 'rejected');
    await expect(dialog.getByTestId('fel-error')).toHaveText(ainnovaMessage);
    await expect(dialog).toContainText('The certifier rejected the invoice');
    await expect(dialog.getByTestId('fel-contingency')).toHaveCount(0);
    const nit = dialog.getByTestId('fel-dialog-nit');
    await expect(nit).toHaveValue('9997');
    await nit.fill('1000002K');
    await dialog.getByTestId('fel-retry').click();

    await expect.poll(async () => (await printedTickets(page)).length).toBe(1);
    expect(certify.bodies).toEqual([{ receptor: '9997' }, { receptor: '1000002K' }]);
    expect((await printedTickets(page))[0]).toContain('CLIENTE CORREGIDO');
    await expect(dialog).toHaveCount(0);
  });

  test('from Q2,500 checkout cannot be paid until a NIT is entered', async ({ page, request }) => {
    const order = await createOrder(request, productId, 'FEL NIT required at checkout', 30);
    await simulateFel(page, true);
    const certify = felEndpoint(page, 'certify', [certifiedView('1000002K', 'CLIENTE GRANDE')]);

    await login(page);
    await openCheckout(page, order.order_number);
    await expect(page.getByTestId('fel-nit-required-hint')).toBeVisible();
    await page.getByTitle('Cash', { exact: true }).click();
    const pay = page.getByRole('button', { name: /^Pay / });
    await expect(pay, 'empty NIT blocks the payment').toBeDisabled();
    await page.getByTestId('fel-nit-input').fill('cf');
    await expect(pay, '"CF" is Consumidor Final and still blocks').toBeDisabled();
    await page.getByTestId('fel-nit-input').fill('1000002K');
    await expect(page.getByTestId('fel-nit-required-hint')).toHaveCount(0);
    await expect(pay).toBeEnabled();

    await payInCash(page);
    await expect.poll(async () => (await printedTickets(page)).length).toBe(1);
    expect(certify.bodies).toEqual([{ receptor: '1000002K' }]);
  });

  test('a mistyped NIT or CUI blocks checkout until it is corrected', async ({ page, request }) => {
    const order = await createOrder(request, productId, 'FEL mistyped NIT at checkout');
    await simulateFel(page, true);
    const certify = felEndpoint(page, 'certify', [certifiedView('63109484', 'CLIENTE VALIDO')]);

    await login(page);
    await openCheckout(page, order.order_number);
    await page.getByTitle('Cash', { exact: true }).click();
    const pay = page.getByRole('button', { name: /^Pay / });
    const nit = page.getByTestId('fel-nit-input');
    const hint = page.getByTestId('fel-nit-invalid-hint');

    await nit.fill('63');
    await expect(pay, 'a NIT with a wrong check digit blocks the payment').toBeDisabled();
    await expect(hint).toContainText('NIT');
    await nit.fill('3234975011601');
    await expect(pay, 'a CUI with a wrong check digit blocks the payment').toBeDisabled();
    await expect(hint).toContainText('CUI');
    await nit.fill('63109484');
    await expect(hint).toHaveCount(0);
    await expect(pay).toBeEnabled();

    await payInCash(page);
    await expect.poll(async () => (await printedTickets(page)).length).toBe(1);
    expect(certify.bodies).toEqual([{ receptor: '63109484' }]);
  });

  test('from Q2,500 invoicing outside needs no NIT', async ({ page, request }) => {
    const order = await createOrder(request, productId, 'FEL large sale outside', 30);
    await simulateFel(page, true);
    felStateReads(page, [felView()]);
    felEndpoint(page, 'external', [externalView]);

    await login(page);
    await openCheckout(page, order.order_number);
    await page.getByTestId('fel-invoice-external').click();
    await page.getByTitle('Cash', { exact: true }).click();
    await expect(page.getByRole('button', { name: /^Pay / })).toBeEnabled();
  });

  test('a CUI unknown to SAT explains the generic Ainnova error', async ({ page, request }) => {
    const order = await createOrder(request, productId, 'FEL CUI unknown to SAT');
    await simulateFel(page, true);
    const ainnovaMessage = 'ERROR: XML INVALIDO No Valida Genera Documento';
    felEndpoint(page, 'certify', [
      felView({
        status: 'rejected',
        documentId: 1,
        receptorNit: '3234975001601',
        lastError: ainnovaMessage,
      }),
    ]);

    await login(page);
    await openCheckout(page, order.order_number);
    await page.getByTestId('fel-nit-input').fill('3234975001601');
    await payInCash(page);

    const dialog = page.getByTestId('fel-certify-dialog');
    await expect(dialog).toHaveAttribute('data-phase', 'rejected');
    await expect(dialog.getByTestId('fel-error')).toHaveText(ainnovaMessage);
    await expect(dialog.getByTestId('fel-cui-not-found')).toContainText(
      'could not validate this CUI',
    );
    expect(await printedTickets(page), 'nothing prints for a rejected invoice').toEqual([]);
  });

  test('a NIT hold asks for the NIT instead of a manager review', async ({ page, request }) => {
    const order = await createOrder(request, productId, 'FEL NIT hold');
    await simulateFel(page, true);
    const certify = felEndpoint(page, 'certify', [
      felView({
        status: 'rejected',
        documentId: 1,
        receptorNit: 'CF',
        lastError: 'internal:fel_nit_required',
        needsReview: true,
      }),
      certifiedView('1000002K', 'CLIENTE IDENTIFICADO'),
    ]);

    await login(page);
    await openCheckout(page, order.order_number);
    await payInCash(page);

    const dialog = page.getByTestId('fel-certify-dialog');
    await expect(dialog).toHaveAttribute('data-phase', 'rejected');
    await expect(dialog.getByTestId('fel-error')).toContainText('NIT');
    await expect(dialog).toContainText("Check the customer's NIT");
    await expect(dialog).not.toContainText('The certifier rejected the invoice');
    await dialog.getByTestId('fel-dialog-nit').fill('1000002K');
    await dialog.getByTestId('fel-retry').click();

    await expect.poll(async () => (await printedTickets(page)).length).toBe(1);
    expect(certify.bodies).toEqual([{}, { receptor: '1000002K' }]);
    await expect(dialog).toHaveCount(0);
  });

  test('a document being voided is not printed', async ({ page, request }) => {
    const order = await createOrder(request, productId, 'FEL voiding');
    await simulateFel(page, true, felView({ status: 'voiding', documentId: 1, receptorNit: 'CF' }));
    const certify = felEndpoint(page, 'certify', [pendingView]);

    await login(page);
    await openCheckout(page, order.order_number);
    await payInCash(page);

    const dialog = page.getByTestId('fel-certify-dialog');
    await expect(dialog).toHaveAttribute('data-phase', 'voiding');
    await expect(dialog.getByTestId('fel-contingency')).toHaveCount(0);
    await expect(dialog.getByTestId('fel-retry')).toHaveCount(0);
    await dialog.getByTestId('fel-cancel').click();
    await expect(dialog).toHaveCount(0);
    expect(await printedTickets(page)).toEqual([]);
    expect(certify.bodies).toEqual([]);
  });

  test('closing the dialog prints nothing', async ({ page, request }) => {
    const order = await createOrder(request, productId, 'FEL dialog cancelled');
    await simulateFel(page, true);
    felEndpoint(page, 'certify', [pendingView]);

    await login(page);
    await openCheckout(page, order.order_number);
    await payInCash(page);

    const dialog = page.getByTestId('fel-certify-dialog');
    await expect(dialog).toHaveAttribute('data-phase', 'pending');
    await dialog.getByTestId('fel-cancel').click();
    await expect(dialog).toHaveCount(0);
    expect(await printedTickets(page)).toEqual([]);
  });

  test('unreadable FEL state is certified before printing', async ({ page, request }) => {
    const order = await createOrder(request, productId, 'FEL lookup failed');
    await simulateFel(page, true, null);
    const certify = felEndpoint(page, 'certify', [certifiedView('CF', 'Consumidor Final')]);
    const releaseCertify = certify.hold(0);

    await login(page);
    await openCheckout(page, order.order_number);
    await payInCash(page);

    await expect.poll(() => certify.bodies.length).toBe(1);
    expect(await printedTickets(page), 'no plain receipt while the state is unknown').toEqual([]);
    releaseCertify();
    await expect.poll(async () => (await printedTickets(page)).length).toBe(1);
    expect((await printedTickets(page))[0]).toContain('E2E-AUTH-0001');
    expect(certify.bodies).toEqual([{}]);
    await expect(page.getByTestId('fel-certify-dialog')).toHaveCount(0);
  });

  test('unreadable FEL state on a tenant without FEL prints normally', async ({
    page,
    request,
  }) => {
    const order = await createOrder(request, productId, 'FEL lookup failed, not required');
    await simulateFel(page, true, null);
    const certify = felEndpoint(page, 'certify', [felView({ status: 'not_required' })]);
    const releaseCertify = certify.hold(0);

    await login(page);
    await openCheckout(page, order.order_number);
    await payInCash(page);

    await expect.poll(() => certify.bodies.length).toBe(1);
    await expect(page.getByTestId('fel-certify-dialog')).toHaveCount(0);
    releaseCertify();
    await expect.poll(async () => (await printedTickets(page)).length).toBe(1);
    const [ticket] = await printedTickets(page);
    expect(ticket).not.toContain('FACTURA');
    expect(ticket).not.toContain('DOCUMENTO EN CONTINGENCIA');
    await expect(page.getByTestId('fel-certify-dialog')).toHaveCount(0);
  });

  test('unreachable certifier after an unreadable state prints only in contingency', async ({
    page,
    request,
  }) => {
    const order = await createOrder(request, productId, 'FEL lookup failed, certify down');
    await simulateFel(page, true, null);
    let certifyCalls = 0;
    await page.route('**/api/fel/bills/*/certify', (route) => {
      certifyCalls += 1;
      return route.fulfill({ status: 503, json: { error: 'Service unavailable' } });
    });
    const contingency = felEndpoint(page, 'contingency', [contingencyView]);

    await login(page);
    await openCheckout(page, order.order_number);
    await payInCash(page);

    const dialog = page.getByTestId('fel-certify-dialog');
    await expect(dialog).toHaveAttribute('data-phase', 'pending');
    await expect(dialog.getByTestId('fel-error')).toBeVisible();
    expect(certifyCalls).toBe(1);
    expect(await printedTickets(page)).toEqual([]);

    await dialog.getByTestId('fel-retry').click();
    await expect.poll(() => certifyCalls).toBe(2);
    await expect(dialog).toHaveAttribute('data-phase', 'pending');
    expect(await printedTickets(page)).toEqual([]);

    await dialog.getByTestId('fel-contingency').click();
    await expect.poll(async () => (await printedTickets(page)).length).toBe(1);
    expect((await printedTickets(page))[0]).toContain('DOCUMENTO EN CONTINGENCIA');
    expect(contingency.bodies).toEqual([{}]);
    await expect(dialog).toHaveCount(0);
  });

  test('prepaid checkout sends the typed NIT and prints the invoice', async ({ page, request }) => {
    const billingBefore = await setBillingType(request, 'prepaid');
    try {
      await simulateFel(page, true);
      await page.route(
        (url) => /^\/api\/fel\/bills\/\d+$/.test(url.pathname),
        (route) =>
          route.request().method() === 'GET'
            ? route.fulfill({ json: felView() })
            : route.fallback(),
      );
      const certify = felEndpoint(page, 'certify', [certifiedView('7654324', 'CLIENTE PREPAGO')]);

      await login(page);
      await page.goto(`${BASE}/pos`);
      await page.getByTestId('pos-product-card').first().click();
      const addToCart = page.getByRole('button', { name: /Add to Cart/ });
      if (await addToCart.count()) await addToCart.click();
      await page.getByRole('button', { name: 'Place Order' }).click();
      const checkout = page.getByTestId('prepaid-checkout-modal');
      await expect(checkout.getByRole('button', { name: /^Tax / })).toBeVisible();
      await checkout.getByTestId('fel-nit-input').fill('7654324');
      await checkout.getByRole('button', { name: 'Cash', exact: true }).click();
      await checkout.getByRole('button', { name: /Confirm Payment/ }).click();

      await expect.poll(async () => (await printedTickets(page)).length).toBe(1);
      expect(certify.bodies).toEqual([{ receptor: '7654324' }]);
      expect((await printedTickets(page))[0]).toContain('CLIENTE PREPAGO');
      await expect(page.getByTestId('fel-certify-dialog')).toHaveCount(0);
    } finally {
      await setBillingType(request, billingBefore);
    }
  });

  test('prepaid checkout invoiced outside prints a non-fiscal ticket', async ({
    page,
    request,
  }) => {
    const billingBefore = await setBillingType(request, 'prepaid');
    try {
      await simulateFel(page, true);
      await page.route(
        (url) => /^\/api\/fel\/bills\/\d+$/.test(url.pathname),
        (route) =>
          route.request().method() === 'GET'
            ? route.fulfill({ json: felView() })
            : route.fallback(),
      );
      const certify = felEndpoint(page, 'certify', [certifiedView('CF', 'Consumidor Final')]);
      const external = felEndpoint(page, 'external', [externalView]);

      await login(page);
      await page.goto(`${BASE}/pos`);
      await page.getByTestId('pos-product-card').first().click();
      const addToCart = page.getByRole('button', { name: /Add to Cart/ });
      if (await addToCart.count()) await addToCart.click();
      await page.getByRole('button', { name: 'Place Order' }).click();
      const checkout = page.getByTestId('prepaid-checkout-modal');
      await expect(checkout.getByRole('button', { name: /^Tax / })).toBeVisible();
      await checkout.getByTestId('fel-invoice-external').click();
      await expect(checkout.getByTestId('fel-nit-input')).toHaveCount(0);
      await checkout.getByRole('button', { name: 'Cash', exact: true }).click();
      await checkout.getByRole('button', { name: /Confirm Payment/ }).click();

      await expect.poll(async () => (await printedTickets(page)).length).toBe(1);
      expect((await printedTickets(page))[0]).toContain('COMPROBANTE NO FISCAL');
      expect(external.bodies).toHaveLength(1);
      expect(certify.bodies).toEqual([]);
      await expect(page.getByTestId('fel-certify-dialog')).toHaveCount(0);
    } finally {
      await setBillingType(request, billingBefore);
    }
  });

  test('order panel unmarks an outside sale and certifies it in FloCafe', async ({
    page,
    request,
  }) => {
    const order = await createOrder(request, productId, 'FEL panel unmark');
    await payViaApi(request, order.id);
    await simulateFel(page, true);
    felStateReads(page, [externalView]);
    const requests: string[] = [];
    await page.route('**/api/fel/bills/*/external', (route) => {
      requests.push(route.request().method());
      return route.fulfill({ json: felView() });
    });
    const certify = felEndpoint(page, 'certify', [certifiedView('1000002K', 'CLIENTE PANEL')]);
    await page.route('**/api/fel/bills/*/certify', (route) => {
      requests.push('CERTIFY');
      return route.fallback();
    });

    await login(page);
    await openOrder(page, order.order_number);
    const row = page.getByTestId('fel-bill-row');
    await expect(row).toContainText('Invoiced outside');
    await expect(row.getByTestId('fel-mark-external')).toHaveCount(0);
    await row.getByTestId('fel-invoice-in-flocafe').click();
    await row.getByTestId('fel-correct-receiver-nit').fill('1000002K');
    await row.getByTestId('fel-edit-submit').click();

    await expect(row).toContainText('Certified');
    expect(requests).toEqual(['DELETE', 'CERTIFY']);
    expect(certify.bodies).toEqual([{ receptor: '1000002K' }]);
  });

  test('order panel marks an uncertified sale as invoiced outside', async ({ page, request }) => {
    const order = await createOrder(request, productId, 'FEL panel mark');
    await payViaApi(request, order.id);
    await simulateFel(page, true);
    felStateReads(page, [pendingView]);
    const external = felEndpoint(page, 'external', [externalView]);

    await login(page);
    await openOrder(page, order.order_number);
    const row = page.getByTestId('fel-bill-row');
    await expect(row).toContainText('Pending');
    await row.getByTestId('fel-mark-external').click();

    await expect(row).toContainText('Invoiced outside');
    expect(external.bodies).toHaveLength(1);
    await expect(row.getByTestId('fel-invoice-in-flocafe')).toBeVisible();
  });

  test('NIT field hidden when FEL disabled', async ({ page, request }) => {
    const order = await createOrder(request, productId, 'FEL disabled');
    await simulateFel(page, false);
    let felCalls = 0;
    await page.route('**/api/fel/bills/**', (route) => {
      felCalls += 1;
      return route.fallback();
    });

    await login(page);
    await openCheckout(page, order.order_number);
    await expect(page.getByTestId('fel-nit-input')).toHaveCount(0);
    await expect(page.getByTestId('fel-invoice-choice')).toHaveCount(0);
    await payInCash(page);

    await expect.poll(async () => (await printedTickets(page)).length).toBe(1);
    await expect(page.getByTestId('fel-certify-dialog')).toHaveCount(0);
    expect(felCalls, 'a bill the backend reads as not required is never certified').toBe(0);
  });
});
