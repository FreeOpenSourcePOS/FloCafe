import { useCallback } from 'react';
import toast from 'react-hot-toast';
import { useTranslations } from 'use-intl';
import api from '@/lib/api';
import { usePrinterStore } from '@/hooks/usePrinter';
import { isPrintCancelledOnTenantChangeError } from '@/hooks/useReceiptSettingsSync';
import {
  extractPrintErrorToastOptions,
  extractPrinterErrorMessage,
  formatKotErrorToast,
} from '@/lib/printer/warnings';
import { showPrintWarningsToast } from '@/lib/printer/warnings-toast';
import type { Order } from '@/lib/types';
import type { KotCancellation } from '@print/kot-items';

/** Response of the item cancel, item restore and order status routes. */
export interface KitchenNoticeResponse {
  order: Order;
  /** Items the kitchen must hear about; the server leaves out those it was never told of. */
  kitchen_ticket_item_ids?: number[];
  kot_cancellation?: KotCancellation | null;
}

/** Prints the kitchen ticket for items just cancelled or restored. Never throws. */
export function useKitchenNotice() {
  const t = useTranslations('orders');
  const tPos = useTranslations('pos');
  const printKot = usePrinterStore((s) => s.printKot);

  return useCallback(
    async (data: KitchenNoticeResponse, change: 'cancelled' | 'restored'): Promise<void> => {
      const ids = new Set(data.kitchen_ticket_item_ids);
      if (ids.size === 0) return;
      try {
        // These routes return the bare order row; the ticket also names the table and customer.
        const needsNames = data.order.table_id || data.order.customer_id;
        const header = needsNames
          ? await api
              .get<{ order: Order }>(`/orders/${data.order.id}`)
              .then((response) => response.data.order)
              .catch(() => data.order)
          : data.order;
        const items = (data.order.items ?? []).filter((item) => ids.has(item.id));
        const warnings = await printKot(
          { ...header, items, kot_cancellation: data.kot_cancellation },
          { items, isCancellation: change === 'cancelled' },
        );
        showPrintWarningsToast(warnings);
      } catch (error) {
        if (isPrintCancelledOnTenantChangeError(error)) return;
        const reason = formatKotErrorToast(
          extractPrinterErrorMessage(error),
          tPos('kotPrintFailed'),
          extractPrintErrorToastOptions(error),
        );
        // A restored item's ticket is an ordinary one, which may print again by itself.
        const message = change === 'cancelled' ? `${t('kitchenNotTold')}\n${reason}` : reason;
        toast.error(message, { duration: 10_000 });
      }
    },
    [printKot, t, tPos],
  );
}
