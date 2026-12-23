'use client';

import { ChevronLeft, ChevronRight, Printer, X } from 'lucide-react';
import { useTranslations } from 'use-intl';
import {
  STATUS_CONFIG,
  STATUS_ORDER,
  normalizeKitchenStatus,
  type KitchenStatus,
  type KdsOrderItem,
} from '@/hooks/useKdsConnection';
import { formatItemHeading } from '@/lib/printer/item-heading';
import { Button } from '@/components/ui/button';
import { Overlay } from '@/components/ui/overlay';

export interface KdsItemModalProps {
  item: KdsOrderItem;
  orderNumber: string;
  updating: boolean;
  onClose: () => void;
  onUpdateStatus: (itemId: number, status: KitchenStatus) => void;
  /** Opens the ticket reprint for the item's order; absent when this user may not print. */
  onReprint?: (orderId: number) => void;
}

export function KdsItemModal({
  item,
  orderNumber,
  updating,
  onClose,
  onUpdateStatus,
  onReprint,
}: KdsItemModalProps) {
  const t = useTranslations('kds');
  const tCommon = useTranslations('common');
  const tOrders = useTranslations('orders');
  const statusLabel = (s: KitchenStatus) => t(STATUS_CONFIG[normalizeKitchenStatus(s)].labelKey);
  const currentStatus = normalizeKitchenStatus(item.status);
  // 'voided' status is locked and excluded from sequential status transitions.
  const isVoided = currentStatus === 'voided';
  const currentIdx = isVoided
    ? -1
    : STATUS_ORDER.indexOf(currentStatus as Exclude<KitchenStatus, 'voided'>);
  const next = !isVoided ? (STATUS_ORDER[currentIdx + 1] ?? null) : null;
  const prev = !isVoided ? (STATUS_ORDER[currentIdx - 1] ?? null) : null;

  return (
    <Overlay
      onEscape={updating ? undefined : onClose}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4"
      onClick={updating ? undefined : onClose}
      role="dialog"
      aria-modal="true"
      aria-labelledby="kds-item-modal-title"
    >
      <div
        className="bg-card rounded-2xl shadow-2xl w-full max-w-sm p-6 flex flex-col gap-5"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-3">
          <div className="flex-1 min-w-0">
            <p className="text-xs text-slate-700 dark:text-slate-300 font-medium mb-1">
              {t('modalOrderNumber', { orderNumber })}
            </p>
            <h2
              id="kds-item-modal-title"
              className={`text-2xl font-bold leading-tight ${isVoided ? 'text-slate-700 dark:text-slate-200 line-through' : 'text-foreground'}`}
            >
              {formatItemHeading(item.product_name, item.variant_selection)}
            </h2>
            <div className="flex items-center gap-2 mt-1.5">
              <span className={`text-sm font-bold ${STATUS_CONFIG[currentStatus].text}`}>
                {item.quantity}×
              </span>
              <span
                className={`inline-flex items-center gap-1 text-xs font-medium px-2 py-0.5 rounded-full ${STATUS_CONFIG[currentStatus].bg} ${STATUS_CONFIG[currentStatus].text}`}
              >
                <div className={`w-1.5 h-1.5 rounded-full ${STATUS_CONFIG[currentStatus].color}`} />
                {statusLabel(currentStatus)}
              </span>
            </div>
          </div>
          <button
            onClick={onClose}
            disabled={updating}
            className="w-9 h-9 rounded-full bg-muted flex items-center justify-center text-slate-700 dark:text-slate-300 hover:bg-muted/80 hover:text-foreground shrink-0"
            aria-label={tCommon('close')}
          >
            <X size={18} />
          </button>
        </div>

        {item.addons && item.addons.length > 0 && (
          <div className="bg-blue-50 dark:bg-blue-950/60 border-s-4 border-blue-500 rounded-e-xl p-3">
            <p className="text-xs font-semibold text-blue-900 dark:text-blue-200 mb-1.5 uppercase tracking-wide">
              {t('addonsLabel')}
            </p>
            <div className="flex flex-wrap gap-1.5">
              {item.addons.map((addon, i) => (
                <span
                  key={`${addon.id ?? addon.name}-${i}`}
                  className="text-sm bg-blue-100/90 text-blue-900 dark:bg-blue-900/60 dark:text-blue-200 px-2.5 py-1 rounded-lg font-medium"
                >
                  + {addon.name}
                  {(addon.quantity || 1) > 1 ? ` ×${addon.quantity}` : ''}
                </span>
              ))}
            </div>
          </div>
        )}

        {item.special_instructions && (
          <div className="bg-red-50 dark:bg-red-950/60 border-s-4 border-red-500 rounded-e-xl p-3">
            <p className="text-xs font-semibold text-red-900 dark:text-red-200 mb-1 uppercase tracking-wide">
              {t('specialInstructionsLabel')}
            </p>
            <p className="text-sm text-red-900 dark:text-red-200 italic font-medium break-words">
              {item.special_instructions}
            </p>
          </div>
        )}

        {!isVoided && (
          <div className="flex items-center justify-center gap-1.5">
            {STATUS_ORDER.map((s, i) => {
              const isCurrent = currentStatus === s;
              const isPast = currentIdx > i;
              return (
                <div key={s} className="flex items-center gap-1.5">
                  <div
                    className={`flex items-center gap-1 text-xs px-2 py-1 rounded-full ${
                      isCurrent
                        ? `${STATUS_CONFIG[s].bg} ${STATUS_CONFIG[s].text} shadow-xs ring-1 ring-border/60 font-semibold`
                        : isPast
                          ? 'bg-muted text-slate-700 dark:text-slate-300 line-through font-medium'
                          : 'bg-muted text-slate-700 dark:text-slate-300 font-medium'
                    }`}
                  >
                    {statusLabel(s)}
                  </div>
                  {i < STATUS_ORDER.length - 1 && (
                    <ChevronRight
                      size={12}
                      className="text-slate-700 dark:text-slate-300 shrink-0 rtl-flip"
                    />
                  )}
                </div>
              );
            })}
          </div>
        )}

        <div className="flex flex-col gap-3">
          {isVoided ? (
            <div className="text-center py-4 text-red-700 dark:text-red-300 text-base font-medium">
              {t('itemVoidedLocked')}
            </div>
          ) : (
            <>
              {next && (
                <button
                  onClick={() => onUpdateStatus(item.id, next)}
                  disabled={updating}
                  className={`w-full py-5 rounded-2xl text-white text-xl font-bold transition-all active:scale-95 disabled:opacity-50 ${STATUS_CONFIG[next].color} hover:brightness-90`}
                >
                  {updating ? t('updating') : t('markAs', { status: statusLabel(next) })}
                </button>
              )}
              {prev && (
                <button
                  onClick={() => onUpdateStatus(item.id, prev)}
                  disabled={updating}
                  className="w-full py-4 rounded-2xl text-slate-700 dark:text-slate-200 text-base font-semibold border-2 border-border bg-muted hover:bg-accent transition-all active:scale-95 disabled:opacity-50 flex items-center justify-center gap-2"
                >
                  <ChevronLeft size={18} className="rtl-flip" />
                  {t('backTo', { status: statusLabel(prev) })}
                </button>
              )}
              {!next && (
                <div className="text-center py-4 text-slate-700 dark:text-slate-300 text-base font-medium">
                  {t('deliveredDone')}
                </div>
              )}
              {onReprint && (
                <Button
                  variant="outline"
                  className="min-h-11 w-full"
                  disabled={updating}
                  data-testid="reprint-kitchen-ticket"
                  onClick={() => {
                    onClose();
                    onReprint(item.order_id);
                  }}
                >
                  <Printer size={16} />
                  {tOrders('reprintKitchenTicket')}
                </Button>
              )}
            </>
          )}
        </div>
      </div>
    </Overlay>
  );
}
