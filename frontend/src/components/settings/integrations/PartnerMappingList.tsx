'use client';

import { useEffect, useState } from 'react';
import toast from 'react-hot-toast';
import { useTranslations } from 'use-intl';
import { Button } from '@/components/ui/button';
import api from '@/lib/api';
import {
  sharedAddons,
  suggestionKey,
  topSuggestions,
  type MappingProduct,
  type MappingSuggestion,
  type PendingMapping,
} from '@/lib/partners';
import { INPUT_CLASS, errorMessage } from './shared';

/** One-screen fix-up: match each unmatched partner item and add-on, then release the order. */
export function PartnerMappingList({
  pending,
  onChange,
}: {
  pending: PendingMapping[];
  onChange: () => Promise<void>;
}) {
  const t = useTranslations('partners');
  const [products, setProducts] = useState<MappingProduct[]>([]);
  const [choice, setChoice] = useState<Record<string, string>>({});
  const [variant, setVariant] = useState<Record<string, string>>({});
  const [suggested, setSuggested] = useState<
    Record<string, MappingSuggestion['candidates'][number]>
  >({});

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
        setSuggested(topSuggestions((data.suggestions ?? []) as MappingSuggestion[])),
      )
      .catch(() => setSuggested({}));
  }, [pending.length]);

  if (pending.length === 0) return null;

  const keyFor = (order: PendingMapping, ref: PendingMapping['unmapped'][number]) =>
    `${order.id}:${ref.kind}:${ref.external_id}`;

  /** Add-ons offered by every product the items carrying this add-on are matched to. */
  const addonChoices = (order: PendingMapping, ref: PendingMapping['unmapped'][number]) => {
    const productIds = (ref.items ?? []).map(
      (item) => choice[`${order.id}:item:${item.external_id}`] || item.product_id || '',
    );
    const ready = productIds.length > 0 && productIds.every(Boolean);
    return { ready, options: ready ? sharedAddons(products, productIds) : [] };
  };

  /** The current choice, dropped when a changed product no longer offers it. */
  const chosen = (order: PendingMapping, ref: PendingMapping['unmapped'][number]) => {
    const value = choice[keyFor(order, ref)] ?? '';
    if (ref.kind === 'item') return value;
    return addonChoices(order, ref).options.some((option) => option.id === value) ? value : '';
  };

  const release = async (order: PendingMapping) => {
    const mappings = order.unmapped.map((ref) => {
      if (ref.kind === 'modifier') {
        return { kind: ref.kind, external_id: ref.external_id, addon_id: chosen(order, ref) };
      }
      const variantId = variant[keyFor(order, ref)];
      return {
        kind: ref.kind,
        external_id: ref.external_id,
        product_id: chosen(order, ref),
        ...(variantId ? { variant_id: variantId } : {}),
      };
    });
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
          {order.unmapped.map((ref) => {
            const key = keyFor(order, ref);
            const pick =
              ref.kind === 'item'
                ? suggested[suggestionKey(order.provider, ref.external_id)]
                : undefined;
            const addons = ref.kind === 'modifier' ? addonChoices(order, ref) : null;
            return (
              <div key={key} className="space-y-1">
                <label className="flex items-center gap-2">
                  <span className="min-w-32" dir="auto">
                    {ref.name}
                  </span>
                  <select
                    className={`${INPUT_CLASS} min-h-11`}
                    aria-label={ref.name}
                    value={chosen(order, ref)}
                    disabled={addons ? !addons.ready : false}
                    onChange={(e) => {
                      setChoice({ ...choice, [key]: e.target.value });
                      setVariant({ ...variant, [key]: '' });
                    }}
                  >
                    <option value="">
                      {!addons
                        ? t('chooseProduct')
                        : addons.ready
                          ? t('chooseAddon')
                          : t('chooseProductFirst')}
                    </option>
                    {addons
                      ? addons.options.map((option) => (
                          <option key={option.id} value={option.id}>
                            {option.label}
                          </option>
                        ))
                      : products.map((product) => (
                          <option key={product.id} value={product.id}>
                            {product.name}
                          </option>
                        ))}
                  </select>
                  {pick && choice[key] !== pick.product_id && (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => {
                        setChoice({ ...choice, [key]: pick.product_id });
                        setVariant({ ...variant, [key]: pick.variant_id ?? '' });
                      }}
                    >
                      {t('useSuggestion', { product: pick.name })}
                    </Button>
                  )}
                </label>
                {addons?.ready && addons.options.length === 0 && (
                  <p className="text-xs text-destructive">{t('noAddons')}</p>
                )}
              </div>
            );
          })}
          <Button
            disabled={order.unmapped.some((ref) => !chosen(order, ref))}
            onClick={() => release(order)}
          >
            {t('matchRelease')}
          </Button>
        </div>
      ))}
    </section>
  );
}
