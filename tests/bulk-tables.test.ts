/**
 * Bulk table creation and editing, permanent deletion with order history, and migration 165.
 * Run: node tests/run-electron-node-test.cjs tests/bulk-tables.test.ts
 */
const Module = require('module');
const originalLoad = Module._load;
const fs = require('fs');
const os = require('os');
const path = require('path');
const testDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flo-bulk-tables-'));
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
  api,
  assertOrThrow,
  assertEqualOrThrow,
  closeDatabase,
  getDatabase,
  now,
} = require('./helpers/test-setup');
const { initDatabase, getCurrentSchemaVersion, MIGRATIONS } = require('../main/db');
const { shapeFor, placeTables, canvasAspect } = require('../shared/table-layout');

const columns = (db: any, table: string) =>
  (db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map((c) => c.name);

function testMigration(): void {
  const original = MIGRATIONS.slice();
  MIGRATIONS.length = 0;
  MIGRATIONS.push(...original.filter((m: any) => m.version <= 164));
  initDatabase();
  const db = getDatabase();
  assertOrThrow(!columns(db, 'tables').includes('shape'), 'no shape before v165');
  db.prepare("INSERT INTO tables (id, number, capacity) VALUES ('old', 'Old 1', 6)").run();
  db.prepare("INSERT INTO orders (order_number, table_id) VALUES ('O-1', 'old')").run();
  const migration = original.find((m: any) => m.version === 165);
  migration.up();
  migration.up();
  const row = db.prepare("SELECT * FROM tables WHERE id = 'old'").get();
  assertEqualOrThrow(row.shape, null, 'an existing table keeps following its capacity');
  assertEqualOrThrow(row.number, 'Old 1', 'an existing table is kept');
  assertEqualOrThrow(
    db.prepare("SELECT table_name FROM orders WHERE order_number = 'O-1'").get().table_name,
    null,
    'an existing order is not rewritten',
  );
  MIGRATIONS.length = 0;
  MIGRATIONS.push(...original);
  closeDatabase();
  fs.rmSync(testDir, { recursive: true, force: true });
  fs.mkdirSync(testDir, { recursive: true });
  assertOrThrow(original[original.length - 1].version >= 165, 'migration 165 is registered');
}

/** No two outlines may touch at the size the canvas really gets. */
function assertNoOverlap(rows: any[], label: string): void {
  const height = 1000 / canvasAspect(rows.map((r) => ({ x: r.position_x, y: r.position_y })));
  rows.forEach((a, i) => {
    const boxA = shapeFor(a.capacity, 1, a.shape);
    if (![a.position_x, a.position_y].every((value) => value >= 0 && value <= 100)) {
      throw new Error(`${label}: ${a.number} is off the canvas`);
    }
    for (const b of rows.slice(i + 1)) {
      const boxB = shapeFor(b.capacity, 1, b.shape);
      const dx = Math.abs(a.position_x - b.position_x) * 10;
      const dy = (Math.abs(a.position_y - b.position_y) / 100) * height;
      if (dx < (boxA.w + boxB.w) / 2 && dy < (boxA.h + boxB.h) / 2) {
        throw new Error(`${label}: ${a.number} covers ${b.number}`);
      }
    }
  });
}

async function main() {
  testMigration();
  const db = initTestDb();
  assertEqualOrThrow(
    getCurrentSchemaVersion(),
    MIGRATIONS[MIGRATIONS.length - 1].version,
    'fresh store is current',
  );
  const { authHeader } = seedOwnerUser(db);
  const app = createApp({
    '/api/tables': require('../main/routes/tables').tableRoutes,
    '/api/removal': require('../main/routes/removal').removalRoutes,
    '/api/orders': require('../main/routes/orders').orderRoutes,
    '/api/reports': require('../main/routes/reports').reportRoutes,
  });
  const { baseUrl, server } = await startServer(app);
  const call = (method: string, url: string, body?: unknown) =>
    api(baseUrl, url, {
      method,
      headers: authHeader,
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
  const bulk = (body: object) => call('POST', '/api/tables/bulk', { separator: 'none', ...body });
  const total = () => db.prepare('SELECT COUNT(*) AS n FROM tables').get().n;
  const floor = (name: string) => db.prepare('SELECT * FROM tables WHERE floor = ?').all(name);
  const audits = (action: string) =>
    db.prepare('SELECT COUNT(*) AS n FROM audit_log WHERE action = ?').get(action).n;

  try {
    // ── The three batches ──
    const batches = [
      { floor: 'Main', prefix: '', start: 1, end: 30 },
      { floor: 'Upstairs', prefix: 'U', start: 1, end: 15, shape: 'round' },
      { floor: 'Garden', prefix: 'G', start: 1, end: 20, capacity: 6 },
    ];
    const before = total();
    const auditsBefore = audits('table.created');
    for (const batch of batches) {
      const preview = await bulk({ ...batch, dry_run: true });
      assertEqualOrThrow(preview.status, 200, `${batch.floor} preview`);
      const names = preview.data.tables.map((row: any) => row.number);
      const count = total();
      const created = await bulk({ ...batch, expected: names });
      assertEqualOrThrow(created.status, 201, `${batch.floor} created`);
      assertEqualOrThrow(total() - count, names.length, `${batch.floor} matches its preview`);
      assertEqualOrThrow(created.data.unplaced, 0, `${batch.floor} fits on the plan`);
      assertNoOverlap(floor(batch.floor), batch.floor);
    }
    assertEqualOrThrow(total() - before, 65, '65 tables in three batches');
    assertEqualOrThrow(audits('table.created') - auditsBefore, 3, 'one audit entry per batch');
    assertEqualOrThrow(
      floor('Upstairs')
        .map((t: any) => t.number)
        .includes('U15'),
      true,
      'prefix without separator',
    );
    assertEqualOrThrow(floor('Main')[0].capacity, 4, 'four seats by default');
    assertEqualOrThrow(floor('Main')[0].shape, null, 'automatic shape by default');

    // ── Duplicates, exclusions, separators ──
    const one = (n: string) => db.prepare('SELECT * FROM tables WHERE number = ?').get(n);
    await call('POST', `/api/tables/${one('U3').id}/deactivate`);
    const mixed = { floor: 'Upstairs', prefix: 'U', start: 2, end: 18, exclude: [17] };
    const plan = (await bulk({ ...mixed, dry_run: true })).data.tables;
    const outcome = (n: string) => plan.find((row: any) => row.number === n).outcome;
    assertEqualOrThrow(outcome('U2'), 'exists', 'an existing name is flagged');
    assertEqualOrThrow(outcome('U3'), 'exists_inactive', 'a deactivated name is flagged');
    assertEqualOrThrow(outcome('U17'), 'excluded', 'an excluded number is flagged');
    let res = await bulk({ ...mixed, expected: ['U16'] });
    assertEqualOrThrow(res.status, 409, 'a changed preview is refused');
    assertOrThrow(!one('U16'), 'and writes nothing');
    assertEqualOrThrow((await bulk(mixed)).status, 201, 'the rest is created');
    assertOrThrow(one('U16') && one('U18') && !one('U17'), 'only new names are created');
    assertNoOverlap(
      floor('Upstairs').filter((t: any) => t.position_x !== null),
      'second batch',
    );
    assertEqualOrThrow(
      (await bulk(mixed)).data.code,
      'BULK_TABLES_EMPTY',
      'nothing left to create',
    );
    await bulk({ floor: null, prefix: 'Bar', separator: 'hyphen', start: 1, end: 1 });
    await bulk({ floor: null, prefix: ' Bar ', separator: 'space', start: 2, end: 2 });
    assertOrThrow(one('Bar-1') && one('Bar 2'), 'separators');
    assertEqualOrThrow(one('Bar-1').position_x, null, 'no area, no place on the plan');

    // ── Bad input ──
    for (const [label, bad] of Object.entries({
      reversed: { start: 5, end: 4 },
      negative: { start: -1, end: 4 },
      fraction: { start: 1.5, end: 4 },
      text: { start: '1', end: 4 },
      missing: { start: 1 },
      'too many': { start: 1, end: 201 },
      capacity: { start: 900, end: 901, capacity: 0 },
      shape: { start: 900, end: 901, shape: 'star' },
      separator: { start: 900, end: 901, separator: 'toString' },
      exclude: { start: 900, end: 901, exclude: ['x'] },
      prefix: { start: 900, end: 901, prefix: 'x'.repeat(21) },
    })) {
      res = await bulk({ floor: 'Main', ...bad });
      assertEqualOrThrow(res.data.code, 'BULK_TABLES_INVALID', `${label} is refused`);
    }
    const crowd = await bulk({ floor: 'Hall', prefix: 'H', start: 1, end: 200 });
    assertEqualOrThrow(crowd.status, 201, '200 tables is allowed');
    const placedHall = floor('Hall').filter((t: any) => t.position_x !== null);
    assertEqualOrThrow(placedHall.length, 200 - crowd.data.unplaced, 'the rest waits in the tray');
    assertOrThrow(crowd.data.unplaced > 0, 'a full plan leaves tables unplaced');
    assertNoOverlap(placedHall, 'full plan');
    const around = [{ x: 50, y: 50, capacity: 10, shape: null }];
    const placed = placeTables(around, Array(10).fill({ capacity: 4, shape: null }));
    assertNoOverlap(
      [...around, ...placed.map((p: any) => ({ ...p, capacity: 4, shape: null }))].map((p, i) => ({
        ...p,
        number: String(i),
        position_x: p.x,
        position_y: p.y,
      })),
      'around an existing table',
    );

    // ── Bulk edit ──
    const seedOrder = (tableId: string, status: string) =>
      Number(
        db
          .prepare(
            `INSERT INTO orders (order_number, table_id, type, status, total, created_at, updated_at)
             VALUES (?, ?, 'dine_in', ?, 50, ?, ?)`,
          )
          .run(`B-${tableId}`, tableId, status, now(), now()).lastInsertRowid,
      );
    const [g1, g2, g3, g4] = ['G1', 'G2', 'G3', 'G4'].map((n) => one(n).id);
    seedOrder(g2, 'preparing');
    db.prepare(
      "INSERT INTO held_orders (id, table_id, items, created_at) VALUES ('h1', ?, '[]', ?)",
    ).run(g3, now());
    res = await call('POST', '/api/tables/bulk-update', {
      ids: [g1, g2, g3, 'gone'],
      floor: 'Main',
      capacity: 8,
      shape: 'square',
    });
    assertEqualOrThrow(res.data.updated, 1, 'the free table is changed');
    assertEqualOrThrow(
      res.data.skipped.map((s: any) => s.reason).join(),
      'open_order,held_order,not_found',
      'busy tables are reported',
    );
    const moved = one('G1');
    assertEqualOrThrow(
      `${moved.floor},${moved.capacity},${moved.shape}`,
      'Main,8,square',
      'changed',
    );
    assertNoOverlap(
      floor('Main').filter((t: any) => t.position_x !== null),
      'moved into Main',
    );
    assertEqualOrThrow(one('G2').floor, 'Garden', 'a busy table stays');
    res = await call('POST', '/api/tables/bulk-update', { ids: [g1] });
    assertEqualOrThrow(res.status, 400, 'an edit without changes is refused');

    // Seats or a shape that grow the outline must not push a table over its neighbours.
    await bulk({ floor: 'Patio', prefix: 'P', start: 1, end: 12 });
    const patio = floor('Patio').map((t: any) => t.id);
    res = await call('POST', '/api/tables/bulk-update', { ids: patio, capacity: 10 });
    assertEqualOrThrow(res.data.updated, 12, 'all patio tables grow');
    assertNoOverlap(
      floor('Patio').filter((t: any) => t.position_x !== null),
      'grown tables',
    );
    const beforeKeep = floor('Patio')
      .map((t: any) => [t.position_x, t.position_y])
      .join();
    await call('POST', '/api/tables/bulk-update', { ids: patio, capacity: 12 });
    assertEqualOrThrow(
      floor('Patio')
        .map((t: any) => [t.position_x, t.position_y])
        .join(),
      beforeKeep,
      'a table that still fits stays where it is',
    );

    // ── Bulk deactivate and delete ──
    const remove = (ids: string[], action: string) =>
      call('POST', '/api/removal/table/bulk', { ids, action, confirmation: String(ids.length) });
    res = await remove([g1, g2, g3], 'archive');
    assertEqualOrThrow(
      res.data.results.map((r: any) => r.outcome).join(),
      'archived,skipped,skipped',
      'busy tables stay active',
    );
    res = await remove([g2, g3, g4], 'delete');
    assertEqualOrThrow(
      res.data.results.map((r: any) => `${r.outcome}:${r.blockers}`).join(' '),
      'skipped:open_orders skipped:held_orders deleted:',
      'busy tables are kept, an unused one is deleted',
    );
    assertOrThrow(one('G2') && one('G3') && !one('G4'), 'only the unused table is gone');

    // ── Deleting a table that has history ──
    const past = one('U5').id;
    const pastOrder = seedOrder(past, 'completed');
    db.prepare(
      `INSERT INTO channel_orders (id, gateway_order_id, source, order_type, table_id, display_number,
         payload_json, status, received_at, expires_at)
       VALUES ('c1', 'gw1', 'test', 'dine_in', ?, '1', '[]', 'pending_review', ?, ?)`,
    ).run(past, now(), now());
    assertEqualOrThrow(
      (await remove([past], 'delete')).data.results[0].outcome,
      'skipped',
      'a waiting online order blocks',
    );
    res = await call('POST', '/api/tables/bulk-update', { ids: [past], capacity: 6 });
    assertEqualOrThrow(
      res.data.skipped[0]?.reason,
      'open_order',
      'a waiting online order also blocks a bulk edit',
    );
    db.prepare("UPDATE channel_orders SET status = 'accepted' WHERE id = 'c1'").run();

    // Paid, but the kitchen is still cooking: the table decides which screen shows it.
    db.prepare(
      "INSERT INTO categories (id, name, slug, created_at, updated_at) VALUES ('cat', 'Cat', 'cat', ?, ?)",
    ).run(now(), now());
    db.prepare(
      "INSERT INTO products (id, name, price, category_id, created_at, updated_at) VALUES ('p1', 'Soup', 5, 'cat', ?, ?)",
    ).run(now(), now());
    const setKds = (value: string) =>
      db
        .prepare(
          `INSERT INTO settings (key, value) VALUES ('kds_enabled', ?)
           ON CONFLICT (key) DO UPDATE SET value = excluded.value`,
        )
        .run(value);
    setKds('true');
    const cooking = db
      .prepare(
        `INSERT INTO order_items (order_id, product_id, product_name, quantity, unit_price, subtotal,
           total, requires_kitchen, status, created_at, updated_at)
         VALUES (?, 'p1', 'Soup', 1, 5, 5, 5, 1, 'preparing', ?, ?)`,
      )
      .run(pastOrder, now(), now()).lastInsertRowid;
    assertEqualOrThrow(
      (await remove([past], 'delete')).data.results[0].blockers.join(),
      'open_orders',
      'food still being prepared blocks deletion',
    );
    db.prepare("UPDATE order_items SET status = 'served' WHERE id = ?").run(cooking);
    db.prepare(
      `INSERT INTO table_assists (id, request_id, kind, table_id, requested_at)
       VALUES ('a1', 'r1', 'call_waiter', ?, ?)`,
    ).run(past, now());
    const { listTableQrCodes } = require('../main/services/table-qr');
    listTableQrCodes();
    const { onChannelSettingsChanged } = require('../main/services/channel-orders');
    let notified = 0;
    const stop = onChannelSettingsChanged(() => (notified += 1));
    res = await remove([past, one('U6').id], 'delete');
    stop();
    assertEqualOrThrow(
      res.data.results[0].outcome,
      'deleted',
      'a table with past orders is deleted',
    );
    assertEqualOrThrow(notified, 1, 'a batch tells the ordering page once');
    assertEqualOrThrow(
      db.prepare('SELECT COUNT(*) AS n FROM table_qr_codes WHERE table_id = ?').get(past).n,
      0,
      'its printed code is gone',
    );
    assertEqualOrThrow(
      db.prepare("SELECT table_name FROM channel_orders WHERE id = 'c1'").get().table_name,
      'U5',
      'the online order keeps the name',
    );

    assertOrThrow(
      db.prepare("SELECT resolved_at FROM table_assists WHERE id = 'a1'").get().resolved_at,
      'an open waiter call ends with its table',
    );

    // The number is free again, and a new table does not inherit the old orders.
    await bulk({ floor: 'Upstairs', prefix: 'U', start: 5, end: 5 });
    assertOrThrow(one('U5') && one('U5').id !== past, 'the number can be reused');
    db.prepare("UPDATE tables SET number = 'Renamed' WHERE id = ?").run(one('U5').id);
    const detail = await call('GET', `/api/orders/${pastOrder}`);
    assertEqualOrThrow((detail.data.order ?? detail.data).table?.name, 'U5', 'order detail');
    const { orderTableName } = require('../main/services/order-table-name');
    const stored = db.prepare('SELECT * FROM orders WHERE id = ?').get(pastOrder);
    assertEqualOrThrow(orderTableName(db, stored), 'U5', 'reprints');
    const recent = await call('GET', '/api/reports/recentOrders?limit=50');
    assertOrThrow(
      JSON.stringify(recent.data).includes('"table_name":"U5"'),
      'recent orders report',
    );
    const stats = (await call('GET', '/api/reports/tables')).data.tableStats;
    assertEqualOrThrow(
      stats.find((t: any) => t.id === past)?.total_revenue,
      50,
      'table report keeps the sales',
    );
  } finally {
    server.close();
    closeDatabase();
    fs.rmSync(testDir, { recursive: true, force: true });
  }
  console.log('bulk-tables tests passed');
  process.exit(0);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
