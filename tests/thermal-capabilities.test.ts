import assert from 'node:assert/strict';

import { buildEscPos, escPosToText, formatKOT } from '../main/printers/thermal';
import { printLabel } from '../main/print/print-labels.generated';
import { PRINT_CONCEPT_IDS } from '../shared/print/concepts';
import { resolveCurrencyPrefix } from '../main/printers/formatting-helpers';
import { resolvePrinterProfile } from '../main/printers/profiles';
import {
  GENERIC_THERMAL_CAPABILITIES,
  LATIN_THERMAL_CAPABILITIES,
  isThermalTextRepresentable,
  normalizeThermalText,
  selectThermalCodePage,
  escPosCodePageId,
  type ThermalPrinterCapabilities,
} from '../shared/print/thermal-capabilities';

function loadFrontendKotEncoder(): typeof import('../frontend/src/lib/printer/kot-encoder') {
  const path = require('node:path') as typeof import('node:path');
  const moduleApi = require('node:module') as { _resolveFilename: (...args: any[]) => string };
  const originalResolveFilename = moduleApi._resolveFilename;
  moduleApi._resolveFilename = function (
    request: string,
    parent: any,
    isMain: boolean,
    options?: any,
  ) {
    let resolvedRequest = request;
    if (request === '@countries') resolvedRequest = path.resolve(__dirname, '../main/countries.ts');
    else if (request.startsWith('@/'))
      resolvedRequest = path.resolve(__dirname, '../frontend/src', request.slice(2));
    else if (request.startsWith('@print/'))
      resolvedRequest = path.resolve(__dirname, '../shared/print', request.slice('@print/'.length));
    return originalResolveFilename.call(this, resolvedRequest, parent, isMain, options);
  };
  try {
    return require('../frontend/src/lib/printer/kot-encoder');
  } finally {
    moduleApi._resolveFilename = originalResolveFilename;
  }
}

const order = {
  order_number: 'CAP-001',
  type: 'dine_in',
  created_at: '2026-08-21 18:42:00',
  table: { name: '4' },
  customer: { name: 'Asha' },
  items: [
    { quantity: 1, product_name: 'چای', status: 'pending', addons: [], special_instructions: '' },
  ],
};

const latinCodePageCapabilities: ThermalPrinterCapabilities = {
  ...GENERIC_THERMAL_CAPABILITIES,
  encoding: { codePages: ['cp437', 'cp850', 'cp858'], preferredCodePage: 'cp437' },
  representability: { scripts: ['ascii', 'latin'] },
  transliteration: { enabled: false },
};

const shapingCapabilities: ThermalPrinterCapabilities = {
  ...GENERIC_THERMAL_CAPABILITIES,
  shaping: { arabic: true },
};

function outputPair(
  capabilities: ThermalPrinterCapabilities,
  arabicShaping: boolean,
  kotOrder = order,
  useUnicode = false,
): { backend: string; webusb: string; backendWarnings: any[]; webusbWarnings: any[] } {
  const backendWarnings: any[] = [];
  const backend = escPosToText(
    formatKOT(
      kotOrder,
      kotOrder.items,
      'Kitchen',
      42,
      useUnicode,
      'full',
      'en-US',
      { timeZone: 'UTC' },
      backendWarnings,
      arabicShaping,
      'en',
      capabilities,
    ),
  );
  const webusbWarnings: any[] = [];
  const encoder = loadFrontendKotEncoder();
  const webusb = escPosToText(
    Buffer.from(
      encoder.buildKotBytes(
        kotOrder as any,
        {
          paperWidth: 58,
          language: 'en',
          stationName: 'Kitchen',
          locale: 'en-US',
          timezone: 'UTC',
          arabicShaping,
          capabilities,
        },
        webusbWarnings,
      ),
    ),
  );
  return { backend, webusb, backendWarnings, webusbWarnings };
}

function run(): void {
  const generic = resolvePrinterProfile({ profile_id: 'generic-escpos-80' });
  assert.deepEqual(generic.capabilities.encoding.codePages, ['ascii']);
  assert.equal(generic.capabilities.warnings.financialText, 'refuse');
  assert.equal(normalizeThermalText('Küche', generic.capabilities), 'Kueche');
  assert.equal(
    isThermalTextRepresentable('Burrito de Camarón 1 $550', generic.capabilities),
    false,
  );
  const buildGenericFinancialLine = (line: string) => {
    const warnings: any[] = [];
    const bytes = buildEscPos(
      [line],
      false,
      { capabilities: generic.capabilities, financialLineRanges: [{ lineIndex: 0, lineCount: 1 }] },
      warnings,
    );
    return { text: bytes.toString('latin1'), warnings };
  };
  const genericCamaron = buildGenericFinancialLine('Burrito de Camarón 1 $550');
  assert.deepEqual(genericCamaron.warnings, []);
  assert.ok(genericCamaron.text.includes('Burrito de Camaron 1 $550'));
  // Letters without a plain form, other scripts and mixed Arabic lines still refuse the row.
  for (const line of [
    'किनारा 1 $550',
    'Café ½ $550',
    'Vin 12° $550',
    'Café کافه $550',
    'Кофе é $550',
  ]) {
    const refused = buildGenericFinancialLine(line);
    assert.equal(refused.warnings[0]?.kind, 'financial', line);
    assert.equal(refused.text, '', line);
  }

  // Accents are dropped only once image output is off; with it on they still need an image.
  for (const id of ['generic-escpos-80', 'generic-escpos-58']) {
    const { capabilities } = resolvePrinterProfile({ profile_id: id });
    const noImage = { ...capabilities, raster: { ...capabilities.raster, enabled: false } };
    const samples: Array<[string, string]> = [
      ['Espèces', 'Especes'],
      ['café', 'cafe'],
      ['cafe\u0301', 'cafe'],
      ['Jalapeño à la Côte', 'Jalapeno a la Cote'],
      ['Œufs Łódź Çorba', 'OEufs Lodz Corba'],
      ['N° de facture', 'No de facture'],
      ['Pedido N.º 7', 'Pedido N.o 7'],
      ['¡Gracias!', 'Gracias!'],
      ['Test d’imprimante', "Test d'imprimante"],
    ];
    for (const [text, plain] of samples) {
      assert.equal(isThermalTextRepresentable(text, capabilities), false, text);
      assert.equal(normalizeThermalText(text, capabilities), text);
      assert.equal(isThermalTextRepresentable(text, noImage), true, text);
      assert.equal(normalizeThermalText(text, noImage), plain);
    }
    // Every shipped label in a Latin-script language must survive without image printing.
    for (const language of [
      'en',
      'es',
      'de',
      'tr',
      'fil',
      'fr',
      'it',
      'pt',
      'id',
      'nl',
      'sq',
      'vi',
    ])
      for (const concept of PRINT_CONCEPT_IDS)
        assert.match(
          normalizeThermalText(printLabel(language, concept), noImage),
          /^[\x00-\x7F]*$/,
          `${language} ${concept}`,
        );
    // Currency letters are never stripped: zł is PLN, not "zl".
    for (const caps of [capabilities, noImage]) {
      assert.equal(resolveCurrencyPrefix('zł', false, caps, false, 'PLN'), 'PLN');
      assert.equal(resolveCurrencyPrefix('Kč', false, caps, false, 'CZK'), 'CZK');
      assert.equal(resolveCurrencyPrefix('€', false, caps, false, 'EUR'), 'EUR');
    }
    const latinNoImage = {
      ...LATIN_THERMAL_CAPABILITIES,
      raster: { ...LATIN_THERMAL_CAPABILITIES.raster, enabled: false },
    };
    assert.equal(resolveCurrencyPrefix('zł', false, latinNoImage, false, 'PLN'), 'PLN');
    assert.equal(resolveCurrencyPrefix('Kč', false, latinNoImage, false, 'CZK'), 'CZK');
    assert.equal(normalizeThermalText('12,00 zł', latinNoImage), '12,00 PLN');
    // Delivery slips format the amount and its symbol as one text.
    assert.equal(normalizeThermalText('Do zapłaty: 12,00 zł', noImage), 'Do zaplaty: 12,00 PLN');
    assert.equal(normalizeThermalText('Kč1 250,00', noImage), 'CZK1 250,00');
    assert.equal(normalizeThermalText('złoty Kčs', noImage), 'zloty Kcs', 'words are not symbols');
  }

  const hindiOrder = { ...order, items: [{ ...order.items[0], product_name: 'किनारा' }] };
  const hindiWarnings: any[] = [];
  const hindiBytes = formatKOT(
    hindiOrder,
    hindiOrder.items,
    'Kitchen',
    42,
    false,
    'full',
    'hi-IN',
    { timeZone: 'UTC' },
    hindiWarnings,
    false,
    'hi',
    generic.capabilities,
  );
  assert.equal(isThermalTextRepresentable('किनारा', generic.capabilities), false);
  assert.equal(generic.capabilities.raster.font, undefined);
  assert.ok(
    hindiWarnings.some((warning) => warning.text.includes('किनारा')),
    'unsupported Devanagari KOT text keeps an explicit warning',
  );
  assert.equal(escPosToText(hindiBytes).includes('किनारा'), false);

  const teluguOrder = { ...order, items: [{ ...order.items[0], product_name: 'బిర్యానీ' }] };
  const teluguWarnings: any[] = [];
  const teluguBytes = formatKOT(
    teluguOrder,
    teluguOrder.items,
    'Kitchen',
    42,
    false,
    'full',
    'te-IN',
    { timeZone: 'UTC' },
    teluguWarnings,
    false,
    'te',
    generic.capabilities,
  );
  assert.equal(isThermalTextRepresentable('బిర్యానీ', generic.capabilities), false);
  assert.ok(
    teluguWarnings.some((warning) => warning.text.includes('బిర్యానీ')),
    'unsupported Telugu KOT text keeps an explicit warning',
  );
  assert.equal(escPosToText(teluguBytes).includes('బిర్యానీ'), false);

  const epson = resolvePrinterProfile({ profile_id: 'epson-tm-series' });
  const xprinter = resolvePrinterProfile({ profile_id: 'xprinter-xp-v320m-v330m' });
  assert.equal(epson.capabilities.representability.scripts.includes('latin'), true);
  assert.equal(xprinter.capabilities.representability.scripts.includes('latin'), true);
  assert.equal(isThermalTextRepresentable('Burrito de Camarón 1 $550', epson.capabilities), true);
  assert.equal(selectThermalCodePage('Burrito de Camarón', epson.capabilities), 'cp437');
  const epsonCamaronWarnings: any[] = [];
  const epsonCamaronBytes = buildEscPos(
    ['{INIT}', 'Burrito de Camarón 1 $550'],
    false,
    { capabilities: epson.capabilities, financialLineRanges: [{ lineIndex: 1, lineCount: 1 }] },
    epsonCamaronWarnings,
  );
  assert.deepEqual(epsonCamaronWarnings, []);
  assert.ok(epsonCamaronBytes.length > 0);
  assert.equal(escPosToText(epsonCamaronBytes).includes('Burrito de Camarón'), true);

  assert.equal(normalizeThermalText('Küche', epson.capabilities), 'Küche');
  assert.equal(normalizeThermalText('Straße', epson.capabilities), 'Straße');
  assert.equal(selectThermalCodePage('Küche', epson.capabilities), 'cp437');
  assert.equal(selectThermalCodePage('Straße', epson.capabilities), 'cp437');
  const epsonKuecheBytes = buildEscPos(['{INIT}', 'Küche Straße'], false, {
    capabilities: epson.capabilities,
  });
  assert.equal(escPosToText(epsonKuecheBytes).includes('Küche Straße'), true);

  assert.equal(selectThermalCodePage('Cafe', latinCodePageCapabilities), 'cp437');
  assert.equal(selectThermalCodePage('√2', latinCodePageCapabilities), 'cp437');
  assert.equal(selectThermalCodePage('π', latinCodePageCapabilities), 'cp437');
  assert.equal(selectThermalCodePage('€', latinCodePageCapabilities), 'cp858');
  assert.equal(isThermalTextRepresentable('€', latinCodePageCapabilities), true);
  assert.equal(isThermalTextRepresentable('π', latinCodePageCapabilities), false);
  assert.equal(isThermalTextRepresentable('עברית', latinCodePageCapabilities), false);
  const greekWarnings: any[] = [];
  const greekBytes = buildEscPos(
    ['π'],
    false,
    { capabilities: latinCodePageCapabilities },
    greekWarnings,
  );
  assert.equal(escPosToText(greekBytes).includes('π'), false);
  assert.equal(greekWarnings.length, 1);
  const codePageBytes = buildEscPos(['À'], false, { capabilities: latinCodePageCapabilities });
  assert.equal(codePageBytes.includes(Buffer.from([0x1b, 0x74, 2])), true);

  const latinOrder = {
    ...order,
    items: [{ ...order.items[0], product_name: 'Smørrebrød' }],
  };
  const latinBackendWarnings: any[] = [];
  const latinBackendBytes = formatKOT(
    latinOrder,
    latinOrder.items,
    'Kitchen',
    42,
    false,
    'full',
    'en-US',
    { timeZone: 'UTC' },
    latinBackendWarnings,
    false,
    'en',
    latinCodePageCapabilities,
  );
  const latinWebUsbWarnings: any[] = [];
  const latinWebUsbBytes = loadFrontendKotEncoder().buildKotBytes(
    latinOrder as any,
    {
      paperWidth: 58,
      language: 'en',
      stationName: 'Kitchen',
      locale: 'en-US',
      timezone: 'UTC',
      capabilities: latinCodePageCapabilities,
    },
    latinWebUsbWarnings,
  );
  const cp850Command = Buffer.from([0x1b, 0x74, escPosCodePageId('cp850')]);
  assert.equal(selectThermalCodePage('Smørrebrød', latinCodePageCapabilities), 'cp850');
  assert.equal(Buffer.from(latinBackendBytes).includes(cp850Command), true);
  assert.equal(Buffer.from(latinWebUsbBytes).includes(cp850Command), true);
  assert.deepEqual(latinBackendWarnings, []);
  assert.deepEqual(latinWebUsbWarnings, []);
  const latinPair = outputPair(latinCodePageCapabilities, true, latinOrder, true);
  assert.match(latinPair.backend, /Smørrebrød/);
  assert.match(latinPair.webusb, /Smørrebrød/);
  assert.deepEqual(latinPair.backendWarnings, []);
  assert.deepEqual(latinPair.webusbWarnings, []);

  const genericPair = outputPair(GENERIC_THERMAL_CAPABILITIES, false);
  assert.match(genericPair.backend, /Type: DINE IN|Type: Dine in/);
  assert.match(genericPair.webusb, /Type: Dine in/);
  assert.ok(genericPair.backendWarnings.some((warning) => warning.text.includes('چای')));
  assert.ok(genericPair.webusbWarnings.some((warning) => warning.text.includes('چای')));

  const shapedPair = outputPair(shapingCapabilities, true);
  assert.match(shapedPair.backend, /چای/);
  assert.match(shapedPair.webusb, /چای/);
  assert.equal(
    shapedPair.backendWarnings.some((warning) => warning.text.includes('چای')),
    false,
  );
  assert.equal(
    shapedPair.webusbWarnings.some((warning) => warning.text.includes('چای')),
    false,
  );

  const urduOrder = { ...order, items: [{ ...order.items[0], product_name: 'پنیر ٹکّا' }] };
  const urduGenericPair = outputPair(GENERIC_THERMAL_CAPABILITIES, false, urduOrder);
  assert.doesNotMatch(urduGenericPair.backend, /پنیر ٹکّا/);
  assert.doesNotMatch(urduGenericPair.webusb, /پنیر ٹکّا/);
  assert.ok(urduGenericPair.backendWarnings.some((warning) => warning.text.includes('پنیر ٹکّا')));
  assert.ok(urduGenericPair.webusbWarnings.some((warning) => warning.text.includes('پنیر ٹکّا')));
  const urduShapedPair = outputPair(shapingCapabilities, true, urduOrder);
  assert.match(urduShapedPair.backend, /پنیر ٹکّا/);
  assert.match(urduShapedPair.webusb, /پنیر ٹکّا/);
  assert.equal(
    urduShapedPair.backendWarnings.some((warning) => warning.text.includes('پنیر ٹکّا')),
    false,
  );
  assert.equal(
    urduShapedPair.webusbWarnings.some((warning) => warning.text.includes('پنیر ٹکّا')),
    false,
  );

  console.log('Thermal capability parity: backend and WebUSB fixtures passed.');
}

run();
