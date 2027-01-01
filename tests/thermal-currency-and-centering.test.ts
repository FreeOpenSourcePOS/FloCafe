/**
 * Emitted ESC/POS bytes for currency symbols and for the 58mm print area on 80mm printers.
 *
 * Run: npm run test:thermal-capabilities
 */
import assert from 'node:assert/strict';
import { buildEscPos, buildTestPage, escPosToText, renderTestPage } from '../main/printers/thermal';
import {
  capabilitiesForPrinter,
  resolvePrinterProfile,
  SUPPORTED_PRINTER_PROFILES,
} from '../main/printers/profiles';
import { safePrinterText } from '../frontend/src/lib/printer/warnings';
import type { ThermalPrinterCapabilities } from '../shared/print/thermal-capabilities';

const ReceiptPrinterEncoder = require('../frontend/node_modules/@point-of-sale/receipt-printer-encoder');

const capabilities = (profileId: string, paperWidth: string): ThermalPrinterCapabilities =>
  capabilitiesForPrinter(resolvePrinterProfile({ profile_id: profileId }), paperWidth);
const hex = (data: Uint8Array): string => Buffer.from(data).toString('hex');
const print = (line: string, caps: ThermalPrinterCapabilities, columns = 48): Buffer =>
  buildEscPos(['{INIT}', line], false, { columns, capabilities: caps });
const printAreaCommand = /1d57(....)/g;

// The euro needs both the right code page and the right byte in it.
const EURO_BYTES: Record<string, string> = { '13': 'd5', '10': '80' }; // ESC t 19, ESC t 16
function assertEuro(profileId: string, line: string, tail: string): void {
  const bytes = hex(print(line, capabilities(profileId, 'cols-48')));
  const page = bytes.slice(0, bytes.lastIndexOf('0a')).match(/.*1b74(..)/)?.[1] ?? '';
  assert.ok(EURO_BYTES[page], `${profileId}: "${line}" must select a page with a euro (${bytes})`);
  assert.ok(bytes.endsWith(`${EURO_BYTES[page]}${tail}0a`), `${profileId}: "${line}" -> ${bytes}`);
}

const latinProfiles = [
  ...SUPPORTED_PRINTER_PROFILES.filter((profile) =>
    profile.capabilities.representability.scripts.includes('latin'),
  ).map((profile) => profile.id),
  ...['TM-T20II', 'TM-T88II', 'TM-T88III'].map((model) => `escpos-db-${model.toLowerCase()}`),
];
assert.ok(latinProfiles.length >= 6);
for (const profileId of latinProfiles) {
  assert.equal(resolvePrinterProfile({ profile_id: profileId }).id, profileId);
  assertEuro(profileId, '€4', '34');
  assertEuro(profileId, 'Café €4', '34');
}
assert.equal(escPosToText(print('Café €4', capabilities('epson-tm-series', 'cols-48'))), 'Café €4');

// A line without the euro keeps the printer's first page, before and after a euro line.
const mixed = hex(
  buildEscPos(['{INIT}', 'Tea', '€4', 'Tea'], false, {
    columns: 48,
    capabilities: capabilities('epson-tm-series', 'cols-48'),
  }),
);
assert.deepEqual(mixed.match(/1b74../g), ['1b7400', '1b7413', '1b7400']);
for (const profileId of ['generic-escpos-58', 'generic-escpos-80'])
  assert.ok(hex(print('€4', capabilities(profileId, 'cols-32'))).endsWith('455552340a'));

// WebUSB receipts pick the page from the whole line already.
const webUsb = new (ReceiptPrinterEncoder.default ?? ReceiptPrinterEncoder)({ columns: 48 });
webUsb.initialize();
safePrinterText(
  webUsb,
  '€4',
  [],
  false,
  false,
  undefined,
  48,
  'en',
  false,
  false,
  capabilities('epson-tm-series', 'cols-48'),
);
webUsb.newline();
assert.match(hex(webUsb.encode()), /1b7413d534/);

// 58mm layout on a wider printer: the print area must match the layout, after every reset.
const areas = (profileId: string, paperWidth: string): string[] =>
  [
    ...hex(
      buildEscPos(['{INIT}', '{CENTER}Shop{/CENTER}', '{INIT}', 'Tea'], false, {
        columns: 32,
        capabilities: capabilities(profileId, paperWidth),
      }),
    ).matchAll(printAreaCommand),
  ].map((match) => match[1]);
for (const profileId of ['epson-tm-series', 'escpos-db-tm-t20ii', 'xprinter-xp-v320m-v330m']) {
  assert.deepEqual(areas(profileId, 'cols-32'), ['8001', '8001'], `${profileId} at 384 dots`);
  assert.deepEqual(areas(profileId, '58mm'), ['8001', '8001'], `${profileId} at legacy 58mm`);
  assert.deepEqual(areas(profileId, 'cols-36'), ['b001', 'b001'], `${profileId} at 432 dots`);
  assert.deepEqual(areas(profileId, 'cols-42'), [], `${profileId} on 80mm paper is unchanged`);
  assert.deepEqual(areas(profileId, 'cols-48'), [], `${profileId} on 80mm paper is unchanged`);
}
assert.deepEqual(areas('generic-escpos-58', 'cols-32'), [], 'a 58mm printer is unchanged');
assert.deepEqual(areas('escpos-impact-76', 'cols-32'), [], 'an impact printer is unchanged');
assert.equal(
  escPosToText(print('Shop', capabilities('epson-tm-series', 'cols-32'), 32)),
  'Shop',
  'the print area command must not appear in the text preview',
);

// The test print shows the price a receipt would show on the same printer.
async function assertTestPagePrices(): Promise<void> {
  const page = async (profileId: string, country?: string, paperWidth = 'cols-32') =>
    renderTestPage(paperWidth, 'full', 'en', 'UTC', capabilities(profileId, paperWidth), {
      store: { country },
    });
  const epson = await page('epson-tm-series', 'IE');
  assert.match(hex(epson), /1b7413(?:1b45..)?50726963653a20d5312c3233342e35300a/, '€ in cp858');
  assert.match(escPosToText(epson), /Price: €1,234\.50\nIf the currency symbol looks/);
  assert.match(escPosToText(await page('escpos-impact-76', 'IE')), /Price: €1,234\.50/);
  assert.match(escPosToText(await page('generic-escpos-58', 'IE')), /Price: EUR1,234\.50/);
  for (const profileId of ['epson-tm-series', 'generic-escpos-58'])
    assert.match(escPosToText(await page(profileId, 'IN')), /Price: Rs1,234\.50/, '₹ has no page');
  assert.match(escPosToText(await page('epson-tm-series', 'JP')), /Price: \S+1,234\n/);
  assert.equal([...hex(epson).matchAll(printAreaCommand)].length, 1, 'test print is centred too');
  assert.doesNotMatch(escPosToText(await page('epson-tm-series')), /Price/, 'no country set');

  const probe = buildTestPage(
    'cols-32',
    'full',
    'en',
    'UTC',
    capabilities('epson-tm-series', 'cols-32'),
    { country: 'IE' },
  );
  assert.match(escPosToText(probe), /Price: €1,234\.50/, 'diagnostic page');
}

assertTestPagePrices().then(() => {
  console.log('Thermal currency and centring bytes: all assertions passed');
});
