/**
 * FEL bill source: persisted bills become FelSourceBill lines that satisfy the
 * document builder's total invariant.
 *
 * Usage: node tests/run-electron-node-test.cjs tests/fel-bill-source.test.ts
 */
const Module = require('module');
const originalLoad = Module._load;
const fs = require('fs');
const os = require('os');
const path = require('path');
const testDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flo-fel-bill-source-'));
Module._load = function (request: string, parent: unknown, isMain: boolean) {
  if (request === 'electron')
    return {
      app: {
        isPackaged: true,
        getPath: () => testDir,
        getVersion: () => 'test',
      },
    };
  return originalLoad.apply(this, [request, parent, isMain]);
};

const {
  initTestDb,
  createApp,
  startServer,
  seedOwnerUser,
  seedManagerUser,
  seedCategory,
  seedProduct,
  installAndActivateTestTaxPack,
  api,
  assertOrThrow,
  assertEqualOrThrow,
  closeDatabase,
  now,
} = require('./helpers/test-setup');

const { orderRoutes } = require('../main/routes/orders');
const { billRoutes } = require('../main/routes/bills');
const { refundRoutes } = require('../main/routes/refunds');
const { settingsRoutes } = require('../main/routes/settings');
const { loadFelSourceBill } = require('../main/services/fel/bill-source');
const { buildDocElectronico } = require('../main/services/fel/document-builder');
const flatRatePack = require('./fixtures/synthetic-flat-rate-pack.json');

const gtPack = {
  ...flatRatePack,
  id: 'test-gt-pack',
  country: 'GT',
  currency: 'GTQ',
  inclusivePricingDefault: true,
  rules: flatRatePack.rules.map((rule: any) => ({ ...rule, rate: '12' })),
};

const buyer = {
  nit: '12345678',
  name: 'Cliente',
  address: 'Guatemala',
  isCf: false,
};
const emitter = {
  regime: 'general',
  nitEmisor: '1234567',
  establecimiento: 1,
  maquina: '1',
};
const buildOpts = {
  referencia: 'FC-abcd1234-1-1',
  fecha: '03/12/2026',
  numeroAcceso: null,
};

const cents = (value: unknown) => Math.round(Number(value || 0) * 100);

async function main() {
  const db = initTestDb();
  const setSetting = (key: string, value: string) =>
    db
      .prepare('INSERT OR REPLACE INTO settings (key, value, updated_at) VALUES (?, ?, ?)')
      .run(key, value, now());
  setSetting('country', 'GT');
  setSetting('currency', 'GTQ');
  setSetting('taxes_enabled', 'false');
  setSetting('split_checks_enabled', 'true');
  setSetting('loyalty_enabled', 'false');

  const { authHeader } = seedOwnerUser(db);
  const { userId: managerId, authHeader: managerAuth } = seedManagerUser(db);
  seedCategory(db, 'cat-fel', 'FEL Menu');
  seedProduct(db, 'prod-burger', 'cat-fel', 'Hamburguesa', 45.5);
  seedProduct(db, 'prod-fries', 'cat-fel', 'Papas', 12.25);
  db.prepare("UPDATE products SET sku = 'HAM-001' WHERE id = 'prod-burger'").run();
  // Ready-made items are served on sale, which makes them refundable right after payment.
  db.prepare(
    "UPDATE products SET requires_kitchen = 0 WHERE id IN ('prod-burger', 'prod-fries')",
  ).run();
  db.prepare(
    `INSERT INTO addon_groups (id, name, min_selection, max_selection, allow_multiple_quantities, is_required, is_active, created_at, updated_at)
    VALUES ('grp-extra', 'Extras', 0, NULL, 1, 0, 1, ?, ?)`,
  ).run(now(), now());
  db.prepare(
    `INSERT INTO addons (id, addon_group_id, name, price, is_active, track_inventory, stock_quantity, created_at, updated_at)
    VALUES ('addon-cheese', 'grp-extra', 'Queso', 3.5, 1, 0, 0, ?, ?)`,
  ).run(now(), now());
  db.prepare(
    "INSERT INTO addon_group_product (product_id, addon_group_id) VALUES ('prod-fries', 'grp-extra')",
  ).run();

  const app = createApp({
    '/api/orders': orderRoutes,
    '/api/bills': billRoutes,
    '/api/refunds': refundRoutes,
    '/api/settings': settingsRoutes,
  });
  const { baseUrl, server } = await startServer(app);

  const createOrder = async (body: Record<string, unknown>) => {
    const res = await api(baseUrl, '/api/orders', {
      method: 'POST',
      body,
      headers: authHeader,
    });
    assertEqualOrThrow(res.status, 201, `order created (${JSON.stringify(res.data?.error)})`);
    return res.data.order;
  };
  const generateBill = async (orderId: number) => {
    const res = await api(baseUrl, '/api/bills/generate', {
      method: 'POST',
      body: { order_id: orderId },
      headers: authHeader,
    });
    assertEqualOrThrow(res.status, 201, 'bill generated');
    return res.data.bill;
  };
  const payBill = async (billId: number) => {
    const bill = db.prepare('SELECT total FROM bills WHERE id = ?').get(billId) as any;
    const res = await api(baseUrl, `/api/bills/${billId}/payment`, {
      method: 'POST',
      body: { method: 'cash', amount: bill.total },
      headers: authHeader,
    });
    assertEqualOrThrow(res.status, 200, `bill ${billId} paid (${JSON.stringify(res.data?.error)})`);
    assertEqualOrThrow(res.data.bill.payment_status, 'paid', `bill ${billId} is fully paid`);
  };
  const applyBillDiscount = async (billId: number, percent: number) => {
    const res = await api(baseUrl, `/api/bills/${billId}/applyDiscount`, {
      method: 'POST',
      body: { type: 'percentage', value: percent },
      headers: authHeader,
    });
    assertEqualOrThrow(
      res.status,
      200,
      `bill discount applied (${JSON.stringify(res.data?.error)})`,
    );
  };
  const billRow = (billId: number) =>
    db.prepare('SELECT * FROM bills WHERE id = ?').get(billId) as any;

  /** The invariant from the builder contract, checked directly and through the builder. */
  const assertInvariant = (source: any, label: string) => {
    const bill = billRow(source.billId);
    const persistedExpected =
      cents(bill.total) - cents(bill.service_charge) - cents(bill.round_off);
    assertEqualOrThrow(source.expectedTotalCents, persistedExpected, `${label}: expected total`);
    const linesSum = source.lines.reduce((sum: number, line: any) => sum + line.grossCents, 0);
    assertEqualOrThrow(
      linesSum - source.billDiscountCents,
      source.expectedTotalCents,
      `${label}: Σ gross − discount equals the expected total`,
    );
    const { totalCents } = buildDocElectronico(source, buyer, emitter, buildOpts);
    assertEqualOrThrow(
      totalCents,
      source.expectedTotalCents,
      `${label}: builder accepts the source`,
    );
  };

  try {
    console.log('\n1. taxes disabled, two items, service charge 10%');
    const charges = await api(baseUrl, '/api/settings/charges', {
      method: 'PUT',
      body: {
        charges: [
          {
            id: 'service_charge',
            name: 'Propina',
            type: 'percentage',
            value: 10,
            calculation_basis: 'gross',
            order_types: ['dine_in'],
            is_optional: true,
            is_default_active: true,
            is_active: true,
          },
        ],
      },
      headers: authHeader,
    });
    assertEqualOrThrow(charges.status, 200, 'service charge configured');
    const serviceOrder = await createOrder({
      type: 'dine_in',
      items: [
        { product_id: 'prod-burger', quantity: 2 },
        {
          product_id: 'prod-fries',
          quantity: 1,
          addons: [{ id: 'addon-cheese', quantity: 1 }],
        },
      ],
    });
    const serviceBill = await generateBill(serviceOrder.id);
    await payBill(serviceBill.id);
    assertOrThrow(
      cents(billRow(serviceBill.id).service_charge) > 0,
      'bill carries a service charge',
    );
    const serviceSource = loadFelSourceBill(db, serviceBill.id);
    assertEqualOrThrow(serviceSource.billId, serviceBill.id, 'billId is the loaded bill');
    assertEqualOrThrow(serviceSource.lines.length, 2, 'only the two items become lines');
    assertOrThrow(
      serviceSource.lines.every((line: any) => line.kind === 'B'),
      'item lines are kind B',
    );
    const [burgerLine, friesLine] = serviceSource.lines;
    assertEqualOrThrow(burgerLine.code, 'HAM-001', 'code is the product sku');
    assertEqualOrThrow(burgerLine.description, 'Hamburguesa', 'description is the product name');
    assertEqualOrThrow(burgerLine.quantity, '2', 'quantity is the item quantity');
    assertEqualOrThrow(burgerLine.grossCents, 9100, 'burger gross is 2 × 45.50');
    assertEqualOrThrow(friesLine.code, 'prod-fries', 'code falls back to the product id');
    assertEqualOrThrow(friesLine.grossCents, 1575, 'fries gross includes the priced add-on once');
    assertEqualOrThrow(serviceSource.billDiscountCents, 0, 'no bill discount');
    assertInvariant(serviceSource, 'service charge');
    await api(baseUrl, '/api/settings/charges', {
      method: 'PUT',
      body: { charges: [] },
      headers: authHeader,
    });

    console.log('\n2. inclusive 12% tax pack');
    installAndActivateTestTaxPack(db, gtPack);
    seedProduct(db, 'prod-cafe', 'cat-fel', 'Café', 25, {
      tax_category_id: 'standard',
      tax_behavior: 'inclusive',
    });
    seedProduct(db, 'prod-pastel', 'cat-fel', 'Pastel', 18.5, {
      tax_category_id: 'standard',
      tax_behavior: 'inclusive',
    });
    const inclusiveOrder = await createOrder({
      type: 'takeaway',
      items: [
        { product_id: 'prod-cafe', quantity: 3 },
        { product_id: 'prod-pastel', quantity: 1 },
      ],
    });
    const inclusiveBill = await generateBill(inclusiveOrder.id);
    await applyBillDiscount(inclusiveBill.id, 10);
    await payBill(inclusiveBill.id);
    const inclusiveSource = loadFelSourceBill(db, inclusiveBill.id);
    assertEqualOrThrow(
      inclusiveSource.lines.map((line: any) => line.grossCents).join(','),
      '7500,1850',
      'inclusive gross is the shelf price',
    );
    assertEqualOrThrow(inclusiveSource.billDiscountCents, 935, 'bill discount is 10% of 93.50');
    assertInvariant(inclusiveSource, 'inclusive tax');

    console.log('\n3. exclusive tax pack');
    seedProduct(db, 'prod-sandwich', 'cat-fel', 'Sandwich', 33.33, {
      tax_category_id: 'standard',
      tax_behavior: 'exclusive',
    });
    seedProduct(db, 'prod-jugo', 'cat-fel', 'Jugo', 7.77, {
      tax_category_id: 'standard',
      tax_behavior: 'exclusive',
    });
    const exclusiveOrder = await createOrder({
      type: 'takeaway',
      items: [
        { product_id: 'prod-sandwich', quantity: 3 },
        { product_id: 'prod-jugo', quantity: 1 },
      ],
    });
    const exclusivePlain = await generateBill(exclusiveOrder.id);
    const plainSource = loadFelSourceBill(db, exclusivePlain.id);
    const sandwichItem = db
      .prepare(
        "SELECT subtotal, tax_amount FROM order_items WHERE order_id = ? AND product_id = 'prod-sandwich'",
      )
      .get(exclusiveOrder.id) as any;
    assertEqualOrThrow(
      plainSource.lines[0].grossCents,
      cents(sandwichItem.subtotal) + cents(sandwichItem.tax_amount),
      'exclusive gross adds the item tax',
    );
    assertInvariant(plainSource, 'exclusive tax without discount');
    await applyBillDiscount(exclusivePlain.id, 10);
    await payBill(exclusivePlain.id);
    const exclusiveSource = loadFelSourceBill(db, exclusivePlain.id);
    assertInvariant(exclusiveSource, 'exclusive tax with bill discount');

    console.log('\n4. delivery and packaging charges become kind S lines');
    const deliveryOrder = await createOrder({
      type: 'delivery',
      customer_name: 'Cliente',
      customer_phone: '55555555',
      delivery_address: 'Zona 10',
      delivery_charge: 15,
      packaging_charge: 5,
      items: [{ product_id: 'prod-cafe', quantity: 2 }],
    });
    const deliveryBill = await generateBill(deliveryOrder.id);
    await payBill(deliveryBill.id);
    const deliverySource = loadFelSourceBill(db, deliveryBill.id);
    const serviceLines = deliverySource.lines.filter((line: any) => line.kind === 'S');
    assertEqualOrThrow(serviceLines.length, 2, 'delivery and packaging are two S lines');
    assertEqualOrThrow(
      deliverySource.lines.filter((line: any) => line.kind === 'B').length,
      1,
      'the item stays a B line',
    );
    const deliveryRow = billRow(deliveryBill.id);
    assertOrThrow(
      serviceLines[0].grossCents >= cents(deliveryRow.delivery_charge),
      'delivery line carries the delivery charge',
    );
    assertOrThrow(
      serviceLines[1].grossCents >= cents(deliveryRow.packaging_charge),
      'packaging line carries the packaging charge',
    );
    assertInvariant(deliverySource, 'delivery and packaging');

    db.prepare(
      `
      INSERT INTO tax_overrides (id, pack_version_id, entity_type, entity_id, field_name, value_json, created_at, updated_at)
      SELECT 'ovr-delivery', pack.active_version_id, 'delivery', NULL, 'tax_category_id', '"delivery"', datetime('now'), datetime('now')
      FROM country_packs AS pack WHERE pack.id = 'test-gt-pack'
    `,
    ).run();
    const taxedDeliveryOrder = await createOrder({
      type: 'delivery',
      customer_name: 'Cliente',
      customer_phone: '55555555',
      delivery_address: 'Zona 10',
      delivery_charge: 15,
      items: [{ product_id: 'prod-sandwich', quantity: 1 }],
    });
    const taxedDeliveryBill = await generateBill(taxedDeliveryOrder.id);
    await payBill(taxedDeliveryBill.id);
    const taxedDeliverySource = loadFelSourceBill(db, taxedDeliveryBill.id);
    const taxedDeliveryLine = taxedDeliverySource.lines.find((line: any) => line.kind === 'S');
    assertOrThrow(
      !!taxedDeliveryLine && taxedDeliveryLine.grossCents >= 1500,
      'a taxed delivery charge stays one S line carrying its tax',
    );
    assertInvariant(taxedDeliverySource, 'taxed delivery charge');
    db.prepare("DELETE FROM tax_overrides WHERE id = 'ovr-delivery'").run();

    console.log('\n5. split child bill only contains its allocated items and quantities');
    const splitOrder = await createOrder({
      type: 'dine_in',
      items: [
        { product_id: 'prod-cafe', quantity: 3 },
        { product_id: 'prod-pastel', quantity: 1 },
      ],
    });
    const splitBill = await generateBill(splitOrder.id);
    const [cafeItem, pastelItem] = splitOrder.items;
    const splitRes = await api(baseUrl, `/api/bills/${splitBill.id}/split-check`, {
      method: 'POST',
      body: {
        checks: [
          {
            label: 'Guest 1',
            items: [{ order_item_id: cafeItem.id, quantity: 2 }],
          },
          {
            label: 'Guest 2',
            items: [
              { order_item_id: cafeItem.id, quantity: 1 },
              { order_item_id: pastelItem.id, quantity: 1 },
            ],
          },
        ],
      },
      headers: authHeader,
    });
    assertEqualOrThrow(
      splitRes.status,
      201,
      `bill split (${JSON.stringify(splitRes.data?.error)})`,
    );
    const [guestOne, guestTwo] = splitRes.data.bills;
    await payBill(guestOne.id);
    await payBill(guestTwo.id);
    const guestOneSource = loadFelSourceBill(db, guestOne.id);
    assertEqualOrThrow(guestOneSource.lines.length, 1, 'guest 1 has only the café line');
    assertEqualOrThrow(guestOneSource.lines[0].quantity, '2', 'guest 1 has two cafés');
    assertEqualOrThrow(guestOneSource.lines[0].grossCents, 5000, 'guest 1 café gross is 2 × 25');
    assertInvariant(guestOneSource, 'split guest 1');
    const guestTwoSource = loadFelSourceBill(db, guestTwo.id);
    assertEqualOrThrow(
      guestTwoSource.lines.map((line: any) => `${line.description}×${line.quantity}`).join(','),
      'Café×1,Pastel×1',
      'guest 2 has one café and the pastel',
    );
    assertInvariant(guestTwoSource, 'split guest 2');

    console.log(
      '\n6. afterRefunds with one item refund drops that line; amount refund increases discount',
    );
    setSetting('taxes_enabled', 'false');
    const refundOrder = await createOrder({
      type: 'takeaway',
      items: [
        { product_id: 'prod-burger', quantity: 1 },
        { product_id: 'prod-fries', quantity: 1 },
      ],
    });
    const refundBill = await generateBill(refundOrder.id);
    await payBill(refundBill.id);
    const friesItem = refundOrder.items.find((item: any) => item.product_id === 'prod-fries');
    const refundBody = {
      method: 'cash',
      override_pin: '1234',
      approver_id: managerId,
    };
    const itemRefund = await api(baseUrl, '/api/refunds', {
      method: 'POST',
      body: {
        ...refundBody,
        bill_id: refundBill.id,
        order_item_id: friesItem.id,
        amount: 12.25,
      },
      headers: managerAuth,
    });
    assertEqualOrThrow(
      itemRefund.status,
      201,
      `item refund (${JSON.stringify(itemRefund.data?.error)})`,
    );
    const amountRefund = await api(baseUrl, '/api/refunds', {
      method: 'POST',
      body: { ...refundBody, bill_id: refundBill.id, amount: 5 },
      headers: managerAuth,
    });
    assertEqualOrThrow(
      amountRefund.status,
      201,
      `amount refund (${JSON.stringify(amountRefund.data?.error)})`,
    );

    const originalSource = loadFelSourceBill(db, refundBill.id);
    assertEqualOrThrow(originalSource.lines.length, 2, 'the original document keeps both lines');
    assertInvariant(originalSource, 'refunded bill, original document');

    const refundedSource = loadFelSourceBill(db, refundBill.id, {
      afterRefunds: true,
    });
    assertEqualOrThrow(refundedSource.lines.length, 1, 'the refunded item line is dropped');
    assertEqualOrThrow(
      refundedSource.lines[0].description,
      'Hamburguesa',
      'the burger line remains',
    );
    assertEqualOrThrow(refundedSource.billDiscountCents, 500, 'the amount refund becomes discount');
    assertEqualOrThrow(
      refundedSource.expectedTotalCents,
      originalSource.expectedTotalCents - 1225 - 500,
      'expected total drops by everything refunded',
    );
    const refundedLinesSum = refundedSource.lines.reduce(
      (sum: number, line: any) => sum + line.grossCents,
      0,
    );
    assertEqualOrThrow(
      refundedLinesSum - refundedSource.billDiscountCents,
      refundedSource.expectedTotalCents,
      'after refunds Σ gross − discount equals the expected total',
    );
    const { totalCents } = buildDocElectronico(refundedSource, buyer, emitter, buildOpts);
    assertEqualOrThrow(totalCents, 4050, 'after refunds the builder total is 45.50 − 5.00');

    console.log('\nAll FEL bill source checks passed');
  } finally {
    server.close();
    closeDatabase();
    try {
      fs.rmSync(testDir, { recursive: true, force: true });
    } catch {}
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
