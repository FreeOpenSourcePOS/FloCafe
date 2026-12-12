'use client';

import { Suspense, useEffect, useState } from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { ArrowLeft, TrendingUp } from 'lucide-react';
import { useTranslations } from 'use-intl';
import api from '@/lib/api';
import { useAuthStore } from '@/store/auth';
import { tenantCan } from '@/lib/permissions';
import { Ltr } from '@/components/layout/Ltr';
import { TopProductRow, type TopProduct } from '@/components/dashboard/TopProductRow';

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const PRODUCT_LIMIT = 100;

function ProductSales() {
  const t = useTranslations('dashboard');
  const params = useSearchParams();
  const currentTenant = useAuthStore((s) => s.currentTenant);
  const canViewFinancials = tenantCan(currentTenant, 'reports.financial.view');
  const startParam = params.get('start');
  const endParam = params.get('end');
  // Without a valid range the API defaults both ends to today.
  const valid = !!startParam && !!endParam && ISO_DATE.test(startParam) && ISO_DATE.test(endParam);
  const start = valid ? startParam : null;
  const end = valid ? endParam : null;
  const [products, setProducts] = useState<TopProduct[] | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    api
      .get('/reports/topProducts', {
        params: { ...(start && end && { start_date: start, end_date: end }), limit: PRODUCT_LIMIT },
        signal: controller.signal,
      })
      .then(({ data }) => setProducts(data.topProducts ?? []))
      .catch(() => {
        if (!controller.signal.aborted) setProducts([]);
      });
    return () => controller.abort();
  }, [start, end]);

  return (
    <div className="mx-auto max-w-3xl p-4 md:p-6">
      <div className="mb-4 flex items-center gap-3">
        <Link
          href="/dashboard"
          aria-label={t('title')}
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
      <div className="overflow-hidden rounded-2xl border border-border bg-card">
        {products === null ? null : products.length === 0 ? (
          <div className="flex min-h-48 flex-col items-center justify-center px-6 py-10 text-center">
            <span className="mb-3 flex size-12 items-center justify-center rounded-2xl bg-muted text-muted-foreground">
              <TrendingUp size={23} />
            </span>
            <p className="text-sm font-medium text-foreground">{t('noSalesYet')}</p>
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
