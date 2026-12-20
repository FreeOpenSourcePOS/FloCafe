import assert from 'node:assert/strict';
import { renderKotViaDocument } from '../main/printers/document-kot';
import { escPosToText } from '../main/printers/thermal';
import { selectKotSourceItems } from '../main/printers/kot-source-items';
import { resolveKotTicketTime } from '../shared/print';

function loadFrontend(): {
  kotEncoder: typeof import('../frontend/src/lib/printer/kot-encoder');
  kotWebPrint: typeof import('../frontend/src/lib/printer/kot-web-print');
  printDocument: typeof import('../frontend/src/lib/printer/print-document');
  loadLocaleMessages: (language: any) => Promise<unknown>;
} {
  const path = require('node:path') as typeof import('node:path');
  const moduleApi = require('node:module') as { _resolveFilename: (...args: any[]) => string };
  const original = moduleApi._resolveFilename;
  moduleApi._resolveFilename = function (request: string, parent: any, isMain: boolean, o?: any) {
    let resolved = request;
    if (request === '@countries') resolved = path.resolve(__dirname, '../main/countries.ts');
    else if (request.startsWith('@/'))
      resolved = path.resolve(__dirname, '../frontend/src', request.slice(2));
    else if (request.startsWith('@print/'))
      resolved = path.resolve(__dirname, '../shared/print', request.slice('@print/'.length));
    return original.call(this, resolved, parent, isMain, o);
  };
  try {
    return {
      kotEncoder: require('../frontend/src/lib/printer/kot-encoder'),
      kotWebPrint: require('../frontend/src/lib/printer/kot-web-print'),
      printDocument: require('../frontend/src/lib/printer/print-document'),
      loadLocaleMessages: require('../frontend/src/lib/i18n/loader').loadLocaleMessages,
    };
  } finally {
    moduleApi._resolveFilename = original;
  }
}

// Asia/Kolkata is UTC+05:30, so a UTC-read-as-local bug cannot hide.
const TZ = 'Asia/Kolkata';
const FIRST = '2026-01-01 04:00:00'; // 09:30 AM IST
const LATER = '2026-01-01 06:15:00'; // 11:45 AM IST
const RELEASED = '2026-01-01T07:00:00.000Z'; // 12:30 PM IST
// Backend prints h:mm:ss, frontend hh:mm.
const clock = (h: string, m: string, ap: string) => new RegExp(`(^|\\D)0?${h}:${m}(:00)? ${ap}`);
const T_FIRST = clock('9', '30', 'AM');
const T_LATER = clock('11', '45', 'AM');
const T_RELEASED = clock('12', '30', 'PM');

const item = (id: number, status: string, created_at?: string, name = `Dish ${id}`) => ({
  id,
  product_name: name,
  quantity: 1,
  status,
  ...(created_at === undefined ? {} : { created_at }),
});
const order = (extra: Record<string, unknown> = {}) => ({
  order_number: 'A-1',
  type: 'dine_in',
  created_at: FIRST,
  ...extra,
});

const flat = (text: string): string => text.replace(/[  ]/g, ' ');
const opts = {
  columns: 42,
  language: 'en',
  useUnicode: false,
  arabicShaping: false,
  cutMode: 'full' as const,
  timezone: TZ,
};

type Render = (o: Record<string, unknown>, items: any[]) => string;

async function main() {
  const fe = loadFrontend();
  await fe.loadLocaleMessages('en');

  const paths: Record<string, Render> = {
    'backend document': (o, items) =>
      flat(renderKotViaDocument(o, items, 'Kitchen', opts).lines.join('\n')),
    'webusb encoder': (o, items) =>
      flat(
        escPosToText(
          fe.kotEncoder.buildKotBytes({ ...o, items } as any, {
            columns: 42,
            language: 'en',
            timezone: TZ,
          }),
        ),
      ),
    'browser html': (o, items) =>
      flat(
        fe.kotWebPrint.generateKotHtml(
          { ...o, items } as any,
          { language: 'en', timezone: TZ } as any,
        ),
      ),
    'webusb raster document': (o, items) =>
      flat(
        JSON.stringify(
          fe.printDocument.buildFrontendKotDocument(o as any, {
            stationName: 'Kitchen',
            items: items as any,
            columns: 42,
            language: 'en',
            timezone: TZ,
          }),
        ),
      ),
  };
  const first = [item(1, 'pending', FIRST)];
  const later = [item(1, 'served', FIRST), item(2, 'pending', LATER)];
  const reprintAll = [item(1, 'pending', FIRST), item(2, 'pending', LATER)];

  const failures: string[] = [];
  for (const [name, render] of Object.entries(paths)) {
    try {
      const timeOf = (text: string, formatted: RegExp, raw: string) =>
        name === 'webusb raster document' ? text.includes(raw) : formatted.test(text);

      const firstText = render(order(), first);
      assert.ok(timeOf(firstText, T_FIRST, FIRST), `${name}: first batch shows its own time`);

      const laterText = render(order(), later);
      assert.ok(timeOf(laterText, T_LATER, LATER), `${name}: later batch shows its own time`);
      assert.ok(
        !timeOf(laterText, T_FIRST, FIRST),
        `${name}: later batch does not show opening time`,
      );
      assert.equal(render(order(), later), laterText, `${name}: reprint of a batch is identical`);

      const reprintText = render(order(), reprintAll);
      assert.ok(
        timeOf(reprintText, T_FIRST, FIRST),
        `${name}: full reprint keeps the original time`,
      );

      // Scheduled / on-payment orders are sent at release, never earlier.
      const scheduled = render(order({ released_at: RELEASED }), first);
      assert.ok(timeOf(scheduled, T_RELEASED, RELEASED), `${name}: release time is the floor`);
      assert.ok(
        !timeOf(scheduled, T_FIRST, FIRST),
        `${name}: items older than release are floored`,
      );

      // No valid item time falls back to the order time.
      const fallback = render(order(), [item(1, 'pending'), item(2, 'pending', 'garbage')]);
      assert.ok(timeOf(fallback, T_FIRST, FIRST), `${name}: falls back to order created_at`);
    } catch (error) {
      failures.push((error as Error).message.split('\n')[0]);
    }
  }
  assert.deepEqual(failures, [], 'every KOT path prints the ticket time');

  // Helper rules: instants compared across formats; original string returned.
  const t = (o: any, items: any[]) => resolveKotTicketTime(o, items);
  assert.equal(t(order(), later), LATER, 'later batch time');
  assert.equal(t(order(), reprintAll), FIRST, 'earliest pending item wins');
  assert.equal(t(order(), [item(1, 'pending', LATER), item(2, 'pending', FIRST)]), FIRST);
  assert.equal(t(order({ released_at: RELEASED }), first), RELEASED, 'release is a floor');
  assert.equal(
    t(order({ released_at: '2026-01-01T03:00:00.000Z' }), first),
    FIRST,
    'item after release keeps its own time',
  );
  assert.equal(
    t(order({ released_at: '2026-01-01T04:00:30Z' }), [item(1, 'pending', FIRST)]),
    '2026-01-01T04:00:30Z',
    'mixed formats compare as UTC instants',
  );
  assert.equal(t(order({ released_at: 'nope' }), first), FIRST, 'invalid release is ignored');
  assert.equal(t(order({ released_at: null }), first), FIRST, 'null release (ordinary order)');
  assert.equal(t(order(), [item(1, 'served', LATER)]), FIRST, 'non-printing items are ignored');
  assert.equal(t(order(), []), FIRST);
  assert.equal(
    t(order({ released_at: RELEASED }), [item(1, 'pending')]),
    RELEASED,
    'release is a floor for the order-time fallback',
  );
  assert.equal(t(order({ released_at: 'nope' }), [item(1, 'pending')]), FIRST);
  assert.equal(t(order(), undefined), FIRST);
  assert.equal(t(undefined, undefined), '');

  // /print-kot: the stored row's created_at beats whatever the client sent.
  const stored = [
    { id: 1, status: 'pending', requires_kitchen: 1, created_at: FIRST },
    { id: 2, status: 'pending', requires_kitchen: 1, created_at: LATER },
  ];
  const sent = selectKotSourceItems(
    [
      { id: 2, status: 'pending', created_at: FIRST },
      { id: 99, status: 'pending', requires_kitchen: 1, created_at: RELEASED },
      { id: 1, status: 'served' },
    ],
    stored,
  );
  assert.deepEqual(
    sent.map((i) => [i.id, i.created_at]),
    [
      [2, LATER],
      [99, undefined],
    ],
  );
  assert.equal(
    selectKotSourceItems([{ id: 2, status: 'pending' }], stored)[0].created_at,
    LATER,
    'missing client created_at is filled from the stored row',
  );
  assert.deepEqual(
    selectKotSourceItems(undefined, stored).map((i) => i.created_at),
    [FIRST, LATER],
  );

  // WebUSB fallback "Time:" line (non-Latin ticket language) uses the same time.
  await fe.loadLocaleMessages('ar');
  const arabic = flat(
    escPosToText(
      fe.kotEncoder.buildKotBytes({ ...order(), items: later } as any, {
        columns: 42,
        language: 'ar',
        timezone: TZ,
      }),
    ),
  );
  assert.ok(/Time: .*11:45/.test(arabic) && !T_FIRST.test(arabic), 'fallbackTime line');

  // Bills and delivery slips keep the order's opening time.
  const bill = fe.printDocument.buildBillPrintData({
    order: { ...order(), items: later },
  } as any);
  assert.equal(bill.order.createdAt, FIRST, 'bill time is unchanged');
  console.log('kot-ticket-time: all assertions passed');
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
