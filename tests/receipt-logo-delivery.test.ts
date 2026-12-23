/**
 * The logo must survive every print path: the USB fallback, slow image decoding in a browser print,
 * and printers with a small receive buffer.
 *
 * Usage: tsx --tsconfig tests/tsconfig.json -r ./tests/register-tsx.cjs tests/receipt-logo-delivery.test.ts
 */
import assert from 'node:assert/strict';
import * as path from 'node:path';

const moduleApi = require('module') as { _resolveFilename: (...args: any[]) => string };
const originalResolveFilename = moduleApi._resolveFilename;
moduleApi._resolveFilename = function (request: string, ...rest: any[]) {
  let resolved = request;
  if (request.startsWith('@print/')) {
    resolved = path.resolve(__dirname, '../shared/print', request.slice('@print/'.length));
  } else if (request.startsWith('@shared/')) {
    resolved = path.resolve(__dirname, '../shared', request.slice('@shared/'.length));
  } else if (request.startsWith('@/')) {
    resolved = path.resolve(__dirname, '../frontend/src', request.slice('@/'.length));
  } else if (request === '@countries') {
    resolved = path.resolve(__dirname, '../main/countries.ts');
  }
  return originalResolveFilename.call(this, resolved, ...rest);
};

const { getLogoRasterBands, pack1BitPixels } =
  require('../shared/print/image-raster') as typeof import('../shared/print/image-raster');
const { encodeGsV0Band } =
  require('../shared/print/raster') as typeof import('../shared/print/raster');
const { buildClassicReceiptBytes, buildCompactReceiptBytes } =
  require('../frontend/src/lib/printer/receipt-encoder') as typeof import('../frontend/src/lib/printer/receipt-encoder');
const { defaultWebUsbCapabilities, nativeFallbackCapabilities } =
  require('../frontend/src/hooks/usePrinter') as typeof import('../frontend/src/hooks/usePrinter');
const { printWebBill } =
  require('../frontend/src/lib/printer/web-print') as typeof import('../frontend/src/lib/printer/web-print');

const LOGO_URL =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

function logoRaster(width: number, height: number): string {
  const pixels = new Uint8Array(width * height).map((_, i) => ((i * 7) % 3 === 0 ? 1 : 0));
  const dataBase64 = Buffer.from(pack1BitPixels(pixels, width, height)).toString('base64');
  return JSON.stringify({
    version: 1,
    originalDataUrl: LOGO_URL,
    variants: { [String(width)]: { width, height, dataBase64 } },
  });
}

const order = {
  id: 1,
  order_number: 'ORD-1',
  type: 'takeaway',
  created_at: '2026-12-24T10:00:00.000Z',
  items: [
    {
      id: 1,
      product_name: 'Espresso',
      quantity: 1,
      unit_price: 5,
      subtotal: 5,
      total: 5,
      status: 'served',
    },
  ],
};
const bill = {
  id: 1,
  bill_number: 'INV-1',
  subtotal: 5,
  tax_amount: 0,
  discount_amount: 0,
  total: 5,
  paid_amount: 5,
  payment_status: 'paid',
  payment_details: [{ method: 'cash', amount: 5 }],
  created_at: '2026-12-24T10:00:00.000Z',
  order,
} as any;
const tenant = { business_name: 'Flo Cafe', currency: 'USD', country: 'US', timezone: 'UTC' };

const hasLogo = (bytes: Uint8Array) =>
  Buffer.from(bytes).includes(Buffer.from([0x1d, 0x76, 0x30, 0x00]));

/** A popup whose logo finishes decoding only when the test says so. */
function popup(decode: () => Promise<void>) {
  const win: any = {
    closed: false,
    printCalls: 0,
    onload: null,
    document: {
      readyState: 'complete',
      images: [{ complete: false, decode }],
      open() {},
      write() {},
      close() {},
    },
    print: () => (win.printCalls += 1),
    close: () => (win.closed = true),
  };
  return win;
}

async function main() {
  console.log('--- USB fallback keeps the logo ---');
  const capabilities = defaultWebUsbCapabilities(80);
  const options = { showLogo: true, receiptLogo: LOGO_URL, receiptLogoRaster: logoRaster(576, 96) };
  for (const [name, build] of [
    ['classic', buildClassicReceiptBytes],
    ['compact', buildCompactReceiptBytes],
  ] as const) {
    assert.ok(hasLogo(build(bill, tenant, { ...options, capabilities })), `${name}: normal path`);
    assert.ok(
      hasLogo(
        build(bill, tenant, {
          ...options,
          capabilities: nativeFallbackCapabilities(capabilities),
          logoCapabilities: capabilities,
        }),
      ),
      `${name}: the fallback receipt keeps the logo`,
    );
    const noRaster = { ...capabilities, raster: { ...capabilities.raster, enabled: false } };
    assert.ok(
      !hasLogo(
        build(bill, tenant, { ...options, capabilities: noRaster, logoCapabilities: noRaster }),
      ),
      `${name}: a printer that cannot print bitmaps still gets none`,
    );
  }

  console.log('--- Logo commands fit a 4 KB printer buffer ---');
  for (const width of [384, 576]) {
    const bands = getLogoRasterBands(logoRaster(width, 240), width, 200);
    assert.equal(
      bands.reduce((sum, band) => sum + band.heightDots, 0),
      240,
      `${width}: every row is printed`,
    );
    for (const band of bands) {
      assert.ok(encodeGsV0Band(band, 200).length < 4096, `${width}: a command fits the buffer`);
    }
  }

  console.log('--- Browser print waits for the logo ---');
  globalThis.fetch = (async () =>
    new Response(JSON.stringify({ enabled: false, demo: false }), {
      status: 200,
    })) as typeof fetch;
  let finishDecoding = () => {};
  const slow = popup(() => new Promise<void>((resolve) => (finishDecoding = resolve)));
  const printing = printWebBill(bill, tenant, { languages: ['en'] as any }, slow);
  await new Promise((resolve) => setTimeout(resolve, 150));
  assert.equal(slow.printCalls, 0, 'nothing prints while the logo is still decoding');
  finishDecoding();
  await printing;
  assert.equal(slow.printCalls, 1, 'the receipt prints once the logo is ready');

  const broken = popup(() => Promise.reject(new Error('bad image')));
  await printWebBill(bill, tenant, { languages: ['en'] as any }, broken);
  assert.equal(broken.printCalls, 1, 'a broken logo does not block the receipt');

  const stuck = popup(() => new Promise<void>(() => {}));
  await printWebBill(bill, tenant, { languages: ['en'] as any }, stuck);
  assert.equal(stuck.printCalls, 1, 'a logo that never decodes does not block the receipt');

  console.log('Receipt logo delivery: all checks passed');
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
