/**
 * Receipt logo decision and fallback: one shared resolver feeds the classic and compact bill
 * renderers. A raster-capable printer prints the bitmap, a printer that cannot print bitmaps prints
 * the business name centred instead of leaving a gap, and a disabled toggle prints neither.
 *
 * Usage: node tests/run-electron-node-test.cjs tests/receipt-logo-consistency.test.ts
 */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { resolveReceiptLogo } from '../shared/print/receipt-logo';
import { pack1BitPixels, type ReceiptLogoData } from '../shared/print/image-raster';

const Module = require('module');
const originalLoad = Module._load;
const testDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flo-receipt-logo-'));
Module._load = function (request: string, parent: unknown, isMain: boolean) {
  if (request === 'electron')
    return { app: { isPackaged: true, getPath: () => testDir, getVersion: () => 'test' } };
  return originalLoad.apply(this, arguments as any);
};

const { resolvePrinterProfile, capabilitiesForPrinter } =
  require('../main/printers/profiles') as typeof import('../main/printers/profiles');
const { receiptDocumentLines } =
  require('../main/printers/thermal') as typeof import('../main/printers/thermal');
const { assertOrThrow, assertEqualOrThrow } = require('./helpers/test-setup');

const LOGO_URL =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

function sampleRaster(): string {
  const w = 16;
  const h = 16;
  const pixels = new Uint8Array(w * h).map((_, i) =>
    ((i % w) + Math.floor(i / w)) % 2 === 0 ? 1 : 0,
  );
  const dataBase64 = Buffer.from(pack1BitPixels(pixels, w, h)).toString('base64');
  const data: ReceiptLogoData = {
    version: 1,
    originalDataUrl: LOGO_URL,
    variants: {
      '384': { width: w, height: h, dataBase64 },
      '576': { width: w, height: h, dataBase64 },
    },
  };
  return JSON.stringify(data);
}

const order = {
  order_number: 'ORD-LOGO-1',
  type: 'dine_in',
  table_number: '4',
  created_at: '2026-10-29 12:00:00',
  items: [{ product_name: 'Espresso', quantity: 2, unit_price: 3.5, subtotal: 7, addons: [] }],
};
const bill = {
  bill_number: 'INV-LOGO-1',
  subtotal: 7,
  tax_amount: 0,
  discount_amount: 0,
  total: 7,
  payment_method: 'cash',
  paid_amount: 7,
  change_amount: 0,
  created_at: '2026-10-29 12:05:00',
  order,
};

function render(business: Record<string, unknown>, template: 'classic' | 'compact', caps: unknown) {
  const doc = receiptDocumentLines(
    order,
    bill,
    { name: 'Flo Logo Cafe', currency: 'USD', country: 'US', timezone: 'UTC', ...business },
    template,
    32,
    false,
    false,
    false,
    'en',
    undefined,
    'partial',
    caps,
  );
  return doc!.lines as string[];
}

function main() {
  console.log('Resolver');
  assertEqualOrThrow(
    resolveReceiptLogo({ showLogo: false, receiptLogo: LOGO_URL }).requested,
    false,
    'toggle off requests nothing',
  );
  assertEqualOrThrow(
    resolveReceiptLogo({ showLogo: true }).requested,
    false,
    'toggle on without a logo requests nothing',
  );
  const legacy = resolveReceiptLogo({
    showLogo: true,
    receiptLogo: LOGO_URL,
    receiptLogoRaster: '',
  });
  assertEqualOrThrow(
    legacy.requested,
    true,
    'a stored logo without raster still counts as requested',
  );
  assertEqualOrThrow(legacy.logoRaster, null, 'and carries no raster');

  const rasterCaps = capabilitiesForPrinter(
    resolvePrinterProfile({ name: 'EPSON TM-T88VI' }),
    'cols-48',
  );
  const impactProfile = resolvePrinterProfile({ name: 'x', profile_id: 'escpos-impact-76' } as any);
  const impactCaps = capabilitiesForPrinter(impactProfile, 'cols-32');
  const raster = sampleRaster();
  const withLogo = {
    show_logo: true,
    show_name: false,
    receipt_logo: LOGO_URL,
    receipt_logo_raster: raster,
  };

  for (const template of ['classic', 'compact'] as const) {
    console.log(`Template ${template}`);
    const rasterLines = render(withLogo, template, rasterCaps);
    assertOrThrow(
      rasterLines.some((l) => l.startsWith('{RAW_BYTES:')),
      `${template}: raster printer prints the bitmap`,
    );
    assertOrThrow(
      !rasterLines.some((l) => l.includes('Flo Logo Cafe') && l.includes('{CENTER}')),
      `${template}: and no name stand-in`,
    );

    const impactLines = render(withLogo, template, impactCaps);
    assertOrThrow(
      !impactLines.some((l) => l.startsWith('{RAW_BYTES:')),
      `${template}: impact printer prints no bitmap`,
    );
    assertOrThrow(
      impactLines.some((l) => l.includes('{CENTER}') && l.includes('Flo Logo Cafe')),
      `${template}: impact printer prints the business name instead`,
    );

    const legacyLines = render({ ...withLogo, receipt_logo_raster: '' }, template, rasterCaps);
    assertOrThrow(
      legacyLines.some((l) => l.includes('{CENTER}') && l.includes('Flo Logo Cafe')),
      `${template}: a logo without raster falls back to the name`,
    );

    const offLines = render({ ...withLogo, show_logo: false }, template, rasterCaps);
    assertOrThrow(
      !offLines.some((l) => l.startsWith('{RAW_BYTES:')),
      `${template}: toggle off prints no bitmap`,
    );
    assertOrThrow(
      !offLines.some((l) => l.includes('Flo Logo Cafe')),
      `${template}: toggle off prints no name stand-in`,
    );

    const namedLines = render({ ...withLogo, show_name: true }, template, impactCaps);
    assertEqualOrThrow(
      namedLines.filter((l) => l.includes('Flo Logo Cafe') && l.includes('{CENTER}')).length,
      1,
      `${template}: the name is never printed twice`,
    );
  }

  console.log('\nall receipt logo consistency checks passed');
}

main();
