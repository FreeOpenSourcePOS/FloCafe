'use client';

import { useEffect, useRef, useState } from 'react';
import type { AxiosInstance } from 'axios';
import { ArrowRightLeft, Loader2, Minus, Plus, X } from 'lucide-react';
import toast from 'react-hot-toast';
import { useTranslations } from 'use-intl';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Overlay } from '@/components/ui/overlay';
import { TABLE_STATUS_LABEL_KEYS } from '@/lib/i18n-enums';
import type { OrderItem, Table } from '@/lib/types';
import { isTerminalItemStatus } from '../../../../shared/order-item-status';

export function MoveModeToggle({
  mode,
  disabled,
  onChange,
}: {
  mode: 'order' | 'items';
  disabled: boolean;
  onChange: (mode: 'order' | 'items') => void;
}) {
  const t = useTranslations('tables');
  return (
    <div className="flex gap-2 px-5 pt-3">
      {(['order', 'items'] as const).map((value) => (
        <Button
          key={value}
          type="button"
          size="sm"
          variant={mode === value ? 'default' : 'outline'}
          aria-pressed={mode === value}
          disabled={disabled}
          onClick={() => onChange(value)}
          className="flex-1"
        >
          {t(value === 'order' ? 'wholeOrder' : 'moveItems')}
        </Button>
      ))}
    </div>
  );
}

const ERROR_KEYS = {
  TRANSFER_ORDER_LOCKED: 'transferLocked',
  TRANSFER_USE_MOVE_ORDER: 'transferUseMoveOrder',
  TRANSFER_STALE_ITEMS: 'transferStale',
} as const;

interface MoveItemsModalProps {
  sourceTable: Table;
  client: AxiosInstance;
  basePath: string;
  onBack: () => void;
  onClose: () => void;
  onMoved: () => void;
  onBusyChange?: (busy: boolean) => void;
}

export default function MoveItemsModal({
  sourceTable,
  client,
  basePath,
  onBack,
  onClose,
  onMoved,
  onBusyChange,
}: MoveItemsModalProps) {
  const t = useTranslations('tables');
  const tCommon = useTranslations('common');
  const [tables, setTables] = useState<Table[] | null>(null);
  // Quantity to move per chosen item id, kept as typed text.
  const [picked, setPicked] = useState<Record<number, string>>({});
  const [targetId, setTargetId] = useState<string | null>(null);
  const [moving, setMoving] = useState(false);
  const movingRef = useRef(false);
  const onBusyChangeRef = useRef(onBusyChange);

  useEffect(() => {
    onBusyChangeRef.current = onBusyChange;
  }, [onBusyChange]);

  useEffect(() => () => onBusyChangeRef.current?.(false), []);

  useEffect(() => {
    let mounted = true;
    client
      .get(`${basePath}/tables`, { params: { include_items: 1 } })
      .then(({ data }) => {
        if (mounted) setTables(data.tables || []);
      })
      .catch(() => {
        if (!mounted) return;
        toast.error(t('loadFailed'));
        setTables([]);
      });
    return () => {
      mounted = false;
    };
  }, [basePath, client, t]);

  const sourceName =
    sourceTable.name || (sourceTable as unknown as { number?: string }).number || '';
  const fresh = tables?.find((table) => table.id === sourceTable.id);
  const order = fresh?.activeOrder || sourceTable.activeOrder || sourceTable.current_order;
  const items: OrderItem[] = (order?.items || []).filter(
    (item) => !isTerminalItemStatus(item.status),
  );
  const destinations = (tables || []).filter(
    (table) =>
      table.id !== sourceTable.id &&
      table.is_active !== false &&
      (table.is_active as unknown) !== 0,
  );
  const target = destinations.find((table) => table.id === targetId);
  const chosen = items.filter((item) => picked[item.id] !== undefined);
  const valid = chosen.every((item) => {
    const quantity = Number(picked[item.id]);
    return quantity > 0 && quantity <= item.quantity;
  });

  const toggle = (item: OrderItem) =>
    setPicked(({ [item.id]: current, ...rest }) =>
      current === undefined ? { ...rest, [item.id]: String(item.quantity) } : rest,
    );
  const setQuantity = (item: OrderItem, value: string) =>
    setPicked((current) => ({ ...current, [item.id]: value }));

  const handleMove = async () => {
    if (!order || !target || !chosen.length || !valid || movingRef.current) return;
    movingRef.current = true;
    onBusyChangeRef.current?.(true);
    setMoving(true);
    try {
      await client.post(`${basePath}/tables/${sourceTable.id}/transfer-items`, {
        order_id: order.id,
        target_table_id: target.id,
        items: chosen.map((item) => ({
          item_id: item.id,
          quantity: Number(picked[item.id]),
          expected_quantity: item.quantity,
        })),
      });
      toast.success(t('itemsMovedSuccess', { from: sourceName, to: target.name }));
      onMoved();
    } catch (error: unknown) {
      const data = (error as { response?: { data?: { error?: string; code?: string } } })?.response
        ?.data;
      const key = ERROR_KEYS[data?.code as keyof typeof ERROR_KEYS];
      toast.error(key ? t(key) : data?.error || t('moveItemsFailed'));
    } finally {
      movingRef.current = false;
      onBusyChangeRef.current?.(false);
      setMoving(false);
    }
  };

  return (
    <Overlay
      onEscape={moving ? undefined : onClose}
      className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="move-items-modal-title"
      data-testid="move-items-modal"
    >
      <div className="bg-card rounded-2xl w-full max-w-lg max-h-[90vh] flex flex-col shadow-2xl border border-border">
        <div className="flex justify-between items-center p-5 border-b border-border">
          <div>
            <h2
              id="move-items-modal-title"
              className="text-lg font-bold text-foreground flex items-center gap-2"
            >
              <ArrowRightLeft size={18} className="text-brand" />
              {t('moveItems')}
            </h2>
            <p className="text-xs text-muted-foreground mt-0.5">
              {t('moveItemsDescription', { from: sourceName })}
            </p>
          </div>
          <button
            type="button"
            disabled={moving}
            onClick={onClose}
            className="touch-target rounded-full text-muted-foreground hover:text-foreground active:bg-muted disabled:opacity-50"
            aria-label={t('cancel')}
          >
            <X size={20} />
          </button>
        </div>
        <MoveModeToggle
          mode="items"
          disabled={moving}
          onChange={(mode) => mode === 'order' && onBack()}
        />

        <div className="flex-1 overflow-y-auto p-5 space-y-4">
          {!tables ? (
            <div className="flex items-center justify-center py-12">
              <Loader2 size={24} className="animate-spin text-brand" />
            </div>
          ) : (
            <>
              {items.length === 0 && (
                <p className="text-xs text-muted-foreground">{t('noItemsToMove')}</p>
              )}
              <ul className="space-y-2">
                {items.map((item) => {
                  const value = picked[item.id];
                  const whole = Number.isInteger(item.quantity);
                  return (
                    <li
                      key={item.id}
                      className="flex items-center gap-2 rounded-xl border border-border p-2.5"
                    >
                      <label className="flex flex-1 items-center gap-2 text-sm text-foreground">
                        <input
                          type="checkbox"
                          checked={value !== undefined}
                          disabled={moving}
                          onChange={() => toggle(item)}
                        />
                        <span>
                          {item.quantity} × {item.product_name}
                          {item.addons?.length ? (
                            <span className="block text-xs text-muted-foreground">
                              {item.addons.map((addon) => addon.name).join(', ')}
                            </span>
                          ) : null}
                        </span>
                      </label>
                      {value !== undefined && (item.quantity > 1 || !whole) && (
                        <div className="flex items-center gap-1">
                          {whole && (
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              disabled={moving || Number(value) <= 1}
                              onClick={() => setQuantity(item, String(Number(value) - 1))}
                              aria-label="-"
                            >
                              <Minus size={14} />
                            </Button>
                          )}
                          <Input
                            type="number"
                            min={whole ? 1 : 0}
                            max={item.quantity}
                            step={whole ? 1 : 'any'}
                            value={value}
                            disabled={moving}
                            onChange={(event) => setQuantity(item, event.target.value)}
                            aria-label={t('moveItemQuantity', { item: item.product_name })}
                            className="w-20 text-center"
                          />
                          {whole && (
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              disabled={moving || Number(value) >= item.quantity}
                              onClick={() => setQuantity(item, String(Number(value) + 1))}
                              aria-label="+"
                            >
                              <Plus size={14} />
                            </Button>
                          )}
                        </div>
                      )}
                    </li>
                  );
                })}
              </ul>

              <p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                {t('selectDestinationTable')}
              </p>
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5">
                {destinations.map((table) => {
                  const labelKey = TABLE_STATUS_LABEL_KEYS[table.status];
                  return (
                    <Button
                      key={table.id}
                      type="button"
                      variant={targetId === table.id ? 'default' : 'outline'}
                      aria-pressed={targetId === table.id}
                      disabled={moving || table.status === 'held' || table.status === 'reserved'}
                      onClick={() => setTargetId(table.id)}
                      className="h-auto flex-col items-start gap-1 py-2"
                    >
                      <span className="font-bold truncate">{table.name}</span>
                      <span className="text-xs">{labelKey ? t(labelKey) : table.status}</span>
                    </Button>
                  );
                })}
              </div>
            </>
          )}
        </div>

        <div className="p-4 border-t border-border flex gap-2">
          <Button
            type="button"
            variant="outline"
            onClick={onClose}
            disabled={moving}
            className="flex-1"
          >
            {t('cancel')}
          </Button>
          <Button
            type="button"
            onClick={handleMove}
            disabled={!target || !chosen.length || !valid || moving}
            className="flex-1"
          >
            {moving
              ? tCommon('saving')
              : target
                ? t('confirmMoveOrder', { table: target.name })
                : t('moveItems')}
          </Button>
        </div>
      </div>
    </Overlay>
  );
}
