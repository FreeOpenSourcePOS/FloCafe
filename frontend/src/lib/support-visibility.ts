const HIDDEN_ROUTES = ['/kds', '/kds-standalone', '/server-standalone', '/customer-display'];

export interface SupportVisibilityInput {
  notStoreBuild: boolean;
  canManageSettings: boolean;
  cartItemCount: number;
  pathname: string | null;
}

function normalizePath(pathname: string | null): string {
  const path = (pathname ?? '').replace(/\/+$/, '');
  return path === '' ? '/' : path;
}

export function isSupportSurfaceVisible(input: SupportVisibilityInput): boolean {
  if (!input.notStoreBuild || !input.canManageSettings || input.cartItemCount > 0) return false;
  const path = normalizePath(input.pathname);
  return !HIDDEN_ROUTES.some((route) => path === route || path.startsWith(`${route}/`));
}
