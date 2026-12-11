'use client';

import { useEffect, useState } from 'react';
import toast from 'react-hot-toast';
import { useTranslations } from 'use-intl';
import { Button } from '@/components/ui/button';
import api from '@/lib/api';
import type { PendingMapping } from '@/lib/partners';
import { INPUT_CLASS, errorMessage } from './shared';

interface Product {
  id: string;
  name: string;
}

/** One-screen fix-up: match each unmatched partner item to a product, then release the order. */
export function PartnerMappingList({
  pending,
  onChange,
}: {
  pending: PendingMapping[];
  onChange: () => Promise<void>;
}) {
  const t = useTranslations('partners');
  const [products, setProducts] = useState<Product[]>([]);
  const [choice, setChoice] = useState<Record<string, string>>({});

  useEffect(() => {
    if (pending.length === 0) return;
    api
      .get('/products')
      .then(({ data }) => setProducts(data.products ?? []))
      .catch(() => setProducts([]));
  }, [pending.length]);

  if (pending.length === 0) return null;

  const release = async (order: PendingMapping) => {
    const mappings = order.unmapped
      .filter((ref) => ref.kind === 'item')
      .map((ref) => ({
        kind: 'item',
        external_id: ref.external_id,
        product_id: choice[`${order.id}:${ref.external_id}`],
      }));
    try {
      await api.post(`/partners/mappings/pending/${order.id}/resolve`, { mappings });
      await onChange();
    } catch (error) {
      toast.error(errorMessage(error, t('failed')));
    }
  };

  return (
    <section className="space-y-3 rounded-lg border border-amber-500 bg-amber-500/10 p-3">
      <h3 className="font-medium">{t('mappingTitle')}</h3>
      <p className="text-muted-foreground">{t('mappingHelp')}</p>
      {pending.map((order) => (
        <div key={order.id} className="space-y-2">
          <p className="text-xs" dir="ltr">
            {order.provider} · {order.external_order_id}
          </p>
          {order.unmapped.map((ref) => (
            <label key={`${ref.kind}:${ref.external_id}`} className="flex items-center gap-2">
              <span className="min-w-32" dir="auto">
                {ref.name}
              </span>
              <select
                className={INPUT_CLASS}
                aria-label={ref.name}
                value={choice[`${order.id}:${ref.external_id}`] ?? ''}
                onChange={(e) =>
                  setChoice({ ...choice, [`${order.id}:${ref.external_id}`]: e.target.value })
                }
              >
                <option value="">{t('chooseProduct')}</option>
                {products.map((product) => (
                  <option key={product.id} value={product.id}>
                    {product.name}
                  </option>
                ))}
              </select>
            </label>
          ))}
          <Button onClick={() => release(order)}>{t('matchRelease')}</Button>
        </div>
      ))}
    </section>
  );
}
