'use client';

import { useEffect, useId, useMemo, useState, type Dispatch, type SetStateAction } from 'react';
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
  DEMO_CHECKLIST_STEPS,
  LIVE_CHECKLIST_STEPS,
  ONBOARDING_EVENT_DEMO_MODE_CHANGED,
  ONBOARDING_EVENT_DEMO_SIGNAL,
  ONBOARDING_EVENT_OPEN,
  ONBOARDING_EVENT_START_TOUR,
  dispatchDemoOpenPrints,
  hasOpenBlockingDialog,
  isOnboardingEligible,
  readOnboardingState,
  writeOnboardingState,
  type ChecklistStepDefinition,
  type DemoStepId,
  type OnboardingMode,
  type OnboardingModeState,
  type OnboardingStepId,
} from '@/lib/onboarding';
import { SpotlightTour } from '@/components/onboarding/SpotlightTour';

type OnboardingKey = keyof AppConfig['Messages']['onboarding'];

function applyCompletedStep(
  mode: OnboardingMode,
  stepId: OnboardingStepId,
  setGuideState: Dispatch<SetStateAction<OnboardingModeState>>,
): void {
  setGuideState((prev) => {
    if (prev.completedSteps.includes(stepId)) return prev;
    const next = { ...prev, completedSteps: [...prev.completedSteps, stepId] };
    writeOnboardingState(mode, next);
    return next;
  });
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
  const [expandedOnSettings, setExpandedOnSettings] = useState(false);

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
      setExpandedOnSettings(true);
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

  // Reset Settings-specific expansion when leaving /settings so visiting Settings starts compact.
  useEffect(() => {
    if (pathname !== '/settings') {
      // Syncing route-scoped panel collapse on navigation.
      // oxlint-disable-next-line react-hooks/set-state-in-effect
      setExpandedOnSettings(false);
    }
  }, [pathname]);

  // Demo Mode interactive signal listeners (zero polling, client-side events only).
  useEffect(() => {
    if (!hydrated || !demoMode || !eligible) return;
    const handleDemoSignal = (event: Event) => {
      const step = (event as CustomEvent<{ step?: DemoStepId }>).detail?.step;
      if (step) applyCompletedStep('demo', step, setGuideState);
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
      applyCompletedStep('demo', 'demo_add_item', setGuideState);
    }
  }, [cartItemCount, demoMode, eligible, hydrated]);

  // Demo Mode: auto-complete "Explore Menu or Settings" when visiting Products, Settings, or Orders.
  useEffect(() => {
    if (!hydrated || !demoMode || !eligible) return;
    if (pathname === '/products' || pathname === '/settings' || pathname === '/orders') {
      // Syncing interactive checklist state from route navigation.
      // oxlint-disable-next-line react-hooks/set-state-in-effect
      applyCompletedStep('demo', 'demo_explore_settings', setGuideState);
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
    () => (demoMode ? DEMO_CHECKLIST_STEPS : LIVE_CHECKLIST_STEPS),
    [demoMode],
  );

  if (!hydrated || !eligible) return null;

  const doneCount = steps.filter((step) => guideState.completedSteps.includes(step.id)).length;
  const isPos = pathname === '/pos';
  const isSettings = pathname === '/settings';
  // On Settings pages, collapse to the slim pill by default so end-aligned switches stay clear
  // unless the user explicitly expands the card or clicks "Show Getting Started Guide".
  const effectiveCollapsed = guideState.collapsed || (isSettings && !expandedOnSettings);
  // On desktop POS, dock to the inline-start of CartPanel so checkout actions stay 100% unobstructed.
  // On mobile POS, lift above the floating cart button (bottom-5 end-5 w-14 h-14) and StatusBar.
  const dockPositionClass = isPos
    ? 'fixed bottom-24 end-4 md:bottom-11 md:end-[22.5rem] z-30'
    : effectiveCollapsed
      ? 'fixed bottom-9 end-4 z-30'
      : 'fixed bottom-12 end-4 z-30';

  const handleStepClick = (step: ChecklistStepDefinition) => {
    if (!demoMode) {
      applyCompletedStep('live', step.id, setGuideState);
    }
    if (step.action === 'open-virtual-printer') {
      dispatchDemoOpenPrints();
      return;
    }
    if (step.href) {
      router.push(step.href);
    }
  };

  const handleDismiss = () => {
    setExpandedOnSettings(false);
    persistState((prev) => ({ ...prev, dismissed: true, collapsed: false }));
  };

  const handleCollapseToggle = (collapsed: boolean) => {
    if (isSettings) {
      setExpandedOnSettings(!collapsed);
    }
    persistState((prev) => ({ ...prev, collapsed }));
  };

  const handleTourClose = (completed: boolean) => {
    setTourOpen(false);
    if (completed) {
      persistState((prev) => ({ ...prev, tourCompleted: true }));
    }
  };

  const showCard = !guideState.dismissed && !tourOpen && !dialogBlocking;

  return (
    <>
      {showCard &&
        (effectiveCollapsed ? (
          <div className={dockPositionClass} data-onboarding-ui="pill">
            <button
              type="button"
              data-testid="onboarding-pill"
              onClick={() => handleCollapseToggle(false)}
              aria-label={t('expandGuide')}
              className="inline-flex min-h-9 items-center gap-2 rounded-full border border-border bg-card px-3.5 py-1.5 text-xs font-semibold text-foreground shadow-lg transition-colors hover:bg-accent"
            >
              {demoMode ? (
                <Compass
                  className="size-4 shrink-0 text-fuchsia-600 dark:text-fuchsia-400"
                  aria-hidden="true"
                />
              ) : (
                <Sparkles className="size-4 shrink-0 text-brand" aria-hidden="true" />
              )}
              <span>{demoMode ? t('demoCardTitle') : t('cardTitle')}</span>
              <span className="rounded-full bg-brand/10 px-2 py-0.5 text-[11px] font-semibold text-brand tabular-nums">
                {doneCount}/{steps.length}
              </span>
            </button>
          </div>
        ) : (
          <aside
            role="region"
            aria-labelledby={headingId}
            data-onboarding-ui="card"
            data-testid="onboarding-card"
            data-onboarding-mode={mode}
            className={`${dockPositionClass} flex w-80 max-w-[calc(100vw-2rem)] flex-col overflow-hidden rounded-xl border border-border bg-card text-card-foreground shadow-xl`}
          >
            <div className="flex items-start gap-2.5 border-b border-border/80 px-4 py-3">
              <div
                className={`mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-lg ${
                  demoMode
                    ? 'bg-fuchsia-500/15 text-fuchsia-600 dark:text-fuchsia-400'
                    : 'bg-brand/10 text-brand'
                }`}
              >
                {demoMode ? (
                  <Compass className="size-4" aria-hidden="true" />
                ) : (
                  <Sparkles className="size-4" aria-hidden="true" />
                )}
              </div>
              <div className="min-w-0 flex-1">
                <div className="flex items-center justify-between gap-2">
                  <h2 id={headingId} className="truncate text-sm font-semibold text-foreground">
                    {demoMode ? t('demoCardTitle') : t('cardTitle')}
                  </h2>
                  <span
                    data-testid="onboarding-progress"
                    className="shrink-0 text-[11px] font-medium text-muted-foreground tabular-nums"
                  >
                    {t('progress', { done: doneCount, total: steps.length })}
                  </span>
                </div>
                <p className="mt-0.5 text-xs text-muted-foreground">
                  {demoMode ? t('demoCardSubtitle') : t('cardSubtitle')}
                </p>
              </div>
              <button
                type="button"
                data-testid="onboarding-collapse-btn"
                onClick={() => handleCollapseToggle(true)}
                aria-label={t('collapseGuide')}
                className="-me-1.5 -mt-1 inline-flex size-8 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
              >
                <ChevronDown className="size-4" aria-hidden="true" />
              </button>
            </div>

            <div className="h-1 w-full bg-muted" aria-hidden="true">
              <div
                className="h-full bg-brand transition-all duration-300"
                style={{ width: `${Math.round((doneCount / steps.length) * 100)}%` }}
              />
            </div>

            <ul className="divide-y divide-border/60 px-2 py-1.5">
              {steps.map((step) => {
                const completed = guideState.completedSteps.includes(step.id);
                return (
                  <li key={step.id}>
                    <button
                      type="button"
                      data-testid={`onboarding-step-${step.id}`}
                      data-completed={completed ? 'true' : 'false'}
                      onClick={() => handleStepClick(step)}
                      className="flex w-full items-start gap-2.5 rounded-lg px-2 py-2 text-start transition-colors hover:bg-muted/70"
                    >
                      {completed ? (
                        <CheckCircle2
                          className="mt-0.5 size-4 shrink-0 text-emerald-600 dark:text-emerald-400"
                          aria-hidden="true"
                        />
                      ) : (
                        <Circle
                          className="mt-0.5 size-4 shrink-0 text-muted-foreground/70"
                          aria-hidden="true"
                        />
                      )}
                      <span className="min-w-0 flex-1">
                        <span
                          className={`block text-xs font-medium leading-snug ${
                            completed ? 'text-muted-foreground line-through' : 'text-foreground'
                          }`}
                        >
                          {t(step.titleKey as OnboardingKey)}
                          {completed && <span className="sr-only"> ({t('stepDone')})</span>}
                        </span>
                        <span className="mt-0.5 block text-[11px] leading-snug text-muted-foreground">
                          {t(step.descriptionKey as OnboardingKey)}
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

            <div className="flex flex-col gap-1.5 border-t border-border/80 bg-muted/25 px-3 py-2.5">
              <Button
                type="button"
                size="sm"
                onClick={() => setTourOpen(true)}
                data-testid="onboarding-start-tour-btn"
                className="min-h-10 w-full justify-center gap-1.5 text-xs font-semibold"
              >
                <PlayCircle className="size-4 shrink-0" aria-hidden="true" />
                <span>{t('takeTour')}</span>
              </Button>
              <button
                type="button"
                onClick={handleDismiss}
                data-testid="onboarding-skip-btn"
                className="min-h-9 w-full rounded-md px-2 text-xs font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
              >
                {t('skipDontShow')}
              </button>
            </div>
          </aside>
        ))}

      <SpotlightTour
        open={tourOpen && !dialogBlocking}
        demoMode={demoMode}
        onClose={handleTourClose}
      />
    </>
  );
}
