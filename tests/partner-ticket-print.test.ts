import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import { partnerTicketFields } from '../main/services/partners/ticket';
import { formatReceipt } from '../main/printers/thermal';
import { partnerReceiptLines } from '../main/services/partners/ticket';
import { receiptExtraLines } from '../main/services/receipt-extra-lines';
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

const COD = 'en';
assert.deepEqual(partnerTicketFields(db, { id: 99 }, COD), {});
assert.deepEqual(partnerTicketFields(db, {}, COD), {});

const a = partnerTicketFields(db, { id: 10, special_instructions: 'no onion' }, COD);
assert.equal(
  a.special_instructions,
  'no onion\nPickup code: K7Q2 · Delivered by partner rider · Cash on Delivery',
);
const b = partnerTicketFields(db, { id: 11 }, COD);
assert.equal(b.special_instructions, 'Delivered by us');
assert.ok(
  partnerTicketFields(db, { id: 10 }, 'de').special_instructions?.includes('Nachnahme'),
  'ticket lines follow the print language',
);

const rendered = renderKotViaDocument(
  {
    order_number: 'A-1',
    created_at: '2026-01-01 12:00:00',
    type: 'delivery',
    id: 10,
    ...a,
  },
  [{ product_name: 'Pad Thai', quantity: 1, status: 'pending' }],
  'Kitchen',
  {
    columns: 48,
    language: 'en',
    useUnicode: false,
    arabicShaping: false,
    cutMode: 'full',
  },
);
const text = rendered.lines.join('\n');
assert.ok(text.includes('K7Q2'), 'KOT prints the pickup code');
assert.ok(
  text
    .replace(/\{\/?[A-Z_]+\}/g, '')
    .replace(/\s+/g, ' ')
    .includes('Cash on Delivery'),
  'KOT prints cash on delivery',
);

assert.deepEqual(partnerReceiptLines(db, { id: 10 }, 'en'), [
  'Pickup code: K7Q2',
  'Delivered by partner rider',
  'Cash on Delivery',
]);
assert.deepEqual(partnerReceiptLines(db, { id: 99 }, 'en'), []);

assert.deepEqual(
  receiptExtraLines(db as never, { id: 10 }, 'en', {
    split_group_id: 'g',
    split_label: ' Guest\n2 ',
  }),
  ['Guest 2', 'Pickup code: K7Q2', 'Delivered by partner rider', 'Cash on Delivery'],
  'a split check names its guest first',
);
assert.deepEqual(
  receiptExtraLines(db as never, { id: 99 }, 'en', {
    split_group_id: null,
    split_label: 'Guest 2',
  }),
  [],
  'an unsplit bill prints no guest label',
);

const receiptFor = (template: string, partner: string[]): string =>
  formatReceipt(
    {
      id: 10,
      order_number: 'A-1',
      created_at: '2026-01-01 12:00:00',
      type: 'delivery',
      partner_lines: partner,
      items: [{ product_name: 'Pad Thai', quantity: 1, unit_price: 10, total: 10 }],
    },
    { bill_number: 'B-1', subtotal: 10, total: 10, tax_amount: 0 },
    { name: 'Cafe', country: 'US', currency: 'USD' },
    template,
    48,
  )
    .toString('latin1')
    .replace(/[\x00-\x1f]|\x1b.|\x1d.\x00?/g, ' ')
    .replace(/\s+/g, ' ');
for (const template of ['classic', 'compact']) {
  const withPartner = receiptFor(template, partnerReceiptLines(db, { id: 10 }, 'en'));
  for (const fact of ['K7Q2', 'Delivered by partner rider', 'Cash on Delivery'])
    assert.ok(withPartner.includes(fact), `${template} receipt prints ${fact}`);
  const plain = receiptFor(template, []);
  assert.ok(!plain.includes('Pickup code'), `${template} receipt is unchanged without partner`);
}
console.log('partner ticket print tests passed');
