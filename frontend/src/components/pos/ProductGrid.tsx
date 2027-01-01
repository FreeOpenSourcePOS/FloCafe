'use client';

import { useEffect, useMemo, useRef } from 'react';
import { Search, SlidersHorizontal, X } from 'lucide-react';
import toast from 'react-hot-toast';
import type { Category, Product, ProductVariant } from '@/lib/types';
import { useCartStore } from '@/store/cart';
import { usePosSettingsStore } from '@/store/pos-settings';
import { nameToColor } from '@/lib/image-utils';
import TagBadge from './DietaryBadge';
import { productNeedsCustomizer } from '@/lib/product-variants';
import api from '@/lib/api';
import { useTranslations } from 'use-intl';
import { fractionalQuantityStep, parseDbTimestamp } from '@/lib/utils';
import { useFormatCurrency } from '@/hooks/useFormatCurrency';
import { resolveScannedProduct } from '@/lib/scale-barcode';
import { subscribeToQuickSearch } from '@/lib/quick-search';
import { parseQuantitySearch } from '@/lib/quantity-search';
import { focusPosSearch, POS_SEARCH_ATTRIBUTE } from '@/lib/pos-search-focus';
import {
  sortCategories,
  sortProducts,
  type PosCategorySort,
  type PosItemSort,
} from '@/lib/pos-sort';
import CollapsiblePosChoices from './CollapsiblePosChoices';

/** The category chip shared by both category row modes. */
function CategoryChip({
  categoryName,
  categoryColor,
  isSelected,
  onSelect,
  wrap = false,
}: {
  categoryName: string;
  categoryColor: string | null;
  isSelected: boolean;
  onSelect: () => void;
  wrap?: boolean;
}) {
  const colorClasses = getCategoryColorClasses(categoryColor);
  return (
    <button
      onClick={onSelect}
      title={categoryName}
      className={`${wrap ? `${isSelected ? 'max-w-80' : 'max-w-56'} shrink-0 line-clamp-2 break-words text-start leading-tight` : 'max-w-56 truncate whitespace-nowrap'} px-4 py-2 rounded-lg text-sm font-medium transition-colors ${
        isSelected
          ? colorClasses
            ? `${colorClasses.activeBg} ${colorClasses.activeText}`
            : 'bg-brand text-white'
          : colorClasses
            ? `${colorClasses.bg} ${colorClasses.text} border ${colorClasses.border} hover:opacity-80`
            : 'bg-card text-foreground border border-border hover:bg-muted'
      }`}
    >
      {categoryName}
    </button>
  );
}

/**
 * The category row. The cashier POS opts into the measured collapse row; the
 * Server App keeps the horizontal-scroll layout unchanged.
 */
function CategoryRow({
  className,
  collapse,
  categories,
  selectedCategory,
  setSelectedCategory,
  allLabel,
  resetKey,
}: {
  className: string;
  collapse: boolean;
  categories: Category[];
  selectedCategory: Category['id'] | null;
  setSelectedCategory: (id: Category['id'] | null) => void;
  allLabel: string;
  resetKey: string | null;
}) {
  const allChip = (
    <button
      onClick={() => setSelectedCategory(null)}
      title={collapse ? allLabel : undefined}
      className={`${collapse ? 'min-w-0 truncate ' : ''}px-4 py-2 rounded-lg text-sm font-medium whitespace-nowrap transition-colors ${
        !selectedCategory
          ? 'bg-brand text-white'
          : 'bg-card text-foreground border border-border hover:bg-muted'
      }`}
    >
      {allLabel}
    </button>
  );

  const categoryChips = categories
    .filter((cat) => cat.id != null)
    .map((cat) => ({
      key: String(cat.id),
      render: () => (
        <CategoryChip
          categoryName={cat.name}
          categoryColor={cat.color}
          isSelected={selectedCategory != null && String(selectedCategory) === String(cat.id)}
          onSelect={() => setSelectedCategory(cat.id)}
          wrap={!collapse}
        />
      ),
    }));

  if (!collapse) {
    return (
      <div
        data-testid="pos-category-row"
        className={`flex flex-nowrap gap-2 ${className} overflow-x-auto`}
      >
        {allChip}
        {categoryChips.map((chip) => (
          <div key={chip.key} className="shrink-0">
            {chip.render()}
          </div>
        ))}
      </div>
    );
  }

  return (
    <div className={className}>
      <CollapsiblePosChoices
        data-testid="pos-category-row"
        ariaLabel={allLabel}
        resetKey={resetKey}
        choices={[
          { key: 'all', node: allChip },
          ...categoryChips.map((chip) => ({
            key: chip.key,
            node: chip.render(),
          })),
        ]}
        mandatoryKeys={['all', ...(selectedCategory != null ? [String(selectedCategory)] : [])]}
      />
    </div>
  );
}

function isValidProductQuantity(product: Product, quantity: number): boolean {
  if (!Number.isFinite(quantity) || quantity <= 0) return false;
  if (Number.isInteger(quantity)) return true;
  const step = fractionalQuantityStep(product);
  return step !== null && Math.abs(quantity / step - Math.round(quantity / step)) <= 1e-8;
}

function filterProductsByCategoryAndQuery(
  products: Product[],
  filterCategoryId: string | null,
  query: string,
): Product[] {
  const normalizedQuery = query.toLowerCase();
  return products.filter((p) => {
    const matchCat =
      filterCategoryId === null ||
      (p.category_id != null && String(p.category_id) === filterCategoryId);
    const matchSearch = !normalizedQuery || p.name.toLowerCase().includes(normalizedQuery);
    return matchCat && matchSearch;
  });
}

const CATEGORY_COLORS: Record<
  string,
  {
    bg: string;
    text: string;
    border: string;
    activeBg: string;
    activeText: string;
  }
> = {
  red: {
    bg: 'bg-red-50 dark:bg-red-950/40',
    text: 'text-red-700 dark:text-red-300',
    border: 'border-red-200 dark:border-red-800/40',
    activeBg: 'bg-red-500',
    activeText: 'text-white',
  },
  orange: {
    bg: 'bg-orange-50 dark:bg-orange-950/40',
    text: 'text-orange-700 dark:text-orange-300',
    border: 'border-orange-200 dark:border-orange-800/40',
    activeBg: 'bg-orange-500',
    activeText: 'text-white',
  },
  amber: {
    bg: 'bg-amber-50 dark:bg-amber-950/40',
    text: 'text-amber-700 dark:text-amber-300',
    border: 'border-amber-200 dark:border-amber-800/40',
    activeBg: 'bg-amber-500',
    activeText: 'text-white',
  },
  yellow: {
    bg: 'bg-yellow-50 dark:bg-yellow-950/40',
    text: 'text-yellow-700 dark:text-yellow-300',
    border: 'border-yellow-200 dark:border-yellow-800/40',
    activeBg: 'bg-yellow-500',
    activeText: 'text-white',
  },
  lime: {
    bg: 'bg-lime-50 dark:bg-lime-950/40',
    text: 'text-lime-700 dark:text-lime-300',
    border: 'border-lime-200 dark:border-lime-800/40',
    activeBg: 'bg-lime-500',
    activeText: 'text-white',
  },
  green: {
    bg: 'bg-green-50 dark:bg-green-950/40',
    text: 'text-green-700 dark:text-green-300',
    border: 'border-green-200 dark:border-green-800/40',
    activeBg: 'bg-green-500',
    activeText: 'text-white',
  },
  emerald: {
    bg: 'bg-emerald-50 dark:bg-emerald-950/40',
    text: 'text-emerald-700 dark:text-emerald-300',
    border: 'border-emerald-200 dark:border-emerald-800/40',
    activeBg: 'bg-emerald-500',
    activeText: 'text-white',
  },
  teal: {
    bg: 'bg-teal-50 dark:bg-teal-950/40',
    text: 'text-teal-700 dark:text-teal-300',
    border: 'border-teal-200 dark:border-teal-800/40',
    activeBg: 'bg-teal-500',
    activeText: 'text-white',
  },
  cyan: {
    bg: 'bg-cyan-50 dark:bg-cyan-950/40',
    text: 'text-cyan-700 dark:text-cyan-300',
    border: 'border-cyan-200 dark:border-cyan-800/40',
    activeBg: 'bg-cyan-500',
    activeText: 'text-white',
  },
  sky: {
    bg: 'bg-sky-50 dark:bg-sky-950/40',
    text: 'text-sky-700 dark:text-sky-300',
    border: 'border-sky-200 dark:border-sky-800/40',
    activeBg: 'bg-sky-500',
    activeText: 'text-white',
  },
  blue: {
    bg: 'bg-blue-50 dark:bg-blue-950/40',
    text: 'text-blue-700 dark:text-blue-300',
    border: 'border-blue-200 dark:border-blue-800/40',
    activeBg: 'bg-blue-500',
    activeText: 'text-white',
  },
  indigo: {
    bg: 'bg-indigo-50 dark:bg-indigo-950/40',
    text: 'text-indigo-700 dark:text-indigo-300',
    border: 'border-indigo-200 dark:border-indigo-800/40',
    activeBg: 'bg-indigo-500',
    activeText: 'text-white',
  },
  violet: {
    bg: 'bg-violet-50 dark:bg-violet-950/40',
    text: 'text-violet-700 dark:text-violet-300',
    border: 'border-violet-200 dark:border-violet-800/40',
    activeBg: 'bg-violet-500',
    activeText: 'text-white',
  },
  purple: {
    bg: 'bg-purple-50 dark:bg-purple-950/40',
    text: 'text-purple-700 dark:text-purple-300',
    border: 'border-purple-200 dark:border-purple-800/40',
    activeBg: 'bg-purple-500',
    activeText: 'text-white',
  },
  fuchsia: {
    bg: 'bg-fuchsia-50 dark:bg-fuchsia-950/40',
    text: 'text-fuchsia-700 dark:text-fuchsia-300',
    border: 'border-fuchsia-200 dark:border-fuchsia-800/40',
    activeBg: 'bg-fuchsia-500',
    activeText: 'text-white',
  },
  pink: {
    bg: 'bg-pink-50 dark:bg-pink-950/40',
    text: 'text-pink-700 dark:text-pink-300',
    border: 'border-pink-200 dark:border-pink-800/40',
    activeBg: 'bg-pink-500',
    activeText: 'text-white',
  },
  rose: {
    bg: 'bg-rose-50 dark:bg-rose-950/40',
    text: 'text-rose-700 dark:text-rose-300',
    border: 'border-rose-200 dark:border-rose-800/40',
    activeBg: 'bg-rose-500',
    activeText: 'text-white',
  },
};

function getCategoryColorClasses(color: string | null | undefined) {
  if (!color) return null;
  return CATEGORY_COLORS[color.toLowerCase()] || null;
}

interface Props {
  categories: Category[];
  products: Product[];
  selectedCategory: string | null;
  setSelectedCategory: (id: string | null) => void;
  search: string;
  setSearch: (s: string) => void;
  currency: string;
  onProductClick: (product: Product, quantity: number) => void;
  /** A scanned variant goes through the cart customizer, so required add-ons and sold-out gating still apply. */
  onScannedVariant: (product: Product, variant: ProductVariant, quantity: number) => void;
  sidebarOpen?: boolean;
  /** Overrides for hosts that keep their own cart, such as the Server App's tableside draft. */
  cartQuantities?: ReadonlyMap<Product['id'], number>;
  onScaledProduct: (product: Product, quantity: number) => void;
  formatPrice?: (amount: number) => string;
  showImages?: boolean;
  gridClassName?: string;
  searchPlaceholder?: string;
  disabled?: boolean;
  /** Cashier-POS opt-in: measured collapsed category row with a toggle. */
  collapseCategories?: boolean;
  categorySort?: PosCategorySort;
  itemSort?: PosItemSort;
  /** Cashier-POS opt-in: put the cursor in the search on open (mouse devices only). */
  autoFocusSearch?: boolean;
}

export default function ProductGrid({
  categories,
  products,
  selectedCategory,
  setSelectedCategory,
  search,
  setSearch,
  onProductClick,
  onScannedVariant,
  sidebarOpen = true,
  cartQuantities: cartQuantitiesOverride,
  onScaledProduct,
  formatPrice,
  showImages,
  gridClassName,
  searchPlaceholder,
  disabled = false,
  collapseCategories = false,
  categorySort = 'saved',
  itemSort = 'saved',
  autoFocusSearch = false,
}: Props) {
  const searchInputRef = useRef<HTMLInputElement>(null);
  const cart = useCartStore();
  const { showProductImages: showProductImagesSetting } = usePosSettingsStore();
  const showProductImages = showImages ?? showProductImagesSetting;
  const t = useTranslations('pos');
  const tCommon = useTranslations('common');
  const validateSelectionQuantity = (product: Product, quantity: number) => {
    if (isValidProductQuantity(product, quantity)) return true;
    toast.error(t('orderQuantityInvalid'));
    return false;
  };
  const tenantFmt = useFormatCurrency();
  const fmt = formatPrice ?? tenantFmt;
  useEffect(() => {
    const focusSearchInput = () => {
      searchInputRef.current?.focus();
      searchInputRef.current?.select();
    };
    return subscribeToQuickSearch(focusSearchInput);
  }, []);
  useEffect(() => {
    if (autoFocusSearch) focusPosSearch(searchInputRef.current);
  }, [autoFocusSearch]);
  const cartStoreQuantities = useMemo(() => {
    const quantities = new Map<Product['id'], number>();
    for (const item of cart.items) {
      quantities.set(item.product.id, (quantities.get(item.product.id) || 0) + item.quantity);
    }
    return quantities;
  }, [cart.items]);
  const cartQuantities = cartQuantitiesOverride ?? cartStoreQuantities;

  const parsedSearch = useMemo(() => parseQuantitySearch(search), [search]);
  const activeQuery = parsedSearch ? parsedSearch.query : search;

  const categoryById = useMemo(
    () => new Map(categories.map((cat) => [String(cat.id), cat])),
    [categories],
  );
  const rootCategories = useMemo(
    () => categories.filter((cat) => cat.is_active !== false && !cat.parent_id),
    [categories],
  );
  const sortedCategories = useMemo(
    () => sortCategories(rootCategories, categorySort),
    [rootCategories, categorySort],
  );
  const selectedCategoryObj = selectedCategory ? categoryById.get(String(selectedCategory)) : null;
  const activeRootId = selectedCategoryObj
    ? selectedCategoryObj.parent_id && categoryById.has(String(selectedCategoryObj.parent_id))
      ? String(selectedCategoryObj.parent_id)
      : String(selectedCategoryObj.id)
    : // The menu may have been reloaded for someone who cannot sell this category.
      categories.length > 0
      ? null
      : selectedCategory;
  const activeSubcategoryId =
    selectedCategoryObj?.parent_id && categoryById.has(String(selectedCategoryObj.parent_id))
      ? String(selectedCategoryObj.id)
      : null;

  const activeSubcategories = useMemo(() => {
    if (!activeRootId) return [];
    const children = categories.filter(
      (cat) => cat.is_active !== false && String(cat.parent_id) === String(activeRootId),
    );
    return sortCategories(children, categorySort);
  }, [categories, activeRootId, categorySort]);

  const filterCategoryId = activeRootId ? activeSubcategoryId || String(activeRootId) : null;

  const sortedProducts = useMemo(() => sortProducts(products, itemSort), [products, itemSort]);

  const filtered = filterProductsByCategoryAndQuery(sortedProducts, filterCategoryId, activeQuery);

  return (
    <div
      data-testid="pos-product-grid"
      className="flex-1 flex flex-col min-w-0 h-full overflow-hidden"
    >
      <div className="shrink-0 mb-3">
        <div className="relative mb-2">
          <Search
            size={16}
            className="absolute start-3 top-1/2 -translate-y-1/2 text-muted-foreground pointer-events-none"
          />
          <input
            ref={searchInputRef}
            {...{ [POS_SEARCH_ATTRIBUTE]: '' }}
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            onKeyDown={(e) => {
              if (
                e.nativeEvent?.isComposing ||
                (e as { isComposing?: boolean }).isComposing ||
                e.keyCode === 229
              ) {
                return;
              }
              const currentSearch =
                typeof e.currentTarget?.value === 'string' ? e.currentTarget.value : search;
              if (e.key === 'Escape' && currentSearch) {
                e.stopPropagation?.();
                setSearch('');
                return;
              }
              if (e.key !== 'Enter' || disabled) return;
              // Typed or pasted barcode, or multiplier search (e.g. 3*latte)
              const trimmed = currentSearch.trim();
              if (!trimmed) return;
              const rawMatch = resolveScannedProduct(trimmed, products);
              const parsedQty = rawMatch ? null : parseQuantitySearch(trimmed);
              const targetCode = parsedQty ? parsedQty.query : trimmed;
              if (!targetCode) return;
              const quantityToAdd = parsedQty ? parsedQty.quantity : 1;
              const match = rawMatch ?? resolveScannedProduct(targetCode, products);
              if (match) {
                if (match.scaleBarcode) {
                  const matchedQuantity = match.quantity * quantityToAdd;
                  if (!validateSelectionQuantity(match.product, matchedQuantity)) return;
                  onScaledProduct(match.product, matchedQuantity);
                } else if (match.variant) {
                  if (!validateSelectionQuantity(match.product, quantityToAdd)) return;
                  onScannedVariant(match.product, match.variant, quantityToAdd);
                } else {
                  if (!validateSelectionQuantity(match.product, quantityToAdd)) return;
                  onProductClick(match.product, quantityToAdd);
                }
                setSearch('');
                return;
              }

              const liveFiltered =
                currentSearch === search
                  ? filtered
                  : filterProductsByCategoryAndQuery(sortedProducts, filterCategoryId, targetCode);
              const matchedProduct =
                liveFiltered.find((p) => p.name.toLowerCase() === targetCode.toLowerCase()) ||
                (liveFiltered.length === 1 ? liveFiltered[0] : null);

              if (matchedProduct) {
                if (!validateSelectionQuantity(matchedProduct, quantityToAdd)) return;
                onProductClick(matchedProduct, quantityToAdd);
                setSearch('');
              }
            }}
            placeholder={searchPlaceholder ?? `${t('searchProducts')} [/]`}
            data-testid="pos-product-search"
            className="w-full ps-9 pe-9 py-2 bg-card border border-border rounded-xl focus:border-brand outline-none transition-colors text-sm"
          />
          {search ? (
            <button
              type="button"
              onClick={() => {
                setSearch('');
                searchInputRef.current?.focus();
              }}
              aria-label={tCommon('clear')}
              data-testid="pos-product-search-clear"
              className="absolute end-2.5 top-1/2 -translate-y-1/2 p-1 rounded-md text-muted-foreground hover:text-foreground hover:bg-muted transition-colors"
            >
              <X size={14} />
            </button>
          ) : (
            <kbd className="hidden sm:inline-flex absolute end-3 top-1/2 -translate-y-1/2 px-1.5 py-0.5 rounded border border-border bg-muted text-[10px] font-mono text-muted-foreground pointer-events-none">
              /
            </kbd>
          )}
        </div>
        <CategoryRow
          className="pb-1"
          collapse={collapseCategories}
          categories={sortedCategories}
          selectedCategory={activeRootId}
          setSelectedCategory={setSelectedCategory}
          allLabel={t('allCategories')}
          resetKey={
            collapseCategories
              ? cart.customer?.id == null
                ? null
                : String(cart.customer.id)
              : null
          }
        />
        {activeSubcategories.length > 0 && (
          <div
            data-testid="pos-subcategory-row"
            className="mt-1.5 flex flex-nowrap gap-2 overflow-x-auto pb-1"
          >
            {activeSubcategories.map((sub) => (
              <CategoryChip
                key={sub.id}
                categoryName={sub.name}
                categoryColor={sub.color}
                isSelected={activeSubcategoryId === String(sub.id)}
                wrap
                onSelect={() =>
                  setSelectedCategory(
                    activeSubcategoryId === String(sub.id) ? activeRootId : String(sub.id),
                  )
                }
              />
            ))}
          </div>
        )}
      </div>

      {/* min-h-0 overrides the content-based automatic minimum size, so a long
          catalog scrolls inside the grid instead of growing past the viewport. */}
      <div
        data-testid="pos-catalog-scroll"
        className="@container flex-1 min-h-0 overflow-y-auto pb-20 md:pb-0"
      >
        <div
          className={`grid gap-3 p-1 ${
            gridClassName ??
            (sidebarOpen
              ? 'grid-cols-1 @[260px]:grid-cols-2 @[400px]:grid-cols-3 @[640px]:grid-cols-4'
              : 'grid-cols-1 @[260px]:grid-cols-2 @[400px]:grid-cols-3 @[640px]:grid-cols-4 @[860px]:grid-cols-5')
          }`}
        >
          {filtered.map((product) => {
            const inCartQty = cartQuantities.get(product.id) || 0;

            return (
              <button
                key={product.id}
                data-testid="pos-product-card"
                data-tour="pos-product-card"
                type="button"
                disabled={disabled}
                onClick={(event) => {
                  if (disabled) return;
                  const quantity = parsedSearch?.quantity ?? 1;
                  if (!validateSelectionQuantity(product, quantity)) return;
                  onProductClick(product, quantity);
                  setSearch('');
                  // Keyboard activation (detail 0) keeps its place among the cards.
                  if (event?.detail && !productNeedsCustomizer(product)) {
                    focusPosSearch(searchInputRef.current);
                  }
                }}
                className="min-h-36 flex flex-col bg-card rounded-2xl p-2.5 border border-border hover:border-brand/40 active:border-brand active:bg-muted/40 hover:shadow-md transition-all text-start relative cursor-pointer overflow-hidden touch-manipulation focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-brand disabled:opacity-50 disabled:cursor-not-allowed"
              >
                {!!product.track_inventory && (
                  <>
                    {product.stock_quantity <= 0 ? (
                      <span className="absolute top-2 start-2 bg-red-100 dark:bg-red-950/40 text-red-700 dark:text-red-300 text-[10px] font-bold px-2 py-0.5 rounded-full z-10 shadow-sm border border-red-200 dark:border-red-800/40 pointer-events-none">
                        {t('outOfStock')}
                      </span>
                    ) : product.stock_quantity <= (product.low_stock_threshold || 0) ? (
                      <span className="absolute top-2 start-2 bg-orange-100 dark:bg-orange-950/40 text-orange-700 dark:text-orange-300 text-[10px] font-bold px-2 py-0.5 rounded-full z-10 shadow-sm border border-orange-200 dark:border-orange-800/40 pointer-events-none">
                        {t('lowStock')}
                      </span>
                    ) : null}
                  </>
                )}
                {inCartQty > 0 && (
                  <span className="absolute top-0 end-0 bg-brand text-white text-xs w-6 h-6 rounded-es-xl flex items-center justify-center font-bold z-10">
                    {inCartQty}
                  </span>
                )}

                {showProductImages && (
                  <div className="w-full shrink-0 aspect-square rounded-lg mb-3 relative overflow-hidden">
                    {/* Always-visible background tile — no flash when image loads */}
                    <div
                      className="absolute inset-0 flex items-center justify-center"
                      style={{ backgroundColor: nameToColor(product.name) }}
                    >
                      <span className="text-2xl font-bold text-white/80">
                        {product.name.substring(0, 2).toUpperCase()}
                      </span>
                    </div>

                    {/* Image overlays the tile when available */}
                    {product.has_image && (
                      <img
                        src={`${api.defaults.baseURL}/products/${product.id}/image?t=${product.updated_at ? parseDbTimestamp(product.updated_at).getTime() : 0}`}
                        alt={product.name}
                        className="absolute inset-0 w-full h-full object-cover rounded-lg"
                        onError={(e) => {
                          (e.target as HTMLImageElement).style.display = 'none';
                        }}
                      />
                    )}

                    {product.tags && product.tags.length > 0 && (
                      <span className="absolute bottom-1.5 end-1.5 z-10">
                        <TagBadge tag={product.tags[0]} />
                      </span>
                    )}
                  </div>
                )}

                <h3 className="font-medium text-foreground text-sm line-clamp-2 leading-snug">
                  {product.name}
                </h3>
                {product.requires_kitchen === false && (
                  <p className="text-[11px] text-muted-foreground leading-snug">
                    {t('readyMadeNoKitchen')}
                  </p>
                )}
                <div className="mt-auto pt-1 flex items-center justify-between gap-1">
                  <p className="text-brand font-bold">{fmt(Number(product.price))}</p>
                  <div className="flex items-center gap-1 shrink-0">
                    {!showProductImages && product.tags && product.tags.length > 0 && (
                      <TagBadge tag={product.tags[0]} />
                    )}
                    {productNeedsCustomizer(product) && (
                      <span
                        className="touch-target -me-2 -my-2 rounded-lg text-muted-foreground"
                        title={t('customisable')}
                        aria-label={t('customisable')}
                      >
                        <SlidersHorizontal size={16} />
                      </span>
                    )}
                  </div>
                </div>
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}
