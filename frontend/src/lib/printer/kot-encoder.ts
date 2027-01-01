/** Converts a Flo POS Order into a Kitchen Order Ticket (KOT) ESC/POS byte array. */
import ReceiptPrinterEncoder from '@point-of-sale/receipt-printer-encoder';
import type { Order } from '@/lib/types';
import { LANGUAGES, type Language } from '@/lib/i18n/languages';
import { orderLabelText } from '@print/order-label';
import { wrapToDisplayCells, columnsForReceiptPaperSize, displayCellWidth } from '@print/width';
import { cleanStaffName } from '@print/staff-name';
import {
  configureEncoderTextSize,
  layoutColumnsForTextSize,
  normalizePrinterTextSize,
} from '@print/text-size';
import { formatDate, formatTime } from './format-date';
import { normalizeThermalText, truncateThermalText } from './unicode';
import {
  GENERIC_THERMAL_CAPABILITIES,
  isThermalTextRepresentable,
  mergeThermalCapabilities,
  shouldUseOrderTypeFallback,
  thermalTextFallback,
  type ThermalPrinterCapabilities,
} from '@print/thermal-capabilities';
import {
  safePrinterText as writeSafePrinterText,
  wrapPrinterText,
  type PrintWarning,
} from './warnings';
import { printLabelResolver } from './print-document';
import { isKotItemPrintable, kotStatusConcept, kotStatusFallback } from '@print/kot-items';
import {
  COMPACT_KOT_CUT_FEED_LINES,
  compactKotMetaLines,
  shortKotOrderNumber,
  type KotLayout,
} from '@print/kot-layout';
import { resolveKotTicketTime } from '@print/kot-time';
import { layoutStyledUnit } from '@print/layout';
import { containsRtlScript } from '@print/direction';
import { formatItemHeading } from './item-heading';
import { driveThroughKotNotes } from '@/lib/drive-through';

export interface KotOptions {
  /** 58 mm (32 cols) or 80 mm (42 cols). Default: 58 */
  paperWidth?: 58 | 80;
  /** Exact column count the configured printer declares; overrides `paperWidth`. */
  columns?: number;
  /** Kitchen station name to print on KOT */
  stationName?: string;
  /** Printer firmware performs Arabic/Persian contextual shaping. Default: false. */
  arabicShaping?: boolean;
  /** Print language resolved from the KOT language policy. */
  language?: string;
  /** Locale used for localized time formatting. */
  locale?: string;
  /** Store timezone used for business-local time formatting. */
  timezone?: string;
  /** Print the Order Number in a large bold callout banner on KOT. Default: true */
  showLargeOrderNumber?: boolean;
  /** Built-in ticket layout. Default: classic. */
  layout?: KotLayout;
  /** Staff-requested reprint: marks the ticket and lets finished items print again. */
  isReprint?: boolean;
  /** Tells the kitchen to stop cancelled items; prints only those. */
  isCancellation?: boolean;
  /** Selected thermal text capabilities; defaults to generic ESC/POS safety. */
  capabilities?: ThermalPrinterCapabilities;
}

function safePrinterTextForLanguage(language: string, capabilities?: ThermalPrinterCapabilities) {
  return <T extends { text(value: string): T }>(
    enc: T,
    value: string,
    warnings: PrintWarning[] | undefined,
    isStoreName = false,
    arabicShaping = false,
    centerCols?: number,
    maxCols?: number,
    _language?: string,
  ): T => {
    void _language;
    return writeSafePrinterText(
      enc,
      value,
      warnings,
      isStoreName,
      arabicShaping,
      centerCols,
      maxCols,
      language,
      false,
      true,
      capabilities,
    );
  };
}

/** Build a KOT byte array from an Order object with items populated. */
export function buildKotBytes(
  order: Order,
  opts: KotOptions = {},
  warnings?: PrintWarning[],
): Uint8Array {
  const { paperWidth = 58, arabicShaping = false, language = 'en' } = opts;
  const textSize = normalizePrinterTextSize(opts.capabilities?.textSize);
  const physicalCols = opts.columns ?? columnsForReceiptPaperSize(paperWidth);
  const cols = layoutColumnsForTextSize(physicalCols, textSize);
  const label = (key: string): string => printLabelResolver(key, language);
  const locale = opts.locale ?? LANGUAGES[language as Language]?.locale ?? 'en-US';
  const safePrinterText = safePrinterTextForLanguage(language, opts.capabilities);
  const truncateText = (text: string, max: number): string =>
    truncateThermalText(text, max, opts.capabilities);
  const thermalCapabilities = mergeThermalCapabilities(opts.capabilities, arabicShaping);

  const compact = opts.layout === 'compact';
  const enc = new ReceiptPrinterEncoder({ columns: physicalCols });

  const writeKotHeaderText = (
    value: string,
    fallback: string,
    options?: { isBanner?: boolean; centered?: boolean },
  ): void => {
    const printableFallback = thermalSafeHeaderText(
      value,
      fallback,
      language,
      arabicShaping,
      opts.capabilities,
    );
    if (
      thermalCapabilities.raster.enabled === true &&
      !isThermalTextRepresentable(value, thermalCapabilities)
    ) {
      if (options?.isBanner) {
        const bannerWidth = displayCellWidth(value) * 2 <= cols ? 2 : 1;
        enc.width(bannerWidth).height(2);
      }
      const attemptWarnings: PrintWarning[] = [];
      safePrinterText(
        enc,
        value,
        attemptWarnings,
        false,
        arabicShaping,
        options?.isBanner || options?.centered ? cols : undefined,
        cols,
        language,
      );
      const known = new Set(warnings?.map((warning) => warning.message));
      warnings?.push(...attemptWarnings.filter((warning) => !known.has(warning.message)));
      if (!attemptWarnings.some((warning) => warning.kind === 'line')) {
        enc.newline();
        return;
      }
    }
    if (options?.isBanner) {
      const bannerWidth = displayCellWidth(printableFallback) * 2 <= cols ? 2 : 1;
      enc.width(bannerWidth).height(2);
    }
    safePrinterText(
      enc,
      printableFallback,
      warnings,
      false,
      arabicShaping,
      undefined,
      cols,
      language,
    ).newline();
  };

  const writeServedBy = (): void => {
    const name = cleanStaffName(order.staff_name);
    if (!name) return;
    const full = `${label('print.servedBy')}: ${name}`;
    const fallback = `Served by: ${thermalSafeMetadataValue(name, language, arabicShaping, opts.capabilities)}`;
    if (displayCellWidth(full) <= cols) {
      writeKotHeaderText(full, fallback);
      return;
    }
    for (const line of wrapToDisplayCells(full, cols)) writeKotHeaderText(line, line);
  };

  // ── KOT Header ───────────────────────────────────────────────────────────────
  enc.initialize();
  configureEncoderTextSize(enc, textSize);

  const showLargeOrderNumber = opts.showLargeOrderNumber !== false;
  const ticketTime = resolveKotTicketTime(order, order.items, opts.isReprint, opts.isCancellation);
  const timeZone = opts.timezone ? { timeZone: opts.timezone } : undefined;
  const orderType = resolveOrderType(order.type, language);

  const statusConcept = kotStatusConcept(opts);
  const statusBanner: [string, string] | null = statusConcept && [
    label(statusConcept),
    kotStatusFallback(statusConcept),
  ];

  const writeCompactHeader = (): void => {
    const station = String(opts.stationName ?? '').trim();
    enc.align('center').bold(true).height(2);
    writeKotHeaderText(
      station || label('print.kot.banner'),
      station
        ? thermalSafeMetadataValue(station, language, arabicShaping, opts.capabilities)
        : 'KITCHEN ORDER TICKET',
      { centered: true },
    );
    if (statusBanner) {
      writeKotHeaderText(...statusBanner, {
        centered: true,
      });
    }
    enc.height(1).bold(false);
    const dateTime = (inLocale: string): string =>
      `${formatDate(ticketTime, inLocale, {
        month: 'numeric',
        hour: undefined,
        minute: undefined,
        ...timeZone,
      })} ${formatTime(ticketTime, inLocale, { hour: 'numeric', ...timeZone })}`;
    writeKotHeaderText(dateTime(`${locale}-u-nu-latn`), dateTime('en-US'), {
      centered: true,
    });
    writeOrderLabel();

    enc.align('left').bold(true);
    const table = order.table
      ? thermalSafeHeaderText(
          label('pos.tableLabel').replace('{name}', String(order.table.name)),
          `Table: ${thermalSafeMetadataValue(String(order.table.name), language, arabicShaping, opts.capabilities)}`,
          language,
          arabicShaping,
          opts.capabilities,
        )
      : null;
    const typeCode = String(order.type).replace(/_/g, ' ').toUpperCase();
    const type = shouldUseOrderTypeFallback(orderType, thermalCapabilities)
      ? typeCode
      : thermalSafeHeaderText(orderType, typeCode, language, arabicShaping, opts.capabilities);
    for (const line of compactKotMetaLines([table, type], cols, displayCellWidth)) {
      writeKotHeaderText(line, line);
    }
    writeServedBy();
    enc.bold(false);
    if (order.customer) writeCustomer(order.customer.name);
  };

  const writeCompactFooter = (): void => {
    const orderNumber = shortKotOrderNumber(String(order.order_number ?? ''));
    if (!orderNumber) return;
    const text = thermalSafeHeaderText(
      formatOrderNumber(label('pos.orderNumber'), orderNumber),
      `Order #${thermalSafeMetadataValue(orderNumber, language, arabicShaping, opts.capabilities)}`,
      language,
      arabicShaping,
      opts.capabilities,
    );
    const layout = layoutStyledUnit(
      {
        text,
        widthMultiplier: showLargeOrderNumber ? 2 : 1,
        field: 'order number',
      },
      {
        logicalColumns: cols,
        direction: containsRtlScript(text) ? 'rtl' : 'ltr',
        languages: [language],
        capabilities: opts.capabilities,
      },
    );
    enc
      .align('center')
      .bold(true)
      .width(layout.widthMultiplier)
      .height(showLargeOrderNumber ? 2 : 1);
    for (const line of layout.lines) {
      safePrinterText(enc, line, warnings, false, arabicShaping, cols, cols, language).newline();
    }
    enc.width(1).height(1).bold(false).align('left');
  };

  const writeCustomer = (name: unknown): void => {
    const customerName = String(name);
    writeKotHeaderText(
      `${label('pos.customer')}: ${customerName}`,
      `Customer: ${thermalSafeMetadataValue(customerName, language, arabicShaping, opts.capabilities)}`,
    );
  };

  const writeOrderLabel = (): void => {
    const value = orderLabelText(order.order_label);
    if (!value) return;
    const caption = thermalSafeHeaderText(
      label('pos.orderLabel'),
      'Label',
      language,
      arabicShaping,
      opts.capabilities,
    );
    const text = normalizeThermalText(`${caption}: ${value}`, thermalCapabilities);
    enc.align('left').bold(true).height(2);
    for (const line of wrapPrinterText(text, cols)) {
      safePrinterText(
        enc,
        line,
        warnings,
        false,
        arabicShaping,
        undefined,
        cols,
        language,
      ).newline();
    }
    enc.height(1);
  };

  const writeClassicHeader = (): void => {
    // KOT Banner
    enc.align('center').bold(true);
    writeKotHeaderText(label('print.kot.banner'), 'KITCHEN ORDER TICKET', {
      isBanner: true,
    });
    if (statusBanner)
      writeKotHeaderText(...statusBanner, {
        isBanner: true,
      });
    enc.width(1).height(1).bold(false);

    const cleanOrderNumber = String(order.order_number ?? '')
      .trim()
      .replace(/^#/, '');
    if (showLargeOrderNumber && cleanOrderNumber.length > 0) {
      const safeLargeOrderNum = thermalSafeMetadataValue(
        cleanOrderNumber,
        language,
        arabicShaping,
        opts.capabilities,
      );
      if (safeLargeOrderNum && safeLargeOrderNum !== '[UNSUPPORTED]') {
        const layout = layoutStyledUnit(
          {
            text: `#${safeLargeOrderNum}`,
            widthMultiplier: 2,
            field: 'order number banner',
          },
          {
            logicalColumns: cols,
            direction: 'ltr',
            languages: [language],
            capabilities: opts.capabilities,
          },
        );
        enc.align('center').bold(true).width(layout.widthMultiplier).height(2);
        for (const line of layout.lines) {
          safePrinterText(
            enc,
            line,
            warnings,
            false,
            arabicShaping,
            cols,
            cols,
            language,
          ).newline();
        }
        enc.width(1).height(1).bold(false);
      }
    }

    // Order details
    enc.align('left').bold(true);
    if (opts.stationName) {
      const stationName = String(opts.stationName);
      writeKotHeaderText(
        `${label('print.kot.station')}: ${stationName}`,
        `Station: ${thermalSafeMetadataValue(stationName, language, arabicShaping, opts.capabilities)}`,
      );
    }
    const orderNumber = String(order.order_number);
    writeKotHeaderText(
      formatOrderNumber(label('pos.orderNumber'), orderNumber),
      `Order #${thermalSafeMetadataValue(orderNumber, language, arabicShaping, opts.capabilities)}`,
    );
    writeOrderLabel();

    if (order.table) {
      const tableName = String(order.table.name);
      writeKotHeaderText(
        label('pos.tableLabel').replace('{name}', tableName),
        `Table: ${thermalSafeMetadataValue(tableName, language, arabicShaping, opts.capabilities)}`,
      );
    }

    const localizedOrderType = `${label('print.kot.type')}: ${orderType}`;
    const fallbackOrderType = `Type: ${String(order.type).replace(/_/g, ' ').toUpperCase()}`;
    if (shouldUseOrderTypeFallback(localizedOrderType, thermalCapabilities)) {
      safePrinterText(
        enc,
        fallbackOrderType,
        warnings,
        false,
        arabicShaping,
        undefined,
        cols,
        language,
      ).newline();
    } else {
      writeKotHeaderText(localizedOrderType, fallbackOrderType);
    }
    writeServedBy();

    if (order.customer) writeCustomer(order.customer.name);

    enc.bold(false);
    const time = formatTime(ticketTime, locale, timeZone);
    const fallbackTime = formatTime(ticketTime, 'en-US', timeZone);
    writeKotHeaderText(`${label('print.time')}: ${time}`, `Time: ${fallbackTime}`);
  };

  if (compact) writeCompactHeader();
  else writeClassicHeader();
  const cancelledBy = opts.isCancellation ? order.kot_cancellation?.by : '';
  if (cancelledBy) {
    writeKotHeaderText(
      `${label('print.kot.cancelledBy')}: ${cancelledBy}`,
      `Cancelled by: ${thermalSafeMetadataValue(cancelledBy, language, arabicShaping, opts.capabilities)}`,
    );
  }

  const orderShape = order as Order & {
    order_notes?: unknown;
    orderNotes?: unknown;
    notes?: unknown;
  };
  const orderNotes = driveThroughKotNotes(
    order,
    [order.special_instructions, orderShape.order_notes, orderShape.orderNotes, orderShape.notes]
      .find((val): val is string => typeof val === 'string' && val.trim().length > 0)
      ?.trim() ?? '',
    label('pos.dtLane'),
    label('pos.dtPlate'),
  );
  if (orderNotes) {
    const noteLabel = thermalSafeHeaderText(
      label('print.note'),
      'Note',
      language,
      arabicShaping,
      opts.capabilities,
    );
    const wrapped = `${noteLabel}: ${orderNotes}`
      .split('\n')
      .flatMap((segment) =>
        wrapPrinterText(normalizeThermalText(segment, thermalCapabilities), Math.max(1, cols - 6)),
      );
    if (!compact) enc.newline();
    enc.bold(true).height(2);
    wrapped.forEach((line, index) => {
      safePrinterText(
        enc,
        (index === 0 ? '!! ' : '   ') + line,
        warnings,
        false,
        arabicShaping,
        undefined,
        cols,
        language,
      ).newline();
    });
    enc.height(1).bold(false);
  }

  thermalRule(enc, compact ? 'single' : 'double', cols, thermalCapabilities);

  // ── Items ────────────────────────────────────────────────────────────────────
  const items = order.items ?? [];
  let hasItems = false;

  for (const item of items) {
    // Skip items that are already served or ready.
    if (!isKotItemPrintable(item.status, opts.isReprint, opts.isCancellation)) {
      continue;
    }

    hasItems = true;

    // Item name with quantity
    const itemPrefix = `${item.quantity}x `;
    const itemIndent = ' '.repeat(displayCellWidth(itemPrefix));
    const itemHeading = formatItemHeading(item.product_name, item.variant_selection);
    const normalizedHeading = normalizeThermalText(itemHeading, thermalCapabilities);
    enc.bold(true);
    if (compact) enc.height(2);
    if (
      arabicShaping &&
      /[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF\uFB50-\uFDFF\uFE70-\uFEFF]/.test(normalizedHeading)
    ) {
      safePrinterText(
        enc,
        truncateText(`${itemPrefix}${itemHeading}`, cols),
        warnings,
        false,
        arabicShaping,
        undefined,
        undefined,
        language,
      ).newline();
    } else {
      const wrappedHeading = wrapPrinterText(
        normalizedHeading,
        Math.max(1, cols - displayCellWidth(itemPrefix)),
      );
      wrappedHeading.forEach((line, index) => {
        safePrinterText(
          enc,
          `${index === 0 ? itemPrefix : itemIndent}${line}`,
          warnings,
          false,
          arabicShaping,
          undefined,
          undefined,
          language,
        ).newline();
      });
    }
    if (compact) enc.height(1);
    enc.bold(false);

    // Addons can come from older/API paths as a JSON string. Normalize before
    // iterating so a stored string cannot abort KOT printing.
    const addons = parseAddons(item.addons);
    if (addons.length > 0) {
      for (const addon of addons) {
        if (addon.name) {
          const qty =
            'quantity' in addon && typeof addon.quantity === 'number' ? addon.quantity : 1;
          const quantitySuffix = qty > 1 ? ` x${qty}` : '';
          const addonName = truncateText(
            addon.name,
            Math.max(1, cols - 5 - displayCellWidth(quantitySuffix)),
          );
          safePrinterText(
            enc,
            `   + ${addonName}${quantitySuffix}`,
            warnings,
            false,
            arabicShaping,
            undefined,
            undefined,
            language,
          ).newline();
        }
      }
    }

    // Special instructions
    if (item.special_instructions) {
      const normalizedComment = normalizeThermalText(
        item.special_instructions,
        thermalCapabilities,
      );
      if (
        arabicShaping &&
        /[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF\uFB50-\uFDFF\uFE70-\uFEFF]/.test(
          normalizedComment,
        )
      ) {
        safePrinterText(
          enc,
          `   >> ${truncateText(item.special_instructions, cols - 6)}`,
          warnings,
          false,
          arabicShaping,
          undefined,
          undefined,
          language,
        ).newline();
      } else {
        const wrappedComment = wrapPrinterText(normalizedComment, Math.max(1, cols - 6));
        wrappedComment.forEach((line, index) => {
          safePrinterText(
            enc,
            `${index === 0 ? '   >> ' : '      '}${line}`,
            warnings,
            false,
            arabicShaping,
            undefined,
            undefined,
            language,
          ).newline();
        });
      }
    }

    if (!compact) enc.newline();
  }

  if (!hasItems) {
    safePrinterText(
      enc,
      `(${label('print.kot.noPendingItems')})`,
      warnings,
      false,
      arabicShaping,
      undefined,
      cols,
      language,
    ).newline();
  }

  // ── Footer ─────────────────────────────────────────────────────────────────
  thermalRule(enc, 'single', cols, thermalCapabilities);
  if (compact) {
    writeCompactFooter();
    for (let line = 0; line < COMPACT_KOT_CUT_FEED_LINES; line += 1) enc.newline();
    enc.cut();
    return enc.encode();
  }
  enc.align('center');
  safePrinterText(
    enc,
    `--- ${label('print.kot.end')} ---`,
    warnings,
    false,
    arabicShaping,
    undefined,
    cols,
    language,
  ).newline();

  enc.newline().newline().newline().cut();

  return enc.encode();
}

function thermalRule(
  enc: ReceiptPrinterEncoder,
  style: 'single' | 'double',
  columns: number,
  capabilities: ThermalPrinterCapabilities,
): void {
  const character = style === 'double' ? '═' : '─';
  if (
    capabilities.shaping.arabic &&
    capabilities.encoding.codePages.every((codePage) => codePage === 'ascii')
  ) {
    (enc as ReceiptPrinterEncoder & { raw: (data: Uint8Array) => ReceiptPrinterEncoder })
      .raw(new TextEncoder().encode(character.repeat(columns)))
      .newline();
    return;
  }
  enc.rule({ style });
}

// Fallback label when thermal capabilities cannot represent metadata.
const UNSUPPORTED_METADATA_PLACEHOLDER = '[UNSUPPORTED]';

function thermalSafeMetadataValue(
  value: string,
  language: string,
  arabicShaping: boolean,
  capabilities?: ThermalPrinterCapabilities,
): string {
  return thermalSafeHeaderText(
    value,
    UNSUPPORTED_METADATA_PLACEHOLDER,
    language,
    arabicShaping,
    capabilities,
  );
}

function thermalSafeHeaderText(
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
  return thermalTextFallback(value, fallback, merged);
}

function resolveOrderType(type: string, language: string): string {
  const keys: Record<string, string> = {
    dine_in: 'pos.orderTypeDineIn',
    delivery: 'pos.orderTypeDelivery',
    online: 'pos.orderTypeOnline',
    takeaway: 'pos.orderTypeTakeaway',
  };
  const key = keys[type];
  if (!key) return String(type).replace(/_/g, ' ').toUpperCase();
  return printLabelResolver(key, language);
}

function formatOrderNumber(label: string, orderNumber: string): string {
  return label.replace('{number}', orderNumber);
}

function parseAddons(addons: unknown): Array<{ name: string; quantity?: number }> {
  if (!addons) return [];
  if (typeof addons === 'string') {
    try {
      const parsed = JSON.parse(addons);
      return Array.isArray(parsed) ? parsed.filter(hasAddonName) : [];
    } catch {
      return [];
    }
  }
  return Array.isArray(addons) ? addons.filter(hasAddonName) : [];
}

function hasAddonName(addon: unknown): addon is { name: string } {
  return (
    typeof addon === 'object' &&
    addon !== null &&
    typeof (addon as { name?: unknown }).name === 'string'
  );
}
