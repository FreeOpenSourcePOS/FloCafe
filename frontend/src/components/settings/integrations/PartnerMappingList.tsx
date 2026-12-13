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

interface Suggestion {
  external_id: string;
  candidates: { product_id: string; name: string; variant_id: string | null }[];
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
  const [variant, setVariant] = useState<Record<string, string>>({});
  const [suggested, setSuggested] = useState<Record<string, Suggestion['candidates'][number]>>({});

  useEffect(() => {
    if (pending.length === 0) return;
    api
      .get('/products')
      .then(({ data }) => setProducts(data.products ?? []))
      .catch(() => setProducts([]));
    // Suggestions only pre-fill a choice the person can change before releasing the order.
    api
      .get('/partners/mappings/pending/suggestions')
      .then(({ data }) =>
        setSuggested(
          Object.fromEntries(
            ((data.suggestions ?? []) as Suggestion[])
              .filter((s) => s.candidates.length > 0)
              .map((s) => [s.external_id, s.candidates[0]]),
          ),
        ),
      )
      .catch(() => setSuggested({}));
  }, [pending.length]);

  if (pending.length === 0) return null;

  const release = async (order: PendingMapping) => {
    const mappings = order.unmapped
      .filter((ref) => ref.kind === 'item')
      .map((ref) => ({
        kind: 'item',
        external_id: ref.external_id,
        product_id: choice[`${order.id}:${ref.external_id}`],
        ...(variant[`${order.id}:${ref.external_id}`]
          ? { variant_id: variant[`${order.id}:${ref.external_id}`] }
          : {}),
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
                onChange={(e) => {
                  const key = `${order.id}:${ref.external_id}`;
                  setChoice({ ...choice, [key]: e.target.value });
                  setVariant({ ...variant, [key]: '' });
                }}
              >
                <option value="">{t('chooseProduct')}</option>
                {products.map((product) => (
                  <option key={product.id} value={product.id}>
                    {product.name}
                  </option>
                ))}
              </select>
              {ref.kind === 'item' &&
                suggested[ref.external_id] &&
                choice[`${order.id}:${ref.external_id}`] !==
                  suggested[ref.external_id].product_id && (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => {
                      const key = `${order.id}:${ref.external_id}`;
                      const pick = suggested[ref.external_id];
                      setChoice({ ...choice, [key]: pick.product_id });
                      setVariant({ ...variant, [key]: pick.variant_id ?? '' });
                    }}
                  >
                    {t('useSuggestion', { product: suggested[ref.external_id].name })}
                  </Button>
                )}
            </label>
          ))}
          <Button onClick={() => release(order)}>{t('matchRelease')}</Button>
        </div>
      ))}
    </section>
  );
}
