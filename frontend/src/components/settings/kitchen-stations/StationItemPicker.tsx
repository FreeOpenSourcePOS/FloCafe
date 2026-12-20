'use client';

import { useMemo, useState } from 'react';
import { ChevronRight } from 'lucide-react';
import { useTranslations } from 'use-intl';
import { Input } from '@/components/ui/input';
import { cn } from '@/lib/utils';
import {
  buildCategoryTree,
  stationPicks,
  type MenuCategory,
  type MenuProduct,
  type RoutedStation,
} from './routing';

interface StationItemPickerProps {
  categories: MenuCategory[];
  products: MenuProduct[];
  categoryIds: string[];
  productIds: string[];
  onToggleCategory: (id: string) => void;
  onToggleProduct: (id: string) => void;
  /** Every other active station, used for the "Also at" and "Goes to" notes. */
  otherStations: RoutedStation[];
}

const NO_CATEGORY = '';
const isOn = (flag: number | boolean | undefined) => flag === undefined || Boolean(flag);

export function StationItemPicker({
  categories,
  products,
  categoryIds,
  productIds,
  onToggleCategory,
  onToggleProduct,
  otherStations,
}: StationItemPickerProps) {
  const t = useTranslations('settings');
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState<Set<string>>(new Set());

  const otherPicks = useMemo(
    () => otherStations.map((station) => ({ station, ...stationPicks(station) })),
    [otherStations],
  );
  const stationsFor = (kind: 'categories' | 'products', id: string) =>
    otherPicks
      .filter((pick) => pick[kind].includes(id))
      .map((pick) => pick.station.name)
      .join(', ');

  const visibleCategories = useMemo(
    () => categories.filter((c) => isOn(c.is_active) || categoryIds.includes(c.id)),
    [categories, categoryIds],
  );
  const itemsByCategory = useMemo(() => {
    const map = new Map<string, MenuProduct[]>();
    const known = new Set(categories.map((c) => c.id));
    for (const product of products) {
      if (!isOn(product.is_active) && !productIds.includes(product.id)) continue;
      const key =
        product.category_id && known.has(product.category_id) ? product.category_id : NO_CATEGORY;
      map.set(key, [...(map.get(key) ?? []), product]);
    }
    return map;
  }, [categories, products, productIds]);

  const needle = query.trim().toLowerCase();
  const matches = (name: string) => !needle || name.toLowerCase().includes(needle);
  const tree = useMemo(() => buildCategoryTree(visibleCategories), [visibleCategories]);
  const rows = tree
    .map(({ category, children }) => {
      const rowsFor = (c: MenuCategory) => {
        const categoryMatch = matches(c.name);
        const all = itemsByCategory.get(c.id) ?? [];
        const named = all.filter((p) => matches(p.name));
        return { category: c, items: categoryMatch ? all : named, named, categoryMatch };
      };
      const self = rowsFor(category);
      const kids = children.map(rowsFor).filter((k) => k.categoryMatch || k.named.length > 0);
      return {
        ...self,
        kids,
        show: self.categoryMatch || self.named.length > 0 || kids.length > 0,
      };
    })
    .filter((row) => row.show);

  const looseItems = (itemsByCategory.get(NO_CATEGORY) ?? []).filter((p) => matches(p.name));

  const toggleOpen = (id: string) =>
    setOpen((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const renderItems = (items: MenuProduct[], inherited: boolean, indent = 'ms-16') => (
    <ul className={cn(indent, 'space-y-0.5 pb-1')}>
      {items.map((product) => {
        const elsewhere = stationsFor('products', product.id);
        const checked = inherited || productIds.includes(product.id);
        return (
          <li key={product.id}>
            <label
              className={cn(
                'flex min-h-11 items-center gap-2 rounded-md px-2 text-sm',
                inherited
                  ? 'cursor-default text-muted-foreground'
                  : 'cursor-pointer hover:bg-muted',
              )}
            >
              <input
                type="checkbox"
                checked={checked}
                disabled={inherited}
                onChange={() => onToggleProduct(product.id)}
                className="size-4 rounded border-gray-300 text-brand focus:ring-brand dark:border-border"
              />
              <span className="min-w-0 flex-1 truncate">{product.name}</span>
              {elsewhere && !inherited ? (
                <span className="shrink-0 text-xs text-muted-foreground">
                  {t('stationAlsoAt', { stations: elsewhere })}
                </span>
              ) : null}
            </label>
          </li>
        );
      })}
    </ul>
  );

  const renderCategory = (
    row: { category: MenuCategory; items: MenuProduct[]; named: MenuProduct[] },
    parentTicked: boolean,
    nested: boolean,
  ) => {
    const { category, items, named } = row;
    const own = categoryIds.includes(category.id);
    const elsewhere = stationsFor('categories', category.id);
    // A subcategory another station picks by name does not follow its parent here.
    const parentCovers = parentTicked && !elsewhere;
    const ticked = own || parentCovers;
    const expanded = open.has(category.id) || (needle !== '' && named.length > 0);
    const itemsCount = itemsByCategory.get(category.id)?.length ?? 0;
    let note: string | null = null;
    if (ticked) note = t('stationPickerAllItems');
    else if (parentTicked && elsewhere) note = t('stationGoesTo', { stations: elsewhere });
    return (
      <li key={category.id} className={cn(nested && 'ms-6')}>
        <div className="flex min-h-11 items-center gap-1">
          <button
            type="button"
            onClick={() => toggleOpen(category.id)}
            aria-expanded={expanded}
            aria-label={t('stationItemsIn', { name: category.name })}
            disabled={itemsCount === 0}
            className="touch-target flex shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-muted disabled:opacity-30"
          >
            <ChevronRight
              size={16}
              className={cn('rtl-flip transition-transform', expanded && 'rotate-90')}
            />
          </button>
          <label
            className={cn(
              'flex min-h-11 min-w-0 flex-1 items-center gap-2 rounded-md px-2',
              parentCovers ? 'cursor-default' : 'cursor-pointer hover:bg-muted',
            )}
          >
            <input
              type="checkbox"
              checked={ticked}
              disabled={parentCovers}
              onChange={() => onToggleCategory(category.id)}
              className="size-4 rounded border-gray-300 text-brand focus:ring-brand dark:border-border"
            />
            <span className="min-w-0 flex-1">
              <span className="block truncate text-sm font-medium text-foreground">
                {category.name}
              </span>
              {note ? <span className="block text-xs text-muted-foreground">{note}</span> : null}
            </span>
            {elsewhere && !(parentTicked && !own) ? (
              <span className="shrink-0 text-xs text-muted-foreground">
                {t('stationAlsoAt', { stations: elsewhere })}
              </span>
            ) : null}
          </label>
        </div>
        {expanded ? renderItems(items, ticked) : null}
      </li>
    );
  };

  return (
    <div className="space-y-2">
      <Input
        type="search"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        placeholder={t('stationPickerSearch')}
        aria-label={t('stationPickerSearch')}
        className="min-h-11"
      />
      <ul className="max-h-72 overflow-y-auto rounded-lg border border-border p-1">
        {rows.length === 0 && looseItems.length === 0 ? (
          <li className="p-3 text-sm text-muted-foreground">{t('stationNoMatches')}</li>
        ) : (
          rows.map((row) => {
            const ticked = categoryIds.includes(row.category.id);
            return (
              <li key={row.category.id}>
                <ul>
                  {renderCategory(row, false, false)}
                  {row.kids.map((kid) => renderCategory(kid, ticked, true))}
                </ul>
              </li>
            );
          })
        )}
        {looseItems.length > 0 ? (
          <li>
            <p className="px-2 pt-2 text-sm font-medium text-muted-foreground">
              {t('stationNoCategory')}
            </p>
            {renderItems(looseItems, false, 'ms-2')}
          </li>
        ) : null}
      </ul>
      <p aria-live="polite" className="text-xs text-muted-foreground tabular-nums">
        {t('stationPickedCount', { categories: categoryIds.length, items: productIds.length })}
      </p>
    </div>
  );
}
