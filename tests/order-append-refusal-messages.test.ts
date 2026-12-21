/**
 * Every add-items refusal is a trusted, not-applied answer that carries its reason, so the
 * cashier sees why and the POS can drop the stored attempt instead of reporting an unknown outcome.
 *
 * Usage: node tests/run-electron-node-test.cjs tests/order-append-refusal-messages.test.ts
 */
const Module = require('module');
const originalLoad = Module._load;
const fs = require('fs');
const os = require('os');
const path = require('path');
const { randomUUID } = require('crypto');

const testDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flo-append-refusal-'));
Module._load = function (request: string, parent: unknown, isMain: boolean) {
  if (request === 'electron') {
    return { app: { isPackaged: true, getPath: () => testDir, getVersion: () => 'test' } };
  }
  return originalLoad.apply(this, arguments as any);
};

const { initDatabase, getDatabase, closeDatabase, now } = require('../main/db');
const {
  createApp,
  startServer,
  seedOwnerUser,
  seedCategory,
  seedProduct,
  api,
  assertEqualOrThrow,
  getResults,
  resetCounters,
} = require('./helpers/test-setup');
const { registerRoutes } = require('../main/routes/index');
const { classifyOrderRequestFailure } = require('../frontend/src/lib/order-attempt');

async function main() {
  resetCounters();
  initDatabase();
  const db = getDatabase();
  db.prepare(
    `INSERT INTO settings (key, value, updated_at) VALUES ('country', 'IN', ?)
     ON CONFLICT(key) DO UPDATE SET value='IN', updated_at=excluded.updated_at`,
  ).run(now());
  const owner = seedOwnerUser(db);
  seedCategory(db, 'cat-append', 'Menu');
  seedProduct(db, 'append-ok', 'cat-append', 'Ok Burger', 100);
  seedProduct(db, 'append-off', 'cat-append', 'Off Burger', 100);
  seedProduct(db, 'append-gone', 'cat-append', 'Gone Burger', 100);

  const app = createApp({});
  registerRoutes(app);
  const { baseUrl, server } = await startServer(app);

  const openOrder = async (): Promise<string> => {
    const created = await api(baseUrl, '/api/orders', {
      method: 'POST',
      headers: owner.authHeader,
      body: { type: 'takeaway', items: [{ product_id: 'append-ok', quantity: 1 }] },
    });
    assertEqualOrThrow(created.status, 201, 'a takeaway order opens for the append checks');
    return String(created.data.order.id);
  };
  const itemCount = (orderId: string) =>
    (
      db.prepare('SELECT COUNT(*) AS count FROM order_items WHERE order_id = ?').get(orderId) as {
        count: number;
      }
    ).count;

  const expectRefusal = async (
    label: string,
    orderId: string,
    productId: string,
    status: number,
    message: string,
  ) => {
    const operationId = randomUUID();
    const refused = await api(baseUrl, `/api/orders/${orderId}/items`, {
      method: 'POST',
      headers: { ...owner.authHeader, 'X-Operation-Id': operationId },
      body: { items: [{ product_id: productId, quantity: 1 }] },
    });
    assertEqualOrThrow(refused.status, status, `${label}: refused with HTTP ${status}`);
    assertEqualOrThrow(
      refused.data.reason_code,
      'validation.rejected',
      `${label}: the refusal carries a reason code`,
    );
    assertEqualOrThrow(refused.data.outcome, 'not_applied', `${label}: filed as not applied`);
    const classified = classifyOrderRequestFailure(
      { response: { status: refused.status, data: refused.data } },
      { operation: 'order.append', correlationId: operationId },
    );
    assertEqualOrThrow(classified.trusted, true, `${label}: the POS trusts the refusal`);
    assertEqualOrThrow(
      classified.outcome,
      'not_applied',
      `${label}: the POS reads it as not applied`,
    );
    assertEqualOrThrow(classified.serverError, message, `${label}: the cashier sees the reason`);
  };

  try {
    await expectRefusal('missing order', 'no-such-order', 'append-ok', 404, 'Order not found');

    const live = await openOrder();
    await expectRefusal(
      'unknown product',
      live,
      'append-missing',
      404,
      'Product append-missing not found',
    );
    assertEqualOrThrow(itemCount(live), 1, 'a refused unknown product adds nothing');

    db.prepare("UPDATE products SET is_active = 0 WHERE id = 'append-off'").run();
    db.prepare("UPDATE products SET deleted_at = ? WHERE id = 'append-gone'").run(now());
    await expectRefusal(
      'inactive product',
      live,
      'append-off',
      409,
      'Product "Off Burger" is currently inactive.',
    );
    await expectRefusal(
      'deleted product',
      live,
      'append-gone',
      409,
      'Product "Gone Burger" is no longer available in the catalog.',
    );
    assertEqualOrThrow(itemCount(live), 1, 'refused products add nothing');

    const completed = await openOrder();
    db.prepare("UPDATE orders SET status = 'completed' WHERE id = ?").run(completed);
    await expectRefusal(
      'completed order',
      completed,
      'append-ok',
      400,
      'Cannot add items to a completed or cancelled order',
    );
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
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
