import { hasOpenBlockingDialog } from '@/lib/onboarding';
import { parseQuantitySearch } from '@/lib/quantity-search';
import { resolveScannedProduct } from '@/lib/scale-barcode';
import type { Product } from '@/lib/types';

/** Marks the POS product search, which holds the cursor by default. */
export const POS_SEARCH_ATTRIBUTE = 'data-pos-search';

/** An empty POS search is idle, so single-key POS shortcuts still apply in it. */
export function isIdlePosSearch(target: EventTarget | null): boolean {
  const el = target as (HTMLInputElement & EventTarget) | null;
  return el?.getAttribute?.(POS_SEARCH_ATTRIBUTE) != null && el.value === '';
}

/** Mouse or trackpad only: focusing on a touch screen pops up the on-screen keyboard. */
function hasFinePointer(): boolean {
  return (
    typeof window !== 'undefined' &&
    Boolean(window.matchMedia?.('(hover: hover) and (pointer: fine)').matches)
  );
}

/** Puts the cursor in the search unless a dialog or another field is in use. */
export function focusPosSearch(input: HTMLInputElement | null): void {
  if (!input || !hasFinePointer()) return;
  if (hasOpenBlockingDialog(document) || document.querySelector('[data-tour="tour-blocker"]')) {
    return;
  }
  const active = document.activeElement as HTMLElement | null;
  if (active?.matches('input, textarea, select, [contenteditable="true"]')) return;
  input.focus({ preventScroll: true });
}

/** Takes the cursor out of the search so typing cannot reach it behind a dialog. */
export function blurPosSearch(): void {
  const active = document.activeElement as HTMLElement | null;
  if (active?.hasAttribute(POS_SEARCH_ATTRIBUTE)) active.blur();
}

/**
 * Whether a scanner burst typed into the search should go to the scan handler. A known code
 * after a quantity prefix ("3*") stays with the search's own Enter, which applies the quantity.
 */
export function isScanIntoSearch(code: string, value: string, products: Product[]): boolean {
  // Leading characters an idle search hands to POS shortcuts never reach the field.
  const typed = code.replace(/^[ +=\-_/?]+/, '');
  if (!typed || !value.endsWith(typed) || parseQuantitySearch(code)) return false;
  return parseQuantitySearch(value)?.query !== code || !resolveScannedProduct(code, products);
}
