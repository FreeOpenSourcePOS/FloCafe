import net, { type AddressInfo } from 'node:net';
import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import { E2E_BASE_URL, E2E_KDS_BASE_URL, E2E_SERVER_APP_BASE_URL } from './helpers/urls';
import { E2E_PASSWORD, getE2eToken } from './helpers/test-auth';
import { openOrderOverflowMenu, overlay } from './ops-admin/helpers';

const headers = {
  Authorization: `Bearer ${getE2eToken('e2e-manager', 'manager@flo.local', 'manager')}`,
};

/** A kitchen printer on a real socket, so these tests cover the whole path to the paper. */
class TicketPrinter {
  tickets: string[] = [];
  port = 0;
  private server: net.Server | null = null;

  async start() {
    this.server = net.createServer((socket) => {
      let job = '';
      socket.on('error', () => {});
      socket.on('data', (chunk) => {
        job += chunk.toString('latin1');
        if (/\x10\x04[\x01-\x04]$/.test(job)) socket.write(Buffer.from([0x12]));
      });
      socket.on('close', () => job && this.tickets.push(job));
    });
    await new Promise<void>((resolve) =>
      this.server!.listen(this.port, '127.0.0.1', () => resolve()),
    );
    this.port = (this.server.address() as AddressInfo).port;
  }

  async stop() {
    await new Promise((resolve) => (this.server ? this.server.close(resolve) : resolve(null)));
    this.server = null;
  }
}

const printer = new TicketPrinter();
let printerId = '';
let stationId = '';

// A station of its own keeps these tests apart from printers other specs leave behind.
test.beforeAll(async ({ playwright }) => {
  await printer.start();
  const request = await playwright.request.newContext();
  const added = await request.post(`${E2E_BASE_URL}/api/printers`, {
    headers,
    data: {
      name: 'E2E Ticket Printer',
      connection_type: 'network',
      ip_address: '127.0.0.1',
      port: printer.port,
    },
  });
  expect(added.ok()).toBeTruthy();
  printerId = (await added.json()).printer.id;
  const station = await request.post(`${E2E_BASE_URL}/api/kitchen-stations`, {
    headers,
    data: { name: 'E2E Pass', printer_id: printerId, routing_mode: 'rest' },
  });
  expect(station.ok(), await station.text()).toBeTruthy();
  const body = await station.json();
  stationId = body.kitchenStation.id;
  await request.dispose();
});

test.afterAll(async ({ playwright }) => {
  const request = await playwright.request.newContext();
  // Leftover warnings would sit above every page that later specs measure.
  const missed = await request.get(`${E2E_BASE_URL}/api/kitchen-tickets/unprinted`, { headers });
  for (const { id } of (await missed.json()).tickets) {
    await request.post(`${E2E_BASE_URL}/api/kitchen-tickets/unprinted/${id}/dismiss`, { headers });
  }
  await request.delete(`${E2E_BASE_URL}/api/kitchen-stations/${stationId}`, { headers });
  await request.delete(`${E2E_BASE_URL}/api/printers/${printerId}`, { headers });
  await request.dispose();
  await printer.stop();
});

test.beforeEach(() => {
  printer.tickets = [];
});

async function createOrder(request: APIRequestContext, data: Record<string, unknown> = {}) {
  const created = await request.post(`${E2E_BASE_URL}/api/orders`, {
    headers,
    data: { type: 'takeaway', items: [{ product_id: 'e2e-product', quantity: 1 }], ...data },
  });
  expect(created.ok()).toBeTruthy();
  return (await created.json()).order;
}

async function reprintFromDialog(page: Page, orderNumber: string) {
  const dialog = page.getByTestId('reprint-kitchen-dialog');
  await expect(dialog.getByRole('checkbox')).toBeChecked();
  await dialog.getByRole('button', { name: 'Reprint', exact: true }).click();
  await expect(page.getByText('Kitchen ticket reprinted').first()).toBeVisible();
  await expect(dialog).toBeHidden();
  await expect.poll(() => printer.tickets.length).toBe(1);
  expect(printer.tickets[0]).toContain('REPRINT');
  expect(printer.tickets[0]).toContain(orderNumber);
}

test('a waiter reprints a kitchen ticket from the Server App', async ({ page }) => {
  const name = `Reprint ${Date.now()}`;
  const added = await page.request.post(`${E2E_BASE_URL}/api/tables`, {
    headers,
    data: { number: name, capacity: 2 },
  });
  const { table } = await added.json();
  const order = await createOrder(page.request, { type: 'dine_in', table_id: table.id });
  await page.goto(`${E2E_SERVER_APP_BASE_URL}/server-standalone`);
  await page.evaluate(
    (token) => localStorage.setItem('flocafe:server-app-token', token),
    getE2eToken('e2e-server', 'server@flo.local', 'server'),
  );
  await page.reload();
  await page.getByRole('button', { name: new RegExp(name) }).click();
  await page.getByTestId('reprint-kitchen-ticket').first().click();
  await reprintFromDialog(page, order.order_number);
});

async function openKds(page: Page, email: string) {
  await page.goto(`${E2E_KDS_BASE_URL}/kds-standalone`);
  await page.getByTestId('kds-login-email').fill(email);
  await page.getByTestId('kds-login-password').fill(E2E_PASSWORD);
  await page.getByTestId('kds-login-submit').click();
  await expect(page.getByTestId('kds-workspace')).toBeVisible();
  await page.getByRole('button', { name: 'Tabs' }).click();
}

test('the kitchen display reprints only for staff who may print', async ({ page }) => {
  const order = await createOrder(page.request);
  const openItem = () =>
    page
      .locator('div.rounded-xl')
      .filter({ hasText: `#${order.order_number}` })
      .getByRole('button')
      .first()
      .click();
  await openKds(page, 'manager@flo.local');
  await openItem();
  await page.getByTestId('reprint-kitchen-ticket').click();
  await reprintFromDialog(page, order.order_number);

  await page.route('**/api/kitchen-tickets/unprinted', (route) =>
    route.fulfill({ status: 403, json: { code: 'permission_denied' } }),
  );
  const denied = page.waitForResponse('**/api/kitchen-tickets/unprinted');
  await page.reload();
  await denied;
  await openItem();
  await expect(page.getByRole('dialog')).toBeVisible();
  await expect(page.getByTestId('reprint-kitchen-ticket')).toHaveCount(0);
});

test('a ticket that never reached the printer stays on screen until it prints', async ({
  page,
}) => {
  await printer.stop();
  const order = await createOrder(page.request);
  const failed = await page.request.post(`${E2E_BASE_URL}/api/printers/print-kot`, {
    headers,
    data: { orderId: order.id },
  });
  expect(failed.status()).toBe(502);

  await page.goto(`${E2E_BASE_URL}/auth/login`);
  await page.locator('#email').fill('manager@flo.local');
  await page.locator('#password').fill(E2E_PASSWORD);
  await page.locator('button[type="submit"]').click();
  await page.waitForURL('**/pos/**', { timeout: 20000 });
  const banner = page.getByTestId('missed-kitchen-tickets');
  const row = banner.locator('> div').filter({ hasText: order.order_number });
  await expect(row).toContainText('E2E Pass');
  await expect(row).toContainText('Trying again automatically');
  if (process.env.E2E_SHOT) await page.screenshot({ path: process.env.E2E_SHOT });

  await printer.start();
  // Either this click or the automatic retry prints it; both must print it once.
  await row
    .getByRole('button', { name: 'Reprint' })
    .click({ timeout: 5000 })
    .catch(() => {});
  await expect(row).toHaveCount(0, { timeout: 15000 });
  const tickets = printer.tickets.filter((ticket) => ticket.includes(order.order_number));
  expect(tickets).toHaveLength(1);
  expect(tickets[0]).not.toContain('REPRINT');
});

test('cancelling an order prints a cancellation ticket, or says the kitchen was not told', async ({
  page,
}) => {
  // Saving auto_print_kot would outlive this test and switch it off for later specs, so the server's
  // answer for a store that has it on is filled in here. tests/kot-cancellation.test.ts covers the rule.
  await page.route('**/api/orders/*/status', async (route) => {
    const response = await route.fetch();
    const body = await response.json();
    expect(body.kitchen_ticket_item_ids).toEqual([]);
    const ids = body.order.items.map((item: { id: number }) => item.id);
    await route.fulfill({ response, json: { ...body, kitchen_ticket_item_ids: ids } });
  });

  const cancel = async (orderNumber: string) => {
    await page.goto(`${E2E_BASE_URL}/orders`);
    await page
      .getByRole('button')
      .filter({ hasText: `#${orderNumber}` })
      .first()
      .click();
    await openOrderOverflowMenu(page);
    await page.getByRole('menuitem', { name: /^Cancel$/ }).click();
    await overlay(page)
      .getByRole('button', { name: /Confirm Cancel/i })
      .click();
    await expect(page.getByText(/Order cancelled successfully/i).first()).toBeVisible();
  };

  try {
    await page.goto(`${E2E_BASE_URL}/auth/login`);
    await page.locator('#email').fill('manager@flo.local');
    await page.locator('#password').fill(E2E_PASSWORD);
    await page.locator('button[type="submit"]').click();
    await page.waitForURL('**/pos/**', { timeout: 20000 });

    let order = await createOrder(page.request);
    await cancel(order.order_number);
    await expect.poll(() => printer.tickets.length).toBe(1);
    expect(printer.tickets[0]).toContain('CANCELLED');
    expect(printer.tickets[0]).toContain(order.order_number);

    order = await createOrder(page.request);
    await printer.stop();
    await cancel(order.order_number);
    await expect(page.getByText(/Tell the kitchen about this change/).first()).toBeVisible();
  } finally {
    await printer.stop();
    await printer.start();
  }
});
