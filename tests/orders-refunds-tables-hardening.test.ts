/**
 * Regression suite for order, refund, product availability, table concurrency,
 * and stale table/customer reference fixes:
 *
 * 1. Served item cancellation takes the void path uniformly (PIN required,
 *    cashier + valid manager PIN allowed, void_adjustment + item_voided written,
 *    no product/add-on/recipe supply stock restored, including requires_kitchen=0).
 * 2. Item-level refunds allocate order/bill-level discounts in integer minor units
 *    using largest-remainder allocation (1-item & multi-item discounted orders,
 *    order-independence, inclusive/exclusive tax & delivery charge exclusion,
 *    split bills, JPY/KWD currencies, prior partial refunds, and RefundModal alignment).
 * 3. Archived or inactive products are rejected on create, append, replacement,
 *    and quantity increase, while historical quantity reductions and reads still work.
 * 4. Concurrent dine-in orders on the same table return 409 table_occupied,
 *    reserved-table seating succeeds, all 4 table-release sites guard against
 *    remaining active orders and fall back to 'held' when a held cart exists,
 *    and held orders cannot overwrite an occupied table.
 * 5. Deleted, archived, or anonymized table_id and customer_id are rejected across
 *    POST /api/orders, POST /api/held-orders, and PATCH /api/orders/:id/customer,
 *    while omitted customer_id on a reserved table with an inactive/anonymized
 *    reservation customer drops the inherited customer to null and historical
 *    bill settlement continues working.
 *
 * Usage: node tests/run-electron-node-test.cjs tests/orders-refunds-tables-hardening.test.ts
 */
const Module = require('module');
const originalLoad = Module._load;
const fs = require('fs');
const os = require('os');
const path = require('path');
const testDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flo-orders-tables-hardening-'));
Module._load = function (request: string, parent: unknown, isMain: boolean) {
  if (request === 'electron') {
    return { app: { isPackaged: true, getPath: () => testDir, getVersion: () => 'test' } };
  }
  return originalLoad.apply(this, arguments as unknown as [string, unknown, boolean]);
};

process.env.JWT_SECRET = 'test-secret-orders-refunds-tables-hardening';

const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const {
  initTestDb,
  createApp,
  startServer,
  seedOwnerUser,
  seedManagerUser,
  seedCategory,
  seedProduct,
  seedTable,
  api,
  assertOrThrow,
  assertEqualOrThrow,
  resetCounters,
  closeDatabase,
  now,
} = require('./helpers/test-setup');
const { getJWTSecret } = require('../main/routes/auth');
const { completeSettledReleasedOrderIfServed } = require('../main/db');
const { orderRoutes, resetPinRateLimitForTests } = require('../main/routes/orders');
const { billRoutes } = require('../main/routes/bills');
const { refundRoutes } = require('../main/routes/refunds');
const { heldOrderRoutes } = require('../main/routes/held-orders');
const { tableRoutes } = require('../main/routes/tables');

function seedStaff(db: any, id: string, role: string, pin?: string) {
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
    userId: id,
    authHeader: {
      Authorization: `Bearer ${jwt.sign({ userId: id, email, role }, getJWTSecret(), { expiresIn: '1h' })}`,
    },
  };
}

function setTenantRegional(db: any, country: string, currency: string) {
  db.prepare(
    "INSERT INTO settings (key, value, updated_at) VALUES ('country', ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
  ).run(country, now());
  db.prepare(
    "INSERT INTO settings (key, value, updated_at) VALUES ('currency', ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
  ).run(currency, now());
}

async function main() {
  console.log('Regression Suite: Orders, Refunds, Product Availability & Table Concurrency');
  console.log('='.repeat(72));
  resetCounters();
  resetPinRateLimitForTests();

  const db = initTestDb();
  db.prepare(
    "INSERT INTO settings (key, value, updated_at) VALUES ('timezone', 'UTC', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
  ).run(now());
  db.prepare(
    "INSERT INTO settings (key, value, updated_at) VALUES ('taxes_enabled', 'false', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
  ).run(now());
  db.prepare(
    "INSERT INTO settings (key, value, updated_at) VALUES ('split_checks_enabled', 'true', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
  ).run(now());
  db.prepare(
    "INSERT INTO settings (key, value, updated_at) VALUES ('discount_requires_approval', 'false', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
  ).run(now());
  db.prepare(
    "INSERT INTO settings (key, value, updated_at) VALUES ('discount_mode', 'both', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
  ).run(now());
  db.prepare(
    "INSERT INTO settings (key, value, updated_at) VALUES ('discount_max_amount', '0', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
  ).run(now());
  db.prepare(
    "INSERT INTO settings (key, value, updated_at) VALUES ('discount_max_percentage', '100', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
  ).run(now());

  const { userId: ownerId, authHeader: ownerAuth } = seedOwnerUser(db);
  const { userId: managerId, authHeader: managerAuth } = seedManagerUser(db);
  db.prepare('UPDATE users SET pin_hash = ? WHERE id = ?').run(
    bcrypt.hashSync('9999', 10),
    ownerId,
  );
  const cashier = seedStaff(db, 'cashier-hardening', 'cashier', '4321');

  seedCategory(db, 'cat-hardening', 'Hardening Menu');
  seedProduct(db, 'prod-kitchen', 'cat-hardening', 'Grilled Burger', 100, {
    track_inventory: true,
    stock_quantity: 20,
  });
  seedProduct(db, 'prod-ready-made', 'cat-hardening', 'Bottled Cola', 50, {
    track_inventory: true,
    stock_quantity: 20,
  });
  db.prepare('UPDATE products SET requires_kitchen = 0 WHERE id = ?').run('prod-ready-made');
  seedProduct(db, 'prod-ten', 'cat-hardening', 'Ten Dollar Dish', 10);
  seedProduct(db, 'prod-hundred', 'cat-hardening', 'Hundred Dish', 100);
  seedProduct(db, 'prod-one', 'cat-hardening', 'One Unit Dish', 1);
  seedProduct(db, 'prod-archived', 'cat-hardening', 'Archived Dish', 60);
  db.prepare('UPDATE products SET deleted_at = ? WHERE id = ?').run(now(), 'prod-archived');
  seedProduct(db, 'prod-inactive', 'cat-hardening', 'Inactive Dish', 70);
  db.prepare('UPDATE products SET is_active = 0 WHERE id = ?').run('prod-inactive');
  seedProduct(db, 'prod-will-archive', 'cat-hardening', 'Soon Archived Dish', 40);

  // Add-on + recipe supply for Fix 1 stock non-restoration assertions
  db.prepare(`
    INSERT INTO addon_groups (id, name, is_required, max_selection, allow_multiple_quantities, sort_order, is_active, created_at, updated_at)
    VALUES ('grp-hardening', 'Extras', 0, 5, 1, 1, 1, ?, ?)
  `).run(now(), now());
  db.prepare(`
    INSERT INTO addons (id, addon_group_id, name, price, is_active, sort_order, track_inventory, stock_quantity, created_at, updated_at)
    VALUES ('addon-cheese', 'grp-hardening', 'Extra Cheese', 20, 1, 1, 1, 15, ?, ?)
  `).run(now(), now());
  db.prepare(`
    INSERT INTO addon_group_product (product_id, addon_group_id)
    VALUES ('prod-kitchen', 'grp-hardening')
  `).run();
  db.prepare(`
    INSERT INTO supplies (id, name, base_unit, stock_quantity, low_stock_threshold, is_active, created_at, updated_at)
    VALUES ('sup-beef', 'Beef Patty', 'g', 1000, 100, 1, ?, ?)
  `).run(now(), now());
  db.prepare(`
    INSERT INTO recipes (id, product_id, yield_quantity, is_active, created_at, updated_at)
    VALUES ('rec-kitchen', 'prod-kitchen', 1, 1, ?, ?)
  `).run(now(), now());
  db.prepare(`
    INSERT INTO recipe_items (id, recipe_id, supply_id, quantity, unit, created_at)
    VALUES ('ri-beef', 'rec-kitchen', 'sup-beef', 150, 'g', ?)
  `).run(now());

  const app = createApp({
    '/api/orders': orderRoutes,
    '/api/bills': billRoutes,
    '/api/refunds': refundRoutes,
    '/api/held-orders': heldOrderRoutes,
    '/api/tables': tableRoutes,
  });
  const { baseUrl, server } = await startServer(app);

  const productStock = (id: string) =>
    Number(
      (db.prepare('SELECT stock_quantity FROM products WHERE id = ?').get(id) as any)
        .stock_quantity,
    );
  const addonStock = (id: string) =>
    Number(
      (db.prepare('SELECT stock_quantity FROM addons WHERE id = ?').get(id) as any).stock_quantity,
    );
  const supplyStock = (id: string) =>
    Number(
      (db.prepare('SELECT stock_quantity FROM supplies WHERE id = ?').get(id) as any)
        .stock_quantity,
    );
  const tableStatus = (id: string) =>
    (db.prepare('SELECT status FROM tables WHERE id = ?').get(id) as any)?.status;

  try {
    // ═══════════════════════════════════════════════════════════════════════
    // FIX 1: Served item cancellation takes the void path uniformly
    // ═══════════════════════════════════════════════════════════════════════
    console.log('\n─── Fix 1: Served item cancellation takes void path uniformly ───');
    {
      const prodBefore = productStock('prod-kitchen');
      const addonBefore = addonStock('addon-cheese');
      const supBefore = supplyStock('sup-beef');

      const orderRes = await api(baseUrl, '/api/orders', {
        method: 'POST',
        headers: ownerAuth,
        body: {
          type: 'takeaway',
          items: [
            {
              product_id: 'prod-kitchen',
              quantity: 1,
              addons: [{ id: 'addon-cheese', quantity: 1 }],
            },
            { product_id: 'prod-ready-made', quantity: 1 },
          ],
        },
      });
      assertEqualOrThrow(
        orderRes.status,
        201,
        'Fix 1: order created with kitchen + ready-made items',
      );
      const orderId = orderRes.data.order.id;
      const kitchenItem = orderRes.data.order.items.find(
        (i: any) => i.product_id === 'prod-kitchen',
      );
      const readyMadeItem = orderRes.data.order.items.find(
        (i: any) => i.product_id === 'prod-ready-made',
      );
      assertEqualOrThrow(readyMadeItem.status, 'served', 'Fix 1: ready-made item starts as served');
      assertEqualOrThrow(
        productStock('prod-kitchen'),
        prodBefore - 1,
        'Fix 1: kitchen product stock deducted',
      );
      assertEqualOrThrow(
        addonStock('addon-cheese'),
        addonBefore - 1,
        'Fix 1: add-on stock deducted',
      );
      assertEqualOrThrow(
        supplyStock('sup-beef'),
        supBefore - 150,
        'Fix 1: recipe supply stock deducted',
      );

      // Mark kitchen item as served
      db.prepare("UPDATE order_items SET status = 'served' WHERE id = ?").run(kitchenItem.id);

      // 1a. Cancelling served kitchen item WITHOUT PIN fails with 400
      const noPinRes = await api(baseUrl, `/api/orders/${orderId}/items/${kitchenItem.id}/cancel`, {
        method: 'PATCH',
        headers: ownerAuth,
        body: {},
      });
      assertEqualOrThrow(
        noPinRes.status,
        400,
        'Fix 1: served item cancel without PIN rejected (400)',
      );
      assertEqualOrThrow(
        (db.prepare('SELECT status FROM order_items WHERE id = ?').get(kitchenItem.id) as any)
          .status,
        'served',
        'Fix 1: served item remains served after missing-PIN rejection',
      );

      // 1b. Cashier (holds orders.item.void, not orders.item.cancel) voids served item WITH valid manager PIN
      const servedVoidRes = await api(
        baseUrl,
        `/api/orders/${orderId}/items/${kitchenItem.id}/cancel`,
        {
          method: 'PATCH',
          headers: cashier.authHeader,
          body: { override_pin: '1234', approver_id: managerId },
        },
      );
      assertEqualOrThrow(
        servedVoidRes.status,
        200,
        'Fix 1: cashier with valid manager PIN can void a served item',
      );
      assertEqualOrThrow(
        (db.prepare('SELECT status FROM order_items WHERE id = ?').get(kitchenItem.id) as any)
          .status,
        'voided',
        'Fix 1: served item status becomes voided',
      );
      const voidAdj = db
        .prepare(
          "SELECT * FROM order_items WHERE order_id = ? AND status = 'void_adjustment' AND product_id = 'prod-kitchen'",
        )
        .get(orderId) as any;
      assertOrThrow(
        Boolean(voidAdj),
        'Fix 1: negative void_adjustment row created for served item',
      );
      assertEqualOrThrow(
        voidAdj.total,
        -kitchenItem.total,
        'Fix 1: void_adjustment mirrors negative total',
      );
      const voidAudit = db
        .prepare(
          "SELECT * FROM order_audit_log WHERE order_item_id = ? AND action = 'item_voided' ORDER BY id DESC LIMIT 1",
        )
        .get(kitchenItem.id) as any;
      assertOrThrow(Boolean(voidAudit), 'Fix 1: item_voided audit logged for served item');
      assertEqualOrThrow(
        JSON.parse(voidAudit.details_json).approved_by,
        managerId,
        'Fix 1: item_voided audit captures approving manager',
      );
      assertEqualOrThrow(
        productStock('prod-kitchen'),
        prodBefore - 1,
        'Fix 1: served item void does NOT restore product stock',
      );
      assertEqualOrThrow(
        addonStock('addon-cheese'),
        addonBefore - 1,
        'Fix 1: served item void does NOT restore add-on stock',
      );
      assertEqualOrThrow(
        supplyStock('sup-beef'),
        supBefore - 150,
        'Fix 1: served item void does NOT restore recipe supply stock',
      );

      // 1c. Ready-made (requires_kitchen=0) item also requires PIN and does NOT restore stock
      const rmStockAfterOrder = productStock('prod-ready-made');
      const rmNoPin = await api(
        baseUrl,
        `/api/orders/${orderId}/items/${readyMadeItem.id}/cancel`,
        { method: 'PATCH', headers: managerAuth, body: {} },
      );
      assertEqualOrThrow(rmNoPin.status, 400, 'Fix 1: ready-made served item requires manager PIN');
      const rmVoid = await api(baseUrl, `/api/orders/${orderId}/items/${readyMadeItem.id}/cancel`, {
        method: 'PATCH',
        headers: cashier.authHeader,
        body: { override_pin: '1234', approver_id: managerId },
      });
      assertEqualOrThrow(
        rmVoid.status,
        200,
        'Fix 1: ready-made served item voids with manager PIN',
      );
      assertEqualOrThrow(
        (db.prepare('SELECT status FROM order_items WHERE id = ?').get(readyMadeItem.id) as any)
          .status,
        'voided',
        'Fix 1: ready-made served item transitions to voided',
      );
      assertEqualOrThrow(
        productStock('prod-ready-made'),
        rmStockAfterOrder,
        'Fix 1: ready-made served item void does NOT restore stock',
      );

      // 1d. Unreleased scheduled order ready-made item cancels without PIN and without void_adjustment
      db.prepare(
        "INSERT INTO settings (key, value, updated_at) VALUES ('scheduled_orders_enabled', 'true', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
      ).run(now());
      const rmStockBeforeScheduled = productStock('prod-ready-made');
      const scheduledFor = new Date(Date.now() + 2 * 60 * 60 * 1000).toISOString().slice(0, 16);
      const scheduledRes = await api(baseUrl, '/api/orders', {
        method: 'POST',
        headers: ownerAuth,
        body: {
          type: 'takeaway',
          scheduled_for: scheduledFor,
          items: [
            { product_id: 'prod-kitchen', quantity: 1 },
            { product_id: 'prod-ready-made', quantity: 1 },
          ],
        },
      });
      assertEqualOrThrow(scheduledRes.status, 201, 'Fix 1d: scheduled order created');
      const scheduledOrderId = scheduledRes.data.order.id;
      const scheduledReadyMade = scheduledRes.data.order.items.find(
        (i: any) => i.product_id === 'prod-ready-made',
      );
      assertEqualOrThrow(
        scheduledReadyMade.status,
        'served',
        'Fix 1d: ready-made item on unreleased scheduled order starts with served status',
      );
      assertEqualOrThrow(
        productStock('prod-ready-made'),
        rmStockBeforeScheduled,
        'Fix 1d: unreleased scheduled order does not deduct stock',
      );

      const schedCancelRes = await api(
        baseUrl,
        `/api/orders/${scheduledOrderId}/items/${scheduledReadyMade.id}/cancel`,
        { method: 'PATCH', headers: ownerAuth, body: {} },
      );
      assertEqualOrThrow(
        schedCancelRes.status,
        200,
        'Fix 1d: cancelling ready-made item on unreleased scheduled order succeeds without PIN',
      );
      assertEqualOrThrow(
        (
          db
            .prepare('SELECT status FROM order_items WHERE id = ?')
            .get(scheduledReadyMade.id) as any
        ).status,
        'cancelled',
        'Fix 1d: unreleased ready-made item transitions to cancelled rather than voided',
      );
      const schedVoidAdjCount = (
        db
          .prepare(
            "SELECT COUNT(*) AS cnt FROM order_items WHERE order_id = ? AND status = 'void_adjustment'",
          )
          .get(scheduledOrderId) as any
      ).cnt;
      assertEqualOrThrow(
        schedVoidAdjCount,
        0,
        'Fix 1d: cancelling unreleased ready-made item does not create a void_adjustment line',
      );
      assertEqualOrThrow(
        productStock('prod-ready-made'),
        rmStockBeforeScheduled,
        'Fix 1d: cancelling unreleased ready-made item does not alter undeducted stock',
      );
    }

    // ═══════════════════════════════════════════════════════════════════════
    // FIX 2: Item-level refunds allocate order-level discounts in minor units
    // ═══════════════════════════════════════════════════════════════════════
    console.log('\n─── Fix 2: Item-level refunds allocate order/bill discounts in minor units ───');
    {
      // 2a. 1-item discounted order ($100 - $20 discount = $80 paid)
      const oneItemOrder = await api(baseUrl, '/api/orders', {
        method: 'POST',
        headers: ownerAuth,
        body: { type: 'takeaway', items: [{ product_id: 'prod-hundred', quantity: 1 }] },
      });
      assertEqualOrThrow(oneItemOrder.status, 201, 'Fix 2a: 1-item order created');
      const oneOrderId = oneItemOrder.data.order.id;
      const oneItemId = oneItemOrder.data.order.items[0].id;
      db.prepare("UPDATE order_items SET status = 'served' WHERE id = ?").run(oneItemId);
      const oneDisc = await api(baseUrl, `/api/orders/${oneOrderId}/discount`, {
        method: 'PATCH',
        headers: ownerAuth,
        body: { discount_type: 'amount', discount_value: 20 },
      });
      assertEqualOrThrow(oneDisc.status, 200, 'Fix 2a: $20 order discount applied');
      const oneBill = await api(baseUrl, '/api/bills/generate', {
        method: 'POST',
        headers: ownerAuth,
        body: { order_id: oneOrderId },
      });
      const onePay = await api(baseUrl, `/api/bills/${oneBill.data.bill.id}/payment`, {
        method: 'POST',
        headers: ownerAuth,
        body: { method: 'cash', amount: null },
      });
      assertEqualOrThrow(onePay.status, 200, 'Fix 2a: discounted bill paid ($80)');
      const billDetails = await api(baseUrl, `/api/bills/${oneBill.data.bill.id}`, {
        headers: ownerAuth,
      });
      assertEqualOrThrow(
        billDetails.data.bill.order.items[0].refundable_amount_cents,
        8000,
        'Fix 2a: GET /bills/:id reports net refundable_amount_cents = 8000',
      );
      assertEqualOrThrow(
        billDetails.data.bill.order.items[0].refundable_amount,
        80,
        'Fix 2a: GET /bills/:id reports net refundable_amount = 80',
      );

      const oneRefund = await api(baseUrl, '/api/refunds', {
        method: 'POST',
        headers: ownerAuth,
        body: {
          bill_id: oneBill.data.bill.id,
          order_item_id: oneItemId,
          method: 'cash',
          approver_id: managerId,
          override_pin: '1234',
        },
      });
      assertEqualOrThrow(oneRefund.status, 201, 'Fix 2a: 1-item discounted order refund succeeds');
      assertEqualOrThrow(
        oneRefund.data.refund.amount_cents,
        8000,
        'Fix 2a: refunded amount equals net paid 8000 minor units',
      );
      assertEqualOrThrow(
        oneRefund.data.bill.payment_status,
        'refunded',
        'Fix 2a: bill becomes fully refunded',
      );

      // 2b. 3-item equal order with indivisible order discount (3 x $10 - $10 = $20 -> 667, 667, 666)
      // Refund in reverse order (item 3, then item 1, then item 2) to prove order-independence.
      const threeOrder = await api(baseUrl, '/api/orders', {
        method: 'POST',
        headers: ownerAuth,
        body: {
          type: 'takeaway',
          items: [
            { product_id: 'prod-ten', quantity: 1 },
            { product_id: 'prod-ten', quantity: 1 },
            { product_id: 'prod-ten', quantity: 1 },
          ],
        },
      });
      const threeOrderId = threeOrder.data.order.id;
      const [item1, item2, item3] = threeOrder.data.order.items;
      db.prepare("UPDATE order_items SET status = 'served' WHERE order_id = ?").run(threeOrderId);
      await api(baseUrl, `/api/orders/${threeOrderId}/discount`, {
        method: 'PATCH',
        headers: ownerAuth,
        body: { discount_type: 'amount', discount_value: 10 },
      });
      const threeBill = await api(baseUrl, '/api/bills/generate', {
        method: 'POST',
        headers: ownerAuth,
        body: { order_id: threeOrderId },
      });
      await api(baseUrl, `/api/bills/${threeBill.data.bill.id}/payment`, {
        method: 'POST',
        headers: ownerAuth,
        body: { method: 'cash', amount: null },
      });
      const r3 = await api(baseUrl, '/api/refunds', {
        method: 'POST',
        headers: ownerAuth,
        body: {
          bill_id: threeBill.data.bill.id,
          order_item_id: item3.id,
          method: 'cash',
          approver_id: managerId,
          override_pin: '1234',
        },
      });
      assertEqualOrThrow(r3.status, 201, 'Fix 2b: item 3 refund succeeds first');
      assertEqualOrThrow(
        r3.data.refund.amount_cents,
        666,
        'Fix 2b: item 3 gets deterministic 666 cents',
      );

      const r1 = await api(baseUrl, '/api/refunds', {
        method: 'POST',
        headers: ownerAuth,
        body: {
          bill_id: threeBill.data.bill.id,
          order_item_id: item1.id,
          method: 'cash',
          approver_id: managerId,
          override_pin: '1234',
        },
      });
      assertEqualOrThrow(r1.status, 201, 'Fix 2b: item 1 refund succeeds second');
      assertEqualOrThrow(
        r1.data.refund.amount_cents,
        667,
        'Fix 2b: item 1 gets deterministic 667 cents',
      );

      const r2 = await api(baseUrl, '/api/refunds', {
        method: 'POST',
        headers: ownerAuth,
        body: {
          bill_id: threeBill.data.bill.id,
          order_item_id: item2.id,
          method: 'cash',
          approver_id: managerId,
          override_pin: '1234',
        },
      });
      assertEqualOrThrow(r2.status, 201, 'Fix 2b: item 2 refund succeeds third');
      assertEqualOrThrow(
        r2.data.refund.amount_cents,
        667,
        'Fix 2b: item 2 gets deterministic 667 cents',
      );
      assertEqualOrThrow(
        r3.data.refund.amount_cents + r1.data.refund.amount_cents + r2.data.refund.amount_cents,
        2000,
        'Fix 2b: sum of all item allocations equals exact net bill total (2000)',
      );
      assertEqualOrThrow(
        r2.data.bill.payment_status,
        'refunded',
        'Fix 2b: bill becomes fully refunded after all items refunded',
      );

      // 2c. Delivery charge is excluded from item refund allocation + prior partial refund ceiling enforced
      const delOrder = await api(baseUrl, '/api/orders', {
        method: 'POST',
        headers: ownerAuth,
        body: {
          type: 'delivery',
          delivery_address: '42 Main Street',
          delivery_charge: 20,
          items: [
            { product_id: 'prod-hundred', quantity: 1 },
            { product_id: 'prod-hundred', quantity: 1 },
          ],
        },
      });
      const delOrderId = delOrder.data.order.id;
      const [delItem1, delItem2] = delOrder.data.order.items;
      db.prepare("UPDATE order_items SET status = 'served' WHERE order_id = ?").run(delOrderId);
      await api(baseUrl, `/api/orders/${delOrderId}/discount`, {
        method: 'PATCH',
        headers: ownerAuth,
        body: { discount_type: 'amount', discount_value: 40 },
      });
      // Items net = 200 - 40 = 160 ($80 each); delivery = 20 -> total paid = 180
      const delBill = await api(baseUrl, '/api/bills/generate', {
        method: 'POST',
        headers: ownerAuth,
        body: { order_id: delOrderId },
      });
      await api(baseUrl, `/api/bills/${delBill.data.bill.id}/payment`, {
        method: 'POST',
        headers: ownerAuth,
        body: { method: 'cash', amount: null },
      });
      const delRef1 = await api(baseUrl, '/api/refunds', {
        method: 'POST',
        headers: ownerAuth,
        body: {
          bill_id: delBill.data.bill.id,
          order_item_id: delItem1.id,
          method: 'cash',
          approver_id: managerId,
          override_pin: '1234',
        },
      });
      assertEqualOrThrow(delRef1.status, 201, 'Fix 2c: discounted delivery item 1 refunded');
      assertEqualOrThrow(
        delRef1.data.refund.amount_cents,
        8000,
        'Fix 2c: delivery charge excluded — item 1 refunds 8000 cents, not 9000',
      );
      // Issue a partial whole-bill refund of 50 (leaving 180 - 80 - 50 = 50 refundable)
      const partialRef = await api(baseUrl, '/api/refunds', {
        method: 'POST',
        headers: ownerAuth,
        body: {
          bill_id: delBill.data.bill.id,
          amount: 50,
          method: 'cash',
          approver_id: managerId,
          override_pin: '1234',
        },
      });
      assertEqualOrThrow(partialRef.status, 201, 'Fix 2c: partial bill refund of 50 accepted');
      // Now item 2's net allocation (8000) exceeds remaining balance (5000) -> MUST reject 400 (no Math.min clamp!)
      const overRef = await api(baseUrl, '/api/refunds', {
        method: 'POST',
        headers: ownerAuth,
        body: {
          bill_id: delBill.data.bill.id,
          order_item_id: delItem2.id,
          method: 'cash',
          approver_id: managerId,
          override_pin: '1234',
        },
      });
      assertEqualOrThrow(
        overRef.status,
        400,
        'Fix 2c: item refund exceeding remaining balance after partial refund is rejected (no Math.min)',
      );

      // 2d. Split bill with order-level discount
      seedTable(db, 'tbl-split-disc', 99);
      const splitDiscOrder = await api(baseUrl, '/api/orders', {
        method: 'POST',
        headers: ownerAuth,
        body: {
          type: 'dine_in',
          table_id: 'tbl-split-disc',
          items: [
            { product_id: 'prod-hundred', quantity: 1 },
            { product_id: 'prod-hundred', quantity: 1 },
          ],
        },
      });
      const splitDiscOrderId = splitDiscOrder.data.order.id;
      const [spItem1, spItem2] = splitDiscOrder.data.order.items;
      db.prepare("UPDATE order_items SET status = 'served' WHERE order_id = ?").run(
        splitDiscOrderId,
      );
      await api(baseUrl, `/api/orders/${splitDiscOrderId}/discount`, {
        method: 'PATCH',
        headers: ownerAuth,
        body: { discount_type: 'percentage', discount_value: 25 },
      });
      const spSourceBill = await api(baseUrl, '/api/bills/generate', {
        method: 'POST',
        headers: ownerAuth,
        body: { order_id: splitDiscOrderId },
      });
      const spSplit = await api(baseUrl, `/api/bills/${spSourceBill.data.bill.id}/split-check`, {
        method: 'POST',
        headers: ownerAuth,
        body: {
          checks: [
            { label: 'Guest 1', items: [{ order_item_id: spItem1.id, quantity: 1 }] },
            { label: 'Guest 2', items: [{ order_item_id: spItem2.id, quantity: 1 }] },
          ],
        },
      });
      assertEqualOrThrow(spSplit.status, 201, 'Fix 2d: discounted order split into 2 checks');
      const [spBill1] = spSplit.data.bills;
      await api(baseUrl, `/api/bills/${spBill1.id}/payment`, {
        method: 'POST',
        headers: ownerAuth,
        body: { method: 'cash', amount: null },
      });
      const spRefund = await api(baseUrl, '/api/refunds', {
        method: 'POST',
        headers: ownerAuth,
        body: {
          bill_id: spBill1.id,
          order_item_id: spItem1.id,
          method: 'cash',
          approver_id: managerId,
          override_pin: '1234',
        },
      });
      assertEqualOrThrow(
        spRefund.status,
        201,
        'Fix 2d: split-bill discounted item refund succeeds',
      );
      assertEqualOrThrow(
        spRefund.data.refund.amount_cents,
        7500,
        'Fix 2d: split-bill item refund equals net 7500 cents',
      );

      // 2e. Zero-decimal currency (JPY) and three-decimal currency (KWD)
      const prevCountry = (
        db.prepare("SELECT value FROM settings WHERE key = 'country'").get() as any
      )?.value;
      const prevCurrency = (
        db.prepare("SELECT value FROM settings WHERE key = 'currency'").get() as any
      )?.value;
      try {
        // JPY (0 decimals, minorFactor = 1): 3 x 100 - 100 = 200 -> 67, 67, 66
        setTenantRegional(db, 'JP', 'JPY');
        const jpyOrder = await api(baseUrl, '/api/orders', {
          method: 'POST',
          headers: ownerAuth,
          body: {
            type: 'takeaway',
            items: [
              { product_id: 'prod-hundred', quantity: 1 },
              { product_id: 'prod-hundred', quantity: 1 },
              { product_id: 'prod-hundred', quantity: 1 },
            ],
          },
        });
        const jpyOrderId = jpyOrder.data.order.id;
        const [j1, j2, j3] = jpyOrder.data.order.items;
        db.prepare("UPDATE order_items SET status = 'served' WHERE order_id = ?").run(jpyOrderId);
        await api(baseUrl, `/api/orders/${jpyOrderId}/discount`, {
          method: 'PATCH',
          headers: ownerAuth,
          body: { discount_type: 'amount', discount_value: 100 },
        });
        const jpyBill = await api(baseUrl, '/api/bills/generate', {
          method: 'POST',
          headers: ownerAuth,
          body: { order_id: jpyOrderId },
        });
        await api(baseUrl, `/api/bills/${jpyBill.data.bill.id}/payment`, {
          method: 'POST',
          headers: ownerAuth,
          body: { method: 'cash', amount: null },
        });
        const jRef1 = await api(baseUrl, '/api/refunds', {
          method: 'POST',
          headers: ownerAuth,
          body: {
            bill_id: jpyBill.data.bill.id,
            order_item_id: j1.id,
            method: 'cash',
            approver_id: managerId,
            override_pin: '1234',
          },
        });
        const jRef2 = await api(baseUrl, '/api/refunds', {
          method: 'POST',
          headers: ownerAuth,
          body: {
            bill_id: jpyBill.data.bill.id,
            order_item_id: j2.id,
            method: 'cash',
            approver_id: managerId,
            override_pin: '1234',
          },
        });
        const jRef3 = await api(baseUrl, '/api/refunds', {
          method: 'POST',
          headers: ownerAuth,
          body: {
            bill_id: jpyBill.data.bill.id,
            order_item_id: j3.id,
            method: 'cash',
            approver_id: managerId,
            override_pin: '1234',
          },
        });
        assertEqualOrThrow(jRef1.data.refund.amount_cents, 67, 'Fix 2e (JPY): item 1 = 67');
        assertEqualOrThrow(jRef2.data.refund.amount_cents, 67, 'Fix 2e (JPY): item 2 = 67');
        assertEqualOrThrow(jRef3.data.refund.amount_cents, 66, 'Fix 2e (JPY): item 3 = 66');

        // KWD (3 decimals, minorFactor = 1000): 3 x 1.000 - 1.000 = 2.000 -> 667, 667, 666 fils
        setTenantRegional(db, 'KW', 'KWD');
        const kwdOrder = await api(baseUrl, '/api/orders', {
          method: 'POST',
          headers: ownerAuth,
          body: {
            type: 'takeaway',
            items: [
              { product_id: 'prod-one', quantity: 1 },
              { product_id: 'prod-one', quantity: 1 },
              { product_id: 'prod-one', quantity: 1 },
            ],
          },
        });
        const kwdOrderId = kwdOrder.data.order.id;
        const [k1, k2, k3] = kwdOrder.data.order.items;
        db.prepare("UPDATE order_items SET status = 'served' WHERE order_id = ?").run(kwdOrderId);
        await api(baseUrl, `/api/orders/${kwdOrderId}/discount`, {
          method: 'PATCH',
          headers: ownerAuth,
          body: { discount_type: 'amount', discount_value: 1 },
        });
        const kwdBill = await api(baseUrl, '/api/bills/generate', {
          method: 'POST',
          headers: ownerAuth,
          body: { order_id: kwdOrderId },
        });
        await api(baseUrl, `/api/bills/${kwdBill.data.bill.id}/payment`, {
          method: 'POST',
          headers: ownerAuth,
          body: { method: 'cash', amount: null },
        });
        const kRef1 = await api(baseUrl, '/api/refunds', {
          method: 'POST',
          headers: ownerAuth,
          body: {
            bill_id: kwdBill.data.bill.id,
            order_item_id: k1.id,
            method: 'cash',
            approver_id: managerId,
            override_pin: '1234',
          },
        });
        const kRef2 = await api(baseUrl, '/api/refunds', {
          method: 'POST',
          headers: ownerAuth,
          body: {
            bill_id: kwdBill.data.bill.id,
            order_item_id: k2.id,
            method: 'cash',
            approver_id: managerId,
            override_pin: '1234',
          },
        });
        const kRef3 = await api(baseUrl, '/api/refunds', {
          method: 'POST',
          headers: ownerAuth,
          body: {
            bill_id: kwdBill.data.bill.id,
            order_item_id: k3.id,
            method: 'cash',
            approver_id: managerId,
            override_pin: '1234',
          },
        });
        assertEqualOrThrow(kRef1.data.refund.amount_cents, 667, 'Fix 2e (KWD): item 1 = 667 fils');
        assertEqualOrThrow(kRef2.data.refund.amount_cents, 667, 'Fix 2e (KWD): item 2 = 667 fils');
        assertEqualOrThrow(kRef3.data.refund.amount_cents, 666, 'Fix 2e (KWD): item 3 = 666 fils');
      } finally {
        setTenantRegional(db, prevCountry || 'IN', prevCurrency || 'INR');
      }
    }

    // ═══════════════════════════════════════════════════════════════════════
    // FIX 3: Block ordering/appending/replacing with archived or inactive products
    // ═══════════════════════════════════════════════════════════════════════
    console.log(
      '\n─── Fix 3: Block archived/inactive products while preserving historical qty reductions ───',
    );
    {
      // 3a. Create rejected for archived and inactive
      const createArchived = await api(baseUrl, '/api/orders', {
        method: 'POST',
        headers: ownerAuth,
        body: { type: 'takeaway', items: [{ product_id: 'prod-archived', quantity: 1 }] },
      });
      assertEqualOrThrow(
        createArchived.status,
        409,
        'Fix 3: POST /orders rejects archived product',
      );
      assertEqualOrThrow(
        createArchived.data.code,
        'PRODUCT_UNAVAILABLE',
        'Fix 3: archived error code',
      );

      const createInactive = await api(baseUrl, '/api/orders', {
        method: 'POST',
        headers: ownerAuth,
        body: { type: 'takeaway', items: [{ product_id: 'prod-inactive', quantity: 1 }] },
      });
      assertEqualOrThrow(
        createInactive.status,
        409,
        'Fix 3: POST /orders rejects inactive product',
      );
      assertEqualOrThrow(
        createInactive.data.code,
        'PRODUCT_INACTIVE',
        'Fix 3: inactive error code',
      );

      // 3b. Create order with active product that will soon be archived (qty 3 pending + qty 3 preparing)
      const histOrderRes = await api(baseUrl, '/api/orders', {
        method: 'POST',
        headers: ownerAuth,
        body: {
          type: 'takeaway',
          items: [
            { product_id: 'prod-will-archive', quantity: 3 },
            { product_id: 'prod-will-archive', quantity: 3 },
          ],
        },
      });
      assertEqualOrThrow(histOrderRes.status, 201, 'Fix 3: order with active product created');
      const histOrderId = histOrderRes.data.order.id;
      const [pendingItem, startedItem] = histOrderRes.data.order.items;
      db.prepare("UPDATE order_items SET status = 'preparing' WHERE id = ?").run(startedItem.id);

      // 3c. Append rejected for archived and inactive products
      const appendArchived = await api(baseUrl, `/api/orders/${histOrderId}/items`, {
        method: 'POST',
        headers: ownerAuth,
        body: { items: [{ product_id: 'prod-archived', quantity: 1 }] },
      });
      assertEqualOrThrow(appendArchived.status, 409, 'Fix 3: append rejects archived product');

      const appendInactive = await api(baseUrl, `/api/orders/${histOrderId}/items`, {
        method: 'POST',
        headers: ownerAuth,
        body: { items: [{ product_id: 'prod-inactive', quantity: 1 }] },
      });
      assertEqualOrThrow(appendInactive.status, 409, 'Fix 3: append rejects inactive product');

      // 3d. Replacement edit rejected for archived/inactive replacement product
      const replaceArchived = await api(
        baseUrl,
        `/api/orders/${histOrderId}/items/${pendingItem.id}/edit`,
        {
          method: 'PATCH',
          headers: { ...ownerAuth, 'Idempotency-Key': 'fix3-replace-archived' },
          body: {
            expected_edit_version: 0,
            replacement: { product_id: 'prod-archived', quantity: 1 },
          },
        },
      );
      assertEqualOrThrow(
        replaceArchived.status,
        409,
        'Fix 3: replacement edit rejects archived product',
      );

      // Now archive prod-will-archive AFTER the order was placed
      db.prepare('UPDATE products SET deleted_at = ?, is_active = 0 WHERE id = ?').run(
        now(),
        'prod-will-archive',
      );

      // 3e. Increasing quantity on archived product is rejected (adds new sellable units)
      const incArchived = await api(
        baseUrl,
        `/api/orders/${histOrderId}/items/${pendingItem.id}/edit`,
        {
          method: 'PATCH',
          headers: { ...ownerAuth, 'Idempotency-Key': 'fix3-inc-archived' },
          body: { expected_edit_version: 0, quantity: 4 },
        },
      );
      assertEqualOrThrow(
        incArchived.status,
        409,
        'Fix 3: quantity increase on newly archived product is rejected',
      );

      // 3f. Reducing quantity on pending line (preserveStoredSelections) STILL succeeds!
      const decPending = await api(
        baseUrl,
        `/api/orders/${histOrderId}/items/${pendingItem.id}/edit`,
        {
          method: 'PATCH',
          headers: { ...ownerAuth, 'Idempotency-Key': 'fix3-dec-pending-archived' },
          body: { expected_edit_version: 0, quantity: 2 },
        },
      );
      assertEqualOrThrow(
        decPending.status,
        200,
        'Fix 3: historical pending quantity reduction succeeds even after product archived',
      );

      // 3g. Reducing quantity on started line ALSO succeeds!
      const decStarted = await api(
        baseUrl,
        `/api/orders/${histOrderId}/items/${startedItem.id}/edit`,
        {
          method: 'PATCH',
          headers: { ...ownerAuth, 'Idempotency-Key': 'fix3-dec-started-archived' },
          body: { expected_edit_version: 0, quantity: 1 },
        },
      );
      assertEqualOrThrow(
        decStarted.status,
        200,
        'Fix 3: historical started quantity reduction succeeds even after product archived',
      );

      // 3h. Historical order read still succeeds
      const readHist = await api(baseUrl, `/api/orders/${histOrderId}`, { headers: ownerAuth });
      assertEqualOrThrow(readHist.status, 200, 'Fix 3: historical order remains readable');
    }

    // ═══════════════════════════════════════════════════════════════════════
    // FIX 4: Table concurrency, reserved seating, 4 release guards, held-order guard
    // ═══════════════════════════════════════════════════════════════════════
    console.log(
      '\n─── Fix 4: Table concurrency, release guards, and held-order occupancy check ───',
    );
    {
      seedTable(db, 'tbl-conc-1', 101);
      seedTable(db, 'tbl-reserved-1', 102);
      seedTable(db, 'tbl-rel-1', 103);
      seedTable(db, 'tbl-rel-2', 104);
      seedTable(db, 'tbl-rel-3', 105);
      seedTable(db, 'tbl-rel-4', 106);
      seedTable(db, 'tbl-rel-held', 107);
      seedTable(db, 'tbl-held-update', 108);

      // 4a. First dine-in succeeds, second dine-in on same table returns 409 table_occupied
      const firstDineIn = await api(baseUrl, '/api/orders', {
        method: 'POST',
        headers: ownerAuth,
        body: {
          type: 'dine_in',
          table_id: 'tbl-conc-1',
          items: [{ product_id: 'prod-ten', quantity: 1 }],
        },
      });
      assertEqualOrThrow(firstDineIn.status, 201, 'Fix 4a: first dine-in order succeeds');
      const secondDineIn = await api(baseUrl, '/api/orders', {
        method: 'POST',
        headers: ownerAuth,
        body: {
          type: 'dine_in',
          table_id: 'tbl-conc-1',
          items: [{ product_id: 'prod-ten', quantity: 1 }],
        },
      });
      assertEqualOrThrow(
        secondDineIn.status,
        409,
        'Fix 4a: concurrent dine-in on occupied table returns 409',
      );
      assertEqualOrThrow(
        secondDineIn.data.code,
        'table_occupied',
        'Fix 4a: error code is table_occupied',
      );
      assertEqualOrThrow(
        secondDineIn.data.existing_order_id,
        firstDineIn.data.order.id,
        'Fix 4a: response identifies existing_order_id',
      );

      // 4b. Held order on occupied table returns 409 table_occupied and preserves occupied table
      const holdOnOccupied = await api(baseUrl, '/api/held-orders', {
        method: 'POST',
        headers: ownerAuth,
        body: {
          tableId: 'tbl-conc-1',
          items: [
            {
              id: 'line-occ',
              product: { id: 'prod-ten', name: 'Ten Dollar Dish', price: 10 },
              quantity: 1,
              addons: [],
              special_instructions: '',
            },
          ],
        },
      });
      assertEqualOrThrow(
        holdOnOccupied.status,
        409,
        'Fix 4b: POST /held-orders rejects occupied table (409)',
      );
      assertEqualOrThrow(
        holdOnOccupied.data.code,
        'table_occupied',
        'Fix 4b: held-order error code is table_occupied',
      );
      assertEqualOrThrow(
        tableStatus('tbl-conc-1'),
        'occupied',
        'Fix 4b: occupied table status is not overwritten to held',
      );

      // Updating an existing held cart on a held table still succeeds
      const holdCreate = await api(baseUrl, '/api/held-orders', {
        method: 'POST',
        headers: ownerAuth,
        body: {
          tableId: 'tbl-held-update',
          items: [
            {
              id: 'line-h1',
              product: { id: 'prod-ten', name: 'Ten Dollar Dish', price: 10 },
              quantity: 1,
              addons: [],
              special_instructions: '',
            },
          ],
        },
      });
      assertEqualOrThrow(
        holdCreate.status,
        200,
        'Fix 4b: initial hold on available table succeeds',
      );
      const holdUpdate = await api(baseUrl, '/api/held-orders', {
        method: 'POST',
        headers: ownerAuth,
        body: {
          tableId: 'tbl-held-update',
          items: [
            {
              id: 'line-h2',
              product: { id: 'prod-ten', name: 'Ten Dollar Dish', price: 10 },
              quantity: 2,
              addons: [],
              special_instructions: '',
            },
          ],
        },
      });
      assertEqualOrThrow(holdUpdate.status, 200, 'Fix 4b: updating existing held cart succeeds');

      // 4c. Seating a reserved table succeeds
      db.prepare("UPDATE tables SET status = 'reserved' WHERE id = 'tbl-reserved-1'").run();
      const seatReserved = await api(baseUrl, '/api/orders', {
        method: 'POST',
        headers: ownerAuth,
        body: {
          type: 'dine_in',
          table_id: 'tbl-reserved-1',
          items: [{ product_id: 'prod-ten', quantity: 1 }],
        },
      });
      assertEqualOrThrow(seatReserved.status, 201, 'Fix 4c: seating a reserved table succeeds');
      assertEqualOrThrow(
        tableStatus('tbl-reserved-1'),
        'occupied',
        'Fix 4c: reserved table transitions to occupied',
      );

      // Helper to inject a second open sibling order on the same table (simulating legacy data)
      const insertSiblingOpenOrder = (tblId: string, suffix: string) => {
        const res = db
          .prepare(`
            INSERT INTO orders (order_number, table_id, type, status, subtotal, tax_amount, total, created_at, updated_at)
            VALUES (?, ?, 'dine_in', 'pending', 10, 0, 10, ?, ?)
          `)
          .run(`ORD-SIB-${suffix}`, tblId, now(), now());
        return Number(res.lastInsertRowid);
      };

      // 4d-1: Guard on reconcileOrderSettlement (bill payment)
      const rel1Order = await api(baseUrl, '/api/orders', {
        method: 'POST',
        headers: ownerAuth,
        body: {
          type: 'dine_in',
          table_id: 'tbl-rel-1',
          items: [{ product_id: 'prod-ten', quantity: 1 }],
        },
      });
      insertSiblingOpenOrder('tbl-rel-1', '1');
      const rel1Bill = await api(baseUrl, '/api/bills/generate', {
        method: 'POST',
        headers: ownerAuth,
        body: { order_id: rel1Order.data.order.id },
      });
      const rel1Pay = await api(baseUrl, `/api/bills/${rel1Bill.data.bill.id}/payment`, {
        method: 'POST',
        headers: ownerAuth,
        body: { method: 'cash', amount: null },
      });
      assertEqualOrThrow(rel1Pay.status, 200, 'Fix 4d-1: bill settled');
      assertEqualOrThrow(
        tableStatus('tbl-rel-1'),
        'occupied',
        'Fix 4d-1: reconcileOrderSettlement keeps table occupied while another open order exists',
      );

      // 4d-2: Guard on PATCH /orders/:id/status -> completed
      const rel2Order = await api(baseUrl, '/api/orders', {
        method: 'POST',
        headers: ownerAuth,
        body: {
          type: 'dine_in',
          table_id: 'tbl-rel-2',
          items: [{ product_id: 'prod-ten', quantity: 1 }],
        },
      });
      insertSiblingOpenOrder('tbl-rel-2', '2');
      const rel2Complete = await api(baseUrl, `/api/orders/${rel2Order.data.order.id}/status`, {
        method: 'PATCH',
        headers: ownerAuth,
        body: { status: 'completed', override_pin: '1234', approver_id: managerId },
      });
      assertEqualOrThrow(rel2Complete.status, 200, 'Fix 4d-2: order completed via status endpoint');
      assertEqualOrThrow(
        tableStatus('tbl-rel-2'),
        'occupied',
        'Fix 4d-2: status->completed keeps table occupied while another open order exists',
      );

      // 4d-3: Guard on PATCH /orders/:id/status -> cancelled
      const rel3Order = await api(baseUrl, '/api/orders', {
        method: 'POST',
        headers: ownerAuth,
        body: {
          type: 'dine_in',
          table_id: 'tbl-rel-3',
          items: [{ product_id: 'prod-ten', quantity: 1 }],
        },
      });
      insertSiblingOpenOrder('tbl-rel-3', '3');
      const rel3Cancel = await api(baseUrl, `/api/orders/${rel3Order.data.order.id}/status`, {
        method: 'PATCH',
        headers: ownerAuth,
        body: { status: 'cancelled', reason: 'test' },
      });
      assertEqualOrThrow(rel3Cancel.status, 200, 'Fix 4d-3: order cancelled via status endpoint');
      assertEqualOrThrow(
        tableStatus('tbl-rel-3'),
        'occupied',
        'Fix 4d-3: status->cancelled keeps table occupied while another open order exists',
      );

      // 4d-4: Guard on last-item cancel auto-cancelling order
      const rel4Order = await api(baseUrl, '/api/orders', {
        method: 'POST',
        headers: ownerAuth,
        body: {
          type: 'dine_in',
          table_id: 'tbl-rel-4',
          items: [{ product_id: 'prod-ten', quantity: 1 }],
        },
      });
      insertSiblingOpenOrder('tbl-rel-4', '4');
      const rel4ItemCancel = await api(
        baseUrl,
        `/api/orders/${rel4Order.data.order.id}/items/${rel4Order.data.order.items[0].id}/cancel`,
        { method: 'PATCH', headers: ownerAuth, body: {} },
      );
      assertEqualOrThrow(rel4ItemCancel.status, 200, 'Fix 4d-4: last item cancelled');
      assertEqualOrThrow(
        tableStatus('tbl-rel-4'),
        'occupied',
        'Fix 4d-4: last-item auto-cancel keeps table occupied while another open order exists',
      );

      // 4e: Fallback to 'held' when a held_orders row exists and the last active order closes
      const relHeldOrder = await api(baseUrl, '/api/orders', {
        method: 'POST',
        headers: ownerAuth,
        body: {
          type: 'dine_in',
          table_id: 'tbl-rel-held',
          items: [{ product_id: 'prod-ten', quantity: 1 }],
        },
      });
      db.prepare(`
        INSERT INTO held_orders (id, table_id, items, customer_id, guest_count, order_notes, created_at, updated_at)
        VALUES ('ho-fallback', 'tbl-rel-held', '[]', NULL, 1, '', ?, ?)
      `).run(now(), now());
      const relHeldCancel = await api(baseUrl, `/api/orders/${relHeldOrder.data.order.id}/status`, {
        method: 'PATCH',
        headers: ownerAuth,
        body: { status: 'cancelled', reason: 'test held fallback' },
      });
      assertEqualOrThrow(relHeldCancel.status, 200, 'Fix 4e: order cancelled');
      assertEqualOrThrow(
        tableStatus('tbl-rel-held'),
        'held',
        'Fix 4e: table falls back to held when a held_orders row exists',
      );

      // 4f: Sibling table-release path — completeSettledReleasedOrderIfServed
      seedTable(db, 'tbl-rel-auto', 110);
      const autoDineIn = await api(baseUrl, '/api/orders', {
        method: 'POST',
        headers: ownerAuth,
        body: {
          type: 'dine_in',
          table_id: 'tbl-rel-auto',
          items: [{ product_id: 'prod-ten', quantity: 1 }],
        },
      });
      assertEqualOrThrow(autoDineIn.status, 201, 'Fix 4f: dine-in order occupies tbl-rel-auto');
      const autoTakeaway = await api(baseUrl, '/api/orders', {
        method: 'POST',
        headers: ownerAuth,
        body: {
          type: 'takeaway',
          table_id: 'tbl-rel-auto',
          items: [{ product_id: 'prod-ready-made', quantity: 1 }],
        },
      });
      assertEqualOrThrow(
        autoTakeaway.status,
        201,
        'Fix 4f: takeaway order with tbl-rel-auto created',
      );
      const autoBill = await api(baseUrl, '/api/bills/generate', {
        method: 'POST',
        headers: ownerAuth,
        body: { order_id: autoTakeaway.data.order.id },
      });
      db.prepare(
        "UPDATE bills SET payment_status = 'paid', paid_amount = total, balance = 0, updated_at = ? WHERE id = ?",
      ).run(now(), autoBill.data.bill.id);
      const autoCompleted = completeSettledReleasedOrderIfServed(db, autoTakeaway.data.order.id);
      assertEqualOrThrow(autoCompleted, true, 'Fix 4f: settled takeaway order auto-completed');
      assertEqualOrThrow(
        tableStatus('tbl-rel-auto'),
        'occupied',
        'Fix 4f: completeSettledReleasedOrderIfServed keeps table occupied while dine-in order remains open',
      );

      // 4g: Sibling table-release path — POST /api/tables/:id/move-order
      seedTable(db, 'tbl-move-src-occ', 111);
      seedTable(db, 'tbl-move-dst-1', 112);
      const moveFirst = await api(baseUrl, '/api/orders', {
        method: 'POST',
        headers: ownerAuth,
        body: {
          type: 'dine_in',
          table_id: 'tbl-move-src-occ',
          items: [{ product_id: 'prod-ten', quantity: 1 }],
        },
      });
      assertEqualOrThrow(moveFirst.status, 201, 'Fix 4g: first order created on tbl-move-src-occ');
      db.prepare(`
        INSERT INTO orders (order_number, table_id, user_id, type, status, subtotal, total, created_at, updated_at)
        VALUES ('ORD-MOVE-SECOND', 'tbl-move-src-occ', ?, 'dine_in', 'pending', 10, 10, ?, ?)
      `).run(ownerId, now(), now());
      const moveResOcc = await api(baseUrl, '/api/tables/tbl-move-src-occ/move-order', {
        method: 'POST',
        headers: ownerAuth,
        body: { target_table_id: 'tbl-move-dst-1', order_id: moveFirst.data.order.id },
      });
      assertEqualOrThrow(moveResOcc.status, 200, 'Fix 4g: move-order succeeded');
      assertEqualOrThrow(
        tableStatus('tbl-move-src-occ'),
        'occupied',
        'Fix 4g: move-order keeps source table occupied when another active order remains',
      );
      assertEqualOrThrow(
        tableStatus('tbl-move-dst-1'),
        'occupied',
        'Fix 4g: move-order marks target table occupied',
      );

      seedTable(db, 'tbl-move-src-held', 113);
      seedTable(db, 'tbl-move-dst-2', 114);
      const moveHeldOrder = await api(baseUrl, '/api/orders', {
        method: 'POST',
        headers: ownerAuth,
        body: {
          type: 'dine_in',
          table_id: 'tbl-move-src-held',
          items: [{ product_id: 'prod-ten', quantity: 1 }],
        },
      });
      db.prepare(`
        INSERT INTO held_orders (id, table_id, items, customer_id, guest_count, order_notes, created_at, updated_at)
        VALUES ('ho-move-fallback', 'tbl-move-src-held', '[]', NULL, 1, '', ?, ?)
      `).run(now(), now());
      const moveResHeld = await api(baseUrl, '/api/tables/tbl-move-src-held/move-order', {
        method: 'POST',
        headers: ownerAuth,
        body: { target_table_id: 'tbl-move-dst-2', order_id: moveHeldOrder.data.order.id },
      });
      assertEqualOrThrow(moveResHeld.status, 200, 'Fix 4g: move-order with held cart succeeded');
      assertEqualOrThrow(
        tableStatus('tbl-move-src-held'),
        'held',
        'Fix 4g: move-order falls back to held when source table has a held cart',
      );
    }

    // ═══════════════════════════════════════════════════════════════════════
    // FIX 5: Reject deleted, archived, or anonymized table_id and customer_id
    // ═══════════════════════════════════════════════════════════════════════
    console.log(
      '\n─── Fix 5: Live writers reject deleted/archived/anonymized table and customer refs ───',
    );
    {
      seedTable(db, 'tbl-active-5', 201);
      seedTable(db, 'tbl-inactive-5', 202);
      db.prepare("UPDATE tables SET is_active = 0 WHERE id = 'tbl-inactive-5'").run();
      seedTable(db, 'tbl-res-anon', 203);

      db.prepare(`
        INSERT INTO customers (id, name, phone, is_active, anonymized_at, created_at, updated_at)
        VALUES ('cust-active-5', 'Active Guest', '+919900001001', 1, NULL, ?, ?)
      `).run(now(), now());
      db.prepare(`
        INSERT INTO customers (id, name, phone, is_active, anonymized_at, created_at, updated_at)
        VALUES ('cust-inactive-5', 'Archived Guest', '+919900001002', 0, NULL, ?, ?)
      `).run(now(), now());
      db.prepare(`
        INSERT INTO customers (id, name, phone, is_active, anonymized_at, created_at, updated_at)
        VALUES ('cust-anon-5', 'Deleted Guest', NULL, 1, ?, ?, ?)
      `).run(now(), now(), now());

      // 5a. POST /api/orders rejects deleted or inactive table_id (409)
      const missingTblOrder = await api(baseUrl, '/api/orders', {
        method: 'POST',
        headers: ownerAuth,
        body: {
          type: 'dine_in',
          table_id: 'tbl-does-not-exist',
          items: [{ product_id: 'prod-ten', quantity: 1 }],
        },
      });
      assertEqualOrThrow(
        missingTblOrder.status,
        409,
        'Fix 5a: POST /orders rejects deleted table_id (409)',
      );
      assertEqualOrThrow(
        missingTblOrder.data.code,
        'table_unavailable',
        'Fix 5a: error code is table_unavailable',
      );

      const inactiveTblOrder = await api(baseUrl, '/api/orders', {
        method: 'POST',
        headers: ownerAuth,
        body: {
          type: 'dine_in',
          table_id: 'tbl-inactive-5',
          items: [{ product_id: 'prod-ten', quantity: 1 }],
        },
      });
      assertEqualOrThrow(
        inactiveTblOrder.status,
        409,
        'Fix 5a: POST /orders rejects inactive table_id (409)',
      );

      // 5b. POST /api/orders rejects deleted, inactive, or anonymized customer_id (409)
      for (const [label, custId] of [
        ['deleted', 'cust-missing-5'],
        ['inactive', 'cust-inactive-5'],
        ['anonymized', 'cust-anon-5'],
      ]) {
        const badCustRes = await api(baseUrl, '/api/orders', {
          method: 'POST',
          headers: ownerAuth,
          body: {
            type: 'takeaway',
            customer_id: custId,
            items: [{ product_id: 'prod-ten', quantity: 1 }],
          },
        });
        assertEqualOrThrow(
          badCustRes.status,
          409,
          `Fix 5b: POST /orders rejects ${label} customer_id (409)`,
        );
        assertEqualOrThrow(
          badCustRes.data.code,
          'customer_unavailable',
          `Fix 5b: ${label} customer code`,
        );
      }

      // 5c. Reserved table whose reservation_customer_id is anonymized drops inherited customer to null
      db.prepare(
        "UPDATE tables SET status = 'reserved', reservation_customer_id = 'cust-anon-5' WHERE id = 'tbl-res-anon'",
      ).run();
      const seatAnonRes = await api(baseUrl, '/api/orders', {
        method: 'POST',
        headers: ownerAuth,
        body: {
          type: 'dine_in',
          table_id: 'tbl-res-anon',
          items: [{ product_id: 'prod-ten', quantity: 1 }],
        },
      });
      assertEqualOrThrow(
        seatAnonRes.status,
        201,
        'Fix 5c: seating reserved table with anonymized reservation_customer_id still succeeds',
      );
      assertEqualOrThrow(
        seatAnonRes.data.order.customer_id,
        null,
        'Fix 5c: anonymized reservation_customer_id is dropped to null instead of attached',
      );

      // 5d. POST /api/held-orders rejects deleted/inactive table_id and deleted/inactive/anonymized customerId
      const heldItem = [
        {
          id: 'held-5',
          product: { id: 'prod-ten', name: 'Ten Dollar Dish', price: 10 },
          quantity: 1,
          addons: [],
          special_instructions: '',
        },
      ];
      for (const [label, tblId] of [
        ['deleted', 'tbl-missing-5'],
        ['inactive', 'tbl-inactive-5'],
      ]) {
        const res = await api(baseUrl, '/api/held-orders', {
          method: 'POST',
          headers: ownerAuth,
          body: { tableId: tblId, items: heldItem },
        });
        assertEqualOrThrow(
          res.status,
          409,
          `Fix 5d: POST /held-orders rejects ${label} tableId (409)`,
        );
      }
      for (const [label, custId] of [
        ['deleted', 'cust-missing-5'],
        ['inactive', 'cust-inactive-5'],
        ['anonymized', 'cust-anon-5'],
      ]) {
        const res = await api(baseUrl, '/api/held-orders', {
          method: 'POST',
          headers: ownerAuth,
          body: { tableId: 'tbl-active-5', customerId: custId, items: heldItem },
        });
        assertEqualOrThrow(
          res.status,
          409,
          `Fix 5d: POST /held-orders rejects ${label} customerId (409)`,
        );
      }

      // 5e. PATCH /api/orders/:id/customer rejects deleted, inactive, or anonymized customer_id
      const custOrderRes = await api(baseUrl, '/api/orders', {
        method: 'POST',
        headers: ownerAuth,
        body: {
          type: 'takeaway',
          customer_id: 'cust-active-5',
          items: [{ product_id: 'prod-ten', quantity: 1 }],
        },
      });
      assertEqualOrThrow(custOrderRes.status, 201, 'Fix 5e: order created with active customer');
      const custOrderId = custOrderRes.data.order.id;

      for (const [label, custId] of [
        ['deleted', 'cust-missing-5'],
        ['inactive', 'cust-inactive-5'],
        ['anonymized', 'cust-anon-5'],
      ]) {
        const patchRes = await api(baseUrl, `/api/orders/${custOrderId}/customer`, {
          method: 'PATCH',
          headers: ownerAuth,
          body: { customer_id: custId },
        });
        assertEqualOrThrow(
          patchRes.status,
          404,
          `Fix 5e: PATCH /orders/:id/customer rejects ${label} customer_id (404)`,
        );
      }

      // 5f. Already-attached customer later anonymized does NOT block bill settlement
      db.prepare('UPDATE customers SET anonymized_at = ? WHERE id = ?').run(now(), 'cust-active-5');
      const histBill = await api(baseUrl, '/api/bills/generate', {
        method: 'POST',
        headers: ownerAuth,
        body: { order_id: custOrderId },
      });
      const histPay = await api(baseUrl, `/api/bills/${histBill.data.bill.id}/payment`, {
        method: 'POST',
        headers: ownerAuth,
        body: { method: 'cash', amount: null },
      });
      assertEqualOrThrow(
        histPay.status,
        200,
        'Fix 5f: paying a bill on an order with a subsequently anonymized customer still succeeds',
      );

      // 5g. Whitespace-only table_id and customer_id normalize to null and allow reserved-customer inheritance
      const wsTakeaway = await api(baseUrl, '/api/orders', {
        method: 'POST',
        headers: ownerAuth,
        body: {
          type: 'takeaway',
          table_id: '   ',
          customer_id: '   ',
          items: [{ product_id: 'prod-ten', quantity: 1 }],
        },
      });
      assertEqualOrThrow(
        wsTakeaway.status,
        201,
        'Fix 5g: takeaway order with whitespace-only table_id and customer_id succeeds',
      );
      assertEqualOrThrow(
        wsTakeaway.data.order.table_id,
        null,
        'Fix 5g: whitespace-only table_id is stored as null',
      );
      assertEqualOrThrow(
        wsTakeaway.data.order.customer_id,
        null,
        'Fix 5g: whitespace-only customer_id is stored as null',
      );

      seedTable(db, 'tbl-res-ws', 204);
      db.prepare(`
        INSERT INTO customers (id, name, phone, is_active, anonymized_at, created_at, updated_at)
        VALUES ('cust-res-ws', 'Reserved Guest', '+919900001009', 1, NULL, ?, ?)
      `).run(now(), now());
      db.prepare(
        "UPDATE tables SET status = 'reserved', reservation_customer_id = 'cust-res-ws' WHERE id = 'tbl-res-ws'",
      ).run();
      const wsReserved = await api(baseUrl, '/api/orders', {
        method: 'POST',
        headers: ownerAuth,
        body: {
          type: 'dine_in',
          table_id: 'tbl-res-ws',
          customer_id: '   ',
          items: [{ product_id: 'prod-ten', quantity: 1 }],
        },
      });
      assertEqualOrThrow(
        wsReserved.status,
        201,
        'Fix 5g: reserved table dine-in order with whitespace-only customer_id succeeds',
      );
      assertEqualOrThrow(
        wsReserved.data.order.customer_id,
        'cust-res-ws',
        'Fix 5g: whitespace-only customer_id inherits active reserved table customer',
      );
    }

    console.log('\n✅ All orders/refunds/tables hardening regression tests passed');
  } finally {
    server.close();
    closeDatabase();
    fs.rmSync(testDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error('❌ Hardening regression test failed:', err);
  try {
    closeDatabase();
  } catch {}
  try {
    fs.rmSync(testDir, { recursive: true, force: true });
  } catch {}
  process.exit(1);
});
