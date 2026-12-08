'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { ChefHat } from 'lucide-react';
import api from '@/lib/api';
import { KdsLoginForm } from '@/components/kds/KdsLoginForm';
import { KdsWorkspace } from '@/components/kds/KdsWorkspace';
import { useKdsConnection } from '@/hooks/useKdsConnection';
import { useSyncServerLanguage } from '@/lib/i18n';
import { useAuthStore } from '@/store/auth';
import { useTranslations } from 'use-intl';
import type { KdsViewMode } from '@/hooks/useKdsView';

function isTransientKdsCheckError(status: number | undefined): boolean {
  return status === undefined || status === 408 || status === 429 || status >= 500;
}

// Keeps KDS idle until confirmed enabled. Needs no session, so a disabled KDS is
// reported before sign-in.
function useKdsEnabledCheck(): boolean | null {
  const [enabled, setEnabled] = useState<boolean | null>(null);
  useEffect(() => {
    let cancelled = false;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;
    let attempt = 0;

    const scheduleRetry = () => {
      if (cancelled) return;
      const delay = Math.min(15_000, 1000 * 2 ** Math.min(attempt++, 4));
      retryTimer = setTimeout(() => {
        retryTimer = null;
        void check();
      }, delay);
    };

    const check = () =>
      api
        .get('/auth/kds-status')
        .then((res) => {
          if (cancelled) return;
          const value = res.data?.enabled;
          if (typeof value === 'boolean') {
            setEnabled(value);
          } else {
            setEnabled(null);
            scheduleRetry();
          }
        })
        .catch((error: unknown) => {
          if (cancelled) return;
          setEnabled(null);
          const status = (error as { response?: { status?: number } })?.response?.status;
          if (isTransientKdsCheckError(status)) scheduleRetry();
        });

    void check();
    return () => {
      cancelled = true;
      if (retryTimer) clearTimeout(retryTimer);
    };
  }, []);
  return enabled;
}

// Fetches KDS default view from main API (port 3001) instead of standalone server.
function useDashboardKdsDefault(userId?: string | null): KdsViewMode | null {
  const [view, setView] = useState<KdsViewMode | null>(null);
  useEffect(() => {
    // Signed out, this 401 would drop an expired token before the connection sees it.
    if (!userId) return;
    let cancelled = false;
    api
      .get('/settings/kds', { timeout: 3000 })
      .then(({ data }) => {
        if (cancelled) return;
        setView(data?.kds_default_view === 'tabs' ? 'tabs' : 'kanban');
      })
      .catch(() => {
        if (!cancelled) setView((current) => current ?? 'kanban');
      });
    return () => {
      cancelled = true;
    };
  }, [userId]);
  return view;
}

/** Renders the dashboard-embedded KDS workspace with shared POS session synchronization. */
export default function KdsPage() {
  useSyncServerLanguage();
  const t = useTranslations('kds');
  const kdsEnabled = useKdsEnabledCheck();
  // Stay idle until the feature is confirmed on: a disabled KDS refuses the
  // /kds upgrade with 404, which only logs handshake failures.
  const conn = useKdsConnection({
    api,
    enabled: kdsEnabled === true,
    onSessionCleared: (clearedToken) => {
      useAuthStore.getState().clearLocalSession(clearedToken);
    },
    onSessionTokenReplaced: (nextToken, hasPin) => {
      useAuthStore
        .getState()
        .replaceSessionToken(nextToken, hasPin !== undefined ? { has_pin: hasPin } : undefined);
    },
    onSessionAuthenticated: ({ token, user, tenant, tenants }) => {
      useAuthStore.getState().syncAuthenticatedSession({
        token,
        user,
        currentTenant: tenant,
        tenants,
      });
    },
  });
  const kdsDefaultView = useDashboardKdsDefault(conn.user?.id);

  useEffect(() => {
    if (
      conn.user &&
      String(useAuthStore.getState().user?.id) !== String(conn.user.id) &&
      typeof window !== 'undefined' &&
      Boolean(window.localStorage.getItem('token')) &&
      Boolean(window.localStorage.getItem('tenant'))
    ) {
      useAuthStore.getState().loadFromStorage();
    }
  }, [conn.user]);

  if (kdsEnabled === null) {
    return (
      <div className="flex items-center justify-center h-full min-h-[60vh]">
        <div className="w-10 h-10 border-4 border-brand border-t-transparent rounded-full animate-spin" />
      </div>
    );
  }
  if (kdsEnabled === false) {
    return (
      <div className="flex flex-col items-center justify-center h-full min-h-[60vh] gap-3 text-center px-6">
        <ChefHat size={40} className="text-slate-500 dark:text-slate-400" />
        <h1 className="text-lg font-semibold text-foreground">{t('disabledTitle')}</h1>
        <p className="text-sm text-slate-700 dark:text-slate-300 max-w-sm">
          {t('disabledHintDashboard')}
        </p>
        <Link
          href="/settings?tab=kds"
          className="text-sm text-brand dark:text-indigo-300 hover:underline mt-1"
        >
          {t('goToSettings')}
        </Link>
      </div>
    );
  }

  // Wait for the configured view too, so the layout does not switch under the operator.
  if (conn.loading || (conn.user && !kdsDefaultView)) {
    return (
      <div className="flex items-center justify-center h-full min-h-[60vh]">
        <div className="w-10 h-10 border-4 border-brand border-t-transparent rounded-full animate-spin" />
      </div>
    );
  }
  if (!conn.user) {
    // The dashboard shell clips this route, so the sign-in form scrolls on its own.
    return (
      <div className="flex-1 min-h-0 overflow-y-auto">
        <KdsLoginForm conn={conn} />
      </div>
    );
  }
  return <KdsWorkspace conn={conn} serverDefault={kdsDefaultView} />;
}
