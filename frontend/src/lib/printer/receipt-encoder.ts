/** Converts a Flo POS Bill and nested Order into raw ESC/POS bytes. */
import ReceiptPrinterEncoder from '@point-of-sale/receipt-printer-encoder';
import type { Bill, Tenant } from '@/lib/types';
import {
  normalizeCurrencyToAscii,
  normalizeThermalText,
  padCurrencyPrefix,
  resolveAsciiCurrencyFallback,
} from './unicode';
import {
  selectThermalCodePage,
  type ThermalPrinterCapabilities,
} from '@print/thermal-capabilities';
import {
  configureEncoderTextSize,
  layoutColumnsForTextSize,
  normalizePrinterTextSize,
} from '@print/text-size';
import {
  columnsForReceiptPaperSize,
  displayCellWidth,
  graphemeSegments,
  padToDisplayCells,
  truncateToDisplayCells,
} from '@print/width';
import {
  getCountryByCode,
  getCurrencyFractionDigits,
  getCurrencySymbol,
  resolveTenantCurrency,
} from '@/lib/countries';
import { receiptChargeLines } from '@/lib/charges';
import { formatDate } from './format-date';
import { formatTaxComponentLabel, resolveTaxComponents } from './tax-components';
import { parseDbTimestamp } from '@/lib/utils';
import {
  safePrinterText as writeSafePrinterText,
  wrapPrinterText,
  type PrintWarning,
} from './warnings';
import {
  buildFrontendBillDocument,
  printLabelResolver,
  resolveBillPrintLanguages,
} from './print-document';
import {
  getBlock,
  type BusinessHeaderBlock,
  type CustomerBlock,
  type DocumentMetaBlock,
  type FelBlock,
  type FelPrintSnapshot,
  type ItemTableBlock,
  type MessageBlock,
  type PaymentsBlock,
  type PrintDocument,
  type SemanticLabel,
  type TaxBreakdownBlock,
  type TotalsBlock,
  paymentDisplayRows,
} from '@print/document';
import { layoutStyledUnit } from '@print/layout';
import { felThermalText, layoutFelBlock } from '@print/fel-layout';
import type { ResolvedPrintLanguages } from '@print/types';
import { getLogoRasterBands } from '@print/image-raster';
import { concatBytes, encodeGsV0Band, rasterCapabilityEnabled } from '@print/raster';
import { formatItemHeading } from './item-heading';
import { isExcludedFromBillReceipt } from '../../../../shared/order-item-status';

export interface ReceiptOptions {
  /** 58 mm (32 cols) or 80 mm (42 cols). Default: 58 */
  paperWidth?: 58 | 80;
  /** Exact column count the configured printer declares; overrides `paperWidth`. */
  columns?: number;
  /** Show a "Thank you" footer line. Default: true */
  showFooter?: boolean;
  /** Extra line of custom text printed below the footer. */
  footerNote?: string;
  /** Tax registration number to print in footer / header */
  taxRegistrationNumber?: string;
  /** Business address to print */
  address?: string;
  /** Business phone to print */
  phone?: string;
  /** Show per-tax-rate breakdown lines */
  showTaxBreakdown?: boolean;
  /** Show the restaurant name when available. Default: true */
  showBusinessName?: boolean;
  /** Show the store logo when available. Default: false */
  showLogo?: boolean;
  /** Store logo data URL (base64) */
  receiptLogo?: string;
  /** Stored 1-bit raster logo JSON */
  receiptLogoRaster?: string;
  /** Show the customer name when available. Default: true */
  showCustomerName?: boolean;
  /** Show the customer phone when available. Default: true */
  showCustomerPhone?: boolean;
  /**
   * Whether to shorten the customer number to its last four digits. Default
   * `true`, so a caller wanting the full number has to say so out loud.
   */
  maskCustomerPhone?: boolean;
  /** Default on. Resolved by `shouldShowCustomerNumber`, the shared rule. */
  deliveryShowCustomerPhoneAlways?: boolean;
  /** Show the table number when available. Default: true */
  showTableNumber?: boolean;
  /** Print the Order Number in a large bold callout banner on customer receipts. */
  showLargeOrderNumber?: boolean;
  /** If false (default), replace ₹/€/£/etc. with ASCII (Rs, EUR, GBP…). */
  useUnicode?: boolean;
  /** Printer firmware performs Arabic/Persian contextual shaping. Default: false. */
  arabicShaping?: boolean;
  /** Print a large "REPRINT" banner at the top so a reprinted receipt can't be mistaken for the original. */
  isReprint?: boolean;
  /** Hide trailing .00 on printed amounts while keeping non-zero decimals. */
  trimDecimals?: boolean;
  /** Ordered receipt languages (primary first) resolved from policy. */
  languages?: ResolvedPrintLanguages;
  /** Selected thermal text capabilities; defaults to generic ESC/POS safety. */
  capabilities?: ThermalPrinterCapabilities;
}

type SafePrinterText = ReturnType<typeof safePrinterTextForLanguage>;

/** Prints the legal FEL block; rows stay left-aligned, title/emitter/phrases centered. */
function printFelBlock(
  enc: ReceiptPrinterEncoder,
  snapshot: FelPrintSnapshot,
  cols: number,
  safePrinterText: SafePrinterText,
  warnings: PrintWarning[] | undefined,
  arabicShaping: boolean,
  capabilities?: ThermalPrinterCapabilities,
): void {
  for (const paragraph of layoutFelBlock(snapshot, cols)) {
    enc.align(paragraph.style === 'left' ? 'left' : 'center').bold(paragraph.style === 'title');
    for (const line of paragraph.lines) {
      safePrinterText(
        enc,
        felThermalText(line, capabilities),
        warnings,
        false,
        arabicShaping,
      ).newline();
    }
  }
  enc.bold(false).align('left');
  enc.rule({ style: 'single' });
}

function printReprintBanner(
  enc: ReceiptPrinterEncoder,
  bannerLabel: SemanticLabel,
  warnings: PrintWarning[] | undefined,
  arabicShaping: boolean,
  cols: number,
  language?: string,
  useUnicode?: boolean,
  capabilities?: ThermalPrinterCapabilities,
): void {
  const layout = layoutStyledUnit(
    {
      label: {
        primary: `** ${bannerLabel.primary} **`,
        ...(bannerLabel.secondary ? { secondary: `** ${bannerLabel.secondary} **` } : {}),
      },
      widthMultiplier: 2,
      field: 'reprint banner',
    },
    { logicalColumns: cols, direction: 'ltr', languages: [language ?? 'en'], capabilities },
  );
  warnings?.push(...layout.warnings);
  enc.align('center').bold(true).width(layout.widthMultiplier).height(2);
  for (const line of layout.lines) {
    writeSafePrinterText(
      enc,
      line,
      warnings,
      false,
      arabicShaping,
      cols,
      undefined,
      language,
      false,
      useUnicode,
      capabilities,
    ).newline();
  }
  enc.width(1).height(1).bold(false).align('left');
}

function printLargeOrderNumberBanner(
  enc: ReceiptPrinterEncoder,
  orderNumberText: string | undefined | null,
  warnings: PrintWarning[] | undefined,
  arabicShaping: boolean,
  cols: number,
  language?: string,
  useUnicode?: boolean,
  capabilities?: ThermalPrinterCapabilities,
): void {
  const cleanOrderNum = String(orderNumberText ?? '')
    .trim()
    .replace(/^#/, '');
  if (!cleanOrderNum) return;
  const bannerText = `#${cleanOrderNum}`;
  const layout = layoutStyledUnit(
    {
      text: bannerText,
      widthMultiplier: 2,
      field: 'order number banner',
    },
    { logicalColumns: cols, direction: 'ltr', languages: [language ?? 'en'], capabilities },
  );
  enc.align('center').bold(true).width(layout.widthMultiplier).height(2);
  for (const line of layout.lines) {
    writeSafePrinterText(
      enc,
      line,
      warnings,
      false,
      arabicShaping,
      cols,
      undefined,
      language,
      false,
      useUnicode,
      capabilities,
    ).newline();
  }
  enc.width(1).height(1).bold(false).align('left');
}

function printOnlineOrderBanner(
  enc: ReceiptPrinterEncoder,
  bannerLabel: SemanticLabel,
  platform: string,
  externalOrderId: string,
  warnings: PrintWarning[] | undefined,
  arabicShaping: boolean,
  cols: number,
  language?: string,
  useUnicode?: boolean,
  capabilities?: ThermalPrinterCapabilities,
): void {
  const layout = layoutStyledUnit(
    {
      label: {
        primary: `** ${bannerLabel.primary} **`,
        ...(bannerLabel.secondary ? { secondary: `** ${bannerLabel.secondary} **` } : {}),
      },
      widthMultiplier: 2,
      field: 'online order banner',
    },
    { logicalColumns: cols, direction: 'ltr', languages: [language ?? 'en'], capabilities },
  );
  warnings?.push(...layout.warnings);
  enc.align('center').bold(true).width(layout.widthMultiplier).height(2);
  for (const line of layout.lines) {
    writeSafePrinterText(
      enc,
      line,
      warnings,
      false,
      arabicShaping,
      cols,
      undefined,
      language,
      false,
      useUnicode,
      capabilities,
    ).newline();
  }
  enc.width(1).height(1);
  if (platform)
    writeSafePrinterText(
      enc,
      platform,
      warnings,
      false,
      arabicShaping,
      cols,
      undefined,
      language,
      false,
      useUnicode,
      capabilities,
    ).newline();
  if (externalOrderId)
    writeSafePrinterText(
      enc,
      `#${externalOrderId}`,
      warnings,
      false,
      arabicShaping,
      cols,
      undefined,
      language,
      false,
      useUnicode,
      capabilities,
    ).newline();
  enc.bold(false).align('left');
}

// Paper-size fallback only. Callers that know the configured printer pass
// `columns`; the number itself lives in `columnsForReceiptPaperSize`.
const CHARS: Record<58 | 80, number> = {
  58: columnsForReceiptPaperSize(58),
  80: columnsForReceiptPaperSize(80),
};

/** Mask phone number for receipt display — shows only last 4 digits. */
function maskPhoneOnReceipt(phone: string): string {
  if (!phone || phone.length < 4) return phone;
  return 'x'.repeat(phone.length - 4) + phone.slice(-4);
}

/** Masked unless a caller opts out, so existing receipt bytes do not move. */
function resolveReceiptPhone(phone: string, maskCustomerPhone?: boolean): string {
  return maskCustomerPhone === false ? phone : maskPhoneOnReceipt(phone);
}

// Document render environment (shared by classic + compact)

interface DocumentBlocks {
  document: PrintDocument;
  header: BusinessHeaderBlock | undefined;
  meta: DocumentMetaBlock | undefined;
  customer: CustomerBlock | undefined;
  items: ItemTableBlock | undefined;
  breakdown: TaxBreakdownBlock | undefined;
  totals: TotalsBlock | undefined;
  payments: PaymentsBlock | undefined;
  messages: MessageBlock | undefined;
  fel: FelBlock | undefined;
  languages: ResolvedPrintLanguages;
}

function labelOf(label: SemanticLabel): string {
  return label.primary;
}

/** Literal payment methods keep the legacy capitalize fallback. */
function paymentLabel(label: SemanticLabel): string {
  return label.conceptId !== undefined ? label.primary : capitalize(label.primary);
}

function capitalize(text: string): string {
  return text.length > 0 ? text.charAt(0).toUpperCase() + text.slice(1) : text;
}

function safePrinterTextForLanguage(
  language: string,
  useUnicode: boolean,
  capabilities?: ThermalPrinterCapabilities,
) {
  return <T extends { text(value: string): T }>(
    enc: T,
    value: string,
    warnings: PrintWarning[] | undefined,
    isStoreName = false,
    arabicShaping = false,
    centerCols?: number,
    maxCols?: number,
    financial = false,
  ): T =>
    writeSafePrinterText(
      enc,
      value,
      warnings,
      isStoreName,
      arabicShaping,
      centerCols,
      maxCols,
      language,
      financial,
      useUnicode,
      capabilities,
    );
}

function resolveEncoderCurrency(
  rawCurrency: string,
  currencyCode: string,
  useUnicode: boolean,
  capabilities?: ThermalPrinterCapabilities,
): string {
  // Normalize known currencies like IRR (ریال) that generic ESC/POS cannot shape.
  const normalizedCurrency = rawCurrency === 'ریال' ? 'IRR' : rawCurrency;
  const mappedFallback = resolveAsciiCurrencyFallback(normalizedCurrency, currencyCode);
  const asciiFallback = mappedFallback ?? normalizeCurrencyToAscii(normalizedCurrency);
  const fallbackCurrency = /^[\x00-\x7F]+$/.test(asciiFallback) ? asciiFallback : currencyCode;
  const hasSymbol = normalizedCurrency.trim().length > 0;
  if (capabilities) {
    const normalizedForCapabilities = normalizeThermalText(normalizedCurrency, capabilities);
    return padCurrencyPrefix(
      hasSymbol && selectThermalCodePage(normalizedForCapabilities, capabilities) !== null
        ? normalizedForCapabilities
        : fallbackCurrency,
    );
  }
  return padCurrencyPrefix(hasSymbol && useUnicode ? normalizedCurrency : fallbackCurrency);
}

/** Thermal-safe timestamp: numeric calendar fields on Latin digits. */
function formatThermalTimestamp(iso: string, locale: string, timezone?: string | null): string {
  const parsed = parseDbTimestamp(iso);
  if (Number.isNaN(parsed.getTime())) return iso;
  const safeLocale = getSafeLatnLocale(locale);
  const options = timezone ? { timeZone: timezone } : undefined;
  return `${parsed.toLocaleDateString(safeLocale, options)} ${parsed.toLocaleTimeString(safeLocale, options)}`;
}

function getSafeLatnLocale(locale: string | undefined): string {
  if (!locale) return 'en-US-u-nu-latn';
  if (/-nu-[a-z0-9]+/i.test(locale)) {
    return locale.replace(/-nu-[a-z0-9]+/i, '-nu-latn');
  }
  if (locale.includes('-u-')) {
    return `${locale}-nu-latn`;
  }
  return `${locale}-u-nu-latn`;
}

/** Build semantic document and resolved blocks for one thermal receipt. */
function buildReceiptEnvironment(
  bill: Bill,
  tenant: Pick<Tenant, 'business_name' | 'currency' | 'country'> &
    Partial<Pick<Tenant, 'timezone'>>,
  opts: ReceiptOptions,
  cols: number,
): DocumentBlocks {
  const languages = opts.languages ?? resolveBillPrintLanguages();
  const document = buildFrontendBillDocument(bill, tenant, {
    columns: cols,
    businessName: tenant.business_name,
    address: opts.address,
    phone: opts.phone,
    footerNote: opts.footerNote,
    taxRegistrationNumber: opts.taxRegistrationNumber,
    includeTaxId: !!opts.taxRegistrationNumber,
    taxIdLabel: getCountryByCode(tenant.country)?.taxIdLabel || 'Tax ID',
    showTaxBreakdown: opts.showTaxBreakdown === true,
    showBusinessName: opts.showBusinessName,
    showLogo: opts.showLogo,
    receiptLogo: opts.receiptLogo,
    receiptLogoRaster: opts.receiptLogoRaster,
    showCustomerName: opts.showCustomerName,
    showCustomerPhone: opts.showCustomerPhone,
    deliveryShowCustomerPhoneAlways: opts.deliveryShowCustomerPhoneAlways,
    showTableNumber: opts.showTableNumber,
    showLargeOrderNumber: opts.showLargeOrderNumber,
    isReprint: opts.isReprint,
    trimDecimals: opts.trimDecimals,
    languages,
  });
  return {
    document,
    header: getBlock(document, 'business-header'),
    meta: getBlock(document, 'document-meta'),
    customer: getBlock(document, 'customer'),
    items: getBlock(document, 'item-table'),
    breakdown: getBlock(document, 'tax-breakdown'),
    totals: getBlock(document, 'totals'),
    payments: getBlock(document, 'payments'),
    messages: getBlock(document, 'message'),
    fel: getBlock(document, 'fel'),
    languages,
  };
}

// 4-column layout helpers: [name, qty, rate, amount]
type Col4Widths = [number, number, number, number];

function col4Widths(cols: number): Col4Widths {
  if (cols >= 48) return [20, 4, 11, 13];
  if (cols < 32) {
    const qtyWidth = 3;
    const rateWidth = Math.max(4, Math.floor((cols - qtyWidth - 4) / 2));
    const amountWidth = Math.max(4, cols - qtyWidth - 4 - rateWidth);
    return [
      Math.max(4, cols - qtyWidth - rateWidth - amountWidth),
      qtyWidth,
      rateWidth,
      amountWidth,
    ];
  }
  return [14, 3, 7, 8];
}

function resolveCol4Widths(
  cols: number,
  rows: Array<{ unitPrice?: number; amount: number }>,
  currency: string,
  locale: string,
  trimDecimals: boolean,
  fractionDigits: number,
): Col4Widths {
  const [, qtyWidth, minimumRateWidth, minimumAmountWidth] = col4Widths(cols);
  let rateWidth = minimumRateWidth;
  let amountWidth = minimumAmountWidth;

  for (const row of rows) {
    rateWidth = Math.max(
      rateWidth,
      displayCellWidth(
        formatAmount(row.unitPrice ?? 0, currency, locale, trimDecimals, fractionDigits),
      ),
    );
    amountWidth = Math.max(
      amountWidth,
      displayCellWidth(
        formatAmount(row.amount ?? 0, currency, locale, trimDecimals, fractionDigits),
      ),
    );
  }

  const valueBudget = cols - qtyWidth - 4;
  if (rateWidth + amountWidth > valueBudget) {
    amountWidth = Math.min(amountWidth, valueBudget - minimumRateWidth);
    rateWidth = valueBudget - amountWidth;
  }

  const nameWidth = cols - qtyWidth - rateWidth - amountWidth;
  return [nameWidth, qtyWidth, rateWidth, amountWidth];
}

function col4Header(
  widths: Col4Widths,
  labels: { item: string; qty: string; rate: string; amount: string },
): string {
  const [w0, w1, w2, w3] = widths;
  if (colsForCol4(widths) < 32) {
    const item = padToDisplayCells(truncateToDisplayCells(labels.item, Math.max(1, w0 - 1)), w0);
    const qty = padToDisplayCells(truncateToDisplayCells(labels.qty, w1), w1, 'right');
    const rate = padToDisplayCells(
      truncateToDisplayCells(labels.rate, Math.max(1, w2 - 1)),
      w2,
      'right',
    );
    const amt = padToDisplayCells(
      truncateToDisplayCells(labels.amount, Math.max(1, w3 - 1)),
      w3,
      'right',
    );
    return item + qty + rate + amt;
  }
  const item = padToDisplayCells(labels.item, w0);
  const qty = padToDisplayCells(labels.qty, w1, 'right');
  const rate = padToDisplayCells(labels.rate, w2, 'right');
  const amt = padToDisplayCells(labels.amount, w3, 'right');
  return item + qty + rate + amt;
}

function col4Rows(
  name: string,
  qty: number,
  rate: number | string,
  amount: number | string,
  currency: string,
  widths: Col4Widths,
  locale: string,
  trimDecimals: boolean = false,
  fractionDigits: number = 2,
  language?: string,
  capabilities?: ThermalPrinterCapabilities,
): string[] {
  const [nameWidth, qtyWidth, rateWidth, amountWidth] = widths;
  const normalizedName = normalizeThermalText(name, capabilities);
  const rateStr = formatAmount(rate, currency, locale, trimDecimals, fractionDigits);
  const amtStr = formatAmount(amount, currency, locale, trimDecimals, fractionDigits);
  const qtyStr = String(qty);

  const useSeparateValueLines =
    displayCellWidth(normalizedName) > nameWidth ||
    nameWidth < 8 ||
    displayCellWidth(qtyStr) > qtyWidth ||
    displayCellWidth(rateStr) > rateWidth ||
    displayCellWidth(amtStr) > amountWidth;
  if (useSeparateValueLines) {
    const itemWidth = Math.max(1, colsForCol4(widths) - displayCellWidth(qtyStr) - 1);
    const itemLine = padToDisplayCells(
      truncateForLanguage(normalizedName, itemWidth, language, capabilities).trimEnd() +
        ' ' +
        qtyStr,
      colsForCol4(widths),
    );
    return [
      itemLine,
      ...fitLabeledValue('Rate', rateStr, colsForCol4(widths)),
      ...fitLabeledValue('Amount', amtStr, colsForCol4(widths)),
    ];
  }

  const nameColumn = padToDisplayCells(
    truncateForLanguage(normalizedName, nameWidth, language, capabilities),
    nameWidth,
  );
  const qtyColumn = padToDisplayCells(qtyStr, qtyWidth, 'right');
  return [
    nameColumn +
      qtyColumn +
      padToDisplayCells(rateStr, rateWidth, 'right') +
      padToDisplayCells(amtStr, amountWidth, 'right'),
  ];
}

function colsForCol4(widths: Col4Widths): number {
  return widths.reduce((total, width) => total + width, 0);
}

function fitLabeledValue(label: string, value: string, cols: number): string[] {
  const prefix = `${label}: `;
  const valueWidth = Math.max(1, cols - displayCellWidth(prefix));
  const lines: string[] = [];
  let current = '';
  let currentWidth = 0;
  for (const grapheme of graphemeSegments(value)) {
    const graphemeWidth = displayCellWidth(grapheme);
    if (current && currentWidth + graphemeWidth > valueWidth) {
      lines.push((lines.length === 0 ? prefix : '') + current);
      current = '';
      currentWidth = 0;
    }
    current += grapheme;
    currentWidth += graphemeWidth;
  }
  if (current || lines.length === 0) lines.push((lines.length === 0 ? prefix : '') + current);
  return lines;
}

// Classic template
export function buildClassicReceiptBytes(
  bill: Bill,
  tenant: Pick<Tenant, 'business_name' | 'currency' | 'country'> &
    Partial<Pick<Tenant, 'timezone'>>,
  opts: ReceiptOptions = {},
  warnings?: PrintWarning[],
): Uint8Array {
  const { paperWidth = 58, showFooter = true, useUnicode = false, arabicShaping = false } = opts;
  const textSize = normalizePrinterTextSize(opts.capabilities?.textSize);
  const physicalCols = opts.columns ?? CHARS[paperWidth];
  const cols = layoutColumnsForTextSize(physicalCols, textSize);
  const currencyCode = resolveTenantCurrency(tenant.currency, tenant.country);
  const rawCurrency = getCurrencySymbol(currencyCode, getCountryByCode(tenant.country)?.locale);
  const currency = resolveEncoderCurrency(rawCurrency, currencyCode, useUnicode, opts.capabilities);
  const fractionDigits = getCurrencyFractionDigits(currencyCode);
  const locale = getCountryByCode(tenant.country)?.locale ?? 'en-US';
  const env = buildReceiptEnvironment(bill, tenant, opts, cols);
  const { header, meta, customer, items, breakdown, totals, payments, messages, fel, languages } =
    env;
  const primaryLang = languages[0];
  const safePrinterText = safePrinterTextForLanguage(primaryLang, useUnicode, opts.capabilities);
  const padRow = (left: string, right: string, _columns?: number): string => {
    void _columns;
    return padRowForLanguage(left, right, cols, primaryLang, opts.capabilities);
  };
  const truncate = (text: string, max: number): string =>
    truncateForLanguage(text, max, primaryLang, opts.capabilities);

  const col4Layout = resolveCol4Widths(
    cols,
    (items?.rows ?? []).map((row) => ({ unitPrice: row.unitPrice, amount: row.amount })),
    currency,
    locale,
    opts.trimDecimals === true,
    fractionDigits,
  );
  const col4Labels = {
    item: labelOf(items?.header.item ?? { primary: '' }),
    qty: labelOf(items?.header.quantity ?? { primary: '' }),
    rate: printLabelResolver('receipt.rate', primaryLang),
    amount: printLabelResolver('printTest.amt', primaryLang),
  };

  const enc = new ReceiptPrinterEncoder({ columns: physicalCols });

  enc.initialize();
  configureEncoderTextSize(enc, textSize);
  if (messages?.reprintBanner)
    printReprintBanner(
      enc,
      messages.reprintBanner,
      warnings,
      arabicShaping,
      cols,
      primaryLang,
      useUnicode,
      opts.capabilities,
    );
  if (messages?.onlineOrderBanner) {
    printOnlineOrderBanner(
      enc,
      messages.onlineOrderBanner.label,
      messages.onlineOrderBanner.platform.text,
      messages.onlineOrderBanner.externalOrderId.text,
      warnings,
      arabicShaping,
      cols,
      primaryLang,
      useUnicode,
      opts.capabilities,
    );
  }

  // Business header (document block).
  if (
    header?.logoRaster &&
    (opts.capabilities === undefined || rasterCapabilityEnabled(opts.capabilities))
  ) {
    const widthDots = opts.capabilities?.raster?.widthDots ?? (physicalCols <= 32 ? 384 : 576);
    const maxBandHeight = opts.capabilities?.raster?.maxBandHeight ?? 200;
    const bands = getLogoRasterBands(header.logoRaster, widthDots, maxBandHeight);
    if (bands.length > 0) {
      const rawBytes = concatBytes(bands.map((band) => encodeGsV0Band(band, maxBandHeight)));
      enc.align('center').raw(rawBytes).newline();
    }
  }
  if (header?.name) {
    enc.align('center').bold(true).width(2).height(2);
    safePrinterText(
      enc,
      truncate(header.name.text, 16),
      warnings,
      true,
      arabicShaping,
      Math.floor(physicalCols / 2),
    );
    enc.width(1).height(1).bold(false).newline();
  }

  // Document meta: table, customer, invoice number + timestamp.
  if (meta?.table) {
    enc.bold(true);
    safePrinterText(
      enc,
      meta.table.label.primary.replace('{name}', meta.table.name.text),
      warnings,
      false,
      arabicShaping,
      cols,
    );
    enc.bold(false).newline();
  }
  if (customer?.heading) {
    enc.bold(true);
    safePrinterText(enc, labelOf(customer.heading), warnings, false, arabicShaping, cols);
    enc.bold(false).newline();
  }
  if (customer?.name) {
    safePrinterText(enc, customer.name.text, warnings, false, arabicShaping, cols).newline();
  }
  if (customer?.phone) {
    enc.text(resolveReceiptPhone(customer.phone.text, opts?.maskCustomerPhone)).newline();
  }
  if (customer?.address) {
    for (const row of wrapPrinterText(
      `${labelOf(customer.addressLabel)}: ${customer.address.text}`,
      cols,
    )) {
      safePrinterText(enc, row, warnings, false, arabicShaping, undefined, cols).newline();
    }
  }

  if (meta) {
    if (meta.showLargeOrderNumber === true && meta.orderNumber?.text) {
      printLargeOrderNumberBanner(
        enc,
        meta.orderNumber.text,
        warnings,
        arabicShaping,
        cols,
        primaryLang,
        useUnicode,
        opts.capabilities,
      );
    }
    enc.size('small');
    safePrinterText(
      enc,
      padRow(
        `${labelOf(meta.invoiceNumberLabel)} ${meta.invoiceNumber.text}`,
        formatThermalTimestamp(meta.timestamp.text, locale, tenant.timezone),
        cols,
      ),
      warnings,
      false,
      arabicShaping,
    );
    enc.newline().size('normal').align('left').rule({ style: 'single' });
  } else {
    enc.rule({ style: 'single' });
  }

  // 4-column header (labels from the document's item-table block).
  safePrinterText(
    enc,
    col4Header(col4Layout, col4Labels),
    warnings,
    false,
    arabicShaping,
  ).newline();
  enc.rule({ style: 'single' });

  // Line items
  for (const row of items?.rows ?? []) {
    for (const line of col4Rows(
      row.name.text,
      row.quantity,
      row.unitPrice ?? 0,
      row.amount,
      currency,
      col4Layout,
      locale,
      opts.trimDecimals === true,
      fractionDigits,
      primaryLang,
      opts.capabilities,
    )) {
      safePrinterText(
        enc,
        line,
        warnings,
        false,
        arabicShaping,
        undefined,
        undefined,
        true,
      ).newline();
    }

    // Addons (extended amount arrives as printed truth in the document).
    for (const addon of row.addons) {
      const addonQty = addon.quantity ?? 1;
      const addonLabel = truncate(
        `  + ${addon.name.text}${addonQty > 1 ? ` x${addonQty}` : ''}`,
        cols - 8,
      );
      if (addon.price > 0) {
        safePrinterText(
          enc,
          padRow(
            addonLabel,
            formatAmount(addon.price, currency, locale, opts.trimDecimals === true, fractionDigits),
            cols,
          ),
          warnings,
          false,
          arabicShaping,
          undefined,
          undefined,
          true,
        ).newline();
      } else {
        safePrinterText(enc, addonLabel, warnings, false, arabicShaping).newline();
      }
    }

    // Special instructions
    if (row.specialInstructions) {
      safePrinterText(
        enc,
        truncate(`  >> ${row.specialInstructions.text}`, cols),
        warnings,
        false,
        arabicShaping,
      ).newline();
    }
  }

  enc.rule({ style: 'single' });

  // Totals
  if (totals) {
    if (totals.pointsRedeemed) {
      safePrinterText(
        enc,
        padRow(labelOf(totals.pointsRedeemed.label), `-${totals.pointsRedeemed.points} pts`, cols),
        warnings,
        false,
        arabicShaping,
      ).newline();
    }
    safePrinterText(
      enc,
      padRow(
        labelOf(totals.subtotal.label),
        formatAmount(
          totals.subtotal.amount,
          currency,
          locale,
          opts.trimDecimals === true,
          fractionDigits,
        ),
        cols,
      ),
      warnings,
      false,
      arabicShaping,
      undefined,
      undefined,
      true,
    ).newline();
    if (totals.discount) {
      safePrinterText(
        enc,
        padRow(
          labelOf(totals.discount.label),
          `-${formatAmount(totals.discount.amount, currency, locale, opts.trimDecimals === true, fractionDigits)}`,
          cols,
        ),
        warnings,
        false,
        arabicShaping,
        undefined,
        undefined,
        true,
      ).newline();
    }
    if (totals.tax) {
      safePrinterText(
        enc,
        padRow(
          labelOf(totals.tax.label),
          formatAmount(
            totals.tax.amount,
            currency,
            locale,
            opts.trimDecimals === true,
            fractionDigits,
          ),
          cols,
        ),
        warnings,
        false,
        arabicShaping,
        undefined,
        undefined,
        true,
      ).newline();
    }
    // An engine breakdown is the itemised source of truth; the standard rows it
    // covers are skipped so the fee is never printed twice.
    const itemisedCharges = receiptChargeLines(totals?.chargesBreakdown);
    const itemisedIds = new Set(itemisedCharges.map((charge) => charge.id));
    if (totals.serviceCharge && !itemisedIds.has('service_charge')) {
      safePrinterText(
        enc,
        padRow(
          labelOf(totals.serviceCharge.label),
          formatAmount(
            totals.serviceCharge.amount,
            currency,
            locale,
            opts.trimDecimals === true,
            fractionDigits,
          ),
          cols,
        ),
        warnings,
        false,
        arabicShaping,
        undefined,
        undefined,
        true,
      ).newline();
    }
    if (totals.deliveryCharge) {
      safePrinterText(
        enc,
        padRow(
          labelOf(totals.deliveryCharge.label),
          formatAmount(
            totals.deliveryCharge.amount,
            currency,
            locale,
            opts.trimDecimals === true,
            fractionDigits,
          ),
          cols,
        ),
        warnings,
        false,
        arabicShaping,
        undefined,
        undefined,
        true,
      ).newline();
    }
    if (totals.packagingCharge && !itemisedIds.has('packaging_charge')) {
      safePrinterText(
        enc,
        padRow(
          labelOf(totals.packagingCharge.label),
          formatAmount(
            totals.packagingCharge.amount,
            currency,
            locale,
            opts.trimDecimals === true,
            fractionDigits,
          ),
          cols,
        ),
        warnings,
        false,
        arabicShaping,
        undefined,
        undefined,
        true,
      ).newline();
    }
    for (const charge of itemisedCharges) {
      safePrinterText(
        enc,
        padRow(
          charge.name,
          formatAmount(charge.amount, currency, locale, opts.trimDecimals === true, fractionDigits),
          cols,
        ),
        warnings,
        false,
        arabicShaping,
        undefined,
        undefined,
        true,
      ).newline();
    }

    enc.rule({ style: 'double' });
    enc.bold(true);
    safePrinterText(
      enc,
      padRow(
        labelOf(totals.grandTotal.label),
        formatAmount(
          totals.grandTotal.amount,
          currency,
          locale,
          opts.trimDecimals === true,
          fractionDigits,
        ),
        cols,
      ),
      warnings,
      false,
      arabicShaping,
      undefined,
      undefined,
      true,
    );
    enc.bold(false).newline();
    enc.rule({ style: 'single' });
  }

  if (fel)
    printFelBlock(
      enc,
      fel.snapshot,
      cols,
      safePrinterText,
      warnings,
      arabicShaping,
      opts.capabilities,
    );

  // Payment methods
  for (const line of payments?.lines ?? []) {
    for (const row of paymentDisplayRows(line)) {
      safePrinterText(
        enc,
        padRow(
          paymentLabel(row.label),
          formatAmount(row.amount, currency, locale, opts.trimDecimals === true, fractionDigits),
          cols,
        ),
        warnings,
        false,
        arabicShaping,
        undefined,
        undefined,
        true,
      ).newline();
    }
  }
  if (totals?.pointsEarned || totals?.pointsBalance) {
    enc.rule({ style: 'single' });
    if (totals.pointsEarned) {
      safePrinterText(
        enc,
        padRow(labelOf(totals.pointsEarned.label), String(totals.pointsEarned.points), cols),
        warnings,
        false,
        arabicShaping,
      ).newline();
    }
    if (totals.pointsBalance) {
      safePrinterText(
        enc,
        padRow(labelOf(totals.pointsBalance.label), String(totals.pointsBalance.points), cols),
        warnings,
        false,
        arabicShaping,
      ).newline();
    }
  }

  enc.newline();

  // Tax breakdown (optional)
  if (breakdown && breakdown.lines.length > 0) {
    for (const line of breakdown.lines) {
      const rateSuffix = line.rate === null ? '' : ` @${line.rate}%`;
      safePrinterText(
        enc,
        padRow(
          ` ${line.label.primary}${rateSuffix}`,
          formatAmount(line.amount, currency, locale, opts.trimDecimals === true, fractionDigits),
          cols,
        ),
        warnings,
        false,
        arabicShaping,
        undefined,
        undefined,
        true,
      ).newline();
    }
  }

  // Footer
  if (showFooter) {
    if (header?.taxId && meta) {
      safePrinterText(
        enc,
        padRow(
          `${labelOf(header.taxId.label)}: ${header.taxId.value.text}`,
          `${labelOf(meta.invoiceNumberLabel)} ${meta.invoiceNumber.text}`,
          cols,
        ),
        warnings,
        false,
        arabicShaping,
      ).newline();
    }
    if (header?.address) {
      enc.align('center');
      safePrinterText(
        enc,
        truncate(header.address.text, cols),
        warnings,
        false,
        arabicShaping,
        cols,
      ).newline();
      enc.align('left');
    }
    if (header?.phone) {
      enc.align('center');
      safePrinterText(
        enc,
        `${printLabelResolver('print.call', primaryLang)}: ${header.phone.text}`,
        warnings,
        false,
        arabicShaping,
        cols,
      ).newline();
      enc.align('left');
    }
    enc.newline();
    enc.align('center');
    safePrinterText(
      enc,
      printLabelResolver('print.thankYouVisitAgain', primaryLang),
      warnings,
      false,
      arabicShaping,
      cols,
    );
    enc.newline();
    if (messages?.footerNote) {
      safePrinterText(
        enc,
        truncate(messages.footerNote.text, cols),
        warnings,
        false,
        arabicShaping,
        cols,
      ).newline();
    }
  }

  enc.newline().newline().newline().cut();

  return enc.encode();
}

// Compact template
export function buildCompactReceiptBytes(
  bill: Bill,
  tenant: Pick<Tenant, 'business_name' | 'currency' | 'country'> &
    Partial<Pick<Tenant, 'timezone'>>,
  opts: ReceiptOptions = {},
  warnings?: PrintWarning[],
): Uint8Array {
  const { paperWidth = 58, useUnicode = false, arabicShaping = false } = opts;
  const textSize = normalizePrinterTextSize(opts.capabilities?.textSize);
  const physicalCols = opts.columns ?? CHARS[paperWidth];
  const cols = layoutColumnsForTextSize(physicalCols, textSize);
  const currencyCode = resolveTenantCurrency(tenant.currency, tenant.country);
  const rawCurrency = getCurrencySymbol(currencyCode, getCountryByCode(tenant.country)?.locale);
  const currency = resolveEncoderCurrency(rawCurrency, currencyCode, useUnicode, opts.capabilities);
  const fractionDigits = getCurrencyFractionDigits(currencyCode);
  const locale = getCountryByCode(tenant.country)?.locale ?? 'en-US';
  // Business/show flags flow into the document via `opts`; the renderer only
  // sees resolved blocks.
  const env = buildReceiptEnvironment(bill, tenant, opts, cols);
  const { header, meta, customer, items, breakdown, totals, payments, messages, fel, languages } =
    env;
  const primaryLang = languages[0];
  const safePrinterText = safePrinterTextForLanguage(primaryLang, useUnicode, opts.capabilities);
  const padRow = (left: string, right: string, _columns?: number): string => {
    void _columns;
    return padRowForLanguage(left, right, cols, primaryLang, opts.capabilities);
  };
  const truncate = (text: string, max: number): string =>
    truncateForLanguage(text, max, primaryLang, opts.capabilities);
  const trim = opts.trimDecimals === true;

  const enc = new ReceiptPrinterEncoder({ columns: physicalCols });

  enc.initialize();
  configureEncoderTextSize(enc, textSize);
  if (messages?.reprintBanner)
    printReprintBanner(
      enc,
      messages.reprintBanner,
      warnings,
      arabicShaping,
      cols,
      primaryLang,
      useUnicode,
      opts.capabilities,
    );
  if (messages?.onlineOrderBanner) {
    printOnlineOrderBanner(
      enc,
      messages.onlineOrderBanner.label,
      messages.onlineOrderBanner.platform.text,
      messages.onlineOrderBanner.externalOrderId.text,
      warnings,
      arabicShaping,
      cols,
      primaryLang,
      useUnicode,
      opts.capabilities,
    );
  }

  // Header (document business-header block)
  if (
    header?.logoRaster &&
    (opts.capabilities === undefined || rasterCapabilityEnabled(opts.capabilities))
  ) {
    const widthDots = opts.capabilities?.raster?.widthDots ?? (physicalCols <= 32 ? 384 : 576);
    const maxBandHeight = opts.capabilities?.raster?.maxBandHeight ?? 200;
    const bands = getLogoRasterBands(header.logoRaster, widthDots, maxBandHeight);
    if (bands.length > 0) {
      const rawBytes = concatBytes(bands.map((band) => encodeGsV0Band(band, maxBandHeight)));
      enc.align('center').raw(rawBytes).newline();
    }
  }
  if (header?.name) {
    enc.align('center').bold(true);
    safePrinterText(enc, truncate(header.name.text, cols), warnings, true, arabicShaping, cols);
    enc.bold(false).newline();
  }
  enc.align('left').rule({ style: 'single' });

  // Invoice number and timestamp on one line (document-meta block)
  if (meta) {
    if (meta.showLargeOrderNumber === true && meta.orderNumber?.text) {
      printLargeOrderNumberBanner(
        enc,
        meta.orderNumber.text,
        warnings,
        arabicShaping,
        cols,
        primaryLang,
        useUnicode,
        opts.capabilities,
      );
    }
    safePrinterText(
      enc,
      padRow(
        `${labelOf(meta.invoiceNumberLabel)} ${meta.invoiceNumber.text}`,
        formatThermalTimestamp(meta.timestamp.text, locale, tenant.timezone),
        cols,
      ),
      warnings,
      false,
      arabicShaping,
    ).newline();

    if (meta.table) {
      safePrinterText(
        enc,
        meta.table.label.primary.replace('{name}', meta.table.name.text),
        warnings,
        false,
        arabicShaping,
        undefined,
        cols,
      ).newline();
    }
  }
  if (customer?.heading) {
    safePrinterText(
      enc,
      labelOf(customer.heading),
      warnings,
      false,
      arabicShaping,
      undefined,
      cols,
    ).newline();
  }
  if (customer?.name) {
    safePrinterText(
      enc,
      `${printLabelResolver('print.customerShort', primaryLang)}: ${truncate(customer.name.text, cols - 6)}`,
      warnings,
      false,
      arabicShaping,
      undefined,
      cols,
    ).newline();
  }
  if (customer?.phone) {
    safePrinterText(
      enc,
      `${printLabelResolver('print.numberShort', primaryLang)}: ${resolveReceiptPhone(customer.phone.text, opts?.maskCustomerPhone)}`,
      warnings,
      false,
      arabicShaping,
    ).newline();
  }
  if (customer?.address) {
    for (const row of wrapPrinterText(
      `${labelOf(customer.addressLabel)}: ${customer.address.text}`,
      cols,
    )) {
      safePrinterText(enc, row, warnings, false, arabicShaping, undefined, cols).newline();
    }
  }

  enc.rule({ style: 'single' });

  // Items — compact: one line per item with total, qty x rate below if qty > 1
  for (const row of items?.rows ?? []) {
    const nameMax =
      cols - displayCellWidth(formatAmount(row.amount, currency, locale, trim, fractionDigits)) - 1;
    safePrinterText(
      enc,
      padRow(
        truncate(row.name.text, nameMax),
        formatAmount(row.amount, currency, locale, trim, fractionDigits),
        cols,
      ),
      warnings,
      false,
      arabicShaping,
      undefined,
      cols,
      true,
    ).newline();

    if (row.quantity > 1) {
      enc.size('small').align('right');
      safePrinterText(
        enc,
        `${row.quantity} x ${formatAmount(row.unitPrice ?? 0, currency, locale, trim, fractionDigits)}`,
        warnings,
        false,
        arabicShaping,
        undefined,
        cols,
        true,
      )
        .newline()
        .size('normal')
        .align('left');
    }

    // Compact keeps the same add-on and instruction semantics as the other
    // document-driven receipt surfaces, while retaining its one-line item layout.
    for (const addon of row.addons) {
      const addonQty = addon.quantity ?? 1;
      const addonLabel = truncate(
        `  + ${addon.name.text}${addonQty > 1 ? ` x${addonQty}` : ''}`,
        cols - 8,
      );
      if (addon.price > 0) {
        safePrinterText(
          enc,
          padRow(
            addonLabel,
            formatAmount(addon.price, currency, locale, trim, fractionDigits),
            cols,
          ),
          warnings,
          false,
          arabicShaping,
          undefined,
          undefined,
          true,
        ).newline();
      } else {
        safePrinterText(enc, addonLabel, warnings, false, arabicShaping).newline();
      }
    }
    if (row.specialInstructions) {
      safePrinterText(
        enc,
        truncate(
          `${labelOf(items?.noteLabel ?? { primary: '' })}: ${row.specialInstructions.text}`,
          cols,
        ),
        warnings,
        false,
        arabicShaping,
      ).newline();
    }
  }

  enc.rule({ style: 'single' });

  if (totals?.discount) {
    safePrinterText(
      enc,
      padRow(
        labelOf(totals.discount.label),
        `-${formatAmount(totals.discount.amount, currency, locale, trim, fractionDigits)}`,
        cols,
      ),
      warnings,
      false,
      arabicShaping,
      undefined,
      undefined,
      true,
    ).newline();
  }
  if (totals?.tax) {
    safePrinterText(
      enc,
      padRow(
        labelOf(totals.tax.label),
        formatAmount(totals.tax.amount, currency, locale, trim, fractionDigits),
        cols,
      ),
      warnings,
      false,
      arabicShaping,
      undefined,
      undefined,
      true,
    ).newline();
  }
  const itemisedCharges = receiptChargeLines(totals?.chargesBreakdown);
  const itemisedIds = new Set(itemisedCharges.map((charge) => charge.id));
  if (totals?.serviceCharge && !itemisedIds.has('service_charge')) {
    safePrinterText(
      enc,
      padRow(
        labelOf(totals.serviceCharge.label),
        formatAmount(totals.serviceCharge.amount, currency, locale, trim, fractionDigits),
        cols,
      ),
      warnings,
      false,
      arabicShaping,
      undefined,
      undefined,
      true,
    ).newline();
  }
  if (totals?.deliveryCharge) {
    safePrinterText(
      enc,
      padRow(
        labelOf(totals.deliveryCharge.label),
        formatAmount(totals.deliveryCharge.amount, currency, locale, trim, fractionDigits),
        cols,
      ),
      warnings,
      false,
      arabicShaping,
      undefined,
      undefined,
      true,
    ).newline();
  }
  if (totals?.packagingCharge && !itemisedIds.has('packaging_charge')) {
    safePrinterText(
      enc,
      padRow(
        labelOf(totals.packagingCharge.label),
        formatAmount(totals.packagingCharge.amount, currency, locale, trim, fractionDigits),
        cols,
      ),
      warnings,
      false,
      arabicShaping,
      undefined,
      undefined,
      true,
    ).newline();
  }
  for (const charge of itemisedCharges) {
    safePrinterText(
      enc,
      padRow(
        charge.name,
        formatAmount(charge.amount, currency, locale, trim, fractionDigits),
        cols,
      ),
      warnings,
      false,
      arabicShaping,
      undefined,
      undefined,
      true,
    ).newline();
  }
  if (breakdown && breakdown.lines.length > 0) {
    for (const line of breakdown.lines) {
      const rateSuffix = line.rate === null ? '' : ` @${line.rate}%`;
      safePrinterText(
        enc,
        padRow(
          `${line.label.primary}${rateSuffix}`,
          formatAmount(line.amount, currency, locale, trim, fractionDigits),
          cols,
        ),
        warnings,
        false,
        arabicShaping,
        undefined,
        undefined,
        true,
      ).newline();
    }
  }

  enc.rule({ style: 'double' });
  if (totals) {
    enc.bold(true);
    safePrinterText(
      enc,
      padRow(
        labelOf(totals.grandTotal.label),
        formatAmount(totals.grandTotal.amount, currency, locale, trim, fractionDigits),
        cols,
      ),
      warnings,
      false,
      arabicShaping,
      undefined,
      undefined,
      true,
    );
    enc.bold(false).newline();
  }

  if (fel)
    printFelBlock(
      enc,
      fel.snapshot,
      cols,
      safePrinterText,
      warnings,
      arabicShaping,
      opts.capabilities,
    );

  for (const line of payments?.lines ?? []) {
    for (const row of paymentDisplayRows(line)) {
      safePrinterText(
        enc,
        padRow(
          paymentLabel(row.label),
          formatAmount(row.amount, currency, locale, trim, fractionDigits),
          cols,
        ),
        warnings,
        false,
        arabicShaping,
        undefined,
        undefined,
        true,
      ).newline();
    }
  }

  enc.newline().align('center');
  if (header?.taxId) {
    safePrinterText(
      enc,
      `${labelOf(header.taxId.label)}: ${header.taxId.value.text}`,
      warnings,
      false,
      arabicShaping,
      cols,
    ).newline();
  }
  if (header?.address)
    safePrinterText(
      enc,
      truncate(header.address.text, cols),
      warnings,
      false,
      arabicShaping,
      cols,
    ).newline();
  if (header?.phone)
    safePrinterText(
      enc,
      `${printLabelResolver('receipt.phone', primaryLang)}: ${header.phone.text}`,
      warnings,
      false,
      arabicShaping,
      cols,
    ).newline();
  safePrinterText(
    enc,
    printLabelResolver('print.thankYouShort', primaryLang),
    warnings,
    false,
    arabicShaping,
    cols,
  ).newline();
  if (messages?.footerNote) {
    safePrinterText(
      enc,
      truncate(messages.footerNote.text, cols),
      warnings,
      false,
      arabicShaping,
      cols,
    ).newline();
  }

  enc.newline().newline().newline().cut();

  return enc.encode();
}

// Legacy detailed tax encoder for print tests; retains raw-bill rendering.
export function buildDetailedReceiptBytes(
  bill: Bill,
  tenant: Pick<Tenant, 'business_name' | 'currency' | 'country'> &
    Partial<Pick<Tenant, 'timezone'>>,
  opts: ReceiptOptions = {},
  warnings?: PrintWarning[],
): Uint8Array {
  const {
    paperWidth = 58,
    footerNote,
    taxRegistrationNumber,
    address,
    phone,
    showTaxBreakdown = true,
    showBusinessName = true,
    showCustomerName = true,
    showCustomerPhone = true,
    showTableNumber = true,
    useUnicode = false,
    arabicShaping = false,
    isReprint = false,
    trimDecimals = false,
  } = opts;
  const textSize = normalizePrinterTextSize(opts.capabilities?.textSize);
  const physicalCols = opts.columns ?? CHARS[paperWidth];
  const cols = layoutColumnsForTextSize(physicalCols, textSize);
  const primaryLang = opts.languages?.[0] ?? 'en';
  const safePrinterText = safePrinterTextForLanguage(primaryLang, useUnicode, opts.capabilities);
  const padRow = (left: string, right: string, _columns?: number): string => {
    void _columns;
    return padRowForLanguage(left, right, cols, primaryLang, opts.capabilities);
  };
  const truncate = (text: string, max: number): string =>
    truncateForLanguage(text, max, primaryLang, opts.capabilities);
  const currencyCode = resolveTenantCurrency(tenant.currency, tenant.country);
  const rawCurrency = getCurrencySymbol(currencyCode, getCountryByCode(tenant.country)?.locale);
  const currency = resolveEncoderCurrency(rawCurrency, currencyCode, useUnicode, opts.capabilities);
  const fractionDigits = getCurrencyFractionDigits(currencyCode);
  const locale = getCountryByCode(tenant.country)?.locale ?? 'en-US';
  const taxIdLabel = getCountryByCode(tenant.country)?.taxIdLabel || 'Tax ID';
  const order = bill.order;
  const taxComponents = resolveTaxComponents(bill);
  const activeItems = (order?.items ?? []).filter(
    (item) => !isExcludedFromBillReceipt(item?.status),
  );
  const col4Layout = resolveCol4Widths(
    cols,
    activeItems.map((item) => ({
      unitPrice: Number(item?.unit_price) || 0,
      amount: Number(item?.total) || 0,
    })),
    currency,
    locale,
    trimDecimals,
    fractionDigits,
  );

  const enc = new ReceiptPrinterEncoder({ columns: physicalCols });

  enc.initialize();
  configureEncoderTextSize(enc, textSize);
  if (isReprint)
    printReprintBanner(
      enc,
      { primary: printLabelResolver('receipt.reprint', primaryLang) },
      warnings,
      arabicShaping,
      cols,
      primaryLang,
      useUnicode,
      opts.capabilities,
    );

  // Header
  if (showBusinessName && tenant.business_name) {
    enc.align('center').bold(true).width(2).height(2);
    safePrinterText(
      enc,
      truncate(tenant.business_name, 16),
      warnings,
      true,
      arabicShaping,
      Math.floor(physicalCols / 2),
    );
    enc.width(1).height(1).bold(false).newline();
  }

  if (taxRegistrationNumber) {
    enc.bold(true);
    safePrinterText(
      enc,
      `${taxIdLabel}: ${taxRegistrationNumber}`,
      warnings,
      false,
      arabicShaping,
      cols,
    );
    enc.bold(false).newline();
  }

  enc.bold(true).text('TAX INVOICE').bold(false).newline();

  if (address) {
    safePrinterText(enc, truncate(address, cols), warnings, false, arabicShaping, cols).newline();
  }
  if (phone) {
    safePrinterText(enc, phone, warnings, false, arabicShaping, cols).newline();
  }

  enc.align('left').rule({ style: 'single' });

  if (opts.showLargeOrderNumber === true && order?.order_number) {
    printLargeOrderNumberBanner(
      enc,
      order.order_number,
      warnings,
      arabicShaping,
      cols,
      primaryLang,
      useUnicode,
      opts.capabilities,
    );
  }

  // Bill info
  enc
    .text(
      padRow(
        `Bill #: ${bill.bill_number}`,
        formatDate(
          bill.order?.created_at,
          locale,
          tenant.timezone ? { timeZone: tenant.timezone } : undefined,
        ),
        cols,
      ),
    )
    .newline();

  if (showCustomerName && order?.customer?.name) {
    safePrinterText(
      enc,
      padRow(`Customer: ${truncate(order.customer.name, cols - 20)}`, '', cols),
      warnings,
      false,
      arabicShaping,
      undefined,
      cols,
    ).newline();
  }
  if (showCustomerPhone && order?.customer?.phone) {
    safePrinterText(
      enc,
      `Customer No: ${resolveReceiptPhone(order.customer.phone, opts.maskCustomerPhone)}`,
      warnings,
      false,
      arabicShaping,
    ).newline();
  }
  if (showTableNumber && order?.table?.name) {
    safePrinterText(
      enc,
      `Table: ${order.table.name}`,
      warnings,
      false,
      arabicShaping,
      undefined,
      cols,
    ).newline();
  }

  enc.rule({ style: 'single' });

  // 4-column items header
  enc
    .text(col4Header(col4Layout, { item: 'Item', qty: 'Qty', rate: 'Rate', amount: 'Amt' }))
    .newline();

  // Line items
  for (const item of activeItems) {
    for (const row of col4Rows(
      formatItemHeading(item.product_name, item.variant_selection),
      item.quantity,
      item.unit_price,
      item.total,
      currency,
      col4Layout,
      locale,
      trimDecimals,
      fractionDigits,
      primaryLang,
      opts.capabilities,
    )) {
      safePrinterText(
        enc,
        row,
        warnings,
        false,
        arabicShaping,
        undefined,
        undefined,
        true,
      ).newline();
    }

    if (item.addons && item.addons.length > 0) {
      for (const addon of item.addons) {
        const qty = addon.quantity || 1;
        const addonLabel = truncate(`  + ${addon.name}${qty > 1 ? ` x${qty}` : ''}`, cols - 8);
        if (addon.price && Number(addon.price) > 0) {
          const addonTotal = Number(addon.price) * qty * item.quantity;
          safePrinterText(
            enc,
            padRow(
              addonLabel,
              formatAmount(addonTotal, currency, locale, trimDecimals, fractionDigits),
              cols,
            ),
            warnings,
            false,
            arabicShaping,
            undefined,
            undefined,
            true,
          ).newline();
        } else {
          safePrinterText(enc, addonLabel, warnings, false, arabicShaping).newline();
        }
      }
    }

    if (item.special_instructions) {
      safePrinterText(
        enc,
        truncate(`  >> ${item.special_instructions}`, cols),
        warnings,
        false,
        arabicShaping,
      ).newline();
    }
  }

  enc.rule({ style: 'single' });

  // Subtotal (excl. tax)
  safePrinterText(
    enc,
    padRow(
      'Subtotal (excl. tax)',
      formatAmount(bill.subtotal, currency, locale, trimDecimals, fractionDigits),
      cols,
    ),
    warnings,
    false,
    arabicShaping,
    undefined,
    undefined,
    true,
  ).newline();

  enc.rule({ style: 'single' });

  if (showTaxBreakdown && taxComponents.length > 0) {
    for (const component of taxComponents) {
      safePrinterText(
        enc,
        padRow(
          ` ${formatTaxComponentLabel(component)}`,
          formatAmount(component.amount, currency, locale, trimDecimals, fractionDigits),
          cols,
        ),
        warnings,
        false,
        arabicShaping,
        undefined,
        undefined,
        true,
      ).newline();
    }
  } else if (Number(bill.tax_amount) > 0) {
    safePrinterText(
      enc,
      padRow(
        'Tax',
        formatAmount(bill.tax_amount, currency, locale, trimDecimals, fractionDigits),
        cols,
      ),
      warnings,
      false,
      arabicShaping,
      undefined,
      undefined,
      true,
    ).newline();
  }

  enc.rule({ style: 'double' });
  enc.bold(true);
  safePrinterText(
    enc,
    padRow('TOTAL', formatAmount(bill.total, currency, locale, trimDecimals, fractionDigits), cols),
    warnings,
    false,
    arabicShaping,
    undefined,
    undefined,
    true,
  );
  enc.bold(false).newline();
  enc.rule({ style: 'single' });

  if (bill.fel?.print) {
    printFelBlock(
      enc,
      bill.fel.print,
      cols,
      safePrinterText,
      warnings,
      arabicShaping,
      opts.capabilities,
    );
  }

  // Payment methods
  if (bill.payment_details && bill.payment_details.length > 0) {
    for (const p of bill.payment_details) {
      safePrinterText(
        enc,
        padRow(
          capitalize(p.method),
          formatAmount(p.amount, currency, locale, trimDecimals, fractionDigits),
          cols,
        ),
        warnings,
        false,
        arabicShaping,
        undefined,
        undefined,
        true,
      ).newline();
    }
  }

  enc.newline();
  enc
    .size('small')
    .align('center')
    .text('Rates inclusive of all applicable taxes')
    .newline()
    .size('normal')
    .align('left');

  if (footerNote) {
    safePrinterText(enc, truncate(footerNote, cols), warnings, false, arabicShaping).newline();
  }

  enc.newline().newline().newline().cut();

  return enc.encode();
}

/** @deprecated Use buildClassicReceiptBytes directly */
export const buildReceiptBytes = buildClassicReceiptBytes;

// Formatting helpers (shared)
function padRowForLanguage(
  left: string,
  right: string,
  cols: number,
  language?: string,
  capabilities?: ThermalPrinterCapabilities,
): string {
  const normalizedLeft = normalizeThermalText(left, capabilities);
  const normalizedRight = normalizeThermalText(right, capabilities);
  const leftWidth = displayCellWidth(normalizedLeft);
  const rightWidth = displayCellWidth(normalizedRight);
  if (leftWidth + rightWidth + 1 > cols) return `${normalizedLeft}\n${normalizedRight}`;
  const gap = cols - leftWidth - rightWidth;
  return gap > 0
    ? normalizedLeft + ' '.repeat(gap) + normalizedRight
    : truncateToDisplayCells(normalizedLeft, Math.max(0, cols - rightWidth - 1)) +
        ' ' +
        normalizedRight;
}

function truncateForLanguage(
  str: string,
  max: number,
  language?: string,
  capabilities?: ThermalPrinterCapabilities,
): string {
  const normalized = normalizeThermalText(str, capabilities);
  return displayCellWidth(normalized) > max
    ? truncateToDisplayCells(normalized, Math.max(1, max - 1)) + '\u2026'
    : normalized;
}

function formatAmount(
  value: number | string,
  currency: string,
  locale: string,
  trimDecimals: boolean = false,
  fractionDigits: number = 2,
): string {
  const amount = Number(value);
  const numeric = Number.isFinite(amount) ? amount : 0;
  const factor = 10 ** fractionDigits;
  const hasDecimals = Math.round(numeric * factor) % factor !== 0;
  const safeLocale = getSafeLatnLocale(locale);
  const formattedNum = numeric
    .toLocaleString(safeLocale, {
      minimumFractionDigits: trimDecimals && !hasDecimals ? 0 : fractionDigits,
      maximumFractionDigits: fractionDigits,
    })
    .replace(/[\u00A0\u202F]/g, ' ');
  return `${currency}${formattedNum}`;
}
