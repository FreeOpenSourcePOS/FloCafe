/** PrintDocument v1 compact thermal receipt renderer; maps print blocks to ESC/POS token lines. */

import { parseDbTimestamp } from '../db';
import { getCurrencyFractionDigits } from '../countries';
import type { PrinterCutMode } from './profiles';
import {
  isThermalTextRepresentable,
  type ThermalPrinterCapabilities,
} from '../../shared/print/thermal-capabilities';
import { receiptChargeLines } from '../../shared/charges';
import {
  concatBytes,
  encodeGsV0Band,
  rasterCapabilityEnabled,
  type RasterSemanticLineGroup,
  type RasterTextLayout,
} from '../../shared/print/raster';
import { getLogoRasterBands } from '../../shared/print/image-raster';
import {
  displayCellWidth,
  padToDisplayCells,
  truncateToDisplayCells,
} from '../../shared/print/width';
import {
  addonRows,
  appendPoweredByFooter,
  buildEscPos,
  financialRows,
  formatCurrency,
  itemAmountWidth,
  itemRows,
  itemNameWidth,
  normalizeThermalText,
  maskPhoneOnReceipt,
  pushCenteredWrapped,
  pushWrapped,
  resolveCurrencyPrefix,
  taxBreakdownRows,
  truncate,
  truncateShapedLine,
  type PrintWarning,
} from './formatting-helpers';
import { buildBillPrintContext, buildBillPrintData } from './document-classic';
import { itemTableHeaderRaster } from './item-table-layout';
import {
  buildBillDocument,
  getBlock,
  type BusinessHeaderBlock,
  type CustomerBlock,
  type DocumentMetaBlock,
  type ItemTableBlock,
  type MessageBlock,
  type PaymentsBlock,
  type PrintDocument,
  type SemanticLabel,
  type TaxBreakdownBlock,
  type TotalsBlock,
  layoutStyledUnit,
  paymentDisplayRows,
  type ThermalLayoutContext,
} from '../../shared/print';

// Document to compact ESC/POS token lines.

/** Renderer options: physical/locale presentation only, no business data. */
export interface CompactDocumentRenderOptions {
  readonly columns: number;
  readonly language: string;
  readonly locale: string;
  readonly timezone?: string;
  /** Currency prefix preference (symbol + unicode mode). */
  readonly currency: string;
  readonly currencySymbol: string;
  readonly trimDecimals: boolean;
  readonly useUnicode: boolean;
  readonly arabicShaping: boolean;
  readonly preserveCurrencySymbol?: boolean;
  readonly cutMode: PrinterCutMode;
  readonly capabilities?: ThermalPrinterCapabilities;
  readonly logoCapabilities?: ThermalPrinterCapabilities;
  readonly maskCustomerPhone?: boolean;
  readonly rasterGroups?: RasterSemanticLineGroup[];
  readonly financialLineRanges?: Array<{ lineIndex: number; lineCount: number }>;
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

function compactBannerLines(label: SemanticLabel, context: ThermalLayoutContext): string[] {
  const layout = layoutStyledUnit(
    {
      label: {
        primary: `** ${label.primary} **`,
        ...(label.secondary ? { secondary: `** ${label.secondary} **` } : {}),
      },
      widthMultiplier: 2,
      field: 'reprint banner',
    },
    context,
  );
  const widthToken = layout.widthMultiplier === 2 ? '{DOUBLE_WIDTH}' : '';
  const closeWidthToken = layout.widthMultiplier === 2 ? '{/DOUBLE_WIDTH}' : '';
  return layout.lines.map(
    (line) =>
      `{CENTER}{BOLD}{DOUBLE_HEIGHT}${widthToken}${normalizeThermalText(line, context.capabilities)}${closeWidthToken}{/DOUBLE_HEIGHT}{/BOLD}{/CENTER}`,
  );
}

/** Column header row, composed from the document's own header labels. */
function compactItemHeader(
  block: ItemTableBlock,
  nameLen: number,
  amtLen: number,
  language: string,
  capabilities?: ThermalPrinterCapabilities,
): string {
  const qtyW = 4;
  const itemLabel = normalizeThermalText(labelOf(block.header.item), capabilities);
  const qtyLabel = normalizeThermalText(labelOf(block.header.quantity), capabilities);
  const amountLabel = normalizeThermalText(labelOf(block.header.amount), capabilities);
  const fit = (value: string, length: number): string =>
    capabilities?.raster.enabled === true && !isThermalTextRepresentable(value, capabilities)
      ? value
      : truncateToDisplayCells(value, length);
  const item = padToDisplayCells(fit(itemLabel, nameLen), nameLen);
  const qty = padToDisplayCells(fit(qtyLabel, qtyW), qtyW);
  const amount = fit(amountLabel, Math.max(1, amtLen - 1));
  return item + qty + ' '.repeat(Math.max(0, amtLen - displayCellWidth(amount))) + amount;
}

/** Map a PrintDocument onto compact token-line layout. */
export function renderBillDocumentToCompactLines(
  document: PrintDocument,
  options: CompactDocumentRenderOptions,
): string[] {
  const cols = options.columns;
  const lines: string[] = [];

  const header = getBlock(document, 'business-header') as BusinessHeaderBlock | undefined;
  const meta = getBlock(document, 'document-meta') as DocumentMetaBlock | undefined;
  const customer = getBlock(document, 'customer') as CustomerBlock | undefined;
  const items = getBlock(document, 'item-table') as ItemTableBlock | undefined;
  const breakdown = getBlock(document, 'tax-breakdown') as TaxBreakdownBlock | undefined;
  const totals = getBlock(document, 'totals') as TotalsBlock | undefined;
  const payments = getBlock(document, 'payments') as PaymentsBlock | undefined;
  const messages = getBlock(document, 'message') as MessageBlock | undefined;

  const prefix = resolveCurrencyPrefix(
    options.currencySymbol,
    options.useUnicode,
    options.capabilities,
    options.preserveCurrencySymbol === true,
    options.currency,
  );
  const fractionDigits = getCurrencyFractionDigits(options.currency);
  const trimDecimals = options.trimDecimals === true;
  const tzOptions = options.timezone ? { timeZone: options.timezone } : undefined;
  const bar = '='.repeat(cols);
  const dash = '-'.repeat(cols);
  const normalize = (text: string): string => normalizeThermalText(text, options.capabilities);
  const markGroup = (
    groupId: string,
    start: number,
    sourceLines?: readonly string[],
    sourceControlLines?: readonly string[],
    financial = false,
    sourceLayouts?: readonly (RasterTextLayout | undefined)[],
  ): void => {
    if (options.rasterGroups && lines.length > start)
      options.rasterGroups.push({
        groupId,
        lineIndex: start,
        lineCount: lines.length - start,
        ...(sourceLines ? { sourceLines } : {}),
        ...(sourceControlLines ? { sourceControlLines } : {}),
        ...(sourceLayouts ? { sourceLayouts } : {}),
        ...(financial ? { financial: true } : {}),
      });
  };
  const recordFinancialLines = (
    start: number,
    rendered: readonly string[],
    financial = true,
  ): void => {
    if (!financial) return;
    if (!options.financialLineRanges) return;
    rendered.forEach((line, offset) => {
      options.financialLineRanges!.push({ lineIndex: start + offset, lineCount: 1 });
    });
  };

  lines.push('{INIT}');

  // Reprint banner (MessageBlock).
  const messageStart = lines.length;
  const messageSourceLines: string[] = [];
  const messageSourceControlLines: string[] = [];
  if (messages?.reprintBanner) {
    const bannerLines = compactBannerLines(messages.reprintBanner, {
      logicalColumns: cols,
      direction: document.direction.base,
      languages: document.languages,
      capabilities: options.capabilities,
    });
    lines.push(...bannerLines);
    messageSourceLines.push(...bannerLines.map((line) => line.replace(/\{[^}]+\}/g, '')));
    messageSourceControlLines.push(...bannerLines);
  }

  // Online-order banner (#284, MessageBlock).
  if (messages?.onlineOrderBanner) {
    const banner = messages.onlineOrderBanner;
    const bannerLines = compactBannerLines(banner.label, {
      logicalColumns: cols,
      direction: document.direction.base,
      languages: document.languages,
      capabilities: options.capabilities,
    });
    lines.push(...bannerLines);
    messageSourceLines.push(...bannerLines.map((line) => line.replace(/\{[^}]+\}/g, '')));
    messageSourceControlLines.push(...bannerLines);
    if (banner.platform.text) {
      lines.push('{CENTER}' + normalize(banner.platform.text) + '{/CENTER}');
      messageSourceLines.push(banner.platform.text);
      messageSourceControlLines.push(lines.at(-1) ?? '');
    }
    if (banner.externalOrderId.text) {
      lines.push('{CENTER}#' + normalize(banner.externalOrderId.text) + '{/CENTER}');
      messageSourceLines.push('#' + banner.externalOrderId.text);
      messageSourceControlLines.push(lines.at(-1) ?? '');
    }
  }
  markGroup('message', messageStart, messageSourceLines, messageSourceControlLines);

  // Business header (store name only — compact keeps contact facts in the footer).
  const logoCapabilities = options.logoCapabilities ?? options.capabilities;
  if (
    header?.logoRaster &&
    (logoCapabilities === undefined || rasterCapabilityEnabled(logoCapabilities))
  ) {
    const widthDots = logoCapabilities?.raster?.widthDots ?? (cols <= 32 ? 384 : 576);
    const maxBandHeight = logoCapabilities?.raster?.maxBandHeight ?? 200;
    const bands = getLogoRasterBands(header.logoRaster, widthDots, maxBandHeight);
    if (bands.length > 0) {
      const rawBytes = concatBytes(bands.map((band) => encodeGsV0Band(band, maxBandHeight)));
      lines.push(`{RAW_BYTES:${Buffer.from(rawBytes).toString('base64')}}`);
    }
  }
  const headerStart = lines.length;
  if (header?.name)
    lines.push(
      '{STORE_NAME}{CENTER}{BOLD}' +
        truncateShapedLine(
          header.name.text,
          cols,
          options.arabicShaping,
          options.language,
          options.capabilities,
        ) +
        '{/BOLD}{/CENTER}',
    );
  markGroup(
    'business-header',
    headerStart,
    header?.name ? [header.name.text] : [],
    header?.name ? [lines[headerStart] ?? ''] : [],
  );
  lines.push(bar);

  // Document meta.
  const metaStart = lines.length;
  const metaSourceLines: string[] = [];
  if (meta) {
    const cleanOrderNumber = meta.orderNumber?.text.trim().replace(/^#/, '') ?? '';
    if (meta.showLargeOrderNumber === true && cleanOrderNumber.length > 0) {
      const orderBannerText = `#${cleanOrderNumber}`;
      const layout = layoutStyledUnit(
        { text: orderBannerText, widthMultiplier: 2, field: 'order number banner' },
        {
          logicalColumns: cols,
          direction: 'ltr',
          languages: document.languages,
          capabilities: options.capabilities,
        },
      );
      const widthToken = layout.widthMultiplier === 2 ? '{DOUBLE_WIDTH}' : '';
      const closeWidthToken = layout.widthMultiplier === 2 ? '{/DOUBLE_WIDTH}' : '';
      for (const bannerLine of layout.lines) {
        lines.push(
          `{CENTER}{BOLD}{DOUBLE_HEIGHT}${widthToken}${normalize(bannerLine)}${closeWidthToken}{/DOUBLE_HEIGHT}{/BOLD}{/CENTER}`,
        );
        metaSourceLines.push(bannerLine);
      }
    }
    lines.push(normalize(labelOf(meta.billNumberLabel) + ': ' + meta.invoiceNumber.text));
    metaSourceLines.push(labelOf(meta.billNumberLabel) + ': ' + meta.invoiceNumber.text);
    const date = parseDbTimestamp(meta.timestamp.text);
    const dateText =
      date.toLocaleDateString(options.locale + '-u-nu-latn', tzOptions) +
      ' ' +
      date.toLocaleTimeString(options.locale + '-u-nu-latn', tzOptions);
    lines.push(normalize(labelOf(meta.dateLabel) + ': ' + dateText));
    metaSourceLines.push(labelOf(meta.dateLabel) + ': ' + dateText);
    if (meta.table) {
      lines.push(
        truncateShapedLine(
          meta.table.label.primary.replace('{name}', meta.table.name.text),
          cols,
          options.arabicShaping,
          options.language,
          options.capabilities,
        ),
      );
      metaSourceLines.push(meta.table.label.primary.replace('{name}', meta.table.name.text));
    }
  }
  markGroup('document-meta', metaStart, metaSourceLines);
  const customerStart = lines.length;
  const customerSourceLines: string[] = [];
  const customerSourceControlLines: string[] = [];
  if (customer?.heading) {
    lines.push(normalize(labelOf(customer.heading)));
    customerSourceLines.push(labelOf(customer.heading));
    customerSourceControlLines.push(lines.at(-1) ?? '');
  }
  if (customer?.name) {
    lines.push(
      truncateShapedLine(
        labelOf(customer.nameLabel) + ': ' + customer.name.text,
        cols,
        options.arabicShaping,
        options.language,
        options.capabilities,
      ),
    );
    customerSourceLines.push(labelOf(customer.nameLabel) + ': ' + customer.name.text);
    customerSourceControlLines.push(lines.at(-1) ?? '');
  }
  if (customer?.phone) {
    const phone = options.maskCustomerPhone
      ? maskPhoneOnReceipt(customer.phone.text)
      : customer.phone.text;
    lines.push(normalize(labelOf(customer.phoneLabel) + ': ' + phone));
    customerSourceLines.push(labelOf(customer.phoneLabel) + ': ' + phone);
    customerSourceControlLines.push(lines.at(-1) ?? '');
  }
  if (customer?.address) {
    // Wrapped, not truncated: the compact layout still has to carry a full address.
    const labeled = labelOf(customer.addressLabel) + ': ' + customer.address.text;
    const addressStart = lines.length;
    pushWrapped(lines, labeled, cols, options.language, options.capabilities);
    customerSourceLines.push(labeled);
    customerSourceControlLines.push(lines[addressStart] ?? '');
  }
  for (const extra of customer?.extraLines ?? []) {
    const extraStart = lines.length;
    pushWrapped(lines, extra.text, cols, options.language, options.capabilities);
    customerSourceLines.push(extra.text);
    customerSourceControlLines.push(lines[extraStart] ?? '');
  }
  if (options.rasterGroups && lines.length > customerStart)
    options.rasterGroups.push({
      groupId: 'customer',
      lineIndex: customerStart,
      lineCount: lines.length - customerStart,
      sourceLines: customerSourceLines,
      sourceControlLines: customerSourceControlLines,
    });
  lines.push(dash);

  // Item table.
  if (items) {
    const amtLen = itemAmountWidth(
      {
        items: items.rows.map((row) => ({
          total: row.amount,
          addons: row.addons.map((addon) => ({ price: addon.price })),
        })),
      },
      prefix,
      options.locale,
      trimDecimals,
      cols,
      fractionDigits,
    );
    const nameLen = itemNameWidth(cols, amtLen);
    const headerStart = lines.length;
    lines.push(compactItemHeader(items, nameLen, amtLen, options.language, options.capabilities));
    if (options.rasterGroups) {
      options.rasterGroups.push({
        groupId: 'item-table-header',
        lineIndex: headerStart,
        lineCount: 1,
        ...itemTableHeaderRaster(items.header, { nameLen, amtLen, cols }),
        sourceControlLines: [lines[headerStart] ?? ''],
      });
    }
    lines.push(dash);

    for (const [rowIndex, row] of items.rows.entries()) {
      const rowStart = lines.length;
      const rowLines = itemRows(
        { product_name: row.name.text, quantity: row.quantity, total: row.amount },
        nameLen,
        amtLen,
        cols,
        prefix,
        options.locale,
        trimDecimals,
        options.language,
        fractionDigits,
        options.capabilities,
      );
      lines.push(...rowLines);
      recordFinancialLines(rowStart, rowLines);
      const amount = formatCurrency(
        row.amount,
        prefix,
        options.locale,
        trimDecimals,
        fractionDigits,
      );
      const sourceLines = [`${row.name.text} ${row.quantity} ${amount}`];
      const sourceControlLines = [rowLines[0] ?? ''];
      const sourceLayouts: Array<RasterTextLayout | undefined> = [
        {
          kind: 'financial-item',
          columns: [
            { text: row.name.text, align: 'left', widthRatio: nameLen / cols },
            { text: String(row.quantity), align: 'left', widthRatio: 4 / cols },
            { text: amount.trimStart(), align: 'right', widthRatio: amtLen / cols },
          ],
        },
      ];
      const financialSourceLines = [true];
      for (const addon of row.addons) {
        const addonLines = addonRows(
          { name: addon.name.text, price: addon.price, quantity: addon.quantity },
          nameLen,
          amtLen,
          cols,
          prefix,
          options.locale,
          trimDecimals,
          options.language,
          fractionDigits,
          options.capabilities,
        );
        const addonStart = lines.length;
        lines.push(...addonLines);
        if (addon.price) recordFinancialLines(addonStart, addonLines);
        const quantitySuffix = (addon.quantity ?? 1) > 1 ? ` x${addon.quantity}` : '';
        const addonLabel = `  + ${addon.name.text}${quantitySuffix}`;
        const addonAmount = addon.price
          ? formatCurrency(addon.price, prefix, options.locale, trimDecimals, fractionDigits)
          : '';
        sourceLines.push(`${addonLabel}${addon.price ? ` ${addonAmount}` : ''}`);
        sourceControlLines.push(addonLines[0] ?? '');
        sourceLayouts.push(
          addon.price
            ? {
                kind: 'financial-summary',
                columns: [
                  { text: addonLabel, align: 'left', widthRatio: nameLen / cols },
                  {
                    text: addonAmount.trimStart(),
                    align: 'right',
                    widthRatio: (cols - nameLen) / cols,
                  },
                ],
              }
            : undefined,
        );
        financialSourceLines.push(Boolean(addon.price));
      }
      if (row.specialInstructions) {
        const instructionLine = normalize(
          '  ' +
            labelOf(items.noteLabel) +
            ': ' +
            truncate(
              row.specialInstructions.text,
              cols - 8,
              options.language,
              options.capabilities,
            ),
        );
        lines.push(instructionLine);
        sourceLines.push('  ' + labelOf(items.noteLabel) + ': ' + row.specialInstructions.text);
        sourceControlLines.push(instructionLine);
        sourceLayouts.push(undefined);
        financialSourceLines.push(false);
      }
      if (options.rasterGroups && lines.length > rowStart) {
        const group = {
          groupId: `item-table-row-${rowIndex}`,
          lineIndex: rowStart,
          lineCount: lines.length - rowStart,
        };
        options.rasterGroups.push({
          ...group,
          sourceLines,
          sourceControlLines,
          sourceLayouts,
          financialSourceLines,
          financial: true,
        });
      }
    }
  }

  lines.push(dash);

  // Totals (compact has no loyalty points section).
  const totalsStart = lines.length;
  const totalsSourceLines: string[] = [];
  const totalsSourceControlLines: string[] = [];
  const totalsSourceLayouts: Array<RasterTextLayout | undefined> = [];
  const pushTotalRow = (
    rendered: string[],
    bold = false,
    sourceLabel?: string,
    sourceValue?: string,
  ): void => {
    const start = lines.length;
    const tokenLines = bold ? rendered.map((line) => `{BOLD}${line}{/BOLD}`) : rendered;
    lines.push(...tokenLines);
    recordFinancialLines(start, tokenLines);
    totalsSourceLines.push(
      sourceLabel !== undefined && sourceValue !== undefined
        ? `${sourceLabel} ${sourceValue.trimStart()}`
        : rendered.join(' '),
    );
    totalsSourceControlLines.push(tokenLines[0] ?? '');
    totalsSourceLayouts.push(
      sourceLabel !== undefined && sourceValue !== undefined
        ? {
            kind: 'financial-summary',
            columns: [
              { text: sourceLabel, align: 'left', widthRatio: Math.max(0.1, (cols - 12) / cols) },
              {
                text: sourceValue.trimStart(),
                align: 'right',
                widthRatio: Math.min(0.9, 12 / cols),
              },
            ],
          }
        : undefined,
    );
  };
  if (totals) {
    const subtotalValue = formatCurrency(
      totals.subtotal.amount,
      prefix,
      options.locale,
      trimDecimals,
      fractionDigits,
    );
    pushTotalRow(
      financialRows(
        labelOf(totals.subtotal.label),
        subtotalValue,
        cols,
        options.language,
        options.capabilities,
      ),
      false,
      labelOf(totals.subtotal.label),
      subtotalValue,
    );
    if (totals.discount) {
      const discountValue =
        '-' +
        formatCurrency(
          totals.discount.amount,
          prefix,
          options.locale,
          trimDecimals,
          fractionDigits,
        );
      pushTotalRow(
        financialRows(
          labelOf(totals.discount.label),
          discountValue,
          cols,
          options.language,
          options.capabilities,
        ),
        false,
        labelOf(totals.discount.label),
        discountValue,
      );
    }
    if (breakdown && breakdown.lines.length > 0) {
      for (const line of breakdown.lines) {
        const rateSuffix = line.rate === null ? '' : ` @${line.rate}%`;
        const rawLabel = labelOf(line.label) + rateSuffix;
        const value = formatCurrency(
          line.amount,
          prefix,
          options.locale,
          trimDecimals,
          fractionDigits,
        );
        pushTotalRow(
          taxBreakdownRows(
            labelOf(line.label),
            line.rate,
            value,
            cols,
            options.language,
            options.capabilities,
          ),
          false,
          rawLabel,
          value,
        );
      }
    } else if (totals.tax) {
      const value = formatCurrency(
        totals.tax.amount,
        prefix,
        options.locale,
        trimDecimals,
        fractionDigits,
      );
      pushTotalRow(
        financialRows(
          labelOf(totals.tax.label),
          value,
          cols,
          options.language,
          options.capabilities,
        ),
        false,
        labelOf(totals.tax.label),
        value,
      );
    }
    const itemisedCharges = receiptChargeLines(totals.chargesBreakdown);
    const itemisedIds = new Set(itemisedCharges.map((charge) => charge.id));
    if (totals.serviceCharge && !itemisedIds.has('service_charge')) {
      const value = formatCurrency(
        totals.serviceCharge.amount,
        prefix,
        options.locale,
        trimDecimals,
        fractionDigits,
      );
      pushTotalRow(
        financialRows(
          labelOf(totals.serviceCharge.label),
          value,
          cols,
          options.language,
          options.capabilities,
        ),
        false,
        labelOf(totals.serviceCharge.label),
        value,
      );
    }
    if (totals.deliveryCharge) {
      const value = formatCurrency(
        totals.deliveryCharge.amount,
        prefix,
        options.locale,
        trimDecimals,
        fractionDigits,
      );
      pushTotalRow(
        financialRows(
          labelOf(totals.deliveryCharge.label),
          value,
          cols,
          options.language,
          options.capabilities,
        ),
        false,
        labelOf(totals.deliveryCharge.label),
        value,
      );
    }
    if (totals.packagingCharge && !itemisedIds.has('packaging_charge')) {
      const value = formatCurrency(
        totals.packagingCharge.amount,
        prefix,
        options.locale,
        trimDecimals,
        fractionDigits,
      );
      pushTotalRow(
        financialRows(
          labelOf(totals.packagingCharge.label),
          value,
          cols,
          options.language,
          options.capabilities,
        ),
        false,
        labelOf(totals.packagingCharge.label),
        value,
      );
    }
    // Itemised engine charges: a bill without a breakdown keeps the legacy rows.
    for (const charge of itemisedCharges) {
      const value = formatCurrency(
        charge.amount,
        prefix,
        options.locale,
        trimDecimals,
        fractionDigits,
      );
      pushTotalRow(
        financialRows(charge.name, value, cols, options.language, options.capabilities),
        false,
        charge.name,
        value,
      );
    }
    const grandTotalValue = formatCurrency(
      totals.grandTotal.amount,
      prefix,
      options.locale,
      trimDecimals,
      fractionDigits,
    );
    pushTotalRow(
      financialRows(
        labelOf(totals.grandTotal.label),
        grandTotalValue,
        cols,
        options.language,
        options.capabilities,
      ),
      true,
      labelOf(totals.grandTotal.label),
      grandTotalValue,
    );
  }
  markGroup(
    'totals',
    totalsStart,
    totalsSourceLines,
    totalsSourceControlLines,
    true,
    totalsSourceLayouts,
  );

  // Payments.
  const paymentSourceLines: string[] = [];
  const paymentSourceControlLines: string[] = [];
  const paymentSourceLayouts: Array<RasterTextLayout | undefined> = [];
  // The divider stays outside the raster group so it prints natively at full width.
  if (payments && payments.lines.length > 0) lines.push(dash);
  const paymentsStart = lines.length;
  if (payments && payments.lines.length > 0) {
    const pushPaymentRow = (rawLabel: string, amount: number): void => {
      const methodLabel = truncate(rawLabel, cols - 12, options.language, options.capabilities);
      const value = formatCurrency(amount, prefix, options.locale, trimDecimals, fractionDigits);
      const rendered = financialRows(
        methodLabel,
        value,
        cols,
        options.language,
        options.capabilities,
      );
      recordFinancialLines(lines.length, rendered);
      lines.push(...rendered);
      paymentSourceLines.push(`${rawLabel} ${value.trimStart()}`);
      paymentSourceControlLines.push(rendered[0] ?? '');
      paymentSourceLayouts.push({
        kind: 'financial-summary',
        columns: [
          { text: rawLabel, align: 'left', widthRatio: Math.max(0.1, (cols - 12) / cols) },
          { text: value.trimStart(), align: 'right', widthRatio: Math.min(0.9, 12 / cols) },
        ],
      });
    };
    for (const line of payments.lines) {
      for (const row of paymentDisplayRows(line)) {
        pushPaymentRow(paymentLabel(row.label), row.amount);
      }
    }
  }
  markGroup(
    'payments',
    paymentsStart,
    paymentSourceLines,
    paymentSourceControlLines,
    true,
    paymentSourceLayouts,
  );

  // Footer contact details.
  lines.push(bar);
  const businessFooterStart = lines.length;
  const businessFooterSourceLines: string[] = [];
  const businessFooterSourceControlLines: string[] = [];
  if (header?.address) {
    const start = lines.length;
    pushWrapped(lines, header.address.text, cols, options.language, options.capabilities);
    businessFooterSourceLines.push(header.address.text);
    businessFooterSourceControlLines.push(lines[start] ?? '');
  }
  if (header?.phone && header.phoneLabel) {
    const start = lines.length;
    pushWrapped(
      lines,
      labelOf(header.phoneLabel) + ': ' + header.phone.text,
      cols,
      options.language,
      options.capabilities,
    );
    businessFooterSourceLines.push(labelOf(header.phoneLabel) + ': ' + header.phone.text);
    businessFooterSourceControlLines.push(lines[start] ?? '');
  }
  if (header?.taxId) {
    const start = lines.length;
    pushWrapped(
      lines,
      labelOf(header.taxId.label) + ': ' + header.taxId.value.text,
      cols,
      options.language,
      options.capabilities,
    );
    businessFooterSourceLines.push(labelOf(header.taxId.label) + ': ' + header.taxId.value.text);
    businessFooterSourceControlLines.push(lines[start] ?? '');
  }
  if (header?.instagramHandle) {
    const start = lines.length;
    pushWrapped(lines, header.instagramHandle.text, cols, options.language, options.capabilities);
    businessFooterSourceLines.push(header.instagramHandle.text);
    businessFooterSourceControlLines.push(lines[start] ?? '');
  }
  markGroup(
    'business-header',
    businessFooterStart,
    businessFooterSourceLines,
    businessFooterSourceControlLines,
  );

  const messageFooterStart = lines.length;
  const messageFooterSourceLines: string[] = [];
  const messageFooterSourceControlLines: string[] = [];
  if (messages?.footerNote) {
    const start = lines.length;
    pushCenteredWrapped(
      lines,
      messages.footerNote.text,
      cols,
      options.language,
      options.capabilities,
    );
    messageFooterSourceLines.push(messages.footerNote.text);
    messageFooterSourceControlLines.push(lines[start] ?? '');
  } else if (messages?.thankYou) {
    lines.push('{CENTER}' + normalize(labelOf(messages.thankYou)) + '{/CENTER}');
    messageFooterSourceLines.push(labelOf(messages.thankYou));
    messageFooterSourceControlLines.push(lines.at(-1) ?? '');
  }
  markGroup(
    'message',
    messageFooterStart,
    messageFooterSourceLines,
    messageFooterSourceControlLines,
  );
  appendPoweredByFooter(lines, cols);
  lines.push('{CUT}');

  return lines;
}

// Entry: data -> document -> lines -> bytes.

export interface CompactDocumentRenderResult {
  readonly document: PrintDocument;
  readonly lines: string[];
  readonly data: Buffer;
  readonly warnings: PrintWarning[];
  readonly rasterGroups: readonly RasterSemanticLineGroup[];
}

/** Full document-driven compact pipeline: data -> document -> lines -> bytes. */
export function renderCompactReceiptViaDocument(
  order: any,
  bill: any,
  business: any,
  opts: {
    columns: number;
    language: string;
    additionalLanguage?: string;
    isReprint: boolean;
    useUnicode: boolean;
    arabicShaping: boolean;
    cutMode: PrinterCutMode;
    capabilities?: import('../../shared/print/thermal-capabilities').ThermalPrinterCapabilities;
    maskCustomerPhone?: boolean;
    preserveCurrencySymbol?: boolean;
  },
): CompactDocumentRenderResult {
  const semanticBusiness = opts.maskCustomerPhone
    ? {
        ...(business || {}),
        customer_phone: maskPhoneOnReceipt(String(business?.customer_phone ?? '')),
      }
    : business;
  const printData = buildBillPrintData(order, bill, semanticBusiness, opts.isReprint);
  const printContext = buildBillPrintContext({
    columns: opts.columns,
    language: opts.language,
    ...(opts.additionalLanguage !== undefined
      ? { additionalLanguage: opts.additionalLanguage }
      : {}),
    business: semanticBusiness,
  });
  const document = buildBillDocument(printData, printContext);
  const warnings: PrintWarning[] = [];
  const rasterGroups: RasterSemanticLineGroup[] = [];
  const financialLineRanges: Array<{ lineIndex: number; lineCount: number }> = [];
  const baseRenderOptions = {
    columns: opts.columns,
    language: printContext.languages[0],
    locale: printContext.locale,
    ...(printContext.timezone !== undefined ? { timezone: printContext.timezone } : {}),
    currency: printContext.currency,
    currencySymbol: printContext.currencySymbol,
    trimDecimals: printContext.trimDecimals,
    useUnicode: opts.useUnicode,
    arabicShaping: opts.arabicShaping,
    cutMode: opts.cutMode,
    maskCustomerPhone: false,
    preserveCurrencySymbol: opts.preserveCurrencySymbol,
  };
  const lines = renderBillDocumentToCompactLines(document, {
    ...baseRenderOptions,
    capabilities: opts.capabilities,
    rasterGroups,
    financialLineRanges,
  });
  let nativeLines = lines;
  let nativeFinancialLineRanges = financialLineRanges;
  if (opts.capabilities?.raster.enabled === true) {
    nativeFinancialLineRanges = [];
    nativeLines = renderBillDocumentToCompactLines(document, {
      ...baseRenderOptions,
      capabilities: {
        ...opts.capabilities,
        raster: { ...opts.capabilities.raster, enabled: false },
      },
      logoCapabilities: opts.capabilities,
      financialLineRanges: nativeFinancialLineRanges,
    });
  }
  const data = buildEscPos(
    nativeLines,
    opts.useUnicode,
    {
      cutMode: opts.cutMode,
      arabicShaping: opts.arabicShaping,
      columns: opts.columns,
      language: opts.language,
      capabilities: opts.capabilities,
      financialLineRanges: nativeFinancialLineRanges,
    },
    warnings,
  );
  return { document, lines, data, warnings, rasterGroups };
}
