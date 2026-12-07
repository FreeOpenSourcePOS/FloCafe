import type { BrowserWindow, BrowserWindowConstructorOptions } from 'electron';
import { resolveTitleBarOverlayColors, TITLE_BAR_HEIGHT } from './title-bar-theme';

/** How the main window's caption controls are supplied. */
export type TitleBarMode = 'native-overlay' | 'html-fallback';

/** The single narrow window-control verb set exposed over IPC. */
export type WindowControlAction = 'minimize' | 'toggle-maximize' | 'close';

export type BrowserWindowConstructor = new (
  options: BrowserWindowConstructorOptions,
) => BrowserWindow;

// Centers 12px macOS traffic-light buttons in the 40px custom title bar.
export const MAC_TRAFFIC_LIGHT_POSITION = { x: 16, y: 14 } as const;

/** Minimum Electron major version with dependable Window Controls Overlay APIs. */
const MIN_OVERLAY_ELECTRON_MAJOR = 33;

/** Resolves whether to use native titleBarOverlay or fallback to HTML caption buttons. */
export function resolveTitleBarMode(probe: {
  platform: NodeJS.Platform;
  electronVersion: string;
  overlayApiPresent: boolean;
}): TitleBarMode {
  if (probe.platform !== 'darwin' && probe.platform !== 'win32' && probe.platform !== 'linux') {
    return 'html-fallback';
  }
  if (probe.platform === 'darwin') {
    // macOS supplies native traffic lights via titleBarStyle: 'hiddenInset'.
    // It never needs HTML fallback caption buttons.
    return 'native-overlay';
  }
  const versionMatch =
    /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/.exec(
      probe.electronVersion,
    );
  const major = versionMatch ? Number(versionMatch[1]) : Number.NaN;
  if (!Number.isSafeInteger(major) || major < MIN_OVERLAY_ELECTRON_MAJOR) return 'html-fallback';
  if (!probe.overlayApiPresent) return 'html-fallback';
  return 'native-overlay';
}

/** Returns true when Electron should launch without stealing desktop focus. */
export function isBackgroundLaunch(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.FLOCAFE_BACKGROUND_LAUNCH === '1';
}

export interface SingleInstanceLockData {
  backgroundLaunch?: boolean;
}

/** Returns single-instance lock metadata so background launches do not focus an existing primary. */
export function getSingleInstanceLockData(
  env: NodeJS.ProcessEnv = process.env,
): SingleInstanceLockData | undefined {
  return isBackgroundLaunch(env) ? { backgroundLaunch: true } : undefined;
}

/** True when either the primary process or the secondary launcher requested background mode. */
export function isBackgroundSecondInstance(
  additionalData: unknown,
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  if (isBackgroundLaunch(env)) return true;
  return (
    typeof additionalData === 'object' &&
    additionalData !== null &&
    (additionalData as SingleInstanceLockData).backgroundLaunch === true
  );
}

export interface SecondInstanceWindowTarget {
  isDestroyed: () => boolean;
  focus: () => void;
  setAlwaysOnTop: (flag: boolean) => void;
}

/** Handles a second-instance notification without stealing focus when either side is background. */
export function handleSecondInstanceLaunch(options: {
  additionalData: unknown;
  mainWindow: SecondInstanceWindowTarget | null;
  platform: NodeJS.Platform;
  activateMainWindow: () => void;
  focusApp: () => void;
  env?: NodeJS.ProcessEnv;
}): boolean {
  if (isBackgroundSecondInstance(options.additionalData, options.env)) return false;
  options.activateMainWindow();
  if (options.mainWindow && !options.mainWindow.isDestroyed()) {
    options.mainWindow.focus();
    if (options.platform === 'linux') {
      options.mainWindow.setAlwaysOnTop(true);
      options.mainWindow.setAlwaysOnTop(false);
      options.focusApp();
    }
  }
  return true;
}

export interface WindowRevealTarget {
  isMinimized?: () => boolean;
  restore?: () => void;
  show: () => void;
  showInactive?: () => void;
  focus: () => void;
  webContents?: { focus?: () => void };
}

/** Shows the main window, avoiding focus steal when FLOCAFE_BACKGROUND_LAUNCH=1. */
export function revealMainWindow(
  win: WindowRevealTarget,
  backgroundLaunch: boolean = isBackgroundLaunch(),
): void {
  if (backgroundLaunch) {
    if (typeof win.showInactive === 'function') {
      win.showInactive();
    }
    return;
  }
  if (typeof win.isMinimized === 'function' && win.isMinimized()) {
    win.restore?.();
  }
  win.show();
  win.focus();
  win.webContents?.focus?.();
}

/** Reveals an existing secondary window (such as KDS) without stealing focus in background mode. */
export function revealSecondaryWindow(
  win: { showInactive?: () => void; focus?: () => void },
  backgroundLaunch: boolean = isBackgroundLaunch(),
): void {
  if (backgroundLaunch) {
    win.showInactive?.();
    return;
  }
  win.focus?.();
}

/** Hides the macOS Dock icon during background launches so the app does not activate. */
export function applyBackgroundLaunchAppPolicy(
  electronApp: { dock?: { hide?: () => void } },
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  if (!isBackgroundLaunch(env)) return false;
  if (platform === 'darwin') {
    electronApp.dock?.hide?.();
  }
  return true;
}

/** Runs an interactive modal prompt unless FLOCAFE_BACKGROUND_LAUNCH=1 suppresses dialogs. */
export function runModalUnlessBackgroundLaunch<T>(
  showModal: () => Promise<T>,
  env: NodeJS.ProcessEnv = process.env,
): Promise<T | undefined> {
  return isBackgroundLaunch(env) ? Promise.resolve(undefined) : showModal();
}

export function createMainWindow(
  BrowserWindowConstructor: BrowserWindowConstructor,
  preload: string,
  platform: NodeJS.Platform = process.platform,
  isDarkOrTitleBarMode: boolean | TitleBarMode = false,
  titleBarModeOrOptions?: TitleBarMode | Partial<BrowserWindowConstructorOptions>,
  options?: Partial<BrowserWindowConstructorOptions>,
  env: NodeJS.ProcessEnv = process.env,
): BrowserWindow {
  const isDark = typeof isDarkOrTitleBarMode === 'boolean' ? isDarkOrTitleBarMode : false;
  const resolvedTitleBarMode: TitleBarMode =
    typeof titleBarModeOrOptions === 'string'
      ? titleBarModeOrOptions
      : typeof isDarkOrTitleBarMode === 'string'
        ? isDarkOrTitleBarMode
        : 'native-overlay';
  const resolvedOptions =
    typeof titleBarModeOrOptions === 'object' && titleBarModeOrOptions !== null
      ? titleBarModeOrOptions
      : options;
  // Merge webPreferences instead of replacing it, so overriding one preference
  // cannot drop the generated preload or the isolation settings it enables.
  const { webPreferences: webPreferencesOverrides, ...windowOptions } = resolvedOptions ?? {};
  const backgroundLaunch = isBackgroundLaunch(env);
  return new BrowserWindowConstructor({
    name: 'flo-main',
    windowStatePersistence: true,
    width: 1400,
    height: 900,
    minWidth: 1024,
    minHeight: 768,
    title: 'Flo',
    titleBarStyle: platform === 'darwin' ? 'hiddenInset' : 'hidden',
    ...(resolvedTitleBarMode === 'native-overlay'
      ? {
          titleBarOverlay: {
            ...resolveTitleBarOverlayColors(isDark),
            height: TITLE_BAR_HEIGHT,
          },
        }
      : {}),
    ...(platform === 'darwin' ? { trafficLightPosition: MAC_TRAFFIC_LIGHT_POSITION } : {}),
    webPreferences: {
      ...(webPreferencesOverrides ?? {}),
      preload,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
    show: false,
    ...windowOptions,
    ...(backgroundLaunch ? { show: false } : {}),
  });
}

/** Minimal window surface needed to service a window-control action. */
export type WindowControlTarget = Pick<
  BrowserWindow,
  'isDestroyed' | 'minimize' | 'isMaximized' | 'maximize' | 'unmaximize' | 'close'
> & {
  isFullScreen?: () => boolean;
  setFullScreen?: (flag: boolean) => void;
};

/** Applies a window action (minimize, toggle-maximize, close) preserving close-to-tray. */
export function applyWindowControlAction(
  win: WindowControlTarget,
  action: unknown,
): { success: true } | { error: string } {
  if (action !== 'minimize' && action !== 'toggle-maximize' && action !== 'close') {
    return { error: 'Unsupported window action' };
  }
  switch (action) {
    case 'minimize':
      win.minimize();
      break;
    case 'toggle-maximize':
      if (typeof win.isFullScreen === 'function' && win.isFullScreen()) {
        if (typeof win.setFullScreen === 'function') {
          win.setFullScreen(false);
        } else {
          win.unmaximize();
        }
      } else if (win.isMaximized()) {
        win.unmaximize();
      } else {
        win.maximize();
      }
      break;
    case 'close':
      win.close();
      break;
  }
  return { success: true };
}

export function getPopupWindowOptions(
  isBlank: boolean,
  env: NodeJS.ProcessEnv = process.env,
): BrowserWindowConstructorOptions {
  return {
    width: isBlank ? 800 : 1280,
    height: isBlank ? 600 : 800,
    title: isBlank ? 'Print Receipt' : 'Flo - Kitchen Display',
    autoHideMenuBar: isBlank,
    ...(isBackgroundLaunch(env) ? { show: false } : {}),
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  };
}

export function getKdsWindowOptions(
  env: NodeJS.ProcessEnv = process.env,
): BrowserWindowConstructorOptions {
  return {
    width: 1200,
    height: 800,
    title: 'Flo - Kitchen Display',
    ...(isBackgroundLaunch(env) ? { show: false } : {}),
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  };
}

export function createKdsWindow(
  BrowserWindowConstructor: BrowserWindowConstructor,
  env: NodeJS.ProcessEnv = process.env,
): BrowserWindow {
  return new BrowserWindowConstructor(getKdsWindowOptions(env));
}

type LocalWindowUrlChecker = (rawUrl: string, port: number, localIp?: string) => boolean;

export function createLocalWindowOpenHandler(
  isAllowedLocalWindowUrl: LocalWindowUrlChecker,
  getServerPort: () => number,
  getLocalIP: () => string,
): (details: {
  url: string;
}) => { action: 'allow'; overrideBrowserWindowOptions: BrowserWindowConstructorOptions } | null {
  return ({ url }) => {
    const isBlank = url === 'about:blank' || url === '';
    if (!isAllowedLocalWindowUrl(url, getServerPort(), getLocalIP())) return null;

    return {
      action: 'allow',
      overrideBrowserWindowOptions: getPopupWindowOptions(isBlank),
    };
  };
}

/**
 * Creates a will-navigate event handler for the privileged main window.
 * Allows safe local application URLs, delegates safe external HTTP/HTTPS URLs
 * to the default system browser via shell.openExternal, and blocks unsafe schemes.
 */
export function createMainWindowWillNavigateHandler(
  isAllowedLocalWindowUrl: LocalWindowUrlChecker,
  getServerPort: () => number,
  getLocalIP: () => string,
  isSafeExternalUrl: (rawUrl: string) => boolean,
  openExternal: (url: string) => Promise<unknown> | unknown,
  warn: (message: string, ...args: unknown[]) => void = console.warn,
): (event: { preventDefault: () => void }, url: string) => void {
  return (event, url) => {
    if (isAllowedLocalWindowUrl(url, getServerPort(), getLocalIP())) {
      return;
    }
    event.preventDefault();
    if (isSafeExternalUrl(url)) {
      try {
        const res = openExternal(url);
        if (res && typeof (res as Promise<unknown>).catch === 'function') {
          (res as Promise<unknown>).catch((err: unknown) => {
            const message = err instanceof Error ? err.message : String(err);
            warn('[Flo] Failed to open external URL:', message);
          });
        }
      } catch (err: unknown) {
        const message = err instanceof Error ? err.message : String(err);
        warn('[Flo] Failed to open external URL:', message);
      }
    } else {
      warn('[Flo] Blocked unsafe navigation URL:', url);
    }
  };
}

/**
 * Builds a `will-redirect` handler that blocks disallowed redirects in every frame
 * without launching the external browser (preventing subframe redirect abuse).
 */
export function createMainWindowWillRedirectHandler(
  isAllowedLocalWindowUrl: (rawUrl: string, serverPort: number, localIP: string) => boolean,
  getServerPort: () => number,
  getLocalIP: () => string,
  warn: (message: string, ...args: unknown[]) => void = console.warn,
): (
  event: { preventDefault: () => void },
  url: string,
  isInPlace?: boolean,
  isMainFrame?: boolean,
) => void {
  return (event, url) => {
    if (isAllowedLocalWindowUrl(url, getServerPort(), getLocalIP())) {
      return;
    }
    event.preventDefault();
    warn('[Flo] Blocked disallowed redirect URL:', url);
  };
}

export interface ChildWindowWebContentsTarget {
  setWindowOpenHandler: (handler: (details: { url: string }) => { action: 'deny' }) => void;
  on(
    event: 'will-navigate',
    listener: (event: { preventDefault: () => void }, url: string) => void,
  ): unknown;
  on(
    event: 'will-redirect',
    listener: (
      event: { preventDefault: () => void },
      url: string,
      isInPlace?: boolean,
      isMainFrame?: boolean,
    ) => void,
  ): unknown;
}

export interface ChildWindowTarget {
  webContents: ChildWindowWebContentsTarget;
  once?: (event: 'ready-to-show', listener: () => void) => unknown;
  showInactive?: () => void;
  isDestroyed?: () => boolean;
}

export interface ParentWebContentsTarget {
  on: (event: 'did-create-window', listener: (childWindow: ChildWindowTarget) => void) => unknown;
}

/**
 * Attaches lifecycle guards to child windows spawned from the main window so
 * nested popups are denied and child-window navigation and redirects stay confined.
 */
export function attachChildWindowLifecycleGuards(
  parentWebContents: ParentWebContentsTarget,
  willNavigateHandler: (event: { preventDefault: () => void }, url: string) => void,
  willRedirectHandler?: (
    event: { preventDefault: () => void },
    url: string,
    isInPlace?: boolean,
    isMainFrame?: boolean,
  ) => void,
  env: NodeJS.ProcessEnv = process.env,
): void {
  const redirectGuard =
    willRedirectHandler ??
    ((
      event: { preventDefault: () => void },
      url: string,
      _isInPlace?: boolean,
      isMainFrame?: boolean,
    ) => {
      if (isMainFrame === false) {
        event.preventDefault();
        return;
      }
      willNavigateHandler(event, url);
    });
  parentWebContents.on('did-create-window', (childWindow) => {
    childWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    childWindow.webContents.on('will-navigate', willNavigateHandler);
    childWindow.webContents.on('will-redirect', redirectGuard);
    if (isBackgroundLaunch(env) && typeof childWindow.once === 'function') {
      childWindow.once('ready-to-show', () => {
        if (!childWindow.isDestroyed?.()) childWindow.showInactive?.();
      });
    }
  });
}
