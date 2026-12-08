'use client';

import { useEffect, useId, useMemo, useState, useSyncExternalStore } from 'react';
import { usePathname } from 'next/navigation';
import { Bot, Command, Sparkles, Stethoscope, X } from 'lucide-react';
import { useTranslations } from 'use-intl';
import { Button } from '@/components/ui/button';
import { requestOpenCommandPalette } from '@/components/command-palette/shortcuts';
import { isDemoMode, subscribeDemoMode } from '@/lib/demo';
import {
  FEATURE_TIPS_OPEN_EVENT,
  FEATURE_TIPS_STORAGE_PREFIX,
  dismissFeatureTipRelease,
  filterEligibleFeatureTips,
  getDefaultAppVersion,
  hasSuppressingFeatureTipsOverlay,
  isFeatureTipReleaseDismissed,
  isInitialOnboardingActive,
  isSuppressedFeatureTipsPath,
  resolveActiveFeatureTipRelease,
  type FeatureTipDefinition,
  type FeatureTipIcon,
} from '@/lib/feature-tips';
import {
  ONBOARDING_DEMO_STORAGE_KEY,
  ONBOARDING_LIVE_STORAGE_KEY,
  getServerDemoMode,
} from '@/lib/onboarding';
import { normalizePathname } from '@/lib/utils';
import { useAuthStore } from '@/store/auth';
import { onSessionBoundary } from '@/store/session-events';
import { requestOpenStoreDoctor } from '@/store/store-health';

const subscribeNoop = () => () => {};
const getClientTrue = () => true;
const getServerFalse = () => false;

function buildSessionKey(
  tenantId: number | string | null | undefined,
  userId: number | string | null | undefined,
): string {
  return `${tenantId ?? 'none'}:${userId ?? 'none'}`;
}

function TipIcon({ icon }: { icon: FeatureTipIcon }) {
  const iconClass = 'size-4 shrink-0 text-brand';
  switch (icon) {
    case 'command-palette':
      return <Command className={iconClass} aria-hidden="true" />;
    case 'store-doctor':
      return <Stethoscope className={iconClass} aria-hidden="true" />;
    case 'ai-slash-recipes':
      return <Bot className={iconClass} aria-hidden="true" />;
  }
}

export default function WhatsNewCard() {
  const t = useTranslations('featureTips');
  const pathname = normalizePathname(usePathname());
  const headingId = useId();
  const baseId = useId();

  const user = useAuthStore((s) => s.user);
  const currentTenant = useAuthStore((s) => s.currentTenant);
  const demoMode = useSyncExternalStore(subscribeDemoMode, isDemoMode, getServerDemoMode);
  const hydrated = useSyncExternalStore(subscribeNoop, getClientTrue, getServerFalse);

  const [appVersion, setAppVersion] = useState<string>(() => getDefaultAppVersion());
  const [manualOpen, setManualOpen] = useState(false);
  const [overlayBlocked, setOverlayBlocked] = useState(true);
  const [sessionDismissedKey, setSessionDismissedKey] = useState<string | null>(null);
  const [storageRevision, setStorageRevision] = useState(0);

  const sessionKey = buildSessionKey(currentTenant?.id, user?.id);
  const [syncedSessionKey, setSyncedSessionKey] = useState(sessionKey);
  if (sessionKey !== syncedSessionKey) {
    setSyncedSessionKey(sessionKey);
    if (manualOpen) setManualOpen(false);
    if (sessionDismissedKey !== null) setSessionDismissedKey(null);
    setOverlayBlocked(true);
  }

  // Prefer live Electron app version when running inside the desktop shell.
  useEffect(() => {
    if (typeof window === 'undefined' || !window.electronAPI?.getAppInfo) return;
    let active = true;
    window.electronAPI
      .getAppInfo()
      .then((info) => {
        if (!active || 'error' in info || typeof info.version !== 'string') return;
        const trimmed = info.version.trim();
        if (trimmed) setAppVersion(trimmed);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, []);

  // Reset transient visibility and re-read per-user dismissal state across account switches.
  useEffect(() => {
    return onSessionBoundary(() => {
      setManualOpen(false);
      setSessionDismissedKey(null);
      setOverlayBlocked(true);
      setStorageRevision((rev) => rev + 1);
    });
  }, []);

  // Sync dismiss/onboarding updates written in other tabs or windows.
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const handleStorage = (event: StorageEvent) => {
      const key = event.key;
      if (
        key === null ||
        key.startsWith(FEATURE_TIPS_STORAGE_PREFIX) ||
        key === ONBOARDING_LIVE_STORAGE_KEY ||
        key === ONBOARDING_DEMO_STORAGE_KEY
      ) {
        setStorageRevision((rev) => rev + 1);
      }
    };
    window.addEventListener('storage', handleStorage);
    return () => window.removeEventListener('storage', handleStorage);
  }, []);

  // Listen for explicit user-initiated re-open requests (e.g., from Command Palette).
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const handleOpen = () => {
      setOverlayBlocked(hasSuppressingFeatureTipsOverlay(document));
      setManualOpen(true);
    };
    window.addEventListener(FEATURE_TIPS_OPEN_EVENT, handleOpen);
    return () => window.removeEventListener(FEATURE_TIPS_OPEN_EVENT, handleOpen);
  }, []);

  const release = useMemo(() => resolveActiveFeatureTipRelease(appVersion), [appVersion]);
  const tips = useMemo(
    () => (release ? filterEligibleFeatureTips(release.tips, currentTenant) : []),
    [release, currentTenant],
  );

  const releaseVersion = release?.version ?? null;
  const userDismissKey = user && releaseVersion ? `${user.id}:${releaseVersion}` : null;
  const pathSuppressed = isSuppressedFeatureTipsPath(pathname);

  const isDismissed = useMemo(() => {
    void storageRevision;
    if (!hydrated || !user || !releaseVersion) return true;
    if (sessionDismissedKey === userDismissKey) return true;
    return isFeatureTipReleaseDismissed(user.id, releaseVersion);
  }, [hydrated, releaseVersion, sessionDismissedKey, storageRevision, user, userDismissKey]);

  const initialOnboardingActive = useMemo(() => {
    void storageRevision;
    if (!hydrated || !currentTenant) return true;
    return isInitialOnboardingActive({ currentTenant, demoMode });
  }, [currentTenant, demoMode, hydrated, storageRevision]);

  const isCandidate =
    hydrated &&
    Boolean(user && currentTenant) &&
    !pathSuppressed &&
    Boolean(releaseVersion) &&
    tips.length > 0 &&
    (manualOpen || (!initialOnboardingActive && !isDismissed));

  const [prevCandidate, setPrevCandidate] = useState(isCandidate);
  if (isCandidate !== prevCandidate) {
    setPrevCandidate(isCandidate);
    if (!isCandidate && !overlayBlocked) {
      setOverlayBlocked(true);
    }
  }

  // Observe active dialogs, tours, onboarding cards, and corner prompts only when eligible.
  useEffect(() => {
    if (!isCandidate) return;
    let frame: number | null = null;
    const checkOverlays = () => {
      frame = null;
      setOverlayBlocked(hasSuppressingFeatureTipsOverlay(document));
    };
    const scheduleCheck = () => {
      if (frame !== null) return;
      frame = window.requestAnimationFrame(checkOverlays);
    };
    checkOverlays();
    const observer = new MutationObserver(scheduleCheck);
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: [
        'data-state',
        'data-tour',
        'data-onboarding-ui',
        'aria-hidden',
        'open',
        'inert',
        'role',
        'hidden',
      ],
    });
    return () => {
      observer.disconnect();
      if (frame !== null) window.cancelAnimationFrame(frame);
    };
  }, [isCandidate, pathname]);

  const visible = isCandidate && !overlayBlocked;
  const userId = user?.id ?? null;

  const dismissCurrentRelease = () => {
    if (userId !== null && releaseVersion) {
      dismissFeatureTipRelease(userId, releaseVersion);
      setSessionDismissedKey(`${userId}:${releaseVersion}`);
    }
    setManualOpen(false);
    setStorageRevision((rev) => rev + 1);
  };

  // Keyboard Escape dismiss while visible (yields if another surface already handled Escape).
  useEffect(() => {
    if (!visible) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || event.keyCode === 229) return;
      if (event.key === 'Escape') {
        if (userId !== null && releaseVersion) {
          dismissFeatureTipRelease(userId, releaseVersion);
          setSessionDismissedKey(`${userId}:${releaseVersion}`);
        }
        setManualOpen(false);
        setStorageRevision((rev) => rev + 1);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [releaseVersion, userId, visible]);

  const handleTryTip = (tip: FeatureTipDefinition) => {
    dismissCurrentRelease();
    switch (tip.action) {
      case 'open-command-palette':
        requestOpenCommandPalette();
        break;
      case 'open-store-doctor':
        requestOpenStoreDoctor();
        break;
      case 'open-ai-assistant':
        if (typeof window !== 'undefined') {
          window.dispatchEvent(new Event('flo:open-ai-assistant'));
        }
        break;
    }
  };

  if (!visible || !releaseVersion) return null;

  return (
    <aside
      aria-labelledby={headingId}
      data-feature-tips-ui="card"
      data-testid="whats-new-card"
      data-release-version={releaseVersion}
      className="fixed bottom-12 end-4 z-40 flex w-[22rem] max-w-[calc(100vw-2rem)] flex-col overflow-hidden rounded-2xl border border-border bg-popover text-popover-foreground shadow-lg dark:shadow-2xl dark:shadow-black/50 motion-safe:animate-in motion-safe:fade-in-0 motion-safe:slide-in-from-bottom-2 motion-safe:duration-200"
    >
      <div className="flex items-start justify-between gap-2 border-b border-border/70 px-4 py-3">
        <div className="min-w-0 flex-1 text-start">
          <div className="mb-1 inline-flex items-center gap-1.5 rounded-full bg-brand/10 px-2 py-0.5 text-[11px] font-semibold text-brand">
            <Sparkles className="size-3 shrink-0" aria-hidden="true" />
            <span>{t('badge')}</span>
          </div>
          <h2 id={headingId} className="text-sm font-semibold leading-snug text-foreground">
            {t('title', { version: releaseVersion })}
          </h2>
          <p className="mt-0.5 text-xs leading-snug text-muted-foreground">{t('subtitle')}</p>
        </div>

        <button
          type="button"
          data-testid="whats-new-close-btn"
          onClick={dismissCurrentRelease}
          aria-label={t('dismiss')}
          className="inline-flex min-h-8 min-w-8 shrink-0 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
        >
          <X className="size-4" aria-hidden="true" />
        </button>
      </div>

      <ul className="divide-y divide-border/60 px-3 py-1.5">
        {tips.map((tip) => {
          const titleId = `${baseId}-title-${tip.id}`;
          const btnId = `${baseId}-try-${tip.id}`;
          return (
            <li
              key={tip.id}
              data-testid={`whats-new-tip-${tip.id}`}
              className="flex items-center gap-2.5 py-2.5"
            >
              <span className="flex size-8 shrink-0 items-center justify-center rounded-lg border border-border/70 bg-muted/50">
                <TipIcon icon={tip.icon} />
              </span>
              <div className="min-w-0 flex-1 text-start">
                <p id={titleId} className="truncate text-xs font-semibold text-foreground">
                  {t(tip.titleKey)}
                </p>
                <p className="mt-0.5 line-clamp-1 text-[11px] leading-snug text-muted-foreground">
                  {t(tip.descriptionKey)}
                </p>
              </div>
              <Button
                id={btnId}
                type="button"
                size="sm"
                variant="outline"
                aria-labelledby={`${btnId} ${titleId}`}
                data-testid={`whats-new-try-${tip.id}`}
                onClick={() => handleTryTip(tip)}
                className="min-h-7 h-auto shrink-0 rounded-lg px-2.5 py-1 text-xs font-medium"
              >
                {t('tryIt')}
              </Button>
            </li>
          );
        })}
      </ul>

      <div className="flex items-center justify-end border-t border-border/70 bg-muted/30 px-3 py-2">
        <Button
          type="button"
          size="sm"
          variant="ghost"
          data-testid="whats-new-dismiss-btn"
          onClick={dismissCurrentRelease}
          className="min-h-7 h-auto px-2.5 py-1 text-xs font-medium text-muted-foreground hover:text-foreground"
        >
          {t('gotIt')}
        </Button>
      </div>
    </aside>
  );
}
