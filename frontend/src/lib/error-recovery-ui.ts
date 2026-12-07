/**
 * Frontend presentation and permission-gated recovery helpers for canonical error buckets.
 */

import { createElement } from 'react';
import toast from 'react-hot-toast';
import type { Tenant } from '@/lib/types';
import { tenantCan } from '@/lib/permissions';
import type { PermissionId } from '@shared/permissions';
import {
  ERROR_RECOVERY_ACTION_LABEL_KEYS,
  resolveErrorRecovery,
  type ErrorRecoveryAction,
  type ErrorRecoveryActionLabelKey,
  type ErrorRecoveryCode,
  type ErrorRecoveryMessageKey,
  type ResolveErrorRecoveryOptions,
} from '@shared/error-recovery';

export type ErrorRecoveryScopedKey = ErrorRecoveryMessageKey extends `errorRecovery.${infer Rest}`
  ? Rest
  : never;

export type ErrorRecoveryScopedTranslator = (key: ErrorRecoveryScopedKey) => string;
export type ErrorRecoveryRootTranslator = (key: ErrorRecoveryMessageKey) => string;

export interface RouterLike {
  push: (href: string) => void;
}

export interface PermittedRecoveryAction {
  readonly action: ErrorRecoveryAction;
  readonly labelKey: ErrorRecoveryActionLabelKey;
  readonly href?: string;
}

export interface ErrorRecoveryView {
  readonly code: ErrorRecoveryCode;
  readonly title: string;
  readonly cause: string;
  readonly nextStep: string;
  readonly action: PermittedRecoveryAction | null;
  readonly actionLabel: string | null;
  readonly correlationId?: string;
}

export interface ErrorRecoveryUiOptions extends ResolveErrorRecoveryOptions {
  tenant?: Tenant | null;
  t?: ErrorRecoveryScopedTranslator | ErrorRecoveryRootTranslator;
  tScope?: 'errorRecovery' | 'root';
  router?: RouterLike | null;
  onNavigate?: (href: string) => void;
  onRetry?: () => void | Promise<void>;
  toastId?: string;
  duration?: number;
}

const DEFAULT_MESSAGES: Record<ErrorRecoveryMessageKey, string> = {
  'errorRecovery.actions.openSettings': 'Open Settings',
  'errorRecovery.actions.openPrinterTest': 'Open Printer Test',
  'errorRecovery.actions.openDiagnostics': 'Open Diagnostics',
  'errorRecovery.actions.retry': 'Retry',
  'errorRecovery.dbLocked.title': 'Database is temporarily busy',
  'errorRecovery.dbLocked.cause':
    'Another operation is currently writing to the local store database.',
  'errorRecovery.dbLocked.nextStep':
    'Wait a few seconds and try again. If this keeps happening, check Diagnostics.',
  'errorRecovery.dbDiskFull.title': 'Device storage is full',
  'errorRecovery.dbDiskFull.cause':
    'The local database could not save changes because the disk has no free space.',
  'errorRecovery.dbDiskFull.nextStep':
    'Free up disk space on this device, then open Backup & Data settings to check database health.',
  'errorRecovery.backupPinMissing.title': 'Master PIN required for backups',
  'errorRecovery.backupPinMissing.cause':
    'No Master PIN is set on this device yet to protect database backups.',
  'errorRecovery.backupPinMissing.nextStep':
    'Set a 4-digit Master PIN in Backup & Data settings, then run the backup again.',
  'errorRecovery.backupPinInvalid.title': 'Master PIN was not accepted',
  'errorRecovery.backupPinInvalid.cause':
    'The entered Master PIN was incorrect or temporarily locked after too many attempts.',
  'errorRecovery.backupPinInvalid.nextStep':
    'Check your 4-digit Master PIN and try again, or wait before retrying if locked.',
  'errorRecovery.backupFailed.title': 'Backup could not be completed',
  'errorRecovery.backupFailed.cause': 'FloCafe could not finish writing the backup file.',
  'errorRecovery.backupFailed.nextStep':
    'Verify disk space and folder permissions, then try again or open Backup & Data settings.',
  'errorRecovery.printTcpTimeout.title': 'Printer did not respond in time',
  'errorRecovery.printTcpTimeout.cause':
    'The network printer timed out before accepting the print job.',
  'errorRecovery.printTcpTimeout.nextStep':
    'Check that the printer is powered on and on the same network, then run a printer test.',
  'errorRecovery.printWebusbPermissionRevoked.title': 'USB printer permission is needed',
  'errorRecovery.printWebusbPermissionRevoked.cause':
    'Browser access to the USB printer was revoked, denied, or the device was unplugged.',
  'errorRecovery.printWebusbPermissionRevoked.nextStep':
    'Reconnect the USB printer and grant access again in Printer settings.',
  'errorRecovery.printOffline.title': 'Printer is unavailable',
  'errorRecovery.printOffline.cause':
    'The configured printer could not complete the print or cash drawer request.',
  'errorRecovery.printOffline.nextStep':
    'Check the printer power, paper, and cable connection, then test the printer.',
  'errorRecovery.tlsCertMismatch.title': 'Local HTTPS certificate mismatch',
  'errorRecovery.tlsCertMismatch.cause':
    "The device does not trust the store's local network TLS certificate or its address changed.",
  'errorRecovery.tlsCertMismatch.nextStep':
    'Open Mobile Access settings to verify or reinstall the local network certificate.',
  'errorRecovery.whatsappSessionExpired.title': 'WhatsApp session expired',
  'errorRecovery.whatsappSessionExpired.cause':
    'The linked WhatsApp account was logged out or disconnected.',
  'errorRecovery.whatsappSessionExpired.nextStep':
    'Open WhatsApp settings and scan a new QR code to reconnect.',
  'errorRecovery.updateSignatureInvalid.title': 'Update verification failed',
  'errorRecovery.updateSignatureInvalid.cause':
    'The downloaded app update did not pass signature or integrity verification.',
  'errorRecovery.updateSignatureInvalid.nextStep':
    'Do not install this package. Open Diagnostics to inspect the update log and retry later.',
  'errorRecovery.updateNetworkFailed.title': 'Could not check for updates',
  'errorRecovery.updateNetworkFailed.cause':
    'FloCafe could not reach the update server over the network.',
  'errorRecovery.updateNetworkFailed.nextStep':
    'Check your internet connection and try checking for updates again.',
  'errorRecovery.offlineModeActive.title': 'Offline mode is enabled',
  'errorRecovery.offlineModeActive.cause':
    'This feature needs an internet connection, which is currently disabled in Offline mode.',
  'errorRecovery.offlineModeActive.nextStep':
    'Turn off Offline mode in Privacy settings if you want to use online features.',
  'errorRecovery.networkOffline.title': 'Connection unavailable',
  'errorRecovery.networkOffline.cause':
    'FloCafe could not reach the local server or required network service.',
  'errorRecovery.networkOffline.nextStep':
    'Check your network connection and server status, then try again.',
  'errorRecovery.unknown.title': 'Action could not be completed',
  'errorRecovery.unknown.cause': 'An unexpected error interrupted this operation.',
  'errorRecovery.unknown.nextStep':
    'Try again. If the problem continues, open Diagnostics for details.',
};

// Mirrors AuthGuard.tsx /settings entry permissions so deep-links never bounce to a fallback route.
const SETTINGS_PAGE_ENTRY_PERMISSIONS: readonly PermissionId[] = [
  'settings.view',
  'settings.manage',
  'tax-packs.view-test',
  'tax-configuration.manage',
  'tax-packs.manage',
  'printers.manage',
  'print-templates.view',
  'print-templates.manage',
  'payment-methods.manage',
  'cloud.manage',
  'cloud.account.manage',
  'google-drive.manage',
  'dropbox.manage',
  'database.manage',
  'mobile-access.manage',
  'kitchen.stations.manage',
  'whatsapp.manage',
];

const SETTINGS_TAB_REQUIRED_PERMISSION: Record<string, PermissionId> = {
  data: 'database.manage',
  'receipts-printers': 'printers.manage',
  'mobile-access': 'mobile-access.manage',
  whatsapp: 'whatsapp.manage',
  privacy: 'offline-mode.manage',
  tax: 'tax-configuration.manage',
  ai: 'ai.manage',
  integrations: 'integrations.manage',
  demo: 'demo-mode.manage',
  'kitchen-stations': 'kitchen.stations.manage',
  payments: 'payment-methods.manage',
};

export function normalizeSettingsTab(tab: string): string {
  const trimmed = tab.trim();
  if (trimmed === 'database') return 'data';
  if (trimmed === 'printers') return 'receipts-printers';
  if (trimmed === 'general' || trimmed === 'orderflow') return 'store';
  return trimmed || 'store';
}

export function requiredPermissionForSettingsTab(tab: string): PermissionId {
  const normalized = normalizeSettingsTab(tab);
  return SETTINGS_TAB_REQUIRED_PERMISSION[normalized] ?? 'settings.manage';
}

function canOpenSettingsPage(tenant: Tenant | null | undefined): boolean {
  if (!tenant) return false;
  return SETTINGS_PAGE_ENTRY_PERMISSIONS.some((permission) => tenantCan(tenant, permission));
}

function buildSettingsHref(tab: string, action?: string): string {
  const normalized = normalizeSettingsTab(tab);
  const query = new URLSearchParams({ tab: normalized });
  if (action && action.trim()) {
    query.set('action', action.trim());
  }
  return `/settings?${query.toString()}`;
}

/**
 * Resolves whether a recovery action is allowed for the current tenant and callback context.
 * Always fails closed when a tenant lacks permission so buttons never route to forbidden tabs.
 */
export function resolvePermittedRecoveryAction(
  action: ErrorRecoveryAction | undefined,
  tenant: Tenant | null | undefined,
  options?: { hasRetryHandler?: boolean; hasNavigationHandler?: boolean },
): PermittedRecoveryAction | null {
  if (!action) return null;

  if (action.type === 'retry') {
    if (options?.hasRetryHandler === false) return null;
    return {
      action,
      labelKey: ERROR_RECOVERY_ACTION_LABEL_KEYS.retry,
    };
  }

  if (options?.hasNavigationHandler === false) return null;

  if (action.type === 'open-diagnostics') {
    if (!tenantCan(tenant, 'support.use')) return null;
    return {
      action,
      labelKey: ERROR_RECOVERY_ACTION_LABEL_KEYS['open-diagnostics'],
      href: '/support?tab=diagnostics',
    };
  }

  if (action.type === 'open-printer-test') {
    if (!tenantCan(tenant, 'printers.manage')) return null;
    return {
      action,
      labelKey: ERROR_RECOVERY_ACTION_LABEL_KEYS['open-printer-test'],
      href: '/print-test',
    };
  }

  if (action.type === 'open-settings') {
    const requiredPermission = requiredPermissionForSettingsTab(action.tab);
    if (!canOpenSettingsPage(tenant) || !tenantCan(tenant, requiredPermission)) {
      return null;
    }
    return {
      action,
      labelKey: ERROR_RECOVERY_ACTION_LABEL_KEYS['open-settings'],
      href: buildSettingsHref(action.tab, action.action),
    };
  }

  return null;
}

function translateRecoveryKey(
  key: ErrorRecoveryMessageKey,
  t?: ErrorRecoveryScopedTranslator | ErrorRecoveryRootTranslator,
  tScope: 'errorRecovery' | 'root' = 'errorRecovery',
): string {
  if (!t) return DEFAULT_MESSAGES[key];

  try {
    if (tScope === 'root') {
      const value = (t as ErrorRecoveryRootTranslator)(key);
      return value && value !== key ? value : DEFAULT_MESSAGES[key];
    }
    const scopedKey = key.slice('errorRecovery.'.length) as ErrorRecoveryScopedKey;
    const value = (t as ErrorRecoveryScopedTranslator)(scopedKey);
    return value && value !== scopedKey && value !== key ? value : DEFAULT_MESSAGES[key];
  } catch {
    return DEFAULT_MESSAGES[key];
  }
}

/** Builds a localized, plain-language view model usable by both toasts and inline banners. */
export function formatErrorRecoveryView(
  errorOrCode: unknown,
  options?: ErrorRecoveryUiOptions,
): ErrorRecoveryView {
  const isOnline =
    options?.isOnline ?? (typeof navigator !== 'undefined' ? navigator.onLine : undefined);
  const resolved = resolveErrorRecovery(errorOrCode, {
    domain: options?.domain,
    fallbackCode: options?.fallbackCode,
    isOnline,
  });

  const hasRetryHandler = typeof options?.onRetry === 'function';
  const hasNavigationHandler =
    typeof options?.onNavigate === 'function' || typeof options?.router?.push === 'function';

  const permittedAction = resolvePermittedRecoveryAction(resolved.recoveryAction, options?.tenant, {
    hasRetryHandler,
    hasNavigationHandler:
      options?.onNavigate !== undefined || options?.router !== undefined
        ? hasNavigationHandler
        : undefined,
  });

  const tScope = options?.tScope ?? 'errorRecovery';
  const title = translateRecoveryKey(resolved.titleKey, options?.t, tScope);
  const cause = translateRecoveryKey(resolved.causeKey, options?.t, tScope);
  const nextStep = translateRecoveryKey(resolved.nextStepKey, options?.t, tScope);
  const actionLabel = permittedAction
    ? translateRecoveryKey(permittedAction.labelKey, options?.t, tScope)
    : null;

  return {
    code: resolved.code,
    title,
    cause,
    nextStep,
    action: permittedAction,
    actionLabel,
    ...(resolved.correlationId ? { correlationId: resolved.correlationId } : {}),
  };
}

/** Executes a previously permitted recovery action. */
export function executePermittedRecoveryAction(
  permitted: PermittedRecoveryAction | null,
  handlers: {
    router?: RouterLike | null;
    onNavigate?: (href: string) => void;
    onRetry?: () => void | Promise<void>;
  },
): boolean {
  if (!permitted) return false;
  if (permitted.action.type === 'retry') {
    if (typeof handlers.onRetry !== 'function') return false;
    void handlers.onRetry();
    return true;
  }
  if (!permitted.href) return false;
  if (typeof handlers.onNavigate === 'function') {
    handlers.onNavigate(permitted.href);
    return true;
  }
  if (typeof handlers.router?.push === 'function') {
    handlers.router.push(permitted.href);
    return true;
  }
  return false;
}

/**
 * Displays a plain-language error toast with an optional permission-gated recovery button.
 * Returns the resolved view model for callers that also display inline status text.
 */
export function showErrorRecoveryToast(
  errorOrCode: unknown,
  options?: ErrorRecoveryUiOptions,
): ErrorRecoveryView {
  const view = formatErrorRecoveryView(errorOrCode, options);
  const canInvokeAction =
    view.action !== null &&
    view.actionLabel !== null &&
    (view.action.action.type === 'retry'
      ? typeof options?.onRetry === 'function'
      : Boolean(
          view.action.href &&
          (typeof options?.onNavigate === 'function' ||
            typeof options?.router?.push === 'function'),
        ));

  const duration = options?.duration ?? (canInvokeAction ? 7000 : 5500);
  const toastOptions = {
    duration,
    ...(options?.toastId ? { id: options.toastId } : {}),
  };

  toast.error(
    (toastInstance) =>
      createElement(
        'div',
        {
          className: 'flex flex-col gap-1 text-start text-xs leading-snug',
          'data-testid': `error-recovery-toast-${view.code}`,
        },
        createElement('p', { className: 'font-semibold text-foreground' }, view.title),
        createElement(
          'p',
          { className: 'text-muted-foreground' },
          `${view.cause} ${view.nextStep}`,
        ),
        canInvokeAction && view.action && view.actionLabel
          ? createElement(
              'div',
              { className: 'mt-1.5 flex items-center gap-2' },
              createElement(
                'button',
                {
                  type: 'button',
                  'data-testid': `error-recovery-action-${view.action.action.type}`,
                  className:
                    'inline-flex items-center rounded-md border border-border bg-background px-2.5 py-1 text-[11px] font-medium text-foreground shadow-xs hover:bg-accent hover:text-accent-foreground transition-colors',
                  onClick: () => {
                    toast.dismiss?.(toastInstance.id);
                    executePermittedRecoveryAction(view.action, {
                      router: options?.router,
                      onNavigate: options?.onNavigate,
                      onRetry: options?.onRetry,
                    });
                  },
                },
                view.actionLabel,
              ),
            )
          : null,
      ),
    toastOptions,
  );

  return view;
}
