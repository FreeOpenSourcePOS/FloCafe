'use client';

import { Plus } from 'lucide-react';
import { useTranslations } from 'use-intl';
import { Button } from '@/components/ui/button';
import { isOrderAddItemsLocked } from '@/lib/order-payment-state';
import type { Order } from '@/lib/types';
import { cn } from '@/lib/utils';

export function AddItemsButton({
  order,
  onAddItems,
  className,
}: {
  order: Order;
  onAddItems: (order: Order) => void;
  className: string;
}) {
  const tOrders = useTranslations('orders');
  if (isOrderAddItemsLocked(order)) return null;
  return (
    <Button
      variant="outline"
      onClick={() => onAddItems(order)}
      className={cn(
        'min-h-10 h-auto py-2 whitespace-normal text-center border-green-300 text-green-600 hover:bg-green-50 hover:text-green-700 dark:border-green-800 dark:text-green-400 dark:hover:bg-green-950/40 dark:hover:text-green-300 font-semibold text-xs',
        className,
      )}
    >
      <Plus size={15} className="me-1.5" />
      {tOrders('addItem')}
    </Button>
  );
}
