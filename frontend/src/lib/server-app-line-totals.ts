import type { CartItem } from '@/lib/types';

/** Price of a draft line: unit or variant price plus add-ons, times quantity. */
export function draftLineTotal(line: CartItem): number {
  const addonTotal = line.addons.reduce(
    (sum, addon) => sum + Number(addon.price || 0) * (addon.quantity || 1),
    0,
  );
  return ((Number(line.variant?.price ?? line.product.price) || 0) + addonTotal) * line.quantity;
}

const UNCHARGED_STATUSES = ['cancelled', 'voided', 'void_adjustment'];

/** Whether a sent line is cancelled or voided, so no amount should be shown for it. */
export function isUnchargedItem(status: string): boolean {
  return UNCHARGED_STATUSES.includes(status);
}
