'use client';

import { useMemo, useState } from 'react';
import { useTranslations } from 'use-intl';
import type { AiModelInfo } from '@shared/ai';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import {
  CONTEXT_STEPS,
  NO_FILTERS,
  costPerThousand,
  filterModels,
  formatContext,
  formatCost,
  isFree,
  sortModels,
  vendors,
  type ModelFilters,
  type ModelSort,
} from './ai-model-catalogue';

const FIELD = 'rounded-lg border border-border bg-background p-2 text-sm disabled:opacity-60';
const VISIBLE = 100;

type Props = {
  models: AiModelInfo[];
  value: string;
  updatedAt: string | null;
  disabled: boolean;
  onPick: (id: string) => void;
  onRefresh: () => void;
};

export function AiModelPicker({ models, value, updatedAt, disabled, onPick, onRefresh }: Props) {
  const t = useTranslations('ai');
  const [filters, setFilters] = useState<ModelFilters>(NO_FILTERS);
  const [sort, setSort] = useState<ModelSort>('name');
  const [all, setAll] = useState(false);
  const rows = useMemo(
    () => sortModels(filterModels(models, filters), sort),
    [models, filters, sort],
  );
  const shown = all ? rows : rows.slice(0, VISIBLE);
  const set = (patch: Partial<ModelFilters>) => setFilters({ ...filters, ...patch });

  return (
    <div className="space-y-2" data-testid="ai-model-picker">
      <div className="flex flex-wrap items-center gap-2">
        <input
          type="search"
          aria-label={t('modelSearch')}
          placeholder={t('modelSearch')}
          className={cn(FIELD, 'min-w-48 flex-1')}
          value={filters.search}
          onChange={(event) => set({ search: event.target.value })}
        />
        <select
          aria-label={t('sortBy')}
          className={FIELD}
          value={sort}
          onChange={(event) => setSort(event.target.value as ModelSort)}
        >
          <option value="name">{t('sortName')}</option>
          <option value="price">{t('sortPrice')}</option>
          <option value="context">{t('sortContext')}</option>
        </select>
        <Button type="button" variant="outline" size="sm" disabled={disabled} onClick={onRefresh}>
          {t('refreshModels')}
        </Button>
      </div>
      <div className="flex flex-wrap items-center gap-3 text-sm">
        <label className="flex items-center gap-1">
          <input
            type="checkbox"
            checked={filters.freeOnly}
            onChange={(event) => set({ freeOnly: event.target.checked })}
          />
          {t('filterFree')}
        </label>
        <label className="flex items-center gap-1">
          <input
            type="checkbox"
            checked={filters.image}
            onChange={(event) => set({ image: event.target.checked })}
          />
          {t('filterImage')}
        </label>
        <label className="flex items-center gap-1">
          <input
            type="checkbox"
            checked={filters.tools}
            onChange={(event) => set({ tools: event.target.checked })}
          />
          {t('filterTools')}
        </label>
        <select
          aria-label={t('filterContext')}
          className={FIELD}
          value={filters.minContext}
          onChange={(event) => set({ minContext: Number(event.target.value) })}
        >
          {CONTEXT_STEPS.map((step) => (
            <option key={step} value={step}>
              {step ? t('contextAtLeast', { size: formatContext(step) }) : t('anyContext')}
            </option>
          ))}
        </select>
        <select
          aria-label={t('filterVendor')}
          className={FIELD}
          value={filters.vendor}
          onChange={(event) => set({ vendor: event.target.value })}
        >
          <option value="">{t('anyVendor')}</option>
          {vendors(models).map((vendor) => (
            <option key={vendor} value={vendor}>
              {vendor}
            </option>
          ))}
        </select>
      </div>
      <p className="text-xs text-muted-foreground">
        {t('modelCount', { shown: rows.length, total: models.length })}
        {updatedAt
          ? ` · ${t('catalogueAsOf', { date: new Date(updatedAt).toLocaleString() })}`
          : ''}
        {' · '}
        {t('costNote')}
      </p>
      <ul className="max-h-72 divide-y divide-border overflow-y-auto rounded-lg border border-border">
        {shown.map((model) => {
          const cost = costPerThousand(model);
          return (
            <li key={model.id}>
              <button
                type="button"
                disabled={disabled}
                aria-pressed={model.id === value}
                onClick={() => onPick(model.id)}
                className={cn(
                  'flex min-h-11 w-full flex-wrap items-center justify-between gap-2 p-2 text-start text-sm hover:bg-muted',
                  model.id === value && 'bg-muted font-medium',
                )}
              >
                <span className="min-w-0 flex-1 truncate">{model.name}</span>
                <span className="flex shrink-0 gap-2 text-xs tabular-nums text-muted-foreground">
                  {model.contextLength ? <span>{formatContext(model.contextLength)}</span> : null}
                  {model.capabilities.vision === 'supported' && <span>{t('badgeImage')}</span>}
                  {model.tools === 'supported' && <span>{t('badgeTools')}</span>}
                  <span>
                    {isFree(model)
                      ? t('free')
                      : cost === null
                        ? t('priceUnknown')
                        : t('costHint', { cost: formatCost(cost) })}
                  </span>
                </span>
              </button>
            </li>
          );
        })}
        {rows.length === 0 && <li className="p-3 text-sm text-muted-foreground">{t('noMatch')}</li>}
      </ul>
      {!all && rows.length > VISIBLE && (
        <Button type="button" variant="outline" size="sm" onClick={() => setAll(true)}>
          {t('showAll', { count: rows.length })}
        </Button>
      )}
    </div>
  );
}
