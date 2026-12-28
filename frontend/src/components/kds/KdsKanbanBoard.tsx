'use client';

import KdsDriveThroughBadge from './KdsDriveThroughBadge';
import KdsPartnerBadge from './KdsPartnerBadge';
import { PointerActivationConstraints, PointerSensor } from '@dnd-kit/dom';
import { DragDropProvider, useDraggable, type DragEndEvent } from '@dnd-kit/react';
import { Clock } from 'lucide-react';
import { memo, useMemo, useState } from 'react';
import toast from 'react-hot-toast';
import { ElapsedTime } from '@/components/kds/ElapsedTime';
import { KdsColumn } from '@/components/kds/KdsColumn';
import { KdsItemModal } from '@/components/kds/KdsItemModal';
import { Badge } from '@/components/ui/badge';
import {
  STATUS_CONFIG,
  STATUS_ORDER,
  normalizeKitchenStatus,
  ORDER_TYPE_BADGE_STYLES,
  type KitchenStatus,
  type KdsOrder,
  type KdsOrderItem,
} from '@/hooks/useKdsConnection';
import { ORDER_TYPE_LABEL_KEYS, type OrderType } from '@/lib/order-types';
import { useTranslations } from 'use-intl';
import { useConfirm } from '@/hooks/use-confirm';
import { Ltr } from '@/components/layout/Ltr';
import { formatItemHeading } from '@/lib/printer/item-heading';
import { OrderLabelBadge } from '@/components/orders/OrderLabelBadge';

export interface KdsKanbanBoardProps {
  orders: KdsOrder[];
  updating: number | null;
  updateItemStatus: (
    itemId: number,
    status: KitchenStatus,
    opts?: { silent?: boolean; expectedStatus?: KitchenStatus },
  ) => Promise<boolean>;
  /** Absent when this user may not print. */
  onReprint?: (orderId: number) => void;
}

interface DropData {
  status: KitchenStatus;
}

interface DragData {
  itemIds: number[];
  fromStatus: KitchenStatus;
}

function statusOf(item: KdsOrderItem): KitchenStatus {
  return normalizeKitchenStatus(item.status);
}

// The 4 draggable stages; 'voided' is read-only and non-draggable
// to preserve manager-PIN void requirements.
type BoardStatus = Exclude<KitchenStatus, 'voided'>;

export function KdsKanbanBoard({
  orders,
  updating,
  updateItemStatus,
  onReprint,
}: KdsKanbanBoardProps) {
  const [modalItem, setModalItem] = useState<{ item: KdsOrderItem; orderNumber: string } | null>(
    null,
  );
  const resolvedModalItem = modalItem
    ? {
        ...modalItem,
        item:
          orders
            .flatMap((order) => order.items || [])
            .find((item) => item.id === modalItem.item.id) || modalItem.item,
      }
    : null;
  const t = useTranslations('kds');
  const { confirm, ConfirmDialog } = useConfirm();

  // Group by status, then by order. Default rendering matches the tabs view:
  // one card per order, with the order header and a list of items in that status.
  const groupsByStatus = useMemo(() => {
    const map: Record<BoardStatus, Array<{ order: KdsOrder; items: KdsOrderItem[] }>> = {
      pending: [],
      preparing: [],
      ready: [],
      served: [],
    };
    for (const order of orders) {
      const buckets: Record<BoardStatus, KdsOrderItem[]> = {
        pending: [],
        preparing: [],
        ready: [],
        served: [],
      };
      for (const item of order.items || []) {
        const status = statusOf(item);
        if (status in buckets) buckets[status as BoardStatus].push(item);
      }
      for (const status of STATUS_ORDER) {
        if (buckets[status].length > 0) map[status].push({ order, items: buckets[status] });
      }
    }
    return map;
  }, [orders]);

  // Voided items, grouped per order — read-only, struck through, and never a
  // drag source or drop target (see BoardStatus above).
  const voidedGroups = useMemo(() => {
    const groups: Array<{ order: KdsOrder; items: KdsOrderItem[] }> = [];
    for (const order of orders) {
      const items = (order.items || []).filter((item) => statusOf(item) === 'voided');
      if (items.length > 0) groups.push({ order, items });
    }
    return groups;
  }, [orders]);

  async function handleDragEnd(event: DragEndEvent) {
    if (event.canceled) return;
    const sourceData = event.operation.source?.data as DragData | undefined;
    const targetData = event.operation.target?.data as DropData | undefined;
    if (!event.operation.target || !sourceData || !targetData) return;
    if (sourceData.fromStatus === targetData.status) return;

    const sourceIdx = STATUS_ORDER.indexOf(sourceData.fromStatus as BoardStatus);
    const targetIdx = STATUS_ORDER.indexOf(targetData.status as BoardStatus);
    // Require confirmation when skipping stages forward to prevent accidental status jumps.
    const skipsStage = sourceIdx >= 0 && targetIdx > sourceIdx + 1;
    if (skipsStage) {
      const targetLabel = t(STATUS_CONFIG[targetData.status].labelKey);
      const proceed = await confirm(t('skipStageMessage', { status: targetLabel }), {
        title: t('skipStageTitle'),
        confirmLabel: t('markAs', { status: targetLabel }),
      });
      if (!proceed) return;
    }

    const results = await Promise.all(
      sourceData.itemIds.map((id) =>
        updateItemStatus(id, targetData.status, {
          silent: !skipsStage,
          expectedStatus: sourceData.fromStatus,
        }),
      ),
    );
    const failed = results.filter((result) => !result).length;
    if (failed > 0) {
      toast.error(t('itemsUpdateFailed', { count: failed }));
    }
  }

  return (
    <div className="flex-1 min-h-0 flex flex-col">
      <DragDropProvider
        sensors={(defaults) => [
          ...defaults.filter((sensor) => sensor !== PointerSensor),
          PointerSensor.configure({
            activationConstraints: [new PointerActivationConstraints.Distance({ value: 6 })],
            preventActivation: () => false,
          }),
        ]}
        onDragEnd={handleDragEnd}
      >
        <div className="flex gap-3 px-1 overflow-x-auto flex-1 min-h-0">
          {STATUS_ORDER.map((status) => {
            const groups = groupsByStatus[status];
            return (
              <KdsColumn key={status} status={status} count={groups.length}>
                {groups.map(({ order, items }) => (
                  <KanbanOrderCard
                    key={`${order.id}-${status}`}
                    order={order}
                    status={status}
                    items={items}
                    updating={updating}
                    onItemOpen={(item) => setModalItem({ item, orderNumber: order.order_number })}
                  />
                ))}
              </KdsColumn>
            );
          })}

          {voidedGroups.length > 0 && (
            <VoidedColumn
              groups={voidedGroups}
              onItemOpen={(item, orderNumber) => setModalItem({ item, orderNumber })}
            />
          )}
        </div>
      </DragDropProvider>

      {ConfirmDialog}

      {resolvedModalItem && (
        <KdsItemModal
          item={resolvedModalItem.item}
          orderNumber={resolvedModalItem.orderNumber}
          updating={updating === resolvedModalItem.item.id}
          onClose={() => setModalItem(null)}
          onReprint={onReprint}
          onUpdateStatus={async (itemId, status) => {
            const updated = await updateItemStatus(itemId, status, {
              expectedStatus: statusOf(resolvedModalItem.item),
            });
            if (updated) setModalItem(null);
          }}
        />
      )}
    </div>
  );
}

// onItemOpen is intentionally ignored: it only opens the item modal and is recreated every render.
function kanbanOrderCardPropsEqual(
  prev: { order: KdsOrder; status: KitchenStatus; items: KdsOrderItem[]; updating: number | null },
  next: { order: KdsOrder; status: KitchenStatus; items: KdsOrderItem[]; updating: number | null },
): boolean {
  return (
    prev.order === next.order &&
    prev.status === next.status &&
    prev.updating === next.updating &&
    prev.items.length === next.items.length &&
    prev.items.every((item, index) => item === next.items[index])
  );
}

const KanbanOrderCard = memo(function KanbanOrderCard({
  order,
  status,
  items,
  updating,
  onItemOpen,
}: {
  order: KdsOrder;
  status: KitchenStatus;
  items: KdsOrderItem[];
  updating: number | null;
  onItemOpen: (item: KdsOrderItem) => void;
}) {
  const t = useTranslations('kds');
  const tOrders = useTranslations('orders');
  const config = STATUS_CONFIG[status];
  const itemIds = items.map((i) => i.id);
  const busy = items.some((i) => updating === i.id);
  const { ref, isDragging } = useDraggable({
    id: `order-${order.id}-${status}`,
    data: { itemIds, fromStatus: status },
  });

  return (
    <div
      ref={ref}
      className={`select-none cursor-grab active:cursor-grabbing transition ${
        isDragging ? 'opacity-40' : ''
      } ${busy ? 'pointer-events-none opacity-60' : ''}`}
    >
      <div
        className={`rounded-xl bg-card shadow-sm ring-1 ring-border/50 border-t-4 ${config.border} p-3 flex flex-col`}
      >
        <div className="flex justify-between items-center mb-2 gap-2">
          <div className="flex items-center gap-1.5 min-w-0 flex-wrap">
            <Ltr as="span" className="font-extrabold text-lg tracking-tight shrink-0">
              #{order.order_number}
            </Ltr>
            <Badge
              variant="outline"
              className={`${ORDER_TYPE_BADGE_STYLES[order.type] || 'bg-muted text-foreground'} border-transparent dark:border-transparent`}
            >
              {ORDER_TYPE_LABEL_KEYS[order.type as OrderType]
                ? tOrders(ORDER_TYPE_LABEL_KEYS[order.type as OrderType])
                : order.type}
            </Badge>
            <KdsDriveThroughBadge info={order.drive_through} />
            <KdsPartnerBadge info={order.partner} />
            <OrderLabelBadge label={order.order_label} />
            {order.table?.name && (
              <Badge variant="secondary">{t('tableLabel', { name: order.table.name })}</Badge>
            )}
          </div>
          <div className="flex items-center gap-1 text-sm text-slate-700 dark:text-slate-300 font-mono shrink-0">
            <Clock size={12} />
            <Ltr>
              <ElapsedTime dateStr={order.created_at} />
            </Ltr>
          </div>
        </div>

        {order.special_instructions && (
          <p className="mb-2.5 px-2.5 py-1.5 border-s-4 border-amber-500 bg-amber-50 text-amber-900 dark:bg-amber-950/80 dark:text-amber-200 rounded-e-md text-sm font-medium break-words">
            📝 {order.special_instructions}
          </p>
        )}

        <div className="divide-y divide-border/40 -mx-1">
          {items.map((item) => (
            <button
              key={item.id}
              type="button"
              onPointerDown={(e) => e.stopPropagation()}
              onClick={(e) => {
                e.stopPropagation();
                onItemOpen(item);
              }}
              className="w-full text-start px-2 py-2 first:pt-1.5 last:pb-1 hover:bg-muted/60 active:bg-muted/80 active:scale-[0.99] transition rounded-md"
            >
              <div className="flex items-center gap-2">
                <span className={`text-base font-bold w-6 shrink-0 ${config.text}`}>
                  {item.quantity}×
                </span>
                <span className="text-lg font-semibold text-foreground flex-1 truncate">
                  {formatItemHeading(item.product_name, item.variant_selection)}
                </span>
              </div>
              {item.addons && item.addons.length > 0 && (
                <div className="ms-[26px] flex flex-wrap gap-1 mt-1.5">
                  {item.addons.map((addon, i) => (
                    <span
                      key={`${addon.id ?? addon.name}-${i}`}
                      className="text-xs font-medium bg-blue-100/90 text-blue-900 dark:bg-blue-950/90 dark:text-blue-200 px-2 py-0.5 rounded-md"
                    >
                      + {addon.name}
                      {(addon.quantity || 1) > 1 ? ` ×${addon.quantity}` : ''}
                    </span>
                  ))}
                </div>
              )}
              {item.special_instructions && (
                <p className="ms-[26px] mt-1.5 px-2 py-0.5 border-s-3 border-red-500 bg-red-50 text-red-900 dark:bg-red-950/90 dark:text-red-200 rounded-e text-xs font-semibold italic break-words">
                  {`"${item.special_instructions}"`}
                </p>
              )}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}, kanbanOrderCardPropsEqual);

// Read-only display column for voided items; drag-and-drop transitions are disabled.
function VoidedColumn({
  groups,
  onItemOpen,
}: {
  groups: Array<{ order: KdsOrder; items: KdsOrderItem[] }>;
  onItemOpen: (item: KdsOrderItem, orderNumber: string) => void;
}) {
  const t = useTranslations('kds');
  const config = STATUS_CONFIG.voided;
  const count = groups.reduce((sum, g) => sum + g.items.length, 0);

  return (
    <div className="rounded-2xl bg-muted/40 dark:bg-muted/25 border border-border/70 flex-1 min-w-[260px] flex flex-col overflow-hidden">
      <div className={`flex items-center gap-2 px-3.5 py-2.5 ${config.bg}`}>
        <div className={`w-2.5 h-2.5 rounded-full ${config.color}`} />
        <span className={`text-base font-semibold ${config.text}`}>{t(config.labelKey)}</span>
        <span className="ms-auto text-xs px-2 py-0.5 rounded-full bg-card/80 text-foreground font-semibold tabular-nums shadow-2xs">
          {count}
        </span>
      </div>
      <div
        className="flex-1 p-2.5 space-y-2.5 overflow-y-auto"
        style={{ minHeight: '60vh', maxHeight: 'calc(100vh - 220px)' }}
      >
        {groups.map(({ order, items }) => (
          <div
            key={order.id}
            className={`rounded-xl bg-card shadow-sm ring-1 ring-border/50 border-t-4 ${config.border} p-3 flex flex-col`}
          >
            <div className="flex items-center gap-1.5 min-w-0 flex-wrap mb-2">
              <Ltr as="span" className="font-extrabold text-lg tracking-tight shrink-0">
                #{order.order_number}
              </Ltr>
              <KdsDriveThroughBadge info={order.drive_through} />
              <KdsPartnerBadge info={order.partner} />
              <OrderLabelBadge label={order.order_label} />
              {order.table?.name && (
                <Badge variant="secondary">{t('tableLabel', { name: order.table.name })}</Badge>
              )}
            </div>
            <div className="divide-y divide-border/40 -mx-1">
              {items.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => onItemOpen(item, order.order_number)}
                  className="w-full text-start px-2 py-2 first:pt-1.5 last:pb-1 hover:bg-muted/60 active:bg-muted/80 active:scale-[0.99] transition rounded-md"
                >
                  <div className="flex items-center gap-2">
                    <span className={`text-base font-bold w-6 shrink-0 ${config.text}`}>
                      {item.quantity}×
                    </span>
                    <span className="text-lg text-slate-700 dark:text-slate-200 line-through font-semibold flex-1 truncate">
                      {formatItemHeading(item.product_name, item.variant_selection)}
                    </span>
                  </div>
                  {item.addons && item.addons.length > 0 && (
                    <div className="ms-[26px] flex flex-wrap gap-1 mt-1.5">
                      {item.addons.map((addon, i) => (
                        <span
                          key={`${addon.id ?? addon.name}-${i}`}
                          className="text-xs font-medium bg-blue-100/90 text-blue-900 dark:bg-blue-950/90 dark:text-blue-200 px-2 py-0.5 rounded-md"
                        >
                          + {addon.name}
                          {(addon.quantity || 1) > 1 ? ` ×${addon.quantity}` : ''}
                        </span>
                      ))}
                    </div>
                  )}
                  {item.special_instructions && (
                    <p className="ms-[26px] mt-1.5 px-2 py-0.5 border-s-3 border-red-500 bg-red-50 text-red-900 dark:bg-red-950/90 dark:text-red-200 rounded-e text-xs font-semibold italic break-words">
                      {`"${item.special_instructions}"`}
                    </p>
                  )}
                </button>
              ))}
            </div>
          </div>
        ))}
        {count === 0 && (
          <div className="flex flex-col items-center justify-center py-6 text-slate-700 dark:text-slate-300 text-xs">
            <span>{t('emptyColumn')}</span>
          </div>
        )}
      </div>
    </div>
  );
}
