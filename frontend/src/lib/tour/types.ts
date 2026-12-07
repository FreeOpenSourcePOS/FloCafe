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
  /** Every listed permission is required to see this step. */
  permission?: PermissionId | readonly PermissionId[];
  /** At least one listed permission is required to see this step. */
  anyPermission?: readonly PermissionId[];
  feature?: TourFeature;
  device?: 'desktop' | 'touch';
  /** `data-tour` ids clicked before the step is shown (opens a tab or menu). */
  before?: readonly string[];
  /** `data-tour` ids clicked when the step is left (closes what `before` opened). */
  after?: readonly string[];
  /** Shown only in Practice: its target exists once the learner has opened something. */
  practiceOnly?: boolean;
  /** Skipped at once when an element with this `data-tour` id is already on the page. */
  skipIfPresent?: string;
  /** Skipped at once, without waiting, when its target is not on the page. */
  optional?: boolean;
  /** Practice mode only: the step waits until every task is done, in order. */
  practice?: { tasks: readonly PracticeTask[] };
}

/**
 * What finishes a practice task. `click` needs an enabled button at or inside the element,
 * `added` and `removed` watch how many of the elements are on the page, so a click that
 * does nothing does not count.
 */
export type PracticeDone =
  | { click: string }
  | { route: string }
  | { added: string }
  | { removed: string };

export interface PracticeTask {
  id: string;
  text: string;
  done: PracticeDone;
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
