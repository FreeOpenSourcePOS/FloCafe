/**
 * Integration test: tax categories that intentionally declare no rules, and
 * category default behaviors, through the real order and bill routes.
 *
 * Usage: node tests/run-electron-node-test.cjs tests/tax-ruleless-categories.test.ts
 */
const Module = require('module');
const originalLoad = Module._load;
const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('node:assert/strict');
const testDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flo-ruleless-tax-'));
Module._load = function (request: string, _parent: unknown, _isMain: boolean) {
  if (request === 'electron')
    return { app: { isPackaged: true, getPath: () => testDir, getVersion: () => 'test' } };
  return originalLoad.apply(this, arguments as any);
};

const {
  initTestDb,
  createApp,
  startServer,
  seedOwnerUser,
  seedCategory,
  seedProduct,
  installAndActivateTestTaxPack,
  api,
  closeDatabase,
  now,
} = require('./helpers/test-setup');
const { registerRoutes } = require('../main/routes/index');
const flatRatePack = require('./fixtures/synthetic-flat-rate-pack.json');

const PACK_ID = 'test-ruleless-pack';
const flatRule = flatRatePack.rules[0];
const pack = {
  ...flatRatePack,
  id: PACK_ID,
  country: 'TH',
  currency: 'THB',
  categories: [
    ...flatRatePack.categories,
    { id: 'empty_exempt', label: 'Exempt', ruleIds: [], defaultBehavior: 'exempt' },
    { id: 'no_tax', label: 'No tax', ruleIds: [] },
    { id: 'ruled_exempt', label: 'Usually exempt', ruleIds: ['tax'], defaultBehavior: 'exempt' },
    { id: 'ruled_inclusive', label: 'Inclusive', ruleIds: ['tax'], defaultBehavior: 'inclusive' },
    { id: 'hotel_only', label: 'Hotel only', ruleIds: ['hotel'] },
    { id: 'half_declared', label: 'Named only by its rule', ruleIds: [] },
  ],
  rules: [
    { ...flatRule, categoryIds: [...flatRule.categoryIds, 'ruled_exempt', 'ruled_inclusive'] },
    {
      id: 'hotel',
      label: 'Hotel tax',
      type: 'percent',
      rate: '10',
      categoryIds: ['hotel_only', 'half_declared'],
      conditions: { businessTypes: ['hotel'] },
    },
  ],
};

async function main() {
  const db = initTestDb();
  const setSetting = (key: string, value: string) =>
    db
      .prepare('INSERT OR REPLACE INTO settings (key, value, updated_at) VALUES (?, ?, ?)')
      .run(key, value, now());
  setSetting('country', 'TH');
  setSetting('currency', 'THB');
  setSetting('business_type', 'restaurant');
  installAndActivateTestTaxPack(db, pack);
  setSetting('taxes_enabled', 'true');

  const { authHeader: headers } = seedOwnerUser(db);
  seedCategory(db, 'menu', 'Menu');
  const app = createApp({});
  registerRoutes(app);
  const { baseUrl, server } = await startServer(app);

  let sequence = 0;
  const addProduct = (taxCategoryId: string, taxBehavior: string) => {
    const id = `product-${++sequence}`;
    seedProduct(db, id, 'menu', id, 107, {
      tax_category_id: taxCategoryId,
      tax_behavior: taxBehavior,
    });
    return id;
  };
  const post = (url: string, body: unknown) => api(baseUrl, url, { method: 'POST', body, headers });
  const createOrder = (productId: string, extra = {}) =>
    post('/api/orders', {
      type: 'takeaway',
      items: [{ product_id: productId, quantity: 1 }],
      ...extra,
    });
  const setPackagingCategory = (categoryId: string) =>
    db
      .prepare(`
        INSERT INTO tax_overrides (id, pack_version_id, entity_type, entity_id, field_name, value_json, created_at, updated_at)
        SELECT 'packaging-override', active_version_id, 'packaging', NULL, 'tax_category_id', ?, ?, ?
        FROM country_packs WHERE id = ?
        ON CONFLICT(id) DO UPDATE SET value_json = excluded.value_json
      `)
      .run(JSON.stringify({ categoryId }), now(), now(), PACK_ID);
  const itemOf = (orderId: number | string) =>
    db.prepare('SELECT * FROM order_items WHERE order_id = ?').get(orderId);

  try {
    // [name, category, product behavior, expected tax, expected total, snapshot behavior]
    const accepted: Array<[string, string, string, number, number, string]> = [
      ['empty category, exempt by default', 'empty_exempt', 'country_default', 0, 107, 'exempt'],
      ['empty category, no default', 'no_tax', 'country_default', 0, 107, 'exclusive'],
      ['empty category, explicit product behavior', 'no_tax', 'inclusive', 0, 107, 'inclusive'],
      ['product overrides empty exempt', 'empty_exempt', 'exclusive', 0, 107, 'exclusive'],
      ['category default applies', 'ruled_exempt', 'country_default', 0, 107, 'exempt'],
      ['exclusive product beats exempt', 'ruled_exempt', 'exclusive', 7.49, 114.49, 'exclusive'],
      ['inclusive product beats exempt', 'ruled_exempt', 'inclusive', 7, 107, 'inclusive'],
      ['inclusive category default', 'ruled_inclusive', 'country_default', 7, 107, 'inclusive'],
      ['exclusive beats inclusive', 'ruled_inclusive', 'exclusive', 7.49, 114.49, 'exclusive'],
      ['exempt product beats inclusive', 'ruled_inclusive', 'exempt', 0, 107, 'exempt'],
      ['pack default still applies', 'standard', 'country_default', 7.49, 114.49, 'exclusive'],
    ];
    for (const [name, category, behavior, tax, total, snapshotBehavior] of accepted) {
      const created = await createOrder(addProduct(category, behavior));
      assert.equal(created.status, 201, `${name}: ${JSON.stringify(created.data)}`);
      const { order } = created.data;
      assert.equal(order.tax_amount, tax, `${name}: order tax`);
      assert.equal(order.total, total, `${name}: order total`);
      const [line] = JSON.parse(itemOf(order.id).tax_snapshot).lines;
      assert.equal(line.categoryId, category, `${name}: snapshot category`);
      assert.equal(line.taxBehavior, snapshotBehavior, `${name}: snapshot behavior`);
      const billed = await post('/api/bills/generate', { order_id: order.id });
      assert.equal(billed.status, 201, `${name}: ${JSON.stringify(billed.data)}`);
      assert.equal(billed.data.bill.tax_amount, tax, `${name}: bill tax`);
      assert.equal(billed.data.bill.total, total, `${name}: bill total`);
      console.log(`  ✓ ${name}`);
    }

    const untaxed = addProduct('no_tax', 'country_default');
    for (const category of ['no_tax', 'empty_exempt']) {
      setPackagingCategory(category);
      const created = await createOrder(untaxed, { packaging_charge: 20 });
      assert.equal(created.status, 201, `charge in ${category}: ${JSON.stringify(created.data)}`);
      assert.equal(created.data.order.packaging_charge, 20);
      assert.equal(created.data.order.tax_amount, 0, `charge in ${category}: tax`);
      const billed = await post('/api/bills/generate', { order_id: created.data.order.id });
      assert.equal(billed.status, 201, `charge in ${category}: ${JSON.stringify(billed.data)}`);
      assert.equal(billed.data.bill.total, 127, `charge in ${category}: bill total`);
      console.log(`  ✓ charge in ${category}`);
    }
    setPackagingCategory('packaging');
    const taxedCharge = await createOrder(untaxed, { packaging_charge: 20 });
    assert.equal(taxedCharge.status, 201);
    assert.equal(taxedCharge.data.order.tax_amount, 1.4, 'a charge with matching rules is taxed');

    const orderCount = () => db.prepare('SELECT COUNT(*) AS n FROM orders').get().n;
    const before = orderCount();
    for (const category of ['hotel_only', 'half_declared']) {
      const refused = await createOrder(addProduct(category, 'country_default'));
      assert.equal(refused.status, 400, `${category}: rules that do not apply are refused`);
      assert.match(refused.data.error, new RegExp(`no tax rules apply to category ${category}`));
    }
    setPackagingCategory('hotel_only');
    const refusedCharge = await createOrder(untaxed, { packaging_charge: 20 });
    assert.equal(refusedCharge.status, 400, 'a charge whose rules do not apply is refused');
    assert.match(refusedCharge.data.error, /no tax rules apply to packaging category hotel_only/);
    assert.equal(orderCount(), before, 'refused orders are not stored');
    console.log('  ✓ declared rules that do not apply are still refused');

    // Without a pack for the country, the generic fallback must not hide the missing tax setup.
    setSetting('country', 'US');
    const generic = await createOrder(addProduct('standard', 'country_default'));
    assert.equal(generic.status, 400, 'a pack without any rules is refused');
    setSetting('country', 'TH');
    console.log('  ✓ the generic fallback pack is still refused');

    // An order taxed before the category default was honored keeps its saved tax.
    setPackagingCategory('no_tax');
    const productId = addProduct('ruled_exempt', 'exclusive');
    const { order } = (await createOrder(productId)).data;
    db.prepare("UPDATE products SET tax_behavior = 'country_default' WHERE id = ?").run(productId);
    const saved = itemOf(order.id);
    const billed = await post('/api/bills/generate', { order_id: order.id });
    assert.equal(billed.status, 201, JSON.stringify(billed.data));
    assert.equal(billed.data.bill.tax_amount, 7.49, 'the bill uses the saved tax');
    assert.deepEqual(itemOf(order.id), saved, 'the saved item and its snapshot are unchanged');
    console.log('  ✓ saved tax snapshots are unchanged');
  } finally {
    await new Promise((resolve) => server.close(resolve));
    closeDatabase();
    fs.rmSync(testDir, { recursive: true, force: true });
  }
}

main()
  .then(() => process.exit(0))
  .catch((error) => {
    console.error(error);
    process.exit(1);
  });
