import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import { partnerKds } from '../main/services/partners/kds';

const db = new Database(':memory:');
db.exec(`
  CREATE TABLE channel_orders (id INTEGER PRIMARY KEY, order_id INTEGER);
  CREATE TABLE partner_order_meta (
    channel_order_id INTEGER, provider TEXT, external_order_id TEXT,
    fulfilled_by TEXT, pickup_code TEXT, payment TEXT
  );
  INSERT INTO channel_orders (id, order_id) VALUES (1, 10);
  INSERT INTO partner_order_meta VALUES (1, 'p', 'x1', 'platform', 'K7Q2', 'cod');
`);

assert.deepEqual(partnerKds(db as never, { id: 10 }), {
  partner: { fulfilled_by: 'platform', pickup_code: 'K7Q2', payment: 'cod' },
});
assert.deepEqual(partnerKds(db as never, { id: 99 }), { partner: null });
assert.deepEqual(partnerKds(db as never, {}), { partner: null });
console.log('kds partner snapshot tests passed');
