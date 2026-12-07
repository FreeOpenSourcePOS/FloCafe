'use client';

/** PrinterStatus: toolbar button showing connection state and exposing
 * connect/disconnect actions with user-activation device picker. */

import {
  Printer,
  PrinterCheck,
  PrinterX,
  Loader2,
  Unplug,
  ChevronDown,
  Settings,
} from 'lucide-react';
import { useRouter } from 'next/navigation';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { usePrinterStore } from '@/hooks/usePrinter';
import type { PrinterStatus } from '@/lib/printer/PrinterService';
import { showErrorRecoveryToast } from '@/lib/error-recovery-ui';
import { useAuthStore } from '@/store/auth';
import { getSessionBoundaryEpoch } from '@/store/session-events';
import toast from 'react-hot-toast';
import { useTranslations, type AppConfig } from 'use-intl';
import { Ltr } from '@/components/layout/Ltr';

type PosKey = keyof AppConfig['Messages']['pos'];

const STATUS_CONFIG: Record<
  PrinterStatus,
  { labelKey: PosKey; color: string; Icon: React.ElementType }
> = {
  disconnected: {
    labelKey: 'printerNoPrinter',
    color: 'text-gray-400',
    Icon: Printer,
  },
  connecting: {
    labelKey: 'printerConnecting',
    color: 'text-amber-500',
    Icon: Loader2,
  },
  connected: {
    labelKey: 'printerReady',
    color: 'text-green-600 dark:text-green-400',
    Icon: PrinterCheck,
  },
  error: {
    labelKey: 'printerError',
    color: 'text-red-500',
    Icon: PrinterX,
  },
};

export default function PrinterStatus() {
  // Printer status and hardware configuration are synced at the dashboard layout level.
  const {
    status,
    deviceInfo,
    lastError,
    connect,
    disconnect,
    clearError,
    printMethod,
    hardwarePrinter,
  } = usePrinterStore();
  const t = useTranslations('pos');
  const tSettings = useTranslations('settings');
  const tErrorRecovery = useTranslations('errorRecovery');
  const router = useRouter();

  const isConfiguredOnly = hardwarePrinter?.readiness_state === 'configured';
  const effectiveStatus: PrinterStatus = hardwarePrinter
    ? isConfiguredOnly
      ? 'disconnected'
      : 'connected'
    : status;
  const cfg = STATUS_CONFIG[effectiveStatus];
  const Icon = cfg.Icon;

  const captureSessionGuard = () => {
    const startEpoch = getSessionBoundaryEpoch();
    const startState = useAuthStore.getState();
    const startUserId = startState.user?.id ?? null;
    const startTenantId = startState.currentTenant?.id ?? null;
    return () => {
      const liveState = useAuthStore.getState();
      return (
        getSessionBoundaryEpoch() === startEpoch &&
        (liveState.user?.id ?? null) === startUserId &&
        (liveState.currentTenant?.id ?? null) === startTenantId
      );
    };
  };

  const handleConnect = async () => {
    clearError();
    toast.dismiss('pos-printer-connect-error');
    const isSameSession = captureSessionGuard();
    try {
      await connect();
      if (!isSameSession()) return;
      if (usePrinterStore.getState().status === 'connected') {
        toast.success(t('printerConnected'));
      } else {
        const connectError = usePrinterStore.getState().lastError;
        if (connectError) {
          showErrorRecoveryToast(connectError, {
            domain: 'print',
            connectionType: 'webusb',
            tenant: useAuthStore.getState().currentTenant,
            getCurrentTenant: () => useAuthStore.getState().currentTenant,
            isSessionValid: isSameSession,
            router,
            t: tErrorRecovery,
            onRetry: () => void handleConnect(),
            toastId: 'pos-printer-connect-error',
          });
        }
      }
    } catch (err: unknown) {
      if (!isSameSession()) return;
      showErrorRecoveryToast(err, {
        domain: 'print',
        connectionType: 'webusb',
        tenant: useAuthStore.getState().currentTenant,
        getCurrentTenant: () => useAuthStore.getState().currentTenant,
        isSessionValid: isSameSession,
        router,
        t: tErrorRecovery,
        onRetry: () => void handleConnect(),
        toastId: 'pos-printer-connect-error',
      });
    }
  };

  const handleDisconnect = async () => {
    toast.dismiss('pos-printer-disconnect-error');
    const isSameSession = captureSessionGuard();
    try {
      await disconnect();
      if (!isSameSession()) return;
      toast(t('printerDisconnected'));
    } catch (err: unknown) {
      if (!isSameSession()) return;
      showErrorRecoveryToast(err, {
        domain: 'print',
        connectionType: 'webusb',
        tenant: useAuthStore.getState().currentTenant,
        getCurrentTenant: () => useAuthStore.getState().currentTenant,
        isSessionValid: isSameSession,
        router,
        t: tErrorRecovery,
        onRetry: () => void handleDisconnect(),
        toastId: 'pos-printer-disconnect-error',
      });
    }
  };

  const isConnected = !hardwarePrinter && status === 'connected';
  const isConnecting = status === 'connecting';

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="outline"
          size="sm"
          className={`h-10 flex items-center gap-1.5 ${cfg.color} border-current/30`}
        >
          <Icon size={16} className={isConnecting ? 'animate-spin' : undefined} />
          <span className="hidden sm:inline text-xs font-medium truncate max-w-[140px]">
            {isConfiguredOnly
              ? tSettings('printerConfigured')
              : hardwarePrinter
                ? hardwarePrinter.name
                : t(cfg.labelKey)}
          </span>
          <ChevronDown size={12} className="text-muted-foreground" />
        </Button>
      </DropdownMenuTrigger>

      <DropdownMenuContent align="end" className="w-52">
        <DropdownMenuLabel className="text-xs text-muted-foreground">
          {t('printerSectionLabel')}
        </DropdownMenuLabel>

        {hardwarePrinter && (
          <div className="px-2 py-1.5 text-xs text-muted-foreground border-b border-border">
            <p className="font-medium text-foreground truncate flex items-center gap-1.5">
              <span
                className={`w-1.5 h-1.5 rounded-full ${isConfiguredOnly ? 'bg-gray-400' : 'bg-green-500'}`}
              />
              {hardwarePrinter.name}
            </p>
            <p className="capitalize">
              {hardwarePrinter.connection_type}
              {hardwarePrinter.connection_type === 'network' && hardwarePrinter.ip_address ? (
                <>
                  {' '}
                  ·{' '}
                  <Ltr>
                    {hardwarePrinter.ip_address}
                    {hardwarePrinter.port ? ':' + hardwarePrinter.port : ''}
                  </Ltr>
                </>
              ) : (
                ''
              )}
              {hardwarePrinter.paper_width ? ` · ${hardwarePrinter.paper_width}` : ''}
            </p>
          </div>
        )}

        {isConnected && deviceInfo && (
          <div className="px-2 py-1.5 text-xs text-muted-foreground border-b border-border">
            <p className="font-medium text-foreground truncate">
              {deviceInfo.productName ?? t('printerUnknownDevice')}
            </p>
            <p>
              <Ltr>
                {deviceInfo.manufacturerName ??
                  `VID:${deviceInfo.vendorId.toString(16).toUpperCase()}`}
              </Ltr>
            </p>
          </div>
        )}

        {lastError && (
          <div className="px-2 py-1.5 text-xs text-red-600 dark:text-red-400 bg-red-50 dark:bg-red-950/40 rounded mx-1 my-1">
            {t('printerError')}
          </div>
        )}

        <DropdownMenuSeparator />

        {printMethod === 'escpos' && !hardwarePrinter && (
          <>
            {!isConnected && !isConnecting && (
              <DropdownMenuItem
                onClick={handleConnect}
                disabled={isConnecting}
                className="text-sm cursor-pointer"
              >
                <Printer size={14} className="me-2" />
                {isConnecting ? t('printerConnecting') : t('printerConnectUsb')}
              </DropdownMenuItem>
            )}

            {isConnected && (
              <DropdownMenuItem
                onClick={handleDisconnect}
                className="text-sm cursor-pointer text-red-600 dark:text-red-400 focus:text-red-600 dark:focus:text-red-300 focus:bg-red-50 dark:focus:bg-red-950/40"
              >
                <Unplug size={14} className="me-2" />
                {t('printerDisconnect')}
              </DropdownMenuItem>
            )}
          </>
        )}

        {printMethod === 'browser' && (
          <div className="px-2 py-1.5 text-xs text-muted-foreground">{t('printerBrowserMode')}</div>
        )}

        <DropdownMenuSeparator />

        <DropdownMenuItem
          onClick={() => router.push('/settings?tab=receipts-printers')}
          className="text-sm cursor-pointer"
        >
          <Settings size={14} className="me-2" />
          {t('printerSettings')}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
