'use client';

import { useState, type ReactNode } from 'react';
import toast from 'react-hot-toast';
import { useTranslations } from 'use-intl';
import api from '@/lib/api';
import { extractApiErrorMessage } from '@/lib/api-error';
import { ApproverSelect } from '@/components/ApproverSelect';
import { Button } from '@/components/ui/button';
import { useConfirm } from '@/hooks/use-confirm';
import { useKitchenNotice, type KitchenNoticeResponse } from '@/hooks/useKitchenNotice';
import { useManagerApprovers } from '@/hooks/useManagerApprovers';
import type { OrderItem } from '@/lib/types';
import { Overlay } from '@/components/ui/overlay';

interface VoidTarget {
  itemId: number;
  productName: string;
  pin: string;
  approverId?: string;
}

/**
 * Cancel (confirm) or void (approver PIN) one line of a placed order. The server decides the
 * outcome and recomputes the bill; this only collects the confirmation and shows its message.
 */
export function useOrderItemRemoval(orderId: number, onChanged: () => void) {
  const t = useTranslations('orders');
  const tCommon = useTranslations('common');
  const { confirm, ConfirmDialog } = useConfirm();
  const approvers = useManagerApprovers();
  const sendKitchenNotice = useKitchenNotice();
  const [voidTarget, setVoidTarget] = useState<VoidTarget | null>(null);
  const [busy, setBusy] = useState(false);

  const cancelItem = async (item: Pick<OrderItem, 'id'>) => {
    if (
      !(await confirm(t('removeItemConfirm'), {
        destructive: true,
        confirmLabel: tCommon('remove'),
      }))
    )
      return;
    try {
      const { data } = await api.patch<KitchenNoticeResponse>(
        `/orders/${orderId}/items/${item.id}/cancel`,
        {
          reason: t('removedByManager'),
        },
      );
      toast.success(t('itemRemoved'));
      void sendKitchenNotice(data, 'cancelled');
    } catch (error) {
      toast.error(extractApiErrorMessage(error, t('removeItemFailed')));
    }
    onChanged();
  };

  const submitVoid = async () => {
    if (!voidTarget) return;
    const approverId = voidTarget.approverId ?? approvers.selectedApproverId;
    if (!voidTarget.pin || !approverId) {
      toast.error(t('managerPinRequired'));
      return;
    }
    setBusy(true);
    try {
      const { data } = await api.patch<KitchenNoticeResponse>(
        `/orders/${orderId}/items/${voidTarget.itemId}/cancel`,
        {
          reason: t('removedByManager'),
          override_pin: voidTarget.pin,
          approver_id: approverId,
        },
      );
      toast.success(t('itemVoided'));
      void sendKitchenNotice(data, 'cancelled');
      setVoidTarget(null);
    } catch (error) {
      toast.error(extractApiErrorMessage(error, t('voidItemFailed')));
    } finally {
      setBusy(false);
    }
    onChanged();
  };

  const voidDialog: ReactNode = voidTarget ? (
    <Overlay
      onEscape={busy ? undefined : () => setVoidTarget(null)}
      role="dialog"
      aria-modal="true"
      aria-labelledby="void-item-title"
      className="fixed inset-0 z-[60] flex items-center justify-center bg-black/50"
    >
      <div className="bg-card rounded-xl border border-border shadow-xl p-6 w-full max-w-sm mx-4">
        <h2 id="void-item-title" className="text-lg font-bold text-foreground mb-1">
          {t('voidItem')}
        </h2>
        <p className="text-sm text-muted-foreground mb-4">
          {t('voidItemConfirm', { name: voidTarget.productName })}
        </p>
        <div className="space-y-3">
          <ApproverSelect
            id="checkoutVoidApprover"
            approvers={approvers.approvers}
            selectedApproverId={voidTarget.approverId ?? approvers.selectedApproverId}
            onSelectApprover={(id) => setVoidTarget({ ...voidTarget, approverId: id, pin: '' })}
            loading={approvers.loading}
            loadFailed={approvers.loadFailed}
            disabled={busy}
          />
          <div>
            <label
              htmlFor="checkoutVoidPin"
              className="block text-sm font-medium text-foreground mb-1"
            >
              {t('overridePinLabel')}
            </label>
            <input
              id="checkoutVoidPin"
              type="password"
              autoFocus
              value={voidTarget.pin}
              onChange={(e) => setVoidTarget({ ...voidTarget, pin: e.target.value })}
              placeholder={t('managerPin')}
              className="w-full px-3 py-2 border border-border bg-background text-foreground rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-red-500 focus:border-transparent"
            />
          </div>
        </div>
        <div className="flex justify-end gap-2 mt-6">
          <Button variant="outline" size="sm" onClick={() => setVoidTarget(null)}>
            {tCommon('cancel')}
          </Button>
          <Button
            size="sm"
            onClick={submitVoid}
            disabled={busy || !voidTarget.pin || approvers.loading || approvers.loadFailed}
            className="bg-red-600 hover:bg-red-700 text-white"
          >
            {busy ? t('voidingItem') : t('confirmVoidItem')}
          </Button>
        </div>
      </div>
    </Overlay>
  ) : null;

  return {
    cancelItem,
    startVoid: (item: Pick<OrderItem, 'id' | 'product_name'>) =>
      setVoidTarget({ itemId: item.id, productName: item.product_name, pin: '' }),
    dialogs: (
      <>
        {voidDialog}
        {ConfirmDialog}
      </>
    ),
  };
}
