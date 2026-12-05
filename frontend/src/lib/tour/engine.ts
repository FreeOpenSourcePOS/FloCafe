import type { PermissionId } from '@shared/permissions';
import type { Tour, TourFeature, TourMode, TourStep } from './types';

export interface TourContext {
  can: (permission: PermissionId) => boolean;
  features: Readonly<Record<TourFeature, boolean>>;
  touch: boolean;
  demo: boolean;
}

export const PROGRESS_KEY = 'flo-tour-progress';
export const OFFER_KEY = 'flo-tour-offered';
export const START_EVENT = 'flo:start-tour';

export interface TourProgress {
  tourId: string;
  stepId: string;
}

/** Steps the current role, feature set and device can actually use. */
export function resolveSteps(tour: Tour, ctx: TourContext): TourStep[] {
  return tour.steps.filter((step) => {
    if (step.permission && !ctx.can(step.permission)) return false;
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

export function isStepDone(
  step: TourStep,
  event: { type: 'click'; element: Element | null } | { type: 'route'; pathname: string },
): boolean {
  const done = step.practice?.done;
  if (!done) return true;
  if ('click' in done) {
    return event.type === 'click' && Boolean(event.element?.closest(`[data-tour="${done.click}"]`));
  }
  return event.type === 'route' && event.pathname.replace(/\/+$/, '') === done.route;
}

export function startTour(id: string, mode: TourMode = 'explain'): void {
  window.dispatchEvent(new CustomEvent(START_EVENT, { detail: { id, mode } }));
}

export function readProgress(): TourProgress | null {
  try {
    const raw = window.localStorage.getItem(PROGRESS_KEY);
    const parsed = raw ? (JSON.parse(raw) as Partial<TourProgress>) : null;
    return parsed && typeof parsed.tourId === 'string' && typeof parsed.stepId === 'string'
      ? { tourId: parsed.tourId, stepId: parsed.stepId }
      : null;
  } catch {
    return null;
  }
}

export function writeProgress(progress: TourProgress | null): void {
  try {
    if (progress) window.localStorage.setItem(PROGRESS_KEY, JSON.stringify(progress));
    else window.localStorage.removeItem(PROGRESS_KEY);
  } catch {
    // Progress is a convenience; without storage the tour starts from the top.
  }
}
