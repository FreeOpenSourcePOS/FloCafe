'use client';

import { Suspense, useState, useEffect, useRef, useCallback } from 'react';
import api, {
  captureClientOperationFailure,
  createOperationReference,
  operationHeaders,
} from '@/lib/api';
import { useAuthStore } from '@/store/auth';
import { useDeclareAiPageContext, ordersPageContext } from '@/store/ai-page-context';
import { Button } from '@/components/ui/button';
import { Trash2, Percent, Banknote, Search, Plus, Loader2, X } from 'lucide-react';
import toast from 'react-hot-toast';
import PaymentModal from '@/components/pos/PaymentModal';
import CreateCustomerModal from '@/components/pos/CreateCustomerModal';
import AddonModal from '@/components/pos/AddonModal';
import { OrderSelectionNote } from '@/components/orders/OrderSelectionNote';
import { useItemNoteMode } from '@/hooks/useItemNoteMode';
import RefundModal from '@/components/orders/RefundModal';
import { sendBillViaFlo } from '@/lib/whatsapp-share';
import { useConfirm } from '@/hooks/use-confirm';
import { useSplitCheckChoice } from '@/hooks/use-split-check-choice';
import { useDiscountMessages } from '@/hooks/useDiscountMessages';
import { extractApiErrorMessage } from '@/lib/api-error';
import type { Table, Product, ProductVariant, Customer, Addon } from '@/lib/types';
import { cartItemToOrderItem } from '@/lib/cart-order-item';
import type { Order, OrderItem, Bill } from '@/lib/types';
import { getCurrencySymbol, getCountryByCode } from '@/lib/countries';
import { useCurrencyUnitAdapter } from '@/hooks/useCurrencyUnitAdapter';
import { getDiscountInputStep, normalizeFixedDiscountValue } from '@/lib/currency-input';
import { isPrintCancelledOnTenantChangeError, usePrinterStore } from '@/hooks/usePrinter';
import { printerService } from '@/lib/printer/PrinterService';
import { showPrintWarningsToast } from '@/lib/printer/warnings-toast';
import {
  formatKotErrorToast,
  formatReceiptErrorToast,
  extractPrinterErrorMessage,
  extractPrintErrorToastOptions,
} from '@/lib/printer/warnings';
import { useFormatCurrency } from '@/hooks/useFormatCurrency';
import { useHeldOrdersStore } from '@/store/held-orders';
import { useRouter, useSearchParams } from 'next/navigation';
import { useCartStore } from '@/store/cart';
import { usePosSettingsStore } from '@/store/pos-settings';
import { useTranslations, useLocale, type AppConfig } from 'use-intl';
import { Ltr } from '@/components/layout/Ltr';
import { useFormatDate } from '@/hooks/useFormatDate';
import { useWhatsAppReady } from '@/hooks/useWhatsAppReady';
import {
  defaultDiscountTypeForMode,
  isDiscountTypeAllowed,
  normalizeDiscountMode,
  type DiscountMode,
  type DiscountType,
} from '@/lib/discount-settings';
import {
  AppendAttemptPendingError,
  buildAppendItemsFingerprint,
  clearAppendAttempt,
  createSafeAppendAttemptStorage,
  getOrCreateAppendAttempt,
  readAppendAttempt,
  type AppendAttempt,
  type AppendAttemptStorage,
} from '@/lib/append-attempt';
import { appendRefusalReason } from '@/lib/append-recovery';
import { postAppendAttempt } from '@/lib/append-request';
import { getSplitCheckOptions } from '@/lib/split-check-options';
import { OrdersPendingAppendDialog } from '@/components/orders/OrdersPendingAppendDialog';
import { appendItemNames, findPendingAppend, readPendingAppend } from '@/lib/pending-append';
import { preferChildScopedBill } from '@/lib/printer/tax-components';
import { fetchLoadedOrderPages } from '@/lib/orders-search';
import { tenantCan } from '@/lib/permissions';
import { cn } from '@/lib/utils';
import { classifyOrderRequestFailure } from '@/lib/order-attempt';
import {
  getCancelOrderFailureKind,
  getOrderBills,
  isBillPayableForCheckout,
  isOrderAddItemsLocked,
  isScheduledEditLockedError,
  isScheduledOrder,
  orderHasCollectedFunds,
} from '@/lib/order-payment-state';
import { orderCancelRequiresPin } from '@/lib/order-item-removal';

import { OrderCard } from '@/components/orders/OrderCard';
import { BillRetentionDialog } from '@/components/orders/BillRetentionDialog';
import { OrdersMasterList } from '@/components/orders/OrdersMasterList';
import { OrderDetailPanel } from '@/components/orders/OrderDetailPanel';
import CorrectPaymentMethodModal from '@/components/orders/CorrectPaymentMethodModal';
import EditOrderItemModal from '@/components/orders/EditOrderItemModal';
import { PriceOverrideModal } from '@/components/orders/PriceOverrideModal';
import { useOrdersLayoutPreference } from '@/hooks/useOrdersLayout';
import { useKitchenNotice, type KitchenNoticeResponse } from '@/hooks/useKitchenNotice';
import { useManagerApprovers } from '@/hooks/useManagerApprovers';
import { ApproverSelect } from '@/components/ApproverSelect';
import { Overlay } from '@/components/ui/overlay';
import { usePendingAction } from '@/hooks/usePendingAction';
import PrintBillConfirm from '@/components/orders/PrintBillConfirm';

type OrdersKey = keyof AppConfig['Messages']['orders'];

type FilterType = 'active' | 'unpaid' | 'completed' | 'held' | 'cancelled' | 'all';
const ORDERS_PAGE_SIZE = 15;

const UNIFIED_ORDER_TABS: readonly FilterType[] = [
  'active',
  'unpaid',
  'completed',
  'held',
  'cancelled',
  'all',
];

const tabLabelKey: Record<FilterType, OrdersKey> = {
  active: 'active',
  unpaid: 'unpaidBadge',
  completed: 'completed',
  held: 'held',
  cancelled: 'cancelled',
  all: 'all',
};

function buildTabQueryParams(tab: Exclude<FilterType, 'held'>): {
  view: 'active' | 'unpaid' | 'all';
  status?: 'completed' | 'cancelled';
} {
  switch (tab) {
    case 'active':
      return { view: 'active' };
    case 'unpaid':
      return { view: 'unpaid' };
    case 'completed':
      return { view: 'all', status: 'completed' };
    case 'cancelled':
      return { view: 'all', status: 'cancelled' };
    case 'all':
      return { view: 'all' };
  }
}

function computeNextListOrderId(list: Order[], currentOrderId: number): number | null {
  const idx = list.findIndex((o) => o.id === currentOrderId);
  if (idx === -1) {
    return list.find((o) => o.id !== currentOrderId)?.id ?? null;
  }
  return (
    list[idx + 1]?.id ?? list[idx - 1]?.id ?? list.find((o) => o.id !== currentOrderId)?.id ?? null
  );
}

// Consolidated state types
interface Filters {
  search: string;
  table: string;
  type: string;
}

interface CancelModal {
  order: Order;
  reason: string;
  freeTable: boolean;
  overridePin: string;
  requiresPin?: boolean;
  refundRequired?: boolean;
  approverId?: string | null;
}

function orderHasCollectedPayment(order: Order): boolean {
  return orderHasCollectedFunds(order);
}

interface VoidItemModal {
  orderId: number;
  itemId: number;
  productName: string;
  overridePin: string;
  approverId?: string | null;
}

interface DiscountModal {
  order: Order;
  type: DiscountType;
  value: number;
  reason: string;
}

function OrdersTableQuerySync({
  onFiltersChange,
}: {
  onFiltersChange: React.Dispatch<React.SetStateAction<Filters>>;
}) {
  const params = useSearchParams();
  const tableParam = params?.get('table')?.trim() || '';
  const searchParam = params?.get('search')?.trim() || '';
  useEffect(() => {
    onFiltersChange((prev) => {
      const type = tableParam && prev.type !== 'dine_in' ? '' : prev.type;
      const search = searchParam || prev.search;
      if (prev.table === tableParam && prev.type === type && prev.search === search) return prev;
      return { ...prev, table: tableParam, type, search };
    });
  }, [tableParam, searchParam, params, onFiltersChange]);
  return null;
}

export default function OrdersPage() {
  const { currentTenant, user } = useAuthStore();
  const { printBill, printDeliverySlip, printKot } = usePrinterStore();
  const sendKitchenNotice = useKitchenNotice();
  const heldOrdersStore = useHeldOrdersStore();
  const router = useRouter();
  const cartStore = useCartStore();
  const {
    setTablesRequired,
    autoPrintBill,
    autoPrintKot,
    kotPrintingEnabled,
    setAutoPrintKot,
    setKotPrintingEnabled,
    printerArabicShaping,
  } = usePosSettingsStore();
  const tOrders = useTranslations('orders');
  const tPos = useTranslations('pos');
  const tCoupons = useTranslations('coupons');
  const discountMessages = useDiscountMessages();
  const tCommon = useTranslations('common');
  const tNav = useTranslations('nav');
  const tWhatsappSend = useTranslations('whatsapp.send');

  // sendBillViaFlo (shared with PaymentModal) takes a translator callback;
  // bridge the typed `whatsapp.send` namespace to that contract.
  const whatsappSendT = (key: string): string =>
    tWhatsappSend(
      key.replace(/^whatsapp\.send\./, '') as
        | 'success'
        | 'failed'
        | 'error.notConnected'
        | 'error.notOnWhatsapp'
        | 'error.blocked'
        | 'error.rateLimited',
    );
  const { formatTime } = useFormatDate();
  const locale = useLocale();
  const [orders, setOrders] = useState<Order[]>([]);
  const [loading, setLoading] = useState(true);
  const [previewingBillId, setPreviewingBillId] = useState<number | null>(null);
  // Snapshot of "now" for the "Xm ago" timestamps below — Date.now() can't be called directly
  // during render (impure), so it's held in state and refreshed periodically instead.
  const [now, setNow] = useState(() => Date.now());
  const [tabFilter, setTabFilter] = useState<FilterType>('active');
  const [paymentBill, setPaymentBill] = useState<Bill | null>(null);
  const [refundModal, setRefundModal] = useState<{ order: Order; bills: Bill[] } | null>(null);
  const [billRetentionOpen, setBillRetentionOpen] = useState(false);
  const [correctPaymentModal, setCorrectPaymentModal] = useState<{
    order: Order;
    bills: Bill[];
  } | null>(null);
  const [tables, setTables] = useState<Table[]>([]);
  // null until /settings/kds_enabled resolves; the WebSocket stays closed
  // until the feature is confirmed on, because a disabled KDS refuses the
  // upgrade with 404.
  const [kdsEnabled, setKdsEnabled] = useState<boolean | null>(null);
  const { confirm, ConfirmDialog } = useConfirm();
  const isWhatsAppReady = useWhatsAppReady();

  // Consolidated filter state
  const [filters, setFilters] = useState<Filters>({ search: '', table: '', type: '' });
  const ordersFiltersRef = useRef(filters);
  const tabFilterRef = useRef(tabFilter);
  const ordersFilterKey = JSON.stringify([tabFilter, filters.search, filters.table, filters.type]);
  const ordersFilterKeyRef = useRef(ordersFilterKey);
  useEffect(() => {
    ordersFiltersRef.current = filters;
    tabFilterRef.current = tabFilter;
    ordersFilterKeyRef.current = ordersFilterKey;
  }, [filters, tabFilter, ordersFilterKey]);
  const updateTabFilter = useCallback((next: FilterType) => {
    tabFilterRef.current = next;
    const currentFilters = ordersFiltersRef.current;
    ordersFilterKeyRef.current = JSON.stringify([
      next,
      currentFilters.search,
      currentFilters.table,
      currentFilters.type,
    ]);
    setTabFilter(next);
  }, []);
  const updateFilters = useCallback((updater: Filters | ((prev: Filters) => Filters)) => {
    const next = typeof updater === 'function' ? updater(ordersFiltersRef.current) : updater;
    ordersFiltersRef.current = next;
    ordersFilterKeyRef.current = JSON.stringify([
      tabFilterRef.current,
      next.search,
      next.table,
      next.type,
    ]);
    setFilters(next);
  }, []);
  const previousOrdersFilterKeyRef = useRef(ordersFilterKey);
  const ordersFetchIdRef = useRef(0);
  const ordersMutationGenerationRef = useRef(0);
  const ordersRefreshInProgressRef = useRef(false);
  const ordersLoadMoreInProgressRef = useRef(false);
  const ordersRefreshPendingRef = useRef(false);
  const ordersRefreshLoadedPagesPendingRef = useRef(false);
  const ordersRefreshTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const hasLoadedOlderOrdersRef = useRef(false);
  const loadedOrdersPageCountRef = useRef(1);
  const [nextOrdersCursor, setNextOrdersCursor] = useState<number | null>(null);
  const [loadingMoreOrders, setLoadingMoreOrders] = useState(false);

  // Consolidated cancel modal state
  const [cancelModal, setCancelModal] = useState<CancelModal | null>(null);
  const [cancellingOrderId, setCancellingOrderId] = useState<number | null>(null);
  const [convertingOrderId, setConvertingOrderId] = useState<number | null>(null);

  // Void (in-progress item) modal state
  const [voidItemModal, setVoidItemModal] = useState<VoidItemModal | null>(null);
  const [priceOverrideTarget, setPriceOverrideTarget] = useState<{
    order: Order;
    item: OrderItem;
  } | null>(null);
  const [editItemTarget, setEditItemTarget] = useState<{ order: Order; item: OrderItem } | null>(
    null,
  );
  const [voidingItem, setVoidingItem] = useState(false);

  // Consolidated discount modal state
  const [discountModal, setDiscountModal] = useState<DiscountModal | null>(null);
  const [discountMode, setDiscountMode] = useState<DiscountMode>('percentage');
  const [discountRequiresApproval, setDiscountRequiresApproval] = useState(false);
  const [discountPin, setDiscountPin] = useState('');
  const [discountApproverId, setDiscountApproverId] = useState<string | null>(null);

  // Manager approver list for privileged write approvals
  const managerApprovers = useManagerApprovers();

  // Print states
  const [generatingBill, setGeneratingBill] = useState<number | null>(null);
  const [printingBillId, setPrintingBillId] = useState<number | null>(null);
  const itemNoteMode = useItemNoteMode();
  const [printingSlipOrderId, setPrintingSlipOrderId] = useState<number | null>(null);
  const [sendingWaOrderId, setSendingWaOrderId] = useState<number | null>(null);
  const [confirmPrintBillId, setConfirmPrintBillId] = useState<number | null>(null);

  // Other states
  const [addItemsOrder, setAddItemsOrder] = useState<Order | null>(null);
  const [printHistory, setPrintHistory] = useState<
    Record<number, { id: number; print_type: string; user_name: string; printed_at: string }[]>
  >({});
  const fetchedBillIdsRef = useRef<Set<number>>(new Set());

  // Add Item modal states
  const [products, setProducts] = useState<Product[]>([]);
  const [productSearch, setProductSearch] = useState('');
  const [selectedItems, setSelectedItems] = useState<
    {
      key: string;
      product: Product;
      variant: ProductVariant | null;
      quantity: number;
      special_instructions: string;
      addons: Addon[];
    }[]
  >([]);
  const [addingItems, setAddingItems] = useState(false);
  const [applyingDiscount, guardDiscount] = usePendingAction();
  const [appendOutcomeUnknown, setAppendOutcomeUnknown] = useState(false);
  const [pendingAppend, setPendingAppend] = useState<AppendAttempt | null>(null);
  const [addonPickerProduct, setAddonPickerProduct] = useState<Product | null>(null);
  const addItemsAttemptRef = useRef<AppendAttempt | null>(null);
  const appendAttemptStorageRef = useRef<AppendAttemptStorage | null>(null);
  const appendRecoveryStartedUsersRef = useRef<Set<string>>(new Set());
  const printedAppendAttemptKeysRef = useRef<Set<string>>(new Set());
  const activeUserId = user?.id == null ? null : String(user.id);
  const currentTenantKey = currentTenant?.id == null ? '__default__' : String(currentTenant.id);
  const currentTenantKeyRef = useRef(currentTenantKey);
  useEffect(() => {
    currentTenantKeyRef.current = currentTenantKey;
  }, [currentTenantKey]);
  const kotSettingsReadyTenantRef = useRef<string | null>(null);
  const kotSettingsPromiseRef = useRef<{
    tenantKey: string;
    promise: Promise<{ kotPrintingEnabled: boolean; autoPrintKot: boolean } | null>;
  } | null>(null);

  const getPrintedAppendKotStorageKey = (userId: string) =>
    `flo.orders.append-kot-printed.${encodeURIComponent(userId)}`;

  const hasPrintedAppendKot = (userId: string | null, idempotencyKey: string): boolean => {
    if (!idempotencyKey) return false;
    const compositeKey = `${userId || ''}:${idempotencyKey}`;
    if (printedAppendAttemptKeysRef.current.has(compositeKey)) return true;
    if (!userId || typeof window === 'undefined') return false;
    try {
      const raw = window.sessionStorage?.getItem(getPrintedAppendKotStorageKey(userId));
      if (!raw) return false;
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) && parsed.includes(idempotencyKey);
    } catch {
      return false;
    }
  };

  const markPrintedAppendKot = (userId: string | null, idempotencyKey: string): void => {
    if (!idempotencyKey) return;
    printedAppendAttemptKeysRef.current.add(`${userId || ''}:${idempotencyKey}`);
    if (!userId || typeof window === 'undefined') return;
    try {
      const storageKey = getPrintedAppendKotStorageKey(userId);
      const raw = window.sessionStorage?.getItem(storageKey);
      const existing = raw ? JSON.parse(raw) : [];
      const list = Array.isArray(existing)
        ? existing.filter((entry): entry is string => typeof entry === 'string')
        : [];
      if (!list.includes(idempotencyKey)) {
        list.push(idempotencyKey);
        window.sessionStorage?.setItem(storageKey, JSON.stringify(list.slice(-64)));
      }
    } catch {
      // Ignore sessionStorage errors; in-memory ref still guards current session
    }
  };

  const printAppendedItemsKotIfEnabled = async (
    data:
      | {
          order?: Order;
          added_items?: OrderItem[];
          idempotent_replay?: boolean;
        }
      | null
      | undefined,
    idempotencyKey: string,
    options: { requireAddedItems?: boolean } = {},
  ): Promise<void> => {
    if (!data?.order) return;
    if (data.idempotent_replay === true) return;
    if (hasPrintedAppendKot(activeUserId, idempotencyKey)) return;
    if (
      options.requireAddedItems &&
      (!Array.isArray(data.added_items) || data.added_items.length === 0)
    ) {
      return;
    }
    if (data.order.release_status === 'scheduled' || data.order.release_status === 'blocked') {
      return;
    }
    const originTenantKey = currentTenantKeyRef.current;
    let settingsReady = kotSettingsReadyTenantRef.current === originTenantKey;
    if (!settingsReady && kotSettingsPromiseRef.current?.tenantKey === originTenantKey) {
      const resolved = await kotSettingsPromiseRef.current.promise;
      settingsReady = resolved !== null && currentTenantKeyRef.current === originTenantKey;
    }
    if (!settingsReady || currentTenantKeyRef.current !== originTenantKey) return;
    const latestPosSettings =
      typeof usePosSettingsStore.getState === 'function'
        ? usePosSettingsStore.getState()
        : { kotPrintingEnabled, autoPrintKot };
    if (!latestPosSettings.kotPrintingEnabled || !latestPosSettings.autoPrintKot) return;

    const kotItems =
      Array.isArray(data.added_items) && data.added_items.length > 0
        ? data.added_items
        : data.order.items;
    markPrintedAppendKot(activeUserId, idempotencyKey);
    try {
      const printWarnings = await printKot(
        { ...data.order, items: kotItems },
        kotItems ? { items: kotItems } : undefined,
      );
      showPrintWarningsToast(printWarnings);
    } catch (printErr) {
      if (!isPrintCancelledOnTenantChangeError(printErr)) {
        toast.error(
          formatKotErrorToast(
            extractPrinterErrorMessage(printErr),
            tPos('kotPrintFailed'),
            extractPrintErrorToastOptions(printErr),
          ),
        );
      }
    }
  };

  const getAppendAttemptStorage = (): AppendAttemptStorage => {
    if (appendAttemptStorageRef.current) return appendAttemptStorageRef.current;
    let browserStorage: AppendAttemptStorage | null = null;
    let sessionStorage: AppendAttemptStorage | null = null;
    try {
      if (typeof window !== 'undefined') browserStorage = window.localStorage;
    } catch {
      browserStorage = null;
    }
    try {
      if (typeof window !== 'undefined') sessionStorage = window.sessionStorage;
    } catch {
      sessionStorage = null;
    }
    appendAttemptStorageRef.current = createSafeAppendAttemptStorage(
      browserStorage,
      sessionStorage,
    );
    return appendAttemptStorageRef.current;
  };

  // Link Customer states
  const [linkCustomerOrderId, setLinkCustomerOrderId] = useState<number | null>(null);
  const [linkCustomerSearch, setLinkCustomerSearch] = useState('');
  const [linkCustomerResults, setLinkCustomerResults] = useState<Customer[]>([]);
  const [linkingCustomer, setLinkingCustomer] = useState(false);
  const [createCustomerOrderId, setCreateCustomerOrderId] = useState<number | null>(null);
  const [createCustomerSearch, setCreateCustomerSearch] = useState('');
  const linkSearchRef = useRef<ReturnType<typeof setTimeout>>(undefined);

  const currency = getCurrencySymbol(
    currentTenant?.currency || '',
    getCountryByCode(currentTenant?.country ?? '')?.locale,
  );
  const unitAdapter = useCurrencyUnitAdapter();
  const normalizedDiscountValue =
    discountModal?.type === 'amount'
      ? normalizeFixedDiscountValue(discountModal.value, unitAdapter.maxDecimals)
      : (discountModal?.value ?? 0);
  const fmt = useFormatCurrency();
  const { withSplitCheck, SplitCheckDialog } = useSplitCheckChoice(fmt);
  const { layout: ordersLayout } = useOrdersLayoutPreference();
  const [selectedOrderId, setSelectedOrderId] = useState<number | null>(null);
  const selectedOrderIdRef = useRef<number | null>(selectedOrderId);
  useDeclareAiPageContext(ordersPageContext(selectedOrderId));
  useEffect(() => {
    selectedOrderIdRef.current = selectedOrderId;
  }, [selectedOrderId]);
  const [selectedOrderSnapshot, setSelectedOrderSnapshot] = useState<Order | null>(null);
  const [selectedOrderNotInCurrentList, setSelectedOrderNotInCurrentList] = useState(false);
  const [selectedOrderMissing, setSelectedOrderMissing] = useState(false);
  const [settledTransition, setSettledTransition] = useState<{
    orderId: number;
    kind: 'completed' | 'cancelled';
    nextOrderId: number | null;
  } | null>(null);
  const carrySelectionOnFilterChangeRef = useRef<{
    orderId: number;
    snapshot: Order | null;
  } | null>(null);
  const [crossTabFallbackState, setCrossTabFallbackState] = useState<{
    filterKey: string;
    orders: Order[];
  } | null>(null);
  const [settledOrdersFilterKey, setSettledOrdersFilterKey] = useState<string | null>(null);
  const trimmedOrdersSearch = filters.search.trim();
  const shouldQueryCrossTabFallback =
    !loading &&
    settledOrdersFilterKey === ordersFilterKey &&
    tabFilter !== 'all' &&
    tabFilter !== 'held' &&
    orders.length === 0 &&
    trimmedOrdersSearch !== '';
  const crossTabFallbackOrders =
    shouldQueryCrossTabFallback && crossTabFallbackState?.filterKey === ordersFilterKey
      ? crossTabFallbackState.orders
      : null;
  const selectedOrderLookupIdRef = useRef(0);
  const selectedOrderLookupInProgressRef = useRef<number | null>(null);
  const canCancelItems = tenantCan(currentTenant, 'orders.item.cancel');
  const canEditItems = tenantCan(currentTenant, 'orders.item.edit');
  const canOverridePrice = tenantCan(currentTenant, 'orders.item.price_override');
  const canRestoreItems = tenantCan(currentTenant, 'orders.item.restore');
  const canRefund = tenantCan(currentTenant, 'refunds.initiate');

  // A tenant that disables discounts has no type left to normalize into, so an
  // open draft dialog is closed once on entry into `none` instead of
  // rescheduling a render-phase update forever.
  const [reconciledDiscountMode, setReconciledDiscountMode] = useState(discountMode);
  if (discountMode !== reconciledDiscountMode) {
    setReconciledDiscountMode(discountMode);
    if (discountMode === 'none') {
      setDiscountModal(null);
      setDiscountPin('');
      setDiscountApproverId(null);
    }
  }

  if (
    discountModal &&
    discountMode !== 'none' &&
    !isDiscountTypeAllowed(discountMode, discountModal.type)
  ) {
    setDiscountModal({
      ...discountModal,
      type: defaultDiscountTypeForMode(discountMode),
      value: 0,
    });
    setDiscountPin('');
  }

  const fetchPrintHistory = async (billId: number) => {
    try {
      const { data } = await api.get(`/bills/${billId}/print-history`);
      setPrintHistory((prev) => ({ ...prev, [billId]: data.prints || [] }));
    } catch {
      // Ignore error
    }
  };

  const invalidateInFlightOrderReads = (orderId?: number | null) => {
    ordersMutationGenerationRef.current++;
    if (
      orderId != null &&
      Number.isFinite(orderId) &&
      selectedOrderLookupInProgressRef.current === orderId
    ) {
      selectedOrderLookupIdRef.current++;
      selectedOrderLookupInProgressRef.current = null;
      redispatchedRefreshSelectedOrderRef.current = null;
    }
  };

  const reconcileSettledTransition = (refreshedOrder: Order) => {
    const stillHasPayableBills = getOrderBills(refreshedOrder).some(isBillPayableForCheckout);
    setSettledTransition((prev) => {
      if (!prev || prev.orderId !== refreshedOrder.id) return prev;
      if (
        prev.kind === 'completed' &&
        (stillHasPayableBills || refreshedOrder.status !== 'completed')
      ) {
        return null;
      }
      if (prev.kind === 'cancelled' && refreshedOrder.status !== 'cancelled') {
        return null;
      }
      return prev;
    });
  };

  const redispatchedRefreshSelectedOrderRef = useRef<Promise<boolean> | null>(null);
  const refreshSelectedOrder = (orderId: number): Promise<boolean> => {
    if (selectedOrderLookupInProgressRef.current === orderId) {
      return redispatchedRefreshSelectedOrderRef.current ?? Promise.resolve(false);
    }
    const lookupId = ++selectedOrderLookupIdRef.current;
    const lookupFilterKey = ordersFilterKeyRef.current;
    const lookupMutationGeneration = ordersMutationGenerationRef.current;
    selectedOrderLookupInProgressRef.current = orderId;
    const request: Promise<boolean> = api
      .get(`/orders/${orderId}`)
      .then(({ data }) => {
        if (
          lookupId !== selectedOrderLookupIdRef.current ||
          selectedOrderIdRef.current !== orderId ||
          ordersFilterKeyRef.current !== lookupFilterKey ||
          lookupMutationGeneration !== ordersMutationGenerationRef.current
        )
          return false;
        selectedOrderLookupIdRef.current++;
        selectedOrderLookupInProgressRef.current = null;
        const refreshedOrder = (data.order as Order | null | undefined) || null;
        setSelectedOrderSnapshot(refreshedOrder);
        setSelectedOrderMissing(!refreshedOrder);
        setSelectedOrderNotInCurrentList(Boolean(refreshedOrder));
        if (refreshedOrder) {
          reconcileSettledTransition(refreshedOrder);
        }
        for (const bill of refreshedOrder ? getOrderBills(refreshedOrder) : []) {
          if (!fetchedBillIdsRef.current.has(bill.id)) {
            fetchedBillIdsRef.current.add(bill.id);
            fetchPrintHistory(bill.id);
          }
        }
        return Boolean(refreshedOrder);
      })
      .catch((error) => {
        if (
          lookupId !== selectedOrderLookupIdRef.current ||
          selectedOrderIdRef.current !== orderId ||
          ordersFilterKeyRef.current !== lookupFilterKey ||
          lookupMutationGeneration !== ordersMutationGenerationRef.current
        )
          return false;
        if ((error as { response?: { status?: number } })?.response?.status === 404) {
          setSelectedOrderSnapshot(null);
          setSelectedOrderMissing(true);
          setSelectedOrderNotInCurrentList(false);
        }
        return false;
      })
      .finally(() => {
        if (selectedOrderLookupIdRef.current === lookupId) {
          selectedOrderLookupInProgressRef.current = null;
        }
        if (redispatchedRefreshSelectedOrderRef.current === request) {
          redispatchedRefreshSelectedOrderRef.current = null;
        }
      });
    redispatchedRefreshSelectedOrderRef.current = request;
    return request;
  };

  const fetchOrders = async (
    cursor?: number,
    {
      rateLimitedRefresh = false,
      refreshLoadedPages = false,
    }: { rateLimitedRefresh?: boolean; refreshLoadedPages?: boolean } = {},
  ): Promise<boolean> => {
    const currentTab = tabFilterRef.current;
    if (currentTab === 'held') return false;
    if (
      cursor === undefined &&
      (ordersLoadMoreInProgressRef.current || ordersRefreshInProgressRef.current)
    ) {
      ordersRefreshPendingRef.current = true;
      ordersRefreshLoadedPagesPendingRef.current ||= refreshLoadedPages;
      return false;
    }
    if (
      cursor !== undefined &&
      (ordersRefreshInProgressRef.current || ordersLoadMoreInProgressRef.current)
    )
      return false;
    if (cursor === undefined && rateLimitedRefresh) {
      if (ordersRefreshTimerRef.current !== null) {
        ordersRefreshPendingRef.current = true;
        ordersRefreshLoadedPagesPendingRef.current ||= refreshLoadedPages;
        return false;
      }
      ordersRefreshTimerRef.current = setTimeout(() => {
        ordersRefreshTimerRef.current = null;
        if (!ordersRefreshPendingRef.current) return;
        ordersRefreshPendingRef.current = false;
        const shouldRefreshLoadedPages = ordersRefreshLoadedPagesPendingRef.current;
        ordersRefreshLoadedPagesPendingRef.current = false;
        fetchOrders(undefined, {
          rateLimitedRefresh: true,
          refreshLoadedPages: shouldRefreshLoadedPages,
        });
      }, 1000);
    } else if (cursor === undefined) {
      ordersRefreshPendingRef.current = false;
    }
    const fetchId = ++ordersFetchIdRef.current;
    const requestFilterKey = ordersFilterKeyRef.current;
    const requestMutationGeneration = ordersMutationGenerationRef.current;
    setLoadingMoreOrders(true);
    if (cursor === undefined) {
      ordersRefreshInProgressRef.current = true;
    } else {
      ordersLoadMoreInProgressRef.current = true;
    }
    try {
      const currentFilters = ordersFiltersRef.current;
      const search = currentFilters.search.trim();
      const requestParams = {
        per_page: ORDERS_PAGE_SIZE,
        ...buildTabQueryParams(currentTab),
        ...(search ? { search } : {}),
        ...(currentFilters.table ? { table_id: currentFilters.table } : {}),
        ...(currentFilters.type ? { type: currentFilters.type } : {}),
      };
      const orders: Order[] = [];
      let nextCursor: number | null = null;
      if (refreshLoadedPages) {
        const refreshed = await fetchLoadedOrderPages(async (pageCursor) => {
          const { data } = await api.get('/orders', {
            params: {
              ...requestParams,
              ...(pageCursor !== undefined ? { before_id: pageCursor } : {}),
            },
          });
          if (
            fetchId !== ordersFetchIdRef.current ||
            requestFilterKey !== ordersFilterKeyRef.current ||
            requestMutationGeneration !== ordersMutationGenerationRef.current
          )
            return { orders: [], nextCursor: null };
          return { orders: (data.orders || []) as Order[], nextCursor: data.nextCursor ?? null };
        }, loadedOrdersPageCountRef.current);
        orders.push(...refreshed.orders);
        nextCursor = refreshed.nextCursor;
      } else {
        const { data } = await api.get('/orders', {
          params: {
            ...requestParams,
            ...(cursor !== undefined ? { before_id: cursor } : {}),
          },
        });
        if (
          fetchId !== ordersFetchIdRef.current ||
          requestFilterKey !== ordersFilterKeyRef.current ||
          requestMutationGeneration !== ordersMutationGenerationRef.current
        )
          return false;
        orders.push(...(data.orders || []));
        nextCursor = data.nextCursor ?? null;
      }
      if (
        fetchId !== ordersFetchIdRef.current ||
        requestFilterKey !== ordersFilterKeyRef.current ||
        requestMutationGeneration !== ordersMutationGenerationRef.current
      )
        return false;
      const selectedId = selectedOrderIdRef.current;
      if (selectedId !== null) {
        const refreshedSelection = orders.find((order) => order.id === selectedId);
        if (refreshedSelection) {
          selectedOrderLookupIdRef.current++;
          selectedOrderLookupInProgressRef.current = null;
          setSelectedOrderSnapshot(refreshedSelection);
          setSelectedOrderNotInCurrentList(false);
          setSelectedOrderMissing(false);
          reconcileSettledTransition(refreshedSelection);
        } else if (
          cursor === undefined &&
          (refreshLoadedPages || !hasLoadedOlderOrdersRef.current)
        ) {
          setSelectedOrderNotInCurrentList(true);
          setSelectedOrderMissing(false);
          refreshSelectedOrder(selectedId);
        }
      }
      if (refreshLoadedPages) {
        setOrders(orders);
        loadedOrdersPageCountRef.current = Math.max(1, Math.ceil(orders.length / ORDERS_PAGE_SIZE));
        hasLoadedOlderOrdersRef.current = orders.length > ORDERS_PAGE_SIZE;
        setNextOrdersCursor(nextCursor);
      } else if (cursor === undefined) {
        if (hasLoadedOlderOrdersRef.current) {
          const refreshedOrderIds = new Set(orders.map((order) => order.id));
          setOrders((prev) => [
            ...orders,
            ...prev.filter((order) => !refreshedOrderIds.has(order.id)),
          ]);
        } else {
          setOrders(orders);
          setNextOrdersCursor(nextCursor);
          loadedOrdersPageCountRef.current = 1;
        }
      } else {
        setOrders((prev) => [...prev, ...orders]);
        if (orders.length > 0) {
          hasLoadedOlderOrdersRef.current = true;
          loadedOrdersPageCountRef.current++;
        }
        setNextOrdersCursor(nextCursor);
      }
      if (cursor === undefined) {
        setSettledOrdersFilterKey(requestFilterKey);
      }
      // Fetch print history only for bills we haven't fetched yet
      orders.forEach((order: Order) => {
        if (order.bill?.id && !fetchedBillIdsRef.current.has(order.bill.id)) {
          fetchedBillIdsRef.current.add(order.bill.id);
          fetchPrintHistory(order.bill.id);
        }
      });
      return true;
    } catch {
      if (
        fetchId === ordersFetchIdRef.current &&
        requestFilterKey === ordersFilterKeyRef.current &&
        requestMutationGeneration === ordersMutationGenerationRef.current
      )
        toast.error(tOrders('loadOrdersFailed'));
      return false;
    } finally {
      if (fetchId === ordersFetchIdRef.current && requestFilterKey === ordersFilterKeyRef.current) {
        if (cursor === undefined) {
          ordersRefreshInProgressRef.current = false;
          setLoading(false);
        } else {
          ordersLoadMoreInProgressRef.current = false;
        }
        setLoadingMoreOrders(false);
        if (ordersRefreshPendingRef.current && ordersRefreshTimerRef.current === null) {
          ordersRefreshPendingRef.current = false;
          const shouldRefreshLoadedPages = ordersRefreshLoadedPagesPendingRef.current;
          ordersRefreshLoadedPagesPendingRef.current = false;
          fetchOrders(undefined, {
            rateLimitedRefresh: true,
            refreshLoadedPages: shouldRefreshLoadedPages,
          });
        }
      }
    }
  };

  // After a saved item edit resolves (or is definitively rejected), reload the
  // loaded pages plus the selected snapshot; false means callers show a refresh
  // failure instead of assuming the visible data matches the server.
  const handleItemEditResolved = async (orderId: number): Promise<boolean> => {
    // Undoing a split moves print records onto the kept bill, so read this order's again.
    const known = [selectedOrderSnapshot, ...orders].find((o) => o?.id === orderId);
    if (known) getOrderBills(known).forEach((b) => fetchedBillIdsRef.current.delete(b.id));
    const listRefreshed = await fetchOrders(undefined, { refreshLoadedPages: true });
    const selectedId = selectedOrderIdRef.current;
    if (selectedId === orderId) {
      const detailRefreshed = await refreshSelectedOrder(orderId);
      return Boolean(listRefreshed) && detailRefreshed;
    }
    return Boolean(listRefreshed);
  };

  useEffect(() => {
    if (previousOrdersFilterKeyRef.current === ordersFilterKey) return;
    previousOrdersFilterKeyRef.current = ordersFilterKey;
    ordersFetchIdRef.current++;
    ordersRefreshInProgressRef.current = false;
    ordersLoadMoreInProgressRef.current = false;
    ordersRefreshPendingRef.current = false;
    ordersRefreshLoadedPagesPendingRef.current = false;
    hasLoadedOlderOrdersRef.current = false;
    loadedOrdersPageCountRef.current = 1;
    const carried = carrySelectionOnFilterChangeRef.current;
    carrySelectionOnFilterChangeRef.current = null;
    selectedOrderIdRef.current = carried ? carried.orderId : null;
    selectedOrderLookupIdRef.current++;
    selectedOrderLookupInProgressRef.current = null;
    setSettledTransition(null);
    setCrossTabFallbackState(null);
    setSettledOrdersFilterKey(null);
    setSelectedOrderId(carried ? carried.orderId : null);
    setSelectedOrderSnapshot(carried ? carried.snapshot : null);
    setSelectedOrderNotInCurrentList(false);
    setSelectedOrderMissing(false);
    setOrders([]);
    setNextOrdersCursor(null);
    setLoading(tabFilter !== 'held');
    setLoadingMoreOrders(false);
    if (tabFilter === 'held') return;
    const timeout = setTimeout(() => fetchOrders(), 300);
    return () => clearTimeout(timeout);
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [ordersFilterKey]);

  useEffect(() => {
    if (!shouldQueryCrossTabFallback) {
      return;
    }
    let cancelled = false;
    api
      .get('/orders', {
        params: {
          view: 'all',
          per_page: 5,
          search: trimmedOrdersSearch,
        },
      })
      .then(({ data }) => {
        if (!cancelled) {
          setCrossTabFallbackState({
            filterKey: ordersFilterKey,
            orders: Array.isArray(data?.orders) ? data.orders : [],
          });
        }
      })
      .catch(() => {
        if (!cancelled) {
          setCrossTabFallbackState(null);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [shouldQueryCrossTabFallback, trimmedOrdersSearch, ordersFilterKey]);

  useEffect(() => {
    if (!activeUserId || appendRecoveryStartedUsersRef.current.has(activeUserId)) return;
    let pendingAttempt: AppendAttempt | null = null;
    try {
      pendingAttempt = readAppendAttempt(getAppendAttemptStorage(), { userId: activeUserId });
    } catch {
      return;
    }
    if (!pendingAttempt) return;
    pendingAttempt.operationId ||= createOperationReference() || undefined;
    appendRecoveryStartedUsersRef.current.add(activeUserId);
    addItemsAttemptRef.current = pendingAttempt;
    postAppendAttempt(pendingAttempt)
      .then(async (recoveryRes) => {
        const cleared = clearAppendAttempt(getAppendAttemptStorage(), pendingAttempt!);
        if (addItemsAttemptRef.current?.idempotencyKey !== pendingAttempt!.idempotencyKey) return;
        addItemsAttemptRef.current = null;
        setAppendOutcomeUnknown(false);
        toast.success(
          cleared
            ? tOrders('itemsAdded', { count: pendingAttempt!.items.length })
            : `${tOrders('itemsAdded', { count: pendingAttempt!.items.length })} ${tPos('appendCompleteCleanupFailed')}`,
        );
        if (!cleared && pendingAttempt!.operationId)
          void captureClientOperationFailure({
            operation: 'order.append',
            phase: 'retry_cleanup',
            correlationId: pendingAttempt!.operationId,
          });
        if (
          recoveryRes?.data?.idempotent_replay !== true &&
          Array.isArray(recoveryRes?.data?.added_items) &&
          recoveryRes.data.added_items.length > 0
        ) {
          await printAppendedItemsKotIfEnabled(recoveryRes.data, pendingAttempt!.idempotencyKey, {
            requireAddedItems: true,
          });
        }
        fetchOrders(undefined, { refreshLoadedPages: true });
      })
      .catch((error) => {
        const failure = classifyOrderRequestFailure(error, {
          operation: 'order.append',
          correlationId: pendingAttempt!.operationId || '',
        });
        const needsCheck = getSplitCheckOptions(error) !== null;
        if (failure.trusted && failure.outcome === 'not_applied' && !needsCheck) {
          const cleared = clearAppendAttempt(getAppendAttemptStorage(), pendingAttempt!);
          if (cleared) addItemsAttemptRef.current = null;
          setAppendOutcomeUnknown(!cleared);
          toast.error(
            `${appendRefusalReason(error, pendingAttempt!, tPos) ?? tPos('operationNotSaved')} ${tPos('operationCorrectAndRetry')}`,
          );
        } else {
          setAppendOutcomeUnknown(true);
          setPendingAppend(findPendingAppend(getAppendAttemptStorage(), pendingAttempt!));
          if (needsCheck) return;
          toast.error(
            failure.trusted && failure.outcome === 'applied'
              ? `${tPos('operationMayHaveCompleted')} ${tPos('appendCompleteCheckOrders')}`
              : `${tPos('appendOutcomeUnknown')} ${tPos('appendCompleteCheckOrders')}`,
          );
        }
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeUserId]);

  useEffect(() => {
    api
      .get('/settings/kds_enabled')
      .then((res) => {
        const value = res.data?.setting?.value;
        setKdsEnabled(value === 'true' ? true : value === 'false' ? false : null);
      })
      .catch(() => setKdsEnabled(null));
  }, []);

  // Live KDS push while the feature is on. The 10-second polling interval in
  // the effect below is the fallback when the socket is unavailable.
  useEffect(() => {
    if (kdsEnabled !== true) return;
    let active = true;
    let ws: globalThis.WebSocket | null = null;
    let reconnectTimeout: NodeJS.Timeout | null = null;

    const connectWS = () => {
      const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const wsUrl = `${protocol}//${window.location.host}/kds`;

      try {
        ws = new WebSocket(wsUrl);

        ws.onopen = () => {
          const token = localStorage.getItem('token');
          if (token) {
            ws?.send(JSON.stringify({ type: 'auth', token }));
          }
        };

        ws.onmessage = (event) => {
          try {
            const data = JSON.parse(event.data);
            if (
              data.type === 'order_updated' ||
              data.type === 'orders' ||
              data.type === 'initial_data'
            ) {
              // Another terminal just changed an order this page has loaded, so
              // the already-visible pages are refreshed, not only page one.
              fetchOrders(undefined, { rateLimitedRefresh: true, refreshLoadedPages: true });
            }
          } catch {
            // Ignore parse errors
          }
        };

        ws.onclose = (event) => {
          if (/kds is disabled/i.test(event.reason)) {
            setKdsEnabled(false);
            return;
          }
          reconnectTimeout = setTimeout(() => {
            api
              .get('/settings/kds_enabled')
              .then(({ data }) => {
                if (!active) return;
                const value = data?.setting?.value;
                if (value === 'true') connectWS();
                else setKdsEnabled(value === 'false' ? false : null);
              })
              .catch(() => {
                if (active) setKdsEnabled(null);
              });
          }, 3000);
        };

        ws.onerror = () => {
          ws?.close();
        };
      } catch {
        // WS not supported
      }
    };

    connectWS();

    return () => {
      active = false;
      if (reconnectTimeout) clearTimeout(reconnectTimeout);
      if (ws) {
        ws.onclose = null;
        ws.close();
      }
    };

    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [kdsEnabled]);

  useEffect(() => {
    const interval = setInterval(() => setNow(Date.now()), 30000);
    return () => clearInterval(interval);
  }, []);

  useEffect(() => {
    let cancelled = false;
    kotSettingsReadyTenantRef.current = null;
    const promise = Promise.all([
      api.get('/settings/kot_printing_enabled'),
      api.get('/settings/auto_print_kot'),
    ])
      .then(([kotEnabledRes, autoKotRes]) => {
        const enabled = kotEnabledRes.data?.setting?.value !== 'false';
        const autoSetting = autoKotRes.data?.setting;
        const auto =
          autoSetting?.updated_at != null &&
          (autoSetting.value === 'true' || autoSetting.value === 'false')
            ? autoSetting.value === 'true'
            : false;
        if (cancelled || currentTenantKeyRef.current !== currentTenantKey) return null;
        setKotPrintingEnabled?.(enabled);
        setAutoPrintKot?.(auto);
        kotSettingsReadyTenantRef.current = currentTenantKey;
        return { kotPrintingEnabled: enabled, autoPrintKot: auto };
      })
      .catch(() => {
        if (!cancelled && currentTenantKeyRef.current === currentTenantKey) {
          setKotPrintingEnabled?.(false);
          setAutoPrintKot?.(false);
        }
        return null;
      });
    kotSettingsPromiseRef.current = { tenantKey: currentTenantKey, promise };
    return () => {
      cancelled = true;
    };
  }, [currentTenantKey, setKotPrintingEnabled, setAutoPrintKot]);

  useEffect(() => {
    const initPage = async () => {
      let isTablesRequired = true;
      try {
        const { data } = await api.get('/settings/business');
        isTablesRequired = typeof data.tables_required === 'boolean' ? data.tables_required : true;
        setTablesRequired(isTablesRequired);
      } catch {
        // Ignore and fallback to default (true)
      }

      fetchOrders();

      if (isTablesRequired) {
        heldOrdersStore.fetchHeldOrders();
        api
          .get('/tables')
          .then((res) => setTables(res.data.tables || []))
          .catch(() => {});
      }

      api
        .get('/settings/discount')
        .then((res) => {
          setDiscountMode(normalizeDiscountMode(res.data.discount_mode));
          setDiscountRequiresApproval(!!res.data.discount_requires_approval);
        })
        .catch(() => {});
    };

    initPage();

    // 10-second backup polling interval (WebSocket handles real-time updates).
    // It is also the only trigger when the socket is unavailable, so it carries
    // the same loaded-page refresh as the live push.
    const interval = setInterval(
      () => fetchOrders(undefined, { rateLimitedRefresh: true, refreshLoadedPages: true }),
      10000,
    );

    return () => {
      clearInterval(interval);
      if (ordersRefreshTimerRef.current !== null) clearTimeout(ordersRefreshTimerRef.current);
      ordersRefreshTimerRef.current = null;
      ordersRefreshPendingRef.current = false;
      ordersRefreshLoadedPagesPendingRef.current = false;
    };

    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [setTablesRequired]);

  useEffect(() => {
    if (!filters.table || tables.length > 0) return;
    api
      .get('/tables')
      .then((res) => setTables(res.data.tables || []))
      .catch(() => {});
  }, [filters.table, tables.length]);
  const handleCreateNewOrderForCustomer = async (order: Order) => {
    if (!order.customer) return;

    // Check for active POS cart items to avoid accidental loss of progress
    if (cartStore.items.length > 0) {
      const proceed = await confirm(tOrders('cartClearConfirm'));
      if (!proceed) return;
    }

    cartStore.clearCart();
    cartStore.setCustomer(order.customer);

    const posOrderType =
      order.type === 'dine_in' || order.type === 'takeaway' || order.type === 'delivery'
        ? order.type
        : 'takeaway';
    cartStore.setOrderType(posOrderType);

    if (posOrderType === 'dine_in' && order.table_id) {
      cartStore.setTableId(order.table_id);
    }

    if (posOrderType === 'delivery' && order.customer.address) {
      cartStore.setDeliveryAddress(order.customer.address);
    }

    router.push('/pos');
    toast.success(tOrders('newOrderStarted', { name: order.customer.name }));
  };

  const searchCustomersForLink = (query: string) => {
    clearTimeout(linkSearchRef.current);
    if (query.length < 2) {
      setLinkCustomerResults([]);
      return;
    }
    linkSearchRef.current = setTimeout(async () => {
      try {
        const { data } = await api.get(`/customers-search?q=${encodeURIComponent(query)}`);
        setLinkCustomerResults(Array.isArray(data) ? data : data.customers || []);
      } catch {
        setLinkCustomerResults([]);
      }
    }, 300);
  };

  const handleLinkCustomer = async (orderId: number, customerId: string) => {
    setLinkingCustomer(true);
    try {
      await api.patch(`/orders/${orderId}/customer`, { customer_id: customerId });
      toast.success(tOrders('customerLinked'));
      setLinkCustomerOrderId(null);
      setLinkCustomerSearch('');
      setLinkCustomerResults([]);
      fetchOrders(undefined, { refreshLoadedPages: true });
    } catch (error) {
      if (isScheduledEditLockedError(error)) {
        toast.error(tPos('scheduledEditLockedPaid'));
        setLinkCustomerOrderId(null);
        fetchOrders(undefined, { refreshLoadedPages: true });
      } else {
        toast.error(tOrders('linkCustomerFailed'));
      }
    } finally {
      setLinkingCustomer(false);
    }
  };

  const selectedOrder =
    selectedOrderId == null
      ? undefined
      : selectedOrderSnapshot?.id === selectedOrderId
        ? selectedOrderSnapshot
        : undefined;
  const handleSelectOrder = (orderId: number) => {
    selectedOrderLookupIdRef.current++;
    selectedOrderLookupInProgressRef.current = null;
    selectedOrderIdRef.current = orderId;
    setSettledTransition(null);
    setSelectedOrderId(orderId);
    setSelectedOrderSnapshot(orders.find((order) => order.id === orderId) ?? null);
    setSelectedOrderNotInCurrentList(false);
    setSelectedOrderMissing(false);
  };

  const handleBackFromOrder = () => {
    selectedOrderLookupIdRef.current++;
    selectedOrderLookupInProgressRef.current = null;
    selectedOrderIdRef.current = null;
    setSettledTransition(null);
    setSelectedOrderId(null);
    setSelectedOrderSnapshot(null);
    setSelectedOrderNotInCurrentList(false);
    setSelectedOrderMissing(false);
  };

  const handleAdvanceAfterSettle = () => {
    const currentId = selectedOrderIdRef.current;
    const targetId =
      (settledTransition?.nextOrderId != null &&
      orders.some((o) => o.id === settledTransition.nextOrderId)
        ? settledTransition.nextOrderId
        : undefined) ??
      orders.find((o) => o.id !== currentId)?.id ??
      null;
    setSettledTransition(null);
    if (targetId !== null) {
      handleSelectOrder(targetId);
    } else {
      handleBackFromOrder();
    }
  };

  const handleViewInCompleted = () => {
    carrySelectionOnFilterChangeRef.current = selectedOrder
      ? { orderId: selectedOrder.id, snapshot: selectedOrder }
      : null;
    setSettledTransition(null);
    updateTabFilter('completed');
  };

  const handleShowMatchesInAll = () => {
    carrySelectionOnFilterChangeRef.current =
      ordersLayout === 'split' && crossTabFallbackOrders?.length === 1
        ? { orderId: crossTabFallbackOrders[0].id, snapshot: crossTabFallbackOrders[0] }
        : null;
    updateFilters((prev) =>
      prev.type === '' && prev.table === '' ? prev : { ...prev, type: '', table: '' },
    );
    updateTabFilter('all');
  };

  const syncOrderBillInState = (orderId: number, billToSync: Bill) => {
    const applyBillToOrder = (order: Order): Order => {
      if (order.id !== orderId) return order;
      const updatedBills = order.bills?.some((candidate) => candidate.id === billToSync.id)
        ? order.bills.map((candidate) => (candidate.id === billToSync.id ? billToSync : candidate))
        : order.bills;
      return {
        ...order,
        bill: !order.bill || order.bill.id === billToSync.id ? billToSync : order.bill,
        ...(updatedBills ? { bills: updatedBills } : {}),
      };
    };
    setOrders((prev) => prev.map(applyBillToOrder));
    if (selectedOrderIdRef.current === orderId) {
      setSelectedOrderSnapshot((prev) => (prev ? applyBillToOrder(prev) : prev));
    }
  };

  const handleCheckout = async (orderId: number) => {
    setGeneratingBill(orderId);
    const operationId = createOperationReference();
    try {
      const { data } = await api.post(
        '/bills/generate',
        { order_id: orderId },
        { headers: operationHeaders(operationId) },
      );
      const generatedBill = data.bill as Bill;
      syncOrderBillInState(orderId, generatedBill);
      setPaymentBill(generatedBill);
    } catch (error) {
      const failure = classifyOrderRequestFailure(error, {
        operation: 'bill.generate',
        correlationId: operationId || '',
      });
      toast.error(
        failure.trusted && failure.outcome === 'not_applied'
          ? `${tPos('operationNotSaved')} ${tPos('operationNotSavedNextStep')}`
          : failure.trusted && failure.outcome === 'applied'
            ? `${tPos('operationMayHaveCompleted')} ${tPos('operationCheckBeforeRetry')}`
            : `${tPos('billOutcomeUnknown')} ${tPos('operationCheckBeforeRetry')}`,
      );
      fetchOrders(undefined, { refreshLoadedPages: true });
    } finally {
      setGeneratingBill(null);
    }
  };

  const handlePayBill = async (billToPay: Bill) => {
    try {
      const { data } = await api.get(`/bills/${billToPay.id}`);
      if (data?.bill) {
        setPaymentBill(preferChildScopedBill(data.bill as Bill, billToPay.order));
        return;
      }
    } catch {
      // Fallback to existing bill if fetch fails
    }
    setPaymentBill(billToPay);
  };

  const handlePaymentComplete = async () => {
    const bill = paymentBill; // capture before clearing state
    const paidOrderId = bill?.order_id != null ? Number(bill.order_id) : null;
    setPaymentBill(null);
    invalidateInFlightOrderReads(paidOrderId);
    if (bill && paidOrderId !== null && Number.isFinite(paidOrderId)) {
      syncOrderBillInState(paidOrderId, {
        ...bill,
        payment_status: 'paid',
        balance: 0,
        paid_amount: bill.total,
      });
    }
    const candidateOrders = selectedOrderSnapshot ? [selectedOrderSnapshot, ...orders] : orders;
    const paidOrderRecord =
      paidOrderId !== null && Number.isFinite(paidOrderId)
        ? candidateOrders.find((o) => o.id === paidOrderId)
        : undefined;
    const hasRemainingPayableBills = paidOrderRecord
      ? getOrderBills(paidOrderRecord).some(
          (candidate) => candidate.id !== bill?.id && isBillPayableForCheckout(candidate),
        )
      : false;
    if (
      !hasRemainingPayableBills &&
      ordersLayout === 'split' &&
      paidOrderId !== null &&
      Number.isFinite(paidOrderId) &&
      selectedOrderIdRef.current === paidOrderId
    ) {
      const nextOrderId = computeNextListOrderId(orders, paidOrderId);
      setSettledTransition({ orderId: paidOrderId, kind: 'completed', nextOrderId });
    }
    void fetchOrders(undefined, { refreshLoadedPages: true });
    if (
      paidOrderId !== null &&
      Number.isFinite(paidOrderId) &&
      selectedOrderIdRef.current === paidOrderId
    ) {
      void refreshSelectedOrder(paidOrderId);
    }
    if (bill?.id) {
      fetchedBillIdsRef.current.add(bill.id);
      void fetchPrintHistory(bill.id);
    }

    if (bill && autoPrintBill) {
      const tenantIdAtStart = currentTenant?.id ?? null;
      try {
        const fallbackOrder = candidateOrders.find(
          (o) => o.bill?.id === bill.id || o.bills?.some((b) => b.id === bill.id),
        );
        const { data } = await api.get(`/bills/${bill.id}`);
        if ((useAuthStore.getState().currentTenant?.id ?? null) !== tenantIdAtStart) {
          return;
        }
        const fetchedBill = data.bill as Bill;
        if (paidOrderId !== null && Number.isFinite(paidOrderId)) {
          syncOrderBillInState(paidOrderId, fetchedBill);
        }
        const latestBill = preferChildScopedBill(fetchedBill, fallbackOrder);
        const printWarnings = await printBill(
          latestBill,
          {
            business_name: currentTenant?.business_name || tCommon('businessNameFallback'),
            currency: currentTenant?.currency || '',
            country: currentTenant?.country || '',
            timezone: currentTenant?.timezone || '',
            currency_display: currentTenant?.currency_display,
            number_digits: currentTenant?.number_digits,
            calendar: currentTenant?.calendar,
          },
          { isReprint: false },
        );
        showPrintWarningsToast(printWarnings);
        try {
          await api.post(`/bills/${bill.id}/print`, { print_type: 'receipt' });
        } catch {
          /* best-effort history tracking */
        }
      } catch (err) {
        if (isPrintCancelledOnTenantChangeError(err)) return;
        const msg = extractPrinterErrorMessage(err);
        toast.error(
          `${tPos('saleCompletePrintFailed')} ${tPos('saleCompleteReprintNextStep')} ${formatReceiptErrorToast(msg, tOrders('receiptPrintFailedHint'), extractPrintErrorToastOptions(err))}`,
        );
      }
    }
  };

  const reservePrintWindowForModal = () => {
    const printer = usePrinterStore.getState?.();
    if (!printer) return undefined;
    const expectedBrowserPrint =
      printer.printMethod === 'browser' ||
      (printer.printMethod === 'escpos' &&
        !printer.hardwarePrinter &&
        !printerService.isConnected &&
        printer.status !== 'connecting');
    return expectedBrowserPrint ? printerService.reserveBrowserPrintWindow() : undefined;
  };

  const handlePrint = async (
    billId: number,
    options?: { fallbackBill?: Bill; reservedWindow?: Window | null },
  ) => {
    const reservedWindow = options?.reservedWindow;
    let windowTransferred = false;
    const candidateOrders = selectedOrderSnapshot ? [selectedOrderSnapshot, ...orders] : orders;
    const order = candidateOrders.find(
      (o) => o.bill?.id === billId || o.bills?.some((b) => b.id === billId),
    );
    const isReprint = (printHistory[billId]?.length ?? 0) > 0;
    const startTenant = useAuthStore.getState().currentTenant ?? currentTenant;
    const tenantIdAtStart = startTenant?.id ?? null;
    setPrintingBillId(billId);
    try {
      let rawBill: Bill | undefined;
      try {
        const { data } = await api.get(`/bills/${billId}`);
        rawBill = (data?.bill as Bill | undefined) ?? options?.fallbackBill;
      } catch (err) {
        if ((useAuthStore.getState().currentTenant?.id ?? null) !== tenantIdAtStart) {
          return;
        }
        if (!options?.fallbackBill) {
          const status = (err as { response?: { status?: number } })?.response?.status;
          if (status === 404) {
            toast.error(tOrders('billNotFound'));
            return;
          }
          throw err;
        }
        rawBill = options.fallbackBill;
      }
      if ((useAuthStore.getState().currentTenant?.id ?? null) !== tenantIdAtStart) {
        return;
      }
      if (!rawBill) {
        toast.error(tOrders('billNotFound'));
        return;
      }
      const latestBill = preferChildScopedBill(rawBill, order ?? options?.fallbackBill?.order);
      windowTransferred = true;
      // Actually attempt the print first — only log/report success if the printer accepted the job,
      // otherwise a disconnected printer would silently report "success" (it was only logging before).
      const printWarnings = await printBill(
        latestBill,
        {
          business_name: startTenant?.business_name || tCommon('businessNameFallback'),
          currency: startTenant?.currency || '',
          country: startTenant?.country || '',
          timezone: startTenant?.timezone || '',
          currency_display: startTenant?.currency_display,
          number_digits: startTenant?.number_digits,
          calendar: startTenant?.calendar,
        },
        { isReprint },
        reservedWindow,
      );
      if ((useAuthStore.getState().currentTenant?.id ?? null) !== tenantIdAtStart) {
        return;
      }
      toast.success(isReprint ? tOrders('printReceiptReprint') : tOrders('printReceipt'));
      showPrintWarningsToast(printWarnings);
      try {
        await api.post(`/bills/${billId}/print`, { print_type: isReprint ? 'reprint' : 'receipt' });
        fetchPrintHistory(billId);
      } catch {
        /* best-effort history tracking */
      }
    } catch (err) {
      if (isPrintCancelledOnTenantChangeError(err)) return;
      const detail = extractPrinterErrorMessage(err);
      toast.error(
        formatReceiptErrorToast(
          detail,
          tOrders('printReceiptFailed'),
          extractPrintErrorToastOptions(err),
        ),
      );
    } finally {
      if (!windowTransferred && reservedWindow && !reservedWindow.closed) {
        reservedWindow.close();
      }
      setPrintingBillId(null);
      setConfirmPrintBillId(null);
    }
  };

  const handlePrintOrder = async (order: Order) => {
    if (order.bill?.id) {
      setConfirmPrintBillId(order.bill.id);
      return;
    }
    setGeneratingBill(order.id);
    const operationId = createOperationReference();
    try {
      const { data } = await api.post(
        '/bills/generate',
        { order_id: order.id },
        { headers: operationHeaders(operationId) },
      );
      const bill = data.bill as Bill;
      syncOrderBillInState(order.id, bill);
      await fetchOrders(undefined, { refreshLoadedPages: true });
      setConfirmPrintBillId(bill.id);
    } catch (error) {
      const failure = classifyOrderRequestFailure(error, {
        operation: 'bill.generate',
        correlationId: operationId || '',
      });
      toast.error(
        failure.trusted && failure.outcome === 'not_applied'
          ? `${tPos('operationNotSaved')} ${tPos('operationNotSavedNextStep')}`
          : failure.trusted && failure.outcome === 'applied'
            ? `${tPos('operationMayHaveCompleted')} ${tPos('operationCheckBeforeRetry')}`
            : `${tPos('billOutcomeUnknown')} ${tPos('operationCheckBeforeRetry')}`,
      );
      fetchOrders(undefined, { refreshLoadedPages: true });
    } finally {
      setGeneratingBill(null);
    }
  };

  const handlePrintDeliverySlip = async (order: Order) => {
    const customer = order.customer;
    const phone = customer?.phone
      ? customer.country_code && !customer.phone.startsWith(customer.country_code)
        ? `${customer.country_code} ${customer.phone}`
        : customer.phone
      : '';
    setPrintingSlipOrderId(order.id);
    try {
      const warnings = await printDeliverySlip(order, {
        name: customer?.name || '',
        phone,
        // The order's own address wins; pre-column orders take the fallback,
        // so that is the common case rather than the rare one.
        address: order.delivery_address || customer?.address || '',
      });
      showPrintWarningsToast(warnings);
      toast.success(tOrders('printDeliverySlip'));
      fetchOrders();
    } catch (err) {
      const detail = extractPrinterErrorMessage(err);
      toast.error(
        formatReceiptErrorToast(
          detail,
          tOrders('printReceiptFailed'),
          extractPrintErrorToastOptions(err),
        ),
      );
    } finally {
      setPrintingSlipOrderId(null);
    }
  };

  const handleDownloadPrintPreview = async (billId: number) => {
    setPreviewingBillId(billId);
    try {
      const isReprint = (printHistory[billId]?.length ?? 0) > 0;
      const { data } = await api.post<{
        columns: number;
        printer: { name: string };
        text: string;
      }>('/printers/print-bill', {
        billId,
        arabicShaping: printerArabicShaping,
        isReprint,
        preview: true,
      });
      const contents = `Printer: ${data.printer.name}\nColumns: ${data.columns}\n\n${data.text}\n`;
      const url = URL.createObjectURL(new Blob([contents], { type: 'text/plain;charset=utf-8' }));
      const link = document.createElement('a');
      link.href = url;
      link.download = `receipt-${billId}-${data.columns}cols.txt`;
      link.click();
      URL.revokeObjectURL(url);
      toast.success(tOrders('printPreviewDownloaded'));
    } catch {
      toast.error(tOrders('printPreviewFailed'));
    } finally {
      setPreviewingBillId(null);
    }
  };

  const deleteItem = async (orderId: number, itemId: number) => {
    if (!canCancelItems) {
      toast.error(tOrders('onlyOwnersRemove'));
      return;
    }
    if (
      !(await confirm(tOrders('removeItemConfirm'), {
        destructive: true,
        confirmLabel: tCommon('remove'),
      }))
    )
      return;
    try {
      const { data } = await api.patch<KitchenNoticeResponse>(
        `/orders/${orderId}/items/${itemId}/cancel`,
        {
          reason: tOrders('removedByManager'),
        },
      );
      toast.success(tOrders('itemRemoved'));
      void sendKitchenNotice(data, 'cancelled');
      fetchOrders(undefined, { refreshLoadedPages: true });
    } catch (error) {
      toast.error(
        isScheduledEditLockedError(error)
          ? tPos('scheduledEditLockedPaid')
          : extractApiErrorMessage(error, tOrders('removeItemFailed')),
      );
      fetchOrders(undefined, { refreshLoadedPages: true });
    }
  };

  const handleVoidItem = async () => {
    if (!voidItemModal) return;
    const effectiveApproverId = voidItemModal.approverId ?? managerApprovers.selectedApproverId;
    if (
      !voidItemModal.overridePin ||
      managerApprovers.loading ||
      managerApprovers.loadFailed ||
      managerApprovers.approvers.length === 0 ||
      !effectiveApproverId
    ) {
      toast.error(tOrders('managerPinRequired'));
      return;
    }
    setVoidingItem(true);
    try {
      const { data } = await api.patch<KitchenNoticeResponse>(
        `/orders/${voidItemModal.orderId}/items/${voidItemModal.itemId}/cancel`,
        {
          reason: tOrders('removedByManager'),
          override_pin: voidItemModal.overridePin || undefined,
          approver_id: effectiveApproverId || undefined,
        },
      );
      toast.success(tOrders('itemVoided'));
      void sendKitchenNotice(data, 'cancelled');
      setVoidItemModal(null);
      fetchOrders(undefined, { refreshLoadedPages: true });
    } catch (error) {
      toast.error(
        isScheduledEditLockedError(error)
          ? tPos('scheduledEditLockedPaid')
          : extractApiErrorMessage(error, tOrders('voidItemFailed')),
      );
      fetchOrders(undefined, { refreshLoadedPages: true });
    } finally {
      setVoidingItem(false);
    }
  };

  const restoreItem = async (orderId: number, itemId: number) => {
    if (!canRestoreItems) return;
    try {
      const { data } = await api.patch<KitchenNoticeResponse>(
        `/orders/${orderId}/items/${itemId}/restore`,
      );
      toast.success(tOrders('itemRestored'));
      void sendKitchenNotice(data, 'restored');
      fetchOrders(undefined, { refreshLoadedPages: true });
    } catch (error) {
      if (isScheduledEditLockedError(error)) {
        toast.error(tPos('scheduledEditLockedPaid'));
        fetchOrders(undefined, { refreshLoadedPages: true });
      } else {
        toast.error(tOrders('restoreItemFailed'));
      }
    }
  };

  const handleSendViaFlo = async (order: Order) => {
    if (!order.bill) {
      toast.error(tOrders('billNotFound'));
      return;
    }
    if (!order.customer?.phone) {
      toast.error(tWhatsappSend('customerPhoneRequired'));
      return;
    }
    setSendingWaOrderId(order.id);
    try {
      await sendBillViaFlo(
        { ...order.bill, order },
        order.customer.phone,
        {
          business_name: currentTenant?.business_name || tCommon('businessNameFallback'),
          currency: currentTenant?.currency || '',
          country: currentTenant?.country || '',
          number_digits: currentTenant?.number_digits,
        },
        whatsappSendT,
        { pointsEarned: order.bill.points_earned ?? 0 },
        locale,
      );
      await fetchOrders(undefined, { refreshLoadedPages: true });
    } finally {
      setSendingWaOrderId(null);
    }
  };

  const handleApplyDiscount = async () => {
    if (!discountModal) return;

    if (
      discountModal.type === 'amount' &&
      discountModal.value > 0 &&
      normalizedDiscountValue <= 0
    ) {
      toast.error(tOrders('discountFailed'));
      return;
    }

    const effectiveApproverId = discountApproverId ?? managerApprovers.selectedApproverId;

    // Check if PIN is required
    if (discountRequiresApproval && normalizedDiscountValue > 0) {
      if (
        !discountPin ||
        managerApprovers.loading ||
        managerApprovers.loadFailed ||
        managerApprovers.approvers.length === 0 ||
        !effectiveApproverId
      ) {
        toast.error(tOrders('managerPinRequired'));
        return;
      }
    }
    if (normalizedDiscountValue > 0 && !isDiscountTypeAllowed(discountMode, discountModal.type)) {
      toast.error(tOrders('discountFailed'));
      return;
    }

    const operationId = createOperationReference();
    try {
      await api.patch(
        `/orders/${discountModal.order.id}/discount`,
        {
          discount_type: discountModal.type,
          discount_value: normalizedDiscountValue,
          discount_reason: discountModal.reason || undefined,
          replace_coupon: true,
          override_pin:
            discountRequiresApproval && normalizedDiscountValue > 0 ? discountPin : undefined,
          approver_id:
            discountRequiresApproval && normalizedDiscountValue > 0
              ? effectiveApproverId || undefined
              : undefined,
        },
        { headers: operationHeaders(operationId) },
      );
      toast.success(tOrders('discountApplied'));
      fetchOrders(undefined, { refreshLoadedPages: true });
    } catch (error) {
      const failure = classifyOrderRequestFailure(error, {
        operation: 'order.discount',
        correlationId: operationId || '',
      });
      toast.error(
        failure.trusted && failure.outcome === 'not_applied'
          ? `${failure.displayCode ? discountMessages[failure.displayCode] : tPos('operationNotSaved')} ${tPos('operationCorrectAndRetry')}`
          : failure.trusted && failure.outcome === 'applied'
            ? `${tPos('operationMayHaveCompleted')} ${tPos('operationCheckBeforeRetry')}`
            : `${tPos('discountOutcomeUnknown')} ${tPos('operationCheckBeforeRetry')}`,
      );
      fetchOrders(undefined, { refreshLoadedPages: true });
    } finally {
      setDiscountModal(null);
      setDiscountPin('');
      setDiscountApproverId(null);
    }
  };

  const handleConvertToTakeaway = async (order: Order) => {
    const tableNote = order.table ? tOrders('freeTableSuffix', { name: order.table.name }) : '';
    if (
      !(await confirm(
        tOrders('convertToTakeawayConfirm', { number: order.order_number, tableNote }),
      ))
    )
      return;
    setConvertingOrderId(order.id);
    try {
      await api.patch(`/orders/${order.id}/convert-to-takeaway`);
      toast.success(tOrders('orderConvertedTakeaway'));
      fetchOrders(undefined, { refreshLoadedPages: true });
    } catch {
      toast.error(tOrders('convertOrderFailed'));
    } finally {
      setConvertingOrderId(null);
    }
  };

  const openAddItemsModal = (order: Order | null) => {
    if (order && isOrderAddItemsLocked(order)) {
      toast.error(tPos('scheduledEditLockedPaid'));
      return;
    }
    setSelectedItems([]);
    setProductSearch('');
    setAddItemsOrder(order);
  };

  useEffect(() => {
    if (!addItemsOrder) return;
    api
      .get('/products', { params: { per_page: 200, for_sale: 1 } })
      .then(({ data }) => setProducts(data.products || []))
      .catch(() => toast.error(tOrders('menuLoadFailed')));
  }, [addItemsOrder, tOrders]);

  const handleAddItemToSelection = (product: Product) => {
    if ((product.addon_groups || []).length > 0 || (product.variants || []).length > 0) {
      setAddonPickerProduct(product);
      return;
    }
    setSelectedItems((prev) => {
      const existing = prev.find(
        (i) => i.product.id === product.id && !i.variant && i.addons.length === 0,
      );
      if (existing) {
        return prev.map((i) => (i === existing ? { ...i, quantity: i.quantity + 1 } : i));
      }
      const key =
        typeof globalThis.crypto?.randomUUID === 'function'
          ? globalThis.crypto.randomUUID()
          : `item-${prev.length}-${Math.random().toString(36).slice(2)}`;
      return [
        ...prev,
        { key, product, variant: null, quantity: 1, special_instructions: '', addons: [] },
      ];
    });
  };

  const handleAddonPickerAdd = (
    product: Product,
    quantity: number,
    addons: Addon[],
    instructions: string,
    variant: ProductVariant | null,
  ) => {
    setSelectedItems((prev) => {
      const key =
        typeof globalThis.crypto?.randomUUID === 'function'
          ? globalThis.crypto.randomUUID()
          : `item-${prev.length}-${Math.random().toString(36).slice(2)}`;
      return [
        ...prev,
        {
          key,
          product,
          variant,
          quantity,
          special_instructions: instructions,
          addons,
        },
      ];
    });
    setAddonPickerProduct(null);
  };

  const handleRemoveFromSelection = (key: string) => {
    setSelectedItems((prev) => prev.filter((i) => i.key !== key));
  };

  const handleUpdateSelectionQty = (key: string, quantity: number) => {
    if (quantity < 1) return;
    setSelectedItems((prev) => prev.map((i) => (i.key === key ? { ...i, quantity } : i)));
  };

  const handleUpdateSelectionNotes = (key: string, notes: string) => {
    setSelectedItems((prev) =>
      prev.map((i) => (i.key === key ? { ...i, special_instructions: notes } : i)),
    );
  };

  const handleSubmitAddItems = async () => {
    if (!addItemsOrder || selectedItems.length === 0) return;
    const stuck = appendOutcomeUnknown
      ? readPendingAppend(getAppendAttemptStorage(), activeUserId || '')
      : null;
    if (stuck) return setPendingAppend(stuck);
    setAddingItems(true);
    const operationId = createOperationReference();
    let attempt: AppendAttempt | null = null;
    let requestSubmitted = false;
    try {
      const items = selectedItems.map((i) => cartItemToOrderItem(i));
      const fingerprint = buildAppendItemsFingerprint(addItemsOrder.id, items);
      const storage = getAppendAttemptStorage();
      attempt = getOrCreateAppendAttempt(storage, {
        userId: activeUserId || '',
        orderId: addItemsOrder.id,
        fingerprint,
        createKey: () =>
          typeof globalThis.crypto?.randomUUID === 'function'
            ? globalThis.crypto.randomUUID()
            : `items-${Date.now()}-${Math.random().toString(36).slice(2)}`,
        items,
        orderNumber: addItemsOrder.order_number,
        itemNames: appendItemNames(selectedItems),
        operationId: operationId || undefined,
      });
      addItemsAttemptRef.current = attempt;
      requestSubmitted = true;
      const sentAttempt = attempt;
      const { data } = await withSplitCheck((splitBillId) =>
        postAppendAttempt(sentAttempt, splitBillId),
      );
      const cleared = clearAppendAttempt(storage, attempt);
      addItemsAttemptRef.current = null;
      setAppendOutcomeUnknown(false);
      toast.success(
        cleared
          ? tOrders('itemsAdded', { count: selectedItems.length })
          : `${tOrders('itemsAdded', { count: selectedItems.length })} ${tPos('appendCompleteCleanupFailed')}`,
      );
      if (!cleared && attempt.operationId)
        void captureClientOperationFailure({
          operation: 'order.append',
          phase: 'retry_cleanup',
          correlationId: attempt.operationId,
        });
      await printAppendedItemsKotIfEnabled(data, attempt.idempotencyKey);
      openAddItemsModal(null);
      fetchOrders(undefined, { refreshLoadedPages: true });
    } catch (error) {
      if (requestSubmitted && attempt) {
        const failure = classifyOrderRequestFailure(error, {
          operation: 'order.append',
          correlationId: attempt.operationId || '',
        });
        if (failure.trusted && failure.outcome === 'not_applied') {
          const cleared = clearAppendAttempt(getAppendAttemptStorage(), attempt);
          if (cleared) addItemsAttemptRef.current = null;
          setAppendOutcomeUnknown(!cleared);
          // Cancelling the check choice is not a failure; the items stay in the modal.
          if (!getSplitCheckOptions(error))
            toast.error(
              `${appendRefusalReason(error, attempt, tPos) ?? tPos('operationNotSaved')} ${tPos('operationCorrectAndRetry')}`,
            );
        } else {
          setAppendOutcomeUnknown(true);
          setPendingAppend(findPendingAppend(getAppendAttemptStorage(), attempt));
          toast.error(
            failure.trusted && failure.outcome === 'applied'
              ? `${tPos('operationMayHaveCompleted')} ${tPos('appendCompleteCheckOrders')}`
              : `${tPos('appendOutcomeUnknown')} ${tPos('appendCompleteCheckOrders')}`,
          );
        }
      } else {
        if (
          error instanceof Error &&
          /^(Unable to persist append retry state|Unable to verify append retry state|Unable to complete legacy append retry migration)$/.test(
            error.message,
          ) &&
          operationId
        ) {
          void captureClientOperationFailure({
            operation: 'order.append',
            phase: 'retry_storage',
            correlationId: operationId,
          });
        }
        setAppendOutcomeUnknown(false);
        if (error instanceof AppendAttemptPendingError) setPendingAppend(error.attempt);
        toast.error(
          error instanceof AppendAttemptPendingError
            ? `${tPos('appendOutcomeUnknown')} ${tPos('appendCompleteCheckOrders')}`
            : tOrders('addItemsFailed'),
        );
      }
    } finally {
      setAddingItems(false);
    }
  };

  const handleCancelOrder = async () => {
    if (!cancelModal) return;

    const isPinRequired =
      cancelModal.requiresPin || orderCancelRequiresPin(cancelModal.order, canCancelItems);
    const effectiveApproverId = cancelModal.approverId ?? managerApprovers.selectedApproverId;

    if (isPinRequired) {
      if (
        !cancelModal.overridePin ||
        managerApprovers.loading ||
        managerApprovers.loadFailed ||
        managerApprovers.approvers.length === 0 ||
        !effectiveApproverId
      ) {
        toast.error(tOrders('managerPinRequired'));
        return;
      }
    }

    const cancelledOrderId = cancelModal.order.id;
    setCancellingOrderId(cancelledOrderId);
    try {
      const { data } = await api.patch<KitchenNoticeResponse>(
        `/orders/${cancelledOrderId}/status`,
        {
          status: 'cancelled',
          reason: cancelModal.reason || undefined,
          free_table: cancelModal.freeTable,
          override_pin: cancelModal.overridePin || undefined,
          approver_id:
            isPinRequired && cancelModal.overridePin && effectiveApproverId
              ? effectiveApproverId
              : undefined,
        },
      );
      toast.success(tOrders('orderCancelled'));
      void sendKitchenNotice(data, 'cancelled');
      setCancelModal(null);
      invalidateInFlightOrderReads(cancelledOrderId);
      if (ordersLayout === 'split' && selectedOrderIdRef.current === cancelledOrderId) {
        const nextOrderId = computeNextListOrderId(orders, cancelledOrderId);
        setSettledTransition({ orderId: cancelledOrderId, kind: 'cancelled', nextOrderId });
        void refreshSelectedOrder(cancelledOrderId);
      }
      fetchOrders(undefined, { refreshLoadedPages: true });
    } catch (error) {
      const failureKind = getCancelOrderFailureKind(error);
      if (failureKind === 'refund_required_before_cancel') {
        setCancelModal((prev) => (prev ? { ...prev, refundRequired: true } : prev));
        toast.error(tPos('scheduledRefundBeforeCancel'));
        void fetchOrders(undefined, { refreshLoadedPages: true });
        return;
      }
      if (failureKind === 'pin_required') {
        setCancelModal((prev) => (prev ? { ...prev, requiresPin: true } : prev));
      }
      toast.error(tOrders('cancelOrderFailed'));
    } finally {
      setCancellingOrderId(null);
    }
  };

  // Helper to update cancel modal state
  const updateCancelModal = (updates: Partial<Omit<CancelModal, 'order'>>) => {
    if (cancelModal) {
      setCancelModal({ ...cancelModal, ...updates });
    }
  };

  // Helper to update discount modal state
  const updateDiscountModal = (updates: Partial<Omit<DiscountModal, 'order'>>) => {
    if (discountModal) {
      setDiscountModal({ ...discountModal, ...updates });
    }
  };

  const renderLoadMoreButton = (cursor: number) => (
    <div className="shrink-0 text-center py-3 border-t border-border">
      <Button
        variant="outline"
        size="sm"
        onClick={() => fetchOrders(cursor)}
        disabled={loadingMoreOrders}
      >
        {loadingMoreOrders ? <Loader2 size={14} className="animate-spin" /> : tCommon('loadMore')}
      </Button>
    </div>
  );

  const heldCount = Object.keys(heldOrdersStore.orders).length;
  const hasActiveFilters = filters.search !== '' || filters.type !== '' || filters.table !== '';

  const renderEmptyOrdersState = () => {
    if (
      crossTabFallbackOrders &&
      crossTabFallbackOrders.length > 0 &&
      tabFilter !== 'all' &&
      tabFilter !== 'held'
    ) {
      return (
        <div className="flex flex-col items-center justify-center text-center px-4">
          <p className="text-sm text-muted-foreground">
            {tOrders('noMatchesInTab', { tab: tOrders(tabLabelKey[tabFilter]) })}
          </p>
          <Button
            type="button"
            data-testid="orders-search-all-fallback"
            onClick={handleShowMatchesInAll}
            className="mt-3 min-h-[44px] bg-brand hover:bg-brand/90 text-white"
          >
            {tOrders('showMatchesInAll')}
          </Button>
        </div>
      );
    }
    return <p>{tOrders('empty')}</p>;
  };

  // Every layout anchors its content to the page height so the title, status
  // tabs and filters stay on screen while the order content scrolls below them.
  return (
    <div className="h-full min-h-0 flex flex-col gap-4">
      <Suspense fallback={null}>
        <OrdersTableQuerySync onFiltersChange={updateFilters} />
      </Suspense>
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3 shrink-0">
        <div className="flex items-center gap-3">
          <h1 className="text-2xl font-bold text-foreground">{tNav('orders')}</h1>
          {tenantCan(currentTenant, 'bills.delete') && tenantCan(currentTenant, 'bills.read') && (
            <Button type="button" variant="outline" onClick={() => setBillRetentionOpen(true)}>
              {tOrders('manageBills')}
            </Button>
          )}
        </div>
        <div
          data-tour="orders-tabs"
          className="flex items-center gap-1 overflow-x-auto max-w-full rounded-xl border border-border bg-muted/50 p-1"
        >
          {UNIFIED_ORDER_TABS.map((f) => (
            <button
              key={f}
              type="button"
              aria-pressed={tabFilter === f}
              onClick={() => updateTabFilter(f)}
              className={cn(
                'min-h-[40px] px-3.5 py-1.5 rounded-lg text-sm font-medium whitespace-nowrap transition-colors inline-flex items-center gap-1.5',
                tabFilter === f
                  ? 'bg-brand text-white shadow-xs'
                  : 'text-muted-foreground hover:text-foreground hover:bg-card/70',
              )}
            >
              <span>{tOrders(tabLabelKey[f])}</span>
              {f === 'held' && heldCount > 0 && (
                <span
                  aria-hidden="true"
                  className={cn(
                    'px-1.5 py-0.5 rounded-full text-xs font-semibold leading-none',
                    tabFilter === 'held'
                      ? 'bg-white/20 text-white'
                      : 'bg-blue-100 text-blue-700 dark:bg-blue-950/60 dark:text-blue-300',
                  )}
                >
                  {heldCount}
                </span>
              )}
            </button>
          ))}
        </div>
      </div>

      {/* Filter Bar */}
      {tabFilter !== 'held' && (
        <div className="flex flex-wrap items-center gap-3 shrink-0">
          {/* Search by order number, customer name, or phone */}
          <div className="relative w-full sm:max-w-xs">
            <Search
              size={16}
              className="pointer-events-none absolute start-3 top-1/2 -translate-y-1/2 text-muted-foreground"
            />
            <input
              type="text"
              data-tour="orders-search"
              placeholder={tOrders('search')}
              value={filters.search}
              onChange={(e) => updateFilters((prev) => ({ ...prev, search: e.target.value }))}
              className={`w-full rounded-lg border border-border bg-card py-2 ps-9 ${
                filters.search !== '' ? 'pe-9' : 'pe-3'
              } text-sm outline-none focus:ring-2 focus:ring-brand`}
            />
            {filters.search !== '' && (
              <button
                type="button"
                onClick={() => updateFilters((prev) => ({ ...prev, search: '' }))}
                aria-label={tCommon('clear')}
                className="absolute end-2 top-1/2 -translate-y-1/2 rounded-full p-1 text-muted-foreground hover:text-foreground"
              >
                <X size={14} />
              </button>
            )}
          </div>

          {/* Type filter */}
          <select
            data-tour="orders-type-filter"
            value={filters.type}
            onChange={(e) => {
              const nextType = e.target.value;
              updateFilters((prev) => ({
                ...prev,
                type: nextType,
                table: nextType === '' || nextType === 'dine_in' ? prev.table : '',
              }));
            }}
            className="min-h-[40px] px-3 py-2 border border-border bg-card rounded-lg text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-brand/30 focus:border-brand"
          >
            <option value="">{tOrders('allTypes')}</option>
            <option value="dine_in">{tOrders('dineIn')}</option>
            <option value="takeaway">{tOrders('takeaway')}</option>
            <option value="delivery">{tOrders('delivery')}</option>
            <option value="online">{tOrders('online')}</option>
          </select>

          {/* Table filter (hidden when a non-dine-in type is selected) */}
          {(tables.length > 0 || filters.table !== '') &&
            (filters.type === '' || filters.type === 'dine_in') && (
              <select
                value={filters.table}
                onChange={(e) => updateFilters((prev) => ({ ...prev, table: e.target.value }))}
                className="min-h-[40px] px-3 py-2 border border-border bg-card rounded-lg text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-brand/30 focus:border-brand"
              >
                <option value="">{tOrders('allTables')}</option>
                {tables.map((table: Table) => (
                  <option key={table.id} value={String(table.id)}>
                    {table.name}
                  </option>
                ))}
              </select>
            )}

          {hasActiveFilters && (
            <button
              type="button"
              data-testid="orders-clear-filters"
              onClick={() => updateFilters({ search: '', table: '', type: '' })}
              className="min-h-[40px] px-3 py-2 rounded-lg border border-border bg-card hover:bg-muted text-sm font-medium text-muted-foreground hover:text-foreground inline-flex items-center gap-1.5 transition-colors"
            >
              <X size={14} className="me-0.5" />
              {tOrders('clearFilters')}
            </button>
          )}
        </div>
      )}

      {/* Orders List */}
      {tabFilter === 'held' ? (
        loading ? (
          <div className="flex items-center justify-center py-24">
            <div className="w-8 h-8 border-4 border-brand border-t-transparent rounded-full animate-spin" />
          </div>
        ) : Object.keys(heldOrdersStore.orders).length === 0 ? (
          <div className="flex items-center justify-center py-24 text-muted-foreground">
            <p>{tOrders('heldEmpty')}</p>
          </div>
        ) : (
          <div className="flex-1 min-h-0 overflow-y-auto grid grid-cols-1 lg:grid-cols-2 2xl:grid-cols-3 gap-4 content-start items-start auto-rows-max">
            {Object.values(heldOrdersStore.orders).map((heldOrder) => (
              <div
                key={heldOrder.tableId}
                className="bg-card rounded-xl border border-blue-200 dark:border-blue-800/50 overflow-hidden flex flex-col shadow-sm hover:shadow-md transition-shadow"
              >
                <div className="p-4 border-b border-border bg-blue-50/50 dark:bg-blue-950/30 flex justify-between items-center">
                  <div>
                    <p className="font-bold text-foreground">
                      {tables.find((t) => t.id === heldOrder.tableId)?.name ||
                        tCommon('tableFallback')}
                    </p>
                    <p className="text-xs text-muted-foreground">{formatTime(heldOrder.heldAt)}</p>
                  </div>
                  <span className="bg-blue-100 text-blue-700 dark:bg-blue-950/60 dark:text-blue-300 text-xs px-2 py-1 rounded-full font-bold tracking-wide">
                    {tOrders('held')}
                  </span>
                </div>
                <div className="p-4 flex-1">
                  {heldOrder.items.map((item, idx) => (
                    <div key={idx} className="flex justify-between text-sm py-1 text-foreground">
                      <span>
                        {item.quantity}x {item.product.name}
                      </span>
                    </div>
                  ))}
                  {heldOrder.orderNotes && (
                    <div className="mt-3 text-sm italic text-muted-foreground bg-muted p-2 rounded-lg">
                      &quot;{heldOrder.orderNotes}&quot;
                    </div>
                  )}
                </div>
                <div className="p-4 bg-muted border-t border-border flex gap-2">
                  <Button
                    onClick={async () => {
                      try {
                        const held = await heldOrdersStore.restoreOrder(heldOrder.tableId);
                        if (held) {
                          // Settle the target type first: a real type change clears
                          // the charge selections, so installing them afterwards is
                          // what preserves the resumed cart's waivers and opt-ins.
                          cartStore.setOrderType('dine_in');
                          cartStore.loadItems(
                            held.items,
                            heldOrder.tableId,
                            held.customerId,
                            held.guestCount,
                            held.orderNotes,
                            held.id,
                            held.waivedChargeIds,
                            held.optedInChargeIds,
                            held.orderLabel,
                          );
                          router.push('/pos');
                        } else {
                          await heldOrdersStore.fetchHeldOrders();
                          toast.error(tOrders('resumeFailed'));
                        }
                      } catch {
                        toast.error(tOrders('resumeFailed'));
                      }
                    }}
                    variant="default"
                    className="flex-1 bg-brand hover:bg-brand/90 text-white"
                  >
                    {tOrders('resumeInPos')}
                  </Button>
                  <Button
                    onClick={async () => {
                      if (await confirm(tOrders('deleteHeldConfirm'), { destructive: true })) {
                        try {
                          const deleted = await heldOrdersStore.removeHeldOrder(
                            heldOrder.tableId,
                            heldOrder.id,
                          );
                          if (deleted) {
                            toast.success(tOrders('heldOrderRemoved'));
                          } else {
                            await heldOrdersStore.fetchHeldOrders();
                            toast.error(tOrders('removeHeldOrderFailed'));
                          }
                        } catch {
                          toast.error(tOrders('removeHeldOrderFailed'));
                        }
                      }
                    }}
                    variant="outline"
                    className="flex-1 text-red-600 hover:text-red-700 hover:bg-red-50 dark:text-red-400 dark:hover:text-red-300 dark:hover:bg-red-950/40"
                  >
                    {tOrders('delete')}
                  </Button>
                </div>
              </div>
            ))}
          </div>
        )
      ) : loading ? (
        <div className="flex items-center justify-center py-24">
          <div className="w-8 h-8 border-4 border-brand border-t-transparent rounded-full animate-spin" />
        </div>
      ) : orders.length === 0 && !(ordersLayout === 'split' && selectedOrderId !== null) ? (
        <div className="flex items-center justify-center py-24 text-muted-foreground">
          {renderEmptyOrdersState()}
        </div>
      ) : ordersLayout === 'split' ? (
        <div className="flex-1 min-h-0 flex gap-4">
          {/* Master pane — a fixed reading column on desktop, full width below md. */}
          <div
            data-testid="orders-master-pane"
            className={cn(
              selectedOrderId !== null ? 'hidden md:flex' : 'flex',
              'w-full md:w-[272px] lg:w-[360px] xl:w-[420px] min-w-0 flex-col rounded-xl border border-border bg-card overflow-hidden',
            )}
          >
            {orders.length > 0 ? (
              <OrdersMasterList
                orders={orders}
                selectedOrderId={selectedOrderId}
                onSelect={handleSelectOrder}
                now={now}
              />
            ) : (
              <div className="flex-1 flex items-center justify-center p-4 text-sm text-muted-foreground">
                {renderEmptyOrdersState()}
              </div>
            )}
            {!loading && nextOrdersCursor !== null && renderLoadMoreButton(nextOrdersCursor)}
          </div>

          {/* Detail pane — fills the remaining row width on desktop, full width with back nav below md. */}
          <div
            className={cn(
              selectedOrderId !== null ? 'flex' : 'hidden md:flex',
              'w-full md:flex-1 min-w-0',
            )}
          >
            <OrderDetailPanel
              order={selectedOrder ?? null}
              onBack={handleBackFromOrder}
              orderNotInCurrentList={selectedOrderNotInCurrentList}
              orderMissing={selectedOrderMissing}
              settledTransition={
                settledTransition && selectedOrder && settledTransition.orderId === selectedOrder.id
                  ? settledTransition.kind
                  : null
              }
              hasRemainingOrdersInTab={orders.some((o) => o.id !== selectedOrder?.id)}
              onAdvanceAfterSettle={handleAdvanceAfterSettle}
              onViewInCompleted={tabFilter !== 'completed' ? handleViewInCompleted : undefined}
              now={now}
              canCancelItems={canCancelItems}
              canEditItems={canEditItems}
              onEditItem={(order, item) => setEditItemTarget({ order, item })}
              canOverridePrice={canOverridePrice}
              onOverridePrice={(order, item) => setPriceOverrideTarget({ order, item })}
              canRestoreItems={canRestoreItems}
              canRefund={canRefund}
              isWhatsAppReady={isWhatsAppReady}
              printHistory={printHistory}
              generatingBillId={generatingBill}
              printingBillId={printingBillId}
              printingSlipOrderId={printingSlipOrderId}
              sendingWaOrderId={sendingWaOrderId}
              cancellingOrderId={cancellingOrderId}
              convertingOrderId={convertingOrderId}
              isLinkingCustomer={
                selectedOrderId !== null && linkCustomerOrderId === selectedOrderId
              }
              linkCustomerSearch={linkCustomerSearch}
              linkCustomerResults={linkCustomerResults}
              linkingCustomer={linkingCustomer}
              onCheckout={handleCheckout}
              onPayBill={handlePayBill}
              onAddItems={openAddItemsModal}
              onRefund={(ord, bills) => setRefundModal({ order: ord, bills })}
              onCorrectPaymentMethod={
                (currentTenant?.role === 'owner' || currentTenant?.role === 'manager') &&
                tenantCan(currentTenant, 'payments.take')
                  ? (ord, bills) => setCorrectPaymentModal({ order: ord, bills })
                  : undefined
              }
              onConvertToTakeaway={handleConvertToTakeaway}
              onCancelOrder={(ord) =>
                setCancelModal({
                  order: ord,
                  reason: '',
                  freeTable: true,
                  overridePin: '',
                  approverId: null,
                })
              }
              onPrint={(billId) => setConfirmPrintBillId(billId)}
              onPrintOrder={
                tenantCan(currentTenant, 'bills.generate') ? handlePrintOrder : undefined
              }
              onPrintDeliverySlip={handlePrintDeliverySlip}
              onSendWhatsApp={handleSendViaFlo}
              onLinkCustomer={(orderId) => {
                setLinkCustomerOrderId(orderId);
                setLinkCustomerSearch('');
                setLinkCustomerResults([]);
              }}
              onCancelLinkCustomer={() => {
                setLinkCustomerOrderId(null);
                setLinkCustomerSearch('');
                setLinkCustomerResults([]);
              }}
              onSearchCustomer={(query) => {
                setLinkCustomerSearch(query);
                searchCustomersForLink(query);
              }}
              onSelectCustomer={handleLinkCustomer}
              onCreateCustomer={(orderId, search) => {
                setCreateCustomerSearch(search);
                setCreateCustomerOrderId(orderId);
              }}
              onCreateNewOrderForCustomer={handleCreateNewOrderForCustomer}
              onDownloadPrintPreview={handleDownloadPrintPreview}
              onDeleteItem={deleteItem}
              onVoidItem={(orderId, itemId, productName) =>
                setVoidItemModal({
                  orderId,
                  itemId,
                  productName,
                  overridePin: '',
                  approverId: null,
                })
              }
              onRestoreItem={restoreItem}
              onItemEditResolved={handleItemEditResolved}
            />
          </div>
        </div>
      ) : (
        <div className="flex-1 min-h-0 overflow-y-auto grid grid-cols-1 lg:grid-cols-2 2xl:grid-cols-3 gap-4 content-start items-start auto-rows-max">
          {orders.map((order) => (
            <OrderCard
              key={order.id}
              order={order}
              now={now}
              canCancelItems={canCancelItems}
              canEditItems={canEditItems}
              onEditItem={(order, item) => setEditItemTarget({ order, item })}
              canOverridePrice={canOverridePrice}
              onOverridePrice={(order, item) => setPriceOverrideTarget({ order, item })}
              canRestoreItems={canRestoreItems}
              canRefund={canRefund}
              isWhatsAppReady={isWhatsAppReady}
              printHistory={printHistory}
              generatingBillId={generatingBill}
              printingBillId={printingBillId}
              onPrintDeliverySlip={handlePrintDeliverySlip}
              printingSlipOrderId={printingSlipOrderId}
              sendingWaOrderId={sendingWaOrderId}
              cancellingOrderId={cancellingOrderId}
              convertingOrderId={convertingOrderId}
              isLinkingCustomer={linkCustomerOrderId === order.id}
              linkCustomerSearch={linkCustomerSearch}
              linkCustomerResults={linkCustomerResults}
              linkingCustomer={linkingCustomer}
              onCheckout={handleCheckout}
              onAddItems={openAddItemsModal}
              onRefund={(ord, bills) => setRefundModal({ order: ord, bills })}
              onConvertToTakeaway={handleConvertToTakeaway}
              onCancelOrder={(ord) =>
                setCancelModal({
                  order: ord,
                  reason: '',
                  freeTable: true,
                  overridePin: '',
                  approverId: null,
                })
              }
              onPrint={(billId) => setConfirmPrintBillId(billId)}
              onPrintOrder={
                tenantCan(currentTenant, 'bills.generate') ? handlePrintOrder : undefined
              }
              onSendWhatsApp={handleSendViaFlo}
              onLinkCustomer={(orderId) => {
                setLinkCustomerOrderId(orderId);
                setLinkCustomerSearch('');
                setLinkCustomerResults([]);
              }}
              onCancelLinkCustomer={() => {
                setLinkCustomerOrderId(null);
                setLinkCustomerSearch('');
                setLinkCustomerResults([]);
              }}
              onSearchCustomer={(query) => {
                setLinkCustomerSearch(query);
                searchCustomersForLink(query);
              }}
              onSelectCustomer={handleLinkCustomer}
              onCreateCustomer={(orderId, search) => {
                setCreateCustomerSearch(search);
                setCreateCustomerOrderId(orderId);
              }}
              onCreateNewOrderForCustomer={handleCreateNewOrderForCustomer}
              onDownloadPrintPreview={handleDownloadPrintPreview}
              onDeleteItem={deleteItem}
              onVoidItem={(orderId, itemId, productName) =>
                setVoidItemModal({
                  orderId,
                  itemId,
                  productName,
                  overridePin: '',
                  approverId: null,
                })
              }
              onRestoreItem={restoreItem}
              onItemEditResolved={handleItemEditResolved}
            />
          ))}
        </div>
      )}
      {tabFilter !== 'held' &&
        ordersLayout !== 'split' &&
        !loading &&
        nextOrdersCursor !== null &&
        renderLoadMoreButton(nextOrdersCursor)}

      {/* Payment Modal */}
      {paymentBill && (
        <PaymentModal
          key={paymentBill.id}
          bill={paymentBill}
          currency={currency}
          onPrintBill={async (b, reservedWindow) => {
            await handlePrint(b.id, { fallbackBill: b, reservedWindow });
          }}
          reservePrintWindow={reservePrintWindowForModal}
          onClose={() => setPaymentBill(null)}
          onPaid={handlePaymentComplete}
          onBillUpdate={(updated) => setPaymentBill(updated)}
          onSplit={(departingBill) => {
            fetchOrders(undefined, { refreshLoadedPages: true });
            // Synchronously clear paymentBill so the remainder check cannot be paid
            // during the departing bill's fetch window.
            setPaymentBill(null);
            if (departingBill) void handlePayBill(departingBill);
          }}
        />
      )}

      {billRetentionOpen && currentTenant && tenantCan(currentTenant, 'bills.delete') && (
        <BillRetentionDialog
          key={currentTenant.id}
          currency={currentTenant.currency}
          onClose={() => setBillRetentionOpen(false)}
          onChanged={(orderId) => {
            invalidateInFlightOrderReads(orderId);
            void fetchOrders(undefined, { refreshLoadedPages: true });
            if (selectedOrderIdRef.current === orderId) void refreshSelectedOrder(orderId);
          }}
        />
      )}

      {/* Refund Modal */}
      {refundModal && (
        <RefundModal
          order={refundModal.order}
          bills={refundModal.bills}
          onClose={() => setRefundModal(null)}
          onRefunded={() => {
            const refundedOrderId = refundModal.order.id;
            setRefundModal(null);
            invalidateInFlightOrderReads(refundedOrderId);
            void fetchOrders(undefined, { refreshLoadedPages: true });
            if (selectedOrderIdRef.current === refundedOrderId) {
              void refreshSelectedOrder(refundedOrderId);
            }
          }}
        />
      )}

      {/* Correct Payment Method Modal */}
      {correctPaymentModal && (
        <CorrectPaymentMethodModal
          order={correctPaymentModal.order}
          bills={correctPaymentModal.bills}
          onClose={() => setCorrectPaymentModal(null)}
          onCorrected={() => {
            const correctedOrderId = correctPaymentModal.order.id;
            setCorrectPaymentModal(null);
            invalidateInFlightOrderReads(correctedOrderId);
            void fetchOrders(undefined, { refreshLoadedPages: true });
            if (selectedOrderIdRef.current === correctedOrderId) {
              void refreshSelectedOrder(correctedOrderId);
            }
          }}
        />
      )}

      {/* Print Confirmation Modal */}
      {confirmPrintBillId !== null && (
        <PrintBillConfirm
          reprint={(printHistory[confirmPrintBillId]?.length ?? 0) > 0}
          printing={printingBillId === confirmPrintBillId}
          previewing={previewingBillId === confirmPrintBillId}
          onClose={() => setConfirmPrintBillId(null)}
          onDownload={() => handleDownloadPrintPreview(confirmPrintBillId)}
          onPrint={() =>
            handlePrint(confirmPrintBillId, { reservedWindow: reservePrintWindowForModal() })
          }
        />
      )}

      {/* Cancel Order Modal */}
      {cancelModal && (
        <Overlay
          onEscape={
            cancellingOrderId === cancelModal.order.id ? undefined : () => setCancelModal(null)
          }
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50"
        >
          <div className="bg-card rounded-xl border border-border shadow-xl p-6 w-full max-w-sm mx-4">
            <h2 className="text-lg font-bold text-foreground mb-4">
              {tOrders('cancel')} #<Ltr>{cancelModal.order.order_number}</Ltr>
            </h2>
            <p className="text-sm text-muted-foreground -mt-2 mb-4">
              {tOrders('cancelOrderStatusHint')}
            </p>
            {(cancelModal.refundRequired ||
              (isScheduledOrder(cancelModal.order) &&
                orderHasCollectedPayment(cancelModal.order))) && (
              <p
                role="alert"
                className="mb-4 rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-950 dark:border-amber-800/40 dark:bg-amber-950/40 dark:text-amber-100"
              >
                {tPos('scheduledRefundBeforeCancel')}
              </p>
            )}

            <div className="space-y-4">
              <div>
                <label
                  htmlFor="cancelReason"
                  className="block text-sm font-medium text-foreground mb-1"
                >
                  {tCommon('reasonOptional')}
                </label>
                <input
                  id="cancelReason"
                  type="text"
                  value={cancelModal.reason}
                  onChange={(e) => updateCancelModal({ reason: e.target.value })}
                  placeholder={tOrders('cancelReason')}
                  className="w-full px-3 py-2 border border-border bg-background text-foreground rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-red-500 focus:border-transparent"
                />
              </div>

              {cancelModal.order.type === 'dine_in' && cancelModal.order.table && (
                <div className="flex items-center gap-2">
                  <input
                    id="freeTable"
                    type="checkbox"
                    checked={cancelModal.freeTable}
                    onChange={(e) => updateCancelModal({ freeTable: e.target.checked })}
                    className="h-4 w-4 rounded border-border text-red-600 focus:ring-red-500"
                  />
                  <label htmlFor="freeTable" className="text-sm text-foreground">
                    {tOrders('freeTable', { name: cancelModal.order.table.name })}
                  </label>
                </div>
              )}

              {(cancelModal.requiresPin ||
                orderCancelRequiresPin(cancelModal.order, canCancelItems)) && (
                <div className="space-y-3">
                  <ApproverSelect
                    id="cancelApproverSelect"
                    approvers={managerApprovers.approvers}
                    selectedApproverId={
                      cancelModal.approverId ?? managerApprovers.selectedApproverId
                    }
                    onSelectApprover={(id) =>
                      updateCancelModal({ approverId: id, overridePin: '' })
                    }
                    loading={managerApprovers.loading}
                    loadFailed={managerApprovers.loadFailed}
                    disabled={cancellingOrderId === cancelModal.order.id}
                  />
                  <div>
                    <label
                      htmlFor="overridePin"
                      className="block text-sm font-medium text-foreground mb-1"
                    >
                      {tOrders('overridePinLabel')}
                    </label>
                    <input
                      id="overridePin"
                      type="password"
                      value={cancelModal.overridePin}
                      onChange={(e) => updateCancelModal({ overridePin: e.target.value })}
                      placeholder={tOrders('managerPin')}
                      className="w-full px-3 py-2 border border-border bg-background text-foreground rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-red-500 focus:border-transparent"
                    />
                  </div>
                </div>
              )}
            </div>

            <div className="flex justify-end gap-2 mt-6">
              <Button variant="outline" size="sm" onClick={() => setCancelModal(null)}>
                {tCommon('cancel')}
              </Button>
              <Button
                size="sm"
                onClick={handleCancelOrder}
                disabled={
                  cancellingOrderId === cancelModal.order.id ||
                  ((cancelModal.requiresPin ||
                    orderCancelRequiresPin(cancelModal.order, canCancelItems)) &&
                    (!cancelModal.overridePin ||
                      managerApprovers.loading ||
                      managerApprovers.loadFailed ||
                      managerApprovers.approvers.length === 0 ||
                      !(cancelModal.approverId ?? managerApprovers.selectedApproverId)))
                }
                className="bg-red-600 hover:bg-red-700 text-white"
              >
                {cancellingOrderId === cancelModal.order.id
                  ? tOrders('cancelling')
                  : tOrders('confirmCancel')}
              </Button>
            </div>
          </div>
        </Overlay>
      )}

      {priceOverrideTarget && (
        <PriceOverrideModal
          orderId={priceOverrideTarget.order.id}
          item={priceOverrideTarget.item}
          onClose={() => setPriceOverrideTarget(null)}
          onSaved={() => fetchOrders(undefined, { refreshLoadedPages: true })}
        />
      )}
      {/* Void In-Progress Item Modal */}
      {editItemTarget && (
        <EditOrderItemModal
          orderId={editItemTarget.order.id}
          item={editItemTarget.item}
          hasCollectedFunds={orderHasCollectedFunds(editItemTarget.order)}
          onlinePlatformSelected={Boolean(editItemTarget.order.online_platform)}
          onClose={() => setEditItemTarget(null)}
          onSaved={() => fetchOrders(undefined, { refreshLoadedPages: true })}
          onIdentityChanged={() => fetchOrders(undefined, { refreshLoadedPages: true })}
        />
      )}
      {voidItemModal && (
        <Overlay
          onEscape={voidingItem ? undefined : () => setVoidItemModal(null)}
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50"
        >
          <div className="bg-card rounded-xl border border-border shadow-xl p-6 w-full max-w-sm mx-4">
            <h2 className="text-lg font-bold text-foreground mb-1">{tOrders('voidItem')}</h2>
            <p className="text-sm text-muted-foreground mb-4">
              {tOrders('voidItemConfirm', { name: voidItemModal.productName })}
            </p>

            <div className="space-y-3">
              <ApproverSelect
                id="voidApproverSelect"
                approvers={managerApprovers.approvers}
                selectedApproverId={voidItemModal.approverId ?? managerApprovers.selectedApproverId}
                onSelectApprover={(id) =>
                  setVoidItemModal({ ...voidItemModal, approverId: id, overridePin: '' })
                }
                loading={managerApprovers.loading}
                loadFailed={managerApprovers.loadFailed}
                disabled={voidingItem}
              />
              <div>
                <label
                  htmlFor="voidOverridePin"
                  className="block text-sm font-medium text-foreground mb-1"
                >
                  {tOrders('overridePinLabel')}
                </label>
                <input
                  id="voidOverridePin"
                  type="password"
                  autoFocus
                  value={voidItemModal.overridePin}
                  onChange={(e) =>
                    setVoidItemModal({ ...voidItemModal, overridePin: e.target.value })
                  }
                  placeholder={tOrders('managerPin')}
                  className="w-full px-3 py-2 border border-border bg-background text-foreground rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-red-500 focus:border-transparent"
                />
              </div>
            </div>

            <div className="flex justify-end gap-2 mt-6">
              <Button variant="outline" size="sm" onClick={() => setVoidItemModal(null)}>
                {tCommon('cancel')}
              </Button>
              <Button
                size="sm"
                onClick={handleVoidItem}
                disabled={
                  voidingItem ||
                  !voidItemModal.overridePin ||
                  managerApprovers.loading ||
                  managerApprovers.loadFailed ||
                  managerApprovers.approvers.length === 0 ||
                  !(voidItemModal.approverId ?? managerApprovers.selectedApproverId)
                }
                className="bg-red-600 hover:bg-red-700 text-white"
              >
                {voidingItem ? tOrders('voidingItem') : tOrders('confirmVoidItem')}
              </Button>
            </div>
          </div>
        </Overlay>
      )}

      {/* Discount Modal */}
      {discountModal && (
        <Overlay
          onEscape={applyingDiscount ? undefined : () => setDiscountModal(null)}
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50"
        >
          <div className="bg-card rounded-xl border border-border shadow-xl p-6 w-full max-w-sm mx-4">
            <h2 className="text-lg font-bold text-foreground mb-4">
              {tOrders('applyDiscountTitle', { number: discountModal.order.order_number })}
            </h2>

            <div className="space-y-4">
              {/* Discount Type Toggle */}
              <div className="flex rounded-lg overflow-hidden border border-border">
                {isDiscountTypeAllowed(discountMode, 'percentage') && (
                  <button
                    onClick={() => updateDiscountModal({ type: 'percentage', value: 0 })}
                    className={`flex-1 flex items-center justify-center gap-1.5 py-2 text-sm font-medium transition-colors ${
                      discountModal.type === 'percentage'
                        ? 'bg-purple-600 text-white'
                        : 'bg-muted text-muted-foreground hover:bg-muted'
                    }`}
                  >
                    <Percent size={14} />
                    {tCommon('percentage')}
                  </button>
                )}
                {isDiscountTypeAllowed(discountMode, 'amount') && (
                  <button
                    onClick={() => updateDiscountModal({ type: 'amount', value: 0 })}
                    className={`flex-1 flex items-center justify-center gap-1.5 py-2 text-sm font-medium transition-colors ${
                      discountModal.type === 'amount'
                        ? 'bg-purple-600 text-white'
                        : 'bg-muted text-muted-foreground hover:bg-muted'
                    }`}
                  >
                    <Banknote size={14} />
                    {tCommon('amount')}
                  </button>
                )}
              </div>

              {/* Discount Value */}
              <div>
                <label className="block text-sm font-medium text-foreground mb-1">
                  {discountModal.type === 'percentage'
                    ? tOrders('discountPercentageLabel')
                    : tOrders('discountAmountLabel')}
                </label>
                <div className="relative">
                  <span className="absolute start-3 top-1/2 -translate-y-1/2 text-muted-foreground text-sm">
                    {discountModal.type === 'percentage' ? '%' : currency}
                  </span>
                  <input
                    type="number"
                    min={0}
                    max={
                      discountModal.type === 'percentage' ? 100 : Number(discountModal.order.total)
                    }
                    step={getDiscountInputStep(unitAdapter.maxDecimals, discountModal.type)}
                    value={discountModal.value || ''}
                    onChange={(e) => updateDiscountModal({ value: Number(e.target.value) })}
                    placeholder={
                      discountModal.type === 'percentage' ? '0' : unitAdapter.formatInput(0)
                    }
                    className="w-full ps-8 pe-3 py-2 border border-border bg-background text-foreground rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-purple-500 focus:border-transparent"
                  />
                </div>
              </div>

              {/* Discount Reason */}
              <div>
                <label className="block text-sm font-medium text-foreground mb-1">
                  {tCommon('reasonOptional')}
                </label>
                <input
                  type="text"
                  value={discountModal.reason}
                  onChange={(e) => updateDiscountModal({ reason: e.target.value })}
                  placeholder={tOrders('discountReason')}
                  className="w-full px-3 py-2 border border-border bg-background text-foreground rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-purple-500 focus:border-transparent"
                />
              </div>

              {/* Preview */}
              <div className="bg-muted rounded-lg p-3 space-y-1.5">
                <div className="flex justify-between text-sm">
                  <span className="text-muted-foreground">{tCommon('subtotal')}</span>
                  <span className="text-foreground">
                    {fmt(Number(discountModal.order.subtotal))}
                  </span>
                </div>
                <div className="flex justify-between text-sm">
                  <span className="text-muted-foreground">{tCommon('tax')}</span>
                  <span className="text-foreground">
                    {fmt(Number(discountModal.order.tax_amount || 0))}
                  </span>
                </div>
                <div className="flex justify-between text-sm">
                  <span className="text-purple-600 dark:text-purple-400">
                    {tCommon('discount')}
                    {discountModal.type === 'percentage' && discountModal.value > 0 && (
                      <span className="text-muted-foreground ms-1">
                        {tOrders('percentOnSubtotal', { value: discountModal.value })}
                      </span>
                    )}
                  </span>
                  <span className="text-purple-600 dark:text-purple-400">
                    -
                    {fmt(
                      discountModal.type === 'percentage'
                        ? (Number(discountModal.order.subtotal) * discountModal.value) / 100
                        : normalizedDiscountValue,
                    )}
                  </span>
                </div>
                <div className="border-t border-border pt-1.5 flex justify-between text-sm font-bold">
                  <span className="text-foreground">{tOrders('newTotal')}</span>
                  <span className="text-foreground">
                    {fmt(
                      discountModal.type === 'percentage'
                        ? Number(discountModal.order.subtotal) * (1 - discountModal.value / 100) +
                            Number(discountModal.order.tax_amount || 0)
                        : Number(discountModal.order.subtotal) -
                            normalizedDiscountValue +
                            Number(discountModal.order.tax_amount || 0),
                    )}
                  </span>
                </div>
              </div>
            </div>

            {discountModal.order.coupon_code && (
              <p role="status" className="mt-4 text-sm text-amber-700 dark:text-amber-300">
                {tCoupons('replacesCoupon', { code: discountModal.order.coupon_code })}
              </p>
            )}
            {discountRequiresApproval && discountModal.value > 0 && (
              <div className="mt-4 space-y-3">
                <ApproverSelect
                  id="discountApproverSelect"
                  approvers={managerApprovers.approvers}
                  selectedApproverId={discountApproverId ?? managerApprovers.selectedApproverId}
                  onSelectApprover={(id) => {
                    setDiscountApproverId(id);
                    setDiscountPin('');
                  }}
                  loading={managerApprovers.loading}
                  loadFailed={managerApprovers.loadFailed}
                />
                <div>
                  <label className="block text-sm font-medium text-foreground mb-1">
                    {tOrders('managerPinLabel')}
                  </label>
                  <input
                    id="discountPin"
                    type="password"
                    value={discountPin}
                    onChange={(e) => setDiscountPin(e.target.value)}
                    placeholder={tOrders('managerPin')}
                    maxLength={6}
                    className="w-full px-3 py-2 border border-border bg-background text-foreground rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-purple-500 focus:border-transparent"
                  />
                </div>
              </div>
            )}

            <div className="flex justify-end gap-2 mt-6">
              <Button
                variant="outline"
                size="sm"
                onClick={() => {
                  setDiscountModal(null);
                  setDiscountApproverId(null);
                }}
                disabled={applyingDiscount}
              >
                {tCommon('cancel')}
              </Button>
              <Button
                size="sm"
                onClick={() => guardDiscount(handleApplyDiscount)}
                disabled={
                  applyingDiscount ||
                  discountModal.value <= 0 ||
                  (discountRequiresApproval &&
                    (!discountPin ||
                      managerApprovers.loading ||
                      managerApprovers.loadFailed ||
                      managerApprovers.approvers.length === 0 ||
                      !(discountApproverId ?? managerApprovers.selectedApproverId)))
                }
                className="bg-purple-600 hover:bg-purple-700 text-white"
              >
                <Percent size={14} className="me-1.5" />
                {tOrders('applyDiscount')}
              </Button>
            </div>
          </div>
        </Overlay>
      )}

      {/* Add Item Modal */}
      {addItemsOrder && (
        <Overlay
          onEscape={addingItems ? undefined : () => openAddItemsModal(null)}
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50"
        >
          <div className="bg-card rounded-xl border border-border shadow-xl p-6 w-full max-w-lg mx-4 max-h-[80vh] flex flex-col">
            <h2 className="text-lg font-bold text-foreground mb-4">
              {tOrders('addItems')} #<Ltr>{addItemsOrder.order_number}</Ltr>
            </h2>
            {appendOutcomeUnknown && (
              <p
                role="alert"
                className="mb-4 rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-950 dark:border-amber-800/40 dark:bg-amber-950/40 dark:text-amber-100"
              >
                {tPos('appendOutcomeUnknown')} {tPos('appendCompleteCheckOrders')}
              </p>
            )}

            {/* Search */}
            <div className="relative mb-3">
              <Search
                size={16}
                className="absolute start-3 top-1/2 -translate-y-1/2 text-muted-foreground"
              />
              <input
                type="text"
                placeholder={tOrders('searchMenu')}
                value={productSearch}
                onChange={(e) => setProductSearch(e.target.value)}
                className="w-full ps-9 pe-3 py-2 border border-border bg-background text-foreground rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-green-500 focus:border-transparent"
              />
            </div>

            {/* Product list */}
            <div className="flex-1 overflow-y-auto border border-border rounded-lg p-1 space-y-0.5 mb-3 max-h-48">
              {products
                .filter(
                  (p) =>
                    !productSearch || p.name.toLowerCase().includes(productSearch.toLowerCase()),
                )
                .map((product: Product) => (
                  <button
                    key={product.id}
                    onClick={() => handleAddItemToSelection(product)}
                    className="w-full flex items-center justify-between px-3 py-2 rounded-md hover:bg-green-50 dark:hover:bg-green-950/40 text-start transition-colors"
                  >
                    <div>
                      <span className="text-sm font-medium text-foreground">{product.name}</span>
                      {product.price && (
                        <span className="text-xs text-muted-foreground ms-2">
                          {fmt(Number(product.price))}
                        </span>
                      )}
                    </div>
                    <Plus size={14} className="text-green-600 dark:text-green-400" />
                  </button>
                ))}
              {products.filter(
                (p) => !productSearch || p.name.toLowerCase().includes(productSearch.toLowerCase()),
              ).length === 0 && (
                <div className="px-3 py-4 text-sm text-muted-foreground text-center">
                  {tOrders('noItemsFound')}
                </div>
              )}
            </div>

            {/* Selected items */}
            {selectedItems.length > 0 && (
              <div className="space-y-2 mb-3">
                <p className="text-xs font-medium text-muted-foreground uppercase">
                  {tOrders('selectedItems')}
                </p>
                {selectedItems.map((item) => (
                  <div key={item.key} className="flex items-center gap-2 bg-muted rounded-lg p-2">
                    <div className="flex-1 min-w-0">
                      <span className="text-sm font-medium text-foreground truncate block">
                        {item.variant
                          ? `${item.product.name} (${item.variant.name})`
                          : item.product.name}
                      </span>
                      {item.addons.length > 0 && (
                        <span className="text-xs text-muted-foreground truncate block">
                          {item.addons.map((a) => a.name).join(', ')}
                        </span>
                      )}
                      <OrderSelectionNote
                        mode={itemNoteMode}
                        item={item}
                        onChange={(note) => handleUpdateSelectionNotes(item.key, note)}
                      />
                    </div>
                    <div className="flex items-center gap-1">
                      <button
                        onClick={() => handleUpdateSelectionQty(item.key, item.quantity - 1)}
                        className="w-6 h-6 rounded bg-card border border-border text-foreground text-xs hover:bg-accent"
                      >
                        -
                      </button>
                      <span className="w-6 text-center text-sm font-medium">{item.quantity}</span>
                      <button
                        onClick={() => handleUpdateSelectionQty(item.key, item.quantity + 1)}
                        className="w-6 h-6 rounded bg-card border border-border text-foreground text-xs hover:bg-accent"
                      >
                        +
                      </button>
                    </div>
                    <button
                      onClick={() => handleRemoveFromSelection(item.key)}
                      className="p-1 rounded hover:bg-red-50 dark:hover:bg-red-950/40 text-red-500 dark:text-red-400 hover:text-red-600 dark:hover:text-red-300"
                    >
                      <Trash2 size={14} />
                    </button>
                  </div>
                ))}
              </div>
            )}

            {/* Actions */}
            <div className="flex justify-end gap-2 pt-2 border-t border-border">
              <Button variant="outline" size="sm" onClick={() => openAddItemsModal(null)}>
                {tCommon('cancel')}
              </Button>
              <Button
                size="sm"
                onClick={handleSubmitAddItems}
                disabled={selectedItems.length === 0 || addingItems}
                className="bg-green-600 hover:bg-green-700 text-white"
              >
                <Plus size={14} className="me-1.5" />
                {addingItems
                  ? tOrders('adding')
                  : tOrders('addItemsCount', { count: selectedItems.length })}
              </Button>
            </div>
          </div>
        </Overlay>
      )}
      {pendingAppend && pendingAppend.userId === activeUserId && (
        <OrdersPendingAppendDialog
          key={pendingAppend.idempotencyKey}
          attempt={pendingAppend}
          getStorage={getAppendAttemptStorage}
          attemptRef={addItemsAttemptRef}
          setOutcomeUnknown={setAppendOutcomeUnknown}
          withSplitCheck={withSplitCheck}
          printKitchenItems={printAppendedItemsKotIfEnabled}
          refreshOrders={() => fetchOrders(undefined, { refreshLoadedPages: true })}
          onClose={() => setPendingAppend(null)}
          onOpenOrder={() => openAddItemsModal(null)}
        />
      )}
      {addonPickerProduct && (
        <AddonModal
          product={addonPickerProduct}
          currency={currency}
          onlinePlatformSelected={Boolean(addItemsOrder?.online_platform)}
          onAdd={handleAddonPickerAdd}
          onClose={() => setAddonPickerProduct(null)}
        />
      )}
      {createCustomerOrderId !== null && (
        <CreateCustomerModal
          initialSearch={createCustomerSearch}
          onClose={() => {
            setCreateCustomerOrderId(null);
            setCreateCustomerSearch('');
          }}
          onCreated={async (newCustomer) => {
            const orderId = createCustomerOrderId;
            setCreateCustomerOrderId(null);
            setCreateCustomerSearch('');
            await handleLinkCustomer(orderId, String(newCustomer.id));
          }}
        />
      )}
      {ConfirmDialog}
      {SplitCheckDialog}
    </div>
  );
}
