import type { PermissionId } from '@shared/permissions';
import type { PracticeTask, Tour, TourFeature, TourMode, TourStep } from './types';

export interface TourContext {
  can: (permission: PermissionId) => boolean;
  features: Readonly<Record<TourFeature, boolean>>;
  touch: boolean;
  demo: boolean;
}

export const PROGRESS_KEY = 'flo-tour-progress';
export const DEMO_PROGRESS_KEY_PREFIX = `${PROGRESS_KEY}:demo:`;
export const OFFER_KEY = 'flo-tour-offered';
export const START_EVENT = 'flo:start-tour';

/** Routes that immediately redirect, mapped to the pathname they settle on. */
const ROUTE_REDIRECTS: Readonly<Record<string, string>> = { '/addon-groups': '/products' };

export function routeSettled(pathname: string, route: string): boolean {
  return pathname === (ROUTE_REDIRECTS[route] ?? route);
}

/** Steps the current role, feature set and device can actually use. */
export function resolveSteps(tour: Tour, ctx: TourContext, mode: TourMode = 'explain'): TourStep[] {
  return tour.steps.filter((step) => {
    if (step.practiceOnly && mode !== 'practice') return false;
    const required = step.permission
      ? Array.isArray(step.permission)
        ? step.permission
        : [step.permission]
      : [];
    if (!required.every((permission) => ctx.can(permission))) return false;
    if (step.anyPermission && !step.anyPermission.some((permission) => ctx.can(permission)))
      return false;
    if (step.feature && !ctx.features[step.feature]) return false;
    if (step.device === 'touch' && !ctx.touch) return false;
    if (step.device === 'desktop' && ctx.touch) return false;
    return true;
  });
}

/** Practice needs Demo mode; anywhere else a tour only explains. */
export function effectiveMode(requested: TourMode, ctx: TourContext): TourMode {
  return requested === 'practice' && ctx.demo ? 'practice' : 'explain';
}

export type PracticeEvent =
  | { type: 'click'; element: Element | null }
  | { type: 'route'; pathname: string }
  | { type: 'count'; count: number; baseline: number };

export function isTaskDone(task: PracticeTask, event: PracticeEvent): boolean {
  const done = task.done;
  if ('click' in done) {
    if (event.type !== 'click') return false;
    const button = event.element?.closest('button:not(:disabled)');
    return Boolean(button?.closest(`[data-tour="${done.click}"]`));
  }
  if ('route' in done) {
    return event.type === 'route' && event.pathname.replace(/\/+$/, '') === done.route;
  }
  if (event.type !== 'count') return false;
  return 'added' in done ? event.count > event.baseline : event.count < event.baseline;
}

/** The element whose count a task watches, or null for the other kinds. */
export function watchedTarget(task: PracticeTask): string | null {
  const done = task.done;
  if ('added' in done) return done.added;
  if ('removed' in done) return done.removed;
  return null;
}

/** A dialog under the tour stays open while the learner uses the tour's popover. */
export function keepOpenForTour(event: {
  target: EventTarget | null;
  preventDefault(): void;
}): void {
  if (event.target instanceof Element && event.target.closest('[data-tour="tour-popover"]')) {
    event.preventDefault();
  }
}

export function startTour(id: string, mode: TourMode = 'explain'): void {
  window.dispatchEvent(new CustomEvent(START_EVENT, { detail: { id, mode } }));
}

function progressKey(userId: string, tourId: string, demo = false): string {
  return demo
    ? `${DEMO_PROGRESS_KEY_PREFIX}${userId}:${tourId}`
    : `${PROGRESS_KEY}:${userId}:${tourId}`;
}

/** Saved step id for this user and tour, or null. */
export function readProgress(userId: string, tourId: string, demo = false): string | null {
  try {
    return window.localStorage.getItem(progressKey(userId, tourId, demo));
  } catch {
    return null;
  }
}

export function writeProgress(
  userId: string,
  tourId: string,
  stepId: string | null,
  demo = false,
): void {
  try {
    if (stepId) window.localStorage.setItem(progressKey(userId, tourId, demo), stepId);
    else window.localStorage.removeItem(progressKey(userId, tourId, demo));
  } catch {
    // Progress is a convenience; without storage the tour starts from the top.
  }
}

export function clearDemoProgress(
  storage?: {
    length?: number;
    key?: (index: number) => string | null;
    removeItem: (key: string) => void;
  } | null,
): void {
  try {
    const store =
      storage !== undefined ? storage : typeof window !== 'undefined' ? window.localStorage : null;
    if (!store || typeof store.length !== 'number' || typeof store.key !== 'function') return;
    const keys: string[] = [];
    for (let i = 0; i < store.length; i += 1) {
      const key = store.key(i);
      if (key && key.startsWith(DEMO_PROGRESS_KEY_PREFIX)) {
        keys.push(key);
      }
    }
    for (const key of keys) {
      store.removeItem(key);
    }
  } catch {
    // Progress is a convenience; ignore storage errors in restricted contexts.
  }
}
