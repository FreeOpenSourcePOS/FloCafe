/**
 * Security audit regression suite for backend, auth/PIN rate limiting, thermal
 * printing ESC/POS & CUPS hardening, network printer SSRF guards, and tax-pack
 * signature integrity.
 *
 * Run: node tests/run-electron-node-test.cjs tests/security-audit-backend-hardening.test.ts
 */

const Module = require('module');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');

const originalLoad = Module._load;
const testDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flo-sec-audit-hardening-'));

Module._load = function (request: string, parent: unknown, isMain: boolean) {
  if (request === 'electron') {
    return {
      app: {
        isPackaged: true,
        getPath: () => testDir,
        getVersion: () => '1.0.0',
      },
      safeStorage: {
        isEncryptionAvailable: () => true,
        encryptString: (plain: string) => Buffer.from(`enc:${plain}`, 'utf8'),
        decryptString: (buf: Buffer) => buf.toString('utf8').replace(/^enc:/, ''),
      },
    };
  }
  return originalLoad.call(this, request, parent, isMain);
};

process.env.JWT_SECRET = 'test-secret-security-audit-hardening';

const bcrypt = require('bcryptjs');
const express = require('express');
const expressRateLimit = require('express-rate-limit');
const jwt = require('jsonwebtoken');
const request = require('supertest');
const {
  assertOrThrow,
  assertEqualOrThrow,
  initTestDb,
  closeDatabase,
  now,
} = require('./helpers/test-setup');
const {
  buildEscPos,
  normalizeThermalText,
  pushWrapped,
  safeMultilinePrinterText,
  safePrinterText,
} = require('../main/printers/formatting-helpers');
const {
  GENERIC_THERMAL_CAPABILITIES,
  LATIN_THERMAL_CAPABILITIES,
} = require('../shared/print/thermal-capabilities');
const { cupsQueuePort } = require('../main/printers/print-failure-facts');
const {
  buildBillPrintContext,
  buildBillPrintData,
  renderBillDocumentToClassicLines,
} = require('../main/printers/document-classic');
const { renderBillDocumentToCompactLines } = require('../main/printers/document-compact');
const { renderDeliverySlipViaDocument } = require('../main/printers/document-delivery-slip');
const { renderKotViaDocument } = require('../main/printers/document-kot');
const { buildMenuDocument, renderMenuViaDocument } = require('../main/printers/document-menu');
const {
  buildZReportBody,
  createValidatedPrinterLookup,
  printPaymentTicket,
  printViaUSB,
  renderPluginReceipt,
  validateNetworkPrinterTarget,
} = require('../main/printers/thermal');
const { openSocket } = require('../main/printers/escpos-status');
const { buildBillDocument } = require('../shared/print');
const {
  getHttpsPort,
  getKdsHttpsPort,
  getServerAppHttpsPort,
  getServerPort,
  setHttpsPort,
  setKdsHttpsPort,
  setServerAppHttpsPort,
  setServerPort,
} = require('../main/server-state');
const { normalizeIpForPinRateLimit } = require('../main/middleware/security');
const { validationChecklist } = require('../main/routes/tax-packs');
const { BUNDLED_COUNTRY_PACKS } = require('../main/tax-packs/bundled');
const { printerRoutes } = require('../main/routes/printers');
const { refundRoutes } = require('../main/routes/refunds');
const { authorizationRoutes } = require('../main/routes/authorization');
const { resetPinRateLimitForTests } = require('../main/routes/orders');
const { preVerifyKitchenDeliveryPin } = require('../main/routes/bills');
const { requireMasterPin } = require('../main/middleware/master-pin');
const { resetMasterPinRateLimit, setMasterPin } = require('../main/services/master-pin');
const { getJWTSecret } = require('../main/routes/auth');

const CASH_DRAWER_KICK_HEX = '1b700019fa';
const RAW_KICK_PAYLOAD = '{RAW_BYTES:G3AAGfo=}';

async function testEscPosInjectionHardening(): Promise<void> {
  console.log('\n1. ESC/POS raw byte and control token injection hardening');

  assertOrThrow(
    !safePrinterText(RAW_KICK_PAYLOAD).includes('{RAW_BYTES:'),
    'safePrinterText breaks {RAW_BYTES:...} tokens',
  );
  assertOrThrow(
    !safePrinterText('{RAW_BYTES:unterminated').includes('{RAW_BYTES:'),
    'safePrinterText breaks unterminated {RAW_BYTES: tokens',
  );
  assertOrThrow(
    !safePrinterText('{RAW_BY\x00TES:G3AAGfo=}').includes('{RAW_BYTES:'),
    'safePrinterText breaks NUL-obfuscated {RAW_BYTES:...} tokens',
  );
  assertOrThrow(
    !safePrinterText('{C\x00UT}').includes('{CUT}'),
    'safePrinterText breaks NUL-obfuscated {CUT} tokens',
  );
  const nestedNeutralized = safePrinterText('{RAW_BYTES:{CUT}}');
  assertOrThrow(
    !nestedNeutralized.includes('{RAW_BYTES:') && !nestedNeutralized.includes('{CUT}'),
    'safePrinterText breaks nested {RAW_BYTES:{CUT}} payloads',
  );
  assertEqualOrThrow(
    safePrinterText('Promo {10% off}'),
    'Promo {10% off}',
    'safePrinterText preserves ordinary braced text',
  );

  const transliteratedPayloads = [
    '{RAW_BYTËS:G3AAGfo=}',
    '{RAW_BYTEŞ:G3AAGfo=}',
    '{RA\u0301W_BYTES:G3AAGfo=}',
    '{foo: {RAW_BYTËS:G3AAGfo=}}',
  ];
  const rasterCapabilities = {
    ...LATIN_THERMAL_CAPABILITIES,
    raster: {
      enabled: true,
      widthDots: 576,
      maxBandHeight: 200,
      modes: ['mixed' as const],
    },
  };
  for (const caps of [
    GENERIC_THERMAL_CAPABILITIES,
    LATIN_THERMAL_CAPABILITIES,
    rasterCapabilities,
  ]) {
    for (const payload of transliteratedPayloads) {
      const normalized = normalizeThermalText(safePrinterText(payload), caps);
      assertOrThrow(
        !normalized.includes('{RAW_BYTES:'),
        `transliteration/NFD cannot synthesize {RAW_BYTES: from ${payload}`,
      );
      const buf = buildEscPos(['{INIT}', normalized, '{CUT}'], false, {
        columns: 42,
        language: 'en',
        cutMode: 'full',
        capabilities: caps,
      });
      assertOrThrow(
        !buf.toString('hex').includes(CASH_DRAWER_KICK_HEX),
        `buildEscPos blocks transliterated raw-byte kick for ${payload}`,
      );
    }
    for (const cutPayload of ['{ÇUT}', '{C\u0301UT}', '{RAW_BYTËS:{ÇUT}}']) {
      const normalizedCut = normalizeThermalText(safePrinterText(cutPayload), caps);
      assertOrThrow(
        !normalizedCut.includes('{CUT}') && !normalizedCut.includes('{RAW_BYTES:'),
        `transliteration/NFD cannot synthesize {CUT} from ${cutPayload}`,
      );
      const buf = buildEscPos(['{INIT}', normalizedCut, '{CUT}'], false, {
        columns: 42,
        language: 'en',
        cutMode: 'full',
        capabilities: caps,
      });
      assertEqualOrThrow(
        buf.toString('hex').split('1d5600').length - 1,
        1,
        `buildEscPos emits only single trailer cut for ${cutPayload}`,
      );
    }
  }

  const rasterBoldLine = normalizeThermalText(
    safePrinterText('{B\u0301OLD}Sneaky{/B\u0301OLD} {DOUBLE_WIDÞ}'),
    rasterCapabilities,
  );
  const rasterStyleBuf = buildEscPos(['{INIT}', rasterBoldLine, '{CUT}'], false, {
    columns: 42,
    language: 'en',
    cutMode: 'full',
    capabilities: rasterCapabilities,
  });
  assertOrThrow(
    !rasterStyleBuf.toString('hex').includes('1b4501'),
    'raster-profile normalization in buildEscPos cannot reconstruct {BOLD}',
  );

  // buildEscPos only decodes exact strictly-base64 {RAW_BYTES:...} lines.
  const trailingBuf = buildEscPos(['{INIT}', `${RAW_KICK_PAYLOAD}   1   $10.00`, '{CUT}'], false, {
    columns: 42,
    language: 'en',
    cutMode: 'full',
  });
  assertOrThrow(
    !trailingBuf.toString('hex').includes(CASH_DRAWER_KICK_HEX),
    'buildEscPos does not base64-decode lines with trailing text after {RAW_BYTES:...}',
  );
  const legitimateRawBuf = buildEscPos(['{INIT}', '{RAW_BYTES:G3Ywbw==}', '{CUT}'], false, {
    columns: 42,
    language: 'en',
    cutMode: 'full',
  });
  assertOrThrow(
    legitimateRawBuf.toString('hex').includes(Buffer.from('G3Ywbw==', 'base64').toString('hex')),
    'buildEscPos still decodes exact legitimate {RAW_BYTES:<base64>} lines',
  );

  const injectedAddress = `${'A'.repeat(40)} ${RAW_KICK_PAYLOAD} ${'B'.repeat(40)} {CUT} ${'C'.repeat(40)}`;
  const order = {
    id: 1,
    order_number: 'ORD-SEC-1',
    type: 'delivery',
    created_at: '2026-01-01 12:00:00',
    delivery_address: injectedAddress,
    delivery_note: `${'D'.repeat(40)} ${RAW_KICK_PAYLOAD} {CUT}`,
    special_instructions: `${'E'.repeat(40)} ${RAW_KICK_PAYLOAD} {CUT}`,
    notes: `${'F'.repeat(40)} ${RAW_KICK_PAYLOAD}`,
    items: [
      {
        id: 1,
        product_name: `${RAW_KICK_PAYLOAD} Burger`,
        quantity: 1,
        unit_price: 10,
        total: 10,
        special_instructions: `${'G'.repeat(40)} ${RAW_KICK_PAYLOAD}`,
        addons: [{ name: `${RAW_KICK_PAYLOAD} Cheese`, price: 1, quantity: 1 }],
      },
    ],
  };
  const bill = {
    id: 1,
    bill_number: 'INV-SEC-1',
    subtotal: 11,
    tax_amount: 0,
    total: 11,
    paid_amount: 11,
    balance: 0,
    payment_status: 'paid',
  };
  const business = {
    name: `${RAW_KICK_PAYLOAD} Cafe`,
    address: injectedAddress,
    currency: 'USD',
    currency_symbol: '$',
    country: 'US',
    customer_name: `${RAW_KICK_PAYLOAD} Alice`,
    show_customer_name: true,
    show_name: true,
    show_address: true,
  };

  const ctx = buildBillPrintContext({ columns: 42, language: 'en', business });
  const billDoc = buildBillDocument(buildBillPrintData(order, bill, business, false), ctx);

  // Classic receipt
  const classicLines = renderBillDocumentToClassicLines(billDoc, {
    columns: 42,
    language: 'en',
    locale: 'en-US',
    currency: 'USD',
    currencySymbol: '$',
    trimDecimals: false,
    useUnicode: false,
    arabicShaping: false,
    cutMode: 'full',
  });
  const classicBuf = buildEscPos(classicLines, false, {
    columns: 42,
    language: 'en',
    cutMode: 'full',
  });
  assertOrThrow(
    !classicBuf.toString('hex').includes(CASH_DRAWER_KICK_HEX),
    'classic receipt blocks raw cash drawer kick injection',
  );
  assertEqualOrThrow(
    classicBuf.toString('hex').split('1d5600').length - 1,
    1,
    'classic receipt emits only the single trailer cut command',
  );

  // Compact receipt
  const compactLines = renderBillDocumentToCompactLines(billDoc, {
    columns: 42,
    language: 'en',
    locale: 'en-US',
    currency: 'USD',
    currencySymbol: '$',
    trimDecimals: false,
    useUnicode: false,
    arabicShaping: false,
    cutMode: 'full',
  });
  const compactBuf = buildEscPos(compactLines, false, {
    columns: 42,
    language: 'en',
    cutMode: 'full',
  });
  assertOrThrow(
    !compactBuf.toString('hex').includes(CASH_DRAWER_KICK_HEX),
    'compact receipt blocks raw cash drawer kick injection',
  );
  assertEqualOrThrow(
    compactBuf.toString('hex').split('1d5600').length - 1,
    1,
    'compact receipt emits only the single trailer cut command',
  );

  // Delivery slip
  const slipRes = renderDeliverySlipViaDocument(
    { ...order, total: 11, bills: [] },
    order.items,
    { name: `${RAW_KICK_PAYLOAD} Alice`, phone: '+15551234567', address: injectedAddress },
    {
      columns: 42,
      language: 'en',
      locale: 'en-US',
      currency: 'USD',
      useUnicode: false,
      arabicShaping: false,
      cutMode: 'full',
      showCustomerPhone: true,
    },
  );
  assertOrThrow(
    !slipRes.data.toString('hex').includes(CASH_DRAWER_KICK_HEX),
    'delivery slip blocks raw cash drawer kick injection',
  );
  assertEqualOrThrow(
    slipRes.data.toString('hex').split('1d5600').length - 1,
    1,
    'delivery slip blocks wrapped {CUT} injection',
  );

  // KOT
  const kotRes = renderKotViaDocument(order, order.items, `${RAW_KICK_PAYLOAD} Kitchen`, {
    columns: 42,
    language: 'en',
    locale: 'en-US',
    useUnicode: false,
    arabicShaping: false,
    cutMode: 'full',
  });
  assertOrThrow(
    !kotRes.data.toString('hex').includes(CASH_DRAWER_KICK_HEX),
    'KOT blocks raw cash drawer kick injection',
  );
  assertEqualOrThrow(
    kotRes.data.toString('hex').split('1d5600').length - 1,
    1,
    'KOT blocks wrapped {CUT} injection',
  );

  // Menu print
  const menuDoc = buildMenuDocument(
    [{ id: 'c1', name: `${RAW_KICK_PAYLOAD} Food`, isActive: true, sortOrder: 1 }],
    [
      {
        categoryId: 'c1',
        name: RAW_KICK_PAYLOAD,
        description: `${'A'.repeat(40)} ${RAW_KICK_PAYLOAD} {CUT}`,
        price: 5,
        isActive: true,
        trackInventory: false,
        stockQuantity: 0,
        sortOrder: 1,
      },
    ],
    {
      businessName: `${RAW_KICK_PAYLOAD} Cafe`,
      printedAt: '2026-01-01',
      baseDirection: 'ltr',
      formatPrice: (p: number) => `$${p.toFixed(2)}`,
    },
  );
  const menuRes = renderMenuViaDocument(menuDoc, { columns: 42, language: 'en' });
  assertOrThrow(
    !menuRes.data.toString('hex').includes(CASH_DRAWER_KICK_HEX),
    'menu print blocks raw cash drawer kick injection',
  );
  assertEqualOrThrow(
    menuRes.data.toString('hex').split('1d5600').length - 1,
    1,
    'menu print emits only the single trailer cut command',
  );

  // Z-report body
  const zBody = buildZReportBody(
    {
      z_number: 1,
      business_date: '2026-01-01',
      period_start: '2026-01-01 00:00:00',
      period_end: '2026-01-01 23:59:59',
      opening_float_cents: 1000,
      pay_in_cents: 0,
      pay_out_cents: 0,
      safe_drop_cents: 0,
      payment_methods: [{ method: RAW_KICK_PAYLOAD, count: 1, total_cents: 1000 }],
      refund_count: 0,
      refunded_cents: 0,
      tax_components: [{ title: RAW_KICK_PAYLOAD, amount: 1 }],
      staff_sales: [{ name: RAW_KICK_PAYLOAD, orderCount: 1, revenue_cents: 1000 }],
      expected_cash_cents: 2000,
      counted_cash_cents: 2000,
      variance_cents: 0,
      closed_by_name: `${'A'.repeat(40)} ${RAW_KICK_PAYLOAD}`,
    },
    'en',
    {
      columns: 42,
      cutMode: 'full',
      settings: {
        country: 'US',
        currency: 'USD',
        timezone: 'America/New_York',
        business_name: `${RAW_KICK_PAYLOAD} Cafe`,
        business_address: injectedAddress,
      },
    },
  );
  assertOrThrow(
    !zBody.toString('hex').includes(CASH_DRAWER_KICK_HEX),
    'Z-report body blocks raw cash drawer kick injection',
  );

  // Direct PrintDocument phone field on classic renderer
  const directPhoneDoc = {
    ...billDoc,
    blocks: billDoc.blocks.map((block: any) =>
      block.kind === 'customer'
        ? { ...block, phone: { text: '{BOLD}+1555{CUT}{/BOLD}', direction: 'ltr' } }
        : block,
    ),
  };
  const directClassicLines = renderBillDocumentToClassicLines(directPhoneDoc, {
    columns: 42,
    language: 'en',
    locale: 'en-US',
    currency: 'USD',
    currencySymbol: '$',
    trimDecimals: false,
    useUnicode: false,
    arabicShaping: false,
    cutMode: 'full',
  });
  const directPhoneLine = directClassicLines.find((line: string) => line.includes('+1555'));
  assertOrThrow(
    typeof directPhoneLine === 'string' &&
      !directPhoneLine.includes('{BOLD}') &&
      !directPhoneLine.includes('{CUT}'),
    'direct classic PrintDocument sanitizes customer phone tokens',
  );

  // Plugin receipt template rendering (product_name, customer_phone, bill_number)
  const pluginTemplate = {
    template_id: 'sec-plugin-v1',
    renderer_json: JSON.stringify({ id: 'flocafe-thermal-receipt-template', version: 1 }),
    template_payload_json: JSON.stringify({
      format: 'escpos-line-template-v1',
      widthProfiles: [{ columns: 42, layout: {} }],
    }),
  };
  const pluginOrder = {
    ...order,
    order_number: '{RAW_BYTËS:G3AAGfo=} {CUT}',
    items: [
      {
        id: 1,
        product_name: `${'A'.repeat(24)} ${RAW_KICK_PAYLOAD} {RAW_BYTËS:G3AAGfo=} {ÇUT}`,
        quantity: 1,
        unit_price: 10,
        total: 10,
        addons: [],
      },
    ],
  };
  const pluginBill = { ...bill, bill_number: '{BOLD}INV-1{/BOLD} {CUT}' };
  const pluginBiz = { ...business, customer_phone: '{BOLD}+1555{/BOLD} {ÇUT}' };
  const pluginBuf = renderPluginReceipt(
    pluginTemplate,
    pluginOrder,
    pluginBill,
    pluginBiz,
    42,
    false,
    false,
    'full',
  );
  assertOrThrow(
    !pluginBuf.toString('hex').includes(CASH_DRAWER_KICK_HEX),
    'plugin receipt template blocks direct and transliterated {RAW_BYTES:...} injection',
  );
  assertEqualOrThrow(
    pluginBuf.toString('hex').split('1d5600').length - 1,
    1,
    'plugin receipt template emits only the single trailer cut command',
  );

  // Payment ticket (order_number in qrPayload + transliterated product_name)
  const ticketRes = await printPaymentTicket(
    {
      id: 1,
      order_number: '{BOLD}1{/BOLD}-{ÇUT}',
      type: 'takeaway',
      total: 10,
    },
    [{ product_name: `${'A'.repeat(30)} {RAW_BYTËS:G3AAGfo=} {ÇUT}`, quantity: 1, total: 10 }],
    {
      preview: true,
      settings: {
        business_name: '{RAW_BYTËS:G3AAGfo=} Cafe',
        country: 'US',
        currency: 'USD',
        timezone: 'America/New_York',
      },
    },
  );
  assertOrThrow(
    ticketRes.ok && Array.isArray(ticketRes.bytes) && ticketRes.bytes.length > 0,
    'payment ticket preview builds',
  );
  const ticketBuf = Buffer.from(ticketRes.bytes);
  assertOrThrow(
    !ticketBuf.toString('hex').includes(CASH_DRAWER_KICK_HEX),
    'payment ticket blocks transliterated raw cash drawer kick injection',
  );
  assertEqualOrThrow(
    ticketBuf.toString('hex').split('1d5600').length - 1,
    1,
    'payment ticket emits only the single trailer cut command',
  );
  assertOrThrow(
    ticketBuf.toString('latin1').includes('FLOCAFE-TICKET:{ BOLD }1{ /BOLD }-{ CUT }'),
    'payment ticket neutralizes control tokens in qrPayload text line',
  );

  // Multiline fields preserve explicit authored newlines for raster layout while neutralizing tokens on every line
  const sanitizedMultiline = safeMultilinePrinterText(
    'Line 1\r\n{RAW_BYTES:G3AAGfo=}\n{ÇUT}\x1b@\x00Line 3',
  );
  assertEqualOrThrow(
    sanitizedMultiline,
    'Line 1\n{ RAW_BYTES:G3AAGfo=}\n{ ÇUT }@Line 3',
    'safeMultilinePrinterText preserves explicit newlines while neutralizing tokens and control bytes per line',
  );
  const rasterCaps = {
    ...GENERIC_THERMAL_CAPABILITIES,
    raster: { enabled: true, widthDots: 512, maxBandHeight: 24, modes: ['gs-v-0'] },
  };
  const multilineBillData = buildBillPrintData(
    {
      order_number: 'ORD-ML-1',
      created_at: '2026-01-01T12:00:00Z',
      items: [{ product_name: 'Tea', quantity: 1, unit_price: 5, total: 5 }],
    },
    { bill_number: 'BILL-ML-1', subtotal: 5, tax_amount: 0, total: 5 },
    {
      name: 'Cafe',
      address: 'تهران\r\nخیابان ولیعصر',
      footer_note: `خط اول\n${RAW_KICK_PAYLOAD}\nخط سوم`,
      country: 'US',
      currency: 'USD',
    },
    false,
  );
  const multilineDoc = buildBillDocument(
    multilineBillData,
    buildBillPrintContext({
      columns: 42,
      language: 'en',
      business: { country: 'US', currency: 'USD' },
    }),
  );
  const multilineRasterGroups: Array<{ sourceLines?: string[] }> = [];
  const multilineLines = renderBillDocumentToClassicLines(multilineDoc, {
    columns: 42,
    language: 'en',
    locale: 'en-US',
    currency: 'USD',
    currencySymbol: '$',
    trimDecimals: false,
    useUnicode: false,
    arabicShaping: false,
    cutMode: 'full',
    capabilities: rasterCaps,
    rasterGroups: multilineRasterGroups,
  });
  const allRasterSourceLines = multilineRasterGroups.flatMap((g) => g.sourceLines ?? []);
  assertOrThrow(
    allRasterSourceLines.some((line) => line.includes('تهران\nخیابان ولیعصر')),
    'classic receipt preserves explicit authored newlines in multiline address raster sourceLines',
  );
  assertOrThrow(
    allRasterSourceLines.some((line) => line.includes('خط اول\n{ RAW_BYTES:G3AAGfo=}\nخط سوم')),
    'classic receipt preserves multiline footer newlines while neutralizing embedded raw-byte token',
  );
  const multilineEscPos = buildEscPos(multilineLines, false, {
    columns: 42,
    language: 'en',
    cutMode: 'full',
    capabilities: rasterCaps,
  });
  assertOrThrow(
    !multilineEscPos.toString('hex').includes(CASH_DRAWER_KICK_HEX),
    'multiline receipt does not emit raw cash drawer kick bytes',
  );

  // Newline-split style tokens on raster-enabled profiles must not reassemble in buildEscPos()
  const splitTokenLines: string[] = [];
  pushWrapped(splitTokenLines, '₹ {B\nOLD}hi', 42, 'en', rasterCaps);
  const splitTokenBuf = buildEscPos(splitTokenLines, false, {
    columns: 42,
    language: 'en',
    cutMode: 'full',
    capabilities: rasterCaps,
  });
  assertOrThrow(
    !splitTokenBuf.toString('hex').includes('1b4501'),
    'buildEscPos does not reassemble newline-split {BOLD} token into ESC E 1 bold bytes',
  );
  assertOrThrow(
    !splitTokenBuf.toString('hex').includes('1b2108'),
    'buildEscPos does not reassemble newline-split {BOLD} token into ESC ! bold mode',
  );
  assertOrThrow(
    splitTokenBuf.toString('latin1').includes('{B OLD}hi'),
    'buildEscPos replaces newline with space inside split style token',
  );
}

function testTaxPackSignatureIntegrity(): void {
  console.log('\n2. Tax pack validationChecklist integrity binding');

  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  const basePack = JSON.parse(JSON.stringify(BUNDLED_COUNTRY_PACKS[0]));
  basePack.id = 'test-signed-pack-integrity';
  basePack.publisher = 'community';

  const signedArtifactJson = JSON.stringify({
    artifactType: 'country-tax-pack-plugin',
    schemaVersion: 1,
    taxPack: basePack,
    printTemplates: [],
  });
  const signature = crypto
    .sign(null, Buffer.from(signedArtifactJson, 'utf8'), privateKey)
    .toString('base64');
  const digest = crypto.createHash('sha256').update(signedArtifactJson).digest('hex');

  const validVersion = {
    id: 'v-valid',
    pack_id: basePack.id,
    version: basePack.version,
    schema_version: 1,
    effective_from: basePack.effectiveFrom,
    effective_to: basePack.effectiveTo || null,
    min_flo_version: basePack.minFloVersion,
    published_at: basePack.publishedAt,
    digest,
    signature,
    status: 'installed',
    manifest_json: JSON.stringify({ signedArtifactJson }),
    pack_json: JSON.stringify(basePack),
    created_at: now(),
  };
  const validResult = validationChecklist(validVersion, publicKey);
  assertOrThrow(validResult.valid, 'untampered signed tax pack passes validationChecklist');

  const tamperedPack = JSON.parse(JSON.stringify(basePack));
  let mutatedRules = 0;
  for (const rule of tamperedPack.rules) {
    if (typeof rule.rate === 'string' && rule.rate !== '0') {
      rule.rate = '0';
      mutatedRules += 1;
    }
  }
  if (mutatedRules === 0) {
    tamperedPack.jurisdiction = `${tamperedPack.jurisdiction}-tampered`;
  }
  assertOrThrow(
    JSON.stringify(tamperedPack) !== JSON.stringify(basePack),
    'tampered pack differs from signed pack',
  );
  const tamperedResult = validationChecklist(
    { ...validVersion, id: 'v-tampered', pack_json: JSON.stringify(tamperedPack) },
    publicKey,
  );
  assertOrThrow(!tamperedResult.valid, 'tampered pack_json fails validationChecklist');
  const failedIds = tamperedResult.checks
    .filter((c: { passed: boolean }) => !c.passed)
    .map((c: { id: number }) => c.id);
  assertOrThrow(
    failedIds.includes(5) && failedIds.includes(6),
    `tampered pack_json fails digest (#5) and signature (#6) checks (failed: ${failedIds.join(',')})`,
  );
  const tamperedCheck5 = tamperedResult.checks.find((c: { id: number }) => c.id === 5);
  assertEqualOrThrow(
    tamperedCheck5?.message,
    'Stored pack does not match signed artifact',
    'check 5 accurately reports pack-vs-signed-artifact mismatch instead of blaming digest',
  );

  const malformedArtifactResult = validationChecklist(
    {
      ...validVersion,
      id: 'v-bad-manifest',
      manifest_json: JSON.stringify({ signedArtifactJson: '{not-json' }),
    },
    publicKey,
  );
  assertOrThrow(
    !malformedArtifactResult.valid,
    'malformed manifest.signedArtifactJson fails validationChecklist',
  );
  const malformedCheck5 = malformedArtifactResult.checks.find((c: { id: number }) => c.id === 5);
  assertEqualOrThrow(
    malformedCheck5?.message,
    'Stored signed artifact JSON is invalid',
    'check 5 accurately reports malformed signed artifact JSON',
  );
}

async function testNetworkPrinterSsrfGuards(): Promise<void> {
  console.log('\n3. Network printer HTTPS port & DNS resolution SSRF guards');

  const originalServerPort = getServerPort();
  const originalHttpsPort = getHttpsPort();
  const originalKdsHttpsPort = getKdsHttpsPort();
  const originalServerAppHttpsPort = getServerAppHttpsPort();

  setServerPort(3301);
  setHttpsPort(3443);
  setKdsHttpsPort(3444);
  setServerAppHttpsPort(3445);
  try {
    assertOrThrow(
      validateNetworkPrinterTarget('127.0.0.1', 3443) !== null,
      'blocks loopback targeting active main HTTPS port',
    );
    assertOrThrow(
      validateNetworkPrinterTarget('::1', 3444) !== null,
      'blocks IPv6 loopback targeting active KDS HTTPS port',
    );
    assertOrThrow(
      validateNetworkPrinterTarget('localhost', 3445) !== null,
      'blocks localhost targeting active Server App HTTPS port',
    );
    assertOrThrow(
      validateNetworkPrinterTarget('169.254.170.2', 80) !== null,
      'blocks AWS ECS link-local metadata IP',
    );
    assertOrThrow(
      validateNetworkPrinterTarget('169.254.10.20', 9100) === null,
      'still allows legitimate IPv4 link-local printers',
    );

    // DNS-pinned lookup guard (single result and all: true array modes)
    const runLookup = (
      port: number,
      resolved: string | Array<{ address: string; family: number }>,
    ): Promise<Error | null> =>
      new Promise((resolve) => {
        const fakeResolver = ((
          _host: string,
          _opts: unknown,
          cb: (err: NodeJS.ErrnoException | null, addr: unknown, family?: number) => void,
        ) => {
          if (Array.isArray(resolved)) cb(null, resolved);
          else cb(null, resolved, resolved.includes(':') ? 6 : 4);
        }) as unknown as typeof import('dns').lookup;
        const lookup = createValidatedPrinterLookup(port, fakeResolver);
        lookup(
          'printer.attacker.test',
          Array.isArray(resolved) ? { all: true } : {},
          (err: Error | null) => resolve(err ?? null),
        );
      });

    assertOrThrow(
      (await runLookup(80, '169.254.169.254')) !== null,
      'DNS lookup resolving to cloud metadata IP is rejected',
    );
    assertOrThrow(
      (await runLookup(3443, '127.0.0.1')) !== null,
      'DNS lookup resolving to loopback on active HTTPS port is rejected',
    );
    assertOrThrow(
      (await runLookup(3301, [
        { address: '192.168.1.50', family: 4 },
        { address: '127.0.0.1', family: 4 },
      ])) !== null,
      'multi-record DNS lookup containing blocked loopback FloCafe port is rejected',
    );
    assertOrThrow(
      (await runLookup(9100, '192.168.1.50')) === null,
      'DNS lookup resolving to LAN printer IP is allowed',
    );

    // openSocket validates target upfront before opening a TCP socket
    let openSocketRejected = false;
    try {
      await openSocket('127.0.0.1', 3443, 500);
    } catch (err) {
      openSocketRejected = String((err as Error)?.message || '').includes('local FloCafe');
    }
    assertOrThrow(openSocketRejected, 'openSocket rejects active HTTPS port before connect');
  } finally {
    setHttpsPort(originalHttpsPort);
    setKdsHttpsPort(originalKdsHttpsPort);
    setServerAppHttpsPort(originalServerAppHttpsPort);
    setServerPort(originalServerPort);
  }
}

async function testCupsLeadingDashAndPinRateLimits(
  db: ReturnType<typeof initTestDb>,
): Promise<void> {
  console.log(
    '\n4. CUPS leading-dash printer name rejection & PIN IPv6 /64 rate-limit normalization',
  );

  const ownerId = 'sec-owner-1';
  const managerId = 'sec-manager-1';
  const cashierId = 'sec-cashier-1';
  const ownerPin = '2468';
  const managerPin = '1357';
  const ts = now();

  for (const [id, role, pin] of [
    [ownerId, 'owner', ownerPin],
    [managerId, 'manager', managerPin],
    [cashierId, 'cashier', null],
  ] as const) {
    db.prepare(
      `INSERT INTO users (id, name, email, password, role, pin_hash, is_active, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)`,
    ).run(
      id,
      id,
      `${id}@test.local`,
      bcrypt.hashSync('Password123!', 10),
      role,
      pin ? bcrypt.hashSync(pin, 10) : null,
      ts,
      ts,
    );
  }

  db.prepare(
    `INSERT INTO settings (key, value, updated_at) VALUES ('country', 'US', ?), ('currency', 'USD', ?), ('timezone', 'America/New_York', ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
  ).run(ts, ts, ts);

  const authHeader = (userId: string, role: string) => ({
    Authorization: `Bearer ${jwt.sign({ userId, email: `${userId}@test.local`, role }, getJWTSecret(), { expiresIn: '1h' })}`,
  });

  // Express app with spoofable test remote IP header to test IPv6 /64 & loopback equivalence
  const app = express();
  app.use(express.json());
  app.use(expressRateLimit({ windowMs: 60 * 1000, limit: 1000 }));
  app.use((req: any, _res: any, next: any) => {
    const testIp = req.headers['x-test-remote-ip'];
    if (typeof testIp === 'string') {
      Object.defineProperty(req, 'ip', { value: testIp, configurable: true });
    }
    next();
  });
  app.use((req: any, res: any, next: any) => {
    const header = req.headers.authorization;
    if (!header?.startsWith('Bearer ')) {
      res.status(401).json({ error: 'Authentication required' });
      return;
    }
    req.user = jwt.verify(header.slice(7), getJWTSecret());
    next();
  });
  app.use('/api/printers', printerRoutes);
  app.use('/api/refunds', refundRoutes);
  app.use('/api/authorization', authorizationRoutes);
  app.post('/api/master-pin-test', requireMasterPin, (_req: any, res: any) =>
    res.json({ ok: true }),
  );

  // 4A. CUPS leading-dash printer name rejection & cupsQueuePort / printViaUSB guards
  const expectedCupsNameError =
    'USB printer queue name cannot start with "-" or contain control characters.';
  const expectedControlCharError =
    'name must be 1-128 characters and cannot contain control characters.';

  // Non-CUPS display labels (network & webusb) may start with "-" and remain editable
  const dashNetworkPrinter = await request(app)
    .post('/api/printers')
    .set(authHeader(ownerId, 'owner'))
    .send({ name: '-Front', connection_type: 'network', ip_address: '192.168.1.50' });
  assertEqualOrThrow(
    dashNetworkPrinter.status,
    201,
    'POST /api/printers allows leading-dash display label for network printer',
  );
  const dashNetworkEdit = await request(app)
    .put(`/api/printers/${dashNetworkPrinter.body.printer.id}`)
    .set(authHeader(ownerId, 'owner'))
    .send({ name: '-Front', paper_width: 'cols-48' });
  assertEqualOrThrow(
    dashNetworkEdit.status,
    200,
    'PUT /api/printers allows updating existing leading-dash network printer',
  );
  const dashWebUsbPrinter = await request(app)
    .post('/api/printers')
    .set(authHeader(ownerId, 'owner'))
    .send({ name: '-Bar', connection_type: 'webusb' });
  assertEqualOrThrow(
    dashWebUsbPrinter.status,
    201,
    'POST /api/printers allows leading-dash display label for webusb printer',
  );
  const badControlCharNetwork = await request(app)
    .post('/api/printers')
    .set(authHeader(ownerId, 'owner'))
    .send({ name: 'Front\nLine', connection_type: 'network', ip_address: '192.168.1.50' });
  assertEqualOrThrow(
    badControlCharNetwork.status,
    400,
    'POST /api/printers still rejects control characters on network printers',
  );
  assertEqualOrThrow(
    badControlCharNetwork.body.error,
    expectedControlCharError,
    'POST /api/printers returns control-character error message',
  );

  if (process.platform !== 'win32') {
    for (const badName of ['-V', '-h127.0.0.1:631', '  -o raw']) {
      const res = await request(app)
        .post('/api/printers')
        .set(authHeader(ownerId, 'owner'))
        .send({ name: badName, connection_type: 'usb' });
      assertEqualOrThrow(
        res.status,
        400,
        `POST /api/printers rejects CUPS leading-dash USB name "${badName}"`,
      );
      assertEqualOrThrow(
        res.body.error,
        expectedCupsNameError,
        `POST /api/printers returns CUPS leading-dash error message for "${badName}"`,
      );
    }
    const switchToUsb = await request(app)
      .put(`/api/printers/${dashNetworkPrinter.body.printer.id}`)
      .set(authHeader(ownerId, 'owner'))
      .send({ connection_type: 'usb' });
    assertEqualOrThrow(
      switchToUsb.status,
      400,
      'PUT /api/printers rejects switching leading-dash network printer to CUPS usb',
    );
    assertEqualOrThrow(
      switchToUsb.body.error,
      expectedCupsNameError,
      'PUT /api/printers returns CUPS error when switching leading-dash printer to usb',
    );
  }
  const okPrinter = await request(app)
    .post('/api/printers')
    .set(authHeader(ownerId, 'owner'))
    .send({ name: 'EPSON-TM-T20II', connection_type: 'usb' });
  assertEqualOrThrow(okPrinter.status, 201, 'POST /api/printers allows internal hyphen in name');
  if (process.platform !== 'win32') {
    const badRename = await request(app)
      .put(`/api/printers/${okPrinter.body.printer.id}`)
      .set(authHeader(ownerId, 'owner'))
      .send({ name: '-h127.0.0.1:631' });
    assertEqualOrThrow(badRename.status, 400, 'PUT /api/printers rejects rename to leading-dash');
    assertEqualOrThrow(
      badRename.body.error,
      expectedCupsNameError,
      'PUT /api/printers matches POST error message for leading-dash CUPS USB name',
    );
  }

  for (const unsafeQueue of ['-V', ' -V', 'Kitchen\n-h']) {
    let lpstatInvoked = false;
    const portResult = await cupsQueuePort(unsafeQueue, {
      run: async () => {
        lpstatInvoked = true;
        return { stdout: '' };
      },
    });
    assertEqualOrThrow(
      portResult.kind,
      'unknown',
      `cupsQueuePort returns unknown for unsafe name "${unsafeQueue.replace(/\n/g, '\\n')}"`,
    );
    assertOrThrow(
      !lpstatInvoked,
      `cupsQueuePort does not invoke lpstat for unsafe name "${unsafeQueue.replace(/\n/g, '\\n')}"`,
    );
  }
  if (process.platform === 'darwin' || process.platform === 'linux') {
    const unsafeUsbRes = await printViaUSB(Buffer.from('test'), ' -V');
    assertEqualOrThrow(unsafeUsbRes.ok, false, 'printViaUSB rejects leading-space dash printer');
    assertEqualOrThrow(
      unsafeUsbRes.detail,
      'Invalid CUPS printer name',
      'printViaUSB surfaces invalid CUPS printer name detail',
    );
    assertEqualOrThrow(
      unsafeUsbRes.queuePort,
      undefined,
      'printViaUSB skips cupsQueuePort lookup when CUPS printer name is unsafe',
    );
  }

  // 4B. Refund PIN rate limit shares bucket across loopback forms & IPv6 /64
  db.prepare(
    `INSERT INTO orders (order_number, type, status, subtotal, total, user_id, created_at, updated_at)
     VALUES ('ORD-REF-SEC', 'takeaway', 'completed', 50, 50, ?, ?, ?)`,
  ).run(cashierId, ts, ts);
  const orderRow = db.prepare("SELECT id FROM orders WHERE order_number = 'ORD-REF-SEC'").get() as {
    id: number;
  };
  db.prepare(
    `INSERT INTO bills (bill_number, order_id, subtotal, tax_amount, total, paid_amount, balance, payment_status, payment_details, paid_at, created_at, updated_at)
     VALUES ('BILL-REF-SEC', ?, 50, 0, 50, 50, 0, 'paid', ?, ?, ?, ?)`,
  ).run(orderRow.id, JSON.stringify([{ method: 'cash', amount: 50 }]), ts, ts, ts);
  const billRow = db.prepare("SELECT id FROM bills WHERE bill_number = 'BILL-REF-SEC'").get() as {
    id: number;
  };

  resetPinRateLimitForTests();
  const ipv6Rotation = [
    '2001:db8:abcd:1234::1',
    '2001:db8:abcd:1234::2',
    '2001:db8:abcd:1234::3',
    '2001:db8:abcd:1234::4',
    '2001:db8:abcd:1234::5',
  ];
  for (const ip of ipv6Rotation) {
    const res = await request(app)
      .post('/api/refunds')
      .set(authHeader(managerId, 'manager'))
      .set('x-test-remote-ip', ip)
      .send({
        bill_id: billRow.id,
        method: 'cash',
        amount: 10,
        reason: 'test',
        approver_id: ownerId,
        override_pin: '9999',
      });
    assertEqualOrThrow(res.status, 403, `refund wrong PIN from ${ip} returns 403`);
    assertEqualOrThrow(
      res.body.display_code,
      'approver_pin_invalid',
      `refund 403 from ${ip} is specifically approver_pin_invalid`,
    );
  }
  const refundBlocked = await request(app)
    .post('/api/refunds')
    .set(authHeader(managerId, 'manager'))
    .set('x-test-remote-ip', '2001:db8:abcd:1234::9999')
    .send({
      bill_id: billRow.id,
      method: 'cash',
      amount: 10,
      reason: 'test',
      approver_id: ownerId,
      override_pin: ownerPin,
    });
  assertEqualOrThrow(
    refundBlocked.status,
    429,
    '6th refund PIN attempt from another address in same IPv6 /64 is rate-limited (429)',
  );

  // 4C. Authorization self-privilege PIN rate limit normalizes loopback aliases & IPv6 /64
  db.prepare(
    `INSERT INTO users (id, name, email, password, role, pin_hash, is_active, created_at, updated_at)
     VALUES ('sec-owner-2', 'Owner 2', 'sec-owner-2@test.local', ?, 'owner', ?, 1, ?, ?)`,
  ).run(bcrypt.hashSync('Password123!', 10), bcrypt.hashSync('5678', 10), ts, ts);

  const authzGet = await request(app)
    .get('/api/authorization/users/' + ownerId)
    .set(authHeader(ownerId, 'owner'));
  assertEqualOrThrow(authzGet.status, 200, 'read owner authorization revision');
  const ownerAuthzRevision = authzGet.body.revision;

  resetPinRateLimitForTests();
  const loopbackForms = ['127.0.0.1', '::1', '::ffff:127.0.0.1', '0:0:0:0:0:0:0:1', '127.0.0.1'];
  for (const ip of loopbackForms) {
    const res = await request(app)
      .put('/api/authorization/users/' + ownerId)
      .set(authHeader(ownerId, 'owner'))
      .set('x-test-remote-ip', ip)
      .send({
        revision: ownerAuthzRevision,
        overrides: [{ permission_id: 'settings.manage', effect: 'deny' }],
        override_pin: '0000',
      });
    assertEqualOrThrow(
      res.status,
      403,
      `authorization self-lockout wrong PIN from ${ip} returns 403`,
    );
    assertEqualOrThrow(
      res.body.code,
      'self_privilege_change_factor_invalid',
      `authorization 403 from ${ip} is specifically self_privilege_change_factor_invalid`,
    );
  }
  const authzBlocked = await request(app)
    .put('/api/authorization/users/' + ownerId)
    .set(authHeader(ownerId, 'owner'))
    .set('x-test-remote-ip', '::1')
    .send({
      revision: ownerAuthzRevision,
      overrides: [{ permission_id: 'settings.manage', effect: 'deny' }],
      override_pin: ownerPin,
    });
  assertEqualOrThrow(
    authzBlocked.status,
    429,
    '6th authorization self-lockout PIN attempt across loopback aliases is rate-limited (429)',
  );

  // 4D. Master PIN middleware collapses remote global IPv6 /64, while keeping LAN IPv6 terminals isolated
  assertEqualOrThrow(
    normalizeIpForPinRateLimit('0000::1'),
    '127.0.0.1',
    'expanded loopback alias normalizes to 127.0.0.1',
  );
  assertEqualOrThrow(
    normalizeIpForPinRateLimit('::ffff:7f00:1'),
    '127.0.0.1',
    'IPv4-mapped hex loopback normalizes to 127.0.0.1',
  );
  assertEqualOrThrow(
    normalizeIpForPinRateLimit('fe80::1%en0'),
    normalizeIpForPinRateLimit('FE80:0:0:0:0:0:0:0001'),
    'equivalent textual forms of a link-local IPv6 terminal share one canonical bucket',
  );
  assertOrThrow(
    normalizeIpForPinRateLimit('fe80::1%en0') !== normalizeIpForPinRateLimit('fe80::2%en0'),
    'distinct link-local fe80:: POS terminals do not share one PIN lockout bucket',
  );
  assertOrThrow(
    normalizeIpForPinRateLimit('fd12:3456:789a:1::10') !==
      normalizeIpForPinRateLimit('fd12:3456:789a:1::20'),
    'distinct ULA IPv6 LAN terminals do not share one PIN lockout bucket',
  );

  // Host LAN global unicast IPv6 /64 isolation branch (getLocalLanIpv6Prefixes)
  const originalNetworkInterfaces = os.networkInterfaces;
  os.networkInterfaces = () => ({
    lo0: [
      {
        address: '::1',
        netmask: 'ffff:ffff:ffff:ffff:ffff:ffff:ffff:ffff',
        family: 'IPv6',
        mac: '00:00:00:00:00:00',
        internal: true,
        cidr: '::1/128',
        scopeid: 0,
      },
    ],
    en0: [
      {
        address: '192.168.1.5',
        netmask: '255.255.255.0',
        family: 'IPv4',
        mac: 'aa:bb:cc:dd:ee:ff',
        internal: false,
        cidr: '192.168.1.5/24',
      },
      {
        address: '2601:db8:42:99::1',
        netmask: 'ffff:ffff:ffff:ffff::',
        family: 'IPv6',
        mac: 'aa:bb:cc:dd:ee:ff',
        internal: false,
        cidr: '2601:db8:42:99::1/64',
        scopeid: 0,
      },
    ],
  });
  try {
    const lanGlobalA = normalizeIpForPinRateLimit('2601:db8:42:99::10');
    const lanGlobalAAlias = normalizeIpForPinRateLimit('2601:0DB8:0042:0099:0:0:0:0010');
    const lanGlobalB = normalizeIpForPinRateLimit('2601:db8:42:99::20');
    const remoteGlobal = normalizeIpForPinRateLimit('2001:db8:abcd:1234::77');
    assertEqualOrThrow(
      lanGlobalA,
      '2601:0db8:0042:0099:0000:0000:0000:0010',
      'host LAN global unicast IPv6 terminal keeps full canonical address bucket',
    );
    assertEqualOrThrow(
      lanGlobalA,
      lanGlobalAAlias,
      'equivalent notations of host LAN global unicast IPv6 terminal share one bucket',
    );
    assertEqualOrThrow(
      lanGlobalB,
      '2601:0db8:0042:0099:0000:0000:0000:0020',
      'second terminal on host LAN global unicast /64 gets distinct canonical bucket',
    );
    assertEqualOrThrow(
      remoteGlobal,
      '2001:0db8:abcd:1234::/64',
      'remote global unicast IPv6 outside host LAN still collapses to /64',
    );
  } finally {
    os.networkInterfaces = originalNetworkInterfaces;
  }

  setMasterPin('4321');
  resetMasterPinRateLimit('master-pin:2001:0db8:abcd:1234::/64');
  for (let i = 0; i < 4; i++) {
    const res = await request(app)
      .post('/api/master-pin-test')
      .set(authHeader(ownerId, 'owner'))
      .set('x-test-remote-ip', ipv6Rotation[i])
      .send({ master_pin: '0000' });
    assertEqualOrThrow(res.status, 403, `master PIN attempt ${i + 1} in IPv6 /64 returns 403`);
  }
  const masterFifth = await request(app)
    .post('/api/master-pin-test')
    .set(authHeader(ownerId, 'owner'))
    .set('x-test-remote-ip', '2001:db8:abcd:1234::beef')
    .send({ master_pin: '0000' });
  assertEqualOrThrow(
    masterFifth.status,
    429,
    '5th master PIN failure across distinct remote IPv6 /64 addresses locks out (429)',
  );

  // One link-local LAN terminal exhausting Master PIN does NOT lock out a neighboring LAN terminal
  const lanTerminalA = 'fe80::10%en0';
  const lanTerminalB = 'fe80::20%en0';
  resetMasterPinRateLimit(`master-pin:${normalizeIpForPinRateLimit(lanTerminalA)}`);
  resetMasterPinRateLimit(`master-pin:${normalizeIpForPinRateLimit(lanTerminalB)}`);
  for (let i = 0; i < 5; i++) {
    const res = await request(app)
      .post('/api/master-pin-test')
      .set(authHeader(ownerId, 'owner'))
      .set('x-test-remote-ip', lanTerminalA)
      .send({ master_pin: '0000' });
    assertEqualOrThrow(
      res.status,
      i === 4 ? 429 : 403,
      `LAN terminal A Master PIN failure ${i + 1}`,
    );
  }
  const lanTerminalBOk = await request(app)
    .post('/api/master-pin-test')
    .set(authHeader(ownerId, 'owner'))
    .set('x-test-remote-ip', lanTerminalB)
    .send({ master_pin: '4321' });
  assertEqualOrThrow(
    lanTerminalBOk.status,
    200,
    'neighboring fe80:: LAN terminal can still authorize Master PIN after another terminal locks out',
  );

  // 4E. Bills kitchen-delivery override PIN collapses IPv6 /64
  resetPinRateLimitForTests();
  for (const ip of ipv6Rotation) {
    let status = 0;
    try {
      await preVerifyKitchenDeliveryPin(db, '0000', ip);
    } catch (err) {
      status = (err as { statusCode?: number }).statusCode ?? 0;
    }
    assertEqualOrThrow(status, 403, `kitchen-delivery wrong PIN from ${ip} returns 403`);
  }
  let kitchenDeliveryStatus = 0;
  try {
    await preVerifyKitchenDeliveryPin(db, managerPin, '2001:db8:abcd:1234::cafe');
  } catch (err) {
    kitchenDeliveryStatus = (err as { statusCode?: number }).statusCode ?? 0;
  }
  assertEqualOrThrow(
    kitchenDeliveryStatus,
    429,
    '6th kitchen-delivery PIN attempt in same IPv6 /64 is rate-limited (429)',
  );
  resetPinRateLimitForTests();
}

async function main(): Promise<void> {
  const db = initTestDb();
  try {
    await testEscPosInjectionHardening();
    testTaxPackSignatureIntegrity();
    await testNetworkPrinterSsrfGuards();
    await testCupsLeadingDashAndPinRateLimits(db);
    console.log('\nAll backend security audit hardening checks passed.');
  } finally {
    closeDatabase();
    Module._load = originalLoad;
    fs.rmSync(testDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
