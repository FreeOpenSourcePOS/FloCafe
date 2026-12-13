/** Run: node tests/run-electron-node-test.cjs tests/ai-order-quote-parity.test.ts */
const Module = require('module');
const originalLoad = Module._load;
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const testDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flo-ai-quote-'));
Module._load = function (requestName: string, _parent: unknown, _isMain: boolean) {
  if (requestName === 'electron') {
    return { app: { isPackaged: true, getPath: () => testDir, getVersion: () => '1.0.0' } };
  }
  return originalLoad.apply(this, arguments as any);
};
process.env.NODE_ENV = 'test';

const {
  initTestDb,
  assertEqualOrThrow,
  assertOrThrow,
  seedOwnerUser,
  seedCategory,
  seedProduct,
  seedTable,
  installAndActivateTestTaxPack,
} = require('./helpers/test-setup');
const flatRateTaxPack = require('./fixtures/synthetic-flat-rate-pack.json');

type Line = { product_id: string; quantity: number };

async function main(): Promise<void> {
  initTestDb();
  const { getDatabase } = require('../main/db');
  const db = getDatabase();
  const owner = seedOwnerUser(db);
  const setSetting = (key: string, value: string) =>
    db
      .prepare(
        "INSERT INTO settings (key, value, updated_at) VALUES (?, ?, datetime('now')) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
      )
      .run(key, value);
  setSetting('country', 'US');
  setSetting('currency', 'USD');
  setSetting('taxes_enabled', 'true');
  installAndActivateTestTaxPack(db, {
    ...flatRateTaxPack,
    id: 'ai-quote-us-tax',
    country: 'US',
    currency: 'USD',
  });

  seedCategory(db, 'cat-q', 'Menu');
  seedProduct(db, 'ex-a', 'cat-q', 'Exclusive A', 3.33, {
    tax_category_id: 'standard',
    tax_behavior: 'exclusive',
  });
  seedProduct(db, 'ex-b', 'cat-q', 'Exclusive B', 1.07, {
    tax_category_id: 'standard',
    tax_behavior: 'exclusive',
  });
  seedProduct(db, 'in-a', 'cat-q', 'Inclusive A', 4.99, {
    tax_category_id: 'standard',
    tax_behavior: 'inclusive',
  });
  seedProduct(db, 'in-b', 'cat-q', 'Inclusive B', 0.99, {
    tax_category_id: 'standard',
    tax_behavior: 'inclusive',
  });
  seedProduct(db, 'free', 'cat-q', 'Exempt', 2.5, { tax_behavior: 'exempt' });

  const { quoteOrder } = require('../main/services/ai/confirmations/order-quote');
  const { ordersCreate } = require('../main/services/ai/confirmations/operations');

  let tableCounter = 0;
  const parity = async (label: string, type: 'dine_in' | 'takeaway', items: Line[]) => {
    const quote = quoteOrder({ type, items });
    const args: Record<string, unknown> = { type, items };
    if (type === 'dine_in') {
      tableCounter += 1;
      seedTable(db, `tbl-q${tableCounter}`, 100 + tableCounter);
      args.table_id = `tbl-q${tableCounter}`;
    }
    const prepared = ordersCreate.prepare(args);
    assertEqualOrThrow(prepared.preview.total, quote.total, `${label}: preview carries the quote`);
    const result = await ordersCreate.execute(
      { userId: owner.userId, confirmationId: `parity-${label}` },
      args,
      prepared.preview,
    );
    const order = db.prepare('SELECT * FROM orders WHERE id = ?').get(result.orderId) as any;
    assertEqualOrThrow(order.total, quote.total, `${label}: created total equals quoted total`);
    assertEqualOrThrow(order.subtotal, quote.subtotal, `${label}: subtotal`);
    assertEqualOrThrow(order.tax_amount, quote.tax, `${label}: tax`);
    assertOrThrow(result.matchedQuote === true, `${label}: confirmation reports a match`);
    return { quote, order };
  };

  const mixed: Line[] = [
    { product_id: 'ex-a', quantity: 3 },
    { product_id: 'ex-b', quantity: 7 },
    { product_id: 'in-a', quantity: 3 },
    { product_id: 'in-b', quantity: 11 },
    { product_id: 'free', quantity: 1 },
  ];
  const exclusiveOnly: Line[] = [
    { product_id: 'ex-a', quantity: 3 },
    { product_id: 'ex-b', quantity: 7 },
  ];
  const inclusiveOnly: Line[] = [
    { product_id: 'in-a', quantity: 3 },
    { product_id: 'in-b', quantity: 11 },
  ];

  console.log('1. No charges configured');
  for (const type of ['takeaway', 'dine_in'] as const) {
    await parity(`plain-${type}-excl`, type, exclusiveOnly);
    await parity(`plain-${type}-incl`, type, inclusiveOnly);
    await parity(`plain-${type}-mixed`, type, mixed);
  }

  console.log('2. Service, packaging and other charges (taxed through the pack)');
  setSetting(
    'custom_charges',
    JSON.stringify([
      {
        id: 'service_charge',
        name: 'Service Charge',
        type: 'percentage',
        value: 7.5,
        calculation_basis: 'gross',
        order_types: ['dine_in'],
        is_optional: false,
        is_default_active: true,
        is_active: true,
      },
      {
        id: 'packaging_charge',
        name: 'Packaging',
        type: 'fixed',
        value: 1.33,
        calculation_basis: 'gross',
        order_types: ['takeaway'],
        is_optional: false,
        is_default_active: true,
        is_active: true,
      },
      {
        id: 'eco_fee',
        name: 'Eco fee',
        type: 'percentage',
        value: 3.3,
        calculation_basis: 'gross',
        order_types: ['dine_in', 'takeaway'],
        is_optional: false,
        is_default_active: true,
        is_active: true,
      },
    ]),
  );
  for (const type of ['takeaway', 'dine_in'] as const) {
    const excl = await parity(`charges-${type}-excl`, type, exclusiveOnly);
    assertOrThrow(excl.quote.charges > 0, `charges-${type}: a charge applies`);
    await parity(`charges-${type}-incl`, type, inclusiveOnly);
    await parity(`charges-${type}-mixed`, type, mixed);
    await parity(`charges-${type}-single`, type, [{ product_id: 'in-b', quantity: 1 }]);
  }
  const takeaway = quoteOrder({ type: 'takeaway', items: mixed });
  assertOrThrow(takeaway.tax > 0, 'the tax pack is applied');

  console.log('ai-order-quote-parity: all checks passed');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
