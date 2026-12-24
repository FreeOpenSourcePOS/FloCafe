import {
  clearAppendAttempt,
  getAppendAttemptStorageKey,
  readAppendAttempt,
  type AppendAttempt,
  type AppendAttemptStorage,
} from './append-attempt';
import { resolvePendingAppend, type PendingAppendResolution } from './append-recovery';

const retriesInFlight = new Set<string>();
const flightKey = (a: AppendAttempt) => `${a.userId}:${a.idempotencyKey}`;

/** The user's stored attempt, or null when there is none or it cannot be read. */
export function readPendingAppend(
  storage: AppendAttemptStorage,
  userId: string,
): AppendAttempt | null {
  try {
    return readAppendAttempt(storage, { userId });
  } catch {
    return null;
  }
}

/** The stored copy of exactly this attempt, or null once it is resolved or replaced. */
export function findPendingAppend(
  storage: AppendAttemptStorage,
  attempt: AppendAttempt,
): AppendAttempt | null {
  const stored = readPendingAppend(storage, attempt.userId);
  return stored?.idempotencyKey === attempt.idempotencyKey ? stored : null;
}

export type PendingAppendRetry = PendingAppendResolution | { kind: 'busy' } | { kind: 'gone' };

/** One resend at a time, and only while the attempt is still stored (not discarded elsewhere). */
export async function retryPendingAppend(
  storage: AppendAttemptStorage,
  attempt: AppendAttempt,
  send: (attempt: AppendAttempt) => Promise<{ data: Record<string, unknown> }>,
): Promise<PendingAppendRetry> {
  const key = flightKey(attempt);
  if (retriesInFlight.has(key)) return { kind: 'busy' };
  retriesInFlight.add(key);
  try {
    // An unreadable store throws here, so nothing is sent.
    const stored = readAppendAttempt(storage, { userId: attempt.userId });
    if (stored?.idempotencyKey !== attempt.idempotencyKey) return { kind: 'gone' };
    const operationId = stored.operationId || attempt.operationId;
    return await resolvePendingAppend(storage, { ...stored, operationId }, send);
  } finally {
    retriesInFlight.delete(key);
  }
}

/** Cashier-confirmed removal of exactly this attempt; false keeps it stored. */
export function discardPendingAppend(
  storage: AppendAttemptStorage,
  attempt: AppendAttempt,
): boolean {
  if (retriesInFlight.has(flightKey(attempt))) return false;
  const key = getAppendAttemptStorageKey(attempt.userId);
  let raw: string | null = null;
  try {
    raw = storage.getItem(key);
  } catch {
    return false;
  }
  if (clearAppendAttempt(storage, attempt)) return true;
  try {
    // A failed removal can still hide the record in memory; put it back.
    if (raw) storage.setItem(key, raw);
  } catch {
    // The durable copy is still there.
  }
  return false;
}

export interface PendingAppendLine {
  quantity: number;
  name: string;
  details: string;
}

/** Display lines from whatever the attempt stored; older attempts have no names. */
export function describePendingAppend(attempt: AppendAttempt): PendingAppendLine[] {
  return attempt.items.map((raw, index) => {
    const item = (raw ?? {}) as {
      product_id?: unknown;
      quantity?: unknown;
      addons?: { name?: unknown }[] | null;
      special_instructions?: unknown;
    };
    const addons = Array.isArray(item.addons) ? item.addons.map((addon) => addon?.name) : [];
    return {
      quantity: Number(item.quantity) || 1,
      name: attempt.itemNames?.[index] || `#${String(item.product_id ?? index + 1)}`,
      details: [...addons, item.special_instructions]
        .filter((part): part is string => typeof part === 'string' && part !== '')
        .join(', '),
    };
  });
}

export function appendItemNames(
  items: { product: { name: string }; variant?: { name: string } | null }[],
): string[] {
  return items.map((item) =>
    item.variant ? `${item.product.name} (${item.variant.name})` : item.product.name,
  );
}
