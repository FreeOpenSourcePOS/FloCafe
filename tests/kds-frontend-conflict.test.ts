import * as assert from 'node:assert/strict';
import * as path from 'node:path';

const Module = require('node:module') as {
  createRequire: (filename: string) => NodeRequire;
  _resolveFilename: (...args: any[]) => string;
};
const frontendRequire = Module.createRequire(path.resolve(process.cwd(), 'frontend/package.json'));
const originalResolveFilename = Module._resolveFilename;
const frontendResolved = new Map<string, string>(
  [
    'react',
    'react/jsx-runtime',
    'react-dom',
    'react-dom/server',
    'use-intl',
    '@dnd-kit/dom',
    '@dnd-kit/react',
    'lucide-react',
    'react-hot-toast',
    'radix-ui',
    'clsx',
    'tailwind-merge',
    'class-variance-authority',
    'zustand',
    'zustand/middleware',
    'axios',
  ].map((pkg) => [pkg, frontendRequire.resolve(pkg)]),
);

Module._resolveFilename = function (request: string, parent: any, isMain: boolean, options?: any) {
  let resolvedRequest = frontendResolved.get(request) ?? request;
  if (request.startsWith('@/')) {
    resolvedRequest = path.resolve(process.cwd(), 'frontend/src', request.slice(2));
  } else if (request.startsWith('@print/')) {
    resolvedRequest = path.resolve(process.cwd(), 'shared/print', request.slice('@print/'.length));
  } else if (request.startsWith('@shared/')) {
    resolvedRequest = path.resolve(process.cwd(), 'shared', request.slice('@shared/'.length));
  }
  return originalResolveFilename.call(this, resolvedRequest, parent, isMain, options);
};

async function runTests() {
  const React = frontendRequire('react');
  const ReactDOMServer = frontendRequire('react-dom/server');
  try {
    const { IntlProvider } = frontendRequire('use-intl');
    const enMessages = require('../frontend/src/lib/i18n/messages/en.json');
    const { KdsKanbanBoard } = require('../frontend/src/components/kds/KdsKanbanBoard');
    const { KdsTabsView } = require('../frontend/src/components/kds/KdsTabsView');
    const { KdsItemModal } = require('../frontend/src/components/kds/KdsItemModal');
    const { KdsLoginForm } = require('../frontend/src/components/kds/KdsLoginForm');
    const {
      KdsHeader,
      resolveEffectiveKdsDark,
      subscribeSystemColorScheme,
    } = require('../frontend/src/components/kds/KdsHeader');
    const {
      STATUS_CONFIG,
      ORDER_TYPE_BADGE_STYLES,
    } = require('../frontend/src/hooks/useKdsConnection');
    const { useThemeMode } = require('../frontend/src/store/theme');
    const api = require('../frontend/src/lib/api').default;
    const { ThemeSync } = require('../frontend/src/components/layout/ThemeSync');
    const { useThemeModeToggle } = require('../frontend/src/hooks/useThemeModeToggle');
    const {
      KDS_THEME_OVERRIDE_KEY,
      clearKdsThemeOverride,
      fetchServerInfo,
      hydrateKdsThemeOverride,
      applyServerThemeInfo,
      isDashboardPosContext,
      useSyncServerLanguage,
    } = require('../frontend/src/lib/i18n/server-language');

    const sampleOrders = [
      {
        id: 101,
        order_number: 'KDS-1513',
        type: 'dine_in',
        created_at: '2026-11-08 15:00:00',
        special_instructions: 'Allergy table',
        table: { name: 'T4' },
        items: [
          {
            id: 1,
            order_id: 101,
            product_id: 'prod-burger',
            product_name: 'Smash Burger',
            quantity: 2,
            status: 'pending',
            addons: [
              { id: 'addon-cheese', name: 'Extra Cheese', quantity: 2 },
              { id: 'addon-bacon', name: 'Bacon', quantity: 1 },
            ],
            special_instructions: 'No onions',
          },
          {
            id: 2,
            order_id: 101,
            product_id: 'prod-latte',
            product_name: 'Latte',
            quantity: 1,
            status: 'voided',
            addons: [
              { id: 'addon-oat', name: 'Oat Milk', quantity: 2 },
              { id: 'addon-cinnamon', name: 'Cinnamon', quantity: 1 },
            ],
            special_instructions: 'Extra hot',
          },
        ],
      },
    ];

    const kanbanMarkup = ReactDOMServer.renderToStaticMarkup(
      React.createElement(
        IntlProvider,
        { locale: 'en', messages: enMessages, timeZone: 'UTC' },
        React.createElement(KdsKanbanBoard, {
          updating: null,
          updateItemStatus: async () => true,
          orders: sampleOrders,
        }),
      ),
    );

    assert.match(
      kanbanMarkup,
      /\+ Extra Cheese ×2/,
      'KDS Kanban card renders multi-quantity add-on name and quantity inline',
    );
    assert.match(
      kanbanMarkup,
      /\+ Bacon(?! ×)/,
      'KDS Kanban card renders single-quantity add-on name inline without ×1 suffix',
    );
    assert.match(
      kanbanMarkup,
      /&quot;No onions&quot;/,
      'KDS Kanban card renders item special instructions alongside add-on pills',
    );
    assert.doesNotMatch(
      kanbanMarkup,
      />\+2<\/span>/,
      'KDS Kanban card does not render redundant +count badge once add-on pills are inline',
    );
    assert.match(
      kanbanMarkup,
      /\+ Oat Milk ×2/,
      'KDS Kanban voided column renders multi-quantity add-on pill inline',
    );
    assert.match(
      kanbanMarkup,
      /\+ Cinnamon(?! ×)/,
      'KDS Kanban voided column renders single-quantity add-on pill inline',
    );
    assert.match(
      kanbanMarkup,
      /&quot;Extra hot&quot;/,
      'KDS Kanban voided column renders item special instructions inline',
    );
    assert.match(
      kanbanMarkup,
      /bg-blue-100\/90 text-blue-900 dark:bg-blue-950\/90 dark:text-blue-200/,
      'KDS Kanban add-on badges use borderless WCAG AA light and dark classes',
    );
    assert.match(
      kanbanMarkup,
      /border-s-3 border-red-500 bg-red-50 text-red-900 dark:bg-red-950\/90 dark:text-red-200/,
      'KDS Kanban item special instructions use high-contrast callout strip classes in light and dark mode',
    );
    assert.match(
      kanbanMarkup,
      /border-s-4 border-amber-500 bg-amber-50 text-amber-900 dark:bg-amber-950\/80 dark:text-amber-200/,
      'KDS Kanban order special instructions include WCAG AA dark mode classes',
    );
    assert.match(
      kanbanMarkup,
      /rounded-2xl bg-muted\/40 dark:bg-muted\/25/,
      'KDS Kanban columns use borderless tonal surface lanes',
    );
    assert.match(
      kanbanMarkup,
      /rounded-xl bg-card shadow-sm ring-1 ring-border\/50 border-t-4/,
      'KDS Kanban order cards use elevated ticket surface with border-t-4 status accent',
    );
    assert.match(
      kanbanMarkup,
      /divide-y divide-border\/40 -mx-1/,
      'KDS Kanban order items use hairline dividers instead of nested bordered boxes',
    );
    assert.match(
      kanbanMarkup,
      /border-transparent dark:border-transparent/,
      'KDS Kanban order cards use borderless order type badges in light and dark mode',
    );
    assert.doesNotMatch(
      kanbanMarkup,
      /rounded-xl border-2/,
      'KDS Kanban order cards do not have 4-sided border-2 outlines',
    );
    assert.doesNotMatch(
      kanbanMarkup,
      /rounded-t-lg border-2/,
      'KDS Kanban columns do not have border-2 outlines',
    );

    assert.doesNotMatch(
      kanbanMarkup,
      /opacity-80/,
      'KDS Kanban VoidedColumn does not dim voided cards with opacity-80',
    );
    assert.match(
      kanbanMarkup,
      /text-slate-700 dark:text-slate-200 line-through[\s\S]*?Latte/,
      'KDS Kanban VoidedColumn renders voided item heading with high-contrast struck-through text',
    );
    assert.match(
      kanbanMarkup,
      /class="[^"]*font-extrabold text-lg tracking-tight[^"]*"[^>]*>#KDS-1513<\//,
      'KDS Kanban card header renders #order_number in large extrabold typography',
    );

    const tabsMarkup = ReactDOMServer.renderToStaticMarkup(
      React.createElement(
        IntlProvider,
        { locale: 'en', messages: enMessages, timeZone: 'UTC' },
        React.createElement(KdsTabsView, {
          updating: null,
          updateItemStatus: async () => true,
          orders: sampleOrders,
        }),
      ),
    );
    assert.doesNotMatch(
      tabsMarkup,
      /opacity-50/,
      'KDS Tabs view unselected tab buttons do not blend with opacity-50',
    );
    assert.match(
      tabsMarkup,
      /text-slate-700 dark:text-slate-200 hover:text-foreground hover:bg-card\/60/,
      'KDS Tabs view unselected tab buttons use clean borderless high-contrast classes',
    );
    assert.match(
      tabsMarkup,
      /bg-blue-100\/90 text-blue-900 dark:bg-blue-950\/90 dark:text-blue-200/,
      'KDS Tabs view add-on badges use borderless WCAG AA light and dark classes',
    );
    assert.match(
      tabsMarkup,
      /border-s-3 border-red-500 bg-red-50 text-red-900 dark:bg-red-950\/90 dark:text-red-200/,
      'KDS Tabs view item special instructions use high-contrast callout strip classes in light and dark mode',
    );
    assert.match(
      tabsMarkup,
      /border-s-4 border-amber-500 bg-amber-50 text-amber-900 dark:bg-amber-950\/80 dark:text-amber-200/,
      'KDS Tabs view order special instructions include WCAG AA dark mode classes',
    );
    assert.match(
      tabsMarkup,
      /bg-muted\/50 p-1 rounded-xl inline-flex flex-wrap items-center/,
      'KDS Tabs view uses modern segmented tab bar',
    );
    assert.match(
      tabsMarkup,
      /bg-card shadow-xs ring-1 ring-border\/60/,
      'KDS Tabs view active tab uses elevated card surface with subtle ring',
    );
    assert.match(
      tabsMarkup,
      /rounded-xl bg-card shadow-sm ring-1 ring-border\/50 border-t-4/,
      'KDS Tabs view order cards use elevated ticket surface with border-t-4 status accent',
    );
    assert.match(
      tabsMarkup,
      /divide-y divide-border\/40 -mx-1/,
      'KDS Tabs view order items use hairline dividers instead of nested bordered boxes',
    );
    assert.match(
      tabsMarkup,
      /border-transparent dark:border-transparent/,
      'KDS Tabs view order cards use borderless order type badges in light and dark mode',
    );
    assert.doesNotMatch(
      tabsMarkup,
      /rounded-xl border-2/,
      'KDS Tabs view order cards do not have 4-sided border-2 outlines',
    );
    assert.match(
      tabsMarkup,
      /class="[^"]*font-extrabold text-lg tracking-tight[^"]*"[^>]*>#KDS-1513<\//,
      'KDS Tabs card header renders #order_number in large extrabold typography',
    );

    const modalMarkup = ReactDOMServer.renderToStaticMarkup(
      React.createElement(
        IntlProvider,
        { locale: 'en', messages: enMessages, timeZone: 'UTC' },
        React.createElement(KdsItemModal, {
          item: { ...sampleOrders[0].items[0], status: 'preparing' },
          orderNumber: 'KDS-1513',
          updating: false,
          onClose: () => {},
          onUpdateStatus: () => {},
        }),
      ),
    );
    assert.match(
      modalMarkup,
      /bg-blue-50 dark:bg-blue-950\/60 border-s-4 border-blue-500/,
      'KdsItemModal add-ons box includes dark mode classes and clean callout strip',
    );
    assert.match(
      modalMarkup,
      /bg-red-50 dark:bg-red-950\/60 border-s-4 border-red-500/,
      'KdsItemModal special instructions box includes dark mode classes and clean callout strip',
    );
    assert.match(
      modalMarkup,
      /bg-green-700 hover:brightness-90/,
      'KdsItemModal Mark as Ready action button uses bg-green-700 for WCAG AA white text contrast',
    );
    assert.match(
      modalMarkup,
      /bg-muted text-slate-700 dark:text-slate-300 line-through/,
      'KdsItemModal past step pill uses high-contrast slate text on bg-muted',
    );
    assert.match(
      modalMarkup,
      /text-slate-700 dark:text-slate-200 text-base font-semibold border-2 border-border bg-muted/,
      'KdsItemModal Back button uses high-contrast slate text on bg-muted',
    );

    const loginMarkup = ReactDOMServer.renderToStaticMarkup(
      React.createElement(
        IntlProvider,
        { locale: 'en', messages: enMessages, timeZone: 'UTC' },
        React.createElement(KdsLoginForm, {
          conn: {
            loginEmail: '',
            loginPassword: '',
            loginError: 'Invalid credentials',
            loginLoading: false,
            rememberMe: false,
            pinUsers: [],
            setLoginEmail: () => {},
            setLoginPassword: () => {},
            setLoginError: () => {},
            setRememberMe: () => {},
            handleLogin: async () => {},
            handlePinLogin: async () => {},
          },
        }),
      ),
    );
    assert.match(
      loginMarkup,
      /bg-red-50 border border-red-300 text-red-800 dark:bg-red-950\/90 dark:border-red-700 dark:text-red-200/,
      'KdsLoginForm error alert uses WCAG AA light and dark classes',
    );
    assert.match(
      loginMarkup,
      /text-xs text-slate-700 dark:text-slate-300 text-center mt-6/,
      'KdsLoginForm login hint uses WCAG AA slate text classes',
    );

    for (const key of ['dine_in', 'takeaway', 'delivery', 'online']) {
      assert.match(
        ORDER_TYPE_BADGE_STYLES[key],
        /dark:bg-\w+-950\/80 dark:text-\w+-200 dark:border-\w+-700/,
        `ORDER_TYPE_BADGE_STYLES[${key}] includes WCAG AA dark mode classes`,
      );
    }
    assert.equal(
      STATUS_CONFIG.ready.color,
      'bg-green-700',
      'STATUS_CONFIG.ready.color uses bg-green-700 for WCAG AA white text contrast',
    );
    for (const status of ['pending', 'preparing', 'ready', 'served', 'voided'] as const) {
      assert.match(
        STATUS_CONFIG[status].text,
        /text-\w+-800 dark:text-\w+-200/,
        `STATUS_CONFIG.${status}.text uses 800/200 contrast classes`,
      );
      assert.match(
        STATUS_CONFIG[status].color,
        /bg-\w+-(?:600|700)/,
        `STATUS_CONFIG.${status}.color uses 600/700 shade for WCAG AA white text contrast`,
      );
    }

    // Verify KdsHeader renders kds-theme-toggle and toggles light/dark via useThemeMode.selectMode
    useThemeMode.setState({ mode: 'light', userSelected: false });
    Object.assign(useThemeMode.getInitialState(), useThemeMode.getState());
    const headerLightMarkup = ReactDOMServer.renderToStaticMarkup(
      React.createElement(
        IntlProvider,
        { locale: 'en', messages: enMessages, timeZone: 'UTC' },
        React.createElement(KdsHeader, {
          userName: 'Chef Alex',
          userRole: 'chef',
          connected: true,
          connectionMode: 'websocket',
          viewMode: 'kanban',
          onChangeView: () => {},
          onLogout: () => {},
        }),
      ),
    );
    assert.match(
      headerLightMarkup,
      /data-testid="kds-theme-toggle"/,
      'KdsHeader renders the kds-theme-toggle button',
    );
    assert.match(
      headerLightMarkup,
      /lucide-moon/,
      'KdsHeader shows Moon icon when effective theme is light',
    );

    useThemeMode.getState().selectMode('dark');
    assert.equal(useThemeMode.getState().mode, 'dark', 'selectMode updates theme mode to dark');
    assert.equal(
      useThemeMode.getState().userSelected,
      true,
      'selectMode marks userSelected = true',
    );
    Object.assign(useThemeMode.getInitialState(), useThemeMode.getState());
    const headerDarkMarkup = ReactDOMServer.renderToStaticMarkup(
      React.createElement(
        IntlProvider,
        { locale: 'en', messages: enMessages, timeZone: 'UTC' },
        React.createElement(KdsHeader, {
          userName: 'Chef Alex',
          userRole: 'chef',
          connected: true,
          connectionMode: 'websocket',
          viewMode: 'kanban',
          onChangeView: () => {},
          onLogout: () => {},
        }),
      ),
    );
    assert.match(
      headerDarkMarkup,
      /lucide-sun/,
      'KdsHeader shows Sun icon when effective theme is dark',
    );

    // Verify fetchServerInfo parses theme_mode into themeMode, KdsHeader subscribes to
    // matchMedia in system mode & resolves live darkness on click, and KDS theme override
    // survives reload without being overwritten by server info.themeMode.
    const origWindow = (globalThis as any).window;
    const origDocument = (globalThis as any).document;
    const origFetch = globalThis.fetch;
    const jsxRuntime = frontendRequire('react/jsx-runtime');
    const origJsx = jsxRuntime.jsx;
    try {
      const storage = new Map<string, string>();
      const darkClasses = new Set<string>();
      let mediaMatches = false;
      const mediaListeners = new Set<() => void>();
      const mockMediaQueryList = {
        get matches() {
          return mediaMatches;
        },
        addEventListener: (event: string, cb: () => void) => {
          if (event === 'change') mediaListeners.add(cb);
        },
        removeEventListener: (event: string, cb: () => void) => {
          if (event === 'change') mediaListeners.delete(cb);
        },
      };

      (globalThis as any).window = {
        localStorage: {
          getItem: (key: string) => (storage.has(key) ? storage.get(key)! : null),
          setItem: (key: string, value: string) => {
            storage.set(key, value);
          },
          removeItem: (key: string) => {
            storage.delete(key);
          },
        },
        matchMedia: (_query: string) => mockMediaQueryList,
      };
      (globalThis as any).document = {
        documentElement: {
          classList: {
            contains: (cls: string) => darkClasses.has(cls),
            toggle: (cls: string, force?: boolean) => {
              const shouldAdd = force === undefined ? !darkClasses.has(cls) : Boolean(force);
              if (shouldAdd) darkClasses.add(cls);
              else darkClasses.delete(cls);
              return shouldAdd;
            },
          },
        },
      };

      for (const [raw, expected] of [
        ['light', 'light'],
        ['dark', 'dark'],
        ['system', 'system'],
        ['invalid', null],
        [null, null],
      ] as const) {
        globalThis.fetch = (async () => ({
          ok: true,
          json: async () => ({
            language: 'en',
            country: 'US',
            kds_default_view: 'kanban',
            theme_mode: raw,
          }),
        })) as any;
        const info = await fetchServerInfo('http://127.0.0.1:3002');
        assert.equal(
          info.themeMode,
          expected,
          `fetchServerInfo parses theme_mode=${String(raw)} as ${String(expected)}`,
        );
      }

      // 1. System mode matchMedia subscription + live click-time resolution in KdsHeader
      useThemeMode.setState({ mode: 'system', userSelected: false });
      Object.assign(useThemeMode.getInitialState(), useThemeMode.getState());
      mediaMatches = false;

      let changeNotifications = 0;
      const unsubscribe = subscribeSystemColorScheme('system', () => {
        changeNotifications += 1;
      });
      assert.equal(
        mediaListeners.size,
        1,
        'subscribeSystemColorScheme attaches a change listener when mode is system',
      );

      let capturedToggleOnClick: (() => void) | null = null;
      jsxRuntime.jsx = function (type: any, props: any, key: any) {
        if (type === 'button' && props?.['data-testid'] === 'kds-theme-toggle') {
          capturedToggleOnClick = props.onClick;
        }
        return origJsx.call(this, type, props, key);
      };
      const systemLightMarkup = ReactDOMServer.renderToStaticMarkup(
        React.createElement(
          IntlProvider,
          { locale: 'en', messages: enMessages, timeZone: 'UTC' },
          React.createElement(KdsHeader, {
            userName: 'Chef Alex',
            userRole: 'chef',
            connected: true,
            connectionMode: 'websocket',
            viewMode: 'kanban',
            onChangeView: () => {},
            onLogout: () => {},
          }),
        ),
      );
      jsxRuntime.jsx = origJsx;

      assert.match(
        systemLightMarkup,
        /lucide-moon/,
        'KdsHeader renders Moon icon in system mode when OS prefers light',
      );
      assert.equal(
        typeof capturedToggleOnClick,
        'function',
        'KdsHeader wires an onClick handler to kds-theme-toggle',
      );

      // Flip OS color scheme to dark while mode remains 'system'
      mediaMatches = true;
      for (const listener of [...mediaListeners]) listener();
      assert.equal(
        changeNotifications,
        1,
        'matchMedia change notifies system-mode subscriber immediately',
      );
      assert.equal(
        resolveEffectiveKdsDark('system'),
        true,
        'resolveEffectiveKdsDark reflects updated OS dark preference',
      );

      const systemDarkMarkup = ReactDOMServer.renderToStaticMarkup(
        React.createElement(
          IntlProvider,
          { locale: 'en', messages: enMessages, timeZone: 'UTC' },
          React.createElement(KdsHeader, {
            userName: 'Chef Alex',
            userRole: 'chef',
            connected: true,
            connectionMode: 'websocket',
            viewMode: 'kanban',
            onChangeView: () => {},
            onLogout: () => {},
          }),
        ),
      );
      assert.match(
        systemDarkMarkup,
        /lucide-sun/,
        'KdsHeader updates to Sun icon in system mode when OS switches to dark',
      );

      unsubscribe();
      assert.equal(
        mediaListeners.size,
        0,
        'subscribeSystemColorScheme removes the matchMedia change listener on cleanup',
      );

      // Invoke the pre-flip onClick closure: it must resolve live darkness (true -> 'light'),
      // not use the stale render-time false value, and must persist flo-kds-theme-override.
      capturedToggleOnClick!();
      assert.equal(
        useThemeMode.getState().mode,
        'light',
        'clicking kds-theme-toggle resolves live OS darkness at click time and switches to light',
      );
      assert.equal(
        storage.get(KDS_THEME_OVERRIDE_KEY),
        'light',
        'clicking kds-theme-toggle persists flo-kds-theme-override in localStorage',
      );
      assert.equal(
        storage.get('flo-theme-resolved'),
        'light',
        'clicking kds-theme-toggle updates flo-theme-resolved mirror to light',
      );
      assert.equal(
        darkClasses.has('dark'),
        false,
        'clicking kds-theme-toggle removes dark class from documentElement',
      );

      // 2. Simulate page reload: in-memory store resets to { mode: 'system', userSelected: false }
      // while server /api/kds/info returns theme_mode = 'dark'. Explicit KDS override must win.
      useThemeMode.setState({ mode: 'system', userSelected: false });
      darkClasses.add('dark');
      const restored = hydrateKdsThemeOverride('/api/kds/info');
      applyServerThemeInfo('dark', '/api/kds/info');
      assert.equal(restored, 'light', 'hydrateKdsThemeOverride restores persisted light override');
      assert.equal(
        useThemeMode.getState().mode,
        'light',
        'persisted KDS override is not overwritten by server info.themeMode on reload',
      );
      assert.equal(
        useThemeMode.getState().userSelected,
        true,
        'hydrated KDS override marks userSelected = true',
      );
      assert.equal(
        storage.get('flo-theme-resolved'),
        'light',
        'server info.themeMode does not clobber flo-theme-resolved when KDS override exists',
      );
      assert.equal(
        darkClasses.has('dark'),
        false,
        'hydrated KDS light override clears dark class on reload',
      );

      // Non-KDS infoPath (/api/server-app/info) does not consume KDS override
      useThemeMode.setState({ mode: 'system', userSelected: false });
      assert.equal(
        hydrateKdsThemeOverride('/api/server-app/info'),
        null,
        'non-KDS infoPath ignores flo-kds-theme-override',
      );

      // 3. Without an explicit KDS override, store theme_mode from /api/kds/info applies on reload
      storage.delete(KDS_THEME_OVERRIDE_KEY);
      useThemeMode.setState({ mode: 'system', userSelected: false, serverSynced: false });
      applyServerThemeInfo('dark', '/api/kds/info');
      assert.equal(
        useThemeMode.getState().mode,
        'dark',
        'store theme_mode applies on KDS when no explicit KDS override exists',
      );
      assert.equal(
        storage.get('flo-theme-resolved'),
        'dark',
        'applyServerThemeInfo writes store dark theme to flo-theme-resolved when unoverridden',
      );
      assert.equal(
        darkClasses.has('dark'),
        true,
        'applyServerThemeInfo applies dark class when store theme_mode is dark',
      );

      mediaMatches = false;
      useThemeMode.setState({ mode: 'dark', userSelected: false, serverSynced: false });
      applyServerThemeInfo(null, '/api/kds/info', false);
      assert.equal(
        useThemeMode.getState().mode,
        'dark',
        'unreachable /api/kds/info does not overwrite fallback theme mode',
      );
      applyServerThemeInfo(null, '/api/server-app/info', true);
      assert.equal(
        useThemeMode.getState().mode,
        'dark',
        'non-KDS infoPath with null themeMode does not overwrite fallback theme mode',
      );
      applyServerThemeInfo(null, '/api/kds/info', true);
      assert.equal(
        useThemeMode.getState().mode,
        'system',
        'reachable /api/kds/info with theme_mode = null applies store system default',
      );
      assert.equal(
        useThemeMode.getState().serverSynced,
        true,
        'applyServerThemeInfo marks serverSynced = true when /api/kds/info succeeds',
      );
      assert.equal(
        darkClasses.has('dark'),
        false,
        'reachable /api/kds/info with theme_mode = null resolves system mode against OS preference',
      );

      storage.set(KDS_THEME_OVERRIDE_KEY, 'dark');
      storage.set('flo-theme-resolved', 'light');
      darkClasses.delete('dark');
      useThemeMode.setState({ mode: 'light', userSelected: true, serverSynced: true });
      assert.equal(
        hydrateKdsThemeOverride('/api/kds/info'),
        null,
        'hydrateKdsThemeOverride returns null when userSelected is already true',
      );
      assert.equal(
        useThemeMode.getState().mode,
        'light',
        'hydrateKdsThemeOverride preserves userSelected light mode',
      );
      assert.equal(
        darkClasses.has('dark'),
        false,
        'hydrateKdsThemeOverride does not force html.dark when userSelected is already true',
      );
      assert.equal(
        storage.get('flo-theme-resolved'),
        'light',
        'hydrateKdsThemeOverride does not overwrite flo-theme-resolved when userSelected is true',
      );

      const origApiPut = api.put;
      const origApiGet = api.get;
      const origUseEffect = React.useEffect;
      const origLocation = (globalThis as any).location;
      const origLocalStorage = (globalThis as any).localStorage;
      try {
        const putCalls: Array<{ url: string; body: unknown }> = [];
        api.put = async (url: string, body: unknown) => {
          putCalls.push({ url, body });
          return { data: { success: true } };
        };

        useThemeMode.setState({ mode: 'dark', userSelected: false, serverSynced: true });
        Object.assign(useThemeMode.getInitialState(), useThemeMode.getState());
        let capturedSave: ((next: 'light' | 'dark' | 'system') => Promise<void>) | null = null;
        function ToggleHarness() {
          const toggle = useThemeModeToggle();
          capturedSave = toggle.save;
          return null;
        }
        ReactDOMServer.renderToStaticMarkup(
          React.createElement(
            IntlProvider,
            { locale: 'en', messages: enMessages, timeZone: 'UTC' },
            React.createElement(ToggleHarness),
          ),
        );
        await capturedSave!('light');
        assert.equal(putCalls.length, 1, 'useThemeModeToggle persists theme_mode via PUT');
        assert.equal(
          storage.has(KDS_THEME_OVERRIDE_KEY),
          false,
          'saving theme_mode via useThemeModeToggle clears flo-kds-theme-override',
        );

        storage.set('token', 'pos-jwt');
        storage.set('tenant', JSON.stringify({ id: 1 }));
        assert.equal(
          isDashboardPosContext('/api/kds/info'),
          true,
          'isDashboardPosContext detects authenticated POS tenant session on /kds',
        );
        let kdsInfoFetchCount = 0;
        globalThis.fetch = (async () => {
          kdsInfoFetchCount += 1;
          return { ok: false, status: 401 };
        }) as any;
        storage.set(KDS_THEME_OVERRIDE_KEY, 'dark');
        useThemeMode.setState({ mode: 'light', userSelected: false, serverSynced: true });
        const effects: Array<() => void | (() => void)> = [];
        React.useEffect = ((fn: () => void | (() => void)) => {
          effects.push(fn);
        }) as typeof React.useEffect;
        function SyncLanguageHarness() {
          useSyncServerLanguage('/api/kds/info');
          return null;
        }
        ReactDOMServer.renderToStaticMarkup(React.createElement(SyncLanguageHarness));
        React.useEffect = origUseEffect;
        for (const eff of effects) eff();
        assert.equal(
          kdsInfoFetchCount,
          0,
          'useSyncServerLanguage skips unauthenticated /api/kds/info fetch in POS dashboard context',
        );
        assert.equal(
          useThemeMode.getState().mode,
          'light',
          'visiting /kds after reload preserves saved POS theme without stale KDS override',
        );

        storage.set(KDS_THEME_OVERRIDE_KEY, 'dark');
        clearKdsThemeOverride();
        assert.equal(
          storage.has(KDS_THEME_OVERRIDE_KEY),
          false,
          'clearKdsThemeOverride removes flo-kds-theme-override from localStorage',
        );

        storage.clear();
        storage.set('token', 'chef-kds-jwt');
        (globalThis as any).localStorage = (globalThis as any).window.localStorage;
        (globalThis as any).window.addEventListener = () => {};
        (globalThis as any).window.removeEventListener = () => {};

        let settingsThemeGetCalls = 0;
        api.get = async (url: string) => {
          if (url === '/settings/theme_mode') settingsThemeGetCalls += 1;
          return { data: '<!doctype html>' };
        };

        mediaMatches = true;
        (globalThis as any).location = { pathname: '/kds-standalone', search: '' };
        useThemeMode.setState({ mode: 'system', userSelected: false, serverSynced: false });
        Object.assign(useThemeMode.getInitialState(), useThemeMode.getState());
        applyServerThemeInfo('system', '/api/kds/info', true);
        assert.equal(storage.get('flo-theme-resolved'), 'dark');

        const standaloneEffects: Array<() => void | (() => void)> = [];
        React.useEffect = ((fn: () => void | (() => void)) => {
          standaloneEffects.push(fn);
        }) as typeof React.useEffect;
        ReactDOMServer.renderToStaticMarkup(React.createElement(ThemeSync));
        React.useEffect = origUseEffect;
        const cleanups = standaloneEffects
          .map((fn) => fn())
          .filter((c): c is () => void => typeof c === 'function');
        await new Promise<void>((r) => setImmediate(r));
        for (const cleanup of cleanups) cleanup();

        assert.equal(
          settingsThemeGetCalls,
          0,
          'ThemeSync skips /settings/theme_mode fetch on /kds-standalone',
        );
        assert.equal(
          useThemeMode.getState().mode,
          'system',
          'ThemeSync does not clobber system mode with flo-theme-resolved mirror on /kds-standalone',
        );

        (globalThis as any).location = { pathname: '/kds', search: '?theme=light' };
        useThemeMode.setState({ mode: 'system', userSelected: false, serverSynced: false });
        Object.assign(useThemeMode.getInitialState(), useThemeMode.getState());
        applyServerThemeInfo('dark', '/api/kds/info', true);

        const origSetTimeout = globalThis.setTimeout;
        let popupThemeAttempts = 0;
        api.get = async () => {
          popupThemeAttempts += 1;
          return { data: '<!doctype html>' };
        };
        globalThis.setTimeout = ((cb: (...args: any[]) => void, ms?: number, ...args: any[]) => {
          if (ms === 1000) {
            return origSetTimeout(cb, 0, ...args);
          }
          return origSetTimeout(cb, ms, ...args);
        }) as typeof globalThis.setTimeout;

        try {
          const popupEffects: Array<() => void | (() => void)> = [];
          React.useEffect = ((fn: () => void | (() => void)) => {
            popupEffects.push(fn);
          }) as typeof React.useEffect;
          ReactDOMServer.renderToStaticMarkup(React.createElement(ThemeSync));
          React.useEffect = origUseEffect;
          const popupCleanups = popupEffects
            .map((fn) => fn())
            .filter((c): c is () => void => typeof c === 'function');
          await new Promise<void>((r) => origSetTimeout(r, 20));
          for (const cleanup of popupCleanups) cleanup();
          assert.equal(popupThemeAttempts, 2, 'ThemeSync completes bounded 2-attempt fetch');
          assert.equal(
            useThemeMode.getState().mode,
            'dark',
            'ThemeSync ?theme=light fallback does not clobber newer store dark theme from /api/kds/info',
          );
        } finally {
          globalThis.setTimeout = origSetTimeout;
        }
      } finally {
        api.put = origApiPut;
        api.get = origApiGet;
        React.useEffect = origUseEffect;
        if (origLocation === undefined) {
          delete (globalThis as any).location;
        } else {
          (globalThis as any).location = origLocation;
        }
        if (origLocalStorage === undefined) {
          delete (globalThis as any).localStorage;
        } else {
          (globalThis as any).localStorage = origLocalStorage;
        }
      }
    } finally {
      jsxRuntime.jsx = origJsx;
      globalThis.fetch = origFetch;
      if (origWindow === undefined) {
        delete (globalThis as any).window;
      } else {
        (globalThis as any).window = origWindow;
      }
      if (origDocument === undefined) {
        delete (globalThis as any).document;
      } else {
        (globalThis as any).document = origDocument;
      }
    }
  } finally {
    Module._resolveFilename = originalResolveFilename;
  }

  // Dashboard KDS logout synchronizes shared authentication while standalone sessions stay isolated.
  const prevLoad = Module._load;
  const origWindow = (globalThis as any).window;
  const origLocalStorage = (globalThis as any).localStorage;
  const origWebSocket = (globalThis as any).WebSocket;
  const storage = new Map<string, string>();
  const mockLocalStorage = {
    getItem: (key: string) => (storage.has(key) ? storage.get(key)! : null),
    setItem: (key: string, value: string) => {
      storage.set(key, value);
    },
    removeItem: (key: string) => {
      storage.delete(key);
    },
  };
  const states: any[] = [];
  const refs: Array<{ current: any }> = [];
  const callbacks: Array<{ fn: any; deps?: any[] }> = [];
  const effects: Array<{ effect: () => any; cleanup?: () => any; deps?: any[] }> = [];
  let stateIdx = 0;
  let refIdx = 0;
  let callbackIdx = 0;
  let effectIdx = 0;

  const hookReact = {
    useState(init: any) {
      const i = stateIdx++;
      if (i >= states.length) states[i] = typeof init === 'function' ? init() : init;
      return [
        states[i],
        (action: any) => {
          states[i] = typeof action === 'function' ? action(states[i]) : action;
        },
      ];
    },
    useRef(init: any) {
      const i = refIdx++;
      if (i >= refs.length) refs[i] = { current: init };
      return refs[i];
    },
    useCallback(fn: any, deps?: any[]) {
      const i = callbackIdx++;
      const prev = callbacks[i];
      if (!prev || !deps || !prev.deps || deps.some((d, idx) => d !== prev.deps![idx])) {
        callbacks[i] = { fn, deps };
      }
      return callbacks[i].fn;
    },
    useMemo(fn: () => any, deps?: any[]) {
      const i = callbackIdx++;
      const prev = callbacks[i];
      if (!prev || !deps || !prev.deps || deps.some((d, idx) => d !== prev.deps![idx])) {
        callbacks[i] = { fn: fn(), deps };
      }
      return callbacks[i].fn;
    },
    useEffect(effect: () => any, deps?: any[]) {
      const i = effectIdx++;
      const prev = effects[i];
      if (!prev || !deps || !prev.deps || deps.some((d, idx) => d !== prev.deps![idx])) {
        if (prev?.cleanup) prev.cleanup();
        const cleanup = effect();
        effects[i] = {
          effect,
          cleanup: typeof cleanup === 'function' ? cleanup : undefined,
          deps,
        };
      }
    },
  };

  function resetHooks() {
    states.length = 0;
    refs.length = 0;
    callbacks.length = 0;
    for (const e of effects) {
      if (typeof e.cleanup === 'function') e.cleanup();
    }
    effects.length = 0;
  }

  const createdSockets: MockWebSocket[] = [];
  class MockWebSocket {
    static CONNECTING = 0;
    static OPEN = 1;
    static CLOSING = 2;
    static CLOSED = 3;
    readyState = MockWebSocket.CONNECTING;
    onopen: (() => void) | null = null;
    onmessage: ((evt: any) => void) | null = null;
    onerror: (() => void) | null = null;
    onclose: ((evt: any) => void) | null = null;
    constructor() {
      createdSockets.push(this);
    }
    send() {}
    close(code = 1000, reason = '') {
      if (this.readyState === MockWebSocket.CLOSED) return;
      this.readyState = MockWebSocket.CLOSED;
      this.onclose?.({ code, reason });
    }
  }

  try {
    (globalThis as any).localStorage = mockLocalStorage;
    (globalThis as any).window = {
      localStorage: mockLocalStorage,
      sessionStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
      setTimeout: globalThis.setTimeout,
      clearTimeout: globalThis.clearTimeout,
      setInterval: globalThis.setInterval,
      clearInterval: globalThis.clearInterval,
      dispatchEvent: () => true,
      location: { protocol: 'http:', host: '127.0.0.1:3000', origin: 'http://127.0.0.1:3000' },
    };
    (globalThis as any).WebSocket = MockWebSocket;

    Module._resolveFilename = function (
      request: string,
      parent: any,
      isMain: boolean,
      options?: any,
    ) {
      let resolvedRequest = frontendResolved.get(request) ?? request;
      if (request.startsWith('@/')) {
        resolvedRequest = path.resolve(process.cwd(), 'frontend/src', request.slice(2));
      } else if (request.startsWith('@print/')) {
        resolvedRequest = path.resolve(
          process.cwd(),
          'shared/print',
          request.slice('@print/'.length),
        );
      } else if (request.startsWith('@shared/')) {
        resolvedRequest = path.resolve(process.cwd(), 'shared', request.slice('@shared/'.length));
      }
      return originalResolveFilename.call(this, resolvedRequest, parent, isMain, options);
    };

    const kdsHookPath = require.resolve('../frontend/src/hooks/useKdsConnection');
    const authStorePath = require.resolve('../frontend/src/store/auth');
    delete require.cache[kdsHookPath];
    delete require.cache[authStorePath];

    const stableT = (k: string) => k;
    Module._load = function (requestName: string) {
      if (requestName === 'react') return hookReact;
      if (requestName === '@/hooks/use-confirm') {
        return { useConfirm: () => ({ confirm: async () => true, ConfirmDialog: null }) };
      }
      if (requestName === 'react-hot-toast') {
        const toast = { success: () => {}, error: () => {}, default: null as any };
        toast.default = toast;
        return toast;
      }
      if (requestName === 'use-intl') return { useTranslations: () => stableT };
      return prevLoad.apply(this, arguments as any);
    };

    const { useKdsConnection } = require('../frontend/src/hooks/useKdsConnection');
    const { useAuthStore } = require('../frontend/src/store/auth');
    const api = require('../frontend/src/lib/api').default;

    const origSharedApiPost = api.post;
    const sharedPostCalls: string[] = [];
    api.post = async (url: string) => {
      sharedPostCalls.push(url);
      return { data: {} };
    };

    try {
      const tenant = { id: 1, name: 'Test Cafe', role: 'chef' };
      const chefUser = { id: 'chef-1', name: 'Chef', email: 'chef@test.local', role: 'chef' };

      // Dashboard logout clears the shared session with one logout request.
      let kdsLogoutCalls = 0;
      const apiDefaults = { baseURL: 'http://127.0.0.1:3001/api' };
      const kdsApi: any = {
        defaults: apiDefaults,
        get: async (url: string) =>
          url === '/auth/me' ? { data: { user: { ...chefUser, has_pin: true } } } : { data: {} },
        post: async (url: string) => {
          if (url === '/auth/logout') kdsLogoutCalls += 1;
          return { data: {} };
        },
        patch: async () => ({ data: {} }),
      };

      storage.set('token', 'tok-kds-1');
      storage.set('user', JSON.stringify(chefUser));
      storage.set('tenant', JSON.stringify(tenant));
      useAuthStore.setState({
        user: chefUser,
        token: 'tok-kds-1',
        tenants: [tenant],
        currentTenant: tenant,
        loading: false,
      });

      const renderDashboardKds = () => {
        stateIdx = 0;
        refIdx = 0;
        callbackIdx = 0;
        effectIdx = 0;
        return useKdsConnection({
          api: kdsApi,
          enabled: true,
          onSessionCleared: (clearedToken: string | null) =>
            useAuthStore.getState().clearLocalSession(clearedToken),
          onSessionTokenReplaced: (nextToken: string, hasPin?: boolean) =>
            useAuthStore
              .getState()
              .replaceSessionToken(
                nextToken,
                hasPin !== undefined ? { has_pin: hasPin } : undefined,
              ),
        });
      };

      let hook = renderDashboardKds();
      await new Promise<void>((r) => setImmediate(r));
      hook = renderDashboardKds();
      assert.equal(hook.user?.id, 'chef-1', 'dashboard KDS restores chef session');

      await hook.handleLogout();
      assert.equal(kdsLogoutCalls, 1, 'dashboard KDS posts /auth/logout once');
      assert.equal(
        sharedPostCalls.length,
        0,
        'dashboard KDS logout clears shared auth store locally without a second /auth/logout POST',
      );
      assert.equal(storage.get('token'), undefined, 'dashboard KDS logout clears token storage');
      assert.equal(storage.get('user'), undefined, 'dashboard KDS logout clears user storage');
      assert.equal(storage.get('tenant'), undefined, 'dashboard KDS logout clears tenant storage');
      assert.equal(
        useAuthStore.getState().user,
        null,
        'dashboard KDS logout clears shared POS user',
      );
      assert.equal(
        useAuthStore.getState().token,
        null,
        'dashboard KDS logout clears shared POS token',
      );
      assert.equal(
        useAuthStore.getState().currentTenant,
        null,
        'dashboard KDS logout clears shared POS currentTenant',
      );

      // Restoring an expired session: the dashboard API client drops the token before rejecting.
      resetHooks();
      storage.set('token', 'tok-kds-expired');
      storage.set('tenant', JSON.stringify(tenant));
      useAuthStore.setState({
        user: chefUser,
        token: 'tok-kds-expired',
        tenants: [tenant],
        currentTenant: tenant,
        loading: true,
      });
      const expiredKdsApi: any = {
        defaults: apiDefaults,
        get: async (url: string) => {
          if (url !== '/auth/me') return { data: {} };
          storage.delete('token');
          const error: any = new Error('HTTP 401');
          error.response = { status: 401 };
          throw error;
        },
      };
      const renderExpiredKds = () => {
        stateIdx = 0;
        refIdx = 0;
        callbackIdx = 0;
        effectIdx = 0;
        return useKdsConnection({
          api: expiredKdsApi,
          enabled: true,
          onSessionCleared: (clearedToken: string | null) =>
            useAuthStore.getState().clearLocalSession(clearedToken),
        });
      };
      renderExpiredKds();
      await new Promise<void>((r) => setImmediate(r));
      const expiredHook = renderExpiredKds();
      assert.equal(expiredHook.loading, false, 'an expired session leaves the spinner');
      assert.equal(expiredHook.user, null, 'an expired session shows sign-in');
      assert.equal(useAuthStore.getState().user, null, 'the expired dashboard identity is cleared');
      assert.equal(useAuthStore.getState().loading, false, 'the shared session check is over');

      // A delayed logout preserves a newer session.
      resetHooks();
      let resolveDelayedLogout!: () => void;
      const delayedKdsApi: any = {
        defaults: apiDefaults,
        get: async () => ({ data: { user: { ...chefUser, has_pin: false } } }),
        post: (url: string) =>
          url === '/auth/logout'
            ? new Promise((resolve) => {
                resolveDelayedLogout = () => resolve({ data: {} });
              })
            : Promise.resolve({ data: {} }),
        patch: async () => ({ data: {} }),
      };

      storage.set('token', 'tok-kds-old');
      storage.set('user', JSON.stringify(chefUser));
      storage.set('tenant', JSON.stringify(tenant));
      useAuthStore.setState({
        user: chefUser,
        token: 'tok-kds-old',
        tenants: [tenant],
        currentTenant: tenant,
        loading: false,
      });

      const renderDelayedKds = () => {
        stateIdx = 0;
        refIdx = 0;
        callbackIdx = 0;
        effectIdx = 0;
        return useKdsConnection({
          api: delayedKdsApi,
          enabled: true,
          onSessionCleared: (clearedToken: string | null) =>
            useAuthStore.getState().clearLocalSession(clearedToken),
          onSessionTokenReplaced: (nextToken: string, hasPin?: boolean) =>
            useAuthStore
              .getState()
              .replaceSessionToken(
                nextToken,
                hasPin !== undefined ? { has_pin: hasPin } : undefined,
              ),
        });
      };

      hook = renderDelayedKds();
      await new Promise<void>((r) => setImmediate(r));
      hook = renderDelayedKds();
      const pendingLogout = hook.handleLogout();
      await new Promise<void>((r) => setImmediate(r));

      hook.replaceSessionToken?.('tok-kds-new', true);
      assert.equal(
        useAuthStore.getState().token,
        'tok-kds-new',
        'replaceSessionToken propagates new token to shared POS auth store',
      );

      resolveDelayedLogout();
      await pendingLogout;
      useAuthStore.getState().clearLocalSession('tok-kds-old');
      assert.equal(
        storage.get('token'),
        'tok-kds-new',
        'delayed logout preserves newer token in localStorage',
      );
      assert.equal(
        Boolean(storage.get('tenant')),
        true,
        'delayed logout preserves newer tenant in localStorage',
      );
      assert.equal(
        useAuthStore.getState().token,
        'tok-kds-new',
        'delayed logout preserves newer token in shared POS auth store',
      );
      assert.equal(
        useAuthStore.getState().user?.id,
        'chef-1',
        'delayed logout preserves signed-in user in shared POS auth store',
      );

      // Standalone logout preserves the shared POS session.
      resetHooks();
      storage.set('token', 'tok-standalone');
      storage.set('tenant', JSON.stringify(tenant));
      useAuthStore.setState({
        user: chefUser,
        token: 'tok-pos-unrelated',
        tenants: [tenant],
        currentTenant: tenant,
        loading: false,
      });

      const renderStandaloneKds = () => {
        stateIdx = 0;
        refIdx = 0;
        callbackIdx = 0;
        effectIdx = 0;
        return useKdsConnection({ api: kdsApi, enabled: true });
      };
      hook = renderStandaloneKds();
      await new Promise<void>((r) => setImmediate(r));
      hook = renderStandaloneKds();
      await hook.handleLogout();
      assert.equal(storage.get('token'), undefined, 'standalone KDS logout removes its token');
      assert.equal(
        useAuthStore.getState().token,
        'tok-pos-unrelated',
        'standalone KDS logout does not clear shared POS auth store',
      );

      // Reconnect backoff after an authenticated WS drop must continue past attempt #1
      // and clear wsRef.current so REST-mode updateItemStatus refreshes immediately.
      resetHooks();
      createdSockets.length = 0;
      storage.set('token', 'tok-reconnect');
      let restOrdersFetches = 0;
      // 409 conflict on updateItemStatus must refresh via REST even while WebSocket is connected.
      let patchStatusToReturn: number | null = null;
      let restOrdersPayload: any[] = [];
      const reconnectApi: any = {
        defaults: apiDefaults,
        get: async (url: string) => {
          if (url === '/auth/me') return { data: { user: { ...chefUser, has_pin: true } } };
          restOrdersFetches += 1;
          return { data: { orders: restOrdersPayload, counts: {} } };
        },
        post: async () => ({ data: {} }),
        patch: async () => {
          if (patchStatusToReturn === 409) {
            const err: any = new Error('Conflict');
            err.response = { status: 409, data: { error: 'Status conflict' } };
            throw err;
          }
          return { data: { success: true } };
        },
      };

      const scheduledTimers: Array<{ id: number; fn: () => void; ms: number; cleared: boolean }> =
        [];
      let nextTimerId = 1;
      const origSetTimeout = globalThis.setTimeout;
      const origClearTimeout = globalThis.clearTimeout;
      const fakeSetTimeout = ((fn: () => void, ms = 0) => {
        const entry = { id: nextTimerId++, fn, ms: Number(ms), cleared: false };
        scheduledTimers.push(entry);
        return entry.id as unknown as ReturnType<typeof setTimeout>;
      }) as typeof setTimeout;
      const fakeClearTimeout = ((id: unknown) => {
        const entry = scheduledTimers.find((t) => t.id === Number(id));
        if (entry) entry.cleared = true;
      }) as typeof clearTimeout;

      globalThis.setTimeout = fakeSetTimeout;
      globalThis.clearTimeout = fakeClearTimeout;
      (globalThis as any).window.setTimeout = fakeSetTimeout;
      (globalThis as any).window.clearTimeout = fakeClearTimeout;
      try {
        const renderReconnectKds = () => {
          stateIdx = 0;
          refIdx = 0;
          callbackIdx = 0;
          effectIdx = 0;
          return useKdsConnection({ api: reconnectApi, enabled: true });
        };

        hook = renderReconnectKds();
        await new Promise<void>((r) => setImmediate(r));
        hook = renderReconnectKds();
        assert.equal(createdSockets.length, 1, 'initial WebSocket connection created');

        const ws1 = createdSockets[0];
        ws1.readyState = MockWebSocket.OPEN;
        ws1.onopen?.();
        ws1.onmessage?.({
          data: JSON.stringify({
            type: 'auth_success',
            user: { id: 'chef-1', name: 'Chef', role: 'chef' },
            orders: [
              {
                id: 501,
                order_number: 'ORD-501',
                type: 'dine_in',
                created_at: '2026-11-08 15:00:00',
                items: [
                  {
                    id: 42,
                    order_id: 501,
                    product_id: 1,
                    product_name: 'Latte',
                    quantity: 1,
                    status: 'pending',
                  },
                ],
              },
            ],
            counts: { pending: 1 },
          }),
        });
        hook = renderReconnectKds();
        assert.equal(hook.connectionMode, 'websocket', 'initial WS enters websocket mode');
        assert.equal(hook.connected, true, 'initial WS marks connected');

        // 409 conflict while WS is open and active must still execute fetchOrdersRest().
        patchStatusToReturn = 409;
        restOrdersPayload = [
          {
            id: 501,
            order_number: 'ORD-501',
            type: 'dine_in',
            created_at: '2026-11-08 15:00:00',
            items: [
              {
                id: 42,
                order_id: 501,
                product_id: 1,
                product_name: 'Latte',
                quantity: 1,
                status: 'ready',
              },
            ],
          },
        ];
        const fetchesBeforeConflict = restOrdersFetches;
        const conflictOk = await hook.updateItemStatus(42, 'preparing');
        hook = renderReconnectKds();
        assert.equal(conflictOk, false, '409 conflict returns false');
        assert.equal(
          restOrdersFetches,
          fetchesBeforeConflict + 1,
          '409 conflict refreshes orders via REST even while WebSocket is connected',
        );
        assert.equal(
          hook.orders[0]?.items?.[0]?.status,
          'ready',
          '409 conflict REST refresh reconciles stale item status to server state',
        );
        patchStatusToReturn = null;
        restOrdersPayload = [];

        // Drop the live socket (simulating a multi-second backend restart or Wi-Fi drop).
        scheduledTimers.length = 0;
        ws1.close(1006, 'Connection dropped');
        hook = renderReconnectKds();
        assert.equal(hook.connectionMode, 'rest', 'WS drop falls back to REST polling');

        // In REST fallback mode, updateItemStatus must trigger an immediate REST refresh.
        const fetchesBeforeUpdate = restOrdersFetches;
        await hook.updateItemStatus(42, 'preparing');
        assert.ok(
          restOrdersFetches > fetchesBeforeUpdate,
          'updateItemStatus refreshes REST orders immediately while WS is disconnected',
        );

        // Attempt #1 fires while backend is still down -> fails before auth_success.
        const attempt1 = scheduledTimers.find((t) => !t.cleared && t.ms === 1000);
        assert.ok(attempt1, 'first reconnect attempt scheduled with 1000ms backoff');
        attempt1.fn();
        assert.equal(createdSockets.length, 2, 'reconnect attempt #1 opened socket #2');
        const ws2 = createdSockets[1];
        ws2.onerror?.();

        // Attempt #2 MUST still be scheduled (2000ms backoff) rather than stranding KDS in REST forever.
        const attempt2 = scheduledTimers.find((t) => !t.cleared && t.ms === 2000);
        assert.ok(
          attempt2,
          'second reconnect attempt scheduled with 2000ms backoff after attempt #1 fails',
        );
        attempt2.fn();
        assert.equal(createdSockets.length, 3, 'reconnect attempt #2 opened socket #3');
        const ws3 = createdSockets[2];
        ws3.readyState = MockWebSocket.OPEN;
        ws3.onopen?.();
        ws3.onmessage?.({
          data: JSON.stringify({
            type: 'auth_success',
            user: { id: 'chef-1', name: 'Chef', role: 'chef' },
            orders: [],
            counts: {},
          }),
        });
        hook = renderReconnectKds();
        assert.equal(hook.connectionMode, 'websocket', 'KDS recovers back to websocket mode');
        assert.equal(hook.connected, true, 'KDS marks connected after reconnect recovery');

        // Dashboard KdsPage & KdsStandalonePage enabled-check: retry transient failures, stop on terminal 4xx.
        const kdsPagePath = require.resolve('../frontend/src/app/(dashboard)/kds/page');
        const kdsStandalonePath = require.resolve('../frontend/src/app/kds-standalone/page');
        delete require.cache[kdsPagePath];
        delete require.cache[kdsStandalonePath];

        let enabledCheckResponses: Array<() => Promise<any>> = [];
        let seenEnabledFlag: boolean | null = null;
        const pageLoadPrev = Module._load;
        const origFetch = globalThis.fetch;
        const origSharedApiGet = api.get;
        const MockLoginForm = () =>
          React.createElement('div', { 'data-testid': 'mock-kds-login' }, 'KDS_LOGIN');
        const MockWorkspace = ({ serverDefault }: { serverDefault?: string | null }) =>
          React.createElement(
            'div',
            { 'data-testid': 'mock-kds-workspace' },
            `KDS_WORKSPACE:${serverDefault}`,
          );
        let mockConnUser: { id: string } | null = null;

        Module._load = function (requestName: string) {
          if (requestName === 'react') return hookReact;
          if (requestName === 'next/link') {
            return {
              __esModule: true,
              default: ({ children, href }: any) => React.createElement('a', { href }, children),
            };
          }
          if (requestName === 'lucide-react') {
            return new Proxy({}, { get: () => () => null });
          }
          if (requestName === '@/lib/i18n') return { useSyncServerLanguage: () => {} };
          if (requestName === '@/components/kds/KdsLoginForm') {
            return { KdsLoginForm: MockLoginForm };
          }
          if (requestName === '@/components/kds/KdsWorkspace') {
            return { KdsWorkspace: MockWorkspace };
          }
          if (requestName === '@/hooks/useServerKdsInfo') {
            return { useServerKdsInfo: () => ({ kdsDefaultView: 'kanban' }) };
          }
          if (requestName === '@/hooks/useKdsConnection') {
            return {
              useKdsConnection: (opts: { enabled: boolean }) => {
                seenEnabledFlag = opts.enabled;
                return { loading: false, user: mockConnUser };
              },
            };
          }
          if (requestName === 'use-intl') return { useTranslations: () => stableT };
          return pageLoadPrev.apply(this, arguments as any);
        };

        try {
          const KdsPage = require(kdsPagePath).default;
          const KdsStandalonePage = require(kdsStandalonePath).default;

          const renderComponent = (Component: () => any) => {
            stateIdx = 0;
            refIdx = 0;
            callbackIdx = 0;
            effectIdx = 0;
            const element = Component();
            return ReactDOMServer.renderToStaticMarkup(element);
          };

          const flush = () => new Promise<void>((r) => setImmediate(r));

          let pageRequests: string[] = [];
          api.get = async (url: string) => {
            pageRequests.push(url);
            if (url === '/auth/kds-status') {
              const next = enabledCheckResponses.shift();
              if (!next) throw new Error('unexpected /auth/kds-status call');
              return next();
            }
            return { data: {} };
          };

          // 1. Dashboard KdsPage recovers from network error + 503 to enabled state.
          resetHooks();
          scheduledTimers.length = 0;
          seenEnabledFlag = null;
          enabledCheckResponses = [
            async () => {
              throw new Error('ECONNREFUSED');
            },
            async () => {
              const err: any = new Error('Service Unavailable');
              err.response = { status: 503 };
              throw err;
            },
            async () => ({ data: { enabled: true } }),
          ];
          let html = renderComponent(KdsPage);
          assert.ok(
            html.includes('animate-spin'),
            'KdsPage renders spinner while check is pending',
          );
          await flush();
          const dashRetry1 = scheduledTimers.find((t) => !t.cleared && t.ms === 1000);
          assert.ok(dashRetry1, 'KdsPage schedules retry after network error');
          dashRetry1.fn();
          await flush();
          const dashRetry2 = scheduledTimers.find((t) => !t.cleared && t.ms === 2000);
          assert.ok(dashRetry2, 'KdsPage schedules backoff retry after 503');
          dashRetry2.fn();
          await flush();
          html = renderComponent(KdsPage);
          assert.ok(
            html.includes('KDS_LOGIN'),
            'KdsPage exits spinner to enabled view after transient failure',
          );
          assert.equal(seenEnabledFlag, true, 'KdsPage activates useKdsConnection once enabled');

          // 2. Dashboard KdsPage recovers from 429 to disabled state.
          resetHooks();
          scheduledTimers.length = 0;
          enabledCheckResponses = [
            async () => {
              const err: any = new Error('Too Many Requests');
              err.response = { status: 429 };
              throw err;
            },
            async () => ({ data: { enabled: false } }),
          ];
          renderComponent(KdsPage);
          await flush();
          const dash429Retry = scheduledTimers.find((t) => !t.cleared && t.ms === 1000);
          assert.ok(dash429Retry, 'KdsPage schedules retry after 429');
          dash429Retry.fn();
          await flush();
          html = renderComponent(KdsPage);
          assert.ok(html.includes('disabledTitle'), 'KdsPage exits spinner to disabled state');

          // 3. Dashboard KdsPage stops retrying on terminal 403 and 401 responses.
          for (const terminalStatus of [403, 401]) {
            resetHooks();
            scheduledTimers.length = 0;
            enabledCheckResponses = [
              async () => {
                const err: any = new Error(`HTTP ${terminalStatus}`);
                err.response = { status: terminalStatus };
                throw err;
              },
            ];
            renderComponent(KdsPage);
            await flush();
            assert.equal(
              scheduledTimers.filter((t) => !t.cleared).length,
              0,
              `KdsPage does not schedule retry loop on terminal ${terminalStatus}`,
            );
          }

          // Signed out, a disabled KDS is reported without asking for a sign-in first.
          resetHooks();
          scheduledTimers.length = 0;
          seenEnabledFlag = null;
          pageRequests = [];
          enabledCheckResponses = [async () => ({ data: { enabled: false } })];
          renderComponent(KdsPage);
          await flush();
          html = renderComponent(KdsPage);
          assert.ok(html.includes('disabledTitle'), 'signed-out KdsPage reports a disabled KDS');
          assert.equal(seenEnabledFlag, false, 'a disabled KDS never starts the connection');
          assert.deepEqual(
            pageRequests,
            ['/auth/kds-status'],
            'signed-out KdsPage sends no request that needs a session',
          );

          // The workspace waits for the configured view, so it never flashes the wrong layout.
          const statusOnlyApiGet = api.get;
          for (const outcome of ['tabs', 'kanban'] as const) {
            resetHooks();
            mockConnUser = { id: 'chef-1' };
            let settleView!: () => void;
            api.get = (url: string) =>
              url === '/settings/kds'
                ? new Promise((resolve, reject) => {
                    settleView = () =>
                      outcome === 'tabs'
                        ? resolve({ data: { kds_default_view: 'tabs' } })
                        : reject(new Error('view setting unavailable'));
                  })
                : Promise.resolve({ data: { enabled: true } });
            renderComponent(KdsPage);
            await flush();
            html = renderComponent(KdsPage);
            assert.ok(html.includes('animate-spin'), 'KdsPage waits for the configured view');
            settleView();
            await flush();
            html = renderComponent(KdsPage);
            assert.ok(
              html.includes(`KDS_WORKSPACE:${outcome}`),
              `KdsPage opens the workspace in ${outcome} view`,
            );
          }
          mockConnUser = null;
          api.get = statusOnlyApiGet;

          // 4. Standalone KdsStandalonePage recovers from network error + 503 to enabled state.
          let fetchResponses: Array<() => Promise<any>> = [];
          globalThis.fetch = (async () => {
            const next = fetchResponses.shift();
            if (!next) throw new Error('unexpected /api/kds/info fetch');
            return next();
          }) as typeof fetch;

          resetHooks();
          scheduledTimers.length = 0;
          seenEnabledFlag = null;
          fetchResponses = [
            async () => {
              throw new Error('Failed to fetch');
            },
            async () => ({ ok: false, status: 503 }),
            async () => ({ ok: true, status: 200 }),
          ];
          html = renderComponent(KdsStandalonePage);
          assert.ok(html.includes('animate-spin'), 'KdsStandalonePage renders spinner initially');
          await flush();
          const standaloneRetry1 = scheduledTimers.find((t) => !t.cleared && t.ms === 1000);
          assert.ok(standaloneRetry1, 'KdsStandalonePage schedules retry after network error');
          standaloneRetry1.fn();
          await flush();
          const standaloneRetry2 = scheduledTimers.find((t) => !t.cleared && t.ms === 2000);
          assert.ok(standaloneRetry2, 'KdsStandalonePage schedules backoff retry after 503');
          standaloneRetry2.fn();
          await flush();
          html = renderComponent(KdsStandalonePage);
          assert.ok(
            html.includes('KDS_LOGIN'),
            'KdsStandalonePage exits spinner to enabled view after transient failure',
          );
          assert.equal(
            seenEnabledFlag,
            true,
            'KdsStandalonePage activates useKdsConnection once enabled',
          );

          // 5. Standalone KdsStandalonePage recovers from 502 to 404 disabled state.
          resetHooks();
          scheduledTimers.length = 0;
          fetchResponses = [
            async () => ({ ok: false, status: 502 }),
            async () => ({ ok: false, status: 404 }),
          ];
          renderComponent(KdsStandalonePage);
          await flush();
          const standalone502Retry = scheduledTimers.find((t) => !t.cleared && t.ms === 1000);
          assert.ok(standalone502Retry, 'KdsStandalonePage schedules retry after 502');
          standalone502Retry.fn();
          await flush();
          html = renderComponent(KdsStandalonePage);
          assert.ok(
            html.includes('disabledTitle'),
            'KdsStandalonePage exits spinner to disabled state on 404',
          );

          // 6. Standalone KdsStandalonePage stops retrying on terminal 403 and 401 responses.
          for (const terminalStatus of [403, 401]) {
            resetHooks();
            scheduledTimers.length = 0;
            fetchResponses = [async () => ({ ok: false, status: terminalStatus })];
            renderComponent(KdsStandalonePage);
            await flush();
            assert.equal(
              scheduledTimers.filter((t) => !t.cleared).length,
              0,
              `KdsStandalonePage does not schedule retry loop on terminal ${terminalStatus}`,
            );
          }
        } finally {
          Module._load = pageLoadPrev;
          api.get = origSharedApiGet;
          globalThis.fetch = origFetch;
          delete require.cache[kdsPagePath];
          delete require.cache[kdsStandalonePath];
        }
      } finally {
        globalThis.setTimeout = origSetTimeout;
        globalThis.clearTimeout = origClearTimeout;
        (globalThis as any).window.setTimeout = origSetTimeout;
        (globalThis as any).window.clearTimeout = origClearTimeout;
      }
    } finally {
      api.post = origSharedApiPost;
      resetHooks();
      delete require.cache[kdsHookPath];
      delete require.cache[authStorePath];
    }
  } finally {
    Module._load = prevLoad;
    Module._resolveFilename = originalResolveFilename;
    if (origWebSocket === undefined) delete (globalThis as any).WebSocket;
    else (globalThis as any).WebSocket = origWebSocket;
    if (origLocalStorage === undefined) delete (globalThis as any).localStorage;
    else (globalThis as any).localStorage = origLocalStorage;
    if (origWindow === undefined) delete (globalThis as any).window;
    else (globalThis as any).window = origWindow;
  }

  console.log('✅ KDS frontend conflict refresh & Kanban inline add-ons regression test passed');
}

runTests().catch((err) => {
  console.error(err);
  process.exit(1);
});
