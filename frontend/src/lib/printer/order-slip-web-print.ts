/** Minimal unbranded HTML renderer for the tableside terminal's "no printer configured" browser-print fallback. */

import type { Order } from '@/lib/types';
import { formatCurrencyForTenant } from '@/lib/countries';
import { normalizePrinterTextSize, type PrinterTextSize } from '@print/text-size';
import { escapeHtml } from './web-print';
import { formatItemHeading } from './item-heading';
import { isTerminalItemStatus } from '../../../../shared/order-item-status';

export interface OrderSlipWebPrintOptions {
  /** 58 mm or 80mm paper. Controls font sizing. Default: 58 */
  paperWidth?: 58 | 80;
  /** Per-printer text size ('normal' | 'large' | 'extra_large'). Default: 'normal'. */
  textSize?: PrinterTextSize;
  country?: string;
  currency?: string;
  /** BCP-47 locale used by the print fragment. */
  locale?: string;
  /** Text direction used by the print fragment. */
  direction?: 'ltr' | 'rtl';
}

export interface OrderSlipLabels {
  title: string;
  subtotal: string;
  discount: string;
  serviceCharge: string;
  deliveryCharge: string;
  packagingCharge: string;
  tax: string;
  total: string;
}

/** Renders order.subtotal/tax_amount/total as already computed by the backend — no tax math happens here. */
export function generateOrderSlipHtml(
  order: Order,
  labels: OrderSlipLabels,
  opts: OrderSlipWebPrintOptions = {},
): string {
  const paperWidth = opts.paperWidth ?? 58;
  const textSize = normalizePrinterTextSize(opts.textSize);
  const fontSize =
    paperWidth === 58
      ? textSize === 'extra_large'
        ? '17px'
        : textSize === 'large'
          ? '15px'
          : '13px'
      : textSize === 'extra_large'
        ? '18px'
        : textSize === 'large'
          ? '16px'
          : '14px';
  const headingFontSize =
    paperWidth === 58
      ? textSize === 'extra_large'
        ? '19px'
        : textSize === 'large'
          ? '17px'
          : '15px'
      : textSize === 'extra_large'
        ? '20px'
        : textSize === 'large'
          ? '18px'
          : '16px';
  const padding = paperWidth === 58 ? '4px' : '6px';
  const paperWidthCss = paperWidth === 58 ? '58mm' : '80mm';
  const money = (value: unknown) =>
    formatCurrencyForTenant(Number(value || 0), opts.country || '', opts.currency || '');
  const locale = opts.locale || 'en';
  const direction = opts.direction === 'rtl' ? 'rtl' : 'ltr';
  const textAlign = direction === 'rtl' ? 'right' : 'left';

  const items = (order.items ?? []).filter((item) => !isTerminalItemStatus(item.status));
  const itemRows = items
    .map(
      (item) => `
    <div style="margin:${padding} 0;display:flex;justify-content:space-between;gap:8px;">
      <span>${escapeHtml(item.quantity)}x ${escapeHtml(formatItemHeading(item.product_name, item.variant_selection))}</span>
      <span>${escapeHtml(money(item.subtotal ?? item.unit_price * item.quantity))}</span>
    </div>
    ${(item.addons ?? [])
      .filter((addon) => addon?.name)
      .map((addon) => {
        const addonQty =
          typeof addon.quantity === 'number' && addon.quantity > 0 ? addon.quantity : 1;
        const addonTotal = (Number(addon.price) || 0) * addonQty * (Number(item.quantity) || 0);
        return `
      <div style="padding-inline-start:1em;display:flex;justify-content:space-between;gap:8px;">
        <span>+ ${escapeHtml(addon.name)}${addonQty > 1 ? ` x${escapeHtml(addonQty)}` : ''}</span>
        ${addonTotal ? `<span>${escapeHtml(money(addonTotal))}</span>` : ''}
      </div>
    `;
      })
      .join('')}
    ${item.special_instructions ? `<div style="padding-inline-start:1em;font-style:italic;">&gt;&gt; ${escapeHtml(item.special_instructions)}</div>` : ''}
  `,
    )
    .join('');

  return `
    <div class="order-slip" lang="${escapeHtml(locale)}" dir="${direction}" style="width:100%;max-width:${paperWidthCss};min-width:0;box-sizing:border-box;overflow-wrap:anywhere;word-break:break-word;padding:${padding};font-family:'Courier New','Noto Sans Bengali','Nirmala UI','Vrinda','Bangla Sangam MN','Noto Sans Devanagari','Kohinoor Devanagari','Devanagari Sangam MN','Noto Sans Gurmukhi','Raavi','Kohinoor Gurmukhi','Gurmukhi Sangam MN','Noto Sans Telugu','Kohinoor Telugu','Telugu Sangam MN','Noto Sans Tamil','Latha','Tamil Sangam MN','Noto Sans Thai','Leelawadee UI',Thonburi,monospace;font-size:${fontSize};font-weight:600;color:#000;direction:${direction};text-align:${textAlign};">
      <h2 style="margin:0 0 ${padding} 0;font-size:${headingFontSize};font-weight:700;color:#000;text-align:center;">${escapeHtml(labels.title)}</h2>
      <p style="margin:2px 0;font-weight:bold;">#${escapeHtml(order.order_number)}</p>
      ${order.table?.name ? `<p style="margin:2px 0;">${escapeHtml(order.table.name)}</p>` : ''}
      <hr style="border:1px dashed #000;margin:${padding} 0;">
      ${itemRows}
      <hr style="border:1px dashed #000;margin:${padding} 0;">
      <div style="display:flex;justify-content:space-between;"><span>${escapeHtml(labels.subtotal)}</span><span>${escapeHtml(money(order.subtotal))}</span></div>
      ${order.discount_amount ? `<div style="display:flex;justify-content:space-between;"><span>${escapeHtml(labels.discount + (order.coupon_code ? ` (${order.coupon_code})` : ''))}</span><span>-${escapeHtml(money(order.discount_amount))}</span></div>` : ''}
      ${order.service_charge ? `<div style="display:flex;justify-content:space-between;"><span>${escapeHtml(labels.serviceCharge)}</span><span>${escapeHtml(money(order.service_charge))}</span></div>` : ''}
      ${order.delivery_charge ? `<div style="display:flex;justify-content:space-between;"><span>${escapeHtml(labels.deliveryCharge)}</span><span>${escapeHtml(money(order.delivery_charge))}</span></div>` : ''}
      ${order.packaging_charge ? `<div style="display:flex;justify-content:space-between;"><span>${escapeHtml(labels.packagingCharge)}</span><span>${escapeHtml(money(order.packaging_charge))}</span></div>` : ''}
      ${order.tax_amount ? `<div style="display:flex;justify-content:space-between;"><span>${escapeHtml(labels.tax)}</span><span>${escapeHtml(money(order.tax_amount))}</span></div>` : ''}
      <div style="display:flex;justify-content:space-between;font-weight:bold;margin-top:${padding};"><span>${escapeHtml(labels.total)}</span><span>${escapeHtml(money(order.total))}</span></div>
    </div>
  `;
}
