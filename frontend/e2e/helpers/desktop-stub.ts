import type { Page } from '@playwright/test';

/** A store install's `window.electronAPI`. Call after signing in: login needs the browser build. */
export async function stubDesktop(page: Page, channel: string) {
  await page.addInitScript((distributionChannel) => {
    const w = window as unknown as Record<string, unknown>;
    w.__reviewOpened = [] as string[];
    // A fresh store offers the guided tour, which the card must yield to.
    localStorage.setItem('flo-tour-offered', '1');
    const known: Record<string, unknown> = {
      getAppInfo: async () => ({ version: '0.0.0-e2e', distributionChannel }),
      openReviewLink: async (destination: string) => {
        (w.__reviewOpened as string[]).push(destination);
        return { success: true };
      },
    };
    // Every other desktop method the shell calls is a no-op that can be awaited or used as an
    // unsubscribe function.
    const noop = () => {
      const settled = Promise.resolve(undefined);
      return Object.assign(() => undefined, {
        then: settled.then.bind(settled),
        catch: settled.catch.bind(settled),
      });
    };
    w.electronAPI = new Proxy(known, {
      get: (target, key) => (typeof key === 'string' && key in target ? target[key] : noop),
    });
  }, channel);
}

/** The e2e backend runs in offline mode, which is a store-health veto for every nudge card. */
export async function mockHealthyStore(page: Page) {
  await page.route('**/api/diagnostics/runtime-summary', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        generatedAt: new Date().toISOString(),
        overallStatus: 'pass',
        services: [],
        attention: {
          offlineMode: false,
          backupOverdue: false,
          backupFailed: false,
          lanIpChanged: false,
          lanTlsAttention: false,
          lanTlsSeverity: null,
          servicesDegraded: false,
          integrationAttention: [],
        },
      }),
    }),
  );
}
