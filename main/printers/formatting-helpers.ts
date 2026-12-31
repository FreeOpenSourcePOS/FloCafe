/** Thermal receipt formatting helpers and ESC/POS builder. Pure leaf module with no dependencies on document formatters. */

import CodepageEncoder from '@point-of-sale/codepage-encoder';
import {
  normalizeCurrencyToAscii,
  resolveAsciiCurrencyFallback,
  stripCurrencyTokens,
} from '../../shared/print/currency';
import {
  displayCellWidth,
  fitThermalLine,
  padToDisplayCells,
  truncateToDisplayCells,
  wrapToDisplayCells,
} from '../../shared/print/width';
import {
  escPosCodePageId,
  GENERIC_THERMAL_CAPABILITIES,
  isThermalTextRepresentable,
  mergeThermalCapabilities,
  normalizeThermalText as normalizeThermalTextByCapabilities,
  representableCurrencySymbol,
  selectThermalCodePage,
  type ThermalPrinterCapabilities,
} from '../../shared/print/thermal-capabilities';
import { thermalDisplayWidth, type PrintWarning } from '../../shared/print';
import { applyTextSizeToLines, physicalColumnsForTextSize } from '../../shared/print/text-size';
import {
  encodeRasterUnits,
  rasterCapabilityEnabled,
  type RasterSemanticUnit,
} from '../../shared/print/raster';
import { isGeneratedPrintLanguage } from '../print/print-labels.generated';
import { isExcludedFromBillReceipt } from '../../shared/order-item-status';
import type { PrinterCutMode } from './profiles';

export type { PrintWarning };

const RECEIPT_BRANDING = 'Powered by FloPOS (flopos.com)';

const ESC_POS_CONTROL_TOKEN_RE =
  /\{\/?(?:CENTER|BOLD|DOUBLE_HEIGHT|DOUBLE_WIDTH|FONT_B)\}|\{(?:CUT|FEED|INIT|STORE_NAME|FINANCIAL)\}/g;
const ESC_POS_CONTROL_TOKEN_EXACT_RE =
  /^(?:\{\/?(?:CENTER|BOLD|DOUBLE_HEIGHT|DOUBLE_WIDTH|FONT_B)\}|\{(?:CUT|FEED|INIT|STORE_NAME|FINANCIAL)\})$/;
const ESC_POS_RAW_BYTES_PREFIX_RE = /\{[^{}:]+:/g;
const ESC_POS_BRACE_TOKEN_RE = /\{[^{}]+\}/g;
const ESC_POS_RAW_BYTES_PREFIX_FOLDED = '{RAW_BYTES:';
const STRICT_RAW_BYTES_LINE_RE = /^\{RAW_BYTES:([A-Za-z0-9+/=]+)\}$/;
const ARABIC_SCRIPT_GLOBAL_RE =
  /[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF\uFB50-\uFDFF\uFE70-\uFEFF]/g;
const ARABIC_SHAPING_ALLOWED_GLOBAL_RE = /[\u200C\u200D\u200F\u2026]/g;
const ESCPOS_TEXT_CONTROL_RE = /[\x00-\x1F\x7F]/g;

const TOKEN_FOLD_CAPABILITIES: ThermalPrinterCapabilities = {
  ...GENERIC_THERMAL_CAPABILITIES,
  encoding: { codePages: ['ascii'], preferredCodePage: 'ascii' },
  representability: { scripts: ['ascii', 'latin'] },
  transliteration: { enabled: true },
  raster: { enabled: false, widthDots: 0, maxBandHeight: 0, modes: [] },
};

function foldForTokenCheck(text: string): string {
  return normalizeThermalTextByCapabilities(text, TOKEN_FOLD_CAPABILITIES);
}

/** Keep untrusted text from being interpreted as an ESC/POS line token or raw bytes. */
export function safePrinterText(text: string): string {
  const cleaned = String(text ?? '').replace(ESCPOS_TEXT_CONTROL_RE, '');
  if (!cleaned.includes('{')) return cleaned;
  return cleaned
    .replace(ESC_POS_RAW_BYTES_PREFIX_RE, (prefix) =>
      foldForTokenCheck(prefix) === ESC_POS_RAW_BYTES_PREFIX_FOLDED
        ? `{ ${prefix.slice(1)}`
        : prefix,
    )
    .replace(ESC_POS_BRACE_TOKEN_RE, (token) =>
      ESC_POS_CONTROL_TOKEN_EXACT_RE.test(foldForTokenCheck(token))
        ? `{ ${token.slice(1, -1)} }`
        : token,
    );
}

/** Neutralize ESC/POS tokens and control bytes on each line while preserving explicit `\n` breaks. */
export function safeMultilinePrinterText(text: string): string {
  return String(text ?? '')
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => safePrinterText(line.replace(/\t+/g, ' ')))
    .join('\n');
}

function hasArabicScript(text: string): boolean {
  return /[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF\uFB50-\uFDFF\uFE70-\uFEFF]/.test(text);
}

function makeUnsupportedLineWarning(isStoreName: boolean, text: string): string {
  const label = isStoreName ? 'Store name' : 'Receipt line';
  const why = hasArabicScript(text)
    ? 'it contains Persian/Arabic script and the printer does not declare Arabic shaping support'
    : 'it contains unsupported characters';
  return `${label} was not printed because ${why}: ${text}`;
}

export function itemNameWidth(cols: number, amtLen: number): number {
  return Math.max(1, cols - 4 - amtLen);
}

export function itemAmountWidth(
  order:
    | { items?: Array<{ status?: unknown; total?: number; quantity?: number; addons?: unknown }> }
    | null
    | undefined,
  prefix: string,
  locale: string,
  trimDecimals: boolean,
  cols: number,
  fractionDigits: number = 2,
): number {
  let width = 10;
  for (const item of order?.items ?? []) {
    if (isExcludedFromBillReceipt(item.status)) continue;
    width = Math.max(
      width,
      displayCellWidth(
        formatCurrency(item.total ?? 0, prefix, locale, trimDecimals, fractionDigits),
      ) + 1,
    );
    for (const addon of parseAddons(item.addons)) {
      if (addon?.price) {
        const addonQuantity =
          typeof addon.quantity === 'number' && addon.quantity > 0 ? addon.quantity : 1;
        const itemQuantity = item.quantity === undefined ? 1 : Number(item.quantity) || 0;
        const addonAmount = (Number(addon.price) || 0) * addonQuantity * itemQuantity;
        if (!addonAmount) continue;
        width = Math.max(
          width,
          displayCellWidth(
            formatCurrency(addonAmount, prefix, locale, trimDecimals, fractionDigits),
          ) + 1,
        );
      }
    }
  }
  return Math.min(width, Math.max(1, cols - 5));
}

function normalizeFinancialValue(raw: string): string {
  return String(raw ?? '')
    .trim()
    .replace(/^-\s+/, '-');
}

export function assertFinancialValueFitsColumns(
  value: string,
  cols: number,
  field: string = 'financial value',
): void {
  const normalized = normalizeFinancialValue(value);
  if (!normalized) return;
  const tokens = normalized.split(/\s+/).filter(Boolean);
  if (
    displayCellWidth(normalized) > cols ||
    tokens.some((token) => displayCellWidth(token) > cols)
  ) {
    throw new Error(
      `Receipt ${field} "${normalized}" (${displayCellWidth(normalized)} cells) overflows available line width (${cols} columns)`,
    );
  }
}

export function itemRows(
  item: any,
  nameLen: number,
  amtLen: number,
  cols: number,
  prefix: string,
  locale: string = 'en-US',
  trimDecimals: boolean = false,
  _language: string = 'en',
  fractionDigits: number = 2,
  capabilities?: ThermalPrinterCapabilities,
): string[] {
  const qtyW = 4;
  const productName = normalizeThermalText(
    safePrinterText(String(item.product_name ?? '')),
    capabilities,
  );
  const amount = formatCurrency(item.total, prefix, locale, trimDecimals, fractionDigits);
  const trimmedAmount = normalizeFinancialValue(amount);
  const rawQty = String(item.quantity ?? '').trim();
  assertFinancialValueFitsColumns(rawQty, cols, 'item quantity');
  assertFinancialValueFitsColumns(trimmedAmount, cols, 'item amount');

  const qty = padToDisplayCells(rawQty, qtyW);
  const maxLine1Name = Math.max(1, nameLen - 1);
  const inlineFits =
    nameLen >= 2 &&
    displayCellWidth(rawQty) <= qtyW &&
    nameLen + displayCellWidth(qty) + 1 + displayCellWidth(trimmedAmount) <= cols;

  if (inlineFits) {
    const inlineAmount =
      nameLen + displayCellWidth(qty) + 1 + displayCellWidth(amount) <= cols
        ? amount
        : trimmedAmount;
    if (displayCellWidth(productName) <= maxLine1Name) {
      const label = padToDisplayCells(productName, nameLen) + qty;
      return [label + rightAlign(inlineAmount, cols - displayCellWidth(label))];
    }

    const nameLines = wrapText(productName, maxLine1Name);
    const firstLineName = padToDisplayCells(nameLines[0] || '', nameLen);
    const firstRowLabel = firstLineName + qty;
    const firstRow =
      firstRowLabel + rightAlign(inlineAmount, cols - displayCellWidth(firstRowLabel));

    const result = [firstRow];
    for (let i = 1; i < nameLines.length; i++) {
      result.push(nameLines[i]);
    }
    return result;
  }

  const qtyColWidth = Math.max(qtyW, displayCellWidth(rawQty) + 1);
  if (cols - qtyColWidth >= 2) {
    const stackedNameLen = cols - qtyColWidth;
    const stackedMaxLine1Name = Math.max(1, stackedNameLen - 1);
    const nameLines =
      displayCellWidth(productName) <= stackedMaxLine1Name
        ? [productName]
        : wrapText(productName, stackedMaxLine1Name);
    const firstLineName = padToDisplayCells(nameLines[0] || '', stackedNameLen);
    const firstRow = firstLineName + padToDisplayCells(rawQty, qtyColWidth);
    return [firstRow, ...nameLines.slice(1), padToDisplayCells(trimmedAmount, cols, 'right')];
  }

  const nameLines = wrapText(productName, cols);
  if (displayCellWidth(rawQty) + 1 + displayCellWidth(trimmedAmount) <= cols) {
    return [...nameLines, rawQty + rightAlign(trimmedAmount, cols - displayCellWidth(rawQty))];
  }
  return [
    ...nameLines,
    padToDisplayCells(rawQty, cols, 'right'),
    padToDisplayCells(trimmedAmount, cols, 'right'),
  ];
}

export function addonRows(
  addon: any,
  nameLen: number,
  amtLen: number,
  cols: number,
  prefix: string,
  locale: string = 'en-US',
  trimDecimals: boolean = false,
  _language: string = 'en',
  fractionDigits: number = 2,
  capabilities?: ThermalPrinterCapabilities,
): string[] {
  const addonName = normalizeThermalText(safePrinterText(String(addon.name ?? '')), capabilities);
  const quantity =
    typeof addon.quantity === 'number' && addon.quantity > 1 ? ` x${addon.quantity}` : '';
  const fullName = '  + ' + addonName + quantity;

  if (!addon.price) {
    const lines = wrapText(fullName, cols);
    return lines.map((line) => padToDisplayCells(line, cols));
  }

  const price = formatCurrency(addon.price, prefix, locale, trimDecimals, fractionDigits);
  const trimmedPrice = normalizeFinancialValue(price);
  assertFinancialValueFitsColumns(trimmedPrice, cols, 'addon price');

  if (nameLen >= 1 && nameLen + 1 + displayCellWidth(trimmedPrice) <= cols) {
    const inlinePrice = nameLen + 1 + displayCellWidth(price) <= cols ? price : trimmedPrice;
    if (displayCellWidth(fullName) <= nameLen) {
      const label = padToDisplayCells(fullName, nameLen);
      return [label + rightAlign(inlinePrice, cols - displayCellWidth(label))];
    }

    if (nameLen >= 6 && nameLen <= cols - 4) {
      const nameLines = wrapText(fullName, nameLen);
      const firstLine = padToDisplayCells(nameLines[0] || '', nameLen);
      const firstRow = firstLine + rightAlign(inlinePrice, cols - displayCellWidth(firstLine));

      const result = [firstRow];
      for (let i = 1; i < nameLines.length; i++) {
        result.push('    ' + nameLines[i]);
      }
      return result;
    }
  }

  if (displayCellWidth(fullName) + 1 + displayCellWidth(trimmedPrice) <= cols) {
    const inlinePrice =
      displayCellWidth(fullName) + 1 + displayCellWidth(price) <= cols ? price : trimmedPrice;
    return [fullName + rightAlign(inlinePrice, cols - displayCellWidth(fullName))];
  }

  const nameLines = wrapText(fullName, cols);
  return [...nameLines, padToDisplayCells(trimmedPrice, cols, 'right')];
}

export function financialRows(
  label: string,
  value: string,
  cols: number,
  _language: string = 'en',
  capabilities?: ThermalPrinterCapabilities,
): string[] {
  const trimmedStartValue = String(value ?? '').trimStart();
  const compactValue = normalizeFinancialValue(value);
  assertFinancialValueFitsColumns(compactValue, cols, 'financial amount');
  const normalizedLabel = normalizeThermalText(safePrinterText(label), capabilities);
  const safeLabel =
    capabilities?.raster.enabled === true &&
    !isThermalTextRepresentable(normalizedLabel, capabilities)
      ? normalizedLabel
      : truncateToDisplayCells(normalizedLabel, Math.max(1, cols));
  const labelWidth = displayCellWidth(safeLabel);
  const inlineWidth = Math.max(0, cols - labelWidth - 1);
  if (inlineWidth > 0 && displayCellWidth(value) <= inlineWidth) {
    return [safeLabel + rightAlign(value, cols - labelWidth)];
  }
  if (inlineWidth > 0 && displayCellWidth(trimmedStartValue) <= inlineWidth) {
    return [safeLabel + rightAlign(trimmedStartValue, cols - labelWidth)];
  }
  if (inlineWidth > 0 && displayCellWidth(compactValue) <= inlineWidth) {
    return [safeLabel + rightAlign(compactValue, cols - labelWidth)];
  }
  const stackedValue =
    displayCellWidth(trimmedStartValue) <= cols ? trimmedStartValue : compactValue;
  return [safeLabel, padToDisplayCells(stackedValue, cols, 'right')];
}

export function taxBreakdownRows(
  title: string,
  rate: number | string | null | undefined,
  value: string,
  cols: number,
  language: string = 'en',
  capabilities?: ThermalPrinterCapabilities,
): string[] {
  const hasRate = rate !== null && rate !== undefined && String(rate).trim() !== '';
  const rateToken = hasRate ? `@${String(rate).trim()}%` : '';
  const rateSuffix = hasRate ? ` ${rateToken}` : '';
  if (hasRate) {
    assertFinancialValueFitsColumns(rateToken, cols, 'tax rate');
  }
  const safeTitle = safePrinterText(title);
  const rawLabel = safeTitle + rateSuffix;
  const normalizedRawLabel = normalizeThermalText(rawLabel, capabilities);
  const trimmedValueWidth = displayCellWidth(String(value ?? '').trimStart());
  if (displayCellWidth(normalizedRawLabel) + 1 + trimmedValueWidth <= cols) {
    return financialRows(rawLabel, value, cols, language, capabilities);
  }
  if (hasRate) {
    const normalizedTitle = normalizeThermalText(safeTitle, capabilities);
    const titleWidth = displayCellWidth(normalizedTitle);
    const rateSuffixWidth = displayCellWidth(rateSuffix);
    const inlineTitleBudget = cols - 1 - trimmedValueWidth - rateSuffixWidth;
    if (inlineTitleBudget >= Math.min(titleWidth, 6)) {
      const label = truncate(safeTitle, inlineTitleBudget, language, capabilities) + rateSuffix;
      return financialRows(label, value, cols, language, capabilities);
    }
    const stackedTitleBudget = cols - 1 - rateSuffixWidth;
    if (stackedTitleBudget >= Math.min(titleWidth, 6)) {
      const label = truncate(safeTitle, stackedTitleBudget, language, capabilities) + rateSuffix;
      return financialRows(label, value, cols, language, capabilities);
    }
    const titleLine = truncate(safeTitle, Math.max(1, cols - 1), language, capabilities);
    return [titleLine, ...financialRows(rateToken, value, cols, language, capabilities)];
  }
  const inlineBudget = cols - 1 - trimmedValueWidth;
  const budget =
    inlineBudget >= 1 ? Math.min(Math.max(1, cols - 12), inlineBudget) : Math.max(1, cols - 1);
  const label = truncate(rawLabel, budget, language, capabilities);
  return financialRows(label, value, cols, language, capabilities);
}

export function parseAddons(addons: any): any[] {
  return Array.isArray(addons) ? addons : [];
}

/** The variant a sold order item was resolved from, as persisted on the item. */
export interface ItemVariantSelection {
  name?: string | null;
  sku?: string | null;
}

/** Read an order item's variant snapshot, stored either as JSON text or an object. */
export function parseVariantSelection(value: unknown): ItemVariantSelection | null {
  let candidate = value;
  if (typeof candidate === 'string') {
    if (!candidate) return null;
    try {
      candidate = JSON.parse(candidate);
    } catch {
      return null;
    }
  }
  if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) return null;
  return candidate as ItemVariantSelection;
}

/** Item heading that always names the variant sold. An item without a variant
 * prints exactly its product name, so existing receipts are unchanged. */
export function formatVariantItemHeading(
  productName: string,
  variant: ItemVariantSelection | null,
): string {
  const variantName = String(variant?.name ?? '').trim();
  if (!variantName) return productName;
  const sku = String(variant?.sku ?? '').trim();
  return `${productName} (${variantName})${sku ? ` [${sku}]` : ''}`;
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

export function formatCurrency(
  amount: number,
  prefix: string,
  locale: string = 'en-US',
  trimDecimals: boolean = false,
  fractionDigits: number = 2,
): string {
  const numeric = Number(amount) || 0;
  const factor = 10 ** fractionDigits;
  const hasDecimals = Math.round(numeric * factor) % factor !== 0;
  const safeLocale = getSafeLatnLocale(locale);
  const formattedNum = numeric
    .toLocaleString(safeLocale, {
      minimumFractionDigits: trimDecimals && !hasDecimals ? 0 : fractionDigits,
      maximumFractionDigits: fractionDigits,
    })
    .replace(/[\u00A0\u202F]/g, ' ');
  return prefix + formattedNum;
}

export function rightAlign(text: string, width: number = 24): string {
  return ' '.repeat(Math.max(1, width - displayCellWidth(text))) + text;
}

export function truncate(
  text: string,
  length: number,
  _language: string = 'en',
  capabilities?: ThermalPrinterCapabilities,
): string {
  const normalizedText = normalizeThermalText(
    safePrinterText(String(text ?? '').replace(/[\r\n\t]+/g, ' ')),
    capabilities,
  );
  if (
    capabilities?.raster.enabled === true &&
    !isThermalTextRepresentable(normalizedText, capabilities)
  )
    return normalizedText;
  if (length <= 0) return '';
  if (displayCellWidth(normalizedText) <= length) return normalizedText;
  if (length <= 2) return truncateToDisplayCells(normalizedText, length);
  return truncateToDisplayCells(normalizedText, length - 2) + '..';
}

export function truncateShapedLine(
  text: string,
  length: number,
  arabicShaping: boolean,
  language: string = 'en',
  capabilities?: ThermalPrinterCapabilities,
): string {
  const normalizedText = normalizeThermalText(
    safePrinterText(String(text ?? '').replace(/[\r\n\t]+/g, ' ')),
    capabilities,
  );
  return arabicShaping && hasArabicScript(normalizedText)
    ? truncate(normalizedText, Math.max(1, length), language, capabilities)
    : normalizedText;
}

export function pushWrappedShapedLine(
  lines: string[],
  text: string,
  cols: number,
  arabicShaping: boolean,
  language: string = 'en',
  capabilities?: ThermalPrinterCapabilities,
  formatLine: (line: string, index: number) => string = (line) => line,
): void {
  const safeCols = Math.max(1, cols);
  const normalizedText = normalizeThermalText(
    safePrinterText(String(text ?? '').replace(/[\r\n\t]+/g, ' ')),
    capabilities,
  );
  if (arabicShaping && hasArabicScript(normalizedText)) {
    lines.push(formatLine(truncate(normalizedText, safeCols, language, capabilities), 0));
    return;
  }
  const wrapped = wrapText(normalizedText, safeCols);
  wrapped.forEach((line, index) => {
    lines.push(formatLine(line, index));
  });
}

export function normalizePrintLanguage(language?: string): string {
  return language && isGeneratedPrintLanguage(language) ? language : 'en';
}

export function wrapText(text: string, cols: number): string[] {
  return wrapToDisplayCells(text, cols);
}

export function pushWrapped(
  lines: string[],
  text: string,
  cols: number,
  _language: string = 'en',
  capabilities?: ThermalPrinterCapabilities,
): void {
  const multilineSafe = safeMultilinePrinterText(text);
  if (
    capabilities?.raster.enabled === true &&
    !isThermalTextRepresentable(multilineSafe, capabilities)
  ) {
    lines.push(multilineSafe);
    return;
  }
  const normalized = normalizeThermalText(
    safePrinterText(multilineSafe.replace(/\n+/g, ' ')),
    capabilities,
  );
  for (const line of wrapText(normalized, cols)) lines.push(line);
}

/** Centred counterpart of {@link pushWrapped}. */
export function pushCenteredWrapped(
  lines: string[],
  text: string,
  cols: number,
  _language: string = 'en',
  capabilities?: ThermalPrinterCapabilities,
): void {
  const multilineSafe = safeMultilinePrinterText(text);
  if (
    capabilities?.raster.enabled === true &&
    !isThermalTextRepresentable(multilineSafe, capabilities)
  ) {
    lines.push('{CENTER}' + multilineSafe + '{/CENTER}');
    return;
  }
  const normalized = normalizeThermalText(
    safePrinterText(multilineSafe.replace(/\n+/g, ' ')),
    capabilities,
  );
  for (const line of wrapText(normalized, cols)) lines.push('{CENTER}' + line + '{/CENTER}');
}

export function appendPoweredByFooter(lines: string[], cols: number = 48): void {
  lines.push('', '');
  for (const line of wrapText(RECEIPT_BRANDING, cols)) {
    lines.push('{CENTER}{FONT_B}' + line + '{/FONT_B}{/CENTER}');
  }
}

export function normalizeThermalText(
  text: string,
  capabilities: ThermalPrinterCapabilities = GENERIC_THERMAL_CAPABILITIES,
): string {
  if (capabilities.raster.enabled === true && !isThermalTextRepresentable(text, capabilities))
    return safePrinterText(text);
  return safePrinterText(normalizeThermalTextByCapabilities(text, capabilities));
}

export function maskPhoneOnReceipt(phone: string): string {
  if (!phone || phone.length < 4) return phone;
  return 'x'.repeat(phone.length - 4) + phone.slice(-4);
}

export function resolveCurrencyPrefix(
  symbol: string,
  useUnicode: boolean,
  capabilities?: ThermalPrinterCapabilities,
  preserveConfiguredSymbol = false,
  currencyCode?: string,
): string {
  const normalizedSymbol = preserveConfiguredSymbol ? symbol : symbol === 'ریال' ? 'IRR' : symbol;
  if (preserveConfiguredSymbol) return normalizedSymbol;
  const isAsciiSafe = /^[\x00-\x7F]+$/.test(normalizedSymbol);
  const fallbackCurrency = currencyCode || normalizedSymbol.slice(0, 3).toUpperCase() || 'Rs';
  const candidateFallback =
    resolveAsciiCurrencyFallback(normalizedSymbol, currencyCode) || fallbackCurrency;
  const mappedFallback = /^[\x00-\x7F]*$/.test(candidateFallback)
    ? candidateFallback
    : currencyCode || '';
  const rawPrefix = capabilities
    ? (representableCurrencySymbol(normalizedSymbol, capabilities) ?? mappedFallback)
    : normalizedSymbol.trim().length > 0 && (useUnicode || isAsciiSafe)
      ? normalizedSymbol
      : mappedFallback;
  const prefix = rawPrefix;
  const prefixWidth = displayCellWidth(prefix);
  return prefixWidth >= 3 ? prefix : ' '.repeat(3 - prefixWidth) + prefix;
}

export function appendCashDrawerPulse(data: Buffer): Buffer {
  return Buffer.concat([data, Buffer.from([0x1b, 0x70, 0x00, 0x19, 0xfa])]);
}

export interface RasterLineUnit {
  readonly lineIndex: number;
  readonly lineCount?: number;
  readonly unit: RasterSemanticUnit;
}

export function buildEscPos(
  lines: string[],
  _useUnicode: boolean = false,
  options: {
    cutMode?: PrinterCutMode;
    /** Lines fed before the cut. Default: 5. */
    cutFeedLines?: number;
    arabicShaping?: boolean;
    columns?: number;
    language?: string;
    capabilities?: ThermalPrinterCapabilities;
    rasterUnits?: readonly RasterLineUnit[];
    rasterFailures?: readonly { lineIndex: number; lineCount: number; financial: boolean }[];
    financialLineRanges?: readonly { lineIndex: number; lineCount: number }[];
  } = {},
  warnings?: PrintWarning[],
): Buffer<ArrayBuffer> {
  const buf: number[] = [];
  const textSize = options.capabilities?.textSize ?? 'normal';
  const fitColumns =
    Number.isInteger(options.columns) && (options.columns as number) > 0
      ? physicalColumnsForTextSize(options.columns as number, textSize)
      : undefined;
  if (textSize !== 'normal') lines = applyTextSizeToLines(lines, textSize);
  const useLegacyUnicode = options.capabilities === undefined && _useUnicode;
  const capabilities = mergeThermalCapabilities(options.capabilities, options.arabicShaping);
  const hasNativeCodePage = capabilities.encoding.codePages.some(
    (codePage) => codePage !== 'ascii',
  );
  let activeCodePage = capabilities.encoding.preferredCodePage;
  const rasterEntries = options.rasterUnits ?? [];
  const rasterFailures = options.rasterFailures ?? [];
  const financialLineRanges = options.financialLineRanges ?? [];
  const rasterByLine = new Map<number, (typeof rasterEntries)[number]['unit']>();
  const rasterLineCounts = new Map<number, number>();
  const rasterRanges: Array<{ start: number; end: number }> = [];
  const failedRasterRanges: Array<{ start: number; end: number }> = [];
  for (const entry of rasterEntries)
    rasterLineCounts.set(entry.lineIndex, (rasterLineCounts.get(entry.lineIndex) ?? 0) + 1);
  const encodedRasterByLine = new Map<number, Uint8Array>();
  let financialRasterFailure = rasterFailures.some((failure) => failure.financial);
  let financialTextFailure = false;
  for (const entry of rasterEntries) {
    const lineCount = entry.lineCount ?? 1;
    const lineIndexValid =
      Number.isSafeInteger(entry.lineIndex) &&
      entry.lineIndex >= 0 &&
      Number.isSafeInteger(lineCount) &&
      lineCount > 0 &&
      entry.lineIndex + lineCount <= lines.length;
    const financial = entry.unit.financial === true;
    const overlaps =
      lineIndexValid &&
      rasterRanges.some(
        (range) => entry.lineIndex < range.end && entry.lineIndex + lineCount > range.start,
      );
    const bindingError = !lineIndexValid
      ? 'Raster unit line range is outside the print document'
      : (rasterLineCounts.get(entry.lineIndex) ?? 0) > 1 || overlaps
        ? 'Multiple raster units share one line index'
        : null;
    if (bindingError) {
      if (financial) financialRasterFailure = true;
      if (warnings)
        warnings.push({
          field: financial ? 'financial row' : 'receipt line',
          text: entry.unit.unitId,
          message: bindingError,
          kind: financial ? 'financial' : 'line',
        });
      continue;
    }
    try {
      if (!rasterCapabilityEnabled(capabilities))
        throw new Error('Raster output is not enabled for this printer profile');
      encodedRasterByLine.set(entry.lineIndex, encodeRasterUnits([entry.unit], capabilities));
      rasterByLine.set(entry.lineIndex, entry.unit);
      rasterRanges.push({ start: entry.lineIndex, end: entry.lineIndex + lineCount });
    } catch (error) {
      failedRasterRanges.push({ start: entry.lineIndex, end: entry.lineIndex + lineCount });
      if (financial) financialRasterFailure = true;
      const message = error instanceof Error ? error.message : String(error);
      if (!warnings) throw new Error(message);
      warnings.push({
        field: financial ? 'financial row' : 'receipt line',
        text: entry.unit.unitId,
        message,
        kind: financial ? 'financial' : 'line',
      });
    }
  }
  if (financialRasterFailure) return Buffer.alloc(0);

  let activeBold = false;
  const resetAllStyles = () => {
    buf.push(0x1b, 0x45, 0x00);
    buf.push(0x1b, 0x21, 0x00);
    buf.push(0x1b, 0x61, 0x00);
    activeBold = false;
  };

  for (let lineIndex = 0; lineIndex < lines.length; lineIndex += 1) {
    if (
      rasterFailures.some(
        (failure) =>
          Number.isSafeInteger(failure.lineIndex) &&
          Number.isSafeInteger(failure.lineCount) &&
          failure.lineIndex <= lineIndex &&
          lineIndex < failure.lineIndex + failure.lineCount,
      )
    )
      continue;
    if (failedRasterRanges.some((range) => range.start <= lineIndex && lineIndex < range.end))
      continue;
    let line = lines[lineIndex];
    const rasterUnit = rasterByLine.get(lineIndex);
    if (rasterUnit) {
      const rasterBytes = encodedRasterByLine.get(lineIndex);
      if (rasterBytes) {
        resetAllStyles();
        buf.push(...rasterBytes);
        resetAllStyles();
      }
      continue;
    }
    if (rasterRanges.some((range) => range.start < lineIndex && lineIndex < range.end)) continue;
    const rawBytesMatch = STRICT_RAW_BYTES_LINE_RE.exec(line);
    if (rawBytesMatch) {
      const raw = Buffer.from(rawBytesMatch[1], 'base64');
      resetAllStyles();
      buf.push(...raw);
      resetAllStyles();
      continue;
    }
    if (line.trim() === '{INIT}') {
      buf.push(0x1b, 0x40);
      resetAllStyles();
      if (!useLegacyUnicode && activeCodePage !== 'ascii') {
        buf.push(0x1b, 0x74, escPosCodePageId(activeCodePage));
      }
      const areaDots = capabilities.printAreaDots;
      if (areaDots) buf.push(0x1d, 0x57, areaDots & 0xff, areaDots >> 8);
      continue;
    }

    if (line.trim() === '{FEED}') {
      buf.push(0x1b, 0x64, 0x05);
      continue;
    }

    if (line.trim() === '{CUT}') {
      buf.push(0x1b, 0x64, options.cutFeedLines ?? 0x05);
      if (options.cutMode === 'partial') {
        buf.push(0x1d, 0x56, 0x42, 0x00);
      } else {
        buf.push(0x1d, 0x56, 0x00);
      }
      continue;
    }

    if (!useLegacyUnicode && !hasNativeCodePage) line = normalizeCurrencyToAscii(line);
    line = normalizeThermalTextByCapabilities(
      line,
      capabilities.raster.enabled
        ? { ...capabilities, raster: { ...capabilities.raster, enabled: false } }
        : capabilities,
    );

    const isStoreName = line.includes('{STORE_NAME}');
    const isFinancial =
      line.includes('{FINANCIAL}') ||
      financialLineRanges.some(
        (range) =>
          Number.isSafeInteger(range.lineIndex) &&
          Number.isSafeInteger(range.lineCount) &&
          range.lineIndex <= lineIndex &&
          lineIndex < range.lineIndex + range.lineCount,
      );
    // A printer command is a byte sequence, so the C0 range is stripped from every
    // line before anything else looks at it. It used to sit inside the non-ASCII
    // branch below, which meant a pure-ASCII line — an English order note, say —
    // never reached it and its ESC/GS bytes went to the wire. The renderer's own
    // sequences are unaffected: they are pushed straight to `buf`, never carried
    // in a line.
    line = line.replace(/[\r\n\t]+/g, ' ').replace(ESCPOS_TEXT_CONTROL_RE, '');
    line = line.replace(/\{STORE_NAME\}/g, '');
    let printableLine = line.replace(ESC_POS_CONTROL_TOKEN_RE, '');
    const lineBold = line.includes('{BOLD}');
    const lineDH = line.includes('{DOUBLE_HEIGHT}');
    let lineDW = line.includes('{DOUBLE_WIDTH}');
    const lineFontB = line.includes('{FONT_B}');
    const center = line.startsWith('{CENTER}') && line.includes('{/CENTER}');
    if (lineDW && fitColumns !== undefined) {
      const styleText = stripCurrencyTokens(printableLine);
      const columns = fitColumns;
      if (
        thermalDisplayWidth(styleText) > Math.floor(columns / 2) &&
        thermalDisplayWidth(styleText) <= columns
      ) {
        line = line.replace(/\{DOUBLE_WIDTH\}|\{\/DOUBLE_WIDTH\}/g, '');
        lineDW = false;
        printableLine = line.replace(ESC_POS_CONTROL_TOKEN_RE, '');
      }
    }
    const textWithoutSupportedCurrency = stripCurrencyTokens(printableLine);
    // Prefer a page that also has the currency symbol, or the symbol is encoded as "?".
    const selectedCodePage =
      selectThermalCodePage(printableLine, capabilities) ??
      selectThermalCodePage(textWithoutSupportedCurrency, capabilities);
    if (/[^\x00-\x7F]/.test(textWithoutSupportedCurrency)) {
      const arabicOnly =
        capabilities.shaping.arabic &&
        hasArabicScript(printableLine) &&
        !/[^\x00-\x7F]/.test(
          textWithoutSupportedCurrency
            .replace(ARABIC_SCRIPT_GLOBAL_RE, '')
            .replace(ARABIC_SHAPING_ALLOWED_GLOBAL_RE, ''),
        );
      const codePageRepresentable = isThermalTextRepresentable(
        textWithoutSupportedCurrency,
        capabilities,
      );
      if (!arabicOnly && !codePageRepresentable) {
        if (isFinancial) financialTextFailure = true;
        if (warnings) {
          const text = printableLine.trim();
          warnings.push({
            field: isFinancial ? 'financial row' : isStoreName ? 'store name' : 'receipt line',
            text,
            message: makeUnsupportedLineWarning(isStoreName, text),
            kind: isFinancial ? 'financial' : 'line',
          });
        }
        continue;
      }
      printableLine = line.replace(ESC_POS_CONTROL_TOKEN_RE, '');
      if (fitColumns !== undefined) {
        const maxCols = lineDW ? Math.floor(fitColumns / 2) : fitColumns;
        line = truncate(printableLine, Math.max(1, maxCols), options.language, capabilities);
      }
    }

    line = line.replace(ESC_POS_CONTROL_TOKEN_RE, '');
    if (fitColumns !== undefined) {
      line = fitThermalLine(line, fitColumns, lineDW);
    }

    buf.push(0x1b, 0x61, center ? 0x01 : 0x00);

    let mode = 0;
    if (lineDH) mode |= 0x10;
    if (lineDW) mode |= 0x20;
    if (lineBold) mode |= 0x08;
    if (lineFontB) mode |= 0x01;
    buf.push(0x1b, 0x21, mode);
    if (selectedCodePage && selectedCodePage !== activeCodePage && !useLegacyUnicode) {
      buf.push(0x1b, 0x74, escPosCodePageId(selectedCodePage));
      activeCodePage = selectedCodePage;
    }

    if (lineBold) {
      buf.push(0x1b, 0x45, 0x01);
      activeBold = true;
    } else if (activeBold) {
      buf.push(0x1b, 0x45, 0x00);
      activeBold = false;
    }

    const encodedText =
      !useLegacyUnicode && selectedCodePage
        ? CodepageEncoder.encode(line, selectedCodePage)
        : Buffer.from(line, 'utf8');
    buf.push(...encodedText);
    buf.push(0x0a);
  }

  return financialTextFailure ? Buffer.alloc(0) : Buffer.from(buf);
}
