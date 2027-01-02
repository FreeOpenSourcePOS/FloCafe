'use client';

import { useTranslations } from 'use-intl';
import { Button } from '@/components/ui/button';
import { DatePickerInput } from '@/components/ui/date-picker-input';
import { getCountryByCode, getCurrencySymbol } from '@/lib/countries';
import { useAuthStore } from '@/store/auth';
import { ProductPickerDialog } from './ProductPickerDialog';
import { UNASSIGNED_ID, type DatePreset, type NamedOption } from './item-sales';

const PRESETS: DatePreset[] = ['today', 'yesterday', 'last_7_days', 'last_30_days', 'custom'];
const CONTROL = 'min-h-11 rounded-xl border border-border bg-card px-3 text-sm';

export interface ItemSalesFilterValues {
  search: string;
  categoryId: string;
  staffId: string;
  productIds: string[];
  minPrice: string;
}

export function ItemSalesFilters({
  preset,
  range,
  onPreset,
  onRange,
  values,
  onChange,
  onClear,
  categories,
  staff,
}: {
  preset: DatePreset;
  range: { from: string; to: string };
  onPreset: (preset: DatePreset) => void;
  onRange: (range: { from: string; to: string }) => void;
  values: ItemSalesFilterValues;
  onChange: (patch: Partial<ItemSalesFilterValues>) => void;
  onClear: () => void;
  categories: NamedOption[];
  staff: NamedOption[];
}) {
  const t = useTranslations('dashboard');
  const tAudit = useTranslations('audit');
  const tCommon = useTranslations('common');
  const tExpenses = useTranslations('expenses');
  const tNav = useTranslations('nav');
  const tOrders = useTranslations('orders');
  const tTables = useTranslations('tables');
  const tVariance = useTranslations('cashVariance');
  const currencyCode = useAuthStore((s) => s.currentTenant?.currency ?? '');
  const country = useAuthStore((s) => s.currentTenant?.country ?? '');
  const currency = getCurrencySymbol(currencyCode, getCountryByCode(country)?.locale);
  const anySet = Boolean(
    values.search ||
    values.categoryId ||
    values.staffId ||
    values.productIds.length ||
    values.minPrice,
  );

  return (
    <div className="mb-3 space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        {PRESETS.map((p) => (
          <Button
            key={p}
            type="button"
            size="sm"
            variant={preset === p ? 'default' : 'outline'}
            aria-pressed={preset === p}
            onClick={() => onPreset(p)}
            className="min-h-11 rounded-xl"
          >
            {tAudit(`preset.${p}` as 'preset.today')}
          </Button>
        ))}
        {preset === 'custom' && (
          <>
            <DatePickerInput
              value={range.from}
              aria-label={tExpenses('from')}
              className="min-h-11"
              onChange={(e) => {
                const from = e.target.value;
                if (from) onRange({ from, to: from > range.to ? from : range.to });
              }}
            />
            <DatePickerInput
              value={range.to}
              aria-label={tExpenses('to')}
              className="min-h-11"
              onChange={(e) => {
                const to = e.target.value;
                if (to) onRange({ from: to < range.from ? to : range.from, to });
              }}
            />
          </>
        )}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <input
          type="search"
          value={values.search}
          onChange={(e) => onChange({ search: e.target.value })}
          placeholder={tOrders('editSearchProducts')}
          aria-label={tCommon('search')}
          className={`${CONTROL} min-w-48 flex-1`}
        />
        {categories.length > 0 && (
          <select
            value={values.categoryId}
            onChange={(e) => onChange({ categoryId: e.target.value })}
            aria-label={tOrders('allCategories')}
            className={`${CONTROL} max-w-full`}
          >
            <option value="">{tOrders('allCategories')}</option>
            {categories.map((category) => (
              <option key={category.id} value={category.id}>
                {category.name}
              </option>
            ))}
          </select>
        )}
        <select
          value={values.staffId}
          onChange={(e) => onChange({ staffId: e.target.value })}
          aria-label={tNav('staff')}
          className={`${CONTROL} max-w-full`}
        >
          <option value="">{tVariance('allStaff')}</option>
          {staff.map((person) => (
            <option key={person.id} value={person.id}>
              {person.name}
            </option>
          ))}
          <option value={UNASSIGNED_ID}>{tTables('floorplanUnassigned')}</option>
        </select>
        <ProductPickerDialog
          selected={values.productIds}
          onChange={(productIds) => onChange({ productIds })}
        />
        <label className="flex items-center gap-2 text-sm text-muted-foreground">
          {t('itemSalesMinPrice', { currency })}
          <input
            type="number"
            min="0"
            step="any"
            inputMode="decimal"
            value={values.minPrice}
            onChange={(e) => onChange({ minPrice: e.target.value })}
            className={`${CONTROL} w-28 tabular-nums text-foreground`}
          />
        </label>
        {anySet && (
          <Button type="button" variant="ghost" onClick={onClear} className="min-h-11 rounded-xl">
            {tOrders('clearFilters')}
          </Button>
        )}
      </div>
    </div>
  );
}
