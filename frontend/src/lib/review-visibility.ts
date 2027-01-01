import { isReviewSuppressedPath } from '../../../shared/review-prompt';

const HIDDEN_ROUTES = ['/kds', '/kds-standalone', '/server-standalone', '/customer-display'];

export interface ReviewVisibilityInput {
  /** The channel's `persistentButton` flag is on. */
  channelButton: boolean;
  canManageSettings: boolean;
  cartItemCount: number;
  pathname: string | null;
  demo: boolean;
}

function normalizePath(pathname: string | null): string {
  const path = (pathname ?? '').replace(/\/+$/, '');
  return path === '' ? '/' : path;
}

/** Kitchen, standalone and customer-facing screens carry no promotional buttons. */
export function isNudgeHiddenRoute(pathname: string | null): boolean {
  const path = normalizePath(pathname);
  return HIDDEN_ROUTES.some((route) => path === route || path.startsWith(`${route}/`));
}

/** The always-visible "Leave a review" button. Prompt state never enters here. */
export function isReviewSurfaceVisible(input: ReviewVisibilityInput): boolean {
  if (!input.channelButton || !input.canManageSettings || input.demo) return false;
  if (input.cartItemCount > 0) return false;
  return !isNudgeHiddenRoute(input.pathname);
}

export { isReviewSuppressedPath };
