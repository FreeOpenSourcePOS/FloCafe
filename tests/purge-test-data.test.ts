/**
 * Clearing practice sales keeps the store setup and leaves a restorable database.
 *
 * Usage: node tests/run-electron-node-test.cjs tests/purge-test-data.test.ts
 */
import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

const Module = require('module');
const originalLoad = Module._load;
const testDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flo-purge-test-data-'));
Module._load = function (request: string) {
  if (request === 'electron') {
    return {
      app: {
        isPackaged: true,
        getPath: () => testDir,
        getVersion: () => 'test',
      },
      safeStorage: {
        isEncryptionAvailable: () => true,
        encryptString: (s: string) => Buffer.from(s, 'utf8'),
        decryptString: (b: Buffer) => b.toString('utf8'),
      },
    };
  }
  return originalLoad.apply(this, arguments);
};

const express = require('express');
const request = require('supertest');
const {
  initDatabase,
  getDatabase,
  closeDatabase,
  getTables,
  getBackupDir,
  generateOrderNumber,
  generateBillNumber,
  nextZNumber,
  now,
  restoreBackup,
  validateInventoryLedgerDatabase,
} = require('../main/db');
const { databaseToolsRoutes } = require('../main/routes/database-tools');
const { resetMasterPin } = require('../main/services/master-pin');
const { setLocalBackupEnabled, listLocalBackups } = require('../main/services/local-backup');
const { PURGED_TABLES } = require('../main/services/test-data-purge');

// Every table the purge leaves alone. A new table must be added here or to PURGED_TABLES.
const KEPT_TABLES = `
  _flo_meta addon_group_product addon_groups addons ai_batches ai_capability_assignments
  ai_confirmations ai_conversations ai_generated_assets ai_mcp_tokens ai_messages ai_model_pricing
  ai_proposals ai_provider_models ai_providers ai_tool_calls ai_usage api_keys audit_log
  audit_prune_window auth_audit_log authorization_audit_log categories category_addon_groups
  counters country_pack_versions country_packs coupon_codes coupons customer_display_tokens
  customer_vehicles customers diagnostics_delivery_gaps diagnostics_hourly_aggregates
  expense_categories installed_print_templates integration_events integration_mappings
  inventory_csv_batches kds_pairing_tokens kitchen_stations local_diagnostics
  manual_payment_methods menu_field_changes merchant_print_templates notification_sounds
  partner_connections partner_menu_mappings partner_push_queue payment_method_merges
  payment_methods printers product_image_versions product_variants products recipe_items recipes
  revoked_tokens role_menu_access role_permission_overrides settings station_users
  store_diagnostics_outbox supplies support_ticket_outbox table_qr_codes tables tax_categories
  tax_config_audit tax_overrides tax_rules user_menu_access user_permission_overrides users
  webhook_deliveries webhook_endpoints whatsapp_blocklist
`
  .trim()
  .split(/\s+/);

function count(table: string): number {
  return getDatabase().prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n;
}

function checkTableLists(): void {
  const db = getDatabase();
  const purged = PURGED_TABLES as string[];
  const listed = new Set([...purged, ...KEPT_TABLES]);
  assert.deepEqual(
    getTables(db).filter((table: string) => !listed.has(table)),
    [],
    'every table is either cleared or explicitly kept',
  );
  assert.deepEqual(
    purged.filter((table) => KEPT_TABLES.includes(table)),
    [],
    'no table is on both lists',
  );
  for (const table of getTables(db)) {
    for (const key of db.pragma(`foreign_key_list(${table})`) as {
      table: string;
      on_delete: string;
    }[]) {
      const parent = purged.indexOf(key.table);
      if (parent === -1 || key.table === table || key.on_delete !== 'NO ACTION') continue;
      const child = purged.indexOf(table);
      assert.ok(child !== -1 && child < parent, `${table} is cleared before ${key.table}`);
    }
  }
}

function seedStore(): void {
  const db = getDatabase();
  const at = now();
  const run = (sql: string, ...args: unknown[]) => db.prepare(sql).run(...args);
  const setting = (key: string, value: string) =>
    run(
      'INSERT OR REPLACE INTO settings (key, value, updated_at) VALUES (?, ?, ?)',
      key,
      value,
      at,
    );
  setting('country', 'IN');
  setting('currency', 'INR');
  setting('timezone', 'Asia/Kolkata');
  for (const [id, role] of [
    ['owner', 'owner'],
    ['cashier', 'cashier'],
  ]) {
    run(
      "INSERT INTO users (id, name, password, role, is_active) VALUES (?, ?, 'hash', ?, 1)",
      id,
      id,
      role,
    );
  }
  run("INSERT INTO categories (id, name) VALUES ('cat', 'Coffee')");
  run(`INSERT INTO products (id, category_id, name, price, track_inventory, stock_quantity)
       VALUES ('beans', 'cat', 'Beans', 250, 1, 7), ('latte', 'cat', 'Latte', 100, 0, 0)`);
  run(`INSERT INTO product_variants (id, product_id, name, price, track_inventory, stock_quantity)
       VALUES ('beans-small', 'beans', 'Small', 100, 1, 4)`);
  run("INSERT INTO addon_groups (id, name) VALUES ('milk', 'Milk')");
  run(`INSERT INTO addons (id, addon_group_id, name, price, track_inventory, stock_quantity)
       VALUES ('oat', 'milk', 'Oat', 20, 1, 3)`);
  run(`INSERT INTO supplies (id, name, base_unit, stock_quantity, unit_cost)
       VALUES ('sugar', 'Sugar', 'g', -40, 0.5), ('salt', 'Salt', 'g', 0, NULL)`);
  run(`INSERT INTO inventory_movements
         (product_id, variant_id, addon_id, quantity_delta, movement_type, actor_user_id, stock_after)
       VALUES ('beans', 'beans-small', NULL, 4, 'adjustment', 'owner', 4),
              (NULL, NULL, 'oat', 3, 'adjustment', 'owner', 3)`);
  run(
    "INSERT INTO customers (id, name, phone, tag_counts) VALUES ('c1', 'Asha', '+919800000001', '{\"veg\":2}')",
  );
  run(`INSERT INTO tables (id, number, status, reservation_customer_id)
       VALUES ('t1', 'T1', 'occupied', NULL), ('t2', 'T2', 'reserved', 'c1')`);
  run(`INSERT INTO partner_push_queue (dedupe_key, provider, kind, payload_json, next_attempt_at)
       VALUES ('a', 'mock', 'status', '{}', 0), ('b', 'mock', 'menu', '{}', 0)`);
  run(
    `INSERT INTO coupons (id, name, discount_type, value, created_by, created_at, updated_at)
       VALUES ('cp', 'Ten', 'percentage', 10, 'owner', ?, ?)`,
    at,
    at,
  );
}

/** One linked record of each main kind, so a wrong delete order would hit a foreign key. */
function seedSales(): { orderId: number; orderNumber: string } {
  const db = getDatabase();
  const at = now();
  const run = (sql: string, ...args: unknown[]) => db.prepare(sql).run(...args);
  const orderNumber = generateOrderNumber();
  const orderId = Number(
    run(
      `INSERT INTO orders (order_number, table_id, customer_id, user_id, status, subtotal, total, created_at)
       VALUES (?, 't1', 'c1', 'owner', 'completed', 250, 250, ?)`,
      orderNumber,
      at,
    ).lastInsertRowid,
  );
  const itemId = run(
    `INSERT INTO order_items (order_id, product_id, product_name, unit_price, quantity, subtotal, total)
     VALUES (?, 'beans', 'Beans', 250, 1, 250, 250)`,
    orderId,
  ).lastInsertRowid;
  run(
    "INSERT INTO order_item_addons (order_item_id, addon_id, addon_name, price, created_at) VALUES (?, 'oat', 'Oat', 20, ?)",
    itemId,
    at,
  );
  const billId = run(
    `INSERT INTO bills (bill_number, order_id, customer_id, subtotal, total, paid_amount, payment_status, created_at)
     VALUES (?, ?, 'c1', 250, 250, 250, 'paid', ?)`,
    generateBillNumber(),
    orderId,
    at,
  ).lastInsertRowid;
  run('INSERT INTO bill_items (bill_id, order_item_id, quantity) VALUES (?, ?, 1)', billId, itemId);
  run(
    `INSERT INTO refunds (bill_id, order_item_id, amount_cents, method, reason, approved_by, created_by, created_at)
     VALUES (?, ?, 100, 'cash', 'test', 'owner', 'owner', ?)`,
    billId,
    itemId,
    at,
  );
  run(
    "INSERT INTO order_audit_log (order_id, order_item_id, actor_user_id, action) VALUES (?, ?, 'owner', 'refund_issued')",
    orderId,
    itemId,
  );
  run("INSERT INTO print_logs (bill_id, user_id, print_type) VALUES (?, 'owner', 'bill')", billId);
  run(
    "INSERT INTO loyalty_ledger (customer_id, bill_id, type, amount) VALUES ('c1', ?, 'credit', 25)",
    billId,
  );
  run(
    `INSERT INTO inventory_movements (product_id, quantity_delta, movement_type, actor_user_id, stock_after)
     VALUES ('beans', 8, 'adjustment', 'owner', 8), ('beans', -1, 'sale', 'owner', 7)`,
  );
  run("INSERT INTO retired_bill_numbers (bill_number) VALUES ('OLD-1')");
  nextZNumber();
  return { orderId, orderNumber };
}

async function run(): Promise<void> {
  initDatabase();
  checkTableLists();
  seedStore();
  const first = seedSales();
  resetMasterPin('1234');
  setLocalBackupEnabled(true);

  let user = { userId: 'owner', role: 'owner' };
  const app = express();
  app.use(express.json());
  app.use((req: any, _res: unknown, next: () => void) => {
    req.user = user;
    next();
  });
  app.use('/api/db-tools', databaseToolsRoutes);
  const purge = (body: Record<string, unknown>) =>
    request(app).post('/api/db-tools/purge-transactions').send(body);
  const valid = { confirmation_phrase: 'CLEAR TEST DATA', master_pin: '1234' };

  const impact = await request(app).get('/api/db-tools/purge-transactions-impact');
  assert.equal(impact.status, 200);
  assert.equal(impact.body.orders, 1);
  assert.equal(impact.body.bills, 1);
  assert.ok(impact.body.first_order_at);

  // Refusals change nothing.
  assert.equal((await purge({ ...valid, confirmation_phrase: 'clear test data' })).status, 400);
  assert.notEqual((await purge({ ...valid, master_pin: '9999' })).status, 200);
  user = { userId: 'cashier', role: 'cashier' };
  assert.equal((await purge(valid)).status, 403, 'a cashier cannot clear sales');
  user = { userId: 'owner', role: 'owner' };
  assert.equal(count('orders'), 1, 'refused requests delete nothing');

  const events = getDatabase();
  for (const type of [
    'order.created',
    'bill.paid',
    'table.status_changed',
    'menu.product.updated',
  ]) {
    events
      .prepare(
        "INSERT INTO integration_events (id, type, occurred_at, actor_type, data_json) VALUES (?, ?, ?, 'system', '{}')",
      )
      .run(`e-${type}`, type, now());
    events
      .prepare(
        "INSERT INTO webhook_deliveries (endpoint_id, event_id, event_type, payload_json, created_at) VALUES ('hook', ?, ?, '{}', ?)",
      )
      .run(`e-${type}`, type, now());
  }
  events
    .prepare(
      "INSERT INTO channel_orders (id, gateway_order_id, source, order_type, display_number, payload_json, received_at, expires_at) VALUES ('co', 'g1', 'qr', 'dine_in', 'Q-0041', '{}', ?, ?)",
    )
    .run(now(), now());

  // An unfinished provider payment or refund needs its local row for the provider's later report.
  const payment = getDatabase();
  payment
    .prepare(
      "INSERT INTO online_payment_attempts (id, channel_order_id, provider_id, provider_reference, amount_minor, currency, status, checkout_url, expires_at, created_at, updated_at) VALUES ('pay', 'co', 'razorpay', 'ref', 100, 'INR', 'pending', '', ?, ?, ?)",
    )
    .run(now(), now(), now());
  assert.equal((await purge(valid)).status, 409, 'a pending online payment blocks the purge');
  payment
    .prepare(
      "UPDATE online_payment_attempts SET status = 'needs_attention', last_error = 'refund_pending'",
    )
    .run();
  assert.equal((await purge(valid)).status, 409, 'a pending refund blocks the purge');
  assert.equal(count('orders'), 1, 'a blocked purge deletes nothing');
  payment
    .prepare("UPDATE online_payment_attempts SET status = 'refunded', last_error = NULL")
    .run();

  // A failed backup stops the purge.
  const backupDir = getBackupDir();
  fs.rmSync(backupDir, { recursive: true, force: true });
  fs.writeFileSync(backupDir, 'not a folder');
  assert.equal((await purge(valid)).status, 500);
  assert.equal(count('orders'), 1, 'nothing is deleted without a backup');
  fs.rmSync(backupDir);

  // A failure in the last step rolls back every earlier delete.
  getDatabase().exec(
    "CREATE TRIGGER purge_fail BEFORE DELETE ON sequences BEGIN SELECT RAISE(ABORT, 'boom'); END",
  );
  assert.equal((await purge(valid)).status, 500);
  assert.equal(count('orders'), 1, 'a late failure keeps the orders');
  assert.equal(count('refunds'), 1, 'a late failure keeps the refunds');
  getDatabase().exec('DROP TRIGGER purge_fail');

  const kept = [
    'users',
    'products',
    'product_variants',
    'addons',
    'supplies',
    'customers',
    'coupons',
  ];
  const keptBefore = kept.map(count);
  const settingsBefore = getDatabase()
    .prepare('SELECT key, value FROM settings ORDER BY key')
    .all();
  getDatabase()
    .prepare("INSERT INTO settings (key, value, updated_at) VALUES ('channel_order_seq', '41', ?)")
    .run(now());
  const localCopies = listLocalBackups().length;

  const done = await purge(valid);
  assert.equal(done.status, 200, JSON.stringify(done.body));
  assert.equal(done.body.cleared.orders, 1);
  assert.equal(done.body.localBackupFailed, false);
  assert.equal(
    listLocalBackups().length,
    localCopies + 1,
    'a copy goes to the local backup folder',
  );
  const backupPath = path.join(backupDir, done.body.filename);
  assert.ok(fs.existsSync(backupPath), 'the recovery backup exists');

  const db = getDatabase();
  for (const table of PURGED_TABLES as string[]) {
    const expected = { inventory_movements: 3, supply_movements: 1 }[table] ?? 0;
    assert.equal(count(table), expected, `${table} after the purge`);
  }
  assert.deepEqual(kept.map(count), keptBefore, 'the setup is kept');
  assert.deepEqual(
    db.prepare('SELECT key, value FROM settings ORDER BY key').all(),
    settingsBefore,
    'settings are kept',
  );
  assert.equal(
    db
      .prepare('SELECT COUNT(*) AS n FROM orders_search_fts WHERE orders_search_fts MATCH ?')
      .get(`"${first.orderNumber}"`).n,
    0,
    'the order search index is empty',
  );
  assert.deepEqual(
    db.prepare('SELECT kind FROM partner_push_queue').all(),
    [{ kind: 'menu' }],
    'queued menu pushes are kept',
  );
  assert.deepEqual(
    db.prepare('SELECT DISTINCT status, reservation_customer_id FROM tables').all(),
    [{ status: 'available', reservation_customer_id: null }],
    'tables are free',
  );
  assert.equal(
    db.prepare("SELECT tag_counts FROM customers WHERE id = 'c1'").get().tag_counts,
    null,
  );

  assert.deepEqual(
    db.prepare("SELECT type FROM integration_events WHERE id LIKE 'e-%'").all(),
    [{ type: 'menu.product.updated' }],
    'integrations cannot read a deleted sale',
  );
  assert.deepEqual(
    db.prepare('SELECT event_type FROM webhook_deliveries').all(),
    [{ event_type: 'menu.product.updated' }],
    'webhooks do not send a deleted sale',
  );
  assert.equal(
    db.prepare("SELECT 1 FROM settings WHERE key = 'channel_order_seq'").get(),
    undefined,
    'channel order numbers restart',
  );

  // Stock counts stay and still have a ledger that explains them.
  assert.equal(
    db.prepare("SELECT stock_quantity FROM products WHERE id = 'beans'").get().stock_quantity,
    7,
  );
  assert.deepEqual(
    db.prepare('SELECT supply_id, stock_after, reference_type FROM supply_movements').all(),
    [
      {
        supply_id: 'sugar',
        stock_after: -40,
        reference_type: 'opening_balance',
      },
    ],
  );
  assert.equal(validateInventoryLedgerDatabase(db), null, 'stock passes the restore check');
  assert.deepEqual(db.pragma('foreign_key_check'), []);

  const audit = db
    .prepare("SELECT actor_id, details_json FROM audit_log WHERE action = 'database.cleared'")
    .all();
  assert.equal(audit.length, 1, 'one audit entry records the purge');
  assert.equal(audit[0].actor_id, 'owner');
  assert.equal(JSON.parse(audit[0].details_json).backup, done.body.filename);

  // Numbers restart; row ids do not, so old audit entries never point at a new order.
  const next = seedSales();
  assert.equal(next.orderNumber, first.orderNumber, 'order numbers restart');
  assert.ok(next.orderId > first.orderId, 'order ids are not reused');
  assert.equal(nextZNumber(), 2, 'the Z counter restarted');

  const restored = restoreBackup(backupPath, true);
  assert.equal(restored.success, true, JSON.stringify(restored));
  assert.equal(
    getDatabase().prepare('SELECT id FROM orders').get().id,
    first.orderId,
    'the backup brings the test sales back',
  );
  console.log('Test data purge checks passed');
}

run()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => {
    try {
      closeDatabase();
    } catch {}
    Module._load = originalLoad;
    fs.rmSync(testDir, { recursive: true, force: true });
  });
