'use client';

import { useEffect, useState } from 'react';
import { useTranslations } from 'use-intl';
import api from '@/lib/api';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog';
import { MAX_PRODUCT_IDS, type NamedOption } from './item-sales';

/** Searchable checkbox list for filtering by several products. */
export function ProductPickerDialog({
  selected,
  onChange,
}: {
  selected: string[];
  onChange: (ids: string[]) => void;
}) {
  const t = useTranslations('dashboard');
  const tCommon = useTranslations('common');
  const tOrders = useTranslations('orders');
  const [open, setOpen] = useState(false);
  const [products, setProducts] = useState<NamedOption[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [query, setQuery] = useState('');

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    api
      .get('/products')
      .then(({ data }) => {
        if (cancelled) return;
        setFailed(false);
        setProducts(
          (data.products ?? []).map((p: { id: string | number; name: string }) => ({
            id: String(p.id),
            name: p.name,
          })),
        );
      })
      .catch(() => {
        if (!cancelled) setFailed(true);
      });
    return () => {
      cancelled = true;
    };
  }, [open]);

  const needle = query.trim().toLocaleLowerCase();
  const visible = (products ?? []).filter((p) => p.name.toLocaleLowerCase().includes(needle));
  const toggle = (id: string) =>
    onChange(selected.includes(id) ? selected.filter((s) => s !== id) : [...selected, id]);

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button
          type="button"
          variant={selected.length ? 'default' : 'outline'}
          className="min-h-11 rounded-xl"
        >
          {t('itemSalesChooseProducts')}
          {selected.length > 0 && <span className="tabular-nums">({selected.length})</span>}
        </Button>
      </DialogTrigger>
      <DialogContent aria-describedby={undefined}>
        <DialogHeader>
          <DialogTitle>{t('itemSalesChooseProducts')}</DialogTitle>
        </DialogHeader>
        <input
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder={tOrders('editSearchProducts')}
          aria-label={tOrders('editSearchProducts')}
          className="min-h-11 w-full rounded-xl border border-border bg-card px-3 text-sm"
        />
        <div className="max-h-[50vh] overflow-y-auto">
          {failed ? (
            <p role="alert" className="text-sm text-destructive">
              {t('productSalesLoadFailed')}
            </p>
          ) : products === null ? (
            <p className="text-sm text-muted-foreground">{tCommon('loading')}</p>
          ) : visible.length === 0 ? (
            <p className="text-sm text-muted-foreground">{tOrders('editNoProducts')}</p>
          ) : (
            visible.map((p) => (
              <label key={p.id} className="flex min-h-11 cursor-pointer items-center gap-3 text-sm">
                <input
                  type="checkbox"
                  className="size-5 shrink-0"
                  checked={selected.includes(p.id)}
                  disabled={!selected.includes(p.id) && selected.length >= MAX_PRODUCT_IDS}
                  onChange={() => toggle(p.id)}
                />
                <span className="min-w-0">{p.name}</span>
              </label>
            ))
          )}
        </div>
        <div className="flex justify-between gap-2">
          <Button
            type="button"
            variant="outline"
            disabled={selected.length === 0}
            onClick={() => onChange([])}
            className="min-h-11"
          >
            {tCommon('clear')}
          </Button>
          <Button type="button" onClick={() => setOpen(false)} className="min-h-11">
            {tCommon('done')}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
