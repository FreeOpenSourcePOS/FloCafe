/** Run: node tests/run-electron-node-test.cjs tests/ai-proposal-writes.test.ts */
const Module = require('module');
const originalLoad = Module._load;
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const testDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flo-ai-writes-'));
Module._load = function (requestName: string, _parent: unknown, _isMain: boolean) {
  if (requestName === 'electron') {
    return {
      app: { isPackaged: true, getPath: () => testDir, getVersion: () => '1.0.0' },
      safeStorage: {
        isEncryptionAvailable: () => true,
        getSelectedStorageBackend: () => 'gnome_libsecret',
        encryptString: (value: string) => Buffer.from(value, 'utf8').reverse(),
        decryptString: (value: Buffer) => Buffer.from(value).reverse().toString('utf8'),
      },
    };
  }
  return originalLoad.apply(this, arguments as any);
};
process.env.NODE_ENV = 'test';

const {
  initTestDb,
  assertOrThrow,
  assertEqualOrThrow,
  seedOwnerUser,
  seedCategory,
  seedProduct,
  seedCustomer,
} = require('./helpers/test-setup');

function throwsWith(fn: () => unknown, pattern: RegExp, label: string): void {
  let message: string | null = null;
  try {
    fn();
  } catch (err: unknown) {
    message = err instanceof Error ? err.message : String(err);
  }
  assertOrThrow(message !== null, `${label} (expected a throw)`);
  assertOrThrow(pattern.test(message as string), `${label} (got: ${message})`);
}

function statusOf(fn: () => unknown): number {
  try {
    fn();
    return 200;
  } catch (err: any) {
    return err.statusCode ?? 500;
  }
}

const STORED_PHONE = '+919000000001';
const STORED_EMAIL = 'stored.secret@example.test';
const STORED_ADDRESS = 'Hidden Street 9';
const NEW_PHONE = '+919812345678';
const NEW_EMAIL = 'fresh.person@example.test';
const NEW_ADDRESS = '12 Secret Lane';

async function main(): Promise<void> {
  initTestDb();
  const { getDatabase, clearAiPrivateDataForBackup } = require('../main/db');
  const db = getDatabase();
  const owner = seedOwnerUser(db);
  const addUser = (id: string, role: string, allow: string[] = [], deny: string[] = []) => {
    db.prepare(
      "INSERT INTO users (id, name, email, password, role, is_active, created_at, updated_at) VALUES (?, ?, ?, 'x', ?, 1, datetime('now'), datetime('now'))",
    ).run(id, id, `${id}@x.local`, role);
    for (const [effect, ids] of [
      ['allow', allow],
      ['deny', deny],
    ] as const) {
      for (const permission of ids) {
        db.prepare(
          "INSERT INTO user_permission_overrides (user_id, permission_id, effect, updated_by, updated_at) VALUES (?, ?, ?, ?, datetime('now'))",
        ).run(id, permission, effect, owner.userId);
      }
    }
  };
  addUser('chef-ai', 'chef', ['ai.use']);
  addUser('cashier-ai', 'cashier', ['ai.use']);
  addUser('mgr-ai', 'manager');

  seedCategory(db, 'cat-a', 'Drinks');
  seedProduct(db, 'prod-a', 'cat-a', 'Latte', 4.5);
  seedCustomer(db, 'cust-stored', 'Stored Person', STORED_PHONE);
  db.prepare('UPDATE customers SET email = ?, address = ? WHERE id = ?').run(
    STORED_EMAIL,
    STORED_ADDRESS,
    'cust-stored',
  );
  seedCustomer(db, 'cust-other', 'Other Person', '+919000000002');

  const registry = require('../main/services/ai/tools/registry');
  const executor = require('../main/services/ai/tools/executor');
  const settings = require('../main/services/ai/tools/settings');
  const aiTools = require('../main/services/ai-tools');
  const proposals = require('../main/services/ai-proposals');
  const { AI_PROPOSAL_MAX_RECORDS } = require('../shared/ai');

  const run = (userId: string, tool: string, args: unknown, extra: Record<string, unknown> = {}) =>
    executor.executeToolSync(
      { userId, modelId: 'test-model', runId: 'run-1', ...extra },
      tool,
      args,
    );
  const stageOne = (userId: string, tool: string, args: unknown) => {
    const result = run(userId, tool, args);
    assertOrThrow(result.ok, `${tool} stages a proposal (${JSON.stringify(result)})`);
    return result.proposalId as string;
  };
  const pending = (userId: string) => proposals.listProposalsAndBatches(userId).proposals;
  const productRow = (id: string) => db.prepare('SELECT * FROM products WHERE id = ?').get(id);
  const customerRow = (id: string) => db.prepare('SELECT * FROM customers WHERE id = ?').get(id);

  // Registry: new chat-only tier 1 tools, owner-switchable, and never part of local MCP.
  const NEW_TOOLS = [
    'catalog.product.create',
    'catalog.product.update',
    'catalog.category.create',
    'catalog.category.update',
    'customers.create',
    'customers.update',
  ];
  for (const id of NEW_TOOLS) {
    const tool = registry.findAiTool(id);
    assertOrThrow(
      tool && tool.tier === 1 && tool.chatOnly && tool.switchable,
      `${id} is a switchable chat-only proposal tool`,
    );
  }
  const mcpNames = aiTools.getPermittedReadOnlyAiTools(owner.userId).map((t: any) => t.name);
  assertOrThrow(
    mcpNames.every((name: string) => !/create|update|propose|describe/.test(name)),
    'no write tool reaches local MCP clients',
  );
  const offered = (kind: string, userId = owner.userId) =>
    aiTools.getPermittedAiToolDefinitions(userId, kind).map((t: any) => t.function.name);
  assertOrThrow(
    offered('products').includes('catalog_product_update'),
    'products kind offers product update',
  );
  assertOrThrow(
    !offered('products').includes('customers_create'),
    'products kind does not offer customers',
  );
  assertOrThrow(
    offered('customers').includes('customers_create') &&
      offered('customers').includes('customers_update'),
    'customers kind offers customer writes',
  );
  assertOrThrow(
    !offered('customers').includes('catalog_product_create'),
    'customers kind does not offer the menu',
  );
  assertOrThrow(
    !offered('general').includes('catalog_propose') &&
      !offered('general').includes('catalog_describe'),
    'superseded tools are not offered next to catalog_product_update',
  );
  assertOrThrow(
    run(owner.userId, 'catalog_propose', {
      changes: [{ product_id: 'prod-a', field: 'name', value: 'Latte Grande' }],
    }).ok,
    'a superseded tool still runs by name',
  );
  proposals.discardProposal(owner.userId, pending(owner.userId)[0].id);

  // Per-role rejection, checked live at prepare.
  for (const [tool, args] of [
    ['catalog.product.create', { products: [{ name: 'X', price: 1 }] }],
    ['catalog.category.create', { categories: [{ name: 'X' }] }],
    ['customers.create', { customers: [{ name: 'X' }] }],
  ] as const) {
    assertEqualOrThrow(run('chef-ai', tool, args).ok, false, `${tool} denied for a chef`);
  }
  assertEqualOrThrow(
    run('cashier-ai', 'catalog.product.create', { products: [{ name: 'X', price: 1 }] }).error
      ?.code,
    'permission_denied',
    'a cashier cannot prepare menu writes',
  );
  assertEqualOrThrow(
    run('cashier-ai', 'customers.update', {
      changes: [{ customer_id: 'cust-other', field: 'name', value: 'Renamed' }],
    }).ok,
    true,
    'a cashier may edit customers',
  );
  proposals.discardProposal('cashier-ai', pending('cashier-ai')[0].id);

  // Product create: the price rules.
  for (const price of [undefined, -1, '5', Number.NaN]) {
    const result = run(owner.userId, 'catalog.product.create', {
      products: [{ name: 'Cold Brew', ...(price === undefined ? {} : { price }) }],
    });
    assertEqualOrThrow(result.ok, false, `price ${String(price)} is rejected by the tool`);
  }
  throwsWith(
    () =>
      proposals.createProposal(owner.userId, {
        changes: [
          {
            tool: 'catalog.product.create',
            entityType: 'product',
            operation: 'create',
            field: 'record',
            record: { name: 'Cold Brew', price: Number.POSITIVE_INFINITY },
          },
        ],
      }),
    /price/i,
    'a non-finite price is rejected on the server',
  );
  for (const record of [
    { name: 'Cold Brew', price: 3, tax_rate: 20 },
    { name: 'Cold Brew', price: 3, cost_price: 1 },
    { name: 'Cold Brew', price: 3, stock_quantity: 50 },
    { name: 'Cold Brew', price: 3, discount: 10 },
  ]) {
    assertEqualOrThrow(
      run(owner.userId, 'catalog.product.create', { products: [record] }).ok,
      false,
      'money, tax, cost, stock and discount fields cannot be set',
    );
  }

  // Product create, apply, tax default, audit, undo.
  const createId = stageOne(owner.userId, 'catalog.product.create', {
    products: [
      { name: 'Cold Brew', price: 3.25, description: 'Slow steeped coffee', category_id: 'cat-a' },
    ],
  });
  assertEqualOrThrow(productRow('Cold Brew'), undefined, 'nothing is written before review');
  const batchId = proposals.applyProposal(owner.userId, createId);
  const created = db.prepare("SELECT * FROM products WHERE name = 'Cold Brew'").get();
  assertEqualOrThrow(created.price, 3.25, 'the stated price is stored');
  assertEqualOrThrow(created.category_id, 'cat-a', 'category stored');
  assertEqualOrThrow(
    `${created.tax_type}/${created.tax_behavior}/${created.tax_rate}`,
    'none/country_default/0',
    'tax stays on the products route default',
  );
  assertEqualOrThrow(created.stock_quantity, 0, 'no stock is set');
  const audit = db
    .prepare(
      "SELECT source, details_json FROM audit_log WHERE action = 'product.created' AND entity_id = ?",
    )
    .get(created.id);
  assertEqualOrThrow(audit?.source, 'ai', 'create is audited with source ai');
  assertOrThrow(String(audit?.details_json).includes(batchId), 'audit names the batch');
  const listed = proposals
    .listProposalsAndBatches(owner.userId)
    .batches.find((b: any) => b.id === batchId);
  assertEqualOrThrow(
    listed.changes[0].entityId,
    created.id,
    'applied batch lists the new record id',
  );
  proposals.undoBatch(owner.userId, batchId);
  assertOrThrow(
    productRow(created.id).deleted_at,
    'undo removes the product the way the UI delete does (soft delete)',
  );
  assertEqualOrThrow(
    db
      .prepare(
        "SELECT COUNT(*) AS n FROM audit_log WHERE action = 'product.archived' AND entity_id = ? AND source = 'ai'",
      )
      .get(created.id).n,
    1,
    'undo is audited with source ai',
  );

  // Create undo refusals: ordered, and changed afterwards.
  const used = stageOne(owner.userId, 'catalog.product.create', {
    products: [{ name: 'Mocha', price: 5 }],
  });
  const usedBatch = proposals.applyProposal(owner.userId, used);
  const mocha = db.prepare("SELECT id FROM products WHERE name = 'Mocha'").get();
  db.prepare("INSERT INTO orders (order_number, status) VALUES ('AI-1', 'completed')").run();
  const orderId = db.prepare("SELECT id FROM orders WHERE order_number = 'AI-1'").get().id;
  db.prepare(
    'INSERT INTO order_items (order_id, product_id, product_name, unit_price, quantity, subtotal, total) VALUES (?, ?, ?, 5, 1, 5, 5)',
  ).run(orderId, mocha.id, 'Mocha');
  assertEqualOrThrow(
    statusOf(() => proposals.undoBatch(owner.userId, usedBatch)),
    409,
    'an ordered product cannot be undone',
  );
  assertEqualOrThrow(productRow(mocha.id).deleted_at, null, 'refused undo leaves the product');

  const changed = stageOne(owner.userId, 'catalog.product.create', {
    products: [{ name: 'Flat White', price: 4 }],
  });
  const changedBatch = proposals.applyProposal(owner.userId, changed);
  const flat = db.prepare("SELECT id FROM products WHERE name = 'Flat White'").get();
  db.prepare(
    "UPDATE products SET name = 'Flat White XL', updated_at = '2099-01-01 00:00:00' WHERE id = ?",
  ).run(flat.id);
  assertEqualOrThrow(
    statusOf(() => proposals.undoBatch(owner.userId, changedBatch)),
    409,
    'a changed product cannot be undone',
  );

  // Product update: category and availability, no price field anywhere.
  assertEqualOrThrow(
    run(owner.userId, 'catalog.product.update', {
      changes: [{ product_id: 'prod-a', field: 'price', value: 1 }],
    }).ok,
    false,
    'product update accepts no price field',
  );
  throwsWith(
    () =>
      proposals.createProposal(owner.userId, {
        changes: [
          {
            tool: 'catalog.product.update',
            entityType: 'product',
            entityId: 'prod-a',
            field: 'price',
            before: 4.5,
            after: 1,
            expectedUpdatedAt: productRow('prod-a').updated_at,
          },
        ],
      }),
    /Unsupported product field|Prohibited/i,
    'the renderer cannot smuggle a price change',
  );
  seedCategory(db, 'cat-b', 'Food');
  const moveId = stageOne(owner.userId, 'catalog.product.update', {
    changes: [
      { product_id: 'prod-a', field: 'category_id', value: 'cat-b' },
      { product_id: 'prod-a', field: 'is_available', value: false },
    ],
  });
  const moveBatch = proposals.applyProposal(owner.userId, moveId);
  assertEqualOrThrow(
    `${productRow('prod-a').category_id}/${productRow('prod-a').is_active}`,
    'cat-b/0',
    'category and availability edited',
  );
  assertEqualOrThrow(productRow('prod-a').price, 4.5, 'price untouched');
  proposals.undoBatch(owner.userId, moveBatch);
  assertEqualOrThrow(
    `${productRow('prod-a').category_id}/${productRow('prod-a').is_active}`,
    'cat-a/1',
    'edits undone',
  );
  assertEqualOrThrow(
    run(owner.userId, 'catalog.product.update', {
      changes: [{ product_id: 'prod-a', field: 'category_id', value: 'cat-missing' }],
    }).ok,
    false,
    'an unknown category is rejected at prepare',
  );

  // Categories: create, edit, undo refusals.
  const catId = stageOne(owner.userId, 'catalog.category.create', {
    categories: [{ name: 'Desserts' }, { name: 'Soups' }],
  });
  assertEqualOrThrow(
    run(owner.userId, 'catalog.category.create', { categories: [{ name: 'drinks' }] }).ok,
    false,
    'a duplicate category name is rejected',
  );
  const catBatch = proposals.applyProposal(owner.userId, catId);
  const desserts = db.prepare("SELECT * FROM categories WHERE name = 'Desserts'").get();
  assertOrThrow(desserts && desserts.is_active === 1, 'category created');
  const rename = stageOne(owner.userId, 'catalog.category.update', {
    changes: [{ category_id: desserts.id, field: 'name', value: 'Sweets' }],
  });
  const renameBatch = proposals.applyProposal(owner.userId, rename);
  assertEqualOrThrow(
    statusOf(() => proposals.undoBatch(owner.userId, catBatch)),
    409,
    'a renamed category cannot be undone',
  );
  proposals.undoBatch(owner.userId, renameBatch);
  const soups = db.prepare("SELECT id FROM categories WHERE name = 'Soups'").get();
  db.prepare("UPDATE products SET category_id = ? WHERE id = 'prod-a'").run(soups.id);
  assertEqualOrThrow(
    statusOf(() => proposals.undoBatch(owner.userId, catBatch)),
    409,
    'a category with products cannot be undone',
  );
  db.prepare("UPDATE products SET category_id = 'cat-a' WHERE id = 'prod-a'").run();

  // Customers: create, partial selection, undo, refusals.
  const custId = stageOne(owner.userId, 'customers.create', {
    customers: [
      { name: 'Asha Rao', phone: NEW_PHONE, email: NEW_EMAIL, address: NEW_ADDRESS },
      { name: 'Ben Roy' },
    ],
  });
  const custProposal = pending(owner.userId).find((p: any) => p.id === custId);
  assertEqualOrThrow(custProposal.changes.length, 2, 'one change per new customer');
  const ben = custProposal.changes.find((c: any) => c.record.name === 'Ben Roy');
  const partialBatch = proposals.applyProposal(owner.userId, custId, [ben.id]);
  assertEqualOrThrow(
    db.prepare("SELECT COUNT(*) AS n FROM customers WHERE name IN ('Asha Rao','Ben Roy')").get().n,
    1,
    'partial apply writes only the selected record',
  );
  assertEqualOrThrow(
    pending(owner.userId).find((p: any) => p.id === custId).changes.length,
    1,
    'the rest stays pending',
  );
  const benRow = db.prepare("SELECT * FROM customers WHERE name = 'Ben Roy'").get();
  proposals.undoBatch(owner.userId, partialBatch);
  assertEqualOrThrow(
    customerRow(benRow.id).is_active,
    0,
    'undo of a customer create deactivates it',
  );
  const ashaBatch = proposals.applyProposal(owner.userId, custId);
  const asha = db.prepare("SELECT * FROM customers WHERE name = 'Asha Rao'").get();
  assertEqualOrThrow(asha.phone, NEW_PHONE, 'phone stored canonically');
  db.prepare(
    "INSERT INTO orders (order_number, status, customer_id) VALUES ('AI-2', 'completed', ?)",
  ).run(asha.id);
  assertEqualOrThrow(
    statusOf(() => proposals.undoBatch(owner.userId, ashaBatch)),
    409,
    'a customer with orders cannot be undone',
  );

  const edit = stageOne(owner.userId, 'customers.update', {
    changes: [
      { customer_id: 'cust-stored', field: 'email', value: 'new.address@example.test' },
      { customer_id: 'cust-stored', field: 'name', value: 'Stored Renamed' },
    ],
  });
  const editBatch = proposals.applyProposal(owner.userId, edit);
  assertEqualOrThrow(customerRow('cust-stored').email, 'new.address@example.test', 'email edited');
  proposals.undoBatch(owner.userId, editBatch);
  assertEqualOrThrow(
    `${customerRow('cust-stored').email}/${customerRow('cust-stored').name}`,
    `${STORED_EMAIL}/Stored Person`,
    'customer edits undone',
  );
  // Undo restores a legacy phone and an over-long address byte for byte.
  const LEGACY_PHONE = 'ext 98765 43210';
  const LEGACY_ADDRESS = 'L'.repeat(450);
  seedCustomer(db, 'cust-legacy', 'Legacy Person', '+919000000003');
  db.prepare('UPDATE customers SET phone = ?, address = ? WHERE id = ?').run(
    LEGACY_PHONE,
    LEGACY_ADDRESS,
    'cust-legacy',
  );
  const legacyEdit = stageOne(owner.userId, 'customers.update', {
    changes: [
      { customer_id: 'cust-legacy', field: 'phone', value: '+919000000004' },
      { customer_id: 'cust-legacy', field: 'address', value: '5 Short Road' },
    ],
  });
  const legacyBatch = proposals.applyProposal(owner.userId, legacyEdit);
  proposals.undoBatch(owner.userId, legacyBatch);
  assertEqualOrThrow(
    `${customerRow('cust-legacy').phone}|${customerRow('cust-legacy').address}`,
    `${LEGACY_PHONE}|${LEGACY_ADDRESS}`,
    'undo restores legacy phone and address verbatim',
  );
  assertEqualOrThrow(
    run(owner.userId, 'customers.update', {
      changes: [{ customer_id: 'cust-legacy', field: 'address', value: 'A'.repeat(450) }],
    }).ok,
    false,
    'a new over-long address is refused at proposal time',
  );

  // A category deactivated after staging is refused at apply.
  seedCategory(db, 'cat-late', 'Late');
  const lateMove = stageOne(owner.userId, 'catalog.product.update', {
    changes: [{ product_id: 'prod-a', field: 'category_id', value: 'cat-late' }],
  });
  db.prepare('UPDATE categories SET is_active = 0 WHERE id = ?').run('cat-late');
  assertEqualOrThrow(
    statusOf(() => proposals.applyProposal(owner.userId, lateMove)),
    400,
    'a category deactivated after staging is refused at apply',
  );
  assertEqualOrThrow(productRow('prod-a').category_id, 'cat-a', 'refused move leaves the product');

  for (const field of ['loyalty_points', 'wallet_balance', 'credit']) {
    assertEqualOrThrow(
      run(owner.userId, 'customers.update', {
        changes: [{ customer_id: 'cust-stored', field, value: '100' }],
      }).ok,
      false,
      `${field} cannot be proposed`,
    );
  }
  assertEqualOrThrow(
    run(owner.userId, 'customers.create', { customers: [{ name: 'Rich', loyalty_points: 500 }] })
      .ok,
    false,
    'a new customer cannot carry loyalty points',
  );

  // The 25 record cap.
  const many = Array.from({ length: AI_PROPOSAL_MAX_RECORDS + 1 }, (_, i) => ({
    tool: 'catalog.category.create',
    entityType: 'category',
    operation: 'create',
    field: 'record',
    record: { name: `Bulk ${i}` },
  }));
  throwsWith(
    () => proposals.createProposal(owner.userId, { changes: many }),
    /at most 25 records/,
    'more than 25 records are rejected with a clear message',
  );
  assertEqualOrThrow(
    run(owner.userId, 'catalog.category.create', {
      categories: many.map((m: any) => ({ name: m.record.name })),
    }).ok,
    false,
    'the tool refuses more than 25 records',
  );
  assertOrThrow(
    typeof proposals.createProposal(owner.userId, {
      changes: many.slice(0, AI_PROPOSAL_MAX_RECORDS),
    }) === 'string',
    'exactly 25 records are accepted',
  );
  for (const p of pending(owner.userId)) proposals.discardProposal(owner.userId, p.id);

  // Live permissions at list, apply and undo.
  const live = stageOne('mgr-ai', 'customers.create', { customers: [{ name: 'Live Check' }] });
  assertEqualOrThrow(pending('mgr-ai').length, 1, 'a manager sees their customer proposal');
  db.prepare(
    "INSERT INTO user_permission_overrides (user_id, permission_id, effect, updated_by, updated_at) VALUES ('mgr-ai', 'customers.create', 'deny', ?, datetime('now'))",
  ).run(owner.userId);
  assertEqualOrThrow(
    pending('mgr-ai').length,
    0,
    'customer proposals are hidden once the permission is gone',
  );
  assertEqualOrThrow(
    statusOf(() => proposals.applyProposal('mgr-ai', live)),
    403,
    'apply re-checks the permission',
  );
  db.prepare(
    "DELETE FROM user_permission_overrides WHERE user_id = 'mgr-ai' AND permission_id = 'customers.create'",
  ).run();
  const liveBatch = proposals.applyProposal('mgr-ai', live);
  db.prepare(
    "INSERT INTO user_permission_overrides (user_id, permission_id, effect, updated_by, updated_at) VALUES ('mgr-ai', 'customers.create', 'deny', ?, datetime('now'))",
  ).run(owner.userId);
  assertEqualOrThrow(
    proposals.listProposalsAndBatches('mgr-ai').batches.length,
    0,
    'applied customer batches are hidden too',
  );
  assertEqualOrThrow(
    statusOf(() => proposals.undoBatch('mgr-ai', liveBatch)),
    403,
    'undo re-checks the permission',
  );

  // Owner switches: turning a write tool off stops it; the kill switch stops all.
  assertOrThrow(
    settings.listSwitchableAiTools().some((t: any) => t.id === 'customers.create'),
    'owner can see the new write tools',
  );
  settings.saveAiToolSettings({ disabledReadTools: ['customers.create'] });
  assertEqualOrThrow(
    run(owner.userId, 'customers.create', { customers: [{ name: 'Off' }] }).error?.code,
    'disabled',
    'a switched-off write tool does not run',
  );
  assertOrThrow(
    !offered('customers').includes('customers_create'),
    'a switched-off write tool is not offered',
  );
  assertOrThrow(
    run(owner.userId, 'customers.update', {
      changes: [{ customer_id: 'cust-other', field: 'name', value: 'Still On' }],
    }).ok,
    'other write tools stay on',
  );
  settings.saveAiToolSettings({ disabledReadTools: [] });
  settings.saveAiToolSettings({ enabled: false });
  assertEqualOrThrow(
    run(owner.userId, 'catalog.product.create', { products: [{ name: 'Z', price: 1 }] }).error
      ?.code,
    'disabled',
    'tools off stops writes',
  );
  settings.saveAiToolSettings({ enabled: true });
  for (const p of pending(owner.userId)) proposals.discardProposal(owner.userId, p.id);

  // Privacy: the model never receives stored or typed contact data.
  const secrets = [
    STORED_PHONE,
    '9000000001',
    STORED_EMAIL,
    STORED_ADDRESS,
    NEW_PHONE,
    '9812345678',
    NEW_EMAIL,
    NEW_ADDRESS,
  ];
  const leaks = (value: unknown) =>
    secrets.filter((secret) => JSON.stringify(value).includes(secret));
  const created2 = run(owner.userId, 'customers.create', {
    customers: [
      {
        name: 'Priya Nair',
        phone: '+919800000077',
        email: NEW_EMAIL,
        address: NEW_ADDRESS,
        notes: 'Allergic to nuts',
      },
    ],
  });
  assertOrThrow(created2.ok, 'customer create stages');
  assertEqualOrThrow(leaks(created2).join(), '', 'create result carries no contact data');
  assertOrThrow(
    !JSON.stringify(created2).includes('9800000077') &&
      !JSON.stringify(created2).includes('Allergic'),
    'create result carries no phone or notes',
  );
  assertOrThrow(
    JSON.stringify(created2.data.changes[0].fields).includes('phone'),
    'it only says which fields are set',
  );
  const updated2 = run(owner.userId, 'customers.update', {
    changes: [
      { customer_id: 'cust-stored', field: 'phone', value: '+919800000088' },
      { customer_id: 'cust-stored', field: 'address', value: 'Brand New Road 1' },
    ],
  });
  assertOrThrow(updated2.ok, 'customer update stages');
  assertEqualOrThrow(leaks(updated2).join(), '', 'update result carries no stored contact data');
  assertOrThrow(
    !JSON.stringify(updated2).includes('9800000088') &&
      !JSON.stringify(updated2).includes('Brand New'),
    'update result does not echo new contact values',
  );
  const reviewed = pending(owner.userId).flatMap((p: any) => p.changes);
  assertOrThrow(
    reviewed.some((c: any) => c.before === STORED_ADDRESS),
    'the reviewing person still sees the stored values',
  );
  const duplicate = run(owner.userId, 'customers.create', {
    customers: [{ name: 'Dup', phone: STORED_PHONE }],
  });
  assertEqualOrThrow(duplicate.ok, false, 'a duplicate phone is refused');
  assertEqualOrThrow(leaks(duplicate).join(), '', 'the duplicate error carries no contact data');
  assertOrThrow(
    !JSON.stringify(duplicate).includes('Stored Person'),
    'the duplicate error does not name the stored customer',
  );
  const clash = run(owner.userId, 'customers.update', {
    changes: [{ customer_id: 'cust-other', field: 'phone', value: STORED_PHONE }],
  });
  assertEqualOrThrow(clash.ok, false, 'a clashing phone is refused');
  assertEqualOrThrow(leaks(clash).join(), '', 'the clash error carries no contact data');
  const bad = run(owner.userId, 'customers.create', {
    customers: [{ name: 'Bad', email: 'not-an-email' }],
  });
  assertEqualOrThrow(leaks(bad).join(), '', 'validation errors never echo input');
  const tools = db
    .prepare('SELECT arguments_json FROM ai_tool_calls')
    .all()
    .map((r: any) => r.arguments_json)
    .join('\n');
  assertEqualOrThrow(leaks(tools).join(), '', 'the tool-call audit holds no contact data');
  for (const p of pending(owner.userId)) proposals.discardProposal(owner.userId, p.id);

  // Renderer-supplied proposals are validated as strictly as tool ones.
  const express = require('express');
  const request = require('supertest');
  const { aiRoutes } = require('../main/routes/ai');
  let actor = owner.userId;
  const app = express();
  app.use(express.json());
  app.use((req: any, _res: unknown, next: () => void) => {
    req.user = { userId: actor };
    next();
  });
  app.use('/api/ai', aiRoutes);
  const post = (changes: unknown) => request(app).post('/api/ai/proposals').send({ changes });
  const create = (tool: string, entityType: string, record: unknown) => ({
    tool,
    entityType,
    operation: 'create',
    field: 'record',
    record,
  });
  assertEqualOrThrow(
    (await post([create('catalog.product.create', 'product', { name: 'Tea', price: 2 })])).status,
    201,
    'a valid create is accepted',
  );
  assertEqualOrThrow(
    (await post([create('catalog.product.create', 'product', { name: 'Tea' })])).status,
    400,
    'a create without a price is rejected',
  );
  assertEqualOrThrow(
    (await post([create('catalog.product.create', 'product', { name: 'Tea', price: -2 })])).status,
    400,
    'a negative price is rejected',
  );
  assertEqualOrThrow(
    (
      await post([
        create('catalog.product.create', 'product', { name: 'Tea', price: 2, tax_rate: 5 }),
      ])
    ).status,
    400,
    'a tax field is rejected',
  );
  assertEqualOrThrow(
    (await post([create('catalog.propose', 'product', { name: 'Tea', price: 2 })])).status,
    403,
    'a tool cannot create what it is not for',
  );
  assertEqualOrThrow(
    (await post([create('customers.create', 'customer', { name: 'A', loyalty_points: 9 })])).status,
    400,
    'loyalty points cannot be set',
  );
  assertEqualOrThrow(
    (await post([create('customers.create', 'customer', { name: 'A', phone: 'abc' })])).status,
    400,
    'an invalid phone is rejected',
  );
  assertEqualOrThrow(
    (await post([create('customers.create', 'customer', { name: 'A', phone: STORED_PHONE })]))
      .status,
    409,
    'a duplicate phone is rejected',
  );
  assertEqualOrThrow(
    (await post([create('catalog.category.create', 'category', { name: 'Drinks' })])).status,
    400,
    'a duplicate category is rejected',
  );
  assertEqualOrThrow(
    (
      await post([
        {
          ...create('catalog.product.create', 'product', { name: 'Tea', price: 2 }),
          operation: 'archive',
          entityId: 'prod-a',
        },
      ])
    ).status,
    400,
    'archive is not accepted from a renderer',
  );
  assertEqualOrThrow(
    (
      await post([
        {
          tool: 'customers.update',
          entityType: 'customer',
          entityId: 'cust-other',
          field: 'loyalty_points',
          before: null,
          after: '5',
        },
      ])
    ).status,
    400,
    'a customer edit of loyalty is rejected',
  );
  assertEqualOrThrow(
    (
      await post([
        {
          tool: 'customers.update',
          entityType: 'customer',
          entityId: 'cust-other',
          field: 'email',
          before: null,
          after: 'nope',
        },
      ])
    ).status,
    400,
    'a customer edit with a bad email is rejected',
  );
  assertEqualOrThrow(
    (
      await post([
        {
          tool: 'catalog.category.update',
          entityType: 'category',
          entityId: 'cat-a',
          field: 'parent_id',
          before: null,
          after: 'cat-b',
        },
      ])
    ).status,
    400,
    'a category cannot be moved',
  );
  assertEqualOrThrow(
    (
      await post(
        Array.from({ length: 26 }, (_, i) =>
          create('catalog.category.create', 'category', { name: `Cap ${i}` }),
        ),
      )
    ).status,
    400,
    'the record cap applies to renderer proposals',
  );
  actor = 'chef-ai';
  assertEqualOrThrow(
    (await post([create('customers.create', 'customer', { name: 'No Rights' })])).status,
    403,
    'a role without the permission is rejected',
  );
  actor = owner.userId;
  for (const p of pending(owner.userId)) proposals.discardProposal(owner.userId, p.id);

  // Old stored rows still list, apply and undo.
  const oldProposalId = 'old-proposal';
  db.prepare(
    "INSERT INTO ai_proposals (id,user_id,run_id,model_id,status,changes_json,created_at) VALUES (?,?,?,?,?,?,datetime('now'))",
  ).run(
    oldProposalId,
    owner.userId,
    'run-old',
    'old-model',
    'pending',
    JSON.stringify([
      {
        id: 'old-change',
        tool: 'catalog.describe',
        entityType: 'product',
        entityId: 'prod-a',
        field: 'description',
        before: productRow('prod-a').description,
        after: 'Smooth and milky',
        expectedUpdatedAt: productRow('prod-a').updated_at,
      },
    ]),
  );
  assertEqualOrThrow(
    pending(owner.userId).find((p: any) => p.id === oldProposalId).changes[0].entityName,
    'Latte',
    'an old proposal lists with its product name',
  );
  const oldBatch = proposals.applyProposal(owner.userId, oldProposalId);
  assertEqualOrThrow(
    productRow('prod-a').description,
    'Smooth and milky',
    'an old proposal applies',
  );
  proposals.undoBatch(owner.userId, oldBatch);
  assertEqualOrThrow(productRow('prod-a').description, null, 'an old batch undoes');

  // Erasing a customer also erases their details from stored proposals and batches.
  const { performRemoval } = require('../main/services/removal');
  const createdProposal = proposals.createProposal(owner.userId, {
    changes: [
      create('customers.create', 'customer', {
        name: 'Erase Me',
        phone: '+919833344455',
        email: 'erase.me@example.test',
        address: '7 Erase Road',
      }),
    ],
  });
  const createdBatch = proposals.applyProposal(owner.userId, createdProposal);
  const erasedId = db.prepare('SELECT id FROM customers WHERE name = ?').get('Erase Me').id;
  const staged = stageOne(owner.userId, 'customers.update', {
    changes: [{ customer_id: erasedId, field: 'address', value: 'Another Lane 4' }],
  });
  performRemoval('customer', erasedId, { action: 'delete' }, owner.userId, {
    skipConfirmation: true,
  });
  const stored = JSON.stringify([
    db.prepare('SELECT changes_json FROM ai_proposals').all(),
    db.prepare('SELECT applied_json, inverse_json FROM ai_batches').all(),
  ]);
  for (const secret of [
    '+919833344455',
    'erase.me@example.test',
    '7 Erase Road',
    'Erase Me',
    'Another Lane 4',
  ]) {
    assertOrThrow(!stored.includes(secret), `erasure removes ${secret} from proposals`);
  }
  assertOrThrow(
    !pending(owner.userId).some((p: any) => p.id === staged),
    'an erased customer has no pending proposal left',
  );
  assertEqualOrThrow(
    statusOf(() => proposals.undoBatch(owner.userId, createdBatch)),
    400,
    'a fully erased batch can no longer be undone',
  );

  // ai_proposals and ai_batches are never exported and are erased from backups.
  // Undoing the newest batch must leave the earlier batches on that row undoable, however far apart
  // they were applied. Stored times are one-second precise, so the clock is moved for each step.
  const realToISOString = Date.prototype.toISOString;
  let clock = Date.parse('2026-01-05T10:00:00Z');
  Date.prototype.toISOString = function () {
    return realToISOString.call(new Date(clock));
  };
  try {
    seedProduct(db, 'prod-chain', 'cat-a', 'Chain', 4.5);
    db.prepare('UPDATE products SET description = ? WHERE id = ?').run('Start', 'prod-chain');
    const applyDescription = (text: string): string => {
      clock += 60_000;
      const row = productRow('prod-chain');
      const id = proposals.createProposal(owner.userId, {
        runId: 'run-chain',
        modelId: 'test-model',
        changes: [
          {
            tool: 'catalog.describe',
            entityType: 'product',
            entityId: 'prod-chain',
            field: 'description',
            before: row.description,
            after: text,
            expectedUpdatedAt: row.updated_at,
          },
        ],
      });
      return proposals.applyProposal(owner.userId, id);
    };
    const undo = (batch: string): number => {
      clock += 60_000;
      return statusOf(() => proposals.undoBatch(owner.userId, batch));
    };
    const first = applyDescription('One');
    const second = applyDescription('Two');
    const third = applyDescription('Three');
    assertEqualOrThrow(undo(first), 409, 'an earlier batch waits for the later ones');
    assertEqualOrThrow(undo(third), 200, 'the newest batch can be undone');
    assertEqualOrThrow(undo(second), 200, 'then the one before it');
    const fourth = applyDescription('Four');
    assertEqualOrThrow(undo(fourth), 200, 'a batch applied after an undo can be undone');
    assertEqualOrThrow(undo(first), 200, 'and the first batch still can');
    assertEqualOrThrow(productRow('prod-chain').description, 'Start', 'the original text is back');

    const before = applyDescription('Five');
    clock += 60_000;
    db.prepare('UPDATE products SET price = 9, updated_at = ? WHERE id = ?').run(
      '2026-01-05 23:00:00',
      'prod-chain',
    );
    const after = applyDescription('Six');
    assertEqualOrThrow(undo(after), 200, 'the batch after a manual edit can be undone');
    assertEqualOrThrow(undo(before), 409, 'a manual edit still blocks the batch before it');
  } finally {
    Date.prototype.toISOString = realToISOString;
  }

  const extra = require('../main/db-extra-migrations');
  assertOrThrow(
    extra.AI_ERASE_TABLES.includes('ai_proposals') && extra.AI_ERASE_TABLES.includes('ai_batches'),
    'proposal tables are erase-listed',
  );
  const { databaseRoutes } = require('../main/routes/database');
  const exportApp = express();
  exportApp.use((req: any, _res: unknown, next: () => void) => {
    req.user = { userId: owner.userId, role: 'owner' };
    next();
  });
  exportApp.use('/api/database', databaseRoutes);
  const exported = await request(exportApp).get('/api/database/export');
  assertEqualOrThrow(exported.status, 200, 'export runs');
  const exportedTables = Object.keys(exported.body.data ?? exported.body.tables ?? exported.body);
  assertOrThrow(
    !exportedTables.includes('ai_proposals') && !exportedTables.includes('ai_batches'),
    'export has no proposal or batch tables',
  );
  assertOrThrow(
    db.prepare('SELECT COUNT(*) AS n FROM ai_batches').get().n > 0,
    'batches exist before erasure',
  );
  clearAiPrivateDataForBackup(db);
  assertEqualOrThrow(
    db.prepare('SELECT COUNT(*) AS n FROM ai_batches').get().n +
      db.prepare('SELECT COUNT(*) AS n FROM ai_proposals').get().n,
    0,
    'proposals and batches are erased from backups',
  );

  console.log('✓ AI proposal writes');
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error(err);
    process.exit(1);
  });
