import { test, expect, type APIRequestContext, type Locator, type Page } from '@playwright/test';
import {
  E2E_PASSWORD,
  getE2eToken,
  loginWithPassword,
  readOrdersLayout,
  setOrdersLayout,
  setLanguage,
  type E2EOrdersLayout,
} from './helpers/test-auth';
import { E2E_BASE_URL as BASE } from './helpers/urls';
import { FIXTURE_PRODUCT_NAME, ensureUatFixture, orderItem } from './helpers/kitchen-fixture';

/**
 * Repeatable guest checkout on one dine-in table.
 *
 * The cashier picks the items the leaving guest is paying for; every other
 * quantity stays on an unpaid check that can be divided again when the next
 * guest leaves. The paid checks keep their own totals and are never offered for
 * selection again, so a three-guest table settles as three separate payments and
 * the order only completes once the last check is paid.
 *
 * Split checks are opt-in per tenant, so each spec pins `split_checks_enabled`
 * through the real settings API and restores it in `afterEach` (the suite shares
 * one database and one server).
 */

const managerHeaders = {
  Authorization: `Bearer ${getE2eToken('e2e-manager', 'manager@flo.local', 'manager')}`,
};

type GuestBill = {
  id: number;
  split_label: string | null;
  split_group_id: string | null;
  payment_status: string;
  balance: number | string;
  paid_amount: number | string;
  discount_amount: number | string | null;
  total: number | string;
};

let splitSettingBefore = 'false';
let ordersLayoutBefore: E2EOrdersLayout = 'split';
const ordersLayoutToken = getE2eToken();

async function readSplitSetting(request: APIRequestContext): Promise<string> {
  const response = await request.get(`${BASE}/api/settings/split_checks_enabled`, {
    headers: managerHeaders,
  });
  expect(response.ok()).toBeTruthy();
  return (await response.json()).setting?.value ?? 'false';
}

async function writeSplitSetting(request: APIRequestContext, value: string): Promise<void> {
  const response = await request.put(`${BASE}/api/settings/split_checks_enabled`, {
    headers: managerHeaders,
    data: { value },
    timeout: 5_000,
  });
  expect(response.ok()).toBeTruthy();
}

/** Three guests share three units of the same product, so a fair split is 1/1/1. */
async function createThreeGuestTable(
  request: APIRequestContext,
  note: string,
): Promise<{ id: number; order_number: string }> {
  const response = await request.post(`${BASE}/api/orders`, {
    headers: managerHeaders,
    data: {
      type: 'dine_in',
      guest_count: 3,
      special_instructions: note,
      items: [{ product_id: 'e2e-product', quantity: 3 }],
    },
  });
  expect(response.status()).toBe(201);
  return (await response.json()).order;
}

async function readOrderBills(request: APIRequestContext, orderId: number): Promise<GuestBill[]> {
  const response = await request.get(`${BASE}/api/bills?order_id=${orderId}`, {
    headers: managerHeaders,
  });
  expect(response.ok()).toBeTruthy();
  return (await response.json()).bills as GuestBill[];
}

async function login(page: Page, email = 'manager@flo.local', syncLanguage = true): Promise<void> {
  await loginWithPassword(page, email, E2E_PASSWORD, BASE);
  if (syncLanguage) await setLanguage(page, 'en');
}

/** Opens the order in the detail pane (split layout) and starts its checkout. */
async function openOrderCheckout(page: Page, orderNumber: string): Promise<void> {
  await page.goto(`${BASE}/orders`);
  const masterRow = page.getByRole('button').filter({ hasText: `#${orderNumber}` });
  await expect(masterRow).toBeVisible();
  await masterRow.click();
  await page.getByRole('button', { name: /Checkout|Take Payment/ }).click();
  await expect(page.getByRole('heading', { name: 'Payment' })).toBeVisible();
}

/** The unpaid check's Pay action in the detail pane drives the next guest. */
async function payUnpaidCheck(page: Page, orderNumber: string, index?: number): Promise<void> {
  await page.goto(`${BASE}/orders`);
  const masterRow = page.getByRole('button').filter({ hasText: `#${orderNumber}` });
  await expect(masterRow).toBeVisible();
  await masterRow.click();
  const payButtons = page.getByRole('button', { name: 'Pay', exact: true });
  await (index === undefined ? payButtons : payButtons.nth(index)).click();
  await expect(page.getByRole('button', { name: 'Cash', exact: true })).toBeVisible();
}

/** Enters a whole quantity on one editor row and confirms it stuck. */
async function setRowQuantity(row: Locator, quantity: number): Promise<void> {
  const input = row.getByRole('spinbutton');
  await input.fill(String(quantity));
  await expect(input).toHaveValue(String(quantity));
}

/** Selects a whole quantity for the leaving guest in the selected-items editor. */
async function selectGuestQuantity(page: Page, itemName: string, quantity: number): Promise<void> {
  await setRowQuantity(page.getByRole('row').filter({ hasText: itemName }), quantity);
}

/** Reads one bill's authoritative projection, including its own item lines. */
async function readBillDetail(
  request: APIRequestContext,
  billId: number,
): Promise<{
  bill: GuestBill & { order: { items: { id: number; quantity: number; product_name: string }[] } };
}> {
  const response = await request.get(`${BASE}/api/bills/${billId}`, { headers: managerHeaders });
  expect(response.ok()).toBeTruthy();
  return response.json();
}

async function submitGuestSplit(page: Page): Promise<void> {
  const splitResponse = page.waitForResponse((response) => {
    const url = new URL(response.url());
    return (
      response.request().method() === 'POST' &&
      /^\/api\/bills\/[^/]+\/split-check$/.test(url.pathname)
    );
  });
  await page.getByRole('button', { name: 'Create checks' }).click();
  expect((await splitResponse).status()).toBe(201);
}

/** The amount the modal routed to payment, as the currency label renders it. */
function amountLabel(value: number): string {
  return value.toFixed(2);
}

async function settleInCash(page: Page, expectedAmount: string): Promise<void> {
  await page.getByRole('button', { name: 'Cash', exact: true }).click();
  const payButton = page.getByRole('button', { name: /^Pay / });
  await expect(payButton).toBeEnabled();
  await expect(payButton).toContainText(expectedAmount);
  const paymentResponse = page.waitForResponse((response) => {
    const url = new URL(response.url());
    return (
      response.request().method() === 'POST' && /^\/api\/bills\/[^/]+\/payments$/.test(url.pathname)
    );
  });
  await payButton.click();
  expect((await paymentResponse).ok()).toBeTruthy();
  await expect(page.getByRole('button', { name: 'Done' })).toBeVisible();
}

async function finishPayment(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Done' }).click();
}

test.beforeEach(async ({ page, request }) => {
  splitSettingBefore = await readSplitSetting(request);
  ordersLayoutBefore = await readOrdersLayout(page, BASE, ordersLayoutToken);
  await writeSplitSetting(request, 'true');
});

test.afterEach(async ({ page, request }) => {
  const failures: unknown[] = [];
  try {
    await writeSplitSetting(request, splitSettingBefore);
  } catch (error) {
    failures.push(error);
  }
  try {
    await setOrdersLayout(page, ordersLayoutBefore, BASE, ordersLayoutToken);
  } catch (error) {
    failures.push(error);
  }
  if (failures.length) throw failures[0];
});

test('three guests leave in sequence, each paying only their own selected items', async ({
  page,
  request,
}) => {
  const order = await createThreeGuestTable(request, 'Selected guest checkout three diners');
  const printRequests: string[] = [];
  page.on('request', (browserRequest) => {
    if (new URL(browserRequest.url()).pathname.startsWith('/api/printers/print')) {
      printRequests.push(new URL(browserRequest.url()).pathname);
    }
  });

  // Three equal units, so each guest carries a third of the check.
  const orderResponse = await request.get(`${BASE}/api/orders/${order.id}`, {
    headers: managerHeaders,
  });
  expect(orderResponse.ok()).toBeTruthy();
  const orderTotal = Number((await orderResponse.json()).order.total);
  const perGuest = Number((orderTotal / 3).toFixed(2));

  await login(page);

  // Guest 1 pays one unit and leaves the other two on the unpaid remainder.
  await openOrderCheckout(page, order.order_number);
  await expect(page.getByRole('button', { name: 'Split check' })).toBeVisible();
  await page.getByRole('button', { name: 'Split check' }).click();
  await page.getByRole('button', { name: 'Selected items' }).click();
  await selectGuestQuantity(page, 'E2E Coffee', 1);
  const billsBeforeFirstSplit = await readOrderBills(request, order.id);
  await submitGuestSplit(page);

  // The split hands the leaving guest straight to the ordinary payment screen.
  await expect(page.getByRole('button', { name: 'Cash', exact: true })).toBeVisible();
  const [guestOne] = (await readOrderBills(request, order.id)).filter(
    (bill) => !billsBeforeFirstSplit.some((before) => before.id === bill.id),
  );
  expect(Number(guestOne.total)).toBe(perGuest);
  await settleInCash(page, amountLabel(Number(guestOne.balance)));
  await finishPayment(page);

  const afterFirstGuest = await readOrderBills(request, order.id);
  expect(afterFirstGuest).toHaveLength(2);
  const paidBills = afterFirstGuest.filter((bill) => bill.payment_status === 'paid');
  const unpaidBills = afterFirstGuest.filter((bill) => bill.payment_status === 'unpaid');
  expect(paidBills).toHaveLength(1);
  expect(Number(paidBills[0].total)).toBe(perGuest);
  expect(unpaidBills).toHaveLength(1);
  expect(Number(unpaidBills[0].total)).toBe(Number((perGuest * 2).toFixed(2)));
  // A split is not a charge: nothing was paid on the remainder and nothing printed.
  expect(Number(unpaidBills[0].paid_amount)).toBe(0);
  expect(printRequests).toEqual([]);

  // Guest 2 divides the untouched unpaid remainder and pays one unit.
  await payUnpaidCheck(page, order.order_number);
  await expect(page.getByRole('button', { name: 'Split check' })).toBeVisible();
  await page.getByRole('button', { name: 'Split check' }).click();
  await page.getByRole('button', { name: 'Selected items' }).click();
  await selectGuestQuantity(page, 'E2E Coffee', 1);
  await submitGuestSplit(page);
  const guestTwo = (await readOrderBills(request, order.id)).find(
    (bill) => !afterFirstGuest.some((before) => before.id === bill.id),
  );
  expect(Number(guestTwo?.total)).toBe(perGuest);
  await settleInCash(page, amountLabel(Number(guestTwo?.balance)));
  await finishPayment(page);

  const afterSecondGuest = await readOrderBills(request, order.id);
  expect(afterSecondGuest.filter((bill) => bill.payment_status === 'paid')).toHaveLength(2);
  const lastRemainder = afterSecondGuest.filter((bill) => bill.payment_status === 'unpaid');
  expect(lastRemainder).toHaveLength(1);
  expect(Number(lastRemainder[0].total)).toBe(perGuest);
  expect(Number(lastRemainder[0].paid_amount)).toBe(0);

  // Guest 3 pays the last check as it stands, with no split left to make.
  await payUnpaidCheck(page, order.order_number);
  await settleInCash(page, amountLabel(Number(lastRemainder[0].balance)));
  await finishPayment(page);

  const settled = await readOrderBills(request, order.id);
  expect(settled).toHaveLength(3);
  expect(settled.every((bill) => bill.payment_status === 'paid')).toBe(true);
  expect(settled.every((bill) => Number(bill.paid_amount) === perGuest)).toBe(true);
  expect(Number(settled.reduce((sum, bill) => sum + Number(bill.paid_amount), 0).toFixed(2))).toBe(
    Number(orderTotal.toFixed(2)),
  );
  expect(settled.reduce((sum, bill) => sum + Number(bill.balance), 0)).toBe(0);
  expect(new Set(settled.map((bill) => bill.split_group_id)).size).toBe(1);

  const completedOrder = await request.get(`${BASE}/api/orders/${order.id}`, {
    headers: managerHeaders,
  });
  expect(completedOrder.ok()).toBeTruthy();
  expect((await completedOrder.json()).order.status).toBe('completed');
  expect(printRequests).toEqual([]);
});

test('an empty selection blocks submission and explains why', async ({ page, request }) => {
  const order = await createThreeGuestTable(request, 'Selected guest checkout empty selection');
  const splitRequests: string[] = [];
  page.on('request', (browserRequest) => {
    const url = new URL(browserRequest.url());
    if (
      browserRequest.method() === 'POST' &&
      /^\/api\/bills\/[^/]+\/split-check$/.test(url.pathname)
    ) {
      splitRequests.push(url.pathname);
    }
  });

  await login(page);
  await openOrderCheckout(page, order.order_number);
  await page.getByRole('button', { name: 'Split check' }).click();
  await page.getByRole('button', { name: 'Selected items' }).click();

  await expect(page.getByText('Select at least one item for the leaving guest')).toBeVisible();
  const submit = page.getByRole('button', { name: 'Create checks' });
  await expect(submit).toBeDisabled();
  await submit.click({ force: true });
  await expect(page.getByRole('button', { name: 'Selected items' })).toBeVisible();
  expect(splitRequests).toEqual([]);

  const bills = await readOrderBills(request, order.id);
  expect(bills).toHaveLength(1);
  expect(bills[0].payment_status).toBe('unpaid');
});

test('selecting every remaining item returns to paying the check as it is', async ({
  page,
  request,
}) => {
  const order = await createThreeGuestTable(request, 'Selected guest checkout full selection');
  const splitRequests: string[] = [];
  const paymentRequests: string[] = [];
  page.on('request', (browserRequest) => {
    const url = new URL(browserRequest.url());
    if (
      browserRequest.method() === 'POST' &&
      /^\/api\/bills\/[^/]+\/split-check$/.test(url.pathname)
    )
      splitRequests.push(url.pathname);
    if (browserRequest.method() === 'POST' && /^\/api\/bills\/[^/]+\/payments$/.test(url.pathname))
      paymentRequests.push(url.pathname);
  });

  await login(page);
  await openOrderCheckout(page, order.order_number);
  await page.getByRole('button', { name: 'Split check' }).click();
  await page.getByRole('button', { name: 'Selected items' }).click();

  await selectGuestQuantity(page, 'E2E Coffee', 3);
  await expect(
    page.getByText('Everything is selected, so there is nothing left to split'),
  ).toBeVisible();
  await page.getByRole('button', { name: 'Pay this check' }).click();

  // The editor closes onto the untouched check; nothing was split or charged.
  await expect(page.getByRole('button', { name: 'Cash', exact: true })).toBeVisible();
  expect(splitRequests).toEqual([]);
  expect(paymentRequests).toEqual([]);
  const bills = await readOrderBills(request, order.id);
  expect(bills).toHaveLength(1);
  expect(Number(bills[0].paid_amount)).toBe(0);
});

test('cancelling the guest payment screen keeps the split unpaid', async ({ page, request }) => {
  const order = await createThreeGuestTable(request, 'Selected guest checkout cancelled payment');
  const paymentRequests: string[] = [];
  page.on('request', (browserRequest) => {
    if (
      browserRequest.method() === 'POST' &&
      /\/payments$/.test(new URL(browserRequest.url()).pathname)
    ) {
      paymentRequests.push(new URL(browserRequest.url()).pathname);
    }
  });

  await login(page);
  await openOrderCheckout(page, order.order_number);
  await page.getByRole('button', { name: 'Split check' }).click();
  await page.getByRole('button', { name: 'Selected items' }).click();
  await selectGuestQuantity(page, 'E2E Coffee', 1);
  await submitGuestSplit(page);

  await expect(page.getByRole('button', { name: 'Cash', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Close' }).click();
  await expect(page.getByRole('button', { name: 'Cash', exact: true })).toHaveCount(0);

  // The same check is still unpaid and payable when the cashier comes back.
  await payUnpaidCheck(page, order.order_number, 0);
  await expect(page.getByRole('button', { name: 'Cash', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Close' }).click();

  const bills = await readOrderBills(request, order.id);
  expect(bills).toHaveLength(2);

  // Each check prints on its own from the order detail, not just the first one.
  const lastCheck = bills.reduce((last, bill) => (bill.id > last.id ? bill : last));
  await page.getByRole('button', { name: `Print Bill: ${lastCheck.split_label}` }).click();
  const printedRead = page.waitForRequest(
    (browserRequest) => new URL(browserRequest.url()).pathname === `/api/bills/${lastCheck.id}`,
  );
  await page.getByRole('button', { name: 'Confirm Print' }).click();
  await printedRead;

  // With nothing paid, the split can be undone into the original bill.
  await page.goto(`${BASE}/orders`);
  await page
    .getByRole('button')
    .filter({ hasText: `#${order.order_number}` })
    .click();
  await expect(page.getByRole('button', { name: 'Undo split' })).toBeVisible();
  // The check that goes away was printed, so the merged bill's next print is a reprint.
  const printed = await request.post(`${BASE}/api/bills/${lastCheck.id}/print`, {
    headers: managerHeaders,
    data: { print_type: 'receipt' },
  });
  expect(printed.ok()).toBeTruthy();
  await page.getByRole('button', { name: 'Undo split' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Confirm' }).click();
  await expect(page.getByRole('button', { name: 'Undo split' })).toHaveCount(0);
  await expect(page.getByTitle('Reprint', { exact: true }).first()).toBeVisible();
  const merged = await readOrderBills(request, order.id);
  expect(merged).toHaveLength(1);
  expect(merged[0].id).toBe(Math.min(...bills.map((bill) => bill.id)));
  expect(bills.every((bill) => bill.payment_status === 'unpaid')).toBe(true);
  expect(bills.every((bill) => Number(bill.paid_amount) === 0)).toBe(true);
  expect(paymentRequests).toEqual([]);
});

test('the quantity editor accepts only whole quantities inside the check', async ({
  page,
  request,
}) => {
  const order = await createThreeGuestTable(request, 'Selected guest checkout quantity bounds');

  await login(page);
  await openOrderCheckout(page, order.order_number);
  await page.getByRole('button', { name: 'Split check' }).click();
  await page.getByRole('button', { name: 'Selected items' }).click();

  const row = page.getByRole('row').filter({ hasText: 'E2E Coffee' });
  const input = row.getByRole('spinbutton');
  await input.fill('2.5');
  await expect(input).toHaveValue('2');
  await input.fill('9');
  await expect(input).toHaveValue('3');
  await input.fill('-1');
  await expect(input).toHaveValue('0');
  await expect(page.getByText('Select at least one item for the leaving guest')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Create checks' })).toBeDisabled();

  // The stepper stops at the quantity this check actually owns.
  await row.getByRole('button').nth(1).click();
  await row.getByRole('button').nth(1).click();
  await row.getByRole('button').nth(1).click();
  await expect(input).toHaveValue('3');
  await expect(
    page.getByText('Everything is selected, so there is nothing left to split'),
  ).toBeVisible();

  const bills = await readOrderBills(request, order.id);
  expect(bills).toHaveLength(1);
});

test('a double click still creates exactly one split', async ({ page, request }) => {
  const order = await createThreeGuestTable(request, 'Selected guest checkout double click');
  const splitRequests: string[] = [];
  page.on('request', (browserRequest) => {
    const url = new URL(browserRequest.url());
    if (
      browserRequest.method() === 'POST' &&
      /^\/api\/bills\/[^/]+\/split-check$/.test(url.pathname)
    )
      splitRequests.push(url.pathname);
  });

  await login(page);
  await openOrderCheckout(page, order.order_number);
  await page.getByRole('button', { name: 'Split check' }).click();
  await page.getByRole('button', { name: 'Selected items' }).click();
  await selectGuestQuantity(page, 'E2E Coffee', 1);

  // Both clicks are dispatched without Playwright's actionability wait, so the
  // in-flight guard - not the test harness - is what keeps this to one request.
  const submit = page.getByRole('button', { name: 'Create checks' });
  await Promise.allSettled([
    submit.click({ force: true }),
    submit.click({ force: true, timeout: 3_000 }),
  ]);
  await expect(page.getByRole('heading', { name: 'Split check' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Cash', exact: true })).toBeVisible();
  expect(splitRequests).toHaveLength(1);
  expect(await readOrderBills(request, order.id)).toHaveLength(2);
});

test('a check settled elsewhere is reported instead of retried', async ({ page, request }) => {
  const order = await createThreeGuestTable(request, 'Selected guest checkout stale source');
  const splitRequests: string[] = [];
  page.on('request', (browserRequest) => {
    const url = new URL(browserRequest.url());
    if (
      browserRequest.method() === 'POST' &&
      /^\/api\/bills\/[^/]+\/split-check$/.test(url.pathname)
    )
      splitRequests.push(url.pathname);
  });

  await login(page);
  await openOrderCheckout(page, order.order_number);
  await page.getByRole('button', { name: 'Split check' }).click();
  await page.getByRole('button', { name: 'Selected items' }).click();
  await selectGuestQuantity(page, 'E2E Coffee', 1);

  // Another terminal settles the whole check while this editor is still open.
  const [sourceBill] = await readOrderBills(request, order.id);
  const settled = await request.post(`${BASE}/api/bills/${sourceBill.id}/payments`, {
    headers: managerHeaders,
    data: { payments: [{ method: 'cash', amount: sourceBill.balance }] },
  });
  expect(settled.ok()).toBeTruthy();

  await page.getByRole('button', { name: 'Create checks' }).click();
  await expect(page.getByText('Could not split the check')).toBeVisible();
  // One rejected attempt: the mutation is never repeated automatically, and the
  // editor refreshes the state the till actually holds.
  expect(splitRequests).toHaveLength(1);
  const bills = await readOrderBills(request, order.id);
  expect(bills).toHaveLength(1);
  expect(bills[0].payment_status).toBe('paid');
});

test('a paid check is never offered again for selection', async ({ page, request }) => {
  const order = await createThreeGuestTable(request, 'Selected guest checkout paid sibling');

  await login(page);
  await openOrderCheckout(page, order.order_number);
  await page.getByRole('button', { name: 'Split check' }).click();
  await page.getByRole('button', { name: 'Selected items' }).click();
  const [sourceBill] = await readOrderBills(request, order.id);
  const perGuest = Number((Number(sourceBill.total) / 3).toFixed(2));
  await selectGuestQuantity(page, 'E2E Coffee', 1);
  await submitGuestSplit(page);
  await settleInCash(page, amountLabel(perGuest));
  await finishPayment(page);

  // The unpaid remainder owns two units: the paid unit is neither listed nor
  // reachable by typing a larger quantity than the check holds.
  await payUnpaidCheck(page, order.order_number);
  await page.getByRole('button', { name: 'Split check' }).click();
  await page.getByRole('button', { name: 'Selected items' }).click();
  const rows = page.getByRole('row').filter({ hasText: 'E2E Coffee' });
  await expect(rows).toHaveCount(1);
  await expect(rows.getByRole('cell').nth(1)).toHaveText('2');
  await expect(rows.getByRole('cell').nth(3)).toHaveText('2');
  await rows.getByRole('spinbutton').fill('3');
  await expect(rows.getByRole('spinbutton')).toHaveValue('2');
  await expect(
    page.getByText('Everything is selected, so there is nothing left to split'),
  ).toBeVisible();

  await setRowQuantity(rows, 1);
  await submitGuestSplit(page);
  const bills = await readOrderBills(request, order.id);
  expect(bills).toHaveLength(3);
  expect(bills.filter((bill) => bill.payment_status === 'paid')).toHaveLength(1);
  const unpaid = bills.filter((bill) => bill.payment_status === 'unpaid');
  expect(unpaid).toHaveLength(2);
  expect(unpaid.every((bill) => Number(bill.total) === perGuest)).toBe(true);
});

test('a persisted discount stays prorated across the split', async ({ page, request }) => {
  const order = await createThreeGuestTable(request, 'Selected guest checkout persisted discount');
  const discounted = await request.patch(`${BASE}/api/orders/${order.id}/discount`, {
    headers: managerHeaders,
    data: {
      discount_type: 'percentage',
      discount_value: 10,
      discount_reason: 'E2E guest checkout discount',
    },
  });
  expect(
    discounted.ok(),
    `applying the discount must succeed (got ${discounted.status()})`,
  ).toBeTruthy();
  const detail = await request.get(`${BASE}/api/orders/${order.id}`, { headers: managerHeaders });
  const orderTotal = Number((await detail.json()).order.total);

  await login(page);
  await openOrderCheckout(page, order.order_number);
  await page.getByRole('button', { name: 'Split check' }).click();
  await page.getByRole('button', { name: 'Selected items' }).click();
  const [sourceBill] = await readOrderBills(request, order.id);
  expect(Number(sourceBill.discount_amount)).toBeGreaterThan(0);
  await selectGuestQuantity(page, 'E2E Coffee', 1);
  await submitGuestSplit(page);

  // Both checks carry their share of the stored discount, and together they
  // still add up to the discounted order the till was showing.
  const bills = await readOrderBills(request, order.id);
  expect(bills).toHaveLength(2);
  const guestBill = bills.find((bill) => bill.id !== sourceBill.id)!;
  const remainder = bills.find((bill) => bill.id === sourceBill.id)!;
  expect(Number(guestBill.discount_amount)).toBeGreaterThan(0);
  expect(Number(remainder.discount_amount)).toBeGreaterThan(0);
  expect(Number((Number(guestBill.total) + Number(remainder.total)).toFixed(2))).toBe(
    Number(orderTotal.toFixed(2)),
  );

  await settleInCash(page, amountLabel(Number(guestBill.balance)));
  await finishPayment(page);

  const settledBills = await readOrderBills(request, order.id);
  expect(settledBills.filter((bill) => bill.payment_status === 'paid')).toHaveLength(1);
  const leftOver = settledBills.find((bill) => bill.payment_status === 'unpaid')!;
  expect(Number(leftOver.paid_amount)).toBe(0);
  expect(Number((Number(leftOver.balance) + Number(guestBill.balance)).toFixed(2))).toBe(
    Number(orderTotal.toFixed(2)),
  );
});

test('a cashier checks guests out while a server is refused the split', async ({
  page,
  request,
}) => {
  const cashierEmail = 'e2e-cashier@flo.local';
  const usersResponse = await request.get(`${BASE}/api/users`, { headers: managerHeaders });
  expect(usersResponse.ok()).toBeTruthy();
  const staff = ((await usersResponse.json()).staff ?? []) as { email: string }[];
  if (!staff.some((member) => member.email === cashierEmail)) {
    const created = await request.post(`${BASE}/api/users`, {
      headers: managerHeaders,
      data: {
        name: 'E2E Cashier',
        email: cashierEmail,
        password: E2E_PASSWORD,
        role: 'cashier',
        is_active: true,
      },
    });
    expect(
      created.ok(),
      `creating the cashier must succeed (got ${created.status()})`,
    ).toBeTruthy();
  }

  const order = await createThreeGuestTable(request, 'Selected guest checkout cashier role');

  // The tenant language is a settings write, so it is pinned before the cashier
  // session - a cashier may bill guests but not change tenant configuration.
  await setLanguage(page, 'en');
  await login(page, cashierEmail, false);
  await openOrderCheckout(page, order.order_number);
  await page.getByRole('button', { name: 'Split check' }).click();
  await page.getByRole('button', { name: 'Selected items' }).click();
  const [sourceBill] = await readOrderBills(request, order.id);
  await selectGuestQuantity(page, 'E2E Coffee', 1);
  await submitGuestSplit(page);
  await settleInCash(page, amountLabel(Number(sourceBill.total) / 3));
  await finishPayment(page);

  const afterCashier = await readOrderBills(request, order.id);
  expect(afterCashier.filter((bill) => bill.payment_status === 'paid')).toHaveLength(1);
  const leftOver = afterCashier.find((bill) => bill.payment_status === 'unpaid')!;

  // A server holds no `bills.generate`, so the backend refuses to divide the
  // remaining check and leaves its items alone.
  const detail = await readBillDetail(request, leftOver.id);
  const serverHeaders = {
    Authorization: `Bearer ${getE2eToken('e2e-server', 'server@flo.local', 'server')}`,
  };
  const denied = await request.post(`${BASE}/api/bills/${leftOver.id}/split-check`, {
    headers: serverHeaders,
    data: {
      checks: [
        {
          label: 'Remainder',
          items: detail.bill.order.items.map((item) => ({ order_item_id: item.id, quantity: 1 })),
        },
      ],
    },
  });
  expect(denied.status()).toBe(403);
  expect(await readOrderBills(request, order.id)).toHaveLength(2);
});

test('distinct variant and add-on lines are divided as separate items', async ({
  page,
  request,
}) => {
  const fixture = await ensureUatFixture(request);
  const created = await request.post(`${BASE}/api/orders`, {
    headers: managerHeaders,
    data: {
      type: 'dine_in',
      guest_count: 2,
      special_instructions: 'Selected guest checkout variant lines',
      items: [
        orderItem(fixture.productId, { variantId: fixture.variants.Large.id }),
        orderItem(fixture.productId, {
          variantId: fixture.variants.Small.id,
          addons: [fixture.addons['Oat Milk']],
        }),
      ],
    },
  });
  expect(created.status()).toBe(201);
  const order = (await created.json()).order;

  await login(page);
  await openOrderCheckout(page, order.order_number);
  await page.getByRole('button', { name: 'Split check' }).click();
  await page.getByRole('button', { name: 'Selected items' }).click();
  const [sourceBill] = await readOrderBills(request, order.id);

  // One product, two priced lines: the editor keeps them apart instead of
  // merging their quantities.
  const rows = page.getByRole('row').filter({ hasText: FIXTURE_PRODUCT_NAME });
  await expect(rows).toHaveCount(2);
  expect(await rows.nth(0).innerText()).not.toBe(await rows.nth(1).innerText());

  await setRowQuantity(rows.nth(1), 1);
  await submitGuestSplit(page);

  const bills = await readOrderBills(request, order.id);
  expect(bills).toHaveLength(2);
  const guestBill = bills.find((bill) => bill.id !== sourceBill.id)!;
  const remainder = bills.find((bill) => bill.id === sourceBill.id)!;
  const guestDetail = await readBillDetail(request, guestBill.id);
  const remainderDetail = await readBillDetail(request, remainder.id);
  expect(guestDetail.bill.order.items).toHaveLength(1);
  expect(Number(guestDetail.bill.order.items[0].quantity)).toBe(1);
  expect(remainderDetail.bill.order.items).toHaveLength(1);
  expect(guestDetail.bill.order.items[0].product_name).toBe(
    remainderDetail.bill.order.items[0].product_name,
  );
  expect(Number(guestBill.total)).not.toBe(Number(remainder.total));
  expect(Number(guestBill.paid_amount)).toBe(0);
  await expect(page.getByRole('button', { name: 'Cash', exact: true })).toBeVisible();
});

test('the selected-items editor stays hidden when split checks are disabled', async ({
  page,
  request,
}) => {
  await writeSplitSetting(request, 'false');
  const order = await createThreeGuestTable(request, 'Selected guest checkout feature off');

  await login(page);
  await openOrderCheckout(page, order.order_number);
  await expect(page.getByRole('button', { name: 'Cash', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Split check' })).toHaveCount(0);
});

test('the card grid drives the same selected-items guest checkout', async ({ page, request }) => {
  await setOrdersLayout(page, 'cards', BASE, ordersLayoutToken);
  const order = await createThreeGuestTable(request, 'Selected guest checkout cards layout');

  await login(page);
  await page.goto(`${BASE}/orders`);
  await page
    .getByPlaceholder(/search/i)
    .first()
    .fill(order.order_number);
  const card = page.locator('div.bg-card.rounded-xl').filter({ hasText: `#${order.order_number}` });
  await expect(card).toBeVisible();
  await card.getByRole('button', { name: /Checkout|Take Payment/ }).click();
  await page.getByRole('button', { name: 'Split check' }).click();
  await page.getByRole('button', { name: 'Selected items' }).click();
  await selectGuestQuantity(page, 'E2E Coffee', 1);
  const [sourceBill] = await readOrderBills(request, order.id);
  await submitGuestSplit(page);
  await settleInCash(page, amountLabel(Number(sourceBill.total) / 3));
  await finishPayment(page);

  const bills = await readOrderBills(request, order.id);
  expect(bills).toHaveLength(2);
  expect(bills.filter((bill) => bill.payment_status === 'paid')).toHaveLength(1);
});

/**
 * Split-check availability and eligibility messaging (#1156).
 *
 * The action must explain itself in text: a failed or pending availability
 * lookup is never a disabled feature, and a definitively ineligible bill shows
 * its reason on screen instead of hiding the section.
 */
test.describe('split-check availability and eligibility messaging', () => {
  test('an eligible dine-in bill shows the section, the hint and an enabled action', async ({
    page,
    request,
  }) => {
    const order = await createThreeGuestTable(request, 'Split availability visible section');

    await login(page);
    await openOrderCheckout(page, order.order_number);
    await expect(page.getByRole('button', { name: 'Split check' })).toBeEnabled();
    await expect(page.getByText('Divide items or quantities into separate bills.')).toBeVisible();
  });

  test('a failing availability lookup explains itself and offers a retry', async ({
    page,
    request,
  }) => {
    const order = await createThreeGuestTable(request, 'Split availability lookup failure');

    await login(page);
    let attempts = 0;
    let fail = true;
    await page.route(`**/api/settings/split_checks_enabled`, async (route) => {
      attempts += 1;
      if (fail) {
        await route.fulfill({
          status: 500,
          contentType: 'application/json',
          body: JSON.stringify({ error: 'boom' }),
        });
        return;
      }
      await route.continue();
    });

    await openOrderCheckout(page, order.order_number);
    await expect(page.getByText('Could not check split-check availability.')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Check availability' })).toBeVisible();

    // The retry control uses the real settings endpoint; a successful lookup
    // opens the section with its action.
    fail = false;
    await page.getByRole('button', { name: 'Check availability' }).click();
    await expect.poll(() => attempts).toBeGreaterThanOrEqual(2);
    await expect(page.getByRole('button', { name: 'Split check' })).toBeVisible();
    await page.unroute('**/api/settings/split_checks_enabled');
  });

  test('a denied settings lookup explains that the account cannot check availability', async ({
    page,
    request,
  }) => {
    const order = await createThreeGuestTable(request, 'Split availability denied lookup');

    await login(page);
    await page.route(`**/api/settings/split_checks_enabled`, (route) =>
      route.fulfill({
        status: 403,
        contentType: 'application/json',
        body: JSON.stringify({ error: 'forbidden' }),
      }),
    );
    await openOrderCheckout(page, order.order_number);
    await expect(
      page.getByText('This account cannot check split-check availability.'),
    ).toBeVisible();
    await page.unroute('**/api/settings/split_checks_enabled');
  });

  test('a definitively ineligible bill keeps the section visible with its reason and disabled action', async ({
    page,
    request,
  }) => {
    // A partially paid check can no longer be split: payments exist already.
    const order = await createThreeGuestTable(request, 'Split availability partial paid');
    await login(page);
    // Checkout generates the bill, so a payment can be recorded against it.
    await openOrderCheckout(page, order.order_number);
    const [sourceBill] = await readOrderBills(request, order.id);
    const payment = await request.post(`${BASE}/api/bills/${sourceBill.id}/payments`, {
      headers: { ...managerHeaders, 'Idempotency-Key': `e2e-split-partial-${Date.now()}` },
      data: { payments: [{ method: 'cash', amount: 10 }] },
    });
    expect(
      payment.ok(),
      `partial payment for the fixture succeeded (got ${payment.status()})`,
    ).toBeTruthy();

    // Reopen the payment screen on the now-partial check.
    await openOrderCheckout(page, order.order_number);
    await expect(page.getByRole('button', { name: 'Cash', exact: true })).toBeVisible();
    const section = page.getByTestId('split-check-section');
    await expect(section).toBeVisible();
    await expect(section).toContainText('Split checks before any payment is recorded.');
    await expect(page.getByRole('button', { name: 'Split check' })).toBeDisabled();
  });

  test('a takeaway order explains that only dine-in checks split', async ({ page, request }) => {
    const created = await request.post(`${BASE}/api/orders`, {
      headers: managerHeaders,
      data: {
        type: 'takeaway',
        special_instructions: 'Split availability takeaway',
        items: [{ product_id: 'e2e-product', quantity: 2 }],
      },
    });
    expect(created.status()).toBe(201);
    const order = (await created.json()).order;

    await login(page);
    await openOrderCheckout(page, order.order_number);
    const section = page.getByTestId('split-check-section');
    await expect(section).toBeVisible();
    await expect(section).toContainText('Only dine-in checks can be split.');
    await expect(page.getByRole('button', { name: 'Split check' })).toBeDisabled();
  });

  test('a single-unit dine-in check demands at least two eligible units', async ({
    page,
    request,
  }) => {
    const created = await request.post(`${BASE}/api/orders`, {
      headers: managerHeaders,
      data: {
        type: 'dine_in',
        special_instructions: 'Split availability one unit',
        items: [{ product_id: 'e2e-product', quantity: 1 }],
      },
    });
    expect(created.status()).toBe(201);
    const order = (await created.json()).order;

    await login(page);
    await openOrderCheckout(page, order.order_number);
    const section = page.getByTestId('split-check-section');
    await expect(section).toBeVisible();
    await expect(section).toContainText('At least two eligible item units are required.');
    await expect(page.getByRole('button', { name: 'Split check' })).toBeDisabled();
  });

  test('a fresh fractional projection explains the whole-unit requirement', async ({
    page,
    request,
  }) => {
    const order = await createThreeGuestTable(request, 'Split fresh fractional projection');
    await login(page);
    await openOrderCheckout(page, order.order_number);
    const [sourceBill] = await readOrderBills(request, order.id);
    await page.route(`**/api/bills/${sourceBill.id}`, async (route) => {
      const response = await route.fetch();
      const data = await response.json();
      data.bill.order.items[0].quantity = 1.5;
      return route.fulfill({ response, json: data });
    });
    await page.getByRole('button', { name: 'Split check', exact: true }).click();
    await expect(page.getByTestId('split-check-section')).toContainText(
      'Splitting requires whole item quantities.',
    );
    await expect(page.getByRole('button', { name: 'Create checks' })).toHaveCount(0);
  });

  test('a bill that turns ineligible between eligibility and opening keeps the allocator closed', async ({
    page,
    request,
  }) => {
    const order = await createThreeGuestTable(request, 'Split fresh bill stale');

    await login(page);
    await openOrderCheckout(page, order.order_number);
    await expect(page.getByRole('button', { name: 'Split check' })).toBeEnabled();

    // The bill gets a payment between the modal's initial eligibility read and
    // the split-opening request; the fresh GET must refuse to open the editor.
    const [sourceBill] = await readOrderBills(request, order.id);
    let releaseFresh!: () => void;
    const heldFresh = new Promise<void>((resolve) => {
      releaseFresh = resolve;
    });
    const freshRequest = page.waitForRequest(
      (req) =>
        req.method() === 'GET' && new URL(req.url()).pathname === `/api/bills/${sourceBill.id}`,
    );
    await page.route(`**/api/bills/${sourceBill.id}`, async (route) => {
      await heldFresh;
      const paidDetail = await route.fetch();
      await route.fulfill({ response: paidDetail });
    });

    const click = page.getByRole('button', { name: 'Split check' }).click();
    await freshRequest;
    const payment = await request.post(`${BASE}/api/bills/${sourceBill.id}/payments`, {
      headers: { ...managerHeaders, 'Idempotency-Key': `e2e-split-stale-${Date.now()}` },
      data: { payments: [{ method: 'cash', amount: 999 }] },
    });
    expect(payment.status(), 'the whole fixture balance is collected').toBeLessThan(500);
    releaseFresh();
    await click;

    await expect(page.getByText('Split checks before any payment is recorded.')).toBeVisible({
      timeout: 10000,
    });
    await expect(page.getByRole('button', { name: 'Create checks' })).toHaveCount(0);
  });

  test('all-items table mode transfers units in one tap via +/- steppers and resets evenly', async ({
    page,
    request,
  }) => {
    const fixture = await ensureUatFixture(request);
    const created = await request.post(`${BASE}/api/orders`, {
      headers: managerHeaders,
      data: {
        type: 'dine_in',
        guest_count: 2,
        special_instructions: 'Table split one-tap stepper rebalance',
        items: [
          orderItem(fixture.productId, { variantId: fixture.variants.Large.id }),
          {
            ...orderItem(fixture.productId, { variantId: fixture.variants.Small.id }),
            quantity: 2,
          },
        ],
      },
    });
    expect(created.status()).toBe(201);
    const order = (await created.json()).order as {
      id: number;
      order_number: string;
      items: { id: number; quantity: number }[];
    };
    const singleItem = order.items.find((i) => Number(i.quantity) === 1)!;

    await login(page);
    await openOrderCheckout(page, order.order_number);
    await page.getByRole('button', { name: 'Split check' }).click();

    // Default table mode starts with 2 checks and singleItem assigned [1, 0].
    await expect(page.getByTestId('split-check-count')).toHaveValue('2');
    await expect(page.getByTestId(`split-cell-inc-${singleItem.id}-0`)).toBeDisabled();
    await expect(page.getByTestId(`split-cell-dec-${singleItem.id}-1`)).toBeDisabled();

    // 1-tap + on Guest 2 transfers singleItem [1, 0] -> [0, 1] without over-allocating.
    await page.getByTestId(`split-cell-inc-${singleItem.id}-1`).click();
    await expect(page.getByTestId(`split-cell-dec-${singleItem.id}-0`)).toBeDisabled();
    await expect(page.getByTestId(`split-cell-inc-${singleItem.id}-1`)).toBeDisabled();
    await expect(page.getByTestId(`split-row-unassigned-${singleItem.id}`)).toHaveCount(0);

    // Decrementing Guest 2 shows the unassigned count pill; Distribute evenly restores [1, 0].
    await page.getByTestId(`split-cell-dec-${singleItem.id}-1`).click();
    await expect(page.getByTestId(`split-row-unassigned-${singleItem.id}`)).toContainText(
      '1 remaining',
    );
    await expect(page.getByTestId('split-unassigned-total')).toContainText('1 remaining');
    await expect(page.getByTestId('split-create-checks')).toBeDisabled();
    await page.getByTestId('split-distribute-evenly').click();
    await expect(page.getByTestId(`split-row-unassigned-${singleItem.id}`)).toHaveCount(0);
    await expect(page.getByTestId('split-unassigned-total')).toHaveCount(0);

    // Transfer singleItem to Guest 2 again and submit the split cleanly.
    await page.getByTestId(`split-cell-inc-${singleItem.id}-1`).click();
    await submitGuestSplit(page);

    const bills = await readOrderBills(request, order.id);
    expect(bills).toHaveLength(2);
    expect(bills.every((b) => b.payment_status === 'unpaid')).toBe(true);
  });
});

function boxesOverlap(
  first: { x: number; y: number; width: number; height: number },
  second: { x: number; y: number; width: number; height: number },
): boolean {
  return (
    first.x < second.x + second.width &&
    first.x + first.width > second.x &&
    first.y < second.y + second.height &&
    first.y + first.height > second.y
  );
}

test('POS table picker stays clickable after removing a customer at 1280px', async ({ page }) => {
  test.setTimeout(60_000);
  await page.setViewportSize({ width: 1280, height: 800 });

  const businessResponse = await page.request.get(`${BASE}/api/settings/business`, {
    headers: managerHeaders,
  });
  expect(businessResponse.ok()).toBeTruthy();
  const originalBusiness = await businessResponse.json();
  const attemptId = Date.now();
  const customerName = `Topbar Guest ${attemptId}`;
  const customerPhone = `+668${String(attemptId).slice(-8)}`;
  const tableName = `E2E-TOPBAR-${attemptId}`;
  let tableId: string | undefined;

  try {
    const businessUpdate = await page.request.put(`${BASE}/api/settings/business`, {
      headers: managerHeaders,
      data: { ...originalBusiness, tables_required: true },
    });
    expect(businessUpdate.ok()).toBeTruthy();

    const tableResponse = await page.request.post(`${BASE}/api/tables`, {
      headers: managerHeaders,
      data: { number: tableName, capacity: 2 },
    });
    expect(tableResponse.ok()).toBeTruthy();
    tableId = (await tableResponse.json()).table.id;

    const customerResponse = await page.request.post(`${BASE}/api/customers`, {
      headers: managerHeaders,
      data: { name: customerName, phone: customerPhone, country_code: '+66' },
    });
    expect(customerResponse.ok()).toBeTruthy();

    await page.goto(`${BASE}/auth/login`);
    await page.locator('#email').fill('manager@flo.local');
    await page.locator('#password').fill(E2E_PASSWORD);
    await page.locator('button[type="submit"]').click();
    await page.waitForURL('**/pos/**', { timeout: 20_000 });
    await setLanguage(page, 'en');
    await page.goto(`${BASE}/pos`);
    await expect(page.getByTestId('pos-product-grid')).toBeVisible();

    await page.getByRole('button', { name: /Select Table|Table: / }).click();
    const tablePicker = page
      .locator('div.fixed.inset-0')
      .filter({
        has: page.getByRole('heading', { name: 'Select Table', exact: true }),
      })
      .last();
    await tablePicker.getByRole('button', { name: new RegExp(tableName) }).click();

    const customerInput = page.getByTestId('pos-customer-search-input').first();
    const searchResponse = page.waitForResponse((response) => {
      const url = new URL(response.url());
      return (
        response.request().method() === 'GET' &&
        url.pathname === '/api/customers-search' &&
        url.searchParams.get('q') === customerPhone
      );
    });
    await customerInput.fill(customerPhone);
    expect((await searchResponse).ok()).toBeTruthy();
    await page.getByRole('button').filter({ hasText: customerName }).first().click();
    await expect(page.getByText(customerName, { exact: true })).toBeVisible();

    await page.getByRole('button', { name: 'Remove', exact: true }).click();
    const tableButton = page.getByRole('button', { name: `Table: ${tableName}`, exact: true });
    await expect(tableButton).toBeVisible();

    const customerInputBox = await customerInput.boundingBox();
    const tableBox = await tableButton.boundingBox();
    expect(customerInputBox).not.toBeNull();
    expect(tableBox).not.toBeNull();
    expect(boxesOverlap(customerInputBox!, tableBox!)).toBe(false);

    await tableButton.click();
    await expect(page.getByRole('heading', { name: 'Select Table', exact: true })).toBeVisible();
  } finally {
    if (tableId) {
      await page.request.post(`${BASE}/api/tables/${tableId}/deactivate`, {
        headers: managerHeaders,
      });
    }
    await page.request.put(`${BASE}/api/settings/business`, {
      headers: managerHeaders,
      data: originalBusiness,
    });
  }
});

type SplitTable = { tableName: string; orderId: number; billIds: number[] };

/** A postpaid table with one order split into Guest 1, Guest 2 and Guest 3 (one coffee each). */
async function seedSplitTable(page: Page): Promise<SplitTable & { restore: () => Promise<void> }> {
  const businessResponse = await page.request.get(`${BASE}/api/settings/business`, {
    headers: managerHeaders,
  });
  expect(businessResponse.ok()).toBeTruthy();
  const originalBusiness = await businessResponse.json();
  const tableName = `E2E-SPLIT-${Date.now()}`;
  const update = await page.request.put(`${BASE}/api/settings/business`, {
    headers: managerHeaders,
    data: { ...originalBusiness, billing_type: 'postpaid', tables_required: true },
  });
  expect(update.ok()).toBeTruthy();
  const tableResponse = await page.request.post(`${BASE}/api/tables`, {
    headers: managerHeaders,
    data: { number: tableName, capacity: 4 },
  });
  expect(tableResponse.ok()).toBeTruthy();
  const tableId = (await tableResponse.json()).table.id;
  const orderResponse = await page.request.post(`${BASE}/api/orders`, {
    headers: managerHeaders,
    data: {
      table_id: tableId,
      type: 'dine_in',
      guest_count: 3,
      items: [{ product_id: 'e2e-product', quantity: 3 }],
    },
  });
  expect(orderResponse.status()).toBe(201);
  const order = (await orderResponse.json()).order;
  const generated = await page.request.post(`${BASE}/api/bills/generate`, {
    headers: managerHeaders,
    data: { order_id: order.id },
  });
  expect(generated.ok()).toBeTruthy();
  const itemId = order.items[0].id;
  const split = await page.request.post(
    `${BASE}/api/bills/${(await generated.json()).bill.id}/split-check`,
    {
      headers: managerHeaders,
      data: {
        checks: [1, 2, 3].map((guest) => ({
          label: `Guest ${guest}`,
          items: [{ order_item_id: itemId, quantity: 1 }],
        })),
      },
    },
  );
  expect(split.status()).toBe(201);
  const bills = await readOrderBills(page.request, order.id);
  return {
    tableName,
    orderId: order.id,
    billIds: bills.map((bill) => bill.id),
    restore: async () => {
      await page.request.post(`${BASE}/api/tables/${tableId}/deactivate`, {
        headers: managerHeaders,
      });
      await page.request.put(`${BASE}/api/settings/business`, {
        headers: managerHeaders,
        data: originalBusiness,
      });
    },
  };
}

/** Puts one coffee in the POS cart and opens the occupied table's checkout. */
async function cartOneItemOnTable(page: Page, tableName: string): Promise<void> {
  await page.goto(`${BASE}/pos`);
  await expect(page.getByTestId('pos-product-grid')).toBeVisible();
  await page.getByTestId('pos-product-card').filter({ hasText: 'E2E Coffee' }).first().click();
  await page.getByRole('button', { name: /Select Table|Table: / }).click();
  await expect(page.getByRole('heading', { name: 'Select Table' })).toBeVisible();
  await page.getByRole('button').filter({ hasText: tableName }).click();
  await expect(page.getByRole('button', { name: /Add 1 item to order/i })).toBeVisible();
}

const billTotals = async (request: APIRequestContext, orderId: number) =>
  Object.fromEntries(
    (await readOrderBills(request, orderId)).map((bill) => [bill.split_label, bill]),
  ) as Record<string, GuestBill>;

/** The bill row itself, without the order it hangs off. */
async function checkSnapshot(request: APIRequestContext, billId: number): Promise<string> {
  const { order: _order, ...bill } = (await readBillDetail(request, billId)).bill;
  return JSON.stringify(bill);
}

test('an item added at the table goes on the chosen guest check, and a paid check never changes', async ({
  page,
  request,
}) => {
  test.setTimeout(90_000);
  const table = await seedSplitTable(page);
  try {
    const before = await billTotals(request, table.orderId);
    await login(page);
    await cartOneItemOnTable(page, table.tableName);
    await page.getByRole('button', { name: /Add 1 item to order/i }).click();
    const dialog = page.getByRole('dialog', { name: 'Which check?' });
    await expect(dialog).toBeVisible();
    await dialog.getByRole('button', { name: /Guest 2/ }).click();
    await expect(page.getByText(/Items added to order/)).toBeVisible();

    const afterFirst = await billTotals(request, table.orderId);
    expect(Number(afterFirst['Guest 2'].total)).toBeGreaterThan(Number(before['Guest 2'].total));
    expect(Number(afterFirst['Guest 1'].total)).toBeLessThan(Number(afterFirst['Guest 2'].total));
    const detail = await readBillDetail(request, afterFirst['Guest 2'].id);
    // The check's own lines: its original coffee plus the one just added.
    expect(detail.bill.order.items.reduce((sum, item) => sum + Number(item.quantity), 0)).toBe(2);

    // Guest 1 pays and leaves; the next add only offers the two checks still open.
    const paid = await request.post(`${BASE}/api/bills/${afterFirst['Guest 1'].id}/payments`, {
      headers: managerHeaders,
      data: { payments: [{ method: 'cash', amount: afterFirst['Guest 1'].balance }] },
    });
    expect(paid.ok()).toBeTruthy();
    const paidSnapshot = await checkSnapshot(request, afterFirst['Guest 1'].id);

    await cartOneItemOnTable(page, table.tableName);
    await page.getByRole('button', { name: /Add 1 item to order/i }).click();
    const secondDialog = page.getByRole('dialog', { name: 'Which check?' });
    await expect(secondDialog).toBeVisible();
    await expect(secondDialog.getByRole('button', { name: /Guest 1/ })).toHaveCount(0);
    await secondDialog.getByRole('button', { name: /Guest 3/ }).click();
    await expect(page.getByText(/Items added to order/)).toBeVisible();

    const afterSecond = await billTotals(request, table.orderId);
    expect(Number(afterSecond['Guest 3'].total)).toBeGreaterThan(
      Number(afterFirst['Guest 3'].total),
    );
    expect(Number(afterSecond['Guest 2'].total)).toBe(Number(afterFirst['Guest 2'].total));
    expect(await checkSnapshot(request, afterSecond['Guest 1'].id)).toBe(paidSnapshot);
  } finally {
    await table.restore();
  }
});

test('cancelling the check choice keeps the cart and saves nothing', async ({ page, request }) => {
  test.setTimeout(60_000);
  const table = await seedSplitTable(page);
  try {
    const before = await readOrderBills(request, table.orderId);
    await login(page);
    await cartOneItemOnTable(page, table.tableName);
    await page.getByRole('button', { name: /Add 1 item to order/i }).click();
    const dialog = page.getByRole('dialog', { name: 'Which check?' });
    await expect(dialog).toBeVisible();
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await expect(dialog).toHaveCount(0);

    await expect(page.getByRole('button', { name: /Add 1 item to order/i })).toBeVisible();
    expect(await readOrderBills(request, table.orderId)).toEqual(before);
  } finally {
    await table.restore();
  }
});

test('the orders page adds items to an open check after Guest 1 has paid', async ({
  page,
  request,
}) => {
  test.setTimeout(60_000);
  await setOrdersLayout(page, 'split', BASE, ordersLayoutToken);
  const table = await seedSplitTable(page);
  try {
    const before = await billTotals(request, table.orderId);
    const paid = await request.post(`${BASE}/api/bills/${before['Guest 1'].id}/payments`, {
      headers: managerHeaders,
      data: { payments: [{ method: 'cash', amount: before['Guest 1'].balance }] },
    });
    expect(paid.ok()).toBeTruthy();
    const paidSnapshot = await checkSnapshot(request, before['Guest 1'].id);
    const orderResponse = await request.get(`${BASE}/api/orders/${table.orderId}`, {
      headers: managerHeaders,
    });
    const orderNumber = (await orderResponse.json()).order.order_number;

    await login(page);
    await page.goto(`${BASE}/orders`);
    await page
      .getByRole('button')
      .filter({ hasText: `#${orderNumber}` })
      .click();
    await page.getByRole('button', { name: 'Add Item', exact: true }).click();
    const addHeading = page.getByRole('heading', { name: `Add Items to Order #${orderNumber}` });
    await expect(addHeading).toBeVisible();
    await page.getByRole('button', { name: /^E2E Coffee/ }).click();
    await page.getByRole('button', { name: 'Add 1 Item(s)' }).click();

    const dialog = page.getByRole('dialog', { name: 'Which check?' });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole('button', { name: /Guest 1/ })).toHaveCount(0);
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await expect(dialog).toHaveCount(0);
    const addButton = page.getByRole('button', { name: 'Add 1 Item(s)' });
    await expect(addButton, 'cancelling keeps the items').toBeEnabled();
    await expect(page.getByText(/Choose which split check/)).toHaveCount(0);
    await addButton.click();
    // An unforced click fails if the add-items modal underneath intercepts it.
    await dialog.getByRole('button', { name: /Guest 2/ }).click();
    await expect(dialog).toHaveCount(0);
    await expect(addHeading).toHaveCount(0);

    const after = await billTotals(request, table.orderId);
    expect(Number(after['Guest 2'].total)).toBeGreaterThan(Number(before['Guest 2'].total));
    expect(Number(after['Guest 3'].total)).toBe(Number(before['Guest 3'].total));
    expect(await checkSnapshot(request, before['Guest 1'].id)).toBe(paidSnapshot);
    const detail = await readBillDetail(request, after['Guest 2'].id);
    expect(detail.bill.order.items.reduce((sum, item) => sum + Number(item.quantity), 0)).toBe(2);
  } finally {
    await table.restore();
  }
});
