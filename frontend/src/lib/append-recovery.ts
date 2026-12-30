import {
  clearAppendAttempt,
  type AppendAttempt,
  type AppendAttemptStorage,
} from './append-attempt';
import { classifyOrderRequestFailure } from './order-attempt';
import { getSplitCheckOptions } from './split-check-options';
import { orderRefusalMessage, type OrderRefusalKey } from './order-refusal-message';
import { isKotItemPending } from '@print/kot-items';
import { isTerminalItemStatus } from '../../../shared/order-item-status';
import type { Order } from './types';

/** True only for a trusted, definitive refusal that carries the attempt's own operation id. */
export function isDefinitiveAppendRefusal(error: unknown, attempt: AppendAttempt): boolean {
  const failure = classifyOrderRequestFailure(error, {
    operation: 'order.append',
    correlationId: attempt.operationId || '',
  });
  return failure.trusted && failure.outcome === 'not_applied';
}

/** Why a trusted, definitive refusal happened; null when there is nothing safe to show. */
export function appendRefusalReason(
  error: unknown,
  attempt: AppendAttempt,
  t: (key: OrderRefusalKey) => string,
): string | null {
  const failure = classifyOrderRequestFailure(error, {
    operation: 'order.append',
    correlationId: attempt.operationId || '',
  });
  if (!failure.trusted || failure.outcome !== 'not_applied') return null;
  return orderRefusalMessage(error, failure, t) ?? failure.serverError;
}

/** Drops the user's stored attempt after a definitive refusal; keeps it for every other outcome. */
export function clearRefusedAppendAttempt(
  storage: AppendAttemptStorage,
  attempt: AppendAttempt,
  error: unknown,
): boolean {
  return isDefinitiveAppendRefusal(error, attempt) && clearAppendAttempt(storage, attempt);
}

export type PendingAppendResolution =
  | { kind: 'applied'; attempt: AppendAttempt; data: Record<string, unknown>; cleared: boolean }
  | { kind: 'refused'; attempt: AppendAttempt; error: unknown; cleared: boolean }
  | { kind: 'unknown'; attempt: AppendAttempt; error: unknown };

/**
 * Resends a stored attempt once with its own key and operation id; the server replays if it committed.
 * A reply that only asks which split check to use keeps the attempt, so the items are not lost.
 */
export async function resolvePendingAppend(
  storage: AppendAttemptStorage,
  attempt: AppendAttempt,
  send: (attempt: AppendAttempt) => Promise<{ data: Record<string, unknown> }>,
): Promise<PendingAppendResolution> {
  try {
    const { data } = await send(attempt);
    return { kind: 'applied', attempt, data, cleared: clearAppendAttempt(storage, attempt) };
  } catch (error) {
    return isDefinitiveAppendRefusal(error, attempt) && !getSplitCheckOptions(error)
      ? { kind: 'refused', attempt, error, cleared: clearAppendAttempt(storage, attempt) }
      : { kind: 'unknown', attempt, error };
  }
}

/**
 * Kitchen batch for a resent append. The stored response is a snapshot, so the added items are
 * re-read: only those still waiting on the kitchen print. A failed read falls back to the snapshot.
 */
export async function loadResentKitchenOrder(
  data: { order?: Order; added_items?: Order['items'] } | undefined,
  fetchOrder: () => Promise<{ data: { order?: Order } }>,
): Promise<Order | null> {
  if (!data?.order || !data.added_items?.length) return null;
  const snapshot = { ...data.order, items: data.added_items };
  const current = await fetchOrder().then(
    (response) => response.data.order,
    () => undefined,
  );
  if (!current) return snapshot;
  if (current.status === 'cancelled') return null;
  const addedIds = new Set(data.added_items.map((item) => String(item.id)));
  const items = (current.items ?? []).filter(
    (item) =>
      addedIds.has(String(item.id)) &&
      isKotItemPending(item.status) &&
      !isTerminalItemStatus(item.status),
  );
  return items.length > 0 ? { ...current, items } : null;
}

const claimedKitchenTickets = new Set<string>();

/**
 * True once per append: the first caller owns its kitchen ticket. Shares the Orders page's printed
 * list, and also uses localStorage because views of one cashier share pending attempts there.
 */
export function claimAppendKitchenTicket(
  attempt: Pick<AppendAttempt, 'userId' | 'idempotencyKey'>,
  storages: () => Pick<Storage, 'getItem' | 'setItem'>[] = () => [
    window.sessionStorage,
    window.localStorage,
  ],
): boolean {
  const { userId, idempotencyKey } = attempt;
  const storageKey = `flo.orders.append-kot-printed.${encodeURIComponent(userId)}`;
  const memoryKey = `${userId}:${idempotencyKey}`;
  let claimed = claimedKitchenTickets.has(memoryKey);
  claimedKitchenTickets.add(memoryKey);
  try {
    for (const storage of storages()) {
      const parsed: unknown = JSON.parse(storage.getItem(storageKey) || '[]');
      const keys = Array.isArray(parsed) ? parsed : [];
      if (keys.includes(idempotencyKey)) claimed = true;
      else storage.setItem(storageKey, JSON.stringify([...keys, idempotencyKey].slice(-64)));
    }
  } catch {
    // Restricted storage: the in-memory claim still covers this view.
  }
  return !claimed;
}

type Translate = (
  key:
    | 'itemsAddedToOrder'
    | 'addItemsFailed'
    | 'appendCompleteCleanupFailed'
    | 'appendOutcomeUnknown'
    | 'appendCompleteCheckOrders'
    | 'operationNotSaved'
    | 'operationNotSavedNextStep',
  values?: Record<string, string | number>,
) => string;

/** Support-report fields: items added (cleanup) or refused but local state stuck, or outcome unknown (pending). */
export function appendFailureEntry(
  kind: 'cleanup' | 'refused' | 'pending',
  attempt: Pick<AppendAttempt, 'operationId' | 'orderId' | 'orderNumber'>,
  t: Translate,
) {
  const cleanup = kind === 'cleanup';
  const refused = kind === 'refused';
  const reasonCode =
    cleanup || refused ? 'order.append.retry_state.cleanup_failed' : 'order.append.pending';
  return {
    code: reasonCode,
    title: cleanup
      ? t('itemsAddedToOrder', { number: attempt.orderNumber || attempt.orderId })
      : t('addItemsFailed'),
    message: t(
      cleanup
        ? 'appendCompleteCleanupFailed'
        : refused
          ? 'operationNotSaved'
          : 'appendOutcomeUnknown',
    ),
    nextStep: t(refused ? 'operationNotSavedNextStep' : 'appendCompleteCheckOrders'),
    detail: cleanup
      ? 'Items were added to the order but local retry state could not be cleared'
      : refused
        ? 'An earlier append was refused but local retry state could not be cleared'
        : 'An earlier append attempt is still unconfirmed',
    status: null,
    operation: 'order.append',
    stage: cleanup || refused ? 'cleanup' : 'pending',
    outcome: cleanup ? 'applied' : refused ? 'not_applied' : 'unknown',
    reasonCode,
    correlationId: attempt.operationId,
  };
}
