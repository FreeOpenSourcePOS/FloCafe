/** Browser-side reads of the unauthenticated /api/health flags that gate Support FloCafe. */
type Health = { demo?: unknown; store_build?: unknown; offline?: unknown };

async function fetchHealth(): Promise<Health> {
  const response = await fetch(`${window.location.origin}/api/health`, {
    cache: 'no-store',
    signal: AbortSignal.timeout(4000),
  });
  if (response.ok === false) throw new Error('Health unavailable');
  return (await response.json()) as Health;
}

let storeBuild: Promise<boolean> | null = null;

/** Shared by every mounted caller; the build flavor cannot change while the page is open. */
export function loadIsStoreBuild(): Promise<boolean> {
  storeBuild ??= fetchHealth()
    .then((body) => {
      if (typeof body.store_build !== 'boolean') throw new Error('Health incomplete');
      return body.store_build;
    })
    .catch((error) => {
      storeBuild = null;
      throw error;
    });
  return storeBuild;
}

/** Fresh on every call: offline and demo mode can change while the page is open. */
export async function fetchSupportLinksAllowed(): Promise<boolean> {
  const body = await fetchHealth();
  return body.demo === false && body.offline === false && body.store_build === false;
}

/** Demo mode hides the review surfaces; an unreadable health answer counts as demo, so they stay hidden. */
export async function fetchIsDemoMode(): Promise<boolean> {
  const body = await fetchHealth();
  return body.demo !== false;
}
