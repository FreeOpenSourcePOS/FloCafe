/** Shared logic to skip unsupported characters and preserve printing on ESC/POS encoders. */
import axios from 'axios';
import { normalizeCurrencyToAscii, normalizeThermalText, stripCurrencyTokens } from './unicode';
import {
  hasArabicScript,
  isArabicShapingSafeLine as isCapabilityArabicShapingSafeLine,
  isThermalTextRepresentable,
  mergeThermalCapabilities,
  selectThermalCodePage,
  type ThermalPrinterCapabilities,
} from '@print/thermal-capabilities';
import { containsRtlScript } from '@print/direction';
import {
  encodeRasterUnits,
  rasterCapabilityEnabled,
  type RasterStyle,
  type RasterTextLayout,
} from '@print/raster';
import { paintRasterRequest, type RasterCanvas } from '@print/raster-canvas';
import { mergeRasterFallbackWarnings, type PrintWarning } from '@print/warnings';
import { displayCellWidth, wrapToDisplayCells } from '@print/width';
import { sanitizePrinterErrorDetail } from '../operation-failure';
import {
  currentHintPlatform,
  printFailureHint,
  type PrintHintTranslator,
} from './print-failure-help';
import { createPrintTranslator, resolveActiveUiLanguage } from './print-document';

export interface PrintErrorToastOptions {
  /** `failure_class` from the printer error. */
  failureClass?: string | null;
  /** Live cause read from the printer; wins over `failureClass`. */
  cause?: string | null;
  /** `connection_type` from the printer error. */
  connectionType?: string | null;
}

export type { PrintWarning } from '@print/warnings';

export function hasUnsupportedPrinterChars(text: string): boolean {
  return /[^\x00-\x7F]/.test(stripCurrencyTokens(text));
}

export { hasArabicScript };

/** True when a line contains only ASCII plus Arabic/Persian script for shaping printers. */
export const isArabicShapingSafeLine = isCapabilityArabicShapingSafeLine;

export function makePrintWarning(text: string, isStoreName = false): PrintWarning {
  const field = isStoreName ? 'store name' : 'receipt line';
  const label = isStoreName ? 'Store name' : 'Receipt line';
  const why = hasArabicScript(text)
    ? 'it contains Persian/Arabic script and the printer cannot shape it'
    : 'it contains unsupported characters';
  return { field, text, message: `${label} was not printed because ${why}: ${text}`, kind: 'line' };
}

function makeRasterFallbackWarning(detail: unknown): PrintWarning {
  const message =
    detail instanceof Error
      ? detail.message
      : typeof detail === 'string' && detail.length > 0
        ? detail
        : 'Raster rendering failed';
  const financial = message.startsWith('Receipt not printed:');
  return {
    field: financial ? 'financial row' : 'raster renderer',
    text: '',
    message: `${message}. Native thermal output was used instead.`,
    kind: financial ? 'financial' : 'configuration',
  };
}

/** Warnings for native bytes that print because the main process returned no raster result. */
export function failedRasterWarnings(
  native: readonly PrintWarning[],
  detail: unknown,
): PrintWarning[] {
  return mergeRasterFallbackWarnings(native, [makeRasterFallbackWarning(detail)]);
}

function billTemplateSource(value: unknown): 'core' | 'non-core' {
  let selection: unknown = value;
  if (typeof selection === 'string') {
    const trimmed = selection.trim();
    if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
      try {
        selection = JSON.parse(trimmed);
      } catch {
        selection = trimmed;
      }
    } else {
      selection = trimmed.toLowerCase();
    }
  }
  if (selection && typeof selection === 'object' && !Array.isArray(selection)) {
    const source = (selection as { source?: unknown }).source;
    return source === 'core' ? 'core' : 'non-core';
  }
  return selection === 'classic' || selection === 'compact' ? 'core' : 'non-core';
}

export {
  hasFinancialPrintWarning,
  makeFinancialPrintRefusalMessage,
  mergeRasterFallbackWarnings,
} from '@print/warnings';

export function makeBillTemplateFallbackWarning(value: unknown): PrintWarning | null {
  if (billTemplateSource(value) === 'core') return null;
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  return {
    field: 'bill_template',
    text: text || 'unknown',
    message:
      'The selected bill template is not supported on this print path, so the built-in receipt layout was used.',
    kind: 'configuration',
  };
}

/** C0 controls and DEL must never reach raw ESC/POS output (#437 review). */
const ESCPOS_TEXT_CONTROL_RE = /[\x00-\x1F\x7F]/g;

type BrowserRasterCanvasFactory = (() => RasterCanvas) | null;
let customBrowserRasterCanvasFactory: BrowserRasterCanvasFactory | undefined;

export function setBrowserRasterCanvasFactory(
  factory: BrowserRasterCanvasFactory | undefined,
): void {
  customBrowserRasterCanvasFactory = factory;
}

function resolveBrowserRasterCanvasFactory(): BrowserRasterCanvasFactory {
  if (customBrowserRasterCanvasFactory !== undefined) return customBrowserRasterCanvasFactory;
  if (typeof document !== 'undefined' && typeof document.createElement === 'function') {
    const probe = document.createElement('canvas') as unknown as Partial<RasterCanvas> | null;
    if (probe && typeof probe.getContext === 'function') {
      return () => document.createElement('canvas') as unknown as RasterCanvas;
    }
  }
  const GlobalOffscreenCanvas = (
    globalThis as { OffscreenCanvas?: new (width: number, height: number) => RasterCanvas }
  ).OffscreenCanvas;
  if (typeof GlobalOffscreenCanvas === 'function') {
    return () => new GlobalOffscreenCanvas(1, 1);
  }
  return null;
}

function resolveFinancialRasterLayout(sanitized: string): RasterTextLayout | undefined {
  const stackedMatch = sanitized.match(/^([^\n]*\S[^\n]*)\n\s*(\S[^\n]*)$/);
  if (stackedMatch) {
    return {
      kind: 'financial-summary',
      columns: [
        { text: stackedMatch[1].trimEnd(), align: 'left' },
        { text: stackedMatch[2].trim(), align: 'right' },
      ],
    };
  }
  const multiSpaceMatch = sanitized.match(/^(\s*\S+(?:\s\S+)*?)\s{2,}(\S.*)$/);
  if (multiSpaceMatch) {
    return {
      kind: 'financial-summary',
      columns: [
        { text: multiSpaceMatch[1], align: 'left' },
        { text: multiSpaceMatch[2].trim(), align: 'right' },
      ],
    };
  }
  const singleSpaceAmountMatch = sanitized.match(/^(.*\S)\s+(\S*\d\S*)$/);
  if (singleSpaceAmountMatch) {
    return {
      kind: 'financial-summary',
      columns: [
        { text: singleSpaceAmountMatch[1], align: 'left' },
        { text: singleSpaceAmountMatch[2], align: 'right' },
      ],
    };
  }
  return undefined;
}

function boundShapedText(text: string, maxCols?: number): string {
  if (!maxCols || maxCols <= 0 || displayCellWidth(text) <= maxCols) return text;

  const ellipsis = '…';
  const targetCols = Math.max(0, maxCols - displayCellWidth(ellipsis));
  let bounded = '';
  let width = 0;
  for (const character of text) {
    const characterWidth = displayCellWidth(character);
    if (width + characterWidth > targetCols) break;
    bounded += character;
    width += characterWidth;
  }
  return bounded + ellipsis;
}

/**
 * Rows of at most `maxCols` display cells. A shaped printer never wraps
 * its own raw bytes, so an over-wide line must become rows here or be cut.
 */
export function wrapPrinterText(text: string, maxCols: number): string[] {
  if (maxCols <= 0) return [text];
  return wrapToDisplayCells(text, maxCols);
}

/**
 * The row without accents, for when its image cannot be drawn. In a financial row, letters that
 * expand (œ to oe) take space from the gap before the amount. Null when other text remains or the
 * amount would wrap.
 */
function accentFreeRow(
  value: string,
  capabilities: ThermalPrinterCapabilities,
  financial: boolean,
): string | null {
  const native = { ...capabilities, raster: { ...capabilities.raster, enabled: false } };
  // No code page is selected for this row, so currency symbols must be ASCII too.
  const text = normalizeCurrencyToAscii(normalizeThermalText(value, native)).replace(
    /\u2026/g,
    '.',
  );
  if (/[^\x00-\x7F]/.test(text)) return null;
  const surplus = displayCellWidth(text) - displayCellWidth(value);
  if (surplus <= 0 || !financial) return text;
  const gap = [...text.matchAll(/ {2,}/g)].at(-1);
  if (!gap || gap[0].length <= surplus) return null;
  return text.slice(0, gap.index) + text.slice(gap.index + surplus);
}

/** Writes value to an encoder if characters are representable, recording a warning otherwise. */
export function safePrinterText<T extends { text(value: string): T }>(
  enc: T,
  value: string,
  warnings: PrintWarning[] | undefined,
  isStoreName = false,
  arabicShaping = false,
  centerCols?: number,
  maxCols?: number,
  language?: string,
  financial = false,
  useUnicode = true,
  capabilities?: ThermalPrinterCapabilities,
): T {
  if (!value) return enc;
  const thermalCapabilities = mergeThermalCapabilities(capabilities, arabicShaping);
  const useLegacyUnicode = capabilities === undefined && useUnicode;
  const printableValue = normalizeThermalText(value, thermalCapabilities);
  const hasNativeCodePage = thermalCapabilities.encoding.codePages.some(
    (codePage) => codePage !== 'ascii',
  );
  const printerValue = (
    !useLegacyUnicode && !hasNativeCodePage
      ? normalizeCurrencyToAscii(printableValue)
      : printableValue
  ).replace(/\u2026/g, useUnicode && arabicShaping ? '\u2026' : '.');
  const hasUnsupported = hasUnsupportedPrinterChars(printerValue);
  const shapingSafe =
    thermalCapabilities.shaping.arabic && isCapabilityArabicShapingSafeLine(printerValue);
  const representable =
    !hasUnsupported ||
    (isThermalTextRepresentable(printerValue, thermalCapabilities) && !shapingSafe);
  if (hasUnsupported) {
    if (shapingSafe) {
      const sanitized = printerValue.replace(ESCPOS_TEXT_CONTROL_RE, '');
      if (!sanitized) {
        const warning = makePrintWarning(value, isStoreName);
        if (financial) warning.kind = 'financial';
        warnings?.push(warning);
        return enc;
      }
      if ('raw' in enc && typeof (enc as { raw?: (data: Uint8Array) => T }).raw === 'function') {
        let payloadText = boundShapedText(sanitized, maxCols ?? centerCols);
        const alignableEnc = enc as T & { align?: (alignment: 'left' | 'center') => T };
        const centerRawLine =
          centerCols !== undefined && centerCols > 0 && typeof alignableEnc.align === 'function';
        if (centerRawLine) {
          const pad = Math.max(0, Math.floor((centerCols - displayCellWidth(payloadText)) / 2));
          payloadText = ' '.repeat(pad) + payloadText;
          alignableEnc.align?.('left');
        }
        try {
          return (enc as { raw: (data: Uint8Array) => T }).raw(
            new TextEncoder().encode(payloadText),
          );
        } finally {
          if (centerRawLine) alignableEnc.align?.('center');
        }
      }
      return enc.text(boundShapedText(sanitized, maxCols));
    }
    if (!representable) {
      const sanitized = value.replace(/\r\n?/g, '\n').replace(/[\x00-\x09\x0B-\x1F\x7F]/g, '');
      const canvasFactory = resolveBrowserRasterCanvasFactory();
      if (
        sanitized &&
        rasterCapabilityEnabled(thermalCapabilities, 'mixed') &&
        canvasFactory &&
        'raw' in enc &&
        typeof (enc as { raw?: (data: Uint8Array) => T }).raw === 'function'
      ) {
        const align: 'left' | 'center' =
          centerCols !== undefined && centerCols > 0 ? 'center' : 'left';
        const textSize = thermalCapabilities.textSize ?? 'normal';
        const styles: RasterStyle[] = isStoreName
          ? ['bold', 'double-height', 'double-width']
          : textSize === 'extra_large'
            ? ['double-height', 'double-width']
            : textSize === 'large'
              ? ['double-height']
              : ['normal'];
        const layout = financial ? resolveFinancialRasterLayout(sanitized) : undefined;
        const rasterResult = paintRasterRequest(
          {
            version: 1,
            requestId: 'webusb-line',
            text: sanitized,
            widthDots: thermalCapabilities.raster.widthDots,
            maxBandHeight: thermalCapabilities.raster.maxBandHeight,
            direction: containsRtlScript(sanitized) ? 'rtl' : 'ltr',
            align,
            ...(layout ? { layout } : {}),
            style: styles[0],
            styles,
            financial,
            maxLines: 16,
            ...(thermalCapabilities.raster.font
              ? { bundledFont: thermalCapabilities.raster.font }
              : {}),
          },
          canvasFactory,
        );
        let failure: string;
        if (rasterResult.ok) {
          try {
            const rasterBytes = encodeRasterUnits([rasterResult.unit], thermalCapabilities);
            return (enc as { raw: (data: Uint8Array) => T }).raw(rasterBytes);
          } catch (error) {
            const detail = error instanceof Error ? error.message : String(error);
            failure = `Raster rendering failed: ${detail}`;
          }
        } else {
          failure = `Raster rendering failed (${rasterResult.code}): ${rasterResult.detail}`;
        }
        const failureWarning: PrintWarning = {
          field: financial ? 'financial row' : isStoreName ? 'store name' : 'receipt line',
          text: value.trim(),
          message: failure,
          kind: financial ? 'financial' : 'line',
        };
        const accentFree = accentFreeRow(sanitized, thermalCapabilities, financial);
        if (accentFree === null) {
          warnings?.push(failureWarning);
          return enc;
        }
        for (const notice of mergeRasterFallbackWarnings([], [failureWarning]))
          if (!warnings?.some((warning) => warning.message === notice.message))
            warnings?.push(notice);
        return enc.text(accentFree);
      }
      const warning = makePrintWarning(value, isStoreName);
      if (financial) warning.kind = 'financial';
      warnings?.push(warning);
      return enc;
    }
  }
  const codePage = selectThermalCodePage(printerValue, thermalCapabilities);
  if (
    thermalCapabilities.shaping.arabic &&
    !hasNativeCodePage &&
    'raw' in enc &&
    typeof (enc as { raw?: (data: Uint8Array) => T }).raw === 'function'
  ) {
    const sanitized = printerValue.replace(ESCPOS_TEXT_CONTROL_RE, '');
    return (enc as { raw: (data: Uint8Array) => T }).raw(new TextEncoder().encode(sanitized));
  }
  if (
    codePage &&
    codePage !== 'ascii' &&
    'codepage' in enc &&
    typeof (enc as { codepage?: (value: string) => T }).codepage === 'function'
  ) {
    (enc as { codepage: (value: string) => T }).codepage(codePage);
  }
  return enc.text(printerValue);
}

/** Extracts error string from an unknown error or API Axios response. */
export function extractPrinterErrorMessage(err: unknown): string {
  if (!err) return '';
  const maybeAxios = err as {
    response?: { data?: { detail?: unknown; error?: unknown } };
    detail?: unknown;
    message?: unknown;
  };
  const detail = maybeAxios.response?.data?.detail;
  if (typeof detail === 'string' && detail.trim()) return sanitizePrinterErrorDetail(detail.trim());
  const error = maybeAxios.response?.data?.error;
  if (typeof error === 'string' && error.trim()) return sanitizePrinterErrorDetail(error.trim());
  if (typeof maybeAxios.detail === 'string' && maybeAxios.detail.trim()) {
    return sanitizePrinterErrorDetail(maybeAxios.detail.trim());
  }
  if (err instanceof Error && typeof err.message === 'string' && err.message.trim()) {
    return sanitizePrinterErrorDetail(err.message.trim());
  }
  return typeof err === 'string' ? sanitizePrinterErrorDetail(err.trim()) : '';
}

type PrintErrorFields = { failure_class?: unknown; cause?: unknown; connection_type?: unknown };

/**
 * Reads `failure_class` and `cause` from a printer API error (`response.data`) or a
 * `PrinterOperationError` (own fields), so the toast can name the fix.
 */
export function extractPrintErrorToastOptions(err: unknown): PrintErrorToastOptions {
  const error = err as (PrintErrorFields & { response?: { data?: PrintErrorFields } }) | null;
  const data = error?.response?.data ?? error;
  return {
    failureClass: typeof data?.failure_class === 'string' ? data.failure_class : null,
    cause: typeof data?.cause === 'string' ? data.cause : null,
    connectionType: typeof data?.connection_type === 'string' ? data.connection_type : null,
  };
}

/** Matches only the Windows PRINTER_ATTRIBUTE_WORK_OFFLINE message (main/printers/thermal.ts), not generic offline/disconnected statuses. */
const PRINTER_OFFLINE_DETAIL_RE = /\buse printer offline\b/i;

/** Translator bootstrap outside React backed by the shared cached locale bundle. */
function bootstrapPrinterTranslator(): ((key: string) => string) | null {
  try {
    return createPrintTranslator(resolveActiveUiLanguage());
  } catch {
    return null;
  }
}

function printerOfflineFixHint(): string {
  return (
    bootstrapPrinterTranslator()?.('printWarnings.printerOfflineHint') ??
    "Printer isn't responding. Make sure it's powered on and connected, then check Windows: open the printer's queue and turn off \"Use Printer Offline\" if it's checked."
  );
}

/** The fix step for the reported cause or failure class, or null when the detail alone reads fine. */
function failureFixHint(detail?: string, options?: PrintErrorToastOptions): string | null {
  if (!detail && !options?.failureClass && !options?.cause) return null;
  const t = bootstrapPrinterTranslator();
  if (!t) return null;
  return printFailureHint({ ...options, detail, platform: currentHintPlatform() }, t);
}

/** Formats a user-facing receipt print error message with operational detail when available. */
export function formatReceiptErrorToast(
  detail?: string,
  fallbackTranslation = 'Receipt print failed',
  options?: PrintErrorToastOptions,
): string {
  const msg = sanitizePrinterErrorDetail(detail);
  if (msg.startsWith('Receipt not printed:')) return msg;
  const fixHint = failureFixHint(msg, options);
  if (fixHint) return fixHint;
  if (PRINTER_OFFLINE_DETAIL_RE.test(msg)) return printerOfflineFixHint();
  if (msg && msg !== 'print failed' && msg !== 'Print failed') {
    return `${fallbackTranslation} (${msg})`;
  }
  return fallbackTranslation;
}

/** Formats a user-facing KOT print error message with operational detail when available. */
export function formatKotErrorToast(
  detail?: string,
  fallbackTranslation = 'KOT print failed',
  options?: PrintErrorToastOptions,
): string {
  const msg = sanitizePrinterErrorDetail(detail);
  const fixHint = failureFixHint(msg, options);
  if (fixHint) return fixHint;
  if (PRINTER_OFFLINE_DETAIL_RE.test(msg)) return printerOfflineFixHint();
  if (msg && msg !== 'print failed' && msg !== 'KOT print failed') {
    return `${fallbackTranslation}: ${msg}`;
  }
  return fallbackTranslation;
}

/** Formats a settings-tab printer save/delete/test failure toast. */
export function formatPrinterSettingsErrorMessage(
  err: unknown,
  fallback: string,
  tAll: PrintHintTranslator,
  platform?: string | null,
  options?: { includePlainError?: boolean },
): string {
  const hint = printFailureHint({ ...extractPrintErrorToastOptions(err), platform }, tAll);
  if (hint) return hint;
  if (axios.isAxiosError(err)) {
    const apiError = err.response?.data?.error;
    if (typeof apiError === 'string' && apiError.trim()) {
      const detail = sanitizePrinterErrorDetail(apiError);
      if (detail) return detail === fallback ? fallback : `${fallback}: ${detail}`;
    }
  }
  if (options?.includePlainError && err instanceof Error && !axios.isAxiosError(err)) {
    const detail = sanitizePrinterErrorDetail(err.message);
    if (detail) return detail === fallback ? fallback : `${fallback}: ${detail}`;
  }
  return fallback;
}
