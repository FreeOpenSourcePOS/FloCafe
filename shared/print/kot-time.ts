import { isKotItemPending } from './document';

interface KotTimeItem {
  readonly status?: unknown;
  readonly created_at?: unknown;
}

// Same UTC rule as parseDbTimestamp in main/db.ts: space-form stamps are UTC, not machine-local.
function parseInstant(value: unknown): number {
  if (typeof value !== 'string' || value === '') return Number.NaN;
  const spaceForm = /^(?:\d{4}|\+\d{6})-\d{2}-\d{2} /.test(value);
  return new Date(spaceForm ? `${value.replace(' ', 'T')}Z` : value).getTime();
}

/**
 * Time printed on a kitchen ticket: the earliest valid created_at among the items printing on it,
 * never before the order's release. Falls back to the order's created_at. Returns the original string.
 */
export function resolveKotTicketTime(
  order: { readonly created_at?: unknown; readonly released_at?: unknown } | null | undefined,
  items: readonly KotTimeItem[] | null | undefined,
): string {
  const orderCreatedAt = String(order?.created_at ?? '');
  let earliest: { ms: number; raw: string } | null = null;
  for (const item of items ?? []) {
    if (!isKotItemPending(item?.status)) continue;
    const ms = parseInstant(item?.created_at);
    if (Number.isNaN(ms)) continue;
    if (!earliest || ms < earliest.ms) earliest = { ms, raw: String(item.created_at) };
  }
  if (!earliest) return orderCreatedAt;
  const releasedMs = parseInstant(order?.released_at);
  return !Number.isNaN(releasedMs) && releasedMs > earliest.ms
    ? String(order?.released_at)
    : earliest.raw;
}
