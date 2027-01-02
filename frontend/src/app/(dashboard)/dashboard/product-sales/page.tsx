'use client';

import { Suspense, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import toast from 'react-hot-toast';
import { ArrowDown, ArrowLeft, ArrowUp, TrendingUp } from 'lucide-react';
import { useTranslations } from 'use-intl';
import { businessDateForInstant } from '@shared/business-date';
import api from '@/lib/api';
import { useAuthStore } from '@/store/auth';
import { tenantCan } from '@/lib/permissions';
import { isIsoDate } from '@/lib/iso-date';
import { toCsv } from '@/lib/cash-variance';
import { downloadBlob } from '@/lib/download';
import { shiftBusinessDate } from '@/lib/my-reports';
import { Ltr } from '@/components/layout/Ltr';
import { Button } from '@/components/ui/button';
import { TopProductRow, type TopProduct } from '@/components/dashboard/TopProductRow';
import {
  ItemSalesFilters,
  type ItemSalesFilterValues,
} from '@/components/reports/ItemSalesFilters';
import { ItemSalesGroupList } from '@/components/reports/ItemSalesGroupList';
import {
  UNASSIGNED_ID,
  UNCATEGORIZED_ID,
  type DatePreset,
  type ItemSalesGroup,
  type ItemSalesRow,
  type ItemSalesTotals,
  type NamedOption,
} from '@/components/reports/item-sales';

const PAGE_SIZE = 50;
const EXPORT_PAGE_SIZE = 100;
const DEBOUNCE_MS = 300;
const NO_FILTERS: ItemSalesFilterValues = {
  search: '',
  categoryId: '',
  staffId: '',
  productIds: [],
  minPrice: '',
};
const ROW_VALUE = {
  quantity: 'total_quantity',
  revenue: 'total_revenue',
  orders: 'order_count',
} as const;

type SortKey = 'quantity' | 'revenue' | 'orders' | 'profit';
type SortDir = 'asc' | 'desc';
interface TopProductsPage {
  topProducts?: TopProduct[];
  total_count?: number;
  money_masked?: boolean;
}
interface GroupPage {
  rows?: ItemSalesRow[];
  totals: ItemSalesTotals;
  money_masked?: boolean;
}
interface Result {
  key: string;
  group: ItemSalesGroup;
  masked: boolean;
  products: TopProduct[];
  total: number;
  rows: ItemSalesRow[];
  totals: ItemSalesTotals | null;
}

function ProductSales() {
  const t = useTranslations('dashboard');
  const tCommon = useTranslations('common');
  const tInventory = useTranslations('inventory');
  const tNav = useTranslations('nav');
  const tProducts = useTranslations('products');
  const tTables = useTranslations('tables');
  const tVariance = useTranslations('cashVariance');
  const tRetry = useTranslations('errorRecovery.actions');
  const params = useSearchParams();
  const currentTenant = useAuthStore((s) => s.currentTenant);
  const canViewReports = tenantCan(currentTenant, 'reports.view');
  const canViewFinancials = tenantCan(currentTenant, 'reports.financial.view');

  const [nowInstant] = useState(() => new Date());
  const today = businessDateForInstant({
    instant: nowInstant,
    timezone: currentTenant?.timezone || Intl.DateTimeFormat().resolvedOptions().timeZone,
    startTime: currentTenant?.business_day_start_time || '00:00',
  });
  const startParam = params.get('start');
  const endParam = params.get('end');
  const urlRange =
    isIsoDate(startParam) && isIsoDate(endParam) ? { from: startParam, to: endParam } : null;
  const [preset, setPreset] = useState<DatePreset>(urlRange ? 'custom' : 'today');
  const [customRange, setCustomRange] = useState(urlRange ?? { from: today, to: today });
  const yesterday = shiftBusinessDate(today, -1);
  const { from, to } = {
    today: { from: today, to: today },
    yesterday: { from: yesterday, to: yesterday },
    last_7_days: { from: shiftBusinessDate(today, -6), to: today },
    last_30_days: { from: shiftBusinessDate(today, -29), to: today },
    custom: customRange,
  }[preset];

  const groupParam = params.get('group');
  const [group, setGroup] = useState<ItemSalesGroup>(
    groupParam === 'staff' || groupParam === 'category' ? groupParam : 'products',
  );
  const [filters, setFilters] = useState(NO_FILTERS);
  const [search, setSearch] = useState('');
  const [minPrice, setMinPrice] = useState('');
  const [categories, setCategories] = useState<NamedOption[]>([]);
  const [staff, setStaff] = useState<NamedOption[]>([]);
  const [sortBy, setSortBy] = useState<SortKey>('quantity');
  const [sortDir, setSortDir] = useState<SortDir>('desc');
  const [result, setResult] = useState<Result | null>(null);
  const [failed, setFailed] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [reloadToken, setReloadToken] = useState(0);
  const latest = useRef(0);

  useEffect(() => {
    const timer = setTimeout(() => {
      setSearch(filters.search.trim());
      setMinPrice(Number(filters.minPrice) > 0 ? String(Number(filters.minPrice)) : '');
    }, DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [filters.search, filters.minPrice]);

  useEffect(() => {
    if (!canViewReports) return;
    api
      .get('/categories')
      .then(({ data }) => setCategories(data.categories ?? []))
      .catch(() => setCategories([]));
    api
      .get('/item-sales/options')
      .then(({ data }) => setStaff(data.staff ?? []))
      .catch(() => setStaff([]));
  }, [canViewReports]);

  // Serialized so that only a change in what the server is asked triggers a reload.
  const queryKey = JSON.stringify({
    start_date: from,
    end_date: to,
    ...(search && { search }),
    ...(filters.categoryId && { category_id: filters.categoryId }),
    ...(filters.staffId && { staff_id: filters.staffId }),
    ...(filters.productIds.length > 0 && { product_ids: filters.productIds.join(',') }),
    ...(minPrice && { min_price: minPrice }),
    ...(group === 'products' ? { sort_by: sortBy, sort_dir: sortDir } : { group_by: group }),
  });

  useEffect(() => {
    // Nothing is rendered without reports.view, so revoked access never shows stale figures.
    if (!canViewReports) return;
    const controller = new AbortController();
    const request = ++latest.current;
    const query = JSON.parse(queryKey);
    const empty = { key: queryKey, products: [], total: 0, rows: [], totals: null };
    const load: Promise<Result> = query.group_by
      ? api
          .get<GroupPage>('/item-sales', { params: query, signal: controller.signal })
          .then(({ data }) => ({
            ...empty,
            group: query.group_by,
            masked: data.money_masked === true,
            rows: data.rows ?? [],
            totals: data.totals,
          }))
      : api
          .get<TopProductsPage>('/reports/topProducts', {
            params: { ...query, limit: PAGE_SIZE, offset: 0 },
            signal: controller.signal,
          })
          .then(({ data }) => ({
            ...empty,
            group: 'products' as const,
            masked: data.money_masked === true,
            products: data.topProducts ?? [],
            total: data.total_count ?? data.topProducts?.length ?? 0,
          }));
    load
      .then((next) => {
        if (request !== latest.current) return;
        setFailed(false);
        setResult(next);
      })
      .catch(() => {
        if (request !== latest.current || controller.signal.aborted) return;
        setResult(null);
        setFailed(true);
      });
    return () => controller.abort();
  }, [canViewReports, queryKey, reloadToken]);

  const shown = result?.group === group ? result : null;
  const fresh = shown?.key === queryKey;
  const masked = shown?.masked ?? false;
  const activeSort: SortKey =
    (masked && sortBy === 'revenue') || (group !== 'products' && sortBy === 'profit')
      ? 'quantity'
      : sortBy;

  const rows = useMemo(() => {
    const key = activeSort === 'profit' ? 'total_quantity' : ROW_VALUE[activeSort];
    const sign = sortDir === 'asc' ? 1 : -1;
    return (result?.rows ?? [])
      .map((row) => {
        if (row.id === UNASSIGNED_ID) return { ...row, name: tTables('floorplanUnassigned') };
        if (row.id === UNCATEGORIZED_ID) return { ...row, name: t('itemSalesUncategorized') };
        return row;
      })
      .sort((a, b) => ((a[key] ?? 0) - (b[key] ?? 0)) * sign || a.name.localeCompare(b.name));
  }, [result, activeSort, sortDir, t, tTables]);

  const loadMore = async () => {
    if (!shown || !fresh) return;
    const request = latest.current;
    setLoadingMore(true);
    try {
      const { data } = await api.get<TopProductsPage>('/reports/topProducts', {
        params: { ...JSON.parse(queryKey), limit: PAGE_SIZE, offset: shown.products.length },
      });
      if (request === latest.current) {
        setResult(
          (current) =>
            current && {
              ...current,
              products: [...current.products, ...(data.topProducts ?? [])],
              total: data.total_count ?? current.total,
            },
        );
      }
    } catch {
      if (request === latest.current) setFailed(true);
    } finally {
      setLoadingMore(false);
    }
  };

  const exportCsv = async () => {
    if (!shown) return;
    setExporting(true);
    try {
      const nameHeader = {
        products: tInventory('product'),
        staff: tNav('staff'),
        category: tProducts('columnCategory'),
      }[group];
      const header = [nameHeader, tInventory('quantity'), t('sales'), t('orders')];
      const line = (name: string, value: ItemSalesTotals) => [
        name,
        value.total_quantity,
        value.total_revenue,
        value.order_count,
      ];
      let body: Array<Array<string | number | null>>;
      if (group === 'products') {
        const all: TopProduct[] = [];
        for (;;) {
          const { data } = await api.get<TopProductsPage>('/reports/topProducts', {
            params: { ...JSON.parse(queryKey), limit: EXPORT_PAGE_SIZE, offset: all.length },
          });
          const page = data.topProducts ?? [];
          all.push(...page);
          if (page.length === 0 || all.length >= (data.total_count ?? 0)) break;
        }
        body = all.map((p) => line(p.product_name, p));
      } else {
        body = rows.map((row) => line(row.name, row));
        if (shown.totals) body.push(line(tCommon('total'), shown.totals));
      }
      downloadBlob(
        new Blob([toCsv([header, ...body])], { type: 'text/csv;charset=utf-8' }),
        `item-sales-${group}-${from}_${to}.csv`,
      );
    } catch {
      toast.error(t('productSalesLoadFailed'));
    } finally {
      setExporting(false);
    }
  };

  const changeFilters = (patch: Partial<ItemSalesFilterValues>) =>
    setFilters((current) => ({ ...current, ...patch }));
  const clearFilters = () => {
    setFilters(NO_FILTERS);
    setSearch('');
    setMinPrice('');
  };
  const drillDown = (id: string) => {
    changeFilters(group === 'staff' ? { staffId: id } : { categoryId: id });
    setResult(null);
    setGroup('products');
  };
  const chooseSort = (key: SortKey) => {
    if (key === activeSort) setSortDir((dir) => (dir === 'desc' ? 'asc' : 'desc'));
    else {
      setSortBy(key);
      setSortDir('desc');
    }
  };
  const groupOptions: Array<[ItemSalesGroup, string]> = [
    ['products', tNav('products')],
    ['staff', tNav('staff')],
    ['category', tProducts('tabCategories')],
  ];
  const sortOptions: Array<[SortKey, string]> = [
    ['quantity', tInventory('quantity')],
    ...(masked ? [] : [['revenue', t('sales')] as [SortKey, string]]),
    ['orders', t('orders')],
    ...(canViewFinancials && group === 'products'
      ? [['profit', t('grossProfit')] as [SortKey, string]]
      : []),
  ];
  const count = group === 'products' ? (shown?.products.length ?? 0) : rows.length;

  if (!canViewReports) return null;
  return (
    <div className="mx-auto max-w-3xl p-4 md:p-6">
      <div className="mb-4 flex items-center gap-3">
        <Link
          href={`/dashboard?start=${from}&end=${to}`}
          aria-label={tCommon('back')}
          className="touch-target flex items-center justify-center rounded-lg text-muted-foreground hover:text-foreground"
        >
          <ArrowLeft size={18} className="rtl-flip" />
        </Link>
        <div className="min-w-0 flex-1">
          <h1 className="text-lg font-semibold text-foreground">
            {t(group === 'staff' ? 'itemSalesByStaffLink' : 'topProducts')}
          </h1>
          <Ltr>
            <p className="text-xs tabular-nums text-muted-foreground">
              {from === to ? from : `${from} – ${to}`}
            </p>
          </Ltr>
        </div>
        <Button
          type="button"
          variant="outline"
          disabled={!fresh || count === 0 || exporting}
          onClick={() => void exportCsv()}
          className="min-h-11 rounded-xl"
        >
          {tVariance('exportCsv')}
        </Button>
      </div>

      <div role="group" aria-label={t('itemSalesGroupBy')} className="mb-3 flex flex-wrap gap-2">
        {groupOptions.map(([key, label]) => (
          <Button
            key={key}
            type="button"
            variant={group === key ? 'default' : 'outline'}
            aria-pressed={group === key}
            onClick={() => setGroup(key)}
            className="min-h-11 flex-1 rounded-xl"
          >
            {label}
          </Button>
        ))}
      </div>
      <ItemSalesFilters
        preset={preset}
        range={{ from, to }}
        onPreset={(next) => {
          if (next === 'custom') setCustomRange({ from, to });
          setPreset(next);
        }}
        onRange={setCustomRange}
        values={filters}
        onChange={changeFilters}
        onClear={clearFilters}
        categories={categories}
        staff={staff}
      />
      <div className="mb-3 flex flex-wrap gap-2">
        {sortOptions.map(([key, label]) => (
          <Button
            key={key}
            type="button"
            size="sm"
            variant={activeSort === key ? 'default' : 'outline'}
            onClick={() => chooseSort(key)}
            className="min-h-11 rounded-xl"
          >
            {label}
            {activeSort === key &&
              (sortDir === 'desc' ? (
                <ArrowDown size={14} className="ms-1" />
              ) : (
                <ArrowUp size={14} className="ms-1" />
              ))}
          </Button>
        ))}
      </div>

      {(group === 'staff' || filters.staffId) && (
        <p className="mb-3 text-xs text-muted-foreground">{t('itemSalesCreditNote')}</p>
      )}
      {masked && (
        <p className="mb-3 text-sm text-muted-foreground" data-testid="item-sales-masked">
          {tVariance('moneyHidden')}
        </p>
      )}
      {failed && (
        <div
          role="alert"
          className="mb-3 flex items-center justify-between gap-3 rounded-xl border border-red-300 bg-red-50 px-4 py-3 text-sm text-red-900 dark:border-red-500/40 dark:bg-red-950/30 dark:text-red-200"
        >
          <span>{t('productSalesLoadFailed')}</span>
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => setReloadToken((n) => n + 1)}
          >
            {tRetry('retry')}
          </Button>
        </div>
      )}
      <div className="overflow-hidden rounded-2xl border border-border bg-card">
        {!shown ? null : count === 0 ? (
          <div className="flex min-h-48 flex-col items-center justify-center px-6 py-10 text-center">
            <span className="mb-3 flex size-12 items-center justify-center rounded-2xl bg-muted text-muted-foreground">
              <TrendingUp size={23} />
            </span>
            <p className="text-sm font-medium text-foreground">{t('productSalesEmpty')}</p>
          </div>
        ) : group === 'products' ? (
          <div className="divide-y divide-border">
            {shown.products.map((product) => (
              <TopProductRow
                key={product.product_id}
                product={product}
                canViewFinancials={canViewFinancials}
              />
            ))}
          </div>
        ) : (
          shown.totals && (
            <ItemSalesGroupList rows={rows} totals={shown.totals} onSelect={drillDown} />
          )
        )}
      </div>
      {group === 'products' && shown && shown.products.length > 0 && (
        <div className="mt-3 flex flex-col items-center gap-2">
          <p className="text-xs tabular-nums text-muted-foreground">
            {t('productSalesShowing', { shown: shown.products.length, total: shown.total })}
          </p>
          {shown.products.length < shown.total && (
            <Button
              type="button"
              variant="outline"
              disabled={loadingMore || !fresh}
              onClick={() => void loadMore()}
              className="min-h-11 rounded-xl"
            >
              {t('productSalesLoadMore')}
            </Button>
          )}
        </div>
      )}
    </div>
  );
}

export default function ProductSalesPage() {
  return (
    <Suspense fallback={null}>
      <ProductSales />
    </Suspense>
  );
}
