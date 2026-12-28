/** Order label on kitchen tickets, receipts (main and browser) and the POS cart. */
const Module = require('module');
const originalLoad = Module._load;
const testDir = require('node:fs').mkdtempSync(
  require('node:path').join(require('node:os').tmpdir(), 'flo-order-label-print-'),
);
Module._load = function (request: string) {
  if (request === 'electron')
    return { app: { isPackaged: true, getPath: () => testDir, getVersion: () => 'test' } };
  return originalLoad.apply(this, arguments as any);
};
import assert from 'node:assert/strict';
const { renderKotViaDocument } = require('../main/printers/document-kot');
const { renderClassicReceiptViaDocument } = require('../main/printers/document-classic');
const { renderCompactReceiptViaDocument } = require('../main/printers/document-compact');
const { escPosToText, pluginReceiptLines } = require('../main/printers/thermal');
const { isKotDocument } = require('../shared/print');

const LABEL = 'KA01AB1234';
const HOSTILE = '<b>"x"</b>';

function loadFrontend(): any {
  const path = require('node:path') as typeof import('node:path');
  const moduleApi = require('node:module') as { _resolveFilename: (...args: any[]) => string };
  const original = moduleApi._resolveFilename;
  moduleApi._resolveFilename = function (request: string, ...rest: any[]) {
    let resolved = request;
    if (request === '@countries') resolved = path.resolve(__dirname, '../main/countries.ts');
    else if (request.startsWith('@/'))
      resolved = path.resolve(__dirname, '../frontend/src', request.slice(2));
    else if (request.startsWith('@print/'))
      resolved = path.resolve(__dirname, '../shared/print', request.slice('@print/'.length));
    else if (request.startsWith('@shared/'))
      resolved = path.resolve(__dirname, '../shared', request.slice('@shared/'.length));
    return original.call(this, resolved, ...rest);
  };
  try {
    return {
      kotEncoder: require('../frontend/src/lib/printer/kot-encoder'),
      kotWebPrint: require('../frontend/src/lib/printer/kot-web-print'),
      printDocument: require('../frontend/src/lib/printer/print-document'),
      webPrint: require('../frontend/src/lib/printer/web-print'),
      receipt: require('../frontend/src/lib/printer/receipt-encoder'),
      taxBill: require('../frontend/src/lib/printer/tax-bill-encoder'),
      i18n: require('../frontend/src/lib/i18n/loader'),
      cart: require('../frontend/src/store/cart'),
      held: require('../frontend/src/store/held-orders'),
      driveThrough: require('../frontend/src/lib/drive-through'),
      append: require('../frontend/src/lib/append-attempt'),
      label: require('../frontend/src/lib/order-label'),
    };
  } finally {
    moduleApi._resolveFilename = original;
  }
}

const items = [
  {
    id: 1,
    product_name: 'Pad Thai',
    quantity: 1,
    unit_price: 100,
    total: 100,
    subtotal: 100,
    status: 'pending',
    addons: [],
  },
];
const order = {
  order_number: 'A-1',
  created_at: '2026-01-01 12:00:00',
  type: 'takeaway',
  items,
};
const bill = { bill_number: 'B-1', subtotal: 100, total: 100, tax_amount: 0 };
const kotOpts = {
  columns: 32,
  language: 'en',
  useUnicode: false,
  arabicShaping: false,
  cutMode: 'full' as const,
};
const receiptOpts = {
  columns: 32,
  language: 'en',
  isReprint: false,
  useUnicode: false,
  arabicShaping: false,
  cutMode: 'full' as const,
};
const times = (text: string, needle: string) => text.split(needle).length - 1;
const text = (bytes: Uint8Array) => escPosToText(Buffer.from(bytes));

async function main() {
  require('./helpers/test-setup').initTestDb();
  const fe = loadFrontend();
  await fe.i18n.loadLocaleMessages('en');
  const labelled = { ...order, order_label: LABEL };
  const tenant = { country: 'IN', currency: 'INR', timezone: 'Asia/Kolkata' };
  const withOrder = (o: any) => ({ ...bill, order: o });

  // Every path: (order) => printed text. Label once, above the items; blank prints nothing.
  const paths: Record<string, (o: any) => string> = {};
  for (const layout of ['classic', 'compact'] as const) {
    paths[`main KOT ${layout}`] = (o) =>
      renderKotViaDocument(o, items, 'Kitchen', { ...kotOpts, layout }).lines.join('\n');
    paths[`browser-thermal KOT ${layout}`] = (o) =>
      text(fe.kotEncoder.buildKotBytes(o, { ...kotOpts, layout }));
    paths[`browser KOT ${layout}`] = (o) => fe.kotWebPrint.generateKotHtml(o, { layout });
  }
  paths['main receipt classic'] = (o) =>
    renderClassicReceiptViaDocument(
      o,
      bill,
      { name: 'Cafe', country: 'IN', currency: 'INR' },
      receiptOpts,
    ).lines.join('\n');
  paths['main receipt compact'] = (o) =>
    renderCompactReceiptViaDocument(
      o,
      bill,
      { name: 'Cafe', country: 'IN', currency: 'INR' },
      receiptOpts,
    ).lines.join('\n');
  paths['browser receipt'] = (o) =>
    fe.webPrint.generateBillHtml(withOrder(o), tenant, { language: 'en' });
  for (const name of [
    'buildClassicReceiptBytes',
    'buildCompactReceiptBytes',
    'buildDetailedReceiptBytes',
  ])
    paths[name] = (o) => text(fe.receipt[name](withOrder(o), tenant, { language: 'en' }));
  paths['tax bill'] = (o) =>
    text(fe.taxBill.buildTaxBillBytes(withOrder(o), tenant, { language: 'en' }));

  for (const [name, render] of Object.entries(paths)) {
    const out = render(labelled);
    assert.equal(times(out, LABEL), 1, `${name}: label printed once`);
    assert.ok(out.indexOf(LABEL) < out.indexOf('Pad Thai'), `${name}: label above the items`);
    const plain = render(order);
    for (const blank of [null, '', '   '])
      assert.equal(render({ ...order, order_label: blank }), plain, `${name}: blank unchanged`);
    assert.ok(!/order label/i.test(plain), `${name}: nothing printed without a label`);
    console.log(`ok ${name}`);
  }

  // Country-pack line templates build their header from the order itself.
  const template = {
    template_id: 't',
    renderer_json: JSON.stringify({ id: 'flocafe-thermal-receipt-template', version: 1 }),
    template_payload_json: JSON.stringify({
      format: 'escpos-line-template-v1',
      widthProfiles: [{ columns: 42, layout: {} }],
    }),
  };
  const pack = (o: any) =>
    pluginReceiptLines(
      template,
      o,
      bill,
      { name: 'Cafe', country: 'IN', currency: 'INR' },
      42,
      false,
      false,
    ).lines.join('\n');
  assert.equal(times(pack(labelled), LABEL), 1, 'pack template prints the label once');
  assert.equal(pack({ ...order, order_label: ' ' }), pack(order), 'pack template unchanged');

  // Add-items retry keeps the label change under its own key, including a clear.
  const memory = new Map<string, string>();
  const storage = {
    getItem: (key: string) => memory.get(key) ?? null,
    setItem: (key: string, value: string) => void memory.set(key, value),
    removeItem: (key: string) => void memory.delete(key),
  };
  const attemptFor = (orderLabel?: string) =>
    fe.append.getOrCreateAppendAttempt(storage, {
      userId: 'u1',
      orderId: 4,
      createKey: () => 'key-1',
      items: [{ product_id: 'p' }],
      orderLabel,
    });
  assert.equal(attemptFor('').orderLabel, '');
  assert.equal(attemptFor('').idempotencyKey, 'key-1', 'same change replays');
  assert.throws(() => attemptFor('Other'), 'a different label is a different request');
  assert.equal(fe.append.readAppendAttempt(storage, { userId: 'u1' }).orderLabel, '');
  assert.equal(fe.label.labelChange(' A ', 'A'), undefined, 'unchanged label is not sent');
  assert.equal(fe.label.labelChange('', 'A'), '', 'removed label is cleared');

  // Escaping and thermal sanitising.
  const hostile = { ...order, order_label: HOSTILE };
  for (const html of [
    fe.kotWebPrint.generateKotHtml(hostile, {}),
    fe.webPrint.generateBillHtml(withOrder(hostile), tenant, { language: 'en' }),
  ]) {
    assert.ok(!html.includes(HOSTILE), 'no raw markup');
    assert.ok(html.includes('&lt;b&gt;&quot;x&quot;&lt;/b&gt;'), 'label escaped');
  }
  const injected = renderKotViaDocument(
    { ...order, order_label: 'A{CUT}B\nC' },
    items,
    'Kitchen',
    kotOpts,
  );
  assert.equal(injected.lines.filter((line: string) => line === '{CUT}').length, 1, 'no extra cut');
  assert.ok(
    !injected.lines.some((line: string) => line.includes('A{CUT}B')),
    'control token removed',
  );

  const long = renderKotViaDocument(
    { ...order, order_label: `${'word '.repeat(11)}TAIL` },
    items,
    'Kitchen',
    kotOpts,
  );
  assert.ok(
    long.lines.some((line: string) => line.includes('TAIL')),
    'long label wraps, not cut off',
  );

  const document = fe.printDocument.buildFrontendKotDocument(labelled, {
    stationName: 'Kitchen',
    columns: 32,
    language: 'en',
  });
  assert.ok(isKotDocument(document));
  assert.equal((document.blocks[0] as any).orderLabel.value.text, LABEL);

  // Cart: sent with the order, restored on resume, cleared with the cart.
  const { useCartStore } = fe.cart;
  const fields = () => fe.driveThrough.orderTypeFields(useCartStore.getState());
  useCartStore.getState().setOrderType('takeaway');
  assert.ok(!('order_label' in fields()), 'empty label is not sent');
  useCartStore.getState().setOrderLabel('Buzzer 4');
  assert.equal(fields().order_label, 'Buzzer 4');
  useCartStore.getState().setOrderType('drive_through');
  assert.ok(!('order_label' in fields()), 'drive-through never sends a label');
  useCartStore.getState().clearCart();
  assert.equal(useCartStore.getState().orderLabel, '');
  useCartStore.getState().loadItems([], 't1', null, 1, '', 'ho-1', [], [], 'Tent 9');
  assert.equal(useCartStore.getState().orderLabel, 'Tent 9');
  useCartStore.getState().loadItems([], 't1', null, 1);
  assert.equal(useCartStore.getState().orderLabel, '');

  const posted: any[] = [];
  const store = fe.held.createHeldOrdersStore({
    post: async (_url: string, body: unknown) => {
      posted.push(body);
      return { data: { success: true, id: 'ho-2' } };
    },
    get: async () => ({ data: { orders: [] } }),
    delete: async () => ({ data: { success: true, deleted: true } }),
  });
  useCartStore.getState().setOrderLabel('Sam');
  await store.getState().holdOrder('t1', [], null, 1);
  assert.equal(posted[0].orderLabel, 'Sam');
  assert.equal(store.getState().getHeldOrder('t1').orderLabel, 'Sam');
  useCartStore.getState().clearCart();
  await store.getState().holdOrder('t2', [], null, 1);
  assert.ok(!('orderLabel' in posted[1]), 'hold without a label is unchanged');

  console.log('order label print and cart checks passed');
}

main().then(
  () => process.exit(0),
  (error) => {
    console.error(error);
    process.exit(1);
  },
);
