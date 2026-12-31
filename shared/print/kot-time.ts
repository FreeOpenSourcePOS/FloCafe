import { isKotItemPrintable, type KotCancellation } from './kot-items';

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
 * else the order's created_at, and never before the order's release. A cancellation ticket shows when
 * the items were cancelled, when that is known. Returns the original string.
 */
export function resolveKotTicketTime(
  order:
    | {
        readonly created_at?: unknown;
        readonly released_at?: unknown;
        readonly kot_cancellation?: KotCancellation | null;
      }
    | null
    | undefined,
  items: readonly KotTimeItem[] | null | undefined,
  isReprint = false,
  isCancellation = false,
): string {
  const cancelledAt = isCancellation ? order?.kot_cancellation?.at : undefined;
  if (cancelledAt && !Number.isNaN(parseInstant(cancelledAt))) return cancelledAt;
  const orderCreatedAt = String(order?.created_at ?? '');
  let earliest: { ms: number; raw: string } | null = null;
  for (const item of items ?? []) {
    if (!isKotItemPrintable(item?.status, isReprint, isCancellation)) continue;
    const ms = parseInstant(item?.created_at);
    if (Number.isNaN(ms)) continue;
    if (!earliest || ms < earliest.ms) earliest = { ms, raw: String(item.created_at) };
  }
  const base = earliest ?? { ms: parseInstant(orderCreatedAt), raw: orderCreatedAt };
  const releasedMs = parseInstant(order?.released_at);
  // A missing or invalid base time never outranks a valid release.
  return Number.isNaN(releasedMs) || releasedMs <= base.ms ? base.raw : String(order?.released_at);
}
