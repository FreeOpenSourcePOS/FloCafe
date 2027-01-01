/**
 * Removal of lines from a placed order, by line state, role and payment state.
 *
 * Ready-made lines (requires_kitchen = 0) are created as `served` and nothing was
 * prepared, so on an unpaid order they are cancelled (stock restored, no negative
 * line) rather than voided. Kitchen lines that were served still need a void and an
 * approver PIN.
 *
 * Usage: node tests/run-electron-node-test.cjs tests/order-item-removal.test.ts
 */
const Module = require('module');
const originalLoad = Module._load;
const fs = require('fs');
const os = require('os');
const path = require('path');
const testDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flo-order-item-removal-'));
Module._load = function (request: string, parent: unknown, isMain: boolean) {
  if (request === 'electron')
    return { app: { isPackaged: true, getPath: () => testDir, getVersion: () => 'test' } };
  return originalLoad.apply(this, arguments as any);
};

process.env.JWT_SECRET = 'test-secret-order-item-removal';

const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const {
  initTestDb,
  createApp,
  startServer,
  api,
  assertOrThrow,
  assertEqualOrThrow,
  getResults,
  resetCounters,
  closeDatabase,
  now,
} = require('./helpers/test-setup');
const { getJWTSecret } = require('../main/routes/auth');
const { orderRoutes, resetPinRateLimitForTests } = require('../main/routes/orders');
const { billRoutes } = require('../main/routes/bills');
const { registerRoutes } = require('../main/routes/index');

function seedUser(db: any, id: string, role: string, pin?: string) {
  const email = `${id}@test.local`;
  db.prepare(`
    INSERT INTO users (id, name, email, password, role, pin_hash, is_active, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)
  `).run(
    id,
    id,
    email,
    bcrypt.hashSync('testpass123', 10),
    role,
    pin ? bcrypt.hashSync(pin, 10) : null,
    now(),
    now(),
  );
  return {
    Authorization: `Bearer ${jwt.sign({ userId: id, email, role }, getJWTSecret(), { expiresIn: '1h' })}`,
  };
}

const UNIT_PRICE = 100;

/** Seeds an unpaid dine-in order with one line of quantity 2 plus a second untouched line. */
function seedOrder(
  db: any,
  suffix: string,
  itemStatus: string,
  requiresKitchen: 0 | 1,
  options: { paid?: 'paid' | 'partial' } = {},
) {
  db.prepare(`INSERT INTO orders (order_number, type, status, subtotal, tax_amount, total, created_at, updated_at)
    VALUES (?, 'takeaway', 'pending', 300, 0, 300, ?, ?)`).run(
    `ORD-REMOVE-${suffix}`,
    now(),
    now(),
  );
  const orderId = (
    db.prepare('SELECT id FROM orders WHERE order_number = ?').get(`ORD-REMOVE-${suffix}`) as any
  ).id;
  const insertItem =
    db.prepare(`INSERT INTO order_items (order_id, product_id, product_name, unit_price, quantity, subtotal, tax_amount, total, status, requires_kitchen, inventory_deducted_quantity, created_at, updated_at)
    VALUES (?, 'prod-removal', 'Bottled drink', ?, ?, ?, 0, ?, ?, ?, ?, ?, ?)`);
  insertItem.run(
    orderId,
    UNIT_PRICE,
    2,
    UNIT_PRICE * 2,
    UNIT_PRICE * 2,
    itemStatus,
    requiresKitchen,
    2,
    now(),
    now(),
  );
  const itemId = (
    db
      .prepare('SELECT id FROM order_items WHERE order_id = ? ORDER BY id LIMIT 1')
      .get(orderId) as any
  ).id;
  insertItem.run(
    orderId,
    UNIT_PRICE,
    1,
    UNIT_PRICE,
    UNIT_PRICE,
    'served',
    requiresKitchen,
    0,
    now(),
    now(),
  );
  db.prepare('UPDATE products SET stock_quantity = stock_quantity - 2 WHERE id = ?').run(
    'prod-removal',
  );
  if (options.paid) {
    const paidAmount = options.paid === 'paid' ? 300 : 100;
    db.prepare(`INSERT INTO bills (bill_number, order_id, subtotal, total, paid_amount, balance, payment_status, created_at, updated_at)
      VALUES (?, ?, 300, 300, ?, ?, ?, ?, ?)`).run(
      `INV-REMOVE-${suffix}`,
      orderId,
      paidAmount,
      300 - paidAmount,
      options.paid === 'paid' ? 'paid' : 'partial',
      now(),
      now(),
    );
  }
  return { orderId, itemId };
}

const stockOf = (db: any) =>
  Number(
    (db.prepare("SELECT stock_quantity FROM products WHERE id = 'prod-removal'").get() as any)
      .stock_quantity,
  );

async function main() {
  console.log('Order item removal by line state, role and payment state');
  console.log('='.repeat(60));
  resetCounters();
  resetPinRateLimitForTests();
  const db = initTestDb();
  db.prepare(
    `INSERT INTO categories (id, name, sort_order) VALUES ('cat-removal', 'Removal', 1)`,
  ).run();
  db.prepare(`INSERT INTO products (id, category_id, name, price, tax_type, is_active, sort_order, track_inventory, stock_quantity, requires_kitchen, created_at, updated_at)
    VALUES ('prod-removal', 'cat-removal', 'Bottled drink', 100, 'none', 1, 1, 1, 20, 0, ?, ?)`).run(
    now(),
    now(),
  );

  const managerAuth = seedUser(db, 'mgr-removal', 'manager', '1234');
  const ownerAuth = seedUser(db, 'owner-removal', 'owner', '5678');
  const cashierAuth = seedUser(db, 'cashier-removal', 'cashier', '9876');
  const serverAuth = seedUser(db, 'server-removal', 'server');

  const app = createApp({ '/api/orders': orderRoutes, '/api/bills': billRoutes });
  registerRoutes(app);
  const { baseUrl, server } = await startServer(app);

  const cancel = (orderId: any, itemId: any, body: any, headers: any) =>
    api(baseUrl, `/api/orders/${orderId}/items/${itemId}/cancel`, {
      method: 'PATCH',
      body,
      headers,
    });
  const itemStatus = (itemId: any) =>
    (db.prepare('SELECT status FROM order_items WHERE id = ?').get(itemId) as any).status;
  const orderTotal = (orderId: any) =>
    Number((db.prepare('SELECT total FROM orders WHERE id = ?').get(orderId) as any).total);
  const voidLines = (orderId: any) =>
    (
      db
        .prepare(
          "SELECT COUNT(*) AS n FROM order_items WHERE order_id = ? AND status = 'void_adjustment'",
        )
        .get(orderId) as any
    ).n;
  const auditActions = (orderId: any) =>
    (
      db
        .prepare('SELECT action FROM order_audit_log WHERE order_id = ? ORDER BY id')
        .all(orderId) as any[]
    ).map((r) => r.action);

  try {
    console.log('\n─── Served ready-made line, unpaid ───');
    {
      const o = seedOrder(db, 'RM-MGR', 'served', 0);
      const before = stockOf(db);
      const res = await cancel(o.orderId, o.itemId, {}, managerAuth);
      assertEqualOrThrow(res.status, 200, 'manager removes a served ready-made line without a PIN');
      assertEqualOrThrow(itemStatus(o.itemId), 'cancelled', 'the line is cancelled, not voided');
      assertEqualOrThrow(voidLines(o.orderId), 0, 'no negative void line is written');
      assertEqualOrThrow(stockOf(db), before + 2, 'stock deducted for the line is restored');
      assertEqualOrThrow(
        orderTotal(o.orderId),
        UNIT_PRICE,
        'the order total drops to the remaining line',
      );
      assertOrThrow(
        auditActions(o.orderId).includes('item_cancelled'),
        'an item_cancelled audit row is written',
      );
    }
    {
      const o = seedOrder(db, 'RM-OWNER', 'served', 0);
      const res = await cancel(o.orderId, o.itemId, {}, ownerAuth);
      assertEqualOrThrow(res.status, 200, 'owner removes a served ready-made line');
      assertEqualOrThrow(itemStatus(o.itemId), 'cancelled', 'owner removal is a cancel');
    }
    {
      const o = seedOrder(db, 'RM-CASHIER-NOPIN', 'served', 0);
      const res = await cancel(o.orderId, o.itemId, {}, cashierAuth);
      assertEqualOrThrow(res.status, 400, 'a cashier without an approver PIN is asked for one');
      assertOrThrow(
        /PIN/i.test(String(res.data.error)),
        'the error names the missing approver PIN',
      );
      assertEqualOrThrow(itemStatus(o.itemId), 'served', 'the line is untouched');
    }
    {
      const o = seedOrder(db, 'RM-CASHIER-PIN', 'served', 0);
      const res = await cancel(o.orderId, o.itemId, { override_pin: '1234' }, cashierAuth);
      assertEqualOrThrow(res.status, 200, 'a cashier removes the line with an approver PIN');
      assertEqualOrThrow(itemStatus(o.itemId), 'voided', 'the approver path is a void');
      assertOrThrow(
        auditActions(o.orderId).includes('item_voided'),
        'an item_voided audit row is written',
      );
    }
    {
      const o = seedOrder(db, 'RM-SERVER', 'served', 0);
      const res = await cancel(o.orderId, o.itemId, { override_pin: '1234' }, serverAuth);
      assertEqualOrThrow(res.status, 200, 'a server removes the line with an approver PIN');
      assertEqualOrThrow(itemStatus(o.itemId), 'voided', 'the server path is a void');
    }

    console.log('\n─── Served kitchen line, unpaid ───');
    {
      const o = seedOrder(db, 'KITCHEN-MGR', 'served', 1);
      const before = stockOf(db);
      const res = await cancel(o.orderId, o.itemId, {}, managerAuth);
      assertEqualOrThrow(res.status, 400, 'a served kitchen line still needs an approver PIN');
      assertEqualOrThrow(itemStatus(o.itemId), 'served', 'the line is untouched without a PIN');
      const voided = await cancel(o.orderId, o.itemId, { override_pin: '1234' }, managerAuth);
      assertEqualOrThrow(voided.status, 200, 'manager voids it with a PIN');
      assertEqualOrThrow(itemStatus(o.itemId), 'voided', 'the kitchen line is voided');
      assertEqualOrThrow(voidLines(o.orderId), 1, 'a negative void line is written');
      assertEqualOrThrow(stockOf(db), before, 'a void does not restore stock');
    }

    console.log('\n─── Pending, preparing and ready lines ───');
    for (const status of ['pending', 'preparing', 'ready']) {
      const o = seedOrder(db, `STATE-${status}`, status, 1);
      const res = await cancel(o.orderId, o.itemId, { override_pin: '1234' }, managerAuth);
      assertEqualOrThrow(res.status, 200, `manager removes a ${status} line`);
      assertEqualOrThrow(
        itemStatus(o.itemId),
        status === 'pending' ? 'cancelled' : 'voided',
        `${status} line ends ${status === 'pending' ? 'cancelled' : 'voided'}`,
      );
    }

    console.log('\n─── Cancelling the whole order ───');
    const { createSupply, getSupply } = require('../main/services/supplies');
    const { saveRecipe } = require('../main/services/recipes');
    const straws = createSupply(db, {
      name: 'Straws',
      baseUnit: 'each',
      stockQuantity: 100,
      lowStockThreshold: 0,
      actorUserId: 'owner-removal',
    });
    saveRecipe(db, {
      productId: 'prod-removal',
      yieldQuantity: 1,
      items: [{ supply_id: straws.id, quantity: 1, unit: 'each' }],
    });
    db.prepare(`INSERT INTO products (id, category_id, name, price, tax_type, is_active, sort_order, track_inventory, stock_quantity, requires_kitchen, created_at, updated_at)
      VALUES ('prod-cooked', 'cat-removal', 'Cooked dish', 100, 'none', 1, 2, 1, 20, 1, ?, ?)`).run(
      now(),
      now(),
    );
    db.prepare(
      "INSERT OR REPLACE INTO settings (key, value, updated_at) VALUES ('scheduled_orders_enabled', 'true', ?)",
    ).run(now());
    const strawStock = () => Number(getSupply(db, straws.id).stock_quantity);
    const cookedStock = () =>
      Number(
        (db.prepare("SELECT stock_quantity FROM products WHERE id = 'prod-cooked'").get() as any)
          .stock_quantity,
      );
    const createOrder = async (productIds: string[], extra: any = {}) => {
      const res = await api(baseUrl, '/api/orders', {
        method: 'POST',
        body: {
          type: 'takeaway',
          items: productIds.map((product_id) => ({ product_id, quantity: 2 })),
          ...extra,
        },
        headers: ownerAuth,
      });
      assertEqualOrThrow(res.status, 201, `order created: ${productIds.join(', ')}`);
      return res.data.order;
    };
    const cancelOrder = (orderId: any, body: any, headers: any) =>
      api(baseUrl, `/api/orders/${orderId}/status`, {
        method: 'PATCH',
        body: { status: 'cancelled', ...body },
        headers,
      });
    const orderStatus = (orderId: any) =>
      (db.prepare('SELECT status FROM orders WHERE id = ?').get(orderId) as any).status;
    {
      const [drinks, supplies] = [stockOf(db), strawStock()];
      const order = await createOrder(['prod-removal', 'prod-cooked']);
      assertEqualOrThrow(stockOf(db), drinks - 2, 'the order deducts the ready-made stock');
      assertEqualOrThrow(strawStock(), supplies - 2, 'the order depletes its supplies');
      const res = await cancelOrder(order.id, {}, managerAuth);
      assertEqualOrThrow(res.status, 200, 'an unstarted order with a drink cancels without a PIN');
      assertEqualOrThrow(stockOf(db), drinks, 'ready-made product stock is restored once');
      assertEqualOrThrow(strawStock(), supplies, 'ready-made recipe supplies are restored once');
      assertOrThrow(auditActions(order.id).includes('status_changed'), 'the cancel is audited');
    }
    {
      const before = stockOf(db);
      const order = await createOrder(['prod-removal']);
      const refused = await cancelOrder(order.id, {}, cashierAuth);
      assertEqualOrThrow(refused.status, 400, 'a cashier who cannot cancel items needs a PIN');
      assertEqualOrThrow(orderStatus(order.id), 'pending', 'the refused cancel changes nothing');
      const res = await cancelOrder(order.id, { override_pin: '1234' }, cashierAuth);
      assertEqualOrThrow(res.status, 200, 'the approver PIN lets the cashier cancel');
      assertEqualOrThrow(stockOf(db), before, 'an approved cancel restores the drink');
    }
    {
      const [drinks, cooked] = [stockOf(db), cookedStock()];
      const order = await createOrder(['prod-removal', 'prod-cooked']);
      db.prepare(
        "UPDATE order_items SET status = 'served' WHERE order_id = ? AND product_id = 'prod-cooked'",
      ).run(order.id);
      const refused = await cancelOrder(order.id, {}, managerAuth);
      assertEqualOrThrow(refused.status, 400, 'a served kitchen line still needs a PIN');
      const res = await cancelOrder(order.id, { override_pin: '1234' }, managerAuth);
      assertEqualOrThrow(res.status, 200, 'the mixed order cancels with a PIN');
      assertEqualOrThrow(stockOf(db), drinks, 'the drink returns to stock');
      assertEqualOrThrow(cookedStock(), cooked - 2, 'the cooked dish stays out of stock');
    }
    {
      const before = stockOf(db);
      const order = await createOrder(['prod-removal'], {
        scheduled_for: new Date(Date.now() + 48 * 60 * 60 * 1000).toISOString().slice(0, 16),
      });
      assertEqualOrThrow(stockOf(db), before, 'an unreleased order deducts nothing');
      const res = await cancelOrder(order.id, {}, cashierAuth);
      assertEqualOrThrow(res.status, 200, 'an unreleased scheduled order cancels without a PIN');
      assertEqualOrThrow(stockOf(db), before, 'cancelling it does not invent stock');
    }
    {
      const o = seedOrder(db, 'ORDER-PARTIAL', 'served', 0, { paid: 'partial' });
      const before = stockOf(db);
      const refused = await cancelOrder(o.orderId, {}, managerAuth);
      assertEqualOrThrow(refused.status, 400, 'an order with a payment still needs a PIN');
      const res = await cancelOrder(o.orderId, { override_pin: '1234' }, managerAuth);
      assertEqualOrThrow(res.status, 200, 'the partly paid order cancels with a PIN');
      assertEqualOrThrow(stockOf(db), before, 'a paid-for drink is not returned to stock');
    }

    console.log('\n─── Paid and partly paid orders keep their 409 ───');
    for (const paid of ['paid', 'partial'] as const) {
      for (const [status, kitchen] of [
        ['served', 0],
        ['served', 1],
        ['pending', 1],
      ] as const) {
        const o = seedOrder(db, `PAID-${paid}-${status}-${kitchen}`, status, kitchen, { paid });
        const res = await cancel(o.orderId, o.itemId, { override_pin: '1234' }, managerAuth);
        assertEqualOrThrow(
          res.status,
          409,
          `${paid} order, ${status} line (kitchen=${kitchen}) is a 409`,
        );
        assertEqualOrThrow(itemStatus(o.itemId), status, 'the line is untouched on a paid order');
      }
    }
  } finally {
    server.close();
    closeDatabase();
    fs.rmSync(testDir, { recursive: true, force: true });
  }

  const results = getResults();
  console.log(`\n${results.passed}/${results.total} passed`);
  process.exit(results.failed > 0 ? 1 : 0);
}

main().catch((error: any) => {
  console.error(error);
  process.exit(1);
});
