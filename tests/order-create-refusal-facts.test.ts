/**
 * Order-create refusals say which check refused them, including pre-check
 * idempotency/add-on validation and malformed JSON bodies.
 *
 * Usage: node tests/run-electron-node-test.cjs tests/order-create-refusal-facts.test.ts
 */
const Module = require('module');
const originalLoad = Module._load;
const fs = require('fs');
const os = require('os');
const path = require('path');

const testDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flo-order-refusal-facts-'));
Module._load = function (request: string, parent: unknown, isMain: boolean) {
  if (request === 'electron') {
    return { app: { isPackaged: true, getPath: () => testDir, getVersion: () => 'test' } };
  }
  return originalLoad.apply(this, arguments as any);
};

const express = require('express');
const { initDatabase, getDatabase, closeDatabase, now } = require('../main/db');
const {
  createApp,
  startServer,
  seedOwnerUser,
  seedCategory,
  seedProduct,
  api,
  assertEqualOrThrow,
  assertOrThrow,
  getResults,
  resetCounters,
} = require('./helpers/test-setup');
const { registerRoutes } = require('../main/routes/index');
const { malformedOrderBodyPayload } = require('../main/routes/orders');
const {
  classifyOrderRequestFailure,
  sanitizeServerError,
} = require('../frontend/src/lib/order-attempt');
const t = (key: string) => key;

async function main() {
  resetCounters();
  initDatabase();
  const db = getDatabase();
  db.prepare(
    `INSERT INTO settings (key, value, updated_at) VALUES ('country', 'IN', ?)
     ON CONFLICT(key) DO UPDATE SET value='IN', updated_at=excluded.updated_at`,
  ).run(now());
  const owner = seedOwnerUser(db);
  const diagnosticRows = () =>
    (db.prepare('SELECT COUNT(*) AS count FROM local_diagnostics').get() as { count: number })
      .count;
  seedCategory(db, 'cat-refusal', 'Menu');
  seedProduct(db, 'refusal-burger', 'cat-refusal', 'Refusal Burger', 100);
  db.prepare(
    `INSERT INTO addon_groups (id, name, min_selection, max_selection, allow_multiple_quantities, is_required, is_active, created_at, updated_at)
     VALUES ('grp-opt', 'Extras', 0, 3, 1, 0, 1, ?, ?)`,
  ).run(now(), now());
  db.prepare(
    `INSERT INTO addons (id, addon_group_id, name, price, is_active, created_at, updated_at)
     VALUES ('addon-cheese', 'grp-opt', 'Cheese', 20, 1, ?, ?)`,
  ).run(now(), now());
  db.prepare(
    `INSERT INTO addon_group_product (product_id, addon_group_id) VALUES ('refusal-burger', 'grp-opt')`,
  ).run();

  const app = createApp({});
  registerRoutes(app);
  const { baseUrl, server } = await startServer(app);

  const bodyApp = express();
  bodyApp.use(express.json());
  bodyApp.use((err: any, req: any, res: any, _next: any) => {
    if (err?.type === 'entity.parse.failed') {
      return res
        .status(400)
        .json(malformedOrderBodyPayload(req) ?? { error: 'Malformed JSON request body' });
    }
    return res.status(500).json({ error: 'Internal server error' });
  });
  const bodyServer = await startServer(bodyApp);
  try {
    const emptyOrder = await api(baseUrl, '/api/orders', {
      method: 'POST',
      headers: owner.authHeader,
      body: { type: 'takeaway', items: [] },
    });
    assertEqualOrThrow(emptyOrder.status, 400, 'an order without items is refused');
    assertEqualOrThrow(
      emptyOrder.data.reason_code,
      'validation.rejected',
      'the refusal keeps its registered reason code',
    );
    assertEqualOrThrow(
      emptyOrder.data.display_code,
      'no_items',
      'the refusal says the order carried no items',
    );
    assertEqualOrThrow(
      emptyOrder.data.outcome,
      'not_applied',
      'the refusal is filed as not applied',
    );

    const longNote = await api(baseUrl, '/api/orders', {
      method: 'POST',
      headers: owner.authHeader,
      body: {
        type: 'takeaway',
        special_instructions: 'x'.repeat(300),
        items: [{ product_id: 'refusal-burger', quantity: 1 }],
      },
    });
    assertEqualOrThrow(longNote.status, 400, 'an over-long order note is refused');
    assertEqualOrThrow(
      longNote.data.display_code,
      'order_notes_too_long',
      'the refusal says the order note was too long',
    );

    const badAddonQty = await api(baseUrl, '/api/orders', {
      method: 'POST',
      headers: owner.authHeader,
      body: {
        type: 'takeaway',
        items: [
          {
            product_id: 'refusal-burger',
            quantity: 1,
            addons: [{ id: 'addon-cheese', quantity: 0 }],
          },
        ],
      },
    });
    assertEqualOrThrow(badAddonQty.status, 400, 'a zero add-on quantity is refused');
    assertEqualOrThrow(
      badAddonQty.data.display_code,
      'addon_quantity_invalid',
      'pre-check add-on quantity validation emits addon_quantity_invalid',
    );

    db.prepare(
      `INSERT INTO tables (id, number, capacity, status, is_active, created_at, updated_at)
       VALUES ('table-refusal', 'R1', 4, 'available', 1, ?, ?)`,
    ).run(now(), now());
    const dineInBody = {
      type: 'dine_in',
      table_id: 'table-refusal',
      guest_count: 2,
      items: [{ product_id: 'refusal-burger', quantity: 1 }],
    };
    const firstTableOrder = await api(baseUrl, '/api/orders', {
      method: 'POST',
      headers: owner.authHeader,
      body: dineInBody,
    });
    assertEqualOrThrow(firstTableOrder.status, 201, 'the first dine-in order opens the table');
    const secondTableOrder = await api(baseUrl, '/api/orders', {
      method: 'POST',
      headers: owner.authHeader,
      body: dineInBody,
    });
    assertEqualOrThrow(
      secondTableOrder.status,
      409,
      'a second order on a table that already has an open order is refused',
    );
    assertEqualOrThrow(
      secondTableOrder.data.display_code,
      'table_has_active_order',
      'the refusal says the table already has an open order',
    );
    assertEqualOrThrow(
      secondTableOrder.data.outcome,
      'not_applied',
      'the refused second table order is filed as not applied',
    );
    assertEqualOrThrow(
      (
        db
          .prepare(
            "SELECT COUNT(*) AS count FROM orders WHERE table_id = 'table-refusal' AND status NOT IN ('completed', 'cancelled')",
          )
          .get() as { count: number }
      ).count,
      1,
      'the table still has exactly one open order',
    );
    const classifiedTableRefusal = classifyOrderRequestFailure(
      { response: { status: 409, data: secondTableOrder.data } },
      { operation: 'order.create', correlationId: secondTableOrder.data.correlation_id },
    );
    assertEqualOrThrow(
      classifiedTableRefusal.displayCode,
      'table_has_active_order',
      'the POS accepts the table refusal code instead of treating it as untrusted',
    );
    assertOrThrow(
      typeof classifiedTableRefusal.serverError === 'string' &&
        classifiedTableRefusal.serverError.includes(firstTableOrder.data.order.order_number),
      'the POS keeps the table refusal message, naming the open order, instead of a generic error',
    );
    db.prepare("UPDATE orders SET status = 'cancelled' WHERE table_id = 'table-refusal'").run();
    const reopenedTableOrder = await api(baseUrl, '/api/orders', {
      method: 'POST',
      headers: owner.authHeader,
      body: dineInBody,
    });
    assertEqualOrThrow(
      reopenedTableOrder.status,
      201,
      'a table whose earlier order is closed takes a new order',
    );

    const idemKey = 'idem-refusal-reuse-1';
    const firstOrder = await api(baseUrl, '/api/orders', {
      method: 'POST',
      headers: { ...owner.authHeader, 'Idempotency-Key': idemKey },
      body: {
        type: 'takeaway',
        items: [{ product_id: 'refusal-burger', quantity: 1 }],
      },
    });
    assertEqualOrThrow(firstOrder.status, 201, 'initial order with idempotency key succeeds');

    const reusedIdem = await api(baseUrl, '/api/orders', {
      method: 'POST',
      headers: { ...owner.authHeader, 'Idempotency-Key': idemKey },
      body: {
        type: 'takeaway',
        items: [{ product_id: 'refusal-burger', quantity: 2 }],
      },
    });
    assertEqualOrThrow(reusedIdem.status, 409, 'reusing an idempotency key for a new body is 409');
    assertEqualOrThrow(
      reusedIdem.data.display_code,
      'idempotency_key_reused',
      'pre-check idempotency conflict emits idempotency_key_reused',
    );

    await new Promise((resolve) => setTimeout(resolve, 150));
    const rowsBeforeMalformed = diagnosticRows();
    assertOrThrow(rowsBeforeMalformed > 0, 'authenticated refusals record diagnostic rows');

    const malformed = await api(bodyServer.baseUrl, '/api/orders', {
      method: 'POST',
      body: '{"type":"takeaway","items":[',
    });
    assertEqualOrThrow(malformed.status, 400, 'a malformed order body is refused');
    assertEqualOrThrow(
      malformed.data.reason_code,
      'validation.rejected',
      'a malformed order body is a validation rejection the POS can trust',
    );
    assertEqualOrThrow(
      malformed.data.display_code,
      'malformed_body',
      'the refusal says the body could not be parsed',
    );
    assertEqualOrThrow(
      malformed.data.outcome,
      'not_applied',
      'the malformed body refusal is filed as not applied',
    );
    await new Promise((resolve) => setTimeout(resolve, 150));
    assertEqualOrThrow(
      diagnosticRows(),
      rowsBeforeMalformed,
      'an unauthenticated malformed body writes no diagnostic row',
    );

    const classifiedOrder = classifyOrderRequestFailure(
      { response: { status: 400, data: emptyOrder.data } },
      { operation: 'order.create', correlationId: String(emptyOrder.data.correlation_id) },
    );
    assertEqualOrThrow(classifiedOrder.trusted, true, 'the client trusts the order refusal answer');
    assertEqualOrThrow(
      classifiedOrder.displayCode,
      'no_items',
      'the client keeps the refusal code for the support report',
    );
    const classifiedBody = classifyOrderRequestFailure(
      { response: { status: 400, data: malformed.data } },
      { operation: 'order.create', correlationId: String(malformed.data.correlation_id) },
    );
    assertEqualOrThrow(
      classifiedBody.trusted,
      true,
      'the client trusts a malformed body refusal instead of reporting an unconfirmed attempt',
    );

    const { orderRefusalMessage } = require('../frontend/src/lib/order-refusal-message');

    // Every unavailable-resource refusal keeps its server message for the cashier.
    db.prepare(
      `INSERT INTO tables (id, number, capacity, status, is_active, created_at, updated_at)
       VALUES ('table-off', 'R9', 4, 'available', 0, ?, ?)`,
    ).run(now(), now());
    seedProduct(db, 'refusal-gone', 'cat-refusal', 'Gone Burger', 100);
    db.prepare("UPDATE products SET deleted_at = ? WHERE id = 'refusal-gone'").run(now());
    seedProduct(db, 'refusal-off', 'cat-refusal', 'Off Burger', 100);
    db.prepare("UPDATE products SET is_active = 0 WHERE id = 'refusal-off'").run();
    const unavailableRefusals: Array<[string, Record<string, unknown>, string, string]> = [
      [
        'PRODUCT_UNAVAILABLE',
        { type: 'takeaway', items: [{ product_id: 'refusal-gone', quantity: 1 }] },
        'Product "Gone Burger" is no longer available in the catalog.',
        'product_unavailable',
      ],
      [
        'PRODUCT_INACTIVE',
        { type: 'takeaway', items: [{ product_id: 'refusal-off', quantity: 1 }] },
        'Product "Off Burger" is currently inactive.',
        'product_inactive',
      ],
      [
        'table_unavailable',
        {
          type: 'dine_in',
          table_id: 'table-off',
          guest_count: 1,
          items: [{ product_id: 'refusal-burger', quantity: 1 }],
        },
        'Selected table is no longer available',
        'table_unavailable',
      ],
      [
        'customer_unavailable',
        {
          type: 'takeaway',
          customer_id: 'no-such-customer',
          items: [{ product_id: 'refusal-burger', quantity: 1 }],
        },
        'Selected customer is no longer available',
        'customer_unavailable',
      ],
    ];
    for (const [code, body, message, displayCode] of unavailableRefusals) {
      const refused = await api(baseUrl, '/api/orders', {
        method: 'POST',
        headers: owner.authHeader,
        body,
      });
      assertEqualOrThrow(refused.status, 409, `${code} is refused with 409`);
      assertEqualOrThrow(refused.data.code, code, `${code} keeps its code`);
      const classified = classifyOrderRequestFailure(
        { response: { status: refused.status, data: refused.data } },
        { operation: 'order.create', correlationId: refused.data.correlation_id },
      );
      assertEqualOrThrow(classified.trusted, true, `${code} is a trusted refusal`);
      assertEqualOrThrow(classified.detail, message, `${code} shows the server message`);
      assertEqualOrThrow(refused.data.display_code, displayCode, `${code} has a display code`);
      assertEqualOrThrow(classified.displayCode, displayCode, `${code} is accepted by the POS`);
      // Product refusals keep the message that names it; table and customer name nothing.
      assertEqualOrThrow(
        orderRefusalMessage({ response: { data: refused.data } }, classified, t),
        displayCode === 'table_unavailable'
          ? 'orderRefusedTableUnavailable'
          : displayCode === 'customer_unavailable'
            ? 'orderRefusedCustomerUnavailable'
            : message,
        `${code}: the cashier message`,
      );
    }

    // A product name that reads like SQL hides the server message; the cashier still learns why.
    seedProduct(db, 'water-off', 'cat-refusal', 'Table Water', 100);
    db.prepare("UPDATE products SET is_active = 0 WHERE id = 'water-off'").run();
    seedProduct(db, 'water-gone', 'cat-refusal', 'Table Water', 100);
    db.prepare("UPDATE products SET deleted_at = ? WHERE id = 'water-gone'").run(now());
    seedProduct(db, 'water-price', 'cat-refusal', 'Table Water', 100);
    db.prepare("UPDATE products SET price = -5 WHERE id = 'water-price'").run();
    db.prepare(
      `INSERT INTO addons (id, addon_group_id, name, price, max_quantity, is_active, created_at, updated_at)
       VALUES ('addon-salt', 'grp-opt', 'Table Salt', 1, 1, 1, ?, ?)`,
    ).run(now(), now());
    const salted = (quantity: number) => ({
      product_id: 'refusal-burger',
      quantity: 1,
      addons: [{ id: 'addon-salt', quantity }],
    });
    for (const [item, key] of [
      [{ product_id: 'water-off', quantity: 1 }, 'orderRefusedProductUnavailable'],
      [{ product_id: 'water-gone', quantity: 1 }, 'orderRefusedProductUnavailable'],
      [{ product_id: 'water-price', quantity: 1 }, 'orderRefusedPrice'],
      [salted(0), 'orderRefusedAddonQuantity'],
      [salted(2), 'orderRefusedAddonQuantity'],
    ] as Array<[Record<string, unknown>, string]>) {
      const refused = await api(baseUrl, '/api/orders', {
        method: 'POST',
        headers: owner.authHeader,
        body: { type: 'takeaway', items: [item] },
      });
      const classified = classifyOrderRequestFailure(
        { response: { status: refused.status, data: refused.data } },
        { operation: 'order.create', correlationId: refused.data.correlation_id },
      );
      assertEqualOrThrow(classified.serverError, null, `${key}: the server message is hidden`);
      assertEqualOrThrow(
        orderRefusalMessage({ response: { data: refused.data } }, classified, t),
        key,
        `${key}: the cashier still sees the reason`,
      );
    }

    // Add-on refusals have their own reason codes; a hidden one must not read as unconfirmed.
    db.prepare(
      `INSERT INTO addons (id, addon_group_id, name, price, is_active, created_at, updated_at)
       VALUES ('addon-off', 'grp-opt', 'Table Pepper', 1, 0, ?, ?)`,
    ).run(now(), now());
    seedProduct(db, 'refusal-required', 'cat-refusal', 'Required Burger', 100);
    db.prepare(
      `INSERT INTO addon_groups (id, name, min_selection, max_selection, allow_multiple_quantities, is_required, is_active, created_at, updated_at)
       VALUES ('grp-req', 'Table Sauce', 1, 1, 0, 1, 1, ?, ?)`,
    ).run(now(), now());
    db.prepare(
      `INSERT INTO addon_group_product (product_id, addon_group_id) VALUES ('refusal-required', 'grp-req')`,
    ).run();
    for (const [item, reasonCode] of [
      [
        { product_id: 'refusal-burger', quantity: 1, addons: [{ id: 'addon-off' }] },
        'order.addon_unavailable',
      ],
      [{ product_id: 'refusal-required', quantity: 1 }, 'order.addon_selection_required'],
    ] as Array<[Record<string, unknown>, string]>) {
      const refused = await api(baseUrl, '/api/orders', {
        method: 'POST',
        headers: owner.authHeader,
        body: { type: 'takeaway', items: [item] },
      });
      const classified = classifyOrderRequestFailure(
        { response: { status: refused.status, data: refused.data } },
        { operation: 'order.create', correlationId: refused.data.correlation_id },
      );
      assertEqualOrThrow(classified.reasonCode, reasonCode, `${reasonCode}: refused`);
      assertEqualOrThrow(classified.serverError, null, `${reasonCode}: the message is hidden`);
      assertEqualOrThrow(
        orderRefusalMessage({ response: { data: refused.data } }, classified, t),
        'orderRefusedAddons',
        `${reasonCode}: the cashier still sees the reason`,
      );
    }

    // The relaxed table pattern must not expose SQLite or schema text.
    for (const leaked of [
      'database table is locked',
      'SQLITE_ERROR: database table is locked: orders',
      'table orders has no column named foo',
      'no such table: orders',
      'table users already exists',
    ]) {
      assertEqualOrThrow(sanitizeServerError(leaked), null, `"${leaked}" stays hidden`);
    }
    assertEqualOrThrow(
      sanitizeServerError('Selected table is no longer available'),
      'Selected table is no longer available',
      'the unavailable-table refusal passes the sanitizer',
    );

    const posSource = fs.readFileSync(
      path.join(__dirname, '../frontend/src/app/(dashboard)/pos/page.tsx'),
      'utf8',
    );
    assertOrThrow(
      posSource.includes("failure.reasonCode === 'discount.rejected' && failure.displayCode"),
      'POS scopes discountMessages lookup to discount.rejected so order.create display codes keep rejectionMessage',
    );
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await new Promise<void>((resolve) => bodyServer.server.close(() => resolve()));
    closeDatabase();
    fs.rmSync(testDir, { recursive: true, force: true });
  }

  const results = getResults();
  console.log(`${results.passed} passed, ${results.failed} failed`);
  if (results.failed > 0) process.exit(1);
}

main().catch((error) => {
  console.error('Test suite crashed:', error);
  process.exit(1);
});
