import * as assert from 'node:assert/strict';
import * as path from 'node:path';

const ROOT = path.resolve(__dirname, '..');
const Module = require('node:module') as {
  createRequire: (filename: string) => NodeRequire;
};
const frontendRequire = Module.createRequire(path.resolve(ROOT, 'frontend/package.json'));
const React = frontendRequire('react') as typeof import('react');
const ReactDOMServer = frontendRequire('react-dom/server') as typeof import('react-dom/server');
const { IntlProvider } = frontendRequire('use-intl') as typeof import('use-intl');

const enMessages = require('../frontend/src/lib/i18n/messages/en.json');
const esMessages = require('../frontend/src/lib/i18n/messages/es.json');
const arMessages = require('../frontend/src/lib/i18n/messages/ar.json');

const {
  copyTextToClipboard,
  createDiagnosticReferenceId,
  DASHBOARD_AUTO_RETRY_WINDOW_MS,
  ERROR_BOUNDARY_FALLBACK_STRINGS,
  extractErrorBoundaryStrings,
  getCachedGlobalErrorLocale,
  getDashboardErrorIncidentKey,
  getInitialGlobalErrorLocale,
  getRecentDashboardIncident,
  isPosPathname,
  loadGlobalErrorLocale,
  resolveGlobalErrorTheme,
  resolvePreferredErrorLanguage,
  setRecentDashboardIncident,
} =
  require('../frontend/src/lib/error-boundary') as typeof import('../frontend/src/lib/error-boundary');
const { reportRendererError } =
  require('../frontend/src/lib/report-renderer-error') as typeof import('../frontend/src/lib/report-renderer-error');
const DashboardError = (
  require('../frontend/src/app/(dashboard)/error') as { default: React.ComponentType<any> }
).default;
const GlobalError = (
  require('../frontend/src/app/global-error') as { default: React.ComponentType<any> }
).default;

const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

async function testCorrelationIdAndClipboard(): Promise<void> {
  const id1 = createDiagnosticReferenceId();
  const id2 = createDiagnosticReferenceId();
  assert.match(
    id1,
    UUID_V4,
    'generates UUIDv4 correlation ID matching backend operation reference',
  );
  assert.notEqual(id1, id2, 'generates distinct correlation IDs');

  // Non-crypto fallback must still generate a valid UUIDv4 operation reference.
  const originalCrypto = Object.getOwnPropertyDescriptor(globalThis, 'crypto');
  try {
    Object.defineProperty(globalThis, 'crypto', { configurable: true, value: undefined });
    const fallbackId = createDiagnosticReferenceId();
    assert.match(fallbackId, UUID_V4, 'fallback correlation ID stays UUIDv4-formatted');
  } finally {
    if (originalCrypto) Object.defineProperty(globalThis, 'crypto', originalCrypto);
  }

  assert.equal(isPosPathname('/pos'), true);
  assert.equal(isPosPathname('/pos/'), true);
  assert.equal(isPosPathname('/pos///'), true);
  assert.equal(isPosPathname('/orders'), false);
  assert.equal(isPosPathname('/pos/history'), false);

  // reportRendererError sends no client-supplied correlationId and propagates main's authoritative ID.
  const originalWindow = (globalThis as Record<string, unknown>).window;
  try {
    const authoritativeId = '11111111-2222-4333-8444-555555555555';
    let forwardedPayload: Record<string, unknown> | undefined;
    (globalThis as Record<string, unknown>).window = {
      location: { pathname: '/pos' },
      electronAPI: {
        reportRendererError: async (payload: Record<string, unknown>) => {
          forwardedPayload = payload;
          return { success: true, correlationId: authoritativeId };
        },
      },
    };
    const reported = await reportRendererError(new Error('boom'), '/pos');
    assert.deepEqual(reported, { sent: true, correlationId: authoritativeId });
    assert.equal(
      'correlationId' in (forwardedPayload ?? {}),
      false,
      'renderer never supplies correlationId over IPC',
    );

    (globalThis as Record<string, unknown>).window = { location: { pathname: '/pos' } };
    const unavailable = await reportRendererError(new Error('boom'), '/pos');
    assert.deepEqual(unavailable, { sent: false });
  } finally {
    if (originalWindow === undefined) delete (globalThis as Record<string, unknown>).window;
    else (globalThis as Record<string, unknown>).window = originalWindow;
  }

  const copiedTexts: string[] = [];
  const originalNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  try {
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: {
        clipboard: {
          writeText: async (text: string) => {
            copiedTexts.push(text);
          },
        },
      },
    });
    const ok = await copyTextToClipboard(id1);
    assert.equal(ok, true);
    assert.deepEqual(copiedTexts, [id1]);

    // When clipboard API rejects and no document exists, returns false without throwing.
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: {
        clipboard: {
          writeText: async () => {
            throw new Error('denied');
          },
        },
      },
    });
    const failed = await copyTextToClipboard(id1);
    assert.equal(failed, false);
  } finally {
    if (originalNavigator) Object.defineProperty(globalThis, 'navigator', originalNavigator);
  }
}

async function testSafeFallbackWhenI18nOrStorageFails(): Promise<void> {
  assert.deepEqual(extractErrorBoundaryStrings(null), ERROR_BOUNDARY_FALLBACK_STRINGS);
  assert.deepEqual(extractErrorBoundaryStrings({}), ERROR_BOUNDARY_FALLBACK_STRINGS);
  assert.deepEqual(
    extractErrorBoundaryStrings({ errorBoundary: { title: '' } }),
    ERROR_BOUNDARY_FALLBACK_STRINGS,
  );

  const esExtracted = extractErrorBoundaryStrings(esMessages);
  assert.equal(esExtracted.goToPos, 'Ir al POS');
  assert.equal(esExtracted.tryAgain, 'Intentar de nuevo');

  // Corrupt localStorage must not throw and falls back cleanly.
  const originalWindow = (globalThis as Record<string, unknown>).window;
  const originalStorage = (globalThis as Record<string, unknown>).localStorage;
  try {
    const throwingStorage = {
      getItem: () => {
        throw new Error('storage disabled');
      },
    };
    (globalThis as Record<string, unknown>).window = {
      location: { search: '' },
      localStorage: throwingStorage,
      matchMedia: () => ({ matches: true }),
    };
    (globalThis as Record<string, unknown>).localStorage = throwingStorage;

    const initial = getInitialGlobalErrorLocale();
    assert.equal(initial.strings.globalTitle, ERROR_BOUNDARY_FALLBACK_STRINGS.globalTitle);
    assert.equal(initial.strings.goToPos, 'Go to POS');

    // Theme falls back to prefers-color-scheme when storage throws.
    assert.equal(resolveGlobalErrorTheme(), 'dark');

    // Explicit stored theme overrides system preference.
    (globalThis as Record<string, unknown>).window = {
      location: { search: '' },
      localStorage: {
        getItem: (key: string) =>
          key === 'flo-theme-resolved'
            ? 'light'
            : key === 'pos-settings'
              ? JSON.stringify({ state: { language: 'ar' } })
              : null,
      },
      matchMedia: () => ({ matches: true }),
    };
    (globalThis as Record<string, unknown>).localStorage = (
      (globalThis as Record<string, unknown>).window as { localStorage: unknown }
    ).localStorage;
    assert.equal(resolveGlobalErrorTheme(), 'light');

    // Prototype keys in stored settings must not pass language validation.
    (globalThis as Record<string, unknown>).window = {
      location: { search: '' },
      localStorage: {
        getItem: (key: string) =>
          key === 'pos-settings' ? JSON.stringify({ state: { language: 'toString' } }) : null,
      },
      matchMedia: () => ({ matches: false }),
    };
    (globalThis as Record<string, unknown>).localStorage = (
      (globalThis as Record<string, unknown>).window as { localStorage: unknown }
    ).localStorage;
    assert.equal(resolvePreferredErrorLanguage(), 'en');

    // Uncached RTL locale must fall back to English LTR (never English text inside dir="rtl").
    const uncachedRtl = getCachedGlobalErrorLocale('ur');
    assert.equal(uncachedRtl.language, 'en');
    assert.equal(uncachedRtl.locale, 'en');
    assert.equal(uncachedRtl.direction, 'ltr');

    const arLoaded = await loadGlobalErrorLocale('ar');
    assert.equal(arLoaded.direction, 'rtl');
    assert.equal(arLoaded.locale, 'ar-SA');
    assert.equal(arLoaded.strings.goToPos, arMessages.errorBoundary.goToPos);

    // Once cached, getCachedGlobalErrorLocale returns the loaded RTL metadata and copy.
    const cachedAr = getCachedGlobalErrorLocale('ar');
    assert.equal(cachedAr.direction, 'rtl');
    assert.equal(cachedAr.locale, 'ar-SA');
    assert.equal(cachedAr.strings.goToPos, arMessages.errorBoundary.goToPos);
  } finally {
    if (originalWindow === undefined) delete (globalThis as Record<string, unknown>).window;
    else (globalThis as Record<string, unknown>).window = originalWindow;
    if (originalStorage === undefined) delete (globalThis as Record<string, unknown>).localStorage;
    else (globalThis as Record<string, unknown>).localStorage = originalStorage;
  }
}

function testDashboardErrorLocalizedMarkup(): void {
  const enHtml = ReactDOMServer.renderToStaticMarkup(
    React.createElement(
      IntlProvider,
      { locale: 'en', messages: enMessages, timeZone: 'UTC' },
      React.createElement(DashboardError, {
        error: new Error('boom'),
        reset: () => {},
      }),
    ),
  );
  assert.ok(enHtml.includes('Something went wrong'), 'renders English heading');
  assert.ok(enHtml.includes('Try Again'), 'renders Try Again button');
  assert.ok(enHtml.includes('href="/pos"'), 'renders Go to POS fallback link');
  assert.ok(enHtml.includes('Go to POS'), 'renders Go to POS label');
  assert.ok(enHtml.includes('Reload Flo'), 'renders Reload Flo button');
  assert.ok(enHtml.includes('Reference ID'), 'renders Reference ID label');
  assert.ok(
    enHtml.includes('data-testid="error-reference-id"'),
    'renders reference ID code element',
  );
  assert.ok(
    enHtml.includes('dir="ltr"'),
    'keeps correlation reference ID LTR-safe for RTL layouts',
  );
  assert.ok(enHtml.includes('role="status"'), 'renders accessible live region for copy feedback');

  const esHtml = ReactDOMServer.renderToStaticMarkup(
    React.createElement(
      IntlProvider,
      { locale: 'es', messages: esMessages, timeZone: 'UTC' },
      React.createElement(DashboardError, {
        error: new Error('boom'),
        reset: () => {},
      }),
    ),
  );
  assert.ok(esHtml.includes(esMessages.errorBoundary.title), 'renders Spanish heading');
  assert.ok(esHtml.includes(esMessages.errorBoundary.goToPos), 'renders Spanish Go to POS');
  assert.ok(esHtml.includes(esMessages.errorBoundary.referenceIdLabel), 'renders Spanish Ref ID');

  const arHtml = ReactDOMServer.renderToStaticMarkup(
    React.createElement(
      IntlProvider,
      { locale: 'ar-SA', messages: arMessages, timeZone: 'UTC' },
      React.createElement(DashboardError, {
        error: new Error('boom'),
        reset: () => {},
      }),
    ),
  );
  assert.ok(arHtml.includes(arMessages.errorBoundary.title), 'renders Arabic heading');
  assert.ok(arHtml.includes(arMessages.errorBoundary.goToPos), 'renders Arabic Go to POS');
  assert.ok(arHtml.includes('text-start'), 'uses RTL-safe logical alignment');
}

function testGlobalErrorRendersStandaloneWithSafeFallback(): void {
  // Renders outside IntlProvider without throwing.
  const html = ReactDOMServer.renderToStaticMarkup(
    React.createElement(GlobalError, {
      error: new Error('root crash'),
      reset: () => {},
    }),
  );
  assert.ok(html.includes('Flo needs to restart'), 'renders English fallback heading');
  assert.ok(html.includes('Try Again'), 'renders Try Again action');
  assert.ok(html.includes('data-testid="global-error-go-pos"'), 'renders Go to POS action');
  assert.ok(html.includes('Go to POS'), 'renders Go to POS label');
  assert.ok(html.includes('Reload Flo'), 'renders Reload Flo action');
  assert.ok(
    html.includes('data-testid="global-error-reference-id"'),
    'renders correlation reference ID',
  );
  assert.ok(html.includes('color-scheme'), 'declares Light/Dark color-scheme support');
  assert.ok(html.includes('prefers-color-scheme: dark'), 'includes Dark mode styling');
  assert.ok(html.includes('role="status"'), 'renders accessible copy status region');
}

function testDashboardIncidentPersistenceAcrossResets(): void {
  setRecentDashboardIncident(null);
  const key = getDashboardErrorIncidentKey(
    new Error('customers.map is not a function'),
    '/customers/',
  );
  assert.equal(key, '/customers::customers.map is not a function');
  assert.equal(getRecentDashboardIncident(key, 1_000), null);

  const refId = createDiagnosticReferenceId();
  setRecentDashboardIncident({
    key,
    referenceId: refId,
    recordedAt: 1_000,
    autoRetried: true,
    reportPromise: null,
  });

  // Same route + error within retry window preserves autoRetried and referenceId across remounts.
  const matched = getRecentDashboardIncident(key, 1_000 + 2_500);
  assert.ok(matched, 'matches recent incident after reset() remount');
  assert.equal(matched.autoRetried, true);
  assert.equal(matched.referenceId, refId);

  // Different route or expired window starts a fresh incident.
  assert.equal(
    getRecentDashboardIncident(
      getDashboardErrorIncidentKey(new Error('customers.map is not a function'), '/orders'),
      1_000 + 2_500,
    ),
    null,
  );
  assert.equal(getRecentDashboardIncident(key, 1_000 + DASHBOARD_AUTO_RETRY_WINDOW_MS + 1), null);
  setRecentDashboardIncident(null);
}

function testDeterministicSsrHydrationMarkup(): void {
  const dash1 = ReactDOMServer.renderToString(
    React.createElement(
      IntlProvider,
      { locale: 'en', messages: enMessages, timeZone: 'UTC' },
      React.createElement(DashboardError, { error: new Error('boom'), reset: () => {} }),
    ),
  );
  const dash2 = ReactDOMServer.renderToString(
    React.createElement(
      IntlProvider,
      { locale: 'en', messages: enMessages, timeZone: 'UTC' },
      React.createElement(DashboardError, { error: new Error('boom'), reset: () => {} }),
    ),
  );
  assert.equal(dash1, dash2, 'DashboardError SSR markup is deterministic across renders');
  assert.ok(
    dash1.includes('disabled=""'),
    'copy control stays disabled until reference ID resolves',
  );

  const global1 = ReactDOMServer.renderToString(
    React.createElement(GlobalError, { error: new Error('root crash'), reset: () => {} }),
  );
  const global2 = ReactDOMServer.renderToString(
    React.createElement(GlobalError, { error: new Error('root crash'), reset: () => {} }),
  );
  assert.equal(global1, global2, 'GlobalError SSR markup is deterministic across renders');
  assert.ok(
    global1.includes('disabled=""'),
    'global copy control stays disabled until reference ID resolves',
  );

  // Non-standard error with missing digest and message renders without crashing.
  const minimalErrorHtml = ReactDOMServer.renderToString(
    React.createElement(GlobalError, { error: {} as Error, reset: () => {} }),
  );
  assert.ok(minimalErrorHtml.includes('Flo needs to restart'));
}

async function main(): Promise<void> {
  await testCorrelationIdAndClipboard();
  await testSafeFallbackWhenI18nOrStorageFails();
  testDashboardIncidentPersistenceAcrossResets();
  testDashboardErrorLocalizedMarkup();
  testGlobalErrorRendersStandaloneWithSafeFallback();
  testDeterministicSsrHydrationMarkup();
  console.log('Error boundary tests passed');
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
