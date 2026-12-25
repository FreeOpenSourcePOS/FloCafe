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
import { useConfirm } from '@/hooks/use-confirm';

/** One-screen fix-up: match each unmatched partner item and add-on, then release the order. */
export function PartnerMappingList({
  pending,
  onChange,
}: {
  pending: PendingMapping[];
  onChange: () => Promise<void>;
}) {
  const t = useTranslations('partners');
  const tOrders = useTranslations('orders');
  const [busy, setBusy] = useState(false);
  const [products, setProducts] = useState<MappingProduct[]>([]);
  const [choice, setChoice] = useState<Record<string, string>>({});
  const [variant, setVariant] = useState<Record<string, string>>({});
  const [suggested, setSuggested] = useState<
    Record<string, MappingSuggestion['candidates'][number]>
  >({});

  const { confirm, ConfirmDialog } = useConfirm();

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

  /** The sizes of the chosen product; a product that has them is linked by size. */
  const sizes = (order: PendingMapping, ref: PendingMapping['unmapped'][number]) =>
    ref.kind === 'item'
      ? (products.find((product) => product.id === chosen(order, ref))?.variants ?? [])
      : [];

  const chosenSize = (order: PendingMapping, ref: PendingMapping['unmapped'][number]) => {
    const value = variant[keyFor(order, ref)] ?? '';
    return sizes(order, ref).some((size) => size.id === value) ? value : '';
  };

  const discard = async (order: PendingMapping) => {
    const message = t('discardConfirm', { order: order.external_order_id });
    const options = { confirmLabel: t('discardOrder'), destructive: true };
    if (!(await confirm(message, options))) return;
    setBusy(true);
    try {
      await api.post(`/partners/mappings/pending/${order.id}/discard`);
    } catch (error) {
      toast.error(errorMessage(error, t('failed')));
    }
    await onChange();
    setBusy(false);
  };

  const release = async (order: PendingMapping) => {
    const mappings = order.unmapped.map((ref) => {
      if (ref.kind === 'modifier') {
        return { kind: ref.kind, external_id: ref.external_id, addon_id: chosen(order, ref) };
      }
      const variantId = chosenSize(order, ref);
      return {
        kind: ref.kind,
        external_id: ref.external_id,
        product_id: chosen(order, ref),
        ...(variantId ? { variant_id: variantId } : {}),
      };
    });
    setBusy(true);
    try {
      await api.post(`/partners/mappings/pending/${order.id}/resolve`, { mappings });
    } catch (error) {
      toast.error(errorMessage(error, t('failed')));
    }
    await onChange();
    setBusy(false);
  };

  return (
    <section className="space-y-3 rounded-lg border border-amber-500 bg-amber-500/10 p-3">
      <h3 className="font-medium">{t('mappingTitle')}</h3>
      <p className="text-muted-foreground">{t('mappingHelp')}</p>
      {pending.map((order) => (
        <div key={order.id} className="space-y-2 border-t border-amber-500/40 pt-3">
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
                {sizes(order, ref).length > 0 && (
                  <label className="flex items-center gap-2">
                    <span className="min-w-32" />
                    <select
                      className={`${INPUT_CLASS} min-h-11`}
                      aria-label={`${ref.name}: ${tOrders('editChooseVariant')}`}
                      value={chosenSize(order, ref)}
                      onChange={(e) => setVariant({ ...variant, [key]: e.target.value })}
                    >
                      <option value="">{tOrders('editChooseVariant')}</option>
                      {sizes(order, ref).map((size) => (
                        <option key={size.id} value={size.id}>
                          {size.name}
                        </option>
                      ))}
                    </select>
                  </label>
                )}
                {addons?.ready && addons.options.length === 0 && (
                  <p className="text-xs text-destructive">{t('noAddons')}</p>
                )}
              </div>
            );
          })}
          <div className="flex flex-wrap gap-2">
            <Button
              disabled={
                busy ||
                order.unmapped.some(
                  (ref) =>
                    !chosen(order, ref) ||
                    (sizes(order, ref).length > 0 && !chosenSize(order, ref)),
                )
              }
              onClick={() => release(order)}
            >
              {t('matchRelease')}
            </Button>
            <Button
              variant="destructive"
              disabled={busy}
              aria-label={`${t('discardOrder')}: ${order.external_order_id}`}
              onClick={() => discard(order)}
            >
              {t('discardOrder')}
            </Button>
          </div>
        </div>
      ))}
      {ConfirmDialog}
    </section>
  );
}
