'use client';

import { useEffect, useState } from 'react';
import { useTranslations } from 'use-intl';
import { Button } from '@/components/ui/button';
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet';
import { useFormatCurrency } from '@/hooks/useFormatCurrency';
import { useFormatDate } from '@/hooks/useFormatDate';
import { useFormatNumber } from '@/hooks/useFormatNumber';
import api from '@/lib/api';
import { SupplyMovementType } from './SupplyMovementType';

interface Details {
  supply: { base_unit: string; stock_quantity: number };
  stock_value: number | null;
  recipes: {
    product_id: string;
    product_name: string;
    quantity: number;
    unit: string;
    yield_quantity: number;
  }[];
}

interface Movement {
  id: number;
  quantity_delta: number;
  movement_type: string;
  unit: string;
  stock_after: number;
  total_cost: number | null;
  reason: string | null;
  actor_name: string | null;
  created_at: string;
}

function DetailsBody({ supplyId }: { supplyId: string }) {
  const t = useTranslations('inventory');
  const tCommon = useTranslations('common');
  const { formatDateTime } = useFormatDate();
  const formatCurrency = useFormatCurrency();
  const formatNumber = useFormatNumber();
  const [details, setDetails] = useState<Details | null>(null);
  const [movements, setMovements] = useState<Movement[]>([]);
  const [cursor, setCursor] = useState<number | null>(null);
  const [failed, setFailed] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    Promise.all([
      api.get(`/supplies/${supplyId}/details`, { signal }),
      api.get('/supplies/movements', { params: { supply_id: supplyId, per_page: 25 }, signal }),
    ])
      .then(([detailsRes, movementsRes]) => {
        setDetails(detailsRes.data);
        setMovements(movementsRes.data.movements || []);
        setCursor(movementsRes.data.nextCursor ?? null);
      })
      .catch(() => {
        if (!signal.aborted) setFailed(true);
      });
    return () => controller.abort();
  }, [supplyId]);

  const loadMore = async () => {
    setLoadingMore(true);
    try {
      const { data } = await api.get('/supplies/movements', {
        params: { supply_id: supplyId, per_page: 25, before_id: cursor },
      });
      setMovements((previous) => [...previous, ...(data.movements || [])]);
      setCursor(data.nextCursor ?? null);
    } catch {
      setFailed(true);
    } finally {
      setLoadingMore(false);
    }
  };

  if (failed) return <p className="px-4 text-sm text-destructive">{t('loadFailed')}</p>;
  if (!details) return <p className="px-4 text-sm text-muted-foreground">{tCommon('loading')}</p>;
  const { supply, recipes } = details;
  return (
    <div className="space-y-6 px-4 pb-6">
      <dl className="grid grid-cols-2 gap-3">
        <div className="rounded-lg border border-border p-3">
          <dt className="text-xs text-muted-foreground">{t('stock')}</dt>
          <dd
            className={supply.stock_quantity < 0 ? 'font-semibold text-red-600' : 'font-semibold'}
          >
            {formatNumber(Number(supply.stock_quantity))} {supply.base_unit}
          </dd>
        </div>
        <div className="rounded-lg border border-border p-3">
          <dt className="text-xs text-muted-foreground">{t('stockValue')}</dt>
          <dd className="font-semibold">
            {details.stock_value === null ? t('costUnknown') : formatCurrency(details.stock_value)}
          </dd>
        </div>
      </dl>
      <section>
        <h3 className="mb-2 text-sm font-semibold">{t('usedInRecipes')}</h3>
        {recipes.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t('usedInNoRecipes')}</p>
        ) : (
          <ul className="space-y-1 text-sm">
            {recipes.map((recipe) => (
              <li key={recipe.product_id} className="flex justify-between gap-3">
                <span>{recipe.product_name}</span>
                <span className="text-end text-muted-foreground">
                  {formatNumber(Number(recipe.quantity))} {recipe.unit}
                  {Number(recipe.yield_quantity) !== 1 &&
                    ` · ${t('yield')}: ${formatNumber(Number(recipe.yield_quantity))}`}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>
      <section>
        <h3 className="mb-2 text-sm font-semibold">{t('tabMovements')}</h3>
        {movements.length === 0 && (
          <p className="text-sm text-muted-foreground">{t('emptyMovements')}</p>
        )}
        <ol className="space-y-2">
          {movements.map((movement) => (
            <li key={movement.id} className="rounded-lg border border-border p-3 text-sm">
              <div className="flex justify-between gap-3">
                <SupplyMovementType type={movement.movement_type} />
                <span
                  className={
                    movement.quantity_delta < 0
                      ? 'font-medium text-red-600'
                      : 'font-medium text-emerald-600'
                  }
                >
                  <bdi>
                    {movement.quantity_delta > 0 ? '+' : ''}
                    {formatNumber(Number(movement.quantity_delta))} {movement.unit}
                  </bdi>
                </span>
              </div>
              <p className="mt-1 text-xs text-muted-foreground">
                {formatDateTime(movement.created_at)}
                {movement.actor_name ? ` · ${movement.actor_name}` : ''}
                {` · ${t('stockAfter')}: ${formatNumber(Number(movement.stock_after))}`}
                {movement.total_cost === null ? '' : ` · ${formatCurrency(movement.total_cost)}`}
              </p>
              {movement.reason && <p className="mt-1 text-xs">{movement.reason}</p>}
            </li>
          ))}
        </ol>
        {cursor !== null && (
          <Button
            variant="outline"
            size="sm"
            className="mt-3"
            onClick={() => void loadMore()}
            disabled={loadingMore}
          >
            {t('loadMore')}
          </Button>
        )}
      </section>
    </div>
  );
}

/** The supply's name; opens its stock value, the recipes that use it, and its history. */
export function SupplyDetailsButton({ id, name }: { id: string; name: string }) {
  const t = useTranslations('inventory');
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="text-start font-medium underline-offset-4 hover:underline"
      >
        {name}
      </button>
      <Sheet open={open} onOpenChange={setOpen}>
        <SheetContent side="right" className="w-full overflow-y-auto sm:max-w-md">
          <SheetHeader>
            <SheetTitle>{name}</SheetTitle>
            <SheetDescription>{t('supply')}</SheetDescription>
          </SheetHeader>
          {open && <DetailsBody supplyId={id} />}
        </SheetContent>
      </Sheet>
    </>
  );
}
