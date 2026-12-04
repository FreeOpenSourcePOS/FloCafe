/** Thermal-width bill printing using browser print dialog for merchants without hardware printers. */

import type { Bill, Tenant } from '@/lib/types';
import { receiptChargeLines } from '@/lib/charges';
import toast from 'react-hot-toast';
import type { PrintWarning } from './warnings';
import {
  getCountryByCode,
  getCurrencyFractionDigits,
  getCurrencySymbol,
  resolveIntlCurrencyDisplay,
  formatCurrencyForTenant,
  formatNumberForTenant,
  formatDateForTenant,
} from '@/lib/countries';
import { columnsForReceiptPaperSize } from '@print/width';
import { normalizePrinterTextSize, type PrinterTextSize } from '@print/text-size';
import { parseDbTimestamp } from '@/lib/utils';
import { loadLocaleMessages } from '@/lib/i18n/loader';
import {
  buildFrontendBillDocument,
  ensurePrintLanguagesLoaded,
  printLabelResolver,
  resolveBillPrintLanguages,
  resolveReadyBillPrintLanguages,
} from './print-document';
import { LANGUAGES, type Language } from '@/lib/i18n/languages';
import {
  getBlock,
  type BusinessHeaderBlock,
  type CustomerBlock,
  type DirectionalText,
  type DocumentMetaBlock,
  type FelPrintSnapshot,
  type ItemTableBlock,
  type MessageBlock,
  type PaymentsBlock,
  paymentDisplayRows,
  type TaxBreakdownBlock,
  type TotalsBlock,
} from '@print/document';
import type { ResolvedPrintLanguages, TextDirection } from '@print/types';
import { captureDemoPrintAsync } from '@/lib/demo';

export type PaperSize = 'thermal58' | 'thermal80';

/** The slice of a tenant a browser receipt needs to render locale-correctly. */
export type ReceiptTenant = Pick<
  Tenant,
  | 'business_name'
  | 'currency'
  | 'country'
  | 'timezone'
  | 'currency_display'
  | 'number_digits'
  | 'calendar'
>;

/** Encodes HTML entity characters so database-sourced values can't inject markup/scripts into the bill print window. */
export function escapeHtml(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** Render one kernel-annotated value with bidi-isolated LTR span when RTL. */
function directionalValue(value: DirectionalText | null, base: TextDirection): string {
  if (!value) return '';
  if (value.direction === 'ltr' && base === 'rtl') {
    return `<span class="ltr" dir="ltr">${escapeHtml(value.text)}</span>`;
  }
  return escapeHtml(value.text);
}

export interface WebPrintOptions {
  paperSize?: PaperSize;
  /** Per-printer text size ('normal' | 'large' | 'extra_large'). Default: 'normal'. */
  textSize?: PrinterTextSize;
  /** Exact column count the configured printer declares; overrides `paperSize`. */
  columns?: number;
  includeTaxId?: boolean;
  taxRegistrationNumber?: string;
  address?: string;
  phone?: string;
  footerNote?: string;
  businessName?: string;
  showBusinessName?: boolean;
  showLogo?: boolean;
  receiptLogo?: string;
  receiptLogoRaster?: string;
  showTaxBreakdown?: boolean;
  showCustomerName?: boolean;
  showCustomerPhone?: boolean;
  deliveryShowCustomerPhoneAlways?: boolean;
  showTableNumber?: boolean;
  /** Print the Order Number in a large bold callout banner on customer receipts. */
  showLargeOrderNumber?: boolean;
  /** Ignored for browser receipts: HTML uses locale currency formatting and code fallback. */
  useUnicode?: boolean;
  /** Show a large "REPRINT" banner so a reprinted bill can't be mistaken for the original. */
  isReprint?: boolean;
  /** Hide trailing .00 on printed amounts while keeping non-zero decimals. */
  trimDecimals?: boolean;
  /** UI language used when resolving an inherited receipt language policy. */
  language?: Language;
  /** Resolved receipt languages supplied by the caller's print policy. */
  languages?: ResolvedPrintLanguages;
}

/** Resolve tax-id label printed on receipt (special case for Iranian Economic Code). */
function resolveTaxIdLabel(country: string | undefined, lang: Language): string {
  if (country?.toUpperCase() === 'IR') return printLabelResolver('receipt.economicCode', lang);
  return getCountryByCode(country ?? '')?.taxIdLabel || 'Tax ID';
}

/** Ensure the requested receipt language messages are loaded in memory. */
export async function ensureReceiptMessagesLoaded(lang: Language): Promise<Language[]> {
  try {
    await loadLocaleMessages(lang);
    return [];
  } catch {
    return [lang];
  }
}

/** Generate HTML for A4/A5 printing and open print dialog. */
export async function printWebBill(
  bill: Bill,
  tenant: ReceiptTenant,
  opts: WebPrintOptions = {},
  reservedWindow?: Window | null,
): Promise<PrintWarning[]> {
  return printWebBills([bill], tenant, opts, reservedWindow);
}

/** Print several bills in one print dialog, each bill on its own page. */
export async function printWebBills(
  bills: Bill[],
  tenant: ReceiptTenant,
  opts: WebPrintOptions = {},
  reservedWindow?: Window | null,
): Promise<PrintWarning[]> {
  // 1. Open popup window synchronously to maintain transient user activation
  const printWindow =
    reservedWindow === undefined
      ? typeof window !== 'undefined'
        ? window.open('', '_blank', 'width=800,height=600')
        : null
      : reservedWindow;
  if (!printWindow && typeof document === 'undefined') {
    toast.error('Please allow popups to print bills');
    throw new Error('Popup window was blocked by browser');
  }

  // Ensure print policy and language bundles are loaded before synchronous document build.
  let warnings: PrintWarning[];
  let html: string;
  try {
    const languages = opts.languages ?? (await resolveReadyBillPrintLanguages(opts.language));
    const failedLanguages = await ensurePrintLanguagesLoaded(languages);
    warnings = failedLanguages.map((language) => ({
      field: 'receipt language',
      text: language,
      message: `Receipt language "${language}" could not be loaded, so English labels were used. Check the locale bundle and retry.`,
      kind: 'locale' as const,
    }));
    html =
      bills.length === 1
        ? generateBillHtml(bills[0], tenant, { ...opts, languages })
        : generateBillsHtml(bills, tenant, { ...opts, languages });
  } catch (error) {
    if (printWindow && !printWindow.closed) printWindow.close();
    throw error;
  }

  if (!printWindow) {
    await printHtmlInHiddenFrame(html);
    return warnings;
  }

  // 3. Write HTML and trigger print
  if (printWindow.closed) {
    throw new Error('Print window was closed before receipt could be printed');
  }

  return new Promise<void>((resolve, reject) => {
    let settled = false;
    let pollTimer: ReturnType<typeof setInterval> | null = null;

    const cleanup = () => {
      if (pollTimer) {
        clearInterval(pollTimer);
        pollTimer = null;
      }
    };

    const settle = (err?: Error) => {
      if (settled) return;
      settled = true;
      cleanup();
      if (err) {
        if (!printWindow.closed) printWindow.close();
        reject(err);
      } else {
        resolve();
      }
    };

    let triggered = false;
    const triggerPrint = async () => {
      if (settled || triggered) return;
      triggered = true;
      try {
        if (printWindow.closed) {
          settle(new Error('Print window was closed before receipt could be printed'));
          return;
        }
        printWindow.addEventListener?.('afterprint', () => {
          if (!printWindow.closed) printWindow.close();
        });
        if (!(await captureDemoPrintAsync(printWindow, 'Browser receipt'))) {
          if (printWindow.closed) {
            settle(new Error('Print window was closed before receipt could be printed'));
            return;
          }
          printWindow.print();
        }
        settle();
      } catch (err) {
        console.error('Failed to trigger print on window:', err);
        settle(err instanceof Error ? err : new Error(String(err)));
      }
    };

    try {
      printWindow.document.open();
      printWindow.document.write(html);
      printWindow.document.close();

      if (printWindow.document.readyState === 'complete') {
        triggerPrint();
      } else {
        printWindow.onload = () => {
          triggerPrint();
        };

        // Poll window state to prevent hanging promise if user closes popup while loading
        let elapsed = 0;
        pollTimer = setInterval(() => {
          elapsed += 50;
          if (printWindow.closed) {
            settle(new Error('Print window was closed before receipt could be printed'));
          } else if (printWindow.document.readyState === 'complete' || elapsed >= 3000) {
            triggerPrint();
          }
        }, 50);
      }
    } catch (err) {
      console.error('Failed to write receipt to print window:', err);
      settle(err instanceof Error ? err : new Error(String(err)));
    }
  }).then(() => warnings);
}

/** Prints through an off-screen iframe, which the popup blocker does not apply to. */
function printHtmlInHiddenFrame(html: string): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const frame = document.createElement('iframe');
    frame.setAttribute('aria-hidden', 'true');
    frame.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0;';
    const remove = () => {
      if (frame.parentNode) frame.parentNode.removeChild(frame);
    };
    frame.onload = async () => {
      try {
        const frameWindow = frame.contentWindow;
        if (!frameWindow) throw new Error('Print frame is unavailable');
        frameWindow.addEventListener('afterprint', remove);
        frameWindow.focus();
        if (!(await captureDemoPrintAsync(frameWindow, 'Browser receipt'))) frameWindow.print();
        setTimeout(remove, 60_000);
        resolve();
      } catch (err) {
        remove();
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    };
    frame.srcdoc = html;
    document.body.appendChild(frame);
  });
}

// Document → HTML rendering
/** Generate HTML string for bill (for preview or PDF generation). */
export function generateBillHtml(
  bill: Bill,
  tenant: ReceiptTenant,
  opts: WebPrintOptions = {},
): string {
  const page = renderBillPage(bill, tenant, opts);
  return `<!DOCTYPE html>
<html lang="${page.localeTag}" dir="${page.dir}">
<head>
  <meta charset="utf-8">
  <title>${page.title}</title>
  <style>
    ${page.styles}
    @media print {
      .no-print { display: none !important; }
      body { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
    }
  </style>
</head>
<body>
  ${page.container}

  <div class="no-print" style="text-align:center;margin-top:20px;">
    <button onclick="window.print()" style="padding:10px 20px;font-size:16px;cursor:pointer;">${escapeHtml(page.printLabel)}</button>
  </div>
</body>
</html>
  `;
}

/** One HTML document holding several bills, each starting on a new page. */
export function generateBillsHtml(
  bills: Bill[],
  tenant: ReceiptTenant,
  opts: WebPrintOptions = {},
): string {
  const pages = bills.map((bill) => renderBillPage(bill, tenant, opts));
  const first = pages[0];
  if (!first) return '';
  return `<!DOCTYPE html>
<html lang="${first.localeTag}" dir="${first.dir}">
<head>
  <meta charset="utf-8">
  <title>${pages.map((page) => page.title).join(' · ')}</title>
  <style>
    ${first.styles}
    .bill-page + .bill-page { break-before: page; page-break-before: always; }
    @media print {
      .no-print { display: none !important; }
      body { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
    }
  </style>
</head>
<body>
  ${pages.map((page) => `<div class="bill-page">\n  ${page.container}\n  </div>`).join('\n  ')}

  <div class="no-print" style="text-align:center;margin-top:20px;">
    <button onclick="window.print()" style="padding:10px 20px;font-size:16px;cursor:pointer;">${escapeHtml(first.printLabel)}</button>
  </div>
</body>
</html>
  `;
}

function renderBillPage(
  bill: Bill,
  tenant: ReceiptTenant,
  opts: WebPrintOptions,
): {
  localeTag: string;
  dir: string;
  title: string;
  styles: string;
  container: string;
  printLabel: string;
} {
  const {
    paperSize = 'thermal58',
    includeTaxId = false,
    taxRegistrationNumber,
    address,
    phone,
    footerNote,
    businessName,
    showBusinessName = true,
    showLogo = false,
    receiptLogo,
    receiptLogoRaster,
    showTaxBreakdown = true,
    showCustomerName = true,
    showCustomerPhone = true,
    deliveryShowCustomerPhoneAlways,
    showTableNumber = true,
    isReprint = false,
    trimDecimals = false,
  } = opts;

  const languages = resolvePrintLanguages(opts);
  const lang = languages[0] as Language;

  const document = buildFrontendBillDocument(bill, tenant, {
    columns: opts.columns ?? columnsForReceiptPaperSize(paperSize === 'thermal80' ? 80 : 58),
    businessName: showBusinessName ? (businessName ?? tenant.business_name) : undefined,
    address,
    phone,
    footerNote,
    taxRegistrationNumber,
    includeTaxId: includeTaxId && !!taxRegistrationNumber,
    taxIdLabel: resolveTaxIdLabel(tenant.country, lang),
    showBusinessName,
    showLogo,
    receiptLogo,
    receiptLogoRaster,
    showTaxBreakdown,
    showCustomerName,
    showCustomerPhone,
    deliveryShowCustomerPhoneAlways,
    showTableNumber,
    showLargeOrderNumber: opts.showLargeOrderNumber,
    isReprint,
    trimDecimals,
    languages,
  });
  const base = document.direction.base;
  const dir = base;
  const localeTag = LANGUAGES[lang]?.locale ?? lang;

  const header = getBlock(document, 'business-header') as BusinessHeaderBlock | undefined;
  const meta = getBlock(document, 'document-meta') as DocumentMetaBlock | undefined;
  const customer = getBlock(document, 'customer') as CustomerBlock | undefined;
  const itemsBlock = getBlock(document, 'item-table') as ItemTableBlock | undefined;
  const breakdown = getBlock(document, 'tax-breakdown') as TaxBreakdownBlock | undefined;
  const totals = getBlock(document, 'totals') as TotalsBlock | undefined;
  const payments = getBlock(document, 'payments') as PaymentsBlock | undefined;
  const messages = getBlock(document, 'message') as MessageBlock | undefined;
  const fel = getBlock(document, 'fel');

  // Presentation labels come from the document or fallback to shared catalog.
  const metaTableLabel = documentLabel(meta?.table?.label, 'pos.tableLabel', lang);
  const L = {
    billNumber: documentLabel(meta?.billNumberLabel, 'receipt.billNumber', lang),
    date: documentLabel(meta?.dateLabel, 'receipt.date', lang),
    table: stripLabelPlaceholder(metaTableLabel),
    customer: documentLabel(customer?.nameLabel, 'pos.customer', lang),
    customerNo: documentLabel(customer?.phoneLabel, 'print.numberShort', lang),
    deliveryAddress: documentLabel(customer?.addressLabel, 'print.deliverySlip.address', lang),
    rate: itemsBlock?.header.rate.primary ?? printLabelResolver('receipt.rate', lang),
    totalTax: surfaceLabel(totals?.tax?.label, 'pos.tax', 'receipt.totalTax', lang),
    deliveryCharge: surfaceLabel(
      totals?.deliveryCharge?.label,
      'pos.delivery',
      'receipt.deliveryCharge',
      lang,
    ),
    packagingCharge: documentLabel(totals?.packagingCharge?.label, 'pos.packaging', lang),
    grandTotal: surfaceLabel(
      totals?.grandTotal?.label,
      'print.grandTotal',
      'receipt.grandTotal',
      lang,
    ),
    taxDetails: breakdown?.heading.primary ?? printLabelResolver('receipt.taxDetails', lang),
    paymentsHeader: payments?.heading.primary ?? printLabelResolver('receipt.payments', lang),
    thankYou: surfaceLabel(messages?.thankYou, 'print.thankYouShort', 'receipt.thankYou', lang),
    taxIncluded: messages?.taxIncluded.primary ?? printLabelResolver('receipt.taxIncluded', lang),
    printBill: printLabelResolver('receipt.printBill', lang),
  };

  const invoiceNumberLabel = L.billNumber;
  const styles = getPaperStyles(paperSize, opts.textSize);

  const items = itemsBlock?.rows ?? [];
  const itemisedCharges = receiptChargeLines(totals?.chargesBreakdown);
  const itemisedChargeIds = new Set(itemisedCharges.map((charge) => charge.id));
  const fmtAmount = (value: number) => formatAmount(value, tenant, trimDecimals);
  const fmtQuantity = (value: number) =>
    formatNumberForTenant(Number(value) || 0, tenant.country, { digits: tenant.number_digits });

  const hasTax = totals?.tax != null || (breakdown != null && breakdown.lines.length > 0);
  const largeOrderNumber =
    meta?.showLargeOrderNumber === true
      ? (meta.orderNumber?.text ?? '').trim().replace(/^#/, '')
      : '';

  const container = `<div class="bill-container">
    ${messages?.reprintBanner ? `<div class="reprint-banner">${escapeHtml(messages.reprintBanner.primary)}</div>` : ''}
    ${messages?.onlineOrderBanner ? `<div class="online-order-banner">${escapeHtml(messages.onlineOrderBanner.label.primary)}${messages.onlineOrderBanner.platform.text ? `<div class="online-order-detail">${escapeHtml(messages.onlineOrderBanner.platform.text)}</div>` : ''}${messages.onlineOrderBanner.externalOrderId.text ? `<div class="online-order-detail">#${escapeHtml(messages.onlineOrderBanner.externalOrderId.text)}</div>` : ''}</div>` : ''}
    <!-- Header -->
    <div class="header">
      ${header?.logo && header.logo.startsWith('data:image/') ? `<div class="logo-container"><img class="receipt-logo" src="${escapeHtml(header.logo)}" alt="Logo" /></div>` : ''}
      ${header?.name ? `<h1>${escapeHtml(header.name.text)}</h1>` : ''}
      ${header?.address ? `<p>${escapeHtml(header.address.text).replace(/\n/g, '<br>')}</p>` : ''}
      ${header?.phone && header.phoneLabel ? `<p>${escapeHtml(header.phoneLabel.primary)}: ${directionalValue(header.phone, base)}</p>` : ''}
      ${header?.taxId ? `<p>${escapeHtml(header.taxId.label.primary)}: ${directionalValue(header.taxId.value, base)}</p>` : ''}
    </div>

    <!-- Bill Details -->
    ${largeOrderNumber ? `<div class="order-number-banner" dir="ltr" style="direction: ltr; unicode-bidi: isolate; font-size: 1.5em; font-weight: 800; text-align: center; border: 2px solid #000; padding: 4px 8px; margin: 6px 0;">#${escapeHtml(largeOrderNumber)}</div>` : ''}
    <div class="bill-details">
      <table>
        <tr>
          <td><strong>${escapeHtml(invoiceNumberLabel)}</strong> ${meta ? directionalValue(meta.invoiceNumber, base) : ''}</td>
          <td class="text-end"><strong>${escapeHtml(L.date)}</strong> ${meta ? escapeHtml(formatReceiptDate(meta.timestamp.text, tenant, LANGUAGES[lang]?.locale ?? lang)) : ''}</td>
        </tr>
        ${meta?.table ? `<tr><td><strong>${escapeHtml(L.table)}</strong> ${escapeHtml(meta.table.name.text)}</td><td></td></tr>` : ''}
        ${customer?.heading ? `<tr><td colspan="2"><strong>${escapeHtml(customer.heading.primary)}</strong></td></tr>` : ''}
        ${customer?.name ? `<tr><td><strong>${escapeHtml(L.customer)}</strong> ${escapeHtml(customer.name.text)}</td><td></td></tr>` : ''}
        ${customer?.phone ? `<tr><td><strong>${escapeHtml(L.customerNo)}</strong> ${directionalValue(customer.phone, base)}</td><td></td></tr>` : ''}
        ${customer?.address ? `<tr><td><strong>${escapeHtml(L.deliveryAddress)}</strong> ${directionalValue(customer.address, base).replace(/\n/g, '<br>')}</td><td></td></tr>` : ''}
      </table>
    </div>

    <!-- Items Table -->
    <table class="items-table">
      <thead>
        <tr>
          <th>${escapeHtml(itemsBlock?.header.item.primary ?? '')}</th>
          <th class="text-end">${escapeHtml(itemsBlock?.header.quantity.primary ?? '')}</th>
          <th class="text-end">${escapeHtml(L.rate)}</th>
          <th class="text-end">${escapeHtml(itemsBlock?.header.amount.primary ?? '')}</th>
        </tr>
      </thead>
      <tbody>
        ${items
          .map(
            (row) => `
          <tr>
            <td>
              ${escapeHtml(row.name.text)}
              ${row.addons.length > 0 ? `<br><small class="text-muted">${row.addons.map((a) => `+ ${escapeHtml(a.name.text)}${(a.quantity ?? 1) > 1 ? ` ×${escapeHtml(a.quantity)}` : ''}${a.price > 0 ? ` (${fmtAmount(a.price)})` : ''}`).join(', ')}</small>` : ''}
              ${row.specialInstructions ? `<br><small class="text-italic">${escapeHtml(row.specialInstructions.text)}</small>` : ''}
            </td>
            <td class="text-end num">${fmtQuantity(row.quantity)}</td>
            <td class="text-end num">${fmtAmount(row.unitPrice ?? 0)}</td>
            <td class="text-end num">${fmtAmount(row.amount)}</td>
          </tr>
        `,
          )
          .join('')}
      </tbody>
    </table>

    <!-- Tax Breakdown -->
    ${
      breakdown && breakdown.lines.length > 0
        ? `
    <table class="tax-table">
      <thead>
        <tr><th colspan="2">${escapeHtml(L.taxDetails)}</th></tr>
      </thead>
      <tbody>
        ${breakdown.lines
          .map(
            (line) => `
          <tr><td>${escapeHtml(line.rate === null ? line.label.primary : `${line.label.primary} @${line.rate}%`)}</td><td class="text-end num">${fmtAmount(line.amount)}</td></tr>
        `,
          )
          .join('')}
      </tbody>
    </table>
    `
        : ''
    }

    <!-- Totals -->
    <table class="totals-table">
      ${
        totals
          ? `
      ${totals.pointsRedeemed ? `<tr><td>${escapeHtml(totals.pointsRedeemed.label.primary)}</td><td class="text-end num">-${escapeHtml(totals.pointsRedeemed.points)} pts</td></tr>` : ''}
      <tr><td>${escapeHtml(totals.subtotal.label.primary)}</td><td class="text-end num">${fmtAmount(totals.subtotal.amount)}</td></tr>
      ${totals.discount ? `<tr><td>${escapeHtml(totals.discount.label.primary)}</td><td class="text-end num">-${fmtAmount(totals.discount.amount)}</td></tr>` : ''}
      ${totals.tax ? `<tr><td>${escapeHtml(L.totalTax)}</td><td class="text-end num">${fmtAmount(totals.tax.amount)}</td></tr>` : ''}
      ${totals.serviceCharge && !itemisedChargeIds.has('service_charge') ? `<tr><td>${escapeHtml(totals.serviceCharge.label.primary)}</td><td class="text-end num">${fmtAmount(totals.serviceCharge.amount)}</td></tr>` : ''}
      ${totals.deliveryCharge ? `<tr><td>${escapeHtml(L.deliveryCharge)}</td><td class="text-end num">${fmtAmount(totals.deliveryCharge.amount)}</td></tr>` : ''}
      ${totals.packagingCharge && !itemisedChargeIds.has('packaging_charge') ? `<tr><td>${escapeHtml(L.packagingCharge)}</td><td class="text-end num">${fmtAmount(totals.packagingCharge.amount)}</td></tr>` : ''}
      ${itemisedCharges.map((charge) => `<tr><td>${escapeHtml(charge.name)}</td><td class="text-end num">${fmtAmount(charge.amount)}</td></tr>`).join('')}
      <tr class="total-row"><td><strong>${escapeHtml(L.grandTotal)}</strong></td><td class="text-end num"><strong>${fmtAmount(totals.grandTotal.amount)}</strong></td></tr>
      ${totals.pointsEarned ? `<tr><td>${escapeHtml(totals.pointsEarned.label.primary)}</td><td class="text-end num">${escapeHtml(totals.pointsEarned.points)} pts</td></tr>` : ''}
      ${totals.pointsBalance ? `<tr><td>${escapeHtml(totals.pointsBalance.label.primary)}</td><td class="text-end num">${escapeHtml(totals.pointsBalance.points)} pts</td></tr>` : ''}
      `
          : ''
      }
    </table>

    ${fel ? felBlockHtml(fel.snapshot) : ''}

    <!-- Payments -->
    ${
      payments && payments.lines.length > 0
        ? `
    <table class="payments-table">
      <thead>
        <tr><th colspan="2">${escapeHtml(L.paymentsHeader)}</th></tr>
      </thead>
      <tbody>
        ${payments.lines
          .map((line) =>
            paymentDisplayRows(line)
              .map(
                (row) => `
          <tr><td>${escapeHtml(paymentLineLabel(row.label))}</td><td class="text-end num">${fmtAmount(row.amount)}</td></tr>
        `,
              )
              .join(''),
          )
          .join('')}
      </tbody>
    </table>
    `
        : ''
    }

    <!-- Footer -->
    <div class="footer">
      ${messages?.footerNote ? `<p>${escapeHtml(messages.footerNote.text)}</p>` : `<p>${escapeHtml(L.thankYou)}</p>`}
      ${hasTax ? `<p>${escapeHtml(L.taxIncluded)}</p>` : ''}
    </div>
  </div>`;

  return {
    localeTag,
    dir,
    title: `${escapeHtml(invoiceNumberLabel)} ${escapeHtml(meta?.invoiceNumber.text ?? '')}`,
    styles,
    container,
    printLabel: L.printBill,
  };
}

/** Legal FEL text is Spanish, direction-isolated, and wraps long values instead of truncating. */
function felBlockHtml(snapshot: FelPrintSnapshot): string {
  const { emitter } = snapshot;
  const fiscal = snapshot.mode !== 'external';
  const centered = (text: string, extra = ''): string =>
    text.trim() ? `<p style="text-align: center;${extra}">${escapeHtml(text)}</p>` : '';
  return `
    <div class="fel-block" dir="ltr" lang="es" style="border-top: 1px solid #000; margin-bottom: 12px; padding-top: 8px;">
      ${centered(snapshot.title, ' font-weight: 700; font-size: 15px;')}
      ${fiscal ? centered(emitter.nombreComercial) : ''}
      ${fiscal ? centered(emitter.razonSocial) : ''}
      ${fiscal && emitter.nit.trim() ? centered(`NIT: ${emitter.nit}`) : ''}
      ${fiscal ? centered(emitter.direccion) : ''}
      ${
        snapshot.rows.length
          ? `<table style="width: 100%; border-collapse: collapse; margin: 6px 0;">
        ${snapshot.rows
          .map(
            (row) =>
              `<tr><td style="padding: 2px 6px 2px 0; vertical-align: top;">${escapeHtml(row.label)}:</td><td style="padding: 2px 0; overflow-wrap: anywhere; word-break: break-all;">${escapeHtml(row.value)}</td></tr>`,
          )
          .join('')}
      </table>`
          : ''
      }
      ${snapshot.phrases.map((phrase) => centered(phrase)).join('')}
      ${snapshot.legend ? centered(snapshot.legend, ' overflow-wrap: anywhere;') : ''}
      ${snapshot.tipNote ? `<p>${escapeHtml(snapshot.tipNote)}</p>` : ''}
    </div>`;
}

// Helpers
/** Resolve the receipt language list through the shared policy bridge. */
function resolvePrintLanguages(
  opts: Pick<WebPrintOptions, 'language' | 'languages'>,
): ResolvedPrintLanguages {
  return opts.languages ?? resolveBillPrintLanguages(opts.language);
}

/** Read a semantic document label, retaining the canonical resolver fallback. */
function documentLabel(
  label: { primary: string } | null | undefined,
  conceptId: string,
  lang: Language,
): string {
  return label?.primary ?? printLabelResolver(conceptId, lang);
}

/** Retain browser wording while honoring semantic label override from merchant document. */
function surfaceLabel(
  semanticLabel: { primary: string } | null | undefined,
  semanticConceptId: string,
  browserConceptId: string,
  lang: Language,
): string {
  const semanticDefault = printLabelResolver(semanticConceptId, lang);
  return semanticLabel && semanticLabel.primary !== semanticDefault
    ? semanticLabel.primary
    : printLabelResolver(browserConceptId, lang);
}

/** Remove the semantic table label's interpolation token for a separate value cell. */
function stripLabelPlaceholder(label: string): string {
  return label
    .replace('{name}', '')
    .replace(/[:：]\s*$/, '')
    .trim();
}

/** Unknown payment methods keep their legacy capitalized literal rendering. */
function paymentLineLabel(label: { conceptId?: string; primary: string }): string {
  return label.conceptId !== undefined
    ? label.primary
    : label.primary.charAt(0).toUpperCase() + label.primary.slice(1);
}

export function getPaperStyles(size: PaperSize, textSize?: PrinterTextSize): string {
  const normalizedTextSize = normalizePrinterTextSize(textSize);
  const baseStyles = `
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body { font-family: -apple-system, 'Segoe UI', Tahoma, 'Noto Naskh Arabic', 'Noto Sans Bengali', 'Vrinda', 'Bangla Sangam MN', 'Noto Sans Devanagari', 'Nirmala UI', 'Kohinoor Devanagari', 'Devanagari Sangam MN', 'Noto Sans Gurmukhi', 'Raavi', 'Kohinoor Gurmukhi', 'Gurmukhi Sangam MN', 'Noto Sans Telugu', 'Kohinoor Telugu', 'Telugu Sangam MN', 'Noto Sans Tamil', 'Latha', 'Tamil Sangam MN', 'Noto Sans Thai', 'Leelawadee UI', Thonburi, 'PingFang SC', 'Microsoft YaHei', 'Noto Sans CJK SC', 'Hiragino Sans', 'Yu Gothic', 'Meiryo', 'Noto Sans CJK JP', 'Noto Sans JP', 'Helvetica Neue', Arial, sans-serif; font-size: 13px; font-weight: 600; line-height: 1.4; color: #000; }
    body:lang(zh-TW) { font-family: -apple-system, 'Segoe UI', Tahoma, 'Noto Naskh Arabic', 'PingFang TC', 'Microsoft JhengHei', 'Noto Sans CJK TC', 'Noto Sans TC', 'Helvetica Neue', Arial, sans-serif; }
    .bill-container { max-width: 100%; margin: 0 auto; color: #000; }
    .reprint-banner { text-align: center; font-size: 20px; font-weight: 700; letter-spacing: 2px; color: #000; border: 2px solid #000; padding: 6px; margin-bottom: 12px; }
    .online-order-banner { text-align: center; font-size: 18px; font-weight: 700; letter-spacing: 1px; color: #000; border: 2px solid #000; padding: 6px; margin-bottom: 12px; }
    .online-order-banner .online-order-detail { font-size: 13px; font-weight: 600; letter-spacing: normal; margin-top: 2px; color: #000; }
    .header { text-align: center; margin-bottom: 12px; padding-bottom: 8px; color: #000; border-bottom: 1px solid #000; }
    .receipt-logo { max-width: 80%; max-height: 120px; object-fit: contain; margin: 0 auto 8px auto; display: block; }
    .header h1 { font-size: 20px; font-weight: 700; margin-bottom: 4px; color: #000; }
    .bill-details { margin-bottom: 12px; color: #000; }
    .bill-details table { width: 100%; }
    .items-table { width: 100%; border-collapse: collapse; margin-bottom: 12px; color: #000; }
    .items-table th, .items-table td { padding: 6px; border-bottom: 1px solid #000; text-align: start; color: #000; }
    .items-table th { background: transparent; font-weight: 700; color: #000; }
    .tax-table, .payments-table { width: 50%; margin-inline-start: 50%; border-collapse: collapse; margin-bottom: 12px; color: #000; }
    .tax-table th, .tax-table td, .payments-table th, .payments-table td { padding: 4px 6px; color: #000; }
    .tax-table th, .payments-table th { background: transparent; text-align: start; font-weight: 700; color: #000; }
    .totals-table { width: 100%; border-collapse: collapse; margin-bottom: 12px; color: #000; }
    .totals-table td { padding: 4px 6px; color: #000; }
    .total-row { border-top: 2px solid #000; font-size: 16px; font-weight: 700; color: #000; }
    .footer { text-align: center; margin-top: 16px; padding-top: 10px; border-top: 1px solid #000; color: #000; }
    .text-end { text-align: end !important; }
    .num { unicode-bidi: isolate; white-space: nowrap; }
    .ltr { direction: ltr; unicode-bidi: isolate; }
    .text-muted { color: #000; font-weight: 600; }
    .text-italic { font-style: italic; color: #000; font-weight: 600; }
  `;

  switch (size) {
    case 'thermal58': {
      const bodyFontSize =
        normalizedTextSize === 'extra_large'
          ? '17px'
          : normalizedTextSize === 'large'
            ? '15px'
            : '13px';
      const headingFontSize =
        normalizedTextSize === 'extra_large'
          ? '21px'
          : normalizedTextSize === 'large'
            ? '19px'
            : '17px';
      const totalFontSize =
        normalizedTextSize === 'extra_large'
          ? '19px'
          : normalizedTextSize === 'large'
            ? '17px'
            : '15px';
      const bannerFontSize =
        normalizedTextSize === 'extra_large'
          ? '20px'
          : normalizedTextSize === 'large'
            ? '18px'
            : '16px';
      const bodyWeight = normalizedTextSize === 'extra_large' ? 700 : 600;
      return (
        baseStyles +
        `
        @page { size: 58mm auto; margin: 0; }
        body { color: #000; font-size: ${bodyFontSize}; font-weight: ${bodyWeight}; width: 58mm; max-width: 58mm; margin: 0 auto; }
        .bill-container { padding: 2mm; width: 100%; max-width: 58mm; font-size: ${bodyFontSize}; font-weight: ${bodyWeight}; color: #000; }
        .reprint-banner, .online-order-banner { color: #000; border: 2px solid #000; font-size: ${bannerFontSize}; font-weight: 700; }
        .header { color: #000; border-bottom: 1px solid #000; }
        .header h1 { font-size: ${headingFontSize}; font-weight: 700; color: #000; }
        .text-muted, .text-italic { color: #000; font-weight: ${bodyWeight}; }
        .items-table th, .tax-table th, .payments-table th { background: transparent; color: #000; border-bottom: 1px solid #000; font-weight: 700; }
        .items-table td { color: #000; border-bottom: 1px dashed #000; font-size: ${bodyFontSize}; font-weight: ${bodyWeight}; }
        .total-row { color: #000; border-top: 2px solid #000; font-size: ${totalFontSize}; font-weight: 700; }
        .footer { color: #000; border-top: 1px solid #000; }
        .tax-table, .payments-table { width: 100%; margin-inline-start: 0; }
        .items-table th, .items-table td, .tax-table td, .totals-table td, .payments-table td { padding: 2px 4px; }
        .bill-container { overflow-wrap: anywhere; word-break: break-word; }
        .items-table thead, .items-table tbody { display: block; width: 100%; }
        .items-table thead tr, .items-table tbody tr { display: flex; flex-wrap: wrap; width: 100%; border-bottom: 1px dashed #000; }
        .items-table thead tr { border-bottom: 1px solid #000; }
        .items-table th, .items-table td { border-bottom: none; overflow-wrap: anywhere; word-break: break-word; }
        .items-table th:first-child, .items-table td:first-child { flex: 1 1 100%; width: 100%; max-width: 100%; }
        .items-table th:not(:first-child), .items-table td:not(:first-child) { flex: 1 1 auto; min-width: 0; }
        .items-table td.num { white-space: normal; overflow-wrap: anywhere; word-break: break-word; }
      `
      );
    }
    case 'thermal80': {
      const bodyFontSize =
        normalizedTextSize === 'extra_large'
          ? '18px'
          : normalizedTextSize === 'large'
            ? '16px'
            : '14px';
      const headingFontSize =
        normalizedTextSize === 'extra_large'
          ? '22px'
          : normalizedTextSize === 'large'
            ? '20px'
            : '18px';
      const totalFontSize =
        normalizedTextSize === 'extra_large'
          ? '20px'
          : normalizedTextSize === 'large'
            ? '18px'
            : '16px';
      const bannerFontSize =
        normalizedTextSize === 'extra_large'
          ? '22px'
          : normalizedTextSize === 'large'
            ? '20px'
            : '18px';
      const bodyWeight = normalizedTextSize === 'extra_large' ? 700 : 600;
      return (
        baseStyles +
        `
        @page { size: 80mm auto; margin: 0; }
        body { color: #000; font-size: ${bodyFontSize}; font-weight: ${bodyWeight}; width: 80mm; max-width: 80mm; margin: 0 auto; }
        .bill-container { padding: 3mm; width: 100%; max-width: 80mm; font-size: ${bodyFontSize}; font-weight: ${bodyWeight}; color: #000; }
        .reprint-banner, .online-order-banner { color: #000; border: 2px solid #000; font-size: ${bannerFontSize}; font-weight: 700; }
        .header { color: #000; border-bottom: 1px solid #000; }
        .header h1 { font-size: ${headingFontSize}; font-weight: 700; color: #000; }
        .text-muted, .text-italic { color: #000; font-weight: ${bodyWeight}; }
        .items-table th, .tax-table th, .payments-table th { background: transparent; color: #000; border-bottom: 1px solid #000; font-weight: 700; }
        .items-table td { color: #000; border-bottom: 1px dashed #000; font-size: ${bodyFontSize}; font-weight: ${bodyWeight}; }
        .total-row { color: #000; border-top: 2px solid #000; font-size: ${totalFontSize}; font-weight: 700; }
        .footer { color: #000; border-top: 1px solid #000; }
        .tax-table, .payments-table { width: 100%; margin-inline-start: 0; }
      `
      );
    }
    default:
      return baseStyles;
  }
}

/** Format amount per tenant currency display, digit mode, and trimDecimals prefs. */
function formatAmount(value: number, tenant: ReceiptTenant, trimDecimals = false): string {
  const numeric = Number.isFinite(Number(value)) ? Number(value) : 0;
  const prefs = { currencyDisplay: tenant.currency_display, digits: tenant.number_digits };
  const fractionDigits = getCurrencyFractionDigits(tenant.currency);
  const factor = 10 ** fractionDigits;
  const hasDecimals = fractionDigits > 0 && Math.round(numeric * factor) % factor !== 0;
  const isToman =
    (tenant.currency === 'IRR' || (!tenant.currency && tenant.country === 'IR')) &&
    (tenant.currency_display === 'toman' || tenant.currency_display === 'toman_short');

  // trimDecimals hides trailing .00 only when there is no fractional part.
  if (trimDecimals && !hasDecimals && !isToman) {
    const locale = getCountryByCode(tenant.country)?.locale ?? 'en-US';
    const numberingSystem = tenant.number_digits === 'latin' ? 'latn' : undefined;
    const currency = tenant.currency;
    try {
      return new Intl.NumberFormat(locale, {
        style: 'currency',
        currency,
        currencyDisplay:
          getCurrencySymbol(currency, locale) === currency
            ? 'code'
            : resolveIntlCurrencyDisplay(currency, locale),
        ...(numberingSystem ? { numberingSystem } : {}),
        minimumFractionDigits: 0,
        maximumFractionDigits: 0,
      }).format(numeric);
    } catch {
      return formatCurrencyForTenant(numeric, tenant.country, tenant.currency, prefs);
    }
  }

  return formatCurrencyForTenant(numeric, tenant.country, tenant.currency, prefs);
}

function formatReceiptDate(iso: string, tenant: ReceiptTenant, locale?: string): string {
  if (!iso) return '';
  try {
    const d = parseDbTimestamp(iso);
    if (isNaN(d.getTime())) return iso;
    return formatDateForTenant(
      d,
      tenant.country,
      tenant.timezone || Intl.DateTimeFormat().resolvedOptions().timeZone,
      { digits: tenant.number_digits, calendar: tenant.calendar },
      { year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' },
      locale,
    );
  } catch {
    return iso;
  }
}
