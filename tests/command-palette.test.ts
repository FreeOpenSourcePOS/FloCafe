/**
 * Unit Test: Global Command Palette catalog, RBAC gating, shortcut dispatch, and focus restoration.
 *
 * Run: npm run test:command-palette
 */

import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { Tenant } from '../frontend/src/lib/types';
import {
  buildSettingsPermissions,
  canOpenSettingsPage,
  searchCommandPalette,
  type CommandPaletteCatalogContext,
  type CommandPaletteTranslators,
} from '../frontend/src/components/command-palette/catalog';
import {
  canOpenPaletteWithCmdK,
  captureFocusTarget,
  formatCommandPaletteShortcutBadge,
  matchCommandPaletteShortcut,
  resolveCommandPaletteActionError,
  resolveOpenPaletteKeyDisposition,
  resolveShortcutContext,
  restoreFocusTarget,
  type FocusableElementLike,
} from '../frontend/src/components/command-palette/shortcuts';

const ROOT = path.resolve(__dirname, '..');
const I18N_DIR = path.join(ROOT, 'frontend/src/lib/i18n/messages');

type LocaleBundle = Record<string, Record<string, unknown>>;

function loadLocaleBundle(locale: string): LocaleBundle {
  return JSON.parse(fs.readFileSync(path.join(I18N_DIR, `${locale}.json`), 'utf8')) as LocaleBundle;
}

function createTranslators(locale: string): CommandPaletteTranslators {
  const bundle = loadLocaleBundle(locale);
  const ns =
    (name: string) =>
    (key: string): string => {
      const section = bundle[name];
      if (section && typeof section === 'object' && typeof section[key] === 'string') {
        return section[key] as string;
      }
      return key;
    };

  return {
    commandPalette: ns('commandPalette'),
    nav: ns('nav'),
    settings: ns('settings'),
    pos: ns('pos'),
    tour: ns('tour'),
    common: ns('common'),
    settingsMap: {
      settings: ns('settings'),
      pos: ns('pos'),
      customerDisplay: ns('customerDisplay'),
      secureNetwork: ns('secureNetwork'),
      connect: ns('connect'),
      tax: ns('tax'),
      qrMenu: ns('qrMenu'),
      update: ns('update'),
      productAnalytics: ns('productAnalytics'),
      ai: ns('ai'),
      onboarding: ns('onboarding'),
    },
  };
}

function makeTenant(overrides: Partial<Tenant> = {}): Tenant {
  return {
    id: 1,
    business_name: 'Flo Test Cafe',
    business_type: 'restaurant',
    role: 'owner',
    ...overrides,
  };
}

function makeContext(
  overrides: Partial<CommandPaletteCatalogContext> = {},
): CommandPaletteCatalogContext {
  return {
    tenant: makeTenant(),
    pathname: '/dashboard',
    tablesRequired: true,
    kdsEnabled: true,
    whatsappEnabled: true,
    demoMode: false,
    isElectron: false,
    ...overrides,
  };
}

const enTranslators = createTranslators('en');
const arTranslators = createTranslators('ar');

// 1. Category filtering (All, Pages, Settings, Actions) & Settings catalog reuse
{
  const ctx = makeContext({ isElectron: true });
  const allResult = searchCommandPalette('', 'all', ctx, enTranslators);
  const pagesResult = searchCommandPalette('', 'pages', ctx, enTranslators);
  const settingsResult = searchCommandPalette('', 'settings', ctx, enTranslators);
  const actionsResult = searchCommandPalette('', 'actions', ctx, enTranslators);

  assert.ok(pagesResult.items.length > 0, 'owner should see permitted pages');
  assert.ok(settingsResult.items.length > 0, 'owner should see browsable settings tabs');
  assert.ok(actionsResult.items.length > 0, 'owner should see permitted actions');

  assert.equal(
    allResult.counts.all,
    allResult.counts.pages + allResult.counts.settings + allResult.counts.actions,
    'counts.all must equal pages + settings + actions',
  );
  assert.equal(allResult.items.length, allResult.counts.all);
  assert.ok(pagesResult.items.every((item) => item.kind === 'pages'));
  assert.ok(settingsResult.items.every((item) => item.kind === 'settings'));
  assert.ok(actionsResult.items.every((item) => item.kind === 'actions'));

  // Reuses SETTINGS_SEARCH_CATALOG synonyms and deep-links to /settings?tab=<tab>
  const printerSearch = searchCommandPalette('58mm', 'all', ctx, enTranslators);
  assert.ok(printerSearch.items.length > 0, '58mm synonym should return settings matches');
  assert.equal(printerSearch.items[0].id, 'setting-printers-hardware');
  assert.equal(printerSearch.items[0].href, '/settings?tab=receipts-printers');
  assert.equal(printerSearch.items[0].settingsTab, 'receipts-printers');

  const parcelSearch = searchCommandPalette('parcel', 'settings', ctx, enTranslators);
  assert.ok(
    parcelSearch.items.some(
      (item) => item.id === 'setting-charges-surcharges' && item.href === '/settings?tab=pos',
    ),
    'parcel keyword should match charges-surcharges on pos tab',
  );

  // Category chip filters results while preserving cross-category counts
  const ordersPagesOnly = searchCommandPalette('orders', 'pages', ctx, enTranslators);
  assert.ok(ordersPagesOnly.items.some((item) => item.href === '/orders'));
  assert.ok(ordersPagesOnly.items.every((item) => item.kind === 'pages'));
  assert.ok(ordersPagesOnly.counts.settings > 0, 'counts still report matching settings');

  // Action search matches quick actions
  const drawerSearch = searchCommandPalette('kick drawer', 'actions', ctx, enTranslators);
  assert.ok(
    drawerSearch.items.some((item) => item.actionId === 'kick-drawer'),
    'kick drawer query should find cash drawer action',
  );

  // Unmatched query returns empty list and zero counts
  const emptySearch = searchCommandPalette('zzzz-no-such-command-999', 'all', ctx, enTranslators);
  assert.deepEqual(emptySearch.items, []);
  assert.deepEqual(emptySearch.counts, { all: 0, pages: 0, settings: 0, actions: 0 });

  // Punctuation-only queries return empty results across all categories rather than browse mode
  for (const punctQuery of ['/', '---', '???', '   /   ', '()!']) {
    for (const category of ['all', 'pages', 'settings', 'actions'] as const) {
      const punctResult = searchCommandPalette(punctQuery, category, ctx, enTranslators);
      assert.deepEqual(
        punctResult.items,
        [],
        `punctuation-only query "${punctQuery}" in "${category}" must return no items`,
      );
      assert.deepEqual(
        punctResult.counts,
        { all: 0, pages: 0, settings: 0, actions: 0 },
        `punctuation-only query "${punctQuery}" in "${category}" must return zero counts`,
      );
    }
  }

  // RTL / Arabic locale search resolves localized titles cleanly
  const arAll = searchCommandPalette('', 'all', ctx, arTranslators);
  const arPosPage = arAll.items.find((item) => item.id === 'page-pos');
  assert.ok(arPosPage && arPosPage.title.length > 0, 'Arabic locale resolves page titles');
  const arLockAction = arAll.items.find((item) => item.actionId === 'lock-terminal');
  assert.ok(
    arLockAction && arLockAction.subtitle.includes('قفل'),
    'Arabic locale resolves commandPalette action descriptions',
  );
}

// 2. Permission gating (tenantCan) & feature/mode guards
{
  const ownerTenant = makeTenant({ role: 'owner' });
  assert.equal(canOpenSettingsPage(ownerTenant), true);
  assert.equal(buildSettingsPermissions(ownerTenant, false).isAdmin, true);
  assert.equal(buildSettingsPermissions(ownerTenant, false).canManageDatabase, true);

  // Cashier with explicit minimal permission set: no settings, no dashboard, no AI, no theme write
  const cashierTenant = makeTenant({
    role: 'cashier',
    permission_ids: [
      'pos.use',
      'orders.read',
      'customers.view',
      'printing.execute',
      'cash.movements.manage',
      'cash.shifts.open',
      'cash.shifts.close',
    ],
  });
  assert.equal(canOpenSettingsPage(cashierTenant), false);
  const cashierCtx = makeContext({ tenant: cashierTenant, pathname: '/pos', isElectron: true });
  const cashierResult = searchCommandPalette('', 'all', cashierCtx, enTranslators);

  assert.equal(
    cashierResult.counts.settings,
    0,
    'cashier without settings permission sees 0 settings',
  );
  assert.ok(
    !cashierResult.items.some((item) => item.id === 'page-settings'),
    'cashier must not see /settings page',
  );
  assert.ok(
    !cashierResult.items.some((item) => item.id === 'page-staff'),
    'cashier must not see /staff page',
  );
  assert.ok(
    cashierResult.items.some((item) => item.actionId === 'test-print'),
    'cashier with printing.execute sees test-print action',
  );
  assert.ok(
    cashierResult.items.some((item) => item.actionId === 'kick-drawer'),
    'cashier with cash.movements.manage sees kick-drawer action',
  );
  assert.ok(
    cashierResult.items.some((item) => item.actionId === 'lock-terminal'),
    'cashier sees lock-terminal action',
  );
  assert.ok(
    !cashierResult.items.some((item) => item.actionId === 'open-day-close'),
    'cashier without dashboard/reports/day-close permissions must not see open-day-close',
  );
  assert.ok(
    !cashierResult.items.some((item) => item.id === 'action-open-shifts'),
    'removed no-op open-shifts action must not be present',
  );
  assert.ok(
    !cashierResult.items.some((item) => item.actionId === 'toggle-theme'),
    'cashier without settings.manage must not see toggle-theme action',
  );
  assert.ok(
    !cashierResult.items.some((item) => item.actionId === 'open-ai-assistant'),
    'cashier without ai.use must not see AI assistant action',
  );
  assert.ok(
    !cashierResult.items.some((item) => item.actionId === 'open-kds-window'),
    'cashier without kitchen permission must not see KDS window action',
  );

  // Server with minimal permissions cannot see printer or cash drawer actions
  const serverTenant = makeTenant({
    role: 'server',
    permission_ids: ['orders.read', 'tables.view'],
  });
  const serverResult = searchCommandPalette(
    '',
    'all',
    makeContext({ tenant: serverTenant, pathname: '/orders' }),
    enTranslators,
  );
  assert.ok(!serverResult.items.some((item) => item.actionId === 'test-print'));
  assert.ok(!serverResult.items.some((item) => item.actionId === 'kick-drawer'));
  assert.ok(serverResult.items.some((item) => item.id === 'page-tables'));
  assert.ok(serverResult.items.some((item) => item.actionId === 'lock-terminal'));

  // Feature/mode guards
  const retailCtx = makeContext({
    tenant: makeTenant({ business_type: 'retail' }),
    tablesRequired: false,
    kdsEnabled: false,
    whatsappEnabled: false,
    isElectron: false,
    pathname: '/kds',
  });
  const retailResult = searchCommandPalette('', 'all', retailCtx, enTranslators);
  assert.ok(!retailResult.items.some((item) => item.id === 'page-tables'));
  assert.ok(!retailResult.items.some((item) => item.id === 'page-kds'));
  assert.ok(!retailResult.items.some((item) => item.id === 'page-whatsapp'));
  assert.ok(!retailResult.items.some((item) => item.actionId === 'open-kds-window'));
  assert.ok(
    !retailResult.items.some((item) => item.actionId === 'open-ai-assistant'),
    'AI assistant action is hidden on /kds where panel is not mounted',
  );

  // Day-close action requires dashboard.view + reports.view + cash.day-close
  const shiftOnlyDashboardTenant = makeTenant({
    role: 'manager',
    permission_ids: ['dashboard.view', 'cash.shifts.open', 'cash.shifts.close'],
  });
  const shiftOnlyDashboardResult = searchCommandPalette(
    '',
    'actions',
    makeContext({ tenant: shiftOnlyDashboardTenant }),
    enTranslators,
  );
  assert.ok(
    !shiftOnlyDashboardResult.items.some((item) => item.actionId === 'open-day-close'),
    'shift-only dashboard user without reports.view and cash.day-close must not see open-day-close',
  );

  const missingReportsTenant = makeTenant({
    role: 'manager',
    permission_ids: ['dashboard.view', 'cash.day-close'],
  });
  assert.ok(
    !searchCommandPalette(
      '',
      'actions',
      makeContext({ tenant: missingReportsTenant }),
      enTranslators,
    ).items.some((item) => item.actionId === 'open-day-close'),
    'user without reports.view must not see open-day-close',
  );

  const missingDayCloseTenant = makeTenant({
    role: 'manager',
    permission_ids: ['dashboard.view', 'reports.view'],
  });
  assert.ok(
    !searchCommandPalette(
      '',
      'actions',
      makeContext({ tenant: missingDayCloseTenant }),
      enTranslators,
    ).items.some((item) => item.actionId === 'open-day-close'),
    'user without cash.day-close must not see open-day-close',
  );

  const fullDayCloseTenant = makeTenant({
    role: 'manager',
    permission_ids: ['dashboard.view', 'reports.view', 'cash.day-close'],
  });
  assert.ok(
    searchCommandPalette(
      '',
      'actions',
      makeContext({ tenant: fullDayCloseTenant }),
      enTranslators,
    ).items.some((item) => item.actionId === 'open-day-close'),
    'user with dashboard.view, reports.view, and cash.day-close sees open-day-close',
  );

  // Unauthenticated tenant returns empty catalog
  const anonResult = searchCommandPalette(
    '',
    'all',
    makeContext({ tenant: null, pathname: '/kds' }),
    enTranslators,
  );
  assert.deepEqual(anonResult.items, []);
  assert.deepEqual(anonResult.counts, { all: 0, pages: 0, settings: 0, actions: 0 });

  // Page tour action only shows on routes that have a tour
  const unknownRouteResult = searchCommandPalette(
    '',
    'actions',
    makeContext({ pathname: '/not-a-toured-route' }),
    enTranslators,
  );
  assert.ok(!unknownRouteResult.items.some((item) => item.actionId === 'start-page-tour'));
  const posTourResult = searchCommandPalette(
    '',
    'actions',
    makeContext({ pathname: '/pos/' }),
    enTranslators,
  );
  assert.ok(posTourResult.items.some((item) => item.actionId === 'start-page-tour'));
}

// 3. Shortcut dispatch (Cmd/Ctrl+J everywhere; Cmd/Ctrl+K outside /pos only)
{
  // Cmd/Ctrl+J works on every route including /pos and /settings
  for (const route of ['/pos', '/pos/', '/dashboard', '/orders', '/settings', '/products']) {
    assert.equal(
      matchCommandPaletteShortcut(
        { key: 'j', ctrlKey: true },
        { pathname: route, isOpen: false, hasBlockingDialog: false, hasSettingsSearchInput: true },
      ),
      'toggle-j',
      `Ctrl+J should open palette on ${route}`,
    );
    assert.equal(
      matchCommandPaletteShortcut(
        { key: 'J', metaKey: true },
        { pathname: route, isOpen: false, hasBlockingDialog: false, hasSettingsSearchInput: true },
      ),
      'toggle-j',
      `Cmd+J should open palette on ${route}`,
    );
  }

  // Cmd/Ctrl+K NEVER hijacks /pos (open or closed, trailing slash or not)
  for (const posPath of ['/pos', '/pos/']) {
    for (const isOpen of [false, true]) {
      assert.equal(
        matchCommandPaletteShortcut(
          { key: 'k', ctrlKey: true },
          { pathname: posPath, isOpen, hasBlockingDialog: false },
        ),
        null,
        `Ctrl+K must not hijack ${posPath} (isOpen=${isOpen})`,
      );
      assert.equal(
        matchCommandPaletteShortcut(
          { key: 'k', metaKey: true },
          { pathname: posPath, isOpen, hasBlockingDialog: false },
        ),
        null,
        `Cmd+K must not hijack ${posPath} (isOpen=${isOpen})`,
      );
    }
  }

  // Cmd/Ctrl+K opens palette on dashboard routes outside /pos
  for (const route of ['/dashboard', '/orders', '/products', '/inventory', '/customers', '/kds']) {
    assert.equal(
      matchCommandPaletteShortcut(
        { key: 'k', ctrlKey: true },
        { pathname: route, isOpen: false, hasBlockingDialog: false },
      ),
      'toggle-k',
      `Ctrl+K should open palette on ${route}`,
    );
    assert.equal(
      matchCommandPaletteShortcut(
        { key: 'k', metaKey: true },
        { pathname: route, isOpen: false, hasBlockingDialog: false },
      ),
      'toggle-k',
      `Cmd+K should open palette on ${route}`,
    );
  }

  // On /settings, Cmd/Ctrl+K defers to settings inline search when mounted & palette closed
  assert.equal(
    matchCommandPaletteShortcut(
      { key: 'k', ctrlKey: true },
      {
        pathname: '/settings',
        isOpen: false,
        hasBlockingDialog: false,
        hasSettingsSearchInput: true,
      },
    ),
    null,
    'Ctrl+K defers to settings-search-input on /settings when palette is closed',
  );
  assert.equal(
    matchCommandPaletteShortcut(
      { key: 'k', ctrlKey: true },
      {
        pathname: '/settings',
        isOpen: true,
        hasBlockingDialog: false,
        hasSettingsSearchInput: true,
      },
    ),
    'toggle-k',
    'Ctrl+K closes palette if already open on /settings',
  );

  // Blocking dialog guard prevents opening on top of active modals, but allows toggling closed
  assert.equal(
    matchCommandPaletteShortcut(
      { key: 'j', ctrlKey: true },
      { pathname: '/pos', isOpen: false, hasBlockingDialog: true },
    ),
    null,
    'Ctrl+J must not open when a blocking dialog is open',
  );
  assert.equal(
    matchCommandPaletteShortcut(
      { key: 'k', ctrlKey: true },
      { pathname: '/dashboard', isOpen: false, hasBlockingDialog: true },
    ),
    null,
    'Ctrl+K must not open when a blocking dialog is open',
  );
  assert.equal(
    matchCommandPaletteShortcut(
      { key: 'j', ctrlKey: true },
      { pathname: '/pos', isOpen: true, hasBlockingDialog: true },
    ),
    'toggle-j',
    'Ctrl+J toggles palette closed while open',
  );

  // Modifier, repeat, defaultPrevented, and IME guards
  assert.equal(
    matchCommandPaletteShortcut(
      { key: '/', ctrlKey: false, metaKey: false },
      { pathname: '/pos', isOpen: false, hasBlockingDialog: false },
    ),
    null,
    'plain / must never trigger command palette',
  );
  assert.equal(
    matchCommandPaletteShortcut(
      { key: 'k', ctrlKey: true, shiftKey: true },
      { pathname: '/dashboard', isOpen: false, hasBlockingDialog: false },
    ),
    null,
    'Ctrl+Shift+K must not trigger command palette',
  );
  assert.equal(
    matchCommandPaletteShortcut(
      { key: 'j', ctrlKey: true, altKey: true },
      { pathname: '/dashboard', isOpen: false, hasBlockingDialog: false },
    ),
    null,
    'Ctrl+Alt+J must not trigger command palette',
  );
  assert.equal(
    matchCommandPaletteShortcut(
      { key: 'j', ctrlKey: true, repeat: true },
      { pathname: '/dashboard', isOpen: false, hasBlockingDialog: false },
    ),
    null,
    'repeat keydown must not toggle command palette',
  );
  assert.equal(
    matchCommandPaletteShortcut(
      { key: 'j', ctrlKey: true, defaultPrevented: true },
      { pathname: '/dashboard', isOpen: false, hasBlockingDialog: false },
    ),
    null,
    'defaultPrevented keydown must be ignored',
  );
  assert.equal(
    matchCommandPaletteShortcut(
      { key: 'j', ctrlKey: true, isComposing: true },
      { pathname: '/dashboard', isOpen: false, hasBlockingDialog: false },
    ),
    null,
    'IME composing keydown must be ignored',
  );

  // resolveShortcutContext detects settings-search-input and blocking dialogs from document
  const fakeDoc = {
    querySelector: (sel: string) =>
      sel.includes('settings-search-input') ? ({} as Element) : null,
    querySelectorAll: () => [
      {
        hasAttribute: () => false,
        getAttribute: () => null,
      },
    ],
  } as unknown as Document;

  const resolvedClosed = resolveShortcutContext('/settings', false, fakeDoc);
  assert.equal(resolvedClosed.hasBlockingDialog, true);
  assert.equal(resolvedClosed.hasSettingsSearchInput, true);

  const resolvedOpen = resolveShortcutContext('/settings', true, fakeDoc);
  assert.equal(resolvedOpen.hasBlockingDialog, false);

  // Shortcut badge reflects Cmd/Ctrl+K deferral on /pos and /settings with inline search
  assert.equal(canOpenPaletteWithCmdK('/pos', false), false);
  assert.equal(canOpenPaletteWithCmdK('/pos/', false), false);
  assert.equal(canOpenPaletteWithCmdK('/settings', true), false);
  assert.equal(canOpenPaletteWithCmdK('/settings/', true), false);
  assert.equal(canOpenPaletteWithCmdK('/settings', false), true);
  assert.equal(canOpenPaletteWithCmdK('/dashboard', false), true);

  assert.equal(formatCommandPaletteShortcutBadge('/pos', true, false), '⌘J');
  assert.equal(formatCommandPaletteShortcutBadge('/pos', false, false), 'Ctrl+J');
  assert.equal(formatCommandPaletteShortcutBadge('/settings', true, true), '⌘J');
  assert.equal(formatCommandPaletteShortcutBadge('/settings/', false, true), 'Ctrl+J');
  assert.equal(formatCommandPaletteShortcutBadge('/settings', true, false), '⌘K / ⌘J');
  assert.equal(formatCommandPaletteShortcutBadge('/dashboard', false, false), 'Ctrl+K / Ctrl+J');

  // Open-palette keydown disposition contains POS/barcode keys, closes on toggle, passes Escape to Radix
  assert.equal(
    resolveOpenPaletteKeyDisposition(
      { key: 'Escape' },
      { pathname: '/pos', hasBlockingDialog: false },
    ),
    'passthrough',
    'Escape passes through to Radix onEscapeKeyDown',
  );
  assert.equal(
    resolveOpenPaletteKeyDisposition(
      { key: 'j', ctrlKey: true },
      { pathname: '/pos', hasBlockingDialog: false },
    ),
    'close',
    'Ctrl+J closes open palette on /pos',
  );
  assert.equal(
    resolveOpenPaletteKeyDisposition(
      { key: 'k', ctrlKey: true },
      { pathname: '/settings', hasBlockingDialog: false, hasSettingsSearchInput: true },
    ),
    'close',
    'Ctrl+K closes open palette on /settings',
  );
  for (const posLeakEvent of [
    { key: '+' },
    { key: '-' },
    { key: 'F1' },
    { key: 'F4' },
    { key: '4', altKey: true },
    { key: 'F8' },
    { key: '/' },
    { key: '?' },
    { key: 'Backspace', altKey: true },
    { key: 'k', ctrlKey: true },
    { key: 'Enter' },
    { key: 'a' },
  ]) {
    assert.equal(
      resolveOpenPaletteKeyDisposition(posLeakEvent, {
        pathname: '/pos',
        hasBlockingDialog: false,
      }),
      'contain',
      `open palette must contain ${JSON.stringify(posLeakEvent)} before window POS listeners`,
    );
  }
}

// 4. Focus capture & restoration on dismiss
{
  let focusedWithPreventScroll = false;
  const searchInput: FocusableElementLike = {
    isConnected: true,
    tagName: 'INPUT',
    hasAttribute: () => false,
    getAttribute: () => null,
    focus: (opts) => {
      focusedWithPreventScroll = Boolean(opts?.preventScroll);
    },
  };

  const captured = captureFocusTarget({ activeElement: searchInput });
  assert.equal(captured, searchInput, 'captures connected focusable INPUT');
  assert.equal(restoreFocusTarget(captured), true, 'restores focus to captured element');
  assert.equal(focusedWithPreventScroll, true, 'restores focus with preventScroll');

  // Ignores BODY / HTML
  assert.equal(
    captureFocusTarget({ activeElement: { tagName: 'BODY', focus: () => undefined } }),
    null,
    'does not capture BODY',
  );
  assert.equal(
    captureFocusTarget({ activeElement: { tagName: 'HTML', focus: () => undefined } }),
    null,
    'does not capture HTML',
  );

  // Does not restore to disconnected, disabled, inert, hidden, or aria-hidden elements
  assert.equal(
    restoreFocusTarget({ ...searchInput, isConnected: false }),
    false,
    'skips disconnected element',
  );
  assert.equal(
    restoreFocusTarget({ ...searchInput, hasAttribute: (name) => name === 'disabled' }),
    false,
    'skips disabled element',
  );
  assert.equal(
    restoreFocusTarget({ ...searchInput, hasAttribute: (name) => name === 'inert' }),
    false,
    'skips inert element',
  );
  assert.equal(
    restoreFocusTarget({
      ...searchInput,
      getAttribute: (name) => (name === 'aria-hidden' ? 'true' : null),
    }),
    false,
    'skips aria-hidden element',
  );
}

// 5. Hardware action error resolution (no raw snake_case codes in toasts)
{
  const shiftGuidance = enTranslators.pos('validationShiftRequiredGuidance');
  const kickFallback = enTranslators.settings('cashDrawerPulseFailed');
  const testPrintFallback = enTranslators.settings('testPrintFailed');

  assert.equal(
    resolveCommandPaletteActionError(
      { response: { data: { error: 'open_cash_shift_required' } } },
      kickFallback,
      { open_cash_shift_required: shiftGuidance },
    ),
    shiftGuidance,
    'open_cash_shift_required maps to localized shift guidance',
  );
  assert.equal(
    resolveCommandPaletteActionError(
      { response: { data: { error: 'regional_not_configured' } } },
      testPrintFallback,
    ),
    testPrintFallback,
    'unmapped snake_case regional_not_configured falls back to localized failure toast',
  );
  assert.equal(
    resolveCommandPaletteActionError('open_cash_shift_required', kickFallback),
    kickFallback,
    'unmapped string snake_case code falls back to localized failure toast',
  );
  assert.equal(
    resolveCommandPaletteActionError(
      { response: { data: { error: 'No default printer configured' } } },
      testPrintFallback,
    ),
    'No default printer configured',
    'human-readable backend message is preserved',
  );
  assert.equal(
    resolveCommandPaletteActionError(new Error('network'), testPrintFallback),
    testPrintFallback,
    'non-HTTP error falls back to localized failure toast',
  );
}

console.log('✅ All Command Palette unit tests passed.');
