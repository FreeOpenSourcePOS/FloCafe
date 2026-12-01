/**
 * Regression suite for served-item voids, discounted item-level refunds,
 * product availability guards, table concurrency, and stale reference rejection.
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
  installAndActivateTestTaxPack,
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
const { getRefundableBalance } = require('../main/services/refund');
const { heldOrderRoutes } = require('../main/routes/held-orders');
const { tableRoutes } = require('../main/routes/tables');
const dualRatePackData = require('./fixtures/synthetic-dual-rate-pack.json');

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

  // Add-on + recipe supply for served-void stock non-restoration assertions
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
    // Served item cancellation takes the void path uniformly
    console.log('\n─── Served item cancellation takes void path uniformly ───');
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
      assertEqualOrThrow(orderRes.status, 201, 'order created with kitchen + ready-made items');
      const orderId = orderRes.data.order.id;
      const kitchenItem = orderRes.data.order.items.find(
        (i: any) => i.product_id === 'prod-kitchen',
      );
      const readyMadeItem = orderRes.data.order.items.find(
        (i: any) => i.product_id === 'prod-ready-made',
      );
      assertEqualOrThrow(readyMadeItem.status, 'served', 'ready-made item starts as served');
      assertEqualOrThrow(
        productStock('prod-kitchen'),
        prodBefore - 1,
        'kitchen product stock deducted',
      );
      assertEqualOrThrow(addonStock('addon-cheese'), addonBefore - 1, 'add-on stock deducted');
      assertEqualOrThrow(supplyStock('sup-beef'), supBefore - 150, 'recipe supply stock deducted');

      // Mark kitchen item as served
      db.prepare("UPDATE order_items SET status = 'served' WHERE id = ?").run(kitchenItem.id);

      // 1a. Cancelling served kitchen item WITHOUT PIN fails with 400
      const noPinRes = await api(baseUrl, `/api/orders/${orderId}/items/${kitchenItem.id}/cancel`, {
        method: 'PATCH',
        headers: ownerAuth,
        body: {},
      });
      assertEqualOrThrow(noPinRes.status, 400, 'served item cancel without PIN rejected (400)');
      assertEqualOrThrow(
        (db.prepare('SELECT status FROM order_items WHERE id = ?').get(kitchenItem.id) as any)
          .status,
        'served',
        'served item remains served after missing-PIN rejection',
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
        'cashier with valid manager PIN can void a served item',
      );
      assertEqualOrThrow(
        (db.prepare('SELECT status FROM order_items WHERE id = ?').get(kitchenItem.id) as any)
          .status,
        'voided',
        'served item status becomes voided',
      );
      const voidAdj = db
        .prepare(
          "SELECT * FROM order_items WHERE order_id = ? AND status = 'void_adjustment' AND product_id = 'prod-kitchen'",
        )
        .get(orderId) as any;
      assertOrThrow(Boolean(voidAdj), 'negative void_adjustment row created for served item');
      assertEqualOrThrow(
        voidAdj.total,
        -kitchenItem.total,
        'void_adjustment mirrors negative total',
      );
      const voidAudit = db
        .prepare(
          "SELECT * FROM order_audit_log WHERE order_item_id = ? AND action = 'item_voided' ORDER BY id DESC LIMIT 1",
        )
        .get(kitchenItem.id) as any;
      assertOrThrow(Boolean(voidAudit), 'item_voided audit logged for served item');
      assertEqualOrThrow(
        JSON.parse(voidAudit.details_json).approved_by,
        managerId,
        'item_voided audit captures approving manager',
      );
      assertEqualOrThrow(
        productStock('prod-kitchen'),
        prodBefore - 1,
        'served item void does NOT restore product stock',
      );
      assertEqualOrThrow(
        addonStock('addon-cheese'),
        addonBefore - 1,
        'served item void does NOT restore add-on stock',
      );
      assertEqualOrThrow(
        supplyStock('sup-beef'),
        supBefore - 150,
        'served item void does NOT restore recipe supply stock',
      );

      // 1c. Ready-made (requires_kitchen=0) item also requires PIN and does NOT restore stock
      const rmStockAfterOrder = productStock('prod-ready-made');
      const rmNoPin = await api(
        baseUrl,
        `/api/orders/${orderId}/items/${readyMadeItem.id}/cancel`,
        { method: 'PATCH', headers: managerAuth, body: {} },
      );
      assertEqualOrThrow(rmNoPin.status, 400, 'ready-made served item requires manager PIN');
      const rmVoid = await api(baseUrl, `/api/orders/${orderId}/items/${readyMadeItem.id}/cancel`, {
        method: 'PATCH',
        headers: cashier.authHeader,
        body: { override_pin: '1234', approver_id: managerId },
      });
      assertEqualOrThrow(rmVoid.status, 200, 'ready-made served item voids with manager PIN');
      assertEqualOrThrow(
        (db.prepare('SELECT status FROM order_items WHERE id = ?').get(readyMadeItem.id) as any)
          .status,
        'voided',
        'ready-made served item transitions to voided',
      );
      assertEqualOrThrow(
        productStock('prod-ready-made'),
        rmStockAfterOrder,
        'ready-made served item void does NOT restore stock',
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
      assertEqualOrThrow(scheduledRes.status, 201, 'scheduled order created');
      const scheduledOrderId = scheduledRes.data.order.id;
      const scheduledReadyMade = scheduledRes.data.order.items.find(
        (i: any) => i.product_id === 'prod-ready-made',
      );
      assertEqualOrThrow(
        scheduledReadyMade.status,
        'served',
        'ready-made item on unreleased scheduled order starts with served status',
      );
      assertEqualOrThrow(
        productStock('prod-ready-made'),
        rmStockBeforeScheduled,
        'unreleased scheduled order does not deduct stock',
      );

      const schedCancelRes = await api(
        baseUrl,
        `/api/orders/${scheduledOrderId}/items/${scheduledReadyMade.id}/cancel`,
        { method: 'PATCH', headers: ownerAuth, body: {} },
      );
      assertEqualOrThrow(
        schedCancelRes.status,
        200,
        'cancelling ready-made item on unreleased scheduled order succeeds without PIN',
      );
      assertEqualOrThrow(
        (
          db
            .prepare('SELECT status FROM order_items WHERE id = ?')
            .get(scheduledReadyMade.id) as any
        ).status,
        'cancelled',
        'unreleased ready-made item transitions to cancelled rather than voided',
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
        'cancelling unreleased ready-made item does not create a void_adjustment line',
      );
      assertEqualOrThrow(
        productStock('prod-ready-made'),
        rmStockBeforeScheduled,
        'cancelling unreleased ready-made item does not alter undeducted stock',
      );
    }
    // Item-level refunds allocate order-level discounts in minor units
    console.log('\n─── Item-level refunds allocate order/bill discounts in minor units ───');
    {
      // 2a. 1-item discounted order ($100 - $20 discount = $80 paid)
      const oneItemOrder = await api(baseUrl, '/api/orders', {
        method: 'POST',
        headers: ownerAuth,
        body: { type: 'takeaway', items: [{ product_id: 'prod-hundred', quantity: 1 }] },
      });
      assertEqualOrThrow(oneItemOrder.status, 201, '1-item order created');
      const oneOrderId = oneItemOrder.data.order.id;
      const oneItemId = oneItemOrder.data.order.items[0].id;
      db.prepare("UPDATE order_items SET status = 'served' WHERE id = ?").run(oneItemId);
      const oneDisc = await api(baseUrl, `/api/orders/${oneOrderId}/discount`, {
        method: 'PATCH',
        headers: ownerAuth,
        body: { discount_type: 'amount', discount_value: 20 },
      });
      assertEqualOrThrow(oneDisc.status, 200, '$20 order discount applied');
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
      assertEqualOrThrow(onePay.status, 200, 'discounted bill paid ($80)');
      const billDetails = await api(baseUrl, `/api/bills/${oneBill.data.bill.id}`, {
        headers: ownerAuth,
      });
      assertEqualOrThrow(
        billDetails.data.bill.order.items[0].refundable_amount_cents,
        8000,
        'GET /bills/:id reports net refundable_amount_cents = 8000',
      );
      assertEqualOrThrow(
        billDetails.data.bill.order.items[0].refundable_amount,
        80,
        'GET /bills/:id reports net refundable_amount = 80',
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
      assertEqualOrThrow(oneRefund.status, 201, '1-item discounted order refund succeeds');
      assertEqualOrThrow(
        oneRefund.data.refund.amount_cents,
        8000,
        'refunded amount equals net paid 8000 minor units',
      );
      assertEqualOrThrow(
        oneRefund.data.bill.payment_status,
        'refunded',
        'bill becomes fully refunded',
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
      assertEqualOrThrow(r3.status, 201, 'item 3 refund succeeds first');
      assertEqualOrThrow(r3.data.refund.amount_cents, 666, 'item 3 gets deterministic 666 cents');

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
      assertEqualOrThrow(r1.status, 201, 'item 1 refund succeeds second');
      assertEqualOrThrow(r1.data.refund.amount_cents, 667, 'item 1 gets deterministic 667 cents');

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
      assertEqualOrThrow(r2.status, 201, 'item 2 refund succeeds third');
      assertEqualOrThrow(r2.data.refund.amount_cents, 667, 'item 2 gets deterministic 667 cents');
      assertEqualOrThrow(
        r3.data.refund.amount_cents + r1.data.refund.amount_cents + r2.data.refund.amount_cents,
        2000,
        'sum of all item allocations equals exact net bill total (2000)',
      );
      assertEqualOrThrow(
        r2.data.bill.payment_status,
        'refunded',
        'bill becomes fully refunded after all items refunded',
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
      assertEqualOrThrow(delRef1.status, 201, 'discounted delivery item 1 refunded');
      assertEqualOrThrow(
        delRef1.data.refund.amount_cents,
        8000,
        'delivery charge excluded — item 1 refunds 8000 cents, not 9000',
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
      assertEqualOrThrow(partialRef.status, 201, 'partial bill refund of 50 accepted');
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
        'item refund exceeding remaining balance after partial refund is rejected (no Math.min)',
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
      assertEqualOrThrow(spSplit.status, 201, 'discounted order split into 2 checks');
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
      assertEqualOrThrow(spRefund.status, 201, 'split-bill discounted item refund succeeds');
      assertEqualOrThrow(
        spRefund.data.refund.amount_cents,
        7500,
        'split-bill item refund equals net 7500 cents',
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
        assertEqualOrThrow(jRef1.data.refund.amount_cents, 67, 'JPY: item 1 = 67');
        assertEqualOrThrow(jRef2.data.refund.amount_cents, 67, 'JPY: item 2 = 67');
        assertEqualOrThrow(jRef3.data.refund.amount_cents, 66, 'JPY: item 3 = 66');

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
        assertEqualOrThrow(kRef1.data.refund.amount_cents, 667, 'KWD: item 1 = 667 fils');
        assertEqualOrThrow(kRef2.data.refund.amount_cents, 667, 'KWD: item 2 = 667 fils');
        assertEqualOrThrow(kRef3.data.refund.amount_cents, 666, 'KWD: item 3 = 666 fils');
      } finally {
        setTenantRegional(db, prevCountry || 'IN', prevCurrency || 'INR');
      }

      // Taxed charges with both exclusive and inclusive item taxes, plus legacy/null tax_snapshot
      const prevTaxesEnabled = (
        db.prepare("SELECT value FROM settings WHERE key = 'taxes_enabled'").get() as any
      )?.value;
      const testTaxPack = {
        ...dualRatePackData,
        id: 'test-hardening-in-pack',
        publisher: 'FreeOpenSourcePOS',
        country: prevCountry || 'IN',
        currency: prevCurrency || 'INR',
      };
      installAndActivateTestTaxPack(db, testTaxPack);
      db.prepare(`
        INSERT INTO tax_overrides (id, pack_version_id, entity_type, entity_id, field_name, value_json, created_at, updated_at)
        SELECT 'ovr-hardening-pkg', pack.active_version_id, 'packaging', NULL, 'tax_category_id', '"standard"', datetime('now'), datetime('now')
        FROM country_packs AS pack WHERE pack.id = 'test-hardening-in-pack'
        ON CONFLICT(id) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at
      `).run();
      db.prepare(
        "INSERT INTO settings (key, value, updated_at) VALUES ('taxes_enabled', 'true', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
      ).run(now());
      seedProduct(db, 'prod-tax-excl-100', 'cat-hardening', 'Exclusive Tax Dish A', 100, {
        tax_category_id: 'standard',
        tax_behavior: 'exclusive',
      });
      seedProduct(db, 'prod-tax-excl-200', 'cat-hardening', 'Exclusive Tax Dish B', 200, {
        tax_category_id: 'standard',
        tax_behavior: 'exclusive',
      });
      seedProduct(db, 'prod-tax-incl-100', 'cat-hardening', 'Inclusive Tax Dish A', 100, {
        tax_category_id: 'standard',
        tax_behavior: 'inclusive',
      });
      seedProduct(db, 'prod-tax-incl-200', 'cat-hardening', 'Inclusive Tax Dish B', 200, {
        tax_category_id: 'standard',
        tax_behavior: 'inclusive',
      });

      try {
        // Exclusive item taxes (5%) + taxed packaging charge (100 + 5 = 105) + 10% order discount (30):
        // Net items = 270 + 13.50 = 283.50 (94.50 + 189.00); total paid = 388.50; reserved for charge = 105.00.
        const exclOrder = await api(baseUrl, '/api/orders', {
          method: 'POST',
          headers: ownerAuth,
          body: {
            type: 'takeaway',
            packaging_charge: 100,
            items: [
              { product_id: 'prod-tax-excl-100', quantity: 1 },
              { product_id: 'prod-tax-excl-200', quantity: 1 },
            ],
          },
        });
        assertEqualOrThrow(exclOrder.status, 201, 'taxed exclusive-item order created');
        const exclOrderId = exclOrder.data.order.id;
        const [exclItemA, exclItemB] = exclOrder.data.order.items;
        db.prepare("UPDATE order_items SET status = 'served' WHERE order_id = ?").run(exclOrderId);
        await api(baseUrl, `/api/orders/${exclOrderId}/discount`, {
          method: 'PATCH',
          headers: ownerAuth,
          body: { discount_type: 'amount', discount_value: 30 },
        });
        const exclBill = await api(baseUrl, '/api/bills/generate', {
          method: 'POST',
          headers: ownerAuth,
          body: { order_id: exclOrderId },
        });
        const exclBillId = exclBill.data.bill.id;
        await api(baseUrl, `/api/bills/${exclBillId}/payment`, {
          method: 'POST',
          headers: ownerAuth,
          body: { method: 'cash', amount: null },
        });
        const exclBillRead = await api(baseUrl, `/api/bills/${exclBillId}`, { headers: ownerAuth });
        assertEqualOrThrow(
          exclBillRead.data.bill.total,
          388.5,
          'exclusive items + taxed packaging bill total is 388.50',
        );
        assertEqualOrThrow(
          exclBillRead.data.bill.order.items[0].refundable_amount_cents,
          9450,
          'exclusive item A allocates 9450 minor units (excluding packaging + tax)',
        );
        assertEqualOrThrow(
          exclBillRead.data.bill.order.items[1].refundable_amount_cents,
          18900,
          'exclusive item B allocates 18900 minor units (excluding packaging + tax)',
        );
        const exclRefA = await api(baseUrl, '/api/refunds', {
          method: 'POST',
          headers: ownerAuth,
          body: {
            bill_id: exclBillId,
            order_item_id: exclItemA.id,
            method: 'cash',
            approver_id: managerId,
            override_pin: '1234',
          },
        });
        const exclRefB = await api(baseUrl, '/api/refunds', {
          method: 'POST',
          headers: ownerAuth,
          body: {
            bill_id: exclBillId,
            order_item_id: exclItemB.id,
            method: 'cash',
            approver_id: managerId,
            override_pin: '1234',
          },
        });
        assertEqualOrThrow(
          exclRefA.data.refund.amount_cents,
          9450,
          'exclusive item A refunds 9450',
        );
        assertEqualOrThrow(
          exclRefB.data.refund.amount_cents,
          18900,
          'exclusive item B refunds 18900',
        );
        assertEqualOrThrow(
          getRefundableBalance(db, exclBillId).refundableCents,
          10500,
          'remaining refundable balance (10500) is preserved for packaging charge plus its exclusive tax',
        );

        // Inclusive item taxes (5% included) + taxed packaging charge (100 + 5 = 105) + 10% order discount (30):
        // Net items = 270.00 (90.00 + 180.00); total paid = 375.00; reserved for charge = 105.00.
        const inclOrder = await api(baseUrl, '/api/orders', {
          method: 'POST',
          headers: ownerAuth,
          body: {
            type: 'takeaway',
            packaging_charge: 100,
            items: [
              { product_id: 'prod-tax-incl-100', quantity: 1 },
              { product_id: 'prod-tax-incl-200', quantity: 1 },
            ],
          },
        });
        assertEqualOrThrow(inclOrder.status, 201, 'taxed inclusive-item order created');
        const inclOrderId = inclOrder.data.order.id;
        const [inclItemA, inclItemB] = inclOrder.data.order.items;
        db.prepare("UPDATE order_items SET status = 'served' WHERE order_id = ?").run(inclOrderId);
        await api(baseUrl, `/api/orders/${inclOrderId}/discount`, {
          method: 'PATCH',
          headers: ownerAuth,
          body: { discount_type: 'amount', discount_value: 30 },
        });
        const inclBill = await api(baseUrl, '/api/bills/generate', {
          method: 'POST',
          headers: ownerAuth,
          body: { order_id: inclOrderId },
        });
        const inclBillId = inclBill.data.bill.id;
        await api(baseUrl, `/api/bills/${inclBillId}/payment`, {
          method: 'POST',
          headers: ownerAuth,
          body: { method: 'cash', amount: null },
        });
        const inclRefA = await api(baseUrl, '/api/refunds', {
          method: 'POST',
          headers: ownerAuth,
          body: {
            bill_id: inclBillId,
            order_item_id: inclItemA.id,
            method: 'cash',
            approver_id: managerId,
            override_pin: '1234',
          },
        });
        const inclRefB = await api(baseUrl, '/api/refunds', {
          method: 'POST',
          headers: ownerAuth,
          body: {
            bill_id: inclBillId,
            order_item_id: inclItemB.id,
            method: 'cash',
            approver_id: managerId,
            override_pin: '1234',
          },
        });
        assertEqualOrThrow(
          inclRefA.data.refund.amount_cents,
          9000,
          'inclusive item A refunds 9000',
        );
        assertEqualOrThrow(
          inclRefB.data.refund.amount_cents,
          18000,
          'inclusive item B refunds 18000',
        );
        assertEqualOrThrow(
          getRefundableBalance(db, inclBillId).refundableCents,
          10500,
          'inclusive-item bill preserves remaining 10500 balance for packaging charge plus its exclusive tax',
        );

        // Legacy/null tax_snapshot AND item-only snapshot without chargeKind must NOT leak charge exclusive tax
        for (const [label, snapshotValue] of [
          ['null tax_snapshot', null],
          ['legacy snapshot without chargeKind', JSON.stringify([{ lines: [] }])],
        ] as const) {
          const legacyOrder = await api(baseUrl, '/api/orders', {
            method: 'POST',
            headers: ownerAuth,
            body: {
              type: 'takeaway',
              packaging_charge: 100,
              items: [
                { product_id: 'prod-tax-excl-100', quantity: 1 },
                { product_id: 'prod-tax-excl-200', quantity: 1 },
              ],
            },
          });
          const legacyOrderId = legacyOrder.data.order.id;
          const [legItemA, legItemB] = legacyOrder.data.order.items;
          db.prepare("UPDATE order_items SET status = 'served' WHERE order_id = ?").run(
            legacyOrderId,
          );
          await api(baseUrl, `/api/orders/${legacyOrderId}/discount`, {
            method: 'PATCH',
            headers: ownerAuth,
            body: { discount_type: 'amount', discount_value: 30 },
          });
          const legacyBill = await api(baseUrl, '/api/bills/generate', {
            method: 'POST',
            headers: ownerAuth,
            body: { order_id: legacyOrderId },
          });
          const legacyBillId = legacyBill.data.bill.id;
          await api(baseUrl, `/api/bills/${legacyBillId}/payment`, {
            method: 'POST',
            headers: ownerAuth,
            body: { method: 'cash', amount: null },
          });
          db.prepare('UPDATE bills SET tax_snapshot = ? WHERE id = ?').run(
            snapshotValue,
            legacyBillId,
          );
          const legRefA = await api(baseUrl, '/api/refunds', {
            method: 'POST',
            headers: ownerAuth,
            body: {
              bill_id: legacyBillId,
              order_item_id: legItemA.id,
              method: 'cash',
              approver_id: managerId,
              override_pin: '1234',
            },
          });
          const legRefB = await api(baseUrl, '/api/refunds', {
            method: 'POST',
            headers: ownerAuth,
            body: {
              bill_id: legacyBillId,
              order_item_id: legItemB.id,
              method: 'cash',
              approver_id: managerId,
              override_pin: '1234',
            },
          });
          assertEqualOrThrow(
            legRefA.data.refund.amount_cents,
            9450,
            `${label}: item A refunds exact 9450 without charge-tax leak`,
          );
          assertEqualOrThrow(
            legRefB.data.refund.amount_cents,
            18900,
            `${label}: item B refunds exact 18900 without charge-tax leak`,
          );
          assertEqualOrThrow(
            getRefundableBalance(db, legacyBillId).refundableCents,
            10500,
            `${label}: remaining balance preserves 10500 for packaging charge plus its exclusive tax`,
          );
        }

        // Discounted exclusive-tax bill with untaxed delivery under document-scope tax rounding
        // ($1.06 item at 5% exclusive tax, $0.16 discount -> $0.90 net + $0.05 doc-rounded tax = $0.95; $5.00 untaxed delivery -> $5.95 total)
        seedProduct(db, 'prod-tax-excl-106', 'cat-hardening', 'Exclusive Tax Dish 1.06', 1.06, {
          tax_category_id: 'standard',
          tax_behavior: 'exclusive',
        });
        const docRoundOrder = await api(baseUrl, '/api/orders', {
          method: 'POST',
          headers: ownerAuth,
          body: {
            type: 'delivery',
            delivery_address: '101 Rounding Lane',
            delivery_charge: 5,
            items: [{ product_id: 'prod-tax-excl-106', quantity: 1 }],
          },
        });
        assertEqualOrThrow(
          docRoundOrder.status,
          201,
          'document-rounded untaxed-delivery order created',
        );
        const docRoundOrderId = docRoundOrder.data.order.id;
        const [docRoundItem] = docRoundOrder.data.order.items;
        db.prepare("UPDATE order_items SET status = 'served' WHERE order_id = ?").run(
          docRoundOrderId,
        );
        await api(baseUrl, `/api/orders/${docRoundOrderId}/discount`, {
          method: 'PATCH',
          headers: ownerAuth,
          body: { discount_type: 'amount', discount_value: 0.16 },
        });
        const docRoundBill = await api(baseUrl, '/api/bills/generate', {
          method: 'POST',
          headers: ownerAuth,
          body: { order_id: docRoundOrderId },
        });
        const docRoundBillId = docRoundBill.data.bill.id;
        await api(baseUrl, `/api/bills/${docRoundBillId}/payment`, {
          method: 'POST',
          headers: ownerAuth,
          body: { method: 'cash', amount: null },
        });
        const docRoundBillRead = await api(baseUrl, `/api/bills/${docRoundBillId}`, {
          headers: ownerAuth,
        });
        assertEqualOrThrow(
          docRoundBillRead.data.bill.tax_amount,
          0.05,
          'document-rounded discounted item tax is 0.05',
        );
        assertEqualOrThrow(
          docRoundBillRead.data.bill.total,
          5.95,
          'document-rounded discounted bill total with untaxed delivery is 5.95',
        );
        assertEqualOrThrow(
          docRoundBillRead.data.bill.order.items[0].refundable_amount_cents,
          95,
          'GET /bills/:id allocates exact 95 minor units without misclassifying document tax rounding as charge tax',
        );
        const docRoundRef = await api(baseUrl, '/api/refunds', {
          method: 'POST',
          headers: ownerAuth,
          body: {
            bill_id: docRoundBillId,
            order_item_id: docRoundItem.id,
            method: 'cash',
            approver_id: managerId,
            override_pin: '1234',
          },
        });
        assertEqualOrThrow(docRoundRef.status, 201, 'document-rounded item refund succeeds');
        assertEqualOrThrow(
          docRoundRef.data.refund.amount_cents,
          95,
          'POST /refunds refunds exact 95 minor units',
        );
        assertEqualOrThrow(
          getRefundableBalance(db, docRoundBillId).refundableCents,
          500,
          'remaining balance preserves exact 500 minor units for untaxed delivery charge',
        );

        // Split-check largest-remainder tax allocation with untaxed service charge
        // (3 x $2.00 items at 5% exclusive tax, $0.36 discount -> $5.64 + $0.28 tax = $5.92; $3.00 untaxed service charge -> $8.92 split into 3 checks)
        seedTable(db, 'tbl-split-untaxed', 'T-Split-Untaxed');
        seedProduct(db, 'prod-tax-excl-2', 'cat-hardening', 'Exclusive Tax Dish 2.00', 2, {
          tax_category_id: 'standard',
          tax_behavior: 'exclusive',
        });
        const splitUntaxedOrder = await api(baseUrl, '/api/orders', {
          method: 'POST',
          headers: ownerAuth,
          body: {
            type: 'dine_in',
            table_id: 'tbl-split-untaxed',
            service_charge: 3,
            items: [
              { product_id: 'prod-tax-excl-2', quantity: 1 },
              { product_id: 'prod-tax-excl-2', quantity: 1 },
              { product_id: 'prod-tax-excl-2', quantity: 1 },
            ],
          },
        });
        assertEqualOrThrow(
          splitUntaxedOrder.status,
          201,
          'split untaxed-service-charge order created',
        );
        const splitUntaxedOrderId = splitUntaxedOrder.data.order.id;
        const [suItem1, suItem2, suItem3] = splitUntaxedOrder.data.order.items;
        db.prepare("UPDATE order_items SET status = 'served' WHERE order_id = ?").run(
          splitUntaxedOrderId,
        );
        await api(baseUrl, `/api/orders/${splitUntaxedOrderId}/discount`, {
          method: 'PATCH',
          headers: ownerAuth,
          body: { discount_type: 'amount', discount_value: 0.36 },
        });
        const suSourceBill = await api(baseUrl, '/api/bills/generate', {
          method: 'POST',
          headers: ownerAuth,
          body: { order_id: splitUntaxedOrderId },
        });
        const suSplit = await api(baseUrl, `/api/bills/${suSourceBill.data.bill.id}/split-check`, {
          method: 'POST',
          headers: ownerAuth,
          body: {
            checks: [
              { label: 'Guest 1', items: [{ order_item_id: suItem1.id, quantity: 1 }] },
              { label: 'Guest 2', items: [{ order_item_id: suItem2.id, quantity: 1 }] },
              { label: 'Guest 3', items: [{ order_item_id: suItem3.id, quantity: 1 }] },
            ],
          },
        });
        assertEqualOrThrow(
          suSplit.status,
          201,
          'untaxed-service-charge discounted order split into 3 checks',
        );
        const [suBill1, suBill2, suBill3] = suSplit.data.bills;
        for (const splitBill of [suBill1, suBill2, suBill3]) {
          const payRes = await api(baseUrl, `/api/bills/${splitBill.id}/payment`, {
            method: 'POST',
            headers: ownerAuth,
            body: { method: 'cash', amount: null },
          });
          assertEqualOrThrow(payRes.status, 200, `split check ${splitBill.id} paid`);
        }
        const suBill1Read = await api(baseUrl, `/api/bills/${suBill1.id}`, { headers: ownerAuth });
        assertEqualOrThrow(
          suBill1Read.data.bill.tax_amount,
          0.1,
          'check 1 receives 0.10 largest-remainder tax',
        );
        assertEqualOrThrow(suBill1Read.data.bill.total, 2.98, 'check 1 total is 2.98');
        assertEqualOrThrow(
          suBill1Read.data.bill.order.items[0].refundable_amount_cents,
          198,
          'GET /bills/:id allocates exact 198 minor units on check 1',
        );
        const suRef1 = await api(baseUrl, '/api/refunds', {
          method: 'POST',
          headers: ownerAuth,
          body: {
            bill_id: suBill1.id,
            order_item_id: suItem1.id,
            method: 'cash',
            approver_id: managerId,
            override_pin: '1234',
          },
        });
        const suRef2 = await api(baseUrl, '/api/refunds', {
          method: 'POST',
          headers: ownerAuth,
          body: {
            bill_id: suBill2.id,
            order_item_id: suItem2.id,
            method: 'cash',
            approver_id: managerId,
            override_pin: '1234',
          },
        });
        const suRef3 = await api(baseUrl, '/api/refunds', {
          method: 'POST',
          headers: ownerAuth,
          body: {
            bill_id: suBill3.id,
            order_item_id: suItem3.id,
            method: 'cash',
            approver_id: managerId,
            override_pin: '1234',
          },
        });
        assertEqualOrThrow(suRef1.data.refund.amount_cents, 198, 'check 1 item refunds exact 198');
        assertEqualOrThrow(suRef2.data.refund.amount_cents, 197, 'check 2 item refunds exact 197');
        assertEqualOrThrow(suRef3.data.refund.amount_cents, 197, 'check 3 item refunds exact 197');
        assertEqualOrThrow(
          suRef1.data.refund.amount_cents +
            suRef2.data.refund.amount_cents +
            suRef3.data.refund.amount_cents,
          592,
          'split check item refunds sum to exact discounted items + tax (592)',
        );
        assertEqualOrThrow(
          getRefundableBalance(db, suBill1.id).refundableCents,
          100,
          'check 1 preserves exact 100 minor units for untaxed service charge share',
        );
      } finally {
        db.prepare(
          "INSERT INTO settings (key, value, updated_at) VALUES ('taxes_enabled', ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        ).run(prevTaxesEnabled ?? 'false', now());
      }
    }
    // Block ordering/appending/replacing with archived or inactive products
    console.log(
      '\n─── Block archived/inactive products while preserving historical qty reductions ───',
    );
    {
      // 3a. Create rejected for archived and inactive
      const createArchived = await api(baseUrl, '/api/orders', {
        method: 'POST',
        headers: ownerAuth,
        body: { type: 'takeaway', items: [{ product_id: 'prod-archived', quantity: 1 }] },
      });
      assertEqualOrThrow(createArchived.status, 409, 'POST /orders rejects archived product');
      assertEqualOrThrow(createArchived.data.code, 'PRODUCT_UNAVAILABLE', 'archived error code');

      const createInactive = await api(baseUrl, '/api/orders', {
        method: 'POST',
        headers: ownerAuth,
        body: { type: 'takeaway', items: [{ product_id: 'prod-inactive', quantity: 1 }] },
      });
      assertEqualOrThrow(createInactive.status, 409, 'POST /orders rejects inactive product');
      assertEqualOrThrow(createInactive.data.code, 'PRODUCT_INACTIVE', 'inactive error code');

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
      assertEqualOrThrow(histOrderRes.status, 201, 'order with active product created');
      const histOrderId = histOrderRes.data.order.id;
      const [pendingItem, startedItem] = histOrderRes.data.order.items;
      db.prepare("UPDATE order_items SET status = 'preparing' WHERE id = ?").run(startedItem.id);

      // 3c. Append rejected for archived and inactive products
      const appendArchived = await api(baseUrl, `/api/orders/${histOrderId}/items`, {
        method: 'POST',
        headers: ownerAuth,
        body: { items: [{ product_id: 'prod-archived', quantity: 1 }] },
      });
      assertEqualOrThrow(appendArchived.status, 409, 'append rejects archived product');

      const appendInactive = await api(baseUrl, `/api/orders/${histOrderId}/items`, {
        method: 'POST',
        headers: ownerAuth,
        body: { items: [{ product_id: 'prod-inactive', quantity: 1 }] },
      });
      assertEqualOrThrow(appendInactive.status, 409, 'append rejects inactive product');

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
      assertEqualOrThrow(replaceArchived.status, 409, 'replacement edit rejects archived product');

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
        'quantity increase on newly archived product is rejected',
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
        'historical pending quantity reduction succeeds even after product archived',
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
        'historical started quantity reduction succeeds even after product archived',
      );

      // 3h. Historical order read still succeeds
      const readHist = await api(baseUrl, `/api/orders/${histOrderId}`, { headers: ownerAuth });
      assertEqualOrThrow(readHist.status, 200, 'historical order remains readable');
    }
    // Table concurrency, reserved seating, 4 release guards, held-order guard
    console.log('\n─── Table concurrency, release guards, and held-order occupancy check ───');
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
      assertEqualOrThrow(firstDineIn.status, 201, 'first dine-in order succeeds');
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
        'concurrent dine-in on occupied table returns 409',
      );
      assertEqualOrThrow(secondDineIn.data.code, 'table_occupied', 'error code is table_occupied');
      assertEqualOrThrow(
        secondDineIn.data.existing_order_id,
        firstDineIn.data.order.id,
        'response identifies existing_order_id',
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
        'POST /held-orders rejects occupied table (409)',
      );
      assertEqualOrThrow(
        holdOnOccupied.data.code,
        'table_occupied',
        'held-order error code is table_occupied',
      );
      assertEqualOrThrow(
        tableStatus('tbl-conc-1'),
        'occupied',
        'occupied table status is not overwritten to held',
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
      assertEqualOrThrow(holdCreate.status, 200, 'initial hold on available table succeeds');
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
      assertEqualOrThrow(holdUpdate.status, 200, 'updating existing held cart succeeds');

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
      assertEqualOrThrow(seatReserved.status, 201, 'seating a reserved table succeeds');
      assertEqualOrThrow(
        tableStatus('tbl-reserved-1'),
        'occupied',
        'reserved table transitions to occupied',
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
      assertEqualOrThrow(rel1Pay.status, 200, 'bill settled');
      assertEqualOrThrow(
        tableStatus('tbl-rel-1'),
        'occupied',
        'reconcileOrderSettlement keeps table occupied while another open order exists',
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
      assertEqualOrThrow(rel2Complete.status, 200, 'order completed via status endpoint');
      assertEqualOrThrow(
        tableStatus('tbl-rel-2'),
        'occupied',
        'status->completed keeps table occupied while another open order exists',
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
      assertEqualOrThrow(rel3Cancel.status, 200, 'order cancelled via status endpoint');
      assertEqualOrThrow(
        tableStatus('tbl-rel-3'),
        'occupied',
        'status->cancelled keeps table occupied while another open order exists',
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
      assertEqualOrThrow(rel4ItemCancel.status, 200, 'last item cancelled');
      assertEqualOrThrow(
        tableStatus('tbl-rel-4'),
        'occupied',
        'last-item auto-cancel keeps table occupied while another open order exists',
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
      assertEqualOrThrow(relHeldCancel.status, 200, 'order cancelled');
      assertEqualOrThrow(
        tableStatus('tbl-rel-held'),
        'held',
        'table falls back to held when a held_orders row exists',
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
      assertEqualOrThrow(autoDineIn.status, 201, 'dine-in order occupies tbl-rel-auto');
      const autoTakeaway = await api(baseUrl, '/api/orders', {
        method: 'POST',
        headers: ownerAuth,
        body: {
          type: 'takeaway',
          table_id: 'tbl-rel-auto',
          items: [{ product_id: 'prod-ready-made', quantity: 1 }],
        },
      });
      assertEqualOrThrow(autoTakeaway.status, 201, 'takeaway order with tbl-rel-auto created');
      const autoBill = await api(baseUrl, '/api/bills/generate', {
        method: 'POST',
        headers: ownerAuth,
        body: { order_id: autoTakeaway.data.order.id },
      });
      db.prepare(
        "UPDATE bills SET payment_status = 'paid', paid_amount = total, balance = 0, updated_at = ? WHERE id = ?",
      ).run(now(), autoBill.data.bill.id);
      const autoCompleted = completeSettledReleasedOrderIfServed(db, autoTakeaway.data.order.id);
      assertEqualOrThrow(autoCompleted, true, 'settled takeaway order auto-completed');
      assertEqualOrThrow(
        tableStatus('tbl-rel-auto'),
        'occupied',
        'completeSettledReleasedOrderIfServed keeps table occupied while dine-in order remains open',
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
      assertEqualOrThrow(moveFirst.status, 201, 'first order created on tbl-move-src-occ');
      db.prepare(`
        INSERT INTO orders (order_number, table_id, user_id, type, status, subtotal, total, created_at, updated_at)
        VALUES ('ORD-MOVE-SECOND', 'tbl-move-src-occ', ?, 'dine_in', 'pending', 10, 10, ?, ?)
      `).run(ownerId, now(), now());
      const moveResOcc = await api(baseUrl, '/api/tables/tbl-move-src-occ/move-order', {
        method: 'POST',
        headers: ownerAuth,
        body: { target_table_id: 'tbl-move-dst-1', order_id: moveFirst.data.order.id },
      });
      assertEqualOrThrow(moveResOcc.status, 200, 'move-order succeeded');
      assertEqualOrThrow(
        tableStatus('tbl-move-src-occ'),
        'occupied',
        'move-order keeps source table occupied when another active order remains',
      );
      assertEqualOrThrow(
        tableStatus('tbl-move-dst-1'),
        'occupied',
        'move-order marks target table occupied',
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
      assertEqualOrThrow(moveResHeld.status, 200, 'move-order with held cart succeeded');
      assertEqualOrThrow(
        tableStatus('tbl-move-src-held'),
        'held',
        'move-order falls back to held when source table has a held cart',
      );
    }
    // Reject deleted, archived, or anonymized table_id and customer_id
    console.log(
      '\n─── Live writers reject deleted/archived/anonymized table and customer refs ───',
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
        'POST /orders rejects deleted table_id (409)',
      );
      assertEqualOrThrow(
        missingTblOrder.data.code,
        'table_unavailable',
        'error code is table_unavailable',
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
        'POST /orders rejects inactive table_id (409)',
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
          `POST /orders rejects ${label} customer_id (409)`,
        );
        assertEqualOrThrow(badCustRes.data.code, 'customer_unavailable', `${label} customer code`);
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
        'seating reserved table with anonymized reservation_customer_id still succeeds',
      );
      assertEqualOrThrow(
        seatAnonRes.data.order.customer_id,
        null,
        'anonymized reservation_customer_id is dropped to null instead of attached',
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
        assertEqualOrThrow(res.status, 409, `POST /held-orders rejects ${label} tableId (409)`);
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
        assertEqualOrThrow(res.status, 409, `POST /held-orders rejects ${label} customerId (409)`);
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
      assertEqualOrThrow(custOrderRes.status, 201, 'order created with active customer');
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
          `PATCH /orders/:id/customer rejects ${label} customer_id (404)`,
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
        'paying a bill on an order with a subsequently anonymized customer still succeeds',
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
        'takeaway order with whitespace-only table_id and customer_id succeeds',
      );
      assertEqualOrThrow(
        wsTakeaway.data.order.table_id,
        null,
        'whitespace-only table_id is stored as null',
      );
      assertEqualOrThrow(
        wsTakeaway.data.order.customer_id,
        null,
        'whitespace-only customer_id is stored as null',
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
        'reserved table dine-in order with whitespace-only customer_id succeeds',
      );
      assertEqualOrThrow(
        wsReserved.data.order.customer_id,
        'cust-res-ws',
        'whitespace-only customer_id inherits active reserved table customer',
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
