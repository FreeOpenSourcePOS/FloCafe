/**
 * The KDS snapshot must cost the same number of queries however many orders are on the board,
 * including paid orders whose items were never marked served.
 *
 * Usage: node tests/run-electron-node-test.cjs tests/kds-snapshot-queries.test.ts
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

const Module = require('module');
const originalLoad = Module._load;
const testDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flo-kds-queries-'));
Module._load = function (requestName: string, parent: unknown, isMain: boolean) {
  if (requestName === 'electron') {
    return { app: { isPackaged: true, getPath: () => testDir, getVersion: () => 'test' } };
  }
  return originalLoad.apply(this, arguments as any);
};

const { initDatabase, closeDatabase, getDatabase } =
  require('../main/db') as typeof import('../main/db');
const { runWithRequestStats, getRequestStats } =
  require('../main/services/db-timing') as typeof import('../main/services/db-timing');
const { buildActiveOrdersSnapshot } =
  require('../main/services/kds') as typeof import('../main/services/kds');

const AT = '2026-01-01 10:00:00';
let seeded = 0;

/** Paid, completed orders with one kitchen item still pending: every third from a partner, every fourth drive-through. */
function seedPaidUnservedOrders(upTo: number): void {
  const db = getDatabase();
  const order = db.prepare(
    `INSERT INTO orders (id, order_number, type, status, subtotal, total, created_at, updated_at, completed_at)
     VALUES (?, ?, ?, 'completed', 5, 5, ?, ?, ?)`,
  );
  const item = db.prepare(
    `INSERT INTO order_items (id, order_id, product_id, product_name, unit_price, quantity, subtotal, tax_amount, total, status, created_at, updated_at)
     VALUES (?, ?, 'p1', 'Burger', 5, 1, 5, 0, 5, 'pending', ?, ?)`,
  );
  db.transaction(() => {
    for (let id = seeded + 1; id <= upTo; id++) {
      const driveThrough = id % 4 === 0;
      order.run(id, `Q-${id}`, driveThrough ? 'drive_through' : 'takeaway', AT, AT, AT);
      item.run(id, id, AT, AT);
      if (driveThrough) {
        db.prepare(
          `INSERT INTO order_drive_through (order_id, lane, call_out_name, vehicle_colour, vehicle_make, vehicle_plate, created_at)
           VALUES (?, '2', ?, 'Red', 'Fiat', ?, ?)`,
        ).run(id, `Car ${id}`, `AB${id}`, AT);
      }
      if (id % 3 === 0) {
        db.prepare(
          `INSERT INTO channel_orders (id, gateway_order_id, source, order_type, display_number, payload_json, order_id, received_at, expires_at)
           VALUES (?, ?, 'partner', 'takeaway', ?, '{}', ?, ?, ?)`,
        ).run(`ch-${id}`, `gw-${id}`, `D${id}`, id, AT, AT);
        db.prepare(
          `INSERT INTO partner_order_meta (channel_order_id, provider, external_order_id, fulfilled_by, pickup_code, payment, created_at)
           VALUES (?, 'p', ?, 'platform', ?, 'prepaid', ?)`,
        ).run(`ch-${id}`, `x-${id}`, `K${id}`, AT);
      }
    }
  })();
  seeded = upTo;
}

function measure() {
  return runWithRequestStats(() => {
    const json = buildActiveOrdersSnapshot([]);
    return { json, queries: getRequestStats()!.queries };
  });
}

function main(): void {
  initDatabase();
  try {
    getDatabase()
      .prepare(
        "INSERT OR REPLACE INTO settings (key, value, updated_at) VALUES ('kds_enabled', 'true', ?)",
      )
      .run(AT);
    getDatabase()
      .prepare(
        "INSERT INTO products (id, name, price, is_active, sort_order) VALUES ('p1', 'Burger', 5, 1, 1)",
      )
      .run();

    const results = [12, 1200, 4400].map((size) => {
      seedPaidUnservedOrders(size);
      const { json, queries } = measure();
      const sha = createHash('sha256').update(json).digest('hex').slice(0, 16);
      console.log(`orders=${size} queries=${queries} snapshot=${sha}`);
      return { size, queries, orders: JSON.parse(json).orders as any[] };
    });

    for (const { size, orders } of results) {
      assert.equal(
        orders.length,
        size,
        'every paid order with an unserved item stays on the board',
      );
      const byNumber = new Map(orders.map((o) => [o.order_number, o]));
      assert.deepEqual(byNumber.get('Q-1').partner, null);
      assert.deepEqual(byNumber.get('Q-1').drive_through, null);
      assert.deepEqual(byNumber.get('Q-12').partner, {
        fulfilled_by: 'platform',
        pickup_code: 'K12',
        payment: 'prepaid',
      });
      assert.deepEqual(byNumber.get('Q-12').drive_through, {
        lane: '2',
        call_out_name: 'Car 12',
        vehicle: 'Red Fiat',
        plate: null,
        arrived_at: null,
      });
    }

    const [small, ...larger] = results;
    for (const { size, queries } of larger) {
      // Item add-ons are read in chunks of 400 ids, two queries per chunk.
      const addonChunks = Math.ceil(size / 400) - 1;
      assert.equal(queries, small.queries + 2 * addonChunks, `queries grow with ${size} orders`);
    }
    console.log('kds snapshot query tests passed');
  } finally {
    closeDatabase();
  }
}

main();
