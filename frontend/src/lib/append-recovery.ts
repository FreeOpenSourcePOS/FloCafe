import {
  clearAppendAttempt,
  type AppendAttempt,
  type AppendAttemptStorage,
} from './append-attempt';
import { classifyOrderRequestFailure } from './order-attempt';

/** True only for a trusted, definitive refusal that carries the attempt's own operation id. */
export function isDefinitiveAppendRefusal(error: unknown, attempt: AppendAttempt): boolean {
  const failure = classifyOrderRequestFailure(error, {
    operation: 'order.append',
    correlationId: attempt.operationId || '',
  });
  return failure.trusted && failure.outcome === 'not_applied';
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
  | { kind: 'refused'; attempt: AppendAttempt; error: unknown }
  | { kind: 'unknown'; attempt: AppendAttempt; error: unknown };

/** Resends a stored attempt once with its own key and operation id; the server replays if it committed. */
export async function resolvePendingAppend(
  storage: AppendAttemptStorage,
  attempt: AppendAttempt,
  send: (attempt: AppendAttempt) => Promise<{ data: Record<string, unknown> }>,
): Promise<PendingAppendResolution> {
  try {
    const { data } = await send(attempt);
    return { kind: 'applied', attempt, data, cleared: clearAppendAttempt(storage, attempt) };
  } catch (error) {
    return clearRefusedAppendAttempt(storage, attempt, error)
      ? { kind: 'refused', attempt, error }
      : { kind: 'unknown', attempt, error };
  }
}

type Translate = (
  key:
    | 'itemsAddedToOrder'
    | 'addItemsFailed'
    | 'appendCompleteCleanupFailed'
    | 'appendOutcomeUnknown'
    | 'appendCompleteCheckOrders',
  values?: Record<string, string | number>,
) => string;

/** Support-report fields for an append whose items were added (cleanup) or whose outcome is unknown (pending). */
export function appendFailureEntry(
  kind: 'cleanup' | 'pending',
  attempt: Pick<AppendAttempt, 'operationId' | 'orderId' | 'orderNumber'>,
  t: Translate,
) {
  const cleanup = kind === 'cleanup';
  const reasonCode = cleanup ? 'order.append.retry_state.cleanup_failed' : 'order.append.pending';
  return {
    code: reasonCode,
    title: cleanup
      ? t('itemsAddedToOrder', { number: attempt.orderNumber || attempt.orderId })
      : t('addItemsFailed'),
    message: t(cleanup ? 'appendCompleteCleanupFailed' : 'appendOutcomeUnknown'),
    nextStep: t('appendCompleteCheckOrders'),
    detail: cleanup
      ? 'Items were added to the order but local retry state could not be cleared'
      : 'An earlier append attempt is still unconfirmed',
    status: null,
    operation: 'order.append',
    stage: cleanup ? 'cleanup' : 'pending',
    outcome: cleanup ? 'applied' : 'unknown',
    reasonCode,
    correlationId: attempt.operationId,
  };
}
