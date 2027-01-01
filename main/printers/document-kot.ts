/** PrintDocument v1 kitchen order ticket renderer; maps KotDocument onto ESC/POS token-line layout. */

import { parseDbTimestamp } from '../db';
import { printLabel } from '../print/print-labels.generated';
import type { PrintConceptId } from '../../shared/print/concepts';
import type { PrinterCutMode } from './profiles';
import type { ThermalPrinterCapabilities } from '../../shared/print/thermal-capabilities';
import {
  encodeGsV0Band,
  rasterCapabilityEnabled,
  type RasterSemanticLineGroup,
} from '../../shared/print/raster';
import {
  buildEscPos,
  formatVariantItemHeading,
  parseVariantSelection,
  pushWrapped,
  pushWrappedShapedLine,
  safeMultilinePrinterText,
  safePrinterText,
  truncate,
  truncateShapedLine,
  type PrintWarning,
} from './formatting-helpers';
import {
  GENERIC_THERMAL_CAPABILITIES,
  isThermalTextRepresentable,
  mergeThermalCapabilities,
  shouldUseOrderTypeFallback,
  thermalTextFallback,
} from '../../shared/print/thermal-capabilities';
import { detectPrintLanguageDirection } from './document-classic';
import { displayCellWidth } from '../../shared/print/width';
import {
  buildKotDocument,
  COMPACT_KOT_CUT_FEED_LINES,
  compactKotMetaLines,
  isKotItemPrintable,
  kotStatusFallback,
  layoutStyledUnit,
  resolveKotTicketTime,
  servedByText,
  shortKotOrderNumber,
  type DirectionalText,
  type KotDocument,
  type KotDocumentBlock,
  type KotHeaderBlock,
  type KotItemsBlock,
  type KotLayout,
  type KotPrintData,
  type PrintContext,
  type SemanticLabel,
} from '../../shared/print';

// Normalization (caller-side, main-process layer).

/** Normalize raw order/items/station rows into an authoritative KOT snapshot. */
export function buildKotPrintData(order: any, items: any[], stationName: string): KotPrintData {
  const isReprint = order?.is_kot_reprint === true;
  const isCancellation = order?.is_kot_cancellation === true;
  const ticketItems = Array.isArray(items)
    ? items.filter((item: any) => isKotItemPrintable(item?.status, isReprint, isCancellation))
    : [];
  const safeLine = (value: unknown): string =>
    safePrinterText(String(value ?? '').replace(/[\r\n\t]+/g, ' '));
  const safeMultiline = (value: unknown): string => safeMultilinePrinterText(String(value ?? ''));
  return {
    stationName: safeLine(stationName),
    ...(isReprint ? { isReprint } : {}),
    ...(isCancellation
      ? { isCancellation, cancelledBy: safeLine(order?.kot_cancellation?.by).trim() }
      : {}),
    ...(typeof order?.show_large_order_number === 'boolean'
      ? { showLargeOrderNumber: order.show_large_order_number }
      : {}),
    order: {
      orderNumber: safeLine(order?.order_number),
      createdAt: resolveKotTicketTime(order, ticketItems, isReprint, isCancellation),
      tableName: safeLine(order?.table?.name),
      staffName: safeLine(order?.staff_name),
      orderType: safeLine(order?.type).trim(),
      customerName: safeLine(order?.customer?.name ?? order?.customer_name).trim(),
      orderLabel: safeLine(order?.order_label).trim(),
      orderNotes: safeMultiline(
        [order?.special_instructions, order?.order_notes, order?.orderNotes, order?.notes]
          .find((val: unknown) => typeof val === 'string' && val.trim().length > 0)
          ?.trim() ?? '',
      ),
    },
    items: ticketItems.map((item: any) => ({
      productName: safeLine(
        formatVariantItemHeading(
          String(item?.product_name ?? ''),
          parseVariantSelection(item?.variant_selection),
        ),
      ),
      quantity: Number(item?.quantity) || 0,
      addons: parseKotAddons(item?.addons).map((addon) => ({
        name: safeLine(addon?.name),
        ...(typeof addon?.quantity === 'number' &&
        Number.isFinite(addon.quantity) &&
        addon.quantity > 0
          ? { quantity: addon.quantity }
          : {}),
      })),
      specialInstructions: safeMultiline(item?.special_instructions),
    })),
  };
}

function parseKotAddons(value: unknown): Array<{ name: string; quantity?: number }> {
  let candidates = value;
  if (typeof value === 'string') {
    try {
      candidates = JSON.parse(value);
    } catch {
      candidates = null;
    }
  }
  if (!Array.isArray(candidates)) return [];
  return candidates.filter(
    (addon): addon is { name: string; quantity?: number } =>
      Boolean(addon) &&
      typeof addon === 'object' &&
      typeof (addon as { name?: unknown }).name === 'string',
  );
}

/** Build PrintContext for a kitchen ticket using pre-resolved language policy. */
export function buildKotPrintContext(opts: {
  columns: number;
  /** KOT label language (already resolved from the kitchen policy). */
  language: string;
  /** Store timezone for business-local ticket time formatting. */
  timezone?: string;
}): PrintContext {
  return {
    columns: opts.columns,
    languages: [opts.language],
    baseDirection: detectPrintLanguageDirection(opts.language),
    locale: 'en-US',
    currency: '',
    currencySymbol: '',
    trimDecimals: false,
    ...(opts.timezone !== undefined ? { timezone: opts.timezone } : {}),
    resolveLabel: (conceptId, language) => printLabel(language, conceptId as PrintConceptId),
  };
}

// Document to KOT ESC/POS token lines.

/** Renderer options: physical/locale presentation only, no business data. */
export interface KotDocumentRenderOptions {
  readonly columns: number;
  readonly language: string;
  readonly locale?: string;
  readonly timezone?: string;
  readonly useUnicode: boolean;
  readonly arabicShaping: boolean;
  readonly cutMode: PrinterCutMode;
  readonly capabilities?: ThermalPrinterCapabilities;
  readonly rasterGroups?: RasterSemanticLineGroup[];
  /** Built-in ticket layout. Default: classic. */
  readonly layout?: KotLayout;
  /** Raster width for the compact layout's solid divider; omitted prints a dashed text rule. */
  readonly solidRuleDots?: number;
}

/** Typed accessor for one block kind within a KOT document. */
function kotBlock<K extends KotDocumentBlock['kind']>(
  document: KotDocument,
  kind: K,
): Extract<KotDocumentBlock, { kind: K }> | undefined {
  return document.blocks.find(
    (block): block is Extract<KotDocumentBlock, { kind: K }> => block.kind === kind,
  );
}

function labelOf(label: SemanticLabel): string {
  return label.primary;
}

/** Interpolate the ICU {name} placeholder of pos.tableLabel inline (#440). */
function formatTableLabel(label: SemanticLabel, tableName: string): string {
  return labelOf(label).replace('{name}', tableName);
}

// Use localized header metadata if supported; fallback to ASCII labels.
const UNSUPPORTED_METADATA_PLACEHOLDER = '[UNSUPPORTED]';
function thermalSafeText(
  value: string,
  fallback: string,
  language: string,
  arabicShaping: boolean,
  capabilities?: ThermalPrinterCapabilities,
): string {
  const merged = mergeThermalCapabilities(
    capabilities ?? GENERIC_THERMAL_CAPABILITIES,
    arabicShaping,
  );
  if (merged.raster.enabled === true && !isThermalTextRepresentable(value, merged)) return value;
  return thermalTextFallback(value, fallback, merged);
}

function thermalSafeMetadataValue(
  value: string,
  language: string,
  arabicShaping: boolean,
  capabilities?: ThermalPrinterCapabilities,
): string {
  return thermalSafeText(
    value,
    UNSUPPORTED_METADATA_PLACEHOLDER,
    language,
    arabicShaping,
    capabilities,
  );
}

function formatOrderNumberLabel(
  label: SemanticLabel,
  orderNumber: string,
  language: string,
  arabicShaping: boolean,
  capabilities?: ThermalPrinterCapabilities,
): string {
  const localized = labelOf(label).replace('{number}', orderNumber);
  const fallbackOrderNumber = thermalSafeMetadataValue(
    orderNumber,
    language,
    arabicShaping,
    capabilities,
  );
  return thermalSafeText(
    localized,
    `Order #${fallbackOrderNumber}`,
    language,
    arabicShaping,
    capabilities,
  );
}

interface KotSourcedLine {
  readonly line: string;
  /** Text without control tokens, used when the line has to be rasterized. */
  readonly source: string;
}

function kotOrderNoteLines(
  header: KotHeaderBlock,
  options: KotDocumentRenderOptions,
): KotSourcedLine[] {
  if (!header.orderNotes) return [];
  const noteLabel = thermalSafeText(
    labelOf(header.orderNotes.label),
    'Note',
    options.language,
    options.arabicShaping,
    options.capabilities,
  );
  const width = Math.max(1, options.columns - 6);
  const wrapped: string[] = [];
  // Each note line (lane and car, plate) starts on its own row.
  for (const segment of `${noteLabel}: ${header.orderNotes.text.text}`.split('\n')) {
    pushWrapped(wrapped, segment, width, options.language, options.capabilities);
  }
  return wrapped.map((text, index) => {
    const source = (index === 0 ? '!! ' : '   ') + text;
    return {
      line: `{DOUBLE_HEIGHT}{BOLD}${source}{/BOLD}{/DOUBLE_HEIGHT}`,
      source,
    };
  });
}

/** The order label, large and bold, wrapped so none of it is cut off. */
function kotOrderLabelLines(
  header: KotHeaderBlock,
  options: KotDocumentRenderOptions,
): KotSourcedLine[] {
  if (!header.orderLabel) return [];
  const caption = thermalSafeText(
    labelOf(header.orderLabel.label),
    'Label',
    options.language,
    options.arabicShaping,
    options.capabilities,
  );
  const wrapped: string[] = [];
  pushWrapped(
    wrapped,
    `${caption}: ${header.orderLabel.value.text}`,
    options.columns,
    options.language,
    options.capabilities,
  );
  return wrapped.map((source) => ({
    line: `{DOUBLE_HEIGHT}{BOLD}${source}{/BOLD}{/DOUBLE_HEIGHT}`,
    source,
  }));
}

/** Who cancelled the items, on a cancellation ticket. */
function kotCancelledByLines(
  header: KotHeaderBlock,
  options: KotDocumentRenderOptions,
): KotSourcedLine[] {
  if (!header.cancelledBy) return [];
  const { columns, language, arabicShaping, capabilities } = options;
  const name = header.cancelledBy.name.text;
  const source = `${labelOf(header.cancelledBy.label)}: ${name}`;
  const text = thermalSafeText(
    source,
    `Cancelled by: ${thermalSafeMetadataValue(name, language, arabicShaping, capabilities)}`,
    language,
    arabicShaping,
    capabilities,
  );
  return [
    { line: truncateShapedLine(text, columns, arabicShaping, language, capabilities), source },
  ];
}

/** Who took the order; wraps, and falls back like the other header names. */
function kotServedByLines(
  header: KotHeaderBlock,
  options: KotDocumentRenderOptions,
): KotSourcedLine[] {
  const { servedBy } = header;
  if (!servedBy) return [];
  const { columns, language, arabicShaping, capabilities } = options;
  const name = thermalSafeMetadataValue(servedBy.name.text, language, arabicShaping, capabilities);
  const text = thermalSafeText(
    servedByText(servedBy),
    `Served by: ${name}`,
    language,
    arabicShaping,
    capabilities,
  );
  const wrapped: string[] = [];
  pushWrappedShapedLine(wrapped, text, columns, arabicShaping, language, capabilities);
  // A wrapped line keeps its own text as raster source; a single line keeps the real name.
  return wrapped.map((line) => ({
    line,
    source: wrapped.length === 1 ? servedByText(servedBy) : line,
  }));
}

/** Feed before the cut for a layout; undefined keeps the standard feed. */
export function kotCutFeedLines(layout: KotLayout | undefined): number | undefined {
  return layout === 'compact' ? COMPACT_KOT_CUT_FEED_LINES : undefined;
}

const COMPACT_RULE_HEIGHT_DOTS = 3;

/** Raster width of the compact divider when the printer can print bitmaps. */
export function kotSolidRuleDots(
  capabilities: ThermalPrinterCapabilities | undefined,
): number | undefined {
  return capabilities && rasterCapabilityEnabled(capabilities)
    ? capabilities.raster.widthDots
    : undefined;
}

function compactRuleLine(options: KotDocumentRenderOptions): string {
  const widthDots = options.solidRuleDots;
  if (!widthDots) return '-'.repeat(options.columns);
  const band = encodeGsV0Band({
    widthDots,
    heightDots: COMPACT_RULE_HEIGHT_DOTS,
    pixels: new Uint8Array(widthDots * COMPACT_RULE_HEIGHT_DOTS).fill(1),
  });
  return `{RAW_BYTES:${Buffer.from(band).toString('base64')}}`;
}

/** Compact header: station, date and time, then table and order type on one line. */
function compactKotHeaderLines(
  header: KotHeaderBlock,
  options: KotDocumentRenderOptions,
): KotSourcedLine[] {
  const { columns, language, arabicShaping, capabilities } = options;
  const safe = (value: string, fallback: string): string =>
    thermalSafeText(value, fallback, language, arabicShaping, capabilities);
  const safeValue = (value: string): string =>
    thermalSafeMetadataValue(value, language, arabicShaping, capabilities);
  const fit = (value: string): string =>
    truncateShapedLine(value, columns, arabicShaping, language, capabilities);
  const lines: KotSourcedLine[] = [];
  const pushLarge = (text: string, source: string): void => {
    lines.push({
      line: `{CENTER}{BOLD}{DOUBLE_HEIGHT}${fit(text)}{/DOUBLE_HEIGHT}{/BOLD}{/CENTER}`,
      source,
    });
  };

  const station = header.stationName.text.trim();
  if (station) pushLarge(safeValue(station), station);
  else pushLarge(safe(labelOf(header.banner), 'KITCHEN ORDER TICKET'), labelOf(header.banner));
  if (header.statusBanner) {
    pushLarge(
      safe(labelOf(header.statusBanner), kotStatusFallback(header.statusBanner.conceptId)),
      labelOf(header.statusBanner),
    );
  }

  const printedAt = parseDbTimestamp(header.timestamp.text);
  const zone = options.timezone ? { timeZone: options.timezone } : undefined;
  const formatPrintedAt = (locale: string): string =>
    `${printedAt.toLocaleDateString(locale, zone)} ${printedAt.toLocaleTimeString(locale, {
      hour: 'numeric',
      minute: '2-digit',
      ...zone,
    })}`;
  const dateTime = formatPrintedAt(`${options.locale ?? 'en-US'}-u-nu-latn`);
  lines.push({
    line: `{CENTER}${fit(safe(dateTime, formatPrintedAt('en-US-u-nu-latn')))}{/CENTER}`,
    source: dateTime,
  });

  lines.push(...kotOrderLabelLines(header, options));

  const table = header.table
    ? safe(
        formatTableLabel(header.table.label, header.table.name.text),
        `Table: ${safeValue(header.table.name.text)}`,
      )
    : null;
  let orderType: string | null = null;
  if (header.orderType) {
    const localized = header.orderType.value.text;
    const fallback = header.orderType.code.replace(/_/g, ' ').trim().toUpperCase();
    orderType = shouldUseOrderTypeFallback(
      localized,
      mergeThermalCapabilities(capabilities, arabicShaping),
    )
      ? fallback
      : safe(localized, fallback);
  }
  for (const text of compactKotMetaLines([table, orderType], columns, displayCellWidth)) {
    lines.push({ line: `{BOLD}${fit(text)}{/BOLD}`, source: text });
  }
  if (header.customer) {
    const customer = `${labelOf(header.customer.label)}: ${header.customer.name.text}`;
    lines.push({
      line: fit(safe(customer, `Customer: ${safeValue(header.customer.name.text)}`)),
      source: customer,
    });
  }
  lines.push(
    ...kotServedByLines(header, options),
    ...kotCancelledByLines(header, options),
    ...kotOrderNoteLines(header, options),
  );
  return lines;
}

/** Compact footer: the short order number, double size when the large number is on. */
function compactKotFooterLines(
  header: KotHeaderBlock,
  options: KotDocumentRenderOptions,
): KotSourcedLine[] {
  const orderNumber = shortKotOrderNumber(header.orderNumber.text);
  if (!orderNumber) return [];
  const label = formatOrderNumberLabel(
    header.orderNumberLabel,
    orderNumber,
    options.language,
    options.arabicShaping,
    options.capabilities,
  );
  const large = header.showLargeOrderNumber !== false;
  const layout = layoutStyledUnit(
    { text: label, widthMultiplier: large ? 2 : 1, field: 'order number' },
    {
      logicalColumns: options.columns,
      direction: header.direction,
      languages: [options.language],
      capabilities: options.capabilities,
    },
  );
  const open = `${large ? '{DOUBLE_HEIGHT}' : ''}${layout.widthMultiplier === 2 ? '{DOUBLE_WIDTH}' : ''}`;
  const close = `${layout.widthMultiplier === 2 ? '{/DOUBLE_WIDTH}' : ''}${large ? '{/DOUBLE_HEIGHT}' : ''}`;
  return layout.lines.map((source) => ({
    line: `{CENTER}{BOLD}${open}${source}${close}{/BOLD}{/CENTER}`,
    source,
  }));
}

function kotHeaderLines(
  header: KotHeaderBlock,
  options: KotDocumentRenderOptions,
  sourceLines?: string[],
  sourceControlLines?: string[],
): string[] {
  const cols = options.columns;
  const lines: string[] = [];
  const tzOptions = options.timezone ? { timeZone: options.timezone } : undefined;
  const thermalCapabilities = mergeThermalCapabilities(options.capabilities, options.arabicShaping);
  const banner = thermalSafeText(
    labelOf(header.banner),
    'KITCHEN ORDER TICKET',
    options.language,
    options.arabicShaping,
    options.capabilities,
  );
  const station = thermalSafeText(
    `${labelOf(header.stationLabel)}: ${header.stationName.text}`,
    `Station: ${thermalSafeMetadataValue(header.stationName.text, options.language, options.arabicShaping, options.capabilities)}`,
    options.language,
    options.arabicShaping,
    options.capabilities,
  );
  const table = header.table
    ? thermalSafeText(
        formatTableLabel(header.table.label, header.table.name.text),
        `Table: ${thermalSafeMetadataValue(header.table.name.text, options.language, options.arabicShaping, options.capabilities)}`,
        options.language,
        options.arabicShaping,
        options.capabilities,
      )
    : null;
  const orderType = header.orderType
    ? (() => {
        const localized = `${labelOf(header.orderType.label)}: ${header.orderType.value.text}`;
        const fallback = `Type: ${header.orderType.code.replace(/_/g, ' ').trim().toUpperCase()}`;
        return shouldUseOrderTypeFallback(localized, thermalCapabilities)
          ? fallback
          : thermalSafeText(
              localized,
              fallback,
              options.language,
              options.arabicShaping,
              options.capabilities,
            );
      })()
    : null;
  const time = parseDbTimestamp(header.timestamp.text).toLocaleTimeString(
    (options.locale ?? 'en-US') + '-u-nu-latn',
    tzOptions,
  );
  const timeLine = thermalSafeText(
    `${labelOf(header.timeLabel)}: ${time}`,
    `Time: ${parseDbTimestamp(header.timestamp.text).toLocaleTimeString('en-US-u-nu-latn', tzOptions)}`,
    options.language,
    options.arabicShaping,
    options.capabilities,
  );

  lines.push(
    '{CENTER}{BOLD}' +
      truncateShapedLine(
        banner,
        cols,
        options.arabicShaping,
        options.language,
        options.capabilities,
      ) +
      '{/BOLD}{/CENTER}',
  );
  sourceLines?.push(labelOf(header.banner));
  sourceControlLines?.push(lines.at(-1) ?? '');
  if (header.statusBanner) {
    const reprint = thermalSafeText(
      labelOf(header.statusBanner),
      kotStatusFallback(header.statusBanner.conceptId),
      options.language,
      options.arabicShaping,
      options.capabilities,
    );
    lines.push(
      '{CENTER}{BOLD}{DOUBLE_HEIGHT}' +
        truncateShapedLine(
          reprint,
          cols,
          options.arabicShaping,
          options.language,
          options.capabilities,
        ) +
        '{/DOUBLE_HEIGHT}{/BOLD}{/CENTER}',
    );
    sourceLines?.push(labelOf(header.statusBanner));
    sourceControlLines?.push(lines.at(-1) ?? '');
  }
  const showLargeOrderNumber = header.showLargeOrderNumber !== false;
  const cleanOrderNumber = header.orderNumber.text.trim().replace(/^#/, '');
  if (showLargeOrderNumber && cleanOrderNumber.length > 0) {
    const safeLargeOrderNum = thermalSafeMetadataValue(
      cleanOrderNumber,
      options.language,
      options.arabicShaping,
      options.capabilities,
    );
    if (safeLargeOrderNum && safeLargeOrderNum !== UNSUPPORTED_METADATA_PLACEHOLDER) {
      const largeBannerText = `#${safeLargeOrderNum}`;
      const layout = layoutStyledUnit(
        { text: largeBannerText, widthMultiplier: 2, field: 'order number banner' },
        {
          logicalColumns: cols,
          direction: 'ltr',
          languages: [options.language],
          capabilities: options.capabilities,
        },
      );
      const widthToken = layout.widthMultiplier === 2 ? '{DOUBLE_WIDTH}' : '';
      const closeWidthToken = layout.widthMultiplier === 2 ? '{/DOUBLE_WIDTH}' : '';
      for (const bannerLine of layout.lines) {
        const renderedBannerLine = truncateShapedLine(
          bannerLine,
          cols,
          options.arabicShaping,
          options.language,
          options.capabilities,
        );
        lines.push(
          `{CENTER}{BOLD}{DOUBLE_HEIGHT}${widthToken}${renderedBannerLine}${closeWidthToken}{/DOUBLE_HEIGHT}{/BOLD}{/CENTER}`,
        );
        sourceLines?.push(bannerLine);
        sourceControlLines?.push(lines.at(-1) ?? '');
      }
    }
  }
  lines.push('');
  sourceLines?.push('');
  sourceControlLines?.push('');
  lines.push(
    truncateShapedLine(
      station,
      cols,
      options.arabicShaping,
      options.language,
      options.capabilities,
    ),
  );
  sourceLines?.push(`${labelOf(header.stationLabel)}: ${header.stationName.text}`);
  sourceControlLines?.push(lines.at(-1) ?? '');
  lines.push(
    truncateShapedLine(
      formatOrderNumberLabel(
        header.orderNumberLabel,
        header.orderNumber.text,
        options.language,
        options.arabicShaping,
        options.capabilities,
      ),
      cols,
      options.arabicShaping,
      options.language,
      options.capabilities,
    ),
  );
  sourceLines?.push(labelOf(header.orderNumberLabel).replace('{number}', header.orderNumber.text));
  sourceControlLines?.push(lines.at(-1) ?? '');
  for (const { line, source } of kotOrderLabelLines(header, options)) {
    lines.push(line);
    sourceLines?.push(source);
    sourceControlLines?.push(line);
  }
  if (table) {
    lines.push(
      truncateShapedLine(
        table,
        cols,
        options.arabicShaping,
        options.language,
        options.capabilities,
      ),
    );
    sourceLines?.push(formatTableLabel(header.table!.label, header.table!.name.text));
    sourceControlLines?.push(lines.at(-1) ?? '');
  }
  if (orderType) {
    lines.push(
      truncateShapedLine(
        orderType,
        cols,
        options.arabicShaping,
        options.language,
        options.capabilities,
      ),
    );
    sourceLines?.push(`${labelOf(header.orderType!.label)}: ${header.orderType!.value.text}`);
    sourceControlLines?.push(lines.at(-1) ?? '');
  }
  for (const { line, source } of kotServedByLines(header, options)) {
    lines.push(line);
    sourceLines?.push(source);
    sourceControlLines?.push(line);
  }
  if (header.customer) {
    const customer = thermalSafeText(
      `${labelOf(header.customer.label)}: ${header.customer.name.text}`,
      `Customer: ${thermalSafeMetadataValue(header.customer.name.text, options.language, options.arabicShaping, options.capabilities)}`,
      options.language,
      options.arabicShaping,
      options.capabilities,
    );
    lines.push(
      truncateShapedLine(
        customer,
        cols,
        options.arabicShaping,
        options.language,
        options.capabilities,
      ),
    );
    sourceLines?.push(`${labelOf(header.customer.label)}: ${header.customer.name.text}`);
    sourceControlLines?.push(lines.at(-1) ?? '');
  }
  lines.push(
    truncateShapedLine(
      timeLine,
      cols,
      options.arabicShaping,
      options.language,
      options.capabilities,
    ),
  );
  sourceLines?.push(`${labelOf(header.timeLabel)}: ${time}`);
  sourceControlLines?.push(lines.at(-1) ?? '');
  for (const { line, source } of kotCancelledByLines(header, options)) {
    lines.push(line);
    sourceLines?.push(source);
    sourceControlLines?.push(line);
  }
  const noteLines = kotOrderNoteLines(header, options);
  if (noteLines.length > 0) noteLines.unshift({ line: '', source: '' });
  for (const { line, source } of noteLines) {
    lines.push(line);
    sourceLines?.push(source);
    sourceControlLines?.push(line);
  }
  return lines;
}

function kotItemLines(
  row: KotItemsBlock['rows'][number],
  cols: number,
  arabicShaping: boolean,
  language: string,
  capabilities?: ThermalPrinterCapabilities,
  sourceLines?: string[],
  sourceControlLines?: string[],
): string[] {
  const lines: string[] = [];
  const itemPrefix = row.quantity + 'x  ';
  const itemIndent = ' '.repeat(displayCellWidth(itemPrefix));
  const nameStart = lines.length;
  pushWrappedShapedLine(
    lines,
    row.name.text,
    Math.max(1, cols - displayCellWidth(itemPrefix)),
    arabicShaping,
    language,
    capabilities,
    (segment, index) =>
      '{DOUBLE_HEIGHT}{BOLD}' +
      (index === 0 ? itemPrefix : itemIndent) +
      segment +
      '{/BOLD}{/DOUBLE_HEIGHT}',
  );
  sourceLines?.push(`${row.quantity}x  ${row.name.text}`);
  sourceControlLines?.push(lines[nameStart] ?? '');
  for (const addon of row.addons) {
    const quantity = addon.quantity ?? 1;
    const quantitySuffix = quantity > 1 ? ` x${quantity}` : '';
    const name = truncate(
      addonName(addon),
      Math.max(1, cols - 4 - displayCellWidth(quantitySuffix)),
      language,
      capabilities,
    );
    const addonLine = '  + ' + name + quantitySuffix;
    lines.push(addonLine);
    sourceLines?.push(`  + ${addon.text}${quantitySuffix}`);
    sourceControlLines?.push(addonLine);
  }
  if (row.specialInstructions) {
    const commentStart = lines.length;
    pushWrappedShapedLine(
      lines,
      row.specialInstructions.text,
      Math.max(1, cols - 5),
      arabicShaping,
      language,
      capabilities,
      (segment, index) => (index === 0 ? '  >> ' : '     ') + segment,
    );
    sourceLines?.push('  >> ' + row.specialInstructions.text);
    sourceControlLines?.push(lines[commentStart] ?? '');
  }
  return lines;
}

function addonName(addon: DirectionalText): string {
  return addon.text;
}

/** Map a KotDocument onto the legacy KOT token-line layout. */
export function renderKotDocumentToLines(
  document: KotDocument,
  options: KotDocumentRenderOptions,
): string[] {
  const lines: string[] = [];

  const header = kotBlock(document, 'kot-header');
  const items = kotBlock(document, 'kot-items');
  const cols = options.columns;
  const compact = options.layout === 'compact';
  const bar = compact ? compactRuleLine(options) : '='.repeat(cols);
  const pushCompactGroup = (groupId: string, group: readonly KotSourcedLine[]): void => {
    if (group.length === 0) return;
    options.rasterGroups?.push({
      groupId,
      lineIndex: lines.length,
      lineCount: group.length,
      sourceLines: group.map(({ source }) => source),
      sourceControlLines: group.map(({ line }) => line),
    });
    lines.push(...group.map(({ line }) => line));
  };

  lines.push('{INIT}');
  if (header && compact) {
    pushCompactGroup('kot-header', compactKotHeaderLines(header, options));
  } else if (header) {
    const headerStart = lines.length;
    const headerSourceLines: string[] = [];
    const headerSourceControlLines: string[] = [];
    lines.push(...kotHeaderLines(header, options, headerSourceLines, headerSourceControlLines));
    options.rasterGroups?.push({
      groupId: 'kot-header',
      lineIndex: headerStart,
      lineCount: lines.length - headerStart,
      sourceLines: headerSourceLines,
      sourceControlLines: headerSourceControlLines,
    });
  }
  lines.push(bar);
  if (!compact) lines.push('');

  if (items) {
    for (const [rowIndex, row] of items.rows.entries()) {
      const rowStart = lines.length;
      const sourceLines: string[] = [];
      const sourceControlLines: string[] = [];
      const rowLines = kotItemLines(
        row,
        cols,
        options.arabicShaping,
        options.language,
        options.capabilities,
        sourceLines,
        sourceControlLines,
      );
      lines.push(...rowLines);
      if (options.rasterGroups) {
        const group = {
          groupId: `kot-items-row-${rowIndex}`,
          lineIndex: rowStart,
          lineCount: lines.length - rowStart,
        };
        options.rasterGroups.push({ ...group, sourceLines, sourceControlLines });
      }
    }
  }

  if (!compact) lines.push('');
  lines.push(bar);
  if (header && compact) pushCompactGroup('kot-footer', compactKotFooterLines(header, options));
  lines.push('{CUT}');

  return lines;
}

// Entry: data -> document -> lines -> bytes.

export interface KotDocumentRenderResult {
  readonly document: KotDocument;
  readonly lines: string[];
  readonly data: Buffer;
  readonly warnings: PrintWarning[];
  readonly rasterGroups: readonly RasterSemanticLineGroup[];
}

/** Full document-driven KOT pipeline: data -> document -> lines -> bytes. */
export function renderKotViaDocument(
  order: any,
  items: any[],
  stationName: string,
  opts: {
    columns: number;
    /** KOT label language, resolved from `kot_language_policy` by the caller. */
    language: string;
    locale?: string;
    timezone?: string;
    useUnicode: boolean;
    arabicShaping: boolean;
    cutMode: PrinterCutMode;
    capabilities?: import('../../shared/print/thermal-capabilities').ThermalPrinterCapabilities;
    layout?: KotLayout;
    solidRuleDots?: number;
  },
): KotDocumentRenderResult {
  const printData = buildKotPrintData(order, items, stationName);
  const printContext = buildKotPrintContext({
    columns: opts.columns,
    language: opts.language,
    ...(opts.timezone !== undefined ? { timezone: opts.timezone } : {}),
  });
  const document = buildKotDocument(printData, printContext);
  const warnings: PrintWarning[] = [];
  const rasterGroups: RasterSemanticLineGroup[] = [];
  const lines = renderKotDocumentToLines(document, {
    columns: opts.columns,
    language: opts.language,
    ...(opts.locale !== undefined ? { locale: opts.locale } : {}),
    ...(printContext.timezone !== undefined ? { timezone: printContext.timezone } : {}),
    useUnicode: opts.useUnicode,
    arabicShaping: opts.arabicShaping,
    cutMode: opts.cutMode,
    capabilities: opts.capabilities,
    rasterGroups,
    ...(opts.layout !== undefined ? { layout: opts.layout } : {}),
    ...(opts.solidRuleDots !== undefined ? { solidRuleDots: opts.solidRuleDots } : {}),
  });
  const data = buildEscPos(
    lines,
    opts.useUnicode,
    {
      cutMode: opts.cutMode,
      cutFeedLines: kotCutFeedLines(opts.layout),
      arabicShaping: opts.arabicShaping,
      columns: opts.columns,
      language: opts.language,
      capabilities: opts.capabilities,
    },
    warnings,
  );
  return { document, lines, data, warnings, rasterGroups };
}
