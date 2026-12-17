'use client';

import { useEffect, useMemo, useState } from 'react';
import toast from 'react-hot-toast';
import { useTranslations } from 'use-intl';
import api from '@/lib/api';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { downscaleForProduct } from './image-helpers';
import { apiErrorMessage } from './panel-helpers';

type ProductChoice = { id: string; name: string };
const VISIBLE = 30;

type Props = {
  assetId: string;
  blob: Blob;
  defaultProductId?: string | null;
  onProposed: () => void;
  onClose: () => void;
};

/** Picks a product and files the image as a reviewable proposal; nothing is saved to the product. */
export function AiImageAttach({ assetId, blob, defaultProductId, onProposed, onClose }: Props) {
  const t = useTranslations('ai');
  const tProducts = useTranslations('products');
  const tCommon = useTranslations('common');
  const [products, setProducts] = useState<ProductChoice[] | null>(null);
  const [search, setSearch] = useState('');
  const [chosen, setChosen] = useState<string | null>(defaultProductId ?? null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let cancelled = false;
    api
      .get('/products', { params: { per_page: 500 } })
      .then(({ data }) => {
        if (cancelled) return;
        const list: unknown = Array.isArray(data) ? data : data?.products;
        setProducts(
          Array.isArray(list)
            ? list
                .filter((item) => typeof item?.id === 'string' && typeof item?.name === 'string')
                .map((item) => ({ id: item.id as string, name: item.name as string }))
            : [],
        );
      })
      .catch(() => !cancelled && setProducts([]));
    return () => {
      cancelled = true;
    };
  }, []);

  const rows = useMemo(() => {
    const needle = search.trim().toLocaleLowerCase();
    return (products ?? []).filter((p) => !needle || p.name.toLocaleLowerCase().includes(needle));
  }, [products, search]);

  const submit = async () => {
    if (!chosen || busy) return;
    setBusy(true);
    try {
      const image = await downscaleForProduct(blob);
      if (!image) {
        toast.error(tProducts('imageCompressFailed'));
        return;
      }
      await api.post(`/ai/images/${encodeURIComponent(assetId)}/attach`, {
        productId: chosen,
        image,
      });
      toast.success(t('imageAttachProposed'));
      onProposed();
      onClose();
    } catch (error: unknown) {
      toast.error(apiErrorMessage(error) || t('imageAttachFailed'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      role="group"
      aria-label={t('imageAttach')}
      data-testid="ai-image-attach"
      className="space-y-2 rounded-lg border border-border bg-muted/30 p-2"
    >
      <input
        type="search"
        aria-label={t('imageAttachSearch')}
        placeholder={t('imageAttachSearch')}
        className="w-full rounded-lg border border-border bg-background p-2 text-sm"
        value={search}
        onChange={(event) => setSearch(event.target.value)}
      />
      <ul className="max-h-40 divide-y divide-border overflow-y-auto rounded-lg border border-border">
        {rows.slice(0, VISIBLE).map((product) => (
          <li key={product.id}>
            <button
              type="button"
              aria-pressed={product.id === chosen}
              onClick={() => setChosen(product.id)}
              className={cn(
                'min-h-11 w-full p-2 text-start text-sm hover:bg-muted',
                product.id === chosen && 'bg-muted font-medium',
              )}
            >
              <span dir="auto">{product.name}</span>
            </button>
          </li>
        ))}
        {products !== null && rows.length === 0 && (
          <li className="p-2 text-sm text-muted-foreground">{t('imageAttachNone')}</li>
        )}
      </ul>
      <p className="text-xs text-muted-foreground">{t('imageAttachCrop')}</p>
      <div className="flex gap-2">
        <Button type="button" size="sm" disabled={!chosen || busy} onClick={() => void submit()}>
          {t('imageAttachSubmit')}
        </Button>
        <Button type="button" size="sm" variant="outline" disabled={busy} onClick={onClose}>
          {tCommon('cancel')}
        </Button>
      </div>
    </div>
  );
}
