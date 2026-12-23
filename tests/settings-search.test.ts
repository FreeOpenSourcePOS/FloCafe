import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { LANGUAGES } from '../frontend/src/lib/i18n/languages';
import {
  DEFAULT_SETTINGS_PERMISSIONS,
  SETTINGS_SEARCH_CATALOG,
  isSettingsEntryVisible,
  normalizeSearchText,
  resolveSettingsKey,
  searchSettingsCatalog,
  type SettingsPermissions,
  type SettingsTabValue,
  type SettingsTranslatorMap,
} from '../frontend/src/lib/settings-search';

const ROOT = path.resolve(__dirname, '..');
const I18N_DIR = path.join(ROOT, 'frontend/src/lib/i18n/messages');

type LocaleBundle = Record<string, Record<string, unknown>>;

function loadLocaleBundle(locale: string): LocaleBundle {
  const filePath = path.join(I18N_DIR, `${locale}.json`);
  return JSON.parse(fs.readFileSync(filePath, 'utf8')) as LocaleBundle;
}

function createTranslatorsForLocale(bundle: LocaleBundle): SettingsTranslatorMap {
  const makeNamespaceTranslator =
    (ns: string) =>
    (key: string): string => {
      const section = bundle[ns];
      if (section && typeof section === 'object' && typeof section[key] === 'string') {
        return section[key] as string;
      }
      return key;
    };

  return {
    settings: makeNamespaceTranslator('settings'),
    pos: makeNamespaceTranslator('pos'),
    customerDisplay: makeNamespaceTranslator('customerDisplay'),
    secureNetwork: makeNamespaceTranslator('secureNetwork'),
    tax: makeNamespaceTranslator('tax'),
    qrMenu: makeNamespaceTranslator('qrMenu'),
    update: makeNamespaceTranslator('update'),
    productAnalytics: makeNamespaceTranslator('productAnalytics'),
    ai: makeNamespaceTranslator('ai'),
    onboarding: makeNamespaceTranslator('onboarding'),
  };
}

const enBundle = loadLocaleBundle('en');
const enTranslators = createTranslatorsForLocale(enBundle);

// 1. Catalog completeness and translation integrity
{
  const expectedTabs: SettingsTabValue[] = [
    'store',
    'receipts-printers',
    'payments',
    'sounds',
    'demo',
    'appearance',
    'tax',
    'pos',
    'kitchen-stations',
    'kds',
    'server-app',
    'whatsapp',
    'qr-menu',
    'counters',
    'loyalty',
    'discounts',
    'mobile-access',
    'data',
    'integrations',
    'ai',
    'account',
    'privacy',
    'updates',
    'about',
  ];

  const coveredTabs = new Set(SETTINGS_SEARCH_CATALOG.map((entry) => entry.tab));
  for (const tab of expectedTabs) {
    assert.ok(coveredTabs.has(tab), `Expected SETTINGS_SEARCH_CATALOG to cover tab "${tab}"`);
  }

  const allEntryIds = new Set(SETTINGS_SEARCH_CATALOG.map((entry) => entry.id));
  const seenIds = new Set<string>();
  for (const entry of SETTINGS_SEARCH_CATALOG) {
    assert.ok(!seenIds.has(entry.id), `Duplicate catalog entry id "${entry.id}"`);
    seenIds.add(entry.id);

    if (entry.fallbackSectionId) {
      assert.ok(
        allEntryIds.has(entry.fallbackSectionId),
        `Expected fallbackSectionId "${entry.fallbackSectionId}" for "${entry.id}" to reference a known catalog entry id`,
      );
    }

    const title = resolveSettingsKey(entry.titleKey, entry.fallbackTitleKey, enTranslators);
    const hint = resolveSettingsKey(entry.hintKey, entry.fallbackHintKey, enTranslators);
    const tabLabel = resolveSettingsKey(entry.tabLabelKey, undefined, enTranslators);
    const groupLabel = resolveSettingsKey(entry.groupLabelKey, undefined, enTranslators);

    assert.ok(title.length > 0 && title !== entry.titleKey, `Unresolved titleKey for ${entry.id}`);
    assert.ok(hint.length > 0 && hint !== entry.hintKey, `Unresolved hintKey for ${entry.id}`);
    assert.ok(
      tabLabel.length > 0 && tabLabel !== entry.tabLabelKey,
      `Unresolved tabLabelKey for ${entry.id}`,
    );
    assert.ok(
      groupLabel.length > 0 && groupLabel !== entry.groupLabelKey,
      `Unresolved groupLabelKey for ${entry.id}`,
    );
    assert.ok(entry.keywords.length > 0, `Expected keywords for ${entry.id}`);
  }
}

// 2. Normalization and diacritic insensitivity
{
  assert.equal(normalizeSearchText('  Auto-Lock / Idle_Timeout! '), 'auto lock idle timeout');
  assert.equal(normalizeSearchText('Facturación Electrónica'), 'facturacion electronica');
  assert.equal(normalizeSearchText('Configuração de Impressão'), 'configuracao de impressao');
  assert.equal(normalizeSearchText('Impôt & Taxes'), 'impot taxes');
  // Non-Latin scripts and Indic vowel signs (matras) are preserved
  assert.ok(normalizeSearchText('प्रिंटर सेटिंग्स').includes('प्रिंटर'));
}

// 3. Exact title matches, synonym/keyword matches, and multi-word queries
{
  const assertTopMatch = (query: string, expectedId: string, expectedTab: SettingsTabValue) => {
    const results = searchSettingsCatalog(query, enTranslators);
    assert.ok(results.length > 0, `Expected results for query "${query}"`);
    const match = results.find((r) => r.id === expectedId);
    assert.ok(
      match,
      `Expected "${expectedId}" in results for "${query}", got: ${results.map((r) => r.id).join(', ')}`,
    );
    assert.equal(match.tab, expectedTab);
    assert.equal(results[0].id, expectedId, `Expected "${expectedId}" to rank #1 for "${query}"`);
  };

  assertTopMatch('58mm', 'printers-hardware', 'receipts-printers');
  assertTopMatch('76mm', 'printers-hardware', 'receipts-printers');
  assertTopMatch('80mm thermal', 'printers-hardware', 'receipts-printers');
  assertTopMatch('gst', 'tax-configuration', 'tax');
  assertTopMatch('parcel', 'charges-surcharges', 'pos');
  assertTopMatch('google drive', 'google-drive-backup', 'data');
  assertTopMatch('idle lock', 'pos-auto-lock', 'pos');
  assertTopMatch('second screen', 'customer-display', 'kds');
  assertTopMatch('pole display', 'customer-display', 'kds');
  assertTopMatch('dark mode', 'appearance-theme', 'appearance');
  assertTopMatch('master pin', 'master-pin', 'data');
  assertTopMatch('split bill', 'split-checks', 'payments');
  assertTopMatch('closing time', 'store-business-day', 'store');
  assertTopMatch('store logo', 'store-logo', 'store');
  assertTopMatch('upload logo', 'store-logo', 'store');
  assertTopMatch('instagram', 'store-logo', 'store');
  assertTopMatch('bill content', 'bill-content', 'receipts-printers');
  assertTopMatch('footer message', 'bill-content', 'receipts-printers');
  assertTopMatch('large bold order number', 'bill-content', 'receipts-printers');
  assertTopMatch('quick tour', 'getting-started', 'store');
  assertTopMatch('subscription', 'subscription', 'store');

  const subscriptionResult = searchSettingsCatalog('subscription', enTranslators)[0];
  assert.equal(subscriptionResult.title, 'Subscription');
  assert.equal(subscriptionResult.hint, 'Languages');
  const languageResults = searchSettingsCatalog('languages', enTranslators);
  assert.ok(languageResults.some((r) => r.id === 'subscription'));

  // Ranking order: title match > keyword match > description match
  const workflowResults = searchSettingsCatalog('POS Workflow', enTranslators);
  assert.ok(workflowResults.length > 0);
  assert.equal(workflowResults[0].id, 'pos-workflow');
  assert.equal(workflowResults[0].matchTier, 'title');

  const paymentMethodResults = searchSettingsCatalog('Payment Methods', enTranslators);
  assert.ok(paymentMethodResults.length > 0);
  assert.equal(paymentMethodResults[0].id, 'payment-methods');
  assert.equal(paymentMethodResults[0].matchTier, 'keyword');

  // Breadcrumb formatting
  const autoLockResult = searchSettingsCatalog('idle lock', enTranslators)[0];
  assert.equal(autoLockResult.breadcrumb, 'Operations · POS Workflow');

  // Unmatched query returns empty array
  assert.deepEqual(searchSettingsCatalog('xyz-nonexistent-setting-999', enTranslators), []);
  assert.deepEqual(searchSettingsCatalog('   ', enTranslators), []);
}

// 4. Permission filtering
{
  const restrictedPermissions: SettingsPermissions = {
    isAdmin: false,
    isOwner: false,
    canViewTaxConfiguration: false,
    canManageQrMenu: false,
    canManageMobileAccess: false,
    canManageCloud: false,
    canManageDatabase: false,
    canImportCustomers: false,
    canManageIntegrations: false,
    canManageAi: false,
    canViewOnboarding: false,
  };

  assert.equal(searchSettingsCatalog('google contacts', enTranslators)[0]?.tab, 'customers');
  assert.deepEqual(
    searchSettingsCatalog('google contacts', enTranslators, restrictedPermissions),
    [],
  );

  assert.deepEqual(
    searchSettingsCatalog('dark mode', enTranslators, restrictedPermissions),
    [],
    'Appearance settings must be hidden when isAdmin is false',
  );
  assert.deepEqual(
    searchSettingsCatalog('contact email', enTranslators, restrictedPermissions),
    [],
    'Account contact email setting must be hidden when isOwner is false',
  );
  assert.deepEqual(
    searchSettingsCatalog('cloud privacy controls', enTranslators, restrictedPermissions),
    [],
    'Cloud privacy controls setting must be hidden when isOwner is false',
  );
  assert.deepEqual(
    searchSettingsCatalog('quick tour', enTranslators, restrictedPermissions),
    [],
    'Getting Started replay setting must be hidden when canViewOnboarding is false (live cashier / demo non-POS)',
  );
  const demoCashierPermissions: SettingsPermissions = {
    ...restrictedPermissions,
    canViewOnboarding: true,
  };
  const demoCashierTourResults = searchSettingsCatalog(
    'tour',
    enTranslators,
    demoCashierPermissions,
  );
  assert.ok(
    demoCashierTourResults.some((r) => r.id === 'getting-started'),
    'Getting Started replay setting must be searchable for Demo Mode POS staff even when isOwner is false',
  );
  assert.deepEqual(
    searchSettingsCatalog('gst', enTranslators, restrictedPermissions).filter(
      (r) => r.tab === 'tax',
    ),
    [],
    'Tax Configuration tab settings must be hidden when canViewTaxConfiguration is false',
  );
  assert.deepEqual(
    searchSettingsCatalog('qr menu', enTranslators, restrictedPermissions),
    [],
    'QR Menu settings must be hidden when canManageQrMenu is false',
  );
  assert.deepEqual(
    searchSettingsCatalog('revflo', enTranslators, restrictedPermissions),
    [],
    'Mobile Access settings must be hidden when canManageMobileAccess is false',
  );
  assert.deepEqual(
    searchSettingsCatalog('google drive', enTranslators, restrictedPermissions).filter(
      (r) => r.tab === 'data',
    ),
    [],
    'Database/Backup settings must be hidden when canManageDatabase is false',
  );
  assert.deepEqual(
    searchSettingsCatalog('master pin', enTranslators, restrictedPermissions),
    [],
    'Master PIN setting must be hidden when canManageDatabase is false',
  );

  // Non-gated tabs remain searchable for restricted roles
  const storeResults = searchSettingsCatalog('currency', enTranslators, restrictedPermissions);
  assert.ok(storeResults.some((r) => r.id === 'store-currency'));

  for (const entry of SETTINGS_SEARCH_CATALOG) {
    assert.equal(isSettingsEntryVisible(entry, DEFAULT_SETTINGS_PERMISSIONS), true);
  }
}

// 5. Multi-language search across all 32 supported locales
{
  const locales = Object.keys(LANGUAGES);
  assert.ok(locales.length >= 32, `Expected at least 32 locales, found ${locales.length}`);

  for (const locale of locales) {
    const bundle = loadLocaleBundle(locale);
    const translators = createTranslatorsForLocale(bundle);
    const localizedPrintersTitle = resolveSettingsKey('printers', undefined, translators);
    const results = searchSettingsCatalog(localizedPrintersTitle, translators);
    assert.ok(
      results.some((r) => r.id === 'printers-hardware'),
      `Expected localized printers title "${localizedPrintersTitle}" in locale "${locale}" to match printers-hardware`,
    );

    const localizedLargeOrderTitle = resolveSettingsKey(
      'showLargeOrderNumber',
      undefined,
      translators,
    );
    const largeOrderResults = searchSettingsCatalog(localizedLargeOrderTitle, translators);
    assert.ok(
      largeOrderResults.some((r) => r.id === 'bill-content'),
      `Expected localized showLargeOrderNumber "${localizedLargeOrderTitle}" in locale "${locale}" to match bill-content`,
    );

    // Universal keyword search still works in every locale
    const keywordResults = searchSettingsCatalog('58mm', translators);
    assert.ok(
      keywordResults.some((r) => r.id === 'printers-hardware'),
      `Expected keyword "58mm" in locale "${locale}" to match printers-hardware`,
    );
  }

  // Diacritic-insensitive localized query test (Spanish & French)
  const esTranslators = createTranslatorsForLocale(loadLocaleBundle('es'));
  const esLoyaltyTitle = resolveSettingsKey('loyaltyProgram', undefined, esTranslators);
  const strippedEsQuery = esLoyaltyTitle.normalize('NFKD').replace(/[\u0300-\u036f]/g, '');
  const esResults = searchSettingsCatalog(strippedEsQuery, esTranslators);
  assert.ok(esResults.some((r) => r.id === 'loyalty-program'));
}

// 6-9. Executable behavioral tests for P8 lazy-loading, rendered section anchors,
// search-highlight chunk waiting, and unmount-safe settings persistence.
const Module = require('node:module') as {
  createRequire: (filename: string) => NodeRequire;
  _resolveFilename: (...args: any[]) => string;
  _load: (request: string, parent: any, isMain: boolean) => any;
};
const frontendRequire = Module.createRequire(path.join(ROOT, 'frontend/package.json'));
const originalResolveFilename = Module._resolveFilename;
const originalLoad = Module._load;

const reactPath = frontendRequire.resolve('react');
const reactJsxRuntimePath = frontendRequire.resolve('react/jsx-runtime');
const reactDomPath = frontendRequire.resolve('react-dom');
const reactDomServerPath = frontendRequire.resolve('react-dom/server');
const useIntlPath = frontendRequire.resolve('use-intl');
const RealReact = frontendRequire('react');
const RealJsxRuntime = frontendRequire('react/jsx-runtime');
const { renderToStaticMarkup } = frontendRequire('react-dom/server');

function depsChanged(prev: unknown[] | undefined, next: unknown[] | undefined): boolean {
  if (!prev || !next) return true;
  if (prev.length !== next.length) return true;
  return next.some((dep, i) => !Object.is(dep, prev[i]));
}

function createStatefulHarness() {
  const states: any[] = [];
  const refs: Array<{ current: any }> = [];
  const callbacks: Array<{ fn: any; deps: unknown[] | undefined }> = [];
  const memos: Array<{ value: any; deps: unknown[] | undefined }> = [];
  const effects: Array<{ fn: () => void | (() => void); deps: unknown[] | undefined }> = [];
  const prevDeps: Array<unknown[] | undefined> = [];
  const cleanups: Array<(() => void) | void> = [];
  let stateCursor = 0;
  let refCursor = 0;
  let callbackCursor = 0;
  let memoCursor = 0;
  let effectCursor = 0;
  let idCursor = 0;

  const hooksReact = {
    ...RealReact,
    createElement: RealReact.createElement,
    Fragment: RealReact.Fragment,
    useId: () => `:r${idCursor++}:`,
    useDebugValue: () => {},
    useSyncExternalStore: <T>(
      _subscribe: (onStoreChange: () => void) => () => void,
      getSnapshot: () => T,
    ) => getSnapshot(),
    useState: <T>(initial: T | (() => T)) => {
      const idx = stateCursor++;
      if (!(idx in states)) {
        states[idx] = typeof initial === 'function' ? (initial as () => T)() : initial;
      }
      const setter = (next: T | ((prev: T) => T)) => {
        states[idx] = typeof next === 'function' ? (next as (prev: T) => T)(states[idx]) : next;
      };
      return [states[idx], setter] as const;
    },
    useRef: <T>(initial: T) => {
      const idx = refCursor++;
      if (!(idx in refs)) refs[idx] = { current: initial };
      return refs[idx];
    },
    useCallback: <T>(fn: T, deps?: unknown[]) => {
      const idx = callbackCursor++;
      const existing = callbacks[idx];
      if (!existing || depsChanged(existing.deps, deps)) {
        callbacks[idx] = { fn, deps };
      }
      return callbacks[idx].fn as T;
    },
    useMemo: <T>(factory: () => T, deps?: unknown[]) => {
      const idx = memoCursor++;
      const existing = memos[idx];
      if (!existing || depsChanged(existing.deps, deps)) {
        memos[idx] = { value: factory(), deps };
      }
      return memos[idx].value as T;
    },
    useEffect: (fn: () => void | (() => void), deps?: unknown[]) => {
      const idx = effectCursor++;
      effects[idx] = { fn, deps };
    },
    useLayoutEffect: (fn: () => void | (() => void), deps?: unknown[]) => {
      const idx = effectCursor++;
      effects[idx] = { fn, deps };
    },
  };

  function flushEffects() {
    for (let i = 0; i < effects.length; i++) {
      const entry = effects[i];
      if (!entry) continue;
      if (depsChanged(prevDeps[i], entry.deps)) {
        if (typeof cleanups[i] === 'function') cleanups[i]!();
        cleanups[i] = entry.fn();
        prevDeps[i] = entry.deps;
      }
    }
  }

  function resetCursors() {
    stateCursor = 0;
    refCursor = 0;
    callbackCursor = 0;
    memoCursor = 0;
    effectCursor = 0;
    idCursor = 0;
    effects.length = 0;
  }

  return {
    hooksReact,
    jsxRuntime: RealJsxRuntime,
    render<P>(Component: (props: P) => any, props: P) {
      resetCursors();
      const tree = Component(props);
      flushEffects();
      return tree;
    },
    cleanupAll() {
      for (let i = 0; i < cleanups.length; i++) {
        if (typeof cleanups[i] === 'function') cleanups[i]!();
        cleanups[i] = undefined;
      }
    },
  };
}

function collectElements(node: unknown, predicate: (el: any) => boolean, out: any[] = []): any[] {
  if (Array.isArray(node)) {
    for (const child of node) collectElements(child, predicate, out);
    return out;
  }
  if (!node || typeof node !== 'object') return out;
  const el = node as { type?: unknown; props?: Record<string, any> };
  if (predicate(el)) out.push(el);
  if (typeof el.type === 'function') {
    try {
      const rendered = (el.type as { prototype?: { isReactComponent?: unknown } }).prototype
        ?.isReactComponent
        ? new (el.type as new (p: any) => { render(): unknown })(el.props || {}).render()
        : (el.type as (p: any) => unknown)(el.props || {});
      collectElements(rendered, predicate, out);
    } catch {
      // Ignore child components requiring browser DOM context
    }
    return out;
  }
  if (el.props && el.props.children !== undefined) {
    collectElements(el.props.children, predicate, out);
  }
  return out;
}

async function flushMicrotasks() {
  for (let i = 0; i < 6; i++) {
    await Promise.resolve();
  }
  await new Promise((resolve) => setTimeout(resolve, 0));
}

function installFrontendResolveHook() {
  Module._resolveFilename = function (
    request: string,
    parent: any,
    isMain: boolean,
    options?: any,
  ) {
    const resolved =
      request === 'react'
        ? reactPath
        : request === 'react/jsx-runtime'
          ? reactJsxRuntimePath
          : request === 'react-dom'
            ? reactDomPath
            : request === 'react-dom/server'
              ? reactDomServerPath
              : request === 'use-intl'
                ? useIntlPath
                : request === '@countries'
                  ? path.resolve(ROOT, 'main/countries.ts')
                  : request.startsWith('@print/')
                    ? path.resolve(ROOT, 'shared/print', request.slice(7))
                    : request.startsWith('@shared/')
                      ? path.resolve(ROOT, 'shared', request.slice(8))
                      : request.startsWith('@/')
                        ? path.resolve(ROOT, 'frontend/src', request.slice(2))
                        : request;
    return originalResolveFilename.call(this, resolved, parent, isMain, options);
  };
}

function clearFrontendSettingsCache() {
  const settingsDir = path.resolve(ROOT, 'frontend/src/components/settings');
  const settingsPageFile = path.resolve(ROOT, 'frontend/src/app/(dashboard)/settings/page.tsx');
  for (const key of Object.keys(require.cache)) {
    if (key === settingsPageFile || key.startsWith(settingsDir + path.sep)) {
      delete require.cache[key];
    }
  }
}

async function withMockEnv(fn: () => Promise<void>) {
  const prevWindow = (globalThis as any).window;
  const prevDocument = (globalThis as any).document;
  clearFrontendSettingsCache();
  try {
    await fn();
  } finally {
    clearFrontendSettingsCache();
    Module._load = originalLoad;
    Module._resolveFilename = originalResolveFilename;
    if (prevWindow === undefined) delete (globalThis as any).window;
    else (globalThis as any).window = prevWindow;
    if (prevDocument === undefined) delete (globalThis as any).document;
    else (globalThis as any).document = prevDocument;
  }
}

function createBaseDomEnv() {
  const fakeWindow: any = {
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => true,
    setTimeout,
    clearTimeout,
    requestAnimationFrame: (cb: () => void) => {
      cb();
      return 1;
    },
    cancelAnimationFrame: () => {},
    localStorage: {
      getItem: () => null,
      setItem: () => {},
      removeItem: () => {},
    },
    location: { search: '', pathname: '/settings', hash: '', replace: () => {}, reload: () => {} },
    matchMedia: () => ({
      matches: false,
      addEventListener: () => {},
      removeEventListener: () => {},
    }),
  };
  const fakeDocument: any = {
    visibilityState: 'visible',
    addEventListener: () => {},
    removeEventListener: () => {},
    getElementById: () => null,
    querySelector: () => null,
    querySelectorAll: () => [],
  };
  return { fakeWindow, fakeDocument };
}

function createSettingsPageMockContext(options: {
  initialSearch?: string;
  harness: ReturnType<typeof createStatefulHarness>;
  whatsappEnabled?: boolean;
}) {
  const { harness } = options;
  let activeSearch = options.initialSearch ?? '';
  const loadedSettingsModules = new Set<string>();
  const dynamicallyLoadedModules = new Set<string>();
  const pendingDynamicLoads: Promise<unknown>[] = [];
  const dynamicRegistrations: Array<{
    id: number;
    name: string;
    loader: () => Promise<unknown>;
    ssr?: boolean;
    loading?: () => any;
    hasLoading: boolean;
    invokedCount: number;
  }> = [];

  const StubDiv = ({ children, ...rest }: any) =>
    harness.hooksReact.createElement('div', rest, children);
  const Icon = () => null;
  const toastFn = Object.assign(() => {}, { success: () => {}, error: () => {} });
  const stableT = (key: string) => key;

  let currentTabsValue = '';
  const Tabs = ({ value, children }: any) => {
    currentTabsValue = value;
    return harness.hooksReact.createElement(
      'div',
      { 'data-slot': 'tabs', 'data-value': value },
      children,
    );
  };
  const TabsContent = ({ value, forceMount, hidden, children }: any) => {
    if (!forceMount && value !== currentTabsValue) return null;
    return harness.hooksReact.createElement(
      'div',
      {
        'data-slot': 'tabs-content',
        'data-tab-value': value,
        'data-hidden': hidden ? 'true' : 'false',
        hidden: Boolean(hidden),
      },
      children,
    );
  };

  const authState = {
    currentTenant: {
      id: 1,
      business_name: 'Test Cafe',
      country: 'US',
      currency: 'USD',
      role: 'owner',
      permission_ids: [
        'settings.manage',
        'cloud.account.manage',
        'database.manage',
        'demo-mode.manage',
        'ai.manage',
        'integrations.manage',
        'tax-packs.manage',
        'tax-configuration.manage',
        'tax-packs.view-test',
        'mobile-access.manage',
        'cloud.manage',
        'google-drive.manage',
        'dropbox.manage',
        'catalog.manage',
        'customers.create',
        'printers.manage',
        'payment-methods.manage',
        'kitchen.stations.manage',
        'kitchen.use',
        'whatsapp.manage',
        'whatsapp.use',
        'offline-mode.manage',
      ],
    },
    user: { id: 'u-1', role: 'owner', name: 'Owner', email: 'owner@cafe.test' },
    updateCurrentTenant: () => {},
  };
  const useAuthStoreMock: any = (sel?: (s: any) => any) =>
    typeof sel === 'function' ? sel(authState) : authState;
  useAuthStoreMock.getState = () => authState;

  const posSettingsState = {
    whatsappEnabled: options.whatsappEnabled ?? false,
    billTemplate: 'classic',
    printerEnabled: false,
    printerPaperSize: '80mm',
    autoPrintKot: false,
    autoPrintBill: false,
    whatsappShareEnabled: false,
    printerUseUnicode: false,
    printerArabicShaping: false,
    printerTrimDecimals: false,
    billShowLogo: false,
    billShowName: true,
    billShowAddress: false,
    billShowPhone: false,
    billShowTaxId: false,
    billShowTaxBreakdown: false,
    billShowCustomerName: false,
    billShowCustomerPhone: false,
    billDeliveryShowCustomerPhoneAlways: false,
    billShowTableNumber: false,
    billShowLargeOrderNumber: false,
    billLanguagePolicy: { primary: { mode: 'inherit' }, additional: [] },
    kotLanguagePolicy: { primary: { mode: 'inherit' } },
    language: 'en',
    setLanguage: () => {},
    setBillTemplate: () => {},
    load: async () => {},
  };
  const usePosSettingsStoreMock: any = (sel?: (s: any) => any) =>
    typeof sel === 'function' ? sel(posSettingsState) : posSettingsState;
  usePosSettingsStoreMock.getState = () => posSettingsState;

  const settingsComponentsDir = path.resolve(ROOT, 'frontend/src/components/settings');
  const normalizedSettingsDir = settingsComponentsDir.replace(/\\/g, '/') + '/';

  installFrontendResolveHook();
  Module._load = function (request: string, parent: any, isMain: boolean) {
    let normalizedRequest = request;
    if (normalizedRequest.startsWith('data:text/javascript,')) {
      const qIdx = normalizedRequest.indexOf('?');
      if (qIdx >= 0) {
        const filePathParam = new URLSearchParams(normalizedRequest.slice(qIdx + 1)).get(
          'filePath',
        );
        if (filePathParam) normalizedRequest = filePathParam;
      }
    }
    if (normalizedRequest.startsWith('file://')) {
      try {
        normalizedRequest = fileURLToPath(normalizedRequest);
      } catch {
        // Leave malformed file URL as-is
      }
    }
    const cleanRequest = normalizedRequest.split(/[?#]/)[0];

    let modName: string | null = null;
    if (cleanRequest.startsWith('@/components/settings/')) {
      modName = cleanRequest
        .slice('@/components/settings/'.length)
        .replace(/\.(tsx?|jsx?|mjs|cjs)$/, '');
    } else if (cleanRequest.replace(/\\/g, '/').startsWith(normalizedSettingsDir)) {
      modName = cleanRequest
        .replace(/\\/g, '/')
        .slice(normalizedSettingsDir.length)
        .replace(/\.(tsx?|jsx?|mjs|cjs)$/, '');
    }
    if (modName) {
      const invokedDynamic = dynamicRegistrations.find(
        (reg) => reg.name === modName && reg.invokedCount > 0,
      );
      if (invokedDynamic) {
        dynamicallyLoadedModules.add(modName);
        const DynamicLoadedStub = () =>
          harness.hooksReact.createElement('div', { 'data-dynamic-loaded': modName });
        const stubExports = {
          __esModule: true,
          default: DynamicLoadedStub,
          [modName]: DynamicLoadedStub,
        };
        // Node 22 ESM-CJS interop reads exports from the pre-created require.cache entry
        // rather than Module._load's return value, so update it in place.
        const resolvedFile = path.resolve(settingsComponentsDir, `${modName}.tsx`);
        const cached = require.cache[request] ?? require.cache[resolvedFile];
        if (cached) {
          cached.exports = stubExports;
          cached.loaded = true;
        } else {
          const fakeModule = new (Module as any)(resolvedFile);
          fakeModule.filename = resolvedFile;
          fakeModule.loaded = true;
          fakeModule.exports = stubExports;
          require.cache[resolvedFile] = fakeModule;
        }
        return stubExports;
      }
      loadedSettingsModules.add(modName);
    }

    if (request === 'react') return harness.hooksReact;
    if (request === 'react/jsx-runtime') return harness.jsxRuntime;
    if (request === 'use-intl') return { useTranslations: () => stableT, useLocale: () => 'en' };
    if (request === 'next/link') return StubDiv;
    if (request === 'next/navigation') {
      return {
        useRouter: () => ({
          push: () => {},
          replace: (url: string) => {
            const qIdx = url.indexOf('?');
            activeSearch = qIdx >= 0 ? url.slice(qIdx + 1) : '';
          },
        }),
        useSearchParams: () => new URLSearchParams(activeSearch),
      };
    }
    if (request === 'next/dynamic') {
      return {
        __esModule: true,
        default: (
          loader: () => Promise<unknown>,
          dynOpts?: { ssr?: boolean; loading?: () => any },
        ) => {
          const match = String(loader).match(/@\/components\/settings\/([A-Za-z0-9_-]+)/);
          const name = match ? match[1] : `dynamic-${dynamicRegistrations.length}`;
          const entry = {
            id: dynamicRegistrations.length,
            name,
            loader,
            ssr: dynOpts?.ssr,
            loading: dynOpts?.loading,
            hasLoading: typeof dynOpts?.loading === 'function',
            invokedCount: 0,
          };
          dynamicRegistrations.push(entry);
          return function DynamicStubWrapper() {
            entry.invokedCount += 1;
            const loadPromise = Promise.resolve(loader()).then((resolved) => {
              // Unwrap CJS-ESM default envelopes (Node 22/26 interop can nest default exports).
              let component: unknown = resolved;
              while (component && typeof component === 'object' && 'default' in component) {
                component = (component as { default: unknown }).default;
              }
              const describe = (val: unknown) => {
                if (val === null) return 'null';
                if (typeof val !== 'object') return typeof val;
                return `object{${Reflect.ownKeys(val).map(String).join(',')}}`;
              };
              assert.equal(
                typeof component,
                'function',
                `Dynamic loader for ${entry.name} must resolve to a valid component (resolved=${describe(resolved)}, unwrapped=${describe(component)})`,
              );
              return component;
            });
            pendingDynamicLoads.push(loadPromise);
            if (typeof entry.loading === 'function') {
              return harness.hooksReact.createElement(
                'div',
                { 'data-dynamic-mounted': entry.name },
                entry.loading(),
              );
            }
            return harness.hooksReact.createElement('div', { 'data-dynamic-mounted': entry.name });
          };
        },
      };
    }
    if (request === 'lucide-react') return new Proxy({}, { get: () => Icon });
    if (request === 'react-hot-toast')
      return { __esModule: true, default: toastFn, toast: toastFn };
    if (request === 'axios') {
      return {
        __esModule: true,
        default: { isCancel: () => false, isAxiosError: () => false },
        isCancel: () => false,
        isAxiosError: () => false,
      };
    }
    if (request === '@/components/ui/tabs') return { Tabs, TabsContent };
    if (request === '@/components/ui/button') return { Button: StubDiv };
    if (request === '@/components/layout/Ltr') {
      return {
        Ltr: ({ children }: any) => harness.hooksReact.createElement('span', null, children),
      };
    }
    if (request === '@/components/TimeZoneSelect') return { TimeZoneSelect: () => null };
    if (request === '@/components/CurrencySelect') return { CurrencySelect: () => null };
    if (request === '@/components/onboarding/OnboardingReplayCard') {
      return {
        OnboardingReplayCard: () =>
          harness.hooksReact.createElement('div', { 'data-setting-section': 'getting-started' }),
      };
    }
    if (request === '@/lib/printer/logo-processor') {
      return {
        getThermalPreviewDataUrl: () => null,
        processReceiptLogoFile: async () => ({}),
      };
    }
    if (request === '@/store/auth') return { useAuthStore: useAuthStoreMock };
    if (request === '@/store/pos-settings') {
      return {
        usePosSettingsStore: usePosSettingsStoreMock,
        resolveSavedTablesRequired: () => false,
        applyServiceModelChange: (prev: any) => prev,
      };
    }
    if (request === '@/store/cloud-attention') {
      const attention = {
        tenantId: 1,
        emailNeedsAttention: false,
        deletionNeedsAttention: false,
        syncAccount: () => {},
        syncCloudStatus: () => {},
      };
      return {
        ACTIONABLE_CLOUD_DELETION_STATUSES: ['pending', 'processing', 'failed'],
        notifyCloudAccountStatusChanged: () => {},
        useCloudAttentionStore: (sel?: (s: any) => any) =>
          typeof sel === 'function' ? sel(attention) : attention,
      };
    }
    if (request === '@/hooks/usePrinter') {
      return { usePrinterStore: () => ({ printMethod: 'escpos', setPrintMethod: () => {} }) };
    }
    if (request === '@/hooks/use-confirm') {
      return { useConfirm: () => ({ confirm: async () => true, ConfirmDialog: null }) };
    }
    if (request === '@/lib/api') {
      return {
        __esModule: true,
        default: {
          get: async () => ({ data: {} }),
          post: async () => ({ data: {} }),
          put: async () => ({ data: {} }),
          delete: async () => ({ data: {} }),
        },
      };
    }
    return originalLoad.apply(this, [request, parent, isMain]);
  };

  const settingsPagePath = path.resolve(ROOT, 'frontend/src/app/(dashboard)/settings/page.tsx');
  delete require.cache[settingsPagePath];
  const SettingsPage = require(settingsPagePath).default;

  return {
    SettingsPage,
    loadedSettingsModules,
    dynamicallyLoadedModules,
    dynamicRegistrations,
    flushDynamicLoads: async () => {
      const batch = pendingDynamicLoads.splice(0);
      await Promise.all(batch);
    },
  };
}

async function testLazyLoadingContract() {
  // Default /settings must eagerly render Store Details without loading non-default tab or dialog
  // chunks, including the force-mounted printers tab until visited.
  await withMockEnv(async () => {
    const { fakeWindow, fakeDocument } = createBaseDomEnv();
    (globalThis as any).window = fakeWindow;
    (globalThis as any).document = fakeDocument;

    const harness = createStatefulHarness();
    const ctx = createSettingsPageMockContext({ initialSearch: '', harness });

    assert.ok(
      ctx.dynamicRegistrations.length >= 25,
      `Expected SettingsPage to register lazy dynamic chunks, got ${ctx.dynamicRegistrations.length}`,
    );
    for (const reg of ctx.dynamicRegistrations) {
      assert.equal(
        reg.ssr,
        false,
        `Every Settings next/dynamic chunk must specify ssr: false for static desktop export (${reg.name})`,
      );
    }
    const whatsappReg = ctx.dynamicRegistrations.find((r) => r.name === 'WhatsAppEnableCard');
    assert.equal(
      typeof whatsappReg?.loading,
      'function',
      'WhatsAppEnableCard lazy tab chunk must supply a loading component',
    );
    const loadingMarkup = renderToStaticMarkup(whatsappReg!.loading!());
    assert.ok(
      loadingMarkup.includes('data-settings-tab-skeleton="true"'),
      'Lazy Settings tab loading callback must render SettingsTabSkeleton marker',
    );

    const initialTree = harness.render(ctx.SettingsPage, {});
    const storeSectionEls = collectElements(
      initialTree,
      (el) => el.props?.['data-setting-section'] === 'store-details',
    );
    await ctx.flushDynamicLoads();

    assert.ok(
      storeSectionEls.length >= 1,
      'Opening default /settings (store tab) must eagerly render GeneralSettingsTab store-details section',
    );
    assert.equal(
      ctx.dynamicRegistrations.filter((r) => r.invokedCount > 0).length,
      0,
      'Opening default /settings must invoke zero non-default tab or dialog dynamic loaders (including PrintersSettingsTab despite forceMount)',
    );

    const forbiddenEagerModules = [
      'AboutSettingsTab',
      'AccountSettingsTab',
      'AiSettingsTab',
      'AppearanceSettingsTab',
      'CountersSettingsTab',
      'CurrencyResetDialog',
      'CustomersSettingsTab',
      'DatabaseSettingsTab',
      'DemoSettingsTab',
      'DiscountsSettingsTab',
      'HealthCheckDialog',
      'InitializeDatabaseDialog',
      'IntegrationsSettingsTab',
      'InvoiceDesigner',
      'KdsSettingsTab',
      'KitchenStationsSettingsTab',
      'LoyaltySettingsTab',
      'MasterPinPrompt',
      'MobileAccessSettingsTab',
      'OnlineOrderingSettingsTab',
      'PaymentMethodsSettings',
      'PosWorkflowSettingsTab',
      'PrintersSettingsTab',
      'PrivacySettingsTab',
      'QrMenuSettingsTab',
      'ServerAppSettingsTab',
      'SoundsSettingsTab',
      'TaxConfigurationPanel',
      'UpdatesSettingsTab',
      'WhatsAppEnableCard',
    ];
    for (const modName of forbiddenEagerModules) {
      assert.equal(
        ctx.loadedSettingsModules.has(modName),
        false,
        `${modName} must not be eagerly or transitively loaded when opening default /settings`,
      );
    }

    // Click Updates nav item: invokes only UpdatesSettingsTab, not PrintersSettingsTab
    const updatesNavBtn = collectElements(
      initialTree,
      (el) => el.type === 'button' && el.props?.['data-tour'] === 'settings-tab-updates',
    )[0];
    assert.ok(updatesNavBtn, 'Updates settings nav button rendered');
    updatesNavBtn.props.onClick();

    const updatesTree = harness.render(ctx.SettingsPage, {});
    const mountedOnUpdates = collectElements(updatesTree, (el) =>
      Boolean(el.props?.['data-dynamic-mounted']),
    ).map((el) => el.props['data-dynamic-mounted']);
    await ctx.flushDynamicLoads();
    assert.deepEqual(
      mountedOnUpdates,
      ['UpdatesSettingsTab'],
      'Switching to updates tab invokes only UpdatesSettingsTab loader',
    );
    assert.ok(
      ctx.dynamicallyLoadedModules.has('UpdatesSettingsTab'),
      'UpdatesSettingsTab dynamic loader executed its import',
    );
    assert.equal(
      ctx.dynamicallyLoadedModules.has('PrintersSettingsTab'),
      false,
      'PrintersSettingsTab remains unloaded while visiting unrelated tabs',
    );

    // Click Printers nav item: invokes PrintersSettingsTab loader and mounts it visible
    const printersNavBtn = collectElements(
      updatesTree,
      (el) => el.type === 'button' && el.props?.['data-tour'] === 'settings-tab-receipts-printers',
    )[0];
    assert.ok(printersNavBtn, 'Printers settings nav button rendered');
    printersNavBtn.props.onClick();

    const printersTree = harness.render(ctx.SettingsPage, {});
    const printersContent = collectElements(
      printersTree,
      (el) => el.props?.['data-tab-value'] === 'receipts-printers',
    )[0];
    assert.ok(printersContent, 'receipts-printers TabsContent rendered');
    assert.equal(printersContent.props['data-hidden'], 'false');
    const mountedOnPrinters = collectElements(printersTree, (el) =>
      Boolean(el.props?.['data-dynamic-mounted']),
    ).map((el) => el.props['data-dynamic-mounted']);
    await ctx.flushDynamicLoads();
    assert.deepEqual(
      mountedOnPrinters,
      ['PrintersSettingsTab'],
      'Activating receipts-printers invokes PrintersSettingsTab and unmounts UpdatesSettingsTab',
    );
    assert.ok(
      ctx.dynamicallyLoadedModules.has('PrintersSettingsTab'),
      'PrintersSettingsTab dynamic loader executed its import',
    );

    // Switch back to store: PrintersSettingsTab stays mounted inside hidden TabsContent
    const storeNavBtn = collectElements(
      printersTree,
      (el) => el.type === 'button' && el.props?.['data-tour'] === 'settings-tab-store',
    )[0];
    assert.ok(storeNavBtn, 'Store settings nav button rendered');
    storeNavBtn.props.onClick();

    const backToStoreTree = harness.render(ctx.SettingsPage, {});
    const hiddenPrintersContent = collectElements(
      backToStoreTree,
      (el) => el.props?.['data-tab-value'] === 'receipts-printers',
    )[0];
    assert.equal(
      hiddenPrintersContent?.props?.['data-hidden'],
      'true',
      'Switching away hides receipts-printers TabsContent',
    );
    const preservedPrinters = collectElements(
      hiddenPrintersContent,
      (el) => el.props?.['data-dynamic-mounted'] === 'PrintersSettingsTab',
    );
    await ctx.flushDynamicLoads();
    assert.equal(
      preservedPrinters.length,
      1,
      'PrintersSettingsTab remains mounted across tab switches after first visit',
    );

    harness.cleanupAll();
  });

  // Deep link ?tab=receipts-printers loads PrintersSettingsTab on initial render
  await withMockEnv(async () => {
    const { fakeWindow, fakeDocument } = createBaseDomEnv();
    (globalThis as any).window = fakeWindow;
    (globalThis as any).document = fakeDocument;

    const harness = createStatefulHarness();
    const ctx = createSettingsPageMockContext({ initialSearch: 'tab=receipts-printers', harness });
    const tree = harness.render(ctx.SettingsPage, {});
    const mounted = collectElements(tree, (el) => Boolean(el.props?.['data-dynamic-mounted'])).map(
      (el) => el.props['data-dynamic-mounted'],
    );
    await ctx.flushDynamicLoads();
    assert.deepEqual(
      mounted,
      ['PrintersSettingsTab'],
      'Deep-linking ?tab=receipts-printers invokes PrintersSettingsTab on mount',
    );
    harness.cleanupAll();
  });
}

async function testExtractedTabsRenderCatalogAnchors() {
  // Independent oracle: SETTINGS_SEARCH_CATALOG in frontend/src/lib/settings-search.ts.
  // Renders each extracted tab component and asserts every catalog anchor for those tabs
  // is present in the rendered DOM/HTML markup.
  const extractedTabs: SettingsTabValue[] = [
    'about',
    'account',
    'appearance',
    'discounts',
    'kds',
    'kitchen-stations',
    'loyalty',
    'mobile-access',
    'pos',
    'privacy',
    'server-app',
    'updates',
    'whatsapp',
  ];

  await withMockEnv(async () => {
    const { fakeWindow, fakeDocument } = createBaseDomEnv();
    fakeWindow.electronAPI = {
      getAppInfo: async () => ({ version: '1.0.0' }),
      getUpdateStatus: async () => ({ status: 'up-to-date' }),
      onUpdateStatus: () => () => {},
      getBetaChannel: async () => ({ supported: true, enabled: false }),
      getAutoUpdateCheck: async () => ({ supported: true, enabled: true }),
    };
    (globalThis as any).window = fakeWindow;
    (globalThis as any).document = fakeDocument;

    const harness = createStatefulHarness();
    const Icon = () => null;
    const PassThrough = ({ children }: any) =>
      harness.hooksReact.createElement('div', null, children);
    const toastFn = Object.assign(() => {}, { success: () => {}, error: () => {} });
    const stableT = (key: string) => key;

    const themeState = {
      mode: 'dark' as const,
      setMode: () => {},
      markUserSelected: () => {},
    };
    const useThemeModeMock: any = (sel?: (s: any) => any) =>
      typeof sel === 'function' ? sel(themeState) : themeState;
    useThemeModeMock.getState = () => themeState;

    const posState = {
      showProductImages: true,
      customerMandatory: false,
      enforcePhoneLength: false,
      autoLockMinutes: 5,
      whatsappEnabled: false,
      setShowProductImages: () => {},
      setCustomerMandatory: () => {},
      setEnforcePhoneLength: () => {},
      setAutoLockMinutes: () => {},
      setWhatsappEnabled: () => {},
    };
    const chargesState = {
      charges: [],
      loading: false,
      loaded: true,
      load: async () => {},
      create: async () => {},
      update: async () => {},
      remove: async () => {},
    };
    const authState = {
      currentTenant: {
        id: 1,
        business_name: 'Test Cafe',
        country: 'US',
        currency: 'USD',
        role: 'owner',
        permission_ids: ['settings.manage'],
      },
      user: { id: 'u-1', role: 'owner', name: 'Owner', email: 'owner@cafe.test' },
    };

    installFrontendResolveHook();
    Module._load = function (request: string, parent: any, isMain: boolean) {
      if (request === 'react') return RealReact;
      if (request === 'react/jsx-runtime') return RealJsxRuntime;
      if (request === 'use-intl') return { useTranslations: () => stableT, useLocale: () => 'en' };
      if (request === 'lucide-react') return new Proxy({}, { get: () => Icon });
      if (request === 'react-hot-toast')
        return { __esModule: true, default: toastFn, toast: toastFn };
      if (request === 'next/link') return PassThrough;
      if (request === 'axios') {
        return {
          __esModule: true,
          default: { isCancel: () => false, isAxiosError: () => false },
          isCancel: () => false,
          isAxiosError: () => false,
        };
      }
      if (request === '@/store/theme') return { useThemeMode: useThemeModeMock };
      if (request === '@/store/pos-settings') {
        return {
          usePosSettingsStore: (sel?: (s: any) => any) =>
            typeof sel === 'function' ? sel(posState) : posState,
          normalizeAutoLockMinutesValue: (v: unknown) => Number(v) || 0,
        };
      }
      if (request === '@/store/charges') {
        return {
          useChargesStore: (sel?: (s: any) => any) =>
            typeof sel === 'function' ? sel(chargesState) : chargesState,
        };
      }
      if (request === '@/store/auth') {
        return {
          useAuthStore: (sel?: (s: any) => any) =>
            typeof sel === 'function' ? sel(authState) : authState,
        };
      }
      if (request === '@/store/offline-mode') {
        const offlineState = {
          enabled: false,
          hydrated: true,
          loading: false,
          setEnabled: () => {},
          load: async () => {},
        };
        return {
          useOfflineModeStore: (sel?: (s: any) => any) =>
            typeof sel === 'function' ? sel(offlineState) : offlineState,
        };
      }
      if (request === '@/store/connect') {
        const connectState = {
          status: null,
          stale: false,
          setStatus: () => {},
          refresh: async () => {},
        };
        return {
          useConnectStore: (sel?: (s: any) => any) =>
            typeof sel === 'function' ? sel(connectState) : connectState,
          isPairingActive: () => false,
        };
      }
      if (request === '@/components/ui/input') {
        return { Input: (props: any) => RealReact.createElement('input', props) };
      }
      if (request === '@/components/ui/label') {
        return {
          Label: ({ children, ...rest }: any) => RealReact.createElement('label', rest, children),
        };
      }
      if (request === '@/components/settings/MasterPinPrompt') {
        return { MasterPinPrompt: () => null };
      }
      if (request === '@/hooks/useOrdersLayout') {
        return { useOrdersLayoutPreference: () => ({ layout: 'split', save: async () => {} }) };
      }
      if (request === '@/hooks/usePosSort') {
        return {
          usePosSortPreference: () => ({
            categorySort: 'saved',
            itemSort: 'saved',
            save: async () => {},
          }),
        };
      }
      if (request === '@/hooks/useFormatDate') {
        return {
          useFormatDate: () => ({
            formatDate: (v: string) => v,
            formatTime: (v: string) => v,
            formatDateTime: (v: string) => v,
          }),
        };
      }
      if (request === '@/hooks/useFormatCurrency') {
        return { useFormatCurrency: () => (v: number) => `$${v}` };
      }
      if (request === '@/hooks/use-confirm') {
        return { useConfirm: () => ({ confirm: async () => true, ConfirmDialog: null }) };
      }
      if (request === '@/hooks/useUpdateStatus') {
        return {
          useUpdateStatus: () => ({
            updateStatus: { status: 'up-to-date' },
            appVersion: '1.0.0',
            isElectron: true,
            checkForUpdates: () => {},
            downloadUpdate: async () => ({ success: true }),
          }),
        };
      }
      if (request === '@/hooks/useAutoUpdateCheck') {
        return {
          useAutoUpdateCheck: () => ({
            supported: true,
            enabled: true,
            busy: false,
            setEnabled: async () => true,
          }),
        };
      }
      if (request === '@/components/layout/AccentTheme') {
        return { AccentThemePicker: () => null };
      }
      if (request === '@/components/layout/Ltr') {
        return { Ltr: ({ children }: any) => RealReact.createElement('span', null, children) };
      }
      if (request === '@/components/ui/tooltip') {
        return {
          Tooltip: PassThrough,
          TooltipContent: PassThrough,
          TooltipProvider: PassThrough,
          TooltipTrigger: PassThrough,
        };
      }
      if (request === '@/components/ui/dialog') {
        return {
          Dialog: ({ open, children }: any) =>
            open ? RealReact.createElement('div', null, children) : null,
          DialogContent: PassThrough,
          DialogDescription: PassThrough,
          DialogFooter: PassThrough,
          DialogHeader: PassThrough,
          DialogTitle: PassThrough,
        };
      }
      if (request === '@/components/ui/button') {
        return {
          Button: ({ children, ...rest }: any) => RealReact.createElement('button', rest, children),
        };
      }
      if (request === '@/components/removal/ArchivedButton') {
        return { ArchivedButton: () => null };
      }
      if (request === '@/components/removal/RemovalDialog') {
        return { RemovalDialog: () => null };
      }
      if (request === '@/components/support/SupportFloCafe') {
        return { SupportFloCafeCard: () => null };
      }
      if (request === '@/components/settings/ConnectPairingPrompt') {
        return { ConnectPairingPrompt: () => null };
      }
      if (request === '@/components/settings/coupons/CouponsCard') {
        return { CouponsCard: () => null };
      }
      if (request === '@/lib/api') {
        return {
          __esModule: true,
          default: {
            get: async () => ({ data: {} }),
            post: async () => ({ data: {} }),
            put: async () => ({ data: {} }),
            delete: async () => ({ data: {} }),
          },
        };
      }
      return originalLoad.apply(this, [request, parent, isMain]);
    };

    const loadComponent = (relPath: string, exportName: string) => {
      const fullPath = path.resolve(ROOT, 'frontend/src/components/settings', relPath);
      delete require.cache[fullPath];
      const mod = require(fullPath);
      return mod[exportName] ?? mod.default;
    };

    const AboutSettingsTab = loadComponent('AboutSettingsTab.tsx', 'AboutSettingsTab');
    const AccountSettingsTab = loadComponent('AccountSettingsTab.tsx', 'AccountSettingsTab');
    const AppearanceSettingsTab = loadComponent(
      'AppearanceSettingsTab.tsx',
      'AppearanceSettingsTab',
    );
    const DiscountsSettingsTab = loadComponent('DiscountsSettingsTab.tsx', 'DiscountsSettingsTab');
    const KdsSettingsTab = loadComponent('KdsSettingsTab.tsx', 'KdsSettingsTab');
    const KitchenStationsSettingsTab = loadComponent(
      'KitchenStationsSettingsTab.tsx',
      'KitchenStationsSettingsTab',
    );
    const LoyaltySettingsTab = loadComponent('LoyaltySettingsTab.tsx', 'LoyaltySettingsTab');
    const MobileAccessSettingsTab = loadComponent(
      'MobileAccessSettingsTab.tsx',
      'MobileAccessSettingsTab',
    );
    const PosWorkflowSettingsTab = loadComponent(
      'PosWorkflowSettingsTab.tsx',
      'PosWorkflowSettingsTab',
    );
    const PrivacySettingsTab = loadComponent('PrivacySettingsTab.tsx', 'PrivacySettingsTab');
    const ServerAppSettingsTab = loadComponent('ServerAppSettingsTab.tsx', 'ServerAppSettingsTab');
    const UpdatesSettingsTab = loadComponent('UpdatesSettingsTab.tsx', 'UpdatesSettingsTab');
    const WhatsAppEnableCard = loadComponent('WhatsAppEnableCard.tsx', 'WhatsAppEnableCard');

    const renderedMarkupByTab: Record<string, string> = {
      about: renderToStaticMarkup(
        RealReact.createElement(AboutSettingsTab, { moreApps: [], moreAppsLoading: false }),
      ),
      account: renderToStaticMarkup(
        RealReact.createElement(AccountSettingsTab, {
          userName: 'Owner',
          userEmail: 'owner@cafe.test',
          tenantRole: 'owner',
          isOwner: true,
          cloudAccount: { email: 'owner@cafe.test', cloud_account_available: true, verified: true },
          cloudAccountAvailable: true,
          cloudAccountLoadFailed: false,
          cloudAccountBusy: false,
          cloudDeletionPending: false,
          cloudDeletionStatus: '',
          cloudStatusDeletionStatus: '',
          onRetryFetchCloudAccount: () => {},
          onSendVerificationEmail: async () => {},
          onUpdateCloudAccountPreference: async () => {},
        }),
      ),
      appearance: renderToStaticMarkup(
        RealReact.createElement(AppearanceSettingsTab, { isAdmin: true, tenantId: 1 }),
      ),
      discounts: renderToStaticMarkup(
        RealReact.createElement(DiscountsSettingsTab, {
          isAdmin: true,
          discountMode: 'both',
          discountMaxPct: 25,
          discountMaxAmount: 100,
          discountRequiresApproval: false,
          onChangeDiscountMode: () => {},
          onChangeDiscountMaxPct: () => {},
          onChangeDiscountMaxAmount: () => {},
          onChangeDiscountRequiresApproval: () => {},
        }),
      ),
      kds: renderToStaticMarkup(
        RealReact.createElement(KdsSettingsTab, {
          isAdmin: true,
          canManageKdsView: true,
          kdsEnabledSetting: true,
          kotPrintingEnabledSetting: true,
          requireKitchenDeliveredSetting: false,
          kdsInfo: null,
          kdsInfoLoading: false,
          onSaveKdsEnabled: async () => {},
          onSaveRequireKitchenDelivered: async () => {},
          onRefreshKdsInfo: () => {},
        }),
      ),
      'kitchen-stations': renderToStaticMarkup(
        RealReact.createElement(KitchenStationsSettingsTab, {
          canManageKitchenStations: true,
          stations: [],
          stationCategories: [],
          stationStaff: [],
          stationUsersByStation: {},
          setStationUsersByStation: () => {},
          hwPrinters: [],
          kdsEnabledSetting: true,
          kdsSettingTenantId: 1,
          currentTenantId: 1,
          onFetchStations: async () => true,
          onFetchStationUsers: async () => {},
        }),
      ),
      loyalty: renderToStaticMarkup(
        RealReact.createElement(LoyaltySettingsTab, {
          isAdmin: true,
          canManageCatalog: true,
          loyaltyEnabled: true,
          globalCashbackPercent: '5',
          globalRateCandidates: 0,
          applyingGlobalRate: false,
          onChangeLoyaltyEnabled: () => {},
          onChangeGlobalCashbackPercent: () => {},
          onApplyGlobalRateToProducts: () => {},
        }),
      ),
      'mobile-access': renderToStaticMarkup(
        RealReact.createElement(MobileAccessSettingsTab, {
          canManageMobileAccess: true,
          canChangeSettings: true,
          revflo: null,
        }),
      ),
      pos: renderToStaticMarkup(
        RealReact.createElement(PosWorkflowSettingsTab, {
          isAdmin: true,
          canManageRefundPolicy: true,
          scheduledOrdersEnabled: false,
          savingScheduledOrdersEnabled: false,
          onSaveScheduledOrdersEnabled: async () => {},
          refundManagerEnabled: false,
          refundManagerWindow: '1h',
          refundPolicyHydrated: true,
          savingRefundPolicy: false,
          onSaveRefundManagerEnabled: async () => {},
          onSaveRefundManagerWindow: async () => {},
          posInfo: null,
          posInfoLoading: false,
          onRefreshPosInfo: () => {},
        }),
      ),
      privacy: renderToStaticMarkup(
        RealReact.createElement(PrivacySettingsTab, {
          isAdmin: true,
          isOwner: true,
          canManageOfflineMode: true,
          analyticsLevel: 'off',
          savingAnalytics: false,
          onSaveAnalyticsLevel: async () => {},
          cloudServices: {
            cloudStatus: {
              cloud_registration_status: 'unregistered',
              cloud_services_disabled_by_user: false,
              cloud_connected: false,
              cloud_last_heartbeat: null,
              cloud_last_error: null,
              cloud_deletion_status: '',
            },
            cloudServicesStopped: false,
            cloudSettings: { cloud_sync_enabled: false, cloud_last_sync: null },
            registeringCloud: false,
            onRegisterCloud: () => {},
            onToggleCloudSync: () => {},
          },
          diagnosticsConsent: false,
          savingDiagnosticsConsent: false,
          onSaveDiagnosticsConsent: async () => {},
          cloudAccount: null,
          cloudStatusDeletionStatus: '',
          cloudDeletionFinal: false,
          cloudDeletionNeedsAction: false,
          cloudDeletionCanCancel: false,
          refreshingDeletionStatus: false,
          onStopAllCloudServices: async () => {},
          onRequestDeleteCloudData: () => {},
          onRefreshDeletionStatus: async () => {},
          onRequestCancelCloudDeletion: () => {},
        }),
      ),
      'server-app': renderToStaticMarkup(
        RealReact.createElement(ServerAppSettingsTab, {
          isAdmin: true,
          serverAppEnabledSetting: true,
          savingServerAppEnabled: false,
          serverAppBillPrintingEnabledSetting: false,
          savingServerAppBillPrintingEnabled: false,
          serverAppInfo: null,
          serverAppInfoLoading: false,
          onSaveServerAppEnabled: async () => {},
          onSaveServerAppBillPrintingEnabled: async () => {},
          onRefreshServerAppInfo: () => {},
        }),
      ),
      updates: renderToStaticMarkup(RealReact.createElement(UpdatesSettingsTab, { isAdmin: true })),
      whatsapp: renderToStaticMarkup(
        RealReact.createElement(WhatsAppEnableCard, { canManage: true }),
      ),
    };

    // SecureNetworkCard renders its section anchor after its initial status fetch settles;
    // exercise it with the stateful harness so server-app's secure-network anchor is verified live.
    const prevLoad = Module._load;
    Module._load = function (request: string, parent: any, isMain: boolean) {
      if (request === 'react') return harness.hooksReact;
      if (request === 'react/jsx-runtime') return harness.jsxRuntime;
      if (request === '@/lib/api') {
        return {
          __esModule: true,
          default: {
            get: async () => {
              throw new Error('offline');
            },
          },
        };
      }
      return prevLoad.apply(this, [request, parent, isMain]);
    };
    const secureNetworkPath = path.resolve(
      ROOT,
      'frontend/src/components/settings/SecureNetworkCard.tsx',
    );
    delete require.cache[secureNetworkPath];
    const { SecureNetworkCard } = require(secureNetworkPath);
    harness.render(SecureNetworkCard, { canManage: true });
    await flushMicrotasks();
    const secureNetworkTree = harness.render(SecureNetworkCard, { canManage: true });
    renderedMarkupByTab['server-app'] += renderToStaticMarkup(secureNetworkTree);
    harness.cleanupAll();

    for (const tab of extractedTabs) {
      const markup = renderedMarkupByTab[tab];
      const renderedIds = new Set(
        Array.from(markup.matchAll(/data-setting-section="([^"]+)"/g), (m) => m[1]),
      );
      const expectedEntries = SETTINGS_SEARCH_CATALOG.filter((entry) => entry.tab === tab);
      assert.ok(expectedEntries.length > 0, `Catalog must declare entries for tab "${tab}"`);
      for (const entry of expectedEntries) {
        assert.ok(
          renderedIds.has(entry.id),
          `Rendered markup for extracted tab "${tab}" must include [data-setting-section="${entry.id}"]; found: ${[...renderedIds].join(', ')}`,
        );
      }
    }
  });
}

async function testSearchHighlightWaitsForLazyChunkLoad() {
  // Search highlighting must keep waiting while SettingsTabSkeleton is mounted so slow lazy chunks
  // neither time out nor fall back prematurely before primary anchors mount.
  await withMockEnv(async () => {
    const timers = new Map<number, () => void>();
    let nextTimerId = 1;
    const makeFakeEl = (id: string, hiddenAncestor = false) => {
      const classes = new Set<string>();
      const attrs = new Map<string, string>();
      let scrolled = false;
      return {
        id,
        classList: {
          add: (...names: string[]) => names.forEach((n) => classes.add(n)),
          remove: (...names: string[]) => names.forEach((n) => classes.delete(n)),
        },
        setAttribute: (k: string, v: string) => attrs.set(k, v),
        removeAttribute: (k: string) => attrs.delete(k),
        getAttribute: (k: string) => attrs.get(k) ?? null,
        scrollIntoView: () => {
          scrolled = true;
        },
        closest: (selector: string) => (selector === '[hidden]' && hiddenAncestor ? {} : null),
        isHighlighted: () => attrs.get('data-setting-highlighted') === 'true' && scrolled,
      };
    };

    const activeSkeleton = makeFakeEl('skeleton', false);
    const hiddenSkeleton = makeFakeEl('hidden-skeleton', true);
    const fallbackEl = makeFakeEl('software-updates');
    const primaryEl = makeFakeEl('beta-channel');

    let activeSkeletonMounted = true;
    let hiddenSkeletonMounted = false;
    let fallbackMounted = false;
    let primaryMounted = false;

    const { fakeWindow, fakeDocument } = createBaseDomEnv();
    fakeWindow.setTimeout = (cb: () => void) => {
      const id = nextTimerId++;
      timers.set(id, cb);
      return id;
    };
    fakeWindow.clearTimeout = (id: number) => {
      timers.delete(id);
    };
    fakeWindow.requestAnimationFrame = (cb: () => void) => {
      const id = nextTimerId++;
      timers.set(id, cb);
      return id;
    };
    fakeWindow.cancelAnimationFrame = (id: number) => {
      timers.delete(id);
    };
    fakeDocument.querySelectorAll = (selector: string) => {
      if (selector === '[data-settings-tab-skeleton="true"]') {
        const list = [];
        if (hiddenSkeletonMounted) list.push(hiddenSkeleton);
        if (activeSkeletonMounted) list.push(activeSkeleton);
        return list;
      }
      return [];
    };
    fakeDocument.querySelector = (selector: string) => {
      if (selector === '[data-setting-section="beta-channel"]') {
        return primaryMounted ? primaryEl : null;
      }
      if (selector === '[data-setting-section="software-updates"]') {
        return fallbackMounted ? fallbackEl : null;
      }
      return null;
    };

    const runOneTick = () => {
      const entries = [...timers.entries()];
      timers.clear();
      for (const [, cb] of entries) cb();
    };

    (globalThis as any).window = fakeWindow;
    (globalThis as any).document = fakeDocument;

    const harness = createStatefulHarness();
    const ctx = createSettingsPageMockContext({ initialSearch: '', harness });

    // Confirm real SettingsTabSkeleton emits the data-settings-tab-skeleton marker and localized label
    const skeletonPath = path.resolve(
      ROOT,
      'frontend/src/components/settings/SettingsTabSkeleton.tsx',
    );
    delete require.cache[skeletonPath];
    const { SettingsTabSkeleton } = require(skeletonPath);
    const skeletonMarkup = renderToStaticMarkup(RealReact.createElement(SettingsTabSkeleton));
    assert.ok(
      skeletonMarkup.includes('data-settings-tab-skeleton="true"'),
      'SettingsTabSkeleton must emit data-settings-tab-skeleton="true"',
    );
    assert.ok(
      skeletonMarkup.includes('aria-label="loading"'),
      'SettingsTabSkeleton must localize aria-label via common.loading translation key',
    );
    const customLabelMarkup = renderToStaticMarkup(
      RealReact.createElement(SettingsTabSkeleton, { label: 'Custom loading label' }),
    );
    assert.ok(
      customLabelMarkup.includes('aria-label="Custom loading label"'),
      'SettingsTabSkeleton must honor an explicit label override',
    );

    // Type "beta channel" in settings search and select result
    const tree1 = harness.render(ctx.SettingsPage, {});
    const searchInput = collectElements(
      tree1,
      (el) => el.type === 'input' && el.props?.role === 'combobox',
    )[0];
    assert.ok(searchInput, 'Settings search input rendered');
    searchInput.props.onChange({ target: { value: 'beta channel' } });

    const tree2 = harness.render(ctx.SettingsPage, {});
    const betaOption = collectElements(
      tree2,
      (el) => el.type === 'button' && el.props?.id === 'settings-search-option-beta-channel',
    )[0];
    assert.ok(betaOption, 'Beta channel search option rendered');
    betaOption.props.onClick();

    // Render on updates tab while chunk skeleton stays mounted for 130 ticks (6500ms > 6000ms)
    harness.render(ctx.SettingsPage, {});
    await ctx.flushDynamicLoads();
    for (let i = 0; i < 130; i++) {
      assert.ok(timers.size > 0, `Highlight poller must stay active during chunk load tick ${i}`);
      runOneTick();
    }
    assert.equal(fallbackEl.isHighlighted(), false, 'Must not highlight while skeleton is active');
    assert.equal(primaryEl.isHighlighted(), false, 'Primary not yet mounted');

    // Chunk finishes loading (skeleton unmounts, hidden printers skeleton remains in DOM):
    // software-updates mounts immediately while beta-channel waits 2 ticks for async isElectron.
    activeSkeletonMounted = false;
    hiddenSkeletonMounted = true;
    fallbackMounted = true;
    primaryMounted = false;

    runOneTick();
    runOneTick();
    assert.equal(
      fallbackEl.isHighlighted(),
      false,
      'Must preserve post-mount primary grace window instead of immediately falling back to software-updates',
    );

    // Primary section mounts on tick 3 (within post-mount grace window)
    primaryMounted = true;
    runOneTick();
    assert.equal(
      primaryEl.isHighlighted(),
      true,
      'Primary beta-channel section must be highlighted once mounted after lazy chunk load',
    );
    assert.equal(
      fallbackEl.isHighlighted(),
      false,
      'Fallback software-updates must not be highlighted when primary mounts within post-mount grace window',
    );

    // Selecting a search result and manually switching away must cancel the pending highlight.
    // Flush the previous highlight's 2000ms cleanup timer first so only new timers are observed.
    runOneTick();
    assert.equal(timers.size, 0, 'No pending timers before testing manual tab switch cancellation');
    activeSkeletonMounted = true;
    primaryMounted = false;
    fallbackMounted = false;
    const treeAfterHighlight = harness.render(ctx.SettingsPage, {});
    const searchInput2 = collectElements(
      treeAfterHighlight,
      (el) => el.type === 'input' && el.props?.role === 'combobox',
    )[0];
    searchInput2.props.onChange({ target: { value: 'beta channel' } });
    const treeSearch2 = harness.render(ctx.SettingsPage, {});
    const betaOption2 = collectElements(
      treeSearch2,
      (el) => el.type === 'button' && el.props?.id === 'settings-search-option-beta-channel',
    )[0];
    betaOption2.props.onClick();
    const treeOnUpdates2 = harness.render(ctx.SettingsPage, {});
    assert.ok(timers.size > 0, 'Selecting search result starts highlight polling');
    const storeNavBtn = collectElements(
      treeOnUpdates2,
      (el) => el.type === 'button' && el.props?.['data-tour'] === 'settings-tab-store',
    )[0];
    assert.ok(storeNavBtn, 'Store nav button rendered');
    storeNavBtn.props.onClick();
    harness.render(ctx.SettingsPage, {});
    const updatesNavBtn2 = collectElements(
      treeOnUpdates2,
      (el) => el.type === 'button' && el.props?.['data-tour'] === 'settings-tab-updates',
    )[0];
    updatesNavBtn2.props.onClick();
    harness.render(ctx.SettingsPage, {});
    assert.equal(
      timers.size,
      0,
      'Manually switching tabs must clear pendingHighlightSection so returning later does not re-trigger highlight polling',
    );

    // A permanently stuck skeleton must hit the 30s ceiling (600 ticks) and stop polling.
    const treeStuck = harness.render(ctx.SettingsPage, {});
    const searchInput3 = collectElements(
      treeStuck,
      (el) => el.type === 'input' && el.props?.role === 'combobox',
    )[0];
    searchInput3.props.onChange({ target: { value: 'beta channel' } });
    const treeSearch3 = harness.render(ctx.SettingsPage, {});
    const betaOption3 = collectElements(
      treeSearch3,
      (el) => el.type === 'button' && el.props?.id === 'settings-search-option-beta-channel',
    )[0];
    betaOption3.props.onClick();
    harness.render(ctx.SettingsPage, {});
    await ctx.flushDynamicLoads();
    for (let i = 0; i < 605; i++) {
      if (timers.size === 0) break;
      runOneTick();
    }
    assert.equal(
      timers.size,
      0,
      'Highlight poller must terminate after hitting the 30s skeleton wait cap',
    );

    await ctx.flushDynamicLoads();
    harness.cleanupAll();
  });
}

async function testUnmountSafeSettingsPersistence() {
  // Tab-extracted persistence must preserve in-flight guards and ignore stale responses from
  // unmounted tabs across Radix unmount/remount cycles.
  await withMockEnv(async () => {
    const { fakeWindow, fakeDocument } = createBaseDomEnv();
    (globalThis as any).window = fakeWindow;
    (globalThis as any).document = fakeDocument;

    let currentThemeMode: 'light' | 'dark' | 'system' = 'dark';
    const themeStore: any = {
      get mode() {
        return currentThemeMode;
      },
      setMode: (next: 'light' | 'dark' | 'system') => {
        currentThemeMode = next;
      },
      markUserSelected: () => {},
    };
    const useThemeModeMock: any = (sel?: (s: any) => any) =>
      typeof sel === 'function' ? sel(themeStore) : themeStore;
    useThemeModeMock.getState = () => themeStore;

    let themeGetCalls = 0;
    let themeGetHandler: () => Promise<{ data: any }> = async () => {
      themeGetCalls += 1;
      if (themeGetCalls === 1) {
        const err: any = new Error('Too Many Requests');
        err.isAxiosError = true;
        err.response = { status: 429 };
        throw err;
      }
      return { data: { setting: { value: 'dark' } } };
    };
    let themePutHandler: (payload: any) => Promise<{ data: any }> = async () => ({ data: {} });

    let autoLockMinutes = 5;
    const posStore = {
      showProductImages: true,
      customerMandatory: false,
      enforcePhoneLength: false,
      get autoLockMinutes() {
        return autoLockMinutes;
      },
      setShowProductImages: () => {},
      setCustomerMandatory: () => {},
      setEnforcePhoneLength: () => {},
      setAutoLockMinutes: (v: number) => {
        autoLockMinutes = v;
      },
    };
    const pendingAutoLockPuts: Array<{ resolve: () => void; reject: (err: Error) => void }> = [];

    let activeHarness = createStatefulHarness();
    const delegatingReact = {
      ...RealReact,
      createElement: RealReact.createElement,
      Fragment: RealReact.Fragment,
      useId: () => activeHarness.hooksReact.useId(),
      useDebugValue: () => {},
      useSyncExternalStore: (subscribe: any, getSnapshot: any) =>
        activeHarness.hooksReact.useSyncExternalStore(subscribe, getSnapshot),
      useState: (initial: any) => activeHarness.hooksReact.useState(initial),
      useRef: (initial: any) => activeHarness.hooksReact.useRef(initial),
      useCallback: (fn: any, deps?: unknown[]) => activeHarness.hooksReact.useCallback(fn, deps),
      useMemo: (factory: any, deps?: unknown[]) => activeHarness.hooksReact.useMemo(factory, deps),
      useEffect: (fn: any, deps?: unknown[]) => activeHarness.hooksReact.useEffect(fn, deps),
      useLayoutEffect: (fn: any, deps?: unknown[]) =>
        activeHarness.hooksReact.useLayoutEffect(fn, deps),
    };
    const Icon = () => null;
    const toastFn = Object.assign(() => {}, { success: () => {}, error: () => {} });
    const stableT = (key: string) => key;

    installFrontendResolveHook();
    Module._load = function (request: string, parent: any, isMain: boolean) {
      if (request === 'react') return delegatingReact;
      if (request === 'react/jsx-runtime') return RealJsxRuntime;
      if (request === 'use-intl') return { useTranslations: () => stableT };
      if (request === 'lucide-react') return new Proxy({}, { get: () => Icon });
      if (request === 'react-hot-toast')
        return { __esModule: true, default: toastFn, toast: toastFn };
      if (request === 'axios') {
        return {
          __esModule: true,
          default: {
            isCancel: (err: any) => Boolean(err?.__cancelled),
            isAxiosError: (err: any) => Boolean(err?.isAxiosError),
          },
          isCancel: (err: any) => Boolean(err?.__cancelled),
          isAxiosError: (err: any) => Boolean(err?.isAxiosError),
        };
      }
      if (request === '@/store/theme') return { useThemeMode: useThemeModeMock };
      if (request === '@/store/pos-settings') {
        return {
          usePosSettingsStore: (sel?: (s: any) => any) =>
            typeof sel === 'function' ? sel(posStore) : posStore,
          normalizeAutoLockMinutesValue: (v: unknown) => Number(v) || 0,
        };
      }
      if (request === '@/hooks/useOrdersLayout') {
        return { useOrdersLayoutPreference: () => ({ layout: 'split', save: async () => {} }) };
      }
      if (request === '@/hooks/usePosSort') {
        return {
          usePosSortPreference: () => ({
            categorySort: 'saved',
            itemSort: 'saved',
            save: async () => {},
          }),
        };
      }
      if (request === '@/components/layout/AccentTheme') return { AccentThemePicker: () => null };
      if (request === '@/components/layout/Ltr') return { Ltr: ({ children }: any) => children };
      if (request === '@/components/ui/tooltip') {
        const Pass = ({ children }: any) => children;
        return {
          Tooltip: Pass,
          TooltipContent: Pass,
          TooltipProvider: Pass,
          TooltipTrigger: Pass,
        };
      }
      if (request === '@/components/settings/ChargesSettingsCard') {
        return { ChargesSettingsCard: () => null };
      }
      if (request === '@/lib/api') {
        return {
          __esModule: true,
          default: {
            get: async (url: string) => {
              if (url === '/settings/theme_mode') return themeGetHandler();
              return { data: {} };
            },
            put: (url: string, body: any) => {
              if (url === '/settings/theme_mode') return themePutHandler(body);
              if (url === '/settings/auto_lock_minutes') {
                return new Promise<void>((resolve, reject) => {
                  pendingAutoLockPuts.push({ resolve, reject });
                });
              }
              return Promise.resolve({ data: {} });
            },
          },
        };
      }
      return originalLoad.apply(this, [request, parent, isMain]);
    };

    const appearancePath = path.resolve(
      ROOT,
      'frontend/src/components/settings/AppearanceSettingsTab.tsx',
    );
    delete require.cache[appearancePath];
    const { AppearanceSettingsTab } = require(appearancePath);

    // 1) Mount 1: GET /settings/theme_mode gets 429 then retries and succeeds with 'dark'
    const appearanceHarness1 = createStatefulHarness();
    activeHarness = appearanceHarness1;
    appearanceHarness1.render(AppearanceSettingsTab, { isAdmin: true, tenantId: 1 });
    await new Promise((resolve) => setTimeout(resolve, 450));
    await flushMicrotasks();
    assert.equal(
      themeGetCalls,
      2,
      'AppearanceSettingsTab must retry 429 on GET /settings/theme_mode',
    );

    // Unmount (switch tab) and remount with offline GET + failing PUT + failing recovery GET
    appearanceHarness1.cleanupAll();
    themeGetHandler = async () => {
      throw new Error('offline');
    };
    themePutHandler = async () => {
      throw new Error('offline');
    };

    const appearanceHarness2 = createStatefulHarness();
    activeHarness = appearanceHarness2;
    const remountedTree = appearanceHarness2.render(AppearanceSettingsTab, {
      isAdmin: true,
      tenantId: 1,
    });
    const lightBtn = collectElements(
      remountedTree,
      (el) =>
        el.type === 'button' && el.props?.role === 'radio' && el.props?.['aria-checked'] === false,
    )[0];
    assert.ok(lightBtn, 'Unselected theme radio button rendered');
    lightBtn.props.onClick();
    await flushMicrotasks();
    assert.equal(
      currentThemeMode,
      'dark',
      'Failed PUT + failed recovery GET after remount must roll back to dark, not hardcoded system',
    );

    // In-flight PUT across unmount/remount: stale failed PUT must not clobber newer choice
    const pendingThemePuts: Array<{ resolve: () => void; reject: (err: Error) => void }> = [];
    themePutHandler = () =>
      new Promise<{ data: any }>((resolve, reject) => {
        pendingThemePuts.push({ resolve: () => resolve({ data: {} }), reject });
      });
    const remountedTree2 = appearanceHarness2.render(AppearanceSettingsTab, {
      isAdmin: true,
      tenantId: 1,
    });
    const lightBtn2 = collectElements(
      remountedTree2,
      (el) =>
        el.type === 'button' && el.props?.role === 'radio' && el.props?.['aria-checked'] === false,
    )[0];
    lightBtn2.props.onClick();
    assert.equal(currentThemeMode, 'light');
    assert.equal(pendingThemePuts.length, 1);

    // Remount while pre-remount PUT('light') is still in flight AND mount GET returns stale 'dark':
    // hydration must NOT clobber optimistic 'light' while inFlightSaves is non-empty.
    appearanceHarness2.cleanupAll();
    themeGetHandler = async () => ({ data: { setting: { value: 'dark' } } });
    const appearanceHarness3 = createStatefulHarness();
    activeHarness = appearanceHarness3;
    const remountedTree3 = appearanceHarness3.render(AppearanceSettingsTab, {
      isAdmin: true,
      tenantId: 1,
    });
    await flushMicrotasks();
    assert.equal(
      currentThemeMode,
      'light',
      'Remount GET resolving while pre-remount PUT is still in flight must not clobber optimistic theme',
    );
    const systemBtn = collectElements(
      remountedTree3,
      (el) =>
        el.type === 'button' && el.props?.role === 'radio' && el.props?.['aria-checked'] === false,
    )[1];
    assert.ok(systemBtn, 'System theme radio button rendered on remount');
    assert.equal(
      systemBtn.props.disabled,
      true,
      'Theme radio buttons must remain disabled across remount while a prior theme PUT is in flight',
    );
    systemBtn.props.onClick();
    assert.equal(
      pendingThemePuts.length,
      1,
      'Clicking another theme while a pre-remount PUT is pending must not send an overlapping PUT',
    );
    assert.equal(currentThemeMode, 'light');

    pendingThemePuts[0].resolve();
    await flushMicrotasks();

    const settledTree = appearanceHarness3.render(AppearanceSettingsTab, {
      isAdmin: true,
      tenantId: 1,
    });
    const enabledSystemBtn = collectElements(
      settledTree,
      (el) =>
        el.type === 'button' && el.props?.role === 'radio' && el.props?.['aria-checked'] === false,
    )[1];
    assert.equal(
      enabledSystemBtn.props.disabled,
      false,
      'Theme radio buttons re-enable once the pending PUT settles',
    );
    enabledSystemBtn.props.onClick();
    assert.equal(currentThemeMode, 'system');
    assert.equal(pendingThemePuts.length, 2);
    pendingThemePuts[1].resolve();
    await flushMicrotasks();

    // Returning to Appearance on the same tenant after another terminal changed theme_mode
    // must hydrate the fresh server value (component-local userTouched resets on remount).
    appearanceHarness3.cleanupAll();
    themeGetHandler = async () => ({ data: { setting: { value: 'dark' } } });
    const appearanceHarness4 = createStatefulHarness();
    activeHarness = appearanceHarness4;
    appearanceHarness4.render(AppearanceSettingsTab, { isAdmin: true, tenantId: 1 });
    await flushMicrotasks();
    assert.equal(
      currentThemeMode,
      'dark',
      'Returning to Appearance on same tenant must hydrate remote server theme update',
    );

    // Armed needsServerTruth + slow mount GET must not clobber a newer user click during GET.
    themeGetHandler = async () => {
      throw new Error('offline');
    };
    themePutHandler = async () => {
      throw new Error('offline');
    };
    const armedTree = appearanceHarness4.render(AppearanceSettingsTab, {
      isAdmin: true,
      tenantId: 1,
    });
    const armedLightBtn = collectElements(
      armedTree,
      (el) =>
        el.type === 'button' && el.props?.role === 'radio' && el.props?.['aria-checked'] === false,
    )[0];
    armedLightBtn.props.onClick();
    await flushMicrotasks();
    assert.equal(currentThemeMode, 'dark', 'Failed save rolled back and armed needsServerTruth');

    appearanceHarness4.cleanupAll();
    let resolveSlowGet!: (val: { data: any }) => void;
    themeGetHandler = () =>
      new Promise<{ data: any }>((resolve) => {
        resolveSlowGet = resolve;
      });
    themePutHandler = async () => ({ data: {} });
    const appearanceHarness5 = createStatefulHarness();
    activeHarness = appearanceHarness5;
    const raceTree = appearanceHarness5.render(AppearanceSettingsTab, {
      isAdmin: true,
      tenantId: 1,
    });
    const raceLightBtn = collectElements(
      raceTree,
      (el) =>
        el.type === 'button' && el.props?.role === 'radio' && el.props?.['aria-checked'] === false,
    )[0];
    raceLightBtn.props.onClick();
    assert.equal(currentThemeMode, 'light');
    resolveSlowGet({ data: { setting: { value: 'dark' } } });
    await flushMicrotasks();
    assert.equal(
      currentThemeMode,
      'light',
      'Stale mount GET resolving after user click with needsServerTruth armed must not clobber new selection',
    );

    // 2) Switching tenants while mounted resets userTouched so the new tenant hydrates its theme
    themeGetHandler = async () => ({ data: { setting: { value: 'system' } } });
    appearanceHarness5.render(AppearanceSettingsTab, { isAdmin: true, tenantId: 2 });
    await flushMicrotasks();
    assert.equal(
      currentThemeMode,
      'system',
      'Switching tenantId while on Appearance must reset userTouched and hydrate new tenant theme',
    );

    // 2b) Remounting while a theme PUT is still in flight must skip firing a stale GET
    // so the committed PUT cannot be overwritten by a pre-commit server value.
    let resolveInFlightPut!: () => void;
    themePutHandler = () =>
      new Promise<{ data: any }>((resolve) => {
        resolveInFlightPut = () => resolve({ data: {} });
      });
    let remountGetCalls = 0;
    themeGetHandler = async () => {
      remountGetCalls += 1;
      return { data: { setting: { value: 'system' } } };
    };
    const tenant2Tree = appearanceHarness5.render(AppearanceSettingsTab, {
      isAdmin: true,
      tenantId: 2,
    });
    const tenant2LightBtn = collectElements(
      tenant2Tree,
      (el) =>
        el.type === 'button' && el.props?.role === 'radio' && el.props?.['aria-checked'] === false,
    )[0];
    tenant2LightBtn.props.onClick();
    assert.equal(currentThemeMode, 'light');

    appearanceHarness5.cleanupAll();
    const appearanceHarness6 = createStatefulHarness();
    activeHarness = appearanceHarness6;
    appearanceHarness6.render(AppearanceSettingsTab, { isAdmin: true, tenantId: 2 });
    await flushMicrotasks();
    assert.equal(
      remountGetCalls,
      0,
      'Remounting AppearanceSettingsTab while a theme PUT is in flight must skip stale mount GET',
    );
    resolveInFlightPut();
    await flushMicrotasks();
    assert.equal(
      currentThemeMode,
      'light',
      'Committed theme mode must remain light after in-flight PUT settles across remount',
    );
    appearanceHarness6.cleanupAll();

    // 3) PosWorkflowSettingsTab: in-flight failed PUT from before remount must not clobber newer choice
    const posPath = path.resolve(
      ROOT,
      'frontend/src/components/settings/PosWorkflowSettingsTab.tsx',
    );
    delete require.cache[posPath];
    const { PosWorkflowSettingsTab } = require(posPath);

    const posProps = {
      isAdmin: true,
      canManageRefundPolicy: true,
      scheduledOrdersEnabled: false,
      savingScheduledOrdersEnabled: false,
      onSaveScheduledOrdersEnabled: async () => {},
      refundManagerEnabled: false,
      refundManagerWindow: '1h' as const,
      refundPolicyHydrated: true,
      savingRefundPolicy: false,
      onSaveRefundManagerEnabled: async () => {},
      onSaveRefundManagerWindow: async () => {},
      posInfo: null,
      posInfoLoading: false,
      onRefreshPosInfo: () => {},
    };

    const posHarness1 = createStatefulHarness();
    activeHarness = posHarness1;
    const posTree1 = posHarness1.render(PosWorkflowSettingsTab, posProps);
    const select1 = collectElements(
      posTree1,
      (el) => el.type === 'select' && el.props?.['data-testid'] === 'setting-auto-lock-minutes',
    )[0];
    assert.ok(select1, 'auto-lock select rendered on mount 1');
    select1.props.onChange({ target: { value: '15' } });
    assert.equal(autoLockMinutes, 15);
    assert.equal(pendingAutoLockPuts.length, 1);

    // Unmount and remount while first PUT is still in flight
    posHarness1.cleanupAll();
    const posHarness2 = createStatefulHarness();
    activeHarness = posHarness2;
    const posTree2 = posHarness2.render(PosWorkflowSettingsTab, posProps);
    const select2 = collectElements(
      posTree2,
      (el) => el.type === 'select' && el.props?.['data-testid'] === 'setting-auto-lock-minutes',
    )[0];
    assert.ok(select2, 'auto-lock select rendered on mount 2');
    select2.props.onChange({ target: { value: '30' } });
    assert.equal(autoLockMinutes, 30);
    assert.equal(pendingAutoLockPuts.length, 2);

    // Second PUT succeeds, then earlier first PUT fails -> must NOT roll back 30 to 5
    pendingAutoLockPuts[1].resolve();
    pendingAutoLockPuts[0].reject(new Error('stale failure'));
    await flushMicrotasks();
    assert.equal(
      autoLockMinutes,
      30,
      'Stale failed PUT from before remount must not overwrite newer autoLockMinutes selection',
    );
    posHarness2.cleanupAll();
  });
}

async function testKitchenStationsRemountPendingSaveGuard() {
  // Pending station creation must survive dialog dismiss and tab remount so a second POST cannot
  // create a duplicate station while the first request is still in flight.
  await withMockEnv(async () => {
    const { fakeWindow, fakeDocument } = createBaseDomEnv();
    (globalThis as any).window = fakeWindow;
    (globalThis as any).document = fakeDocument;

    const pendingStationPosts: Array<{
      resolve: (val: any) => void;
      reject: (err: Error) => void;
    }> = [];
    const stableT = (key: string) => key;
    const toastFn = Object.assign(() => {}, { success: () => {}, error: () => {} });
    let activeHarness = createStatefulHarness();
    const delegatingReact = {
      ...RealReact,
      createElement: RealReact.createElement,
      Fragment: RealReact.Fragment,
      useId: () => activeHarness.hooksReact.useId(),
      useDebugValue: () => {},
      useSyncExternalStore: (subscribe: any, getSnapshot: any) =>
        activeHarness.hooksReact.useSyncExternalStore(subscribe, getSnapshot),
      useState: (initial: any) => activeHarness.hooksReact.useState(initial),
      useRef: (initial: any) => activeHarness.hooksReact.useRef(initial),
      useCallback: (fn: any, deps?: unknown[]) => activeHarness.hooksReact.useCallback(fn, deps),
      useMemo: (factory: any, deps?: unknown[]) => activeHarness.hooksReact.useMemo(factory, deps),
      useEffect: (fn: any, deps?: unknown[]) => activeHarness.hooksReact.useEffect(fn, deps),
      useLayoutEffect: (fn: any, deps?: unknown[]) =>
        activeHarness.hooksReact.useLayoutEffect(fn, deps),
    };
    const StubDiv = ({ children, ...rest }: any) => RealReact.createElement('div', rest, children);
    const StubButton = ({ children, ...rest }: any) =>
      RealReact.createElement('button', rest, children);

    installFrontendResolveHook();
    Module._load = function (request: string, parent: any, isMain: boolean) {
      if (request === 'react') return delegatingReact;
      if (request === 'react/jsx-runtime') return RealJsxRuntime;
      if (request === 'use-intl') return { useTranslations: () => stableT };
      if (request === 'lucide-react') return new Proxy({}, { get: () => () => null });
      if (request === 'react-hot-toast')
        return { __esModule: true, default: toastFn, toast: toastFn };
      if (request === '@/components/ui/button') return { Button: StubButton };
      if (request === '@/components/ui/dialog') {
        return {
          Dialog: ({ open, children }: any) => (open ? StubDiv({ children }) : null),
          DialogContent: StubDiv,
          DialogDescription: StubDiv,
          DialogFooter: StubDiv,
          DialogHeader: StubDiv,
          DialogTitle: StubDiv,
        };
      }
      if (request === '@/components/removal/ArchivedButton') return { ArchivedButton: () => null };
      if (request === '@/components/removal/RemovalDialog') return { RemovalDialog: () => null };
      if (request === '@/lib/api') {
        return {
          __esModule: true,
          default: {
            post: (url: string) => {
              if (url === '/kitchen-stations') {
                return new Promise((resolve, reject) => {
                  pendingStationPosts.push({ resolve, reject });
                });
              }
              return Promise.resolve({ data: {} });
            },
            put: async () => ({ data: {} }),
            get: async () => ({ data: {} }),
          },
        };
      }
      return originalLoad.apply(this, [request, parent, isMain]);
    };

    const ksPath = path.resolve(
      ROOT,
      'frontend/src/components/settings/KitchenStationsSettingsTab.tsx',
    );
    delete require.cache[ksPath];
    const { KitchenStationsSettingsTab } = require(ksPath);

    const baseProps = {
      canManageKitchenStations: true,
      stations: [],
      stationCategories: [],
      stationStaff: [],
      stationUsersByStation: {},
      setStationUsersByStation: () => {},
      hwPrinters: [],
      kdsEnabledSetting: false,
      kdsSettingTenantId: 1,
      currentTenantId: 1,
      onFetchStations: async () => true,
      onFetchStationUsers: async () => {},
    };

    const openAndFill = (harness: ReturnType<typeof createStatefulHarness>) => {
      const tree1 = harness.render(KitchenStationsSettingsTab, baseProps);
      const addBtn = collectElements(
        tree1,
        (el) => el.type === 'button' && renderToStaticMarkup(el).includes('addStation'),
      )[0];
      assert.ok(addBtn, 'Add station button rendered');
      addBtn.props.onClick();

      const tree2 = harness.render(KitchenStationsSettingsTab, baseProps);
      const nameInput = collectElements(
        tree2,
        (el) => el.type === 'input' && el.props?.type === 'text',
      )[0];
      assert.ok(nameInput, 'Station name input rendered');
      nameInput.props.onChange({ target: { value: 'Grill' } });

      const treeMode = harness.render(KitchenStationsSettingsTab, baseProps);
      const allRadio = collectElements(
        treeMode,
        (el) => el.type === 'input' && el.props?.type === 'radio' && el.props.value === 'all',
      )[0];
      assert.ok(allRadio, 'Every item radio rendered');
      allRadio.props.onChange();

      const tree3 = harness.render(KitchenStationsSettingsTab, baseProps);
      const saveBtn = collectElements(
        tree3,
        (el) =>
          el.type === 'button' &&
          (renderToStaticMarkup(el).includes('save') ||
            renderToStaticMarkup(el).includes('saving')),
      ).at(-1);
      assert.ok(saveBtn, 'Station save button rendered');
      return saveBtn;
    };

    const saveBtn1 = openAndFill(activeHarness);
    assert.equal(saveBtn1.props.disabled, false);
    saveBtn1.props.onClick();
    assert.equal(pendingStationPosts.length, 1, 'First station POST fired');

    // Unmount and remount while POST is still pending
    activeHarness.cleanupAll();
    const remountHarness = createStatefulHarness();
    activeHarness = remountHarness;
    const saveBtn2 = openAndFill(remountHarness);
    assert.equal(
      saveBtn2.props.disabled,
      true,
      'Save button must remain disabled after remount while prior station POST is pending',
    );
    saveBtn2.props.onClick();
    assert.equal(
      pendingStationPosts.length,
      1,
      'Submitting again after remount must not send a duplicate POST while first is pending',
    );

    pendingStationPosts[0].resolve({ data: { kitchenStation: { id: 'st-1' } } });
    await flushMicrotasks();
    const settledTree = remountHarness.render(KitchenStationsSettingsTab, baseProps);
    const settledSaveBtn = collectElements(
      settledTree,
      (el) => el.type === 'button' && renderToStaticMarkup(el).includes('save'),
    ).at(-1);
    assert.equal(
      settledSaveBtn?.props?.disabled,
      false,
      'Save button re-enables after POST settles',
    );
    remountHarness.cleanupAll();
  });
}

async function testPosSortPreferenceSurvivesRemountAndIgnoresStaleRead() {
  // Sort preferences must stay disabled until first load, survive Appearance remounts per tenant,
  // and ignore a delayed GET response that began before a newer save.
  await withMockEnv(async () => {
    const { fakeWindow, fakeDocument } = createBaseDomEnv();
    (globalThis as any).window = fakeWindow;
    (globalThis as any).document = fakeDocument;

    const stableT = (key: string) => key;
    const toastFn = Object.assign(() => {}, { success: () => {}, error: () => {} });
    let activeHarness = createStatefulHarness();
    const delegatingReact = {
      ...RealReact,
      createElement: RealReact.createElement,
      Fragment: RealReact.Fragment,
      useId: () => activeHarness.hooksReact.useId(),
      useDebugValue: () => {},
      useSyncExternalStore: (subscribe: any, getSnapshot: any) =>
        activeHarness.hooksReact.useSyncExternalStore(subscribe, getSnapshot),
      useState: (initial: any) => activeHarness.hooksReact.useState(initial),
      useRef: (initial: any) => activeHarness.hooksReact.useRef(initial),
      useCallback: (fn: any, deps?: unknown[]) => activeHarness.hooksReact.useCallback(fn, deps),
      useMemo: (factory: any, deps?: unknown[]) => activeHarness.hooksReact.useMemo(factory, deps),
      useEffect: (fn: any, deps?: unknown[]) => activeHarness.hooksReact.useEffect(fn, deps),
      useLayoutEffect: (fn: any, deps?: unknown[]) =>
        activeHarness.hooksReact.useLayoutEffect(fn, deps),
    };

    const pendingSortGets: Array<(val: { data: any }) => void> = [];
    const pendingSortPuts: Array<() => void> = [];
    let holdSortPuts = false;
    const putCalls: Array<{ url: string; value: string }> = [];

    const themeStore = {
      mode: 'light' as const,
      setMode: () => {},
      markUserSelected: () => {},
    };
    const useThemeModeMock: any = (sel?: (s: any) => any) =>
      typeof sel === 'function' ? sel(themeStore) : themeStore;
    useThemeModeMock.getState = () => themeStore;

    const authState = { currentTenant: { id: 77 } };
    const useAuthStoreMock: any = (sel?: (s: any) => any) =>
      typeof sel === 'function' ? sel(authState) : authState;

    installFrontendResolveHook();
    Module._load = function (request: string, parent: any, isMain: boolean) {
      if (request === 'react') return delegatingReact;
      if (request === 'react/jsx-runtime') return RealJsxRuntime;
      if (request === 'use-intl') return { useTranslations: () => stableT };
      if (request === 'lucide-react') return new Proxy({}, { get: () => () => null });
      if (request === 'react-hot-toast')
        return { __esModule: true, default: toastFn, toast: toastFn };
      if (request === 'axios') {
        return {
          __esModule: true,
          default: { isCancel: () => false, isAxiosError: () => false },
          isCancel: () => false,
          isAxiosError: () => false,
        };
      }
      if (request === '@/store/theme') return { useThemeMode: useThemeModeMock };
      if (request === '@/store/auth') return { useAuthStore: useAuthStoreMock };
      if (request === '@/lib/i18n/server-language') return { clearKdsThemeOverride: () => {} };
      if (request === '@/hooks/useOrdersLayout') {
        return { useOrdersLayoutPreference: () => ({ layout: 'cards', save: async () => {} }) };
      }
      if (request === '@/components/layout/AccentTheme') return { AccentThemePicker: () => null };
      if (request === '@/lib/api') {
        return {
          __esModule: true,
          default: {
            get: (url: string) => {
              if (url === '/settings/pos-sort') {
                return new Promise<{ data: any }>((resolve) => {
                  pendingSortGets.push(resolve);
                });
              }
              return Promise.resolve({ data: { setting: { value: 'light' } } });
            },
            put: async (url: string, body: any) => {
              putCalls.push({ url, value: body?.value });
              if (holdSortPuts) {
                await new Promise<void>((resolve) => {
                  pendingSortPuts.push(resolve);
                });
              }
              return { data: {} };
            },
          },
        };
      }
      return originalLoad.apply(this, [request, parent, isMain]);
    };

    const posSortPath = path.resolve(ROOT, 'frontend/src/hooks/usePosSort.ts');
    const appearancePath = path.resolve(
      ROOT,
      'frontend/src/components/settings/AppearanceSettingsTab.tsx',
    );
    delete require.cache[posSortPath];
    delete require.cache[appearancePath];
    const { AppearanceSettingsTab } = require(appearancePath);

    // First mount: selects stay disabled until initial GET settles
    const tree1 = activeHarness.render(AppearanceSettingsTab, { isAdmin: true, tenantId: 77 });
    const selectsBeforeLoad = collectElements(tree1, (el) => el.type === 'select');
    assert.equal(selectsBeforeLoad.length, 2);
    assert.equal(
      selectsBeforeLoad[0].props.disabled,
      true,
      'Category sort disabled before first read',
    );
    assert.equal(selectsBeforeLoad[1].props.disabled, true, 'Item sort disabled before first read');

    pendingSortGets[0]({ data: { category_sort: 'name', item_sort: 'price_desc' } });
    await flushMicrotasks();

    const treeAfterLoad = activeHarness.render(AppearanceSettingsTab, {
      isAdmin: true,
      tenantId: 77,
    });
    const selectsAfterLoad = collectElements(treeAfterLoad, (el) => el.type === 'select');
    assert.equal(selectsAfterLoad[0].props.disabled, false);
    assert.equal(selectsAfterLoad[0].props.value, 'name');
    assert.equal(selectsAfterLoad[1].props.value, 'price_desc');

    // Remount: cached values remain visible immediately and a delayed GET cannot overwrite a newer edit
    activeHarness.cleanupAll();
    const remountHarness = createStatefulHarness();
    activeHarness = remountHarness;
    const remountTree = remountHarness.render(AppearanceSettingsTab, {
      isAdmin: true,
      tenantId: 77,
    });
    const remountSelects = collectElements(remountTree, (el) => el.type === 'select');
    assert.equal(remountSelects[0].props.value, 'name', 'Cached categorySort survives remount');
    assert.equal(remountSelects[1].props.value, 'price_desc', 'Cached itemSort survives remount');
    assert.equal(pendingSortGets.length, 2, 'Remount starts a background refresh GET');

    remountSelects[1].props.onChange({ target: { value: 'price_asc' } });
    await flushMicrotasks();
    assert.ok(
      putCalls.some((c) => c.url === '/settings/pos_item_sort' && c.value === 'price_asc'),
      'New sort selection persisted via PUT',
    );

    // Delayed GET returns older 'price_desc' after the newer save succeeded
    pendingSortGets[1]({ data: { category_sort: 'name', item_sort: 'price_desc' } });
    await flushMicrotasks();

    const finalTree = remountHarness.render(AppearanceSettingsTab, { isAdmin: true, tenantId: 77 });
    const finalSelects = collectElements(finalTree, (el) => el.type === 'select');
    assert.equal(
      finalSelects[1].props.value,
      'price_asc',
      'Delayed remount GET must not overwrite newer saved item sort selection',
    );

    // Regression: PUT in flight during remount (e.g., navigating to /pos) starts a GET before PUT
    // commits; PUT finishes first, then the pre-commit GET resolves with stale data and must be ignored.
    holdSortPuts = true;
    finalSelects[1].props.onChange({ target: { value: 'name' } });
    assert.equal(pendingSortPuts.length, 1, 'Item sort PUT is in flight');

    remountHarness.cleanupAll();
    const posRemountHarness = createStatefulHarness();
    activeHarness = posRemountHarness;
    posRemountHarness.render(AppearanceSettingsTab, { isAdmin: true, tenantId: 77 });
    assert.equal(
      pendingSortGets.length,
      3,
      'Remount during in-flight PUT starts a GET /settings/pos-sort',
    );

    // PUT commits first, then the stale GET started while PUT was in flight resolves.
    pendingSortPuts[0]();
    await flushMicrotasks();
    pendingSortGets[2]({ data: { category_sort: 'name', item_sort: 'price_asc' } });
    await flushMicrotasks();

    const postCommitTree = posRemountHarness.render(AppearanceSettingsTab, {
      isAdmin: true,
      tenantId: 77,
    });
    const postCommitSelects = collectElements(postCommitTree, (el) => el.type === 'select');
    assert.equal(
      postCommitSelects[1].props.value,
      'name',
      'Stale GET started while itemSort PUT was in flight must not overwrite committed value after PUT settles',
    );
    posRemountHarness.cleanupAll();
  });
}

async function testUpdatesTabHoldsSkeletonWhileElectronProbePending() {
  // When window.electronAPI is present, UpdatesSettingsTab must keep SettingsTabSkeleton mounted
  // until getAppInfo settles so browser wording never flashes and highlight polling waits cleanly.
  await withMockEnv(async () => {
    const { fakeWindow, fakeDocument } = createBaseDomEnv();
    let resolveAppInfo!: (val: { version: string }) => void;
    (fakeWindow as any).electronAPI = {
      getAppInfo: () =>
        new Promise<{ version: string }>((resolve) => {
          resolveAppInfo = resolve;
        }),
      onUpdateStatus: () => () => {},
      getUpdateStatus: async () => ({ status: 'up-to-date' }),
      checkForUpdates: () => {},
      downloadUpdate: async () => ({ success: true }),
      restartAndInstall: async () => ({ success: true }),
    };
    (globalThis as any).window = fakeWindow;
    (globalThis as any).document = fakeDocument;

    const stableT = (key: string) => key;
    const harness = createStatefulHarness();

    installFrontendResolveHook();
    Module._load = function (request: string, parent: any, isMain: boolean) {
      if (request === 'react') return harness.hooksReact;
      if (request === 'react/jsx-runtime') return harness.jsxRuntime;
      if (request === 'use-intl') return { useTranslations: () => stableT };
      if (request === 'lucide-react') return new Proxy({}, { get: () => () => null });
      if (request === '@/components/layout/Ltr') {
        return {
          Ltr: ({ children }: any) => harness.hooksReact.createElement('span', null, children),
        };
      }
      if (request === '@/components/support/SupportFloCafe') {
        return { SupportFloCafeCard: () => null };
      }
      if (request === '@/components/settings/AutoUpdateCheckToggle') {
        return {
          __esModule: true,
          default: () =>
            harness.hooksReact.createElement('div', {
              'data-setting-section': 'auto-update-check',
            }),
        };
      }
      if (request === '@/components/settings/BetaChannelToggle') {
        return {
          __esModule: true,
          default: () =>
            harness.hooksReact.createElement('div', { 'data-setting-section': 'beta-channel' }),
        };
      }
      return originalLoad.apply(this, [request, parent, isMain]);
    };

    const hookPath = path.resolve(ROOT, 'frontend/src/hooks/useUpdateStatus.ts');
    const updatesPath = path.resolve(
      ROOT,
      'frontend/src/components/settings/UpdatesSettingsTab.tsx',
    );
    delete require.cache[hookPath];
    delete require.cache[updatesPath];
    const { UpdatesSettingsTab } = require(updatesPath);

    const pendingTree = harness.render(UpdatesSettingsTab, { isAdmin: true });
    const pendingMarkup = renderToStaticMarkup(pendingTree);
    assert.ok(
      pendingMarkup.includes('data-settings-tab-skeleton="true"'),
      'UpdatesSettingsTab must render SettingsTabSkeleton while Electron getAppInfo is pending',
    );
    assert.ok(
      !pendingMarkup.includes('softwareUpdatesHintBrowser'),
      'UpdatesSettingsTab must not flash browser wording while Electron probe is pending',
    );

    resolveAppInfo({ version: '3.17.0' });
    await flushMicrotasks();

    const readyTree = harness.render(UpdatesSettingsTab, { isAdmin: true });
    const readyMarkup = renderToStaticMarkup(readyTree);
    assert.ok(
      readyMarkup.includes('data-setting-section="beta-channel"'),
      'UpdatesSettingsTab must render beta-channel section once getAppInfo resolves',
    );
    assert.ok(
      readyMarkup.includes('data-setting-section="auto-update-check"'),
      'UpdatesSettingsTab must render auto-update-check section once getAppInfo resolves',
    );
    harness.cleanupAll();
  });
}

async function testTourHostWaitsForLazySettingsSkeleton() {
  // TourHost must pause its missing-target timeout while a lazy Settings tab skeleton is visible
  // so slow-loading tabs are not skipped before their data-tour target mounts.
  await withMockEnv(async () => {
    const originalDateNow = Date.now;
    const originalHTMLElement = (globalThis as any).HTMLElement;
    const originalMouseEvent = (globalThis as any).MouseEvent;
    const originalDOMRect = (globalThis as any).DOMRect;
    const originalCustomEvent = (globalThis as any).CustomEvent;
    let fakeNow = 1_000_000;
    Date.now = () => fakeNow;

    try {
      class FakeHTMLElement {}
      (globalThis as any).HTMLElement = FakeHTMLElement;
      (globalThis as any).MouseEvent = class {
        type: string;
        constructor(type: string) {
          this.type = type;
        }
      };
      (globalThis as any).DOMRect = {
        fromRect: (r: { x: number; y: number; width: number; height: number }) => ({
          ...r,
          top: r.y,
          left: r.x,
          right: r.x + r.width,
          bottom: r.y + r.height,
        }),
      };

      const timers = new Map<number, { cb: () => void; ms: number }>();
      let nextTimerId = 1;
      let skeletonVisible = true;
      let targetMounted = false;
      const listeners = new Map<string, Array<(ev: any) => void>>();

      const fakeSkeleton = {
        closest: () => null,
        getClientRects: () => (skeletonVisible ? [{ width: 400, height: 200 }] : []),
      };
      const fakeTarget = Object.assign(new FakeHTMLElement(), {
        closest: () => null,
        isConnected: true,
        getClientRects: () => (targetMounted ? [{ width: 300, height: 120 }] : []),
        getBoundingClientRect: () => ({
          top: 80,
          left: 40,
          right: 340,
          bottom: 200,
          width: 300,
          height: 120,
        }),
        scrollIntoView: () => {},
        hasAttribute: () => false,
      });
      const fakeTabButton = Object.assign(new FakeHTMLElement(), {
        click: () => {},
        dispatchEvent: () => true,
        hasAttribute: () => false,
        getClientRects: () => [{ width: 120, height: 32 }],
      });

      const { fakeWindow, fakeDocument } = createBaseDomEnv();
      fakeWindow.setTimeout = (cb: () => void, ms = 0) => {
        const id = nextTimerId++;
        timers.set(id, { cb, ms });
        return id;
      };
      fakeWindow.clearTimeout = (id: number) => {
        timers.delete(id);
      };
      fakeWindow.setInterval = () => 1;
      fakeWindow.clearInterval = () => {};
      fakeWindow.requestAnimationFrame = () => 1;
      fakeWindow.cancelAnimationFrame = () => {};
      (globalThis as any).requestAnimationFrame = fakeWindow.requestAnimationFrame;
      (globalThis as any).cancelAnimationFrame = fakeWindow.cancelAnimationFrame;
      fakeWindow.addEventListener = (type: string, cb: (ev: any) => void) => {
        const list = listeners.get(type) ?? [];
        list.push(cb);
        listeners.set(type, list);
      };
      fakeWindow.removeEventListener = (type: string, cb: (ev: any) => void) => {
        listeners.set(
          type,
          (listeners.get(type) ?? []).filter((fn) => fn !== cb),
        );
      };
      fakeWindow.dispatchEvent = (ev: any) => {
        for (const fn of listeners.get(ev.type) ?? []) fn(ev);
        return true;
      };
      fakeWindow.matchMedia = () => ({ matches: true });
      fakeWindow.innerWidth = 1280;
      fakeWindow.innerHeight = 800;
      fakeDocument.querySelector = (selector: string) => {
        if (selector === '[data-tour="settings-tab-payments"]') return fakeTabButton;
        return null;
      };
      fakeDocument.querySelectorAll = (selector: string) => {
        if (selector === '[data-settings-tab-skeleton="true"]') {
          return skeletonVisible ? [fakeSkeleton] : [];
        }
        if (selector === '[data-tour="settings-payment-methods"]') {
          return targetMounted ? [fakeTarget] : [];
        }
        return [];
      };
      (globalThis as any).window = fakeWindow;
      (globalThis as any).document = fakeDocument;
      (globalThis as any).CustomEvent = class {
        type: string;
        detail: any;
        constructor(type: string, init?: { detail?: any }) {
          this.type = type;
          this.detail = init?.detail;
        }
      };

      let activeHarness = createStatefulHarness();
      const delegatingReact = {
        ...RealReact,
        createElement: RealReact.createElement,
        Fragment: RealReact.Fragment,
        useId: () => activeHarness.hooksReact.useId(),
        useDebugValue: () => {},
        useSyncExternalStore: (subscribe: any, getSnapshot: any) =>
          activeHarness.hooksReact.useSyncExternalStore(subscribe, getSnapshot),
        useState: (initial: any) => activeHarness.hooksReact.useState(initial),
        useRef: (initial: any) => activeHarness.hooksReact.useRef(initial),
        useCallback: (fn: any, deps?: unknown[]) => activeHarness.hooksReact.useCallback(fn, deps),
        useMemo: (factory: any, deps?: unknown[]) =>
          activeHarness.hooksReact.useMemo(factory, deps),
        useEffect: (fn: any, deps?: unknown[]) => activeHarness.hooksReact.useEffect(fn, deps),
        useLayoutEffect: (fn: any, deps?: unknown[]) =>
          activeHarness.hooksReact.useLayoutEffect(fn, deps),
      };
      const stableT = (key: string) => key;
      const Stub = ({ children }: any) => RealReact.createElement('div', null, children);
      const authState = {
        user: { id: 'u1', name: 'Owner' },
        currentTenant: { id: 1, role: 'owner', permission_ids: ['settings.manage'] },
      };

      installFrontendResolveHook();
      Module._load = function (request: string, parent: any, isMain: boolean) {
        if (request === 'react') return delegatingReact;
        if (request === 'react/jsx-runtime') return RealJsxRuntime;
        if (request === 'use-intl') return { useTranslations: () => stableT };
        if (request === 'lucide-react') return new Proxy({}, { get: () => () => null });
        if (request === 'next/navigation') {
          return {
            usePathname: () => '/settings',
            useRouter: () => ({ push: () => {}, replace: () => {} }),
          };
        }
        if (request === 'radix-ui') {
          return {
            Popover: { Root: Stub, Anchor: Stub, Portal: Stub, Content: Stub },
          };
        }
        if (request === '@/store/auth') {
          const useAuthStoreMock: any = (sel?: (s: any) => any) =>
            typeof sel === 'function' ? sel(authState) : authState;
          useAuthStoreMock.getState = () => authState;
          return { useAuthStore: useAuthStoreMock };
        }
        if (request === '@/store/pos-settings') {
          return { usePosSettingsStore: (sel?: (s: any) => any) => (sel ? sel({}) : {}) };
        }
        if (request === '@/lib/demo') return { isDemoMode: () => false };
        if (request === '@/lib/onboarding') return { canUseOnboardingForTenant: () => false };
        if (request === '@/hooks/usePosKeyboardShortcuts') return { isTypingTarget: () => false };
        if (request === '@/lib/utils') return { normalizePathname: (p: string) => p };
        if (request === './TourHelpButton') return { TourHelpButton: () => null };
        if (request === '@/lib/tour/tours') {
          return {
            FULL_TOUR_ID: 'full',
            PRACTICE_SKIP_LABEL: 'Skip',
            getTour: () => ({
              id: 'settings',
              title: 'Settings',
              steps: [
                {
                  id: 'payments-step',
                  title: 'Payments',
                  body: 'Configure payment methods.',
                  route: '/settings',
                  before: ['settings-tab-payments'],
                  target: 'settings-payment-methods',
                },
                {
                  id: 'next-step',
                  title: 'Next',
                  body: 'Next step.',
                  route: '/settings',
                },
              ],
            }),
          };
        }
        if (request === '@/lib/tour/engine') {
          return {
            OFFER_KEY: 'offer',
            START_EVENT: 'flo:tour-start',
            effectiveMode: () => 'explain',
            isTaskDone: () => false,
            readProgress: () => null,
            resolveSteps: (tour: any) => tour.steps,
            routeSettled: () => true,
            startTour: () => {},
            watchedTarget: () => undefined,
            writeProgress: () => {},
          };
        }
        return originalLoad.apply(this, [request, parent, isMain]);
      };

      const tourHostPath = path.resolve(ROOT, 'frontend/src/components/tour/TourHost.tsx');
      delete require.cache[tourHostPath];
      const { TourHost } = require(tourHostPath);

      activeHarness.render(TourHost, {});
      fakeWindow.dispatchEvent(
        new (globalThis as any).CustomEvent('flo:tour-start', {
          detail: { id: 'settings', mode: 'explain' },
        }),
      );
      activeHarness.render(TourHost, {});

      const stepTimers = async (count: number) => {
        for (let i = 0; i < count; i++) {
          const batch = [...timers.entries()];
          timers.clear();
          for (const [, entry] of batch) {
            fakeNow += entry.ms || 0;
            entry.cb();
          }
          await Promise.resolve();
          await Promise.resolve();
        }
      };

      // Hold the skeleton visible for 40 ticks (~4000ms > 3000ms TARGET_WAIT_MS)
      await stepTimers(40);
      let tree = activeHarness.render(TourHost, {});
      let markup = renderToStaticMarkup(tree);
      assert.ok(
        !markup.includes('Next step.'),
        'TourHost must not skip payments-step while lazy SettingsTabSkeleton is mounted',
      );

      // Lazy Payments chunk finishes mounting after 4s
      skeletonVisible = false;
      targetMounted = true;
      await stepTimers(3);
      tree = activeHarness.render(TourHost, {});
      markup = renderToStaticMarkup(tree);
      assert.ok(
        markup.includes('Configure payment methods.'),
        'TourHost must resolve and display payments-step once the delayed lazy panel mounts',
      );
      activeHarness.cleanupAll();

      // Second run: a permanently stuck skeleton must hit the 30s ceiling and advance instead of hanging.
      const stuckHarness = createStatefulHarness();
      activeHarness = stuckHarness;
      skeletonVisible = true;
      targetMounted = false;
      timers.clear();
      stuckHarness.render(TourHost, {});
      fakeWindow.dispatchEvent(
        new (globalThis as any).CustomEvent('flo:tour-start', {
          detail: { id: 'settings', mode: 'explain' },
        }),
      );
      stuckHarness.render(TourHost, {});
      // Advance ~35s (350 ticks * 100ms > 30s LAZY_PANEL_MAX_WAIT_MS + 3s TARGET_WAIT_MS)
      await stepTimers(350);
      const stuckTree = stuckHarness.render(TourHost, {});
      const stuckMarkup = renderToStaticMarkup(stuckTree);
      assert.ok(
        stuckMarkup.includes('Next step.'),
        'TourHost must advance past a stuck lazy skeleton once the 30s wait ceiling expires',
      );
      stuckHarness.cleanupAll();
    } finally {
      Date.now = originalDateNow;
      (globalThis as any).HTMLElement = originalHTMLElement;
      (globalThis as any).MouseEvent = originalMouseEvent;
      (globalThis as any).DOMRect = originalDOMRect;
      (globalThis as any).CustomEvent = originalCustomEvent;
    }
  });
}

async function testSettingsTabErrorBoundaryIsolatesAndRecovers() {
  // SettingsTabErrorBoundary must isolate tab chunk/render errors, allow retry, reset on tab
  // switches, and keep retryNonce stable across normal tab switches so force-mounted tabs survive.
  await withMockEnv(async () => {
    const { fakeWindow, fakeDocument } = createBaseDomEnv();
    (globalThis as any).window = fakeWindow;
    (globalThis as any).document = fakeDocument;

    installFrontendResolveHook();
    Module._load = function (request: string, parent: any, isMain: boolean) {
      if (request === 'react') return RealReact;
      if (request === 'react/jsx-runtime') return RealJsxRuntime;
      if (request === '@/components/ui/button') {
        return {
          Button: ({ children, ...rest }: any) => RealReact.createElement('button', rest, children),
        };
      }
      return originalLoad.apply(this, [request, parent, isMain]);
    };

    const boundaryPath = path.resolve(
      ROOT,
      'frontend/src/components/settings/SettingsTabErrorBoundary.tsx',
    );
    delete require.cache[boundaryPath];
    const { SettingsTabErrorBoundary } = require(boundaryPath);

    const initialProps = {
      resetKey: 'payments',
      errorMessage: 'Something went wrong',
      retryLabel: 'Retry',
      children: RealReact.createElement('div', { 'data-testid': 'tab-child' }, 'Payments'),
    };
    const instance = new SettingsTabErrorBoundary(initialProps);
    instance.setState = (updater: any) => {
      const patch =
        typeof updater === 'function' ? updater(instance.state, instance.props) : updater;
      instance.state = { ...instance.state, ...patch };
    };

    const okTree = instance.render();
    assert.equal(okTree.key, '0', 'Initial retryNonce key starts at 0');
    assert.ok(
      renderToStaticMarkup(okTree).includes('data-testid="tab-child"'),
      'Renders children when healthy',
    );

    // Normal tab switch without error must not change retryNonce (preserves forceMount state)
    const prevProps = instance.props;
    instance.props = { ...initialProps, resetKey: 'updates' };
    instance.componentDidUpdate(prevProps);
    assert.equal(
      instance.render().key,
      '0',
      'Normal tab switch without error must keep retryNonce unchanged',
    );

    // Simulated chunk/render error transitions into isolated error card
    instance.state = { ...instance.state, ...SettingsTabErrorBoundary.getDerivedStateFromError() };
    const errorTree = instance.render();
    const errorMarkup = renderToStaticMarkup(errorTree);
    assert.ok(
      errorMarkup.includes('data-testid="settings-tab-error"'),
      'Error state renders isolated settings-tab-error alert card',
    );
    assert.ok(
      errorMarkup.includes('Something went wrong'),
      'Error state displays localized message',
    );
    assert.ok(errorMarkup.includes('Retry'), 'Error state displays localized retry button');

    // Clicking Retry clears error state and bumps retryNonce to remount the failed lazy tab
    const retryBtn = collectElements(errorTree, (el) => el.type === 'button')[0];
    assert.ok(retryBtn, 'Retry button rendered inside error fallback');
    retryBtn.props.onClick();
    assert.equal(instance.state.hasError, false, 'Retry clears hasError');
    assert.equal(instance.render().key, '1', 'Retry increments retryNonce to remount children');

    // Switching tabs while in error state clears hasError automatically
    instance.state = { ...instance.state, ...SettingsTabErrorBoundary.getDerivedStateFromError() };
    const erroredProps = instance.props;
    instance.props = { ...instance.props, resetKey: 'store' };
    instance.componentDidUpdate(erroredProps);
    assert.equal(instance.state.hasError, false, 'Changing resetKey clears error state');
  });
}

async function testPrintersBoundaryIsolatedFromOtherTabFailures() {
  // Force-mounted PrintersSettingsTab must sit in its own dedicated SettingsTabErrorBoundary
  // outside the active-tab boundary so switching tabs or throwing on another tab never unmounts it.
  await withMockEnv(async () => {
    const { fakeWindow, fakeDocument } = createBaseDomEnv();
    (globalThis as any).window = fakeWindow;
    (globalThis as any).document = fakeDocument;

    const harness = createStatefulHarness();
    const ctx = createSettingsPageMockContext({ initialSearch: 'tab=receipts-printers', harness });

    // Visit receipts-printers so force-mounted PrintersSettingsTab mounts
    const printersTree = harness.render(ctx.SettingsPage, {});
    await ctx.flushDynamicLoads();

    // Switch to payments while PrintersSettingsTab stays force-mounted in hidden TabsContent
    const paymentsNavBtn = collectElements(
      printersTree,
      (el) => el.type === 'button' && el.props?.['data-tour'] === 'settings-tab-payments',
    )[0];
    assert.ok(paymentsNavBtn, 'Payments nav button rendered');
    paymentsNavBtn.props.onClick();

    const paymentsTree = harness.render(ctx.SettingsPage, {});
    await ctx.flushDynamicLoads();

    const boundaryPath = path.resolve(
      ROOT,
      'frontend/src/components/settings/SettingsTabErrorBoundary.tsx',
    );
    const { SettingsTabErrorBoundary } = require(boundaryPath);

    const boundaries = collectElements(paymentsTree, (el) => el.type === SettingsTabErrorBoundary);
    const activeTabBoundary = boundaries.find((el) => el.props?.resetKey === 'payments');
    const printersBoundary = boundaries.find((el) => el.props?.resetKey === undefined);

    assert.ok(
      activeTabBoundary,
      'Non-printers tabs wrapped in SettingsTabErrorBoundary keyed by activeTab',
    );
    assert.ok(
      printersBoundary,
      'PrintersSettingsTab wrapped in its own dedicated SettingsTabErrorBoundary without activeTab resetKey',
    );

    const printersInsideActiveBoundary = collectElements(
      activeTabBoundary.props.children,
      (el) =>
        el.props?.['data-tab-value'] === 'receipts-printers' ||
        el.props?.['data-dynamic-mounted'] === 'PrintersSettingsTab',
    );
    assert.equal(
      printersInsideActiveBoundary.length,
      0,
      'Force-mounted receipts-printers TabsContent must stay outside the active-tab error boundary',
    );

    const printersInsideOwnBoundary = collectElements(
      printersBoundary.props.children,
      (el) => el.props?.['data-dynamic-mounted'] === 'PrintersSettingsTab',
    );
    assert.equal(
      printersInsideOwnBoundary.length,
      1,
      'PrintersSettingsTab remains mounted inside its own dedicated error boundary while on another tab',
    );
    await ctx.flushDynamicLoads();
    harness.cleanupAll();
  });
}

async function runBehavioralTests() {
  await testLazyLoadingContract();
  await testExtractedTabsRenderCatalogAnchors();
  await testSearchHighlightWaitsForLazyChunkLoad();
  await testUnmountSafeSettingsPersistence();
  await testKitchenStationsRemountPendingSaveGuard();
  await testPosSortPreferenceSurvivesRemountAndIgnoresStaleRead();
  await testUpdatesTabHoldsSkeletonWhileElectronProbePending();
  await testTourHostWaitsForLazySettingsSkeleton();
  await testSettingsTabErrorBoundaryIsolatesAndRecovers();
  await testPrintersBoundaryIsolatedFromOtherTabFailures();
  console.log('✓ settings-search unit tests passed');
}

runBehavioralTests().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
