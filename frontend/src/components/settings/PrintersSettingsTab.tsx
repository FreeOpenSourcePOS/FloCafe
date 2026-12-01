'use client';

import { useCallback, useEffect, useState } from 'react';
import {
  Printer,
  RefreshCw,
  Plus,
  ChevronDown,
  Wifi,
  Usb,
  CheckCircle2,
  TestTube2,
  Star,
  Settings,
  Trash2,
  AlertTriangle,
  Share2,
  FileText,
} from 'lucide-react';
import { useTranslations, type AppConfig } from 'use-intl';
import { Button } from '@/components/ui/button';
import { Ltr } from '@/components/layout/Ltr';
import { Toggle } from '@/components/settings/Toggle';
import { SettingsTabShell } from '@/components/settings/SettingsTabShell';
import { LanPrinterDiscovery } from '@/components/settings/LanPrinterDiscovery';
import { PrinterStatusBadge } from '@/components/settings/PrinterStatusBadge';
import { formatPrinterSettingsErrorMessage } from '@/lib/printer/warnings';
import { LANGUAGES, type Language } from '@/lib/i18n';
import {
  isTemplateCardSelected,
  type BillTemplateSelectionSource,
} from '@/lib/bill-template-picker';
import { type PaperSize, type BillTemplate } from '@/store/pos-settings';
import { usePrinterStore } from '@/hooks/usePrinter';
import { printerService } from '@/lib/printer/PrinterService';
import api from '@/lib/api';
import toast from 'react-hot-toast';
import type { PrinterTextSize } from '@print/text-size';

const SELECTABLE_LANGUAGES: Language[] = (Object.keys(LANGUAGES) as Language[]).filter(
  (lang) => LANGUAGES[lang].selectable,
);

export type HwPrinter = {
  id: string;
  name: string;
  connection_type: 'network' | 'usb' | 'webusb';
  ip_address?: string;
  port?: number;
  cash_drawer_pulse_enabled: number;
  paper_width: string;
  text_size?: PrinterTextSize;
  is_default: number;
  configured_profile_id?: string | null;
  profile_id?: string;
  profile_name?: string;
};

export type DetectedPrinter = {
  name: string;
  make: string;
  model: string;
  connectionType: 'usb' | 'network' | 'bluetooth';
  deviceUri: string;
  status: 'idle' | 'printing' | 'offline';
  isDefault: boolean;
  ipAddress?: string;
  port?: number;
  paperWidth?: string;
  profileId?: string;
  compatibility?: 'escpos_thermal' | 'escpos_impact' | 'driver_only';
};

export type PrinterForm = {
  name: string;
  connection_type: 'network' | 'usb' | 'webusb';
  ip_address: string;
  port: string;
  paper_width: string;
  text_size: PrinterTextSize;
  profile_id: string;
};

export type PrintingForm = {
  printerEnabled: boolean;
  printerPaperSize: PaperSize;
  cashDrawerPulseEnabled: boolean | undefined;
  cashDrawerPulseMethods: string[];
  printMethod: 'escpos' | 'browser';
  autoPrintKot: boolean;
  autoPrintBill: boolean;
  whatsappShareEnabled: boolean;
  printerUseUnicode: boolean;
  printerArabicShaping: boolean;
  printerTrimDecimals: boolean;
  receiptPrimaryLanguage: string;
  receiptSecondLanguage: string;
  zReportPrimaryLanguage: string;
  zReportSecondLanguage: string;
  kotLanguage: string;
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
};

export type BillTemplateForm = {
  billTemplate: BillTemplate;
  billTemplateSource: BillTemplateSelectionSource;
  billFooterMessage: string;
};

type SettingsKey = keyof AppConfig['Messages']['settings'];

export interface TemplateCard {
  id: BillTemplate;
  nameKey?: SettingsKey;
  displayName?: string;
  preview: string;
  source: 'core' | 'plugin' | 'merchant';
  selectionSource: BillTemplateSelectionSource;
  description?: string;
  originBadgeKey?:
    | 'billTemplateMerchantCreated'
    | 'billTemplateMerchantImported'
    | 'billTemplateMerchantCloned';
}

const SHIPPED_PROFILE_IDS = new Set([
  'escpos-impact-76',
  'epson-tm-series',
  'xprinter-xp-v320m-v330m',
  'generic-escpos-80',
  'generic-escpos-58',
]);

const emptyPrinterForm: PrinterForm = {
  name: '',
  connection_type: 'network',
  ip_address: '',
  port: '9100',
  paper_width: 'cols-42',
  text_size: 'normal',
  profile_id: '',
};

export interface PrintersSettingsTabProps {
  isActive: boolean;
  isAdmin?: boolean;
  canManagePrinters?: boolean;
  printingHydrated?: boolean;
  printingHydrationFailed?: boolean;
  hwPrinters: HwPrinter[];
  setHwPrinters: React.Dispatch<React.SetStateAction<HwPrinter[]>>;
  printingForm: PrintingForm;
  setPrintingForm: React.Dispatch<React.SetStateAction<PrintingForm>>;
  billForm: BillTemplateForm;
  setBillForm: React.Dispatch<React.SetStateAction<BillTemplateForm>>;
  billTemplateCards: TemplateCard[];
  onDesignInvoice?: () => void;
  kotPrintingEnabledSetting: boolean;
  saveKotPrintingEnabled: (enabled: boolean) => Promise<void>;
  savingKotPrintingEnabled: boolean;
  kdsEnabledSetting: boolean;
  pulseCustomMethods: string[];
  markHydrationTouched: (field: string) => void;
  onPersistPrintMethod?: (method: 'escpos' | 'browser') => void | Promise<void>;
  confirm: (
    message: string,
    options?: { title?: string; confirmLabel?: string; destructive?: boolean },
  ) => Promise<boolean>;
}

export function PrintersSettingsTab({
  isActive,
  isAdmin = true,
  canManagePrinters = true,
  printingHydrated = true,
  printingHydrationFailed = false,
  hwPrinters,
  setHwPrinters,
  printingForm,
  setPrintingForm,
  billForm,
  setBillForm,
  billTemplateCards,
  onDesignInvoice,
  kotPrintingEnabledSetting,
  saveKotPrintingEnabled,
  savingKotPrintingEnabled,
  kdsEnabledSetting,
  pulseCustomMethods,
  markHydrationTouched,
  onPersistPrintMethod,
  confirm,
}: PrintersSettingsTabProps) {
  const t = useTranslations('settings');
  const tCommon = useTranslations('common');
  const tAll = useTranslations();
  const { refreshHardwarePrinter, setPrintMethod } = usePrinterStore();
  const canEditPrintingOptions = canManagePrinters && printingHydrated && !printingHydrationFailed;

  const [printerForm, setPrinterForm] = useState<PrinterForm>(emptyPrinterForm);
  const [paperWidthTouched, setPaperWidthTouched] = useState(false);
  const [showPrinterForm, setShowPrinterForm] = useState(false);
  const [editingPrinterId, setEditingPrinterId] = useState<string | null>(null);
  const [savingPrinter, setSavingPrinter] = useState(false);
  const [testingPrinterId, setTestingPrinterId] = useState<string | null>(null);
  const [statusVersion, setStatusVersion] = useState(0);
  const [discoveryVersion, setDiscoveryVersion] = useState(0);
  const [editingProfileName, setEditingProfileName] = useState<string | null>(null);
  const [detectedPrinters, setDetectedPrinters] = useState<DetectedPrinter[]>([]);
  const [detectingPrinters, setDetectingPrinters] = useState(false);
  const [detectionSucceeded, setDetectionSucceeded] = useState(false);
  const [addingDetectedName, setAddingDetectedName] = useState<string | null>(null);
  const [installedPrintersOpen, setInstalledPrintersOpen] = useState(false);
  const [cashDrawerMethodsOpen, setCashDrawerMethodsOpen] = useState(false);

  const normalizePrinterWidthValue = (value?: string | null): string => {
    if (value === '58mm') return 'cols-32';
    if (value === '58mm-36') return 'cols-36';
    if (value === '80mm-42') return 'cols-42';
    if (value === '80mm') return 'cols-48';
    return /^cols-(32|36|40|42|44|48)$/.test(value || '') ? value! : 'cols-42';
  };

  const printWidthLabel = (value?: string | null): string => {
    const cols = normalizePrinterWidthValue(value).replace('cols-', '');
    return t('printColumnsShort', { cols });
  };

  const printerErrorMessage = (err: unknown, fallback: string, includePlainError = false): string =>
    formatPrinterSettingsErrorMessage(err, fallback, tAll, window.electronAPI?.platform, {
      includePlainError,
    });

  const fetchPrinters = async (signal?: AbortSignal) => {
    try {
      const res = await api.get('/printers', signal ? { signal } : undefined);
      if (signal?.aborted) return;
      setHwPrinters(res.data.printers || []);
      setStatusVersion((version) => version + 1);
    } catch {
      // ignore
    }
  };

  const fetchDetectedPrinters = useCallback(
    async (signal?: AbortSignal) => {
      if (!canManagePrinters) return;
      setDetectingPrinters(true);
      try {
        const res = await api.get('/printers/detect', signal ? { signal } : undefined);
        if (!signal?.aborted) {
          setDetectedPrinters(res.data.printers || []);
          setDetectionSucceeded(true);
        }
      } catch {
        if (!signal?.aborted) {
          setDetectedPrinters([]);
          setDetectionSucceeded(false);
        }
      } finally {
        if (!signal?.aborted) setDetectingPrinters(false);
      }
    },
    [canManagePrinters],
  );

  useEffect(() => {
    if (!isActive || !canManagePrinters) return;
    const controller = new AbortController();
    void Promise.resolve().then(() => fetchDetectedPrinters(controller.signal));
    return () => controller.abort();
  }, [canManagePrinters, fetchDetectedPrinters, isActive]);

  const quickAddDetected = async (
    p: Partial<DetectedPrinter> & Pick<DetectedPrinter, 'name' | 'connectionType'>,
  ): Promise<boolean> => {
    if (!canManagePrinters) return false;
    setAddingDetectedName(p.name);
    try {
      const payload: {
        name: string;
        model?: string;
        connection_type: 'network' | 'usb';
        paper_width?: string;
        profile_id?: string;
        ip_address?: string;
        port?: number;
      } = {
        name: p.name,
        connection_type: p.connectionType === 'network' ? 'network' : 'usb',
        ...(p.model ? { model: p.model } : {}),
        ...(p.paperWidth ? { paper_width: normalizePrinterWidthValue(p.paperWidth) } : {}),
      };
      if (p.profileId && SHIPPED_PROFILE_IDS.has(p.profileId)) {
        payload.profile_id = p.profileId;
      }
      if (p.connectionType === 'network') {
        payload.ip_address = p.ipAddress || '';
        payload.port = p.port || 9100;
      }
      await api.post('/printers', payload);
      toast.success(t('printerQuickAdded', { name: p.name }));
      fetchPrinters();
      refreshHardwarePrinter();
      return true;
    } catch {
      toast.error(t('printerAddFailed'));
      return false;
    } finally {
      setAddingDetectedName(null);
    }
  };

  const openAddPrinter = () => {
    if (!canManagePrinters) return;
    setPrinterForm(emptyPrinterForm);
    setPaperWidthTouched(false);
    setEditingProfileName(null);
    setEditingPrinterId(null);
    setShowPrinterForm(true);
  };

  const openEditPrinter = (p: HwPrinter) => {
    if (!canManagePrinters) return;
    setPrinterForm({
      name: p.name,
      connection_type: p.connection_type,
      ip_address: p.ip_address || '',
      port: String(p.port || 9100),
      paper_width: normalizePrinterWidthValue(p.paper_width),
      text_size: p.text_size ?? 'normal',
      profile_id: p.configured_profile_id || '',
    });
    setPaperWidthTouched(false);
    setEditingProfileName(p.profile_name || null);
    setEditingPrinterId(p.id);
    setShowPrinterForm(true);
  };

  const savePrinterHw = async () => {
    if (!canManagePrinters) return;
    if (!printerForm.name) {
      toast.error(t('printerNameRequired'));
      return;
    }
    setSavingPrinter(true);
    try {
      const payload = {
        name: printerForm.name,
        connection_type: printerForm.connection_type,
        ip_address: printerForm.connection_type === 'network' ? printerForm.ip_address : undefined,
        port: printerForm.connection_type === 'network' ? Number(printerForm.port) : undefined,
        paper_width:
          !editingPrinterId && !paperWidthTouched && !printerForm.profile_id
            ? undefined
            : printerForm.paper_width,
        text_size: printerForm.text_size,
        profile_id: printerForm.profile_id || null,
      };
      if (editingPrinterId) {
        await api.put(`/printers/${editingPrinterId}`, payload);
        toast.success(t('printerUpdated'));
      } else {
        await api.post('/printers', payload);
        toast.success(t('printerSaved'));
      }
      fetchPrinters();
      refreshHardwarePrinter();
      setShowPrinterForm(false);
    } catch (err) {
      toast.error(printerErrorMessage(err, t('printerSaveFailed')));
    } finally {
      setSavingPrinter(false);
    }
  };

  const deletePrinterHw = async (id: string) => {
    if (!canManagePrinters) return;
    if (
      !(await confirm(t('printerDeleteConfirm'), {
        destructive: true,
        confirmLabel: tCommon('delete'),
      }))
    )
      return;
    try {
      await api.delete(`/printers/${id}`);
      toast.success(t('printerDeleted'));
      fetchPrinters();
      refreshHardwarePrinter();
      setDiscoveryVersion((version) => version + 1);
    } catch (err) {
      toast.error(printerErrorMessage(err, t('printerDeleteFailed')));
    }
  };

  const setDefaultPrinter = async (id: string) => {
    if (!canManagePrinters) return;
    try {
      await api.post(`/printers/${id}/set-default`);
      toast.success(t('defaultPrinterSet'));
      fetchPrinters();
      refreshHardwarePrinter();
    } catch {
      toast.error(t('actionFailed'));
    }
  };

  const testPrinterHw = async (printer: HwPrinter) => {
    if (!canManagePrinters) return;
    setTestingPrinterId(printer.id);
    try {
      const response = await api.post<{ webusb?: boolean; bytes?: number[]; printerName?: string }>(
        `/printers/${printer.id}/test`,
      );
      if (response.data.webusb) {
        if (!Array.isArray(response.data.bytes) || !response.data.printerName) {
          throw new Error(t('webusbTestHint'));
        }
        await printerService.printToConfiguredDevice(
          Uint8Array.from(response.data.bytes),
          response.data.printerName,
        );
      }
      toast.success(t('testPrintSent'));
    } catch (err) {
      toast.error(printerErrorMessage(err, t('testPrintFailed'), true));
    } finally {
      setTestingPrinterId(null);
      setStatusVersion((version) => version + 1);
    }
  };

  return (
    <SettingsTabShell maxWidth="wide">
      <div className="space-y-6">
        <div
          data-setting-section="printers-hardware"
          className="bg-card rounded-xl border border-border p-6"
        >
          <div className="flex items-center justify-between mb-4">
            <div className="flex items-center gap-2">
              <Printer size={20} className="text-muted-foreground" />
              <h2 className="font-semibold text-foreground">{t('printers')}</h2>
            </div>
            {canManagePrinters && !showPrinterForm && (
              <div className="flex items-center gap-2">
                <button
                  onClick={() => {
                    void fetchDetectedPrinters();
                    setStatusVersion((version) => version + 1);
                    setDiscoveryVersion((version) => version + 1);
                  }}
                  disabled={detectingPrinters}
                  title={t('refreshList')}
                  className="flex items-center gap-2 px-3 py-2 text-sm border border-border text-muted-foreground rounded-lg hover:bg-muted font-medium disabled:opacity-50"
                >
                  <RefreshCw size={14} className={detectingPrinters ? 'animate-spin' : ''} />{' '}
                  {t('refresh')}
                </button>
                <button
                  onClick={openAddPrinter}
                  className="flex items-center gap-2 px-4 py-2 text-sm border border-border text-muted-foreground rounded-lg hover:bg-muted font-medium"
                >
                  <Plus size={14} /> {t('addPrinterManually')}
                </button>
              </div>
            )}
          </div>

          {canManagePrinters && !showPrinterForm && (
            <LanPrinterDiscovery
              enabled={isActive}
              refreshKey={discoveryVersion}
              onAdd={quickAddDetected}
            />
          )}

          {/* Detected (OS-installed) printers - one-click add */}
          {canManagePrinters && !showPrinterForm && (
            <div className="mb-5">
              <button
                type="button"
                onClick={() => setInstalledPrintersOpen((open) => !open)}
                className="flex w-full items-center justify-between gap-3 border-y border-border py-3 text-start"
                aria-expanded={installedPrintersOpen}
              >
                <span className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                  {t('installedOnThisComputer')} ({detectedPrinters.length})
                </span>
                <ChevronDown
                  size={16}
                  className={`text-muted-foreground transition-transform ${
                    installedPrintersOpen ? 'rotate-180' : ''
                  }`}
                />
              </button>
              {installedPrintersOpen &&
                (detectingPrinters && detectedPrinters.length === 0 ? (
                  <div className="py-6 text-center text-muted-foreground text-sm">
                    {t('scanningForPrinters')}
                  </div>
                ) : detectedPrinters.length === 0 ? (
                  <div className="mt-2 py-6 text-center text-muted-foreground text-sm border border-dashed border-border rounded-lg">
                    {t('noInstalledPrinters')}
                  </div>
                ) : (
                  <div className="mt-2 space-y-2">
                    {detectedPrinters.map((p) => {
                      const alreadyAdded = hwPrinters.some(
                        (h) => h.name.toLowerCase() === p.name.toLowerCase(),
                      );
                      const isAdding = addingDetectedName === p.name;
                      const isDriverOnly = p.compatibility === 'driver_only';
                      const isImpact = p.compatibility === 'escpos_impact';
                      const dotColor =
                        p.status === 'idle'
                          ? 'bg-green-500'
                          : p.status === 'printing'
                            ? 'bg-yellow-500'
                            : 'bg-gray-300 dark:bg-muted';
                      const statusLabel =
                        p.status === 'idle'
                          ? t('printerOnline')
                          : p.status === 'printing'
                            ? t('printerPrinting')
                            : t('printerOffline');
                      return (
                        <div
                          key={p.name}
                          className="flex items-center gap-3 rounded-xl border border-border p-3"
                        >
                          <div className="w-9 h-9 rounded-lg flex items-center justify-center bg-muted shrink-0">
                            {p.connectionType === 'network' ? (
                              <Wifi size={18} className="text-muted-foreground" />
                            ) : (
                              <Usb size={18} className="text-muted-foreground" />
                            )}
                          </div>
                          <div className="flex-1 min-w-0">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="font-medium text-foreground text-sm truncate">
                                {p.name}
                              </span>
                              <span className="flex items-center gap-1 text-[11px] text-muted-foreground">
                                <span className={`w-1.5 h-1.5 rounded-full ${dotColor}`} />
                                {statusLabel}
                              </span>
                              {isImpact && (
                                <span className="inline-flex items-center gap-1 rounded-full bg-blue-50 dark:bg-blue-950/40 px-2 py-0.5 text-[10px] font-medium text-blue-700 dark:text-blue-300">
                                  {t('printerCompatibilityImpact')}
                                </span>
                              )}
                              {isDriverOnly && (
                                <span className="inline-flex items-center gap-1 rounded-full bg-amber-100 dark:bg-amber-950/60 px-2 py-0.5 text-[10px] font-medium text-amber-800 dark:text-amber-300">
                                  <AlertTriangle size={11} />
                                  {t('printerCompatibilityDriverOnly')}
                                </span>
                              )}
                            </div>
                            <p className="text-xs text-muted-foreground mt-0.5 truncate">
                              {p.make !== 'Unknown' ? `${p.make} ${p.model}` : p.model}
                              {p.connectionType === 'network' && p.ipAddress ? (
                                <>
                                  {' · '}
                                  <Ltr>
                                    {p.ipAddress}
                                    {p.port ? ':' + p.port : ''}
                                  </Ltr>
                                </>
                              ) : (
                                ''
                              )}
                              {!isDriverOnly && p.paperWidth
                                ? ` · ${printWidthLabel(p.paperWidth)}`
                                : ''}
                              {!isDriverOnly && p.profileId
                                ? ` · ${t('printerSupportedProfile')}`
                                : ''}
                            </p>
                            {isDriverOnly && (
                              <p className="text-[11px] text-amber-700 dark:text-amber-300 mt-1">
                                {t('printerDriverOnlyWarning')}
                              </p>
                            )}
                          </div>
                          {isDriverOnly ? (
                            <button
                              type="button"
                              disabled={!canManagePrinters}
                              onClick={async () => {
                                if (!canManagePrinters) return;
                                markHydrationTouched('printMethod');
                                setPrintingForm((prev) => ({
                                  ...prev,
                                  printMethod: 'browser',
                                }));
                                setPrintMethod('browser');
                                await onPersistPrintMethod?.('browser');
                                toast.success(t('printerSwitchedToBrowserPrint'));
                              }}
                              className="px-3 py-1.5 text-xs border border-amber-300 dark:border-amber-700 bg-amber-50 dark:bg-amber-950/40 text-amber-800 dark:text-amber-200 rounded-lg hover:bg-amber-100 dark:hover:bg-amber-900/50 font-medium shrink-0"
                            >
                              {t('printerSwitchToBrowserPrint')}
                            </button>
                          ) : alreadyAdded ? (
                            <span className="text-xs text-muted-foreground px-3 py-1.5 flex items-center gap-1">
                              <CheckCircle2 size={14} className="text-green-500" />{' '}
                              {t('printerAdded')}
                            </span>
                          ) : (
                            <button
                              onClick={() => quickAddDetected(p)}
                              disabled={isAdding}
                              className="px-3 py-1.5 text-xs bg-brand text-white rounded-lg hover:opacity-90 disabled:opacity-50 font-medium flex items-center gap-1"
                            >
                              <Plus size={13} /> {isAdding ? t('printerAdding') : tCommon('add')}
                            </button>
                          )}
                        </div>
                      );
                    })}
                  </div>
                ))}
            </div>
          )}

          {/* Configured printer list */}
          {hwPrinters.length === 0 && !showPrinterForm && (
            <div className="py-6 text-center text-muted-foreground">
              <p className="text-sm">{t('noPrintersConfigured')}</p>
              <p className="text-xs mt-1">{t('printerHint')}</p>
            </div>
          )}

          {hwPrinters.length > 0 && !showPrinterForm && (
            <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground mb-2">
              {t('configuredPrinters')}
            </h3>
          )}
          <div className="space-y-3">
            {hwPrinters.map((p) => (
              <div
                key={p.id}
                className={`flex items-center gap-3 rounded-xl border p-4 ${
                  p.is_default ? 'border-brand bg-brand/5' : 'border-border'
                }`}
              >
                <div className="w-9 h-9 rounded-lg flex items-center justify-center bg-muted shrink-0">
                  {p.connection_type === 'network' ? (
                    <Wifi size={18} className="text-muted-foreground" />
                  ) : p.connection_type === 'webusb' ? (
                    <Usb size={18} className="text-blue-500" />
                  ) : (
                    <Usb size={18} className="text-muted-foreground" />
                  )}
                </div>
                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-2">
                    <span className="font-semibold text-foreground text-sm">{p.name}</span>
                    {p.is_default === 1 && (
                      <span className="text-[10px] bg-brand/10 text-brand px-2 py-0.5 rounded-full font-medium">
                        {t('defaultPrinter')}
                      </span>
                    )}
                    {canManagePrinters && (
                      <PrinterStatusBadge
                        printerId={p.id}
                        connectionType={p.connection_type}
                        enabled={isActive}
                        refreshKey={statusVersion}
                      />
                    )}
                  </div>
                  <p className="text-xs text-muted-foreground mt-0.5">
                    {p.connection_type === 'network' ? (
                      <Ltr>
                        {p.ip_address}:{p.port}
                      </Ltr>
                    ) : p.connection_type === 'usb' ? (
                      t('connectionUsb')
                    ) : (
                      t('browserWebusb')
                    )}
                    {' · '}
                    {printWidthLabel(p.paper_width)}
                    {p.profile_name ? ` · ${p.profile_name}` : ''}
                  </p>
                </div>
                {canManagePrinters && (
                  <div className="flex items-center gap-1 shrink-0">
                    <button
                      onClick={() => testPrinterHw(p)}
                      disabled={testingPrinterId === p.id}
                      title={t('testPrint')}
                      className="p-2 rounded-lg hover:bg-muted text-muted-foreground hover:text-foreground disabled:opacity-40"
                    >
                      <TestTube2 size={15} />
                    </button>
                    {p.is_default !== 1 && (
                      <button
                        onClick={() => setDefaultPrinter(p.id)}
                        title={t('setAsDefault')}
                        className="p-2 rounded-lg hover:bg-yellow-50 dark:hover:bg-yellow-950/40 text-muted-foreground hover:text-yellow-600 dark:hover:text-yellow-400"
                      >
                        <Star size={15} />
                      </button>
                    )}
                    <button
                      onClick={() => openEditPrinter(p)}
                      title={t('edit')}
                      className="p-2 rounded-lg hover:bg-muted text-muted-foreground hover:text-foreground"
                    >
                      <Settings size={15} />
                    </button>
                    <button
                      onClick={() => deletePrinterHw(p.id)}
                      title={t('delete')}
                      className="p-2 rounded-lg hover:bg-red-50 text-red-600 hover:text-red-700"
                    >
                      <Trash2 size={15} />
                    </button>
                  </div>
                )}
              </div>
            ))}
          </div>

          {/* Add / Edit form */}
          {canManagePrinters && showPrinterForm && (
            <div className="mt-5 pt-5 border-t border-border">
              <h3 className="font-semibold text-foreground text-sm mb-4">
                {editingPrinterId ? t('editPrinter') : t('addPrinter')}
              </h3>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs text-muted-foreground mb-1">
                    {t('printerName')}
                  </label>
                  <input
                    type="text"
                    value={printerForm.name}
                    onChange={(e) => setPrinterForm((p) => ({ ...p, name: e.target.value }))}
                    placeholder={t('printerNamePlaceholder')}
                    list="detected-printer-names"
                    className="w-full px-3 py-2 text-sm border border-border rounded-lg outline-none focus:ring-2 focus:ring-brand"
                  />
                  <datalist id="detected-printer-names">
                    {detectedPrinters.map((dp) => (
                      <option key={dp.name} value={dp.name} />
                    ))}
                  </datalist>
                  {printerForm.connection_type !== 'webusb' &&
                    printerForm.name.trim() &&
                    !detectingPrinters &&
                    detectionSucceeded &&
                    (printerForm.connection_type === 'usb' || detectedPrinters.length > 0) &&
                    !detectedPrinters.some((dp) => dp.name === printerForm.name) && (
                      <p className="mt-1 text-xs text-amber-600">
                        {t('printerNameMismatchWarning')}
                      </p>
                    )}
                </div>
                <div>
                  <label className="block text-xs text-muted-foreground mb-1">
                    {t('connectionType')}
                  </label>
                  <select
                    value={printerForm.connection_type}
                    onChange={(e) =>
                      setPrinterForm((p) => ({
                        ...p,
                        connection_type: e.target.value as HwPrinter['connection_type'],
                      }))
                    }
                    className="w-full px-3 py-2 text-sm border border-border rounded-lg outline-none focus:ring-2 focus:ring-brand"
                  >
                    <option value="network">{t('connectionNetwork')}</option>
                    <option value="usb">{t('connectionUsb')}</option>
                    <option value="webusb">{t('connectionWebusb')}</option>
                  </select>
                </div>

                {printerForm.connection_type === 'network' && (
                  <>
                    <div>
                      <label className="block text-xs text-muted-foreground mb-1">
                        {t('ipAddress')}
                      </label>
                      <input
                        type="text"
                        value={printerForm.ip_address}
                        onChange={(e) =>
                          setPrinterForm((p) => ({ ...p, ip_address: e.target.value }))
                        }
                        placeholder={t('ipAddressPlaceholder')}
                        className="w-full px-3 py-2 text-sm border border-border rounded-lg outline-none focus:ring-2 focus:ring-brand"
                        dir="ltr"
                      />
                    </div>
                    <div>
                      <label className="block text-xs text-muted-foreground mb-1">
                        {t('port')}
                      </label>
                      <input
                        type="number"
                        value={printerForm.port}
                        onChange={(e) => setPrinterForm((p) => ({ ...p, port: e.target.value }))}
                        placeholder={t('portPlaceholder')}
                        className="w-full px-3 py-2 text-sm border border-border rounded-lg outline-none focus:ring-2 focus:ring-brand"
                      />
                    </div>
                  </>
                )}

                {printerForm.connection_type === 'webusb' && (
                  <div className="md:col-span-2 bg-blue-50 dark:bg-blue-950/40 rounded-lg p-3 text-sm text-blue-700 dark:text-blue-300">
                    {t('webusbHint')}
                  </div>
                )}

                <div className="md:col-span-2">
                  <label className="block text-xs text-muted-foreground mb-1">
                    {t('printerProfile')}
                  </label>
                  <select
                    value={printerForm.profile_id}
                    onChange={(e) => {
                      const nextProfileId = e.target.value;
                      setPrinterForm((p) => ({
                        ...p,
                        profile_id: nextProfileId,
                        paper_width:
                          !paperWidthTouched && nextProfileId === 'escpos-impact-76'
                            ? 'cols-32'
                            : !paperWidthTouched && nextProfileId === 'generic-escpos-58'
                              ? 'cols-32'
                              : !paperWidthTouched &&
                                  (nextProfileId === 'epson-tm-series' ||
                                    nextProfileId === 'xprinter-xp-v320m-v330m')
                                ? 'cols-48'
                                : !paperWidthTouched && nextProfileId === 'generic-escpos-80'
                                  ? 'cols-42'
                                  : p.paper_width,
                      }));
                    }}
                    className="w-full px-3 py-2 text-sm border border-border rounded-lg outline-none focus:ring-2 focus:ring-brand"
                  >
                    <option value="">{t('printerProfileAuto')}</option>
                    {editingPrinterId &&
                      printerForm.profile_id &&
                      !SHIPPED_PROFILE_IDS.has(printerForm.profile_id) && (
                        <option value={printerForm.profile_id}>
                          {editingProfileName || printerForm.profile_id}
                        </option>
                      )}
                    <option value="escpos-impact-76">{t('printerProfileImpact76')}</option>
                    <option value="epson-tm-series">{t('printerProfileEpsonTm')}</option>
                    <option value="xprinter-xp-v320m-v330m">{t('printerProfileXprinter')}</option>
                    <option value="generic-escpos-80">{t('printerProfileGeneric80')}</option>
                    <option value="generic-escpos-58">{t('printerProfileGeneric58')}</option>
                  </select>
                  {printerForm.profile_id === 'escpos-impact-76' && (
                    <p className="mt-1 text-xs text-muted-foreground">
                      {t('printerProfileImpactHint')}
                    </p>
                  )}
                </div>

                <div>
                  <label className="block text-xs text-muted-foreground mb-1">
                    {t('paperWidth')}
                  </label>
                  <select
                    value={printerForm.paper_width}
                    onChange={(e) => {
                      setPaperWidthTouched(true);
                      setPrinterForm((p) => ({ ...p, paper_width: e.target.value }));
                    }}
                    className="w-full px-3 py-2 text-sm border border-border rounded-lg outline-none focus:ring-2 focus:ring-brand"
                  >
                    <option value="cols-32">{t('printColumns32')}</option>
                    <option value="cols-36">{t('printColumns36')}</option>
                    <option value="cols-40">{t('printColumns40')}</option>
                    <option value="cols-42">{t('printColumns42')}</option>
                    <option value="cols-44">{t('printColumns44')}</option>
                    <option value="cols-48">{t('printColumns48')}</option>
                  </select>
                </div>

                <div>
                  <label className="block text-xs text-muted-foreground mb-1">
                    {t('printerTextSize')}
                  </label>
                  <select
                    value={printerForm.text_size}
                    onChange={(e) =>
                      setPrinterForm((p) => ({
                        ...p,
                        text_size: e.target.value as PrinterTextSize,
                      }))
                    }
                    className="w-full px-3 py-2 text-sm border border-border rounded-lg outline-none focus:ring-2 focus:ring-brand"
                  >
                    <option value="normal">{t('printerTextSizeNormal')}</option>
                    <option value="large">{t('printerTextSizeLarge')}</option>
                    <option value="extra_large">{t('printerTextSizeExtraLarge')}</option>
                  </select>
                </div>
              </div>

              <div className="mt-4 flex gap-2">
                <button
                  onClick={savePrinterHw}
                  disabled={savingPrinter}
                  className="px-5 py-2 text-sm bg-brand text-white rounded-lg hover:opacity-90 disabled:opacity-50 font-medium"
                >
                  {savingPrinter
                    ? t('saving')
                    : editingPrinterId
                      ? tCommon('update')
                      : t('addPrinter')}
                </button>
                <button
                  onClick={() => setShowPrinterForm(false)}
                  className="px-5 py-2 text-sm border border-border text-muted-foreground rounded-lg hover:bg-muted font-medium"
                >
                  {t('cancel')}
                </button>
              </div>
            </div>
          )}
        </div>

        <div className="bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800/40 rounded-xl p-4 text-sm text-amber-800 dark:text-amber-300">
          <strong>{t('defaultPrinterTipTitle')}</strong> {t('defaultPrinterTipBody')}
        </div>

        {/* Print Options */}
        <div className="pt-4 border-t border-border">
          <h2 className="text-sm font-semibold uppercase tracking-wide text-muted-foreground">
            {t('tabPrinting')}
          </h2>
        </div>

        {printingHydrationFailed && (
          <div
            role="alert"
            data-testid="printing-hydration-error"
            className="flex items-start gap-2 rounded-xl border border-red-300 bg-red-50 p-4 text-sm text-red-800 dark:border-red-800/50 dark:bg-red-950/40 dark:text-red-200"
          >
            <AlertTriangle size={16} className="mt-0.5 shrink-0" />
            <span>{t('reloadFailed')}</span>
          </div>
        )}

        <div
          data-setting-section="printing-options"
          className="bg-card rounded-xl border border-border p-6"
        >
          <div className="flex items-center gap-2 mb-4">
            <Printer size={20} className="text-muted-foreground" />
            <h2 className="font-semibold text-foreground">{t('printing')}</h2>
          </div>
          <div className="space-y-4">
            <div className="flex items-center justify-between gap-4">
              <div className="flex-1 min-w-0">
                <p className="font-medium text-foreground">{t('enablePrinter')}</p>
                <p className="text-sm text-muted-foreground">{t('enablePrinterHint')}</p>
              </div>
              <Toggle
                value={printingForm.printerEnabled}
                label={t('enablePrinter')}
                disabled={!canEditPrintingOptions}
                onChange={(v) => {
                  if (!canEditPrintingOptions) return;
                  markHydrationTouched('printerEnabled');
                  setPrintingForm((p) => ({ ...p, printerEnabled: v }));
                }}
              />
            </div>
            <div
              data-setting-section="cash-drawer"
              className="border-t border-border pt-4 rounded-lg"
            >
              <div className="flex items-center justify-between gap-4">
                <div className="flex-1 min-w-0">
                  <p className="font-medium text-foreground">{t('sendPulseToCashDrawer')}</p>
                  <p className="text-sm text-muted-foreground">{t('sendPulseToCashDrawerHint')}</p>
                </div>
                <Toggle
                  value={!!printingForm.cashDrawerPulseEnabled}
                  label={t('sendPulseToCashDrawer')}
                  disabled={!canEditPrintingOptions}
                  onChange={(v) => {
                    if (!canEditPrintingOptions) return;
                    markHydrationTouched('cashDrawerPulseEnabled');
                    setPrintingForm((p) => ({ ...p, cashDrawerPulseEnabled: v }));
                  }}
                />
              </div>
              {printingForm.cashDrawerPulseEnabled && (
                <div className="mt-3 rounded-lg border border-border overflow-hidden">
                  <button
                    type="button"
                    onClick={() => setCashDrawerMethodsOpen((open) => !open)}
                    className="flex w-full items-center justify-between gap-3 px-3 py-2.5 text-start text-sm font-medium text-foreground hover:bg-muted"
                  >
                    <span>{t('cashDrawerPulsePaymentOptions')}</span>
                    <ChevronDown
                      size={16}
                      className={`text-muted-foreground transition-transform ${
                        cashDrawerMethodsOpen ? 'rotate-180' : ''
                      }`}
                    />
                  </button>
                  {cashDrawerMethodsOpen && (
                    <div className="border-t border-border bg-muted/30 px-3 py-2 space-y-2">
                      {(
                        [
                          ['cash', t('paymentMethodCash')],
                          ['card', t('paymentMethodCard')],
                          ...pulseCustomMethods.map((name): [string, string] => [name, name]),
                        ] as [string, string][]
                      ).map(([value, label]) => (
                        <label
                          key={value}
                          className="flex items-center gap-2 text-sm text-foreground"
                        >
                          <input
                            type="checkbox"
                            disabled={!canEditPrintingOptions}
                            checked={printingForm.cashDrawerPulseMethods.includes(value)}
                            onChange={(e) => {
                              if (!canEditPrintingOptions) return;
                              markHydrationTouched('cashDrawerPulseMethods');
                              setPrintingForm((p) => ({
                                ...p,
                                cashDrawerPulseMethods: e.target.checked
                                  ? [...p.cashDrawerPulseMethods, value]
                                  : p.cashDrawerPulseMethods.filter((method) => method !== value),
                              }));
                            }}
                            className="h-4 w-4 rounded border-border text-brand focus:ring-brand disabled:cursor-not-allowed"
                          />
                          {label}
                        </label>
                      ))}
                      <p className="pt-1 text-xs text-muted-foreground">
                        {t('cashDrawerPulsePaymentOptionsHint')}
                      </p>
                    </div>
                  )}
                </div>
              )}
            </div>
            <div>
              <p className="font-medium text-foreground mb-2">{t('printMethod')}</p>
              <select
                value={printingForm.printMethod}
                disabled={!canEditPrintingOptions}
                onChange={(e) => {
                  if (!canEditPrintingOptions) return;
                  markHydrationTouched('printMethod');
                  setPrintingForm((p) => ({
                    ...p,
                    printMethod: e.target.value as 'escpos' | 'browser',
                  }));
                }}
                className="w-full px-3 py-2 text-sm border border-border rounded-lg outline-none focus:ring-2 focus:ring-brand disabled:bg-muted disabled:cursor-not-allowed"
              >
                <option value="escpos">{t('printMethodEscpos')}</option>
                <option value="browser">{t('printMethodBrowser')}</option>
              </select>
              <p className="text-xs text-muted-foreground mt-1">
                {printingForm.printMethod === 'escpos'
                  ? t('printMethodEscposHint')
                  : t('printMethodBrowserHint')}
              </p>
            </div>
            <div
              data-setting-section="kot-printing"
              className="flex items-center justify-between gap-4 border-t border-border pt-4 rounded-lg"
            >
              <div className="flex-1 min-w-0">
                <p className="font-medium text-foreground">{t('kotPrintingEnabledToggle')}</p>
                <p className="text-sm text-muted-foreground">{t('kotPrintingEnabledToggleHint')}</p>
              </div>
              <Toggle
                value={kotPrintingEnabledSetting}
                label={t('kotPrintingEnabledToggle')}
                disabled={!isAdmin || savingKotPrintingEnabled}
                onChange={(v) => {
                  if (!isAdmin || savingKotPrintingEnabled) return;
                  void saveKotPrintingEnabled(v);
                }}
              />
            </div>
            <div
              className={`flex items-center justify-between gap-4 ${
                !kotPrintingEnabledSetting ? 'opacity-50' : ''
              }`}
            >
              <div className="flex-1 min-w-0">
                <p className="font-medium text-foreground">{t('autoPrintKot')}</p>
                <p className="text-sm text-muted-foreground">
                  {kotPrintingEnabledSetting
                    ? t('autoPrintKotHint')
                    : t('autoPrintKotDisabledHint')}
                </p>
              </div>
              <Toggle
                value={printingForm.autoPrintKot && kotPrintingEnabledSetting}
                label={t('autoPrintKot')}
                disabled={!canEditPrintingOptions || !kotPrintingEnabledSetting}
                onChange={(v) => {
                  if (!canEditPrintingOptions || !kotPrintingEnabledSetting) return;
                  markHydrationTouched('autoPrintKot');
                  setPrintingForm((p) => ({ ...p, autoPrintKot: v }));
                }}
              />
            </div>
            {!kdsEnabledSetting && !kotPrintingEnabledSetting && (
              <div className="flex items-start gap-2 p-3 bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800/40 rounded-lg">
                <AlertTriangle
                  size={16}
                  className="text-amber-600 dark:text-amber-300 shrink-0 mt-0.5"
                />
                <p className="text-xs text-amber-800 dark:text-amber-300">
                  {t('kitchenWorkflowBothOffNote')}
                </p>
              </div>
            )}
            <div className="flex items-center justify-between gap-4">
              <div className="flex-1 min-w-0">
                <p className="font-medium text-foreground">{t('autoPrintBill')}</p>
                <p className="text-sm text-muted-foreground">{t('autoPrintBillHint')}</p>
              </div>
              <Toggle
                value={printingForm.autoPrintBill}
                label={t('autoPrintBill')}
                disabled={!canEditPrintingOptions}
                onChange={(v) => {
                  if (!canEditPrintingOptions) return;
                  markHydrationTouched('autoPrintBill');
                  setPrintingForm((p) => ({ ...p, autoPrintBill: v }));
                }}
              />
            </div>
            <div className="flex items-center justify-between gap-4">
              <div className="flex-1 min-w-0">
                <p className="font-medium text-foreground">{t('printerUnicode')}</p>
                <p className="text-sm text-muted-foreground">{t('printerUnicodeHint')}</p>
              </div>
              <Toggle
                value={printingForm.printerUseUnicode}
                label={t('printerUnicode')}
                disabled={!canEditPrintingOptions}
                onChange={(v) => {
                  if (!canEditPrintingOptions) return;
                  markHydrationTouched('printerUseUnicode');
                  setPrintingForm((p) => ({ ...p, printerUseUnicode: v }));
                }}
              />
            </div>
            <div className="flex items-center justify-between gap-4">
              <div className="flex-1 min-w-0">
                <p className="font-medium text-foreground">{t('printerArabicShaping')}</p>
                <p className="text-sm text-muted-foreground">{t('printerArabicShapingHint')}</p>
              </div>
              <Toggle
                value={printingForm.printerArabicShaping}
                label={t('printerArabicShaping')}
                disabled={!canEditPrintingOptions}
                onChange={(v) => {
                  if (!canEditPrintingOptions) return;
                  markHydrationTouched('printerArabicShaping');
                  setPrintingForm((p) => ({ ...p, printerArabicShaping: v }));
                }}
              />
            </div>
            <div className="flex items-center justify-between gap-4">
              <div className="flex-1 min-w-0">
                <p className="font-medium text-foreground">{t('trimDecimals')}</p>
                <p className="text-sm text-muted-foreground">{t('trimDecimalsHint')}</p>
              </div>
              <Toggle
                value={printingForm.printerTrimDecimals}
                label={t('trimDecimals')}
                disabled={!canEditPrintingOptions}
                onChange={(v) => {
                  if (!canEditPrintingOptions) return;
                  markHydrationTouched('printerTrimDecimals');
                  setPrintingForm((p) => ({ ...p, printerTrimDecimals: v }));
                }}
              />
            </div>
            <div
              data-setting-section="receipt-languages"
              className="pt-4 border-t border-border rounded-lg"
            >
              <p className="font-medium text-foreground mb-1">{t('receiptLanguage')}</p>
              <p className="text-sm text-muted-foreground mb-3">{t('receiptLanguageHint')}</p>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-3">
                <div>
                  <label
                    htmlFor="receipt-primary-language"
                    className="block text-sm font-medium text-foreground mb-1"
                  >
                    {t('receiptLanguage')}
                  </label>
                  <select
                    id="receipt-primary-language"
                    value={printingForm.receiptPrimaryLanguage}
                    disabled={!canEditPrintingOptions}
                    onChange={(e) => {
                      if (!canEditPrintingOptions) return;
                      markHydrationTouched('receiptPrimaryLanguage');
                      setPrintingForm((p) => ({ ...p, receiptPrimaryLanguage: e.target.value }));
                    }}
                    className="block w-full rounded-md border-border shadow-sm focus:border-brand focus:ring-brand sm:text-sm px-3 py-2 border disabled:bg-muted disabled:cursor-not-allowed"
                  >
                    <option value="inherit">{t('sameAsStore')}</option>
                    {SELECTABLE_LANGUAGES.map((lang) => (
                      <option key={lang} value={lang}>
                        {LANGUAGES[lang].nativeName}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label
                    htmlFor="receipt-second-language"
                    className="block text-sm font-medium text-foreground mb-1"
                  >
                    {t('secondReceiptLanguage')}
                  </label>
                  <select
                    id="receipt-second-language"
                    value={printingForm.receiptSecondLanguage}
                    disabled={!canEditPrintingOptions}
                    onChange={(e) => {
                      if (!canEditPrintingOptions) return;
                      markHydrationTouched('receiptSecondLanguage');
                      setPrintingForm((p) => ({ ...p, receiptSecondLanguage: e.target.value }));
                    }}
                    className="block w-full rounded-md border-border shadow-sm focus:border-brand focus:ring-brand sm:text-sm px-3 py-2 border disabled:bg-muted disabled:cursor-not-allowed"
                  >
                    <option value="none">{t('secondLanguageNone')}</option>
                    {SELECTABLE_LANGUAGES.map((lang) => (
                      <option key={lang} value={lang}>
                        {LANGUAGES[lang].nativeName}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label
                    htmlFor="kot-language"
                    className="block text-sm font-medium text-foreground mb-1"
                  >
                    {t('kotPrintLanguage')}
                  </label>
                  <select
                    id="kot-language"
                    value={printingForm.kotLanguage}
                    disabled={!canEditPrintingOptions}
                    onChange={(e) => {
                      if (!canEditPrintingOptions) return;
                      markHydrationTouched('kotLanguage');
                      setPrintingForm((p) => ({ ...p, kotLanguage: e.target.value }));
                    }}
                    className="block w-full rounded-md border-border shadow-sm focus:border-brand focus:ring-brand sm:text-sm px-3 py-2 border disabled:bg-muted disabled:cursor-not-allowed"
                  >
                    <option value="inherit">{t('sameAsStore')}</option>
                    {SELECTABLE_LANGUAGES.map((lang) => (
                      <option key={lang} value={lang}>
                        {LANGUAGES[lang].nativeName}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label
                    htmlFor="z-report-primary-language"
                    className="block text-sm font-medium text-foreground mb-1"
                  >
                    {t('zReportLanguage')}
                  </label>
                  <select
                    id="z-report-primary-language"
                    value={printingForm.zReportPrimaryLanguage}
                    disabled={!canEditPrintingOptions}
                    onChange={(e) => {
                      if (!canEditPrintingOptions) return;
                      markHydrationTouched('zReportPrimaryLanguage');
                      setPrintingForm((p) => ({ ...p, zReportPrimaryLanguage: e.target.value }));
                    }}
                    className="block w-full rounded-md border-border shadow-sm focus:border-brand focus:ring-brand sm:text-sm px-3 py-2 border disabled:bg-muted disabled:cursor-not-allowed"
                  >
                    <option value="inherit">{t('sameAsStore')}</option>
                    {SELECTABLE_LANGUAGES.map((lang) => (
                      <option key={lang} value={lang}>
                        {LANGUAGES[lang].nativeName}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label
                    htmlFor="z-report-second-language"
                    className="block text-sm font-medium text-foreground mb-1"
                  >
                    {t('secondZReportLanguage')}
                  </label>
                  <select
                    id="z-report-second-language"
                    value={printingForm.zReportSecondLanguage}
                    disabled={!canEditPrintingOptions}
                    onChange={(e) => {
                      if (!canEditPrintingOptions) return;
                      markHydrationTouched('zReportSecondLanguage');
                      setPrintingForm((p) => ({ ...p, zReportSecondLanguage: e.target.value }));
                    }}
                    className="block w-full rounded-md border-border shadow-sm focus:border-brand focus:ring-brand sm:text-sm px-3 py-2 border disabled:bg-muted disabled:cursor-not-allowed"
                  >
                    <option value="none">{t('secondLanguageNone')}</option>
                    {SELECTABLE_LANGUAGES.map((lang) => (
                      <option key={lang} value={lang}>
                        {LANGUAGES[lang].nativeName}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
              <p className="text-xs text-muted-foreground mt-2">{t('kotPrintLanguageHint')}</p>
              <p className="text-xs text-muted-foreground mt-1">{t('zReportLanguageHint')}</p>
            </div>
            <div
              data-setting-section="bill-content"
              className="pt-4 border-t border-border rounded-lg"
            >
              <p className="font-medium text-foreground mb-1">{t('billContent')}</p>
              <p className="text-sm text-muted-foreground mb-3">{t('billContentHint')}</p>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-1">
                {(
                  [
                    { label: t('showLogo'), key: 'billShowLogo' as const },
                    { label: t('showRestaurantName'), key: 'billShowName' as const },
                    { label: t('showRestaurantAddress'), key: 'billShowAddress' as const },
                    { label: t('showRestaurantPhone'), key: 'billShowPhone' as const },
                    { label: t('showTaxId'), key: 'billShowTaxId' as const },
                    { label: t('showTaxBreakdown'), key: 'billShowTaxBreakdown' as const },
                    { label: t('showCustomerName'), key: 'billShowCustomerName' as const },
                    { label: t('showCustomerPhone'), key: 'billShowCustomerPhone' as const },
                    { label: t('showTableNumber'), key: 'billShowTableNumber' as const },
                    {
                      label: t('showLargeOrderNumber'),
                      hint: t('showLargeOrderNumberHint'),
                      key: 'billShowLargeOrderNumber' as const,
                    },
                  ] as const
                ).map((item) => (
                  <div
                    key={item.key}
                    className="flex min-h-11 items-center justify-between gap-3 py-1"
                  >
                    <span className="flex flex-col">
                      <span className="text-sm text-foreground">{item.label}</span>
                      {'hint' in item && item.hint ? (
                        <span className="text-xs text-muted-foreground">{item.hint}</span>
                      ) : null}
                    </span>
                    <Toggle
                      value={printingForm[item.key]}
                      label={item.label}
                      disabled={!canEditPrintingOptions}
                      onChange={(value) => {
                        if (!canEditPrintingOptions) return;
                        markHydrationTouched(item.key);
                        setPrintingForm((previous) => ({ ...previous, [item.key]: value }));
                      }}
                    />
                  </div>
                ))}

                {/* Unconditional: a merchant turning Customer Number off must
                    still see what the slip will do. Beside the toggle it contradicts. */}
                <div className="col-span-full mt-1 rounded-lg border border-amber-300 bg-amber-50 p-3 text-xs text-amber-900 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-200">
                  <div className="flex items-start gap-2">
                    <AlertTriangle size={14} className="shrink-0 mt-0.5" />
                    <span>{t('deliveryCustomerPhoneWarning')}</span>
                  </div>
                  <div className="mt-3 flex min-h-11 items-center justify-between gap-3">
                    <span className="flex flex-col">
                      <span className="font-medium">{t('deliveryShowCustomerPhoneAlways')}</span>
                      <span className="text-[11px] opacity-80">
                        {t('deliveryShowCustomerPhoneAlwaysHint')}
                      </span>
                    </span>
                    <Toggle
                      value={printingForm.billDeliveryShowCustomerPhoneAlways}
                      label={t('deliveryShowCustomerPhoneAlways')}
                      disabled={!canEditPrintingOptions}
                      onChange={(value) => {
                        if (!canEditPrintingOptions) return;
                        markHydrationTouched('billDeliveryShowCustomerPhoneAlways');
                        setPrintingForm((previous) => ({
                          ...previous,
                          billDeliveryShowCustomerPhoneAlways: value,
                        }));
                      }}
                    />
                  </div>
                </div>
              </div>
              <div className="mt-4 border-t border-border pt-4">
                <label
                  htmlFor="footer-message"
                  className="block text-sm font-medium text-foreground mb-1"
                >
                  {t('footerMessage')}
                </label>
                <textarea
                  id="footer-message"
                  rows={2}
                  disabled={!isAdmin}
                  placeholder={t('footerMessagePlaceholder')}
                  value={billForm.billFooterMessage}
                  onChange={(e) => {
                    if (!isAdmin) return;
                    markHydrationTouched('billFooterMessage');
                    setBillForm((p) => ({ ...p, billFooterMessage: e.target.value }));
                  }}
                  className="w-full px-3 py-2 text-sm border border-border rounded-lg outline-none focus:ring-2 focus:ring-brand resize-none disabled:bg-muted disabled:cursor-not-allowed"
                />
                <p className="text-xs text-muted-foreground mt-1">{t('footerMessageHint')}</p>
              </div>
            </div>
          </div>
        </div>

        <div
          data-setting-section="whatsapp-sharing"
          className="bg-card rounded-xl border border-border p-6"
        >
          <div className="flex items-center gap-2 mb-4">
            <Share2 size={20} className="text-muted-foreground" />
            <h2 className="font-semibold text-foreground">{t('whatsappSharing')}</h2>
          </div>
          <div className="flex items-center justify-between">
            <div>
              <p className="font-medium text-foreground">{t('enableWhatsappShare')}</p>
              <p className="text-sm text-muted-foreground">{t('enableWhatsappShareHint')}</p>
            </div>
            <Toggle
              value={printingForm.whatsappShareEnabled}
              label={t('enableWhatsappShare')}
              disabled={!canEditPrintingOptions}
              onChange={(v) => {
                if (!canEditPrintingOptions) return;
                markHydrationTouched('whatsappShareEnabled');
                setPrintingForm((p) => ({ ...p, whatsappShareEnabled: v }));
              }}
            />
          </div>
        </div>
      </div>

      <div className="space-y-6">
        <div
          data-setting-section="bill-template"
          className="bg-card rounded-xl border border-border p-6"
        >
          <div className="flex items-center gap-2 mb-4">
            <FileText size={20} className="text-muted-foreground" />
            <h2 className="font-semibold text-foreground">{t('billTemplate')}</h2>
            {onDesignInvoice && (
              <button
                type="button"
                className="ms-auto rounded-md border border-border px-3 py-1.5 text-sm font-medium hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
                onClick={onDesignInvoice}
              >
                {t('invoiceDesigner')}
              </button>
            )}
          </div>
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
            {billTemplateCards.map((card) => {
              const isSelected = isTemplateCardSelected(billForm, card);
              return (
                <button
                  key={card.id}
                  type="button"
                  disabled={!isAdmin}
                  onClick={() => {
                    if (!isAdmin) return;
                    markHydrationTouched('billTemplate');
                    markHydrationTouched('billTemplateSource');
                    setBillForm((p) => ({
                      ...p,
                      billTemplate: card.id,
                      billTemplateSource: card.selectionSource,
                    }));
                  }}
                  className={`text-start rounded-xl border-2 p-4 transition-all disabled:opacity-60 disabled:cursor-not-allowed ${
                    isSelected
                      ? 'border-brand bg-brand/5'
                      : 'border-border hover:border-gray-300 dark:border-border bg-card'
                  }`}
                >
                  <p className="font-semibold text-foreground mb-2 flex items-center gap-2">
                    <span className="flex-1">
                      {card.nameKey ? t(card.nameKey) : card.displayName}
                    </span>
                    {card.source === 'merchant' && card.originBadgeKey && (
                      <span className="shrink-0 rounded-full bg-brand/10 px-2 py-0.5 text-[10px] font-medium text-brand">
                        {t(card.originBadgeKey)}
                      </span>
                    )}
                  </p>
                  <pre className="font-mono text-[9px] leading-tight text-muted-foreground bg-muted p-2 rounded overflow-hidden mb-3 whitespace-pre">
                    {card.preview}
                  </pre>
                  <p className="text-xs text-muted-foreground">
                    {card.source === 'plugin' || card.source === 'merchant'
                      ? card.description
                      : card.id === 'classic'
                        ? t('billTemplateClassicDesc')
                        : t('billTemplateCompactDesc')}
                  </p>
                </button>
              );
            })}
          </div>
        </div>
      </div>
    </SettingsTabShell>
  );
}
