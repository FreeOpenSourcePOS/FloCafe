#!/usr/bin/env node
/*
 * Generates main/print/print-labels.generated.ts — a derived view (#440) of
 * the canonical locale messages (frontend/src/lib/i18n/messages/*.json) for
 * backend thermal printing.
 *
 * The Electron main process cannot import the frontend i18n loaders, and the
 * locale JSONs must remain the single translation source. This script
 * extracts:
 *
 *   - the `print.*` namespace added by issue #440, plus
 *   - a manifest of BORROWED existing keys from other namespaces that the
 *     audited receipt/KOT concepts already resolve through,
 *
 * for every committed language, into one typed TypeScript module. The module
 * is committed; ordinary builds consume it as-is and never regenerate tracked
 * sources. Regenerate explicitly after editing messages:
 *
 *   npm run generate:print-labels
 *
 * Drift validation (regenerate in memory, byte-compare against the committed
 * file) runs via `--check` and is wired into `npm run i18n:check` and the
 * `test:print-labels` suite.
 */

'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('node:vm');
const esbuild = require('esbuild');

const ROOT = path.join(__dirname, '..');
const MESSAGES_DIR = path.join(ROOT, 'frontend/src/lib/i18n/messages');
const LANGUAGE_REGISTRY_FILE = path.join(ROOT, 'frontend/src/lib/i18n/languages.ts');
const SHARED_CONCEPTS_FILE = path.join(ROOT, 'shared/print/concepts.ts');
const OUT_FILE = path.join(ROOT, 'main/print/print-labels.generated.ts');

/** Strip TypeScript syntax with esbuild and evaluate pure catalog constants in an isolated VM. */
function loadTsModuleExports(filePath) {
  const source = fs.readFileSync(filePath, 'utf8');
  const { code } = esbuild.transformSync(source, {
    loader: 'ts',
    format: 'cjs',
    target: 'es2022',
    sourcefile: filePath,
  });
  const mod = { exports: {} };
  vm.runInNewContext(
    code,
    {
      module: mod,
      exports: mod.exports,
      require: (specifier) => {
        throw new Error(`Unexpected runtime import '${specifier}' while reading ${filePath}`);
      },
    },
    { filename: filePath },
  );
  return mod.exports;
}

/** Derive print locales in canonical registry order; translations stay JSON-backed. */
function readCanonicalLanguages() {
  const { LANGUAGES: registry } = loadTsModuleExports(LANGUAGE_REGISTRY_FILE);
  if (!registry || typeof registry !== 'object' || Array.isArray(registry))
    throw new Error('Canonical LANGUAGES registry must be an object');
  const languages = Object.keys(registry);
  if (languages.length === 0) throw new Error('Canonical LANGUAGES registry is empty');
  return languages;
}

const LANGUAGES = readCanonicalLanguages();

/**
 * New `print.*` keys owned by issue #440, in contract order. Dotted leaf
 * paths under the `print.` prefix.
 */
const PRINT_NAMESPACE_KEYS = [
  'print.menu.title',
  'print.menu.totalItems',
  'print.tableQr.scanToOrder',
  'print.taxInvoiceTitle',
  'print.invoiceTitle',
  'print.invoiceNumber',
  'print.time',
  'print.customerShort',
  'print.numberShort',
  'print.customerDetails',
  'print.address',
  'print.call',
  'print.note',
  'print.phoneLong',
  'print.subtotalExclTax',
  'print.serviceChargeShort',
  'print.grandTotal',
  'print.thankYouShort',
  'print.thankYouVisitAgain',
  'print.pleaseComeAgain',
  'print.ratesInclusiveNote',
  'print.pointsEarned',
  'print.pointsBalance',
  'print.pointsRedeemed',
  'print.kot.title',
  'print.kot.banner',
  'print.kot.cancelled',
  'print.kot.cancelledBy',
  'print.servedBy',
  'print.kot.station',
  'print.kot.type',
  'print.kot.noPendingItems',
  'print.kot.end',
  'print.deliverySlip.title',
  'print.deliverySlip.banner',
  'print.deliverySlip.address',
  'print.deliverySlip.addressTruncated',
  'print.deliverySlip.paid',
  'print.deliverySlip.toCollect',
  'print.deliverySlip.refunded',
  'print.deliverySlip.partiallyRefunded',
  'print.deliverySlip.cashOnDelivery',
  'print.deliverySlip.amountDue',
  'print.deliverySlip.multiplePaymentMethods',
  'print.deliverySlip.expectedPayment',
  'print.deliverySlip.deliveryNote',
  'print.partner.pickupCode',
  'print.partner.byPartner',
  'print.partner.byUs',
  'print.partner.customerPickup',
  'print.hsn',
  'print.zReport.title',
  'print.zReport.businessDate',
  'print.zReport.periodStart',
  'print.zReport.periodEnd',
  'print.zReport.openingFloat',
  'print.zReport.cashMovements',
  'print.zReport.payIn',
  'print.zReport.payOut',
  'print.zReport.safeDrop',
  'print.zReport.payments',
  'print.zReport.refunds',
  'print.zReport.tax',
  'print.zReport.staff',
  'print.zReport.expectedCash',
  'print.zReport.countedCash',
  'print.zReport.variance',
  'print.zReport.closedBy',
  'print.zReport.operatorSignature',
  'print.zReport.footer',
  'print.zReport.none',
  'print.zReport.paymentCount',
  'print.zReport.count',
  'print.zReport.amount',
  'print.test.title',
  'print.test.networkUsb',
  'print.test.columns',
  'print.test.wrapHint',
  'print.test.price',
  'print.test.priceHint',
  'print.test.success',
];

/**
 * Existing keys outside `print.*` that the audit mapping table (#440)
 * reuses verbatim — listed here instead of being duplicated into the
 * messages. Concept IDs keep their full dotted key so call sites stay
 * unambiguous about where a label resolves.
 */
const BORROWED_KEYS = [
  'receipt.billNumber',
  'receipt.date',
  'pos.tableLabel',
  'pos.customer',
  'pos.orderLabel',
  'receipt.customerNo',
  'receipt.phone',
  'receipt.item',
  'receipt.qty',
  'receipt.rate',
  'receipt.amount',
  'printTest.amt',
  'pos.subtotal',
  'pos.discount',
  'pos.tax',
  'pos.total',
  'pos.delivery',
  'pos.packaging',
  'receipt.totalTax',
  'receipt.serviceCharge',
  'receipt.taxDetails',
  'receipt.payments',
  'receipt.cashReceived',
  'receipt.thankYou',
  'receipt.taxIncluded',
  'receipt.reprint',
  'receipt.onlineOrder',
  'pos.orderNumber',
  'pos.orderTypeDineIn',
  'pos.orderTypeDriveThrough',
  'pos.dtLane',
  'pos.dtPlate',
  'pos.orderTypeDelivery',
  'pos.orderTypeOnline',
  'pos.orderTypeTakeaway',
  // Payment-method names, ported from web-print.ts's method mapping (#440).
  'pos.methodCash',
  'pos.methodCard',
  'pos.methodWallet',
  'pos.changeReturned',
  'dashboard.zReport',
  'dashboard.xReport',
  'dashboard.reportInterimNote',
  'dashboard.reportDayClosedNote',
  'dashboard.reportOpenOrders',
  'dashboard.reportDiscounts',
  'dashboard.reportVoids',
  'dashboard.reportCancellations',
  'dashboard.reportSalesByOrderType',
  'dashboard.reportPartnerSales',
  'dashboard.partnerCommission',
  'dashboard.partnerDeliveryCost',
  'dashboard.partnerRiderCash',
  'dashboard.partnerNet',
  'dashboard.partnerPayout',
  'dashboard.businessDateLabel',
  'dashboard.periodStart',
  'dashboard.periodEnd',
  'dashboard.ticketCount',
  'dashboard.ticketOperatorSignature',
  'dashboard.openingFloat',
  'dashboard.ticketSectionPayments',
  'dashboard.ticketSectionRefunds',
  'dashboard.ticketSectionTax',
  'dashboard.ticketSectionStaff',
  'dashboard.ticketSectionOperator',
  'dashboard.ticketNoPayments',
  'dashboard.ticketNoRefunds',
  'dashboard.ticketNoTax',
  'dashboard.ticketNoStaff',
  'dashboard.ticketMethodCount',
  'dashboard.expectedCash',
  'dashboard.countedCash',
  'dashboard.variance',
  'dashboard.ticketFooter',
  'dashboard.dailySalesWhatsAppTitle',
  'dashboard.salesSummary',
  'dashboard.grossCollections',
  'dashboard.refunds',
  'dashboard.netCollections',
  'dashboard.paymentMethods',
  'dashboard.paymentBreakdown',
  'dashboard.topProducts',
  'dashboard.billsCount',
  'dashboard.ordersCount',
  'dashboard.periodWindow',
  'dashboard.drawerReconciliation',
  'dashboard.varianceExact',
  'dashboard.varianceShort',
  'dashboard.varianceOver',
  'dashboard.closureNotes',
  // Delivery-slip expected-payment states.
  'common.unknown',
  'orders.pending',
];

function readSharedConcepts() {
  const { PRINT_CONCEPT_IDS: concepts } = loadTsModuleExports(SHARED_CONCEPTS_FILE);
  if (!Array.isArray(concepts) || !concepts.every((element) => typeof element === 'string'))
    throw new Error('Shared print-concept catalog must be an array');
  if (concepts.length === 0) throw new Error('Shared print-concept catalog is empty');
  return [...concepts];
}

const ALL_CONCEPTS = [...PRINT_NAMESPACE_KEYS, ...BORROWED_KEYS];
const SHARED_CONCEPTS = readSharedConcepts();
if (JSON.stringify(ALL_CONCEPTS) !== JSON.stringify(SHARED_CONCEPTS)) {
  throw new Error('Shared print-concept catalog drifted from generator concept order');
}

function getLeaf(messages, dottedKey) {
  let node = messages;
  for (const part of dottedKey.split('.')) {
    if (node === null || typeof node !== 'object' || !(part in node)) return undefined;
    node = node[part];
  }
  if (typeof node !== 'string') return undefined;
  return node;
}

function buildTable() {
  const tables = {};
  for (const lang of LANGUAGES) {
    const file = path.join(MESSAGES_DIR, `${lang}.json`);
    const messages = JSON.parse(fs.readFileSync(file, 'utf8'));
    const table = {};
    for (const key of ALL_CONCEPTS) {
      const value = getLeaf(messages, key);
      if (typeof value !== 'string' || value.length === 0) {
        throw new Error(`${lang}.json: missing or empty message '${key}'`);
      }
      table[key] = value;
    }
    tables[lang] = table;
  }
  return tables;
}

function generateTypeScript(tables) {
  const lines = [];
  lines.push('/* GENERATED FILE — edit messages, then run `npm run generate:print-labels`. */');
  lines.push('// Derived view of frontend/src/lib/i18n/messages/*.json for backend thermal');
  lines.push('// printing (#440). Do not edit by hand: regeneration must be byte-identical.');
  lines.push('');
  lines.push("import type { PrintConceptId } from '../../shared/print/concepts';");
  lines.push("export type { PrintConceptId } from '../../shared/print/concepts';");
  lines.push('');
  lines.push('export const PRINT_LABEL_LANGUAGES = [');
  for (const lang of LANGUAGES) {
    lines.push(`  '${lang}',`);
  }
  lines.push('] as const;');
  lines.push('');
  lines.push('export type PrintLabelLanguage = (typeof PRINT_LABEL_LANGUAGES)[number];');
  lines.push('');
  lines.push('type PrintLabelTable = Record<PrintConceptId, string>;');
  lines.push('');
  lines.push('const PRINT_LABELS: Record<PrintLabelLanguage, PrintLabelTable> = {');
  for (const lang of LANGUAGES) {
    lines.push(`  ${JSON.stringify(lang)}: {`);
    for (const key of ALL_CONCEPTS) {
      lines.push(`    '${key}': ${JSON.stringify(tables[lang][key])},`);
    }
    lines.push('  },');
  }
  lines.push('};');
  lines.push('');
  lines.push('/**');
  lines.push(' * Resolve a receipt/KOT label concept in the requested language.');
  lines.push(' * Unknown languages and unknown languages missing individual entries fall');
  lines.push(' * back to English so a receipt always renders real labels, never raw keys.');
  lines.push(' */');
  lines.push('export function printLabel(lang: string, conceptId: PrintConceptId): string {');
  lines.push(
    '  const table = (PRINT_LABELS as Record<string, PrintLabelTable | undefined>)[lang];',
  );
  lines.push('  return table?.[conceptId] ?? PRINT_LABELS.en[conceptId];');
  lines.push('}');
  lines.push('');
  lines.push('/** True when the generated view carries a dedicated table for `lang`. */');
  lines.push(
    'export function isGeneratedPrintLanguage(lang: string): lang is PrintLabelLanguage {',
  );
  lines.push('  return (PRINT_LABELS as Record<string, unknown>).hasOwnProperty(lang);');
  lines.push('}');
  lines.push('');
  return lines.join('\n');
}

function regenerate() {
  return generateTypeScript(buildTable());
}

/**
 * Normalize CRLF/CR to LF before byte-comparing. Windows checkouts with
 * git's default core.autocrlf rewrite the committed LF file to CRLF on
 * disk, which must not read as generator drift.
 */
function normalizeEol(text) {
  return text.replace(/\r\n?/g, '\n');
}

function main() {
  const checkOnly = process.argv.includes('--check');
  const content = regenerate();

  if (!checkOnly) {
    fs.mkdirSync(path.dirname(OUT_FILE), { recursive: true });
    fs.writeFileSync(OUT_FILE, content, 'utf8');
    console.log(`[generate-print-labels] wrote ${path.relative(ROOT, OUT_FILE)}`);
    return;
  }

  const committed = fs.existsSync(OUT_FILE) ? normalizeEol(fs.readFileSync(OUT_FILE, 'utf8')) : '';
  if (committed !== normalizeEol(content)) {
    console.error(
      '[generate-print-labels] DRIFT DETECTED: main/print/print-labels.generated.ts is stale.',
    );
    console.error(
      'Run `npm run generate:print-labels` after editing messages and commit the result.',
    );
    process.exit(1);
  }
  console.log(
    '[generate-print-labels] drift check passed: generated view matches canonical messages.',
  );
}

if (require.main === module) {
  try {
    main();
  } catch (err) {
    console.error('[generate-print-labels] failed:', err.message);
    process.exit(1);
  }
}

module.exports = {
  LANGUAGES,
  PRINT_NAMESPACE_KEYS,
  BORROWED_KEYS,
  ALL_CONCEPTS,
  OUT_FILE,
  normalizeEol,
  regenerate,
  readCanonicalLanguages,
  readSharedConcepts,
};
