/**
 * PrintDocument v1 unit tests (#442, epic #438).
 *
 * Covers:
 *   1. Block construction from a fixture bill (kernel-level, stub resolver).
 *   2. Bilingual label resolution into TotalsBlock (semantic pairs, never
 *      pre-concatenated "A / B" strings).
 *   3. Direction annotations: RTL base for fa primary, LTR islands for
 *      invoice numbers / phones, RTL for Persian item names.
 *   4. Builder purity: printed truth passes through untouched (no
 *      financial recomputation) and no IO imports in the kernel modules.
 *
 * Run: npx ts-node --transpile-only -P tests/tsconfig.json tests/print-document.test.ts
 */

import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';

import {
  buildBillDocument,
  bilingualLabel,
  directionalText,
  getBlock,
  optionalPaymentAmount,
  paymentDisplayRows,
  projectCashTender,
  type PrintContext,
  type PrintData,
} from '../shared/print';
import {
  buildBillPrintContext,
  buildBillPrintData,
  detectPrintLanguageDirection,
  renderBillDocumentToClassicLines,
} from '../main/printers/document-classic';
import { renderBillDocumentToCompactLines } from '../main/printers/document-compact';
import { receiptDocumentLines } from '../main/printers/thermal';
import { GENERIC_THERMAL_CAPABILITIES } from '../shared/print/thermal-capabilities';
import { buildParityFixtures } from './print-parity.test';
import { dotsForPaperWidth } from '../main/printers/profiles';
import { paintRasterRequest } from '../shared/print/raster-canvas';

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const PERSIAN_ITEM = 'چای زعفرانی مخصوص';

function stubResolver(conceptId: string, language: string): string {
  return `${conceptId}[${language}]`;
}

function makeContext(overrides: Partial<PrintContext> = {}): PrintContext {
  return {
    columns: 42,
    languages: ['en'],
    baseDirection: 'ltr',
    locale: 'en-IN',
    currency: 'INR',
    currencySymbol: '₹',
    trimDecimals: false,
    resolveLabel: stubResolver,
    ...overrides,
  };
}

function makePrintData(
  overrides: {
    bill?: Partial<PrintData['bill']>;
    business?: Partial<PrintData['business']>;
    isReprint?: boolean;
  } = {},
): PrintData {
  const { order, bill, business } = buildParityFixtures();
  const base = buildBillPrintData(order, bill, business, overrides.isReprint ?? false);
  return {
    ...base,
    bill: { ...base.bill, ...overrides.bill },
    business: { ...base.business, ...overrides.business },
  };
}

function blockOf(
  document: ReturnType<typeof buildBillDocument>,
  kind: Parameters<typeof getBlock>[1],
) {
  const block = getBlock(document, kind);
  assert(block, `document carries a ${kind} block`);
  return block;
}

let passed = 0;
function ok(message: string): void {
  passed++;
  console.log(`  ✓ ${message}`);
}

// ---------------------------------------------------------------------------
// 1. Block construction from the fixture bill
// ---------------------------------------------------------------------------

console.log('\n▶ Block construction (fixture bill)');
{
  const document = buildBillDocument(makePrintData(), makeContext());

  assert.equal(document.version, 1, 'document version is 1');
  assert.deepEqual(
    document.blocks.map((block) => block.kind),
    [
      'business-header',
      'customer',
      'document-meta',
      'item-table',
      'totals',
      'tax-breakdown',
      'payments',
      'message',
    ],
    'canonical block order',
  );
  ok('canonical ordered blocks');

  const header = blockOf(document, 'business-header');
  assert.equal(header.name?.text, 'Flo Parity Cafe');
  assert.equal(header.address?.text, '12 Marina Boulevard');
  assert.equal(header.taxId?.value.text, 'GSTIN123456');
  assert.equal(header.taxId?.label.primary, 'GSTIN', 'tax id label comes from the country profile');
  ok('business header block carries identity + tax id');

  const meta = blockOf(document, 'document-meta');
  assert.equal(meta.invoiceNumber.text, 'INV-PARITY-001');
  assert.equal(meta.invoiceNumberLabel.conceptId, 'print.invoiceNumber');
  assert.equal(meta.timestamp.text, '2026-08-21 18:42:00');
  assert.equal(meta.table?.name.text, '4');
  assert.equal(meta.table?.label.conceptId, 'pos.tableLabel');
  assert.equal(
    meta.title.conceptId,
    'print.invoiceTitle',
    'zero-tax bill resolves the plain invoice title',
  );
  ok('document meta block carries invoice identity');

  const taxed = buildBillDocument(makePrintData({ bill: { taxAmount: 90 } }), makeContext());
  assert.equal(
    blockOf(taxed, 'document-meta').title.conceptId,
    'print.taxInvoiceTitle',
    'tax-applicable bill resolves the tax invoice title',
  );

  const items = blockOf(document, 'item-table');
  assert.equal(items.rows.length, 3);
  assert.equal(items.rows[0].name.text, 'Espresso Doppio');
  assert.equal(items.rows[0].quantity, 2);
  assert.equal(items.rows[0].amount, 500);
  assert.deepEqual(
    items.rows[0].addons.map((addon) => addon.name.text),
    ['Oat milk'],
  );
  assert.equal(items.rows[0].specialInstructions?.text, 'Less sugar');
  assert.equal(items.rows[1].name.text, PERSIAN_ITEM);
  assert.equal(items.rows[2].addons[0].price, 0, 'unpriced addon keeps price 0');
  assert.equal(items.header.item.conceptId, 'receipt.item');
  ok('item table block carries rows, addons, and special instructions');

  const totals = blockOf(document, 'totals');
  assert.equal(totals.subtotal.amount, 1220);
  assert.equal(totals.discount?.amount, 120);
  assert.equal(
    totals.serviceCharge,
    null,
    'backend fixture does not invent a service-charge bill field',
  );
  assert.equal(totals.deliveryCharge?.amount, 8);
  assert.equal(totals.packagingCharge?.amount, 9);
  assert.equal(totals.grandTotal.amount, 1117);
  assert.equal(totals.tax, null, 'no flat tax line when tax amount is zero');
  assert.equal(
    blockOf(document, 'tax-breakdown').lines.length,
    0,
    'no breakdown lines when merchant hides them',
  );
  const payments = blockOf(document, 'payments');
  assert.deepEqual(
    payments.lines.map((line) => line.method),
    ['cash', 'card'],
  );
  assert.equal(payments.lines[0].label.conceptId, 'pos.methodCash');
  ok('totals/payments blocks copy printed truth verbatim');

  const serviceDocument = buildBillDocument(
    makePrintData({ bill: { serviceCharge: 12, total: 1129 } }),
    makeContext(),
  );
  const serviceTotals = blockOf(serviceDocument, 'totals');
  assert.equal(
    serviceTotals.serviceCharge?.amount,
    12,
    'server-persisted service charge is rendered once',
  );
  assert.equal(
    serviceTotals.grandTotal.amount,
    1129,
    'receipt uses the authoritative total alongside service charge',
  );
  ok('service charge is present on the shared receipt surface when persisted');

  const { order, bill, business } = buildParityFixtures();
  const serviceData = buildBillPrintData(
    order,
    { ...bill, service_charge: 12, total: 1129 },
    business,
    false,
  );
  assert.equal(
    serviceData.bill.serviceCharge,
    12,
    'persisted service charge crosses the backend normalization boundary',
  );
  const serviceContext = buildBillPrintContext({ columns: 42, language: 'en', business });
  const persistedServiceDocument = buildBillDocument(serviceData, serviceContext);
  const serviceOptions = {
    columns: 42,
    language: 'en',
    locale: serviceContext.locale,
    currencySymbol: '₹',
    trimDecimals: false,
    useUnicode: true,
    arabicShaping: false,
    cutMode: 'full' as const,
  };
  for (const [renderer, lines] of [
    ['classic', renderBillDocumentToClassicLines(persistedServiceDocument, serviceOptions)],
    ['compact', renderBillDocumentToCompactLines(persistedServiceDocument, serviceOptions)],
  ] as const) {
    assert(
      lines.some((line) => line.includes('Service Charge') && line.includes('₹12.00')),
      `${renderer} renders the persisted service charge`,
    );
  }

  assert.equal(
    blockOf(document, 'message').reprintBanner,
    null,
    'no reprint banner on first print',
  );
}

console.log('\n▶ Show-flag and tax-presence decisions');
{
  const hidden = buildBillDocument(
    makePrintData({ business: { showName: false, showAddress: false, showTaxId: 'never' } }),
    makeContext(),
  );
  const hiddenHeader = blockOf(hidden, 'business-header');
  assert.equal(hiddenHeader.name, null);
  assert.equal(hiddenHeader.address, null);
  assert.equal(hiddenHeader.taxId, null, 'showTaxId never suppresses the tax id line');
  ok('merchant show-flags applied by the builder');

  const forced = buildBillDocument(
    makePrintData({ bill: { taxAmount: 0, taxComponents: [] }, business: { showTaxId: 'force' } }),
    makeContext(),
  );
  assert(
    blockOf(forced, 'business-header').taxId,
    'showTaxId force keeps the line even without tax',
  );

  const breakdown = buildBillDocument(
    makePrintData({
      bill: {
        taxAmount: 90,
        taxComponents: [
          { title: 'GST', rate: 5, amount: 61 },
          { title: 'VAT', rate: 2.5, amount: 29 },
          { title: 'Zero', rate: 0, amount: 0 },
        ],
      },
      business: { showTaxBreakdown: true },
    }),
    makeContext(),
  );
  const breakdownBlock = blockOf(breakdown, 'tax-breakdown');
  assert.deepEqual(
    breakdownBlock.lines.map((line) => line.label.primary),
    ['GST', 'VAT'],
    'zero-amount components filtered',
  );
  assert.equal(
    blockOf(breakdown, 'totals').tax,
    null,
    'flat tax line suppressed when breakdown shown',
  );

  const chargedBreakdown = buildBillDocument(
    makePrintData({
      bill: {
        taxAmount: 90,
        taxComponents: [{ title: 'GST', rate: 5, amount: 90 }],
        deliveryCharge: 8,
        packagingCharge: 9,
      },
      business: { showTaxBreakdown: true },
    }),
    makeContext(),
  );
  const chargedOptions = {
    columns: 48,
    language: 'en',
    locale: 'en-IN',
    currencySymbol: '₹',
    trimDecimals: false,
    useUnicode: true,
    arabicShaping: false,
    cutMode: 'full' as const,
  };
  for (const [renderer, lines] of [
    ['classic', renderBillDocumentToClassicLines(chargedBreakdown, chargedOptions)],
    ['compact', renderBillDocumentToCompactLines(chargedBreakdown, chargedOptions)],
  ] as const) {
    const taxIndex = lines.findIndex((line) => line.includes('GST'));
    const deliveryIndex = lines.findIndex((line) => line.includes('pos.delivery[en]'));
    const packagingIndex = lines.findIndex((line) => line.includes('pos.packaging[en]'));
    const totalIndex = lines.findIndex((line) => line.includes('print.grandTotal[en]'));
    assert(
      taxIndex >= 0 &&
        taxIndex < deliveryIndex &&
        deliveryIndex < packagingIndex &&
        packagingIndex < totalIndex,
      `${renderer} places tax breakdown before charges and grand total`,
    );
  }
  ok('tax breakdown vs flat tax line decision');

  const noBreakdown = buildBillDocument(
    makePrintData({
      bill: { taxAmount: 90, taxComponents: [{ title: 'GST', rate: 5, amount: 90 }] },
      business: { showTaxBreakdown: false },
    }),
    makeContext(),
  );
  assert.equal(
    blockOf(noBreakdown, 'totals').tax?.amount,
    90,
    'flat tax line present when breakdown hidden',
  );
}

console.log('\n▶ Printed truth is never recomputed');
{
  const odd = buildBillDocument(
    makePrintData({ bill: { subtotal: 1220.456, total: 999999.99 } }),
    makeContext(),
  );
  const totals = blockOf(odd, 'totals');
  assert.equal(totals.subtotal.amount, 1220.456);
  assert.equal(totals.grandTotal.amount, 999999.99);
  assert.equal(blockOf(odd, 'payments').lines[1].amount, 517);
  ok('amounts pass through verbatim');
}

// ---------------------------------------------------------------------------
// 2. Bilingual labels (semantic pairs, never concatenated)
// ---------------------------------------------------------------------------

console.log('\n▶ Bilingual label resolution into TotalsBlock');
{
  const document = buildBillDocument(
    makePrintData(),
    makeContext({
      languages: ['en', 'fa'],
    }),
  );
  const totals = blockOf(document, 'totals');
  assert.equal(totals.subtotal.label.primary, 'pos.subtotal[en]');
  assert.equal(totals.subtotal.label.secondary, 'pos.subtotal[fa]');
  assert.equal(totals.grandTotal.label.primary, 'print.grandTotal[en]');
  assert.equal(totals.grandTotal.label.secondary, 'print.grandTotal[fa]');
  ok('totals labels carry concept + primary + secondary variants');

  const renderedLabels: Array<{ primary: string; secondary?: string }> = [];
  const totalsRecord: Record<string, unknown> = totals;
  for (const value of Object.values(totalsRecord)) {
    if (value && typeof value === 'object' && 'label' in value) {
      renderedLabels.push((value as { label: { primary: string; secondary?: string } }).label);
    }
    if (Array.isArray(value)) {
      for (const entry of value) {
        if (entry && typeof entry === 'object' && 'label' in entry) {
          renderedLabels.push((entry as { label: { primary: string; secondary?: string } }).label);
        }
      }
    }
  }
  assert(renderedLabels.length >= 2, 'collected totals labels');
  for (const label of renderedLabels) {
    assert(!label.primary.includes(' / '), 'no pre-concatenated "A / B" strings in primary');
  }
  ok('no pre-concatenated bilingual strings anywhere in totals');

  const single = buildBillDocument(makePrintData(), makeContext({ languages: ['en'] }));
  const singleTotals = blockOf(single, 'totals');
  assert.equal(
    singleTotals.subtotal.label.secondary,
    undefined,
    'single-language documents carry no secondary',
  );
  ok('secondary absent for single-language documents');

  const explicit = bilingualLabel({ primary: 'Total', secondary: 'مجموع' }, 'print.grandTotal');
  assert.deepEqual(
    { primary: explicit.primary, secondary: explicit.secondary, conceptId: explicit.conceptId },
    { primary: 'Total', secondary: 'مجموع', conceptId: 'print.grandTotal' },
  );
  ok('explicit BilingualLabel pairs are carried semantically');
}

// ---------------------------------------------------------------------------
// 3. Direction annotations
// ---------------------------------------------------------------------------

console.log('\n▶ Direction annotations (fa primary → RTL base, LTR islands)');
{
  const document = buildBillDocument(
    makePrintData({ business: { customerName: 'Asha Kumar', customerPhone: '+91 98765 43210' } }),
    makeContext({
      languages: ['fa'],
      baseDirection: 'rtl',
    }),
  );

  assert.equal(document.direction.base, 'rtl');
  assert.equal(document.direction.document, 'rtl');
  for (const block of document.blocks) {
    assert.equal(
      (block as { direction: string }).direction,
      'rtl',
      `${block.kind} carries rtl direction`,
    );
  }
  ok('every block carries the rtl base direction');

  const meta = blockOf(document, 'document-meta');
  assert.equal(meta.invoiceNumber.direction, 'ltr', 'invoice number is an LTR island');
  assert.equal(meta.timestamp.direction, 'ltr', 'stored timestamp is an LTR island');
  const customer = blockOf(document, 'customer');
  assert.equal(customer.phone?.direction, 'ltr', 'customer phone is an LTR island');
  ok('LTR islands annotated for invoice number, timestamp, phone');

  const items = blockOf(document, 'item-table');
  assert.equal(items.rows[1].name.direction, 'rtl', 'Persian item name follows base direction');
  assert.equal(
    items.rows[0].name.direction,
    'rtl',
    'digitless latin item name follows base direction',
  );
  ok('item names annotated per direction kernel');

  const ltrDoc = buildBillDocument(
    makePrintData(),
    makeContext({ languages: ['en'], baseDirection: 'ltr' }),
  );
  assert.equal(blockOf(ltrDoc, 'document-meta').invoiceNumber.direction, 'ltr');
  ok('ltr base keeps values ltr');

  assert.deepEqual(directionalText('ORD-2026-001', 'rtl'), {
    text: 'ORD-2026-001',
    direction: 'ltr',
  });
  ok('directionalText helper annotates islands');
}

// ---------------------------------------------------------------------------
// 4. Backend normalization & direction facts
// ---------------------------------------------------------------------------

console.log('\n▶ Backend PrintData normalization (main layer)');
{
  const { order, bill, business } = buildParityFixtures();
  const rawBill = { ...bill, payment_details: JSON.stringify(bill.payment_details) };
  const printData = buildBillPrintData(order, rawBill, business, false);
  assert.deepEqual(printData.bill.payments, [
    { method: 'cash', amount: 600 },
    { method: 'card', amount: 517 },
  ]);
  assert.equal(printData.bill.pointsEarned, 0);
  assert.equal(printData.business.showTaxId, 'force', 'fixture show_tax_id true maps to force');
  const unsetFlags = buildBillPrintData(
    order,
    rawBill,
    { ...business, show_tax_id: undefined },
    false,
  );
  assert.equal(unsetFlags.business.showTaxId, 'auto', 'unset show_tax_id maps to auto');
  ok('payment_details JSON string parsed; flags mapped');

  assert.equal(detectPrintLanguageDirection('en'), 'ltr');
  assert.equal(detectPrintLanguageDirection('fa'), 'rtl', 'fa labels carry RTL script');
  assert.equal(
    detectPrintLanguageDirection('unknown-lang'),
    'ltr',
    'unregistered languages default ltr',
  );
  ok('registry-derived language directions');

  const context = buildBillPrintContext({ columns: 48, language: 'en', business });
  assert.equal(context.columns, 48);
  assert.deepEqual(context.languages, ['en']);
  assert.equal(context.locale, 'en-IN');
  assert.equal(context.currency, 'INR');
  assert.equal(context.currencySymbol, '₹');
  assert.equal(context.trimDecimals, false);
  assert.equal(context.baseDirection, 'ltr');
  ok('print context derived from business snapshot');
}

// ---------------------------------------------------------------------------
// 4a. Delivery customer-details block
// ---------------------------------------------------------------------------

console.log('\n▶ Delivery customer details (address present / absent)');
{
  const DELIVERY_ADDRESS = 'Flat 4B, 123A-Anecacuilco 04330, Colonia Naucalpan';

  const withAddress = (deliveryAddress: string) => {
    const { order, bill, business } = buildParityFixtures();
    const deliveryOrder = { ...order, type: 'delivery', delivery_address: deliveryAddress };
    const printData = buildBillPrintData(
      deliveryOrder,
      { ...bill, order: deliveryOrder },
      {
        ...business,
        customer_name: 'Asha Kumar',
        customer_phone: '+91 98765 43210',
      },
      false,
    );
    return buildBillDocument(printData, makeContext());
  };

  // Present: the order's own address, under a heading that names the block as
  // the customer's, so it cannot read as a second business address.
  const delivery = blockOf(withAddress(DELIVERY_ADDRESS), 'customer');
  assert.equal(
    delivery.address?.text,
    DELIVERY_ADDRESS,
    'the block carries the order delivery address',
  );
  assert.equal(delivery.heading?.conceptId, 'print.customerDetails', 'a delivery block is headed');
  assert.equal(
    delivery.addressLabel.conceptId,
    'print.deliverySlip.address',
    'the address line is labelled',
  );
  assert.equal(delivery.name?.text, 'Asha Kumar', 'the name stays in the same block');
  assert.equal(
    delivery.phone?.text,
    '+91 98765 43210',
    'the customer number stays in the same block',
  );
  ok('delivery order: address, heading and labels all land in one customer block');

  // Absent: nothing about the delivery section changes the existing output.
  const inStore = blockOf(withAddress(''), 'customer');
  assert.equal(inStore.address, null, 'no address without a delivery address');
  assert.equal(inStore.heading, null, 'no heading without a delivery address');
  ok('no delivery address: no address and no heading');

  // A whitespace-only address is no address.
  assert.equal(
    blockOf(withAddress('   '), 'customer').address,
    null,
    'a blank address is not an address',
  );
  ok('blank delivery address is treated as absent');

  // Rendered lines: the heading precedes the address, on both backend layouts.
  const deliveryLines = renderBillDocumentToClassicLines(withAddress(DELIVERY_ADDRESS), {
    columns: 42,
    language: 'en',
    locale: 'en-IN',
    currency: 'INR',
    currencySymbol: '₹',
    trimDecimals: false,
    useUnicode: false,
    arabicShaping: false,
    cutMode: 'full',
  });
  const headingAt = deliveryLines.findIndex((line) => line.includes('print.customerDetails[en]'));
  const addressAt = deliveryLines.findIndex((line) =>
    line.includes('print.deliverySlip.address[en]'),
  );
  assert.ok(headingAt > 0, 'the classic layout renders the heading');
  assert.ok(addressAt > headingAt, 'the heading comes before the address it labels');
  ok('classic layout: heading, then the labelled address');

  const compactLines = renderBillDocumentToCompactLines(withAddress(DELIVERY_ADDRESS), {
    columns: 42,
    language: 'en',
    locale: 'en-IN',
    currency: 'INR',
    currencySymbol: '₹',
    trimDecimals: false,
    useUnicode: false,
    arabicShaping: false,
    cutMode: 'full',
  });
  assert.ok(
    compactLines.findIndex((line) => line.includes('print.customerDetails[en]')) > 0,
    'the compact layout renders the heading',
  );
  assert.ok(
    compactLines.some((line) => line.includes('print.deliverySlip.address[en]')),
    'the compact layout renders the address',
  );
  ok('compact layout: heading and address');
}

// ---------------------------------------------------------------------------
// 4b. Cash tendered & change projection (#770)
// ---------------------------------------------------------------------------

console.log('\n▶ Cash tendered and change projection');
{
  const { order, bill, business } = buildParityFixtures();
  const rawBill = {
    ...bill,
    payment_details: JSON.stringify([
      {
        method: 'cash',
        amount: 150,
        requested_amount: 200,
        tendered_amount: 200,
        change_amount: 50,
      },
      { method: 'card', amount: 467, requested_amount: 467 },
      { method: 'cash', amount: 10, tendered_amount: 'not-a-number' },
    ]),
  };
  const printData = buildBillPrintData(order, rawBill, business, false);
  assert.deepEqual(printData.bill.payments, [
    { method: 'cash', amount: 150, tendered: 200, change: 50 },
    { method: 'card', amount: 467 },
    { method: 'cash', amount: 10 },
  ]);
  ok('backend normalizer preserves tendered/change and drops malformed optional amounts');

  const context = buildBillPrintContext({ columns: 42, language: 'en', business });
  const overpaidDocument = buildBillDocument(printData, context);
  const payments = blockOf(overpaidDocument, 'payments');
  assert.equal(
    payments.lines[0].amount,
    150,
    'applied amount stays the authoritative payment amount',
  );
  assert.equal(payments.lines[0].tendered?.amount, 200);
  assert.equal(payments.lines[0].tendered?.label.conceptId, 'receipt.cashReceived');
  assert.equal(payments.lines[0].change?.amount, 50);
  assert.equal(payments.lines[0].change?.label.conceptId, 'pos.changeReturned');
  assert.equal(payments.lines[1].tendered, undefined, 'non-cash line exposes no tendered value');
  assert.equal(payments.lines[1].change, undefined, 'non-cash line exposes no change value');
  assert.equal(payments.lines[2].tendered, undefined, 'malformed tendered value exposes no row');
  ok('overpaid cash line projects cash-received and change rows');

  const nonCash = buildBillDocument(
    makePrintData({
      bill: { payments: [{ method: 'card', amount: 150, tendered: 200, change: 50 }] },
    }),
    makeContext(),
  );
  assert.deepEqual(
    paymentDisplayRows(blockOf(nonCash, 'payments').lines[0]).map((row) => row.amount),
    [150],
    'non-cash payments never expose tender or change rows',
  );
  ok('non-cash payments do not project tender or change rows');

  assert.deepEqual(
    paymentDisplayRows(payments.lines[0]).map((row) => [row.label.primary, row.amount]),
    [
      ['Cash', 150],
      ['Cash Received', 200],
      ['Change Returned', 50],
    ],
  );
  ok('payment rows print applied amount first, then cash received, then change');

  const bilingualPayments = blockOf(
    buildBillDocument(printData, makeContext({ languages: ['fa', 'en'], baseDirection: 'rtl' })),
    'payments',
  );
  assert.deepEqual(
    {
      tendered: bilingualPayments.lines[0].tendered?.label,
      change: bilingualPayments.lines[0].change?.label,
    },
    {
      tendered: {
        conceptId: 'receipt.cashReceived',
        primary: 'receipt.cashReceived[fa]',
        secondary: 'receipt.cashReceived[en]',
      },
      change: {
        conceptId: 'pos.changeReturned',
        primary: 'pos.changeReturned[fa]',
        secondary: 'pos.changeReturned[en]',
      },
    },
  );
  ok('cash rows preserve bilingual semantic labels and RTL block direction');

  const renderOptions = {
    columns: 42,
    language: 'en',
    locale: context.locale,
    currency: context.currency,
    currencySymbol: '₹',
    trimDecimals: false,
    useUnicode: true,
    arabicShaping: false,
    cutMode: 'full' as const,
  };
  for (const [renderer, lines] of [
    ['classic', renderBillDocumentToClassicLines(overpaidDocument, renderOptions)],
    ['compact', renderBillDocumentToCompactLines(overpaidDocument, renderOptions)],
  ] as const) {
    assert(
      lines.some((line) => line.includes('Cash') && line.includes('₹150.00')),
      `${renderer} keeps the applied cash row`,
    );
    assert(
      lines.some((line) => line.includes('Cash Received') && line.includes('₹200.00')),
      `${renderer} renders the cash received row`,
    );
    assert(
      lines.some((line) => line.includes('Change Returned') && line.includes('₹50.00')),
      `${renderer} renders the change row`,
    );
  }
  ok('classic and compact render the tendered/change rows');

  const zeroDecimalContext = makeContext({ locale: 'ja-JP', currency: 'JPY', currencySymbol: '¥' });
  const zeroDecimalDocument = buildBillDocument(
    makePrintData({
      bill: { payments: [{ method: 'cash', amount: 150, tendered: 200, change: 50 }] },
    }),
    zeroDecimalContext,
  );
  const zeroDecimalOptions = {
    ...renderOptions,
    locale: zeroDecimalContext.locale,
    currency: zeroDecimalContext.currency,
    currencySymbol: zeroDecimalContext.currencySymbol,
  };
  for (const [renderer, lines] of [
    ['classic', renderBillDocumentToClassicLines(zeroDecimalDocument, zeroDecimalOptions)],
    ['compact', renderBillDocumentToCompactLines(zeroDecimalDocument, zeroDecimalOptions)],
  ] as const) {
    for (const amount of ['¥150', '¥200', '¥50']) {
      assert(
        lines.some((line) => line.includes(amount)),
        `${renderer} preserves the JPY zero-decimal amount ${amount}`,
      );
    }
    assert(
      !lines.some((line) => /¥(?:150|200|50)\.00/.test(line)),
      `${renderer} does not add decimal digits to JPY cash rows`,
    );
  }
  ok('cash rows follow zero-decimal currency formatting');

  const exact = buildBillDocument(
    makePrintData({
      bill: { payments: [{ method: 'cash', amount: 150, tendered: 150, change: 0 }] },
    }),
    makeContext(),
  );
  assert.deepEqual(
    paymentDisplayRows(blockOf(exact, 'payments').lines[0]).map((row) => row.amount),
    [150],
  );
  ok('exact cash payment prints no tendered or change row');

  const legacy = buildBillDocument(
    makePrintData({ bill: { payments: [{ method: 'cash', amount: 150 }] } }),
    makeContext(),
  );
  assert.equal(blockOf(legacy, 'payments').lines[0].tendered, undefined);
  assert.equal(blockOf(legacy, 'payments').lines[0].change, undefined);
  ok('legacy payments without optional fields keep their current output');

  const fallback = buildBillDocument(
    makePrintData({ bill: { payments: [{ method: 'cash', amount: 150, change: 50 }] } }),
    makeContext(),
  );
  assert.deepEqual(
    paymentDisplayRows(blockOf(fallback, 'payments').lines[0]).map((row) => row.amount),
    [150, 150, 50],
    'a positive change without tendered data falls back to applied cash',
  );
  ok('missing tendered data falls back to applied cash');

  assert.equal(
    projectCashTender({ method: 'cash', amount: 150, tendered: 200, change: 50 })?.tendered,
    200,
  );
  assert.equal(
    projectCashTender({ method: 'cash', amount: 150, tendered: 200, change: 0 })?.change,
    0,
    'over-tender with no persisted change still projects the tendered row',
  );
  assert.equal(projectCashTender({ method: 'cash', amount: 150, tendered: 150, change: 0 }), null);
  assert.equal(projectCashTender({ method: 'cash', amount: 150 }), null);
  assert.equal(projectCashTender({ method: 'card', amount: 150, tendered: 200, change: 50 }), null);
  assert.equal(optionalPaymentAmount(undefined), undefined);
  assert.equal(optionalPaymentAmount(null), undefined);
  assert.equal(optionalPaymentAmount(''), undefined);
  assert.equal(optionalPaymentAmount('   '), undefined);
  assert.equal(optionalPaymentAmount(false), undefined);
  assert.equal(optionalPaymentAmount([]), undefined);
  assert.equal(optionalPaymentAmount('200'), 200);
  assert.equal(optionalPaymentAmount('abc'), undefined);
  ok('projection and optional-amount coercion reject absent or malformed values');
}

console.log('\n▶ Customer phone unmasked on document render path (#1035)');
{
  const { order, bill, business } = buildParityFixtures();
  const rawBusiness = {
    ...business,
    customer_phone: '+1 555 123 4567',
    show_customer_phone: true,
  };
  const unmaskedClassic = receiptDocumentLines(
    order,
    bill,
    rawBusiness,
    'classic',
    42,
    false,
    false,
    false,
    'en',
    undefined,
    'full',
    GENERIC_THERMAL_CAPABILITIES,
  );
  assert.ok(unmaskedClassic, 'classic thermal receipt uses document rendering');
  assert.ok(
    unmaskedClassic.lines.some((line) => line.includes('+1 555 123 4567')),
    'classic receipt lines contain unmasked customer phone when maskCustomerPhone is false',
  );
  assert.ok(
    !unmaskedClassic.lines.some((line) => line.includes('xxxxxxx')),
    'classic receipt lines do not contain masked customer phone when maskCustomerPhone is false',
  );

  const unmaskedCompact = receiptDocumentLines(
    order,
    bill,
    rawBusiness,
    'compact',
    42,
    false,
    false,
    false,
    'en',
    undefined,
    'full',
    GENERIC_THERMAL_CAPABILITIES,
  );
  assert.ok(unmaskedCompact, 'compact thermal receipt uses document rendering');
  assert.ok(
    unmaskedCompact.lines.some((line) => line.includes('+1 555 123 4567')),
    'compact receipt lines contain unmasked customer phone when maskCustomerPhone is false',
  );
  assert.ok(
    !unmaskedCompact.lines.some((line) => line.includes('xxxxxxx')),
    'compact receipt lines do not contain masked customer phone when maskCustomerPhone is false',
  );
  ok(
    'customer phone stays unmasked across classic and compact document lines when maskCustomerPhone is false',
  );
}

console.log('\n▶ Add-on quantity and charge financial parity');
{
  const cases = [
    { itemQuantity: 1, addonQuantity: 1, addonPrice: 5, expected: 5 },
    { itemQuantity: 2, addonQuantity: 3, addonPrice: 5, expected: 30 },
    { itemQuantity: 3, addonQuantity: 2, addonPrice: 7.5, expected: 45 },
  ];

  for (const testCase of cases) {
    const order = {
      order_number: 'ORD-ADDON-PARITY',
      created_at: '2026-08-21 18:42:00',
      items: [
        {
          product_name: 'Tea',
          quantity: testCase.itemQuantity,
          unit_price: 10,
          total: 20,
          addons: [
            { name: 'Extra shot', price: testCase.addonPrice, quantity: testCase.addonQuantity },
            { name: 'Vanilla syrup', price: 2, quantity: 2 },
          ],
        },
      ],
    };
    const bill = {
      bill_number: 'INV-ADDON-PARITY',
      subtotal: 50,
      discount_amount: 0,
      tax_amount: 0,
      delivery_charge: 8,
      packaging_charge: 9,
      total: 67,
    };
    const business = { country: 'IN', currency_symbol: '₹' };
    const printData = buildBillPrintData(order, bill, business, false);
    assert.equal(printData.order.items[0].quantity, testCase.itemQuantity);
    assert.equal(printData.order.items[0].addons[0].quantity, testCase.addonQuantity);
    assert.equal(
      printData.order.items[0].addons[0].price,
      testCase.expected,
      `addon extension ${testCase.itemQuantity}x item × ${testCase.addonQuantity}x addon`,
    );
    assert.equal(
      printData.order.items[0].addons[1].price,
      testCase.itemQuantity * 2 * 2,
      'multiple add-ons retain independent extensions',
    );
    assert.equal(
      printData.bill.serviceCharge,
      undefined,
      'backend normalization does not invent service-charge storage',
    );
    assert.equal(printData.bill.deliveryCharge, 8);
    assert.equal(printData.bill.packagingCharge, 9);

    const context = buildBillPrintContext({ columns: 48, language: 'en', business });
    const document = buildBillDocument(printData, context);
    const options = {
      columns: 48,
      language: 'en',
      locale: context.locale,
      currencySymbol: '₹',
      trimDecimals: false,
      useUnicode: true,
      arabicShaping: false,
      cutMode: 'full' as const,
    };
    for (const [renderer, lines] of [
      ['classic', renderBillDocumentToClassicLines(document, options)],
      ['compact', renderBillDocumentToCompactLines(document, options)],
    ] as const) {
      assert(
        lines.some(
          (line) =>
            line.includes('Extra shot') && line.includes(`₹${testCase.expected.toFixed(2)}`),
        ),
        `${renderer} renders extended add-on amount`,
      );
      assert(
        lines.some((line) => line.includes('Delivery') && line.includes('₹8.00')),
        `${renderer} renders delivery charge`,
      );
      assert(
        lines.some((line) => line.includes('Packaging') && line.includes('₹9.00')),
        `${renderer} renders packaging charge`,
      );
    }
  }

  const malformedOrder = {
    order_number: 'ORD-ADDON-MALFORMED',
    created_at: '2026-08-21 18:42:00',
    items: [
      {
        product_name: 'Tea',
        quantity: 2,
        unit_price: 10,
        total: 20,
        addons: [null, 'legacy-addon', { name: 'Safe extra', price: 4, quantity: 2 }],
      },
    ],
  };
  const malformedData = buildBillPrintData(
    malformedOrder,
    {
      bill_number: 'INV-ADDON-MALFORMED',
      subtotal: 20,
      discount_amount: 0,
      tax_amount: 0,
      total: 20,
    },
    { country: 'IN', currency_symbol: '₹' },
    false,
  );
  assert.equal(malformedData.order.items[0].addons[0].price, 0);
  assert.equal(malformedData.order.items[0].addons[1].price, 0);
  assert.equal(
    malformedData.order.items[0].addons[2].price,
    16,
    'object add-on quantity still uses the extended amount after malformed entries',
  );
  ok('malformed add-on entries do not break normalization');
}

// ---------------------------------------------------------------------------
// 5. KOT document variant (#443)
// ---------------------------------------------------------------------------

import { buildKotDocument, type KotPrintData } from '../shared/print';

console.log('\n▶ KOT document builder (#443)');
{
  const kotData: KotPrintData = {
    stationName: 'Main Kitchen',
    order: {
      orderNumber: 'ORD-PARITY-001',
      createdAt: '2026-08-21 18:42:00',
      tableName: '4',
      orderType: 'DINE IN',
      customerName: 'Asha Kumar',
    },
    items: [
      {
        productName: 'Espresso Doppio',
        quantity: 2,
        addons: [{ name: 'Oat milk', quantity: 3 }, { name: '' }],
        specialInstructions: 'Less sugar',
      },
      {
        productName: PERSIAN_ITEM,
        quantity: 1,
        addons: [],
        specialInstructions: '',
      },
    ],
  };

  const document = buildKotDocument(
    kotData,
    makeContext({ languages: ['en'], baseDirection: 'ltr' }),
  );
  assert.equal(document.version, 1, 'KOT document version is 1');
  assert.deepEqual(
    document.blocks.map((block) => block.kind),
    ['kot-header', 'kot-items'],
    'KOT canonical block order',
  );

  const header = getBlock(document as any, 'kot-header' as any) as
    | ReturnType<typeof document.blocks.find>
    | undefined;
  assert(header, 'kot-header block present');
  assert.equal(header.banner.conceptId, 'print.kot.banner');
  assert.equal(header.stationName.text, 'Main Kitchen');
  assert.equal(header.orderNumber.text, 'ORD-PARITY-001');
  assert.equal(header.orderNumber.direction, 'ltr', 'order number is an LTR island under rtl base');
  assert.equal(header.table?.label.conceptId, 'pos.tableLabel');
  assert.equal(header.table?.name.text, '4');
  assert.equal(header.orderType?.label.conceptId, 'print.kot.type');
  assert.equal(header.orderType?.value.text, 'DINE IN');
  assert.equal(header.customer?.label.conceptId, 'pos.customer');
  assert.equal(header.customer?.name.text, 'Asha Kumar');
  assert.equal(header.timestamp.text, '2026-08-21 18:42:00');
  ok('KOT header carries banner/station/order/table/type/time semantics');

  const noTable = buildKotDocument(
    { ...kotData, order: { ...kotData.order, tableName: '' } },
    makeContext(),
  );
  assert.equal(
    (getBlock(noTable as any, 'kot-header' as any) as any)?.table,
    null,
    'empty table name omits the table reference',
  );
  ok('table block presence follows snapshot data');

  const items = getBlock(document as any, 'kot-items' as any) as any;
  assert(items, 'kot-items block present');
  assert.equal(items.rows.length, 2);
  assert.equal(items.rows[0].quantity, 2);
  assert.equal(items.rows[0].name.text, 'Espresso Doppio');
  assert.deepEqual(
    items.rows[0].addons.map((addon) => addon.text),
    ['Oat milk'],
    'blank addon names are dropped',
  );
  assert.equal(items.rows[0].addons[0].quantity, 3, 'KOT add-on quantity is retained');
  assert.equal(items.rows[0].specialInstructions?.text, 'Less sugar');
  assert.equal(items.rows[1].specialInstructions, null);
  ok('KOT item rows carry quantity/name/addons/instructions');

  // Direction annotations follow the injected base direction.
  const rtlDoc = buildKotDocument(
    kotData,
    makeContext({ languages: ['fa'], baseDirection: 'rtl' }),
  );
  assert.equal(rtlDoc.direction.base, 'rtl');
  const rtlItems = getBlock(rtlDoc as any, 'kot-items' as any) as any;
  assert.equal(rtlItems?.rows[1].name.direction, 'rtl', 'Persian item name follows rtl base');
  assert.equal(
    (getBlock(rtlDoc as any, 'kot-header' as any) as any)?.orderNumber.direction,
    'ltr',
    'order number stays an LTR island in rtl tickets',
  );
  ok('direction-aware annotations for RTL-primary kitchen tickets');

  // Single-language policy shape (kernel kot_language_policy).
  assert.equal(document.languages.length, 1, 'KOT documents carry exactly one language in v1');
  ok('single-language policy reflected in resolved languages');
}

// ---------------------------------------------------------------------------
// 6. Purity: no IO imports in kernel document modules
// ---------------------------------------------------------------------------

console.log('\n▶ Kernel purity (static import audit)');
{
  const kernelDir = path.resolve(__dirname, '../shared/print');
  const allowedPrefixes = ['./', '../'];
  const forbidden =
    /\b(node:|require\(|electron|better-sqlite3|express|\.\.\/\.\.\/(main|frontend))/;
  for (const file of ['document.ts', 'direction.ts', 'bilingual.ts', 'types.ts', 'policy.ts']) {
    const source = fs.readFileSync(path.join(kernelDir, file), 'utf8');
    const imports = [...source.matchAll(/from\s+'([^']+)'/g)].map((match) => match[1]);
    for (const importPath of imports) {
      assert(
        allowedPrefixes.some((prefix) => importPath.startsWith(prefix)) &&
          !forbidden.test(importPath),
        `${file} imports only kernel-relative modules (found "${importPath}")`,
      );
    }
    assert(
      !/\b(fetch|XMLHttpRequest|localStorage|process\.)/.test(source),
      `${file} has no IO calls`,
    );
  }
  ok('shared/print/document.ts imports only kernel-relative modules');
}

// ---------------------------------------------------------------------------
// Cancelled, voided, and void_adjustment items never print on a bill, while
// refunded sale rows remain on historical bill copies whose totals include them
// ---------------------------------------------------------------------------

{
  const { order, bill, business } = buildParityFixtures();
  const live = order.items.length;
  assert(live > 0, 'fixture has items');
  const excludedStatuses = ['cancelled', 'voided', 'void_adjustment'];
  const withTerminal = {
    ...order,
    items: [
      ...order.items,
      ...excludedStatuses.map((status, index) => ({
        ...order.items[0],
        id: 9000 + index,
        product_name: `Removed ${status}`,
        status,
      })),
      {
        ...order.items[0],
        id: 9099,
        product_name: 'Historical refunded sale',
        status: 'refunded',
      },
    ],
  };
  const printData = buildBillPrintData(withTerminal, bill, business, false);
  assert.equal(
    printData.order.items.length,
    live + 1,
    'excluded terminal items are dropped while refunded sale row remains',
  );
  assert(
    printData.order.items.every((item) => !item.productName.startsWith('Removed')),
    'removed item names never reach the bill',
  );
  assert(
    printData.order.items.some((item) => item.productName === 'Historical refunded sale'),
    'refunded historical sale item remains on bill receipt',
  );
  ok(
    'cancelled, voided, and void_adjustment items are excluded while refunded sale rows remain on the bill',
  );
}

// ---------------------------------------------------------------------------
// 7. Large bold Order Number banner on customer receipts (thermal & HTML)
// ---------------------------------------------------------------------------

console.log('\n▶ Large bold Order Number banner on customer receipts');
{
  const Module = require('node:module') as { _resolveFilename: (...args: any[]) => string };
  const originalResolve = Module._resolveFilename;
  Module._resolveFilename = function (
    request: string,
    parent: any,
    isMain: boolean,
    options?: any,
  ) {
    let resolvedRequest = request;
    if (request === '@countries') {
      resolvedRequest = path.resolve(__dirname, '../main/countries.ts');
    } else if (request.startsWith('@/')) {
      resolvedRequest = path.resolve(__dirname, '../frontend/src', request.slice(2));
    } else if (request.startsWith('@print/')) {
      resolvedRequest = path.resolve(__dirname, '../shared/print', request.slice('@print/'.length));
    } else if (request.startsWith('@shared/')) {
      resolvedRequest = path.resolve(__dirname, '../shared', request.slice('@shared/'.length));
    }
    return originalResolve.call(this, resolvedRequest, parent, isMain, options);
  };

  let receiptEncoder: typeof import('../frontend/src/lib/printer/receipt-encoder');
  let taxBillEncoder: typeof import('../frontend/src/lib/printer/tax-bill-encoder');
  let webPrint: typeof import('../frontend/src/lib/printer/web-print');
  try {
    receiptEncoder = require('../frontend/src/lib/printer/receipt-encoder');
    taxBillEncoder = require('../frontend/src/lib/printer/tax-bill-encoder');
    webPrint = require('../frontend/src/lib/printer/web-print');
  } finally {
    Module._resolveFilename = originalResolve;
  }

  const { escPosToText } =
    require('../main/printers/thermal') as typeof import('../main/printers/thermal');
  const { order, bill, business } = buildParityFixtures();

  // Even when bill.bill_number is INV-PARITY-001, meta.orderNumber preserves ORD-PARITY-001.
  const defaultData = buildBillPrintData(order, bill, business, false);
  assert.equal(
    defaultData.business.showLargeOrderNumber,
    undefined,
    'omitted show_large_order_number stays undefined for golden fixture compatibility',
  );
  const defaultDoc = buildBillDocument(defaultData, makeContext());
  const defaultMeta = getBlock(defaultDoc, 'document-meta');
  assert.equal(defaultMeta?.invoiceNumber.text, 'INV-PARITY-001');
  assert.equal(
    defaultMeta !== undefined && 'orderNumberLabel' in defaultMeta,
    false,
    'DocumentMetaBlock does not carry unused orderNumberLabel',
  );
  assert.equal(
    defaultMeta?.orderNumber?.text,
    'ORD-PARITY-001',
    'meta.orderNumber preserves order.orderNumber alongside INV-... invoiceNumber',
  );
  assert.equal(defaultMeta?.showLargeOrderNumber, false);

  const renderOpts = {
    columns: 48,
    language: 'en',
    locale: 'en-IN',
    currency: 'INR',
    currencySymbol: '₹',
    trimDecimals: false,
    useUnicode: true,
    arabicShaping: false,
    cutMode: 'full' as const,
  };

  // Omitted / false showLargeOrderNumber omits the large # banner.
  const enabledData = buildBillPrintData(
    { ...order, order_number: '0012' },
    bill,
    { ...business, show_large_order_number: true },
    false,
  );
  const disabledData = buildBillPrintData(
    { ...order, order_number: '0012' },
    bill,
    { ...business, show_large_order_number: false },
    false,
  );
  assert.equal(enabledData.business.showLargeOrderNumber, true);
  assert.equal(disabledData.business.showLargeOrderNumber, false);

  const enabledDoc = buildBillDocument(enabledData, makeContext({ columns: 48 }));
  const disabledDoc = buildBillDocument(disabledData, makeContext({ columns: 48 }));

  const classicEnabled = renderBillDocumentToClassicLines(enabledDoc, renderOpts);
  const classicDisabled = renderBillDocumentToClassicLines(disabledDoc, renderOpts);
  assert(
    classicEnabled.some((line) =>
      line.includes(
        '{CENTER}{BOLD}{DOUBLE_HEIGHT}{DOUBLE_WIDTH}#0012{/DOUBLE_WIDTH}{/DOUBLE_HEIGHT}{/BOLD}{/CENTER}',
      ),
    ),
    'classic thermal receipt emits centered bold double-size #0012 banner when enabled',
  );
  assert(
    !classicEnabled.some((line) => line.includes('ORDER #')),
    'classic thermal receipt uses language-neutral # banner without hardcoded English ORDER #',
  );
  assert(
    classicEnabled.some((line) => line.includes('INV-PARITY-001')),
    'classic thermal receipt keeps INV-PARITY-001 invoice line alongside #0012 banner',
  );
  assert(
    !classicDisabled.some((line) => line.includes('{DOUBLE_HEIGHT}{DOUBLE_WIDTH}#0012')),
    'classic thermal receipt omits # banner when showLargeOrderNumber is false',
  );

  const classicGermanEnabled = renderBillDocumentToClassicLines(enabledDoc, {
    ...renderOpts,
    language: 'de',
    locale: 'de-DE',
  });
  assert(
    classicGermanEnabled.some((line) =>
      line.includes(
        '{CENTER}{BOLD}{DOUBLE_HEIGHT}{DOUBLE_WIDTH}#0012{/DOUBLE_WIDTH}{/DOUBLE_HEIGHT}{/BOLD}{/CENTER}',
      ),
    ) && !classicGermanEnabled.some((line) => line.includes('ORDER #')),
    'classic German thermal receipt emits language-neutral #0012 banner without English ORDER #',
  );

  const compactEnabled = renderBillDocumentToCompactLines(enabledDoc, renderOpts);
  const compactDisabled = renderBillDocumentToCompactLines(disabledDoc, renderOpts);
  assert(
    compactEnabled.some((line) =>
      line.includes(
        '{CENTER}{BOLD}{DOUBLE_HEIGHT}{DOUBLE_WIDTH}#0012{/DOUBLE_WIDTH}{/DOUBLE_HEIGHT}{/BOLD}{/CENTER}',
      ),
    ),
    'compact thermal receipt emits centered bold double-size #0012 banner when enabled',
  );
  assert(
    !compactEnabled.some((line) => line.includes('ORDER #')),
    'compact thermal receipt uses language-neutral # banner without hardcoded English ORDER #',
  );
  assert(
    !compactDisabled.some((line) => line.includes('{DOUBLE_HEIGHT}{DOUBLE_WIDTH}#0012')),
    'compact thermal receipt omits # banner when showLargeOrderNumber is false',
  );
  ok('backend document-classic and document-compact render/omit large bold # banner');

  // Frontend ESC/POS encoders (classic, compact, detailed, tax-bill) and HTML web-print.
  const feBill: any = {
    id: 1,
    bill_number: 'INV-20261109-0012',
    subtotal: 200,
    discount_amount: 0,
    tax_amount: 10,
    total_amount: 210,
    payment_method: 'cash',
    payment_status: 'paid',
    created_at: '2026-11-09 12:00:00',
    order: {
      id: 1,
      order_number: 'ORD-20261109-0012',
      type: 'takeaway',
      created_at: '2026-11-09 12:00:00',
      items: [
        {
          id: 1,
          product_name: 'Cappuccino',
          quantity: 1,
          unit_price: 200,
          total: 200,
          status: 'served',
        },
      ],
    },
  };
  const feTenant: any = {
    id: 1,
    business_name: 'FloCafe Test',
    country: 'IN',
    currency: 'INR',
    timezone: 'Asia/Kolkata',
  };

  for (const [label, buildFn] of [
    ['classic encoder', receiptEncoder.buildClassicReceiptBytes],
    ['compact encoder', receiptEncoder.buildCompactReceiptBytes],
    ['detailed encoder', receiptEncoder.buildDetailedReceiptBytes],
    ['tax-bill encoder', taxBillEncoder.buildTaxBillBytes],
  ] as const) {
    const onText = escPosToText(
      buildFn(feBill, feTenant, { columns: 48, showLargeOrderNumber: true } as any),
    );
    const offText = escPosToText(
      buildFn(feBill, feTenant, { columns: 48, showLargeOrderNumber: false } as any),
    );
    assert(
      onText.includes('#ORD-20261109-0012') && !onText.includes('ORDER #'),
      `${label} emits language-neutral #ORD-20261109-0012 when showLargeOrderNumber is true`,
    );
    assert(
      !offText.includes('#ORD-20261109-0012') && !offText.includes('ORDER #'),
      `${label} omits #ORD-20261109-0012 when showLargeOrderNumber is false`,
    );
    const onGermanText = escPosToText(
      buildFn(feBill, feTenant, {
        columns: 48,
        languages: ['de'],
        showLargeOrderNumber: true,
      } as any),
    );
    assert(
      onGermanText.includes('#ORD-20261109-0012') && !onGermanText.includes('ORDER #'),
      `${label} emits #ORD-20261109-0012 without English ORDER # in German receipts`,
    );
    const warnings58: any[] = [];
    const on58Text = escPosToText(
      buildFn(
        feBill,
        feTenant,
        { paperWidth: 58, columns: 32, showLargeOrderNumber: true } as any,
        warnings58,
      ),
    );
    assert(
      on58Text.includes('#ORD-20261109-0012') && !on58Text.includes('ORDER #'),
      `${label} preserves full #ORD-20261109-0012 on 58mm (32 columns)`,
    );
    assert.equal(
      warnings58.length,
      0,
      `${label} emits no false skipped-line warnings when downgrading double-width banner on 58mm`,
    );
  }

  const htmlOn = webPrint.generateBillHtml(feBill, feTenant, {
    paperSize: 'thermal80',
    columns: 48,
    languages: ['en'],
    showLargeOrderNumber: true,
  });
  const htmlOff = webPrint.generateBillHtml(feBill, feTenant, {
    paperSize: 'thermal80',
    columns: 48,
    languages: ['en'],
    showLargeOrderNumber: false,
  });
  const htmlRtl = webPrint.generateBillHtml(feBill, feTenant, {
    paperSize: 'thermal58',
    columns: 32,
    languages: ['ar'],
    showLargeOrderNumber: true,
  });
  const htmlDe = webPrint.generateBillHtml(feBill, feTenant, {
    paperSize: 'thermal80',
    columns: 48,
    languages: ['de'],
    showLargeOrderNumber: true,
  });
  assert(
    htmlOn.includes('class="order-number-banner"') &&
      htmlOn.includes('>#ORD-20261109-0012</div>') &&
      !htmlOn.includes('ORDER #'),
    'generateBillHtml renders .order-number-banner with #ORD-20261109-0012 when enabled',
  );
  assert(
    htmlRtl.includes('dir="rtl"') &&
      /<div class="order-number-banner" dir="ltr" style="direction: ltr; unicode-bidi: isolate;[^"]*">#ORD-20261109-0012<\/div>/.test(
        htmlRtl,
      ) &&
      !htmlRtl.includes('ORDER #'),
    'generateBillHtml isolates .order-number-banner as dir="ltr" inside RTL receipts without English ORDER #',
  );
  assert(
    htmlDe.includes('>#ORD-20261109-0012</div>') && !htmlDe.includes('ORDER #'),
    'generateBillHtml renders #ORD-20261109-0012 without English ORDER # in German receipts',
  );
  assert(
    !htmlOff.includes('class="order-number-banner"') &&
      !htmlOff.includes('#ORD-20261109-0012') &&
      !htmlOff.includes('ORDER #'),
    'generateBillHtml omits .order-number-banner when showLargeOrderNumber is false',
  );
  ok('frontend thermal encoders and browser HTML receipt render/omit large bold # banner');
}

// Raster-backed receipt layout: 42-column raster width, aligned item headers,
// full-width raster dividers, and Instagram on the compact footer.
{
  assert.equal(dotsForPaperWidth('cols-42'), 504, '42 columns render at 504 dots');
  assert.equal(dotsForPaperWidth('80mm-42'), 504, '80mm-42 renders at 504 dots');
  assert.equal(dotsForPaperWidth('cols-48'), 576, '48 columns keep the full 576 dots');
  ok('42-column paper width maps to 504 dots instead of clipping at 576');

  const { order, bill, business } = buildParityFixtures();
  const ruBusiness = { ...business, instagram_handle: '@flocafe' };
  const ruContext = buildBillPrintContext({ columns: 42, language: 'ru', business: ruBusiness });
  const ruDocument = buildBillDocument(
    buildBillPrintData(order, bill, ruBusiness, false),
    ruContext,
  );
  const renderOptions = {
    columns: 42,
    language: 'ru',
    locale: ruContext.locale,
    currencySymbol: '₹',
    trimDecimals: false,
    useUnicode: true,
    arabicShaping: false,
    cutMode: 'full' as const,
  };
  const divider = '-'.repeat(42);

  const classicGroups: Array<{
    groupId: string;
    sourceLines?: readonly string[];
    sourceLayouts?: readonly unknown[];
  }> = [];
  const classicLines = renderBillDocumentToClassicLines(ruDocument, {
    ...renderOptions,
    rasterGroups: classicGroups as never,
  } as never);
  const classicHeader = classicGroups.find((group) => group.groupId === 'item-table-header');
  assert.ok(classicHeader, 'classic item header is a raster group');
  assert.equal(
    (classicHeader.sourceLayouts?.[0] as { kind?: string } | undefined)?.kind,
    'financial-item',
    'classic item header carries the same column layout as item rows',
  );
  assert.ok(
    classicLines.some((line) => line.includes('Спасибо!')),
    'classic prints the default thank-you in every language when no footer note is set',
  );
  ok('classic Russian receipt: aligned item header and default thank-you');

  const compactGroups: Array<{
    groupId: string;
    sourceLines?: readonly string[];
    sourceLayouts?: readonly unknown[];
  }> = [];
  const compactLines = renderBillDocumentToCompactLines(ruDocument, {
    ...renderOptions,
    rasterGroups: compactGroups as never,
  } as never);
  const compactHeader = compactGroups.find((group) => group.groupId === 'item-table-header');
  assert.ok(compactHeader, 'compact item header is a raster group');
  assert.equal(
    (compactHeader.sourceLayouts?.[0] as { kind?: string } | undefined)?.kind,
    'financial-item',
    'compact item header carries the same column layout as item rows',
  );
  assert.ok(
    compactLines.some((line) => line.includes('@flocafe')),
    'compact footer prints the Instagram handle',
  );
  ok('compact Russian receipt: aligned item header, Instagram footer');

  // Raster dividers are dashes spread across the full bitmap width.
  const dashFills: Array<[number, number, number, number]> = [];
  const fakeCanvas = {
    width: 0,
    height: 0,
    getContext: () => ({
      font: '',
      textBaseline: '',
      direction: '',
      textAlign: '',
      fillStyle: '',
      measureText: (value: string) => ({ width: value.length * 10 }),
      setTransform: () => {},
      fillRect: (x: number, y: number, width: number, height: number) => {
        if (height === 2) dashFills.push([x, y, width, height]);
      },
      fillText: () => {},
      getImageData: (_x: number, _y: number, width: number, height: number) => ({
        data: new Uint8ClampedArray(width * height * 4).fill(255),
      }),
    }),
  };
  const dividerResult = paintRasterRequest(
    {
      version: 1,
      requestId: 'divider-check',
      text: divider,
      widthDots: 504,
      maxBandHeight: 256,
      direction: 'ltr',
      align: 'left',
      style: 'normal',
      financial: false,
      maxLines: 256,
    } as never,
    () => fakeCanvas as never,
  );
  assert.equal(dividerResult.ok, true, 'divider raster request renders');
  assert.equal(dashFills.length, 42, 'divider draws one dash per column');
  const lastDash = dashFills[dashFills.length - 1];
  assert.ok(
    lastDash[0] + lastDash[2] >= 480 && lastDash[0] + lastDash[2] <= 504,
    'divider dashes span the full 504-dot width',
  );
  ok('raster divider lines are drawn as full-width dashes');
}

// ---------------------------------------------------------------------------
// Bill line consolidation on receipts (display only)
// ---------------------------------------------------------------------------

{
  const line = (name: string, qty: number, price: number) => ({
    product_id: 1,
    product_name: name,
    quantity: qty,
    unit_price: price,
    total: qty * price,
    status: 'pending',
  });
  const order = {
    order_number: 'ORD-MERGE',
    created_at: '2025-01-01T12:00:00.000Z',
    items: [line('Coffee', 1, 50), line('Coffee', 1, 50)],
  };
  const bill = { bill_number: 'INV-MERGE', subtotal: 100, tax_amount: 0, total: 100 };
  const merged = buildBillPrintData(order, bill, { merge_identical_items: true }, false);
  assert.equal(merged.order.items.length, 1, 'classic print data merges identical lines');
  assert.equal(merged.order.items[0]?.quantity, 2);
  assert.equal(merged.order.items[0]?.total, 100);
  const separate = buildBillPrintData(order, bill, { merge_identical_items: false }, false);
  assert.equal(separate.order.items.length, 2, 'merge disabled keeps separate lines');
  ok('buildBillPrintData respects merge_identical_items for receipt lines');

  const taxed = (id: number, name: string, rate: number, tax: number) => ({
    product_id: id,
    product_name: name,
    quantity: 1,
    unit_price: 100,
    total: 100,
    tax_amount: tax,
    tax_breakdown: [{ title: `VAT ${rate}%`, rate, amount: tax }],
    status: 'pending',
  });
  const mixedOrder = {
    order_number: 'ORD-MIXED',
    created_at: '2025-01-01T12:00:00.000Z',
    items: [taxed(1, 'Coffee', 5, 5), taxed(1, 'Coffee', 5, 5), taxed(2, 'Cake', 12, 12)],
  };
  const mixedBill = { bill_number: 'INV-MIXED', subtotal: 300, tax_amount: 22, total: 322 };
  const mixed = buildBillPrintData(mixedOrder, mixedBill, { merge_identical_items: true }, false);
  assert.equal(mixed.order.items.length, 2, 'identical Coffee lines merge for display');
  const amountAtRate = (rate: number) =>
    mixed.bill.taxComponents
      .filter((component) => Number(component.rate) === rate)
      .reduce((sum, component) => sum + Number(component.amount), 0);
  assert.equal(amountAtRate(5), 10, 'merged Coffee lines keep the full 5% tax');
  assert.equal(amountAtRate(12), 12, '12% tax stays on the Cake line');
  ok('tax components are resolved from unmerged lines when lines are merged');
}

console.log(`\nPrintDocument unit tests: ${passed} checks passed.`);
