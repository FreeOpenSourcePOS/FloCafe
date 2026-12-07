/** Fallback map and normalizer for Unicode currency symbols and text on ESC/POS thermal printers. */
import {
  GENERIC_THERMAL_CAPABILITIES,
  normalizeThermalText as normalizeThermalTextByCapabilities,
  selectThermalCodePage,
  type ThermalPrinterCapabilities,
} from '@print/thermal-capabilities';
import { normalizeCurrencyToAscii, resolveAsciiCurrencyFallback } from '@print/currency';
import { displayCellWidth, fitThermalLine, truncateToDisplayCells } from '@print/width';
import { RECEIPT_BRANDING_NAME } from './branding';

export {
  CURRENCY_ASCII_MAP,
  isAmbiguousCurrencySymbol,
  normalizeCurrencyToAscii,
  resolveAsciiCurrencyFallback,
  stripCurrencyTokens,
} from '@print/currency';

export function normalizeThermalText(
  text: string,
  capabilities: ThermalPrinterCapabilities = GENERIC_THERMAL_CAPABILITIES,
): string {
  return normalizeThermalTextByCapabilities(text, capabilities);
}

/** Pads a resolved currency symbol to a fixed 2-character slot when shorter than 2 chars. */
export function padCurrencyPrefix(prefix: string): string {
  const prefixWidth = displayCellWidth(prefix);
  return prefixWidth >= 2 ? prefix : ' '.repeat(2 - prefixWidth) + prefix;
}

/** Ensures a BCP-47 locale uses Latin digits for raw ESC/POS numeric formatting. */
export function getSafeLatnLocale(locale: string | undefined): string {
  if (!locale) return 'en-US-u-nu-latn';
  if (/-nu-[a-z0-9]+/i.test(locale)) {
    return locale.replace(/-nu-[a-z0-9]+/i, '-nu-latn');
  }
  if (locale.includes('-u-')) {
    return `${locale}-nu-latn`;
  }
  return `${locale}-u-nu-latn`;
}

/** Resolves the thermal-printable currency prefix for ESC/POS receipt and tax-bill encoders. */
export function resolveEncoderCurrency(
  rawCurrency: string,
  currencyCode: string,
  useUnicode: boolean,
  capabilities?: ThermalPrinterCapabilities,
  rawEscPos = true,
): string {
  // Normalize known currency tokens like IRR (ریال) that generic ESC/POS cannot shape.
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
  if (!rawEscPos) {
    return padCurrencyPrefix(hasSymbol && useUnicode ? rawCurrency : fallbackCurrency);
  }
  return padCurrencyPrefix(hasSymbol && useUnicode ? normalizedCurrency : fallbackCurrency);
}

/** Normalizes and truncates a thermal line to `max` display cells with an ellipsis. */
export function truncateThermalText(
  text: string,
  max: number,
  capabilities?: ThermalPrinterCapabilities,
): string {
  const normalized = normalizeThermalText(text, capabilities);
  return displayCellWidth(normalized) > max
    ? truncateToDisplayCells(normalized, Math.max(1, max - 1)) + '\u2026'
    : normalized;
}

interface PoweredByFooterEncoder {
  align(value: 'center' | 'left'): this;
  size(value: 'small' | 'normal'): this;
  text(value: string): this;
  newline(): this;
}

/** Appends the centered small-print FloPOS branding footer to a thermal encoder. */
export function printPoweredByFooter(enc: PoweredByFooterEncoder, columns: number): void {
  enc
    .align('center')
    .size('small')
    .text(fitThermalLine(RECEIPT_BRANDING_NAME, columns))
    .newline()
    .size('normal')
    .align('left');
}

export function capitalize(text: string): string {
  return text.length > 0 ? text.charAt(0).toUpperCase() + text.slice(1) : text;
}
