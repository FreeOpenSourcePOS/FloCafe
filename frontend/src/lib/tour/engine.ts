import type { PermissionId } from '@shared/permissions';
import type { PracticeTask, Tour, TourFeature, TourMode, TourStep } from './types';

export interface TourContext {
  can: (permission: PermissionId) => boolean;
  features: Readonly<Record<TourFeature, boolean>>;
  touch: boolean;
  demo: boolean;
}

export const PROGRESS_KEY = 'flo-tour-progress';
export const OFFER_KEY = 'flo-tour-offered';
export const START_EVENT = 'flo:start-tour';

/** Routes that immediately redirect, mapped to the pathname they settle on. */
const ROUTE_REDIRECTS: Readonly<Record<string, string>> = { '/addon-groups': '/products' };

export function routeSettled(pathname: string, route: string): boolean {
  return pathname === (ROUTE_REDIRECTS[route] ?? route);
}

/** Steps the current role, feature set and device can actually use. */
export function resolveSteps(tour: Tour, ctx: TourContext): TourStep[] {
  return tour.steps.filter((step) => {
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

export function startTour(id: string, mode: TourMode = 'explain'): void {
  window.dispatchEvent(new CustomEvent(START_EVENT, { detail: { id, mode } }));
}

function progressKey(userId: string, tourId: string): string {
  return `${PROGRESS_KEY}:${userId}:${tourId}`;
}

/** Saved step id for this user and tour, or null. */
export function readProgress(userId: string, tourId: string): string | null {
  try {
    return window.localStorage.getItem(progressKey(userId, tourId));
  } catch {
    return null;
  }
}

export function writeProgress(userId: string, tourId: string, stepId: string | null): void {
  try {
    if (stepId) window.localStorage.setItem(progressKey(userId, tourId), stepId);
    else window.localStorage.removeItem(progressKey(userId, tourId));
  } catch {
    // Progress is a convenience; without storage the tour starts from the top.
  }
}
