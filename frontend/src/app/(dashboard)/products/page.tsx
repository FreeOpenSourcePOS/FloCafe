'use client';

import { useState, useEffect, useRef, useCallback, Suspense } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import api from '@/lib/api';
import { useAuthStore } from '@/store/auth';
import { Button } from '@/components/ui/button';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import toast from 'react-hot-toast';
import {
  Plus,
  Pencil,
  Trash2,
  X,
  Package,
  Folder,
  Puzzle,
  FileSpreadsheet,
  Download,
  Upload,
  CheckCircle,
  AlertCircle,
  AlertTriangle,
  Printer,
  QrCode,
  ChevronUp,
  ChevronDown,
  Search,
} from 'lucide-react';
import type { Product, Category, AddonGroup, Addon } from '@/lib/types';
import {
  buildVariantsPayload,
  hasInvalidVariantRow,
  moveVariantRow,
  newVariantRow,
  removeVariantRow,
  toVariantRows,
  type ProductVariantRow,
} from '@/lib/product-variants';
import TagBadge, { tagLabel } from '@/components/pos/DietaryBadge';
import { parseDbTimestamp } from '@/lib/utils';
import ImageUploader from '@/components/products/ImageUploader';
import MenuImportReviewPanel, { MenuImportIssues } from '@/components/products/MenuImportReview';
import type { MenuCategoryChange, MenuImportReview } from '@shared/menu-import';
import { isAxiosError } from 'axios';
import dynamic from 'next/dynamic';
import { getCurrencySymbol, getCountryByCode, getCurrencyUnitAdapter } from '@/lib/countries';
import { roundCurrencyValue } from '@/lib/currency-input';
import { useFormatCurrency } from '@/hooks/useFormatCurrency';
import { useAmountFormat } from '@/hooks/useAmountFormat';
import CurrencyAmountInput from '@/components/ui/CurrencyAmountInput';
import { useConfirm } from '@/hooks/use-confirm';
import { nameToColor } from '@/lib/image-utils';
import { useTranslations, type AppConfig } from 'use-intl';
import { tenantCan } from '@/lib/permissions';
import { isMenuCategoryVisible } from '@/lib/printer/menu-web-print';
import { HistoryButton } from '@/components/audit/EntityHistory';
import { ArchivedButton } from '@/components/removal/ArchivedButton';
import { BulkRemovalDialog, type BulkSelection } from '@/components/removal/BulkRemovalDialog';
import { ClearCatalogButton } from '@/components/removal/ClearCatalogButton';
import { RemovalDialog, type RemovalTarget } from '@/components/removal/RemovalDialog';

type PosKey = keyof AppConfig['Messages']['pos'];
type ProductsKey = keyof AppConfig['Messages']['products'];

// Loaded on demand: the menu printer pulls the thermal print kernel in, which the
// catalog page has no use for until the merchant opens the dialog.
const PrintMenuModal = dynamic(() => import('@/components/products/PrintMenuModal'), {
  ssr: false,
});

const PRESET_TAGS: { key: string; labelKey: PosKey }[] = [
  { key: 'veg', labelKey: 'tagVeg' },
  { key: 'non_veg', labelKey: 'tagNonVeg' },
  { key: 'vegan', labelKey: 'tagVegan' },
  { key: 'egg', labelKey: 'tagEgg' },
  { key: 'spicy', labelKey: 'tagSpicy' },
  { key: 'contains_nuts', labelKey: 'tagContainsNuts' },
  { key: 'gluten_free', labelKey: 'tagGlutenFree' },
  { key: 'dairy_free', labelKey: 'tagDairyFree' },
  { key: 'halal', labelKey: 'tagHalal' },
  { key: 'new_arrival', labelKey: 'tagNewArrival' },
  { key: 'bestseller', labelKey: 'tagBestseller' },
  { key: 'organic', labelKey: 'tagOrganic' },
  { key: 'fragrance_free', labelKey: 'tagFragranceFree' },
  { key: 'limited', labelKey: 'tagLimited' },
];

const CATEGORY_COLORS: { key: string; labelKey: ProductsKey; bg: string; text: string }[] = [
  { key: '', labelKey: 'colorNone', bg: 'bg-muted', text: 'text-muted-foreground' },
  { key: 'red', labelKey: 'colorRed', bg: 'bg-red-100', text: 'text-red-700' },
  { key: 'orange', labelKey: 'colorOrange', bg: 'bg-orange-100', text: 'text-orange-700' },
  { key: 'amber', labelKey: 'colorAmber', bg: 'bg-amber-100', text: 'text-amber-700' },
  { key: 'yellow', labelKey: 'colorYellow', bg: 'bg-yellow-100', text: 'text-yellow-700' },
  { key: 'lime', labelKey: 'colorLime', bg: 'bg-lime-100', text: 'text-lime-700' },
  { key: 'green', labelKey: 'colorGreen', bg: 'bg-green-100', text: 'text-green-700' },
  { key: 'emerald', labelKey: 'colorEmerald', bg: 'bg-emerald-100', text: 'text-emerald-700' },
  { key: 'teal', labelKey: 'colorTeal', bg: 'bg-teal-100', text: 'text-teal-700' },
  { key: 'cyan', labelKey: 'colorCyan', bg: 'bg-cyan-100', text: 'text-cyan-700' },
  { key: 'sky', labelKey: 'colorSky', bg: 'bg-sky-100', text: 'text-sky-700' },
  { key: 'blue', labelKey: 'colorBlue', bg: 'bg-blue-100', text: 'text-blue-700' },
  { key: 'indigo', labelKey: 'colorIndigo', bg: 'bg-indigo-100', text: 'text-indigo-700' },
  { key: 'violet', labelKey: 'colorViolet', bg: 'bg-violet-100', text: 'text-violet-700' },
  { key: 'purple', labelKey: 'colorPurple', bg: 'bg-purple-100', text: 'text-purple-700' },
  { key: 'fuchsia', labelKey: 'colorFuchsia', bg: 'bg-fuchsia-100', text: 'text-fuchsia-700' },
  { key: 'pink', labelKey: 'colorPink', bg: 'bg-pink-100', text: 'text-pink-700' },
  { key: 'rose', labelKey: 'colorRose', bg: 'bg-rose-100', text: 'text-rose-700' },
];

const VARIANT_CELL =
  'w-full px-2 py-1.5 text-sm border border-gray-300 dark:border-border rounded-lg focus:ring-2 focus:ring-brand outline-none';

type TabType = 'products' | 'categories' | 'addons';

/** One editable add-on row inside the add-on group editor. */
interface AddonEditorRow {
  id?: number | string;
  name: string;
  price: number;
  max_quantity: string;
  is_active?: boolean;
  track_inventory: boolean;
  stock_quantity: string;
  low_stock_threshold: string;
  /**
   * Set only when the merchant edits the stock box. The addon API reads a
   * submitted stock_quantity as an absolute set and writes a ledger movement,
   * so re-saving a group must not overwrite stock an order has since moved.
   */
  stock_edited: boolean;
  tax_category_id?: Addon['tax_category_id'];
  tax_behavior?: Addon['tax_behavior'];
  inherit_parent_tax_category?: Addon['inherit_parent_tax_category'];
}

function resolveProductsTab(value: string | null | undefined): TabType {
  return value === 'categories' || value === 'addons' ? value : 'products';
}

function ProductsTabQuerySync({ onTabChange }: { onTabChange: (tab: TabType) => void }) {
  const tabParam = useSearchParams()?.get('tab');

  useEffect(() => {
    onTabChange(resolveProductsTab(tabParam));
  }, [tabParam, onTabChange]);

  return null;
}

function taxCategoryOptionLabel(tc: { label: string; rate_percent?: number | null }): string {
  return tc.rate_percent != null ? `${tc.label} (${tc.rate_percent}%)` : tc.label;
}

export default function ProductsPage() {
  const t = useTranslations('products');
  const tCommon = useTranslations('common');
  const tQr = useTranslations('qrMenu');
  const tPos = useTranslations('pos');

  // Translate a raw tag string: known tags go through the `pos` namespace;
  // custom tags render a formatted name (reuses DietaryBadge's tagLabel).
  const tagLabelText = (tag: string): string => {
    const label = tagLabel(tag);
    return label.startsWith('pos.') ? tPos(label.slice(4) as PosKey) : label;
  };
  const { currentTenant } = useAuthStore();
  const [activeTab, setActiveTab] = useState<TabType>('products');
  const [products, setProducts] = useState<Product[]>([]);
  const [categories, setCategories] = useState<Category[]>([]);
  const [addonGroups, setAddonGroups] = useState<AddonGroup[]>([]);
  const [productInactiveAddonGroups, setProductInactiveAddonGroups] = useState<AddonGroup[]>([]);
  const [categoryAddonGroups, setCategoryAddonGroups] = useState<AddonGroup[]>([]);
  const [loyaltyEnabled, setLoyaltyEnabled] = useState(false);
  const [globalCashbackPercent, setGlobalCashbackPercent] = useState(0);
  const [loading, setLoading] = useState(true);
  const [showForm, setShowForm] = useState(false);
  const [editingProduct, setEditingProduct] = useState<Product | null>(null);
  const [editingCategory, setEditingCategory] = useState<Category | null>(null);
  const { confirm, ConfirmDialog } = useConfirm();
  const [editingAddonGroup, setEditingAddonGroup] = useState<AddonGroup | null>(null);
  const [categoryForm, setCategoryForm] = useState({
    name: '',
    parent_id: '',
    description: '',
    color: '',
    sort_order: 0,
    is_active: true,
    addon_group_ids: [] as string[],
  });
  const editRequestId = useRef(0);
  const [addonForm, setAddonForm] = useState({
    name: '',
    description: '',
    is_required: false,
    allow_multiple_quantities: false,
    min_selection: 0,
    max_selection: 10,
  });
  const [showAddonModal, setShowAddonModal] = useState(false);

  const [addonList, setAddonList] = useState<AddonEditorRow[]>([]);
  const [form, setForm] = useState({
    name: '',
    category_id: '',
    price: '',
    cost_price: '',
    cb_percent: '',
    sku: '',
    barcode: '',
    sale_unit: 'each' as Product['sale_unit'],
    allow_fractional_quantity: false,
    requires_kitchen: true,
    weight_precision: '3',
    inventory_product_id: '',
    inventory_deduction_quantity: '1',
    tax_category_id: '',
    tax_behavior: 'country_default',
    description: '',
    track_inventory: false,
    stock_quantity: '0',
    low_stock_threshold: '5',
    is_active: true,
    tags: [] as string[],
    customTag: '',
    has_variants: false,
    variants: [] as ProductVariantRow[],
    addon_group_ids: [] as string[],
    image_url: null as string | null,
  });
  const [imageTouched, setImageTouched] = useState(false);
  const [search, setSearch] = useState('');

  const [showCsvModal, setShowCsvModal] = useState(false);
  const [showPrintMenuModal, setShowPrintMenuModal] = useState(false);
  const [csvType, setCsvType] = useState<'categories' | 'products' | 'addons'>('categories');
  const [csvFile, setCsvFile] = useState<File | null>(null);
  const [menuReview, setMenuReview] = useState<MenuImportReview | null>(null);
  const [menuChanges, setMenuChanges] = useState<Record<string, MenuCategoryChange>>({});
  const [menuReviewDirty, setMenuReviewDirty] = useState(false);
  const [menuReviewChanged, setMenuReviewChanged] = useState(false);
  const [csvResult, setCsvResult] = useState<Record<string, unknown> | null>(null);
  const [csvUploading, setCsvUploading] = useState(false);
  const [removal, setRemoval] = useState<(RemovalTarget & { after?: () => void }) | null>(null);
  const [selectedProducts, setSelectedProducts] = useState<ReadonlySet<string>>(new Set());
  const [bulkSelection, setBulkSelection] = useState<BulkSelection | null>(null);
  const [selectedCategories, setSelectedCategories] = useState<ReadonlySet<string>>(new Set());
  const tRemoval = useTranslations('removal');

  const [taxCategories, setTaxCategories] = useState<
    { id: string; label: string; rate_percent?: number | null; rate_label?: string | null }[]
  >([]);
  const [defaultTaxCategoryId, setDefaultTaxCategoryId] = useState('');
  const [showBulkTaxModal, setShowBulkTaxModal] = useState(false);
  const [bulkTaxCategoryId, setBulkTaxCategoryId] = useState('');
  const [bulkTaxApplying, setBulkTaxApplying] = useState(false);
  const [savingAddonGroup, setSavingAddonGroup] = useState(false);
  const addonGroupSaveInFlight = useRef(false);
  const [reorderingCategories, setReorderingCategories] = useState(false);
  const categoryReorderInFlight = useRef(false);

  const router = useRouter();
  const currency = getCurrencySymbol(
    currentTenant?.currency || '',
    getCountryByCode(currentTenant?.country ?? '')?.locale,
  );
  const unitAdapter = getCurrencyUnitAdapter(currentTenant?.currency || '', currentTenant?.country);
  const fmt = useFormatCurrency();
  const amountFormat = useAmountFormat();
  const isRestaurant = (currentTenant?.business_type ?? 'restaurant') === 'restaurant';
  const isOwnerOrManager = tenantCan(currentTenant, 'catalog.manage');
  const canManageAddons = isRestaurant || isOwnerOrManager;
  const productAddonGroupOptions = [...addonGroups, ...productInactiveAddonGroups];
  const categoryAddonGroupOptions = [...addonGroups, ...categoryAddonGroups];

  const handleTabChange = useCallback(
    (value: string) => {
      const nextTab = resolveProductsTab(value);
      setActiveTab(nextTab);
      const params = new URLSearchParams(window.location.search);
      params.set('tab', nextTab);
      router.replace(`${window.location.pathname}?${params.toString()}`, { scroll: false });
    },
    [router],
  );

  const fetchData = async () => {
    try {
      const requests: Promise<{ data: Record<string, unknown> }>[] = [
        api.get('/products?include_inactive_variants=true'),
        api.get('/categories'),
      ];
      if (canManageAddons) requests.push(api.get('/addon-groups'));
      const [prodRes, catRes, agRes] = await Promise.all(requests);
      setProducts((prodRes.data.products as Product[]) || []);
      setCategories((catRes.data.categories as Category[]) || []);
      if (agRes) setAddonGroups((agRes.data.addon_groups as AddonGroup[]) || []);
    } catch {
      toast.error(t('failedToLoad'));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    const controller = new AbortController();
    const requests: Promise<{ data: Record<string, unknown> }>[] = [
      api.get('/products?include_inactive_variants=true', { signal: controller.signal }),
      api.get('/categories', { signal: controller.signal }),
    ];
    if (canManageAddons) requests.push(api.get('/addon-groups', { signal: controller.signal }));
    Promise.all(requests)
      .then(([prodRes, catRes, agRes]) => {
        setProducts((prodRes.data.products as Product[]) || []);
        setCategories((catRes.data.categories as Category[]) || []);
        if (agRes) setAddonGroups((agRes.data.addon_groups as AddonGroup[]) || []);
      })
      .catch((err: unknown) => {
        if (!(err instanceof Error && (err.name === 'CanceledError' || err.name === 'AbortError')))
          toast.error(t('failedToLoad'));
      })
      .finally(() => {
        setLoading(false);
      });
    api
      .get('/tax/categories', { signal: controller.signal })
      .then((res) => {
        const data = res.data as {
          categories?: {
            id: string;
            label: string;
            rate_percent?: number | null;
            rate_label?: string | null;
          }[];
          default_category_id?: string | null;
        };
        setTaxCategories(data.categories || []);
        setDefaultTaxCategoryId(data.default_category_id || '');
      })
      .catch((err: unknown) => {
        if (!(err instanceof Error && (err.name === 'CanceledError' || err.name === 'AbortError')))
          setTaxCategories([]);
      });
    api
      .get('/settings/loyalty', { signal: controller.signal })
      .then((res) => {
        setLoyaltyEnabled(!!res.data.loyalty_enabled);
        setGlobalCashbackPercent(Number(res.data.global_cashback_percent) || 0);
      })
      .catch(() => {});
    return () => controller.abort();
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const selectCsvFile = (file: File | null) => {
    setCsvFile(file);
    setCsvResult(null);
    setMenuReview(null);
    setMenuChanges({});
    setMenuReviewDirty(false);
    setMenuReviewChanged(false);
  };

  const openCsvModal = (type: 'categories' | 'products' | 'addons') => {
    setCsvType(type);
    selectCsvFile(null);
    setShowCsvModal(true);
  };

  const downloadCsv = async (path: string, filename: string) => {
    try {
      const res = await api.get(path, { responseType: 'blob' });
      const url = URL.createObjectURL(res.data as Blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      a.click();
      URL.revokeObjectURL(url);
    } catch {
      toast.error(tCommon('downloadFailed'));
    }
  };

  const legacyProducts = products.filter((p) => !p.tax_category_id && p.is_active);

  const handleBulkTaxAssign = async () => {
    if (!bulkTaxCategoryId || legacyProducts.length === 0) return;
    setBulkTaxApplying(true);
    try {
      const results = await Promise.allSettled(
        legacyProducts.map((p) =>
          api.put(`/products/${p.id}`, { tax_category_id: bulkTaxCategoryId }),
        ),
      );
      const failedCount = results.filter((r) => r.status === 'rejected').length;
      if (failedCount > 0) {
        toast.error(
          t('categoryAssignPartial', {
            assigned: results.length - failedCount,
            total: results.length,
            failed: failedCount,
          }),
        );
      } else {
        toast.success(t('categoryAssignSuccess', { count: results.length }));
      }
      setShowBulkTaxModal(false);
      fetchData();
    } finally {
      setBulkTaxApplying(false);
    }
  };

  const reviewRequired = !menuReview || menuReviewDirty;
  const menuHasChanges =
    menuReview && menuReview.created + menuReview.updated + menuReview.reactivated > 0;
  const invalidMenuChange = Object.values(menuChanges).some(
    ({ categoryId, name }) => !categoryId && !name.trim(),
  );

  const handleCsvUpload = async () => {
    if (!csvFile) return;
    setCsvUploading(true);
    setCsvResult(null);
    setMenuReviewChanged(false);
    try {
      const csv = await csvFile.text();
      if (csvType === 'products') {
        const mode = reviewRequired ? 'preview' : 'confirm';
        const { data } = await api.post<MenuImportReview>('/menu-csv/import/products', {
          csv,
          mode,
          categoryChanges: Object.values(menuChanges),
          reviewToken: mode === 'confirm' ? menuReview?.reviewToken : undefined,
        });
        if (mode === 'preview') {
          setMenuReview(data);
          setMenuReviewDirty(false);
          return;
        }
        setCsvResult(data);
        setMenuReview(null);
      } else {
        const { data } = await api.post(`/menu-csv/import/${csvType}`, { csv });
        setCsvResult(data);
      }
      fetchData();
    } catch (error) {
      if (
        isAxiosError<{ error: string; review?: MenuImportReview }>(error) &&
        error.response?.data?.error === 'menu_import_changed' &&
        error.response.data.review
      ) {
        setMenuReview(error.response.data.review);
        setMenuReviewChanged(true);
      } else {
        toast.error(tCommon('importFailed'));
      }
    } finally {
      setCsvUploading(false);
    }
  };

  const resetForm = () => {
    editRequestId.current += 1;
    setProductInactiveAddonGroups([]);
    setForm({
      name: '',
      category_id: '',
      price: '',
      cost_price: '',
      cb_percent: '',
      sku: '',
      barcode: '',
      sale_unit: 'each',
      allow_fractional_quantity: false,
      requires_kitchen: true,
      weight_precision: '3',
      inventory_product_id: '',
      inventory_deduction_quantity: '1',
      tax_category_id: '',
      tax_behavior: 'country_default',
      description: '',
      track_inventory: false,
      stock_quantity: '0',
      low_stock_threshold: '5',
      is_active: true,
      tags: [],
      customTag: '',
      has_variants: false,
      variants: [],
      addon_group_ids: [],
      image_url: null,
    });
    setImageTouched(false);
    setEditingProduct(null);
    setShowForm(false);
  };

  const openCreate = () => {
    resetForm();
    setForm((current) => ({ ...current, tax_category_id: defaultTaxCategoryId }));
    setShowForm(true);
  };

  const openEdit = async (product: Product) => {
    const requestId = ++editRequestId.current;
    const addonGroupIds =
      product.addon_group_ids ?? product.addon_groups?.map((group) => group.id) ?? [];
    const inactiveGroupIds = addonGroupIds.filter(
      (id) => !addonGroups.some((group) => group.id === id),
    );
    let inactiveGroups: AddonGroup[] = [];
    if (inactiveGroupIds.length > 0) {
      try {
        const response = await api.get('/addon-groups?include_inactive=true');
        inactiveGroups = ((response.data.addon_groups as AddonGroup[]) || []).filter(
          (group) => !group.is_active && inactiveGroupIds.includes(group.id),
        );
      } catch {
        if (requestId === editRequestId.current) toast.error(t('failedToLoad'));
      }
    }
    if (requestId !== editRequestId.current) return;
    const variantRows = toVariantRows(product.variants);
    setProductInactiveAddonGroups(inactiveGroups);
    setEditingProduct(product);
    setForm({
      name: product.name,
      category_id: product.category_id != null ? String(product.category_id) : '',
      price: String(product.price),
      cost_price: String(product.cost ?? ''),
      cb_percent:
        product.cb_percent === null || product.cb_percent === undefined
          ? ''
          : String(product.cb_percent),
      sku: product.sku || '',
      barcode: product.barcode || '',
      sale_unit: product.sale_unit || 'each',
      allow_fractional_quantity: !!product.allow_fractional_quantity,
      requires_kitchen: product.requires_kitchen !== false,
      weight_precision: String(product.weight_precision ?? 3),
      inventory_product_id: product.inventory_product_id || '',
      inventory_deduction_quantity: String(product.inventory_deduction_quantity ?? 1),
      tax_category_id: product.tax_category_id || '',
      tax_behavior: product.tax_behavior || 'country_default',
      description: product.description || '',
      track_inventory: product.track_inventory,
      stock_quantity: String(product.stock_quantity || '0'),
      low_stock_threshold: String(product.low_stock_threshold ?? '5'),
      is_active: product.is_active,
      tags: product.tags || [],
      customTag: '',
      has_variants: variantRows.length > 0,
      variants: variantRows,
      addon_group_ids: addonGroupIds,
      image_url: product.has_image ? 'EXISTING' : null,
    });
    setShowForm(true);
  };

  const addVariantRow = () =>
    setForm((prev) => ({
      ...prev,
      has_variants: true,
      variants: [...prev.variants, newVariantRow()],
    }));

  const updateVariantRow = (idx: number, patch: Partial<ProductVariantRow>) =>
    setForm((prev) => ({
      ...prev,
      variants: prev.variants.map((row, i) =>
        i === idx ? { ...row, ...patch, touched: true } : row,
      ),
    }));

  const shiftVariantRow = (idx: number, offset: -1 | 1) =>
    setForm((prev) => ({
      ...prev,
      variants: moveVariantRow(prev.variants, idx, offset),
    }));

  const dropVariantRow = (idx: number) => {
    const id = form.variants[idx]?.id;
    const drop = () =>
      setForm((prev) => ({
        ...prev,
        variants: removeVariantRow(prev.variants, idx),
      }));
    if (id) setRemoval({ entity: 'product_variant', id, after: drop });
    else drop();
  };

  // The editor loads deactivated variants so the row can be switched back on;
  // make stopping sales explicit before taking it.
  const toggleVariantActive = async (idx: number, isActive: boolean) => {
    if (isActive) {
      updateVariantRow(idx, { is_active: true });
      return;
    }
    if (
      await confirm(t('variantDeactivateConfirm'), {
        destructive: true,
        confirmLabel: tCommon('yes'),
      })
    ) {
      updateVariantRow(idx, { is_active: false });
    } else {
      // Re-render so the controlled checkbox snaps back to the declined value.
      setForm((prev) => ({ ...prev }));
    }
  };

  const toggleHasVariants = async (hasVariants: boolean) => {
    if (hasVariants) {
      setForm((prev) => ({ ...prev, has_variants: true }));
      return;
    }
    if (
      !(await confirm(t('variantRemoveAllConfirm'), {
        destructive: true,
        confirmLabel: tCommon('yes'),
      }))
    ) {
      // Re-render so the controlled switch snaps back to the declined value.
      setForm((prev) => ({ ...prev }));
      return;
    }
    setForm((prev) => ({ ...prev, has_variants: false }));
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (loyaltyEnabled && form.cb_percent !== '') {
      const parsed = Number(form.cb_percent);
      if (isNaN(parsed) || parsed < 0 || parsed > 100) {
        toast.error(t('invalidCashbackRate'));
        return;
      }
    }
    if (form.has_variants && hasInvalidVariantRow(form.variants)) {
      toast.error(t('variantRowInvalid'));
      return;
    }
    try {
      const cbPercentVal: number | null = form.cb_percent === '' ? null : Number(form.cb_percent);

      const payload: Record<string, unknown> = {
        name: form.name,
        category_id: form.category_id || null,
        price: roundCurrencyValue(Number(form.price), unitAdapter.maxDecimals),
        cost_price:
          form.cost_price === ''
            ? null
            : roundCurrencyValue(Number(form.cost_price), unitAdapter.maxDecimals),
        cb_percent: cbPercentVal,
        sku: form.sku || null,
        barcode: form.barcode || null,
        sale_unit: form.sale_unit,
        allow_fractional_quantity: form.allow_fractional_quantity,
        requires_kitchen: form.requires_kitchen,
        weight_precision: Number(form.weight_precision),
        ...(form.inventory_product_id
          ? {
              inventory_product_id: form.inventory_product_id,
              inventory_deduction_quantity: Number(form.inventory_deduction_quantity) || 1,
            }
          : { inventory_product_id: null }),
        tax_category_id: form.tax_category_id || null,
        tax_behavior: form.tax_category_id ? form.tax_behavior : 'country_default',
        description: form.description || null,
        track_inventory: form.track_inventory,
        stock_quantity: Number(form.stock_quantity),
        low_stock_threshold: Number(form.low_stock_threshold),
        is_active: form.is_active,
        tags: form.tags.length > 0 ? form.tags : null,
        variants: buildVariantsPayload(
          form.has_variants ? form.variants : [],
          unitAdapter.maxDecimals,
        ),
        addon_group_ids: form.addon_group_ids,
      };

      // Only include image_url when the user actually touched the image field
      // (avoids sending 50KB payloads when the image wasn't changed)
      if (imageTouched) {
        payload.image_url = form.image_url; // Can be a data URI or null (to clear)
      }

      if (editingProduct) {
        await api.put(`/products/${editingProduct.id}`, payload);
        toast.success(t('updated'));
      } else {
        await api.post('/products', payload);
        toast.success(t('created'));
      }
      resetForm();
      fetchData();
    } catch (err: unknown) {
      const message =
        err instanceof Error && 'response' in err
          ? (err as { response?: { data?: { error?: string } } }).response?.data?.error
          : undefined;
      toast.error(message || t('failedToSave'));
    }
  };

  const handleDelete = (id: string) => setRemoval({ entity: 'product', id });

  const toggleProductSelection = (id: string, selected: boolean) =>
    setSelectedProducts((current) => {
      const next = new Set(current);
      if (selected) next.add(id);
      else next.delete(id);
      return next;
    });

  const resetCategoryForm = () => {
    editRequestId.current += 1;
    setProductInactiveAddonGroups([]);
    setCategoryForm({
      name: '',
      parent_id: '',
      description: '',
      color: '',
      sort_order: 0,
      is_active: true,
      addon_group_ids: [],
    });
    setCategoryAddonGroups([]);
    setEditingCategory(null);
    setShowForm(false);
  };

  const openEditCategory = async (cat: Category) => {
    const requestId = ++editRequestId.current;
    setProductInactiveAddonGroups([]);
    const addonGroupIds = cat.addon_group_ids || [];
    const inactiveGroupIds = addonGroupIds.filter(
      (id) => !addonGroups.some((group) => group.id === id),
    );
    let inactiveGroups: AddonGroup[] = [];
    if (inactiveGroupIds.length > 0) {
      try {
        const response = await api.get('/addon-groups?include_inactive=true');
        inactiveGroups = ((response.data.addon_groups as AddonGroup[]) || []).filter(
          (group) => !group.is_active && inactiveGroupIds.includes(group.id),
        );
      } catch {
        if (requestId === editRequestId.current) toast.error(t('failedToLoad'));
      }
    }
    if (requestId !== editRequestId.current) return;
    setCategoryAddonGroups(inactiveGroups);
    setEditingCategory(cat);
    setCategoryForm({
      name: cat.name,
      parent_id: cat.parent_id ? String(cat.parent_id) : '',
      description: cat.description || '',
      color: cat.color || '',
      sort_order: Number(cat.sort_order ?? 0),
      is_active: cat.is_active,
      addon_group_ids: addonGroupIds,
    });
    setShowForm(true);
  };

  const handleCategorySubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const payload = {
        name: categoryForm.name,
        parent_id: categoryForm.parent_id ? categoryForm.parent_id : null,
        description: categoryForm.description || null,
        color: categoryForm.color || null,
        sort_order: Number(categoryForm.sort_order) || 0,
        is_active: categoryForm.is_active,
        addon_group_ids: categoryForm.addon_group_ids,
      };
      if (editingCategory) {
        await api.put(`/categories/${editingCategory.id}`, payload);
        toast.success(t('categoryUpdated'));
      } else {
        await api.post('/categories', payload);
        toast.success(t('categoryCreated'));
      }
      resetCategoryForm();
      fetchData();
    } catch (err: unknown) {
      console.error('[Category] Save error:', err);
      const message = (err as { response?: { data?: { error?: string } } })?.response?.data?.error;
      toast.error(message || t('failedToSaveCategory'));
    }
  };

  const handleCategoryDelete = (id: string) => setRemoval({ entity: 'category', id });

  const toggleCategorySelection = (id: string, selected: boolean) =>
    setSelectedCategories((current) => {
      const next = new Set(current);
      if (selected) next.add(id);
      else next.delete(id);
      return next;
    });

  const resetAddonForm = () => {
    if (savingAddonGroup) return;
    setAddonForm({
      name: '',
      description: '',
      is_required: false,
      allow_multiple_quantities: false,
      min_selection: 0,
      max_selection: 10,
    });
    setEditingAddonGroup(null);
    setShowAddonModal(false);
    setAddonList([]);
  };

  const openEditAddonGroup = (group: AddonGroup) => {
    const isRequired = Boolean(group.is_required);
    setEditingAddonGroup(group);
    setAddonForm({
      name: group.name,
      description: group.description || '',
      is_required: isRequired,
      allow_multiple_quantities: Boolean(group.allow_multiple_quantities),
      min_selection: isRequired ? Math.max(1, group.min_selection) : group.min_selection,
      max_selection: isRequired ? Math.max(1, group.max_selection) : group.max_selection,
    });
    setAddonList(
      group.addons?.map((a) => ({
        id: a.id,
        name: a.name,
        price: a.price,
        max_quantity: a.max_quantity == null ? '' : String(a.max_quantity),
        is_active: Boolean(a.is_active),
        track_inventory: Boolean(a.track_inventory),
        stock_quantity: String(a.stock_quantity ?? 0),
        low_stock_threshold: String(a.low_stock_threshold ?? 0),
        stock_edited: false,
        tax_category_id: a.tax_category_id,
        tax_behavior: a.tax_behavior,
        inherit_parent_tax_category: a.inherit_parent_tax_category,
      })) || [],
    );
    setShowAddonModal(true);
  };

  const handleAddonGroupSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (addonGroupSaveInFlight.current) return;
    addonGroupSaveInFlight.current = true;
    setSavingAddonGroup(true);
    try {
      const payload = {
        name: addonForm.name,
        description: addonForm.description || null,
        is_required: addonForm.is_required,
        allow_multiple_quantities: addonForm.allow_multiple_quantities,
        min_selection: addonForm.min_selection,
        max_selection: addonForm.max_selection,
        addons: addonList.map((addon) => ({
          id: addon.id,
          name: addon.name,
          price: roundCurrencyValue(Number(addon.price), unitAdapter.maxDecimals),
          max_quantity: addon.max_quantity.trim() === '' ? null : Number(addon.max_quantity),
          is_active: addon.is_active,
          track_inventory: addon.track_inventory,
          low_stock_threshold: Math.max(0, Number(addon.low_stock_threshold) || 0),
          // Saved tax settings are echoed back; omitted fields fall back to backend defaults.
          ...(addon.tax_category_id !== undefined && { tax_category_id: addon.tax_category_id }),
          ...(addon.tax_behavior !== undefined && { tax_behavior: addon.tax_behavior }),
          ...(addon.inherit_parent_tax_category !== undefined && {
            inherit_parent_tax_category: addon.inherit_parent_tax_category,
          }),
          // Omitted unless the merchant edited it: the API reads a submitted
          // stock_quantity as an absolute set and writes a ledger movement.
          ...(addon.stock_edited
            ? { stock_quantity: Math.max(0, Number(addon.stock_quantity) || 0) }
            : {}),
        })),
      };
      if (editingAddonGroup) {
        await api.put(`/addon-groups/${editingAddonGroup.id}`, payload);
        toast.success(t('addonGroupUpdated'));
      } else {
        await api.post('/addon-groups', payload);
        toast.success(t('addonGroupCreated'));
      }
      resetAddonForm();
      fetchData();
    } catch (err: unknown) {
      const fieldErrors = (err as { response?: { data?: { errors?: Record<string, unknown> } } })
        ?.response?.data?.errors;
      const capRejected =
        fieldErrors && Object.keys(fieldErrors).some((key) => key.endsWith('.max_quantity'));
      toast.error(capRejected ? t('addonMaxQuantityInvalid') : t('failedToSaveAddonGroup'));
    } finally {
      addonGroupSaveInFlight.current = false;
      setSavingAddonGroup(false);
    }
  };

  const handleAddonGroupDelete = (id: number | string) => setRemoval({ entity: 'addon_group', id });

  const addAddonItem = () =>
    setAddonList((prev) => [
      ...prev,
      {
        name: '',
        price: 0,
        max_quantity: '',
        track_inventory: false,
        stock_quantity: '0',
        low_stock_threshold: '0',
        stock_edited: false,
      },
    ]);
  const updateAddonItem = (idx: number, patch: Partial<AddonEditorRow>) =>
    setAddonList((prev) => prev.map((a, i) => (i === idx ? { ...a, ...patch } : a)));
  // Editing the stock box is what authorises an absolute stock write on save.
  const updateAddonStock = (idx: number, value: string) =>
    setAddonList((prev) =>
      prev.map((a, i) => (i === idx ? { ...a, stock_quantity: value, stock_edited: true } : a)),
    );
  const removeAddonItem = (idx: number) => {
    const id = addonList[idx]?.id;
    const drop = () => setAddonList((prev) => prev.filter((_, i) => i !== idx));
    if (id) setRemoval({ entity: 'addon', id, after: drop });
    else drop();
  };

  const categoryById = new Map(categories.map((cat) => [String(cat.id), cat]));
  const formatCategoryLabel = (cat: Category): string => {
    const chain: string[] = [cat.name];
    let currentParentId = cat.parent_id ? String(cat.parent_id) : null;
    const seen = new Set<string>([String(cat.id)]);
    while (currentParentId && categoryById.has(currentParentId) && !seen.has(currentParentId)) {
      seen.add(currentParentId);
      const parent = categoryById.get(currentParentId)!;
      chain.unshift(parent.name);
      currentParentId = parent.parent_id ? String(parent.parent_id) : null;
    }
    return chain.join(' › ');
  };
  const sortCategorySiblings = (list: Category[]) =>
    list
      .slice()
      .sort(
        (a, b) =>
          (Number(a.sort_order) || 0) - (Number(b.sort_order) || 0) || a.name.localeCompare(b.name),
      );
  const rootCategories = sortCategorySiblings(
    categories.filter(
      (cat) =>
        !cat.parent_id ||
        !categoryById.has(String(cat.parent_id)) ||
        String(cat.parent_id) === String(cat.id),
    ),
  );
  const childrenByParentId = new Map<string, Category[]>();
  for (const cat of categories) {
    if (
      cat.parent_id &&
      categoryById.has(String(cat.parent_id)) &&
      String(cat.parent_id) !== String(cat.id)
    ) {
      const pid = String(cat.parent_id);
      const list = childrenByParentId.get(pid) || [];
      list.push(cat);
      childrenByParentId.set(pid, list);
    }
  }
  for (const [pid, list] of childrenByParentId.entries()) {
    childrenByParentId.set(pid, sortCategorySiblings(list));
  }
  const getCategoryParentKey = (c: Category) => (c.parent_id ? String(c.parent_id).trim() : '');
  const siblingsByParentKey = new Map<string, Category[]>();
  for (const cat of categories) {
    const key = getCategoryParentKey(cat);
    const list = siblingsByParentKey.get(key) || [];
    list.push(cat);
    siblingsByParentKey.set(key, list);
  }
  for (const [key, list] of siblingsByParentKey.entries()) {
    siblingsByParentKey.set(key, sortCategorySiblings(list));
  }
  const getSiblingPosition = (c: Category) => {
    const list = siblingsByParentKey.get(getCategoryParentKey(c)) || [c];
    const idx = list.findIndex((item) => String(item.id) === String(c.id));
    return { siblingIndex: idx >= 0 ? idx : 0, siblingCount: list.length };
  };

  const orderedCategoryTreeRows: Array<{
    category: Category;
    depth: 0 | 1;
    parentName: string | null;
    siblingIndex: number;
    siblingCount: number;
  }> = [];
  const visitedCategoryIds = new Set<string>();
  const visitCategoryDescendants = (parent: Category) => {
    const children = childrenByParentId.get(String(parent.id)) || [];
    children.forEach((child) => {
      const childId = String(child.id);
      if (visitedCategoryIds.has(childId)) return;
      visitedCategoryIds.add(childId);
      const { siblingIndex, siblingCount } = getSiblingPosition(child);
      orderedCategoryTreeRows.push({
        category: child,
        depth: 1,
        parentName: parent.name,
        siblingIndex,
        siblingCount,
      });
      visitCategoryDescendants(child);
    });
  };
  rootCategories.forEach((root) => {
    visitedCategoryIds.add(String(root.id));
    const { siblingIndex, siblingCount } = getSiblingPosition(root);
    orderedCategoryTreeRows.push({
      category: root,
      depth: 0,
      parentName: null,
      siblingIndex,
      siblingCount,
    });
    visitCategoryDescendants(root);
  });
  for (const cat of categories) {
    if (!visitedCategoryIds.has(String(cat.id))) {
      const { siblingIndex, siblingCount } = getSiblingPosition(cat);
      orderedCategoryTreeRows.push({
        category: cat,
        depth: cat.parent_id ? 1 : 0,
        parentName: cat.parent_id ? (categoryById.get(String(cat.parent_id))?.name ?? null) : null,
        siblingIndex,
        siblingCount,
      });
    }
  }
  const orderedCategories = orderedCategoryTreeRows.map((row) => row.category);
  const editingCategoryHasChildren = editingCategory
    ? (childrenByParentId.get(String(editingCategory.id))?.length ?? 0) > 0
    : false;
  const retainedCategoryParentId = String(editingCategory?.parent_id ?? '');
  const availableParentCategories = orderedCategories.filter(
    (c) =>
      String(c.id) !== String(editingCategory?.id ?? '') &&
      ((!c.parent_id && c.is_active) || String(c.id) === retainedCategoryParentId),
  );
  const retainedProductCategoryId = String(
    editingProduct?.category_id || editingProduct?.category?.id || '',
  );
  const availableProductCategories = orderedCategories.filter(
    (c) => isMenuCategoryVisible(categoryById, c.id) || String(c.id) === retainedProductCategoryId,
  );

  const handleMoveCategory = async (cat: Category, direction: -1 | 1) => {
    if (categoryReorderInFlight.current) return;
    const parentKey = getCategoryParentKey(cat);
    const siblings = siblingsByParentKey.get(parentKey) || [];
    const index = siblings.findIndex((c) => String(c.id) === String(cat.id));
    const targetIndex = index + direction;
    if (index < 0 || targetIndex < 0 || targetIndex >= siblings.length) return;
    const reordered = siblings.slice();
    const [moved] = reordered.splice(index, 1);
    reordered.splice(targetIndex, 0, moved);
    categoryReorderInFlight.current = true;
    setReorderingCategories(true);
    try {
      await api.post('/categories/reorder', {
        parent_id: parentKey || null,
        category_ids: reordered.map((sibling) => String(sibling.id)),
      });
      await fetchData();
    } catch (err: unknown) {
      const message = (err as { response?: { data?: { error?: string } } })?.response?.data?.error;
      toast.error(message || t('failedToSaveCategory'));
      await fetchData();
    } finally {
      categoryReorderInFlight.current = false;
      setReorderingCategories(false);
    }
  };

  // One search box filters whichever list the active tab shows; every list is
  // already fully loaded, so the filter never stops at a first page.
  const normalizedSearch = search.trim().toLowerCase();
  const matchesSearch = (fields: Array<string | null | undefined>) =>
    fields.some(
      (field) => typeof field === 'string' && field.toLowerCase().includes(normalizedSearch),
    );
  const visibleProducts =
    normalizedSearch === ''
      ? products
      : products.filter((product) =>
          matchesSearch([
            product.name,
            product.sku,
            product.barcode,
            product.category?.name,
            categories.find(
              (c) => String(c.id) === String(product.category_id || product.category?.id),
            )?.name,
          ]),
        );
  const visibleCategoryRows =
    normalizedSearch === ''
      ? orderedCategoryTreeRows
      : orderedCategoryTreeRows.filter(({ category, parentName }) =>
          matchesSearch([category.name, category.description, parentName]),
        );
  const visibleSelectedProductIds = visibleProducts
    .map((product) => String(product.id))
    .filter((id) => selectedProducts.has(id));
  const visibleSelectedCategoryIds = visibleCategoryRows
    .map((row) => String(row.category.id))
    .filter((id) => selectedCategories.has(id));
  const visibleAddonGroups =
    normalizedSearch === ''
      ? addonGroups
      : addonGroups.filter((group) =>
          matchesSearch([
            group.name,
            group.description,
            ...(group.addons || []).map((addon) => addon.name),
          ]),
        );

  const tabQuerySync = (
    <Suspense fallback={null}>
      <ProductsTabQuerySync onTabChange={setActiveTab} />
    </Suspense>
  );

  if (loading) {
    return (
      <div className="flex items-center justify-center h-64">
        {tabQuerySync}
        <div className="w-8 h-8 border-4 border-brand border-t-transparent rounded-full animate-spin" />
      </div>
    );
  }

  return (
    <div className="dashboard-scroll-shell flex h-full min-h-0 flex-col">
      {tabQuerySync}
      <div className="mb-6 flex shrink-0 flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-bold text-foreground">{t('title')}</h1>
        {activeTab === 'products' && (
          <Button data-tour="products-add" onClick={openCreate}>
            <Plus size={16} className="me-1" /> {t('addProduct')}
          </Button>
        )}
        {activeTab === 'categories' && (
          <Button
            onClick={() => {
              resetCategoryForm();
              setShowForm(true);
            }}
          >
            <Plus size={16} className="me-1" /> {t('addCategory')}
          </Button>
        )}
        {activeTab === 'addons' && canManageAddons && (
          <Button
            data-tour="addons-add"
            onClick={() => {
              resetAddonForm();
              setShowAddonModal(true);
            }}
          >
            <Plus size={16} className="me-1" /> {t('addAddonGroup')}
          </Button>
        )}
      </div>

      <Tabs
        value={activeTab}
        onValueChange={handleTabChange}
        className="dashboard-scroll-frame flex min-h-0 flex-1 flex-col"
      >
        <TabsList data-tour="products-tabs" className="mb-4 self-start shrink-0">
          <TabsTrigger value="products">
            <Package size={16} /> {t('tabProducts')}
          </TabsTrigger>
          <TabsTrigger value="categories">
            <Folder size={16} /> {t('tabCategories')}
          </TabsTrigger>
          {canManageAddons && (
            <TabsTrigger value="addons" data-tour="products-tab-addons">
              <Puzzle size={16} /> {t('tabAddonGroups')}
            </TabsTrigger>
          )}
        </TabsList>

        <div className="mb-4 flex shrink-0 flex-wrap items-center justify-between gap-3">
          <div className="relative w-full sm:max-w-xs">
            <Search
              size={16}
              className="pointer-events-none absolute start-3 top-1/2 -translate-y-1/2 text-muted-foreground"
            />
            <input
              id="products-search"
              data-tour="products-search"
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={tCommon('search')}
              aria-label={tCommon('search')}
              className={`w-full rounded-lg border border-border bg-card py-2 ps-9 ${
                search !== '' ? 'pe-9' : 'pe-3'
              } text-sm outline-none focus:ring-2 focus:ring-brand`}
            />
            {search !== '' && (
              <button
                type="button"
                onClick={() => setSearch('')}
                aria-label={tCommon('clear')}
                className="absolute end-2 top-1/2 -translate-y-1/2 rounded-full p-1 text-muted-foreground hover:text-foreground"
              >
                <X size={14} />
              </button>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {activeTab === 'products' && visibleSelectedProductIds.length > 0 && (
              <Button
                variant="destructive"
                onClick={() =>
                  setBulkSelection({ entity: 'product', ids: visibleSelectedProductIds })
                }
              >
                {tRemoval('removeSelected')} ({visibleSelectedProductIds.length})
              </Button>
            )}
            {activeTab === 'categories' && visibleSelectedCategoryIds.length > 0 && (
              <Button
                variant="destructive"
                onClick={() =>
                  setBulkSelection({ entity: 'category', ids: visibleSelectedCategoryIds })
                }
              >
                {tRemoval('removeSelected')} ({visibleSelectedCategoryIds.length})
              </Button>
            )}
            <ArchivedButton
              key={activeTab}
              entities={
                activeTab === 'products'
                  ? ['product', 'product_variant']
                  : activeTab === 'categories'
                    ? ['category']
                    : ['addon_group', 'addon']
              }
              onChanged={() => void fetchData()}
            />
            {activeTab === 'products' && <ClearCatalogButton onCleared={() => void fetchData()} />}
            {activeTab === 'products' && isOwnerOrManager && taxCategories.length > 0 && (
              <Button
                variant="outline"
                onClick={() => {
                  setBulkTaxCategoryId('');
                  setShowBulkTaxModal(true);
                }}
              >
                {t('assignTaxCategory')}
              </Button>
            )}
            <Button
              data-tour="products-csv"
              variant="outline"
              onClick={() => openCsvModal(activeTab)}
            >
              <FileSpreadsheet size={16} className="me-1" /> CSV
            </Button>
            {activeTab === 'products' && (
              <>
                {isOwnerOrManager && (
                  <Button variant="outline" onClick={() => router.push('/settings?tab=qr-menu')}>
                    <QrCode size={16} className="me-1" /> {tQr('title')}
                  </Button>
                )}
                <Button
                  data-tour="products-print-menu"
                  variant="outline"
                  onClick={() => setShowPrintMenuModal(true)}
                >
                  <Printer size={16} className="me-1" /> {t('printMenu')}
                </Button>
              </>
            )}
          </div>
        </div>

        <TabsContent
          value="products"
          className="dashboard-scroll-pane flex min-h-0 flex-1 flex-col"
        >
          {/* Product Table */}
          <div
            data-testid="products-list-scroll"
            className="bg-card rounded-xl border border-border flex-1 min-h-0 overflow-x-hidden overflow-y-auto"
          >
            <table className="w-full">
              <thead className="bg-muted">
                <tr>
                  <th className="text-start p-4 text-xs font-medium text-muted-foreground uppercase">
                    <span className="flex items-center gap-3">
                      <input
                        type="checkbox"
                        aria-label={tRemoval('removeSelected')}
                        checked={
                          visibleProducts.length > 0 &&
                          visibleSelectedProductIds.length === visibleProducts.length
                        }
                        onChange={(event) => {
                          const visibleIds = visibleProducts.map((p) => String(p.id));
                          setSelectedProducts((current) => {
                            const next = new Set(current);
                            for (const id of visibleIds) {
                              if (event.target.checked) next.add(id);
                              else next.delete(id);
                            }
                            return next;
                          });
                        }}
                        className="rounded border-gray-300 dark:border-border"
                      />
                      {t('columnProduct')}
                    </span>
                  </th>
                  <th className="text-start p-4 text-xs font-medium text-muted-foreground uppercase">
                    {t('columnCategory')}
                  </th>
                  <th className="text-center p-4 text-xs font-medium text-muted-foreground uppercase">
                    {t('columnAddons')}
                  </th>
                  <th className="text-end p-4 text-xs font-medium text-muted-foreground uppercase">
                    {t('columnPrice')}
                  </th>
                  <th className="text-start p-4 text-xs font-medium text-muted-foreground uppercase">
                    {t('columnTax')}
                  </th>
                  {loyaltyEnabled && (
                    <th className="text-start p-4 text-xs font-medium text-muted-foreground uppercase">
                      {t('columnCashback')}
                    </th>
                  )}
                  <th className="text-center p-4 text-xs font-medium text-muted-foreground uppercase">
                    {t('columnStock')}
                  </th>
                  <th className="text-center p-4 text-xs font-medium text-muted-foreground uppercase">
                    {t('columnStatus')}
                  </th>
                  <th className="text-end p-4 text-xs font-medium text-muted-foreground uppercase">
                    {t('columnActions')}
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {visibleProducts.map((product) => {
                  const isCategoryInactive = !isMenuCategoryVisible(
                    categoryById,
                    product.category_id ?? product.category?.id ?? null,
                  );
                  const matchedTaxCategory = taxCategories.find(
                    (tc) => tc.id === product.tax_category_id,
                  );
                  const taxLabel = product.tax_category_id
                    ? matchedTaxCategory
                      ? taxCategoryOptionLabel(matchedTaxCategory)
                      : product.tax_category_id
                    : '—';
                  return (
                    <tr key={product.id} className="hover:bg-muted">
                      <td className="p-4 max-w-[220px]">
                        <div className="flex items-center gap-3">
                          <input
                            type="checkbox"
                            aria-label={tRemoval('selectRecord', { name: product.name })}
                            checked={selectedProducts.has(String(product.id))}
                            onChange={(event) =>
                              toggleProductSelection(String(product.id), event.target.checked)
                            }
                            className="shrink-0 rounded border-gray-300 dark:border-border"
                          />
                          <div className="w-10 h-10 rounded-lg overflow-hidden shrink-0 relative flex items-center justify-center">
                            <div
                              className="absolute inset-0 flex items-center justify-center"
                              style={{ backgroundColor: nameToColor(product.name) }}
                            >
                              <span className="text-sm font-bold text-white/80">
                                {product.name.substring(0, 2).toUpperCase()}
                              </span>
                            </div>
                            {product.has_image && (
                              <img
                                src={`${api.defaults.baseURL}/products/${product.id}/image?t=${product.updated_at ? parseDbTimestamp(product.updated_at).getTime() : 0}`}
                                alt=""
                                className="absolute inset-0 w-full h-full object-cover"
                                onError={(e) => {
                                  e.currentTarget.style.display = 'none';
                                }}
                              />
                            )}
                          </div>
                          <div>
                            <p className="font-medium text-foreground">{product.name}</p>
                            {product.sku && (
                              <p className="text-xs text-gray-400 mt-0.5">
                                {t('skuLabel', { sku: product.sku })}
                              </p>
                            )}
                            {product.barcode && (
                              <p className="text-xs text-gray-400 mt-0.5 font-mono">
                                {t('barcodeLabel', { barcode: product.barcode })}
                              </p>
                            )}
                            {product.tags && product.tags.length > 0 && (
                              <div className="flex flex-wrap gap-1 mt-1.5">
                                {product.tags.map((tag: string) => (
                                  <TagBadge key={tag} tag={tag} />
                                ))}
                              </div>
                            )}
                          </div>
                        </div>
                      </td>
                      <td className="p-4 text-sm text-muted-foreground">
                        <div className="flex flex-col gap-0.5">
                          <span>{product.category?.name || '—'}</span>
                          {isCategoryInactive && (
                            <span
                              className="inline-flex items-center gap-1 text-[11px] font-medium text-amber-700 bg-amber-50 border border-amber-200 dark:text-amber-300 dark:bg-amber-500/15 dark:border-amber-500/25 rounded-md px-1.5 py-0.5 w-fit"
                              title="Parent category is inactive; product is hidden on POS"
                            >
                              <AlertTriangle size={11} className="shrink-0" />{' '}
                              {t('categoryInactiveBadge')}
                            </span>
                          )}
                        </div>
                      </td>
                      <td className="p-4 text-center">
                        {product.addon_groups && product.addon_groups.length > 0 ? (
                          <span className="inline-flex px-2 py-0.5 rounded-full text-xs font-medium bg-indigo-50 text-indigo-700 border border-indigo-200 dark:bg-indigo-500/15 dark:text-indigo-300 dark:border-indigo-400/25">
                            {t('addonGroupCount', { count: product.addon_groups.length })}
                          </span>
                        ) : (
                          <span className="text-gray-400 text-sm">—</span>
                        )}
                      </td>
                      <td className="p-4 text-end">
                        <p className="font-medium">{fmt(Number(product.price))}</p>
                        {product.cost != null && product.cost > 0 && (
                          <p className="text-xs text-gray-400">
                            {t('costLabel', { value: fmt(Number(product.cost)) })}
                          </p>
                        )}
                      </td>
                      <td className="p-4 text-sm text-muted-foreground">
                        <div className="flex flex-col gap-0.5">
                          <span>{taxLabel}</span>
                          {!product.tax_category_id && taxCategories.length > 0 && (
                            <span
                              className="inline-flex items-center gap-1 text-[11px] font-medium text-amber-700 bg-amber-50 border border-amber-200 dark:text-amber-300 dark:bg-amber-500/15 dark:border-amber-500/25 rounded-md px-1.5 py-0.5 w-fit"
                              title={t('notTaxedTooltip')}
                            >
                              <AlertTriangle size={11} className="shrink-0" /> {t('notTaxedBadge')}
                            </span>
                          )}
                        </div>
                      </td>
                      {loyaltyEnabled && (
                        <td className="p-4 text-sm text-muted-foreground">
                          {product.cb_percent === null || product.cb_percent === undefined ? (
                            <span>
                              {globalCashbackPercent}%{' '}
                              <span className="text-gray-400 text-xs">
                                ({t('cashbackGlobalBadge')})
                              </span>
                            </span>
                          ) : product.cb_percent === 0 ? (
                            <span className="text-gray-400">0%</span>
                          ) : (
                            <span>{product.cb_percent}%</span>
                          )}
                        </td>
                      )}
                      <td className="p-4 text-center">
                        {product.track_inventory ? (
                          <span
                            className={`text-sm font-medium ${product.stock_quantity <= (product.low_stock_threshold || 0) ? 'text-red-600' : 'text-foreground'}`}
                          >
                            {product.stock_quantity <= 0
                              ? tPos('outOfStock')
                              : product.stock_quantity}
                          </span>
                        ) : (
                          <span className="text-gray-400 text-sm">—</span>
                        )}
                      </td>
                      <td className="p-4 text-center">
                        <span
                          className={`px-2 py-1 rounded-full text-xs font-medium ${
                            product.is_active
                              ? 'bg-green-100 text-green-800 dark:bg-emerald-500/15 dark:text-emerald-300'
                              : 'bg-muted text-muted-foreground'
                          }`}
                        >
                          {product.is_active ? tCommon('active') : tCommon('inactive')}
                        </span>
                        {product.is_active && isCategoryInactive && (
                          <span className="text-[10px] text-amber-600 font-medium block mt-1">
                            {t('hiddenOnPos')}
                          </span>
                        )}
                      </td>
                      <td className="p-4 text-end">
                        <div className="flex gap-2 justify-end">
                          {isOwnerOrManager && (
                            <>
                              <button
                                onClick={() => openEdit(product)}
                                aria-label={tCommon('edit')}
                                title={tCommon('edit')}
                                className="p-1.5 text-gray-400 hover:text-brand"
                              >
                                <Pencil size={16} />
                              </button>
                              <button
                                onClick={() => handleDelete(product.id)}
                                aria-label={tCommon('delete')}
                                title={tCommon('delete')}
                                className="p-1.5 text-gray-400 hover:text-red-600"
                              >
                                <Trash2 size={16} />
                              </button>
                              <HistoryButton
                                entityType="product"
                                entityId={product.id}
                                name={product.name}
                                iconOnly
                              />
                            </>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            {visibleProducts.length === 0 && (
              <p className="text-center text-muted-foreground py-12">
                {normalizedSearch === '' ? t('empty') : tCommon('noResults')}
              </p>
            )}
          </div>

          {/* Product Form Modal */}
          {showForm && (
            <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4">
              <div className="bg-card dark:bg-popover border border-border rounded-2xl w-full max-w-5xl max-h-[92vh] flex flex-col overflow-hidden shadow-2xl">
                <div className="flex justify-between items-center p-6 border-b border-border shrink-0">
                  <h2 className="text-lg font-bold">
                    {editingProduct ? t('editProductTitle') : t('addProductTitle')}
                  </h2>
                  <button
                    onClick={resetForm}
                    aria-label={tCommon('close')}
                    className="text-gray-400 hover:text-muted-foreground"
                  >
                    <X size={20} />
                  </button>
                </div>
                <div className="p-6 overflow-y-auto flex-1">
                  {/* Wide two-column layout: the full-width variant editor and the
                  grid rows keep every control inside the popup. */}
                  <form
                    id="product-form"
                    onSubmit={handleSubmit}
                    className="grid grid-cols-1 items-start gap-4 lg:grid-cols-2 lg:gap-x-6"
                  >
                    <div>
                      <label className="block text-sm font-medium text-foreground mb-1">
                        {t('fieldName')}
                        <span className="text-red-500 ms-1">*</span>
                      </label>
                      <input
                        type="text"
                        value={form.name}
                        onChange={(e) => setForm({ ...form, name: e.target.value })}
                        className="w-full px-3 py-2 border border-gray-300 dark:border-border rounded-lg focus:ring-2 focus:ring-brand outline-none"
                        required
                      />
                    </div>
                    <div>
                      <label
                        htmlFor="product-description"
                        className="block text-sm font-medium text-foreground mb-1"
                      >
                        {t('categoryDescription')}
                      </label>
                      <textarea
                        id="product-description"
                        value={form.description}
                        onChange={(e) => setForm({ ...form, description: e.target.value })}
                        className="w-full px-3 py-2 border border-gray-300 dark:border-border rounded-lg focus:ring-2 focus:ring-brand outline-none"
                        rows={2}
                      />
                    </div>
                    <div>
                      <label className="block text-sm font-medium text-foreground mb-1">
                        {t('fieldImage')}
                      </label>
                      <ImageUploader
                        value={form.image_url}
                        onChange={(val) => {
                          setForm({ ...form, image_url: val });
                          setImageTouched(true);
                        }}
                        productId={editingProduct?.id ? String(editingProduct.id) : undefined}
                      />
                    </div>
                    <div className="grid grid-cols-2 gap-4">
                      <div>
                        <label className="block text-sm font-medium text-foreground mb-1">
                          {t('fieldCategory')}
                          <span className="text-red-500 ms-1">*</span>
                        </label>
                        <select
                          value={form.category_id}
                          onChange={(e) => setForm({ ...form, category_id: e.target.value })}
                          className="w-full px-3 py-2 border border-gray-300 dark:border-border rounded-lg focus:ring-2 focus:ring-brand outline-none"
                          required
                        >
                          <option value="">{t('selectPlaceholder')}</option>
                          {availableProductCategories.map((c) => (
                            <option key={c.id} value={c.id}>
                              {formatCategoryLabel(c)}
                            </option>
                          ))}
                        </select>
                      </div>
                      <div>
                        <label className="block text-sm font-medium text-foreground mb-1">
                          {t('fieldSku')}
                        </label>
                        <input
                          type="text"
                          value={form.sku}
                          onChange={(e) => setForm({ ...form, sku: e.target.value })}
                          className="w-full px-3 py-2 border border-gray-300 dark:border-border rounded-lg focus:ring-2 focus:ring-brand outline-none"
                        />
                      </div>
                    </div>
                    <div>
                      <label className="block text-sm font-medium text-foreground mb-1">
                        {t('fieldBarcode')}
                      </label>
                      <input
                        type="text"
                        value={form.barcode}
                        onChange={(e) => setForm({ ...form, barcode: e.target.value })}
                        placeholder={t('fieldBarcodePlaceholder')}
                        className="w-full px-3 py-2 border border-gray-300 dark:border-border rounded-lg focus:ring-2 focus:ring-brand outline-none font-mono"
                      />
                      <p className="text-xs text-gray-400 mt-1">{t('fieldBarcodeHint')}</p>
                    </div>
                    {isRestaurant && (
                      <div>
                        <label className="flex items-center gap-2">
                          <input
                            type="checkbox"
                            checked={form.requires_kitchen}
                            onChange={(e) =>
                              setForm({ ...form, requires_kitchen: e.target.checked })
                            }
                            className="rounded border-gray-300 dark:border-border text-brand focus:ring-brand"
                          />
                          <span className="text-sm font-medium text-foreground">
                            {t('fieldGoesToKitchen')}
                          </span>
                        </label>
                        <p className="text-xs text-gray-400 mt-1">{t('fieldGoesToKitchenHint')}</p>
                      </div>
                    )}
                    <div className="grid grid-cols-3 gap-4">
                      <div>
                        <label className="block text-sm font-medium text-foreground mb-1">
                          {t('fieldSaleUnit')}
                        </label>
                        <select
                          value={form.sale_unit}
                          onChange={(e) => {
                            const saleUnit = e.target.value as Product['sale_unit'];
                            setForm({
                              ...form,
                              sale_unit: saleUnit,
                              allow_fractional_quantity: saleUnit === 'each' ? false : true,
                            });
                          }}
                          className="w-full px-3 py-2 border border-gray-300 dark:border-border rounded-lg focus:ring-2 focus:ring-brand outline-none"
                        >
                          <option value="each">{t('saleUnitEach')}</option>
                          <option value="kg">{t('saleUnitKg')}</option>
                          <option value="g">{t('saleUnitG')}</option>
                          <option value="lb">{t('saleUnitLb')}</option>
                          <option value="ml">{t('saleUnitMl')}</option>
                          <option value="cl">{t('saleUnitCl')}</option>
                          <option value="l">{t('saleUnitL')}</option>
                          <option value="fl oz">{t('saleUnitFlOz')}</option>
                          <option value="oz">{t('saleUnitOz')}</option>
                        </select>
                      </div>
                      <div>
                        <label className="block text-sm font-medium text-foreground mb-1">
                          {t('fieldWeightPrecision')}
                        </label>
                        <input
                          type="number"
                          min="0"
                          max="4"
                          value={form.weight_precision}
                          onChange={(e) => setForm({ ...form, weight_precision: e.target.value })}
                          className="w-full px-3 py-2 border border-gray-300 dark:border-border rounded-lg focus:ring-2 focus:ring-brand outline-none"
                        />
                      </div>
                      <label className="flex items-center gap-2 pt-7">
                        <input
                          type="checkbox"
                          checked={form.allow_fractional_quantity}
                          onChange={(e) =>
                            setForm({ ...form, allow_fractional_quantity: e.target.checked })
                          }
                          className="rounded border-gray-300 dark:border-border text-brand focus:ring-brand"
                        />
                        <span className="text-sm text-foreground">
                          {t('fieldAllowFractionalQuantity')}
                        </span>
                      </label>
                    </div>
                    <div className="grid grid-cols-2 gap-4">
                      <div>
                        <label className="block text-sm font-medium text-foreground mb-1">
                          {t('fieldInventoryProduct')}
                        </label>
                        <select
                          value={form.inventory_product_id}
                          onChange={(e) =>
                            setForm({ ...form, inventory_product_id: e.target.value })
                          }
                          className="w-full px-3 py-2 border border-gray-300 dark:border-border rounded-lg focus:ring-2 focus:ring-brand outline-none"
                        >
                          <option value="">{t('fieldInventoryProductNone')}</option>
                          {products
                            .filter((p) => p.id !== editingProduct?.id && !p.inventory_product_id)
                            .map((p) => (
                              <option key={p.id} value={p.id}>
                                {p.name}
                              </option>
                            ))}
                        </select>
                        <p className="text-xs text-gray-400 mt-1">
                          {t('fieldInventoryProductHint')}
                        </p>
                      </div>
                      {!!form.inventory_product_id && (
                        <div>
                          <label className="block text-sm font-medium text-foreground mb-1">
                            {t('fieldInventoryDeductionQuantity')}
                          </label>
                          <input
                            type="number"
                            min="0"
                            step="any"
                            value={form.inventory_deduction_quantity}
                            onChange={(e) =>
                              setForm({ ...form, inventory_deduction_quantity: e.target.value })
                            }
                            className="w-full px-3 py-2 border border-gray-300 dark:border-border rounded-lg focus:ring-2 focus:ring-brand outline-none"
                          />
                        </div>
                      )}
                    </div>
                    <div className="grid grid-cols-2 gap-4">
                      <div>
                        <label className="block text-sm font-medium text-foreground mb-1">
                          {t('priceLabel', { currency })}
                          <span className="text-red-500 ms-1">*</span>
                        </label>
                        <CurrencyAmountInput
                          value={form.price === '' ? '' : Number(form.price)}
                          format={amountFormat}
                          onValueChange={(v) =>
                            setForm({ ...form, price: v === '' ? '' : String(v) })
                          }
                          className="w-full px-3 py-2 border border-gray-300 dark:border-border rounded-lg focus:ring-2 focus:ring-brand outline-none"
                          required
                        />
                        {form.has_variants && (
                          <p className="text-xs text-muted-foreground mt-1">
                            {t('variantGovernedHint')}
                          </p>
                        )}
                      </div>
                      <div>
                        <label className="block text-sm font-medium text-foreground mb-1">
                          {t('fieldCostPrice')}
                        </label>
                        <CurrencyAmountInput
                          value={form.cost_price === '' ? '' : Number(form.cost_price)}
                          format={amountFormat}
                          onValueChange={(v) =>
                            setForm({ ...form, cost_price: v === '' ? '' : String(v) })
                          }
                          className="w-full px-3 py-2 border border-gray-300 dark:border-border rounded-lg focus:ring-2 focus:ring-brand outline-none"
                        />
                      </div>
                    </div>
                    <label className="flex items-center gap-2">
                      <input
                        type="checkbox"
                        checked={form.has_variants}
                        onChange={(e) => toggleHasVariants(e.target.checked)}
                        className="rounded border-gray-300 dark:border-border text-brand focus:ring-brand"
                      />
                      <span className="text-sm text-foreground">{t('variantToggle')}</span>
                    </label>
                    {form.has_variants && (
                      <div className="space-y-3 rounded-xl border border-border bg-muted/40 p-4 lg:col-span-2">
                        <div className="flex items-center justify-between gap-3">
                          <span className="text-sm font-semibold text-foreground">
                            {t('variantsSection')}
                          </span>
                          <button
                            type="button"
                            onClick={addVariantRow}
                            className="text-xs text-brand hover:underline"
                          >
                            {t('addButton')}
                          </button>
                        </div>
                        <div className="overflow-x-auto">
                          <table className="w-full min-w-[820px] text-sm">
                            <thead>
                              <tr className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
                                <th className="text-start py-1 pe-2">{t('nameLabel')}</th>
                                <th className="text-start py-1 pe-2">{t('columnPrice')}</th>
                                <th className="text-start py-1 pe-2">{t('variantOnlinePrice')}</th>
                                <th className="text-start py-1 pe-2">{t('fieldSku')}</th>
                                <th className="text-start py-1 pe-2">{t('fieldBarcode')}</th>
                                <th className="text-start py-1 pe-2">{t('columnStock')}</th>
                                <th className="text-start py-1 pe-2">
                                  {t('variantRecipeMultiplier')}
                                </th>
                                <th className="text-center py-1 pe-2">{tCommon('active')}</th>
                                <th aria-hidden="true" />
                              </tr>
                            </thead>
                            <tbody className="divide-y divide-border">
                              {form.variants.map((row, idx) => (
                                <tr key={row.id ?? `new-${idx}`}>
                                  <td className="py-1 pe-2">
                                    <input
                                      type="text"
                                      value={row.name}
                                      required
                                      aria-label={t('nameLabel')}
                                      placeholder={tCommon('namePlaceholder')}
                                      onChange={(e) =>
                                        updateVariantRow(idx, { name: e.target.value })
                                      }
                                      className={VARIANT_CELL}
                                    />
                                  </td>
                                  <td className="py-1 pe-2">
                                    <CurrencyAmountInput
                                      value={row.price === '' ? '' : Number(row.price)}
                                      format={amountFormat}
                                      required
                                      aria-label={t('columnPrice')}
                                      onValueChange={(v) =>
                                        updateVariantRow(idx, { price: v === '' ? '' : String(v) })
                                      }
                                      className={VARIANT_CELL}
                                    />
                                  </td>
                                  <td className="py-1 pe-2">
                                    <CurrencyAmountInput
                                      value={
                                        row.online_price === '' ? '' : Number(row.online_price)
                                      }
                                      format={amountFormat}
                                      aria-label={t('variantOnlinePrice')}
                                      onValueChange={(v) =>
                                        updateVariantRow(idx, {
                                          online_price: v === '' ? '' : String(v),
                                        })
                                      }
                                      className={VARIANT_CELL}
                                    />
                                  </td>
                                  <td className="py-1 pe-2">
                                    <input
                                      type="text"
                                      value={row.sku}
                                      aria-label={t('fieldSku')}
                                      onChange={(e) =>
                                        updateVariantRow(idx, { sku: e.target.value })
                                      }
                                      className={VARIANT_CELL}
                                    />
                                  </td>
                                  <td className="py-1 pe-2">
                                    <input
                                      type="text"
                                      value={row.barcode}
                                      aria-label={t('fieldBarcode')}
                                      placeholder={t('fieldBarcodePlaceholder')}
                                      onChange={(e) =>
                                        updateVariantRow(idx, { barcode: e.target.value })
                                      }
                                      className={`${VARIANT_CELL} font-mono`}
                                    />
                                  </td>
                                  <td className="py-1 pe-2">
                                    <div className="flex items-center gap-2">
                                      <input
                                        type="checkbox"
                                        checked={row.track_inventory}
                                        aria-label={t('fieldTrackInventory')}
                                        onChange={(e) =>
                                          updateVariantRow(idx, {
                                            track_inventory: e.target.checked,
                                          })
                                        }
                                        className="rounded border-gray-300 dark:border-border text-brand focus:ring-brand"
                                      />
                                      {row.track_inventory && (
                                        <input
                                          type="number"
                                          min="0"
                                          step="any"
                                          required
                                          value={row.stock_quantity}
                                          aria-label={t('columnStock')}
                                          onChange={(e) =>
                                            updateVariantRow(idx, {
                                              stock_quantity: e.target.value,
                                            })
                                          }
                                          className={VARIANT_CELL}
                                        />
                                      )}
                                    </div>
                                  </td>
                                  <td className="py-1 pe-2">
                                    <input
                                      type="number"
                                      min="0"
                                      step="any"
                                      inputMode="decimal"
                                      required
                                      value={row.recipe_multiplier}
                                      aria-label={t('variantRecipeMultiplier')}
                                      title={t('variantRecipeMultiplierHint')}
                                      onChange={(e) =>
                                        updateVariantRow(idx, { recipe_multiplier: e.target.value })
                                      }
                                      className={VARIANT_CELL}
                                    />
                                  </td>
                                  <td className="py-1 pe-2 text-center">
                                    <input
                                      type="checkbox"
                                      checked={row.is_active}
                                      aria-label={tCommon('active')}
                                      onChange={(e) => toggleVariantActive(idx, e.target.checked)}
                                      className="rounded border-gray-300 dark:border-border text-brand focus:ring-brand"
                                    />
                                  </td>
                                  <td className="py-1">
                                    <div className="flex items-center justify-end gap-1">
                                      <button
                                        type="button"
                                        title={t('variantMoveUp')}
                                        aria-label={t('variantMoveUp')}
                                        disabled={idx === 0}
                                        onClick={() => shiftVariantRow(idx, -1)}
                                        className="p-1 text-gray-400 hover:text-brand disabled:opacity-30 disabled:hover:text-gray-400"
                                      >
                                        <ChevronUp size={16} />
                                      </button>
                                      <button
                                        type="button"
                                        title={t('variantMoveDown')}
                                        aria-label={t('variantMoveDown')}
                                        disabled={idx === form.variants.length - 1}
                                        onClick={() => shiftVariantRow(idx, 1)}
                                        className="p-1 text-gray-400 hover:text-brand disabled:opacity-30 disabled:hover:text-gray-400"
                                      >
                                        <ChevronDown size={16} />
                                      </button>
                                      <button
                                        type="button"
                                        title={tCommon('remove')}
                                        aria-label={tCommon('remove')}
                                        onClick={() => dropVariantRow(idx)}
                                        className="p-1 text-gray-400 hover:text-red-500"
                                      >
                                        <X size={16} />
                                      </button>
                                    </div>
                                  </td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                        <p className="text-xs text-muted-foreground">
                          {t('variantRecipeMultiplierHint')}
                        </p>
                      </div>
                    )}
                    {loyaltyEnabled && (
                      <div className="bg-muted p-4 rounded-xl space-y-2">
                        <label className="block text-sm font-medium text-foreground">
                          {t('cashbackLabel')}
                        </label>
                        <div className="flex items-center gap-2">
                          <input
                            type="number"
                            step="0.1"
                            min="0"
                            max="100"
                            value={form.cb_percent}
                            onChange={(e) => setForm({ ...form, cb_percent: e.target.value })}
                            placeholder={String(globalCashbackPercent)}
                            className="w-24 px-3 py-2 border border-gray-300 dark:border-border rounded-lg focus:ring-2 focus:ring-brand outline-none"
                          />
                          <span className="text-muted-foreground font-medium">%</span>
                        </div>
                        <p className="text-xs text-muted-foreground">
                          {form.cb_percent === ''
                            ? t('cashbackUsingGlobal', { rate: globalCashbackPercent })
                            : t('cashbackOverrideHint')}
                        </p>
                      </div>
                    )}
                    <div>
                      <label className="block text-sm font-medium text-foreground mb-1">
                        {t('taxRateGroupLabel')}
                      </label>
                      <select
                        value={form.tax_category_id}
                        onChange={(e) => setForm({ ...form, tax_category_id: e.target.value })}
                        className="w-full px-3 py-2 border border-gray-300 dark:border-border rounded-lg focus:ring-2 focus:ring-brand outline-none"
                      >
                        <option value="">{t('taxNoTax')}</option>
                        {taxCategories.map((tc) => (
                          <option key={tc.id} value={tc.id}>
                            {taxCategoryOptionLabel(tc)}
                          </option>
                        ))}
                      </select>
                      {taxCategories.length === 0 && (
                        <p className="text-xs text-gray-400 mt-1">{t('taxNoGroupsHint')}</p>
                      )}
                      {taxCategories.length > 0 && (
                        <p className="text-xs text-gray-400 mt-1">{t('taxDefaultHint')}</p>
                      )}
                    </div>
                    {form.tax_category_id ? (
                      <div>
                        <label className="block text-sm font-medium text-foreground mb-1">
                          {t('taxBehaviorLabel')}
                        </label>
                        <select
                          value={form.tax_behavior}
                          onChange={(e) => setForm({ ...form, tax_behavior: e.target.value })}
                          className="w-full px-3 py-2 border border-gray-300 dark:border-border rounded-lg focus:ring-2 focus:ring-brand outline-none"
                        >
                          <option value="country_default">{t('taxCountryDefault')}</option>
                          <option value="inclusive">{t('taxInclusive')}</option>
                          <option value="exclusive">{t('taxExclusive')}</option>
                          <option value="exempt">{t('taxExempt')}</option>
                        </select>
                        <p className="text-xs text-gray-400 mt-1">{t('taxRateHint')}</p>
                      </div>
                    ) : (
                      <p className="text-xs text-gray-400 -mt-2">{t('taxNoCategory')}</p>
                    )}
                    <div>
                      <label className="block text-sm font-medium text-foreground mb-2">
                        {t('fieldTags')}
                      </label>
                      {/* Selected tags */}
                      {form.tags.length > 0 && (
                        <div className="flex flex-wrap gap-1.5 mb-2">
                          {form.tags.map((tag) => (
                            <span
                              key={tag}
                              className="inline-flex items-center gap-1 px-2 py-1 bg-brand/10 text-brand rounded-lg text-xs font-medium"
                            >
                              {tagLabelText(tag)}
                              <button
                                type="button"
                                aria-label={tCommon('remove')}
                                onClick={() =>
                                  setForm((prev) => ({
                                    ...prev,
                                    tags: prev.tags.filter((t) => t !== tag),
                                  }))
                                }
                                className="hover:text-red-500"
                              >
                                <X size={11} />
                              </button>
                            </span>
                          ))}
                        </div>
                      )}
                      {/* Preset tag chips */}
                      <div className="flex flex-wrap gap-1.5 mb-2">
                        {PRESET_TAGS.filter((pt) => !form.tags.includes(pt.key)).map((pt) => (
                          <button
                            key={pt.key}
                            type="button"
                            onClick={() =>
                              setForm((prev) => ({ ...prev, tags: [...prev.tags, pt.key] }))
                            }
                            className="px-2 py-1 text-xs border border-border rounded-lg text-muted-foreground hover:border-brand hover:text-brand transition-colors"
                          >
                            + {tPos(pt.labelKey)}
                          </button>
                        ))}
                      </div>
                      {/* Custom tag input */}
                      <div className="flex gap-2">
                        <input
                          type="text"
                          value={form.customTag}
                          onChange={(e) =>
                            setForm((prev) => ({ ...prev, customTag: e.target.value }))
                          }
                          onKeyDown={(e) => {
                            if (e.key === 'Enter' || e.key === ',') {
                              e.preventDefault();
                              const val = form.customTag.trim().toLowerCase().replace(/\s+/g, '_');
                              if (val && !form.tags.includes(val)) {
                                setForm((prev) => ({
                                  ...prev,
                                  tags: [...prev.tags, val],
                                  customTag: '',
                                }));
                              }
                            }
                          }}
                          placeholder={t('tagPlaceholder')}
                          className="flex-1 px-3 py-1.5 text-sm border border-border rounded-lg focus:ring-2 focus:ring-brand outline-none"
                        />
                        <button
                          type="button"
                          onClick={() => {
                            const val = form.customTag.trim().toLowerCase().replace(/\s+/g, '_');
                            if (val && !form.tags.includes(val)) {
                              setForm((prev) => ({
                                ...prev,
                                tags: [...prev.tags, val],
                                customTag: '',
                              }));
                            }
                          }}
                          className="px-3 py-1.5 text-sm bg-muted rounded-lg hover:bg-muted text-muted-foreground"
                        >
                          {tCommon('add')}
                        </button>
                      </div>
                    </div>
                    {isRestaurant && productAddonGroupOptions.length > 0 && (
                      <div>
                        <label className="block text-sm font-medium text-foreground mb-2">
                          {t('fieldAddonGroups')}
                        </label>
                        <div className="space-y-2 max-h-40 overflow-y-auto border border-border rounded-lg p-3">
                          {productAddonGroupOptions.map((group) => {
                            const isChecked = form.addon_group_ids.includes(group.id);
                            const isInherited =
                              categories
                                .find((category) => category.id === form.category_id)
                                ?.addon_group_ids?.includes(group.id) || false;
                            return (
                              <div key={group.id} className="flex items-center gap-2">
                                <input
                                  type="checkbox"
                                  id={`addon-group-${group.id}`}
                                  checked={isChecked}
                                  onChange={(e) => {
                                    const checked = e.target.checked;
                                    setForm((prev) => ({
                                      ...prev,
                                      addon_group_ids: checked
                                        ? [...prev.addon_group_ids, group.id]
                                        : prev.addon_group_ids.filter((id) => id !== group.id),
                                    }));
                                  }}
                                  className="rounded border-gray-300 dark:border-border text-brand focus:ring-brand"
                                />
                                <label
                                  htmlFor={`addon-group-${group.id}`}
                                  className="flex items-center gap-2 cursor-pointer select-none"
                                >
                                  <span className="text-sm text-foreground">
                                    {group.name}
                                    {group.is_active ? '' : ` (${tCommon('inactive')})`}
                                  </span>
                                  {isInherited && (
                                    <span className="text-[10px] px-1.5 py-0.5 rounded-md bg-blue-100 text-blue-700 dark:bg-blue-500/15 dark:text-blue-300">
                                      {t('inheritedFromCategory')}
                                    </span>
                                  )}
                                  <span
                                    className={`text-[10px] px-1.5 py-0.5 rounded-md ${group.is_required ? 'bg-red-100 text-red-700 dark:bg-red-500/15 dark:text-red-300' : 'bg-muted text-muted-foreground'}`}
                                  >
                                    {group.is_required ? t('required') : t('optional')}
                                  </span>
                                </label>
                              </div>
                            );
                          })}
                        </div>
                      </div>
                    )}
                    <div className="flex items-center gap-4">
                      <label className="flex items-center gap-2">
                        <input
                          type="checkbox"
                          checked={form.track_inventory}
                          onChange={(e) => setForm({ ...form, track_inventory: e.target.checked })}
                          className="rounded border-gray-300 dark:border-border text-brand focus:ring-brand"
                        />
                        <span className="text-sm text-foreground">{t('fieldTrackInventory')}</span>
                      </label>
                      <label className="flex items-center gap-2">
                        <input
                          type="checkbox"
                          checked={form.is_active}
                          onChange={(e) => setForm({ ...form, is_active: e.target.checked })}
                          className="rounded border-gray-300 dark:border-border text-brand focus:ring-brand"
                        />
                        <span className="text-sm text-foreground">{t('fieldActive')}</span>
                      </label>
                    </div>
                    {!!form.track_inventory && (
                      <div className="grid grid-cols-2 gap-4">
                        <div>
                          <label className="block text-sm font-medium text-foreground mb-1">
                            {t('fieldStock')}
                            <span className="text-red-500 ms-1">*</span>
                          </label>
                          <input
                            type="number"
                            min="0"
                            value={form.stock_quantity}
                            onChange={(e) => setForm({ ...form, stock_quantity: e.target.value })}
                            className="w-full px-3 py-2 border border-gray-300 dark:border-border rounded-lg focus:ring-2 focus:ring-brand outline-none"
                            required
                          />
                          {form.has_variants && (
                            <p className="text-xs text-muted-foreground mt-1">
                              {t('variantGovernedHint')}
                            </p>
                          )}
                        </div>
                        <div>
                          <label className="block text-sm font-medium text-foreground mb-1">
                            {t('fieldLowStockThreshold')}
                          </label>
                          <input
                            type="number"
                            min="0"
                            value={form.low_stock_threshold}
                            onChange={(e) =>
                              setForm({ ...form, low_stock_threshold: e.target.value })
                            }
                            className="w-full px-3 py-2 border border-gray-300 dark:border-border rounded-lg focus:ring-2 focus:ring-brand outline-none"
                            required
                          />
                        </div>
                      </div>
                    )}
                  </form>
                </div>
                <div className="flex shrink-0 justify-end gap-3 border-t border-border p-4">
                  <Button type="button" variant="outline" onClick={resetForm}>
                    {tCommon('cancel')}
                  </Button>
                  <Button type="submit" form="product-form">
                    {editingProduct ? t('updateProduct') : t('createProduct')}
                  </Button>
                </div>
              </div>
            </div>
          )}
        </TabsContent>

        <TabsContent
          value="categories"
          className="dashboard-scroll-pane flex min-h-0 flex-1 flex-col"
        >
          <div
            data-testid="categories-list-scroll"
            className="bg-card rounded-xl border border-border flex-1 min-h-0 overflow-x-hidden overflow-y-auto"
          >
            <table className="w-full">
              <thead className="bg-muted">
                <tr>
                  <th className="text-start p-4 text-xs font-medium text-muted-foreground uppercase">
                    <span className="flex items-center gap-3">
                      <input
                        type="checkbox"
                        aria-label={tRemoval('removeSelected')}
                        checked={
                          visibleCategoryRows.length > 0 &&
                          visibleSelectedCategoryIds.length === visibleCategoryRows.length
                        }
                        onChange={(event) => {
                          const visibleIds = visibleCategoryRows.map((row) =>
                            String(row.category.id),
                          );
                          setSelectedCategories((current) => {
                            const next = new Set(current);
                            for (const id of visibleIds) {
                              if (event.target.checked) next.add(id);
                              else next.delete(id);
                            }
                            return next;
                          });
                        }}
                        className="rounded border-gray-300 dark:border-border"
                      />
                      {t('categoryName')}
                    </span>
                  </th>
                  <th className="text-center p-4 text-xs font-medium text-muted-foreground uppercase">
                    {t('fieldAddonGroups')}
                  </th>
                  <th className="text-start p-4 text-xs font-medium text-muted-foreground uppercase">
                    {t('categoryColor')}
                  </th>
                  <th className="text-center p-4 text-xs font-medium text-muted-foreground uppercase">
                    {t('columnStatus')}
                  </th>
                  <th className="text-end p-4 text-xs font-medium text-muted-foreground uppercase">
                    {t('columnActions')}
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {visibleCategoryRows.map(({ category: cat, depth, siblingIndex, siblingCount }) => {
                  const colorObj = CATEGORY_COLORS.find((c) => c.key === cat.color);
                  return (
                    <tr
                      key={cat.id}
                      data-category-id={cat.id}
                      data-category-depth={depth}
                      data-parent-id={cat.parent_id || ''}
                      className="hover:bg-muted"
                    >
                      <td
                        className={`p-4 font-medium text-foreground ${depth === 1 ? 'ps-10' : ''}`}
                      >
                        <div className="flex items-center gap-2">
                          <input
                            type="checkbox"
                            aria-label={tRemoval('selectRecord', { name: cat.name })}
                            checked={selectedCategories.has(String(cat.id))}
                            onChange={(event) =>
                              toggleCategorySelection(String(cat.id), event.target.checked)
                            }
                            className="shrink-0 rounded border-gray-300 dark:border-border"
                          />
                          {depth === 1 && (
                            <span className="text-muted-foreground select-none" aria-hidden="true">
                              ↳
                            </span>
                          )}
                          <span>{cat.name}</span>
                        </div>
                      </td>
                      <td className="p-4 text-center">
                        {cat.addon_group_ids?.length ? (
                          <span className="inline-flex px-2 py-1 rounded-full bg-muted text-xs font-medium text-muted-foreground">
                            {t('addonGroupCount', { count: cat.addon_group_ids.length })}
                          </span>
                        ) : (
                          <span className="text-gray-400 text-sm">—</span>
                        )}
                      </td>
                      <td className="p-4">
                        {colorObj ? (
                          <span
                            className={`inline-flex px-2 py-1 rounded-lg text-xs font-medium ${colorObj.bg} ${colorObj.text}`}
                          >
                            {t(colorObj.labelKey)}
                          </span>
                        ) : (
                          <span className="text-gray-400 text-sm">—</span>
                        )}
                      </td>
                      <td className="p-4 text-center">
                        <span
                          className={`px-2 py-1 rounded-full text-xs font-medium ${cat.is_active ? 'bg-green-100 text-green-800 dark:bg-emerald-500/15 dark:text-emerald-300' : 'bg-muted text-muted-foreground'}`}
                        >
                          {cat.is_active ? tCommon('active') : tCommon('inactive')}
                        </span>
                        {cat.is_active && !isMenuCategoryVisible(categoryById, cat.id) && (
                          <span className="text-[10px] text-amber-600 font-medium block mt-1">
                            {t('hiddenOnPos')}
                          </span>
                        )}
                      </td>
                      <td className="p-4 text-end">
                        <div className="flex gap-2 justify-end">
                          {isOwnerOrManager && (
                            <>
                              <button
                                onClick={() => openEditCategory(cat)}
                                aria-label={tCommon('edit')}
                                title={tCommon('edit')}
                                className="p-1.5 text-gray-400 hover:text-brand"
                              >
                                <Pencil size={16} />
                              </button>
                              <button
                                onClick={() => handleCategoryDelete(cat.id)}
                                aria-label={tCommon('delete')}
                                title={tCommon('delete')}
                                className="p-1.5 text-gray-400 hover:text-red-600"
                              >
                                <Trash2 size={16} />
                              </button>
                              {normalizedSearch === '' && siblingCount > 1 && (
                                <>
                                  <button
                                    type="button"
                                    disabled={reorderingCategories || siblingIndex === 0}
                                    onClick={() => handleMoveCategory(cat, -1)}
                                    aria-label={t('variantMoveUp')}
                                    title={t('variantMoveUp')}
                                    className="p-1.5 text-gray-400 hover:text-foreground disabled:opacity-30"
                                  >
                                    <ChevronUp size={16} />
                                  </button>
                                  <button
                                    type="button"
                                    disabled={
                                      reorderingCategories || siblingIndex === siblingCount - 1
                                    }
                                    onClick={() => handleMoveCategory(cat, 1)}
                                    aria-label={t('variantMoveDown')}
                                    title={t('variantMoveDown')}
                                    className="p-1.5 text-gray-400 hover:text-foreground disabled:opacity-30"
                                  >
                                    <ChevronDown size={16} />
                                  </button>
                                </>
                              )}
                            </>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            {visibleCategoryRows.length === 0 && (
              <p className="text-center text-muted-foreground py-12">
                {normalizedSearch === '' ? t('categoryEmpty') : tCommon('noResults')}
              </p>
            )}
          </div>

          {showForm && (
            <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50">
              <div className="bg-card rounded-2xl p-6 w-full max-w-md">
                <div className="flex justify-between items-center mb-4">
                  <h2 className="text-lg font-bold">
                    {editingCategory ? t('editCategoryTitle') : t('addCategoryTitle')}
                  </h2>
                  <button
                    onClick={resetCategoryForm}
                    aria-label={tCommon('close')}
                    className="text-gray-400 hover:text-muted-foreground"
                  >
                    <X size={20} />
                  </button>
                </div>
                <form onSubmit={handleCategorySubmit} className="space-y-4">
                  <div>
                    <label className="block text-sm font-medium text-foreground mb-1">
                      {t('fieldName')}
                      <span className="text-red-500 ms-1">*</span>
                    </label>
                    <input
                      type="text"
                      value={categoryForm.name}
                      onChange={(e) => setCategoryForm({ ...categoryForm, name: e.target.value })}
                      className="w-full px-3 py-2 border border-gray-300 dark:border-border rounded-lg focus:ring-2 focus:ring-brand outline-none"
                      required
                    />
                  </div>
                  <div>
                    <label
                      htmlFor="category-parent-select"
                      className="block text-sm font-medium text-foreground mb-1"
                    >
                      {t('parentCategory')}
                    </label>
                    <select
                      id="category-parent-select"
                      aria-label={t('parentCategory')}
                      value={categoryForm.parent_id}
                      disabled={editingCategoryHasChildren}
                      onChange={(e) =>
                        setCategoryForm({ ...categoryForm, parent_id: e.target.value })
                      }
                      className="w-full px-3 py-2 border border-gray-300 dark:border-border rounded-lg focus:ring-2 focus:ring-brand outline-none disabled:opacity-50"
                    >
                      <option value="">{t('parentCategoryNone')}</option>
                      {availableParentCategories.map((rootCat) => (
                        <option key={rootCat.id} value={String(rootCat.id)}>
                          {rootCat.name}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="block text-sm font-medium text-foreground mb-1">
                      {t('categoryDescription')}
                    </label>
                    <textarea
                      value={categoryForm.description}
                      onChange={(e) =>
                        setCategoryForm({ ...categoryForm, description: e.target.value })
                      }
                      className="w-full px-3 py-2 border border-gray-300 dark:border-border rounded-lg focus:ring-2 focus:ring-brand outline-none"
                      rows={2}
                    />
                  </div>
                  <div>
                    <label className="block text-sm font-medium text-foreground mb-2">
                      {t('colorLabel')}
                    </label>
                    <div className="flex flex-wrap gap-2">
                      {CATEGORY_COLORS.map((c) => (
                        <button
                          type="button"
                          key={c.key}
                          onClick={() => setCategoryForm({ ...categoryForm, color: c.key })}
                          className={`px-3 py-1.5 rounded-lg text-xs font-medium border-2 ${c.key === categoryForm.color ? 'border-brand' : 'border-transparent'} ${c.bg} ${c.text}`}
                        >
                          {t(c.labelKey)}
                        </button>
                      ))}
                    </div>
                  </div>
                  {isRestaurant && categoryAddonGroupOptions.length > 0 && (
                    <div>
                      <label className="block text-sm font-medium text-foreground mb-2">
                        {t('fieldAddonGroups')}
                      </label>
                      <div className="grid grid-cols-2 gap-2 max-h-40 overflow-y-auto border border-border rounded-lg p-3">
                        {categoryAddonGroupOptions.map((group) => (
                          <label
                            key={group.id}
                            htmlFor={`category-addon-group-${group.id}`}
                            className="flex items-center gap-2 cursor-pointer select-none"
                          >
                            <input
                              type="checkbox"
                              id={`category-addon-group-${group.id}`}
                              checked={categoryForm.addon_group_ids.includes(group.id)}
                              onChange={(e) => {
                                const checked = e.target.checked;
                                setCategoryForm((prev) => ({
                                  ...prev,
                                  addon_group_ids: checked
                                    ? [...prev.addon_group_ids, group.id]
                                    : prev.addon_group_ids.filter((id) => id !== group.id),
                                }));
                              }}
                              className="rounded border-gray-300 dark:border-border text-brand focus:ring-brand"
                            />
                            <span className="text-sm text-foreground">
                              {group.name}
                              {group.is_active ? '' : ` (${tCommon('inactive')})`}
                            </span>
                          </label>
                        ))}
                      </div>
                    </div>
                  )}
                  <label className="flex items-center gap-2">
                    <input
                      type="checkbox"
                      checked={categoryForm.is_active}
                      onChange={(e) =>
                        setCategoryForm({ ...categoryForm, is_active: e.target.checked })
                      }
                      className="rounded border-gray-300 dark:border-border text-brand focus:ring-brand"
                    />
                    <span className="text-sm text-foreground">{t('fieldActive')}</span>
                  </label>
                  <Button type="submit" className="w-full">
                    {editingCategory ? tCommon('update') : tCommon('create')}
                  </Button>
                </form>
              </div>
            </div>
          )}
        </TabsContent>

        <TabsContent value="addons" className="dashboard-scroll-pane flex min-h-0 flex-1 flex-col">
          <div
            data-testid="addons-list-scroll"
            className="bg-card rounded-xl border border-border flex-1 min-h-0 overflow-x-hidden overflow-y-auto"
          >
            <table className="w-full">
              <thead className="bg-muted">
                <tr>
                  <th className="text-start p-4 text-xs font-medium text-muted-foreground uppercase">
                    {t('categoryName')}
                  </th>
                  <th className="text-center p-4 text-xs font-medium text-muted-foreground uppercase">
                    {t('columnRequired')}
                  </th>
                  <th className="text-center p-4 text-xs font-medium text-muted-foreground uppercase">
                    {t('columnSelection')}
                  </th>
                  <th className="text-center p-4 text-xs font-medium text-muted-foreground uppercase">
                    {t('columnAddons')}
                  </th>
                  <th className="text-end p-4 text-xs font-medium text-muted-foreground uppercase">
                    {t('columnActions')}
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {visibleAddonGroups.map((group) => (
                  <tr key={group.id} className="hover:bg-muted">
                    <td className="p-4 font-medium text-foreground">{group.name}</td>
                    <td className="p-4 text-center">
                      <span
                        className={`px-2 py-1 rounded-full text-xs font-medium ${group.is_required ? 'bg-red-100 text-red-700 dark:bg-red-500/15 dark:text-red-300' : 'bg-muted text-muted-foreground'}`}
                      >
                        {group.is_required ? tCommon('yes') : tCommon('no')}
                      </span>
                    </td>
                    <td className="p-4 text-center text-sm text-muted-foreground">
                      <div className="flex flex-col items-center gap-1">
                        <span>
                          {t('addonSelectionRange', {
                            min: group.min_selection,
                            max: group.max_selection,
                          })}
                        </span>
                        <span
                          className={`rounded-full px-2 py-0.5 text-xs font-medium ${
                            group.allow_multiple_quantities
                              ? 'bg-brand-light text-brand'
                              : 'bg-muted text-muted-foreground'
                          }`}
                        >
                          {group.allow_multiple_quantities
                            ? t('addonQuantityOn')
                            : t('addonQuantityOff')}
                        </span>
                      </div>
                    </td>
                    <td className="p-4 text-center text-sm text-muted-foreground">
                      {group.addons?.length || 0}
                    </td>
                    <td className="p-4 text-end">
                      <div className="flex gap-2 justify-end">
                        {isOwnerOrManager && (
                          <>
                            <button
                              onClick={() => openEditAddonGroup(group)}
                              aria-label={tCommon('edit')}
                              title={tCommon('edit')}
                              className="p-1.5 text-gray-400 hover:text-brand"
                            >
                              <Pencil size={16} />
                            </button>
                            <button
                              onClick={() => handleAddonGroupDelete(group.id)}
                              aria-label={tCommon('delete')}
                              title={tCommon('delete')}
                              className="p-1.5 text-gray-400 hover:text-red-600"
                            >
                              <Trash2 size={16} />
                            </button>
                          </>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            {visibleAddonGroups.length === 0 && (
              <p className="text-center text-muted-foreground py-12">
                {normalizedSearch === '' ? t('addonEmpty') : tCommon('noResults')}
              </p>
            )}
          </div>

          {showAddonModal && (
            <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4">
              <div className="bg-card rounded-2xl w-full max-w-2xl max-h-[90vh] flex flex-col overflow-hidden shadow-2xl">
                <div className="flex justify-between items-center p-6 border-b border-border shrink-0">
                  <h2 className="text-lg font-bold">
                    {editingAddonGroup ? t('editAddonGroupTitle') : t('addAddonGroupTitle')}
                  </h2>
                  <button
                    data-tour="addon-dialog-close"
                    onClick={resetAddonForm}
                    aria-label={tCommon('close')}
                    className="text-gray-400 hover:text-muted-foreground"
                  >
                    <X size={20} />
                  </button>
                </div>
                <div className="p-6 overflow-y-auto flex-1">
                  <form onSubmit={handleAddonGroupSubmit} className="space-y-4">
                    <div>
                      <label className="block text-sm font-medium text-foreground mb-1">
                        {t('fieldName')}
                        <span className="text-red-500 ms-1">*</span>
                      </label>
                      <input
                        type="text"
                        value={addonForm.name}
                        onChange={(e) => setAddonForm({ ...addonForm, name: e.target.value })}
                        className="w-full px-3 py-2 border border-gray-300 dark:border-border rounded-lg focus:ring-2 focus:ring-brand outline-none"
                        required
                      />
                    </div>
                    <div>
                      <label className="block text-sm font-medium text-foreground mb-1">
                        {t('categoryDescription')}
                      </label>
                      <input
                        type="text"
                        value={addonForm.description}
                        onChange={(e) =>
                          setAddonForm({ ...addonForm, description: e.target.value })
                        }
                        className="w-full px-3 py-2 border border-gray-300 dark:border-border rounded-lg focus:ring-2 focus:ring-brand outline-none"
                      />
                    </div>
                    <div className="grid grid-cols-2 gap-4">
                      <div>
                        <label className="block text-sm font-medium text-foreground mb-1">
                          {t('addonMin')}
                        </label>
                        <input
                          type="number"
                          min={addonForm.is_required ? 1 : 0}
                          value={addonForm.min_selection}
                          onChange={(e) =>
                            setAddonForm({ ...addonForm, min_selection: Number(e.target.value) })
                          }
                          className="w-full px-3 py-2 border border-gray-300 dark:border-border rounded-lg focus:ring-2 focus:ring-brand outline-none"
                        />
                      </div>
                      <div>
                        <label className="block text-sm font-medium text-foreground mb-1">
                          {t('addonMax')}
                        </label>
                        <input
                          type="number"
                          min={addonForm.is_required ? 1 : 0}
                          value={addonForm.max_selection}
                          onChange={(e) =>
                            setAddonForm({ ...addonForm, max_selection: Number(e.target.value) })
                          }
                          className="w-full px-3 py-2 border border-gray-300 dark:border-border rounded-lg focus:ring-2 focus:ring-brand outline-none"
                        />
                      </div>
                    </div>
                    <label className="flex items-center gap-2">
                      <input
                        type="checkbox"
                        checked={addonForm.is_required}
                        onChange={(e) => {
                          const isRequired = e.target.checked;
                          setAddonForm({
                            ...addonForm,
                            is_required: isRequired,
                            min_selection: isRequired
                              ? Math.max(1, addonForm.min_selection)
                              : addonForm.min_selection,
                            max_selection: isRequired
                              ? Math.max(1, addonForm.max_selection)
                              : addonForm.max_selection,
                          });
                        }}
                        className="rounded border-gray-300 dark:border-border text-brand focus:ring-brand"
                      />
                      <span className="text-sm text-foreground">{t('addonRequired')}</span>
                    </label>
                    <label data-tour="addon-allow-multiple" className="flex items-center gap-2">
                      <input
                        type="checkbox"
                        checked={addonForm.allow_multiple_quantities}
                        onChange={(e) =>
                          setAddonForm({
                            ...addonForm,
                            allow_multiple_quantities: e.target.checked,
                          })
                        }
                        className="rounded border-gray-300 dark:border-border text-brand focus:ring-brand"
                      />
                      <span className="text-sm text-foreground">
                        {t('addonAllowMultipleQuantities')}
                        <span className="block text-xs text-muted-foreground">
                          {t('addonAllowMultipleQuantitiesHint')}
                        </span>
                      </span>
                    </label>
                    <div>
                      <div className="flex justify-between items-center mb-2">
                        <label className="block text-sm font-medium text-foreground">
                          {t('addonAddons')}
                        </label>
                        <button
                          type="button"
                          onClick={addAddonItem}
                          className="text-xs text-brand hover:underline"
                        >
                          {t('addAddonInline')}
                        </button>
                      </div>
                      <div className="space-y-2">
                        <div className="grid grid-cols-[minmax(0,1fr)_6rem_6rem_1.5rem] gap-2 px-1 text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
                          <span>{t('nameLabel')}</span>
                          <span>{t('columnPrice')}</span>
                          <span>{t('addonMaxQuantity')}</span>
                          <span aria-hidden="true" />
                        </div>
                        {addonList.map((addon, idx) => (
                          <div key={idx} className="flex flex-wrap items-center gap-2">
                            <div className="grid grid-cols-[minmax(0,1fr)_6rem_6rem_1.5rem] gap-2 items-center grow">
                              <input
                                type="text"
                                value={addon.name}
                                onChange={(e) => updateAddonItem(idx, { name: e.target.value })}
                                placeholder={tCommon('namePlaceholder')}
                                className="flex-1 px-3 py-2 text-sm border border-gray-300 dark:border-border rounded-lg focus:ring-2 focus:ring-brand outline-none"
                              />
                              <CurrencyAmountInput
                                value={addon.price}
                                format={amountFormat}
                                onValueChange={(v) =>
                                  updateAddonItem(idx, { price: v === '' ? 0 : v })
                                }
                                placeholder={tCommon('pricePlaceholder')}
                                aria-label={t('columnPrice')}
                                className="w-24 px-3 py-2 text-sm border border-gray-300 dark:border-border rounded-lg focus:ring-2 focus:ring-brand outline-none"
                              />
                              <input
                                type="number"
                                min="1"
                                step="1"
                                value={addon.max_quantity}
                                onChange={(e) =>
                                  updateAddonItem(idx, { max_quantity: e.target.value })
                                }
                                placeholder={t('addonNoMaximum')}
                                aria-label={t('addonMaxQuantity')}
                                className="w-24 px-3 py-2 text-sm border border-gray-300 dark:border-border rounded-lg focus:ring-2 focus:ring-brand outline-none"
                              />
                              <button
                                type="button"
                                aria-label={tCommon('remove')}
                                onClick={() => removeAddonItem(idx)}
                                className="text-gray-400 hover:text-red-500"
                              >
                                <X size={16} />
                              </button>
                            </div>
                            <label className="flex items-center gap-1.5">
                              <input
                                type="checkbox"
                                checked={addon.track_inventory}
                                aria-label={t('fieldTrackInventory')}
                                onChange={(e) =>
                                  updateAddonItem(idx, { track_inventory: e.target.checked })
                                }
                                className="rounded border-gray-300 dark:border-border text-brand focus:ring-brand"
                              />
                              <span className="text-xs text-muted-foreground">
                                {t('fieldTrackInventory')}
                              </span>
                            </label>
                            {addon.track_inventory && (
                              <>
                                <label className="flex items-center gap-1.5">
                                  <span className="text-xs text-muted-foreground">
                                    {t('fieldStock')}
                                  </span>
                                  <input
                                    type="number"
                                    min="0"
                                    step="any"
                                    value={addon.stock_quantity}
                                    aria-label={t('fieldStock')}
                                    onChange={(e) => updateAddonStock(idx, e.target.value)}
                                    className="w-20 px-2 py-1 text-sm border border-gray-300 dark:border-border rounded-lg focus:ring-2 focus:ring-brand outline-none"
                                  />
                                </label>
                                <label className="flex items-center gap-1.5">
                                  <span className="text-xs text-muted-foreground">
                                    {t('fieldLowStockThreshold')}
                                  </span>
                                  <input
                                    type="number"
                                    min="0"
                                    step="any"
                                    value={addon.low_stock_threshold}
                                    aria-label={t('fieldLowStockThreshold')}
                                    onChange={(e) =>
                                      updateAddonItem(idx, { low_stock_threshold: e.target.value })
                                    }
                                    className="w-20 px-2 py-1 text-sm border border-gray-300 dark:border-border rounded-lg focus:ring-2 focus:ring-brand outline-none"
                                  />
                                </label>
                              </>
                            )}
                          </div>
                        ))}
                      </div>
                    </div>
                    <Button type="submit" className="w-full" disabled={savingAddonGroup}>
                      {savingAddonGroup
                        ? tCommon('saving')
                        : editingAddonGroup
                          ? tCommon('update')
                          : tCommon('create')}
                    </Button>
                  </form>
                </div>
              </div>
            </div>
          )}
        </TabsContent>
      </Tabs>

      {showBulkTaxModal && (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4">
          <div className="bg-card rounded-2xl p-6 w-full max-w-md">
            <div className="flex justify-between items-center mb-4">
              <h2 className="text-lg font-bold">{t('assignTaxCategory')}</h2>
              <button
                onClick={() => setShowBulkTaxModal(false)}
                aria-label={tCommon('close')}
                className="text-gray-400 hover:text-muted-foreground"
              >
                <X size={20} />
              </button>
            </div>
            {legacyProducts.length === 0 ? (
              <p className="text-sm text-muted-foreground">{t('taxAllAssigned')}</p>
            ) : (
              <>
                <p className="text-sm text-muted-foreground mb-4">
                  {t('taxBulkBody', { count: legacyProducts.length })}
                </p>
                <label className="block text-sm font-medium text-foreground mb-1">
                  {t('taxRateGroupLabel')}
                </label>
                <select
                  value={bulkTaxCategoryId}
                  onChange={(e) => setBulkTaxCategoryId(e.target.value)}
                  className="w-full px-3 py-2 border border-gray-300 dark:border-border rounded-lg focus:ring-2 focus:ring-brand outline-none mb-5"
                >
                  <option value="">{t('selectPlaceholder')}</option>
                  {taxCategories.map((tc) => (
                    <option key={tc.id} value={tc.id}>
                      {taxCategoryOptionLabel(tc)}
                    </option>
                  ))}
                </select>
                <div className="flex justify-end gap-2">
                  <Button variant="outline" onClick={() => setShowBulkTaxModal(false)}>
                    {tCommon('cancel')}
                  </Button>
                  <Button
                    onClick={handleBulkTaxAssign}
                    disabled={!bulkTaxCategoryId || bulkTaxApplying}
                  >
                    {bulkTaxApplying
                      ? t('csvImporting')
                      : t('taxApplyToProducts', { count: legacyProducts.length })}
                  </Button>
                </div>
              </>
            )}
          </div>
        </div>
      )}

      {showCsvModal && (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50">
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="catalog-csv-title"
            className="bg-card rounded-2xl p-6 w-full max-w-lg max-h-[90dvh] overflow-y-auto"
          >
            <div className="flex justify-between items-center mb-5">
              <h2 id="catalog-csv-title" className="text-lg font-bold">
                {csvType === 'products'
                  ? t('csvMenuTitle')
                  : t('csvModalTitle', {
                      type: csvType === 'categories' ? t('tabCategories') : t('tabAddonGroups'),
                    })}
              </h2>
              <button
                onClick={() => setShowCsvModal(false)}
                disabled={csvUploading}
                aria-label={tCommon('close')}
                className="text-gray-400 hover:text-muted-foreground"
              >
                <X size={20} />
              </button>
            </div>

            <div className="space-y-5">
              {/* Download section */}
              <div className="bg-muted rounded-xl p-4 space-y-3">
                <p className="text-sm font-medium text-foreground">{t('download')}</p>
                <div className="flex gap-3">
                  <button
                    onClick={() =>
                      downloadCsv(`/menu-csv/template/${csvType}`, `${csvType}-template.csv`)
                    }
                    className="flex items-center gap-2 px-4 py-2 text-sm border border-border rounded-lg bg-card hover:bg-muted font-medium"
                  >
                    <Download size={14} /> {t('csvBlankTemplate')}
                  </button>
                  <button
                    onClick={() =>
                      downloadCsv(`/menu-csv/export/${csvType}`, `${csvType}-export.csv`)
                    }
                    className="flex items-center gap-2 px-4 py-2 text-sm border border-border rounded-lg bg-card hover:bg-muted font-medium"
                  >
                    <Download size={14} /> {t('csvCurrentData')}
                  </button>
                </div>
                {csvType === 'products' && (
                  <>
                    <p className="text-sm text-muted-foreground">{t('csvMenuHelp')}</p>
                    <p className="text-xs text-muted-foreground">{t('csvProductsHelp')}</p>
                  </>
                )}
                {csvType === 'categories' && (
                  <p className="text-xs text-muted-foreground">{t('csvCategoriesHelp')}</p>
                )}
                {csvType === 'addons' && (
                  <p className="text-xs text-muted-foreground">{t('csvAddonsHelp')}</p>
                )}
              </div>

              {/* Upload section */}
              <div className="space-y-3">
                <p className="text-sm font-medium text-foreground">{t('uploadCsv')}</p>
                <label className="flex flex-col items-center justify-center w-full h-28 border-2 border-dashed border-border rounded-xl cursor-pointer hover:bg-muted transition-colors">
                  <Upload size={20} className="text-gray-400 mb-1" />
                  <span className="text-sm text-muted-foreground">
                    {csvFile ? csvFile.name : t('csvChooseFile')}
                  </span>
                  <input
                    type="file"
                    accept=".csv,text/csv"
                    className="hidden"
                    disabled={csvUploading}
                    onChange={(e) => selectCsvFile(e.target.files?.[0] ?? null)}
                  />
                </label>
              </div>
              {menuReviewChanged && (
                <p role="alert" className="text-sm">
                  {t('csvReviewChanged')}
                </p>
              )}
              {menuReview && (
                <MenuImportReviewPanel
                  review={menuReview}
                  changes={menuChanges}
                  busy={csvUploading}
                  onChange={(change) => {
                    setMenuChanges((previous) => ({ ...previous, [change.key]: change }));
                    setMenuReviewDirty(true);
                    setMenuReviewChanged(false);
                  }}
                />
              )}
              {csvFile && (csvType !== 'products' || !csvResult) && (
                <Button
                  onClick={handleCsvUpload}
                  disabled={
                    csvUploading ||
                    (csvType === 'products' &&
                      (invalidMenuChange || (!reviewRequired && !menuHasChanges)))
                  }
                  className="w-full"
                >
                  {csvUploading
                    ? t('csvImporting')
                    : csvType !== 'products'
                      ? tCommon('import')
                      : reviewRequired
                        ? t(menuReview ? 'csvReviewAgain' : 'csvReview')
                        : t('csvConfirm')}
                </Button>
              )}

              {/* Result */}
              {csvResult && (
                <div className="rounded-xl border border-border overflow-hidden">
                  <div className="flex items-center gap-2 px-4 py-3 bg-green-50 dark:bg-emerald-950/35 border-b border-border">
                    <CheckCircle size={15} className="text-green-600 dark:text-emerald-400" />
                    <span className="text-sm font-medium text-green-800 dark:text-emerald-200">
                      {t('importComplete')}
                    </span>
                  </div>
                  <div className="px-4 py-3 text-sm text-foreground space-y-1">
                    {csvType === 'products' ? (
                      <>
                        <p>
                          {t('csvMenuSummary', {
                            created: Number(csvResult.created ?? 0),
                            updated:
                              Number(csvResult.updated ?? 0) + Number(csvResult.reactivated ?? 0),
                            skipped: Number(csvResult.skipped ?? 0),
                            failed: Number(csvResult.failed ?? 0),
                          })}
                        </p>
                        <p>
                          {t('csvNewCategories', {
                            count: Number(csvResult.categoriesCreated ?? 0),
                          })}
                        </p>
                      </>
                    ) : csvType === 'addons' ? (
                      <>
                        <p>
                          {t('csvGroupsCreated')}{' '}
                          <span className="font-medium">
                            {String(csvResult.groups_created ?? 0)}
                          </span>
                        </p>
                        <p>
                          {t('csvAddonsCreated')}{' '}
                          <span className="font-medium">
                            {String(csvResult.addons_created ?? 0)}
                          </span>
                        </p>
                      </>
                    ) : (
                      <p>
                        {tCommon('created')}{' '}
                        <span className="font-medium">{String(csvResult.created ?? 0)}</span>
                      </p>
                    )}
                    {csvType !== 'products' && (
                      <p>
                        {tCommon('skipped')}{' '}
                        <span className="font-medium">{String(csvResult.skipped ?? 0)}</span>
                      </p>
                    )}
                  </div>
                  {Array.isArray(csvResult.warnings) &&
                    (csvResult.warnings as string[]).length > 0 && (
                      <div className="px-4 py-3 border-t border-border bg-amber-50 dark:bg-amber-950/35">
                        <div className="flex items-center gap-2 mb-2">
                          <AlertCircle size={14} className="text-amber-500 dark:text-amber-400" />
                          <span className="text-xs font-medium text-amber-700 dark:text-amber-300">
                            {t('csvMissingFields')}
                          </span>
                        </div>
                        <ul className="space-y-1">
                          {(csvResult.warnings as string[]).map((w, i) => (
                            <li key={i} className="text-xs text-amber-800 dark:text-amber-200">
                              {w}
                            </li>
                          ))}
                        </ul>
                      </div>
                    )}
                  {csvType === 'products' && (
                    <MenuImportIssues
                      categoryIssues={(csvResult as MenuImportReview).categoryIssues}
                      errors={(csvResult as MenuImportReview).errors}
                    />
                  )}
                  {csvType !== 'products' &&
                    Array.isArray(csvResult.errors) &&
                    (csvResult.errors as string[]).length > 0 && (
                      <div className="px-4 py-3 border-t border-border">
                        <div className="flex items-center gap-2 mb-2">
                          <AlertCircle size={14} className="text-red-500 dark:text-red-400" />
                          <span className="text-xs font-medium text-red-700 dark:text-red-300">
                            {t('csvSkippedErrors')}
                          </span>
                        </div>
                        <ul className="space-y-1">
                          {(csvResult.errors as string[]).map((e, i) => (
                            <li key={i} className="text-xs text-muted-foreground">
                              {e}
                            </li>
                          ))}
                        </ul>
                      </div>
                    )}
                </div>
              )}
            </div>
          </div>
        </div>
      )}
      <RemovalDialog
        target={removal}
        onClose={() => setRemoval(null)}
        onDone={() => {
          removal?.after?.();
          setSelectedProducts(new Set());
          setSelectedCategories(new Set());
          void fetchData();
        }}
      />
      <BulkRemovalDialog
        selection={bulkSelection}
        onClose={() => setBulkSelection(null)}
        onDone={() => {
          setSelectedProducts(new Set());
          setSelectedCategories(new Set());
          void fetchData();
        }}
      />
      <PrintMenuModal open={showPrintMenuModal} onOpenChange={setShowPrintMenuModal} />
      {ConfirmDialog}
    </div>
  );
}
