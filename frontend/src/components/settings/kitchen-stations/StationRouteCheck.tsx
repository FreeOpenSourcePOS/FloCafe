'use client';

import { useState } from 'react';
import { useTranslations } from 'use-intl';
import api from '@/lib/api';
import { Input } from '@/components/ui/input';
import type { MenuProduct } from './routing';

interface RoutePreviewRow {
  station_name: string;
  printer_name: string | null;
  is_default: boolean;
}

interface StationRouteCheckProps {
  products: MenuProduct[];
  defaultPrinterName: string | undefined;
  /** Changes whenever the stations change so an old answer is not shown for a new setup. */
  stationsKey: string;
}

export function StationRouteCheck({
  products,
  defaultPrinterName,
  stationsKey,
}: StationRouteCheckProps) {
  const t = useTranslations('settings');
  const [query, setQuery] = useState('');
  const [result, setResult] = useState<{
    product: MenuProduct;
    places: string[];
    key: string;
  } | null>(null);
  const [failed, setFailed] = useState(false);

  const needle = query.trim().toLowerCase();
  const matches = needle
    ? products.filter((p) => p.name.toLowerCase().includes(needle)).slice(0, 8)
    : [];

  const check = async (product: MenuProduct) => {
    setFailed(false);
    try {
      const res = await api.get('/kitchen-stations/route-preview', {
        params: { product_id: product.id },
      });
      const rows = (res.data ?? []) as RoutePreviewRow[];
      const places = rows.map((row) => {
        if (row.is_default) {
          return t('stationCheckDefaultPlace', {
            printer: defaultPrinterName || t('stationNoPrinterConfigured'),
          });
        }
        return row.printer_name ? `${row.station_name} (${row.printer_name})` : row.station_name;
      });
      setResult({ product, places, key: stationsKey });
      setQuery('');
    } catch {
      setResult(null);
      setFailed(true);
    }
  };

  const current = result && result.key === stationsKey ? result : null;
  return (
    <div className="mt-6 border-t border-border pt-4">
      <h3 className="text-sm font-medium text-foreground">{t('stationCheckTitle')}</h3>
      <Input
        type="search"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        placeholder={t('stationCheckSearch')}
        aria-label={t('stationCheckSearch')}
        className="mt-2 min-h-11"
      />
      {matches.length > 0 ? (
        <ul className="mt-1 rounded-lg border border-border">
          {matches.map((product) => (
            <li key={product.id}>
              <button
                type="button"
                onClick={() => void check(product)}
                className="min-h-11 w-full px-3 text-start text-sm hover:bg-muted"
              >
                {product.name}
              </button>
            </li>
          ))}
        </ul>
      ) : needle ? (
        <p className="mt-2 text-xs text-muted-foreground">{t('stationNoMatches')}</p>
      ) : null}
      <p aria-live="polite" className="mt-2 text-sm text-foreground">
        {current
          ? current.places.length === 0
            ? t('stationCheckReadyMade', { item: current.product.name })
            : t('stationCheckResult', {
                item: current.product.name,
                places: current.places.join(', '),
              })
          : failed
            ? t('stationCheckFailed')
            : null}
      </p>
    </div>
  );
}
