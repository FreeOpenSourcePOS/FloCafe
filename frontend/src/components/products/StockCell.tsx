'use client';

import { useState } from 'react';
import { Loader2, Pencil } from 'lucide-react';
import toast from 'react-hot-toast';
import { useTranslations } from 'use-intl';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select } from '@/components/ui/select';
import { useFormatNumber } from '@/hooks/useFormatNumber';
import { usePendingAction } from '@/hooks/usePendingAction';
import api from '@/lib/api';
import type { Product } from '@/lib/types';
import { cn } from '@/lib/utils';

const MODES = ['increase', 'decrease', 'set'] as const;
type Mode = (typeof MODES)[number];
const MODE_LABEL = { increase: 'stockAdd', decrease: 'stockRemove', set: 'stockSet' } as const;

interface StockPool {
  /** Null is the product's own stock. */
  variantId: string | null;
  name: string;
  stock: number;
  threshold: number;
}

/** The stock counts this product keeps. One linked to another product has none of its own. */
function stockPools(product: Product): StockPool[] {
  const pools: StockPool[] = (product.variants ?? [])
    .filter((v) => v.is_active && v.track_inventory && !v.inventory_product_id)
    .map((v) => ({
      variantId: v.id,
      name: v.name,
      stock: Number(v.stock_quantity),
      threshold: Number(v.low_stock_threshold ?? 0),
    }));
  if (product.track_inventory && !product.inventory_product_id) {
    pools.push({
      variantId: null,
      name: product.name,
      stock: Number(product.stock_quantity),
      threshold: Number(product.low_stock_threshold ?? 0),
    });
  }
  return pools;
}

function StockDialog({
  product,
  pools,
  onClose,
  onChanged,
}: {
  product: Product;
  pools: StockPool[];
  onClose: () => void;
  onChanged: () => void;
}) {
  const t = useTranslations('products');
  const tInventory = useTranslations('inventory');
  const tCommon = useTranslations('common');
  const formatNumber = useFormatNumber();
  const [saving, guardSave] = usePendingAction();
  const [mode, setMode] = useState<Mode>('increase');
  const [poolIndex, setPoolIndex] = useState(0);
  const [quantity, setQuantity] = useState('');
  const [reason, setReason] = useState('');

  const pool = pools[poolIndex] ?? pools[0];
  const wholeOnly =
    !product.allow_fractional_quantity &&
    product.sale_unit === 'each' &&
    Number.isInteger(pool.stock);
  const amount = quantity.trim() === '' ? NaN : Number(quantity);
  const after =
    mode === 'set' ? amount : mode === 'increase' ? pool.stock + amount : pool.stock - amount;
  const entered = Number.isFinite(amount) && amount >= 0 && (mode === 'set' || amount > 0);
  const tooMuch = entered && after < 0;
  const valid = entered && !tooMuch && (!wholeOnly || Number.isInteger(amount));

  const save = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!valid) return;
    try {
      await api.post(`/products/${product.id}/stock`, {
        action: mode,
        quantity: amount,
        ...(pool.variantId ? { variant_id: pool.variantId } : {}),
        ...(reason.trim() ? { reason: reason.trim() } : {}),
      });
      toast.success(t('stockUpdated'));
      onClose();
    } catch (err: unknown) {
      const message =
        err instanceof Error && 'response' in err
          ? (err as { response?: { data?: { error?: string } } }).response?.data?.error
          : undefined;
      toast.error(message || tInventory('saveFailed'));
    }
    onChanged();
  };

  return (
    <Dialog open onOpenChange={(open) => !open && !saving && onClose()}>
      <DialogContent className="sm:max-w-sm">
        <form onSubmit={(event) => void guardSave(save, event)} className="space-y-4">
          <DialogHeader>
            <DialogTitle>{t('stockChange')}</DialogTitle>
            <DialogDescription>{product.name}</DialogDescription>
          </DialogHeader>
          {pools.length > 1 && (
            <Select
              aria-label={t('variantsSection')}
              value={poolIndex}
              onChange={(event) => setPoolIndex(Number(event.target.value))}
            >
              {pools.map((entry, index) => (
                <option key={entry.variantId ?? 'product'} value={index}>
                  {entry.name} ({formatNumber(entry.stock)})
                </option>
              ))}
            </Select>
          )}
          <div className="grid grid-cols-3 gap-2" role="group" aria-label={t('stockChange')}>
            {MODES.map((value) => (
              <Button
                key={value}
                type="button"
                variant={mode === value ? 'default' : 'outline'}
                aria-pressed={mode === value}
                className="h-auto min-h-11 px-2 whitespace-normal"
                onClick={() => setMode(value)}
              >
                {t(MODE_LABEL[value])}
              </Button>
            ))}
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="stock-quantity">{tInventory('quantity')}</Label>
            <Input
              id="stock-quantity"
              type="number"
              inputMode={wholeOnly ? 'numeric' : 'decimal'}
              min={0}
              step={wholeOnly ? 1 : 'any'}
              value={quantity}
              onChange={(event) => setQuantity(event.target.value)}
              className="min-h-11"
              autoFocus
            />
            <p
              role="status"
              className={cn('text-sm', tooMuch ? 'text-destructive' : 'text-muted-foreground')}
            >
              {tooMuch
                ? t('stockTooLow', { count: formatNumber(pool.stock) })
                : `${t('fieldStock')}: ${formatNumber(pool.stock)}${
                    valid ? ` · ${tInventory('stockAfter')}: ${formatNumber(after)}` : ''
                  }`}
            </p>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="stock-reason">{tInventory('reason')}</Label>
            <Input
              id="stock-reason"
              value={reason}
              maxLength={200}
              placeholder={tCommon('optional')}
              onChange={(event) => setReason(event.target.value)}
              className="min-h-11"
            />
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose} disabled={saving}>
              {tCommon('cancel')}
            </Button>
            <Button type="submit" disabled={!valid || saving}>
              {saving && <Loader2 size={14} className="animate-spin" />}
              {tCommon('save')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** Stock on the Products list. Staff who manage inventory can tap it to change the count. */
export function StockCell({
  product,
  canAdjust,
  onChanged,
}: {
  product: Product;
  canAdjust: boolean;
  onChanged: () => void;
}) {
  const t = useTranslations('products');
  const tPos = useTranslations('pos');
  const formatNumber = useFormatNumber();
  const [open, setOpen] = useState(false);
  const pools = stockPools(product);
  if (pools.length === 0) return <span className="text-gray-400 text-sm">—</span>;

  const total = pools.reduce((sum, pool) => sum + pool.stock, 0);
  const low = pools.some((pool) => pool.stock <= pool.threshold);
  const text = total <= 0 ? tPos('outOfStock') : formatNumber(total);
  const color = low ? 'text-red-600' : 'text-foreground';
  if (!canAdjust) return <span className={cn('text-sm font-medium', color)}>{text}</span>;
  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        aria-label={`${t('stockChange')}: ${product.name}, ${text}`}
        title={t('stockChange')}
        className={cn(
          'touch-target gap-1.5 rounded-md px-2 text-sm font-medium hover:bg-muted',
          color,
        )}
      >
        {text}
        <Pencil size={12} className="text-muted-foreground" />
      </button>
      {open && (
        <StockDialog
          product={product}
          pools={pools}
          onClose={() => setOpen(false)}
          onChanged={onChanged}
        />
      )}
    </>
  );
}
