'use client';

import { useState } from 'react';
import toast from 'react-hot-toast';
import { useTranslations } from 'use-intl';
import {
  CHANNEL_LIMITS,
  CHANNEL_REJECT_REASONS,
  type ChannelOrder,
  type ChannelOrderEdit,
  type ChannelRejectReason,
} from '@shared/channel-orders';
import { partnerById } from '@shared/partners';
import { Button } from '@/components/ui/button';
import { useFormatCurrency } from '@/hooks/useFormatCurrency';
import { useFormatDate } from '@/hooks/useFormatDate';
import api from '@/lib/api';
import { tenantCan } from '@/lib/permissions';
import { useAuthStore } from '@/store/auth';
import { errorMessage } from '@/components/settings/integrations/shared';

const REASON_LABELS = {
  out_of_stock: 'reasonOutOfStock',
  kitchen_busy: 'reasonKitchenBusy',
  closed: 'reasonClosed',
  invalid_order: 'reasonInvalidOrder',
  other: 'reasonOther',
} as const satisfies Record<ChannelRejectReason, string>;

const STATUS_LABELS = {
  accepted: 'statusAccepted',
  rejected: 'statusRejected',
  expired: 'statusExpired',
} as const;

const SOURCE_LABELS = { qr: 'sourceQr', api: 'sourceApi', simulator: 'sourceSimulator' } as const;

/** A built-in partner by its name; a connector by the one on its key. */
const partnerName = (id: string) => partnerById(id)?.name ?? id;

export function ChannelOrderCard({
  order,
  onChange,
}: {
  order: ChannelOrder;
  onChange: () => Promise<void>;
}) {
  const t = useTranslations('channelOrders');
  const tCommon = useTranslations('common');
  const formatCurrency = useFormatCurrency();
  const { formatTime } = useFormatDate();
  const currentTenant = useAuthStore((s) => s.currentTenant);
  const canTakePayments = tenantCan(currentTenant, 'payments.take');
  const [mode, setMode] = useState<'view' | 'edit' | 'reject'>('view');
  const [quantities, setQuantities] = useState<number[]>(() =>
    order.items.map((item) => item.quantity),
  );
  const [removed, setRemoved] = useState<boolean[]>(() => order.items.map(() => false));
  const [reason, setReason] = useState<ChannelRejectReason>('out_of_stock');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const pending = order.status === 'pending_review';
  const itemsSignature = order.items
    .map((item) => `${item.product_id}:${item.variant_id ?? ''}:${item.quantity}`)
    .join('|');
  const [syncedSignature, setSyncedSignature] = useState(itemsSignature);
  if (syncedSignature !== itemsSignature) {
    setSyncedSignature(itemsSignature);
    setQuantities(order.items.map((item) => item.quantity));
    setRemoved(order.items.map(() => false));
  }

  const resetEdit = () => {
    setQuantities(order.items.map((item) => item.quantity));
    setRemoved(order.items.map(() => false));
  };
  const resetReject = () => {
    setReason('out_of_stock');
    setNote('');
  };

  const act = async (path: string, body: object, success: string) => {
    setBusy(true);
    try {
      await api.post(`/channel-orders/${order.id}/${path}`, body);
      toast.success(success);
      await onChange();
    } catch (error) {
      toast.error(errorMessage(error, t('failed')));
      await onChange();
    } finally {
      setBusy(false);
    }
  };

  const edits = (): ChannelOrderEdit[] =>
    order.items.flatMap((item, index): ChannelOrderEdit[] => {
      if (removed[index]) return [{ index, remove: true }];
      return quantities[index] !== item.quantity ? [{ index, quantity: quantities[index] }] : [];
    });

  const source =
    order.source === 'api' || order.source.startsWith('api:')
      ? t('sourceApi')
      : order.source === 'partner:custom_api'
        ? t('sourceCustomApi')
        : order.source.startsWith('partner:')
          ? partnerName(order.source.slice('partner:'.length))
          : order.source in SOURCE_LABELS
            ? t(SOURCE_LABELS[order.source as keyof typeof SOURCE_LABELS])
            : t('sourceOther');
  const where =
    order.order_type === 'dine_in'
      ? t('table', { table: order.table_label ?? '' })
      : t(order.order_type);

  return (
    <article
      className="space-y-3 rounded-xl border border-border bg-card p-4 text-sm"
      data-testid="channel-order"
    >
      <header className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="font-semibold text-foreground">
          <span dir="ltr">{order.display_number}</span> · {where}
        </h2>
        <p className="text-xs text-muted-foreground">
          {source} · {t('received', { time: formatTime(order.received_at) })}
          {pending && ` · ${t('expires', { time: formatTime(order.expires_at) })}`}
        </p>
      </header>

      <ul className="space-y-1">
        {order.items.map((item, index) => (
          <li
            key={`${item.product_id}-${index}`}
            className={removed[index] && mode === 'edit' ? 'line-through opacity-50' : ''}
          >
            {mode === 'edit' ? (
              <span className="flex flex-wrap items-center gap-2">
                <input
                  type="number"
                  min={1}
                  max={CHANNEL_LIMITS.quantity}
                  aria-label={t('quantity')}
                  value={quantities[index] ?? item.quantity}
                  onChange={(event) => {
                    const clamped = Math.min(
                      CHANNEL_LIMITS.quantity,
                      Math.max(1, Math.trunc(Number(event.target.value)) || 1),
                    );
                    setQuantities((current) =>
                      current.map((value, at) => (at === index ? clamped : value)),
                    );
                  }}
                  className="w-16 rounded-md border border-border bg-background px-2 py-1"
                />
                <span>
                  {item.name}
                  {item.variant_name && ` (${item.variant_name})`}
                </span>
                <label className="flex items-center gap-1 text-xs">
                  <input
                    type="checkbox"
                    checked={Boolean(removed[index])}
                    onChange={(event) =>
                      setRemoved((current) =>
                        current.map((value, at) => (at === index ? event.target.checked : value)),
                      )
                    }
                  />
                  {t('remove')}
                </label>
              </span>
            ) : (
              <span>
                {item.quantity} × {item.name}
                {item.variant_name && ` (${item.variant_name})`}
              </span>
            )}
            {item.addons && item.addons.length > 0 && (
              <span className="block text-xs text-muted-foreground">
                {item.addons
                  .map(
                    (addon) =>
                      `+ ${addon.name || addon.id}${(addon.quantity ?? 1) > 1 ? ` ×${addon.quantity}` : ''}`,
                  )
                  .join(' · ')}
              </span>
            )}
            {item.special_instructions && (
              <span className="block text-xs text-muted-foreground">
                {item.special_instructions}
              </span>
            )}
          </li>
        ))}
      </ul>

      {order.note && (
        <p>
          <span className="font-medium">{t('note')}:</span> {order.note}
        </p>
      )}
      {(order.customer_name || order.customer_phone) && (
        <p>
          <span className="font-medium">{t('customer')}:</span> {order.customer_name}{' '}
          <span dir="ltr">{order.customer_phone}</span>
        </p>
      )}
      <p className="text-muted-foreground">
        {t('subtotal', { amount: formatCurrency(order.estimated_subtotal) })}
      </p>
      {order.manual_payment && (
        <div
          className="space-y-2 rounded-lg border border-border bg-muted/40 p-3"
          data-testid="manual-payment"
        >
          {order.manual_payment.state === 'customer_says_paid' && (
            <p className="font-semibold text-foreground">{t('payVerify')}</p>
          )}
          {order.manual_payment.state === 'awaiting_customer' && (
            <p>{t('payAwaiting', { method: order.manual_payment.method_name })}</p>
          )}
          {order.manual_payment.state === 'confirmed' && (
            <p className="font-semibold text-foreground">
              {t('payConfirmed', { method: order.manual_payment.method_name })}
            </p>
          )}
          {order.manual_payment.state === 'declined' && <p>{t('payDeclined')}</p>}
          {order.manual_payment.state === 'expired' && <p>{t('payExpired')}</p>}
          <p className="text-muted-foreground">
            {order.manual_payment.method_name} ·{' '}
            {formatCurrency(Number(order.manual_payment.amount))}
            {order.manual_payment.reference &&
              ` · ${t('payReference', { reference: `\u2068${order.manual_payment.reference}\u2069` })}`}
          </p>
          {canTakePayments &&
            order.manual_payment.state === 'customer_says_paid' &&
            order.status !== 'rejected' &&
            order.status !== 'expired' && (
              <div className="flex flex-wrap gap-2">
                <Button
                  disabled={busy}
                  onClick={() => void act('payment/confirm', {}, t('payConfirmedToast'))}
                >
                  {t('payConfirm')}
                </Button>
                <Button
                  variant="outline"
                  disabled={busy}
                  onClick={() => void act('payment/decline', {}, t('payDeclinedToast'))}
                >
                  {t('payDecline')}
                </Button>
              </div>
            )}
        </div>
      )}
      {order.payment_state === 'needs_attention' && (
        <p role="alert" className="font-semibold text-destructive" data-testid="payment-attention">
          {t('paymentAttention')}
        </p>
      )}
      {order.last_error && pending && (
        <p role="alert" className="text-destructive">
          {t('autoError', { error: order.last_error })}
        </p>
      )}

      {pending && mode === 'view' && (
        <div className="flex flex-wrap gap-2">
          <Button
            disabled={busy}
            onClick={() => void act('accept', {}, t('accepted', { number: order.display_number }))}
          >
            {t('accept')}
          </Button>
          <Button
            variant="outline"
            disabled={busy}
            onClick={() => {
              resetEdit();
              setMode('edit');
            }}
          >
            {t('editAndAccept')}
          </Button>
          <Button
            variant="destructive"
            disabled={busy}
            onClick={() => {
              resetReject();
              setMode('reject');
            }}
          >
            {t('reject')}
          </Button>
        </div>
      )}
      {pending && mode === 'edit' && (
        <div className="flex flex-wrap gap-2">
          <Button
            disabled={busy || removed.every(Boolean)}
            onClick={() =>
              void act(
                'accept',
                { edits: edits() },
                t('accepted', { number: order.display_number }),
              )
            }
          >
            {t('acceptWithChanges')}
          </Button>
          <Button
            variant="outline"
            onClick={() => {
              resetEdit();
              setMode('view');
            }}
          >
            {t('cancelEdit')}
          </Button>
        </div>
      )}
      {pending && mode === 'reject' && (
        <div className="space-y-2 rounded-lg border border-border p-3">
          <h3 className="font-medium">{t('rejectTitle')}</h3>
          <label className="block space-y-1">
            <span>{t('rejectReason')}</span>
            <select
              value={reason}
              onChange={(event) => setReason(event.target.value as ChannelRejectReason)}
              className="w-full rounded-md border border-border bg-background px-2 py-2"
            >
              {CHANNEL_REJECT_REASONS.map((value) => (
                <option key={value} value={value}>
                  {t(REASON_LABELS[value])}
                </option>
              ))}
            </select>
          </label>
          <label className="block space-y-1">
            <span>{t('rejectNote')}</span>
            <input
              maxLength={200}
              value={note}
              onChange={(event) => setNote(event.target.value)}
              className="w-full rounded-md border border-border bg-background px-2 py-2"
            />
          </label>
          <div className="flex gap-2">
            <Button
              variant="destructive"
              disabled={busy}
              onClick={() => void act('reject', { reason, note }, t('rejectedToast'))}
            >
              {t('confirmReject')}
            </Button>
            <Button
              variant="outline"
              onClick={() => {
                resetReject();
                setMode('view');
              }}
            >
              {tCommon('cancel')}
            </Button>
          </div>
        </div>
      )}
      {!pending && (
        <p className="text-muted-foreground">
          {t(STATUS_LABELS[order.status as keyof typeof STATUS_LABELS])}
          {order.edited && ` · ${t('edited')}`}
          {order.order_number && ` · ${t('orderLink', { number: order.order_number })}`}
          {order.reason &&
            ` · ${t(REASON_LABELS[order.reason as ChannelRejectReason] ?? 'reasonOther')}`}
        </p>
      )}
    </article>
  );
}
