import type { PermissionId } from '@shared/permissions';

export type TourMode = 'explain' | 'practice';
export type TourFeature = 'kds' | 'tables' | 'whatsapp';

export interface TourStep {
  id: string;
  /** `data-tour` value of the highlighted element. Without it the step is shown centred. */
  target?: string;
  title: string;
  body: string;
  /** Route that must be open for the step. The tour navigates there first. */
  route?: string;
  permission?: PermissionId;
  feature?: TourFeature;
  device?: 'desktop' | 'touch';
  /** `data-tour` ids clicked before the step is shown (opens a tab or menu). */
  before?: readonly string[];
  /** `data-tour` ids clicked when the step is left (closes what `before` opened). */
  after?: readonly string[];
  /** Practice mode only: the step waits until the learner does this. */
  practice?: { task: string; done: { click: string } | { route: string } };
}

export interface Tour {
  id: string;
  title: string;
  /** Pathname whose page "?" button starts this tour. */
  route?: string;
  steps: readonly TourStep[];
}

export interface TourExemption {
  route: string;
  reason: string;
}
