'use client';

import {
  useState,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useCallback,
  useSyncExternalStore,
} from 'react';
import dynamic from 'next/dynamic';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useAuthStore } from '@/store/auth';
import {
  ACTIONABLE_CLOUD_DELETION_STATUSES,
  notifyCloudAccountStatusChanged,
  useCloudAttentionStore,
} from '@/store/cloud-attention';
import {
  usePosSettingsStore,
  resolveSavedTablesRequired,
  type BillTemplate,
} from '@/store/pos-settings';
import { normalizePosFloorLayout, normalizePosHomeView } from '@/lib/pos-home-view';
import type {
  KotLanguagePolicy,
  PrimaryLanguageSelection,
  ReceiptLanguagePolicy,
} from '@print/types';
import { shouldAutoEnableBillShowLogo } from '@print/image-raster';
import { isValidInstagramUsername } from '@shared/instagram';
import {
  parseStoredKotLanguagePolicy,
  parseStoredReceiptLanguagePolicy,
} from '@/lib/print-language-policies';
import { usePrinterStore } from '@/hooks/usePrinter';
import { Settings, Lock, Search, X } from 'lucide-react';
import { Tabs, TabsContent } from '@/components/ui/tabs';
import { Button } from '@/components/ui/button';
import api from '@/lib/api';
import type { ProductAnalyticsLevel } from '@/components/analytics/ProductAnalyticsDialog';
import axios from 'axios';
import toast from 'react-hot-toast';
import { normalizeOptionalPhone } from '@/lib/phone';
import { useConfirm } from '@/hooks/use-confirm';
// Kept eager so the default Store Details tab renders without an extra chunk waterfall.
import {
  GeneralSettingsTab,
  type BusinessForm,
  type InvoiceResetPeriod,
  type OrderNumberForm,
} from '@/components/settings/GeneralSettingsTab';
import type {
  BillTemplateForm,
  HwPrinter,
  PrintingForm,
  TemplateCard,
} from '@/components/settings/PrintersSettingsTab';
import type {
  BackupInfo,
  GoogleDriveStatus,
  GoogleDriveDestination,
  GoogleDriveRemoteBackup,
  ImportPayload,
  MasterPinStatus,
  PinGate,
} from '@/components/settings/DatabaseSettingsTab';
import type { MoreApp } from '@/components/settings/AboutSettingsTab';
import type { CloudAccountData } from '@/components/settings/AccountSettingsTab';
import type { NetworkPairingInfo } from '@/components/settings/KdsSettingsTab';
import type {
  CategoryOption,
  KitchenStation,
  StaffOption,
} from '@/components/settings/KitchenStationsSettingsTab';
import type { RefundManagerWindow } from '@/components/settings/PosWorkflowSettingsTab';
import {
  SettingsSectionCard,
  SettingsSectionHeader,
} from '@/components/settings/SettingsSectionCard';
import { SettingsTabErrorBoundary } from '@/components/settings/SettingsTabErrorBoundary';
import { SettingsTabShell } from '@/components/settings/SettingsTabShell';
import { SettingsTabSkeleton } from '@/components/settings/SettingsTabSkeleton';
import type { HealthCheckReport } from '@/types/electron';
import { useTranslations } from 'use-intl';
import { tenantCan } from '@/lib/permissions';
import { searchSettingsCatalog, type SettingsSearchResult } from '@/lib/settings-search';
import { isDemoMode, subscribeDemoMode } from '@/lib/demo';
import { canUseOnboardingForTenant, getServerDemoMode } from '@/lib/onboarding';

const renderTabLoading = () => <SettingsTabSkeleton />;

const PaymentMethodsSettings = dynamic(
  () =>
    import('@/components/settings/PaymentMethodsSettings').then((m) => m.PaymentMethodsSettings),
  { ssr: false, loading: renderTabLoading },
);
const AppearanceSettingsTab = dynamic(() => import('@/components/settings/AppearanceSettingsTab'), {
  ssr: false,
  loading: renderTabLoading,
});
const TaxConfigurationPanel = dynamic(
  () => import('@/components/settings/TaxConfigurationPanel').then((m) => m.TaxConfigurationPanel),
  { ssr: false, loading: renderTabLoading },
);
const PosWorkflowSettingsTab = dynamic(
  () => import('@/components/settings/PosWorkflowSettingsTab'),
  { ssr: false, loading: renderTabLoading },
);
const KitchenStationsSettingsTab = dynamic(
  () => import('@/components/settings/KitchenStationsSettingsTab'),
  { ssr: false, loading: renderTabLoading },
);
const QrMenuSettingsTab = dynamic(
  () => import('@/components/settings/QrMenuSettingsTab').then((m) => m.QrMenuSettingsTab),
  { ssr: false, loading: renderTabLoading },
);
const CountersSettingsTab = dynamic(
  () => import('@/components/settings/CountersSettingsTab').then((m) => m.CountersSettingsTab),
  { ssr: false, loading: renderTabLoading },
);
const KdsSettingsTab = dynamic(() => import('@/components/settings/KdsSettingsTab'), {
  ssr: false,
  loading: renderTabLoading,
});
const ServerAppSettingsTab = dynamic(() => import('@/components/settings/ServerAppSettingsTab'), {
  ssr: false,
  loading: renderTabLoading,
});
const CustomersSettingsTab = dynamic(
  () => import('@/components/settings/CustomersSettingsTab').then((m) => m.CustomersSettingsTab),
  { ssr: false, loading: renderTabLoading },
);
const LoyaltySettingsTab = dynamic(() => import('@/components/settings/LoyaltySettingsTab'), {
  ssr: false,
  loading: renderTabLoading,
});
const DiscountsSettingsTab = dynamic(() => import('@/components/settings/DiscountsSettingsTab'), {
  ssr: false,
  loading: renderTabLoading,
});
const AccountSettingsTab = dynamic(() => import('@/components/settings/AccountSettingsTab'), {
  ssr: false,
  loading: renderTabLoading,
});
const PrivacySettingsTab = dynamic(() => import('@/components/settings/PrivacySettingsTab'), {
  ssr: false,
  loading: renderTabLoading,
});
const IntegrationsSettingsTab = dynamic(
  () => import('@/components/settings/IntegrationsSettingsTab'),
  { ssr: false, loading: renderTabLoading },
);
const OnlineOrderingSettingsTab = dynamic(
  () => import('@/components/settings/OnlineOrderingSettingsTab'),
  { ssr: false, loading: renderTabLoading },
);
const DemoSettingsTab = dynamic(() => import('@/components/settings/DemoSettingsTab'), {
  ssr: false,
  loading: renderTabLoading,
});
const AiSettingsTab = dynamic(() => import('@/components/settings/AiSettingsTab'), {
  ssr: false,
  loading: renderTabLoading,
});
const SoundsSettingsTab = dynamic(() => import('@/components/settings/SoundsSettingsTab'), {
  ssr: false,
  loading: renderTabLoading,
});
const PrintersSettingsTab = dynamic(
  () => import('@/components/settings/PrintersSettingsTab').then((m) => m.PrintersSettingsTab),
  { ssr: false, loading: renderTabLoading },
);
const DatabaseSettingsTab = dynamic(
  () => import('@/components/settings/DatabaseSettingsTab').then((m) => m.DatabaseSettingsTab),
  { ssr: false, loading: renderTabLoading },
);
const MobileAccessSettingsTab = dynamic(
  () => import('@/components/settings/MobileAccessSettingsTab'),
  { ssr: false, loading: renderTabLoading },
);
const AboutSettingsTab = dynamic(() => import('@/components/settings/AboutSettingsTab'), {
  ssr: false,
  loading: renderTabLoading,
});
const UpdatesSettingsTab = dynamic(() => import('@/components/settings/UpdatesSettingsTab'), {
  ssr: false,
  loading: renderTabLoading,
});
const WhatsAppEnableCard = dynamic(
  () => import('@/components/settings/WhatsAppEnableCard').then((m) => m.WhatsAppEnableCard),
  { ssr: false, loading: renderTabLoading },
);
const InvoiceDesigner = dynamic(
  () => import('@/components/settings/InvoiceDesigner').then((m) => m.InvoiceDesigner),
  { ssr: false },
);
const MasterPinPrompt = dynamic(
  () => import('@/components/settings/MasterPinPrompt').then((m) => m.MasterPinPrompt),
  { ssr: false },
);
const HealthCheckDialog = dynamic(
  () => import('@/components/settings/HealthCheckDialog').then((m) => m.HealthCheckDialog),
  { ssr: false },
);
const InitializeDatabaseDialog = dynamic(
  () =>
    import('@/components/settings/InitializeDatabaseDialog').then(
      (m) => m.InitializeDatabaseDialog,
    ),
  { ssr: false },
);
const CurrencyResetDialog = dynamic(
  () => import('@/components/settings/CurrencyResetDialog').then((m) => m.CurrencyResetDialog),
  { ssr: false },
);

const HIGHLIGHT_CLASSES = ['ring-2', 'ring-brand', 'ring-offset-2', 'transition-all'] as const;

const INITIAL_CLOUD_STATUS = {
  cloud_registration_status: 'unregistered',
  cloud_services_disabled_by_user: false,
  cloud_connected: false,
  cloud_last_heartbeat: null as string | null,
  cloud_last_error: null as string | null,
  cloud_deletion_status: '',
};

const GOOGLE_DRIVE_JOB_POLL_INTERVAL_MS = 500;
const GOOGLE_DRIVE_JOB_STATUS_RETRY_WINDOW_MS = 30_000;
// Must match RESTORE_CONFIRMATION in main/routes/database.ts.
const RESTORE_CONFIRMATION = 'RESTORE BACKUP';

function isRequestCancelled(error: unknown): boolean {
  return axios.isCancel(error);
}

async function fetchGoogleDriveJob(jobId: string) {
  const retryDeadline = Date.now() + GOOGLE_DRIVE_JOB_STATUS_RETRY_WINDOW_MS;
  while (true) {
    try {
      const response = await api.get(`/settings/google-drive/jobs/${encodeURIComponent(jobId)}`);
      return response.data?.job;
    } catch (error) {
      if (
        !axios.isAxiosError(error) ||
        error.response?.status !== 503 ||
        Date.now() >= retryDeadline
      )
        throw error;
      const delay = Math.min(
        GOOGLE_DRIVE_JOB_POLL_INTERVAL_MS,
        Math.max(0, retryDeadline - Date.now()),
      );
      await new Promise((resolve) => window.setTimeout(resolve, delay));
    }
  }
}

const CLASSIC_PREVIEW = `   STORE NAME
   Jane Doe
  +91 98765...
---------------
Invoice #: B-1
 1 Jan, 12:30pm
---------------
Item      Qty Amt
---------------
Burger      1   99
  + Sauce        9
---------------
Discount       -5
Subtotal      103
TOTAL         109
Cash          109
---------------
Points Earned  10
Pts Balance   210
---------------
  123 Main St
  Ph: 98765...`;

const COMPACT_PREVIEW = `  STORE NAME
-----------
Bill #1    12:30
-----------
Burger           99
  2 x 49.50
-----------
TOTAL            99
Cash             99
-----------
  Thank you!`;

const TEMPLATE_CARDS: TemplateCard[] = [
  {
    id: 'classic',
    nameKey: 'billTemplateClassicName',
    preview: CLASSIC_PREVIEW,
    source: 'core',
    selectionSource: 'core',
  },
  {
    id: 'compact',
    nameKey: 'billTemplateCompactName',
    preview: COMPACT_PREVIEW,
    source: 'core',
    selectionSource: 'core',
  },
];

// Bounded backoff for settings reads the server rate-limited. Long enough to ride out a
// shared per-IP read limit, short enough that a merchant does not notice the pause.
const THROTTLED_READ_RETRIES = 3;
const THROTTLED_READ_BACKOFF_MS = 300;

/** A tab fires its reads together, so a fixed delay would retry them all in lockstep
 * and collide again. Jitter spreads the batch, and the abort listener stops the timer
 * as soon as the merchant leaves the tab. */
function waitBeforeRetryRead(signal: AbortSignal, baseMs: number): Promise<void> {
  const delayMs = baseMs / 2 + Math.random() * (baseMs / 2);
  return new Promise<void>((resolve) => {
    const finish = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', finish);
      resolve();
    };
    const timer = setTimeout(finish, delayMs);
    signal.addEventListener('abort', finish, { once: true });
  });
}

// Sanitize prefix on load to alphanumeric characters so legacy values pass save validation.
function sanitizeStoredNumberPrefix(value: string | null | undefined): string {
  return (value ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');
}

function SettingsNavItem({
  label,
  value,
  active,
  onClick,
  indent,
  attention,
}: {
  label: string;
  value: string;
  active: string;
  onClick: (v: string) => void;
  indent?: boolean;
  attention?: boolean;
}) {
  const isActive = active === value;
  const attentionDescId = useId();
  return (
    <>
      <button
        onClick={() => onClick(value)}
        data-tour={`settings-tab-${value}`}
        aria-describedby={attention ? attentionDescId : undefined}
        className={[
          'flex items-center shrink-0 md:shrink w-auto md:w-full min-w-0 whitespace-nowrap md:whitespace-normal text-start text-sm rounded-md py-1.5 transition-colors',
          indent ? 'ps-5 pe-2 border-s-2 ms-1 text-xs md:ms-0' : 'px-3',
          isActive
            ? 'bg-brand/10 text-brand font-semibold' + (indent ? ' border-brand' : '')
            : 'text-muted-foreground hover:bg-muted hover:text-foreground' +
              (indent ? ' border-transparent' : ''),
        ].join(' ')}
      >
        <span className="min-w-0 truncate">{label}</span>
        {attention && (
          <span
            data-testid={`settings-nav-attention-${value}`}
            aria-hidden="true"
            className="ms-1.5 md:ms-auto shrink-0 rounded-full bg-red-500 px-1.5 py-0.5 text-[10px] font-bold leading-none text-white"
          >
            1
          </span>
        )}
      </button>
      {attention && (
        <span id={attentionDescId} className="sr-only">
          Action required
        </span>
      )}
    </>
  );
}

export default function SettingsPage() {
  const router = useRouter();
  const { currentTenant, user, updateCurrentTenant } = useAuthStore();
  const posSettings = usePosSettingsStore();
  const whatsappEnabled = posSettings.whatsappEnabled;
  const { printMethod, setPrintMethod } = usePrinterStore();
  const t = useTranslations('settings');
  const tPos = useTranslations('pos');
  const tAnalytics = useTranslations('productAnalytics');
  const tCommon = useTranslations('common');
  const tRestore = useTranslations('restore');
  const tUpdate = useTranslations('update');
  const tWhatsappSettings = useTranslations('whatsapp.settings');
  const tCustomerDisplay = useTranslations('customerDisplay');
  const tSecureNetwork = useTranslations('secureNetwork');
  const tConnect = useTranslations('connect');
  const tTax = useTranslations('tax');
  const tQrMenu = useTranslations('qrMenu');
  const tAi = useTranslations('ai');
  const tOnboarding = useTranslations('onboarding');
  const demoMode = useSyncExternalStore(subscribeDemoMode, isDemoMode, getServerDemoMode);
  const canViewOnboarding = canUseOnboardingForTenant(currentTenant, demoMode);
  const isAdmin = tenantCan(currentTenant, 'settings.manage');
  const isOwner = tenantCan(currentTenant, 'cloud.account.manage');
  const canManageRefundPolicy = currentTenant?.role === 'owner' && isAdmin;
  const canManageCounters = currentTenant?.role === 'owner' && isAdmin;
  const canManageDatabase = tenantCan(currentTenant, 'database.manage');
  const canManageDemoMode = tenantCan(currentTenant, 'demo-mode.manage');
  const canManageAi = tenantCan(currentTenant, 'ai.manage');
  const canManageIntegrations = tenantCan(currentTenant, 'integrations.manage');
  const canManageTaxPacks = tenantCan(currentTenant, 'tax-packs.manage');
  const canManageTaxConfiguration = tenantCan(currentTenant, 'tax-configuration.manage');
  const canViewTaxConfiguration = tenantCan(currentTenant, 'tax-packs.view-test');
  const canManageMobileAccess = tenantCan(currentTenant, 'mobile-access.manage');
  const canManageCloud = tenantCan(currentTenant, 'cloud.manage');
  const canManageGoogleDrive = tenantCan(currentTenant, 'google-drive.manage');
  const canManageDropbox = tenantCan(currentTenant, 'dropbox.manage');
  const canManageCatalog = tenantCan(currentTenant, 'catalog.manage');
  const canImportCustomers = tenantCan(currentTenant, 'customers.create');
  const canManageQrMenu = canManageCatalog || canManageGoogleDrive;
  const canManageOnlineOrdering = tenantCan(currentTenant, 'settings.manage');
  const canManagePrinters = tenantCan(currentTenant, 'printers.manage');
  const canManagePaymentMethods = tenantCan(currentTenant, 'payment-methods.manage');
  const canManageKitchenStations = tenantCan(currentTenant, 'kitchen.stations.manage');
  const canManageKdsView = isAdmin || tenantCan(currentTenant, 'kitchen.use');
  const canManageWhatsapp = tenantCan(currentTenant, 'whatsapp.manage');
  const canUseWhatsapp = tenantCan(currentTenant, 'whatsapp.use');
  const cloudAttentionTenantId = useCloudAttentionStore((s) => s.tenantId);
  const storeEmailNeedsAttention = useCloudAttentionStore((s) => s.emailNeedsAttention);
  const storeDeletionNeedsAttention = useCloudAttentionStore((s) => s.deletionNeedsAttention);
  const syncCloudAttentionAccount = useCloudAttentionStore((s) => s.syncAccount);
  const syncCloudAttentionStatus = useCloudAttentionStore((s) => s.syncCloudStatus);
  const hasStoreAttentionForTenant =
    currentTenant?.id != null && cloudAttentionTenantId === currentTenant.id;
  const { confirm, ConfirmDialog } = useConfirm();

  const [loyaltyEnabled, setLoyaltyEnabled] = useState(false);
  const [savedLoyaltyEnabled, setSavedLoyaltyEnabled] = useState(false);
  const [globalCashbackPercent, setGlobalCashbackPercent] = useState('0');
  const [savedGlobalCashbackPercent, setSavedGlobalCashbackPercent] = useState('0');
  const loyaltyFormRef = useRef({ loyaltyEnabled, globalCashbackPercent });
  const [globalRateCandidates, setGlobalRateCandidates] = useState(0);
  const [applyingGlobalRate, setApplyingGlobalRate] = useState(false);
  const [savingLoyalty, setSavingLoyalty] = useState(false);

  // Discount settings
  const normalizeDiscountPercentage = (value: unknown) =>
    Math.min(100, Math.max(1, Number(value) || 25));
  const normalizeDiscountAmount = (value: unknown) =>
    Math.min(999999, Math.max(0, Number(value) || 0));
  const [discountMaxPct, setDiscountMaxPct] = useState(25);
  const [savedDiscountMaxPct, setSavedDiscountMaxPct] = useState(25);
  const [discountMaxAmount, setDiscountMaxAmount] = useState(0);
  const [savedDiscountMaxAmount, setSavedDiscountMaxAmount] = useState(0);
  const [discountMode, setDiscountMode] = useState('percentage');
  const [savedDiscountMode, setSavedDiscountMode] = useState('percentage');
  const [discountRequiresApproval, setDiscountRequiresApproval] = useState(false);
  const [savedDiscountRequiresApproval, setSavedDiscountRequiresApproval] = useState(false);
  const discountFormRef = useRef({
    discountMaxPct,
    discountMaxAmount,
    discountMode,
    discountRequiresApproval,
  });
  const [savingDiscount, setSavingDiscount] = useState(false);

  const searchParams = useSearchParams();
  const requestedTabParam = searchParams?.get('tab') || 'store';
  const requestedTab =
    requestedTabParam === 'general' || requestedTabParam === 'orderflow'
      ? 'store'
      : requestedTabParam === 'printers'
        ? 'receipts-printers'
        : requestedTabParam;
  const requestedAction = searchParams?.get('action');
  const requestedSection = searchParams?.get('section');
  const requestedFallbackSection = searchParams?.get('fallback') || undefined;
  // Deep-link query param state for active tab and database actions.
  const initialTab = requestedTab === 'ai' && !canManageAi ? 'store' : requestedTab;
  const [activeTab, setActiveTab] = useState(initialTab);
  // Keep PrintersSettingsTab mounted after first visit so in-progress printer drafts survive tab switches.
  const [printersTabVisited, setPrintersTabVisited] = useState(
    () => initialTab === 'receipts-printers',
  );
  const activeTabRef = useRef(activeTab);
  const currentTenantIdRef = useRef<number | null>(currentTenant?.id ?? null);
  const hydrationTouchVersions = useRef(new Map<string, number>());
  const pendingLogoAutoEnableRef = useRef(false);
  const logoVisibilityOverriddenRef = useRef(false);
  const pendingKitchenSaves = useRef(
    new Map<'kdsEnabled' | 'kotPrintingEnabled' | 'requireKitchenDelivered', number>(),
  );
  const confirmedKitchenVersions = useRef(
    new Map<'kdsEnabled' | 'kotPrintingEnabled' | 'requireKitchenDelivered', number>(),
  );
  const failedKitchenSaveVersions = useRef(
    new Map<'kdsEnabled' | 'kotPrintingEnabled' | 'requireKitchenDelivered', number>(),
  );
  const confirmedKitchenSettings = useRef<{
    tenantId: number | null;
    kdsEnabled?: boolean;
    kotPrintingEnabled?: boolean;
    requireKitchenDelivered?: boolean;
  }>({ tenantId: currentTenant?.id ?? null });
  const getActiveTenantId = () =>
    typeof useAuthStore.getState === 'function'
      ? (useAuthStore.getState()?.currentTenant?.id ?? null)
      : currentTenantIdRef.current;
  const isOwnerForTenant = (tenantId: number | null) => {
    if (tenantId === null) return false;
    if (typeof useAuthStore.getState === 'function') {
      const activeTenant = useAuthStore.getState()?.currentTenant;
      return activeTenant?.id === tenantId && tenantCan(activeTenant, 'cloud.account.manage');
    }
    return currentTenantIdRef.current === tenantId && isOwner;
  };
  const syncTenantTracking = (tenantId: number | null) => {
    if (currentTenantIdRef.current !== tenantId) {
      currentTenantIdRef.current = tenantId;
      hydrationTouchVersions.current.clear();
      pendingLogoAutoEnableRef.current = false;
      logoVisibilityOverriddenRef.current = false;
      pendingKitchenSaves.current.clear();
      confirmedKitchenVersions.current.clear();
      failedKitchenSaveVersions.current.clear();
      confirmedKitchenSettings.current = { tenantId };
      printingHydratedRef.current = false;
      printingHydrationTenant.current = null;
      setPrintingHydrated(false);
      setPrintingHydrationFailed(false);
      setZReportLanguagePolicyLoaded(false);
      setRefundPolicyHydrated(false);
      loadedSettingsTabs.current.clear();
      cloudHydrationTenant.current = tenantId;
      cloudHydrationGeneration.current += 1;
      cloudHydrated.current = false;
      cloudHydrationSucceeded.current = false;
      cloudHydrationPromise.current = null;
      cloudRegistrationStatus.current = 'unregistered';
      setCloudAccount(null);
      setCloudAccountLoadFailed(false);
      cloudAccountRequestGeneration.current += 1;
      setCloudStatus(INITIAL_CLOUD_STATUS);
      setCloudPrivacyHydrated(false);
    }
  };
  const markHydrationTouched = (field: string) => {
    if (field === 'billShowLogo' && pendingLogoAutoEnableRef.current) {
      logoVisibilityOverriddenRef.current = true;
    }
    const nextVersion = (hydrationTouchVersions.current.get(field) || 0) + 1;
    hydrationTouchVersions.current.set(field, nextVersion);
    return nextVersion;
  };
  const loadedSettingsTabs = useRef(new Set<string>());
  const settingsTabLoadPromises = useRef(new Map<string, Promise<void>>());
  const settingsTabLoadControllers = useRef(new Map<string, AbortController>());
  const mobileAccessRequestGeneration = useRef(0);
  const mobileAccessRequestController = useRef<AbortController | null>(null);
  const businessHydrationPromise = useRef<Promise<void> | null>(null);
  const businessHydrationTenant = useRef<number | null>(null);
  const businessHydrated = useRef(false);
  const cloudHydrationPromise = useRef<Promise<void> | null>(null);
  const cloudHydrationTenant = useRef<number | null>(null);
  const cloudHydrationGeneration = useRef(0);
  const cloudHydrated = useRef(false);
  const cloudHydrationSucceeded = useRef(false);
  const cloudRegistrationStatus = useRef('unregistered');
  const healthCheckLoaded = useRef<string | null>(null);
  const [masterPinStatus, setMasterPinStatus] = useState<MasterPinStatus>({
    available: false,
    isSet: false,
    schemaVersion: null,
  });
  const [healthCheckOpen, setHealthCheckOpen] = useState(
    () => canManageDatabase && searchParams?.get('action') === 'health-check',
  );
  const [healthReport, setHealthReport] = useState<HealthCheckReport | null>(null);
  const [applyingFixes, setApplyingFixes] = useState(false);
  const [initializeDbOpen, setInitializeDbOpen] = useState(
    () => canManageDatabase && searchParams?.get('action') === 'initialize-db',
  );
  const [currencyResetTarget, setCurrencyResetTarget] = useState('');
  const [shakeSaveBar, setShakeSaveBar] = useState(false);
  const [savingAllSettings, setSavingAllSettings] = useState(false);
  const [saveAllHydrationRun, setSaveAllHydrationRun] = useState(0);
  const savingAllSettingsInFlight = useRef(false);

  // Sync active settings tab when query string changes while mounted.
  useEffect(() => {
    // Diagnostics moved to the Support hub, so an old link lands there instead
    // of on a tab Settings no longer has.
    if (requestedTab === 'diagnostics') {
      router.replace('/support?tab=diagnostics');
      return;
    }
    const nextTab = requestedTab === 'ai' && !canManageAi ? 'store' : requestedTab;
    // This is navigation state arriving from Next.js, not an async data effect.
    // oxlint-disable-next-line react-hooks/set-state-in-effect
    setActiveTab(nextTab);
    if (nextTab === 'receipts-printers') {
      setPrintersTabVisited(true);
    }
  }, [requestedTab, router, canManageAi]);

  const handleSettingsTabChange = (value: string) => {
    setPendingHighlightSection(null);
    setActiveTab(value);
    if (value === 'receipts-printers') {
      setPrintersTabVisited(true);
    }
    const nextParams = new URLSearchParams(searchParams?.toString());
    nextParams.delete('section');
    nextParams.delete('fallback');
    if (value === 'store') {
      nextParams.delete('tab');
    } else {
      nextParams.set('tab', value);
    }
    const query = nextParams.toString();
    router.replace(query ? `/settings?${query}` : '/settings');
  };

  const [searchQuery, setSearchQuery] = useState('');
  const [searchOpen, setSearchOpen] = useState(false);
  const [selectedSearchIndex, setSelectedSearchIndex] = useState(0);
  const [pendingHighlightSection, setPendingHighlightSection] = useState<{
    id: string;
    fallbackId?: string;
    tab: string;
  } | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const searchContainerRef = useRef<HTMLDivElement | null>(null);
  const searchListboxRef = useRef<HTMLDivElement | null>(null);
  const shouldScrollSearchOptionRef = useRef(false);
  const highlightTimeoutRef = useRef<number | null>(null);
  const highlightedElementRef = useRef<HTMLElement | null>(null);

  const searchResults = searchQuery.trim()
    ? searchSettingsCatalog(
        searchQuery,
        {
          settings: t,
          pos: tPos,
          customerDisplay: tCustomerDisplay,
          secureNetwork: tSecureNetwork,
          connect: tConnect,
          tax: tTax,
          qrMenu: tQrMenu,
          update: tUpdate,
          productAnalytics: tAnalytics,
          ai: tAi,
          onboarding: tOnboarding,
        },
        {
          isAdmin,
          isOwner,
          canViewTaxConfiguration,
          canManageQrMenu,
          canManageMobileAccess,
          canManageDatabase,
          canImportCustomers,
          canManageIntegrations,
          canManageAi,
          canViewOnboarding,
        },
      )
    : [];
  const activeSearchIndex =
    searchResults.length > 0 ? Math.min(selectedSearchIndex, searchResults.length - 1) : 0;
  const activeSearchOptionId =
    searchQuery.trim() && searchOpen && searchResults[activeSearchIndex]
      ? `settings-search-option-${searchResults[activeSearchIndex].id}`
      : undefined;

  const handleSelectSearchResult = (result: SettingsSearchResult) => {
    handleSettingsTabChange(result.tab);
    setSearchQuery('');
    setSearchOpen(false);
    setSelectedSearchIndex(0);
    setPendingHighlightSection({
      id: result.id,
      fallbackId: result.entry.fallbackSectionId,
      tab: result.tab,
    });
  };

  useEffect(() => {
    if (!shouldScrollSearchOptionRef.current || !activeSearchOptionId) return;
    shouldScrollSearchOptionRef.current = false;
    const listbox = searchListboxRef.current;
    if (!listbox) return;
    const optionEl = document.getElementById(activeSearchOptionId);
    if (!optionEl || !listbox.contains(optionEl)) return;
    const listboxRect = listbox.getBoundingClientRect();
    const optionRect = optionEl.getBoundingClientRect();
    if (optionRect.bottom > listboxRect.bottom) {
      listbox.scrollTop += optionRect.bottom - listboxRect.bottom;
    } else if (optionRect.top < listboxRect.top) {
      listbox.scrollTop -= listboxRect.top - optionRect.top;
    }
  }, [activeSearchOptionId]);

  useEffect(() => {
    const handleGlobalKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return;
      const isCmdOrCtrlK =
        (event.metaKey || event.ctrlKey) && !event.altKey && event.key.toLowerCase() === 'k';
      const isSlash = !event.metaKey && !event.ctrlKey && !event.altKey && event.key === '/';

      if (!isCmdOrCtrlK && !isSlash) return;

      const activeEl = document.activeElement as HTMLElement | null;
      const tagName = activeEl?.tagName;
      const isEditable =
        tagName === 'INPUT' ||
        tagName === 'TEXTAREA' ||
        tagName === 'SELECT' ||
        Boolean(activeEl?.isContentEditable);

      if (isSlash && isEditable) return;
      if (
        document.querySelector(
          '[role="dialog"]:not([aria-hidden="true"]), [role="alertdialog"]:not([aria-hidden="true"])',
        )
      )
        return;

      event.preventDefault();
      searchInputRef.current?.focus();
      searchInputRef.current?.select();
      setSearchOpen(true);
    };

    const handlePointerDownOutside = (event: MouseEvent) => {
      if (
        searchContainerRef.current &&
        !searchContainerRef.current.contains(event.target as Node)
      ) {
        setSearchOpen(false);
      }
    };

    window.addEventListener('keydown', handleGlobalKeyDown);
    document.addEventListener('mousedown', handlePointerDownOutside);
    return () => {
      window.removeEventListener('keydown', handleGlobalKeyDown);
      document.removeEventListener('mousedown', handlePointerDownOutside);
    };
  }, []);

  useEffect(() => {
    return () => {
      if (highlightTimeoutRef.current !== null) {
        window.clearTimeout(highlightTimeoutRef.current);
      }
      if (highlightedElementRef.current) {
        highlightedElementRef.current.classList.remove(...HIGHLIGHT_CLASSES);
        highlightedElementRef.current.removeAttribute('data-setting-highlighted');
      }
    };
  }, []);

  useEffect(() => {
    if (!requestedSection || requestedTab === 'diagnostics') return;
    const targetTab = requestedTab === 'ai' && !canManageAi ? 'store' : requestedTab;
    // Deep-link section highlight arrives from Next.js navigation query params.
    // oxlint-disable-next-line react-hooks/set-state-in-effect
    setPendingHighlightSection({
      id: requestedSection,
      fallbackId: requestedFallbackSection,
      tab: targetTab,
    });
    const nextParams = new URLSearchParams(searchParams?.toString());
    nextParams.delete('section');
    nextParams.delete('fallback');
    const query = nextParams.toString();
    router.replace(query ? `/settings?${query}` : '/settings');
  }, [requestedSection, requestedFallbackSection, requestedTab, canManageAi, searchParams, router]);

  useEffect(() => {
    if (!pendingHighlightSection || activeTab !== pendingHighlightSection.tab) return;

    let cancelled = false;
    let attempts = 0;
    let lazyWaitTicks = 0;
    const LAZY_HIGHLIGHT_MAX_WAIT_TICKS = 600;
    let retryTimer: number | null = null;

    const findVisibleSection = (id: string): HTMLElement | null => {
      const nodes = document.querySelectorAll<HTMLElement>('[data-setting-section]');
      for (const node of Array.from(nodes)) {
        if (node.getAttribute('data-setting-section') === id && !node.closest('[hidden]')) {
          return node;
        }
      }
      return null;
    };

    const clearPreviousHighlight = () => {
      if (highlightTimeoutRef.current !== null) {
        window.clearTimeout(highlightTimeoutRef.current);
        highlightTimeoutRef.current = null;
      }
      if (highlightedElementRef.current) {
        highlightedElementRef.current.classList.remove(...HIGHLIGHT_CLASSES);
        highlightedElementRef.current.removeAttribute('data-setting-highlighted');
        highlightedElementRef.current = null;
      }
    };

    const isLazyTabLoading = () =>
      Array.from(
        document.querySelectorAll<HTMLElement>('[data-settings-tab-skeleton="true"]'),
      ).some((el) => !el.closest?.('[hidden]'));

    const tryHighlight = () => {
      if (cancelled) return;
      if (isLazyTabLoading()) {
        lazyWaitTicks += 1;
        if (lazyWaitTicks < LAZY_HIGHLIGHT_MAX_WAIT_TICKS) {
          retryTimer = window.setTimeout(tryHighlight, 50);
        } else {
          setPendingHighlightSection(null);
        }
        return;
      }

      const primary = findVisibleSection(pendingHighlightSection.id);
      const target =
        primary ??
        (pendingHighlightSection.fallbackId && attempts >= 4
          ? findVisibleSection(pendingHighlightSection.fallbackId)
          : null);

      if (target) {
        clearPreviousHighlight();
        setPendingHighlightSection(null);
        target.scrollIntoView({ behavior: 'smooth', block: 'center' });
        target.classList.add(...HIGHLIGHT_CLASSES);
        target.setAttribute('data-setting-highlighted', 'true');
        highlightedElementRef.current = target;
        highlightTimeoutRef.current = window.setTimeout(() => {
          target.classList.remove(...HIGHLIGHT_CLASSES);
          target.removeAttribute('data-setting-highlighted');
          if (highlightedElementRef.current === target) {
            highlightedElementRef.current = null;
          }
          highlightTimeoutRef.current = null;
        }, 2000);
        return;
      }

      attempts += 1;
      if (attempts < 30) {
        retryTimer = window.setTimeout(tryHighlight, 50);
      } else {
        setPendingHighlightSection(null);
      }
    };

    const rafId = window.requestAnimationFrame(tryHighlight);
    return () => {
      cancelled = true;
      window.cancelAnimationFrame(rafId);
      if (retryTimer !== null) {
        window.clearTimeout(retryTimer);
      }
    };
  }, [activeTab, pendingHighlightSection]);

  // Unified PIN gate: 'set' opens the set/change-PIN dialog; 'backup'/'backup-custom'/
  // 'import'/'restore' open a verify prompt and, on success, run the pending action.
  const [pinGate, setPinGate] = useState<PinGate>(null);
  const [backups, setBackups] = useState<BackupInfo[]>([]);
  // Starts true until the Data tab performs its first load.
  const [backupsLoading, setBackupsLoading] = useState(true);
  const [backupsNextCursor, setBackupsNextCursor] = useState<string | null>(null);
  const [backupsHasMore, setBackupsHasMore] = useState(false);
  const [backupsLoadingMore, setBackupsLoadingMore] = useState(false);
  const [backupsLoadMoreError, setBackupsLoadMoreError] = useState<string | null>(null);
  const backupsGenerationRef = useRef(0);
  const [cloudAccount, setCloudAccount] = useState<CloudAccountData | null>(null);
  const [cloudAccountBusy, setCloudAccountBusy] = useState(false);
  const [cloudAccountLoadFailed, setCloudAccountLoadFailed] = useState(false);
  const cloudAccountRequestGeneration = useRef(0);
  const [refreshingDeletionStatus, setRefreshingDeletionStatus] = useState(false);
  const cloudAccountAvailable =
    !cloudAccountLoadFailed && cloudAccount?.cloud_account_available !== false;
  const cloudDeletionStatus = cloudAccount?.deletion_request?.status || '';
  const cloudDeletionPending = cloudDeletionStatus === 'pending';
  const cloudDeletionNeedsResolution = (
    ACTIONABLE_CLOUD_DELETION_STATUSES as readonly string[]
  ).includes(cloudDeletionStatus);
  const cloudDeletionCanCancel =
    ['pending', 'processing'].includes(cloudDeletionStatus) &&
    Boolean(cloudAccount?.deletion_request?.id);

  const fetchCloudAccount = async (signal?: AbortSignal): Promise<boolean> => {
    const tenantId = getActiveTenantId();
    if (tenantId === null) return false;
    const requestGeneration = ++cloudAccountRequestGeneration.current;
    try {
      const { data } = await api.get('/settings/cloud/account', signal ? { signal } : undefined);
      if (signal?.aborted || getActiveTenantId() !== tenantId) return false;
      if (requestGeneration !== cloudAccountRequestGeneration.current) return true;
      setCloudAccount(data);
      setCloudAccountLoadFailed(false);
      if (isOwnerForTenant(tenantId)) syncCloudAttentionAccount(tenantId, data, false);
      return true;
    } catch (error) {
      if (isRequestCancelled(error) || getActiveTenantId() !== tenantId) return false;
      if (requestGeneration !== cloudAccountRequestGeneration.current) return false;
      setCloudAccountLoadFailed(true);
      if (isOwnerForTenant(tenantId)) syncCloudAttentionAccount(tenantId, null, true);
      return false;
    }
  };

  const updateCloudAccountPreference = async (patch: {
    product_updates?: boolean;
    marketing?: boolean;
  }) => {
    const tenantId = getActiveTenantId();
    if (tenantId === null) return;
    const requestGeneration = ++cloudAccountRequestGeneration.current;
    setCloudAccountBusy(true);
    try {
      const { data } = await api.put('/settings/cloud/account/preferences', patch);
      if (
        getActiveTenantId() !== tenantId ||
        requestGeneration !== cloudAccountRequestGeneration.current
      ) {
        return;
      }
      const next = cloudAccount ? { ...cloudAccount, ...data } : data;
      setCloudAccount(next);
      if (isOwnerForTenant(tenantId)) syncCloudAttentionAccount(tenantId, next, false);
    } catch {
      if (
        getActiveTenantId() === tenantId &&
        requestGeneration === cloudAccountRequestGeneration.current
      ) {
        toast.error(t('couldNotSavePreference'));
      }
    } finally {
      setCloudAccountBusy(false);
    }
  };

  const fetchMasterPinStatus = useCallback(async (signal?: AbortSignal): Promise<boolean> => {
    try {
      const { data } = await api.get(
        '/db-tools/master-pin/status',
        signal ? { signal } : undefined,
      );
      if (signal?.aborted) return false;
      setMasterPinStatus(data);
      return true;
    } catch (error) {
      if (isRequestCancelled(error)) return false;
      // ignore — card just shows "Unknown" state until retried
      return false;
    }
  }, []);

  useEffect(() => {
    if (requestedAction !== 'master-pin' || !canManageDatabase) return;
    const controller = new AbortController();
    let active = true;
    // oxlint-disable-next-line react-hooks/set-state-in-effect
    void fetchMasterPinStatus(controller.signal).then((loaded) => {
      if (active && loaded) setPinGate({ mode: 'set' });
    });
    return () => {
      active = false;
      controller.abort();
    };
  }, [canManageDatabase, fetchMasterPinStatus, requestedAction]);

  const fetchBackups = async (signal?: AbortSignal): Promise<boolean> => {
    const abortSignal = signal instanceof AbortSignal ? signal : undefined;
    const generation = ++backupsGenerationRef.current;
    setBackupsLoading(true);
    setBackupsLoadingMore(false);
    setBackupsLoadMoreError(null);
    try {
      const { data } = await api.get(
        '/db-tools/backups?limit=5',
        abortSignal ? { signal: abortSignal } : undefined,
      );
      if (abortSignal?.aborted || generation !== backupsGenerationRef.current) return false;
      setBackups(data.backups ?? []);
      setBackupsNextCursor(typeof data.nextCursor === 'string' ? data.nextCursor : null);
      setBackupsHasMore(Boolean(data.hasMore));
      return true;
    } catch (error) {
      if (isRequestCancelled(error) || generation !== backupsGenerationRef.current) return false;
      // ignore — history card just shows empty state until retried
      return false;
    } finally {
      if (!abortSignal?.aborted && generation === backupsGenerationRef.current) {
        setBackupsLoading(false);
      }
    }
  };

  const loadMoreBackups = async () => {
    if (backupsLoading || backupsLoadingMore || !backupsHasMore || !backupsNextCursor) return;
    const generation = backupsGenerationRef.current;
    setBackupsLoadingMore(true);
    setBackupsLoadMoreError(null);
    try {
      const { data } = await api.get(
        `/db-tools/backups?limit=10&cursor=${encodeURIComponent(backupsNextCursor)}`,
      );
      if (generation !== backupsGenerationRef.current) return;
      const incoming: BackupInfo[] = Array.isArray(data?.backups) ? data.backups : [];
      setBackups((prev) => {
        const seen = new Set(prev.map((item) => item.fileName));
        return [...prev, ...incoming.filter((item) => !seen.has(item.fileName))];
      });
      setBackupsNextCursor(typeof data?.nextCursor === 'string' ? data.nextCursor : null);
      setBackupsHasMore(Boolean(data?.hasMore));
    } catch {
      if (generation !== backupsGenerationRef.current) return;
      setBackupsLoadMoreError(tCommon('somethingWrong'));
    } finally {
      if (generation === backupsGenerationRef.current) {
        setBackupsLoadingMore(false);
      }
    }
  };

  const runHealthCheck = async () => {
    if (!canManageDatabase) return;
    setHealthCheckOpen(true);
    try {
      const { data } = await api.get('/db-tools/health-check');
      setHealthReport(data);
    } catch {
      toast.error(t('healthCheckFailed'));
      setHealthCheckOpen(false);
    }
  };

  const applySafeFixes = async () => {
    if (!canManageDatabase) return;
    setApplyingFixes(true);
    try {
      const { data } = await api.post('/db-tools/apply-safe-fixes', {});
      if (data.errors?.length) {
        toast.error(
          t('fixesAppliedPartial', { applied: data.applied.length, failed: data.errors.length }),
        );
      } else {
        toast.success(t('fixesApplied', { count: data.applied.length }));
      }
      await runHealthCheck();
    } catch {
      toast.error(t('applyingFixesFailed'));
    } finally {
      setApplyingFixes(false);
    }
  };

  const runImport = async (data: ImportPayload, overwrite: boolean, master_pin?: string) => {
    try {
      const response = await api.post('/db/import', { data, overwrite, master_pin });
      if (response.data.success) toast.success(t('importSuccess'));
      return { success: true };
    } catch {
      const message = t('importFailed');
      toast.error(message);
      return { success: false, error: message };
    }
  };

  const handlePinGateSubmit = async (
    pin: string,
    currentPin?: string,
  ): Promise<{ success: boolean; error?: string }> => {
    if (!pinGate) return { success: false, error: t('nothingPending') };

    if (pinGate.mode === 'set') {
      try {
        await api.post('/db-tools/master-pin/reset', {
          pin,
          confirm_pin: pin,
          ...(currentPin ? { master_pin: currentPin } : {}),
        });
        await fetchMasterPinStatus();
        toast.success(t('masterPinSaved'));
        setPinGate(null);
        return { success: true };
      } catch {
        return { success: false, error: t('savePinFailed') };
      }
    }

    if (pinGate.mode === 'backup') {
      try {
        const response = await api.post('/db/backup', { master_pin: pin });
        toast.success(`${t('backupCreated')} ${response.data.path}`, { duration: 5000 });
        setPinGate(null);
        fetchBackups();
        return { success: true };
      } catch {
        return { success: false, error: t('backupFailedGeneric') };
      }
    }

    if (pinGate.mode === 'backup-custom') {
      if (!window.electronAPI?.backupDatabase) {
        return { success: false, error: tCommon('notAvailable') };
      }
      const result = await window.electronAPI.backupDatabase(pin);
      if (result.success) {
        toast.success(`${t('backupCreated')} ${result.path}`, { duration: 5000 });
        setPinGate(null);
        return { success: true };
      }
      if (result.error === 'Cancelled') {
        setPinGate(null);
        return { success: true };
      }
      return { success: false, error: result.error || t('backupFailedGeneric') };
    }

    if (pinGate.mode === 'restore') {
      if (!window.electronAPI?.restoreBackup) {
        return { success: false, error: tCommon('notAvailable') };
      }
      const result = await window.electronAPI.restoreBackup(pin, pinGate.payload.backupPath);
      if (result.success) {
        toast.success(tRestore('success'));
        setPinGate(null);
        setTimeout(() => window.location.reload(), 1500);
        return { success: true };
      }
      if (result.error === 'Cancelled') {
        setPinGate(null);
        return { success: true };
      }
      return { success: false, error: result.error || t('restoreFailedGeneric') };
    }

    if (pinGate.mode === 'restore-google-drive') {
      try {
        const response = await api.post('/settings/google-drive/restore', {
          master_pin: pin,
          file_id: pinGate.payload.fileId,
          expected_sha256: pinGate.payload.sha256,
          confirmation: 'RESTORE GOOGLE DRIVE BACKUP',
        });
        setGoogleDriveStatus((previous) => ({ ...previous, ...response.data }));
        const jobId = response.data?.job?.id;
        if (typeof jobId !== 'string')
          return { success: false, error: t('googleDriveRestoreFailed') };
        while (true) {
          await new Promise((resolve) =>
            window.setTimeout(resolve, GOOGLE_DRIVE_JOB_POLL_INTERVAL_MS),
          );
          const job = await fetchGoogleDriveJob(jobId);
          if (!job) return { success: false, error: t('googleDriveRestoreFailed') };
          setGoogleDriveStatus((previous) => ({ ...previous, job }));
          if (job.state === 'succeeded') {
            setPinGate(null);
            window.location.reload();
            return { success: true };
          }
          if (job.state === 'failed' || job.state === 'cancelled')
            return { success: false, error: t('googleDriveRestoreFailed') };
        }
      } catch {
        return { success: false, error: t('googleDriveRestoreFailed') };
      }
    }

    if (pinGate.mode === 'delete-backup') {
      try {
        await api.post(`/db-tools/backups/${encodeURIComponent(pinGate.payload.fileName)}/delete`, {
          master_pin: pin,
        });
        toast.success(t('backupDeleted'));
        setPinGate(null);
        fetchBackups();
        return { success: true };
      } catch {
        return { success: false, error: t('backupDeleteFailed') };
      }
    }

    if (pinGate.mode === 'delete-cloud') {
      const tenantId = getActiveTenantId();
      try {
        await api.post('/settings/cloud/delete-data', {
          master_pin: pin,
          confirmation: 'DELETE CLOUD DATA',
        });
        if (tenantId === null || getActiveTenantId() !== tenantId) return { success: false };
        toast.success(t('cloudDeletionSubmitted'));
        await Promise.all([fetchCloudAccount(), refreshCloudStatus()]);
        if (getActiveTenantId() !== tenantId) return { success: false };
        notifyCloudAccountStatusChanged();
        setPinGate(null);
        return { success: true };
      } catch {
        if (tenantId !== null && getActiveTenantId() === tenantId) {
          await Promise.all([fetchCloudAccount(), refreshCloudStatus()]);
          if (getActiveTenantId() === tenantId) notifyCloudAccountStatusChanged();
        }
        return { success: false, error: t('cloudDeletionFailed') };
      }
    }

    if (pinGate.mode === 'cancel-cloud-deletion') {
      const tenantId = getActiveTenantId();
      try {
        await api.post('/settings/cloud/delete-data/cancel', { master_pin: pin });
        if (tenantId === null || getActiveTenantId() !== tenantId) return { success: false };
        toast.success(t('cloudDeletionCancelled'));
        await Promise.all([fetchCloudAccount(), refreshCloudStatus()]);
        if (getActiveTenantId() !== tenantId) return { success: false };
        notifyCloudAccountStatusChanged();
        setPinGate(null);
        return { success: true };
      } catch {
        return { success: false, error: t('cloudDeletionCancelFailed') };
      }
    }

    // mode === 'import'
    const result = await runImport(pinGate.payload.data, pinGate.payload.overwrite, pin);
    if (result.success) setPinGate(null);
    return result;
  };

  const handleCreateBackup = async () => {
    if (masterPinStatus.available && !masterPinStatus.isSet) {
      toast.error(t('masterPinRequiredForBackup'));
      return;
    }
    if (!masterPinStatus.available) {
      try {
        const response = await api.post('/db/backup', {});
        toast.success(`${t('backupCreated')} ${response.data.path}`, { duration: 5000 });
      } catch {
        toast.error(t('backupFailed'));
      }
      return;
    }
    setPinGate({ mode: 'backup' });
  };

  // Prompt native file dialog to export a backup to a custom directory.
  const handleChooseBackupLocation = async () => {
    if (masterPinStatus.available && !masterPinStatus.isSet) {
      toast.error(t('masterPinRequiredForBackup'));
      return;
    }
    if (!masterPinStatus.available) {
      if (!window.electronAPI?.backupDatabase) {
        toast.error(tCommon('notAvailable'));
        return;
      }
      const result = await window.electronAPI.backupDatabase('');
      if (result.success) {
        toast.success(`${t('backupCreated')} ${result.path}`, { duration: 5000 });
      } else if (result.error !== 'Cancelled') {
        toast.error(result.error || t('backupFailedGeneric'));
      }
      return;
    }
    setPinGate({ mode: 'backup-custom' });
  };

  const handleRestoreFromHistory = async (backup: BackupInfo) => {
    const ok = await confirm(t('restoreConfirm', { fileName: backup.fileName }), {
      title: t('confirmRestoreTitle'),
      confirmLabel: t('restoreBackup'),
      destructive: true,
    });
    if (!ok) return;

    if (masterPinStatus.available && !masterPinStatus.isSet) {
      toast.error(t('setMasterPinFirst'));
      return;
    }
    if (!masterPinStatus.available) {
      if (!window.electronAPI?.restoreBackup) {
        toast.error(tCommon('notAvailable'));
        return;
      }
      const result = await window.electronAPI.restoreBackup('', backup.path);
      if (result.success) {
        toast.success(tRestore('success'));
        setTimeout(() => window.location.reload(), 1500);
      } else if (result.error !== 'Cancelled') {
        toast.error(result.error || t('restoreFailedGeneric'));
      }
      return;
    }
    setPinGate({ mode: 'restore', payload: { backupPath: backup.path } });
  };

  const handleDeleteBackup = async (backup: BackupInfo) => {
    const ok = await confirm(t('deleteBackupConfirm', { fileName: backup.fileName }), {
      title: t('confirmDeleteBackupTitle'),
      confirmLabel: t('deleteBackup'),
      destructive: true,
    });
    if (!ok) return;

    if (masterPinStatus.available && !masterPinStatus.isSet) {
      toast.error(t('setMasterPinFirst'));
      return;
    }
    if (!masterPinStatus.available) {
      try {
        await api.post(`/db-tools/backups/${encodeURIComponent(backup.fileName)}/delete`, {});
        toast.success(t('backupDeleted'));
        fetchBackups();
      } catch {
        toast.error(t('backupDeleteFailed'));
      }
      return;
    }
    setPinGate({ mode: 'delete-backup', payload: { fileName: backup.fileName } });
  };

  const initializeLocalBackupFailedRef = useRef(false);
  const handleInitializeDatabase = async (pin: string) => {
    try {
      const { data } = await api.post('/db-tools/initialize', {
        master_pin: pin,
        confirmation_phrase: 'INITIALIZE',
      });
      initializeLocalBackupFailedRef.current = data.localBackupFailed === true;
      return { success: true, backupPath: data.backupPath };
    } catch {
      return { success: false, error: t('initializeFailedGeneric') };
    }
  };

  // ── KDS pairing ──────────────────────────────────────────────────────────
  const [kdsInfo, setKdsInfo] = useState<NetworkPairingInfo | null>(null);
  // Starts true until the KDS tab performs its first load; fetchKdsInfo
  // sets it explicitly for manual refresh.
  const [kdsInfoLoading, setKdsInfoLoading] = useState(true);

  const fetchKdsInfo = async (signal?: AbortSignal): Promise<boolean> => {
    setKdsInfoLoading(true);
    try {
      const res = await api.get('/kds-info', signal ? { signal } : undefined);
      if (signal?.aborted) return false;
      setKdsInfo(res.data);
      return true;
    } catch (error) {
      if (isRequestCancelled(error)) return false;
      if (!signal?.aborted) toast.error(t('kdsInfoFetchFailed'));
      return false;
    } finally {
      if (!signal?.aborted) setKdsInfoLoading(false);
    }
  };

  // ── Server App pairing (tableside ordering) ───────────────────────────────
  const [serverAppInfo, setServerAppInfo] = useState<NetworkPairingInfo | null>(null);
  const [serverAppInfoLoading, setServerAppInfoLoading] = useState(false);

  const fetchServerAppInfo = () => {
    setServerAppInfoLoading(true);
    api
      .get('/server-app-info')
      .then((res) => {
        setServerAppInfo(res.data);
      })
      .catch(() => {
        toast.error(t('serverAppInfoFetchFailed'));
      })
      .finally(() => setServerAppInfoLoading(false));
  };

  // ── POS pairing (add a cashier device) ────────────────────────────────────
  const [posInfo, setPosInfo] = useState<NetworkPairingInfo | null>(null);
  const [posInfoLoading, setPosInfoLoading] = useState(false);

  const fetchPosInfo = () => {
    setPosInfoLoading(true);
    api
      .get('/pos-info')
      .then((res) => {
        setPosInfo(res.data);
      })
      .catch(() => {
        toast.error(t('posInfoFetchFailed'));
      })
      .finally(() => setPosInfoLoading(false));
  };

  // ── More Apps ───────────────────────────────────────────────────────────────
  const [moreApps, setMoreApps] = useState<MoreApp[]>([]);
  // Starts true until the About tab performs its first load.
  const [moreAppsLoading, setMoreAppsLoading] = useState(true);
  const [revflo, setRevflo] = useState<MoreApp | null>(null);

  // ── Printers ─────────────────────────────────────────────────────────────
  const [hwPrinters, setHwPrinters] = useState<HwPrinter[]>([]);

  const fetchPrinters = async (signal?: AbortSignal): Promise<boolean> => {
    try {
      const res = await api.get('/printers', signal ? { signal } : undefined);
      if (signal?.aborted) return false;
      setHwPrinters(res.data.printers || []);
      return true;
    } catch {
      return false;
    }
  };

  // ── Kitchen Stations ─────────────────────────────────────────────────────
  const [stations, setStations] = useState<KitchenStation[]>([]);
  const [stationCategories, setStationCategories] = useState<CategoryOption[]>([]);
  const [stationStaff, setStationStaff] = useState<StaffOption[]>([]);
  const [stationUsersByStation, setStationUsersByStation] = useState<Record<string, StaffOption[]>>(
    {},
  );
  const [kdsSettingTenantId, setKdsSettingTenantId] = useState<number | null>(null);

  const fetchStations = async (signal?: AbortSignal): Promise<boolean> => {
    try {
      const res = await api.get('/kitchen-stations', signal ? { signal } : undefined);
      if (signal?.aborted) return false;
      setStations(res.data.kitchenStations || []);
      return true;
    } catch {
      return false;
    }
  };
  const fetchStationCategories = async (signal?: AbortSignal): Promise<boolean> => {
    try {
      const res = await api.get('/categories', signal ? { signal } : undefined);
      if (signal?.aborted) return false;
      setStationCategories(res.data.categories || []);
      return true;
    } catch (err) {
      if (axios.isAxiosError(err) && err.response?.status === 403) {
        setStationCategories([]);
        return true;
      }
      return false;
    }
  };
  const fetchStationStaff = async (signal?: AbortSignal): Promise<boolean> => {
    try {
      const res = await api.get('/staff?role=chef&active=true', signal ? { signal } : undefined);
      if (signal?.aborted) return false;
      setStationStaff(res.data.staff || []);
      return true;
    } catch (err) {
      if (axios.isAxiosError(err) && err.response?.status === 403) {
        setStationStaff([]);
        return true;
      }
      return false;
    }
  };
  const fetchStationUsers = async (stationId: string, signal?: AbortSignal) => {
    if (!canManageKitchenStations) return;
    try {
      const res = await api.get(`/kitchen-stations/${stationId}`, signal ? { signal } : undefined);
      if (!signal?.aborted) {
        setStationUsersByStation((prev) => ({
          ...prev,
          [stationId]: res.data.kitchenStation.users || [],
        }));
      }
    } catch {
      /* ignore */
    }
  };

  useEffect(() => {
    if (activeTab !== 'kitchen-stations') return;
    const controller = new AbortController();
    stations.forEach((s) => {
      if (!stationUsersByStation[s.id]) fetchStationUsers(s.id, controller.signal);
    });
    return () => controller.abort();
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [stations, activeTab]);

  // Cash drawer pulse: active custom payment methods (beyond built-in cash/card)
  const [pulseCustomMethods, setPulseCustomMethods] = useState<string[]>([]);
  useEffect(() => {
    if (activeTab !== 'receipts-printers') return;
    const controller = new AbortController();
    api
      .get('/payment-methods', { signal: controller.signal })
      .then(({ data }) => {
        setPulseCustomMethods((data.payment_methods || []).map((m: { name: string }) => m.name));
      })
      .catch((error) => {
        if (isRequestCancelled(error)) return;
        toast.error(t('loadFailed'));
      });
    return () => controller.abort();
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [activeTab]);

  // Printing local state (buffered — saved only on explicit Save)
  const initPrinting = (): PrintingForm => ({
    printerEnabled: posSettings.printerEnabled,
    printerPaperSize: posSettings.printerPaperSize,
    cashDrawerPulseEnabled: undefined,
    cashDrawerPulseMethods: ['cash', 'card'],
    printMethod: printMethod as 'escpos' | 'browser',
    autoPrintKot: posSettings.autoPrintKot,
    autoPrintBill: posSettings.autoPrintBill,
    whatsappShareEnabled: posSettings.whatsappShareEnabled,
    printerUseUnicode: posSettings.printerUseUnicode,
    printerArabicShaping: posSettings.printerArabicShaping,
    printerTrimDecimals: posSettings.printerTrimDecimals,
    receiptPrimaryLanguage:
      posSettings.billLanguagePolicy.primary.mode === 'fixed'
        ? posSettings.billLanguagePolicy.primary.language
        : 'inherit',
    receiptSecondLanguage: posSettings.billLanguagePolicy.additional[0] ?? 'none',
    zReportPrimaryLanguage: 'inherit',
    zReportSecondLanguage: 'none',
    kotLanguage:
      posSettings.kotLanguagePolicy.primary.mode === 'fixed'
        ? posSettings.kotLanguagePolicy.primary.language
        : 'inherit',
    billShowLogo: posSettings.billShowLogo,
    billShowName: posSettings.billShowName,
    billShowAddress: posSettings.billShowAddress,
    billShowPhone: posSettings.billShowPhone,
    billShowTaxId: posSettings.billShowTaxId,
    billShowTaxBreakdown: posSettings.billShowTaxBreakdown,
    billShowCustomerName: posSettings.billShowCustomerName,
    billShowCustomerPhone: posSettings.billShowCustomerPhone,
    billDeliveryShowCustomerPhoneAlways: posSettings.billDeliveryShowCustomerPhoneAlways,
    billShowTableNumber: posSettings.billShowTableNumber,
    billShowLargeOrderNumber: posSettings.billShowLargeOrderNumber,
  });
  const [printingForm, setPrintingForm] = useState<PrintingForm>(initPrinting);
  const [savedPrinting, setSavedPrinting] = useState<PrintingForm>(initPrinting);
  const printingFormRef = useRef(printingForm);
  const mergeHydratedPrinting = (
    patch: Partial<PrintingForm>,
    initial: PrintingForm,
    touchedAtHydrationStart = new Map<string, number>(),
  ) => {
    setPrintingForm((previous) => {
      const applicablePatch = Object.fromEntries(
        Object.entries(patch).filter(([key]) => {
          const field = key as keyof PrintingForm;
          const touchedAfterStart =
            (hydrationTouchVersions.current.get(key) || 0) >
            (touchedAtHydrationStart.get(key) || 0);
          return !touchedAfterStart && Object.is(previous[field], initial[field]);
        }),
      ) as Partial<PrintingForm>;
      const next = { ...previous, ...applicablePatch };
      printingFormRef.current = next;
      return next;
    });
  };
  const [zReportLanguagePolicyLoaded, setZReportLanguagePolicyLoaded] = useState(false);
  const [printingHydrated, setPrintingHydrated] = useState(false);
  const [printingHydrationFailed, setPrintingHydrationFailed] = useState(false);
  const printingHydratedRef = useRef(false);
  const printingHydrationTenant = useRef<number | null>(null);
  const [savingPrinting, setSavingPrinting] = useState(false);
  const printingSaveInFlight = useRef(false);
  const savePrinting = async (silent: boolean = false) => {
    if (!canManagePrinters) return;
    if (!printingHydratedRef.current || printingHydrationTenant.current !== getActiveTenantId()) {
      if (!silent) toast.error(t('saveFailed'));
      throw new Error('Printing settings are not hydrated');
    }
    if (printingSaveInFlight.current) return;
    printingSaveInFlight.current = true;
    setSavingPrinting(true);
    const formSnapshot = {
      ...printingForm,
      billShowLogo: printingFormRef.current.billShowLogo,
    };
    try {
      const receiptPrimary: PrimaryLanguageSelection =
        formSnapshot.receiptPrimaryLanguage === 'inherit'
          ? { mode: 'inherit' }
          : { mode: 'fixed', language: formSnapshot.receiptPrimaryLanguage };
      const dedupedSecond =
        formSnapshot.receiptSecondLanguage !== 'none' &&
        !(
          receiptPrimary.mode === 'fixed' &&
          receiptPrimary.language === formSnapshot.receiptSecondLanguage
        )
          ? formSnapshot.receiptSecondLanguage
          : null;
      const billLanguagePolicy: ReceiptLanguagePolicy =
        dedupedSecond !== null
          ? { primary: receiptPrimary, additional: [dedupedSecond] as const }
          : { primary: receiptPrimary, additional: [] as const };
      const kotLanguagePolicy: KotLanguagePolicy = {
        primary:
          formSnapshot.kotLanguage === 'inherit'
            ? { mode: 'inherit' }
            : { mode: 'fixed', language: formSnapshot.kotLanguage },
        additional: [] as const,
      };
      const zReportPrimary: PrimaryLanguageSelection =
        formSnapshot.zReportPrimaryLanguage === 'inherit'
          ? { mode: 'inherit' }
          : { mode: 'fixed', language: formSnapshot.zReportPrimaryLanguage };
      const zReportSecond =
        formSnapshot.zReportSecondLanguage !== 'none' &&
        !(
          zReportPrimary.mode === 'fixed' &&
          zReportPrimary.language === formSnapshot.zReportSecondLanguage
        )
          ? formSnapshot.zReportSecondLanguage
          : null;
      const zReportLanguagePolicy: ReceiptLanguagePolicy =
        zReportSecond !== null
          ? { primary: zReportPrimary, additional: [zReportSecond] as const }
          : { primary: zReportPrimary, additional: [] as const };
      const printingPayload = {
        auto_print_kot: formSnapshot.autoPrintKot,
        printer_use_unicode: formSnapshot.printerUseUnicode,
        printer_arabic_shaping: formSnapshot.printerArabicShaping,
        printer_trim_decimals: formSnapshot.printerTrimDecimals,
        bill_language_policy: billLanguagePolicy,
        kot_language_policy: kotLanguagePolicy,
        ...(zReportLanguagePolicyLoaded ? { z_report_language_policy: zReportLanguagePolicy } : {}),
        bill_show_logo: formSnapshot.billShowLogo,
        bill_show_name: formSnapshot.billShowName,
        bill_show_address: formSnapshot.billShowAddress,
        bill_show_phone: formSnapshot.billShowPhone,
        bill_show_tax_id: formSnapshot.billShowTaxId,
        bill_show_tax_breakdown: formSnapshot.billShowTaxBreakdown,
        bill_show_customer_name: formSnapshot.billShowCustomerName,
        bill_show_customer_phone: formSnapshot.billShowCustomerPhone,
        bill_delivery_show_customer_phone_always: formSnapshot.billDeliveryShowCustomerPhoneAlways,
        bill_show_table_number: formSnapshot.billShowTableNumber,
        bill_show_large_order_number: formSnapshot.billShowLargeOrderNumber,
        ...(formSnapshot.cashDrawerPulseEnabled !== undefined
          ? {
              cash_drawer_pulse_enabled: formSnapshot.cashDrawerPulseEnabled,
              cash_drawer_pulse_methods: formSnapshot.cashDrawerPulseMethods,
            }
          : {}),
      };
      await api.put('/settings/printing', printingPayload);
      posSettings.setPrinterEnabled(formSnapshot.printerEnabled);
      posSettings.setPrinterPaperSize(formSnapshot.printerPaperSize);
      setPrintMethod(formSnapshot.printMethod);
      posSettings.setAutoPrintKot(formSnapshot.autoPrintKot);
      posSettings.setAutoPrintBill(formSnapshot.autoPrintBill);
      posSettings.setWhatsappShareEnabled(formSnapshot.whatsappShareEnabled);
      posSettings.setPrinterUseUnicode(formSnapshot.printerUseUnicode);
      posSettings.setPrinterArabicShaping(formSnapshot.printerArabicShaping);
      posSettings.setPrinterTrimDecimals(formSnapshot.printerTrimDecimals);
      posSettings.setBillLanguagePolicy(billLanguagePolicy);
      posSettings.setKotLanguagePolicy(kotLanguagePolicy);
      posSettings.setBillShowLogo(formSnapshot.billShowLogo);
      posSettings.setBillShowName(formSnapshot.billShowName);
      posSettings.setBillShowAddress(formSnapshot.billShowAddress);
      posSettings.setBillShowPhone(formSnapshot.billShowPhone);
      posSettings.setBillShowTaxId(formSnapshot.billShowTaxId);
      posSettings.setBillShowTaxBreakdown(formSnapshot.billShowTaxBreakdown);
      posSettings.setBillShowCustomerName(formSnapshot.billShowCustomerName);
      posSettings.setBillShowCustomerPhone(formSnapshot.billShowCustomerPhone);
      posSettings.setBillDeliveryShowCustomerPhoneAlways(
        formSnapshot.billDeliveryShowCustomerPhoneAlways,
      );
      posSettings.setBillShowTableNumber(formSnapshot.billShowTableNumber);
      posSettings.setBillShowLargeOrderNumber(formSnapshot.billShowLargeOrderNumber);
      setSavedPrinting(formSnapshot);
      if (!silent) toast.success(t('printingSettingsSaved'));
    } finally {
      printingSaveInFlight.current = false;
      setSavingPrinting(false);
    }
  };
  const resetPrinting = () => {
    pendingLogoAutoEnableRef.current = false;
    logoVisibilityOverriddenRef.current = false;
    printingFormRef.current = savedPrinting;
    setPrintingForm(savedPrinting);
  };

  // Bill template local state; billTemplateSource preserves pack
  // qualifier if ID collides with core template names.
  const initBillTemplate = (): BillTemplateForm => ({
    billTemplate: posSettings.billTemplate,
    billTemplateSource: 'core',
    billFooterMessage: posSettings.billFooterMessage,
  });
  const [billForm, setBillForm] = useState<BillTemplateForm>(initBillTemplate);
  const [savedBillForm, setSavedBillForm] = useState<BillTemplateForm>(initBillTemplate);
  const billFormRef = useRef(billForm);
  const [billTemplateCards, setBillTemplateCards] = useState<TemplateCard[]>(TEMPLATE_CARDS);
  const [invoiceDesignerOpen, setInvoiceDesignerOpen] = useState(false);
  const canDesignInvoices =
    tenantCan(currentTenant, 'print-templates.manage') &&
    tenantCan(currentTenant, 'print-templates.view');
  const saveBillTemplate = async (silent: boolean = false) => {
    if (!isAdmin) return;
    posSettings.setBillTemplate(billForm.billTemplate);
    posSettings.setBillTemplateSource(billForm.billTemplateSource);
    posSettings.setBillFooterMessage(billForm.billFooterMessage);
    // Persist bare ID for core templates, structured { source, id }
    // for pack and merchant templates.
    const templateValue =
      billForm.billTemplateSource === 'core'
        ? billForm.billTemplate
        : JSON.stringify({ source: billForm.billTemplateSource, id: billForm.billTemplate });
    await Promise.all([
      api.put('/settings/bill_template', { value: templateValue }),
      api.put('/settings/bill_footer_message', { value: billForm.billFooterMessage }),
    ]);
    setSavedBillForm(billForm);
    if (!silent) toast.success(t('billTemplateSaved'));
  };
  const resetBillTemplate = () => setBillForm(savedBillForm);

  // Store / business fields — local form state (saved only on explicit Save)
  const [savedBusiness, setSavedBusiness] = useState<BusinessForm>({
    businessName: '',
    countryCode: '',
    timezone: '',
    businessDayStartTime: '00:00',
    currency: '',
    billingType: 'postpaid',
    serviceModel: 'finedine',
    tablesRequired: true,
    posHomeView: 'menu',
    posFloorLayout: 'grid',
    taxRegistered: false,
    taxRegistrationNumber: '',
    businessAddress: '',
    businessPhone: '',
    instagramHandle: '',
    receiptLogo: '',
    receiptLogoRaster: '',
    currencyDisplay: 'rial',
    numberDigits: 'locale',
    calendar: 'locale',
  });
  const [form, setForm] = useState<BusinessForm>(savedBusiness);
  const businessFormRef = useRef(form);
  const [savingBusiness, setSavingBusiness] = useState(false);
  // Server-resolved tax format from country tax pack or static fallback;
  // drives immediate warning feedback below the field.
  const [taxIdFormat, setTaxIdFormat] = useState<{ pattern: string; description: string } | null>(
    null,
  );
  const [taxIdFormatCountryCode, setTaxIdFormatCountryCode] = useState('');

  const [cloudSettings, setCloudSettings] = useState({
    cloud_api_key: '',
    cloud_store_id: '',
    cloud_sync_enabled: false,
    cloud_last_sync: null as string | null,
  });
  const [savedCloudSettings, setSavedCloudSettings] = useState(cloudSettings);
  const cloudSettingsRef = useRef(cloudSettings);
  const [cloudStatus, setCloudStatus] = useState(INITIAL_CLOUD_STATUS);
  const [cloudPrivacyHydrated, setCloudPrivacyHydrated] = useState(false);

  const [savingCloud, setSavingCloud] = useState(false);
  const [registeringCloud, setRegisteringCloud] = useState(false);

  const sendCloudVerificationEmail = async () => {
    const tenantId = getActiveTenantId();
    if (tenantId === null) return;
    setCloudAccountBusy(true);
    try {
      await api.post('/settings/cloud/account/verification');
      if (getActiveTenantId() !== tenantId) return;
      toast.success(t('verificationEmailQueued'));
      await fetchCloudAccount();
    } catch (err) {
      if (getActiveTenantId() === tenantId) {
        const detail = (err as { response?: { data?: { error?: string } } }).response?.data?.error;
        toast.error(
          detail ? `${t('verificationEmailFailed')}: ${detail}` : t('verificationEmailFailed'),
        );
      }
    } finally {
      setCloudAccountBusy(false);
    }
  };

  const stopAllCloudServices = async () => {
    const tenantId = getActiveTenantId();
    if (tenantId === null) return;
    if (!(await confirm(t('cloudStopAllConfirm')))) return;
    if (getActiveTenantId() !== tenantId) return;
    try {
      const { data } = await api.post('/settings/cloud/stop-all');
      if (getActiveTenantId() !== tenantId) return;
      const nextCloudStatus = {
        cloud_registration_status: data.cloud_registration_status || 'unregistered',
        cloud_services_disabled_by_user: !!data.cloud_services_disabled_by_user,
        cloud_connected: !!data.cloud_connected,
        cloud_last_heartbeat: data.cloud_last_heartbeat || null,
        cloud_last_error: data.cloud_last_error || null,
        cloud_deletion_status: data.cloud_deletion_status || '',
      };
      setCloudStatus(nextCloudStatus);
      if (isOwnerForTenant(tenantId)) {
        syncCloudAttentionStatus(tenantId, nextCloudStatus);
      }
      setCloudSettings((previous) => ({
        ...previous,
        cloud_sync_enabled: !!data.cloud_sync_enabled,
        cloud_last_sync: data.cloud_last_sync || null,
      }));
      setSavedCloudSettings((previous) => ({
        ...previous,
        cloud_sync_enabled: !!data.cloud_sync_enabled,
        cloud_last_sync: data.cloud_last_sync || null,
      }));
      setAnalyticsLevel('off');
      setDiagnosticsConsent(false);
      await fetchCloudAccount();
      if (getActiveTenantId() !== tenantId) return;
      notifyCloudAccountStatusChanged();
      toast.success(t('cloudAllStopped'));
    } catch {
      if (getActiveTenantId() === tenantId) {
        toast.error(t('cloudStopFailed'));
      }
    }
  };

  const cloudServicesStopped = cloudStatus.cloud_services_disabled_by_user;
  const cloudDeletionFinal =
    !cloudPrivacyHydrated ||
    cloudAccountLoadFailed ||
    cloudStatus.cloud_registration_status === 'deleted' ||
    ['approved', 'completed', 'deleted'].includes(cloudStatus.cloud_deletion_status);
  const cloudDeletionNeedsAction =
    !cloudDeletionFinal &&
    (cloudDeletionNeedsResolution ||
      (ACTIONABLE_CLOUD_DELETION_STATUSES as readonly string[]).includes(
        cloudStatus.cloud_deletion_status,
      ));

  const refreshCloudStatus = async () => {
    const tenantId = getActiveTenantId();
    if (tenantId === null) return;
    try {
      const { data } = await api.get('/settings/cloud');
      if (getActiveTenantId() !== tenantId) return;
      const nextCloudStatus = {
        cloud_registration_status: data.cloud_registration_status || 'unregistered',
        cloud_services_disabled_by_user: !!data.cloud_services_disabled_by_user,
        cloud_connected: !!data.cloud_connected,
        cloud_last_heartbeat: data.cloud_last_heartbeat || null,
        cloud_last_error: data.cloud_last_error || null,
        cloud_deletion_status: data.cloud_deletion_status || '',
      };
      setCloudStatus(nextCloudStatus);
      if (isOwnerForTenant(tenantId)) syncCloudAttentionStatus(tenantId, nextCloudStatus);
      setCloudSettings((previous) => ({
        ...previous,
        cloud_sync_enabled: !!data.cloud_sync_enabled,
        cloud_last_sync: data.cloud_last_sync || null,
      }));
      setSavedCloudSettings((previous) => ({
        ...previous,
        cloud_sync_enabled: !!data.cloud_sync_enabled,
        cloud_last_sync: data.cloud_last_sync || null,
      }));
    } catch {
      // Keep the last known status if the local settings request fails.
    }
  };

  const refreshDeletionStatus = async () => {
    const tenantId = getActiveTenantId();
    if (tenantId === null) return;
    setRefreshingDeletionStatus(true);
    try {
      await api.get('/settings/cloud/delete-data/status');
      if (getActiveTenantId() !== tenantId) return;
      await Promise.all([fetchCloudAccount(), refreshCloudStatus()]);
      if (getActiveTenantId() !== tenantId) return;
      notifyCloudAccountStatusChanged();
      toast.success(t('cloudDeletionStatusRefreshed'));
    } catch {
      if (getActiveTenantId() === tenantId) {
        toast.error(t('cloudDeletionStatusRefreshFailed'));
      }
    } finally {
      setRefreshingDeletionStatus(false);
    }
  };

  const [analyticsLevel, setAnalyticsLevel] = useState<ProductAnalyticsLevel>('off');
  const [savingAnalytics, setSavingAnalytics] = useState(false);

  const [diagnosticsConsent, setDiagnosticsConsent] = useState(true);
  const [savingDiagnosticsConsent, setSavingDiagnosticsConsent] = useState(false);

  const [googleDriveStatus, setGoogleDriveStatus] = useState<GoogleDriveStatus>({
    configured: false,
    auth_state: 'disconnected',
    secure_storage_available: true,
    connected: false,
    account_email: null,
    frequency: 'daily',
    retention_count: 7,
    destination_folder_id: null,
    destination_folder_name: null,
    last_backup_at: null,
    last_backup_status: null,
    last_error: null,
    last_attempt_at: null,
    last_success_at: null,
    last_success_kind: null,
    next_retry_at: null,
    retention_status: null,
    revoke_status: null,
    warning_acknowledged: false,
    warning_required: true,
    job: null,
  });
  const [remoteBackups, setRemoteBackups] = useState<GoogleDriveRemoteBackup[]>([]);
  const [remoteBackupsLoading, setRemoteBackupsLoading] = useState(false);
  const [remoteBackupsNextCursor, setRemoteBackupsNextCursor] = useState<string | null>(null);
  const [remoteBackupsHasMore, setRemoteBackupsHasMore] = useState(false);
  const [remoteBackupsLoadingMore, setRemoteBackupsLoadingMore] = useState(false);
  const [remoteBackupsLoadMoreError, setRemoteBackupsLoadMoreError] = useState<string | null>(null);
  const driveBackupsGenerationRef = useRef(0);
  const [googleDriveDestinations, setGoogleDriveDestinations] = useState<GoogleDriveDestination[]>(
    [],
  );
  const [googleDriveDestinationsLoading, setGoogleDriveDestinationsLoading] = useState(false);
  const [connectingGoogleDrive, setConnectingGoogleDrive] = useState(false);
  const [disconnectingGoogleDrive, setDisconnectingGoogleDrive] = useState(false);
  const [backingUpGoogleDrive, setBackingUpGoogleDrive] = useState(false);
  const [savingGoogleDrivePrefs, setSavingGoogleDrivePrefs] = useState(false);
  const [managingGoogleDriveDestination, setManagingGoogleDriveDestination] = useState(false);

  // Kitchen workflow toggle states (defaults to enabled).
  const [kdsEnabledSetting, setKdsEnabledSetting] = useState(true);
  const [requireKitchenDeliveredSetting, setRequireKitchenDeliveredSetting] = useState(false);
  const [serverAppEnabledSetting, setServerAppEnabledSetting] = useState(true);
  const [savingServerAppEnabled, setSavingServerAppEnabled] = useState(false);
  const [serverAppBillPrintingEnabledSetting, setServerAppBillPrintingEnabledSetting] =
    useState(false);
  const [savingServerAppBillPrintingEnabled, setSavingServerAppBillPrintingEnabled] =
    useState(false);
  const [kotPrintingEnabledSetting, setKotPrintingEnabledSetting] = useState(true);
  const [scheduledOrdersEnabled, setScheduledOrdersEnabled] = useState(false);
  const [savingScheduledOrdersEnabled, setSavingScheduledOrdersEnabled] = useState(false);
  const [refundManagerEnabled, setRefundManagerEnabled] = useState(true);
  const [refundManagerWindow, setRefundManagerWindow] = useState<RefundManagerWindow>('1h');
  const [refundPolicyHydrated, setRefundPolicyHydrated] = useState(false);
  const [savingRefundPolicy, setSavingRefundPolicy] = useState(false);

  const [savedOrderNumberForm, setSavedOrderNumberForm] = useState<OrderNumberForm>({
    prefix: 'ORD',
    includeDate: true,
    resetDaily: true,
    invoicePrefix: 'INV',
    invoiceIncludePeriod: true,
    invoiceResetPeriod: 'daily',
    invoiceFinancialYearStartMonth: 4,
    invoiceFinancialYearStartDay: 1,
  });
  const [orderNumberForm, setOrderNumberForm] = useState<OrderNumberForm>(savedOrderNumberForm);
  const orderNumberFormRef = useRef(orderNumberForm);
  const [savingOrderNumbering, setSavingOrderNumbering] = useState(false);

  useLayoutEffect(() => {
    syncTenantTracking(currentTenant?.id ?? null);
  }, [currentTenant?.id]);

  useEffect(() => {
    loyaltyFormRef.current = { loyaltyEnabled, globalCashbackPercent };
    discountFormRef.current = {
      discountMaxPct,
      discountMaxAmount,
      discountMode,
      discountRequiresApproval,
    };
    activeTabRef.current = activeTab;
    printingFormRef.current = printingForm;
    billFormRef.current = billForm;
    businessFormRef.current = form;
    cloudSettingsRef.current = cloudSettings;
    orderNumberFormRef.current = orderNumberForm;
  }, [
    loyaltyEnabled,
    globalCashbackPercent,
    discountMaxPct,
    discountMaxAmount,
    discountMode,
    discountRequiresApproval,
    activeTab,
    printingForm,
    billForm,
    form,
    cloudSettings,
    orderNumberForm,
  ]);

  const mergeHydratedValues = <T extends object>(
    previous: T,
    initial: T,
    loaded: T,
    touchedAtHydrationStart: Map<string, number>,
  ): T => {
    const previousValues = previous as Record<string, unknown>;
    const initialValues = initial as Record<string, unknown>;
    return Object.fromEntries(
      Object.entries(loaded).map(([key, value]) => [
        key,
        (hydrationTouchVersions.current.get(key) || 0) > (touchedAtHydrationStart.get(key) || 0) ||
        !Object.is(previousValues[key], initialValues[key])
          ? previousValues[key]
          : value,
      ]),
    ) as T;
  };

  const resetBusiness = async () => {
    try {
      const [businessRes, loyaltyRes, discountRes, orderNumberingRes] = await Promise.all([
        api.get('/settings/business'),
        api.get('/settings/loyalty'),
        api.get('/settings/discount'),
        api.get('/settings/order-numbering'),
      ]);

      const d = businessRes.data;
      const loaded: BusinessForm = {
        businessName: d.business_name || '',
        countryCode: d.country || '',
        timezone: d.timezone || '',
        businessDayStartTime: d.business_day_start_time || '00:00',
        currency: d.currency || '',
        billingType: d.billing_type === 'prepaid' ? 'prepaid' : 'postpaid',
        serviceModel:
          d.service_model === 'qsr' || d.service_model === 'hybrid' ? d.service_model : 'finedine',
        tablesRequired: typeof d.tables_required === 'boolean' ? d.tables_required : true,
        posHomeView: normalizePosHomeView(d.pos_home_view),
        posFloorLayout: normalizePosFloorLayout(d.pos_floor_layout),
        taxRegistered:
          d.tax_registered === 'true' || d.tax_registered === true || d.tax_registered === 1,
        taxRegistrationNumber: d.tax_registration_number || '',
        businessAddress: d.business_address || '',
        businessPhone: d.business_phone || '',
        instagramHandle: d.instagram_handle || '',
        receiptLogo: d.receipt_logo || '',
        receiptLogoRaster: d.receipt_logo_raster || '',
        currencyDisplay:
          d.currency_display === 'toman'
            ? 'toman'
            : d.currency_display === 'toman_short'
              ? 'toman_short'
              : 'rial',
        numberDigits: d.number_digits === 'latin' ? 'latin' : 'locale',
        calendar:
          d.calendar === 'persian'
            ? 'persian'
            : d.calendar === 'gregorian'
              ? 'gregorian'
              : 'locale',
      };
      setSavedBusiness(loaded);
      setForm(loaded);
      pendingLogoAutoEnableRef.current = false;
      logoVisibilityOverriddenRef.current = false;
      setTaxIdFormat(d.tax_id_format || null);
      setTaxIdFormatCountryCode(loaded.countryCode);
      const billDisplay = {
        billShowLogo: d.bill_show_logo === true,
        billShowName: d.bill_show_name !== false,
        billShowAddress: d.bill_show_address !== false,
        billShowPhone: d.bill_show_phone !== false,
        billShowTaxId: d.bill_show_tax_id === true,
        billShowTaxBreakdown: d.bill_show_tax_breakdown !== false,
        billShowCustomerName: d.bill_show_customer_name !== false,
        billShowCustomerPhone: d.bill_show_customer_phone !== false,
        billDeliveryShowCustomerPhoneAlways: d.bill_delivery_show_customer_phone_always !== false,
        billShowTableNumber: d.bill_show_table_number !== false,
        billShowLargeOrderNumber: d.bill_show_large_order_number !== false,
      };
      setPrintingForm((previous) => {
        const next = { ...previous, ...billDisplay };
        printingFormRef.current = next;
        return next;
      });
      setSavedPrinting((previous) => ({ ...previous, ...billDisplay }));
      posSettings.hydrateReceiptSettings({
        ...d,
        ...billDisplay,
      });

      setLoyaltyEnabled(!!loyaltyRes.data.loyalty_enabled);
      setSavedLoyaltyEnabled(!!loyaltyRes.data.loyalty_enabled);
      setGlobalCashbackPercent(String(loyaltyRes.data.global_cashback_percent ?? 0));
      setSavedGlobalCashbackPercent(String(loyaltyRes.data.global_cashback_percent ?? 0));

      if (discountRes.data.discount_max_percentage !== undefined) {
        const value = normalizeDiscountPercentage(discountRes.data.discount_max_percentage);
        setDiscountMaxPct(value);
        setSavedDiscountMaxPct(value);
      }
      if (discountRes.data.discount_max_amount !== undefined) {
        const value = normalizeDiscountAmount(discountRes.data.discount_max_amount);
        setDiscountMaxAmount(value);
        setSavedDiscountMaxAmount(value);
      }
      if (discountRes.data.discount_mode) {
        setDiscountMode(discountRes.data.discount_mode);
        setSavedDiscountMode(discountRes.data.discount_mode);
      }
      if (discountRes.data.discount_requires_approval !== undefined) {
        setDiscountRequiresApproval(!!discountRes.data.discount_requires_approval);
        setSavedDiscountRequiresApproval(!!discountRes.data.discount_requires_approval);
      }

      const loadedOrderNumbering: OrderNumberForm = {
        prefix:
          orderNumberingRes.data.order_number_prefix == null
            ? 'ORD'
            : sanitizeStoredNumberPrefix(orderNumberingRes.data.order_number_prefix),
        includeDate: orderNumberingRes.data.order_number_include_date !== false,
        resetDaily: orderNumberingRes.data.order_number_reset_daily !== false,
        invoicePrefix:
          orderNumberingRes.data.invoice_number_prefix == null
            ? 'INV'
            : sanitizeStoredNumberPrefix(orderNumberingRes.data.invoice_number_prefix),
        invoiceIncludePeriod: orderNumberingRes.data.invoice_number_include_period !== false,
        invoiceResetPeriod: (orderNumberingRes.data.invoice_number_reset_period ||
          'daily') as InvoiceResetPeriod,
        invoiceFinancialYearStartMonth:
          Number(orderNumberingRes.data.invoice_financial_year_start_month) || 4,
        invoiceFinancialYearStartDay:
          Number(orderNumberingRes.data.invoice_financial_year_start_day) || 1,
      };
      setOrderNumberForm(loadedOrderNumbering);
      setSavedOrderNumberForm(loadedOrderNumbering);

      toast.success(t('reloadedFromDb'));
    } catch {
      toast.error(t('reloadFailed'));
    }
  };

  const fetchGoogleDriveStatus = async (signal?: AbortSignal): Promise<boolean> => {
    try {
      const res = await api.get('/settings/google-drive', signal ? { signal } : undefined);
      if (signal?.aborted) return false;
      setGoogleDriveStatus({
        configured: !!res.data.configured,
        auth_state: res.data.auth_state || 'disconnected',
        secure_storage_available: res.data.secure_storage_available !== false,
        connected: !!res.data.connected,
        account_email: res.data.account_email || null,
        frequency: res.data.frequency === 'weekly' ? 'weekly' : 'daily',
        retention_count: Number(res.data.retention_count) || 7,
        destination_folder_id: res.data.destination_folder_id || null,
        destination_folder_name: res.data.destination_folder_name || null,
        last_backup_at: res.data.last_backup_at || null,
        last_backup_status: res.data.last_backup_status || null,
        last_error: res.data.last_error || null,
        last_attempt_at: res.data.last_attempt_at || null,
        last_success_at: res.data.last_success_at || null,
        last_success_kind: res.data.last_success_kind || null,
        next_retry_at: res.data.next_retry_at || null,
        retention_status: res.data.retention_status || null,
        revoke_status:
          res.data.revoke_status === 'confirmed' || res.data.revoke_status === 'unconfirmed'
            ? res.data.revoke_status
            : null,
        warning_acknowledged: res.data.warning_acknowledged === true,
        warning_required: res.data.warning_required !== false,
        job: res.data.job || null,
      });
      return !!res.data.configured && !!res.data.connected;
    } catch (error) {
      if (isRequestCancelled(error)) return false;
      // Leave defaults (not configured / not connected) — this section is
      // optional and must never block the rest of Settings from loading.
      return false;
    }
  };

  const fetchRemoteGoogleDriveBackups = async () => {
    const generation = ++driveBackupsGenerationRef.current;
    setRemoteBackupsLoading(true);
    setRemoteBackupsLoadingMore(false);
    setRemoteBackupsLoadMoreError(null);
    try {
      const response = await api.get('/settings/google-drive/backups?limit=5');
      if (generation !== driveBackupsGenerationRef.current) return;
      setRemoteBackups(Array.isArray(response.data?.backups) ? response.data.backups : []);
      setRemoteBackupsNextCursor(
        typeof response.data?.nextCursor === 'string' ? response.data.nextCursor : null,
      );
      setRemoteBackupsHasMore(Boolean(response.data?.hasMore));
    } catch {
      if (generation !== driveBackupsGenerationRef.current) return;
      toast.error(t('googleDriveRemoteHistoryFailed'));
    } finally {
      if (generation === driveBackupsGenerationRef.current) {
        setRemoteBackupsLoading(false);
      }
    }
  };

  const loadMoreRemoteGoogleDriveBackups = async () => {
    if (
      remoteBackupsLoading ||
      remoteBackupsLoadingMore ||
      !remoteBackupsHasMore ||
      !remoteBackupsNextCursor
    ) {
      return;
    }
    const generation = driveBackupsGenerationRef.current;
    setRemoteBackupsLoadingMore(true);
    setRemoteBackupsLoadMoreError(null);
    try {
      const response = await api.get(
        `/settings/google-drive/backups?limit=10&cursor=${encodeURIComponent(remoteBackupsNextCursor)}`,
      );
      if (generation !== driveBackupsGenerationRef.current) return;
      const incoming: GoogleDriveRemoteBackup[] = Array.isArray(response.data?.backups)
        ? response.data.backups
        : [];
      setRemoteBackups((prev) => {
        const seen = new Set(prev.map((item) => item.id));
        return [...prev, ...incoming.filter((item) => !seen.has(item.id))];
      });
      setRemoteBackupsNextCursor(
        typeof response.data?.nextCursor === 'string' ? response.data.nextCursor : null,
      );
      setRemoteBackupsHasMore(Boolean(response.data?.hasMore));
    } catch {
      if (generation !== driveBackupsGenerationRef.current) return;
      setRemoteBackupsLoadMoreError(t('googleDriveRemoteHistoryFailed'));
    } finally {
      if (generation === driveBackupsGenerationRef.current) {
        setRemoteBackupsLoadingMore(false);
      }
    }
  };

  const fetchGoogleDriveDestinations = async () => {
    setGoogleDriveDestinationsLoading(true);
    try {
      const response = await api.get('/settings/google-drive/destinations');
      setGoogleDriveDestinations(
        Array.isArray(response.data?.destinations) ? response.data.destinations : [],
      );
    } catch {
      setGoogleDriveDestinations([]);
      toast.error(t('googleDriveDestinationLoadFailed'));
    } finally {
      setGoogleDriveDestinationsLoading(false);
    }
  };

  const applyKitchenSettingValue = (
    field: 'kdsEnabled' | 'kotPrintingEnabled' | 'requireKitchenDelivered',
    enabled: boolean,
    tenantId: number | null,
  ) => {
    if (field === 'kdsEnabled') {
      setKdsEnabledSetting(enabled);
      posSettings.setKdsEnabled(enabled);
      setKdsSettingTenantId(tenantId);
      return;
    }
    if (field === 'kotPrintingEnabled') {
      setKotPrintingEnabledSetting(enabled);
      posSettings.setKotPrintingEnabled(enabled);
      return;
    }
    setRequireKitchenDeliveredSetting(enabled);
  };

  const loadSettingsTab = async (
    tab: string,
    signal: AbortSignal,
    includeStatusOnly = true,
  ): Promise<void> => {
    const get = async (path: string) => {
      for (let attempt = 0; ; attempt += 1) {
        try {
          return await api.get(path, { signal });
        } catch (error) {
          // A 429 means throttled, not unavailable: the stored value is unknown but
          // readable. Letting it fail hydration makes Save Changes discard every
          // edit, so back off and read again. A genuinely unavailable read still
          // throws, which is what keeps an unhydrated tab from being written back.
          const throttled = axios.isAxiosError(error) && error.response?.status === 429;
          if (!throttled || attempt >= THROTTLED_READ_RETRIES || signal.aborted) throw error;
          await waitBeforeRetryRead(signal, THROTTLED_READ_BACKOFF_MS * 2 ** attempt);
        }
      }
    };
    const tenantIdAtHydrationStart = getActiveTenantId();
    syncTenantTracking(tenantIdAtHydrationStart);
    const active = () => !signal.aborted && getActiveTenantId() === tenantIdAtHydrationStart;
    const hydrationTouchSnapshot = new Map(hydrationTouchVersions.current);
    const isHydrationTouched = (field: string) =>
      (hydrationTouchVersions.current.get(field) || 0) > (hydrationTouchSnapshot.get(field) || 0);
    const applyHydratedKitchenSetting = (
      field: 'kdsEnabled' | 'kotPrintingEnabled' | 'requireKitchenDelivered',
      enabled: boolean,
    ) => {
      if (!active()) return;
      const inFlight = (pendingKitchenSaves.current.get(field) || 0) > 0;
      const currentVersion = hydrationTouchVersions.current.get(field) || 0;
      const isReconcilingFailedSave =
        currentVersion > 0 &&
        failedKitchenSaveVersions.current.get(field) === currentVersion &&
        (confirmedKitchenVersions.current.get(field) || 0) < currentVersion;
      if (!inFlight && (!isHydrationTouched(field) || isReconcilingFailedSave)) {
        if (confirmedKitchenSettings.current.tenantId !== tenantIdAtHydrationStart) {
          confirmedKitchenSettings.current = { tenantId: tenantIdAtHydrationStart };
        }
        confirmedKitchenSettings.current[field] = enabled;
        applyKitchenSettingValue(field, enabled, tenantIdAtHydrationStart);
        return;
      }
      if (
        confirmedKitchenSettings.current.tenantId === tenantIdAtHydrationStart &&
        confirmedKitchenSettings.current[field] === undefined
      ) {
        confirmedKitchenSettings.current[field] = enabled;
      }
    };
    const readOptional = async (path: string) => {
      try {
        return await get(path);
      } catch (error) {
        if (
          axios.isAxiosError(error) &&
          (error.response?.status === 404 || error.response?.status === 403)
        )
          return null;
        throw error;
      }
    };

    const loadBusiness = async () => {
      const tenantId = currentTenant?.id ?? null;
      if (businessHydrationTenant.current !== tenantId) {
        businessHydrationTenant.current = tenantId;
        businessHydrated.current = false;
        businessHydrationPromise.current = null;
      }
      if (businessHydrated.current) return;
      if (businessHydrationPromise.current) {
        try {
          await businessHydrationPromise.current;
        } catch (error) {
          if (!active() || !isRequestCancelled(error)) throw error;
        }
        if (businessHydrated.current || !active()) return;
      }

      const businessFormAtHydrationStart = { ...businessFormRef.current };
      const printingAtHydrationStart = { ...printingFormRef.current };
      const promise = (async () => {
        const { data: d } = await get('/settings/business');
        if (!active()) {
          businessHydrationPromise.current = null;
          return;
        }
        const loaded: BusinessForm = {
          businessName: d.business_name || '',
          countryCode: d.country || '',
          timezone: d.timezone || '',
          businessDayStartTime: d.business_day_start_time || '00:00',
          currency: d.currency || '',
          billingType: d.billing_type === 'prepaid' ? 'prepaid' : 'postpaid',
          serviceModel:
            d.service_model === 'qsr' || d.service_model === 'hybrid'
              ? d.service_model
              : 'finedine',
          tablesRequired: typeof d.tables_required === 'boolean' ? d.tables_required : true,
          posHomeView: normalizePosHomeView(d.pos_home_view),
          posFloorLayout: normalizePosFloorLayout(d.pos_floor_layout),
          taxRegistered:
            d.tax_registered === 'true' || d.tax_registered === true || d.tax_registered === 1,
          taxRegistrationNumber: d.tax_registration_number || '',
          businessAddress: d.business_address || '',
          businessPhone: d.business_phone || '',
          instagramHandle: d.instagram_handle || '',
          receiptLogo: d.receipt_logo || '',
          receiptLogoRaster: d.receipt_logo_raster || '',
          currencyDisplay:
            d.currency_display === 'toman'
              ? 'toman'
              : d.currency_display === 'toman_short'
                ? 'toman_short'
                : 'rial',
          numberDigits: d.number_digits === 'latin' ? 'latin' : 'locale',
          calendar:
            d.calendar === 'persian'
              ? 'persian'
              : d.calendar === 'gregorian'
                ? 'gregorian'
                : 'locale',
        };
        const mergedBusiness = mergeHydratedValues(
          businessFormRef.current,
          businessFormAtHydrationStart,
          loaded,
          hydrationTouchSnapshot,
        );
        setSavedBusiness(loaded);
        setForm(mergedBusiness);
        setTaxIdFormat(d.tax_id_format || null);
        setTaxIdFormatCountryCode(loaded.countryCode);
        const billDisplay = {
          billShowLogo: d.bill_show_logo === true,
          billShowName: d.bill_show_name !== false,
          billShowAddress: d.bill_show_address !== false,
          billShowPhone: d.bill_show_phone !== false,
          billShowTaxId: d.bill_show_tax_id === true,
          billShowTaxBreakdown: d.bill_show_tax_breakdown !== false,
          billShowCustomerName: d.bill_show_customer_name !== false,
          billShowCustomerPhone: d.bill_show_customer_phone !== false,
          billDeliveryShowCustomerPhoneAlways: d.bill_delivery_show_customer_phone_always !== false,
          billShowTableNumber: d.bill_show_table_number !== false,
          billShowLargeOrderNumber: d.bill_show_large_order_number !== false,
        };
        mergeHydratedPrinting(billDisplay, printingAtHydrationStart, hydrationTouchSnapshot);
        setSavedPrinting((previous) => ({ ...previous, ...billDisplay }));
        posSettings.hydrateReceiptSettings({
          ...d,
          ...billDisplay,
        });
        businessHydrated.current = true;
      })();
      businessHydrationPromise.current = promise;
      try {
        await promise;
      } catch (error) {
        if (businessHydrationPromise.current === promise) businessHydrationPromise.current = null;
        throw error;
      }
    };

    const loadCloud = async (required = false) => {
      const cloudSettingsAtHydrationStart = { ...cloudSettingsRef.current };
      const tenantId = tenantIdAtHydrationStart;
      if (cloudHydrationTenant.current !== tenantId) {
        cloudHydrationTenant.current = tenantId;
        cloudHydrationGeneration.current += 1;
        cloudHydrated.current = false;
        cloudHydrationSucceeded.current = false;
        cloudHydrationPromise.current = null;
        cloudRegistrationStatus.current = 'unregistered';
        setCloudPrivacyHydrated(false);
      }
      const loadGeneration = cloudHydrationGeneration.current;
      try {
        if (cloudHydrated.current) {
          if (required && !cloudHydrationSucceeded.current && active())
            throw new Error('Cloud hydration failed');
        } else {
          if (cloudHydrationPromise.current) {
            try {
              await cloudHydrationPromise.current;
            } catch (error) {
              if (cloudHydrationGeneration.current !== loadGeneration || !active()) return;
              if (!isRequestCancelled(error)) throw error;
            }
          }
          if (cloudHydrationGeneration.current !== loadGeneration || !active()) {
            return;
          }
          if (cloudHydrated.current) {
            if (required && !cloudHydrationSucceeded.current && active())
              throw new Error('Cloud hydration failed');
          } else {
            const requestGeneration = cloudHydrationGeneration.current;
            const promise = (async () => {
              const { data } = await get('/settings/cloud');
              if (!active()) {
                if (cloudHydrationGeneration.current === requestGeneration) {
                  cloudHydrationPromise.current = null;
                }
                return;
              }
              if (cloudHydrationGeneration.current !== requestGeneration) return;
              const settings = {
                cloud_api_key: data.cloud_api_key || '',
                cloud_store_id: data.cloud_store_id || '',
                cloud_sync_enabled: !!data.cloud_sync_enabled,
                cloud_last_sync: data.cloud_last_sync || null,
              };
              cloudRegistrationStatus.current = data.cloud_registration_status || 'unregistered';
              const mergedCloudSettings = mergeHydratedValues(
                cloudSettingsRef.current,
                cloudSettingsAtHydrationStart,
                settings,
                hydrationTouchSnapshot,
              );
              setCloudSettings(mergedCloudSettings);
              setSavedCloudSettings(settings);
              const nextCloudStatus = {
                cloud_registration_status: data.cloud_registration_status || 'unregistered',
                cloud_services_disabled_by_user: !!data.cloud_services_disabled_by_user,
                cloud_connected: !!data.cloud_connected,
                cloud_last_heartbeat: data.cloud_last_heartbeat || null,
                cloud_last_error: data.cloud_last_error || null,
                cloud_deletion_status: data.cloud_deletion_status || '',
              };
              setCloudStatus(nextCloudStatus);
              if (isOwnerForTenant(tenantId)) {
                syncCloudAttentionStatus(tenantId, nextCloudStatus);
              }
              cloudHydrationSucceeded.current = true;
              cloudHydrated.current = true;
            })();
            cloudHydrationPromise.current = promise;
            try {
              await promise;
            } catch (error) {
              if (cloudHydrationPromise.current === promise && isRequestCancelled(error)) {
                cloudHydrationPromise.current = null;
              }
              throw error;
            }
          }
        }
      } catch (error) {
        if (!active() || isRequestCancelled(error) || required) throw error;
        cloudHydrationSucceeded.current = false;
        cloudHydrated.current = true;
        cloudRegistrationStatus.current = 'unregistered';
        setCloudStatus((previous) => ({
          ...previous,
          cloud_registration_status: 'unregistered',
          cloud_connected: false,
        }));
      }
    };

    const loadPrinting = async (
      printingAtHydrationStart: PrintingForm,
      billFormAtHydrationStart: BillTemplateForm,
      canReadBusiness: boolean,
      canReadTemplates: boolean,
    ) => {
      let printingPayload: Record<string, unknown>;
      try {
        const res = await get('/settings/printing');
        if (!active()) return;
        printingPayload =
          res?.data && typeof res.data === 'object' ? (res.data as Record<string, unknown>) : {};
      } catch (error) {
        if (!isRequestCancelled(error) && active()) {
          printingHydratedRef.current = false;
          printingHydrationTenant.current = null;
          setPrintingHydrated(false);
          setPrintingHydrationFailed(true);
        }
        throw error;
      }

      const printingPatch: Partial<PrintingForm> = {};
      const booleanFieldMap: Array<
        [string, keyof PrintingForm, ((enabled: boolean) => void) | undefined]
      > = [
        ['auto_print_kot', 'autoPrintKot', posSettings.setAutoPrintKot],
        ['printer_use_unicode', 'printerUseUnicode', posSettings.setPrinterUseUnicode],
        ['printer_arabic_shaping', 'printerArabicShaping', posSettings.setPrinterArabicShaping],
        ['printer_trim_decimals', 'printerTrimDecimals', posSettings.setPrinterTrimDecimals],
        ['bill_show_logo', 'billShowLogo', posSettings.setBillShowLogo],
        ['bill_show_name', 'billShowName', posSettings.setBillShowName],
        ['bill_show_address', 'billShowAddress', posSettings.setBillShowAddress],
        ['bill_show_phone', 'billShowPhone', posSettings.setBillShowPhone],
        ['bill_show_tax_id', 'billShowTaxId', posSettings.setBillShowTaxId],
        ['bill_show_tax_breakdown', 'billShowTaxBreakdown', posSettings.setBillShowTaxBreakdown],
        ['bill_show_customer_name', 'billShowCustomerName', posSettings.setBillShowCustomerName],
        ['bill_show_customer_phone', 'billShowCustomerPhone', posSettings.setBillShowCustomerPhone],
        [
          'bill_delivery_show_customer_phone_always',
          'billDeliveryShowCustomerPhoneAlways',
          posSettings.setBillDeliveryShowCustomerPhoneAlways,
        ],
        ['bill_show_table_number', 'billShowTableNumber', posSettings.setBillShowTableNumber],
        [
          'bill_show_large_order_number',
          'billShowLargeOrderNumber',
          posSettings.setBillShowLargeOrderNumber,
        ],
      ];
      for (const [apiKey, formKey, setter] of booleanFieldMap) {
        const value = printingPayload[apiKey];
        if (typeof value === 'boolean') {
          setter?.(value);
          (printingPatch as Record<string, unknown>)[formKey] = value;
        }
      }

      if (typeof printingPayload.cash_drawer_pulse_enabled === 'boolean') {
        printingPatch.cashDrawerPulseEnabled = printingPayload.cash_drawer_pulse_enabled;
      }
      if (Array.isArray(printingPayload.cash_drawer_pulse_methods)) {
        const methods = printingPayload.cash_drawer_pulse_methods;
        const valid = methods.filter((method): method is string => typeof method === 'string');
        printingPatch.cashDrawerPulseMethods =
          methods.length > 0 && valid.length === 0 ? ['cash', 'card'] : valid;
      }

      const billPolicy = parseStoredReceiptLanguagePolicy(printingPayload.bill_language_policy);
      if (billPolicy) {
        posSettings.setBillLanguagePolicy(billPolicy);
        printingPatch.receiptPrimaryLanguage =
          billPolicy.primary.mode === 'fixed' ? billPolicy.primary.language : 'inherit';
        printingPatch.receiptSecondLanguage = billPolicy.additional[0] ?? 'none';
      }
      const kotPolicy = parseStoredKotLanguagePolicy(printingPayload.kot_language_policy);
      if (kotPolicy) {
        posSettings.setKotLanguagePolicy(kotPolicy);
        printingPatch.kotLanguage =
          kotPolicy.primary.mode === 'fixed' ? kotPolicy.primary.language : 'inherit';
      }
      if (Object.prototype.hasOwnProperty.call(printingPayload, 'z_report_language_policy')) {
        if (printingPayload.z_report_language_policy === null) {
          setZReportLanguagePolicyLoaded(true);
        } else {
          const zReportPolicy = parseStoredReceiptLanguagePolicy(
            printingPayload.z_report_language_policy,
          );
          if (zReportPolicy) {
            printingPatch.zReportPrimaryLanguage =
              zReportPolicy.primary.mode === 'fixed' ? zReportPolicy.primary.language : 'inherit';
            printingPatch.zReportSecondLanguage = zReportPolicy.additional[0] ?? 'none';
            setZReportLanguagePolicyLoaded(true);
          }
        }
      }
      if (!canReadBusiness && typeof printingPayload.kot_printing_enabled === 'boolean') {
        applyHydratedKitchenSetting('kotPrintingEnabled', printingPayload.kot_printing_enabled);
      }
      if (!canReadBusiness && typeof printingPayload.kds_enabled === 'boolean') {
        applyHydratedKitchenSetting('kdsEnabled', printingPayload.kds_enabled);
      }

      if (Object.keys(printingPatch).length > 0) {
        mergeHydratedPrinting(printingPatch, printingAtHydrationStart, hydrationTouchSnapshot);
        setSavedPrinting((p) => ({ ...p, ...printingPatch }));
      }
      printingHydratedRef.current = true;
      printingHydrationTenant.current = tenantIdAtHydrationStart;
      setPrintingHydrated(true);
      setPrintingHydrationFailed(false);

      const [templatesResponse, templateResponse, footerResponse] = await Promise.all([
        canReadTemplates ? readOptional('/settings/bill-templates') : Promise.resolve(null),
        canReadBusiness ? readOptional('/settings/bill_template') : Promise.resolve(null),
        canReadBusiness ? readOptional('/settings/bill_footer_message') : Promise.resolve(null),
      ]);
      if (!active()) return;
      const pluginCards: TemplateCard[] = (templatesResponse?.data?.plugins || []).map(
        (template: {
          id: string;
          displayName: string;
          country: string;
          paperColumns: number[];
        }) => ({
          id: template.id,
          displayName: template.displayName,
          preview: `  ${template.displayName}\n-----------\nTax invoice\n${template.country} · ${template.paperColumns.join('/')} cols\n-----------\nTOTAL`,
          source: 'plugin' as const,
          selectionSource: 'pack' as const,
          description: `${template.country} tax template · ${template.paperColumns.join(', ')} columns`,
        }),
      );
      const merchantCards: TemplateCard[] = (templatesResponse?.data?.merchant || [])
        .filter((template: { status: string }) => template.status === 'active')
        .map(
          (template: {
            id: string;
            displayName: string;
            origin: 'created' | 'imported' | 'cloned';
            documentType: string;
          }) => ({
            id: template.id,
            displayName: template.displayName,
            preview: `  ${template.displayName}\n-----------\nReceipt\n${template.documentType} · custom blocks\n-----------\nTOTAL`,
            source: 'merchant' as const,
            selectionSource: 'merchant' as const,
            description: t('billTemplateMerchantDesc'),
            originBadgeKey:
              template.origin === 'cloned'
                ? ('billTemplateMerchantCloned' as const)
                : template.origin === 'imported'
                  ? ('billTemplateMerchantImported' as const)
                  : ('billTemplateMerchantCreated' as const),
          }),
        );
      const cards = [...TEMPLATE_CARDS, ...pluginCards, ...merchantCards];
      setBillTemplateCards(cards);
      let storedId: unknown = templateResponse?.data.setting?.value;
      let storedSource: string | null = null;
      if (typeof storedId === 'string' && storedId.trim().startsWith('{')) {
        try {
          const parsed = JSON.parse(storedId) as { source?: unknown; id?: unknown };
          if (
            parsed &&
            typeof parsed === 'object' &&
            typeof parsed.id === 'string' &&
            (parsed.source === 'core' || parsed.source === 'pack' || parsed.source === 'merchant')
          ) {
            storedId = parsed.id;
            storedSource = parsed.source;
          }
        } catch {
          /* keep raw value */
        }
      }
      const candidateCard =
        typeof storedId === 'string' ? cards.find((card) => card.id === storedId) : undefined;
      const matchedCard =
        candidateCard && storedSource !== null && candidateCard.selectionSource !== storedSource
          ? cards.find(
              (card) => card.id === candidateCard.id && card.selectionSource === storedSource,
            )
          : candidateCard;
      const billTemplate: BillTemplate = matchedCard ? matchedCard.id : 'classic';
      const billTemplateSource: 'core' | 'pack' | 'merchant' = matchedCard
        ? matchedCard.selectionSource
        : 'core';
      const billFooterMessage =
        footerResponse?.data.setting?.value ?? posSettings.billFooterMessage;
      const loadedBillForm = { billTemplate, billTemplateSource, billFooterMessage };
      posSettings.setBillTemplate(billTemplate);
      posSettings.setBillTemplateSource(billTemplateSource);
      posSettings.setBillFooterMessage(billFooterMessage);
      const mergedBillForm = mergeHydratedValues(
        billFormRef.current,
        billFormAtHydrationStart,
        loadedBillForm,
        hydrationTouchSnapshot,
      );
      setBillForm(mergedBillForm);
      setSavedBillForm(loadedBillForm);
    };

    try {
      if (tab === 'store') {
        const orderNumberAtHydrationStart = { ...orderNumberFormRef.current };
        await loadBusiness();
        const { data } = await get('/settings/order-numbering');
        if (!active()) return;
        const loaded: OrderNumberForm = {
          prefix:
            data.order_number_prefix == null
              ? 'ORD'
              : sanitizeStoredNumberPrefix(data.order_number_prefix),
          includeDate: data.order_number_include_date !== false,
          resetDaily: data.order_number_reset_daily !== false,
          invoicePrefix:
            data.invoice_number_prefix == null
              ? 'INV'
              : sanitizeStoredNumberPrefix(data.invoice_number_prefix),
          invoiceIncludePeriod: data.invoice_number_include_period !== false,
          invoiceResetPeriod: (data.invoice_number_reset_period || 'daily') as InvoiceResetPeriod,
          invoiceFinancialYearStartMonth: Number(data.invoice_financial_year_start_month) || 4,
          invoiceFinancialYearStartDay: Number(data.invoice_financial_year_start_day) || 1,
        };
        const mergedOrderNumbering = mergeHydratedValues(
          orderNumberFormRef.current,
          orderNumberAtHydrationStart,
          loaded,
          hydrationTouchSnapshot,
        );
        setOrderNumberForm(mergedOrderNumbering);
        setSavedOrderNumberForm(loaded);
        return;
      }
      if (tab === 'receipts-printers') {
        const printingAtHydrationStart = { ...printingFormRef.current };
        const billFormAtHydrationStart = { ...billFormRef.current };
        const canReadBusiness = tenantCan(currentTenant, 'settings.view');
        const canReadTemplates = tenantCan(currentTenant, 'print-templates.view');
        await Promise.all([
          canReadBusiness ? loadBusiness() : Promise.resolve(),
          fetchPrinters(signal),
          canManagePrinters || canReadBusiness
            ? loadPrinting(
                printingAtHydrationStart,
                billFormAtHydrationStart,
                canReadBusiness,
                canReadTemplates,
              )
            : Promise.resolve(),
          ...(canReadBusiness
            ? [
                readOptional('/settings/kot_printing_enabled').then((res) => {
                  if (!active()) return;
                  applyHydratedKitchenSetting(
                    'kotPrintingEnabled',
                    res?.data.setting?.value !== 'false',
                  );
                }),
                readOptional('/settings/kds_enabled').then((res) => {
                  if (!active()) return;
                  applyHydratedKitchenSetting('kdsEnabled', res?.data.setting?.value !== 'false');
                }),
              ]
            : []),
        ]);
        return;
      }
      if (tab === 'kitchen-stations') {
        const kdsRes = await readOptional('/settings/kds_enabled');
        if (!active()) return;
        applyHydratedKitchenSetting('kdsEnabled', kdsRes?.data.setting?.value !== 'false');
        if (!canManageKitchenStations) return;

        const [stationsLoaded, categoriesLoaded, staffLoaded, printersLoaded] = await Promise.all([
          fetchStations(signal),
          fetchStationCategories(signal),
          fetchStationStaff(signal),
          fetchPrinters(signal).then(() => true),
        ]);
        if (!stationsLoaded || !categoriesLoaded || !staffLoaded || !printersLoaded) {
          throw new Error('Kitchen station hydration failed');
        }
        return;
      }
      if (tab === 'kds') {
        const [kdsInfoLoaded, settingLoaded, kotSettingLoaded, deliverySettingLoaded] =
          await Promise.all([
            fetchKdsInfo(signal),
            get('/settings/kds_enabled')
              .then((res) => {
                if (!active()) return false;
                applyHydratedKitchenSetting('kdsEnabled', res.data.setting?.value !== 'false');
                return true;
              })
              .catch((error) => {
                if (isRequestCancelled(error)) throw error;
                return false;
              }),
            readOptional('/settings/kot_printing_enabled')
              .then((res) => {
                if (!active()) return false;
                applyHydratedKitchenSetting(
                  'kotPrintingEnabled',
                  res?.data.setting?.value !== 'false',
                );
                return true;
              })
              .catch((error) => {
                if (isRequestCancelled(error)) throw error;
                return false;
              }),
            get('/settings/require_kitchen_delivered_before_settlement')
              .then((res) => {
                if (!active()) return false;
                applyHydratedKitchenSetting(
                  'requireKitchenDelivered',
                  res.data.setting?.value === 'true',
                );
                return true;
              })
              .catch((error) => {
                if (isRequestCancelled(error)) throw error;
                return false;
              }),
          ]);
        if (!kdsInfoLoaded || !settingLoaded || !kotSettingLoaded || !deliverySettingLoaded) {
          throw new Error('KDS hydration failed');
        }
        return;
      }
      if (tab === 'pos') {
        const [res, refundsRes] = await Promise.all([
          readOptional('/settings/scheduled_orders_enabled'),
          readOptional('/settings/refunds'),
        ]);
        if (active()) {
          setScheduledOrdersEnabled(res?.data?.setting?.value === 'true');
          if (refundsRes?.data) {
            if (!isHydrationTouched('refundManagerEnabled')) {
              setRefundManagerEnabled(refundsRes.data.refund_manager_enabled !== false);
            }
            if (
              !isHydrationTouched('refundManagerWindow') &&
              (refundsRes.data.refund_manager_window === '30m' ||
                refundsRes.data.refund_manager_window === '1h' ||
                refundsRes.data.refund_manager_window === '2h' ||
                refundsRes.data.refund_manager_window === '4h' ||
                refundsRes.data.refund_manager_window === 'same_business_day')
            ) {
              setRefundManagerWindow(refundsRes.data.refund_manager_window);
            }
          }
          setRefundPolicyHydrated(true);
        }
        return;
      }
      if (tab === 'server-app') {
        const [{ data }, { data: billPrintData }] = await Promise.all([
          get('/settings/server_app_enabled'),
          get('/settings/server_app_bill_printing_enabled'),
        ]);
        if (active()) {
          setServerAppEnabledSetting(data.setting?.value !== 'false');
          setServerAppBillPrintingEnabledSetting(billPrintData.setting?.value === 'true');
        }
        return;
      }
      if (tab === 'loyalty') {
        const loyaltyAtHydrationStart = { ...loyaltyFormRef.current };
        const [loyaltyResponse, candidatesResponse] = await Promise.all([
          get('/settings/loyalty'),
          canManageCatalog
            ? get('/products/loyalty/global-rate-candidates')
            : Promise.resolve({ data: { count: 0 } }),
        ]);
        if (!active()) return;
        const loadedLoyalty = {
          loyaltyEnabled: !!loyaltyResponse.data.loyalty_enabled,
          globalCashbackPercent: String(loyaltyResponse.data.global_cashback_percent ?? 0),
        };
        const mergedLoyalty = mergeHydratedValues(
          loyaltyFormRef.current,
          loyaltyAtHydrationStart,
          loadedLoyalty,
          hydrationTouchSnapshot,
        );
        setLoyaltyEnabled(mergedLoyalty.loyaltyEnabled);
        setSavedLoyaltyEnabled(loadedLoyalty.loyaltyEnabled);
        setGlobalCashbackPercent(mergedLoyalty.globalCashbackPercent);
        setSavedGlobalCashbackPercent(loadedLoyalty.globalCashbackPercent);
        setGlobalRateCandidates(Number(candidatesResponse.data.count) || 0);
        return;
      }
      if (tab === 'discounts') {
        const discountAtHydrationStart = { ...discountFormRef.current };
        const { data } = await get('/settings/discount');
        if (!active()) return;
        const loadedDiscount = { ...discountAtHydrationStart };
        if (data.discount_max_percentage !== undefined)
          loadedDiscount.discountMaxPct = normalizeDiscountPercentage(data.discount_max_percentage);
        if (data.discount_max_amount !== undefined)
          loadedDiscount.discountMaxAmount = normalizeDiscountAmount(data.discount_max_amount);
        if (data.discount_mode) loadedDiscount.discountMode = data.discount_mode;
        if (data.discount_requires_approval !== undefined)
          loadedDiscount.discountRequiresApproval = !!data.discount_requires_approval;
        const mergedDiscount = mergeHydratedValues(
          discountFormRef.current,
          discountAtHydrationStart,
          loadedDiscount,
          hydrationTouchSnapshot,
        );
        setDiscountMaxPct(mergedDiscount.discountMaxPct);
        setSavedDiscountMaxPct(loadedDiscount.discountMaxPct);
        setDiscountMaxAmount(mergedDiscount.discountMaxAmount);
        setSavedDiscountMaxAmount(loadedDiscount.discountMaxAmount);
        setDiscountMode(mergedDiscount.discountMode);
        setSavedDiscountMode(loadedDiscount.discountMode);
        setDiscountRequiresApproval(mergedDiscount.discountRequiresApproval);
        setSavedDiscountRequiresApproval(loadedDiscount.discountRequiresApproval);
        return;
      }
      if (tab === 'privacy') {
        setCloudPrivacyHydrated(false);
        const [analyticsResponse, telemetryResponse, diagnosticsResponse] = await Promise.all([
          get('/settings/product-analytics').catch(() => null),
          get('/settings/telemetry_enabled').catch(() => null),
          get('/settings/diagnostics_consent').catch(() => null),
        ]);
        if (!active()) return;
        setAnalyticsLevel(
          analyticsResponse?.data?.level ??
            (telemetryResponse?.data.setting?.value === 'true' ? 'anonymous' : 'off'),
        );
        setDiagnosticsConsent(
          diagnosticsResponse ? diagnosticsResponse.data.setting?.value !== 'false' : true,
        );
        const [cloudLoaded, accountLoaded] = await Promise.all([
          canManageCloud
            ? loadCloud(true)
                .then(() => true)
                .catch((error) => {
                  if (isRequestCancelled(error)) throw error;
                  return false;
                })
            : Promise.resolve(true),
          isOwner ? fetchCloudAccount(signal) : Promise.resolve(true),
        ]);
        if (!cloudLoaded || !accountLoaded) throw new Error('Privacy hydration failed');
        if (active()) setCloudPrivacyHydrated(true);
        return;
      }
      if (tab === 'data') {
        if (!canManageDatabase) return;
        const [masterPinLoaded, backupsLoaded] = await Promise.all([
          fetchMasterPinStatus(signal),
          fetchBackups(signal),
        ]);
        if (!masterPinLoaded || !backupsLoaded) throw new Error('Data hydration failed');
        if (canManageGoogleDrive) {
          // Drive status stays optional: awaiting it would gate tab caching on a slow
          // integration call and re-request it on every revisit.
          void fetchGoogleDriveStatus(signal)
            .then((driveReady) =>
              driveReady && active() ? fetchRemoteGoogleDriveBackups() : undefined,
            )
            .catch(() => {});
        }
        return;
      }
      if (tab === 'account') {
        if (isOwner) await fetchCloudAccount(signal);
        return;
      }
      if (tab === 'about') {
        setMoreAppsLoading(true);
        try {
          const moreAppsResponse = await get('/more-apps');
          if (active()) {
            setMoreApps(moreAppsResponse.data.apps || []);
          }
        } catch (error) {
          if (isRequestCancelled(error)) throw error;
        } finally {
          if (active()) setMoreAppsLoading(false);
        }
        return;
      }
      if (tab === 'mobile-access') {
        if (includeStatusOnly && canManageMobileAccess) {
          try {
            const revfloResponse = await get('/more-apps/revflo');
            if (active()) setRevflo(revfloResponse.data.app || null);
          } catch (error) {
            if (isRequestCancelled(error)) throw error;
          }
        }
        if (canManageCloud || canManageMobileAccess) {
          await loadCloud(!includeStatusOnly && canManageCloud);
        }
      }
    } catch (error) {
      if (!isRequestCancelled(error) && active()) {
        // Individual Settings sections are best-effort; the panel remains usable
        // and its existing manual refresh actions remain available.
      }
      throw error;
    }
  };

  const startSettingsTabLoad = (
    tab: string,
    controller: AbortController,
    includeStatusOnly = true,
  ): Promise<void> => {
    const tenantId = currentTenant?.id;
    if (!tenantId) return Promise.resolve();
    const { signal } = controller;
    const key = `${tenantId}:${tab}${tab === 'mobile-access' && !includeStatusOnly ? ':status' : ''}`;
    const requiresCloudHydration =
      tab === 'mobile-access' && !includeStatusOnly && !cloudHydrationSucceeded.current;
    if (loadedSettingsTabs.current.has(key) && !requiresCloudHydration) return Promise.resolve();
    const existing = settingsTabLoadPromises.current.get(key);
    if (existing) return existing;
    const promise = loadSettingsTab(tab, signal, includeStatusOnly).then(() => {
      if (!signal.aborted) loadedSettingsTabs.current.add(key);
    });
    settingsTabLoadPromises.current.set(key, promise);
    settingsTabLoadControllers.current.set(key, controller);
    void promise.then(
      () => {
        if (settingsTabLoadPromises.current.get(key) === promise) {
          settingsTabLoadPromises.current.delete(key);
          if (settingsTabLoadControllers.current.get(key) === controller) {
            settingsTabLoadControllers.current.delete(key);
          }
        }
      },
      () => {
        if (settingsTabLoadPromises.current.get(key) === promise) {
          settingsTabLoadPromises.current.delete(key);
          if (settingsTabLoadControllers.current.get(key) === controller) {
            settingsTabLoadControllers.current.delete(key);
          }
        }
      },
    );
    return promise;
  };

  useEffect(() => {
    if (!currentTenant?.id) return;
    const key = `${currentTenant.id}:${activeTab}`;
    if (loadedSettingsTabs.current.has(key)) return;
    const tabLoadPromises = settingsTabLoadPromises.current;
    const tabLoadControllers = settingsTabLoadControllers.current;
    const controller = new AbortController();
    void startSettingsTabLoad(activeTab, controller).catch(() => {});
    return () => {
      controller.abort();
      if (tabLoadPromises.has(key)) {
        tabLoadPromises.delete(key);
      }
      if (tabLoadControllers.get(key) === controller) {
        tabLoadControllers.delete(key);
      }
    };
    // The tab and tenant identity are the intentional hydration boundaries.
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [activeTab, currentTenant?.id, isOwner]);

  useEffect(() => {
    mobileAccessRequestGeneration.current += 1;
    mobileAccessRequestController.current?.abort();
    mobileAccessRequestController.current = null;
    return () => {
      mobileAccessRequestGeneration.current += 1;
      mobileAccessRequestController.current?.abort();
      mobileAccessRequestController.current = null;
    };
  }, [activeTab, currentTenant?.id]);

  useEffect(() => {
    if (requestedAction !== 'health-check' || !currentTenant?.id || !canManageDatabase) return;
    const key = `${currentTenant.id}:health-check`;
    if (healthCheckLoaded.current === key) return;
    const controller = new AbortController();
    api
      .get('/db-tools/health-check', { signal: controller.signal })
      .then(({ data }) => {
        if (controller.signal.aborted) return;
        healthCheckLoaded.current = key;
        setHealthReport(data);
      })
      .catch((error) => {
        if (!isRequestCancelled(error) && !controller.signal.aborted) {
          toast.error(t('healthCheckFailed'));
          setHealthCheckOpen(false);
        }
      });
    return () => controller.abort();
  }, [activeTab, canManageDatabase, currentTenant?.id, requestedAction, t]);

  // Restore a backup file the operator picks from anywhere on disk. This is the
  // path a shop on Windows needs so nobody has to hand-copy flo.db over the live
  // database; the app closes and reopens the database itself.
  const handleRestoreFromFile = useCallback(async () => {
    if (!canManageDatabase) return;
    if (!window.electronAPI?.pickRestoreFile) {
      toast.error(tCommon('notAvailable'));
      return;
    }
    const picked = await window.electronAPI.pickRestoreFile();
    if (picked.canceled || !picked.path || !picked.token) return;

    const fileName = picked.path.split(/[\\/]/).pop() || picked.path;
    const ok = await confirm(
      `${t('restoreConfirm', { fileName })}\n\n${t('restoreReplacesDetail')}\n\n${t('restoreKeepsDetail')}\n\n${t('restoreSafetyCopyDetail')}`,
      { title: t('confirmRestoreTitle'), confirmLabel: t('restoreBackup'), destructive: true },
    );
    if (!ok) return;

    try {
      const { data } = await api.post('/db/restore', {
        confirmation: RESTORE_CONFIRMATION,
        selection_token: picked.token,
      });
      toast.success(tRestore('success'));
      setTimeout(() => window.location.reload(), 1500);
      return data;
    } catch (error) {
      const detail = axios.isAxiosError(error)
        ? (error.response?.data as { error?: string } | undefined)?.error
        : undefined;
      toast.error(detail || t('restoreFailedGeneric'));
    }
  }, [canManageDatabase, confirm, t, tCommon, tRestore]);

  useEffect(() => {
    if (requestedAction !== 'restore-from-file') return;
    // Consume the deep link exactly once, before the work runs. Stripping the
    // parameter first is what keeps a finished restore from reopening the picker
    // when the page reloads, and it leaves no armed parameter behind when the
    // operator cancels, so the next menu click lands on a different address and
    // fires the action again.
    router.replace(`/settings?tab=${activeTabRef.current || 'data'}`, { scroll: false });
    if (!canManageDatabase) return;
    void handleRestoreFromFile();
  }, [canManageDatabase, requestedAction, handleRestoreFromFile, router]);

  const saveCloud = async (silent = false) => {
    if (!canManageCloud) return;
    const tenantId = getActiveTenantId();
    if (tenantId === null) return;
    setSavingCloud(true);
    try {
      const resumingStoppedCloud = cloudServicesStopped && cloudSettings.cloud_sync_enabled;
      const res = await api.put('/settings/cloud', {
        cloud_sync_enabled: cloudSettings.cloud_sync_enabled,
        cloud_reports_enabled: resumingStoppedCloud ? true : undefined,
        cloud_command_polling_enabled: resumingStoppedCloud ? true : undefined,
      });
      if (getActiveTenantId() !== tenantId) return;
      const next = { ...cloudSettings, ...res.data };
      setCloudSettings(next);
      setSavedCloudSettings(next);
      const nextCloudStatus = {
        cloud_registration_status: res.data.cloud_registration_status || 'unregistered',
        cloud_services_disabled_by_user: !!res.data.cloud_services_disabled_by_user,
        cloud_connected: !!res.data.cloud_connected,
        cloud_last_heartbeat: res.data.cloud_last_heartbeat || null,
        cloud_last_error: res.data.cloud_last_error || null,
        cloud_deletion_status: res.data.cloud_deletion_status || '',
      };
      setCloudStatus(nextCloudStatus);
      if (isOwnerForTenant(tenantId)) syncCloudAttentionStatus(tenantId, nextCloudStatus);
      await fetchCloudAccount();
      if (getActiveTenantId() !== tenantId) return;
      notifyCloudAccountStatusChanged();
      if (!silent) toast.success(t('cloudSaved'));
    } catch (err) {
      if (!silent && getActiveTenantId() === tenantId) toast.error(t('cloudSaveFailed'));
      throw err;
    } finally {
      setSavingCloud(false);
    }
  };

  const resetCloud = () => {
    setCloudSettings(savedCloudSettings);
  };

  const registerCloud = async (email: string) => {
    if (!canManageCloud) return;
    const tenantId = getActiveTenantId();
    if (tenantId === null) return;
    setRegisteringCloud(true);
    try {
      const res = await api.post('/settings/cloud/register', { email });
      if (getActiveTenantId() !== tenantId) return;
      const registrationStatus = res.data.cloud_registration_status || 'unregistered';
      cloudRegistrationStatus.current = registrationStatus;
      cloudHydrationGeneration.current += 1;
      cloudHydrated.current = false;
      cloudHydrationSucceeded.current = false;
      cloudHydrationPromise.current = null;
      const nextCloudStatus = {
        cloud_registration_status: registrationStatus,
        cloud_services_disabled_by_user: !!res.data.cloud_services_disabled_by_user,
        cloud_connected: !!res.data.cloud_connected,
        cloud_last_heartbeat: res.data.cloud_last_heartbeat || null,
        cloud_last_error: res.data.cloud_last_error || null,
        cloud_deletion_status: res.data.cloud_deletion_status || '',
      };
      setCloudStatus(nextCloudStatus);
      if (isOwnerForTenant(tenantId)) syncCloudAttentionStatus(tenantId, nextCloudStatus);
      setCloudSettings((prev) => ({
        ...prev,
        cloud_api_key: res.data.cloud_api_key || prev.cloud_api_key,
        cloud_store_id: res.data.cloud_store_id || prev.cloud_store_id,
      }));
      await fetchCloudAccount();
      if (getActiveTenantId() !== tenantId) return;
      notifyCloudAccountStatusChanged();
      if (registrationStatus === 'registered') {
        const mobileAccessKeys = [`${tenantId}:mobile-access`, `${tenantId}:mobile-access:status`];
        mobileAccessKeys.forEach((key) => {
          settingsTabLoadControllers.current.get(key)?.abort();
          settingsTabLoadControllers.current.delete(key);
          settingsTabLoadPromises.current.delete(key);
          loadedSettingsTabs.current.delete(key);
        });
        if (activeTabRef.current === 'mobile-access') {
          const controller = new AbortController();
          mobileAccessRequestController.current = controller;
          try {
            await startSettingsTabLoad('mobile-access', controller);
          } finally {
            if (mobileAccessRequestController.current === controller) {
              mobileAccessRequestController.current = null;
            }
            controller.abort();
          }
        }
        if (getActiveTenantId() === tenantId) {
          toast.success(t('cloudRegistrationSuccess'));
        }
      }
    } catch (error) {
      if (isRequestCancelled(error)) return;
      if (getActiveTenantId() === tenantId) {
        toast.error(t('cloudRegistrationFailed'));
      }
    } finally {
      setRegisteringCloud(false);
    }
  };

  const saveAnalyticsLevel = async (level: ProductAnalyticsLevel) => {
    if (!isAdmin) return;
    const previous = analyticsLevel;
    setAnalyticsLevel(level);
    setSavingAnalytics(true);
    try {
      await api.put('/settings/product-analytics', { level });
    } catch {
      setAnalyticsLevel(previous);
      toast.error(t('saveFailed'));
    } finally {
      setSavingAnalytics(false);
    }
  };

  const saveDiagnosticsConsent = async (enabled: boolean) => {
    if (!isAdmin) return;
    const previous = diagnosticsConsent;
    setDiagnosticsConsent(enabled);
    setSavingDiagnosticsConsent(true);
    try {
      await api.put('/settings/diagnostics_consent', { value: enabled ? 'true' : 'false' });
    } catch {
      setDiagnosticsConsent(previous);
      toast.error(t('saveFailed'));
    } finally {
      setSavingDiagnosticsConsent(false);
    }
  };

  const connectGoogleDrive = async () => {
    if (!canManageGoogleDrive) return;
    const confirmationMessage = `${t('googleDrivePrivacyAcknowledgement')}\n\n⚠️ ${t('googleDrivePermissionNotice')}`;
    const acknowledged = await confirm(confirmationMessage, {
      title: t('googleDrivePrivacyWarningTitle'),
      confirmLabel: t('googleDriveAcknowledge'),
    });
    if (!acknowledged) return;
    driveBackupsGenerationRef.current += 1;
    setRemoteBackups([]);
    setRemoteBackupsLoading(false);
    setRemoteBackupsLoadingMore(false);
    setRemoteBackupsNextCursor(null);
    setRemoteBackupsHasMore(false);
    setRemoteBackupsLoadMoreError(null);
    setGoogleDriveDestinations([]);
    setConnectingGoogleDrive(true);
    try {
      const res = await api.post('/settings/google-drive/connect', {
        warning_acknowledged: true,
        allow_switch: true,
      });
      setGoogleDriveStatus((prev) => ({ ...prev, ...res.data }));
      void fetchRemoteGoogleDriveBackups();
      toast.success(t('googleDriveConnectedSuccess'));
      fetchBackups();
    } catch (err: unknown) {
      const errorCode = (err as { response?: { data?: { error?: string } } })?.response?.data
        ?.error;
      if (errorCode === 'permission_denied') {
        toast.error(t('googleDrivePermissionDenied'), { duration: 6000 });
      } else {
        toast.error(t('googleDriveConnectFailed'));
      }
    } finally {
      setConnectingGoogleDrive(false);
    }
  };

  const disconnectGoogleDrive = async () => {
    const ok = await confirm(t('googleDriveDisconnectConfirm'), {
      confirmLabel: t('googleDriveDisconnect'),
      destructive: true,
    });
    if (!ok) return;
    setDisconnectingGoogleDrive(true);
    try {
      const res = await api.post('/settings/google-drive/disconnect');
      setGoogleDriveStatus((prev) => ({ ...prev, ...res.data }));
      driveBackupsGenerationRef.current += 1;
      setRemoteBackups([]);
      setRemoteBackupsLoading(false);
      setRemoteBackupsLoadingMore(false);
      setRemoteBackupsNextCursor(null);
      setRemoteBackupsHasMore(false);
      setRemoteBackupsLoadMoreError(null);
      setGoogleDriveDestinations([]);
      if (res.data?.revoke_status === 'unconfirmed') toast.error(t('googleDriveRevokePending'));
      else toast.success(t('googleDriveDisconnectedSuccess'));
    } catch {
      toast.error(t('googleDriveDisconnectFailed'));
    } finally {
      setDisconnectingGoogleDrive(false);
    }
  };

  const backupToGoogleDriveNow = async () => {
    const acknowledged = await confirm(t('googleDrivePrivacyAcknowledgement'), {
      title: t('googleDrivePrivacyWarningTitle'),
      confirmLabel: t('googleDriveAcknowledge'),
    });
    if (!acknowledged) return;
    setBackingUpGoogleDrive(true);
    try {
      const res = await api.post('/settings/google-drive/backup-now', {
        warning_acknowledged: true,
      });
      setGoogleDriveStatus((prev) => ({ ...prev, ...res.data }));
      const jobId = res.data?.job?.id;
      if (typeof jobId !== 'string') {
        toast.success(t('googleDriveBackupQueued'));
        return;
      }
      while (true) {
        await new Promise((resolve) =>
          window.setTimeout(resolve, GOOGLE_DRIVE_JOB_POLL_INTERVAL_MS),
        );
        const job = await fetchGoogleDriveJob(jobId);
        if (!job) throw new Error('Google Drive backup job was not found');
        setGoogleDriveStatus((previous) => ({ ...previous, job }));
        if (job.state === 'succeeded' || job.state === 'retention_pending') {
          await Promise.all([fetchGoogleDriveStatus(), fetchRemoteGoogleDriveBackups()]);
          if (job.state === 'retention_pending') toast(t('googleDriveRetentionPending'));
          else toast.success(t('googleDriveBackupSuccess'));
          return;
        }
        if (
          job.state === 'failed' ||
          job.state === 'cancelled' ||
          job.state === 'offline_pending'
        ) {
          await fetchGoogleDriveStatus();
          toast.error(
            t(
              job.state === 'offline_pending'
                ? 'googleDriveBackupRetryPending'
                : 'googleDriveBackupFailed',
            ),
          );
          return;
        }
      }
    } catch {
      toast.error(t('googleDriveBackupFailed'));
      fetchGoogleDriveStatus();
    } finally {
      setBackingUpGoogleDrive(false);
    }
  };

  const restoreRemoteGoogleDriveBackup = async (backup: GoogleDriveRemoteBackup) => {
    if (masterPinStatus.available && !masterPinStatus.isSet) {
      toast.error(t('setMasterPinFirst'));
      return;
    }
    if (!masterPinStatus.available) {
      toast.error(tCommon('notAvailable'));
      return;
    }
    const message = `${t('restoreConfirm', { fileName: backup.name })}\n\n${t('googleDriveRestoreNotice')}`;
    const ok = await confirm(message, {
      title: t('googleDriveRestoreTitle'),
      confirmLabel: t('googleDriveRestore'),
      destructive: true,
    });
    if (!ok) return;

    setPinGate({
      mode: 'restore-google-drive',
      payload: { fileId: backup.id, sha256: backup.sha256 },
    });
  };

  const updateGoogleDrivePrefs = async (patch: {
    frequency?: 'daily' | 'weekly';
    retention_count?: number;
  }) => {
    const previous = googleDriveStatus;
    setGoogleDriveStatus((prev) => ({ ...prev, ...patch }));
    setSavingGoogleDrivePrefs(true);
    try {
      const res = await api.put('/settings/google-drive', patch);
      setGoogleDriveStatus((prev) => ({ ...prev, ...res.data }));
    } catch {
      setGoogleDriveStatus(previous);
      toast.error(t('googleDriveSavePreferencesFailed'));
    } finally {
      setSavingGoogleDrivePrefs(false);
    }
  };

  const createGoogleDriveDestination = async () => {
    setManagingGoogleDriveDestination(true);
    try {
      const res = await api.post('/settings/google-drive/destinations');
      setGoogleDriveStatus((previous) => ({ ...previous, ...res.data }));
      await fetchGoogleDriveDestinations();
      toast.success(t('googleDriveDestinationCreated'));
    } catch {
      toast.error(t('googleDriveDestinationCreateFailed'));
    } finally {
      setManagingGoogleDriveDestination(false);
    }
  };

  const selectGoogleDriveDestination = async (folderId: string) => {
    const destination = googleDriveDestinations.find((candidate) => candidate.id === folderId);
    if (!destination) {
      toast.error(t('googleDriveDestinationSelectFailed'));
      return;
    }
    const previous = googleDriveStatus;
    setManagingGoogleDriveDestination(true);
    try {
      const res = await api.put('/settings/google-drive', {
        destination_folder_id: destination.id,
      });
      setGoogleDriveStatus((current) => ({ ...current, ...res.data }));
      await fetchGoogleDriveDestinations();
    } catch {
      setGoogleDriveStatus(previous);
      toast.error(t('googleDriveDestinationSelectFailed'));
    } finally {
      setManagingGoogleDriveDestination(false);
    }
  };

  const reconcileKitchenSetting = async (
    field: 'kdsEnabled' | 'kotPrintingEnabled' | 'requireKitchenDelivered',
    saveTenantId: number | null,
    failedVersion: number,
  ) => {
    const isStillCurrentFailure = () =>
      getActiveTenantId() === saveTenantId &&
      (pendingKitchenSaves.current.get(field) || 0) === 0 &&
      (hydrationTouchVersions.current.get(field) || 0) === failedVersion &&
      (confirmedKitchenVersions.current.get(field) || 0) < failedVersion;

    if (!isStillCurrentFailure()) return;

    const path =
      field === 'kdsEnabled'
        ? '/settings/kds_enabled'
        : field === 'kotPrintingEnabled'
          ? '/settings/kot_printing_enabled'
          : '/settings/require_kitchen_delivered_before_settlement';

    try {
      const res = await api.get(path);
      if (!isStillCurrentFailure()) return;
      const rawValue = res?.data?.setting?.value;
      const authoritative =
        field === 'requireKitchenDelivered' ? rawValue === 'true' : rawValue !== 'false';
      if (confirmedKitchenSettings.current.tenantId !== saveTenantId) {
        confirmedKitchenSettings.current = { tenantId: saveTenantId };
      }
      confirmedKitchenSettings.current[field] = authoritative;
      applyKitchenSettingValue(field, authoritative, saveTenantId);
    } catch (error) {
      if (
        (field === 'kotPrintingEnabled' || field === 'kdsEnabled') &&
        axios.isAxiosError(error) &&
        error.response?.status === 404
      ) {
        if (!isStillCurrentFailure()) return;
        if (confirmedKitchenSettings.current.tenantId !== saveTenantId) {
          confirmedKitchenSettings.current = { tenantId: saveTenantId };
        }
        confirmedKitchenSettings.current[field] = true;
        applyKitchenSettingValue(field, true, saveTenantId);
        return;
      }
      if (getActiveTenantId() === saveTenantId && saveTenantId !== null) {
        loadedSettingsTabs.current.delete(`${saveTenantId}:kds`);
        loadedSettingsTabs.current.delete(`${saveTenantId}:receipts-printers`);
        loadedSettingsTabs.current.delete(`${saveTenantId}:kitchen-stations`);
      }
    }
  };

  const saveKitchenSetting = async (
    field: 'kdsEnabled' | 'kotPrintingEnabled' | 'requireKitchenDelivered',
    enabled: boolean,
    defaultFallback: boolean,
    path: string,
    toasts?: { on: string; off: string },
  ) => {
    const saveTenantId = getActiveTenantId();
    syncTenantTracking(saveTenantId);
    const editVersion = markHydrationTouched(field);
    failedKitchenSaveVersions.current.delete(field);
    pendingKitchenSaves.current.set(field, (pendingKitchenSaves.current.get(field) || 0) + 1);
    applyKitchenSettingValue(field, enabled, saveTenantId);
    let shouldReconcile = false;
    let failedVersion = editVersion;
    try {
      await api.put(path, { value: enabled ? 'true' : 'false' });
      if (getActiveTenantId() === saveTenantId) {
        const currentVersion = hydrationTouchVersions.current.get(field) || 0;
        const confirmedVersion =
          currentVersion === editVersion ? markHydrationTouched(field) : editVersion;
        const previousConfirmedVersion = confirmedKitchenVersions.current.get(field) || 0;
        if (confirmedVersion >= previousConfirmedVersion) {
          confirmedKitchenVersions.current.set(field, confirmedVersion);
          if (confirmedKitchenSettings.current.tenantId !== saveTenantId) {
            confirmedKitchenSettings.current = { tenantId: saveTenantId };
          }
          confirmedKitchenSettings.current[field] = enabled;
        }
        if (currentVersion === editVersion) {
          applyKitchenSettingValue(field, enabled, saveTenantId);
          if (toasts) toast.success(enabled ? toasts.on : toasts.off);
        }
      }
      if (field === 'kdsEnabled' && saveTenantId) {
        loadedSettingsTabs.current.delete(`${saveTenantId}:kitchen-stations`);
      }
    } catch {
      if (getActiveTenantId() === saveTenantId) {
        const currentVersion = hydrationTouchVersions.current.get(field) || 0;
        if (currentVersion === editVersion) {
          failedVersion = markHydrationTouched(field);
          failedKitchenSaveVersions.current.set(field, failedVersion);
          const fallback =
            confirmedKitchenSettings.current.tenantId === saveTenantId &&
            confirmedKitchenSettings.current[field] !== undefined
              ? confirmedKitchenSettings.current[field]!
              : defaultFallback;
          applyKitchenSettingValue(field, fallback, saveTenantId);
          shouldReconcile = true;
          toast.error(t('saveFailed'));
        }
      }
    } finally {
      if (getActiveTenantId() === saveTenantId) {
        const remaining = Math.max(0, (pendingKitchenSaves.current.get(field) || 0) - 1);
        if (remaining === 0) {
          pendingKitchenSaves.current.delete(field);
        } else {
          pendingKitchenSaves.current.set(field, remaining);
        }
      }
    }
    if (shouldReconcile) {
      await reconcileKitchenSetting(field, saveTenantId, failedVersion);
    }
  };

  // Saved immediately because turning KDS off invalidates pairing tokens server-side.
  const saveKdsEnabled = async (enabled: boolean) => {
    if (!isAdmin) return;
    await saveKitchenSetting('kdsEnabled', enabled, true, '/settings/kds_enabled', {
      on: t('kdsEnabledOn'),
      off: t('kdsEnabledOff'),
    });
  };

  const saveRequireKitchenDelivered = async (enabled: boolean) => {
    if (!isAdmin) return;
    await saveKitchenSetting(
      'requireKitchenDelivered',
      enabled,
      false,
      '/settings/require_kitchen_delivered_before_settlement',
    );
  };

  const saveServerAppEnabled = async (enabled: boolean) => {
    if (!isAdmin) return;
    const previous = serverAppEnabledSetting;
    setServerAppEnabledSetting(enabled);
    setSavingServerAppEnabled(true);
    try {
      await api.put('/settings/server_app_enabled', { value: enabled ? 'true' : 'false' });
      if (!enabled) setServerAppInfo(null);
      toast.success(enabled ? t('serverAppEnabledOn') : t('serverAppEnabledOff'));
    } catch {
      setServerAppEnabledSetting(previous);
      toast.error(t('saveFailed'));
    } finally {
      setSavingServerAppEnabled(false);
    }
  };

  const saveServerAppBillPrintingEnabled = async (enabled: boolean) => {
    if (!isAdmin) return;
    const previous = serverAppBillPrintingEnabledSetting;
    setServerAppBillPrintingEnabledSetting(enabled);
    setSavingServerAppBillPrintingEnabled(true);
    try {
      await api.put('/settings/server_app_bill_printing_enabled', {
        value: enabled ? 'true' : 'false',
      });
      toast.success(
        enabled ? t('serverAppBillPrintingEnabledOn') : t('serverAppBillPrintingEnabledOff'),
      );
    } catch {
      setServerAppBillPrintingEnabledSetting(previous);
      toast.error(t('saveFailed'));
    } finally {
      setSavingServerAppBillPrintingEnabled(false);
    }
  };

  const saveKotPrintingEnabled = async (enabled: boolean) => {
    if (!isAdmin) return;
    await saveKitchenSetting(
      'kotPrintingEnabled',
      enabled,
      true,
      '/settings/kot_printing_enabled',
      {
        on: t('kotPrintingEnabledOn'),
        off: t('kotPrintingEnabledOff'),
      },
    );
  };

  const saveScheduledOrdersEnabled = async (enabled: boolean) => {
    if (!isAdmin) return;
    const previous = scheduledOrdersEnabled;
    setScheduledOrdersEnabled(enabled);
    setSavingScheduledOrdersEnabled(true);
    try {
      await api.put('/settings/scheduled_orders_enabled', {
        value: enabled ? 'true' : 'false',
      });
      toast.success(t('diagnosticsSettingSaved'));
    } catch {
      setScheduledOrdersEnabled(previous);
      toast.error(t('saveFailed'));
    } finally {
      setSavingScheduledOrdersEnabled(false);
    }
  };

  const saveRefundManagerEnabled = async (enabled: boolean) => {
    if (!canManageRefundPolicy) return;
    const previous = refundManagerEnabled;
    markHydrationTouched('refundManagerEnabled');
    setRefundManagerEnabled(enabled);
    setSavingRefundPolicy(true);
    try {
      const { data } = await api.put('/settings/refunds', {
        refund_manager_enabled: enabled,
      });
      if (typeof data?.refund_manager_enabled === 'boolean') {
        setRefundManagerEnabled(data.refund_manager_enabled);
      }
      toast.success(t('diagnosticsSettingSaved'));
    } catch {
      setRefundManagerEnabled(previous);
      toast.error(t('saveFailed'));
    } finally {
      setSavingRefundPolicy(false);
    }
  };

  const saveRefundManagerWindow = async (
    nextWindow: '30m' | '1h' | '2h' | '4h' | 'same_business_day',
  ) => {
    if (!canManageRefundPolicy) return;
    const previous = refundManagerWindow;
    markHydrationTouched('refundManagerWindow');
    setRefundManagerWindow(nextWindow);
    setSavingRefundPolicy(true);
    try {
      const { data } = await api.put('/settings/refunds', {
        refund_manager_window: nextWindow,
      });
      if (
        data?.refund_manager_window === '30m' ||
        data?.refund_manager_window === '1h' ||
        data?.refund_manager_window === '2h' ||
        data?.refund_manager_window === '4h' ||
        data?.refund_manager_window === 'same_business_day'
      ) {
        setRefundManagerWindow(data.refund_manager_window);
      }
      toast.success(t('diagnosticsSettingSaved'));
    } catch {
      setRefundManagerWindow(previous);
      toast.error(t('saveFailed'));
    } finally {
      setSavingRefundPolicy(false);
    }
  };

  const saveLoyalty = async (silent = false) => {
    if (!isAdmin) return;
    setSavingLoyalty(true);
    try {
      const parsedRate = Math.min(100, Math.max(0, parseFloat(globalCashbackPercent) || 0));
      await api.put('/settings/loyalty', {
        loyalty_enabled: loyaltyEnabled,
        global_cashback_percent: parsedRate,
      });
      setSavedLoyaltyEnabled(loyaltyEnabled);
      setGlobalCashbackPercent(String(parsedRate));
      setSavedGlobalCashbackPercent(String(parsedRate));
      if (!silent) toast.success(t('loyaltySaved'));
    } catch (err) {
      if (!silent) toast.error(t('saveFailed'));
      throw err;
    } finally {
      setSavingLoyalty(false);
    }
  };

  const applyGlobalRateToProducts = async () => {
    if (!canManageCatalog) return;
    setApplyingGlobalRate(true);
    try {
      const res = await api.post('/products/loyalty/apply-global-rate');
      const updated = Number(res.data.updated) || 0;
      setGlobalRateCandidates(0);
      toast.success(t('applyGlobalRateDone', { count: updated }));
    } catch {
      toast.error(t('saveFailed'));
    } finally {
      setApplyingGlobalRate(false);
    }
  };

  const saveDiscount = async (silent = false) => {
    if (!isAdmin) return;
    setSavingDiscount(true);
    try {
      await api.put('/settings/discount', {
        discount_max_percentage: normalizeDiscountPercentage(discountMaxPct),
        discount_max_amount: normalizeDiscountAmount(discountMaxAmount),
        discount_mode: discountMode,
        discount_requires_approval: discountRequiresApproval,
      });
      setSavedDiscountMaxPct(normalizeDiscountPercentage(discountMaxPct));
      setSavedDiscountMaxAmount(normalizeDiscountAmount(discountMaxAmount));
      setSavedDiscountMode(discountMode);
      setSavedDiscountRequiresApproval(discountRequiresApproval);
      if (!silent) toast.success(t('discountSaved'));
    } catch (err) {
      if (!silent) toast.error(t('saveFailed'));
      throw err;
    } finally {
      setSavingDiscount(false);
    }
  };

  const saveBusinessInfo = async (silent = false) => {
    if (!isAdmin) return;
    const norm = normalizeOptionalPhone(form.businessPhone, form.countryCode || '');
    if (!norm.valid) {
      toast.error(t('invalidPhoneFormat'));
      return;
    }
    const normalizedBusinessPhone = norm.e164 ?? '';
    if (
      form.instagramHandle !== savedBusiness.instagramHandle &&
      !isValidInstagramUsername(form.instagramHandle)
    ) {
      toast.error(t('invalidInstagramUsername'));
      return;
    }

    setSavingBusiness(true);
    try {
      const logoChanged =
        form.receiptLogo !== savedBusiness.receiptLogo ||
        form.receiptLogoRaster !== savedBusiness.receiptLogoRaster;
      const enableLogoOnSave = shouldAutoEnableBillShowLogo({
        logoChanged,
        receiptLogo: form.receiptLogo,
        pendingAutoEnable: pendingLogoAutoEnableRef.current,
        visibilityOverriddenAfterUpload:
          logoVisibilityOverriddenRef.current ||
          printingForm.billShowLogo !== savedPrinting.billShowLogo,
      });
      const putRes = await api.put('/settings/business', {
        business_name: form.businessName,
        timezone: form.timezone,
        business_day_start_time: form.businessDayStartTime,
        currency: form.currency,
        country: form.countryCode,
        billing_type: form.billingType,
        service_model: form.serviceModel,
        tables_required: form.tablesRequired,
        pos_home_view: form.posHomeView,
        pos_floor_layout: form.posFloorLayout,
        tax_registered: form.taxRegistered,
        tax_registration_number: form.taxRegistrationNumber,
        business_address: form.businessAddress,
        business_phone: normalizedBusinessPhone,
        instagram_handle: form.instagramHandle,
        currency_display: form.currencyDisplay,
        number_digits: form.numberDigits,
        calendar: form.calendar,
        ...(logoChanged
          ? {
              receipt_logo: form.receiptLogo ?? '',
              receipt_logo_raster: form.receiptLogoRaster ?? '',
              ...(enableLogoOnSave ? { bill_show_logo: true } : {}),
            }
          : {}),
      });
      let resolvedTaxIdFormat = putRes.data?.tax_id_format || null;
      if (savedBusiness.countryCode !== form.countryCode) {
        const taxSetting = await api.get('/settings/taxes_enabled').catch(() => null);
        if (taxSetting?.data.setting?.value === 'true') {
          try {
            const ensureRes = await api.post('/tax-packs/ensure-country', {
              country: form.countryCode,
            });
            resolvedTaxIdFormat = ensureRes.data?.tax_id_format || null;
          } catch (error) {
            const status = (error as { response?: { status?: number } }).response?.status;
            if (status === 404) {
              const key = `tax_plugin_request:${form.countryCode}`;
              const requestSetting = await api.get(`/settings/${key}`).catch(() => null);
              const clientTicketId = requestSetting?.data.setting?.value || crypto.randomUUID();
              if (!requestSetting?.data.setting?.value) {
                await api.put(`/settings/${key}`, { value: clientTicketId });
              }
              await api
                .post('/support-ticket', {
                  client_ticket_id: clientTicketId,
                  subject: `Request tax support for ${form.countryCode}`,
                  event_code: 'tax.country_plugin_unavailable',
                  message: `The merchant changed country to ${form.countryCode} while taxes were enabled, but no verified country tax plugin is available. Please create and publish it.`,
                  diagnostics: { country: form.countryCode },
                })
                .catch(() => {});
              await api.put('/settings/taxes_enabled', { value: 'false' }).catch(() => {});
              toast.error(t('taxSupportUnavailable', { country: form.countryCode }));
            } else {
              toast.error(t('countrySavedTaxPluginFailed'));
            }
          }
        }
      }
      const resolvedTablesRequired = resolveSavedTablesRequired(
        putRes.data?.tables_required,
        form.serviceModel,
        form.tablesRequired,
      );
      const updatedForm = {
        ...form,
        businessPhone: normalizedBusinessPhone,
        tablesRequired: resolvedTablesRequired,
      };
      setSavedBusiness(updatedForm);
      setForm(updatedForm);
      setTaxIdFormat(resolvedTaxIdFormat);
      setTaxIdFormatCountryCode(form.countryCode);
      pendingLogoAutoEnableRef.current = false;
      logoVisibilityOverriddenRef.current = false;
      if (enableLogoOnSave) {
        printingFormRef.current = { ...printingFormRef.current, billShowLogo: true };
        setPrintingForm((prev) => ({ ...prev, billShowLogo: true }));
        setSavedPrinting((prev) => ({ ...prev, billShowLogo: true }));
      }
      posSettings.hydrateReceiptSettings({
        tax_registration_number: form.taxRegistrationNumber,
        business_address: form.businessAddress,
        business_phone: normalizedBusinessPhone,
        billing_type: form.billingType,
        service_model: form.serviceModel,
        tables_required: resolvedTablesRequired,
        pos_home_view: form.posHomeView,
        pos_floor_layout: form.posFloorLayout,
        receipt_logo: form.receiptLogo || '',
        receipt_logo_raster: form.receiptLogoRaster || '',
        ...(enableLogoOnSave ? { bill_show_logo: true } : {}),
      });
      updateCurrentTenant({
        currency: form.currency,
        timezone: form.timezone,
        business_day_start_time: form.businessDayStartTime,
        country: form.countryCode,
        currency_display: form.currencyDisplay,
        number_digits: form.numberDigits,
        calendar: form.calendar,
      });
      if (!silent) toast.success(t('storeSaved'));
    } catch (err: unknown) {
      const responseData = (err as { response?: { data?: unknown } }).response?.data;
      const serverError =
        responseData && typeof responseData === 'object'
          ? (responseData as {
              error?: string;
              tax_id_format?: { pattern: string; description: string };
            })
          : null;
      if (!silent) {
        const message = serverError?.error || t('saveFailed');
        toast.error(message);
      }
      if (serverError?.tax_id_format) {
        setTaxIdFormat(serverError.tax_id_format);
        setTaxIdFormatCountryCode(form.countryCode);
      }
      throw err;
    } finally {
      setSavingBusiness(false);
    }
  };

  const saveOrderNumbering = async (silent = false) => {
    if (!isAdmin) return;
    const prefix = orderNumberForm.prefix.trim();
    if (prefix && !/^[A-Za-z0-9]{0,12}$/.test(prefix)) {
      toast.error(t('orderNumberPrefixInvalid'));
      return;
    }
    const invoicePrefix = orderNumberForm.invoicePrefix.trim();
    if (invoicePrefix && !/^[A-Za-z0-9]{0,12}$/.test(invoicePrefix)) {
      toast.error(t('invoiceNumberPrefixInvalid'));
      return;
    }
    setSavingOrderNumbering(true);
    try {
      await api.put('/settings/order-numbering', {
        order_number_prefix: prefix,
        order_number_include_date: orderNumberForm.includeDate,
        order_number_reset_daily: orderNumberForm.resetDaily,
        invoice_number_prefix: invoicePrefix,
        invoice_number_include_period: orderNumberForm.invoiceIncludePeriod,
        invoice_number_reset_period: orderNumberForm.invoiceResetPeriod,
        invoice_financial_year_start_month: orderNumberForm.invoiceFinancialYearStartMonth,
        invoice_financial_year_start_day: orderNumberForm.invoiceFinancialYearStartDay,
      });
      const saved = {
        ...orderNumberForm,
        prefix,
        invoicePrefix,
        includeDate: orderNumberForm.includeDate || orderNumberForm.resetDaily,
        invoiceIncludePeriod:
          orderNumberForm.invoiceIncludePeriod || orderNumberForm.invoiceResetPeriod !== 'never',
      };
      setOrderNumberForm(saved);
      setSavedOrderNumberForm(saved);
      if (!silent) toast.success(t('orderNumberingSaved'));
    } catch (err) {
      if (!silent) toast.error(t('saveFailed'));
      throw err;
    } finally {
      setSavingOrderNumbering(false);
    }
  };

  const resetAllSettings = async () => {
    resetPrinting();
    resetBillTemplate();
    resetCloud();
    if (isAdmin) {
      await resetBusiness();
    } else {
      setForm(savedBusiness);
      setLoyaltyEnabled(savedLoyaltyEnabled);
      setGlobalCashbackPercent(savedGlobalCashbackPercent);
      setDiscountMaxPct(savedDiscountMaxPct);
      setDiscountMaxAmount(savedDiscountMaxAmount);
      setDiscountMode(savedDiscountMode);
      setDiscountRequiresApproval(savedDiscountRequiresApproval);
      setOrderNumberForm(savedOrderNumberForm);
    }
  };

  const saveAllSettings = async () => {
    if (!isAdmin && !canManagePrinters && !canManageCloud) return;
    if (savingAllSettingsInFlight.current) return;
    savingAllSettingsInFlight.current = true;
    setSavingAllSettings(true);
    try {
      const tabsToHydrate = [
        ...(isAdmin ? ['store'] : []),
        ...(isAdmin || canManagePrinters ? ['receipts-printers'] : []),
        ...(isAdmin ? ['loyalty', 'discounts'] : []),
        ...(canManageCloud ? ['mobile-access'] : []),
      ];
      await Promise.all(
        tabsToHydrate.map((tab) => {
          const key = `${currentTenant?.id}:${tab}${tab === 'mobile-access' ? ':status' : ''}`;
          if (loadedSettingsTabs.current.has(key)) return Promise.resolve();
          return startSettingsTabLoad(tab, new AbortController(), false);
        }),
      );
      // Hydration updates state asynchronously. Let the next render run the
      // saves against the hydrated values instead of stale initial defaults.
      setSaveAllHydrationRun((run) => run + 1);
    } catch {
      toast.error(t('allSaveFailed'));
      savingAllSettingsInFlight.current = false;
      setSavingAllSettings(false);
    }
  };

  useEffect(() => {
    if (saveAllHydrationRun === 0 || !savingAllSettingsInFlight.current) return;
    void (async () => {
      try {
        if (isAdmin && !normalizeOptionalPhone(form.businessPhone, form.countryCode || '').valid) {
          toast.error(t('invalidPhoneFormat'));
          return;
        }
        await Promise.all([
          isAdmin ? saveBusinessInfo(true) : Promise.resolve(),
          isAdmin ? saveLoyalty(true) : Promise.resolve(),
          isAdmin ? saveDiscount(true) : Promise.resolve(),
          canManageCloud ? saveCloud(true) : Promise.resolve(),
          isAdmin ? saveOrderNumbering(true) : Promise.resolve(),
        ]);
        if (canManagePrinters) {
          await savePrinting(true);
        }
        if (isAdmin) {
          await saveBillTemplate(true);
        }
        toast.success(t('allSaved'));
      } catch {
        toast.error(t('allSaveFailed'));
      } finally {
        savingAllSettingsInFlight.current = false;
        setSavingAllSettings(false);
      }
    })();
    // This effect intentionally runs once per hydration run, using the state
    // values produced by the loaders before it starts the writes.
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [saveAllHydrationRun]);

  const adminDirty =
    isAdmin &&
    (JSON.stringify(form) !== JSON.stringify(savedBusiness) ||
      JSON.stringify(billForm) !== JSON.stringify(savedBillForm) ||
      loyaltyEnabled !== savedLoyaltyEnabled ||
      globalCashbackPercent !== savedGlobalCashbackPercent ||
      discountMaxPct !== savedDiscountMaxPct ||
      discountMaxAmount !== savedDiscountMaxAmount ||
      discountMode !== savedDiscountMode ||
      discountRequiresApproval !== savedDiscountRequiresApproval ||
      JSON.stringify(orderNumberForm) !== JSON.stringify(savedOrderNumberForm));
  const printingDirty =
    canManagePrinters &&
    printingHydrated &&
    JSON.stringify(printingForm) !== JSON.stringify(savedPrinting);
  const cloudDirty =
    canManageCloud && JSON.stringify(cloudSettings) !== JSON.stringify(savedCloudSettings);
  const hasSaveableDirtyChanges = adminDirty || printingDirty || cloudDirty;

  useEffect(() => {
    if (!hasSaveableDirtyChanges) return;

    // Block browser reload/close
    const handleBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', handleBeforeUnload);

    // Block Next.js client-side navigation (clicking links)
    const handleClick = (e: MouseEvent) => {
      const target = (e.target as HTMLElement).closest('a');
      if (
        target &&
        target.href &&
        !target.href.includes(window.location.pathname) &&
        target.target !== '_blank'
      ) {
        e.preventDefault();
        e.stopPropagation();
        setShakeSaveBar(true);
        setTimeout(() => setShakeSaveBar(false), 500);
        toast.error(t('unsavedChanges'), { id: 'unsaved-changes-nav' });
      }
    };
    document.addEventListener('click', handleClick, { capture: true });

    return () => {
      window.removeEventListener('beforeunload', handleBeforeUnload);
      document.removeEventListener('click', handleClick, { capture: true });
    };
  }, [hasSaveableDirtyChanges, t]);

  return (
    <div className="md:h-full md:min-h-0">
      <Tabs
        orientation="vertical"
        value={activeTab}
        onValueChange={handleSettingsTabChange}
        className="flex flex-col md:flex-row gap-6 items-start md:h-full md:min-h-0"
      >
        {/* Settings sidebar nav */}
        <div className="w-full md:w-40 md:min-w-[10rem] shrink-0 md:h-full md:min-h-0 md:flex md:flex-col">
          <div className="flex items-center gap-3 mb-4 shrink-0">
            <Settings size={28} className="text-brand" />
            <h1 className="text-2xl font-bold text-foreground">{t('title')}</h1>
          </div>

          <div ref={searchContainerRef} className="relative mb-3 shrink-0 z-30 md:me-2">
            <div className="relative flex items-center">
              <Search
                size={15}
                aria-hidden="true"
                className="pointer-events-none absolute start-2.5 text-muted-foreground"
              />
              <input
                ref={searchInputRef}
                type="search"
                role="combobox"
                aria-expanded={Boolean(searchQuery.trim() && searchOpen)}
                aria-controls="settings-search-listbox"
                aria-activedescendant={activeSearchOptionId}
                aria-autocomplete="list"
                aria-label={tCommon('search')}
                data-testid="settings-search-input"
                data-tour="settings-search"
                value={searchQuery}
                placeholder={`${tCommon('search')}...`}
                onFocus={() => setSearchOpen(true)}
                onChange={(e) => {
                  setSearchQuery(e.target.value);
                  setSearchOpen(true);
                  setSelectedSearchIndex(0);
                }}
                onKeyDown={(e) => {
                  if (e.key === 'ArrowDown') {
                    e.preventDefault();
                    setSearchOpen(true);
                    if (searchResults.length > 0) {
                      shouldScrollSearchOptionRef.current = true;
                      setSelectedSearchIndex((prev) => (prev + 1) % searchResults.length);
                    }
                  } else if (e.key === 'ArrowUp') {
                    e.preventDefault();
                    setSearchOpen(true);
                    if (searchResults.length > 0) {
                      shouldScrollSearchOptionRef.current = true;
                      setSelectedSearchIndex(
                        (prev) => (prev - 1 + searchResults.length) % searchResults.length,
                      );
                    }
                  } else if (e.key === 'Enter') {
                    if (searchResults.length > 0) {
                      e.preventDefault();
                      handleSelectSearchResult(searchResults[activeSearchIndex]);
                    }
                  } else if (e.key === 'Escape') {
                    e.preventDefault();
                    if (searchQuery) {
                      setSearchQuery('');
                      setSelectedSearchIndex(0);
                    }
                    setSearchOpen(false);
                    searchInputRef.current?.blur();
                  }
                }}
                className="w-full rounded-lg border border-border bg-card ps-8 pe-7 py-1.5 text-sm text-foreground placeholder:text-muted-foreground outline-none focus:border-brand focus:ring-1 focus:ring-brand [&::-webkit-search-cancel-button]:hidden"
              />
              {searchQuery ? (
                <button
                  type="button"
                  data-testid="settings-search-clear"
                  aria-label={tCommon('clear')}
                  onClick={() => {
                    setSearchQuery('');
                    setSelectedSearchIndex(0);
                    searchInputRef.current?.focus();
                  }}
                  className="absolute end-1.5 rounded p-0.5 text-muted-foreground hover:bg-muted hover:text-foreground"
                >
                  <X size={14} aria-hidden="true" />
                </button>
              ) : (
                <kbd
                  aria-hidden="true"
                  className="pointer-events-none absolute end-2 hidden md:inline-flex items-center rounded border border-border bg-muted px-1 text-[10px] font-mono text-muted-foreground"
                >
                  /
                </kbd>
              )}
            </div>

            {searchQuery.trim() && searchOpen && (
              <div
                ref={searchListboxRef}
                id="settings-search-listbox"
                role="listbox"
                data-testid="settings-search-results"
                className="absolute start-0 top-full mt-1.5 max-h-96 w-full md:w-80 lg:w-96 overflow-y-auto rounded-xl border border-border bg-card p-1.5 shadow-xl"
              >
                {searchResults.length > 0 ? (
                  searchResults.map((result, idx) => {
                    const isSelected = idx === activeSearchIndex;
                    return (
                      <button
                        key={result.id}
                        id={`settings-search-option-${result.id}`}
                        type="button"
                        role="option"
                        aria-selected={isSelected}
                        data-testid={`settings-search-result-${result.id}`}
                        onMouseEnter={() => setSelectedSearchIndex(idx)}
                        onClick={() => handleSelectSearchResult(result)}
                        className={`flex w-full flex-col gap-1 rounded-lg px-3 py-2 text-start transition-colors ${
                          isSelected
                            ? 'bg-brand/10 text-foreground'
                            : 'hover:bg-muted text-foreground'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-sm font-semibold text-foreground truncate">
                            {result.title}
                          </span>
                          <span className="shrink-0 rounded-full border border-border bg-muted px-2 py-0.5 text-[11px] font-medium text-muted-foreground">
                            {result.breadcrumb}
                          </span>
                        </div>
                        {result.hint && (
                          <p className="text-xs text-muted-foreground line-clamp-2">
                            {result.hint}
                          </p>
                        )}
                      </button>
                    );
                  })
                ) : (
                  <p
                    data-testid="settings-search-empty"
                    className="px-3 py-4 text-center text-sm text-muted-foreground"
                  >
                    {tCommon('noResults')}
                  </p>
                )}
              </div>
            )}
          </div>

          <nav className="flex md:flex-col gap-0.5 overflow-x-auto md:flex-1 md:min-h-0 md:overflow-x-hidden md:overflow-y-auto md:overscroll-contain border-b md:border-b-0 md:border-e border-border pb-2 md:pb-0 md:pe-2">
            {/* General group */}
            <div className="hidden md:block px-3 pt-3 pb-2 mt-2 mb-1 border-b border-border">
              <p className="text-[11px] font-bold uppercase tracking-widest text-muted-foreground">
                {t('navGroupGeneral')}
              </p>
            </div>
            <SettingsNavItem
              label={t('storeDetails')}
              value="store"
              active={activeTab}
              onClick={handleSettingsTabChange}
            />
            <SettingsNavItem
              label={t('tabPrinters')}
              value="receipts-printers"
              active={activeTab}
              onClick={handleSettingsTabChange}
            />
            <SettingsNavItem
              label={t('paymentMethods')}
              value="payments"
              active={activeTab}
              onClick={handleSettingsTabChange}
            />
            <SettingsNavItem
              label={t('tabSounds')}
              value="sounds"
              active={activeTab}
              onClick={handleSettingsTabChange}
            />
            {canManageDemoMode && (
              <SettingsNavItem
                label={t('tabDemo')}
                value="demo"
                active={activeTab}
                onClick={handleSettingsTabChange}
              />
            )}
            {isAdmin && (
              <SettingsNavItem
                label={t('tabAppearance')}
                value="appearance"
                active={activeTab}
                onClick={handleSettingsTabChange}
              />
            )}
            {canViewTaxConfiguration && (
              <SettingsNavItem
                label={t('taxConfiguration')}
                value="tax"
                active={activeTab}
                onClick={handleSettingsTabChange}
              />
            )}

            {/* Operations group */}
            <div className="hidden md:block px-3 pt-4 pb-2 mt-3 mb-1 border-b border-border">
              <p className="text-[11px] font-bold uppercase tracking-widest text-muted-foreground">
                {t('navGroupOperations')}
              </p>
            </div>
            <SettingsNavItem
              label={t('posWorkflow')}
              value="pos"
              active={activeTab}
              onClick={handleSettingsTabChange}
            />
            <SettingsNavItem
              label={t('kitchenStations')}
              value="kitchen-stations"
              active={activeTab}
              onClick={handleSettingsTabChange}
            />
            <SettingsNavItem
              label={t('tabKds')}
              value="kds"
              active={activeTab}
              onClick={handleSettingsTabChange}
            />
            <SettingsNavItem
              label={t('tablesideOrdering')}
              value="server-app"
              active={activeTab}
              onClick={handleSettingsTabChange}
            />
            {/* WhatsApp opt-in lives under Operations because the receive-bill
                workflow is what the cashier touches every time a customer pays. */}
            <SettingsNavItem
              label={t('tabWhatsapp')}
              value="whatsapp"
              active={activeTab}
              onClick={handleSettingsTabChange}
            />
            {canManageQrMenu && (
              <SettingsNavItem
                label={t('tabQrMenu')}
                value="qr-menu"
                active={activeTab}
                onClick={handleSettingsTabChange}
              />
            )}
            {canManageOnlineOrdering && (
              <SettingsNavItem
                label={t('tabOnlineOrdering')}
                value="online-ordering"
                active={activeTab}
                onClick={handleSettingsTabChange}
              />
            )}
            <SettingsNavItem
              label={t('tabCounters')}
              value="counters"
              active={activeTab}
              onClick={handleSettingsTabChange}
            />

            {/* Customers group */}
            <div className="hidden md:block px-3 pt-4 pb-2 mt-3 mb-1 border-b border-border">
              <p className="text-[11px] font-bold uppercase tracking-widest text-muted-foreground">
                {t('navGroupCustomers')}
              </p>
            </div>
            {canImportCustomers && (
              <SettingsNavItem
                label={t('navGroupCustomers')}
                value="customers"
                active={activeTab}
                onClick={handleSettingsTabChange}
              />
            )}
            <SettingsNavItem
              label={t('loyalty')}
              value="loyalty"
              active={activeTab}
              onClick={handleSettingsTabChange}
            />
            <SettingsNavItem
              label={t('discounts')}
              value="discounts"
              active={activeTab}
              onClick={handleSettingsTabChange}
            />

            {/* Integrations group (formerly "Data") */}
            {(canManageMobileAccess ||
              canManageDatabase ||
              canManageIntegrations ||
              canManageAi) && (
              <div className="hidden md:block px-3 pt-4 pb-2 mt-3 mb-1 border-b border-border">
                <p className="text-[11px] font-bold uppercase tracking-widest text-muted-foreground">
                  {t('navGroupData')}
                </p>
              </div>
            )}
            {canManageMobileAccess && (
              <SettingsNavItem
                label={t('tabMobileAccess')}
                value="mobile-access"
                active={activeTab}
                onClick={handleSettingsTabChange}
              />
            )}
            {canManageDatabase && (
              <SettingsNavItem
                label={t('tabBackupData')}
                value="data"
                active={activeTab}
                onClick={handleSettingsTabChange}
              />
            )}
            {canManageIntegrations && (
              <SettingsNavItem
                label={t('tabIntegrations')}
                value="integrations"
                active={activeTab}
                onClick={handleSettingsTabChange}
              />
            )}
            {canManageAi && (
              <SettingsNavItem
                label={t('tabAi')}
                value="ai"
                active={activeTab}
                onClick={handleSettingsTabChange}
              />
            )}

            {/* Account group */}
            <div className="hidden md:block px-3 pt-4 pb-2 mt-3 mb-1 border-b border-border">
              <p className="text-[11px] font-bold uppercase tracking-widest text-muted-foreground">
                {t('navGroupAccount')}
              </p>
            </div>
            <SettingsNavItem
              label={t('account')}
              value="account"
              active={activeTab}
              onClick={handleSettingsTabChange}
              attention={
                isOwner &&
                (hasStoreAttentionForTenant
                  ? storeEmailNeedsAttention
                  : cloudAccountAvailable &&
                    Boolean(cloudAccount?.email && !cloudAccount?.verified))
              }
            />
            <SettingsNavItem
              label={t('privacy')}
              value="privacy"
              active={activeTab}
              onClick={handleSettingsTabChange}
              attention={
                isOwner &&
                (hasStoreAttentionForTenant
                  ? storeDeletionNeedsAttention
                  : cloudDeletionNeedsAction)
              }
            />
            <SettingsNavItem
              label={t('tabUpdates')}
              value="updates"
              active={activeTab}
              onClick={handleSettingsTabChange}
            />
            <SettingsNavItem
              label={t('tabAbout')}
              value="about"
              active={activeTab}
              onClick={handleSettingsTabChange}
            />
          </nav>
        </div>

        <div
          className={`flex-1 min-w-0 md:h-full md:min-h-0 md:overflow-y-auto md:overscroll-contain pb-8 md:pb-12 ${hasSaveableDirtyChanges ? 'pb-32 md:pb-32' : ''}`}
        >
          {!isAdmin && (
            <p
              data-testid="settings-read-only-notice"
              className="mb-5 flex w-full max-w-5xl items-start gap-2 rounded-lg border border-border bg-muted p-3 text-sm text-muted-foreground"
            >
              <Lock size={16} aria-hidden="true" className="mt-0.5 shrink-0" />
              <span>{t('viewOnlyNotice')}</span>
            </p>
          )}

          <SettingsTabErrorBoundary
            resetKey={activeTab}
            errorMessage={tCommon('somethingWrong')}
            retryLabel={t('retry')}
          >
            <TabsContent value="store">
              <GeneralSettingsTab
                isAdmin={isAdmin}
                isOwner={canManageDatabase}
                form={form}
                setForm={setForm}
                taxIdFormat={taxIdFormat}
                taxIdFormatCountryCode={taxIdFormatCountryCode}
                orderNumberForm={orderNumberForm}
                setOrderNumberForm={setOrderNumberForm}
                markHydrationTouched={markHydrationTouched}
                onRequestCurrencyChange={setCurrencyResetTarget}
                onLogoUploaded={() => {
                  pendingLogoAutoEnableRef.current = true;
                  logoVisibilityOverriddenRef.current = false;
                }}
              />
            </TabsContent>

            <TabsContent value="payments">
              <PaymentMethodsSettings
                isAdmin={isAdmin}
                canManagePaymentMethods={canManagePaymentMethods}
              />
            </TabsContent>

            {isAdmin && (
              <TabsContent value="appearance">
                <AppearanceSettingsTab isAdmin={isAdmin} tenantId={currentTenant?.id ?? null} />
              </TabsContent>
            )}

            {canViewTaxConfiguration && (
              <TabsContent value="tax">
                <TaxConfigurationPanel
                  isOwner={canManageTaxPacks}
                  canManageSettings={isAdmin}
                  canManageTaxConfiguration={canManageTaxConfiguration}
                />
              </TabsContent>
            )}

            <TabsContent value="pos">
              <PosWorkflowSettingsTab
                isAdmin={isAdmin}
                canManageRefundPolicy={canManageRefundPolicy}
                scheduledOrdersEnabled={scheduledOrdersEnabled}
                savingScheduledOrdersEnabled={savingScheduledOrdersEnabled}
                onSaveScheduledOrdersEnabled={saveScheduledOrdersEnabled}
                refundManagerEnabled={refundManagerEnabled}
                refundManagerWindow={refundManagerWindow}
                refundPolicyHydrated={refundPolicyHydrated}
                savingRefundPolicy={savingRefundPolicy}
                onSaveRefundManagerEnabled={saveRefundManagerEnabled}
                onSaveRefundManagerWindow={saveRefundManagerWindow}
                posInfo={posInfo}
                posInfoLoading={posInfoLoading}
                onRefreshPosInfo={fetchPosInfo}
              />
            </TabsContent>

            <TabsContent value="kitchen-stations">
              <KitchenStationsSettingsTab
                canManageKitchenStations={canManageKitchenStations}
                stations={stations}
                stationCategories={stationCategories}
                stationStaff={stationStaff}
                stationUsersByStation={stationUsersByStation}
                setStationUsersByStation={setStationUsersByStation}
                hwPrinters={hwPrinters}
                kdsEnabledSetting={kdsEnabledSetting}
                kdsSettingTenantId={kdsSettingTenantId}
                currentTenantId={currentTenant?.id ?? null}
                onFetchStations={() => fetchStations()}
                onFetchStationUsers={(stationId) => fetchStationUsers(stationId)}
              />
            </TabsContent>

            <TabsContent value="qr-menu">
              <QrMenuSettingsTab
                canConnectDrive={canManageGoogleDrive}
                connectingDrive={connectingGoogleDrive}
                onConnectDrive={connectGoogleDrive}
              />
            </TabsContent>

            <TabsContent value="counters">
              <CountersSettingsTab isOwner={canManageCounters} />
            </TabsContent>

            <TabsContent value="kds">
              <KdsSettingsTab
                isAdmin={isAdmin}
                canManageKdsView={canManageKdsView}
                kdsEnabledSetting={kdsEnabledSetting}
                kotPrintingEnabledSetting={kotPrintingEnabledSetting}
                requireKitchenDeliveredSetting={requireKitchenDeliveredSetting}
                kdsInfo={kdsInfo}
                kdsInfoLoading={kdsInfoLoading}
                onSaveKdsEnabled={saveKdsEnabled}
                onSaveRequireKitchenDelivered={saveRequireKitchenDelivered}
                onRefreshKdsInfo={() => {
                  void fetchKdsInfo();
                }}
              />
            </TabsContent>

            <TabsContent value="server-app">
              <ServerAppSettingsTab
                isAdmin={isAdmin}
                serverAppEnabledSetting={serverAppEnabledSetting}
                savingServerAppEnabled={savingServerAppEnabled}
                serverAppBillPrintingEnabledSetting={serverAppBillPrintingEnabledSetting}
                savingServerAppBillPrintingEnabled={savingServerAppBillPrintingEnabled}
                serverAppInfo={serverAppInfo}
                serverAppInfoLoading={serverAppInfoLoading}
                onSaveServerAppEnabled={saveServerAppEnabled}
                onSaveServerAppBillPrintingEnabled={saveServerAppBillPrintingEnabled}
                onRefreshServerAppInfo={fetchServerAppInfo}
              />
            </TabsContent>

            {canImportCustomers && (
              <TabsContent value="customers">
                <CustomersSettingsTab key={currentTenant?.id} />
              </TabsContent>
            )}

            <TabsContent value="loyalty">
              <LoyaltySettingsTab
                isAdmin={isAdmin}
                canManageCatalog={canManageCatalog}
                loyaltyEnabled={loyaltyEnabled}
                globalCashbackPercent={globalCashbackPercent}
                globalRateCandidates={globalRateCandidates}
                applyingGlobalRate={applyingGlobalRate}
                onChangeLoyaltyEnabled={(v) => {
                  markHydrationTouched('loyaltyEnabled');
                  setLoyaltyEnabled(v);
                }}
                onChangeGlobalCashbackPercent={(value) => {
                  markHydrationTouched('globalCashbackPercent');
                  setGlobalCashbackPercent(value);
                }}
                onApplyGlobalRateToProducts={() => {
                  void applyGlobalRateToProducts();
                }}
              />
            </TabsContent>

            <TabsContent value="discounts">
              <DiscountsSettingsTab
                isAdmin={isAdmin}
                discountMode={discountMode}
                discountMaxPct={discountMaxPct}
                discountMaxAmount={discountMaxAmount}
                discountRequiresApproval={discountRequiresApproval}
                onChangeDiscountMode={(value) => {
                  markHydrationTouched('discountMode');
                  setDiscountMode(value);
                }}
                onChangeDiscountMaxPct={(raw) => {
                  markHydrationTouched('discountMaxPct');
                  setDiscountMaxPct(normalizeDiscountPercentage(raw));
                }}
                onChangeDiscountMaxAmount={(raw) => {
                  markHydrationTouched('discountMaxAmount');
                  setDiscountMaxAmount(normalizeDiscountAmount(raw));
                }}
                onChangeDiscountRequiresApproval={(v) => {
                  markHydrationTouched('discountRequiresApproval');
                  setDiscountRequiresApproval(v);
                }}
              />
            </TabsContent>

            <TabsContent value="account">
              <AccountSettingsTab
                userName={user?.name}
                userEmail={user?.email}
                tenantRole={currentTenant?.role}
                isOwner={isOwner}
                cloudAccount={cloudAccount}
                cloudAccountAvailable={cloudAccountAvailable}
                cloudAccountLoadFailed={cloudAccountLoadFailed}
                cloudAccountBusy={cloudAccountBusy}
                cloudDeletionPending={cloudDeletionPending}
                cloudDeletionStatus={cloudDeletionStatus}
                cloudStatusDeletionStatus={cloudStatus.cloud_deletion_status}
                onRetryFetchCloudAccount={() => {
                  void fetchCloudAccount();
                }}
                onSendVerificationEmail={sendCloudVerificationEmail}
                onUpdateCloudAccountPreference={updateCloudAccountPreference}
              />
            </TabsContent>

            <TabsContent value="privacy">
              <PrivacySettingsTab
                isAdmin={isAdmin}
                isOwner={isOwner}
                canManageOfflineMode={tenantCan(currentTenant, 'offline-mode.manage')}
                analyticsLevel={analyticsLevel}
                savingAnalytics={savingAnalytics}
                onSaveAnalyticsLevel={saveAnalyticsLevel}
                diagnosticsConsent={diagnosticsConsent}
                savingDiagnosticsConsent={savingDiagnosticsConsent}
                onSaveDiagnosticsConsent={saveDiagnosticsConsent}
                cloudAccount={cloudAccount}
                cloudStatusDeletionStatus={cloudStatus.cloud_deletion_status}
                cloudDeletionFinal={cloudDeletionFinal}
                cloudDeletionNeedsAction={cloudDeletionNeedsAction}
                cloudDeletionCanCancel={cloudDeletionCanCancel}
                refreshingDeletionStatus={refreshingDeletionStatus}
                onStopAllCloudServices={stopAllCloudServices}
                onRequestDeleteCloudData={() => setPinGate({ mode: 'delete-cloud' })}
                onRefreshDeletionStatus={refreshDeletionStatus}
                onRequestCancelCloudDeletion={() => setPinGate({ mode: 'cancel-cloud-deletion' })}
              />
            </TabsContent>

            {canManageIntegrations && (
              <TabsContent value="integrations">
                <IntegrationsSettingsTab isActive={activeTab === 'integrations'} />
              </TabsContent>
            )}

            {canManageOnlineOrdering && (
              <TabsContent value="online-ordering">
                <OnlineOrderingSettingsTab isActive={activeTab === 'online-ordering'} />
              </TabsContent>
            )}

            {canManageDemoMode && (
              <TabsContent value="demo">
                <DemoSettingsTab isActive={activeTab === 'demo'} />
              </TabsContent>
            )}

            {canManageAi && (
              <TabsContent value="ai">
                <AiSettingsTab isActive={activeTab === 'ai'} />
              </TabsContent>
            )}

            <TabsContent value="sounds">
              <SoundsSettingsTab isActive={activeTab === 'sounds'} />
            </TabsContent>

            <TabsContent value="data">
              <DatabaseSettingsTab
                isOwner={canManageDatabase}
                canManageGoogleDrive={canManageGoogleDrive}
                canManageDropbox={canManageDropbox}
                masterPinStatus={masterPinStatus}
                backups={backups}
                backupsLoading={backupsLoading}
                backupsHasMore={backupsHasMore}
                backupsLoadingMore={backupsLoadingMore}
                backupsLoadMoreError={backupsLoadMoreError}
                googleDriveStatus={googleDriveStatus}
                googleDriveDestinations={googleDriveDestinations}
                googleDriveDestinationsLoading={googleDriveDestinationsLoading}
                remoteBackups={remoteBackups}
                remoteBackupsLoading={remoteBackupsLoading}
                remoteBackupsHasMore={remoteBackupsHasMore}
                remoteBackupsLoadingMore={remoteBackupsLoadingMore}
                remoteBackupsLoadMoreError={remoteBackupsLoadMoreError}
                setGoogleDriveStatus={setGoogleDriveStatus}
                connectingGoogleDrive={connectingGoogleDrive}
                disconnectingGoogleDrive={disconnectingGoogleDrive}
                savingGoogleDrivePrefs={savingGoogleDrivePrefs}
                managingGoogleDriveDestination={managingGoogleDriveDestination}
                backingUpGoogleDrive={backingUpGoogleDrive}
                onFetchBackups={fetchBackups}
                onLoadMoreBackups={loadMoreBackups}
                onCreateBackup={handleCreateBackup}
                onChooseBackupLocation={handleChooseBackupLocation}
                onRestoreFromHistory={handleRestoreFromHistory}
                onRestoreFromFile={handleRestoreFromFile}
                onDeleteBackup={handleDeleteBackup}
                onConnectGoogleDrive={connectGoogleDrive}
                onDisconnectGoogleDrive={disconnectGoogleDrive}
                onCreateGoogleDriveDestination={createGoogleDriveDestination}
                onSelectGoogleDriveDestination={selectGoogleDriveDestination}
                onUpdateGoogleDrivePrefs={updateGoogleDrivePrefs}
                onBackupToGoogleDriveNow={backupToGoogleDriveNow}
                onFetchRemoteBackups={fetchRemoteGoogleDriveBackups}
                onLoadMoreRemoteBackups={loadMoreRemoteGoogleDriveBackups}
                onRestoreRemoteBackup={restoreRemoteGoogleDriveBackup}
                onRunImport={runImport}
                onRequestPinGate={setPinGate}
                onRunHealthCheck={runHealthCheck}
                onRequestInitializeDb={() => setInitializeDbOpen(true)}
                confirm={confirm}
              />
            </TabsContent>

            <TabsContent value="whatsapp">
              <SettingsTabShell>
                {!whatsappEnabled ? (
                  <WhatsAppEnableCard canManage={canManageWhatsapp} />
                ) : (
                  <SettingsSectionCard data-setting-section="whatsapp-integration">
                    <SettingsSectionHeader
                      title={tWhatsappSettings('enabled')}
                      description={tWhatsappSettings('enabledHint')}
                      actions={
                        canUseWhatsapp ? (
                          <Button asChild variant="outline" size="sm">
                            <Link href="/whatsapp">{tWhatsappSettings('openConnection')}</Link>
                          </Button>
                        ) : undefined
                      }
                    />
                  </SettingsSectionCard>
                )}
              </SettingsTabShell>
            </TabsContent>

            <TabsContent value="mobile-access">
              <MobileAccessSettingsTab
                canManageMobileAccess={canManageMobileAccess}
                canManageCloud={canManageCloud}
                isOwnerRole={currentTenant?.role === 'owner'}
                cloudStatus={cloudStatus}
                cloudServicesStopped={cloudServicesStopped}
                cloudSettings={cloudSettings}
                registeringCloud={registeringCloud}
                revflo={revflo}
                onRegisterCloud={(email) => {
                  void registerCloud(email);
                }}
                onToggleCloudSync={(enabled) => {
                  markHydrationTouched('cloud_sync_enabled');
                  setCloudSettings((prev) => ({ ...prev, cloud_sync_enabled: enabled }));
                }}
              />
            </TabsContent>

            <TabsContent value="about">
              <AboutSettingsTab moreApps={moreApps} moreAppsLoading={moreAppsLoading} />
            </TabsContent>

            <TabsContent value="updates">
              <UpdatesSettingsTab isAdmin={isAdmin} />
            </TabsContent>
          </SettingsTabErrorBoundary>

          {/* Kept outside the active-tab error boundary so an error on another tab never unmounts force-mounted printer drafts. */}
          <TabsContent
            value="receipts-printers"
            forceMount
            hidden={activeTab !== 'receipts-printers'}
          >
            {printersTabVisited && (
              <SettingsTabErrorBoundary
                errorMessage={tCommon('somethingWrong')}
                retryLabel={t('retry')}
              >
                <PrintersSettingsTab
                  isActive={activeTab === 'receipts-printers'}
                  isAdmin={isAdmin}
                  canManagePrinters={canManagePrinters}
                  printingHydrated={printingHydrated}
                  printingHydrationFailed={printingHydrationFailed}
                  hwPrinters={hwPrinters}
                  setHwPrinters={setHwPrinters}
                  printingForm={printingForm}
                  setPrintingForm={setPrintingForm}
                  billForm={billForm}
                  setBillForm={setBillForm}
                  billTemplateCards={billTemplateCards}
                  onDesignInvoice={
                    canDesignInvoices ? () => setInvoiceDesignerOpen(true) : undefined
                  }
                  kotPrintingEnabledSetting={kotPrintingEnabledSetting}
                  saveKotPrintingEnabled={saveKotPrintingEnabled}
                  savingKotPrintingEnabled={false}
                  kdsEnabledSetting={kdsEnabledSetting}
                  pulseCustomMethods={pulseCustomMethods}
                  markHydrationTouched={markHydrationTouched}
                  onPersistPrintMethod={(method) => {
                    if (!canManagePrinters) return;
                    setPrintMethod(method);
                    printingFormRef.current = { ...printingFormRef.current, printMethod: method };
                    setSavedPrinting((prev) => ({ ...prev, printMethod: method }));
                  }}
                />
              </SettingsTabErrorBoundary>
            )}
            {invoiceDesignerOpen && canDesignInvoices && currentTenant && (
              <SettingsTabErrorBoundary
                errorMessage={tCommon('somethingWrong')}
                retryLabel={t('retry')}
              >
                <InvoiceDesigner
                  key={currentTenant.id}
                  businessName={currentTenant.business_name}
                  currency={currentTenant.currency}
                  onClose={() => setInvoiceDesignerOpen(false)}
                  onChanged={(template) => {
                    if (template.status !== 'active') return;
                    setBillTemplateCards((cards) => [
                      ...cards.filter((card) => card.id !== template.id),
                      {
                        id: template.id,
                        displayName: template.name,
                        preview: template.name,
                        source: 'merchant',
                        selectionSource: 'merchant',
                        description: t('billTemplateMerchantDesc'),
                        originBadgeKey:
                          template.origin === 'created'
                            ? 'billTemplateMerchantCreated'
                            : template.origin === 'imported'
                              ? 'billTemplateMerchantImported'
                              : 'billTemplateMerchantCloned',
                      },
                    ]);
                  }}
                />
              </SettingsTabErrorBoundary>
            )}
          </TabsContent>
        </div>
      </Tabs>
      {ConfirmDialog}

      {pinGate !== null && (
        <MasterPinPrompt
          open
          mode={pinGate.mode === 'set' ? 'set' : 'verify'}
          currentPinRequired={pinGate.mode === 'set' && masterPinStatus.isSet}
          title={
            pinGate.mode === 'set' && masterPinStatus.isSet
              ? t('masterPinChangeButton')
              : pinGate.mode === 'backup' || pinGate.mode === 'backup-custom'
                ? t('confirmBackupTitle')
                : pinGate.mode === 'import'
                  ? t('confirmImportTitle')
                  : pinGate.mode === 'restore'
                    ? t('confirmRestoreTitle')
                    : pinGate.mode === 'restore-google-drive'
                      ? t('googleDriveRestoreTitle')
                      : pinGate.mode === 'delete-cloud'
                        ? t('cloudConfirmDeletion')
                        : pinGate.mode === 'cancel-cloud-deletion'
                          ? t('cloudCancelDeletionTitle')
                          : undefined
          }
          onCancel={() => setPinGate(null)}
          onSubmit={handlePinGateSubmit}
        />
      )}

      {canManageDatabase && healthCheckOpen && (
        <HealthCheckDialog
          open
          onOpenChange={setHealthCheckOpen}
          report={healthReport}
          applying={applyingFixes}
          onApplySafeFixes={applySafeFixes}
        />
      )}

      {canManageDatabase && initializeDbOpen && (
        <InitializeDatabaseDialog
          open
          onOpenChange={setInitializeDbOpen}
          onConfirm={handleInitializeDatabase}
          onSuccess={() => {
            toast.success(t('dbInitializedRedirecting'));
            const localBackupFailed = initializeLocalBackupFailedRef.current;
            if (localBackupFailed) {
              toast.error(t('initializeLocalBackupFailed'), { duration: 6000 });
            }
            setTimeout(() => window.location.replace('/setup'), localBackupFailed ? 6000 : 1200);
          }}
        />
      )}

      {isAdmin && canManageDatabase && Boolean(currencyResetTarget) && (
        <CurrencyResetDialog
          open
          targetCurrency={currencyResetTarget}
          onOpenChange={(open) => {
            if (!open) setCurrencyResetTarget('');
          }}
          onSuccess={() => {
            toast.success(t('currencyResetComplete'));
            window.location.replace('/setup');
          }}
        />
      )}
      {hasSaveableDirtyChanges && (
        <div
          role="status"
          aria-live="polite"
          data-testid="settings-unsaved-bar"
          className="fixed bottom-6 left-1/2 -translate-x-1/2 z-50 pointer-events-none animate-in slide-in-from-bottom-5 duration-300"
        >
          <div
            className={`bg-gray-900 text-white dark:bg-popover dark:text-popover-foreground dark:border dark:border-border px-6 py-4 rounded-full shadow-2xl flex items-center gap-6 pointer-events-auto ${shakeSaveBar ? 'animate-shake' : ''}`}
          >
            <span className="text-sm font-medium">{t('unsavedChanges')}</span>
            <div className="flex items-center gap-2">
              <button
                onClick={resetAllSettings}
                disabled={
                  savingBusiness ||
                  savingLoyalty ||
                  savingDiscount ||
                  savingCloud ||
                  savingOrderNumbering ||
                  savingPrinting ||
                  savingAllSettings
                }
                className="px-4 py-1.5 text-sm bg-gray-800 hover:bg-gray-700 dark:bg-secondary dark:hover:bg-accent dark:text-secondary-foreground rounded-full transition-colors disabled:opacity-50 text-white"
              >
                {t('discard')}
              </button>
              <button
                onClick={saveAllSettings}
                disabled={
                  savingBusiness ||
                  savingLoyalty ||
                  savingDiscount ||
                  savingCloud ||
                  savingOrderNumbering ||
                  savingPrinting ||
                  savingAllSettings
                }
                className="px-4 py-1.5 text-sm bg-brand hover:opacity-90 rounded-full font-medium transition-colors disabled:opacity-50 text-white"
              >
                {savingBusiness ||
                savingLoyalty ||
                savingDiscount ||
                savingCloud ||
                savingOrderNumbering ||
                savingPrinting ||
                savingAllSettings
                  ? t('saving')
                  : t('saveChanges')}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
