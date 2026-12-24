'use client';

import type { RefObject } from 'react';
import toast from 'react-hot-toast';
import { useTranslations } from 'use-intl';
import { PendingAppendDialog } from '@/components/orders/PendingAppendDialog';
import api, { captureClientOperationFailure, operationHeaders } from '@/lib/api';
import type { AppendAttempt, AppendAttemptStorage } from '@/lib/append-attempt';
import { loadResentKitchenOrder } from '@/lib/append-recovery';
import type { Order, OrderItem } from '@/lib/types';

interface Props {
  attempt: AppendAttempt;
  getStorage: () => AppendAttemptStorage;
  attemptRef: RefObject<AppendAttempt | null>;
  setOutcomeUnknown: (unknown: boolean) => void;
  printKitchenItems: (
    data: { order: Order; added_items?: OrderItem[] },
    idempotencyKey: string,
  ) => Promise<void>;
  refreshOrders: () => unknown;
  onClose: () => void;
  onOpenOrder: () => void;
}

const sendAppend = (a: AppendAttempt) =>
  api.post(
    `/orders/${a.orderId}/items`,
    { items: a.items, special_instructions: a.specialInstructions },
    { headers: { 'Idempotency-Key': a.idempotencyKey, ...operationHeaders(a.operationId) } },
  );

/** The Orders screen's resend and success handling around the shared dialog. */
export function OrdersPendingAppendDialog({
  attemptRef,
  setOutcomeUnknown,
  printKitchenItems,
  refreshOrders,
  ...props
}: Props) {
  const tOrders = useTranslations('orders');
  const tPos = useTranslations('pos');

  const release = (a: AppendAttempt, cleared: boolean) => {
    if (cleared && attemptRef.current?.idempotencyKey === a.idempotencyKey)
      attemptRef.current = null;
    setOutcomeUnknown(!cleared);
  };

  const finish = async (
    a: AppendAttempt,
    cleared: boolean,
    data: { order?: Order; added_items?: OrderItem[] },
  ) => {
    release(a, true);
    const added = tOrders('itemsAdded', { count: a.items.length });
    toast.success(cleared ? added : `${added} ${tPos('appendCompleteCleanupFailed')}`);
    if (!cleared && a.operationId)
      void captureClientOperationFailure({
        operation: 'order.append',
        phase: 'retry_cleanup',
        correlationId: a.operationId,
      });
    const kitchen = await loadResentKitchenOrder(data, () => api.get(`/orders/${a.orderId}`));
    if (kitchen)
      await printKitchenItems({ order: kitchen, added_items: kitchen.items }, a.idempotencyKey);
    refreshOrders();
  };

  return (
    <PendingAppendDialog
      {...props}
      send={sendAppend}
      onApplied={(a, cleared, data) => void finish(a, cleared, data)}
      onDropped={release}
    />
  );
}
