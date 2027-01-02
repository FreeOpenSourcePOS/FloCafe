/**
 * Migration 172: order_items.added_by, filled from the order audit log.
 *
 * Usage: node tests/run-electron-node-test.cjs tests/migration-v172-order-item-added-by.test.ts
 */
const Module = require('module');
const originalLoad = Module._load;
const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('node:assert/strict');
const testDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flo-migration-v172-'));
Module._load = function (request: string, parent: unknown, isMain: boolean) {
  if (request === 'electron')
    return { app: { isPackaged: true, getPath: () => testDir, getVersion: () => 'test' } };
  return originalLoad.apply(this, arguments as any);
};

const {
  initDatabase,
  getDatabase,
  getCurrentSchemaVersion,
  MIGRATIONS,
  closeDatabase,
} = require('../main/db');
const { orderItemAddedBy } = require('../main/db-added-by-backfill');

function main() {
  const all = MIGRATIONS.slice();
  MIGRATIONS.length = 0;
  MIGRATIONS.push(...all.filter((m: any) => m.version <= 171));
  try {
    initDatabase();
  } catch (error: any) {
    if (String(error?.message || '').includes('NODE_MODULE_VERSION')) process.exit(77);
    throw error;
  }
  let db = getDatabase();
  assert.equal(getCurrentSchemaVersion(), 171);

  for (const id of ['ann', 'bob', 'cat'])
    db.prepare(
      `INSERT INTO users (id, email, password, name, role, is_active) VALUES (?, ?, 'x', ?, 'server', 1)`,
    ).run(id, `${id}@test.local`, id);
  const order = (id: number, userId: string | null) =>
    db
      .prepare(
        `INSERT INTO orders (id, order_number, user_id, type, status) VALUES (?, ?, ?, 'takeaway', 'completed')`,
      )
      .run(id, `M-${id}`, userId);
  order(1, 'ann');
  order(2, 'bob');
  order(3, null);
  const item = (id: number, orderId: number, status = 'served') =>
    db
      .prepare(
        `INSERT INTO order_items (id, order_id, product_id, product_name, unit_price, quantity, subtotal, total, status, updated_at)
         VALUES (?, ?, 'p', 'P', 1, 1, 1, 1, ?, '2026-01-01 00:00:00')`,
      )
      .run(id, orderId, status);
  const audit = (
    orderId: number,
    itemId: number | null,
    actor: string,
    action: string,
    details: object | string | null,
  ) =>
    db
      .prepare(
        `INSERT INTO order_audit_log (order_id, order_item_id, actor_user_id, action, details_json)
         VALUES (?, ?, ?, ?, ?)`,
      )
      .run(
        orderId,
        itemId,
        actor,
        action,
        typeof details === 'string' || details === null ? details : JSON.stringify(details),
      );
  const added = (orderId: number, actor: string, ids: unknown, extra: object = {}) =>
    audit(orderId, null, actor, 'items_added', { item_ids: ids, ...extra });
  const edited = (actor: string, oldId: number, newId: number, kind: string, superseded: boolean) =>
    audit(1, oldId, actor, 'item_edited', { kind, superseded, new_item_id: newId });
  const move = { from_order_id: 1, to_order_id: 2, quantity: 1 };

  // Line 1 has no audit row; line 2 was added by cat, then named again by a table move.
  item(1, 1);
  item(2, 1);
  added(1, 'cat', [2]);
  added(2, 'bob', [2], { from_order_id: 1 });
  // A quantity edit that supersedes inherits: a known credit (3 to 4), then a default one (5 to 6).
  item(3, 1, 'cancelled');
  item(4, 1);
  added(1, 'bob', [3]);
  edited('cat', 3, 4, 'quantity', true);
  item(5, 1, 'cancelled');
  item(6, 1);
  edited('cat', 5, 6, 'quantity', true);
  // A replacement and a started quantity increase belong to the editor.
  item(7, 1);
  edited('cat', 1, 7, 'replacement', true);
  item(8, 1);
  edited('cat', 1, 8, 'quantity', false);
  // Whole moves onto bob's order: unknown credit takes the source owner, known credit stays.
  item(9, 2);
  audit(2, 9, 'cat', 'item_moved', move);
  item(10, 2);
  added(1, 'cat', [10]);
  audit(2, 10, 'bob', 'item_moved', move);
  // Partial moves log the new line on the target, then the remaining line on the source.
  item(11, 1);
  item(12, 2);
  added(1, 'cat', [11]);
  audit(2, 12, 'bob', 'item_moved', move);
  audit(1, 11, 'bob', 'item_moved', move);
  item(13, 1);
  item(14, 2);
  audit(2, 14, 'cat', 'item_moved', move);
  audit(1, 13, 'cat', 'item_moved', move);
  // Nobody took this order, and moving its line does not invent somebody.
  item(15, 3);
  item(16, 1, 'void_adjustment');
  item(17, 1);

  // Damaged rows are skipped.
  added(1, 'cat', 'not-a-list');
  added(1, 'cat', [null, 'x', -1, 99999]);
  audit(1, null, 'cat', 'items_added', '{broken');
  audit(1, null, 'cat', 'items_added', null);
  audit(1, null, 'cat', 'item_moved', 'null');
  db.pragma('foreign_keys = OFF');
  audit(999, 99998, 'ghost', 'item_moved', { from_order_id: 998, to_order_id: 999 });
  audit(999, 99997, 'ghost', 'item_edited', {
    kind: 'quantity',
    superseded: true,
    new_item_id: 5e6,
  });
  db.pragma('foreign_keys = ON');
  // The pass reads in batches; a row well past the first one still counts.
  for (let i = 0; i < 1200; i++) added(1, 'bob', []);
  added(1, 'cat', [17]);

  closeDatabase();
  MIGRATIONS.length = 0;
  MIGRATIONS.push(...all);
  initDatabase();
  db = getDatabase();
  assert.equal(getCurrentSchemaVersion(), 172);

  const credits = () =>
    Object.fromEntries(
      db
        .prepare('SELECT id, added_by FROM order_items ORDER BY id')
        .all()
        .map((row: any) => [row.id, row.added_by]),
    );
  const expected = {
    1: 'ann',
    2: 'cat',
    3: 'bob',
    4: 'bob',
    5: 'ann',
    6: 'ann',
    7: 'cat',
    8: 'cat',
    9: 'ann',
    10: 'cat',
    11: 'cat',
    12: 'cat',
    13: 'ann',
    14: 'ann',
    15: null,
    16: null,
    17: 'cat',
  };
  assert.deepEqual(credits(), expected);
  assert.equal(
    db
      .prepare("SELECT COUNT(*) AS n FROM order_items WHERE updated_at != '2026-01-01 00:00:00'")
      .get().n,
    0,
    'the backfill is not an edit of any line',
  );

  // Running again changes nothing, including credit written since.
  db.prepare("UPDATE order_items SET added_by = 'bob' WHERE id = 1").run();
  orderItemAddedBy(db);
  assert.deepEqual(credits(), { ...expected, 1: 'bob' });
  closeDatabase();

  fs.rmSync(testDir, { recursive: true, force: true });
  fs.mkdirSync(testDir, { recursive: true });
  initDatabase();
  db = getDatabase();
  assert.equal(getCurrentSchemaVersion(), 172);
  const columns = db.pragma('table_info(order_items)').map((column: any) => column.name);
  assert.ok(columns.includes('added_by'), 'a fresh database has the column');
  closeDatabase();
  console.log('migration-v172-order-item-added-by: all assertions passed');
}

try {
  main();
} catch (err) {
  console.error('Test crashed:', err);
  process.exit(1);
}
