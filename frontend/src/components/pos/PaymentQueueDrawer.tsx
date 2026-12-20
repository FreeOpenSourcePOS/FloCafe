'use client';

import { useState, useEffect, useCallback, useRef } from 'react';
import { pushEscapeLayer } from '@/components/ui/overlay';
import {
  CreditCard,
  Search,
  RefreshCw,
  X,
  AlertTriangle,
  Play,
  RotateCcw,
  Printer,
  Package,
  UtensilsCrossed,
  Clock,
  Loader2,
} from 'lucide-react';
import { useTranslations } from 'use-intl';
import toast from 'react-hot-toast';
import { Button } from '@/components/ui/button';
import { Ltr } from '@/components/layout/Ltr';
import api from '@/lib/api';
import { useFormatCurrency } from '@/hooks/useFormatCurrency';
import { useFormatDate } from '@/hooks/useFormatDate';
import { tenantCan } from '@/lib/permissions';
import { useAuthStore } from '@/store/auth';
import { printerService } from '@/lib/printer/PrinterService';
import type { Order, Bill } from '@/lib/types';

export interface AwaitingPaymentOrder {
  id: number | string;
  order_number: string;
  type: string;
  table_id?: number | null;
  table_name?: string | null;
  customer_name?: string | null;
  customer_phone?: string | null;
  total?: number;
  total_amount?: number;
  paid_amount: number;
  ticket_balance: number;
  ticket_paid_amount: number;
  balance: number;
  checkout_stage: 'building' | 'awaiting_payment' | 'paid';
  release_status: 'scheduled' | 'released' | 'blocked' | 'cancelled';
  release_blocked_reason?: string | null;
  scheduled_for?: string | null;
  created_at: string;
  items?: unknown[];
  bill_id?: number | string | null;
  bill_number?: string | null;
  bill_payment_status?: string | null;
  bill?: Bill | null;
  bills?: Bill[];
}

interface Props {
  open: boolean;
  suspended?: boolean;
  onClose: () => void;
  onPayOrder: (order: Order) => Promise<void> | void;
  onScanTicket?: (ticket: string) => void;
  onRefundOrder?: (order: Order, bills: Bill[]) => void;
  onCountsChanged?: (awaiting: number, blocked: number) => void;
  onQueueChanged?: () => void;
  refreshKey?: number;
}

export function PaymentQueueDrawer({
  open,
  suspended = false,
  onClose,
  onPayOrder,
  onScanTicket,
  onRefundOrder,
  onCountsChanged,
  onQueueChanged,
  refreshKey,
}: Props) {
  const t = useTranslations('pos');
  const tOrders = useTranslations('orders');
  const tCommon = useTranslations('common');
  const tSettings = useTranslations('settings');
  const fmt = useFormatCurrency();
  const { formatTime } = useFormatDate();
  const { currentTenant } = useAuthStore();

  const canPay =
    tenantCan(currentTenant, 'payments.take') && tenantCan(currentTenant, 'bills.generate');
  const canRelease =
    tenantCan(currentTenant, 'orders.create') || tenantCan(currentTenant, 'orders.status.update');
  const canRefund = tenantCan(currentTenant, 'refunds.initiate');
  const canCancelOrder = tenantCan(currentTenant, 'orders.status.update');

  const [orders, setOrders] = useState<AwaitingPaymentOrder[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [search, setSearch] = useState('');
  const [searchInput, setSearchInput] = useState('');
  const [releasingId, setReleasingId] = useState<string | number | null>(null);
  const [cancellingId, setCancellingId] = useState<string | number | null>(null);
  const [confirmCancelOrderId, setConfirmCancelOrderId] = useState<string | number | null>(null);
  const [refundLoadingId, setRefundLoadingId] = useState<string | number | null>(null);
  const [printingId, setPrintingId] = useState<string | number | null>(null);
  const [awaitingCount, setAwaitingCount] = useState(0);
  const [blockedCount, setBlockedCount] = useState(0);
  const [pollingPaused, setPollingPaused] = useState(false);

  const searchDebounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const requestSequenceRef = useRef(0);
  const pausedRef = useRef(false);
  const appendInFlightRef = useRef(false);
  const searchPendingRef = useRef(false);
  const requestInFlightRef = useRef<number | null>(null);
  const loadedSearchRef = useRef<string | null>(null);
  const searchInputRef = useRef(searchInput);
  useEffect(() => {
    searchInputRef.current = searchInput;
  }, [searchInput]);
  const skipFetchForSearchRef = useRef<string | null>(null);
  const lastRefreshKeyRef = useRef(refreshKey);
  const onCountsChangedRef = useRef(onCountsChanged);
  useEffect(() => {
    onCountsChangedRef.current = onCountsChanged;
  }, [onCountsChanged]);

  const fetchQueue = useCallback(
    (cursor: string | null = null, searchQuery = search, append = false, poll = false) => {
      if (poll && requestInFlightRef.current !== null) return Promise.resolve();
      const sequence = ++requestSequenceRef.current;
      requestInFlightRef.current = sequence;
      if (!append && !poll) {
        loadedSearchRef.current = null;
      }
      const params: Record<string, string> = { limit: '50' };
      if (cursor) params.cursor = cursor;
      if (searchQuery.trim()) {
        let cleanSearch = searchQuery.trim();
        if (cleanSearch.startsWith('FLOCAFE-TICKET:')) {
          cleanSearch = cleanSearch.replace('FLOCAFE-TICKET:', '').trim();
        }
        params.search = cleanSearch;
      }
      return api
        .get('/orders/awaiting-payment', { params })
        .then(({ data }) => {
          if (sequence !== requestSequenceRef.current) return;
          const fetchedOrders: AwaitingPaymentOrder[] = data.orders || [];
          if (append) {
            setOrders((previous) => {
              const existing = new Set(previous.map((order) => String(order.id)));
              const unique = fetchedOrders.filter((order) => {
                const id = String(order.id);
                if (existing.has(id)) return false;
                existing.add(id);
                return true;
              });
              return [...previous, ...unique];
            });
          } else {
            loadedSearchRef.current = searchQuery.trim();
            setOrders(fetchedOrders);
            if (!poll && searchQuery !== search) {
              skipFetchForSearchRef.current = searchQuery;
              setSearch(searchQuery);
            }
          }
          setNextCursor(data.next_cursor || null);
          setHasMore(Boolean(data.has_more));
          const awaiting = Number(data.awaiting_count) || 0;
          const blocked = Number(data.blocked_count) || 0;
          setAwaitingCount(awaiting);
          setBlockedCount(blocked);
          onCountsChangedRef.current?.(awaiting, blocked);
        })
        .catch((err: unknown) => {
          if (sequence === requestSequenceRef.current) {
            console.error('Failed to fetch awaiting payment queue:', err);
            if (!append) {
              loadedSearchRef.current = null;
            }
            if (append) {
              pausedRef.current = false;
              setPollingPaused(false);
            }
          }
        })
        .finally(() => {
          if (sequence === requestSequenceRef.current) {
            appendInFlightRef.current = false;
            requestInFlightRef.current = null;
            if (!append) setPollingPaused(false);
            setLoading(false);
            setLoadingMore(false);
          }
        });
    },
    [search],
  );

  useEffect(() => {
    if (!open) return;
    if (skipFetchForSearchRef.current === search) {
      skipFetchForSearchRef.current = null;
      loadedSearchRef.current = search.trim();
      return;
    }
    skipFetchForSearchRef.current = null;
    pausedRef.current = false;
    void fetchQueue(null, searchInputRef.current);
    return () => {
      requestSequenceRef.current += 1;
      appendInFlightRef.current = false;
      requestInFlightRef.current = null;
      loadedSearchRef.current = null;
      searchPendingRef.current = false;
      if (searchDebounceRef.current) clearTimeout(searchDebounceRef.current);
    };
  }, [open, search, fetchQueue]);

  useEffect(() => {
    const changed = lastRefreshKeyRef.current !== refreshKey;
    lastRefreshKeyRef.current = refreshKey;
    if (open && changed && !searchPendingRef.current) {
      pausedRef.current = false;
      setPollingPaused(false);
      void fetchQueue(null, search);
    }
  }, [open, refreshKey, search, fetchQueue]);

  useEffect(() => {
    if (!open) return;
    const interval = setInterval(() => {
      if (!pausedRef.current && !searchPendingRef.current)
        void fetchQueue(null, search, false, true);
    }, 5000);
    return () => clearInterval(interval);
  }, [open, search, fetchQueue]);

  const handleSearchChange = (value: string) => {
    searchInputRef.current = value;
    setSearchInput(value);
    requestSequenceRef.current += 1;
    requestInFlightRef.current = null;
    loadedSearchRef.current = null;
    appendInFlightRef.current = false;
    searchPendingRef.current = true;
    pausedRef.current = false;
    setPollingPaused(false);
    setLoading(false);
    setLoadingMore(false);
    if (searchDebounceRef.current) clearTimeout(searchDebounceRef.current);
    searchDebounceRef.current = setTimeout(() => {
      searchPendingRef.current = false;
      setLoading(true);
      if (value === search) void fetchQueue(null, value);
      else setSearch(value);
    }, 300);
  };

  const handleLoadMore = () => {
    if (hasMore && nextCursor && !appendInFlightRef.current) {
      appendInFlightRef.current = true;
      pausedRef.current = true;
      setPollingPaused(true);
      setLoading(false);
      setLoadingMore(true);
      void fetchQueue(nextCursor, search, true);
    }
  };

  const handleRefresh = () => {
    requestSequenceRef.current += 1;
    requestInFlightRef.current = null;
    pausedRef.current = false;
    appendInFlightRef.current = false;
    searchPendingRef.current = false;
    if (searchDebounceRef.current) clearTimeout(searchDebounceRef.current);
    setPollingPaused(false);
    setLoading(true);
    setLoadingMore(false);
    if (searchInput === search) void fetchQueue(null, search);
    else setSearch(searchInput);
  };

  const handleClose = () => {
    requestSequenceRef.current += 1;
    appendInFlightRef.current = false;
    requestInFlightRef.current = null;
    loadedSearchRef.current = null;
    searchPendingRef.current = false;
    setLoading(true);
    if (searchDebounceRef.current) clearTimeout(searchDebounceRef.current);
    if (searchInput !== search) setSearch(searchInput);
    onClose();
  };

  const handleRetryRelease = async (order: AwaitingPaymentOrder) => {
    setReleasingId(order.id);
    try {
      await api.post(`/orders/${order.id}/release`);
      toast.success(t('scheduledReleasedSuccess', { number: order.order_number }));
      pausedRef.current = false;
      setPollingPaused(false);
      await fetchQueue(null, search);
      onQueueChanged?.();
    } catch (err: unknown) {
      const errData = (err as { response?: { data?: { error?: string } } })?.response?.data;
      toast.error(
        errData?.error === 'refunded'
          ? `${tOrders('refunded')}. ${tOrders('cancel')}.`
          : errData?.error || t('placeOrderFailed'),
      );
    } finally {
      setReleasingId(null);
    }
  };

  const handleCancelBlockedOrder = async (order: AwaitingPaymentOrder) => {
    setCancellingId(order.id);
    try {
      await api.patch(`/orders/${order.id}/status`, { status: 'cancelled' });
      toast.success(tOrders('orderCancelled'));
      setConfirmCancelOrderId((prev) => (prev === order.id ? null : prev));
      pausedRef.current = false;
      setPollingPaused(false);
      await fetchQueue(null, search);
      onQueueChanged?.();
    } catch (err: unknown) {
      const errData = (err as { response?: { data?: { error?: string } } })?.response?.data;
      toast.error(errData?.error || tOrders('cancelOrderFailed'));
    } finally {
      setCancellingId(null);
    }
  };

  const handleRefundBlockedOrder = async (order: AwaitingPaymentOrder) => {
    if (!onRefundOrder) return;
    setRefundLoadingId(order.id);
    try {
      let hydratedOrder: Order = order as unknown as Order;
      let bills: Bill[] =
        order.bills && order.bills.length > 0 ? order.bills : order.bill ? [order.bill] : [];
      try {
        const { data } = await api.get(`/orders/${order.id}`);
        if (data?.order) {
          hydratedOrder = { ...order, ...data.order } as unknown as Order;
          if (Array.isArray(data.order.bills) && data.order.bills.length > 0) {
            bills = data.order.bills;
          } else if (data.order.bill) {
            bills = [data.order.bill];
          }
        }
      } catch {
        // Fall back to the queue row's bill snapshot if order hydration fails.
      }
      if (bills.length === 0 && order.bill_id) {
        bills = [
          {
            id: Number(order.bill_id),
            bill_number: order.bill_number || '',
            order_id: Number(order.id),
            subtotal: Number(order.total_amount ?? order.total ?? 0),
            tax_amount: 0,
            discount_amount: 0,
            service_charge: 0,
            delivery_charge: 0,
            total: Number(order.total_amount ?? order.total ?? 0),
            paid_amount: Number(order.paid_amount || 0),
            balance: Number(order.balance || 0),
            payment_status:
              (order.bill_payment_status as Bill['payment_status']) ||
              (Number(order.balance || 0) === 0 ? 'paid' : 'partial'),
            payment_details: [],
          } as unknown as Bill,
        ];
      }
      onRefundOrder(hydratedOrder, bills);
    } finally {
      setRefundLoadingId(null);
    }
  };

  const handlePrintTicket = async (order: AwaitingPaymentOrder) => {
    setPrintingId(order.id);
    try {
      const res = await api.post('/printers/print-payment-ticket', { order_id: order.id });
      if (res.data?.webusb && Array.isArray(res.data.bytes)) {
        await printerService.print(Uint8Array.from(res.data.bytes));
      }
      toast.success(t('paymentTicketPrinted'));
    } catch (err: unknown) {
      const errData = (err as { response?: { data?: { error?: string } } })?.response?.data;
      toast.error(errData?.error || t('paymentTicketPrintFailed'));
    } finally {
      setPrintingId(null);
    }
  };

  const triggerPayOrder = (order: AwaitingPaymentOrder) => {
    const billForOrder = order.bill_id
      ? ({
          id: Number(order.bill_id),
          bill_number: order.bill_number || '',
          order_id: Number(order.id),
          subtotal: Number(order.total_amount ?? order.total ?? 0),
          tax_amount: 0,
          discount_amount: 0,
          service_charge: 0,
          delivery_charge: 0,
          total: Number(order.total_amount ?? order.total ?? 0),
          paid_amount: Number(order.paid_amount || 0),
          balance: Number(order.balance || 0),
          payment_status: (order.bill_payment_status as Bill['payment_status']) || 'unpaid',
          payment_details: [],
        } as unknown as Bill)
      : null;
    const orderToPay = {
      ...order,
      total: Number(order.total_amount ?? order.total ?? 0),
      bill: order.bill ?? billForOrder,
      bills: order.bills ?? (billForOrder ? [billForOrder] : []),
    };
    void onPayOrder(orderToPay as unknown as Order);
  };

  // Stays off the stack while a modal above it is open so that modal gets the first Escape.
  const escapeRef = useRef<(() => void) | undefined>(undefined);
  useEffect(() => {
    escapeRef.current = () => {
      handleClose();
      setTimeout(() => {
        document.querySelector<HTMLElement>('[data-testid="pos-payment-queue-btn"]')?.focus();
      }, 0);
    };
  });
  useEffect(() => (open && !suspended ? pushEscapeLayer(escapeRef) : undefined), [open, suspended]);

  if (!open) return null;

  const blockedOrders = orders.filter((o) => o.release_status === 'blocked');
  const waitingOrders = orders.filter((o) => o.release_status !== 'blocked');

  const renderOrderCard = (order: AwaitingPaymentOrder) => {
    const isBlocked = order.release_status === 'blocked';
    const isPaid = order.checkout_stage === 'paid';
    const refundableAmount =
      order.ticket_paid_amount !== undefined && order.ticket_paid_amount !== null
        ? Number(order.ticket_paid_amount)
        : order.bill_payment_status === 'refunded'
          ? 0
          : Number(order.paid_amount ?? 0);
    const hasRefundablePayment =
      !(
        Array.isArray(order.bills) &&
        order.bills.length > 0 &&
        order.bills.every((b) => b.payment_status === 'refunded')
      ) && refundableAmount > 0;

    return (
      <div
        key={order.id}
        data-testid={`queue-ticket-${order.order_number}`}
        className={`rounded-xl border p-3.5 space-y-3 bg-card shadow-xs ${
          isBlocked
            ? 'border-red-300 dark:border-red-900/60 bg-red-50/30 dark:bg-red-950/15'
            : 'border-border'
        }`}
      >
        <div className="flex items-start justify-between gap-2">
          <div className="flex items-center gap-2 flex-wrap min-w-0">
            <span className="font-bold text-base text-foreground">
              #<Ltr>{order.order_number}</Ltr>
            </span>
            <span className="inline-flex items-center gap-1 rounded-full bg-muted px-2 py-0.5 text-xs font-medium text-foreground">
              {order.type === 'dine_in' ? (
                <>
                  <UtensilsCrossed size={12} />
                  {t('orderTypeDineIn')} {order.table_name ? `(${order.table_name})` : ''}
                </>
              ) : (
                <>
                  <Package size={12} />
                  {t('orderTypeTakeaway')}
                </>
              )}
            </span>
            {order.scheduled_for && (
              <span className="inline-flex items-center gap-1 rounded-full bg-blue-100 text-blue-800 dark:bg-blue-950/60 dark:text-blue-300 px-2 py-0.5 text-xs font-medium">
                <Clock size={12} />
                {t('scheduledOrders')}
              </span>
            )}
            {isBlocked && (
              <span
                data-testid={`payment-queue-blocked-badge-${order.id}`}
                className="inline-flex items-center gap-1 rounded-full bg-red-100 text-red-800 dark:bg-red-950/60 dark:text-red-300 px-2.5 py-0.5 text-xs font-semibold"
              >
                <AlertTriangle size={12} />
                {t('scheduledPaidBlockedBadge')}
              </span>
            )}
          </div>
          <div className="text-end shrink-0">
            <span className="text-base font-bold text-foreground">
              {fmt(
                order.ticket_balance > 0
                  ? order.ticket_balance
                  : (order.total_amount ?? order.total ?? 0),
              )}
            </span>
            {order.ticket_paid_amount > 0 && order.ticket_balance > 0 && (
              <p className="text-xs text-muted-foreground">
                {t('partialPaid', { paid: fmt(order.ticket_paid_amount) })}
              </p>
            )}
          </div>
        </div>

        {isBlocked && order.release_blocked_reason && (
          <div
            data-testid={`payment-queue-blocked-reason-${order.id}`}
            className="rounded-lg border border-red-200 bg-red-50 dark:border-red-900/50 dark:bg-red-950/30 p-2.5 text-xs text-red-700 dark:text-red-300"
          >
            <p className="font-semibold mb-0.5">{t('releaseBlockedTitle')}:</p>
            <p>
              {order.release_blocked_reason === 'refunded'
                ? `${tOrders('refunded')}. ${tOrders('cancel')}.`
                : order.release_blocked_reason}
            </p>
          </div>
        )}

        <div className="flex flex-wrap items-center justify-between gap-2 pt-1 border-t border-border">
          <span className="text-xs text-muted-foreground">{formatTime(order.created_at)}</span>

          <div className="flex items-center gap-1.5">
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={printingId === order.id}
              onClick={() => void handlePrintTicket(order)}
              className="gap-1"
              title={t('printTicket')}
            >
              {printingId === order.id ? (
                <Loader2 size={13} className="animate-spin" />
              ) : (
                <Printer size={13} />
              )}
            </Button>

            {isBlocked && canRelease && (
              <Button
                type="button"
                size="sm"
                data-testid={`retry-release-btn-${order.id}`}
                disabled={releasingId === order.id}
                onClick={() => void handleRetryRelease(order)}
                className="gap-1"
              >
                {releasingId === order.id ? (
                  <Loader2 size={13} className="animate-spin" />
                ) : (
                  <Play size={13} />
                )}
                {t('scheduledRetryRelease')}
              </Button>
            )}

            {isBlocked && hasRefundablePayment && canRefund && onRefundOrder && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                data-testid={`refund-blocked-btn-${order.id}`}
                disabled={refundLoadingId === order.id}
                onClick={() => void handleRefundBlockedOrder(order)}
                className="gap-1 text-red-600 hover:text-red-700"
              >
                {refundLoadingId === order.id ? (
                  <Loader2 size={13} className="animate-spin" />
                ) : (
                  <RotateCcw size={13} />
                )}
                {tOrders('refundButton')}
              </Button>
            )}

            {isBlocked &&
              !hasRefundablePayment &&
              canCancelOrder &&
              (confirmCancelOrderId === order.id ? (
                <>
                  <Button
                    type="button"
                    variant="destructive"
                    size="sm"
                    data-testid={`confirm-cancel-blocked-btn-${order.id}`}
                    disabled={cancellingId === order.id}
                    onClick={() => void handleCancelBlockedOrder(order)}
                    className="gap-1"
                  >
                    {cancellingId === order.id ? (
                      <Loader2 size={13} className="animate-spin" />
                    ) : (
                      <X size={13} />
                    )}
                    {tOrders('confirmCancel')}
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    data-testid={`dismiss-cancel-blocked-btn-${order.id}`}
                    disabled={cancellingId === order.id}
                    onClick={() => setConfirmCancelOrderId(null)}
                  >
                    {tCommon('cancel')}
                  </Button>
                </>
              ) : (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  data-testid={`cancel-blocked-btn-${order.id}`}
                  disabled={cancellingId === order.id}
                  onClick={() => setConfirmCancelOrderId(order.id)}
                  className="gap-1 text-red-600 hover:text-red-700"
                >
                  <X size={13} />
                  {tOrders('cancel')}
                </Button>
              ))}

            {!isPaid && canPay && (
              <Button
                type="button"
                size="sm"
                data-testid="queue-pay-btn"
                onClick={() => triggerPayOrder(order)}
                className="gap-1 bg-brand text-white hover:bg-brand/90"
              >
                <CreditCard size={13} />
                {t('payTicket')}
              </Button>
            )}
          </div>
        </div>
      </div>
    );
  };

  return (
    <div
      data-testid="payment-queue-drawer"
      className="fixed inset-x-0 bottom-0 top-[var(--flo-sidebar-block-start,0px)] z-50 flex justify-end bg-black/50"
      onClick={(e) => {
        if (e.target === e.currentTarget) handleClose();
      }}
    >
      <div className="flex h-full w-full max-w-lg flex-col bg-card shadow-2xl border-s border-border">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-border px-4 py-3.5 shrink-0">
          <div className="flex items-center gap-2">
            <CreditCard size={18} className="text-brand" />
            <h2 className="text-base font-bold text-foreground">{t('paymentQueue')}</h2>
            <span
              data-testid="payment-queue-total-badge"
              className="rounded-full bg-muted px-2 py-0.5 text-xs font-semibold tabular-nums text-muted-foreground"
            >
              {awaitingCount + blockedCount}
            </span>
          </div>
          <div className="flex items-center gap-1">
            <Button
              type="button"
              variant="ghost"
              size="icon"
              onClick={handleRefresh}
              className="size-8 rounded-full"
              title={tSettings('refresh')}
              aria-label={tSettings('refresh')}
            >
              <RefreshCw size={15} className={loading ? 'animate-spin' : ''} />
            </Button>
            <button
              type="button"
              onClick={handleClose}
              data-testid="close-queue-drawer-btn"
              aria-label={tCommon('close')}
              className="touch-target shrink-0 cursor-pointer rounded-full text-muted-foreground hover:bg-muted hover:text-foreground"
            >
              <X size={18} />
            </button>
          </div>
        </div>

        {/* Search */}
        <div className="p-3 border-b border-border bg-muted/30">
          <div className="relative">
            <Search className="absolute start-3 top-2.5 size-4 text-muted-foreground" />
            <input
              type="text"
              autoFocus
              data-testid="payment-queue-search"
              value={searchInput}
              onChange={(e) => handleSearchChange(e.target.value)}
              onKeyDown={(e) => {
                if (suspended) return;
                if (
                  e.nativeEvent?.isComposing ||
                  (e as { isComposing?: boolean }).isComposing ||
                  e.keyCode === 229
                ) {
                  return;
                }
                if (e.key !== 'Enter') return;
                const trimmed = searchInput.trim();
                if (trimmed.startsWith('FLOCAFE-TICKET:')) {
                  e.preventDefault?.();
                  if (searchDebounceRef.current) {
                    clearTimeout(searchDebounceRef.current);
                    searchDebounceRef.current = null;
                  }
                  searchPendingRef.current = false;
                  searchInputRef.current = '';
                  setSearchInput('');
                  if (search !== '') {
                    setSearch('');
                  } else {
                    setLoading(false);
                  }
                  e.currentTarget?.blur?.();
                  onScanTicket?.(trimmed);
                  return;
                }
                if (searchPendingRef.current) {
                  e.preventDefault?.();
                  if (searchDebounceRef.current) {
                    clearTimeout(searchDebounceRef.current);
                    searchDebounceRef.current = null;
                  }
                  searchPendingRef.current = false;
                  setLoading(true);
                  if (searchInput === search) void fetchQueue(null, searchInput);
                  else setSearch(searchInput);
                  return;
                }
                if (
                  !loading &&
                  canPay &&
                  requestInFlightRef.current === null &&
                  loadedSearchRef.current === trimmed
                ) {
                  const normalizedQuery = trimmed.toLowerCase();
                  const exactMatches = normalizedQuery
                    ? orders.filter((o) => o.order_number.trim().toLowerCase() === normalizedQuery)
                    : [];
                  const exactPayable =
                    exactMatches.length === 1 &&
                    exactMatches[0].checkout_stage !== 'paid' &&
                    exactMatches[0].release_status !== 'blocked'
                      ? exactMatches[0]
                      : null;
                  const unpaidOrders = orders.filter((o) => o.checkout_stage !== 'paid');
                  const targetOrder =
                    exactMatches.length > 0
                      ? exactPayable
                      : !hasMore &&
                          unpaidOrders.length === 1 &&
                          unpaidOrders[0].release_status !== 'blocked'
                        ? unpaidOrders[0]
                        : null;
                  if (targetOrder) {
                    e.preventDefault?.();
                    e.currentTarget?.blur?.();
                    triggerPayOrder(targetOrder);
                  }
                }
              }}
              placeholder={t('scanOrEnterTicket')}
              className="w-full ps-9 pe-9 py-2 text-sm bg-card border border-border rounded-lg outline-none focus:ring-2 focus:ring-brand"
            />
            {searchInput && (
              <button
                type="button"
                onClick={() => handleSearchChange('')}
                aria-label={`${tCommon('clear')}: ${tCommon('search')}`}
                className="absolute end-3 top-2.5 text-muted-foreground hover:text-foreground"
              >
                <X size={14} />
              </button>
            )}
          </div>
        </div>

        {pollingPaused && (
          <p className="px-4 pt-3 text-xs text-muted-foreground">
            {t('paymentQueueRefreshPaused')}
          </p>
        )}

        {/* Content list */}
        <div className="flex-1 min-h-0 overflow-y-auto p-4 space-y-4">
          {loading && orders.length === 0 ? (
            <div className="flex items-center justify-center py-16 text-muted-foreground">
              <Loader2 size={24} className="animate-spin me-2" />
              <span>{tCommon('loading')}</span>
            </div>
          ) : orders.length === 0 ? (
            <div
              data-testid="payment-queue-empty"
              className="flex flex-col items-center justify-center py-16 text-center text-muted-foreground"
            >
              <CreditCard size={36} className="mb-3 opacity-50" />
              <p className="text-sm font-medium">{t('paymentQueueEmpty')}</p>
              <p className="text-xs text-muted-foreground mt-1">{t('paymentQueueEmptyDesc')}</p>
            </div>
          ) : (
            <>
              {blockedOrders.length > 0 && (
                <section data-testid="payment-queue-section-blocked" className="space-y-2.5">
                  <h3 className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-red-600 dark:text-red-400">
                    <AlertTriangle size={14} />
                    {t('paidBlockedSection')} ({blockedOrders.length})
                  </h3>
                  <div className="space-y-3">{blockedOrders.map(renderOrderCard)}</div>
                </section>
              )}

              {waitingOrders.length > 0 && (
                <section data-testid="payment-queue-section-waiting" className="space-y-2.5">
                  <h3 className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-muted-foreground">
                    <Clock size={14} />
                    {t('awaitingPaymentSection')} ({waitingOrders.length})
                  </h3>
                  <div className="space-y-3">{waitingOrders.map(renderOrderCard)}</div>
                </section>
              )}

              {hasMore && (
                <div className="pt-2 pb-4 flex justify-center">
                  <Button
                    type="button"
                    variant="outline"
                    onClick={handleLoadMore}
                    disabled={loadingMore}
                    className="w-full gap-2"
                    data-testid="payment-queue-load-more"
                  >
                    {loadingMore ? (
                      <>
                        <Loader2 size={16} className="animate-spin" />
                        {tCommon('loading')}
                      </>
                    ) : (
                      tCommon('loadMore')
                    )}
                  </Button>
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
