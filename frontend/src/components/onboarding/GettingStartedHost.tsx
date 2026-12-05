'use client';

import { useEffect, useId, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import { usePathname, useRouter } from 'next/navigation';
import {
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Circle,
  Compass,
  PlayCircle,
  Sparkles,
} from 'lucide-react';
import { useTranslations, type AppConfig } from 'use-intl';
import { Button } from '@/components/ui/button';
import { useAuthStore } from '@/store/auth';
import { useCartStore } from '@/store/cart';
import { isDemoMode } from '@/lib/demo';
import { tenantCan } from '@/lib/permissions';
import { normalizePathname } from '@/lib/utils';
import {
  ONBOARDING_EVENT_DEMO_MODE_CHANGED,
  ONBOARDING_EVENT_DEMO_SIGNAL,
  ONBOARDING_EVENT_OPEN,
  ONBOARDING_EVENT_START_TOUR,
  dispatchDemoOpenPrints,
  getChecklistSteps,
  hasOpenBlockingDialog,
  isOnboardingEligible,
  markOnboardingStepDone,
  readOnboardingState,
  writeOnboardingState,
  type ChecklistStepDefinition,
  type DemoStepId,
  type OnboardingMode,
  type OnboardingModeState,
} from '@/lib/onboarding';
import { SpotlightTour } from '@/components/onboarding/SpotlightTour';

type OnboardingKey = keyof AppConfig['Messages']['onboarding'];

let posOnboardingSlotEl: HTMLDivElement | null = null;
const posSlotListeners = new Set<() => void>();

function subscribePosOnboardingSlot(listener: () => void): () => void {
  posSlotListeners.add(listener);
  return () => {
    posSlotListeners.delete(listener);
  };
}

function getPosOnboardingSlot(): HTMLDivElement | null {
  return posOnboardingSlotEl;
}

function getServerPosOnboardingSlot(): HTMLDivElement | null {
  return null;
}

function attachPosOnboardingSlot(el: HTMLDivElement | null): (() => void) | undefined {
  if (!el) return;
  posOnboardingSlotEl = el;
  for (const listener of posSlotListeners) listener();
  return () => {
    if (posOnboardingSlotEl === el) {
      posOnboardingSlotEl = null;
      for (const listener of posSlotListeners) listener();
    }
  };
}

/** In-flow portal target inside the POS ProductGrid/Floor column so CartPanel keeps full height. */
export function PosOnboardingSlot() {
  return <div ref={attachPosOnboardingSlot} className="contents" />;
}

let statusBarOnboardingSlotEl: HTMLDivElement | null = null;
const statusBarSlotListeners = new Set<() => void>();

function subscribeStatusBarOnboardingSlot(listener: () => void): () => void {
  statusBarSlotListeners.add(listener);
  return () => {
    statusBarSlotListeners.delete(listener);
  };
}

function getStatusBarOnboardingSlot(): HTMLDivElement | null {
  return statusBarOnboardingSlotEl;
}

function getServerStatusBarOnboardingSlot(): HTMLDivElement | null {
  return null;
}

function attachStatusBarOnboardingSlot(el: HTMLDivElement | null): (() => void) | undefined {
  if (!el) return;
  statusBarOnboardingSlotEl = el;
  for (const listener of statusBarSlotListeners) listener();
  return () => {
    if (statusBarOnboardingSlotEl === el) {
      statusBarOnboardingSlotEl = null;
      for (const listener of statusBarSlotListeners) listener();
    }
  };
}

/** In-flow portal target inside StatusBar for the collapsed Getting Started pill. */
export function StatusBarOnboardingSlot() {
  return <div ref={attachStatusBarOnboardingSlot} className="contents" />;
}

const SHORT_VIEWPORT_QUERY = '(max-height: 640px)';

function subscribeShortViewport(listener: () => void): () => void {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return () => {};
  }
  const mq = window.matchMedia(SHORT_VIEWPORT_QUERY);
  mq.addEventListener('change', listener);
  return () => mq.removeEventListener('change', listener);
}

function getShortViewport(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
  return window.matchMedia(SHORT_VIEWPORT_QUERY).matches;
}

function getServerShortViewport(): boolean {
  return false;
}

export default function GettingStartedHost() {
  const t = useTranslations('onboarding');
  const router = useRouter();
  const rawPathname = usePathname();
  const pathname = normalizePathname(rawPathname);
  const headingId = useId();

  const user = useAuthStore((s) => s.user);
  const currentTenant = useAuthStore((s) => s.currentTenant);
  const cartItemCount = useCartStore((s) => s.items.length);

  const [hydrated, setHydrated] = useState(false);
  const [demoMode, setDemoMode] = useState(false);
  const [guideState, setGuideState] = useState<OnboardingModeState>(() =>
    readOnboardingState('live', null),
  );
  const [tourOpen, setTourOpen] = useState(false);
  const [dialogBlocking, setDialogBlocking] = useState(false);
  const [diagnosticsPromptOpen, setDiagnosticsPromptOpen] = useState(false);
  const [expandedForPath, setExpandedForPath] = useState<string | null>(null);
  const [stepsExpandedShort, setStepsExpandedShort] = useState(false);
  const restoreFocusToCardRef = useRef(false);
  const currentTenantRef = useRef(currentTenant);
  useEffect(() => {
    currentTenantRef.current = currentTenant;
  }, [currentTenant]);
  const posOnboardingSlot = useSyncExternalStore(
    subscribePosOnboardingSlot,
    getPosOnboardingSlot,
    getServerPosOnboardingSlot,
  );
  const statusBarOnboardingSlot = useSyncExternalStore(
    subscribeStatusBarOnboardingSlot,
    getStatusBarOnboardingSlot,
    getServerStatusBarOnboardingSlot,
  );
  const isShortViewport = useSyncExternalStore(
    subscribeShortViewport,
    getShortViewport,
    getServerShortViewport,
  );

  const mode: OnboardingMode = demoMode ? 'demo' : 'live';
  const eligible = isOnboardingEligible({
    pathname,
    user,
    currentTenant,
    demoMode,
  });

  const [prevEligible, setPrevEligible] = useState(eligible);
  if (eligible !== prevEligible) {
    setPrevEligible(eligible);
    if (!eligible) {
      setTourOpen(false);
      setDialogBlocking(false);
      setDiagnosticsPromptOpen(false);
    }
  }

  const [prevPathname, setPrevPathname] = useState(pathname);
  if (pathname !== prevPathname) {
    setPrevPathname(pathname);
    if (expandedForPath !== null && expandedForPath !== pathname) {
      setExpandedForPath(null);
    }
    if (stepsExpandedShort) {
      setStepsExpandedShort(false);
    }
  }

  // Hydrate demo flag and mode-scoped localStorage on client mount without extra API calls.
  useEffect(() => {
    const currentDemo = isDemoMode();
    const initialMode: OnboardingMode = currentDemo ? 'demo' : 'live';
    // Initial client hydration from localStorage.
    // oxlint-disable-next-line react-hooks/set-state-in-effect
    setDemoMode(currentDemo);
    setGuideState(readOnboardingState(initialMode));
    setHydrated(true);
  }, []);

  // React to Demo Mode changes dispatched by setDemoMode() without polling.
  useEffect(() => {
    const handleDemoChange = (event: Event) => {
      const detail = (event as CustomEvent<{ demo?: boolean }>).detail;
      const nextDemo = typeof detail?.demo === 'boolean' ? detail.demo : isDemoMode();
      setDemoMode(nextDemo);
      setGuideState(readOnboardingState(nextDemo ? 'demo' : 'live'));
      setExpandedForPath(null);
      setTourOpen(false);
    };
    window.addEventListener(ONBOARDING_EVENT_DEMO_MODE_CHANGED, handleDemoChange);
    return () => window.removeEventListener(ONBOARDING_EVENT_DEMO_MODE_CHANGED, handleDemoChange);
  }, []);

  // Re-read storage when switching between live and demo mode.
  useEffect(() => {
    if (!hydrated) return;
    // Sync persisted mode state when mode switches.
    // oxlint-disable-next-line react-hooks/set-state-in-effect
    setGuideState(readOnboardingState(mode));
  }, [hydrated, mode]);

  const persistState = (updater: (prev: OnboardingModeState) => OnboardingModeState) => {
    setGuideState((prev) => {
      const next = updater(prev);
      writeOnboardingState(mode, next);
      return next;
    });
  };

  // Listen for explicit reopen / restart tour events from Settings & Help.
  useEffect(() => {
    const handleOpen = (event: Event) => {
      const detail = (event as CustomEvent<{ mode?: OnboardingMode; state?: OnboardingModeState }>)
        .detail;
      const currentMode: OnboardingMode = detail?.mode ?? (isDemoMode() ? 'demo' : 'live');
      setDemoMode(currentMode === 'demo');
      setGuideState(detail?.state ?? readOnboardingState(currentMode));
      setDialogBlocking(hasOpenBlockingDialog(document));
      setExpandedForPath(normalizePathname(window.location.pathname));
      setTourOpen(false);
    };
    const handleStartTour = (event: Event) => {
      const detail = (event as CustomEvent<{ mode?: OnboardingMode; state?: OnboardingModeState }>)
        .detail;
      const currentMode: OnboardingMode = detail?.mode ?? (isDemoMode() ? 'demo' : 'live');
      const blocking = hasOpenBlockingDialog(document);
      restoreFocusToCardRef.current = false;
      setDemoMode(currentMode === 'demo');
      setGuideState(detail?.state ?? readOnboardingState(currentMode));
      setDialogBlocking(blocking);
      if (!blocking) {
        const currentPath = normalizePathname(window.location.pathname);
        if (currentPath !== '/pos' && tenantCan(currentTenantRef.current, 'pos.use')) {
          router.push('/pos');
        }
        setTourOpen(true);
      } else {
        setTourOpen(false);
      }
    };
    window.addEventListener(ONBOARDING_EVENT_OPEN, handleOpen);
    window.addEventListener(ONBOARDING_EVENT_START_TOUR, handleStartTour);
    return () => {
      window.removeEventListener(ONBOARDING_EVENT_OPEN, handleOpen);
      window.removeEventListener(ONBOARDING_EVENT_START_TOUR, handleStartTour);
    };
  }, [router]);

  // Demo Mode interactive signal listeners (zero polling, client-side events only).
  useEffect(() => {
    if (!hydrated || !demoMode || !eligible) return;
    const handleDemoSignal = (event: Event) => {
      const step = (event as CustomEvent<{ step?: DemoStepId }>).detail?.step;
      if (step) {
        setGuideState((prev) => markOnboardingStepDone('demo', step, undefined, prev));
      }
    };
    window.addEventListener(ONBOARDING_EVENT_DEMO_SIGNAL, handleDemoSignal);
    return () => window.removeEventListener(ONBOARDING_EVENT_DEMO_SIGNAL, handleDemoSignal);
  }, [demoMode, eligible, hydrated]);

  // Demo Mode: auto-complete "Add an item to cart" when cart has an item.
  useEffect(() => {
    if (!hydrated || !demoMode || !eligible) return;
    if (cartItemCount > 0) {
      // Syncing interactive checklist state from Zustand cart store.
      // oxlint-disable-next-line react-hooks/set-state-in-effect
      setGuideState((prev) => markOnboardingStepDone('demo', 'demo_add_item', undefined, prev));
    }
  }, [cartItemCount, demoMode, eligible, hydrated]);

  // Demo Mode: auto-complete "Explore Menu or Settings" when visiting Products, Settings, or Orders.
  useEffect(() => {
    if (!hydrated || !demoMode || !eligible) return;
    if (pathname === '/products' || pathname === '/settings' || pathname === '/orders') {
      // Syncing interactive checklist state from route navigation.
      // oxlint-disable-next-line react-hooks/set-state-in-effect
      setGuideState((prev) =>
        markOnboardingStepDone('demo', 'demo_explore_settings', undefined, prev),
      );
    }
  }, [demoMode, eligible, hydrated, pathname]);

  // Automatically yield while any blocking modal/dialog/drawer is open so modals never stack.
  useEffect(() => {
    if (!hydrated || !eligible || (guideState.dismissed && !tourOpen)) return;
    let frame: number | null = null;
    const checkDialogs = () => {
      frame = null;
      const blocking = hasOpenBlockingDialog(document);
      setDialogBlocking(blocking);
      setDiagnosticsPromptOpen(
        Boolean(document.querySelector('[data-testid="diagnostics-prompt"]')),
      );
      if (blocking) {
        setTourOpen(false);
      }
    };
    const scheduleCheck = () => {
      if (frame !== null) return;
      frame = window.requestAnimationFrame(checkDialogs);
    };
    checkDialogs();
    const observer = new MutationObserver(scheduleCheck);
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['data-state', 'aria-hidden', 'open', 'inert', 'role', 'hidden'],
    });
    return () => {
      observer.disconnect();
      if (frame !== null) window.cancelAnimationFrame(frame);
    };
  }, [eligible, guideState.dismissed, hydrated, tourOpen]);

  const showCard = hydrated && eligible && !guideState.dismissed && !tourOpen && !dialogBlocking;

  // Restore focus to the card trigger after closing a tour launched from the card.
  useEffect(() => {
    if (tourOpen || !showCard || !restoreFocusToCardRef.current) return;
    restoreFocusToCardRef.current = false;
    const raf = window.requestAnimationFrame(() => {
      const trigger = document.querySelector<HTMLElement>(
        '[data-testid="onboarding-start-tour-btn"], [data-testid="onboarding-pill"]',
      );
      try {
        trigger?.focus();
      } catch {
        // Ignore focus failures if the element became unfocusable.
      }
    });
    return () => window.cancelAnimationFrame(raf);
  }, [showCard, tourOpen]);

  const steps: readonly ChecklistStepDefinition[] = useMemo(
    () => getChecklistSteps(demoMode, currentTenant),
    [currentTenant, demoMode],
  );

  if (!hydrated || !eligible) return null;

  const doneCount = steps.filter((step) => guideState.completedSteps.includes(step.id)).length;
  const allDone = steps.length > 0 && doneCount === steps.length;
  const isPos = pathname === '/pos';
  // On non-POS routes, collapse into the StatusBar pill by default (and while DiagnosticsPromptCard
  // is visible) so tables, detail panels, switches, and prompts stay unobstructed.
  const effectiveCollapsed =
    guideState.collapsed || (!isPos && (expandedForPath !== pathname || diagnosticsPromptOpen));
  const compactShortPosStrip = isPos && isShortViewport && !stepsExpandedShort && !allDone;

  const handleStepClick = (step: ChecklistStepDefinition) => {
    if (!demoMode) {
      setGuideState((prev) => markOnboardingStepDone('live', step.id, undefined, prev));
    }
    if (step.action === 'open-virtual-printer') {
      dispatchDemoOpenPrints();
      return;
    }
    if (step.href) {
      const targetPath = normalizePathname(step.href.split('?')[0]);
      if (targetPath && targetPath !== '/pos') {
        setExpandedForPath(targetPath);
      }
      router.push(step.href);
    }
  };

  const handleDismiss = () => {
    setExpandedForPath(null);
    persistState((prev) => ({ ...prev, dismissed: true, collapsed: false }));
  };

  const handleCollapseToggle = (collapsed: boolean) => {
    setExpandedForPath(collapsed ? null : pathname);
    persistState((prev) => ({ ...prev, collapsed }));
  };

  const handleStartTourFromCard = () => {
    restoreFocusToCardRef.current = true;
    setTourOpen(true);
  };

  const handleTourClose = (completed: boolean) => {
    setTourOpen(false);
    if (completed) {
      persistState((prev) => ({ ...prev, tourCompleted: true }));
    }
  };

  const statusBarSlot = showCard && effectiveCollapsed ? statusBarOnboardingSlot : null;
  const dockedInPosSlot = isPos && Boolean(posOnboardingSlot);
  const progressPercent = steps.length > 0 ? Math.round((doneCount / steps.length) * 100) : 0;

  const expandedCard = (
    <aside
      role="region"
      aria-labelledby={headingId}
      data-onboarding-ui="card"
      data-testid="onboarding-card"
      data-onboarding-mode={mode}
      className={
        dockedInPosSlot
          ? '@container mt-2 mb-9 md:mb-0 shrink-0 rounded-xl border border-border bg-card text-card-foreground shadow-sm max-h-[42vh] overflow-y-auto overscroll-contain'
          : '@container shrink-0 border-t border-border bg-card text-card-foreground shadow-[0_-2px_10px_rgba(15,23,42,0.06)] max-h-[42vh] overflow-y-auto overscroll-contain'
      }
    >
      <div className="flex items-start justify-between gap-2 border-b border-border/80 px-3 py-1.5">
        <div className="flex min-w-0 flex-1 flex-wrap items-center justify-between gap-x-3 gap-y-1.5">
          <div className="flex min-w-0 items-center gap-2">
            <div
              className={`flex size-6 shrink-0 items-center justify-center rounded-md ${
                allDone
                  ? 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400'
                  : demoMode
                    ? 'bg-fuchsia-500/15 text-fuchsia-600 dark:text-fuchsia-400'
                    : 'bg-brand/10 text-brand dark:text-blue-400'
              }`}
            >
              {allDone ? (
                <CheckCircle2 className="size-3.5" aria-hidden="true" />
              ) : demoMode ? (
                <Compass className="size-3.5" aria-hidden="true" />
              ) : (
                <Sparkles className="size-3.5" aria-hidden="true" />
              )}
            </div>
            <div className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-0.5">
              <h2 id={headingId} className="truncate text-xs font-semibold text-foreground">
                {demoMode ? t('demoCardTitle') : t('cardTitle')}
              </h2>
              <span
                data-testid="onboarding-progress"
                className={`shrink-0 rounded-full px-1.5 py-0.5 text-[10px] font-semibold tabular-nums ${
                  allDone
                    ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-400'
                    : 'bg-brand/10 text-brand dark:text-blue-400'
                }`}
              >
                {allDone
                  ? t('allDoneBadge', { done: doneCount, total: steps.length })
                  : t('progress', { done: doneCount, total: steps.length })}
              </span>
              {!allDone && (
                <p className="hidden @xl:inline truncate text-[11px] text-muted-foreground">
                  {demoMode ? t('demoCardSubtitle') : t('cardSubtitle')}
                </p>
              )}
            </div>
          </div>

          <div className="flex min-w-0 max-w-full flex-wrap items-center gap-1.5">
            {isPos && isShortViewport && !allDone && (
              <button
                type="button"
                data-testid="onboarding-show-steps-btn"
                onClick={() => setStepsExpandedShort((open) => !open)}
                className="inline-flex min-h-9 items-center rounded-md border border-border/80 bg-background px-2.5 text-xs font-medium text-foreground transition-colors hover:bg-muted"
              >
                {stepsExpandedShort ? t('hideSteps') : t('showSteps')}
              </button>
            )}
            <Button
              type="button"
              size="sm"
              variant={allDone ? 'outline' : 'default'}
              onClick={handleStartTourFromCard}
              data-testid="onboarding-start-tour-btn"
              className={
                allDone
                  ? 'min-h-9 gap-1.5 px-2.5 text-xs font-semibold'
                  : 'min-h-9 gap-1.5 bg-brand px-2.5 text-xs font-semibold text-white hover:bg-brand-hover'
              }
            >
              <PlayCircle className="size-3.5 shrink-0" aria-hidden="true" />
              <span>{allDone ? t('replayTour') : t('takeTour')}</span>
            </Button>
            {allDone ? (
              <Button
                type="button"
                size="sm"
                onClick={handleDismiss}
                data-testid="onboarding-done-btn"
                className="min-h-9 bg-emerald-600 px-3 text-xs font-semibold text-white hover:bg-emerald-700"
              >
                {t('tourFinish')}
              </Button>
            ) : (
              <button
                type="button"
                onClick={handleDismiss}
                data-testid="onboarding-skip-btn"
                className="inline-flex min-h-9 items-center rounded-md px-2 text-xs font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
              >
                {t('skipDontShow')}
              </button>
            )}
          </div>
        </div>

        <button
          type="button"
          data-testid="onboarding-collapse-btn"
          onClick={() => handleCollapseToggle(true)}
          aria-label={t('collapseGuide')}
          className="inline-flex size-9 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
        >
          <ChevronDown className="size-4" aria-hidden="true" />
        </button>
      </div>

      <div className="h-0.5 w-full bg-muted" aria-hidden="true">
        <div
          className={`h-full transition-all duration-300 ${allDone ? 'bg-emerald-500' : 'bg-brand'}`}
          style={{ width: `${progressPercent}%` }}
        />
      </div>

      {allDone ? (
        <div
          data-testid="onboarding-complete-banner"
          className="flex items-center gap-2 bg-emerald-500/5 px-3 py-2 text-xs text-foreground"
        >
          <CheckCircle2
            className="size-4 shrink-0 text-emerald-600 dark:text-emerald-400"
            aria-hidden="true"
          />
          <p className="min-w-0 leading-snug text-muted-foreground">{t('allDoneMessage')}</p>
        </div>
      ) : !compactShortPosStrip ? (
        <ul className="grid grid-cols-1 @lg:grid-cols-2 @3xl:grid-cols-4 gap-1.5 px-3 py-2">
          {steps.map((step) => {
            const completed = guideState.completedSteps.includes(step.id);
            const titleText = t(step.titleKey as OnboardingKey);
            const descText = t(step.descriptionKey as OnboardingKey);
            return (
              <li key={step.id} className="min-w-0">
                <button
                  type="button"
                  data-testid={`onboarding-step-${step.id}`}
                  data-completed={completed ? 'true' : 'false'}
                  title={`${titleText} - ${descText}`}
                  onClick={() => handleStepClick(step)}
                  className="flex h-full w-full items-start gap-2 rounded-lg border border-border/60 bg-background/60 px-2.5 py-2 text-start transition-colors hover:border-border hover:bg-muted/70"
                >
                  {completed ? (
                    <CheckCircle2
                      className="mt-0.5 size-3.5 shrink-0 text-emerald-600 dark:text-emerald-400"
                      aria-hidden="true"
                    />
                  ) : (
                    <Circle
                      className="mt-0.5 size-3.5 shrink-0 text-muted-foreground/70"
                      aria-hidden="true"
                    />
                  )}
                  <span className="min-w-0 flex-1">
                    <span
                      className={`block text-xs font-medium leading-snug ${
                        completed ? 'text-muted-foreground line-through' : 'text-foreground'
                      }`}
                    >
                      {titleText}
                      {completed && <span className="sr-only"> ({t('stepDone')})</span>}
                    </span>
                    <span className="mt-0.5 block line-clamp-2 text-[11px] leading-snug text-muted-foreground">
                      {descText}
                    </span>
                  </span>
                  <ChevronRight
                    className="rtl-flip mt-0.5 size-3.5 shrink-0 text-muted-foreground/70"
                    aria-hidden="true"
                  />
                </button>
              </li>
            );
          })}
        </ul>
      ) : null}
    </aside>
  );

  return (
    <>
      {showCard &&
        (effectiveCollapsed
          ? statusBarSlot
            ? createPortal(
                <>
                  <div className="h-3 w-px bg-border/70 shrink-0" aria-hidden="true" />
                  <button
                    type="button"
                    data-onboarding-ui="pill"
                    data-testid="onboarding-pill"
                    onClick={() => handleCollapseToggle(false)}
                    aria-label={t('expandGuide')}
                    title={demoMode ? t('demoCardTitle') : t('cardTitle')}
                    className="inline-flex h-6 shrink-0 items-center gap-1.5 rounded-full border border-border/80 bg-card px-2 text-[11px] font-semibold text-foreground transition-colors hover:bg-accent"
                  >
                    {allDone ? (
                      <CheckCircle2
                        className="size-3.5 shrink-0 text-emerald-600 dark:text-emerald-400"
                        aria-hidden="true"
                      />
                    ) : demoMode ? (
                      <Compass
                        className="size-3.5 shrink-0 text-fuchsia-600 dark:text-fuchsia-400"
                        aria-hidden="true"
                      />
                    ) : (
                      <Sparkles
                        className="size-3.5 shrink-0 text-brand dark:text-blue-400"
                        aria-hidden="true"
                      />
                    )}
                    <span className="hidden lg:inline">
                      {demoMode ? t('demoCardTitle') : t('cardTitle')}
                    </span>
                    <span
                      className={`rounded-full px-1.5 text-[10px] font-semibold tabular-nums ${
                        allDone
                          ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-400'
                          : 'bg-brand/10 text-brand dark:text-blue-400'
                      }`}
                    >
                      {doneCount}/{steps.length}
                    </span>
                  </button>
                </>,
                statusBarSlot,
              )
            : null
          : isPos
            ? posOnboardingSlot
              ? createPortal(expandedCard, posOnboardingSlot)
              : null
            : expandedCard)}

      <SpotlightTour
        open={tourOpen && !dialogBlocking}
        demoMode={demoMode}
        tenant={currentTenant}
        onClose={handleTourClose}
      />
    </>
  );
}
