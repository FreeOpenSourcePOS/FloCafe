'use client';

import { X } from 'lucide-react';
import type { Table } from '@/lib/types';
import { useHeldOrdersStore } from '@/store/held-orders';
import { useTranslations, type AppConfig } from 'use-intl';
import { TableTurnoverBadge } from '@/components/tables/TableTurnoverBadge';
import { posTableStatus } from '@/lib/pos-home-view';
import { Overlay } from '@/components/ui/overlay';

export { posTableStatus };

interface Props {
  tables: Table[];
  selectedTableId: string | null;
  onSelectAvailable: (
    tableId: string,
    customer?: { id: string; name: string; phone: string } | null,
  ) => void;
  onSelectOccupied: (table: Table) => void;
  onSelectHeld: (tableId: string) => void;
  onPlaceOrder: () => void;
  onHoldTable: (tableId: string) => void;
  onClose: () => void;
}

type PosKey = keyof AppConfig['Messages']['pos'];

export const statusStyles: Record<
  string,
  { border: string; badge: string; badgeKey: PosKey | null }
> = {
  available: { border: 'border-border hover:border-brand/40', badge: '', badgeKey: null },
  occupied: {
    border: 'border-orange-300 dark:border-orange-800/40 bg-orange-50 dark:bg-orange-950/40',
    badge: 'bg-orange-500',
    badgeKey: 'tableOccupied',
  },
  reserved: {
    border: 'border-yellow-300 dark:border-yellow-800/40 bg-yellow-50 dark:bg-yellow-950/40',
    badge: 'bg-yellow-500',
    badgeKey: 'tableReserved',
  },
  cleaning: {
    border: 'border-gray-300 dark:border-border bg-muted',
    badge: 'bg-gray-500',
    badgeKey: 'tableCleaning',
  },
  held: {
    border: 'border-blue-400 dark:border-blue-800/40 bg-blue-50 dark:bg-blue-950/40',
    badge: 'bg-blue-500',
    badgeKey: 'tableHeld',
  },
};

export default function TablePickerModal({
  tables,
  selectedTableId,
  onSelectAvailable,
  onSelectOccupied,
  onSelectHeld,
  onPlaceOrder,
  onHoldTable,
  onClose,
}: Props) {
  const heldOrders = useHeldOrdersStore();
  const t = useTranslations('pos');

  const handleClick = (table: Table) => {
    if (heldOrders.hasHeldOrder(table.id)) {
      onSelectHeld(table.id);
      return;
    }
    const status = posTableStatus(table);
    if (status === 'occupied') {
      onSelectOccupied(table);
      return;
    }
    if (status === 'available' || status === 'reserved') {
      const customer =
        status === 'reserved' && table.reservation_customer_id
          ? {
              id: table.reservation_customer_id,
              name: table.reservation_customer_name ?? '',
              phone: table.reservation_customer_phone ?? '',
            }
          : null;
      onSelectAvailable(table.id, customer);
      return;
    }
  };

  return (
    <Overlay
      onEscape={onClose}
      role="dialog"
      aria-modal="true"
      aria-labelledby="table-picker-modal-title"
      className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4"
    >
      <div
        data-tour="pos-table-picker"
        className="bg-card border border-border shadow-xl rounded-2xl p-6 w-full max-w-lg max-h-[80vh] overflow-y-auto"
      >
        <div className="flex justify-between items-center mb-4">
          <h2 id="table-picker-modal-title" className="text-lg font-bold">
            {t('selectTable')}
          </h2>
          <button
            onClick={onClose}
            className="touch-target rounded-full text-muted-foreground hover:text-foreground active:bg-muted"
            aria-label={t('close')}
          >
            <X size={20} />
          </button>
        </div>

        <div className="grid grid-cols-3 gap-3">
          {tables.map((table) => {
            const isHeld = heldOrders.hasHeldOrder(table.id);
            const isSelected = selectedTableId === table.id;
            const status = posTableStatus(table);
            const style = statusStyles[status] || statusStyles.available;
            const isDisabled = status === 'cleaning';

            return (
              <button
                key={table.id}
                onClick={() => !isDisabled && handleClick(table)}
                disabled={isDisabled}
                className={`min-h-28 p-4 rounded-xl border-2 text-center transition-colors relative ${
                  isSelected
                    ? 'border-brand bg-brand-light'
                    : isHeld
                      ? statusStyles.held.border
                      : style.border
                } ${isDisabled ? 'opacity-50 cursor-not-allowed' : 'cursor-pointer'}`}
              >
                {isHeld && (
                  <span className="absolute -top-2 -end-2 bg-blue-500 text-white text-[10px] px-1.5 py-0.5 rounded-full font-bold">
                    {t('tableHeld')}
                  </span>
                )}
                {!isHeld && style.badgeKey && (
                  <span
                    className={`absolute -top-2 -end-2 ${style.badge} text-white text-[10px] px-1.5 py-0.5 rounded-full font-bold`}
                  >
                    {t(style.badgeKey)}
                  </span>
                )}
                <p className="font-bold text-foreground">{table.name}</p>
                <p className="text-xs text-muted-foreground">
                  {t('tableSeats', { count: table.capacity })}
                </p>
                {status === 'occupied' && (table.current_order || table.activeOrder) && (
                  <p className="text-xs text-orange-600 dark:text-orange-400 font-medium mt-1">
                    #{(table.current_order || table.activeOrder)?.order_number}
                  </p>
                )}
                {status === 'occupied' && table.seated_at && (
                  <div className="mt-1">
                    <TableTurnoverBadge seatedAt={table.seated_at} />
                  </div>
                )}
              </button>
            );
          })}
        </div>

        {tables.length === 0 && (
          <p className="text-center text-muted-foreground py-8">{t('noTablesFound')}</p>
        )}

        {selectedTableId && (
          <div className="flex gap-3 mt-4 pt-4 border-t border-border">
            <button
              onClick={() => onHoldTable(selectedTableId)}
              className="touch-target flex-1 px-4 rounded-xl border-2 border-border text-foreground font-medium hover:bg-muted active:bg-muted transition-colors"
            >
              {t('holdTable')}
            </button>
            <button
              onClick={() => {
                onPlaceOrder();
                onClose();
              }}
              className="touch-target flex-1 px-4 rounded-xl bg-brand text-white font-medium hover:bg-brand/90 active:bg-brand/90 transition-colors"
            >
              {t('placeOrderButton')}
            </button>
          </div>
        )}
      </div>
    </Overlay>
  );
}
