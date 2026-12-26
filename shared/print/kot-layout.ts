/** Built-in kitchen ticket layouts. */
export const KOT_LAYOUTS = ['classic', 'compact'] as const;

export type KotLayout = (typeof KOT_LAYOUTS)[number];

export function isKotLayout(value: unknown): value is KotLayout {
  return KOT_LAYOUTS.some((option) => option === value);
}

/** Anything unknown prints the classic ticket. */
export function normalizeKotLayout(value: unknown): KotLayout {
  return isKotLayout(value) ? value : 'classic';
}

/** Lines fed before the cut on a compact ticket: enough to clear the head-to-cutter gap. */
export const COMPACT_KOT_CUT_FEED_LINES = 4;

/**
 * The counter part of a generated order number: `ORD-20261213-0052` and `ORD-0052` read as `52`.
 * A number in any other shape stays whole.
 */
export function shortKotOrderNumber(orderNumber: string): string {
  const full = orderNumber.trim().replace(/^#/, '');
  const counter = /^(?:[A-Za-z0-9]{1,12}-)?(?:\d{8}-)?(\d{4,9})$/.exec(full)?.[1];
  return counter ? counter.replace(/^0+(?=\d)/, '') : full;
}

/** Table and order type share one line when they fit, otherwise each gets its own. */
export function compactKotMetaLines(
  parts: readonly (string | null | undefined)[],
  columns: number,
  measure: (text: string) => number,
): string[] {
  const present = parts.filter((part): part is string => Boolean(part));
  const joined = present.join(' - ');
  return present.length > 1 && measure(joined) <= columns ? [joined] : present;
}
