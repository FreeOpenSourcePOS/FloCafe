'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import { Popover as PopoverPrimitive } from 'radix-ui';
import { Check, Circle } from 'lucide-react';
import { useTranslations } from 'use-intl';
import { useAuthStore } from '@/store/auth';
import { usePosSettingsStore } from '@/store/pos-settings';
import { tenantCan } from '@/lib/permissions';
import { isDemoMode } from '@/lib/demo';
import { canUseOnboardingForTenant } from '@/lib/onboarding';
import { isTypingTarget } from '@/hooks/usePosKeyboardShortcuts';
import { normalizePathname } from '@/lib/utils';
import { TourHelpButton } from './TourHelpButton';
import { getTour, FULL_TOUR_ID, PRACTICE_SKIP_LABEL } from '@/lib/tour/tours';
import {
  OFFER_KEY,
  START_EVENT,
  effectiveMode,
  isTaskDone,
  readProgress,
  resolveSteps,
  routeSettled,
  startTour,
  watchedTarget,
  writeProgress,
  type PracticeEvent,
  type TourContext,
} from '@/lib/tour/engine';
import type { TourMode, TourStep } from '@/lib/tour/types';

const TARGET_WAIT_MS = 3000;
const OPTIONAL_TARGET_WAIT_MS = 1000;
const LAZY_PANEL_MAX_WAIT_MS = 30_000;
const SPOTLIGHT_PADDING = 6;
const POPOVER_ROOM = 220;
const POPOVER_WIDTH = 320;
const POPOVER_SIDE_OFFSET = SPOTLIGHT_PADDING + 8;
const POPOVER_COLLISION_PADDING = 12;
const POPOVER_HORIZONTAL_ROOM = POPOVER_WIDTH + POPOVER_SIDE_OFFSET + POPOVER_COLLISION_PADDING;
const LARGE_TARGET_SPOTLIGHT_HEIGHT = 160;
const POPOVER_KEYS = new Set(['Tab', 'Enter', ' ']);
const FOCUSABLE = 'button:not([disabled]), [href], [tabindex]:not([tabindex="-1"])';

type PopoverSide = 'bottom' | 'left' | 'right';

interface MeasuredTarget {
  rect: DOMRect;
  side: PopoverSide;
}

interface ActiveTour {
  runId: number;
  title: string;
  tourId: string;
  userId: string;
  demo: boolean;
  mode: TourMode;
  steps: TourStep[];
  index: number;
}

function selectorFor(id: string): string {
  return `[data-tour="${id}"]`;
}

function visibleElement(id: string): Element | undefined {
  return Array.from(document.querySelectorAll(selectorFor(id))).find(
    (candidate) => candidate.getClientRects().length > 0,
  );
}

// Hidden targets still need clicking; Radix tab triggers activate on mousedown, not click.
function activate(id: string): void {
  const el = visibleElement(id) ?? document.querySelector(selectorFor(id));
  if (!(el instanceof HTMLElement)) return;
  el.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0 }));
  el.click();
}

export function useTourContext(): Omit<TourContext, 'demo'> {
  const tenant = useAuthStore((s) => s.currentTenant);
  const tablesRequired = usePosSettingsStore((s) => s.tablesRequired);
  const kdsEnabled = usePosSettingsStore((s) => s.kdsEnabled);
  const whatsappEnabled = usePosSettingsStore((s) => s.whatsappEnabled);
  const touch =
    typeof window !== 'undefined' && window.matchMedia?.('(pointer: coarse)').matches === true;
  return useMemo(
    () => ({
      can: (permission) => tenantCan(tenant, permission),
      features: { kds: kdsEnabled, tables: tablesRequired, whatsapp: whatsappEnabled },
      touch,
    }),
    [tenant, tablesRequired, kdsEnabled, whatsappEnabled, touch],
  );
}

// A target that fills the viewport leaves no side for the popover, so it is anchored inside the target.
function popoverAnchorRect(
  rect: DOMRect | null,
  side: PopoverSide,
): {
  top: number | string;
  left: number | string;
  width: number;
  height: number;
} {
  if (!rect) return { top: '50%', left: '50%', width: 1, height: 1 };
  if (side === 'left' || side === 'right') {
    return { top: rect.top, left: rect.left, width: rect.width, height: rect.height };
  }
  const viewportHeight = window.innerHeight;
  if (viewportHeight - rect.bottom >= POPOVER_ROOM || rect.top >= POPOVER_ROOM) {
    return { top: rect.top, left: rect.left, width: rect.width, height: rect.height };
  }
  const visibleTop = Math.max(rect.top, 0);
  const visibleBottom = Math.min(rect.bottom, viewportHeight);
  return {
    top: Math.max(visibleTop, (visibleTop + visibleBottom) / 2 - POPOVER_ROOM / 2),
    left: rect.left + rect.width / 2,
    width: 1,
    height: 1,
  };
}

// Tall side-by-side panes (like the POS product grid and cart) place the popover
// beside the pane when horizontal room allows so interactive cards stay uncovered.
function measureTarget(element: Element): MeasuredTarget {
  const rect = element.getBoundingClientRect();
  const top = Math.max(rect.top, SPOTLIGHT_PADDING);
  const bottom = Math.min(rect.bottom, window.innerHeight - SPOTLIGHT_PADDING);
  const left = Math.max(rect.left, SPOTLIGHT_PADDING);
  const right = Math.min(rect.right, window.innerWidth - SPOTLIGHT_PADDING);
  const visibleHeight = Math.max(1, bottom - top);
  let side: PopoverSide = 'bottom';
  let height = visibleHeight;
  if (visibleHeight > window.innerHeight - POPOVER_ROOM) {
    if (window.innerWidth - right >= POPOVER_HORIZONTAL_ROOM) {
      side = 'right';
    } else if (left >= POPOVER_HORIZONTAL_ROOM) {
      side = 'left';
    } else {
      height = Math.min(visibleHeight, LARGE_TARGET_SPOTLIGHT_HEIGHT);
    }
  }
  return {
    rect: DOMRect.fromRect({
      x: left,
      y: top,
      width: Math.max(1, right - left),
      height,
    }),
    side,
  };
}

function prefersReducedMotion(): boolean {
  return (
    typeof window !== 'undefined' &&
    window.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true
  );
}

export function TourHost() {
  const t = useTranslations('tour');
  const router = useRouter();
  const pathname = normalizePathname(usePathname()) ?? '';
  const ctx = useTourContext();
  const ctxRef = useRef(ctx);
  const pathnameRef = useRef(pathname);

  useEffect(() => {
    ctxRef.current = ctx;
  }, [ctx]);
  useEffect(() => {
    pathnameRef.current = pathname;
  }, [pathname]);

  const [active, setActive] = useState<ActiveTour | null>(null);
  const [target, setTarget] = useState<MeasuredTarget | null>(null);
  const [resolvedStepId, setResolvedStepId] = useState<string | null>(null);
  const [taskIndex, setTaskIndex] = useState(0);
  const rect = target?.rect ?? null;
  const popoverSide: PopoverSide = target?.side ?? 'bottom';
  const activeRef = useRef<ActiveTour | null>(null);
  const openedByStepRef = useRef<Set<string>>(new Set());
  const runIdRef = useRef(0);
  const directionRef = useRef<1 | -1>(1);
  const targetRef = useRef<Element | null>(null);
  const nextButtonRef = useRef<HTMLButtonElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    activeRef.current = active;
  }, [active]);

  const step = active ? active.steps[active.index] : undefined;
  const tasks = step?.practice?.tasks ?? [];
  const practicing = active?.mode === 'practice' && tasks.length > 0;
  const needsPractice = practicing && taskIndex < tasks.length;
  const currentTask = needsPractice ? tasks[taskIndex] : undefined;
  const ready = Boolean(step) && resolvedStepId === step?.id;

  const runAfter = useCallback((closingStep: TourStep | undefined) => {
    const opened = openedByStepRef.current;
    openedByStepRef.current = new Set();
    for (const id of closingStep?.after ?? []) {
      const el = visibleElement(id) ?? document.querySelector(selectorFor(id));
      if (!(el instanceof HTMLElement)) continue;
      if (el.hasAttribute('aria-expanded')) {
        if (opened.has(id) && el.getAttribute('aria-expanded') === 'true') {
          activate(id);
        }
      } else {
        activate(id);
      }
    }
  }, []);

  const stop = useCallback(
    (finished: boolean) => {
      const current = activeRef.current;
      activeRef.current = null;
      if (current) {
        runAfter(current.steps[current.index]);
        writeProgress(
          current.userId,
          current.tourId,
          finished ? null : current.steps[current.index].id,
          current.demo,
        );
      }
      setActive(null);
      setTarget(null);
      setResolvedStepId(null);
      setTaskIndex(0);
    },
    [runAfter],
  );

  // `skipping` is a missing target, which must never leave the user without a way forward.
  const go = useCallback(
    (delta: 1 | -1, skipping = false) => {
      const current = activeRef.current;
      if (!current) return;
      let index = current.index + delta;
      let nextDirection = delta;
      if (index < 0 && skipping) {
        nextDirection = 1;
        index = current.index + 1;
      }
      if (index < 0) return;
      directionRef.current = nextDirection;
      runAfter(current.steps[current.index]);
      setTarget(null);
      setTaskIndex(0);
      if (index >= current.steps.length) {
        activeRef.current = null;
        writeProgress(current.userId, current.tourId, null, current.demo);
        setActive(null);
        return;
      }
      const next = { ...current, index };
      activeRef.current = next;
      setActive(next);
    },
    [runAfter],
  );

  useEffect(() => {
    const onStart = (event: Event) => {
      const detail = (event as CustomEvent<{ id?: string; mode?: TourMode }>).detail;
      const tour = detail?.id ? getTour(detail.id) : undefined;
      if (!tour) return;
      const demo = isDemoMode();
      const mode = effectiveMode(detail?.mode ?? 'explain', { ...ctxRef.current, demo });
      const steps = resolveSteps(tour, { ...ctxRef.current, demo }, mode);
      if (steps.length === 0) return;
      if (activeRef.current) {
        runAfter(activeRef.current.steps[activeRef.current.index]);
      }
      const userId = String(useAuthStore.getState().user?.id ?? '');
      const saved = readProgress(userId, tour.id, demo);
      const savedIndex = saved ? steps.findIndex((s) => s.id === saved) : -1;
      directionRef.current = 1;
      setTarget(null);
      setResolvedStepId(null);
      setTaskIndex(0);
      const nextActive: ActiveTour = {
        runId: ++runIdRef.current,
        title: tour.title,
        tourId: tour.id,
        userId,
        demo,
        mode,
        steps,
        index: savedIndex > 0 ? savedIndex : 0,
      };
      activeRef.current = nextActive;
      setActive(nextActive);
    };
    window.addEventListener(START_EVENT, onStart);
    return () => window.removeEventListener(START_EVENT, onStart);
  }, [runAfter]);

  const stepId = step?.id;
  const activeKey = active?.tourId;
  const activeRunId = active?.runId;
  useEffect(() => {
    if (!active || !step) return;
    let cancelled = false;
    let timer: number | undefined;
    targetRef.current = null;
    writeProgress(active.userId, active.tourId, step.id, active.demo);

    const sleep = (ms: number) =>
      new Promise<void>((resolve) => {
        timer = window.setTimeout(resolve, ms);
      });
    const isLazyPanelLoading = () =>
      Array.from(
        document.querySelectorAll<HTMLElement>('[data-settings-tab-skeleton="true"]'),
      ).some((el) => !el.closest?.('[hidden]') && el.getClientRects().length > 0);
    const until = async <T,>(
      check: () => T | false | undefined,
      wait = TARGET_WAIT_MS,
    ): Promise<T | undefined> => {
      const firstStarted = Date.now();
      let started = firstStarted;
      for (;;) {
        if (cancelled) return undefined;
        const found = check();
        if (found) return found;
        if (isLazyPanelLoading() && Date.now() - firstStarted < LAZY_PANEL_MAX_WAIT_MS) {
          started = Date.now();
        } else if (Date.now() - started > wait) {
          return undefined;
        }
        await sleep(100);
      }
    };

    if (step.route && !routeSettled(pathnameRef.current, step.route)) router.push(step.route);

    const run = async () => {
      await sleep(0);
      if (cancelled) return;
      setResolvedStepId(null);
      const missing = () => {
        setResolvedStepId(null);
        go(directionRef.current, true);
      };
      if (step.route) {
        const route = step.route;
        if (!(await until(() => routeSettled(pathnameRef.current, route)))) {
          if (!cancelled) missing();
          return;
        }
      }
      openedByStepRef.current = new Set();
      const beforeWait = step.optional ? OPTIONAL_TARGET_WAIT_MS : TARGET_WAIT_MS;
      for (const id of step.before ?? []) {
        if (step.optional && step.target && visibleElement(step.target)) break;
        const opener = await until(() => document.querySelector(selectorFor(id)), beforeWait);
        if (cancelled) return;
        if (!opener) continue;
        if (opener.hasAttribute('aria-expanded')) {
          if (
            (step.target && visibleElement(step.target)) ||
            opener.getClientRects().length === 0 ||
            opener.getAttribute('aria-expanded') === 'true'
          ) {
            continue;
          }
          activate(id);
          openedByStepRef.current.add(id);
        } else {
          activate(id);
        }
      }
      if (step.skipIfPresent && document.querySelector(selectorFor(step.skipIfPresent))) {
        missing();
        return;
      }
      if (!step.target) {
        setResolvedStepId(step.id);
        return;
      }
      const targetId = step.target;
      const el = await until(
        () => visibleElement(targetId),
        step.optional ? OPTIONAL_TARGET_WAIT_MS : TARGET_WAIT_MS,
      );
      if (cancelled) return;
      if (!el) {
        missing();
        return;
      }
      targetRef.current = el;
      el.scrollIntoView({
        block: 'center',
        behavior: prefersReducedMotion() ? 'auto' : 'smooth',
      });
      setTarget(measureTarget(el));
      setResolvedStepId(step.id);
    };
    void run();
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
    // The step identity and tour run are what restart this effect.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stepId, activeKey, activeRunId]);

  // Back/Forward leaves the step's page behind, so the tour closes and keeps its place.
  useEffect(() => {
    if (!activeKey) return;
    const onHistory = () => stop(false);
    window.addEventListener('popstate', onHistory);
    return () => window.removeEventListener('popstate', onHistory);
  }, [activeKey, stop]);

  useEffect(() => {
    if (!active) return;
    let frame = 0;
    const measure = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const el = targetRef.current;
        if (el?.isConnected) setTarget(measureTarget(el));
      });
    };
    window.addEventListener('resize', measure);
    window.addEventListener('scroll', measure, true);
    const interval = window.setInterval(measure, 400);
    return () => {
      cancelAnimationFrame(frame);
      window.clearInterval(interval);
      window.removeEventListener('resize', measure);
      window.removeEventListener('scroll', measure, true);
    };
  }, [active]);

  useEffect(() => {
    if (!active || !step) return;
    const explain = active.mode === 'explain';
    // Capture phase so Explain mode can keep app shortcuts (POS keys, scanner, search) from seeing the key.
    const onKey = (event: KeyboardEvent) => {
      const inPopover = contentRef.current?.contains(event.target as Node | null) === true;
      const typing = !inPopover && isTypingTarget(event.target);
      if (event.key === 'Escape') {
        event.preventDefault();
        // A dialog under the tour keeps its place: Escape ends the tour only.
        if (explain || document.querySelector('[role="dialog"]:not([data-tour="tour-popover"])'))
          event.stopImmediatePropagation();
        stop(false);
      } else if ((event.key === 'ArrowRight' || event.key === 'ArrowLeft') && !typing) {
        event.preventDefault();
        if (explain) event.stopImmediatePropagation();
        if (event.key === 'ArrowRight') {
          if (explain || !needsPractice) go(1);
        } else if (active.index > 0) {
          go(-1);
        }
      } else if (explain && !(inPopover && POPOVER_KEYS.has(event.key))) {
        event.stopImmediatePropagation();
        // Also stop the focused app control from acting; browser and menu chords stay.
        if (!inPopover && !event.ctrlKey && !event.metaKey) event.preventDefault();
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [active, step, needsPractice, stop, go]);

  useEffect(() => {
    if (!currentTask || !ready) return;
    let finished = false;
    const watched = watchedTarget(currentTask);
    const count = () => {
      if (!watched) return 0;
      return Array.from(document.querySelectorAll(selectorFor(watched))).reduce(
        (total, candidate) => {
          if (candidate.getClientRects().length === 0) return total;
          const explicit = candidate.getAttribute('data-tour-count');
          if (explicit !== null) {
            const value = Number(explicit);
            return total + (Number.isFinite(value) ? value : 0);
          }
          return total + 1;
        },
        0,
      );
    };
    const baseline = count();
    const check = (event: PracticeEvent) => {
      if (finished || !isTaskDone(currentTask, event)) return;
      finished = true;
      setTaskIndex((index) => index + 1);
    };
    const onClick = (event: MouseEvent) =>
      check({ type: 'click', element: event.target instanceof Element ? event.target : null });
    document.addEventListener('click', onClick, true);
    const observer = watched
      ? new MutationObserver(() => check({ type: 'count', count: count(), baseline }))
      : null;
    observer?.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['data-tour-count'],
    });
    const frame = requestAnimationFrame(() => check({ type: 'route', pathname }));
    return () => {
      cancelAnimationFrame(frame);
      document.removeEventListener('click', onClick, true);
      observer?.disconnect();
    };
  }, [currentTask, ready, pathname]);

  // In Practice nothing blocks the page, so leaving the step's page must not strand its popover.
  useEffect(() => {
    if (!active || !step?.route || !ready || routeSettled(pathname, step.route)) return;
    const reachesTaskRoute =
      practicing &&
      tasks.slice(0, taskIndex + 1).some((task) => isTaskDone(task, { type: 'route', pathname }));
    if (reachesTaskRoute) return;
    const frame = requestAnimationFrame(() => stop(false));
    return () => cancelAnimationFrame(frame);
    // `tasks` is derived from `step`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pathname, ready, step, active, practicing, taskIndex, stop]);

  useEffect(() => {
    if (ready) nextButtonRef.current?.focus();
  }, [ready, stepId]);

  const trapTab = (event: React.KeyboardEvent) => {
    event.stopPropagation();
    if (event.key !== 'Tab') return;
    const items = contentRef.current?.querySelectorAll<HTMLElement>(FOCUSABLE);
    if (!items || items.length === 0) return;
    const first = items[0];
    const last = items[items.length - 1];
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  };

  return (
    <>
      <TourOffer hidden={Boolean(active)} />
      <PageTourButton hidden={Boolean(active)} pathname={pathname} />
      {active && step && (
        <>
          {active.mode === 'explain' && (
            <div className="fixed inset-0 z-[2400]" aria-hidden="true" data-tour="tour-blocker" />
          )}
          <div
            aria-hidden="true"
            data-tour="tour-spotlight"
            className="pointer-events-none fixed z-[2401] rounded-lg motion-safe:transition-all motion-safe:duration-200"
            style={
              rect && ready
                ? {
                    top: rect.top - SPOTLIGHT_PADDING,
                    left: rect.left - SPOTLIGHT_PADDING,
                    width: rect.width + SPOTLIGHT_PADDING * 2,
                    height: rect.height + SPOTLIGHT_PADDING * 2,
                    boxShadow: '0 0 0 9999px rgba(0, 0, 0, 0.55)',
                    outline: '2px solid var(--brand, #6366f1)',
                  }
                : { inset: 0, background: 'rgba(0, 0, 0, 0.55)' }
            }
          />
          <PopoverPrimitive.Root open={ready} onOpenChange={(open) => !open && stop(false)}>
            <PopoverPrimitive.Anchor asChild>
              <div
                aria-hidden="true"
                className="pointer-events-none fixed"
                style={popoverAnchorRect(rect, popoverSide)}
              />
            </PopoverPrimitive.Anchor>
            <PopoverPrimitive.Portal>
              <PopoverPrimitive.Content
                ref={contentRef}
                side={popoverSide}
                align="center"
                sideOffset={POPOVER_SIDE_OFFSET}
                collisionPadding={POPOVER_COLLISION_PADDING}
                aria-label={t('dialogLabel')}
                data-tour="tour-popover"
                onOpenAutoFocus={(event) => {
                  event.preventDefault();
                  nextButtonRef.current?.focus();
                }}
                onInteractOutside={(event) => event.preventDefault()}
                onKeyDown={trapTab}
                // A modal dialog opened after the tour would otherwise switch pointer events off
                // and hide all but the live region from assistive technology.
                aria-live="off"
                style={{ pointerEvents: 'auto' }}
                className="z-[2410] max-h-[calc(100vh-24px)] w-80 max-w-[calc(100vw-24px)] overflow-y-auto rounded-xl border border-border bg-popover p-4 text-popover-foreground shadow-xl"
              >
                <div aria-live="polite" className="sr-only">
                  {t('stepOf', { current: active.index + 1, total: active.steps.length })}:{' '}
                  {step.title}
                </div>
                <p className="text-xs text-muted-foreground">
                  {t('stepOf', { current: active.index + 1, total: active.steps.length })}
                </p>
                <h2 className="mt-1 text-sm font-semibold">{step.title}</h2>
                <p className="mt-1 text-sm text-muted-foreground">{step.body}</p>
                {practicing && (
                  <div className="mt-2 rounded-md bg-brand/10 px-2 py-1.5">
                    <p className="text-xs font-semibold">{t('yourTurn')}</p>
                    <ul className="mt-1 space-y-1" data-tour="tour-practice-checklist">
                      {tasks.map((task, index) => {
                        const done = index < taskIndex;
                        return (
                          <li
                            key={task.id}
                            data-tour={index === taskIndex ? 'tour-practice-task' : undefined}
                            data-state={done ? 'done' : index === taskIndex ? 'current' : 'todo'}
                            className={`flex items-start gap-1.5 text-sm ${
                              done
                                ? 'text-muted-foreground'
                                : index === taskIndex
                                  ? 'font-medium'
                                  : ''
                            }`}
                          >
                            {done ? (
                              <Check size={14} className="mt-0.5 shrink-0" aria-hidden="true" />
                            ) : (
                              <Circle size={14} className="mt-0.5 shrink-0" aria-hidden="true" />
                            )}
                            <span className={done ? 'line-through' : undefined}>{task.text}</span>
                            {done && <span className="sr-only"> {t('done')}</span>}
                          </li>
                        );
                      })}
                    </ul>
                    {needsPractice && (
                      <button
                        type="button"
                        data-tour="tour-practice-skip"
                        className="mt-1 text-xs text-muted-foreground underline"
                        onClick={() => setTaskIndex((index) => index + 1)}
                      >
                        {PRACTICE_SKIP_LABEL}
                      </button>
                    )}
                  </div>
                )}
                <div className="mt-3 flex items-center justify-between gap-2">
                  <button
                    type="button"
                    className="text-xs text-muted-foreground underline"
                    onClick={() => stop(false)}
                  >
                    {t('skip')}
                  </button>
                  <div className="flex gap-2">
                    <button
                      type="button"
                      disabled={active.index === 0}
                      className="rounded-md border border-border px-3 py-1 text-sm disabled:opacity-40"
                      onClick={() => go(-1)}
                    >
                      {t('back')}
                    </button>
                    <button
                      ref={nextButtonRef}
                      type="button"
                      disabled={needsPractice}
                      className="rounded-md bg-primary px-3 py-1 text-sm text-primary-foreground disabled:opacity-40"
                      onClick={() =>
                        active.index === active.steps.length - 1 ? stop(true) : go(1)
                      }
                    >
                      {active.index === active.steps.length - 1 ? t('done') : t('next')}
                    </button>
                  </div>
                </div>
              </PopoverPrimitive.Content>
            </PopoverPrimitive.Portal>
          </PopoverPrimitive.Root>
        </>
      )}
    </>
  );
}

function TourOffer({ hidden }: { hidden: boolean }) {
  const t = useTranslations('tour');
  const currentTenant = useAuthStore((s) => s.currentTenant);
  const isOwner = currentTenant?.role === 'owner';
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    if (!isOwner) return;
    // Yield first-login offering to GettingStartedHost when eligible so two banners never collide.
    if (canUseOnboardingForTenant(currentTenant, isDemoMode())) return;
    let offered = true;
    try {
      offered = window.localStorage.getItem(OFFER_KEY) === 'true';
    } catch {
      offered = true;
    }
    if (offered) return;
    const timer = window.setTimeout(() => setVisible(true), 1500);
    return () => window.clearTimeout(timer);
  }, [currentTenant, isOwner]);

  const close = () => {
    try {
      window.localStorage.setItem(OFFER_KEY, 'true');
    } catch {
      // A device without storage may be offered again; that is harmless.
    }
    setVisible(false);
  };

  if (!visible || hidden) return null;
  return (
    <div
      role="region"
      aria-label={t('offerTitle')}
      data-tour="tour-offer"
      className="fixed bottom-10 start-4 z-[1500] w-72 rounded-xl border border-border bg-popover p-3 text-popover-foreground shadow-lg"
    >
      <p className="text-sm font-medium">{t('offerTitle')}</p>
      <div className="mt-2 flex justify-end gap-2">
        <button type="button" className="text-sm text-muted-foreground underline" onClick={close}>
          {t('notNow')}
        </button>
        <button
          type="button"
          className="rounded-md bg-primary px-3 py-1 text-sm text-primary-foreground"
          onClick={() => {
            close();
            startTour(FULL_TOUR_ID);
          }}
        >
          {t('startTour')}
        </button>
      </div>
    </div>
  );
}

function PageTourButton({ hidden, pathname }: { hidden: boolean; pathname: string }) {
  if (hidden || pathname === '/pos' || pathname === '/kds') return null;
  return (
    <TourHelpButton
      route={pathname}
      dataTour="tour-page-button"
      className="fixed bottom-10 end-3 z-30 rounded-full border border-border bg-card p-1.5 text-muted-foreground shadow hover:text-foreground"
    />
  );
}
