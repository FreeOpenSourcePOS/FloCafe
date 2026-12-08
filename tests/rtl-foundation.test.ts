/**
 * Consolidated RTL/LTR UI foundation and screen regression test (Batches C-F, Refs #241).
 *
 * Covers the shared direction foundation plus Setup/Auth/Settings, Dashboard/POS,
 * and KDS/Server App/WhatsApp surfaces in a single pass:
 *
 *   1. Shared `ui/` and `layout/` primitives plus all audited operational screens
 *      must not use physical left/right Tailwind utilities outside explicit allowlists.
 *   2. Directional icons (`ArrowLeft`/`ArrowRight`/`ChevronLeft`/`ChevronRight`)
 *      must carry `.rtl-flip`, and icon-before-text gaps in Dashboard/POS screens
 *      must use logical `me-*` rather than `ms-*`.
 *   3. `globals.css` defines `.ltr-island` and `[dir="rtl"] .rtl-flip`.
 *   4. Executable component and helper checks: `Ltr`, `getBrowserLanguage`,
 *      `DirectionalToaster`, `AddonGroupsPage` redirect, `KdsHtmlLang` / `HtmlLangSync`,
 *      `getLanguageDirection`, localized Persian/Urdu/KDS/Server App keys,
 *      `fetchServerInfo`, and LAN-safe `createPaymentIdempotencyKey` send nonce.
 *
 * Run: npm run test:rtl-foundation
 */

import * as fs from 'fs';
import * as path from 'path';

const ROOT = path.join(__dirname, '..');
const UI_DIR = path.join(ROOT, 'frontend/src/components/ui');
const LAYOUT_DIR = path.join(ROOT, 'frontend/src/components/layout');
const GLOBALS_CSS = path.join(ROOT, 'frontend/src/app/globals.css');

const storage = new Map<string, string>();
const dummyStorage = {
  getItem: (k: string) => storage.get(k) ?? null,
  setItem: (k: string, v: string) => {
    storage.set(k, String(v));
  },
  removeItem: (k: string) => {
    storage.delete(k);
  },
  clear: () => {
    storage.clear();
  },
};
(global as any).localStorage = dummyStorage;

const Module = require('module');
const frontendRequire = Module.createRequire(path.join(ROOT, 'frontend/package.json'));

/** Batch D: Setup, Auth, and Settings screens. */
const SETUP_AUTH_SETTINGS_FILES = [
  'frontend/src/app/setup/page.tsx',
  'frontend/src/app/auth/login/page.tsx',
  'frontend/src/app/auth/recover/page.tsx',
  'frontend/src/app/(dashboard)/settings/page.tsx',
  'frontend/src/components/settings/AboutSettingsTab.tsx',
  'frontend/src/components/settings/AccountSettingsTab.tsx',
  'frontend/src/components/settings/AppearanceSettingsTab.tsx',
  'frontend/src/components/settings/DiscountsSettingsTab.tsx',
  'frontend/src/components/settings/KdsSettingsTab.tsx',
  'frontend/src/components/settings/KitchenStationsSettingsTab.tsx',
  'frontend/src/components/settings/LoyaltySettingsTab.tsx',
  'frontend/src/components/settings/MobileAccessSettingsTab.tsx',
  'frontend/src/components/settings/PosWorkflowSettingsTab.tsx',
  'frontend/src/components/settings/PrivacySettingsTab.tsx',
  'frontend/src/components/settings/ServerAppSettingsTab.tsx',
  'frontend/src/components/settings/SettingsTabErrorBoundary.tsx',
  'frontend/src/components/settings/SettingsTabSkeleton.tsx',
  'frontend/src/components/settings/UpdatesSettingsTab.tsx',
  'frontend/src/components/settings/TaxConfigurationPanel.tsx',
  'frontend/src/components/settings/PaymentMethodsSettings.tsx',
  'frontend/src/components/settings/InitializeDatabaseDialog.tsx',
  'frontend/src/components/settings/HealthCheckDialog.tsx',
  'frontend/src/components/settings/MasterPinPrompt.tsx',
  'frontend/src/components/settings/WhatsAppEnableCard.tsx',
];

/** Batch E: Dashboard, POS, and common operational screens. */
const DASHBOARD_POS_COMMON_FILES = [
  'frontend/src/app/(dashboard)/pos/page.tsx',
  'frontend/src/app/(dashboard)/dashboard/page.tsx',
  'frontend/src/app/(dashboard)/orders/page.tsx',
  'frontend/src/app/(dashboard)/products/page.tsx',
  'frontend/src/app/(dashboard)/customers/page.tsx',
  'frontend/src/app/(dashboard)/tables/page.tsx',
  'frontend/src/components/pos/CartPanel.tsx',
  'frontend/src/components/pos/OrderDetailsDrawer.tsx',
  'frontend/src/components/pos/ProductGrid.tsx',
  'frontend/src/components/pos/PosTopbar.tsx',
  'frontend/src/components/pos/TaxBreakdown.tsx',
  'frontend/src/components/pos/PaymentModal.tsx',
  'frontend/src/components/pos/PrepaidCheckoutModal.tsx',
  'frontend/src/components/pos/TablePickerModal.tsx',
  'frontend/src/components/pos/TableCheckoutModal.tsx',
  'frontend/src/components/pos/AddonModal.tsx',
  'frontend/src/components/pos/CustomerSearch.tsx',
  'frontend/src/components/pos/CustomerTopItems.tsx',
  'frontend/src/components/pos/EditCustomerModal.tsx',
  'frontend/src/components/pos/PrinterStatus.tsx',
  'frontend/src/components/pos/SplitCheckModal.tsx',
  'frontend/src/components/orders/OrderHistoryGrid.tsx',
  'frontend/src/components/products/ImageUploader.tsx',
];

/** Batch F: KDS, Server App, and WhatsApp screens. */
const KDS_SERVER_WHATSAPP_FILES = [
  'frontend/src/app/kds-standalone/page.tsx',
  'frontend/src/app/kds-standalone/layout.tsx',
  'frontend/src/components/kds/KdsHeader.tsx',
  'frontend/src/components/kds/KdsKanbanBoard.tsx',
  'frontend/src/components/kds/KdsTabsView.tsx',
  'frontend/src/components/kds/KdsColumn.tsx',
  'frontend/src/components/kds/KdsItemModal.tsx',
  'frontend/src/components/kds/KdsLoginForm.tsx',
  'frontend/src/components/kds/KdsWorkspace.tsx',
  'frontend/src/components/kds/ElapsedTime.tsx',
  'frontend/src/components/kds/KdsHtmlLang.tsx',
  'frontend/src/app/(dashboard)/kds/page.tsx',
  'frontend/src/app/server-standalone/page.tsx',
  'frontend/src/app/server-standalone/layout.tsx',
  'frontend/src/app/(dashboard)/whatsapp/page.tsx',
];

const ALL_LANGUAGES = [
  'en',
  'es',
  'fr',
  'pt',
  'ru',
  'fa',
  'ur',
  'it',
  'ja',
  'zh',
  'zh-tw',
  'ko',
  'id',
  'nl',
  'hi',
  'bn',
  'sq',
  'vi',
  'th',
  'ne',
  'ha',
  'jv',
  'mr',
  'sw',
  'pa',
  'te',
  'ta',
  'uk',
] as const;

const LTR_LANGUAGES = ALL_LANGUAGES.filter((l) => l !== 'fa' && l !== 'ur');

const PHYSICAL_UTIL_RE =
  /\b(ml|mr|pl|pr|border-l|border-r|rounded-l|rounded-r|left|right)-[0-9a-zA-Z.]+|\btext-(left|right)\b/g;

/** Per-file allowlist of genuinely intentional physical utilities (keyed by repo-relative path). */
const ALLOWLIST: Record<string, string[]> = {
  'frontend/src/components/ui/drawer.tsx': [
    'right-0', // vaul drawer side="right" (explicit physical placement)
    'left-0', // vaul drawer side="left" (explicit physical placement)
  ],
  'frontend/src/components/ui/sheet.tsx': [
    'right-0', // sheet side="right" (explicit physical placement)
    'left-0', // sheet side="left" (explicit physical placement)
  ],
  'frontend/src/components/ui/sidebar.tsx': [
    'left-0', // sidebar side="left" positioning (explicit physical side)
    'right-0', // sidebar side="right" positioning (explicit physical side)
    'right-4', // sidebar rail offset (-right-4)
    'left-1', // sidebar rail center guide (after:left-1/2)
    'left-full', // sidebar rail offcanvas guide (after:left-full)
    'right-2', // sidebar rail offcanvas offset (-right-2)
    'left-2', // sidebar rail offcanvas offset (-left-2)
    'ml-0', // sidebar inset margin next to the physical sidebar
    'ml-2', // sidebar inset collapsed margin next to the physical sidebar
  ],
  'frontend/src/app/(dashboard)/settings/page.tsx': [
    // Fixed "unsaved changes" save bar centered with `left-1/2 -translate-x-1/2`.
    'left-1',
  ],
};

const SKIP_SHARED_FILES = new Set(['Ltr.tsx']);

function assert(condition: boolean, msg: string): void {
  if (!condition) throw new Error(`Assertion failed: ${msg}`);
}

function scanPhysicalUtilities(
  relPath: string,
  src: string,
  stripSideEntryAnimations: boolean,
): string[] {
  const cleaned = stripSideEntryAnimations
    ? src.replace(/data-\[side=[^\]]+\]:slide-in-from-(right|left)-[0-9a-zA-Z.]+/g, '')
    : src;
  const matches = cleaned.match(PHYSICAL_UTIL_RE) ?? [];
  const allowed = ALLOWLIST[relPath] ?? [];
  const violations = [...new Set(matches)].filter((m) => !allowed.includes(m));
  if (violations.length) {
    console.error(`\nPhysical direction utilities in ${relPath}:`);
    for (const v of violations) console.error(`  - ${v}`);
    assert(false, `physical direction utilities remain in ${relPath}`);
  }
  return matches;
}

function loadFrontendModules() {
  let routerReplacedRoute = '';
  const routerMock = {
    replace: (target: string) => {
      routerReplacedRoute = target;
    },
    push: (target: string) => {
      routerReplacedRoute = target;
    },
  };

  const moduleApi = require('module') as {
    _resolveFilename: (...args: any[]) => string;
    _load: (...args: any[]) => any;
  };
  const originalResolveFilename = moduleApi._resolveFilename;
  const originalLoad = moduleApi._load;

  moduleApi._resolveFilename = function (
    request: string,
    parent: any,
    isMain: boolean,
    options?: any,
  ) {
    let resolvedRequest = request;
    if (request === '@countries') {
      resolvedRequest = path.resolve(ROOT, 'main/countries.ts');
    } else if (request.startsWith('@/')) {
      resolvedRequest = path.resolve(ROOT, 'frontend/src', request.slice(2));
    } else if (request.startsWith('@print/')) {
      resolvedRequest = path.resolve(ROOT, 'shared/print', request.slice('@print/'.length));
    }
    return originalResolveFilename.call(this, resolvedRequest, parent, isMain, options);
  };

  moduleApi._load = function (request: string, parent: any, isMain: boolean) {
    if (request === 'next/navigation') {
      return {
        useRouter: () => routerMock,
        useSearchParams: () => new URLSearchParams(),
      };
    }
    return originalLoad.call(this, request, parent, isMain);
  };

  try {
    const React = frontendRequire('react') as typeof import('react');
    const ReactDOMServer = frontendRequire('react-dom/server') as typeof import('react-dom/server');
    const { IntlProvider } = frontendRequire('use-intl');
    const { createTranslator } = frontendRequire('use-intl/core');
    const api = require('../frontend/src/lib/api').default;
    const AddonGroupsPage = require('../frontend/src/app/(dashboard)/addon-groups/page').default;
    const faMessages = require('../frontend/src/lib/i18n/messages/fa.json');
    const { DirectionalToaster } = require('../frontend/src/components/layout/DirectionalToaster');
    const { usePosSettingsStore } = require('../frontend/src/store/pos-settings');
    const { Ltr } = require('../frontend/src/components/layout/Ltr');
    const { KdsHtmlLang } = require('../frontend/src/components/kds/KdsHtmlLang');
    const { HtmlLangSync } = require('../frontend/src/components/layout/HtmlLangSync');
    const i18nModule = require('../frontend/src/lib/i18n');
    const { createPaymentIdempotencyKey } = frontendRequire('./src/lib/payment-idempotency');
    return {
      React,
      ReactDOMServer,
      IntlProvider,
      createTranslator,
      api,
      AddonGroupsPage,
      faMessages,
      DirectionalToaster,
      usePosSettingsStore,
      Ltr,
      KdsHtmlLang,
      HtmlLangSync,
      i18nModule,
      createPaymentIdempotencyKey,
      getRouterReplacedRoute: () => routerReplacedRoute,
      resetRouterReplacedRoute: () => {
        routerReplacedRoute = '';
      },
    };
  } finally {
    moduleApi._resolveFilename = originalResolveFilename;
    moduleApi._load = originalLoad;
  }
}

function withNavigatorLanguage(
  lang: string | undefined,
  fn: () => void,
  languages?: string[],
): void {
  const originalDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  const originalNav = (globalThis as any).navigator;
  try {
    Object.defineProperty(globalThis, 'navigator', {
      value: lang !== undefined ? { language: lang, languages: languages ?? [lang] } : undefined,
      configurable: true,
      writable: true,
    });
    fn();
  } finally {
    if (originalDescriptor) {
      Object.defineProperty(globalThis, 'navigator', originalDescriptor);
    } else {
      Object.defineProperty(globalThis, 'navigator', {
        value: originalNav,
        configurable: true,
        writable: true,
      });
    }
  }
}

async function run(): Promise<void> {
  console.log('RTL/LTR foundation and screen checks (consolidated Batches C-F):');

  // 1. Single-pass physical-utility, directional-icon, and icon-before-text scan.
  const sourceCache = new Map<string, string>();
  const readSource = (relPath: string): string => {
    let cached = sourceCache.get(relPath);
    if (cached === undefined) {
      cached = fs.readFileSync(path.join(ROOT, relPath), 'utf8');
      sourceCache.set(relPath, cached);
    }
    return cached;
  };

  let sharedAllowlisted = 0;
  for (const dir of [UI_DIR, LAYOUT_DIR]) {
    for (const file of fs
      .readdirSync(dir)
      .filter((f) => f.endsWith('.tsx'))
      .sort()) {
      if (SKIP_SHARED_FILES.has(file)) continue;
      const relPath = path.relative(ROOT, path.join(dir, file)).split(path.sep).join('/');
      sharedAllowlisted += new Set(scanPhysicalUtilities(relPath, readSource(relPath), true)).size;
    }
  }

  let screenAllowlisted = 0;
  for (const relPath of [
    ...SETUP_AUTH_SETTINGS_FILES,
    ...DASHBOARD_POS_COMMON_FILES,
    ...KDS_SERVER_WHATSAPP_FILES,
  ]) {
    screenAllowlisted += scanPhysicalUtilities(relPath, readSource(relPath), false).length;
  }
  console.log(
    `  ✓ shared + screen components use logical direction utilities (${sharedAllowlisted} shared + ${screenAllowlisted} screen allowlisted cases)`,
  );

  // Directional navigation arrows/chevrons carry `.rtl-flip`.
  const checkDirectionalIcons = (files: string[], iconPattern: RegExp, tagPattern: RegExp) => {
    let count = 0;
    for (const file of files) {
      const src = readSource(file);
      if (!iconPattern.test(src)) continue;
      count += 1;
      for (const match of src.matchAll(tagPattern)) {
        if (!match[0].includes('rtl-flip')) {
          const line = src.slice(0, match.index ?? 0).split('\n').length;
          assert(
            false,
            `${file}:${line} uses a directional icon without rtl-flip: ${match[0].trim()}`,
          );
        }
      }
    }
    return count;
  };

  const arrowCountD = checkDirectionalIcons(
    SETUP_AUTH_SETTINGS_FILES,
    /\bArrow(Left|Right)\b/,
    /<Arrow(Left|Right)\b(?:[^>"'<]|"[^"]*"|'[^']*')*>/g,
  );
  const iconCountEF = checkDirectionalIcons(
    [...DASHBOARD_POS_COMMON_FILES, ...KDS_SERVER_WHATSAPP_FILES],
    /\b(ArrowLeft|ArrowRight|ChevronLeft|ChevronRight)\b/,
    /<(ArrowLeft|ArrowRight|ChevronLeft|ChevronRight)\b(?:[^>"'<]|"[^"]*"|'[^']*')*>/g,
  );
  console.log(
    `  ✓ directional icons carry rtl-flip (${arrowCountD + iconCountEF} file(s) with directional icons)`,
  );

  // Icons rendered before their label in Dashboard/POS screens must use `me-*`, never `ms-*`.
  const iconBeforeTextRe =
    /<[A-Z][A-Za-z]*\s+size=\{[0-9]+\}\s+className="[^"]*\bms-[0-9][^"]*"\s*\/>\s*(?:\{|[A-Za-z]|["'])/;
  for (const file of DASHBOARD_POS_COMMON_FILES) {
    const lines = readSource(file).split('\n');
    lines.forEach((line, i) => {
      if (iconBeforeTextRe.test(line)) {
        assert(
          false,
          `${file}:${i + 1} icon-before-text uses ms-* (inline-start) instead of me-*: ${line.trim()}`,
        );
      }
    });
  }
  console.log('  ✓ icon-before-text gaps use me-* (inline-end), not ms-*');

  // 2. globals.css defines the RTL foundation rules.
  const css = fs.readFileSync(GLOBALS_CSS, 'utf8');
  assert(css.includes('.ltr-island'), 'globals.css missing .ltr-island rule');
  assert(
    /\{\s*direction:\s*ltr;\s*unicode-bidi:\s*isolate;\s*\}/.test(css),
    '.ltr-island must set direction:ltr and unicode-bidi:isolate',
  );
  assert(/\[dir="rtl"\]\s*\.rtl-flip/.test(css), 'globals.css missing [dir="rtl"] .rtl-flip rule');
  assert(/scaleX\(-1\)/.test(css), '.rtl-flip must mirror with scaleX(-1)');
  console.log('  ✓ globals.css defines .ltr-island and .rtl-flip');

  // 3. Load shared frontend modules once and prime all locale bundles once.
  const {
    React,
    ReactDOMServer,
    IntlProvider,
    createTranslator,
    api,
    AddonGroupsPage,
    faMessages,
    DirectionalToaster,
    usePosSettingsStore,
    Ltr,
    KdsHtmlLang,
    HtmlLangSync,
    i18nModule,
    createPaymentIdempotencyKey,
    getRouterReplacedRoute,
    resetRouterReplacedRoute,
  } = loadFrontendModules();

  for (const lang of ALL_LANGUAGES) {
    await i18nModule.loadLocaleMessages(lang);
  }
  (React as any).useSyncExternalStore = (_subscribe: any, getSnapshot: () => any) => getSnapshot();

  // 4. Ltr component rendering across foundation, Settings, POS, and KDS/Server/WhatsApp values.
  assert(typeof Ltr === 'function', 'Ltr component must be exported as a function');
  const renderLtr = (props: Record<string, any> | null, children: any) =>
    ReactDOMServer.renderToStaticMarkup(React.createElement(Ltr, props, children));

  assert(
    renderLtr(null, 'user@example.com') ===
      '<span dir="ltr" class="ltr-island">user@example.com</span>',
    'Ltr default span render',
  );
  assert(
    renderLtr({ className: 'font-mono text-sm' }, '192.168.1.1') ===
      '<span dir="ltr" class="ltr-island font-mono text-sm">192.168.1.1</span>',
    'Ltr merges custom className',
  );
  assert(
    renderLtr({ as: 'div', className: 'text-xs' }, 'PAIR-1234') ===
      '<div dir="ltr" class="ltr-island text-xs">PAIR-1234</div>',
    'Ltr supports as="div"',
  );
  const propsRender = renderLtr(
    { id: 'email-link', 'data-testid': 'user-email', title: 'User Email' },
    'test@domain.com',
  );
  assert(
    propsRender.includes('dir="ltr"') &&
      propsRender.includes('class="ltr-island"') &&
      propsRender.includes('id="email-link"') &&
      propsRender.includes('data-testid="user-email"') &&
      propsRender.includes('title="User Email"') &&
      propsRender.includes('test@domain.com'),
    `Ltr forwards HTML attributes, got: ${propsRender}`,
  );
  assert(
    renderLtr(null, React.createElement('strong', null, 'nested')) ===
      '<span dir="ltr" class="ltr-island"><strong>nested</strong></span>',
    'Ltr renders nested children',
  );
  assert(
    renderLtr(
      {
        as: 'a',
        href: 'http://192.168.1.5:3001',
        target: '_blank',
        rel: 'noopener noreferrer',
        className: 'block font-mono text-sm break-all',
      },
      'http://192.168.1.5:3001',
    ) ===
      '<a dir="ltr" class="ltr-island block font-mono text-sm break-all" href="http://192.168.1.5:3001" target="_blank" rel="noopener noreferrer">http://192.168.1.5:3001</a>',
    'Ltr as="a" isolates LAN URL anchors',
  );
  assert(
    renderLtr({ as: 'code', className: 'text-xs' }, 'cat_standard') ===
      '<code dir="ltr" class="ltr-island text-xs">cat_standard</code>',
    'Ltr as="code" isolates code values',
  );
  assert(
    renderLtr({ className: 'font-mono text-sm' }, '#ORD-2026-0042') ===
      '<span dir="ltr" class="ltr-island font-mono text-sm">#ORD-2026-0042</span>',
    'Ltr isolates order numbers',
  );
  assert(
    renderLtr(null, '+98 21 1234 5678') ===
      '<span dir="ltr" class="ltr-island">+98 21 1234 5678</span>',
    'Ltr isolates customer phone numbers',
  );
  assert(
    renderLtr({ as: 'code', className: 'text-xs' }, '192.168.1.100:9100') ===
      '<code dir="ltr" class="ltr-island text-xs">192.168.1.100:9100</code>',
    'Ltr isolates printer IP/port endpoints',
  );
  assert(
    renderLtr(null, 'VID:04B8') === '<span dir="ltr" class="ltr-island">VID:04B8</span>',
    'Ltr isolates device VID values',
  );
  assert(
    renderLtr({ as: 'span', className: 'px-1' }, 'TBL-4') ===
      '<span dir="ltr" class="ltr-island px-1">TBL-4</span>',
    'Ltr isolates table identifiers',
  );
  assert(
    renderLtr({ as: 'pre', className: 'text-xs font-mono' }, '{"table": 4, "guests": 2}') ===
      '<pre dir="ltr" class="ltr-island text-xs font-mono">{&quot;table&quot;: 4, &quot;guests&quot;: 2}</pre>',
    'Ltr isolates technical JSON payloads',
  );
  assert(
    renderLtr(null, '#101') === '<span dir="ltr" class="ltr-island">#101</span>',
    'Ltr isolates KDS order numbers',
  );
  assert(
    renderLtr(null, '05:32') === '<span dir="ltr" class="ltr-island">05:32</span>',
    'Ltr isolates KDS elapsed time',
  );
  assert(
    renderLtr({ className: 'font-mono tracking-widest' }, '7H3K-9Q2M') ===
      '<span dir="ltr" class="ltr-island font-mono tracking-widest">7H3K-9Q2M</span>',
    'Ltr isolates pairing codes',
  );
  assert(
    renderLtr(null, '+98 912 123 4567') ===
      '<span dir="ltr" class="ltr-island">+98 912 123 4567</span>',
    'Ltr isolates WhatsApp phone numbers',
  );
  assert(
    renderLtr(null, '$14.99') === '<span dir="ltr" class="ltr-island">$14.99</span>',
    'Ltr isolates Server App prices',
  );
  assert(
    renderLtr(null, 2) === '<span dir="ltr" class="ltr-island">2</span>',
    'Ltr isolates Server App quantities',
  );
  assert(
    renderLtr(
      {
        as: 'a',
        href: 'http://192.168.1.50:3001/server-standalone',
        className: 'block font-mono text-sm break-all',
        target: '_blank',
        rel: 'noopener noreferrer',
      },
      'http://192.168.1.50:3001/server-standalone',
    ) ===
      '<a dir="ltr" class="ltr-island block font-mono text-sm break-all" href="http://192.168.1.50:3001/server-standalone" target="_blank" rel="noopener noreferrer">http://192.168.1.50:3001/server-standalone</a>',
    'Ltr as="a" isolates Server App LAN URLs',
  );
  console.log(
    '  ✓ Ltr isolates all foundation, Settings, POS, KDS, Server App, and WhatsApp values',
  );

  // 5. getBrowserLanguage resolution across regional and script fallbacks.
  const browserLangCases: Array<[string | undefined, string, string[]?]> = [
    ['fa-IR', 'fa'],
    ['fa', 'fa'],
    ['fa-AF', 'fa'],
    ['ur-PK', 'ur'],
    ['ur', 'ur'],
    ['ur-IN', 'ur'],
    ['es-ES', 'es'],
    ['pt-BR', 'pt'],
    ['ru-RU', 'ru'],
    ['pt-PT', 'pt'],
    ['de-CH', 'de'],
    ['zh-TW-u-nu-latn', 'zh-tw'],
    ['zh-Hant-TW-u-ca-chinese', 'zh-tw'],
    ['zh-Hans-CN-u-nu-latn', 'zh'],
    ['zh-TW', 'zh-tw'],
    ['zh-Hant-TW', 'zh-tw'],
    ['zh', 'zh'],
    ['zh-CN', 'zh'],
    ['nl-NL', 'nl'],
    ['hi-IN', 'hi'],
    ['bn-BD', 'bn'],
    ['bn-IN', 'bn'],
    ['en-US', 'en'],
    ['fr-FR', 'fr'],
    ['sq-AL', 'sq'],
    ['sq', 'sq'],
    ['vi-VN', 'vi', ['vi-VN', 'en-US']],
    ['vi', 'vi'],
    ['th-TH', 'th'],
    ['th', 'th'],
    ['ne-NP', 'ne'],
    ['ne', 'ne'],
    ['hi-NP', 'hi'],
    ['ne-IN', 'ne'],
    ['ha-NG', 'ha'],
    ['ha', 'ha'],
    ['ha-NE', 'ha'],
    ['jv-ID', 'jv'],
    ['jv', 'jv'],
    ['mr-IN', 'mr'],
    ['mr', 'mr'],
    ['sw-KE', 'sw'],
    ['sw', 'sw'],
    ['sw-TZ', 'sw'],
    ['pa-IN', 'pa'],
    ['pa', 'pa'],
    ['pa-Guru-IN', 'pa'],
    ['te-IN', 'te'],
    ['te', 'te'],
    ['ta-IN', 'ta'],
    ['ta', 'ta'],
    ['ta-LK', 'ta'],
    ['uk-UA', 'uk'],
    ['uk', 'uk'],
    ['en-US', 'es', ['es-ES', 'en-US']],
    ['zz-ZZ', 'pt', ['zz-ZZ', 'pt-BR']],
    [undefined, 'en'],
  ];
  for (const [lang, expected, list] of browserLangCases) {
    withNavigatorLanguage(
      lang,
      () => {
        const actual = i18nModule.getBrowserLanguage();
        assert(
          actual === expected,
          `getBrowserLanguage(${String(lang)}${list ? `, ${JSON.stringify(list)}` : ''}) expected "${expected}", got "${actual}"`,
        );
      },
      list,
    );
  }
  console.log('  ✓ getBrowserLanguage resolves regional locales before primary-language fallbacks');

  // 6. DirectionalToaster placement and remount key across all RTL/LTR languages.
  function renderDirectionalToaster(locale: string): {
    position?: string;
    containerStyle?: any;
    markup: string;
    key?: string | null;
  } {
    let capturedProps: any;
    let capturedKey: string | null | undefined;
    function Probe() {
      const elem = DirectionalToaster();
      capturedProps = elem?.props;
      capturedKey = elem?.key;
      return elem;
    }
    const markup = ReactDOMServer.renderToStaticMarkup(
      React.createElement(IntlProvider, { locale }, React.createElement(Probe)),
    );
    return {
      position: capturedProps?.position,
      containerStyle: capturedProps?.containerStyle,
      markup,
      key: capturedKey,
    };
  }

  for (const rtlLang of ['fa', 'ur'] as const) {
    usePosSettingsStore.getState().setLanguage(rtlLang);
    const rendered = renderDirectionalToaster(i18nModule.getLanguageLocale(rtlLang));
    assert(
      rendered.position === 'top-left',
      `DirectionalToaster must set position="top-left" for ${rtlLang}, got: ${rendered.position}`,
    );
    assert(
      rendered.containerStyle?.top === 'calc(var(--flo-sidebar-block-start, 0px) + 16px)',
      `DirectionalToaster must set containerStyle.top with titlebar offset for ${rtlLang}`,
    );
    assert(
      typeof rendered.markup === 'string' && rendered.markup.length > 0,
      `DirectionalToaster must render static markup for ${rtlLang}`,
    );
    assert(
      rendered.key === 'rtl',
      `DirectionalToaster must key its Toaster "rtl" for ${rtlLang}, got: ${rendered.key}`,
    );
  }
  for (const ltrLang of LTR_LANGUAGES) {
    usePosSettingsStore.getState().setLanguage(ltrLang);
    const rendered = renderDirectionalToaster(i18nModule.getLanguageLocale(ltrLang));
    assert(
      rendered.position === 'top-right',
      `DirectionalToaster must set position="top-right" for ${ltrLang}, got: ${rendered.position}`,
    );
    assert(
      rendered.containerStyle?.top === 'calc(var(--flo-sidebar-block-start, 0px) + 16px)',
      `DirectionalToaster must set containerStyle.top with titlebar offset for ${ltrLang}`,
    );
    assert(
      typeof rendered.markup === 'string' && rendered.markup.length > 0,
      `DirectionalToaster must render static markup for ${ltrLang}`,
    );
    assert(
      rendered.key === 'ltr',
      `DirectionalToaster must key its Toaster "ltr" for ${ltrLang}, got: ${rendered.key}`,
    );
  }
  console.log(
    '  ✓ DirectionalToaster adapts placement and direction-remount key across all RTL/LTR locales',
  );

  // 7. Standalone document direction sync (KdsHtmlLang / HtmlLangSync) + getLanguageDirection.
  for (const lang of ALL_LANGUAGES) {
    usePosSettingsStore.getState().setLanguage(lang);
    const kdsMarkup = ReactDOMServer.renderToStaticMarkup(React.createElement(KdsHtmlLang));
    assert(kdsMarkup === '', `KdsHtmlLang must render null, got: ${kdsMarkup}`);
    const serverMarkup = ReactDOMServer.renderToStaticMarkup(
      React.createElement(
        IntlProvider,
        { locale: i18nModule.getLanguageLocale(lang) },
        React.createElement(HtmlLangSync),
      ),
    );
    assert(serverMarkup === '', `HtmlLangSync must render null, got: ${serverMarkup}`);
    const expectedDir = lang === 'fa' || lang === 'ur' ? 'rtl' : 'ltr';
    assert(
      i18nModule.getLanguageDirection(lang) === expectedDir,
      `${lang} must resolve to ${expectedDir}`,
    );
  }
  console.log(
    '  ✓ KdsHtmlLang, HtmlLangSync, and getLanguageDirection verified across all locales',
  );

  // 8. Translation keys for setup/settings Persian labels and KDS/Server App disabled states.
  const getTestTranslator = (lang: (typeof ALL_LANGUAGES)[number]) => {
    const messages = i18nModule.getCachedMessages(lang) ?? i18nModule.getCachedMessages('en') ?? {};
    return createTranslator({
      locale: i18nModule.getLanguageLocale(lang),
      messages,
    }) as unknown as (key: string, values?: Record<string, any>) => string;
  };
  for (const lang of ALL_LANGUAGES) {
    const t = getTestTranslator(lang);
    for (const key of [
      'setup.languagePersian',
      'settings.languageFa',
      'kds.disabledTitle',
      'kds.disabledHint',
      'serverApp.disabledTitle',
      'serverApp.disabledHint',
    ]) {
      const val = t(key);
      assert(Boolean(val && val !== key), `Translation key ${key} must resolve for ${lang}`);
    }
  }
  const tFa = getTestTranslator('fa');
  const tUr = getTestTranslator('ur');
  const tEn = getTestTranslator('en');
  assert(
    tUr('setup.welcome') === 'FloCafe میں خوش آمدید',
    'Urdu setup welcome message is localized',
  );
  assert(tFa('setup.languagePersian') === 'فارسی', 'setup.languagePersian in fa must be فارسی');
  assert(
    tFa('settings.languageFa') === 'فارسی (FA)',
    'settings.languageFa in fa must be فارسی (FA)',
  );
  assert(tEn('setup.languagePersian') === 'Persian', 'setup.languagePersian in en must be Persian');
  assert(
    tEn('settings.languageFa') === 'Persian (FA)',
    'settings.languageFa in en must be Persian (FA)',
  );
  assert(
    tFa('kds.disabledTitle') !== 'Kitchen Display is disabled',
    'kds.disabledTitle in Persian must be localized',
  );
  assert(
    !tFa('kds.disabledHint').includes('This business has turned off'),
    'kds.disabledHint in Persian must be localized',
  );
  assert(
    Boolean(tFa('serverApp.title') && tFa('serverApp.title') !== 'serverApp.title'),
    'serverApp.title in Persian must be localized',
  );
  assert(
    tFa('serverApp.disabledTitle') !== 'Server App is disabled',
    'serverApp.disabledTitle in Persian must be localized',
  );
  assert(tEn('serverApp.tableLabel', { name: '12' }) === 'Table 12', 'serverApp.tableLabel EN');
  const tableFa = tFa('serverApp.tableLabel', { name: '12' });
  assert(
    tableFa.includes('12') && tableFa !== 'Table 12',
    `serverApp.tableLabel FA substitution failed, got: ${tableFa}`,
  );
  const guestFa = tFa('serverApp.guestFallbackName', { last4: '5678' });
  assert(
    guestFa.includes('5678') && !guestFa.startsWith('Guest '),
    `serverApp.guestFallbackName FA substitution failed, got: ${guestFa}`,
  );
  console.log('  ✓ Setup, Settings, KDS, and Server App i18n keys verified across all locales');

  // 9. AddonGroupsPage compatibility redirect in RTL performs zero API calls.
  const originalUseState = React.useState;
  const originalUseEffect = React.useEffect;
  const originalApiGet = api.get;
  try {
    resetRouterReplacedRoute();
    let apiCallsCount = 0;
    api.get = (url: string) => {
      apiCallsCount += 1;
      throw new Error(`Unexpected API call to ${url}`);
    };
    const renderAddonGroupsPage = () => {
      let capturedTree: any;
      function AddonGroupsProbe() {
        capturedTree = AddonGroupsPage();
        return capturedTree;
      }
      const markup = ReactDOMServer.renderToStaticMarkup(
        React.createElement(
          IntlProvider,
          { locale: i18nModule.getLanguageLocale('fa'), messages: faMessages, timeZone: 'UTC' },
          React.createElement(AddonGroupsProbe),
        ),
      );
      return { tree: capturedTree, markup };
    };
    const { markup } = renderAddonGroupsPage();
    assert(apiCallsCount === 0, 'AddonGroupsPage compatibility redirect performs zero API reads');
    assert(
      markup.includes(faMessages.common.loading),
      `AddonGroupsPage compatibility redirect renders translated loading state in RTL, got: ${markup}`,
    );
    let effectRan = false;
    (React as any).useEffect = ((effect: () => void) => {
      effect();
      effectRan = true;
    }) as typeof React.useEffect;
    renderAddonGroupsPage();
    assert(effectRan, 'AddonGroupsPage executes redirect effect');
    assert(
      getRouterReplacedRoute() === '/products?tab=addons',
      `AddonGroupsPage redirects to canonical /products?tab=addons, got: ${getRouterReplacedRoute()}`,
    );
  } finally {
    (React as any).useState = originalUseState;
    (React as any).useEffect = originalUseEffect;
    api.get = originalApiGet;
  }
  console.log('  ✓ AddonGroupsPage compatibility redirect verified in RTL');

  // 10. Server App inherits tenant language via /api/server-app/info.
  const realFetch = global.fetch;
  const realWindow = (global as any).window;
  const fetchCalls: string[] = [];
  global.fetch = (async (input: any) => {
    fetchCalls.push(String(input));
    return {
      ok: true,
      json: async () => ({ language: 'fa', country: 'IR', kds_default_view: null }),
    };
  }) as any;
  (global as any).window = {};
  try {
    const info = await i18nModule.fetchServerInfo(
      'http://192.168.1.50:3002',
      1500,
      '/api/server-app/info',
    );
    assert(
      info.language === 'fa',
      `Server App info must resolve language 'fa', got: ${info.language}`,
    );
    assert(
      info.country === 'IR',
      `Server App info must resolve country 'IR', got: ${info.country}`,
    );
    assert(
      fetchCalls.length === 1 && fetchCalls[0] === 'http://192.168.1.50:3002/api/server-app/info',
      `Server App info must be fetched from /api/server-app/info, got: ${fetchCalls.join(', ')}`,
    );
  } finally {
    global.fetch = realFetch;
    (global as any).window = realWindow;
  }
  console.log('  ✓ Server App inherits tenant language via /api/server-app/info');

  // 11. LAN-safe send nonce in server-standalone/page.tsx.
  const serverAppPage = readSource('frontend/src/app/server-standalone/page.tsx');
  assert(
    !serverAppPage.includes('crypto.randomUUID'),
    'server-standalone/page.tsx must not call crypto.randomUUID directly (throws on plain-HTTP LAN)',
  );
  const sendDraftBody = serverAppPage.slice(
    serverAppPage.indexOf('async function sendDraft()'),
    serverAppPage.indexOf('const activeTable ='),
  );
  assert(
    sendDraftBody.includes('createPaymentIdempotencyKey()'),
    'sendDraft must generate its nonce via createPaymentIdempotencyKey',
  );
  assert(
    sendDraftBody.indexOf('createPaymentIdempotencyKey()') <
      sendDraftBody.indexOf('setSending(true)'),
    'sendDraft must compute its nonce before setSending(true)',
  );
  assert(
    typeof createPaymentIdempotencyKey() === 'string' && createPaymentIdempotencyKey().length > 0,
    'createPaymentIdempotencyKey must produce a key with no crypto argument',
  );
  const lanKeyA = createPaymentIdempotencyKey({ getRandomValues: (v: Uint32Array) => v.fill(7) });
  const lanKeyB = createPaymentIdempotencyKey({ getRandomValues: (v: Uint32Array) => v.fill(8) });
  assert(lanKeyA !== lanKeyB, 'LAN fallback keys must be unique per send attempt');
  console.log('  ✓ Server App send uses a LAN-safe nonce computed before Sending...');

  console.log('\n✅ All consolidated RTL/LTR checks passed.');
}

run().catch((err: Error) => {
  console.error(err);
  process.exit(1);
});
