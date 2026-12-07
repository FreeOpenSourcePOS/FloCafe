'use client';

import { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import toast from 'react-hot-toast';
import { useTranslations } from 'use-intl';
import { MasterPinPrompt } from '@/components/settings/MasterPinPrompt';
import { showErrorRecoveryToast } from '@/lib/error-recovery-ui';
import { dispatchQuickSearchRequest } from '@/lib/quick-search';
import { useAuthStore } from '@/store/auth';
import { getSessionBoundaryEpoch } from '@/store/session-events';
import api from '@/lib/api';

export const RESTORE_FROM_FILE_EVENT = 'flo-restore-from-file';

type PendingPinAction = 'backup' | 'restore' | null;

export default function MenuActionHandler() {
  const tCommon = useTranslations('common');
  const tBackup = useTranslations('backup');
  const tSettings = useTranslations('settings');
  const tAuth = useTranslations('auth');
  const tErrorRecovery = useTranslations('errorRecovery');
  const router = useRouter();
  const [pendingPinAction, setPendingPinAction] = useState<PendingPinAction>(null);
  const backupInFlightRef = useRef(false);
  const restoreRoutingInFlightRef = useRef(false);
  const handlersRef = useRef({ beginPinGatedAction, routeRestoreRequest, runBackup });

  function captureSessionGuard() {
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
  }

  async function runBackup(pin: string) {
    if (!window.electronAPI?.backupDatabase)
      return { success: false, error: tCommon('notAvailable') };
    if (backupInFlightRef.current) return { success: false, error: tBackup('creating') };
    backupInFlightRef.current = true;

    const isSameSession = captureSessionGuard();
    // Only offer toast retry when no Master PIN was supplied; when MasterPinPrompt is open,
    // re-submitting through the modal avoids replaying a wrong PIN or closing over plaintext PINs.
    const retryBackup = pin ? undefined : () => void handlersRef.current.runBackup('');
    toast.dismiss('backup-error');
    toast.dismiss('backup-pin-missing');
    toast.loading(tBackup('creating'), { id: 'backup' });
    try {
      const result = await window.electronAPI.backupDatabase(pin);
      if (!isSameSession()) {
        return { success: false, error: tCommon('somethingWrong') };
      }
      if (result.success) {
        toast.success(tBackup('savedTo', { path: result.path ?? '' }));
        return result;
      }
      if (result.error === 'Cancelled') {
        return result;
      }
      const view = showErrorRecoveryToast(result, {
        domain: 'backup',
        tenant: useAuthStore.getState().currentTenant,
        getCurrentTenant: () => useAuthStore.getState().currentTenant,
        isSessionValid: isSameSession,
        router,
        t: tErrorRecovery,
        onRetry: retryBackup,
        toastId: 'backup-error',
      });
      return { success: false, error: view.title };
    } catch (err) {
      if (!isSameSession()) {
        return { success: false, error: tCommon('somethingWrong') };
      }
      const view = showErrorRecoveryToast(err, {
        domain: 'backup',
        tenant: useAuthStore.getState().currentTenant,
        getCurrentTenant: () => useAuthStore.getState().currentTenant,
        isSessionValid: isSameSession,
        router,
        t: tErrorRecovery,
        onRetry: retryBackup,
        toastId: 'backup-error',
      });
      return { success: false, error: view.title };
    } finally {
      backupInFlightRef.current = false;
      toast.remove('backup');
    }
  }

  async function handlePinSubmit(pin: string) {
    const result = await runBackup(pin);
    if (result.success || result.error === 'Cancelled') {
      setPendingPinAction(null);
    }
    return result;
  }

  async function beginPinGatedAction(action: 'backup') {
    const isSameSession = captureSessionGuard();
    try {
      const status = await window.electronAPI?.getMasterPinStatus?.();
      if (!isSameSession()) return;

      if (!status || 'error' in status) {
        showErrorRecoveryToast(status ?? { code: 'backup.failed' }, {
          domain: 'backup',
          tenant: useAuthStore.getState().currentTenant,
          getCurrentTenant: () => useAuthStore.getState().currentTenant,
          isSessionValid: isSameSession,
          router,
          t: tErrorRecovery,
          onRetry: () => void handlersRef.current.beginPinGatedAction(action),
          toastId: 'backup-error',
        });
        return;
      }

      if (!status.available) {
        // No OS-backed encryption on this machine — the gate is inert, proceed directly.
        await runBackup('');
        return;
      }

      if (!status.isSet) {
        const view = showErrorRecoveryToast('backup.pin_missing', {
          domain: 'backup',
          tenant: useAuthStore.getState().currentTenant,
          getCurrentTenant: () => useAuthStore.getState().currentTenant,
          isSessionValid: isSameSession,
          router,
          t: tErrorRecovery,
          toastId: 'backup-pin-missing',
        });
        if (view.action?.href) {
          router.push(view.action.href);
        }
        return;
      }

      setPendingPinAction(action);
    } catch (err) {
      if (!isSameSession()) return;
      showErrorRecoveryToast(err, {
        domain: 'backup',
        tenant: useAuthStore.getState().currentTenant,
        getCurrentTenant: () => useAuthStore.getState().currentTenant,
        isSessionValid: isSameSession,
        router,
        t: tErrorRecovery,
        onRetry: () => void handlersRef.current.beginPinGatedAction(action),
        toastId: 'backup-error',
      });
    }
  }

  type AuthOutcome = 'signed-in' | 'signed-out' | 'unknown';

  async function waitForAuthHydration(): Promise<AuthOutcome> {
    const outcome = (): AuthOutcome => (useAuthStore.getState().user ? 'signed-in' : 'signed-out');
    if (!useAuthStore.getState().loading) return outcome();
    return new Promise((resolve) => {
      const unsubscribe = useAuthStore.subscribe((next) => {
        if (next.loading) return;
        unsubscribe();
        clearTimeout(timer);
        resolve(outcome());
      });
      // A slow session check is not proof of a signed-out session.
      const timer = setTimeout(() => {
        unsubscribe();
        resolve('unknown');
      }, 3000);
    });
  }

  async function routeRestoreRequest() {
    if (restoreRoutingInFlightRef.current) return;
    restoreRoutingInFlightRef.current = true;
    try {
      const auth = await waitForAuthHydration();
      if (auth !== 'signed-out') {
        router.push('/settings?tab=data&action=restore-from-file');
        return;
      }
      try {
        const { data } = await api.get('/auth/setup/status');
        if (data?.needsSetup) {
          if (window.location.pathname.startsWith('/setup')) {
            window.dispatchEvent(new CustomEvent(RESTORE_FROM_FILE_EVENT));
          } else {
            router.push('/setup?action=restore-from-file');
          }
          return;
        }
      } catch {
        // Fall through to sign-in.
      }
      toast.error(tAuth('signInTitle'));
      router.push('/auth/login');
    } finally {
      restoreRoutingInFlightRef.current = false;
    }
  }

  useEffect(() => {
    handlersRef.current = { beginPinGatedAction, routeRestoreRequest, runBackup };
  });

  useEffect(() => {
    if (typeof window === 'undefined' || !window.electronAPI) return;

    const handleKeyDown = (e: KeyboardEvent) => {
      if (
        !e.defaultPrevented &&
        !e.repeat &&
        (e.metaKey || e.ctrlKey) &&
        e.shiftKey &&
        !e.altKey &&
        e.key?.toLowerCase() === 'r'
      ) {
        e.preventDefault?.();
        void handlersRef.current.routeRestoreRequest();
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    const unsubscribe = window.electronAPI.onMenuAction?.((action: string) => {
      console.log('[Menu] Action received:', action);

      switch (action) {
        case 'new-order':
          router.push('/pos');
          break;
        case 'quick-search': {
          const rawPath = window.location.pathname || '/';
          const currentPath = rawPath.length > 1 ? rawPath.replace(/\/+$/, '') : rawPath;
          const isPaletteOpen = Boolean(
            document.querySelector('[data-testid="command-palette-dialog"]'),
          );
          const hasBlockingModal = Boolean(
            document.querySelector(
              '[role="dialog"]:not([aria-hidden="true"]):not([data-state="closed"]), [role="alertdialog"]:not([aria-hidden="true"]):not([data-state="closed"])',
            ),
          );
          if (currentPath === '/pos') {
            if (!isPaletteOpen && !hasBlockingModal) {
              dispatchQuickSearchRequest();
            }
            break;
          }
          if (currentPath === '/settings' && !isPaletteOpen) {
            const settingsInput = document.querySelector<HTMLInputElement>(
              '[data-testid="settings-search-input"]',
            );
            if (settingsInput && !hasBlockingModal) {
              settingsInput.focus();
              settingsInput.select();
              break;
            }
          }
          if (useAuthStore.getState().currentTenant) {
            window.dispatchEvent(new CustomEvent('flo:command-palette-cmd-k'));
          }
          break;
        }
        case 'view-orders':
        case 'go-orders':
          router.push('/orders');
          break;
        case 'report-daily':
        case 'report-sales':
          router.push('/dashboard');
          break;
        case 'report-x':
          router.push('/dashboard?action=cash-close&view=x-report');
          break;
        case 'report-z':
          router.push('/dashboard?action=cash-close&view=z-report');
          break;
        case 'settings-business':
          router.push('/settings?tab=general');
          break;
        case 'settings-tax':
          router.push('/settings?tab=tax');
          break;
        case 'settings-printer':
          router.push('/settings?tab=printers');
          break;
        case 'settings-kitchen':
          router.push('/settings?tab=kds');
          break;
        case 'go-pos':
          router.push('/pos');
          break;
        case 'go-dashboard':
          router.push('/dashboard');
          break;
        case 'go-kds':
          router.push('/kds');
          break;
        case 'go-tables':
          router.push('/tables');
          break;
        case 'go-products':
          router.push('/products');
          break;
        case 'go-inventory':
          router.push('/inventory');
          break;
        case 'go-customers':
          router.push('/customers');
          break;
        case 'go-staff':
          router.push('/staff');
          break;
        case 'backup-database':
          void handlersRef.current.beginPinGatedAction('backup');
          break;
        case 'menu-restore-from-file':
          void handlersRef.current.routeRestoreRequest();
          break;
        case 'menu-db-health-check':
          router.push('/settings?tab=data&action=health-check');
          break;
        case 'menu-db-initialize':
          router.push('/settings?tab=data&action=initialize-db');
          break;
        case 'menu-master-pin':
          router.push('/settings?tab=data&action=master-pin');
          break;
        case 'lock':
        case 'lock-terminal':
          void useAuthStore.getState().lock();
          break;
        default:
          console.log('[Menu] Unknown action:', action);
      }
    });

    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      unsubscribe?.();
    };
  }, [router]);

  return (
    <MasterPinPrompt
      open={pendingPinAction !== null}
      mode="verify"
      title={
        pendingPinAction === 'backup'
          ? tSettings('confirmBackupTitle')
          : tSettings('confirmRestoreTitle')
      }
      description={tSettings('enterMasterPinPrompt')}
      onCancel={() => setPendingPinAction(null)}
      onSubmit={handlePinSubmit}
    />
  );
}
