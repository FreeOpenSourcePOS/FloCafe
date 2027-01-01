import api, { operationHeaders } from '@/lib/api';
import type { AppendAttempt } from './append-attempt';

/** Sends a stored add-items attempt under its own key; the key covers any split check choice. */
export const postAppendAttempt = (
  attempt: AppendAttempt,
  splitBillId?: number,
  extraHeaders: Record<string, string> = {},
) =>
  api.post(
    `/orders/${attempt.orderId}/items`,
    {
      items: attempt.items,
      special_instructions: attempt.specialInstructions,
      order_label: attempt.orderLabel,
      ...(splitBillId ? { split_bill_id: splitBillId } : {}),
    },
    {
      headers: {
        ...extraHeaders,
        'Idempotency-Key': attempt.idempotencyKey,
        ...operationHeaders(attempt.operationId),
      },
    },
  );
