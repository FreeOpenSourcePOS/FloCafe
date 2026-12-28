/**
 * Compact kitchen ticket: the same content on the backend, WebUSB and browser paths, nothing the
 * kitchen needs dropped, and the classic ticket untouched.
 *
 * Run: npm run test:kot-compact-layout
 */
import assert from 'node:assert/strict';
import * as path from 'node:path';
import { kotSolidRuleDots, renderKotViaDocument } from '../main/printers/document-kot';
import { escPosToText } from '../main/printers/thermal';
import { renderUnsupportedRasterLines } from '../main/printers/raster-renderer';
import {
  compactKotMetaLines,
  normalizeKotLayout,
  shortKotOrderNumber,
} from '../shared/print/kot-layout';
import { displayCellWidth } from '../shared/print/width';
import { GENERIC_THERMAL_CAPABILITIES } from '../shared/print/thermal-capabilities';

function loadFrontend(): {
  encoder: typeof import('../frontend/src/lib/printer/kot-encoder');
  web: typeof import('../frontend/src/lib/printer/kot-web-print');
} {
  const moduleApi = require('node:module') as { _resolveFilename: (...args: any[]) => string };
  const original = moduleApi._resolveFilename;
  moduleApi._resolveFilename = function (request: string, ...rest: any[]) {
    let resolved = request;
    if (request === '@countries') resolved = path.resolve(__dirname, '../main/countries.ts');
    else if (request.startsWith('@/'))
      resolved = path.resolve(__dirname, '../frontend/src', request.slice(2));
    else if (request.startsWith('@print/'))
      resolved = path.resolve(__dirname, '../shared/print', request.slice('@print/'.length));
    return original.call(this, resolved, ...rest);
  };
  try {
    return {
      encoder: require('../frontend/src/lib/printer/kot-encoder'),
      web: require('../frontend/src/lib/printer/kot-web-print'),
    };
  } finally {
    moduleApi._resolveFilename = original;
  }
}

const order = {
  order_number: 'ORD-20261213-0115',
  created_at: '2026-12-13 11:43:38',
  type: 'dine_in',
  table: { name: 'T1' },
  customer: { name: 'Sara' },
  special_instructions: 'Nut allergy',
  items: [
    {
      product_name: 'Tea',
      quantity: 2,
      status: 'pending',
      addons: [{ name: 'Lemon', quantity: 2 }],
      special_instructions: 'less sugar',
    },
    { product_name: 'Coffee', quantity: 1, status: 'pending' },
  ],
} as any;

const RASTER_CAPABILITIES = {
  ...GENERIC_THERMAL_CAPABILITIES,
  raster: {
    ...GENERIC_THERMAL_CAPABILITIES.raster,
    enabled: true,
    widthDots: 576,
    maxBandHeight: 200,
    modes: ['mixed'] as const,
  },
} as any;

const options = {
  columns: 48,
  language: 'en',
  timezone: 'Africa/Addis_Ababa',
  useUnicode: false,
  arabicShaping: false,
  cutMode: 'full' as const,
};
const backend = (extra: object = {}, source: any = order, station = 'DRINKS') =>
  renderKotViaDocument(source, source.items, station, {
    ...options,
    layout: 'compact',
    ...extra,
  });
const textRows = (bytes: Uint8Array): string[] =>
  // The WebUSB encoder opens with FS . and ESC M 0, which the preview keeps as text.
  escPosToText(bytes)
    .replace('\x1c.\0', '')
    .split(/\r?\n/)
    .map((row) => row.trim());
// One row per block element, joined from its text nodes.
const htmlRows = (html: string): string[] =>
  html.split(/(?=<\/(?:p|h2|div)>)/).map((block) =>
    Array.from(block.matchAll(/>([^<>]+)/g), (match) => match[1])
      .join('')
      .replaceAll('&gt;', '>')
      .trim(),
  );

async function main(): Promise<void> {
  console.log('1. Short order numbers keep the counter and never mangle other formats');
  assert.equal(shortKotOrderNumber('ORD-20261213-0115'), '115');
  assert.equal(shortKotOrderNumber('#ORD-0007'), '7');
  assert.equal(shortKotOrderNumber('20261213-0052'), '52');
  assert.equal(shortKotOrderNumber('0115'), '115');
  assert.equal(shortKotOrderNumber('A-1'), 'A-1');
  assert.equal(shortKotOrderNumber('WEB-AB-0042'), 'WEB-AB-0042');
  assert.equal(normalizeKotLayout('bogus'), 'classic');
  assert.deepEqual(compactKotMetaLines(['Table: T1', 'Dine in'], 48, displayCellWidth), [
    'Table: T1 - Dine in',
  ]);
  assert.deepEqual(compactKotMetaLines(['Table: T1', 'Dine in'], 16, displayCellWidth), [
    'Table: T1',
    'Dine in',
  ]);

  console.log('2. All three paths print the same facts in the same order');
  const { encoder, web } = loadFrontend();
  const paths: Record<string, string[]> = {
    backend: textRows(backend().data),
    webusb: textRows(
      encoder.buildKotBytes(order, { ...options, layout: 'compact', stationName: 'DRINKS' }),
    ),
    browser: htmlRows(
      web.generateKotHtml(order, {
        language: 'en',
        timezone: options.timezone,
        layout: 'compact',
        stationName: 'DRINKS',
      }),
    ),
  };
  for (const [name, rows] of Object.entries(paths)) {
    const filled = rows.filter(Boolean);
    const facts = [
      /^DRINKS$/,
      /^12\/13\/2026 2:43\sPM$/,
      /^Table: T1 - Dine[ -]in$/i,
      /^Customer: Sara$/,
      /^!! Note: Nut allergy$/,
      /^2x\s+Tea$/,
      /^\+ Lemon x2$/,
      /^>> less sugar$/,
      /^1x\s+Coffee$/,
      /^Order #115$/,
    ];
    let cursor = -1;
    for (const fact of facts) {
      const at = filled.findIndex((row, index) => index > cursor && fact.test(row));
      assert.ok(at > cursor, `${name} prints ${fact} in order:\n${filled.join('\n')}`);
      cursor = at;
    }
    const all = filled.join('\n');
    assert.ok(!all.includes('ORD-20261213'), `${name} drops the long order number`);
    assert.ok(!/={8,}|═|KITCHEN ORDER TICKET|Station:|Time:/.test(all), `${name} is compact`);
    if (name !== 'browser') {
      const body = rows.slice(rows.indexOf('DRINKS'), rows.indexOf('Order #115'));
      assert.ok(!body.includes(''), `${name} prints no blank line inside the ticket`);
    }
  }

  console.log('3. A reprint stays marked, and a missing station falls back to the banner');
  assert.ok(textRows(backend({}, { ...order, is_kot_reprint: true }).data).includes('REPRINT'));
  assert.ok(
    textRows(
      encoder.buildKotBytes(order, { ...options, layout: 'compact', isReprint: true }),
    ).includes('REPRINT'),
  );
  assert.ok(web.generateKotHtml(order, { layout: 'compact', isReprint: true }).includes('REPRINT'));
  assert.ok(textRows(backend({}, order, '').data).includes('KITCHEN ORDER TICKET'));

  console.log('4. The large order number setting controls the footer size');
  const footer = (source: any) => backend({}, source).lines.find((l) => l.includes('Order #115'))!;
  assert.ok(footer(order).includes('{DOUBLE_WIDTH}'));
  assert.ok(!footer({ ...order, show_large_order_number: false }).includes('{DOUBLE_'));

  console.log('5. Raster printers get one solid divider, others a text rule, with a shorter feed');
  assert.equal(kotSolidRuleDots(GENERIC_THERMAL_CAPABILITIES), undefined);
  const dots = kotSolidRuleDots(RASTER_CAPABILITIES);
  assert.equal(dots, 576);
  const solid = backend({ solidRuleDots: dots });
  const rules = solid.lines.filter((line) => line.startsWith('{RAW_BYTES:'));
  assert.equal(rules.length, 2);
  const band = Buffer.from(rules[0].slice('{RAW_BYTES:'.length, -1), 'base64');
  assert.deepEqual([...band.subarray(0, 8)], [0x1d, 0x76, 0x30, 0, 72, 0, 3, 0]);
  assert.ok(
    band.subarray(8).every((byte) => byte === 0xff),
    'every dot is black',
  );
  assert.ok(solid.data.includes(band), 'the divider reaches the printer bytes');
  assert.equal(backend().lines.filter((line) => /^-{48}$/.test(line)).length, 2);
  const feedAndCut = (feed: number) => Buffer.from([0x1b, 0x64, feed, 0x1d, 0x56, 0x00]);
  assert.ok(backend().data.subarray(-6).equals(feedAndCut(4)));

  console.log('6. Amharic text rasterizes line by line and leaves the dividers alone');
  const amharic = {
    ...order,
    special_instructions: '',
    items: [{ product_name: 'ሻይ', quantity: 2, status: 'pending' }],
  };
  const rasterTicket = backend(
    { capabilities: RASTER_CAPABILITIES, solidRuleDots: dots },
    amharic,
    'መጠጥ',
  );
  const rendered: string[] = [];
  const result = await renderUnsupportedRasterLines(
    {
      render: async (request: any) => {
        rendered.push(request.text);
        return {
          ok: true,
          unit: {
            unitId: request.requestId,
            financial: false,
            complete: true,
            bands: [{ widthDots: 576, heightDots: 1, pixels: new Uint8Array(576) }],
          },
        } as any;
      },
    },
    rasterTicket.lines,
    RASTER_CAPABILITIES,
    'kot',
    rasterTicket.rasterGroups,
  );
  assert.deepEqual(result.failures, []);
  assert.ok(rendered.some((text) => text.includes('መጠጥ')));
  assert.ok(rendered.some((text) => text.includes('ሻይ')));
  for (const unit of result.units) {
    const covered = rasterTicket.lines.slice(unit.lineIndex, unit.lineIndex + unit.lineCount);
    assert.ok(!covered.some((line) => line.startsWith('{RAW_BYTES:')));
  }

  console.log('7. Classic stays the default');
  const classic = renderKotViaDocument(order, order.items, 'DRINKS', options);
  assert.ok(classic.lines.includes('='.repeat(48)));
  assert.ok(classic.data.subarray(-6).equals(feedAndCut(5)));
  assert.ok(
    web.generateKotHtml(order, { stationName: 'DRINKS' }).includes('Station'),
    'browser classic keeps its labels',
  );

  console.log('kot-compact-layout: all assertions passed');
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
