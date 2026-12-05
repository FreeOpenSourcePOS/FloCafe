'use client';

import { useEffect, useId, useMemo, useState, useSyncExternalStore } from 'react';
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
  const [expandedForPath, setExpandedForPath] = useState<string | null>(null);
  const posOnboardingSlot = useSyncExternalStore(
    subscribePosOnboardingSlot,
    getPosOnboardingSlot,
    getServerPosOnboardingSlot,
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
    const handleOpen = () => {
      const currentMode: OnboardingMode = isDemoMode() ? 'demo' : 'live';
      setDemoMode(currentMode === 'demo');
      setGuideState(readOnboardingState(currentMode));
      setDialogBlocking(hasOpenBlockingDialog(document));
      setExpandedForPath(normalizePathname(window.location.pathname));
      setTourOpen(false);
    };
    const handleStartTour = () => {
      const currentMode: OnboardingMode = isDemoMode() ? 'demo' : 'live';
      const blocking = hasOpenBlockingDialog(document);
      setDemoMode(currentMode === 'demo');
      setGuideState(readOnboardingState(currentMode));
      setDialogBlocking(blocking);
      setTourOpen(!blocking);
    };
    window.addEventListener(ONBOARDING_EVENT_OPEN, handleOpen);
    window.addEventListener(ONBOARDING_EVENT_START_TOUR, handleStartTour);
    return () => {
      window.removeEventListener(ONBOARDING_EVENT_OPEN, handleOpen);
      window.removeEventListener(ONBOARDING_EVENT_START_TOUR, handleStartTour);
    };
  }, []);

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

  const steps: readonly ChecklistStepDefinition[] = useMemo(
    () => getChecklistSteps(demoMode, currentTenant),
    [currentTenant, demoMode],
  );

  if (!hydrated || !eligible) return null;

  const doneCount = steps.filter((step) => guideState.completedSteps.includes(step.id)).length;
  const isPos = pathname === '/pos';
  // On non-POS routes, collapse into the StatusBar pill by default so tables, detail panels,
  // switches, and page actions stay unobstructed unless explicitly expanded for that route.
  const effectiveCollapsed = guideState.collapsed || (!isPos && expandedForPath !== pathname);
  // Reserve inline-end padding on mobile POS so the floating cart FAB (bottom-5 end-5 w-14) never overlaps card controls.
  const dockPaddingEndClass = isPos ? 'pe-20 md:pe-3' : 'pe-3';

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

  const handleTourClose = (completed: boolean) => {
    setTourOpen(false);
    if (completed) {
      persistState((prev) => ({ ...prev, tourCompleted: true }));
    }
  };

  const showCard = !guideState.dismissed && !tourOpen && !dialogBlocking;
  const statusBarSlot =
    showCard && effectiveCollapsed && typeof document !== 'undefined'
      ? document.getElementById('status-bar-onboarding-slot')
      : null;
  const dockedInPosSlot = isPos && Boolean(posOnboardingSlot);

  const expandedCard = (
    <aside
      role="region"
      aria-labelledby={headingId}
      data-onboarding-ui="card"
      data-testid="onboarding-card"
      data-onboarding-mode={mode}
      className={
        dockedInPosSlot
          ? '@container mt-2 shrink-0 rounded-xl border border-border bg-card text-card-foreground shadow-sm max-h-[42vh] overflow-y-auto overscroll-contain'
          : '@container shrink-0 border-t border-border bg-card text-card-foreground shadow-[0_-2px_10px_rgba(15,23,42,0.06)] max-h-[42vh] overflow-y-auto overscroll-contain'
      }
    >
      <div
        className={`flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5 border-b border-border/80 ps-3 py-1.5 ${dockPaddingEndClass}`}
      >
        <div className="flex min-w-0 items-center gap-2">
          <div
            className={`flex size-6 shrink-0 items-center justify-center rounded-md ${
              demoMode
                ? 'bg-fuchsia-500/15 text-fuchsia-600 dark:text-fuchsia-400'
                : 'bg-brand/10 text-brand'
            }`}
          >
            {demoMode ? (
              <Compass className="size-3.5" aria-hidden="true" />
            ) : (
              <Sparkles className="size-3.5" aria-hidden="true" />
            )}
          </div>
          <div className="flex min-w-0 flex-wrap items-baseline gap-x-2">
            <h2 id={headingId} className="truncate text-xs font-semibold text-foreground">
              {demoMode ? t('demoCardTitle') : t('cardTitle')}
            </h2>
            <span
              data-testid="onboarding-progress"
              className="shrink-0 rounded-full bg-brand/10 px-1.5 py-0.5 text-[10px] font-semibold text-brand tabular-nums"
            >
              {t('progress', { done: doneCount, total: steps.length })}
            </span>
            <p className="hidden @5xl:inline truncate text-[11px] text-muted-foreground">
              {demoMode ? t('demoCardSubtitle') : t('cardSubtitle')}
            </p>
          </div>
        </div>

        <div className="ms-auto flex shrink-0 flex-wrap items-center gap-1.5">
          <Button
            type="button"
            size="sm"
            onClick={() => setTourOpen(true)}
            data-testid="onboarding-start-tour-btn"
            className="h-7 gap-1.5 px-2.5 text-xs font-semibold"
          >
            <PlayCircle className="size-3.5 shrink-0" aria-hidden="true" />
            <span>{t('takeTour')}</span>
          </Button>
          <button
            type="button"
            onClick={handleDismiss}
            data-testid="onboarding-skip-btn"
            className="inline-flex h-7 items-center rounded-md px-2 text-xs font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
          >
            {t('skipDontShow')}
          </button>
          <button
            type="button"
            data-testid="onboarding-collapse-btn"
            onClick={() => handleCollapseToggle(true)}
            aria-label={t('collapseGuide')}
            className="inline-flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
          >
            <ChevronDown className="size-4" aria-hidden="true" />
          </button>
        </div>
      </div>

      <div className="h-0.5 w-full bg-muted" aria-hidden="true">
        <div
          className="h-full bg-brand transition-all duration-300"
          style={{ width: `${Math.round((doneCount / steps.length) * 100)}%` }}
        />
      </div>

      <ul
        className={`grid grid-cols-1 @sm:grid-cols-2 @3xl:grid-cols-4 gap-1.5 ps-3 py-2 ${dockPaddingEndClass}`}
      >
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
                className="flex h-full w-full items-start gap-2 rounded-lg border border-border/60 bg-background/60 px-2.5 py-1.5 text-start transition-colors hover:border-border hover:bg-muted/70"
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
                    className={`block truncate text-xs font-medium leading-snug ${
                      completed ? 'text-muted-foreground line-through' : 'text-foreground'
                    }`}
                  >
                    {titleText}
                    {completed && <span className="sr-only"> ({t('stepDone')})</span>}
                  </span>
                  <span className="mt-0.5 block truncate text-[11px] leading-snug text-muted-foreground">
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
                    {demoMode ? (
                      <Compass
                        className="size-3.5 shrink-0 text-fuchsia-600 dark:text-fuchsia-400"
                        aria-hidden="true"
                      />
                    ) : (
                      <Sparkles className="size-3.5 shrink-0 text-brand" aria-hidden="true" />
                    )}
                    <span className="hidden lg:inline">
                      {demoMode ? t('demoCardTitle') : t('cardTitle')}
                    </span>
                    <span className="rounded-full bg-brand/10 px-1.5 text-[10px] font-semibold text-brand tabular-nums">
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
        onClose={handleTourClose}
      />
    </>
  );
}
