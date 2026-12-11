import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import { partnerTicketFields } from '../main/services/partners/ticket';
import { renderKotViaDocument } from '../main/printers/document-kot';

const db = new Database(':memory:');
db.exec(`
  CREATE TABLE channel_orders (id INTEGER PRIMARY KEY, order_id INTEGER);
  CREATE TABLE partner_order_meta (
    channel_order_id INTEGER, provider TEXT, external_order_id TEXT,
    fulfilled_by TEXT, pickup_code TEXT, payment TEXT
  );
  INSERT INTO channel_orders (id, order_id) VALUES (1, 10), (2, 11);
  INSERT INTO partner_order_meta VALUES (1, 'p', 'x1', 'platform', 'K7Q2', 'cod');
  INSERT INTO partner_order_meta VALUES (2, 'p', 'x2', 'own', NULL, 'prepaid');
`);

const COD = 'Cash on delivery';
assert.deepEqual(partnerTicketFields(db, { id: 99 }, COD), {});
assert.deepEqual(partnerTicketFields(db, {}, COD), {});

const a = partnerTicketFields(db, { id: 10, special_instructions: 'no onion' }, COD);
assert.equal(
  a.special_instructions,
  'no onion\nPickup code: K7Q2 · Delivered by partner rider · Cash on delivery',
);
const b = partnerTicketFields(db, { id: 11 }, COD);
assert.equal(b.special_instructions, 'Delivered by us');

const rendered = renderKotViaDocument(
  { order_number: 'A-1', created_at: '2026-01-01 12:00:00', type: 'delivery', id: 10, ...a },
  [{ product_name: 'Pad Thai', quantity: 1, status: 'pending' }],
  'Kitchen',
  { columns: 48, language: 'en', useUnicode: false, arabicShaping: false, cutMode: 'full' },
);
const text = rendered.lines.join('\n');
assert.ok(text.includes('K7Q2'), 'KOT prints the pickup code');
assert.ok(
  text
    .replace(/\{\/?[A-Z_]+\}/g, '')
    .replace(/\s+/g, ' ')
    .includes('Cash on delivery'),
  'KOT prints cash on delivery',
);
console.log('partner ticket print tests passed');
