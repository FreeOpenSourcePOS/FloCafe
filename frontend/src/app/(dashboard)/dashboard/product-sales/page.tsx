'use client';

import { Suspense, useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { ArrowDown, ArrowLeft, ArrowUp, TrendingUp } from 'lucide-react';
import { useTranslations } from 'use-intl';
import api from '@/lib/api';
import { useAuthStore } from '@/store/auth';
import { tenantCan } from '@/lib/permissions';
import { isIsoDate } from '@/lib/iso-date';
import { Ltr } from '@/components/layout/Ltr';
import { Button } from '@/components/ui/button';
import { TopProductRow, type TopProduct } from '@/components/dashboard/TopProductRow';

const PAGE_SIZE = 50;
const SEARCH_DEBOUNCE_MS = 300;

type SortKey = 'quantity' | 'revenue' | 'orders' | 'profit';
type SortDir = 'asc' | 'desc';
interface CategoryOption {
  id: string;
  name: string;
}
interface TopProductsPage {
  topProducts?: TopProduct[];
  total_count?: number;
}

function ProductSales() {
  const t = useTranslations('dashboard');
  const tCommon = useTranslations('common');
  const tOrders = useTranslations('orders');
  const tInventory = useTranslations('inventory');
  const tRetry = useTranslations('errorRecovery.actions');
  const params = useSearchParams();
  const currentTenant = useAuthStore((s) => s.currentTenant);
  const canViewReports = tenantCan(currentTenant, 'reports.view');
  const canViewFinancials = tenantCan(currentTenant, 'reports.financial.view');
  const startParam = params.get('start');
  const endParam = params.get('end');
  // Without a real range the API defaults both ends to today.
  const valid = isIsoDate(startParam) && isIsoDate(endParam);
  const start = valid ? startParam : null;
  const end = valid ? endParam : null;

  const [searchInput, setSearchInput] = useState('');
  const [search, setSearch] = useState('');
  const [categoryId, setCategoryId] = useState('');
  const [categories, setCategories] = useState<CategoryOption[]>([]);
  const [sortBy, setSortBy] = useState<SortKey>('quantity');
  const [sortDir, setSortDir] = useState<SortDir>('desc');
  const [products, setProducts] = useState<TopProduct[] | null>(null);
  const [total, setTotal] = useState(0);
  const [failed, setFailed] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [reloadToken, setReloadToken] = useState(0);
  const latest = useRef(0);

  useEffect(() => {
    const timer = setTimeout(() => setSearch(searchInput.trim()), SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [searchInput]);

  useEffect(() => {
    if (!canViewReports) return;
    api
      .get('/categories')
      .then(({ data }) => setCategories(data.categories ?? []))
      .catch(() => setCategories([]));
  }, [canViewReports]);

  const fetchPage = useCallback(
    (offset: number, signal?: AbortSignal) =>
      api.get<TopProductsPage>('/reports/topProducts', {
        params: {
          ...(start && end && { start_date: start, end_date: end }),
          limit: PAGE_SIZE,
          offset,
          sort_by: sortBy,
          sort_dir: sortDir,
          ...(search && { search }),
          ...(categoryId && { category_id: categoryId }),
        },
        signal,
      }),
    [start, end, sortBy, sortDir, search, categoryId],
  );

  useEffect(() => {
    // Nothing is rendered without reports.view, so revoked access never shows stale figures.
    if (!canViewReports) return;
    const controller = new AbortController();
    const request = ++latest.current;
    fetchPage(0, controller.signal)
      .then(({ data }) => {
        if (request !== latest.current) return;
        setFailed(false);
        setProducts(data.topProducts ?? []);
        setTotal(data.total_count ?? data.topProducts?.length ?? 0);
      })
      .catch(() => {
        if (request !== latest.current || controller.signal.aborted) return;
        setProducts(null);
        setFailed(true);
      });
    return () => controller.abort();
  }, [canViewReports, fetchPage, reloadToken]);

  const loadMore = async () => {
    if (!products) return;
    const request = latest.current;
    setLoadingMore(true);
    try {
      const { data } = await fetchPage(products.length);
      if (request === latest.current) {
        setProducts((current) => [...(current ?? []), ...(data.topProducts ?? [])]);
        setTotal(data.total_count ?? total);
      }
    } catch {
      if (request === latest.current) setFailed(true);
    } finally {
      setLoadingMore(false);
    }
  };

  const chooseSort = (key: SortKey) => {
    if (key === sortBy) setSortDir((dir) => (dir === 'desc' ? 'asc' : 'desc'));
    else {
      setSortBy(key);
      setSortDir('desc');
    }
  };
  const sortOptions: Array<[SortKey, string]> = [
    ['quantity', tInventory('quantity')],
    ['revenue', t('sales')],
    ['orders', t('orders')],
    ...(canViewFinancials ? [['profit', t('grossProfit')] as [SortKey, string]] : []),
  ];
  const backHref =
    start && end
      ? `/dashboard?start=${encodeURIComponent(start)}&end=${encodeURIComponent(end)}`
      : '/dashboard';

  if (!canViewReports) return null;
  return (
    <div className="mx-auto max-w-3xl p-4 md:p-6">
      <div className="mb-4 flex items-center gap-3">
        <Link
          href={backHref}
          aria-label={tCommon('back')}
          className="touch-target flex items-center justify-center rounded-lg text-muted-foreground hover:text-foreground"
        >
          <ArrowLeft size={18} className="rtl-flip" />
        </Link>
        <div>
          <h1 className="text-lg font-semibold text-foreground">{t('topProducts')}</h1>
          {start && end && (
            <Ltr>
              <p className="text-xs tabular-nums text-muted-foreground">
                {start === end ? start : `${start} – ${end}`}
              </p>
            </Ltr>
          )}
        </div>
      </div>

      <div className="mb-3 flex flex-wrap items-center gap-2">
        <input
          type="search"
          value={searchInput}
          onChange={(e) => setSearchInput(e.target.value)}
          placeholder={tOrders('editSearchProducts')}
          aria-label={tCommon('search')}
          className="min-h-11 min-w-0 flex-1 rounded-xl border border-border bg-card px-3 text-sm"
        />
        {categories.length > 0 && (
          <select
            value={categoryId}
            onChange={(e) => setCategoryId(e.target.value)}
            aria-label={tOrders('allCategories')}
            className="min-h-11 rounded-xl border border-border bg-card px-3 text-sm"
          >
            <option value="">{tOrders('allCategories')}</option>
            {categories.map((category) => (
              <option key={category.id} value={category.id}>
                {category.name}
              </option>
            ))}
          </select>
        )}
      </div>
      <div className="mb-3 flex flex-wrap gap-2">
        {sortOptions.map(([key, label]) => (
          <Button
            key={key}
            type="button"
            size="sm"
            variant={sortBy === key ? 'default' : 'outline'}
            onClick={() => chooseSort(key)}
            className="min-h-11 rounded-xl"
          >
            {label}
            {sortBy === key &&
              (sortDir === 'desc' ? (
                <ArrowDown size={14} className="ms-1" />
              ) : (
                <ArrowUp size={14} className="ms-1" />
              ))}
          </Button>
        ))}
      </div>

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
        {products === null ? null : products.length === 0 ? (
          <div className="flex min-h-48 flex-col items-center justify-center px-6 py-10 text-center">
            <span className="mb-3 flex size-12 items-center justify-center rounded-2xl bg-muted text-muted-foreground">
              <TrendingUp size={23} />
            </span>
            <p className="text-sm font-medium text-foreground">{t('productSalesEmpty')}</p>
          </div>
        ) : (
          <div className="divide-y divide-border">
            {products.map((product) => (
              <TopProductRow
                key={product.product_id}
                product={product}
                canViewFinancials={canViewFinancials}
              />
            ))}
          </div>
        )}
      </div>
      {products && products.length > 0 && (
        <div className="mt-3 flex flex-col items-center gap-2">
          <p className="text-xs tabular-nums text-muted-foreground">
            {t('productSalesShowing', { shown: products.length, total })}
          </p>
          {products.length < total && (
            <Button
              type="button"
              variant="outline"
              disabled={loadingMore}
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
