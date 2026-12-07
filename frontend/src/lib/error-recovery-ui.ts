/**
 * Frontend presentation and permission-gated recovery helpers for canonical error buckets.
 */

import { createElement } from 'react';
import toast from 'react-hot-toast';
import type { Tenant } from '@/lib/types';
import { getCachedMessages } from '@/lib/i18n/loader';
import { tenantCan } from '@/lib/permissions';
import { getSessionBoundaryEpoch, onSessionBoundary } from '@/store/session-events';
import { SETTINGS_PAGE_ENTRY_PERMISSIONS, type PermissionId } from '@shared/permissions';
import {
  ERROR_RECOVERY_ACTION_LABEL_KEYS,
  resolveErrorRecovery,
  type ErrorRecoveryAction,
  type ErrorRecoveryActionLabelKey,
  type ErrorRecoveryCode,
  type ErrorRecoveryMessageKey,
  type ErrorRecoverySettingsTab,
  type ResolveErrorRecoveryOptions,
} from '@shared/error-recovery';

export type ErrorRecoveryScopedKey = ErrorRecoveryMessageKey extends `errorRecovery.${infer Rest}`
  ? Rest
  : never;

export type ErrorRecoveryScopedTranslator = (key: ErrorRecoveryScopedKey) => string;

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
  getCurrentTenant?: () => Tenant | null | undefined;
  isSessionValid?: () => boolean;
  t?: ErrorRecoveryScopedTranslator;
  router?: RouterLike | null;
  onRetry?: () => void | Promise<void>;
  toastId?: string;
  duration?: number;
}

const MAX_TRACKED_RECOVERY_TOASTS = 50;
const activeRecoveryToastIds = new Set<string>();
let sessionBoundaryBound = false;

function trackRecoveryToastId(id: string): void {
  activeRecoveryToastIds.delete(id);
  activeRecoveryToastIds.add(id);
  while (activeRecoveryToastIds.size > MAX_TRACKED_RECOVERY_TOASTS) {
    const oldest = activeRecoveryToastIds.values().next().value;
    if (oldest === undefined) break;
    activeRecoveryToastIds.delete(oldest);
  }
}

function ensureSessionBoundaryDismissal(): void {
  if (sessionBoundaryBound) return;
  sessionBoundaryBound = true;
  onSessionBoundary(() => {
    for (const id of activeRecoveryToastIds) {
      toast.dismiss?.(id);
    }
    activeRecoveryToastIds.clear();
  });
}

export type PrinterPrerequisiteMessage =
  | { readonly namespace: 'pos'; readonly key: 'validationShiftRequiredGuidance' }
  | {
      readonly namespace: 'settings';
      readonly key:
        | 'storeTimezoneRequired'
        | 'noPrintersConfigured'
        | 'printerConfigIncomplete'
        | 'cashDrawerPulseFailed'
        | 'testPrintFailed';
    };

/** Maps known 4xx printer-action prerequisite failures to localized guidance keys. */
export function resolvePrinterPrerequisiteMessageKey(
  err: unknown,
  kind: 'test-print' | 'kick-drawer',
): PrinterPrerequisiteMessage | null {
  const response = (err as { response?: { status?: unknown; data?: { error?: unknown } } })
    ?.response;
  const status = typeof response?.status === 'number' ? response.status : null;
  const apiError = typeof response?.data?.error === 'string' ? response.data.error.trim() : '';

  if (status === 409 && apiError === 'open_cash_shift_required') {
    return { namespace: 'pos', key: 'validationShiftRequiredGuidance' };
  }
  if (status === 409 && apiError === 'regional_not_configured') {
    return { namespace: 'settings', key: 'storeTimezoneRequired' };
  }
  if (
    status === 404 &&
    (apiError === 'No default printer configured' ||
      apiError === 'No printer configured for cash drawer kick')
  ) {
    return { namespace: 'settings', key: 'noPrintersConfigured' };
  }
  if (
    status === 400 &&
    (apiError === 'No IP address configured' || apiError === 'Unsupported printer connection type')
  ) {
    return { namespace: 'settings', key: 'printerConfigIncomplete' };
  }
  if (status === 403) {
    return {
      namespace: 'settings',
      key: kind === 'kick-drawer' ? 'cashDrawerPulseFailed' : 'testPrintFailed',
    };
  }
  return null;
}

const SETTINGS_TAB_REQUIRED_PERMISSION: Record<ErrorRecoverySettingsTab, PermissionId> = {
  data: 'database.manage',
  'receipts-printers': 'printers.manage',
  'mobile-access': 'mobile-access.manage',
  whatsapp: 'whatsapp.manage',
  privacy: 'offline-mode.manage',
};

export function requiredPermissionForSettingsTab(tab: ErrorRecoverySettingsTab): PermissionId {
  return SETTINGS_TAB_REQUIRED_PERMISSION[tab] ?? 'settings.manage';
}

function canOpenSettingsPage(tenant: Tenant | null | undefined): boolean {
  if (!tenant) return false;
  return SETTINGS_PAGE_ENTRY_PERMISSIONS.some((permission) => tenantCan(tenant, permission));
}

function buildSettingsHref(tab: ErrorRecoverySettingsTab, action?: string): string {
  const query = new URLSearchParams({ tab });
  if (action && action.trim()) {
    query.set('action', action.trim());
  }
  return `/settings?${query.toString()}`;
}

function lookupEnglishFallback(key: ErrorRecoveryMessageKey): string {
  const messages = getCachedMessages('en');
  if (!messages) return '';
  let node: unknown = messages;
  for (const part of key.split('.')) {
    if (node === null || typeof node !== 'object') return '';
    node = (node as Record<string, unknown>)[part];
  }
  return typeof node === 'string' ? node : '';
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
  t?: ErrorRecoveryScopedTranslator,
): string {
  const scopedKey = key.slice('errorRecovery.'.length) as ErrorRecoveryScopedKey;
  if (t) {
    try {
      const value = t(scopedKey);
      if (value && value !== scopedKey && value !== key) {
        return value;
      }
    } catch {
      // Fall through to bundled English message.
    }
  }
  return lookupEnglishFallback(key);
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
    connectionType: options?.connectionType,
    fallbackCode: options?.fallbackCode,
    isOnline,
  });

  const hasRetryHandler = typeof options?.onRetry === 'function';
  const hasNavigationHandler = typeof options?.router?.push === 'function';

  const permittedAction = resolvePermittedRecoveryAction(resolved.recoveryAction, options?.tenant, {
    hasRetryHandler,
    hasNavigationHandler: options?.router !== undefined ? hasNavigationHandler : undefined,
  });

  const title = translateRecoveryKey(resolved.titleKey, options?.t);
  const cause = translateRecoveryKey(resolved.causeKey, options?.t);
  const nextStep = translateRecoveryKey(resolved.nextStepKey, options?.t);
  const actionLabel = permittedAction
    ? translateRecoveryKey(permittedAction.labelKey, options?.t)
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
    onRetry?: () => void | Promise<void>;
  },
): boolean {
  if (!permitted) return false;
  if (permitted.action.type === 'retry') {
    if (typeof handlers.onRetry !== 'function') return false;
    void handlers.onRetry();
    return true;
  }
  if (!permitted.href || typeof handlers.router?.push !== 'function') return false;
  handlers.router.push(permitted.href);
  return true;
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
  if (options?.isSessionValid && !options.isSessionValid()) {
    return view;
  }

  ensureSessionBoundaryDismissal();
  const createdEpoch = getSessionBoundaryEpoch();
  const createdTenantId = options?.tenant?.id ?? null;

  const canInvokeAction =
    view.action !== null &&
    view.actionLabel !== null &&
    (view.action.action.type === 'retry'
      ? typeof options?.onRetry === 'function'
      : Boolean(view.action.href && typeof options?.router?.push === 'function'));

  const duration = options?.duration ?? (canInvokeAction ? 7000 : 5500);
  const toastOptions = {
    duration,
    ...(options?.toastId ? { id: options.toastId } : {}),
  };

  const renderedToastId = toast.error((toastInstance) => {
    if (toastInstance.visible === false) {
      activeRecoveryToastIds.delete(toastInstance.id);
    }
    return createElement(
      'div',
      {
        className: 'flex flex-col gap-1 text-start text-xs leading-snug',
        'data-testid': `error-recovery-toast-${view.code}`,
      },
      createElement('p', { className: 'font-semibold text-foreground' }, view.title),
      createElement('p', { className: 'text-muted-foreground' }, `${view.cause} ${view.nextStep}`),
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
                  'inline-flex items-center rounded-md border border-border bg-background px-2.5 py-1 text-[11px] font-medium text-foreground shadow-xs hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 transition-colors',
                onClick: () => {
                  toast.dismiss?.(toastInstance.id);
                  activeRecoveryToastIds.delete(toastInstance.id);
                  // Reject stale clicks if the auth session or tenant changed while the toast was visible.
                  if (getSessionBoundaryEpoch() !== createdEpoch) return;
                  if (options?.isSessionValid && !options.isSessionValid()) return;
                  let actionToExecute = view.action;
                  if (options?.getCurrentTenant) {
                    const liveTenant = options.getCurrentTenant();
                    if ((liveTenant?.id ?? null) !== createdTenantId) return;
                    if (actionToExecute && actionToExecute.action.type !== 'retry') {
                      actionToExecute = resolvePermittedRecoveryAction(
                        actionToExecute.action,
                        liveTenant,
                        { hasNavigationHandler: true },
                      );
                    }
                  }
                  executePermittedRecoveryAction(actionToExecute, {
                    router: options?.router,
                    onRetry: options?.onRetry,
                  });
                },
              },
              view.actionLabel,
            ),
          )
        : null,
    );
  }, toastOptions);
  if (typeof renderedToastId === 'string' && renderedToastId) {
    trackRecoveryToastId(renderedToastId);
  }

  return view;
}
