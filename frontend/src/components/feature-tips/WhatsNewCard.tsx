'use client';

import {
  Fragment,
  useEffect,
  useId,
  useMemo,
  useState,
  useSyncExternalStore,
  type KeyboardEvent as ReactKeyboardEvent,
} from 'react';
import { usePathname } from 'next/navigation';
import { Bot, Command, Sparkles, Stethoscope, X } from 'lucide-react';
import { useTranslations } from 'use-intl';
import { Ltr } from '@/components/layout/Ltr';
import { Button } from '@/components/ui/button';
import { requestOpenCommandPalette } from '@/components/command-palette/shortcuts';
import { isDemoMode, subscribeDemoMode } from '@/lib/demo';
import {
  FEATURE_TIPS_STORAGE_PREFIX,
  dismissFeatureTipRelease,
  getDefaultAppVersion,
  hasSuppressingFeatureTipsOverlay,
  resolveFeatureTipsVisibility,
  type FeatureTipDefinition,
  type FeatureTipIcon,
} from '@/lib/feature-tips';
import {
  ONBOARDING_DEMO_STORAGE_KEY,
  ONBOARDING_EVENT_STATE_CHANGED,
  ONBOARDING_LIVE_STORAGE_KEY,
  getServerDemoMode,
} from '@/lib/onboarding';
import { useProactiveSurface } from '@/lib/proactive-surface';
import { normalizePathname } from '@/lib/utils';
import { useAuthStore } from '@/store/auth';
import { onSessionBoundary } from '@/store/session-events';
import { requestOpenStoreDoctor } from '@/store/store-health';

const subscribeNoop = () => () => {};
const getClientTrue = () => true;
const getServerFalse = () => false;
const VERSION_SLOT = '__FLO_VERSION_SLOT__';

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
  const [overlayBlocked, setOverlayBlocked] = useState(true);
  const [pageTourButtonOpen, setPageTourButtonOpen] = useState(false);
  const [sessionDismissedKey, setSessionDismissedKey] = useState<string | null>(null);
  const [storageRevision, setStorageRevision] = useState(0);

  const sessionKey = buildSessionKey(currentTenant?.id, user?.id);
  const [syncedSessionKey, setSyncedSessionKey] = useState(sessionKey);
  if (sessionKey !== syncedSessionKey) {
    setSyncedSessionKey(sessionKey);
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
      setSessionDismissedKey(null);
      setOverlayBlocked(true);
      setStorageRevision((rev) => rev + 1);
    });
  }, []);

  // Sync dismiss/onboarding updates written in this tab or other tabs/windows.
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
    const handleOnboardingStateChanged = () => {
      setStorageRevision((rev) => rev + 1);
    };
    window.addEventListener('storage', handleStorage);
    window.addEventListener(ONBOARDING_EVENT_STATE_CHANGED, handleOnboardingStateChanged);
    return () => {
      window.removeEventListener('storage', handleStorage);
      window.removeEventListener(ONBOARDING_EVENT_STATE_CHANGED, handleOnboardingStateChanged);
    };
  }, []);

  const visibility = useMemo(() => {
    void storageRevision;
    if (!hydrated) {
      return { visible: false, releaseVersion: null, tips: [] as FeatureTipDefinition[] };
    }
    return resolveFeatureTipsVisibility({
      pathname,
      user,
      currentTenant,
      demoMode,
      appVersion,
      doc: null,
    });
  }, [appVersion, currentTenant, demoMode, hydrated, pathname, storageRevision, user]);

  const { releaseVersion, tips } = visibility;
  const userDismissKey = user && releaseVersion ? `${user.id}:${releaseVersion}` : null;
  const dismissedInSession = userDismissKey !== null && sessionDismissedKey === userDismissKey;
  const isCandidate = visibility.visible && !dismissedInSession;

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
      setPageTourButtonOpen(Boolean(document.querySelector('[data-tour="tour-page-button"]')));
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

  const visible = useProactiveSurface('whats-new', isCandidate && !overlayBlocked);
  const userId = user?.id ?? null;

  const dismissCurrentRelease = () => {
    if (userId !== null && releaseVersion) {
      dismissFeatureTipRelease(userId, releaseVersion);
      setSessionDismissedKey(`${userId}:${releaseVersion}`);
    }
    setStorageRevision((rev) => rev + 1);
  };

  // Scope Escape dismissal to keyboard focus inside the card so Escape in page fields or
  // modals never dismisses What's New unexpectedly.
  const handleCardKeyDown = (event: ReactKeyboardEvent<HTMLElement>) => {
    if (event.defaultPrevented || event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (event.key === 'Escape') {
      event.stopPropagation();
      dismissCurrentRelease();
    }
  };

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

  const endClearanceClass = pageTourButtonOpen ? ' pe-12' : '';
  const titleParts = t('title', { version: VERSION_SLOT }).split(VERSION_SLOT);

  return (
    <aside
      aria-labelledby={headingId}
      data-feature-tips-ui="card"
      data-testid="whats-new-card"
      data-release-version={releaseVersion}
      onKeyDown={handleCardKeyDown}
      className={`@container shrink-0 border-t border-border bg-card text-card-foreground shadow-[0_-2px_10px_rgba(15,23,42,0.06)] max-h-[35vh] overflow-y-auto overscroll-contain${endClearanceClass}`}
    >
      <div className="flex items-center justify-between gap-2 border-b border-border/70 px-3 py-1">
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-0.5 text-start">
          <div className="inline-flex shrink-0 items-center gap-1 rounded-full bg-brand/10 px-2 py-0.5 text-[11px] font-semibold text-brand">
            <Sparkles className="size-3 shrink-0" aria-hidden="true" />
            <span>{t('badge')}</span>
          </div>
          <h2 id={headingId} className="truncate text-xs font-semibold text-foreground">
            {titleParts.map((part, index) => (
              <Fragment key={index}>
                {index > 0 && <Ltr>{releaseVersion}</Ltr>}
                {part}
              </Fragment>
            ))}
          </h2>
          <p className="hidden truncate text-[11px] text-muted-foreground @lg:block">
            {t('subtitle')}
          </p>
        </div>

        <div className="flex shrink-0 items-center gap-1">
          <Button
            type="button"
            size="sm"
            variant="ghost"
            data-testid="whats-new-dismiss-btn"
            onClick={dismissCurrentRelease}
            className="touch-target h-auto px-2.5 py-1 text-xs font-medium text-muted-foreground hover:text-foreground"
          >
            {t('gotIt')}
          </Button>
          <button
            type="button"
            data-testid="whats-new-close-btn"
            onClick={dismissCurrentRelease}
            aria-label={t('dismiss')}
            className="touch-target shrink-0 rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
          >
            <X className="size-4" aria-hidden="true" />
          </button>
        </div>
      </div>

      <ul className="grid grid-cols-1 gap-2 px-3 py-1.5 @2xl:grid-cols-3">
        {tips.map((tip) => {
          const titleId = `${baseId}-title-${tip.id}`;
          const btnId = `${baseId}-try-${tip.id}`;
          return (
            <li
              key={tip.id}
              data-testid={`whats-new-tip-${tip.id}`}
              className="flex min-w-0 items-center gap-2 rounded-lg border border-border/70 bg-muted/30 px-2.5 py-1"
            >
              <span className="flex size-7 shrink-0 items-center justify-center rounded-md border border-border/70 bg-background">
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
                className="touch-target h-auto shrink-0 rounded-md px-3 py-1 text-xs font-medium"
              >
                {t('tryIt')}
              </Button>
            </li>
          );
        })}
      </ul>
    </aside>
  );
}
