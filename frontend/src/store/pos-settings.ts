import { normalizeKotLayout, type KotLayout } from '@print/kot-layout';
import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import type { Language } from '@/lib/i18n';
import { defaultPrintLanguagePolicy } from '@print/policy';
import type { KotLanguagePolicy, ReceiptLanguagePolicy } from '@print/types';
import {
  normalizePosFloorLayout,
  normalizePosHomeView,
  type PosFloorLayout,
  type PosHomeView,
} from '@/lib/pos-home-view';

export type PaperSize = 'thermal58' | 'thermal80';
export type PrinterPrintMode = 'escpos' | 'browser';
export type CoreBillTemplate = 'classic' | 'compact';
export type BillTemplate = CoreBillTemplate | (string & {});
export type AutoLockMinutes = 0 | 1 | 5 | 15 | 30;
export type ServiceModel = 'qsr' | 'finedine' | 'hybrid';

export function normalizeServiceModel(value: unknown): ServiceModel {
  return value === 'qsr' || value === 'hybrid' ? value : 'finedine';
}

export function applyServiceModelChange<
  T extends { serviceModel: ServiceModel; tablesRequired: boolean },
>(
  form: T,
  nextModel: ServiceModel,
): { nextForm: T; touchedFields: Array<'serviceModel' | 'tablesRequired'> } {
  if (nextModel === 'hybrid') {
    return {
      nextForm: { ...form, serviceModel: nextModel, tablesRequired: true },
      touchedFields: ['serviceModel', 'tablesRequired'],
    };
  }
  return {
    nextForm: { ...form, serviceModel: nextModel },
    touchedFields: ['serviceModel'],
  };
}

export function resolveSavedTablesRequired(
  serverTablesRequired: unknown,
  serviceModel: ServiceModel,
  formTablesRequired: boolean,
): boolean {
  if (typeof serverTablesRequired === 'boolean') return serverTablesRequired;
  return serviceModel === 'hybrid' ? true : formTablesRequired;
}

/** Hybrid venues pay after service only at the table; the global billing type governs every other mode. */
export function isPrepaidBilling(
  billingType: 'postpaid' | 'prepaid',
  serviceModel: ServiceModel,
  orderType: string | null | undefined,
): boolean {
  if (serviceModel === 'hybrid') return orderType !== 'dine_in';
  return billingType === 'prepaid';
}

export function normalizeAutoLockMinutesValue(value: unknown): AutoLockMinutes {
  const num = typeof value === 'number' ? value : Number(String(value ?? '0').trim());
  if (num === 1 || num === 5 || num === 15 || num === 30) return num;
  return 0;
}

export interface PosSettingsState {
  showProductImages: boolean;
  customerMandatory: boolean;
  // Auto-advances phone to name when typed digits form a valid number.
  enforcePhoneLength: boolean;
  billingType: 'postpaid' | 'prepaid';
  serviceModel: ServiceModel;
  tablesRequired: boolean;
  posHomeView: PosHomeView;
  posFloorLayout: PosFloorLayout;
  // UI language synced from tenant on auth load with browser default fallback.
  language: Language;
  // Printer settings
  printerPaperSize: PaperSize;
  printerEnabled: boolean;
  printerPrintMode: PrinterPrintMode;
  autoPrintKot: boolean;
  autoPrintBill: boolean;
  whatsappShareEnabled: boolean;
  // Web print settings
  defaultPrintMode: 'thermal' | 'web';
  // Bill template settings
  billTemplate: BillTemplate;
  billTemplateSource: 'core' | 'pack' | 'merchant' | null;
  billFooterMessage: string;
  billTaxRegistrationNumber: string;
  billAddress: string;
  billPhone: string;
  receiptLogo: string;
  receiptLogoRaster: string;
  billShowLogo: boolean;
  billShowName: boolean;
  billShowAddress: boolean;
  billShowPhone: boolean;
  billShowTaxId: boolean;
  billShowTaxBreakdown: boolean;
  billShowCustomerName: boolean;
  billShowCustomerPhone: boolean;
  billDeliveryShowCustomerPhoneAlways: boolean;
  billShowTableNumber: boolean;
  billShowLargeOrderNumber: boolean;
  billMergeIdenticalItems: boolean;
  kotLayout: KotLayout;
  billShowStaffName: boolean;
  kotShowStaffName: boolean;
  // Thermal printer unicode support
  // Printer firmware Arabic/Persian shaping; disabled by default for generic hardware.
  printerArabicShaping: boolean;
  // Receipt amount formatting
  printerTrimDecimals: boolean;
  // Kitchen workflow toggles synced from backend settings.
  kdsEnabled: boolean;
  kotPrintingEnabled: boolean;
  // Whether WhatsApp messaging is enabled for this tenant.
  whatsappEnabled: boolean;
  // Print language policies synced from backend settings.
  billLanguagePolicy: ReceiptLanguagePolicy;
  kotLanguagePolicy: KotLanguagePolicy;
  // Idle auto-lock timeout in minutes (0 = off).
  autoLockMinutes: AutoLockMinutes;
  // Actions
  setShowProductImages: (show: boolean) => void;
  setCustomerMandatory: (mandatory: boolean) => void;
  setEnforcePhoneLength: (enabled: boolean) => void;
  setAutoLockMinutes: (minutes: AutoLockMinutes) => void;
  setLanguage: (lang: Language) => void;
  setPrinterPaperSize: (size: PaperSize) => void;
  setPrinterEnabled: (enabled: boolean) => void;
  setPrinterPrintMode: (mode: PrinterPrintMode) => void;
  setAutoPrintKot: (enabled: boolean) => void;
  setAutoPrintBill: (enabled: boolean) => void;
  setWhatsappShareEnabled: (enabled: boolean) => void;
  setDefaultPrintMode: (mode: 'thermal' | 'web') => void;
  setBillTemplate: (t: BillTemplate) => void;
  setBillTemplateSource: (source: 'core' | 'pack' | 'merchant' | null) => void;
  setBillFooterMessage: (m: string) => void;
  setBillTaxRegistrationNumber: (g: string) => void;
  setBillAddress: (a: string) => void;
  setBillPhone: (p: string) => void;
  setReceiptLogo: (l: string) => void;
  setReceiptLogoRaster: (r: string) => void;
  setBillShowLogo: (v: boolean) => void;
  setBillShowName: (v: boolean) => void;
  setBillShowAddress: (v: boolean) => void;
  setBillShowPhone: (v: boolean) => void;
  setBillShowTaxId: (v: boolean) => void;
  setBillShowTaxBreakdown: (v: boolean) => void;
  setBillShowCustomerName: (v: boolean) => void;
  setBillShowCustomerPhone: (v: boolean) => void;
  setBillDeliveryShowCustomerPhoneAlways: (v: boolean) => void;
  setBillShowTableNumber: (v: boolean) => void;
  setBillShowLargeOrderNumber: (v: boolean) => void;
  setBillMergeIdenticalItems: (v: boolean) => void;
  setKotLayout: (v: KotLayout) => void;
  setBillShowStaffName: (v: boolean) => void;
  setKotShowStaffName: (v: boolean) => void;
  setBillingType: (v: 'postpaid' | 'prepaid') => void;
  setServiceModel: (v: ServiceModel) => void;
  setTablesRequired: (v: boolean) => void;
  setPosHomeView: (v: PosHomeView) => void;
  setPosFloorLayout: (v: PosFloorLayout) => void;
  setPrinterArabicShaping: (v: boolean) => void;
  setPrinterTrimDecimals: (v: boolean) => void;
  setKdsEnabled: (v: boolean) => void;
  setKotPrintingEnabled: (v: boolean) => void;
  setWhatsappEnabled: (v: boolean) => void;
  setBillLanguagePolicy: (policy: ReceiptLanguagePolicy) => void;
  setKotLanguagePolicy: (policy: KotLanguagePolicy) => void;
  hydrateReceiptSettings: (data: ReceiptSettingsHydrationData) => void;
}

export interface ReceiptSettingsHydrationData {
  bill_show_logo?: boolean | string | null;
  billShowLogo?: boolean | string | null;
  bill_show_name?: boolean | string | null;
  billShowName?: boolean | string | null;
  bill_show_address?: boolean | string | null;
  billShowAddress?: boolean | string | null;
  bill_show_phone?: boolean | string | null;
  billShowPhone?: boolean | string | null;
  bill_show_tax_id?: boolean | string | null;
  billShowTaxId?: boolean | string | null;
  bill_show_tax_breakdown?: boolean | string | null;
  billShowTaxBreakdown?: boolean | string | null;
  bill_show_customer_name?: boolean | string | null;
  billShowCustomerName?: boolean | string | null;
  bill_show_customer_phone?: boolean | string | null;
  billShowCustomerPhone?: boolean | string | null;
  bill_delivery_show_customer_phone_always?: boolean | string | null;
  billDeliveryShowCustomerPhoneAlways?: boolean | string | null;
  bill_show_table_number?: boolean | string | null;
  billShowTableNumber?: boolean | string | null;
  bill_show_large_order_number?: boolean | string | null;
  billShowLargeOrderNumber?: boolean | string | null;
  bill_merge_identical_items?: boolean | string | null;
  billMergeIdenticalItems?: boolean | string | null;
  kot_layout?: string | null;
  bill_show_staff_name?: boolean | string | null;
  billShowStaffName?: boolean | string | null;
  kot_show_staff_name?: boolean | string | null;
  kotShowStaffName?: boolean | string | null;
  receipt_logo?: string | null;
  receiptLogo?: string | null;
  receipt_logo_raster?: string | null;
  receiptLogoRaster?: string | null;
  tax_registration_number?: string | null;
  business_address?: string | null;
  business_phone?: string | null;
  bill_footer_message?: string | null;
  bill_template?: string | null;
  billTemplate?: string | null;
  billTemplateSource?: 'core' | 'pack' | 'merchant' | null;
  billing_type?: string | null;
  billingType?: string | null;
  service_model?: string | null;
  serviceModel?: string | null;
  tables_required?: boolean | string | null;
  tablesRequired?: boolean | string | null;
  pos_home_view?: string | null;
  pos_floor_layout?: string | null;
  auto_lock_minutes?: number | string | null;
  autoLockMinutes?: number | string | null;
}

export const usePosSettingsStore = create<PosSettingsState>()(
  persist(
    (set) => ({
      showProductImages: true,
      customerMandatory: false,
      enforcePhoneLength: false,
      billingType: 'postpaid',
      serviceModel: 'finedine',
      tablesRequired: true,
      posHomeView: 'menu',
      posFloorLayout: 'grid',
      language: 'en',
      // Printer defaults
      printerPaperSize: 'thermal58',
      printerEnabled: false,
      printerPrintMode: 'escpos',
      autoPrintKot: false,
      autoPrintBill: false,
      whatsappShareEnabled: true,
      // Web print defaults
      defaultPrintMode: 'thermal',
      // Bill template defaults
      billTemplate: 'classic',
      billTemplateSource: null,
      billFooterMessage: '',
      billTaxRegistrationNumber: '',
      billAddress: '',
      billPhone: '',
      receiptLogo: '',
      receiptLogoRaster: '',
      billShowLogo: false,
      billShowName: true,
      billShowAddress: true,
      billShowPhone: true,
      billShowTaxId: false,
      billShowTaxBreakdown: true,
      billShowCustomerName: true,
      billShowCustomerPhone: true,
      billDeliveryShowCustomerPhoneAlways: true,
      billShowTableNumber: true,
      billShowLargeOrderNumber: true,
      billMergeIdenticalItems: true,
      kotLayout: 'classic',
      billShowStaffName: false,
      kotShowStaffName: false,
      printerArabicShaping: false,
      printerTrimDecimals: false,
      kdsEnabled: true,
      kotPrintingEnabled: true,
      // Default false so sidebar hides WhatsApp nav until tenant enables it.
      // Synced from /api/whatsapp/status on auth load.
      whatsappEnabled: false,
      // Print language policies default to inherit/none until synced from
      // the backend settings API (#441).
      billLanguagePolicy: defaultPrintLanguagePolicy(),
      kotLanguagePolicy: defaultPrintLanguagePolicy(),
      autoLockMinutes: 0,
      // Actions
      setShowProductImages: (show) => set({ showProductImages: show }),
      setCustomerMandatory: (mandatory) => set({ customerMandatory: mandatory }),
      setEnforcePhoneLength: (enabled) => set({ enforcePhoneLength: enabled }),
      setAutoLockMinutes: (autoLockMinutes) =>
        set({ autoLockMinutes: normalizeAutoLockMinutesValue(autoLockMinutes) }),
      setLanguage: (language) => set({ language }),
      setPrinterPaperSize: (size) => set({ printerPaperSize: size }),
      setPrinterEnabled: (enabled) => set({ printerEnabled: enabled }),
      setPrinterPrintMode: (mode) => set({ printerPrintMode: mode }),
      setAutoPrintKot: (enabled) => set({ autoPrintKot: enabled }),
      setAutoPrintBill: (enabled) => set({ autoPrintBill: enabled }),
      setWhatsappShareEnabled: (enabled) => set({ whatsappShareEnabled: enabled }),
      setDefaultPrintMode: (mode) => set({ defaultPrintMode: mode }),
      setBillTemplate: (t) => set({ billTemplate: t }),
      setBillTemplateSource: (source) => set({ billTemplateSource: source }),
      setBillFooterMessage: (m) => set({ billFooterMessage: m }),
      setBillTaxRegistrationNumber: (g) => set({ billTaxRegistrationNumber: g }),
      setBillAddress: (a) => set({ billAddress: a }),
      setBillPhone: (p) => set({ billPhone: p }),
      setReceiptLogo: (l) => set({ receiptLogo: l }),
      setReceiptLogoRaster: (r) => set({ receiptLogoRaster: r }),
      setBillShowLogo: (v) => set({ billShowLogo: v }),
      setBillShowName: (v) => set({ billShowName: v }),
      setBillShowAddress: (v) => set({ billShowAddress: v }),
      setBillShowPhone: (v) => set({ billShowPhone: v }),
      setBillShowTaxId: (v) => set({ billShowTaxId: v }),
      setBillShowTaxBreakdown: (v) => set({ billShowTaxBreakdown: v }),
      setBillShowCustomerName: (v) => set({ billShowCustomerName: v }),
      setBillShowCustomerPhone: (v) => set({ billShowCustomerPhone: v }),
      setBillDeliveryShowCustomerPhoneAlways: (v) =>
        set({ billDeliveryShowCustomerPhoneAlways: v }),
      setBillShowTableNumber: (v) => set({ billShowTableNumber: v }),
      setBillShowLargeOrderNumber: (v) => set({ billShowLargeOrderNumber: v }),
      setBillMergeIdenticalItems: (v) => set({ billMergeIdenticalItems: v }),
      setKotLayout: (v) => set({ kotLayout: v }),
      setBillShowStaffName: (v) => set({ billShowStaffName: v }),
      setKotShowStaffName: (v) => set({ kotShowStaffName: v }),
      setBillingType: (v) => set({ billingType: v }),
      setServiceModel: (v) => set({ serviceModel: v }),
      setTablesRequired: (v) => set({ tablesRequired: v }),
      setPosHomeView: (v) => set({ posHomeView: v }),
      setPosFloorLayout: (v) => set({ posFloorLayout: v }),
      setPrinterArabicShaping: (v) => set({ printerArabicShaping: v }),
      setPrinterTrimDecimals: (v) => set({ printerTrimDecimals: v }),
      setKdsEnabled: (v) => set({ kdsEnabled: v }),
      setKotPrintingEnabled: (v) => set({ kotPrintingEnabled: v }),
      setWhatsappEnabled: (v: boolean) => set({ whatsappEnabled: v }),
      setBillLanguagePolicy: (billLanguagePolicy) => set({ billLanguagePolicy }),
      setKotLanguagePolicy: (kotLanguagePolicy) => set({ kotLanguagePolicy }),
      hydrateReceiptSettings: (d) =>
        set(() => {
          const updates: Partial<PosSettingsState> = {};
          const showLogo = d.bill_show_logo ?? d.billShowLogo;
          if (showLogo !== undefined && showLogo !== null) {
            updates.billShowLogo = showLogo === true || showLogo === 'true';
          }
          const showName = d.bill_show_name ?? d.billShowName;
          if (showName !== undefined && showName !== null) {
            updates.billShowName = showName !== false && showName !== 'false';
          }
          const showAddress = d.bill_show_address ?? d.billShowAddress;
          if (showAddress !== undefined && showAddress !== null) {
            updates.billShowAddress = showAddress !== false && showAddress !== 'false';
          }
          const showPhone = d.bill_show_phone ?? d.billShowPhone;
          if (showPhone !== undefined && showPhone !== null) {
            updates.billShowPhone = showPhone !== false && showPhone !== 'false';
          }
          const showTaxId = d.bill_show_tax_id ?? d.billShowTaxId;
          if (showTaxId !== undefined && showTaxId !== null) {
            updates.billShowTaxId = showTaxId === true || showTaxId === 'true';
          }
          const showTaxBreakdown = d.bill_show_tax_breakdown ?? d.billShowTaxBreakdown;
          if (showTaxBreakdown !== undefined && showTaxBreakdown !== null) {
            updates.billShowTaxBreakdown =
              showTaxBreakdown !== false && showTaxBreakdown !== 'false';
          }
          const showCustName = d.bill_show_customer_name ?? d.billShowCustomerName;
          if (showCustName !== undefined && showCustName !== null) {
            updates.billShowCustomerName = showCustName !== false && showCustName !== 'false';
          }
          const showCustPhone = d.bill_show_customer_phone ?? d.billShowCustomerPhone;
          if (showCustPhone !== undefined && showCustPhone !== null) {
            updates.billShowCustomerPhone = showCustPhone !== false && showCustPhone !== 'false';
          }
          const showDeliveryPhone =
            d.bill_delivery_show_customer_phone_always ?? d.billDeliveryShowCustomerPhoneAlways;
          if (showDeliveryPhone !== undefined && showDeliveryPhone !== null) {
            updates.billDeliveryShowCustomerPhoneAlways =
              showDeliveryPhone !== false && showDeliveryPhone !== 'false';
          }
          const showTableNum = d.bill_show_table_number ?? d.billShowTableNumber;
          if (showTableNum !== undefined && showTableNum !== null) {
            updates.billShowTableNumber = showTableNum !== false && showTableNum !== 'false';
          }
          const showLargeOrderNum = d.bill_show_large_order_number ?? d.billShowLargeOrderNumber;
          if (showLargeOrderNum !== undefined && showLargeOrderNum !== null) {
            updates.billShowLargeOrderNumber =
              showLargeOrderNum !== false && showLargeOrderNum !== 'false';
          }
          const mergeItems = d.bill_merge_identical_items ?? d.billMergeIdenticalItems;
          if (mergeItems !== undefined && mergeItems !== null) {
            updates.billMergeIdenticalItems = mergeItems !== false && mergeItems !== 'false';
          }
          const showStaffName = d.bill_show_staff_name ?? d.billShowStaffName;
          if (showStaffName !== undefined && showStaffName !== null) {
            updates.billShowStaffName = showStaffName === true || showStaffName === 'true';
          }
          const kotStaffName = d.kot_show_staff_name ?? d.kotShowStaffName;
          if (kotStaffName !== undefined && kotStaffName !== null) {
            updates.kotShowStaffName = kotStaffName === true || kotStaffName === 'true';
          }
          if (d.kot_layout !== undefined && d.kot_layout !== null) {
            updates.kotLayout = normalizeKotLayout(d.kot_layout);
          }
          const logo = d.receipt_logo ?? d.receiptLogo;
          if (logo !== undefined) {
            updates.receiptLogo = logo || '';
          }
          const logoRaster = d.receipt_logo_raster ?? d.receiptLogoRaster;
          if (logoRaster !== undefined) {
            updates.receiptLogoRaster = logoRaster || '';
          }
          if (d.tax_registration_number !== undefined) {
            updates.billTaxRegistrationNumber = d.tax_registration_number || '';
          }
          if (d.business_address !== undefined) {
            updates.billAddress = d.business_address || '';
          }
          if (d.business_phone !== undefined) {
            updates.billPhone = d.business_phone || '';
          }
          if (d.bill_footer_message !== undefined) {
            updates.billFooterMessage = d.bill_footer_message || '';
          }
          const template = d.bill_template ?? d.billTemplate;
          if (template !== undefined && template !== null) {
            let templateId = String(template);
            let templateSource: 'core' | 'pack' | 'merchant' | null = d.billTemplateSource ?? null;
            if (templateId.trim().startsWith('{')) {
              try {
                const parsed = JSON.parse(templateId);
                if (parsed && typeof parsed.id === 'string') {
                  templateId = parsed.id;
                  if (
                    parsed.source === 'core' ||
                    parsed.source === 'pack' ||
                    parsed.source === 'merchant'
                  ) {
                    templateSource = parsed.source;
                  }
                }
              } catch {
                /* keep raw */
              }
            }
            updates.billTemplate = templateId;
            updates.billTemplateSource = templateSource ?? 'core';
          }
          const billingType = d.billing_type ?? d.billingType;
          if (billingType !== undefined && billingType !== null) {
            updates.billingType = billingType === 'prepaid' ? 'prepaid' : 'postpaid';
          }
          const serviceModel = d.service_model ?? d.serviceModel;
          if (serviceModel !== undefined && serviceModel !== null) {
            updates.serviceModel = normalizeServiceModel(serviceModel);
          }
          const tablesReq = d.tables_required ?? d.tablesRequired;
          if (tablesReq !== undefined && tablesReq !== null) {
            updates.tablesRequired =
              typeof tablesReq === 'boolean' ? tablesReq : tablesReq !== 'false';
          }
          if (d.pos_home_view !== undefined && d.pos_home_view !== null) {
            updates.posHomeView = normalizePosHomeView(d.pos_home_view);
          }
          if (d.pos_floor_layout !== undefined && d.pos_floor_layout !== null) {
            updates.posFloorLayout = normalizePosFloorLayout(d.pos_floor_layout);
          }
          const autoLock = d.auto_lock_minutes ?? d.autoLockMinutes;
          if (autoLock !== undefined && autoLock !== null) {
            updates.autoLockMinutes = normalizeAutoLockMinutesValue(autoLock);
          }
          return updates;
        }),
    }),
    {
      name: 'pos-settings',
      // Exclude backend-synced fields (WhatsApp, print policies, auto-lock) from persistence.
      partialize: (s) =>
        Object.fromEntries(
          Object.entries(s).filter(
            ([k]) =>
              k !== 'whatsappEnabled' &&
              k !== 'billLanguagePolicy' &&
              k !== 'kotLanguagePolicy' &&
              k !== 'autoLockMinutes',
          ),
        ) as PosSettingsState,
      // Migrates legacy store keys (GSTIN rename, removed A4/A5 paper sizes).
      version: 7,
      migrate: (persisted, version) => {
        const state = persisted as Record<string, unknown>;
        if (version < 1) {
          if ('billGstin' in state) {
            state.billTaxRegistrationNumber = state.billGstin;
            delete state.billGstin;
          }
          if ('billShowGstn' in state) {
            state.billShowTaxId = state.billShowGstn;
            delete state.billShowGstn;
          }
          delete state.includeGstOnBill;
        }
        if (version < 2) {
          if (state.webPrintSize === 'a4' || state.webPrintSize === 'a5') {
            state.webPrintSize = 'thermal58';
          }
        }
        if (version < 3) {
          if (!state.printerPaperSize && state.webPrintSize)
            state.printerPaperSize = state.webPrintSize;
          delete state.webPrintSize;
          state.billShowTaxBreakdown ??= true;
          state.billShowCustomerName ??= true;
          state.billShowCustomerPhone ??= true;
          state.billShowTableNumber ??= true;
        }
        if (version < 4) {
          // Added after v3, which a store already at v3 never runs, so the field
          // would stay undefined and the save would send nothing for it.
          state.billDeliveryShowCustomerPhoneAlways ??= true;
        }
        if (version < 5) {
          state.receiptLogo ??= '';
          state.receiptLogoRaster ??= '';
          state.billShowLogo ??= false;
        }
        if (version < 6) {
          state.billShowLargeOrderNumber ??= true;
        }
        if (version < 7) {
          state.billMergeIdenticalItems ??= true;
        }
        return state as unknown as PosSettingsState;
      },
    },
  ),
);
