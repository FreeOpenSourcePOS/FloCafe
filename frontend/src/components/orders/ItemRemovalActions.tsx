'use client';

import { Ban, Lock, Trash2 } from 'lucide-react';
import { useTranslations } from 'use-intl';
import type { Order, OrderItem } from '@/lib/types';
import { getItemRemovalState } from '@/lib/order-item-removal';
import { tenantCan } from '@/lib/permissions';
import { useAuthStore } from '@/store/auth';

const BUTTON_CLASS =
  'size-8 flex items-center justify-center rounded-md transition-colors touch-manipulation';
const ACTIVE_CLASS = `${BUTTON_CLASS} text-red-400 hover:text-red-600 active:scale-95 hover:bg-red-50 dark:hover:bg-red-950/40`;

interface Props {
  order: Pick<Order, 'status' | 'scheduled_for' | 'release_status' | 'bill' | 'bills'>;
  item: Pick<OrderItem, 'status' | 'requires_kitchen'>;
  canCancel?: boolean;
  blocked?: boolean;
  onCancel?: () => void;
  onVoid?: () => void;
  compact?: boolean;
}

/** The per-line remove, void or locked control shared by every surface that lists order lines. */
export function ItemRemovalActions({
  order,
  item,
  canCancel,
  blocked = false,
  onCancel,
  onVoid,
  compact = false,
}: Props) {
  const tCommon = useTranslations('common');
  const tOrders = useTranslations('orders');
  const tPos = useTranslations('pos');
  const currentTenant = useAuthStore((s) => s.currentTenant);
  if (blocked) return null;
  const state = getItemRemovalState(order, item, {
    canCancel: canCancel ?? tenantCan(currentTenant, 'orders.item.cancel'),
    canVoid: tenantCan(currentTenant, 'orders.item.void'),
  });
  if (state.kind === 'none') return null;
  const size = compact ? 12 : 14;
  const sizeClass = compact ? 'size-6' : '';

  if (state.kind === 'locked') {
    return (
      <div className="flex items-center gap-1 ms-1 shrink-0">
        <button
          type="button"
          disabled
          aria-disabled="true"
          className={`${BUTTON_CLASS} ${sizeClass} text-muted-foreground/60 cursor-not-allowed`}
          title={tPos('scheduledEditLockedPaid')}
          data-testid="item-removal-locked"
        >
          <Lock size={size} />
        </button>
      </div>
    );
  }

  const isCancel = state.action === 'cancel';
  const handler = isCancel ? onCancel : onVoid;
  if (!handler) return null;
  return (
    <div className="flex items-center gap-1 ms-1 shrink-0">
      <button
        type="button"
        onClick={handler}
        className={`${ACTIVE_CLASS} ${sizeClass}`}
        title={isCancel ? tCommon('removeItem') : tOrders('voidItem')}
        data-testid={isCancel ? 'item-remove' : 'item-void'}
      >
        {isCancel ? <Trash2 size={size} /> : <Ban size={size} />}
      </button>
    </div>
  );
}
