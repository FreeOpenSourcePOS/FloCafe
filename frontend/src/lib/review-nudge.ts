/** One gentle nudge per session that shows where the review button lives. Never a loop. */

export const REVIEW_NUDGE_EVENT = 'flo:review-nudge';
export type ReviewNudgeMode = 'wiggle' | 'highlight';

let claimed = false;

/** True exactly once per page session; later callers get false until the page reloads. */
export function claimReviewNudge(): boolean {
  if (claimed) return false;
  claimed = true;
  return true;
}

export function resetReviewNudgeForTests(): void {
  claimed = false;
}

/** Reduced motion swaps the rotation for a brief highlight that does not move. */
export function reviewNudgeMode(reducedMotion: boolean): ReviewNudgeMode {
  return reducedMotion ? 'highlight' : 'wiggle';
}

/** Asks any mounted, visible button to play the nudge. Does nothing if none is listening. */
export function requestReviewNudge(): void {
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(REVIEW_NUDGE_EVENT));
}
