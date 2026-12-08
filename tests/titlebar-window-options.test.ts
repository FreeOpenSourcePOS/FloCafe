import * as assert from 'node:assert/strict';
import { isAllowedLocalWindowUrl } from '../main/security/url-allowlist';
import {
  applyTitleBarOverlayTheme,
  appendThemeQueryParam,
  attachTitleBarThemeSync,
  isThemeMode,
  resolveInitialIsDark,
  resolveThemeMode,
  resolveTitleBarOverlayColors,
  supportsTitleBarOverlay,
  TITLE_BAR_HEIGHT,
  TITLE_BAR_OVERLAY_COLORS,
} from '../main/title-bar-theme';
import {
  applyBackgroundLaunchAppPolicy,
  applyWindowControlAction,
  attachChildWindowLifecycleGuards,
  createKdsWindow,
  createLocalWindowOpenHandler,
  createMainWindow,
  createMainWindowWillRedirectHandler,
  getKdsWindowOptions,
  getPopupWindowOptions,
  getSingleInstanceLockData,
  handleSecondInstanceLaunch,
  isBackgroundLaunch,
  isBackgroundSecondInstance,
  resolveTitleBarMode,
  revealMainWindow,
  revealSecondaryWindow,
  runModalUnlessBackgroundLaunch,
} from '../main/window-options';

class FakeBrowserWindow {
  constructor(public readonly options: any) {}
}

const originalBackgroundLaunch = process.env.FLOCAFE_BACKGROUND_LAUNCH;
delete process.env.FLOCAFE_BACKGROUND_LAUNCH;
const restoreBackgroundLaunchEnv = () => {
  if (originalBackgroundLaunch !== undefined) {
    process.env.FLOCAFE_BACKGROUND_LAUNCH = originalBackgroundLaunch;
  } else {
    delete process.env.FLOCAFE_BACKGROUND_LAUNCH;
  }
};
process.once('exit', restoreBackgroundLaunchEnv);

const macMainWindow = createMainWindow(FakeBrowserWindow as any, '/tmp/preload.js', 'darwin');
const windowsMainWindow = createMainWindow(FakeBrowserWindow as any, '/tmp/preload.js', 'win32');
const linuxMainWindow = createMainWindow(FakeBrowserWindow as any, '/tmp/preload.js', 'linux');
const darkMainWindow = createMainWindow(
  FakeBrowserWindow as any,
  '/tmp/preload.js',
  'darwin',
  true,
);

assert.equal(macMainWindow.options.name, 'flo-main');
assert.equal(macMainWindow.options.windowStatePersistence, true);
assert.equal(macMainWindow.options.titleBarStyle, 'hiddenInset');
assert.equal(windowsMainWindow.options.titleBarStyle, 'hidden');
assert.equal(linuxMainWindow.options.titleBarStyle, 'hidden');
assert.deepEqual(macMainWindow.options.titleBarOverlay, {
  color: '#ffffff',
  symbolColor: '#0a0a0a',
  height: 40,
});
assert.deepEqual(darkMainWindow.options.titleBarOverlay, {
  color: '#0f0f0f',
  symbolColor: '#fafafa',
  height: 40,
});
assert.equal(macMainWindow.options.webPreferences.preload, '/tmp/preload.js');
assert.equal(macMainWindow.options.webPreferences.contextIsolation, true);
assert.equal(macMainWindow.options.webPreferences.nodeIntegration, false);
assert.equal(macMainWindow.options.webPreferences.sandbox, true);
assert.equal(
  'frame' in macMainWindow.options,
  false,
  'the native-controls design does not remove the window frame',
);

// An options override merges webPreferences: it cannot replace the generated
// preload and isolation settings, and its other keys still apply.
const overriddenOptionsWindow = createMainWindow(
  FakeBrowserWindow as any,
  '/tmp/preload.js',
  'darwin',
  false,
  { width: 1200, webPreferences: { backgroundThrottling: false } },
);
assert.equal(overriddenOptionsWindow.options.width, 1200);
assert.equal(overriddenOptionsWindow.options.webPreferences.preload, '/tmp/preload.js');
assert.equal(overriddenOptionsWindow.options.webPreferences.contextIsolation, true);
assert.equal(overriddenOptionsWindow.options.webPreferences.nodeIntegration, false);
assert.equal(overriddenOptionsWindow.options.webPreferences.sandbox, true);
assert.equal(overriddenOptionsWindow.options.webPreferences.backgroundThrottling, false);

// macOS traffic lights are vertically centered in the 40px bar (buttons are 12px tall).
assert.deepEqual(macMainWindow.options.trafficLightPosition, { x: 16, y: 14 });
assert.equal(
  'trafficLightPosition' in windowsMainWindow.options,
  false,
  'trafficLightPosition is macOS-only',
);
assert.equal(
  'trafficLightPosition' in linuxMainWindow.options,
  false,
  'trafficLightPosition is macOS-only',
);

const localWindowOpenHandler = createLocalWindowOpenHandler(
  isAllowedLocalWindowUrl,
  () => 3001,
  () => '192.168.1.50',
);

// ── Title-bar mode resolution (Phase 2 fallback gating) ───────────────────────

// Captain-verified configuration: Debian + GNOME on real hardware with a
// modern Electron keeps native overlay controls.
assert.equal(
  resolveTitleBarMode({ platform: 'linux', electronVersion: '43.4.0', overlayApiPresent: true }),
  'native-overlay',
);
assert.equal(
  resolveTitleBarMode({ platform: 'darwin', electronVersion: '43.4.0', overlayApiPresent: true }),
  'native-overlay',
);
assert.equal(
  resolveTitleBarMode({ platform: 'darwin', electronVersion: '43.4.0', overlayApiPresent: false }),
  'native-overlay',
  'macOS supplies native traffic lights and resolves to native-overlay even without WCO overlay API',
);
assert.equal(
  resolveTitleBarMode({ platform: 'darwin', electronVersion: '32.0.0', overlayApiPresent: false }),
  'native-overlay',
  'macOS supplies native traffic lights across runtime versions',
);
assert.equal(
  resolveTitleBarMode({ platform: 'win32', electronVersion: '33.0.0', overlayApiPresent: true }),
  'native-overlay',
);
// Pre-33 Electron builds can end up hidden-with-no-controls when the overlay
// silently fails; they must fall back instead.
assert.equal(
  resolveTitleBarMode({ platform: 'linux', electronVersion: '32.3.1', overlayApiPresent: true }),
  'html-fallback',
);
assert.equal(
  resolveTitleBarMode({ platform: 'win32', electronVersion: '32.3.1', overlayApiPresent: true }),
  'html-fallback',
);
// Missing runtime overlay API (defensive probe) forces the fallback on Windows/Linux.
assert.equal(
  resolveTitleBarMode({ platform: 'linux', electronVersion: '43.4.0', overlayApiPresent: false }),
  'html-fallback',
);
assert.equal(
  resolveTitleBarMode({ platform: 'win32', electronVersion: '43.4.0', overlayApiPresent: false }),
  'html-fallback',
);
assert.equal(
  resolveTitleBarMode({ platform: 'freebsd', electronVersion: '43.4.0', overlayApiPresent: true }),
  'html-fallback',
);
// Malformed version strings must fail closed.
assert.equal(
  resolveTitleBarMode({ platform: 'linux', electronVersion: '', overlayApiPresent: true }),
  'html-fallback',
);
assert.equal(
  resolveTitleBarMode({ platform: 'linux', electronVersion: '33oops', overlayApiPresent: true }),
  'html-fallback',
);

const linuxFallbackMainWindow = createMainWindow(
  FakeBrowserWindow as any,
  '/tmp/preload.js',
  'linux',
  'html-fallback',
);
assert.equal(linuxFallbackMainWindow.options.titleBarStyle, 'hidden');
assert.equal(
  'titleBarOverlay' in linuxFallbackMainWindow.options,
  false,
  'fallback mode must not ship hidden-with-no-controls: renderer draws the caption buttons',
);
assert.equal(linuxFallbackMainWindow.options.webPreferences.contextIsolation, true);

// ── Window-control action application (IPC verb set) ─────────────────────────

class FakeWindow {
  calls: string[] = [];
  maximized = false;
  fullscreen = false;
  isDestroyed() {
    return false;
  }
  minimize() {
    this.calls.push('minimize');
  }
  isMaximized() {
    return this.maximized;
  }
  maximize() {
    this.maximized = true;
    this.calls.push('maximize');
  }
  unmaximize() {
    this.maximized = false;
    this.calls.push('unmaximize');
  }
  isFullScreen() {
    return this.fullscreen;
  }
  setFullScreen(val: boolean) {
    this.fullscreen = val;
    this.calls.push(`fullscreen:${val}`);
  }
  close() {
    this.calls.push('close');
  }
}

const win = new FakeWindow();
assert.deepEqual(applyWindowControlAction(win as any, 'minimize'), { success: true });
assert.deepEqual(applyWindowControlAction(win as any, 'toggle-maximize'), { success: true });
assert.equal(win.maximized, true, 'toggle-maximize maximizes a restored window');
assert.deepEqual(applyWindowControlAction(win as any, 'toggle-maximize'), { success: true });
assert.equal(win.maximized, false, 'toggle-maximize restores a maximized window');
win.fullscreen = true;
assert.deepEqual(applyWindowControlAction(win as any, 'toggle-maximize'), { success: true });
assert.equal(win.fullscreen, false, 'toggle-maximize exits fullscreen if window is fullscreen');
assert.deepEqual(applyWindowControlAction(win as any, 'close'), { success: true });
assert.deepEqual(win.calls, ['minimize', 'maximize', 'unmaximize', 'fullscreen:false', 'close']);

for (const bad of ['destroy', '', 'minimize ', 'MAXIMIZE', undefined, null, 42]) {
  assert.deepEqual(
    applyWindowControlAction(win as any, bad),
    { error: 'Unsupported window action' },
    `action ${String(bad)} must be rejected`,
  );
}
assert.deepEqual(
  win.calls,
  ['minimize', 'maximize', 'unmaximize', 'fullscreen:false', 'close'],
  'rejected actions must not touch the window',
);
const printPopup = localWindowOpenHandler({ url: 'about:blank' });
assert.equal(printPopup?.action, 'allow');
assert.deepEqual(printPopup?.overrideBrowserWindowOptions, {
  width: 800,
  height: 600,
  title: 'Print Receipt',
  autoHideMenuBar: true,
  webPreferences: {
    contextIsolation: true,
    nodeIntegration: false,
    sandbox: true,
  },
});
assert.equal('titleBarStyle' in (printPopup?.overrideBrowserWindowOptions || {}), false);
assert.equal('titleBarOverlay' in (printPopup?.overrideBrowserWindowOptions || {}), false);
assert.equal('frame' in (printPopup?.overrideBrowserWindowOptions || {}), false);

const kitchenPopup = localWindowOpenHandler({ url: 'http://localhost:3001/kds' });
assert.equal(kitchenPopup?.action, 'allow');
assert.equal(kitchenPopup?.overrideBrowserWindowOptions.title, 'Flo - Kitchen Display');
assert.equal(kitchenPopup?.overrideBrowserWindowOptions.width, 1280);
assert.equal(kitchenPopup?.overrideBrowserWindowOptions.height, 800);

const kdsWindow = createKdsWindow(FakeBrowserWindow as any);
assert.equal(
  kdsWindow.options.webPreferences.preload,
  undefined,
  'KDS keeps the privileged preload bridge removed',
);
assert.equal(kdsWindow.options.webPreferences.contextIsolation, true);
assert.equal(kdsWindow.options.webPreferences.nodeIntegration, false);
assert.equal(kdsWindow.options.webPreferences.sandbox, true);

const childGuardEvents: string[] = [];
const childListeners = new Map<string, (...args: any[]) => void>();
let createdListener: ((child: any) => void) | null = null;
let childWillNavigateCalls = 0;
attachChildWindowLifecycleGuards(
  {
    on: (event, listener) => {
      if (event === 'did-create-window') createdListener = listener;
    },
  },
  () => {
    childWillNavigateCalls += 1;
  },
);
assert.ok(createdListener, 'did-create-window listener is attached');
createdListener!({
  webContents: {
    setWindowOpenHandler: () => {},
    on: (event: string, listener: (...args: any[]) => void) => {
      childGuardEvents.push(event);
      childListeners.set(event, listener);
    },
  },
});
assert.deepEqual(
  childGuardEvents,
  ['will-navigate', 'will-redirect'],
  'child windows attach both will-navigate and will-redirect guards',
);
let subframePrevented = false;
childListeners.get('will-redirect')!(
  {
    preventDefault: () => {
      subframePrevented = true;
    },
  },
  'https://example.com/subframe',
  false,
  false,
);
assert.equal(subframePrevented, true, 'subframe will-redirect is prevented');
assert.equal(
  childWillNavigateCalls,
  0,
  'subframe will-redirect does not delegate to willNavigateHandler / openExternal',
);

const redirectWarnings: unknown[][] = [];
const redirectHandler = createMainWindowWillRedirectHandler(
  isAllowedLocalWindowUrl,
  () => 3001,
  () => '192.168.1.50',
  (...args) => redirectWarnings.push(args),
);
let localRedirectPrevented = false;
redirectHandler(
  {
    preventDefault: () => {
      localRedirectPrevented = true;
    },
  },
  'http://localhost:3001/orders',
  false,
  true,
);
assert.equal(localRedirectPrevented, false, 'local app redirect is allowed');
let externalRedirectPrevented = false;
redirectHandler(
  {
    preventDefault: () => {
      externalRedirectPrevented = true;
    },
  },
  'https://evil.example/redirect',
  false,
  false,
);
assert.equal(externalRedirectPrevented, true, 'disallowed external redirect is prevented');
assert.equal(redirectWarnings.length, 1, 'disallowed redirect logs a warning');
assert.equal('titleBarStyle' in kdsWindow.options, false, 'KDS keeps stock window chrome');
assert.equal('titleBarOverlay' in kdsWindow.options, false, 'KDS keeps stock window chrome');
assert.equal('frame' in kdsWindow.options, false, 'KDS keeps stock window chrome');

console.log('Title-bar main-window options and popup/KDS exclusions are preserved.');

// ── Theme-following overlay colors (#458) ────────────────────────────────────

// The static constructor options use the light tokens.
assert.deepEqual(resolveTitleBarOverlayColors(false), TITLE_BAR_OVERLAY_COLORS.light);
assert.deepEqual(resolveTitleBarOverlayColors(true), TITLE_BAR_OVERLAY_COLORS.dark);
assert.deepEqual(TITLE_BAR_OVERLAY_COLORS.light, { color: '#ffffff', symbolColor: '#0a0a0a' });
assert.deepEqual(TITLE_BAR_OVERLAY_COLORS.dark, { color: '#0f0f0f', symbolColor: '#fafafa' });
assert.equal(TITLE_BAR_HEIGHT, 40);

// Platform gating: overlay updates only where setTitleBarOverlay works.
assert.equal(supportsTitleBarOverlay('darwin'), true);
assert.equal(supportsTitleBarOverlay('win32'), true);
assert.equal(supportsTitleBarOverlay('linux'), false);

function makeOverlaySpy(): { calls: unknown[]; win: unknown } {
  const calls: unknown[] = [];
  return {
    calls,
    win: {
      setTitleBarOverlay(options: unknown) {
        calls.push(options);
      },
    },
  };
}

const darkCall = makeOverlaySpy();
assert.equal(applyTitleBarOverlayTheme(darkCall.win, true, 'darwin'), true);
assert.deepEqual(darkCall.calls, [{ color: '#0f0f0f', symbolColor: '#fafafa', height: 40 }]);

const lightCall = makeOverlaySpy();
assert.equal(applyTitleBarOverlayTheme(lightCall.win, false, 'win32'), true);
assert.deepEqual(lightCall.calls, [{ color: '#ffffff', symbolColor: '#0a0a0a', height: 40 }]);

// Unsupported platform and missing/unusable API must no-op without throwing.
const linuxCall = makeOverlaySpy();
assert.equal(applyTitleBarOverlayTheme(linuxCall.win, true, 'linux'), false);
assert.equal(linuxCall.calls.length, 0);
assert.equal(applyTitleBarOverlayTheme({}, true, 'darwin'), false);
assert.equal(applyTitleBarOverlayTheme(null, true, 'win32'), false);
const throwingWin = {
  setTitleBarOverlay() {
    throw new Error('overlay rejected');
  },
};
assert.equal(
  applyTitleBarOverlayTheme(throwingWin, true, 'darwin'),
  false,
  'runtime rejection degrades to no-op',
);

// Theme sync wiring follows nativeTheme 'updated' events with live state.
function makeFakeNativeTheme(initialDark: boolean): {
  shouldUseDarkColors: boolean;
  listeners: Array<() => void>;
  emitUpdated(): void;
} {
  return {
    shouldUseDarkColors: initialDark,
    listeners: [],
    emitUpdated() {
      for (const listener of this.listeners) listener();
    },
    on(_event: string, listener: () => void) {
      this.listeners.push(listener);
      return this;
    },
    off(_event: string, listener: () => void) {
      this.listeners = this.listeners.filter((l) => l !== listener);
      return this;
    },
  } as any;
}

const syncTheme = makeFakeNativeTheme(false);
const synced = makeOverlaySpy();
const unsubscribe = attachTitleBarThemeSync(syncTheme, () => synced.win, 'darwin');
syncTheme.shouldUseDarkColors = true;
syncTheme.emitUpdated();
assert.deepEqual(synced.calls, [{ color: '#0f0f0f', symbolColor: '#fafafa', height: 40 }]);
syncTheme.shouldUseDarkColors = false;
syncTheme.emitUpdated();
assert.deepEqual(synced.calls[1], { color: '#ffffff', symbolColor: '#0a0a0a', height: 40 });
unsubscribe();
syncTheme.emitUpdated();
assert.equal(synced.calls.length, 2, 'unsubscribed listeners stop receiving updates');

// No listener is registered on unsupported platforms, and missing windows no-op.
const linuxTheme = makeFakeNativeTheme(true);
const linuxUnsubscribe = attachTitleBarThemeSync(linuxTheme, () => null, 'linux');
linuxUnsubscribe(); // must be safe even when nothing was subscribed
assert.equal(linuxTheme.listeners.length, 0, 'Linux does not subscribe to nativeTheme updates');
const missingWindowTheme = makeFakeNativeTheme(true);
attachTitleBarThemeSync(missingWindowTheme, () => null, 'darwin');
missingWindowTheme.emitUpdated(); // must not throw while the window is absent

console.log('Title-bar dynamic theme overlay resolution and platform guards pass.');
console.log(
  'Title-bar main-window options, fallback gating, and popup/KDS exclusions are preserved.',
);

// gh-513: theme-mode helpers
assert.equal(resolveThemeMode(undefined), 'system');
assert.equal(resolveThemeMode(null), 'system');
assert.equal(resolveThemeMode('bogus'), 'system');
assert.equal(resolveThemeMode('light'), 'light');
assert.equal(resolveThemeMode('dark'), 'dark');
assert.equal(resolveThemeMode('system'), 'system');
assert.equal(isThemeMode('light'), true);
assert.equal(isThemeMode('DARK'), false);
assert.equal(isThemeMode(42), false);
assert.equal(resolveInitialIsDark('dark', false), true);
assert.equal(resolveInitialIsDark('system', true), true);
assert.equal(resolveInitialIsDark('system', false), false);
assert.equal(resolveInitialIsDark('light', true), false);
assert.equal(
  appendThemeQueryParam('http://192.168.1.5:3002/kds', true),
  'http://192.168.1.5:3002/kds?theme=dark',
);
assert.equal(
  appendThemeQueryParam('http://192.168.1.5:3002/kds?table=3', false),
  'http://192.168.1.5:3002/kds?table=3&theme=light',
);
assert.equal(
  appendThemeQueryParam('http://192.168.1.5:3002/kds?theme=dark', false),
  'http://192.168.1.5:3002/kds?theme=light',
);
assert.equal(appendThemeQueryParam('not a url', true), 'not a url');
console.log('Theme-mode helpers (gh-513) resolve, validate, and rewrite URLs.');

// ── Background launch (FLOCAFE_BACKGROUND_LAUNCH=1) ──────────────────────────

assert.equal(isBackgroundLaunch({}), false);
assert.equal(isBackgroundLaunch({ FLOCAFE_BACKGROUND_LAUNCH: '0' }), false);
assert.equal(isBackgroundLaunch({ FLOCAFE_BACKGROUND_LAUNCH: 'true' }), false);
assert.equal(isBackgroundLaunch({ FLOCAFE_BACKGROUND_LAUNCH: '1' }), true);

const bgEnv = { FLOCAFE_BACKGROUND_LAUNCH: '1' };
const bgMainWindow = createMainWindow(
  FakeBrowserWindow as any,
  '/tmp/preload.js',
  'darwin',
  false,
  'native-overlay',
  { show: true, width: 1280 },
  bgEnv,
);
assert.equal(
  bgMainWindow.options.show,
  false,
  'FLOCAFE_BACKGROUND_LAUNCH=1 must force show: false even when options pass show: true',
);
assert.equal(bgMainWindow.options.width, 1280);

const normalMainShowOverride = createMainWindow(
  FakeBrowserWindow as any,
  '/tmp/preload.js',
  'darwin',
  false,
  'native-overlay',
  { show: true },
  {},
);
assert.equal(normalMainShowOverride.options.show, true);

assert.equal(getKdsWindowOptions(bgEnv).show, false);
assert.equal('show' in getKdsWindowOptions({}), false);
assert.equal(getPopupWindowOptions(true, bgEnv).show, false);
assert.equal('show' in getPopupWindowOptions(true, {}), false);

const bgKdsWindow = createKdsWindow(FakeBrowserWindow as any, bgEnv);
assert.equal(bgKdsWindow.options.show, false);

const revealLog: string[] = [];
const fakeRevealWindow = {
  minimized: true,
  isMinimized() {
    return this.minimized;
  },
  restore() {
    revealLog.push('restore');
  },
  show() {
    revealLog.push('show');
  },
  showInactive() {
    revealLog.push('showInactive');
  },
  focus() {
    revealLog.push('focus');
  },
  webContents: {
    focus() {
      revealLog.push('webContents.focus');
    },
  },
};

revealMainWindow(fakeRevealWindow, true);
assert.deepEqual(
  revealLog,
  ['showInactive'],
  'background launch must reveal with showInactive() without restoring or focusing',
);

revealLog.length = 0;
revealMainWindow(fakeRevealWindow, false);
assert.deepEqual(
  revealLog,
  ['restore', 'show', 'focus', 'webContents.focus'],
  'normal launch must preserve restore + show + focus behavior',
);

let dockHideCalls = 0;
const fakeApp = {
  dock: {
    hide() {
      dockHideCalls += 1;
    },
  },
};
assert.equal(applyBackgroundLaunchAppPolicy(fakeApp, 'darwin', {}), false);
assert.equal(dockHideCalls, 0);
assert.equal(applyBackgroundLaunchAppPolicy(fakeApp, 'linux', bgEnv), true);
assert.equal(dockHideCalls, 0, 'dock.hide() is macOS-only');
assert.equal(applyBackgroundLaunchAppPolicy(fakeApp, 'darwin', bgEnv), true);
assert.equal(dockHideCalls, 1, 'FLOCAFE_BACKGROUND_LAUNCH=1 hides macOS dock icon');

try {
  process.env.FLOCAFE_BACKGROUND_LAUNCH = '1';
  const bgPrintPopup = localWindowOpenHandler({ url: 'about:blank' });
  assert.equal(bgPrintPopup?.action, 'allow');
  assert.equal(bgPrintPopup?.overrideBrowserWindowOptions.show, false);
} finally {
  restoreBackgroundLaunchEnv();
}

// Single-instance lock data and second-instance focus suppression (normal primary + background secondary).
assert.equal(getSingleInstanceLockData({}), undefined);
assert.deepEqual(getSingleInstanceLockData(bgEnv), { backgroundLaunch: true });
assert.equal(isBackgroundSecondInstance(undefined, {}), false);
assert.equal(isBackgroundSecondInstance({ backgroundLaunch: true }, {}), true);
assert.equal(isBackgroundSecondInstance(undefined, bgEnv), true);

const secondInstanceCalls: string[] = [];
const secondInstanceWindow = {
  isDestroyed: () => false,
  focus: () => secondInstanceCalls.push('focus'),
  setAlwaysOnTop: (flag: boolean) => secondInstanceCalls.push(`alwaysOnTop:${flag}`),
};
assert.equal(
  handleSecondInstanceLaunch({
    additionalData: { backgroundLaunch: true },
    mainWindow: secondInstanceWindow,
    platform: 'linux',
    activateMainWindow: () => secondInstanceCalls.push('activate'),
    focusApp: () => secondInstanceCalls.push('app.focus'),
    env: {},
  }),
  false,
  'background secondary launch must not activate or focus a normal primary instance',
);
assert.deepEqual(secondInstanceCalls, []);

assert.equal(
  handleSecondInstanceLaunch({
    additionalData: undefined,
    mainWindow: secondInstanceWindow,
    platform: 'linux',
    activateMainWindow: () => secondInstanceCalls.push('activate'),
    focusApp: () => secondInstanceCalls.push('app.focus'),
    env: {},
  }),
  true,
  'normal secondary launch must activate and focus a normal primary instance',
);
assert.deepEqual(secondInstanceCalls, [
  'activate',
  'focus',
  'alwaysOnTop:true',
  'alwaysOnTop:false',
  'app.focus',
]);

// Secondary window reveal (KDS reopen + allowed popup ready-to-show in background mode).
const secondaryCalls: string[] = [];
const fakeSecondary = {
  showInactive: () => secondaryCalls.push('showInactive'),
  focus: () => secondaryCalls.push('focus'),
};
revealSecondaryWindow(fakeSecondary, true);
revealSecondaryWindow(fakeSecondary, false);
assert.deepEqual(secondaryCalls, ['showInactive', 'focus']);

let childCreatedListener: ((child: any) => void) | null = null;
attachChildWindowLifecycleGuards(
  {
    on(_event, listener) {
      childCreatedListener = listener;
    },
  },
  () => {},
  undefined,
  bgEnv,
);
assert.ok(childCreatedListener);
const popupEvents: string[] = [];
let readyToShowHandler: (() => void) | null = null;
(childCreatedListener as (child: any) => void)({
  webContents: {
    setWindowOpenHandler: (handler: any) => {
      assert.deepEqual(handler({ url: 'http://localhost:3001' }), { action: 'deny' });
      popupEvents.push('deny-handler-installed');
    },
    on: (event: string) => {
      popupEvents.push(`wc:${event}`);
    },
  },
  once: (event: string, listener: () => void) => {
    if (event === 'ready-to-show') readyToShowHandler = listener;
  },
  isDestroyed: () => false,
  showInactive: () => popupEvents.push('showInactive'),
});
assert.ok(readyToShowHandler, 'background mode must wire ready-to-show reveal for child popups');
(readyToShowHandler as () => void)();
assert.deepEqual(popupEvents, [
  'deny-handler-installed',
  'wc:will-navigate',
  'wc:will-redirect',
  'showInactive',
]);

// Modal prompts must be suppressed under FLOCAFE_BACKGROUND_LAUNCH=1 and run normally otherwise.
void (async () => {
  let modalCalls = 0;
  const skipped = await runModalUnlessBackgroundLaunch(async () => {
    modalCalls += 1;
    return 'shown';
  }, bgEnv);
  assert.equal(skipped, undefined);
  assert.equal(modalCalls, 0);

  const shown = await runModalUnlessBackgroundLaunch(async () => {
    modalCalls += 1;
    return 'shown';
  }, {});
  assert.equal(shown, 'shown');
  assert.equal(modalCalls, 1);

  console.log('FLOCAFE_BACKGROUND_LAUNCH=1 window and dock behavior verified.');
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
