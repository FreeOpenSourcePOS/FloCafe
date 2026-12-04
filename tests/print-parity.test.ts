/**
 * Cross-renderer receipt parity & regression contract (#439, epic #438).
 *
 * Treats receipt SEMANTIC content — items, totals, discounts, payments,
 * reprint banners, headers — as a contract shared by every print renderer,
 * independent of bytes or cosmetic formatting:
 *
 *   1. Backend ESC/POS   main/printers/thermal.ts  (classic + compact)
 *   2. Frontend ESC/POS  frontend receipt-encoder  (classic + compact, WebUSB)
 *   3. Browser HTML      frontend web-print        (system print dialog)
 *
 * Assertions are semantic (content present / explicit warning recorded),
 * never byte-level snapshots. Amounts are matched after stripping grouping
 * separators so en-IN ("5,00,000") and en-US ("500,000") styles both pass.
 *
 * LEGACY BEHAVIOR MARKERS: assertions describing today's "skip unsupported
 * scripts + emit warning" contract are explicitly marked LEGACY. The
 * multilingual print epic will deliberately replace silent skipping with an
 * explicit capability model; when that happens these marked assertions must
 * be updated intentionally — they are NOT permanent architecture.
 *
 * Issue: https://github.com/FreeOpenSourcePOS/FloCafe/issues/439
 */

import * as fs from 'node:fs';
import * as path from 'node:path';

import { formatReceipt, formatKOT, escPosToText, buildEscPos } from '../main/printers/thermal';
import { loadFrontendPrintModules, measureEscPos } from './helpers/receipt-column-measure';
import { renderClassicReceiptViaDocument } from '../main/printers/document-classic';
import {
  formatClassicReceiptLegacy,
  formatCompactReceiptLegacy,
} from './helpers/legacy-thermal-oracle';
import { printLabel } from '../main/print/print-labels.generated';
import { displayCellWidth } from '../shared/print/width';
import {
  buildBillPrintContext,
  buildBillPrintData,
  renderBillDocumentToClassicLines,
} from '../main/printers/document-classic';
import {
  applyMerchantTemplate,
  buildBillDocument,
  resolveKotLanguage,
  resolveReceiptLanguages,
  validateMerchantTemplate,
} from '../shared/print';

// ---------------------------------------------------------------------------
// Shared width ladder
//
// Both render paths are driven off one ladder so their output can be compared
// at the same column budget. The backend takes an explicit column count; the
// frontend encoder is addressed by paper size, and paper size maps to columns
// through `columnsForReceiptPaperSize`, so a rung is comparable only where a
// paper size actually reaches it. The rungs the two sides share are what
// section 2a measures; the ones they do not share are reported rather than
// skipped silently.
// ---------------------------------------------------------------------------

const WIDTH_LADDER = [32, 42, 48] as const;
const FRONTEND_PAPER_BY_COLUMNS: ReadonlyMap<number, 58 | 80> = new Map([
  [32, 58],
  [42, 80],
]);

// ---------------------------------------------------------------------------
// Shared fixtures (exported so later print-architecture issues reuse them)
// ---------------------------------------------------------------------------

const PERSIAN_ITEM = 'چای زعفرانی مخصوص';
const LATIN_ITEM = 'Espresso Doppio';
/** Stem that survives fixed-width truncation at the narrowest tested width. */
const LONG_NAME_STEM = 'Extra Long';
const LONG_ITEM =
  'Extra Long Caramelized Vanilla Bean Creme Frappuccino With Extra Whipped Cream And Caramel Drizzle';

export function buildParityFixtures() {
  const order: any = {
    order_number: 'ORD-PARITY-001',
    created_at: '2026-08-21 18:42:00',
    table_id: 4,
    table: { name: '4' },
    customer: { name: 'Asha Kumar', phone: '+91 98765 43210' },
    items: [
      {
        product_name: LATIN_ITEM,
        quantity: 2,
        unit_price: 250,
        total: 500,
        tax_amount: 0,
        addons: [{ name: 'Oat milk', price: 40, quantity: 2 }],
        special_instructions: 'Less sugar',
      },
      {
        product_name: PERSIAN_ITEM,
        quantity: 1,
        unit_price: 300,
        total: 300,
        tax_amount: 0,
        addons: [],
        special_instructions: '',
      },
      {
        product_name: LONG_ITEM,
        quantity: 1,
        unit_price: 420,
        total: 420,
        tax_amount: 0,
        addons: [{ name: 'No-price extra shot', price: 0 }],
        special_instructions: '',
      },
    ],
  };

  const bill: any = {
    bill_number: 'INV-PARITY-001',
    subtotal: 1220,
    discount_amount: 120,
    tax_amount: 0,
    delivery_charge: 8,
    packaging_charge: 9,
    total: 1117,
    payment_details: [
      { method: 'cash', amount: 600 },
      { method: 'card', amount: 517 },
    ],
  };
  // Frontend renderers navigate bill.order for items/table/customer.
  bill.order = order;

  const business: any = {
    name: 'Flo Parity Cafe',
    address: '12 Marina Boulevard',
    phone: '9876543210',
    taxRegistrationNumber: 'GSTIN123456',
    currency_symbol: '₹',
    country: 'IN',
    customer_name: '',
    customer_phone: '',
    points_earned: 0,
    points_redeemed: 0,
    points_balance: null,
    trim_decimals: false,
    show_name: true,
    show_address: true,
    show_phone: true,
    show_tax_id: true,
    show_tax_breakdown: false,
    show_table_number: true,
    show_customer_name: true,
    show_customer_phone: true,
    footer_note: '',
  };

  const tenant = {
    business_name: 'Flo Parity Cafe',
    currency: 'INR',
    country: 'IN',
    timezone: 'Asia/Kolkata',
    currency_display: 'symbol',
    number_digits: 'latn',
    calendar: 'gregory',
  } as const;

  return { order, bill, business, tenant };
}

type Warnings = import('../frontend/src/lib/printer/warnings').PrintWarning[];

/** Digit-normalizing content probe: immune to grouping/locale separator styles. */
function digitsOf(text: string): string {
  return text.replace(/[^\d]/g, '');
}

/**
 * Split rendered output into logical rows so amount assertions can be scoped
 * to the row carrying their label. ESC/POS text is newline-separated; the
 * browser HTML path is split into <tr> rows with tags stripped.
 */
function contentRows(text: string): string[] {
  const raw = /<tr[\s>]/i.test(text)
    ? (text.match(/<tr[\s\S]*?<\/tr>/gi) ?? [])
    : text.split(/\r?\n/);
  return raw.map((row) => row.replace(/<[^>]+>/g, ' '));
}

/** Normalize transport/layout markers before comparing semantic fixture content. */
export function normalizeSemanticContent(text: string): string {
  const ampersandMarker = '\u0000ampersand\u0000';
  return text
    .replace(/<[^>]+>/g, ' ')
    .replace(/&gt;/g, '>')
    .replace(/&lt;/g, '<')
    .replace(/&amp;/g, ampersandMarker)
    .replace(/&/g, ampersandMarker)
    .replace(/&quot;|&#39;/g, '')
    .replace(/[×]/g, 'x')
    .replace(/\*\*|>>/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

/** First row whose label matches `pattern` (optionally excluding `except`). */
function labeledRow(rows: string[], pattern: RegExp, except?: RegExp): string | undefined {
  return rows.find((row) => pattern.test(row) && !(except && except.test(row)));
}

/** Amount digits must appear inside the specific labeled row, not anywhere. */
function rowAmountPresent(
  rows: string[],
  pattern: RegExp,
  amount: number,
  except?: RegExp,
): boolean {
  const row = labeledRow(rows, pattern, except);
  return row != null && digitsOf(row).includes(String(amount));
}

function expectContent(
  label: string,
  text: string,
  expectations: {
    items: string[];
    absentItems?: string[];
    /** Required where the renderer prints a subtotal line (compact WebUSB intentionally omits it). */
    subtotal?: number;
    discount?: number;
    total: number;
    payments?: string[];
    reprint?: boolean;
    reprintStyle?: 'ascii' | 'html';
    businessName: string;
    truncationMarker?: boolean;
    addons?: Array<{ name: string; quantity?: number }>;
    instructions?: string[];
  },
  warn: (ok: boolean, msg: string) => void,
): void {
  const normalized = normalizeSemanticContent(text).replace(/[,\s]/g, '');
  for (const item of expectations.items) {
    warn(
      normalized.includes(normalizeSemanticContent(item).replace(/[,\s]/g, '')),
      `${label}: item "${item.slice(0, 24)}${item.length > 24 ? '…' : ''}" present`,
    );
  }
  for (const absent of expectations.absentItems ?? []) {
    warn(
      !normalized.includes(normalizeSemanticContent(absent).replace(/[,\s]/g, '')),
      `${label}: known-absent item correctly not rendered verbatim`,
    );
  }
  // Amount assertions are field-scoped: each expected amount must appear on
  // the row carrying its own label (Subtotal / Discount / TOTAL), so stray
  // digits elsewhere (item rows, payments, phone numbers) cannot satisfy them.
  const rows = contentRows(text);
  if (expectations.subtotal != null) {
    warn(
      rowAmountPresent(rows, /sub\s*total/i, expectations.subtotal),
      `${label}: subtotal ${expectations.subtotal} on Subtotal row`,
    );
  }
  if (expectations.discount != null) {
    warn(
      rowAmountPresent(rows, /discount/i, expectations.discount),
      `${label}: discount ${expectations.discount} on Discount row`,
    );
  }
  warn(
    rowAmountPresent(rows, /total/i, expectations.total, /sub\s*total/i),
    `${label}: total ${expectations.total} on TOTAL row`,
  );
  for (const p of expectations.payments ?? []) {
    warn(text.includes(p), `${label}: payment "${p}"`);
  }
  if (expectations.reprint != null && expectations.reprint) {
    const banner =
      expectations.reprintStyle === 'html'
        ? text.includes('class="reprint-banner"')
        : /\*{2}\s*REPRINT/i.test(text);
    warn(banner, `${label}: reprint banner=${expectations.reprint}`);
  }
  warn(text.includes(expectations.businessName), `${label}: business header`);
  if (expectations.truncationMarker) {
    const stemRowIndex = rows.findIndex((r) => r.includes(LONG_NAME_STEM));
    const stemRow = stemRowIndex >= 0 ? rows[stemRowIndex] : '';
    const amountStart = stemRow.search(/(?:Rs|INR|USD|EUR|GBP|\$|\u20b9)?\s*420(?:[.,]00)?\s*$/);
    const itemNamePortion = amountStart >= 0 ? stemRow.slice(0, amountStart) : stemRow;
    const hasExplicitMarker =
      /\.(?:\s+\d+)?\s*$/.test(itemNamePortion) || itemNamePortion.includes('\u2026');
    const hasWrappedContinuation =
      stemRowIndex >= 0 &&
      rows.slice(stemRowIndex + 1, stemRowIndex + 12).some((row) => row.includes('Drizzle'));
    const isTruncatedOrWrapped = stemRowIndex >= 0 && (hasExplicitMarker || hasWrappedContinuation);
    warn(isTruncatedOrWrapped, `${label}: long item truncated with marker or wrapped`);
  }
  for (const addon of expectations.addons ?? []) {
    const normalizedText = normalizeSemanticContent(text);
    const quantitySuffix = addon.quantity && addon.quantity > 1 ? `x${addon.quantity}` : '';
    warn(
      normalizedText.includes(normalizeSemanticContent(addon.name)) &&
        (!quantitySuffix || normalizedText.includes(quantitySuffix)),
      `${label}: add-on ${addon.name}${quantitySuffix ? ` quantity ${addon.quantity}` : ''}`,
    );
  }
  const normalizedText = normalizeSemanticContent(text);
  for (const instruction of expectations.instructions ?? []) {
    warn(
      normalizedText.includes(normalizeSemanticContent(instruction)),
      `${label}: special instruction content`,
    );
  }
}

// ---------------------------------------------------------------------------
// Runner
// ---------------------------------------------------------------------------

let passed = 0;
let failed = 0;
const failures: string[] = [];

function warn(ok: boolean, msg: string): void {
  if (ok) {
    passed++;
  } else {
    failed++;
    failures.push(msg);
    console.error(`  ✗ ${msg}`);
  }
}

function section(title: string): void {
  console.log(`\n▶ ${title}`);
}

function run(): void {
  const { order: fullOrder, bill: fullBill, business, tenant } = buildParityFixtures();
  const order = {
    ...fullOrder,
    items: fullOrder.items.filter((item: any) => item.product_name !== PERSIAN_ITEM),
  };
  const bill = { ...fullBill, order };
  const fe = loadFrontendPrintModules();

  const baseExpect = {
    items: [LATIN_ITEM, LONG_NAME_STEM],
    addons: [{ name: 'Oat milk', quantity: 2 }],
    instructions: ['Less sugar'],
    discount: 120,
    total: 1117,
    payments: ['Cash', 'Card'],
    businessName: 'Flo Parity Cafe',
    truncationMarker: true,
  };

  // ------------------------------------------------------------------
  // 1. Backend ESC/POS — classic + compact at 32/42/48 columns
  // ------------------------------------------------------------------
  {
    const refusalWarnings: Warnings = [];
    const refusal = formatReceipt(
      fullOrder,
      fullBill,
      business,
      'compact',
      48,
      false,
      false,
      undefined,
      refusalWarnings,
    );
    warn(refusal.length === 0, 'backend refuses unsupported paid Persian rows before transport');
    warn(
      refusalWarnings.some((warning) => warning.kind === 'financial'),
      'backend refusal identifies the unsupported paid row as financial',
    );
  }
  for (const template of ['classic', 'compact'] as const) {
    for (const cols of WIDTH_LADDER) {
      section(`Backend ${template} @ ${cols} cols`);
      const text = escPosToText(
        formatReceipt(order, bill, business, template, cols, false, false, undefined, []),
      );
      const withSubtotal = template === 'classic' ? { subtotal: 1220 } : {};
      expectContent(
        `${template}/${cols}`,
        text,
        { ...baseExpect, ...withSubtotal, absentItems: [PERSIAN_ITEM] },
        warn,
      );

      section(`Backend ${template} @ ${cols} cols — reprint`);
      const reText = escPosToText(
        formatReceipt(order, bill, business, template, cols, false, true, undefined, []),
      );
      expectContent(
        `${template}/${cols}/reprint`,
        reText,
        { ...baseExpect, ...withSubtotal, absentItems: [PERSIAN_ITEM], reprint: true },
        warn,
      );
    }
  }

  // ------------------------------------------------------------------
  // 2. Frontend WebUSB ESC/POS — classic + compact, on the shared ladder
  // ------------------------------------------------------------------
  for (const variant of ['classic', 'compact'] as const) {
    for (const [columns, paperWidth] of FRONTEND_PAPER_BY_COLUMNS) {
      section(`WebUSB ${variant} @ ${columns} cols (${paperWidth}mm)`);
      const warnings: Warnings = [];
      const bytes =
        variant === 'classic'
          ? fe.receiptEncoder.buildClassicReceiptBytes(
              fullBill as any,
              tenant as any,
              { paperWidth },
              warnings as any,
            )
          : fe.receiptEncoder.buildCompactReceiptBytes(
              fullBill as any,
              tenant as any,
              { paperWidth },
              warnings as any,
            );
      const text = new TextDecoder().decode(bytes);
      const feSubtotal = variant === 'classic' ? { subtotal: 1220 } : {};
      // WebUSB uses the configured 32-column logical width for 58mm and keeps
      // truncated item rows printable with an ASCII marker.
      expectContent(
        `webusb/${variant}/${paperWidth}`,
        text,
        {
          ...baseExpect,
          ...feSubtotal,
          items: [LATIN_ITEM],
          absentItems: [PERSIAN_ITEM],
          truncationMarker: true,
        },
        warn,
      );
      warn(
        warnings.some((w) => (w.message ?? '').includes('Persian/Arabic')),
        `webusb/${variant}/${paperWidth}: skip produced explicit Persian/Arabic warning`,
      );
      warn(
        !warnings.some(
          (w) =>
            (w.message ?? '').includes('unsupported characters') &&
            (w.text ?? '').includes('Extra Long'),
        ),
        `webusb/${variant}/${paperWidth}: ASCII-truncated long-name row does not create a false unsupported-chars warning`,
      );
    }
  }

  section('WebUSB reprint banner');
  {
    const bytes = fe.receiptEncoder.buildClassicReceiptBytes(
      fullBill as any,
      tenant as any,
      { paperWidth: 80, isReprint: true },
      [],
    );
    expectContent(
      'webusb/classic/reprint',
      new TextDecoder().decode(bytes),
      {
        ...baseExpect,
        subtotal: 1220,
        items: [LATIN_ITEM],
        absentItems: [PERSIAN_ITEM],
        truncationMarker: true,
        reprint: true,
      },
      warn,
    );
  }

  // ------------------------------------------------------------------
  // 2a. Column parity at the same width — the comparison this harness
  // previously could not make. Sections 1 and 2 ran each path at its own
  // widths, so the two were never rendered at the same column budget and
  // nothing compared their geometry. Each rung the paths share is now
  // rendered through both and measured from the emitted bytes: the
  // full-width rule in the output states the budget the path actually laid
  // out for. Rungs only one path can reach are reported, not skipped.
  // ------------------------------------------------------------------
  section('Column parity at the same width');
  for (const template of ['classic', 'compact'] as const) {
    for (const cols of WIDTH_LADDER) {
      const backend = measureEscPos(
        formatReceipt(order, bill, business, template, cols, false, false, undefined, []),
      );
      const paperWidth = FRONTEND_PAPER_BY_COLUMNS.get(cols);
      if (paperWidth === undefined) {
        console.log(
          `  ladder ${template} @ ${cols} cols: frontend has no paper size that reaches this width`,
        );
        warn(
          true,
          `column-parity/${template}/${cols}: backend-only rung reported, no frontend paper size reaches this width`,
        );
        continue;
      }
      const frontend = measureEscPos(
        template === 'classic'
          ? fe.receiptEncoder.buildClassicReceiptBytes(
              fullBill as any,
              tenant as any,
              { paperWidth },
              [] as any,
            )
          : fe.receiptEncoder.buildCompactReceiptBytes(
              fullBill as any,
              tenant as any,
              { paperWidth },
              [] as any,
            ),
      );
      console.log(
        `  ladder ${template} @ ${cols} cols: backend rendered ${backend.measuredRuleWidths.join('/')} cells, ` +
          `frontend rendered ${frontend.measuredRuleWidths.join('/')} cells`,
      );
      warn(
        backend.measuredRuleWidths.join(',') === String(cols),
        `column-parity/${template}/${cols}: backend renders the width it was driven at`,
      );
      warn(
        frontend.measuredRuleWidths.join(',') === String(cols),
        `column-parity/${template}/${cols}: frontend renders the width its ${paperWidth}mm paper size maps to`,
      );
      warn(
        backend.measuredRuleWidths.join(',') === frontend.measuredRuleWidths.join(','),
        `column-parity/${template}/${cols}: both paths render the same number of columns at the same width`,
      );
      warn(
        backend.maxFontACells <= cols && frontend.maxFontACells <= cols,
        `column-parity/${template}/${cols}: no font-A line overflows the shared width on either path`,
      );
    }
  }

  // ------------------------------------------------------------------
  // 2b. Financial parity — backend normalization must match the proven
  // frontend add-on extension (`price × addonQty × itemQty`) and retain
  // existing charge totals.
  // ------------------------------------------------------------------
  section('Add-on quantity and charge parity');
  {
    const quantityOrder = {
      order_number: 'ORD-FINANCIAL-PARITY',
      created_at: '2026-08-21 18:42:00',
      items: [
        {
          product_name: 'Tea',
          quantity: 2,
          unit_price: 10,
          total: 20,
          addons: [
            { name: 'Extra shot', price: 5, quantity: 3 },
            { name: 'Vanilla syrup', price: 2, quantity: 2 },
          ],
        },
      ],
    };
    const quantityBill = {
      bill_number: 'INV-FINANCIAL-PARITY',
      subtotal: 50,
      discount_amount: 0,
      tax_amount: 0,
      service_charge: 7,
      delivery_charge: 8,
      packaging_charge: 9,
      total: 74,
      payment_details: [{ method: 'cash', amount: 74 }],
      order: quantityOrder,
    };
    const quantityBusiness = { ...business, name: 'Flo Parity Cafe' };
    const backendOutputs = ['classic', 'compact'].map((template) =>
      escPosToText(
        formatReceipt(
          quantityOrder,
          quantityBill,
          quantityBusiness,
          template,
          48,
          true,
          false,
          'full',
          [],
        ),
      ),
    );
    const frontendText = new TextDecoder().decode(
      fe.receiptEncoder.buildClassicReceiptBytes(
        quantityBill as any,
        { ...tenant, business_name: 'Flo Parity Cafe' } as any,
        { paperWidth: 80, useUnicode: true },
        [],
      ),
    );
    const browserHtml = fe.webPrint.generateBillHtml(
      quantityBill as any,
      { ...tenant, business_name: 'Flo Parity Cafe' } as any,
      { paperSize: 'thermal80', businessName: 'Flo Parity Cafe' },
    );

    for (const [renderer, text] of [
      ['backend/classic', backendOutputs[0]],
      ['backend/compact', backendOutputs[1]],
      ['frontend/webusb/classic', frontendText],
    ] as const) {
      const addonRow = contentRows(text).find((row) => /Extra shot/.test(row));
      warn(
        addonRow != null && digitsOf(addonRow).includes('3000'),
        `${renderer}: addon 5 × 3 × 2 renders 30.00`,
      );
      const secondAddonRow = contentRows(text).find((row) => /Vanilla syrup/.test(row));
      warn(
        secondAddonRow != null && digitsOf(secondAddonRow).includes('800'),
        `${renderer}: second addon extension renders 8.00`,
      );
      for (const [label, amount] of [
        ['Service Charge', '700'],
        ['Delivery', '800'],
        ['Packaging', '900'],
      ] as const) {
        const chargeRow = contentRows(text).find((row) => row.includes(label));
        warn(
          chargeRow != null && digitsOf(chargeRow).includes(amount),
          `${renderer}: ${label} charge renders its persisted amount`,
        );
      }
    }
    warn(
      browserHtml.includes('Extra shot') && browserHtml.includes('×3'),
      'browser: addon quantity remains visible',
    );
    for (const [label, amount] of [
      ['Service Charge', '700'],
      ['Delivery Charge', '800'],
      ['Packaging', '900'],
    ] as const) {
      const chargeRow = contentRows(browserHtml).find((row) => row.includes(label));
      warn(
        chargeRow != null && digitsOf(chargeRow).includes(amount),
        `browser: ${label} charge renders its persisted amount`,
      );
    }

    const zeroChargeBill = {
      ...quantityBill,
      service_charge: 0,
      delivery_charge: 0,
      packaging_charge: 0,
      total: 50,
    };
    for (const [renderer, build] of [
      ['frontend/webusb/classic', fe.receiptEncoder.buildClassicReceiptBytes],
      ['frontend/webusb/compact', fe.receiptEncoder.buildCompactReceiptBytes],
    ] as const) {
      const zeroText = new TextDecoder().decode(
        build(
          zeroChargeBill as any,
          { ...tenant, business_name: 'Flo Parity Cafe' } as any,
          { paperWidth: 80, useUnicode: true },
          [],
        ),
      );
      const zeroRows = zeroText.split(/\r?\n/);
      warn(
        !zeroRows.some(
          (row) =>
            row.includes('Service Charge') || row.includes('Delivery') || row.includes('Packaging'),
        ),
        `${renderer}: zero charges do not create rows`,
      );
    }

    let malformedPrintSucceeded = true;
    for (const addons of [
      [null, 'legacy-addon', { name: 'Safe extra', price: 4, quantity: 2 }],
      'legacy-addon',
      { legacy: true },
    ]) {
      const malformedBill = {
        ...quantityBill,
        order: {
          ...quantityOrder,
          items: [{ ...quantityOrder.items[0], addons }],
        },
      };
      try {
        fe.receiptEncoder.buildClassicReceiptBytes(
          malformedBill as any,
          { ...tenant, business_name: 'Flo Parity Cafe' } as any,
          { paperWidth: 80 },
          [],
        );
        fe.receiptEncoder.buildCompactReceiptBytes(
          malformedBill as any,
          { ...tenant, business_name: 'Flo Parity Cafe' } as any,
          { paperWidth: 80 },
          [],
        );
        fe.webPrint.generateBillHtml(
          malformedBill as any,
          { ...tenant, business_name: 'Flo Parity Cafe' } as any,
          { paperSize: 'thermal80' },
        );
      } catch {
        malformedPrintSucceeded = false;
      }
    }
    warn(
      malformedPrintSucceeded,
      'frontend: malformed add-on containers and entries do not crash printing',
    );
  }

  // ------------------------------------------------------------------
  // 2c. Loyalty semantic parity — classic receipt surfaces expose the same
  // earned-points content; compact remains intentionally loyalty-free.
  // ------------------------------------------------------------------
  section('Classic receipt loyalty content parity');
  {
    const loyaltyBill = { ...bill, points_earned: 14, points_redeemed: 5, points_balance: 30 };
    const loyaltyBusiness = {
      ...business,
      points_earned: 14,
      points_redeemed: 5,
      points_balance: 30,
    };
    const backendText = escPosToText(
      formatReceipt(
        order,
        loyaltyBill,
        loyaltyBusiness,
        'classic',
        48,
        true,
        false,
        'full',
        [],
        false,
        'en',
      ),
    );
    const webUsbText = new TextDecoder().decode(
      fe.receiptEncoder.buildClassicReceiptBytes(
        loyaltyBill as any,
        tenant as any,
        { paperWidth: 80, useUnicode: true, languages: ['en'] },
        [],
      ),
    );
    const browserHtml = fe.webPrint.generateBillHtml(loyaltyBill as any, tenant as any, {
      paperSize: 'thermal80',
      businessName: business.name,
      languages: ['en'],
    });
    const earnedLabel = printLabel('en', 'print.pointsEarned');
    for (const [renderer, text] of [
      ['backend', backendText],
      ['webusb', webUsbText],
      ['browser', browserHtml],
    ] as const) {
      const semantic = normalizeSemanticContent(text);
      warn(
        semantic.includes(earnedLabel.toLowerCase()) && semantic.includes('14'),
        `${renderer}: loyalty earned-points line`,
      );
      warn(
        semantic.includes(printLabel('en', 'print.pointsRedeemed').toLowerCase()) &&
          semantic.includes('5'),
        `${renderer}: loyalty redeemed-points line`,
      );
      warn(
        semantic.includes(printLabel('en', 'print.pointsBalance').toLowerCase()) &&
          semantic.includes('30'),
        `${renderer}: loyalty balance line`,
      );
    }
  }

  // ------------------------------------------------------------------
  // 2d. Cash tendered & change parity (#770) — every supported normal
  // receipt path prints the same tendered/change rows; exact and legacy
  // payments without the optional fields keep their existing output.
  // ------------------------------------------------------------------
  section('Cash tendered and change rows');
  {
    const tenderedLabel = printLabel('en', 'receipt.cashReceived');
    const changeLabel = printLabel('en', 'pos.changeReturned');
    const renderBill = (fixture: any): Array<[string, string]> => [
      [
        'backend/classic',
        escPosToText(
          formatReceipt(
            order,
            fixture,
            business,
            'classic',
            42,
            true,
            false,
            'full',
            [],
            false,
            'en',
          ),
        ),
      ],
      [
        'backend/compact',
        escPosToText(
          formatReceipt(
            order,
            fixture,
            business,
            'compact',
            42,
            true,
            false,
            'full',
            [],
            false,
            'en',
          ),
        ),
      ],
      [
        'webusb/classic',
        new TextDecoder().decode(
          fe.receiptEncoder.buildClassicReceiptBytes(
            fixture,
            tenant as any,
            { paperWidth: 80, useUnicode: true, languages: ['en'] },
            [],
          ),
        ),
      ],
      [
        'webusb/compact',
        new TextDecoder().decode(
          fe.receiptEncoder.buildCompactReceiptBytes(
            fixture,
            tenant as any,
            { paperWidth: 80, useUnicode: true, languages: ['en'] },
            [],
          ),
        ),
      ],
      [
        'browser/html',
        fe.webPrint.generateBillHtml(fixture, tenant as any, {
          paperSize: 'thermal80',
          businessName: business.name,
          languages: ['en'],
        }),
      ],
    ];
    const expectCashRows = (text: string, renderer: string): void => {
      const rows = contentRows(text);
      const appliedRow = rows.find((row) => /\bcash\b/i.test(row) && !row.includes(tenderedLabel));
      const tenderedRow = rows.find((row) => row.includes(tenderedLabel));
      const changeRow = rows.find((row) => row.includes(changeLabel));
      warn(
        appliedRow != null && digitsOf(appliedRow).includes('150'),
        `${renderer}: applied cash 150 keeps its own row`,
      );
      warn(
        tenderedRow != null && digitsOf(tenderedRow).includes('200'),
        `${renderer}: ${tenderedLabel} 200 row`,
      );
      warn(
        changeRow != null && digitsOf(changeRow).includes('50'),
        `${renderer}: ${changeLabel} 50 row`,
      );
      warn(
        appliedRow != null &&
          tenderedRow != null &&
          changeRow != null &&
          rows.indexOf(appliedRow) < rows.indexOf(tenderedRow) &&
          rows.indexOf(tenderedRow) < rows.indexOf(changeRow),
        `${renderer}: applied, cash-received, and change rows keep their order`,
      );
    };

    const overpaidBill = {
      ...bill,
      bill_number: 'INV-PAY-150',
      subtotal: 150,
      discount_amount: 0,
      tax_amount: 0,
      delivery_charge: 0,
      packaging_charge: 0,
      total: 150,
      payment_details: [{ method: 'cash', amount: 150, tendered_amount: 200, change_amount: 50 }],
    };
    for (const [renderer, text] of renderBill(overpaidBill)) {
      expectCashRows(text, renderer);
    }

    const fePayments = fe.printDocument.buildBillPrintData(overpaidBill).bill.payments;
    warn(
      fePayments.length === 1 &&
        fePayments[0].amount === 150 &&
        fePayments[0].tendered === 200 &&
        fePayments[0].change === 50,
      'frontend normalizer preserves tendered/change',
    );

    const splitBill = {
      ...overpaidBill,
      bill_number: 'INV-PAY-SPLIT-150',
      payment_details: [
        { method: 'cash', amount: 60, tendered_amount: 80, change_amount: 20 },
        { method: 'card', amount: 70, tendered_amount: 100, change_amount: 30 },
        { method: 'cash', amount: 20, tendered_amount: 20, change_amount: 0 },
      ],
    };
    for (const [renderer, text] of renderBill(splitBill)) {
      const rows = contentRows(text);
      const tenderedRows = rows.filter((row) => row.includes(tenderedLabel));
      const changeRows = rows.filter((row) => row.includes(changeLabel));
      const cashRows = rows.filter((row) => /\bcash\b/i.test(row) && !row.includes(tenderedLabel));
      const cardRow = rows.find((row) => /\bcard\b/i.test(row));
      warn(
        tenderedRows.length === 1 && digitsOf(tenderedRows[0]).includes('80'),
        `${renderer}: split payment keeps one cash-received row`,
      );
      warn(
        changeRows.length === 1 && digitsOf(changeRows[0]).includes('20'),
        `${renderer}: split payment keeps one change row`,
      );
      warn(
        cashRows.length === 2 &&
          digitsOf(cashRows[0]).includes('60') &&
          digitsOf(cashRows[1]).includes('20'),
        `${renderer}: split cash payments keep applied amounts and order`,
      );
      warn(
        cardRow != null && digitsOf(cardRow).includes('70'),
        `${renderer}: split non-cash payment keeps its applied amount`,
      );
      warn(
        rows.indexOf(cashRows[0]) < rows.indexOf(tenderedRows[0]) &&
          rows.indexOf(tenderedRows[0]) < rows.indexOf(changeRows[0]) &&
          rows.indexOf(changeRows[0]) < rows.indexOf(cardRow!) &&
          rows.indexOf(cardRow!) < rows.indexOf(cashRows[1]),
        `${renderer}: split cash, tender, change, card, and exact-cash rows keep payment order`,
      );
    }

    const merchantFixture = validateMerchantTemplate(
      JSON.parse(
        fs.readFileSync(
          path.join(__dirname, 'fixtures/merchant-templates/golden-receipt-v1.json'),
          'utf8',
        ),
      ),
    );
    if (!merchantFixture.ok) {
      warn(false, `cash tender merchant fixture validates: ${merchantFixture.errors.join('; ')}`);
    } else {
      const context = buildBillPrintContext({ columns: 42, language: 'en', business });
      const merchantDocument = applyMerchantTemplate(
        buildBillDocument(buildBillPrintData(order, overpaidBill, business, false), context),
        merchantFixture.payload,
      );
      const merchantText = escPosToText(
        buildEscPos(
          renderBillDocumentToClassicLines(merchantDocument, {
            columns: 42,
            language: 'en',
            locale: context.locale,
            currency: context.currency,
            currencySymbol: context.currencySymbol,
            trimDecimals: context.trimDecimals,
            useUnicode: true,
            arabicShaping: false,
            cutMode: 'full',
          }),
          true,
        ),
      );
      expectCashRows(merchantText, 'merchant/classic');
    }

    const exactBill = {
      ...overpaidBill,
      payment_details: [{ method: 'cash', amount: 150, tendered_amount: 150, change_amount: 0 }],
    };
    for (const [renderer, text] of renderBill(exactBill)) {
      const normalized = normalizeSemanticContent(text);
      warn(
        !normalized.includes(normalizeSemanticContent(tenderedLabel)) &&
          !normalized.includes(normalizeSemanticContent(changeLabel)),
        `${renderer}: exact cash prints no tendered/change row`,
      );
    }

    // The shared fixture carries legacy payments without the optional fields.
    for (const [renderer, text] of renderBill(bill)) {
      const normalized = normalizeSemanticContent(text);
      warn(
        !normalized.includes(normalizeSemanticContent(tenderedLabel)) &&
          !normalized.includes(normalizeSemanticContent(changeLabel)),
        `${renderer}: legacy payments print no tendered/change row`,
      );
    }
  }

  // ------------------------------------------------------------------
  // 2e. Delivery customer details — every receipt path prints the order's
  //     delivery address under one heading that names the block as the
  //     customer's, and prints nothing extra when there is no address.
  // ------------------------------------------------------------------
  section('Delivery customer details across receipt paths');
  {
    const ADDRESS = 'Flat 4B, 123A-Anecacuilco 04330, Colonia Naucalpan';
    const HEADING = printLabel('en', 'print.customerDetails');
    const ADDRESS_LABEL = printLabel('en', 'print.deliverySlip.address');
    // Short enough that no path wraps it, so one substring probe covers all of them.
    const SHORT_ADDRESS = '12 Marine Road';
    const deliveryFixtures = (deliveryAddress: string) => {
      const deliveryOrder = { ...order, type: 'delivery', delivery_address: deliveryAddress };
      return { deliveryOrder, deliveryBill: { ...bill, order: deliveryOrder } };
    };
    const renderAll = (deliveryAddress: string): Array<[string, string]> => {
      const { deliveryOrder, deliveryBill } = deliveryFixtures(deliveryAddress);
      const fixture = {
        ...deliveryBill,
        order: { ...deliveryOrder, customer: { name: 'Asha Kumar', phone: '+91 98765 43210' } },
      };
      return [
        [
          'backend/classic',
          escPosToText(
            formatReceipt(
              deliveryOrder,
              fixture,
              { ...business, customer_name: 'Asha Kumar', customer_phone: '+91 98765 43210' },
              'classic',
              42,
              true,
              false,
              'full',
              [],
              false,
              'en',
            ),
          ),
        ],
        [
          'backend/compact',
          escPosToText(
            formatReceipt(
              deliveryOrder,
              fixture,
              { ...business, customer_name: 'Asha Kumar', customer_phone: '+91 98765 43210' },
              'compact',
              42,
              true,
              false,
              'full',
              [],
              false,
              'en',
            ),
          ),
        ],
        [
          'webusb/classic',
          new TextDecoder().decode(
            fe.receiptEncoder.buildClassicReceiptBytes(
              fixture,
              tenant as any,
              { paperWidth: 80, useUnicode: true, languages: ['en'] },
              [],
            ),
          ),
        ],
        [
          'webusb/compact',
          new TextDecoder().decode(
            fe.receiptEncoder.buildCompactReceiptBytes(
              fixture,
              tenant as any,
              { paperWidth: 80, useUnicode: true, languages: ['en'] },
              [],
            ),
          ),
        ],
        [
          'browser/html',
          fe.webPrint.generateBillHtml(fixture, tenant as any, {
            paperSize: 'thermal80',
            businessName: business.name,
            address: business.address,
            showCustomerName: true,
            showCustomerPhone: true,
            languages: ['en'],
          }),
        ],
        [
          'tax-bill',
          new TextDecoder().decode(
            fe.taxBillEncoder.buildTaxBillBytes(
              fixture,
              tenant as any,
              { paperWidth: 80, rawEscPos: true, language: 'en' } as any,
            ),
          ),
        ],
      ];
    };

    for (const [renderer, text] of renderAll(SHORT_ADDRESS)) {
      const normalized = normalizeSemanticContent(text);
      warn(
        normalized.includes(normalizeSemanticContent(SHORT_ADDRESS)),
        `${renderer}: prints the order delivery address`,
      );
      warn(
        normalized.includes(normalizeSemanticContent(HEADING)),
        `${renderer}: prints the customer-details heading`,
      );
      warn(
        normalized.includes(normalizeSemanticContent(ADDRESS_LABEL)),
        `${renderer}: labels the address line`,
      );
      warn(
        normalized.includes(normalizeSemanticContent('Asha Kumar')),
        `${renderer}: keeps the customer name in the block`,
      );
    }

    // Two addresses on one receipt: the store address and the customer's must
    // never read as two business addresses, so the heading has to be there.
    {
      const { deliveryOrder, deliveryBill } = deliveryFixtures(SHORT_ADDRESS);
      const classic = escPosToText(
        formatReceipt(
          deliveryOrder,
          deliveryBill,
          { ...business, customer_name: 'Asha Kumar' },
          'classic',
          42,
          true,
          false,
          'full',
          [],
          false,
          'en',
        ),
      );
      const headingAt = classic.indexOf(HEADING);
      const storeAt = classic.indexOf(business.address);
      warn(
        headingAt > 0 && storeAt > headingAt,
        'backend/classic: the customer block is headed and precedes the store address',
      );
    }

    // A shaped printer writes raw bytes and never wraps on its own, so a long
    // address has to arrive as rows rather than as one ellipsised row.
    {
      const LONG_ADDRESS = `${SHORT_ADDRESS}, Naucalpan de Juarez, Estado de Mexico 05370`;
      const { deliveryOrder, deliveryBill } = deliveryFixtures(LONG_ADDRESS);
      const fixture = {
        ...deliveryBill,
        order: { ...deliveryOrder, customer: { name: 'Asha Kumar', phone: '+91 98765 43210' } },
      };
      const shaped = {
        paperWidth: 58 as const,
        useUnicode: true,
        arabicShaping: true,
        languages: ['en'],
      };
      for (const [renderer, text] of [
        [
          'webusb/classic',
          new TextDecoder().decode(
            fe.receiptEncoder.buildClassicReceiptBytes(fixture, tenant as any, shaped, []),
          ),
        ],
        [
          'webusb/compact',
          new TextDecoder().decode(
            fe.receiptEncoder.buildCompactReceiptBytes(fixture, tenant as any, shaped, []),
          ),
        ],
      ] as const) {
        const addressRows = contentRows(text).filter(
          (row) =>
            row.includes(ADDRESS_LABEL) ||
            row.includes('Naucalpan de Juarez') ||
            row.includes('Estado de Mexico 05370'),
        );
        warn(
          addressRows.join(' ').replace(/\s+/g, ' ').includes(LONG_ADDRESS),
          `${renderer}: a shaped printer still receives the whole address, wrapped not cut`,
        );
      }
      const wrapRows = fe.warnings.wrapPrinterText(`${ADDRESS_LABEL}: ${LONG_ADDRESS}`, 32);
      warn(
        wrapRows.length > 1,
        'wrapPrinterText splits a long address across rows at the column budget',
      );
      warn(
        wrapRows.every((row) => row.length <= 32),
        'every wrapped row fits the column budget',
      );
      warn(
        wrapRows.join(' ') === `${ADDRESS_LABEL}: ${LONG_ADDRESS}`,
        'wrapping loses none of the address text',
      );
    }

    // A full-width script costs two cells a character, so a character count
    // lets a Japanese, Chinese, Korean or Thai line run to double the width.
    {
      const cases: Array<[string, string]> = [
        ['32 full-width characters', '漢'.repeat(32)],
        ['mixed ASCII and full-width', `Delivery 住所 Tokyo ${'KT'.repeat(20)}`],
        ['Thai with no spaces', 'กรุงเทพมหานคร'.repeat(4)],
      ];
      for (const [label, text] of cases) {
        const rows = fe.warnings.wrapPrinterText(text, 32);
        warn(
          displayCellWidth(text) > 32,
          `width: ${label} really is wider than 32 cells (${displayCellWidth(text)})`,
        );
        warn(rows.length > 1, `width: ${label} is split into more than one row`);
        warn(
          rows.every((row) => displayCellWidth(row) <= 32),
          `width: no row of ${label} exceeds 32 display cells (widest ${Math.max(...rows.map(displayCellWidth))})`,
        );
      }

      // The centring path is Arabic-shaping-safe only, so a CJK name never
      // reaches it; drive it directly and pin the pad it derives.
      const emitted: string[] = [];
      const centringEnc = {
        text: (value: string) => centringEnc,
        raw: (data: Uint8Array) => {
          emitted.push(new TextDecoder().decode(data));
          return centringEnc;
        },
        align: () => centringEnc,
      };
      const centered = 'مقهى شارع';
      fe.warnings.safePrinterText(
        centringEnc as any,
        centered,
        undefined,
        false,
        true,
        32,
        undefined,
        'ar',
      );
      const pad = emitted[0]?.length - emitted[0]?.trimStart().length;
      warn(
        pad === Math.floor((32 - displayCellWidth(centered)) / 2),
        `width: centring pads from displayCellWidth, not a character count (${pad} cells)`,
      );
    }

    // Absent: nothing about the delivery section may leak into an in-store receipt.
    for (const [renderer, text] of renderAll('')) {
      const normalized = normalizeSemanticContent(text);
      warn(
        !normalized.includes(normalizeSemanticContent(HEADING)),
        `${renderer}: no customer-details heading without an address`,
      );
      warn(
        !normalized.includes(normalizeSemanticContent(ADDRESS_LABEL)),
        `${renderer}: no address label without an address`,
      );
    }
  }

  // ------------------------------------------------------------------
  // 3. Browser HTML — full Unicode path (Persian MUST be present here)
  // ------------------------------------------------------------------
  for (const paperSize of ['thermal58', 'thermal80'] as const) {
    section(`Browser HTML @ ${paperSize}`);
    const html = fe.webPrint.generateBillHtml(fullBill as any, tenant as any, {
      paperSize,
      address: business.address,
      phone: business.phone,
      businessName: business.name,
      taxRegistrationNumber: business.taxRegistrationNumber,
      includeTaxId: true,
      showBusinessName: true,
      showCustomerName: true,
      showCustomerPhone: true,
      showTableNumber: true,
    });
    expectContent(
      `html/${paperSize}`,
      html,
      {
        ...baseExpect,
        subtotal: 1220,
        truncationMarker: false,
        items: [LATIN_ITEM, LONG_ITEM, PERSIAN_ITEM],
      },
      warn,
    );
    warn(html.includes('<table'), `html/${paperSize}: structured markup present`);
  }

  section('Browser HTML reprint banner');
  {
    const html = fe.webPrint.generateBillHtml(fullBill as any, tenant as any, {
      paperSize: 'thermal80',
      businessName: business.name,
      isReprint: true,
    });
    expectContent(
      'html/reprint',
      html,
      {
        ...baseExpect,
        subtotal: 1220,
        truncationMarker: false,
        items: [LATIN_ITEM, LONG_ITEM, PERSIAN_ITEM],
        reprint: true,
        reprintStyle: 'html',
      },
      warn,
    );
  }

  section('Browser HTML uses semantic catalog labels and fallback');
  {
    const html = fe.webPrint.generateBillHtml(fullBill as any, tenant as any, {
      paperSize: 'thermal80',
      businessName: business.name,
      address: business.address,
      phone: business.phone,
      showCustomerName: true,
      showCustomerPhone: true,
      showTableNumber: true,
    });
    for (const [concept, expected] of [
      ['receipt.billNumber', 'Bill #'],
      ['receipt.date', 'Date'],
      ['pos.tableLabel', 'Table'],
      ['pos.customer', 'Customer'],
      ['print.numberShort', 'Customer No'],
      ['receipt.item', 'Item'],
      ['receipt.qty', 'Qty'],
      ['receipt.rate', 'Rate'],
      ['receipt.amount', 'Amount'],
      ['pos.subtotal', 'Subtotal'],
      ['pos.discount', 'Discount'],
      ['pos.packaging', 'Packaging'],
      ['receipt.grandTotal', 'Grand Total'],
      ['receipt.payments', 'Payments'],
      ['pos.methodCash', 'Cash'],
      ['pos.methodCard', 'Card'],
      ['receipt.thankYou', 'Thank you for your visit!'],
    ] as const) {
      warn(html.includes(expected), `browser semantic label ${concept} renders as ${expected}`);
    }
    const fallback = fe.webPrint.generateBillHtml(fullBill as any, tenant as any, {
      languages: ['unknown-language'] as any,
    });
    warn(
      fallback.includes('<strong>Grand Total</strong>') && !fallback.includes('receipt.grandTotal'),
      'browser unknown language uses English catalog fallback without leaking a key',
    );
  }

  // ------------------------------------------------------------------
  // 4. PrintDocument pipeline vs LEGACY ORACLE (#443): every migrated
  //    backend surface (classic, compact, KOT) must reproduce its frozen
  //    pre-migration output BYTE FOR BYTE at every tested width, including
  //    Persian-item skip rules and reprint banners.
  // ------------------------------------------------------------------
  const kotOrder = {
    order_number: order.order_number,
    created_at: order.created_at,
    table: { name: '4' },
  };
  const typedKotOrder = { ...kotOrder, type: 'dine_in' };

  section('PrintDocument vs legacy classic');
  for (const cols of [32, 42, 48]) {
    for (const isReprint of [false, true] as const) {
      const label = `document/${cols}${isReprint ? '/reprint' : ''}`;
      section(label);
      const legacyWarnings: Warnings = [];
      const legacyText = escPosToText(
        formatClassicReceiptLegacy(
          order,
          bill,
          business,
          cols,
          false,
          isReprint,
          'full',
          legacyWarnings,
          false,
          'en',
        ),
      );
      const docResult = renderClassicReceiptViaDocument(order, bill, business, {
        columns: cols,
        language: 'en',
        isReprint,
        useUnicode: false,
        arabicShaping: false,
        cutMode: 'full' as const,
      });
      const docText = escPosToText(docResult.data);
      warn(legacyText === docText, `${label}: identical output to legacy classic`);
      const withSubtotal = { subtotal: 1220 };
      expectContent(
        label,
        docText,
        {
          ...baseExpect,
          ...withSubtotal,
          absentItems: [PERSIAN_ITEM],
          ...(isReprint ? { reprint: true } : {}),
        },
        warn,
      );
      warn(
        docResult.document.version === 1 && docResult.document.blocks.length > 0,
        `${label}: PrintDocument v1 with blocks`,
      );
    }
  }

  section('PrintDocument vs legacy compact');
  for (const cols of [32, 42, 48]) {
    for (const isReprint of [false, true] as const) {
      const label = `compact-document/${cols}${isReprint ? '/reprint' : ''}`;
      section(label);
      const legacyWarnings: Warnings = [];
      const legacyBuf = formatCompactReceiptLegacy(
        order,
        bill,
        business,
        cols,
        false,
        isReprint,
        'full',
        legacyWarnings,
        false,
        'en',
      );
      // Production entry point: formatReceipt('compact') is document-driven
      // since #443, so this compares the migrated pipeline against the oracle.
      const migratedBuf = formatReceipt(
        order,
        bill,
        business,
        'compact',
        cols,
        false,
        isReprint,
        'full',
        [],
        false,
        'en',
      );
      warn(legacyBuf.equals(migratedBuf), `${label}: byte-identical output to legacy compact`);
      expectContent(
        label,
        escPosToText(migratedBuf),
        {
          ...baseExpect,
          absentItems: [PERSIAN_ITEM],
          ...(isReprint ? { reprint: true } : {}),
        },
        warn,
      );
    }
  }

  section('PrintDocument vs legacy KOT');
  for (const cols of [32, 42, 48]) {
    const label = `kot-document/${cols}`;
    section(label);
    const migratedBuf = formatKOT(
      kotOrder,
      fullOrder.items,
      'Main Kitchen',
      cols,
      false,
      'full',
      'en-US',
      { timeZone: 'Asia/Kolkata' },
      [],
      false,
      'en',
    );
    const kotText = escPosToText(migratedBuf);
    warn(kotText.includes('Main Kitchen'), `${label}: station block rendered`);
    warn(
      kotText.includes('Order #ORD-PARITY-001'),
      `${label}: shared order-number format rendered`,
    );
    warn(kotText.includes('2x  Espresso Doppio'), `${label}: item rows with quantity prefix`);
    warn(kotText.includes('+ Oat milk'), `${label}: addon lines rendered`);
    warn(kotText.includes('>> Less sugar'), `${label}: instruction lines rendered`);
    if (cols >= 42)
      warn(
        !kotText.includes(PERSIAN_ITEM),
        `${label}: unsupported-script item skipped with warning only`,
      );
  }
  const typedKotText = escPosToText(
    formatKOT(
      typedKotOrder,
      fullOrder.items,
      'Main Kitchen',
      42,
      false,
      'full',
      'en-US',
      { timeZone: 'Asia/Kolkata' },
      [],
      false,
      'en',
    ),
  );
  warn(
    typedKotText.includes('Type: Dine in'),
    'kot-document/order-type: localized order type rendered when present',
  );

  // ------------------------------------------------------------------
  // 5. Receipt/KOT language routing (#443): fa/es/fr tenants get localized
  //    labels end-to-end through the resolved policy; the KOT kitchen
  //    policy resolves independently of the receipt language.
  // ------------------------------------------------------------------
  section('Localized receipt labels end-to-end');
  for (const language of ['fa', 'es', 'fr'] as const) {
    for (const template of ['classic', 'compact'] as const) {
      const label = `${template}/${language}`;
      const warnings: Warnings = [];
      // Shaping-capable profile: localized label text may actually print.
      const text = escPosToText(
        formatReceipt(
          order,
          bill,
          business,
          template,
          42,
          false,
          false,
          'full',
          warnings,
          true,
          language,
        ),
      );
      const totalLabel = printLabel(language, 'print.grandTotal');
      if (language === 'fr') {
        warn(
          text.length === 0,
          `${label}: unsupported accented financial labels refuse before transport`,
        );
        warn(
          warnings.some((warning) => warning.kind === 'financial'),
          `${label}: refusal identifies the accented financial label`,
        );
        continue;
      }
      warn(text.includes(totalLabel), `${label}: grand-total label localized (${totalLabel})`);
      const subtotalLabel = printLabel(language, 'pos.subtotal');
      warn(text.includes(subtotalLabel), `${label}: subtotal label localized (${subtotalLabel})`);
    }
  }

  section('KOT language policy independence');
  {
    // Store language fa + inherit KOT policy → kitchen tickets follow the store.
    const inherited = resolveKotLanguage(
      { primary: { mode: 'inherit' }, additional: [] as const },
      'fa',
    );
    warn(inherited === 'fa', 'KOT inherit policy follows the store language');
    // Fixed kitchen policy overrides the store language independently.
    const fixedEn = resolveKotLanguage(
      { primary: { mode: 'fixed', language: 'en' }, additional: [] as const },
      'fa',
    );
    warn(fixedEn === 'en', 'KOT fixed policy overrides the store language');
    // Receipt policy with an additional language resolves primary first.
    const receiptLangs = resolveReceiptLanguages(
      { primary: { mode: 'inherit' }, additional: ['es'] as const },
      'fa',
    );
    warn(
      receiptLangs[0] === 'fa' && receiptLangs[1] === 'es',
      'receipt policy resolves primary + additional',
    );
    // A fixed-en KOT ticket stays English even for a fa store (#443).
    const kotTextEn = escPosToText(
      formatKOT(
        kotOrder,
        fullOrder.items,
        'Main Kitchen',
        42,
        false,
        'full',
        'en-US',
        undefined,
        [],
        false,
        fixedEn,
      ),
    );
    warn(kotTextEn.includes('Time:'), 'fixed-en KOT ticket renders English time label');
  }

  // ------------------------------------------------------------------
  // 6. Merchant-template mode (#447): a semantic merchant template is
  //    applied at the PrintDocument layer, so the same template must
  //    render byte-identically through every document-driven renderer.
  //    The golden fixture (all blocks visible, canonical order) must be
  //    an identity transform on the rendered bytes.
  // ------------------------------------------------------------------
  section('Merchant-template mode (golden fixture = identity)');
  {
    const fixturePath = path.join(__dirname, 'fixtures/merchant-templates/golden-receipt-v1.json');
    const validation = validateMerchantTemplate(JSON.parse(fs.readFileSync(fixturePath, 'utf8')));
    if (!validation.ok) {
      warn(false, `golden merchant fixture validates: ${validation.errors.join('; ')}`);
    } else {
      for (const cols of [32, 42, 48]) {
        const printData = buildBillPrintData(order, bill, business, false);
        const printContext = buildBillPrintContext({ columns: cols, language: 'en', business });
        const baseDocument = buildBillDocument(printData, printContext);
        const merchantDocument = applyMerchantTemplate(baseDocument, validation.payload);
        warn(
          JSON.stringify(merchantDocument.blocks) === JSON.stringify(baseDocument.blocks),
          `merchant/${cols}: canonical all-blocks template is an identity on blocks`,
        );
        const classicOptions = {
          columns: cols,
          language: printContext.languages[0],
          locale: printContext.locale,
          ...(printContext.timezone !== undefined ? { timezone: printContext.timezone } : {}),
          currencySymbol: printContext.currencySymbol,
          trimDecimals: printContext.trimDecimals,
          useUnicode: false,
          arabicShaping: false,
          cutMode: 'full' as const,
        };
        const classicBytes = buildEscPos(
          renderBillDocumentToClassicLines(baseDocument, classicOptions),
          false,
          { cutMode: 'full' as const, arabicShaping: false, columns: cols },
          [],
        );
        const merchantBytes = buildEscPos(
          renderBillDocumentToClassicLines(merchantDocument, classicOptions),
          false,
          { cutMode: 'full' as const, arabicShaping: false, columns: cols },
          [],
        );
        warn(
          Buffer.compare(classicBytes, merchantBytes) === 0,
          `merchant/${cols}: identical bytes across renderers through the applied template`,
        );
      }
    }
  }

  // ------------------------------------------------------------------
  // FEL block — every renderer prints the legal text, wrapped, untruncated
  // ------------------------------------------------------------------
  {
    const AUTORIZACION = '3F2504E0-4F89-41D3-9A0C-0305E82C3301';
    const baseEmitter = {
      nombreComercial: 'Cafe Flo',
      razonSocial: 'Flo Cafe, S.A.',
      nit: '1234567K',
      direccion: '5a Avenida 10-20 Zona 1, Ciudad de Guatemala',
    };
    const certified = {
      mode: 'certified',
      title: 'FACTURA',
      emitter: baseEmitter,
      rows: [
        { label: 'Serie', value: 'A1B2C3D4' },
        { label: 'Número', value: '1234567890' },
        { label: 'Autorización', value: AUTORIZACION },
        { label: 'Fecha certificación', value: '03/12/2026 10:15' },
        { label: 'NIT receptor', value: 'CF' },
        { label: 'Nombre receptor', value: 'Consumidor Final' },
      ],
      phrases: ['Sujeto a pagos trimestrales ISR', 'Certificador: Ainnova / GuateFacturas'],
      legend: null,
      tipNote: 'Propina (no incluida en la factura): Q 5.00',
    };
    const contingency = {
      mode: 'contingency',
      title: 'DOCUMENTO EN CONTINGENCIA',
      emitter: baseEmitter,
      rows: [
        { label: 'No. de Acceso', value: '123456789' },
        { label: 'Fecha emisión', value: '03/12/2026' },
        { label: 'NIT receptor', value: 'CF' },
        { label: 'Nombre receptor', value: 'Consumidor Final' },
      ],
      phrases: ['Sujeto a pagos trimestrales ISR', 'Certificador: Ainnova / GuateFacturas'],
      legend:
        'Emisión en contingencia, obtenga su DTE certificado en: https://portal.sat.gob.gt/portal/verificador-integrado/',
      tipNote: null,
    };
    const fold = (text: string): string =>
      normalizeSemanticContent(text)
        .normalize('NFD')
        .replace(/[̀-ͯ]/g, '')
        .replace(/[^a-z0-9]/g, '');
    const felBill = (print: unknown) => ({ ...bill, fel: { print } });
    const felFullBill = (print: unknown) => ({ ...fullBill, fel: { print } });

    const expectFel = (label: string, text: string, snapshot: any, cols: number): void => {
      const folded = fold(text);
      warn(folded.includes(fold(snapshot.title)), `${label}: FEL title`);
      for (const row of snapshot.rows) {
        warn(folded.includes(fold(row.label)), `${label}: FEL row label "${row.label}"`);
        warn(
          folded.includes(fold(row.value)),
          `${label}: FEL row value "${row.value}" untruncated`,
        );
      }
      for (const phrase of snapshot.phrases)
        warn(folded.includes(fold(phrase)), `${label}: FEL phrase "${phrase}"`);
      if (snapshot.legend)
        warn(folded.includes(fold(snapshot.legend)), `${label}: FEL contingency legend`);
      if (snapshot.tipNote) warn(folded.includes(fold(snapshot.tipNote)), `${label}: FEL tip note`);
      if (snapshot.mode === 'contingency') {
        warn(
          !folded.includes(fold('Autorización')) && !folded.includes(fold('Serie')),
          `${label}: contingency prints no serie/autorizacion`,
        );
      }
    };
    const expectFelFits = (label: string, bytes: Uint8Array, cols: number): void => {
      const widest = Math.max(
        ...measureEscPos(bytes)
          .lines.filter((line) => line.fontASingleSize)
          .map((line) => line.cells),
      );
      warn(widest <= cols, `${label}: no line exceeds ${cols} columns (widest ${widest})`);
    };

    for (const snapshot of [certified, contingency] as const) {
      for (const template of ['classic', 'compact'] as const) {
        for (const cols of [32, 48]) {
          section(`FEL ${snapshot.mode} backend ${template} @ ${cols} cols`);
          const text = escPosToText(
            formatReceipt(
              order,
              felBill(snapshot),
              business,
              template,
              cols,
              false,
              false,
              undefined,
              [],
            ),
          );
          expectFel(`fel/backend/${template}/${cols}/${snapshot.mode}`, text, snapshot, cols);
          expectFelFits(
            `fel/backend/${template}/${cols}/${snapshot.mode}`,
            formatReceipt(
              order,
              felBill(snapshot),
              business,
              template,
              cols,
              false,
              false,
              undefined,
              [],
            ),
            cols,
          );
        }
      }
      for (const variant of ['classic', 'compact', 'detailed'] as const) {
        for (const [paperWidth, columns] of [
          [58, 32],
          [80, 42],
        ] as const) {
          section(`FEL ${snapshot.mode} WebUSB ${variant} @ ${paperWidth}mm`);
          const build =
            variant === 'classic'
              ? fe.receiptEncoder.buildClassicReceiptBytes
              : variant === 'compact'
                ? fe.receiptEncoder.buildCompactReceiptBytes
                : fe.receiptEncoder.buildDetailedReceiptBytes;
          const bytes = build(
            felFullBill(snapshot) as any,
            tenant as any,
            { paperWidth },
            [] as any,
          );
          expectFel(
            `fel/webusb/${variant}/${paperWidth}/${snapshot.mode}`,
            new TextDecoder().decode(bytes),
            snapshot,
            columns,
          );
          expectFelFits(`fel/webusb/${variant}/${paperWidth}/${snapshot.mode}`, bytes, columns);
        }
      }
      section(`FEL ${snapshot.mode} browser HTML`);
      const html = fe.webPrint.generateBillHtml(
        felFullBill(snapshot) as any,
        tenant as any,
        { languages: ['en'] } as any,
      );
      expectFel(`fel/html/${snapshot.mode}`, html, snapshot, 99);
    }

    const external = {
      mode: 'external',
      title: 'COMPROBANTE NO FISCAL',
      emitter: baseEmitter,
      rows: [],
      phrases: [],
      legend: null,
      tipNote: 'Propina (no incluida en la factura): Q 5.00',
    };
    const expectExternal = (label: string, text: string): void => {
      const folded = fold(text);
      warn(folded.includes(fold('COMPROBANTE NO FISCAL')), `${label}: non-fiscal title`);
      warn(folded.includes(fold(external.tipNote)), `${label}: tip note`);
      for (const forbidden of ['Autorización', 'Serie', 'No. de Acceso', 'Ainnova', '1234567K'])
        warn(!folded.includes(fold(forbidden)), `${label}: no "${forbidden}"`);
    };
    const expectNotExternal = (label: string, text: string): void =>
      warn(!fold(text).includes(fold('COMPROBANTE NO FISCAL')), `${label}: no non-fiscal title`);

    section('FEL external prints only the non-fiscal title');
    for (const template of ['classic', 'compact'] as const) {
      for (const cols of [32, 48]) {
        for (const [snapshot, check] of [
          [external, expectExternal],
          [certified, expectNotExternal],
          [contingency, expectNotExternal],
        ] as const) {
          check(
            `fel-external/backend/${template}/${cols}/${snapshot.mode}`,
            escPosToText(
              formatReceipt(
                order,
                felBill(snapshot),
                business,
                template,
                cols,
                false,
                false,
                undefined,
                [],
              ),
            ),
          );
        }
      }
    }
    for (const variant of ['classic', 'compact', 'detailed'] as const) {
      const build =
        variant === 'classic'
          ? fe.receiptEncoder.buildClassicReceiptBytes
          : variant === 'compact'
            ? fe.receiptEncoder.buildCompactReceiptBytes
            : fe.receiptEncoder.buildDetailedReceiptBytes;
      for (const [snapshot, check] of [
        [external, expectExternal],
        [certified, expectNotExternal],
      ] as const) {
        for (const paperWidth of [58, 80]) {
          check(
            `fel-external/webusb/${variant}/${paperWidth}/${snapshot.mode}`,
            new TextDecoder().decode(
              build(felFullBill(snapshot) as any, tenant as any, { paperWidth }, [] as any),
            ),
          );
        }
      }
    }
    for (const [snapshot, check] of [
      [external, expectExternal],
      [certified, expectNotExternal],
    ] as const) {
      check(
        `fel-external/html/${snapshot.mode}`,
        fe.webPrint.generateBillHtml(
          felFullBill(snapshot) as any,
          tenant as any,
          { languages: ['en'] } as any,
        ),
      );
    }

    section('FEL text cannot inject ESC/POS line tokens');
    const withReceiver = (name: string) => ({
      ...certified,
      rows: certified.rows.map((row) =>
        row.label === 'Nombre receptor' ? { ...row, value: name } : row,
      ),
    });
    const boldOnCount = (bytes: Uint8Array): number => {
      let count = 0;
      for (let i = 0; i + 2 < bytes.length; i++)
        if (bytes[i] === 0x1b && bytes[i + 1] === 0x45 && bytes[i + 2] === 0x01) count += 1;
      return count;
    };
    for (const template of ['classic', 'compact'] as const) {
      const receipt = (name: string) =>
        formatReceipt(
          order,
          felBill(withReceiver(name)),
          business,
          template,
          32,
          false,
          false,
          undefined,
          [],
        );
      const injected = receipt('{BOLD}MALLORY{/BOLD}{CUT}');
      warn(
        boldOnCount(injected) === boldOnCount(receipt('MALLORY')),
        `fel/tokens/${template}: a receiver name cannot turn on bold`,
      );
      warn(
        escPosToText(injected).includes('BOLD'),
        `fel/tokens/${template}: the token is printed as text`,
      );
    }

    section('FEL absent leaves receipts without a FEL block');
    const plainText = escPosToText(
      formatReceipt(order, bill, business, 'classic', 32, false, false, undefined, []),
    );
    warn(
      !fold(plainText).includes(fold('Ainnova')),
      'fel/absent: no certifier phrase without a FEL snapshot',
    );
    warn(
      fold(
        escPosToText(
          formatReceipt(order, felBill(null), business, 'classic', 32, false, false, undefined, []),
        ),
      ) === fold(plainText),
      'fel/absent: a null FEL print leaves the receipt unchanged',
    );
  }

  console.log('\n' + '='.repeat(56));
  console.log(`Parity contract: ${passed} assertions passed, ${failed} failed`);
  if (failures.length > 0) {
    console.log('Failures:');
    for (const f of failures) console.log(`  - ${f}`);
  }
  process.exit(failed === 0 ? 0 : 1);
}

if (require.main === module) {
  run();
}
