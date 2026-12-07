// Must stay first: it selects the data directory before any other module can read a path.
import { gotSingleInstanceLock } from './early-startup';
import {
  app,
  BrowserWindow,
  ipcMain,
  dialog,
  Menu,
  Tray,
  nativeImage,
  shell,
  powerMonitor,
  nativeTheme,
} from 'electron';
import * as path from 'path';
import * as fs from 'fs';
import * as os from 'os';

import { Bonjour } from 'bonjour-service';
import {
  getDatabase,
  getBackupDir,
  getDbPath,
  initDatabase,
  autoRepairSchemaDrift,
  getSettingValue,
  closeDatabase,
  waitForDatabaseRequests,
  beginDatabaseShutdown,
  now,
  withDatabaseRequest,
  discoverDowngradeBackupsAsync,
  isSchemaVersionMismatchError,
  planNewerDatabaseArchivePath,
  restoreCompatibleBackupForDowngrade,
} from './db';
import { runDowngradeRecoveryFlow } from './downgrade-recovery';
import {
  BETA_CHANNEL_SETTING_KEY,
  parseStoredBetaChannelEnabled,
  resolveUpdateChannel,
} from './update-channel';
import { computeTaxPackUpdates, fetchRemoteTaxPackCatalog } from './tax-packs/catalog';
import { startServer, stopServer, getLocalIP, isServerRunning, getServerPort } from './server';
import { cloudSync } from './services/cloud-sync';
import { isOfflineMode, onOfflineModeEnabled } from './services/offline-mode';
import { telemetry } from './services/telemetry';
import { capturePostHogException, startPostHog, stopPostHog } from './services/posthog';
import {
  backupCloudOnGracefulQuit,
  startCloudBackup,
  stopCloudBackup,
} from './services/cloud-backup';
import { localBackup, SESSION_BACKUP_MIN_AGE_MS } from './services/local-backup';
import {
  closeStatus,
  closeStatusWhenSeen,
  holdStatus,
  setStatusLanguage,
  showStatus,
  waitForPaint,
} from './status-window';
import { startKdsServer, stopKdsServer, getKdsPort, isKdsServerRunning } from './kds-server';
import { startServerApp, stopServerApp, getServerAppPort, isServerAppRunning } from './server-app';
import { startSecureNetwork, stopSecureNetwork } from './services/secure-network-wiring';
import {
  getAllLocalIPs,
  getHttpsPort,
  getKdsHttpsPort,
  getServerAppHttpsPort,
} from './server-state';
import { getSecureNetwork } from './security/lan-tls/secure-network';
import { initPrinter } from './printers/thermal';
import { destroySharedRasterRenderer } from './printers/raster-renderer';
import { registerIpcHandlers } from './ipc';
import { authorizeMasterPin } from './services/master-pin';
import {
  handleSystemResume as handleWhatsAppSystemResume,
  requestShutdown as requestWhatsAppShutdown,
  shutdown as shutdownWhatsApp,
} from './services/whatsapp';
import { triggerScheduledOrderSweep } from './services/scheduled-orders';
import log from 'electron-log/main';
import { autoUpdater } from 'electron-updater';
import { CancellationToken } from 'builder-util-runtime';
import { isAllowedLocalWindowUrl, isSafeExternalUrl } from './security/url-allowlist';
import {
  AUTO_UPDATE_CHECK_SETTING_KEY,
  canAcceptUpdateCheckResult,
  canStartUpdateDownload,
  classifyUpdateError,
  initialUpdateState,
  isMissingUpdateConfigError,
  isUpdateCheckInFlight,
  isInstallReady,
  isDevelopmentOrUnpackedArtifact,
  missingUpdateConfigState,
  oneShotUpdateState,
  parseStoredAutoUpdateCheckEnabled,
  type StoredUpdateStatus,
  type UpdateErrorPhase,
} from './update-state';
import {
  createAutoUpdaterErrorHandler,
  createRestartAndInstallHandler,
  createSuspendUpdaterForOfflineMode,
  createUpdateCheckTracker,
  linkUpdateCheckRequests,
  type UpdateRequestExecutor,
  type UpdateShutdownState,
} from './updater-shutdown';
import { clearStaleRenderCachesOnVersionChange } from './startup-cache';
import {
  applyBackgroundLaunchAppPolicy,
  attachChildWindowLifecycleGuards,
  createLocalWindowOpenHandler,
  createMainWindow,
  createMainWindowWillNavigateHandler,
  createMainWindowWillRedirectHandler,
  handleSecondInstanceLaunch,
  isBackgroundLaunch,
  resolveTitleBarMode,
  revealMainWindow,
  runModalUnlessBackgroundLaunch,
  type TitleBarMode,
} from './window-options';
import { registerDirectUpdateIpcHandlers } from './update-ipc';
import {
  applyTitleBarOverlayTheme,
  resolveTitleBarOverlayColors,
  resolveInitialIsDark,
  resolveThemeMode,
  type ThemeMode,
} from './title-bar-theme';
import {
  beginRendererDocument,
  getRendererDocumentNonce,
  getRendererReadinessEpoch,
  initWindowReadiness,
  isRendererReadinessFailSafeShown,
  isFullDocumentMainFrameNavigation,
  isWindowRendererReady,
} from './window-readiness';
import { setupWindowLoadRetry } from './window-load-retry';
import {
  attachRendererUnresponsiveRecovery,
  buildRendererCrashDialogOptions,
  createFailedWindowRecovery,
  shouldQuitOnAllWindowsClosed,
  type RendererUnresponsiveController,
} from './window-recovery';
import { createMainThreadHangWatchdog, type MainThreadHangWatchdog } from './hang-watchdog';
import { registerUsbDevicePermissions } from './usb-device-permissions';
import { registerAiAudioPermission } from './ai-media-permission';
import { probeBackendHealth } from './backend-health';
import {
  createRelaunchAttemptGuard,
  createRelaunchGate,
  decideRuntimeActivationAction,
  hasRelaunchAttemptFlag,
  isRuntimeHealthy,
  type RuntimeState,
} from './runtime-recovery';
import {
  createShutdownCoordinator,
  createShutdownEntrypoints,
  SHUTDOWN_TIMEOUT_MS,
  waitForHttpShutdownWork,
  type ShutdownEntrypointApp,
  type ShutdownEntrypointProcess,
} from './shutdown';
import { DEMO_FILE_PREFIX, DEMO_TITLE_PREFIX } from '../shared/demo';
import { recordPendingModeEvents, setDemoRestartHandler } from './demo/control';
import { isDemoSafeUrl } from './demo/network-guard';
import { isDemoMode, realUserDataDirectory } from './demo/runtime';
import { startChannelOrderSweep, stopChannelOrderSweep } from './services/channel-orders';
import { gatewayConnector } from './services/gateway/connector';
import { connectConnector } from './services/connect/connector';
import { startWebhooks, stopWebhooks } from './services/integrations/webhooks';
import { isStoreBuild as detectStoreBuild } from './build-flavor';
import { applyDemoSeed } from './demo/seed';
import { fallBackToLive, modeSwitchArguments } from './demo/startup';

// Disable GPU sandbox on Windows to avoid DLL crash fallback
if (process.platform === 'win32') {
  app.commandLine.appendSwitch('disable-gpu-sandbox');
}

// Either store build: skip third-party auto-updater entirely.
const isStoreBuild = detectStoreBuild();
const UNPACKED_DEV_MARKER = 'flo-unpacked-dev.marker';

log.initialize();
log.transports.file.level = 'info';
log.transports.console.level = 'debug';
// electron-log's default rotation (~1MB, one archived copy) already bounds disk usage.
const logPath = log.transports.file.getFile().path.replace(/[^\/\\]+$/, '');
console.log('[Log] Log files location:', logPath);

// Persisted update state: transitions are routed here for status recovery.
let storedUpdateStatus: StoredUpdateStatus = initialUpdateState();
let updaterPhase: UpdateErrorPhase = 'check';
let stagedUpdateReady = false;
const updateCheckTracker = createUpdateCheckTracker({
  shouldRunDeferredCheck: () =>
    !isOfflineMode() && !isInstallReady(storedUpdateStatus, stagedUpdateReady),
});
let startupFailure = false;
let isInstallingUpdate = false;
let betaChannelTransitionTail: Promise<void> = Promise.resolve();

// Beta channel opt-in stored in SQLite settings; defaults to stable on error.
function readBetaChannelEnabled(): boolean {
  try {
    const row = getDatabase()
      .prepare('SELECT value FROM settings WHERE key = ?')
      .get(BETA_CHANNEL_SETTING_KEY) as { value: string | null } | undefined;
    const prerelease = autoUpdater.currentVersion.prerelease[0];
    const isBetaBuild = prerelease === 'beta';
    return parseStoredBetaChannelEnabled(row?.value, isBetaBuild);
  } catch (error) {
    log.warn('[Update] Could not read beta-channel preference; using stable:', error);
    return false;
  }
}

function writeBetaChannelEnabled(enabled: boolean): void {
  getDatabase()
    .prepare('INSERT OR REPLACE INTO settings (key, value, updated_at) VALUES (?, ?, ?)')
    .run(BETA_CHANNEL_SETTING_KEY, enabled ? 'true' : 'false', now());
}

function readAutoUpdateCheckEnabled(): boolean {
  try {
    const row = getDatabase()
      .prepare('SELECT value FROM settings WHERE key = ?')
      .get(AUTO_UPDATE_CHECK_SETTING_KEY) as { value: string | null } | undefined;
    return parseStoredAutoUpdateCheckEnabled(row?.value);
  } catch (error) {
    log.warn('[Update] Could not read automatic update preference; checking anyway:', error);
    return true;
  }
}

function writeAutoUpdateCheckEnabled(enabled: boolean): void {
  getDatabase()
    .prepare('INSERT OR REPLACE INTO settings (key, value, updated_at) VALUES (?, ?, ?)')
    .run(AUTO_UPDATE_CHECK_SETTING_KEY, enabled ? 'true' : 'false', now());
}

function enqueueBetaChannelTransition<T>(operation: () => Promise<T>): Promise<T> {
  const transition = betaChannelTransitionTail.then(operation, operation);
  betaChannelTransitionTail = transition.then(
    () => undefined,
    () => undefined,
  );
  return transition;
}

function configureAutoUpdaterChannel(betaOptInOverride?: boolean): void {
  const prerelease = autoUpdater.currentVersion.prerelease[0];
  const versionChannel = typeof prerelease === 'string' ? prerelease : null;
  const resolved = resolveUpdateChannel({
    versionPrereleaseChannel: versionChannel,
    betaOptIn: betaOptInOverride ?? readBetaChannelEnabled(),
  });

  autoUpdater.channel = resolved.channel;
  autoUpdater.allowPrerelease = resolved.allowPrerelease;
  // Allow downgrade only for beta builds remaining on beta feed.
  autoUpdater.allowDowngrade = resolved.allowDowngrade;

  if (resolved.channel) {
    log.info(`[Update] Opted into ${resolved.channel} release channel`);
  } else if (versionChannel) {
    // Unsupported prerelease channels fall back to stable updates.
    log.warn(
      `[Update] Unsupported prerelease channel ${versionChannel}; using stable updates only`,
    );
  }
}

function setUpdateStatus(next: StoredUpdateStatus): void {
  if (next.status !== storedUpdateStatus.status) {
    const reasonSuffix = next.reason ? ` (${next.reason})` : '';
    log.info(
      `[Update] Status change: ${storedUpdateStatus.status} -> ${next.status}${reasonSuffix}`,
    );
  }
  storedUpdateStatus = next;
  mainWindow?.webContents.send('update-status', storedUpdateStatus);
}

function setupAutoUpdater(): void {
  autoUpdater.logger = log;
  configureAutoUpdaterChannel();
  // The user approves both the download and the restart-to-install.
  autoUpdater.autoDownload = false;
  autoUpdater.autoInstallOnAppQuit = false;

  // electron-updater has no public check cancellation; every provider metadata request uses this executor.
  const updaterHttpExecutor = (
    autoUpdater as unknown as { httpExecutor?: UpdateRequestExecutor | null }
  ).httpExecutor;
  if (updaterHttpExecutor) {
    linkUpdateCheckRequests(updaterHttpExecutor, () => updateCheckToken);
  } else {
    log.warn('[Update] Updater HTTP executor unavailable; Offline mode cannot abort checks');
  }

  autoUpdater.on('checking-for-update', () => {
    if (isOfflineMode() || !updateCheckTracker.canAcceptCheckEvent()) return;
    console.log('[Update] Checking for updates...');
    updaterPhase = 'check';
    setUpdateStatus({ status: 'checking' });
  });

  autoUpdater.on('update-available', (info) => {
    if (
      !canAcceptUpdateCheckResult(
        storedUpdateStatus,
        updaterPhase,
        isOfflineMode(),
        updateCheckTracker.canAcceptCheckEvent(),
      )
    ) {
      return;
    }
    console.log('[Update] Update available, awaiting user approval to download:', info.version);
    updaterPhase = 'check';
    setUpdateStatus({
      status: 'available',
      version: info.version,
      releaseDate: info.releaseDate,
      releaseNotes: info.releaseNotes,
    });
  });

  autoUpdater.on('update-not-available', () => {
    if (
      !canAcceptUpdateCheckResult(
        storedUpdateStatus,
        updaterPhase,
        isOfflineMode(),
        updateCheckTracker.canAcceptCheckEvent(),
      )
    ) {
      return;
    }
    console.log('[Update] No updates available');
    setUpdateStatus({ status: 'up-to-date' });
  });

  autoUpdater.on('download-progress', (progress) => {
    console.log(`[Update] Download progress: ${progress.percent.toFixed(1)}%`);
    setUpdateStatus({
      status: 'downloading',
      percent: progress.percent,
      version: storedUpdateStatus.version,
    });
  });

  autoUpdater.on('update-downloaded', (info) => {
    // The renderer's update badge shows a "Restart Now" prompt. Because
    // autoInstallOnAppQuit is disabled, only that explicit action installs it.
    console.log('[Update] Download complete:', info.version);
    stagedUpdateReady = true;
    updaterPhase = 'check';
    setUpdateStatus({
      status: 'ready-to-install',
      version: info.version,
    });
  });

  autoUpdater.on(
    'error',
    createAutoUpdaterErrorHandler({
      getPhase: () => updaterPhase,
      setPhase: (phase) => {
        updaterPhase = phase;
      },
      isInstallReady: () => isInstallReady(storedUpdateStatus, stagedUpdateReady),
      isInstallingUpdate: () => isInstallingUpdate,
      isOfflineSuppressed: () => isOfflineMode(),
      isStaleCheckSuppressed: () =>
        updaterPhase === 'check' && !updateCheckTracker.canAcceptCheckEvent(),
      setUpdateStatus,
      onInstallFailure: () => requestRuntimeRelaunchOnce('update-install-failed'),
      logInfo: (message, detail) => log.info(message, detail),
    }),
  );
  onOfflineModeEnabled(suspendUpdaterForOfflineMode);
}

function checkForUpdates(): void {
  if (isInstallReady(storedUpdateStatus, stagedUpdateReady)) {
    log.info('[Update] Ignoring check while a staged update awaits installation');
    return;
  }

  if (isUpdateCheckInFlight(storedUpdateStatus, updaterPhase)) {
    log.info('[Update] Ignoring check while another update operation is in progress');
    return;
  }

  if (isOfflineMode()) {
    setUpdateStatus({ status: 'offline', reason: 'unknown', error: 'Offline mode is on' });
    return;
  }

  // Linux: only AppImage supports self-update via electron-updater;
  // package manager installs are notified accordingly.
  if (process.platform === 'linux' && !process.env.APPIMAGE) {
    log.info('[Update] Linux non-AppImage install — updates managed by package manager');
    setUpdateStatus(oneShotUpdateState('linux-managed'));
    return;
  }

  if (isStoreBuild) {
    log.debug('[Update] Store build — updates handled by the platform store');
    setUpdateStatus(oneShotUpdateState('store-managed'));
    return;
  }

  const isUpdaterDevelopmentArtifact = isDevelopmentOrUnpackedArtifact({
    defaultApp: (process as NodeJS.Process & { defaultApp?: boolean }).defaultApp === true,
    packaged: app.isPackaged,
    unpackedMarker: fs.existsSync(path.join(process.resourcesPath, UNPACKED_DEV_MARKER)),
  });
  const configPath = path.join(process.resourcesPath, 'app-update.yml');
  let configMissing = false;
  let configProbeFailed = false;
  let configProbeError: unknown;
  if (!isUpdaterDevelopmentArtifact) {
    try {
      fs.statSync(configPath);
    } catch (error) {
      if (isMissingUpdateConfigError(error)) {
        configMissing = true;
      } else {
        configProbeFailed = true;
        configProbeError = error;
      }
    }
  }
  const configDetail = `app-update.yml not found at ${configPath}`;
  if (isUpdaterDevelopmentArtifact) {
    log.debug('[Update] Skipping update check in dev mode');
    setUpdateStatus(oneShotUpdateState('dev-mode'));
    return;
  }

  if (configProbeFailed) {
    const classified = classifyUpdateError(configProbeError, 'check');
    log.info(
      `[Update] Update configuration probe classified as ${classified.state}` +
        `/${classified.reason}:`,
      classified.detail,
    );
    setUpdateStatus({
      status: classified.state,
      reason: classified.reason,
      error: classified.detail,
    });
    return;
  }

  if (configMissing) {
    log.info('[Update] Packaged build is missing app-update.yml at', configPath);
    setUpdateStatus(missingUpdateConfigState(false, configDetail));
    return;
  }

  updaterPhase = 'check';
  setUpdateStatus({ status: 'checking' });
  updateCheckTracker.beginCheck(() => {
    updaterPhase = 'check';
    setUpdateStatus({ status: 'checking' });
    const checkToken = new CancellationToken();
    updateCheckToken = checkToken;
    return autoUpdater
      .checkForUpdates()
      .catch((err) => {
        // Record error state; catch prevents unhandled rejection.
        console.error('[Update] Check failed:', err);
      })
      .finally(() => {
        if (updateCheckToken === checkToken) updateCheckToken = null;
      });
  });
}

let updateCheckToken: CancellationToken | null = null;
let updateDownloadToken: CancellationToken | null = null;

const suspendUpdaterForOfflineMode = createSuspendUpdaterForOfflineMode({
  getPhase: () => updaterPhase,
  setPhase: (phase) => {
    updaterPhase = phase;
  },
  getStatus: () => storedUpdateStatus,
  setUpdateStatus,
  cancelDownload: () => {
    updateDownloadToken?.cancel();
    updateDownloadToken = null;
  },
  invalidateCheck: () => {
    updateCheckToken?.cancel();
    updateCheckTracker.invalidateActiveCheck();
  },
});

function downloadUpdate(): { success: boolean; error?: string } {
  if (isOfflineMode()) return { success: false, error: 'Offline mode is on' };
  if (!canStartUpdateDownload(storedUpdateStatus, updaterPhase, stagedUpdateReady)) {
    return { success: false, error: 'No update is waiting to be downloaded' };
  }
  log.info(`[Update] User approved download of ${storedUpdateStatus.version ?? 'update'}`);
  updaterPhase = 'download';
  setUpdateStatus({ status: 'downloading', percent: 0, version: storedUpdateStatus.version });
  updateDownloadToken = new CancellationToken();
  autoUpdater.downloadUpdate(updateDownloadToken).catch((err) => {
    // The updater 'error' event records the failure state.
    console.error('[Update] Download failed:', err);
  });
  return { success: true };
}

// Best-effort startup check for tax pack plugin updates.
async function checkTaxPackUpdatesOnStartup(): Promise<void> {
  if (isOfflineMode()) return;
  try {
    const remote = await fetchRemoteTaxPackCatalog();
    const installedRows = getDatabase()
      .prepare(`
      SELECT pack.id AS pack_id, pack.country, pack.publisher, version.version
      FROM country_packs AS pack
      JOIN country_pack_versions AS version ON version.id = pack.active_version_id
      WHERE pack.status = 'active'
    `)
      .all() as Array<{ pack_id: string; country: string; publisher: string; version: string }>;
    const updates = computeTaxPackUpdates(
      installedRows.map((row) => ({
        packId: row.pack_id,
        country: row.country,
        publisher: row.publisher,
        version: row.version,
      })),
      remote.catalog,
    );
    if (updates.length > 0) {
      const summary = updates
        .map((update) => `${update.packId} ${update.currentVersion} -> ${update.latestVersion}`)
        .join(', ');
      console.log(`[Tax Packs] ${updates.length} plugin update(s) available: ${summary}`);
    } else {
      console.log('[Tax Packs] Plugin update check: all installed tax packs are up to date');
    }
  } catch (error) {
    console.warn(
      '[Tax Packs] Startup plugin update check skipped (offline or catalog unavailable):',
      error,
    );
  }
}

let mainWindow: BrowserWindow | null = null;
let tray: Tray | null = null;
// Track USB device permissions registration so listeners are not duplicated across windows.
let usbDevicePermissionsRegistered = false;

// Title-bar capability reported to the renderer via get-status; updated each
// time the main window is created.
let resolvedTitleBarMode: TitleBarMode = 'native-overlay';
// Injected as a getter into ipc.ts — it cannot import ./index (load-time cycle).
let currentEffectiveIsDark = false;
let bonjour: InstanceType<typeof Bonjour> | null = null;
let isQuitting = false;
let runtimeState: RuntimeState = 'starting';
let initializationPromise: Promise<void> | null = null;
let activationPending = false;
let runtimeRelaunchRequested = false;
// Last did-fail-load detail captured for diagnostic dialog; cleared on successful load.
let lastWindowLoadFailure: {
  errorCode: number;
  errorDescription: string;
  validatedURL?: string;
} | null = null;
// Self-healing GPU fallback: relaunch with --disable-gpu after repeated crashes.
let shouldDisableGpuOnRelaunch = false;
let consecutiveRendererCrashes = 0;
const GPU_FALLBACK_CRASH_THRESHOLD = 2;
// Reset crash counters only after a window stays up for this duration.
const RENDERER_STABILITY_RESET_MS = 30_000;
let rendererStabilityResetTimer: NodeJS.Timeout | null = null;
let hangWatchdog: MainThreadHangWatchdog | null = null;
let unresponsiveController: RendererUnresponsiveController | null = null;

function resolveAppLanguage(): string | null {
  try {
    return getSettingValue('language') || app.getLocale();
  } catch {
    try {
      return app.getLocale();
    } catch {
      return null;
    }
  }
}

async function stopHangWatchdog(): Promise<void> {
  unresponsiveController?.dispose();
  unresponsiveController = null;
  const active = hangWatchdog;
  hangWatchdog = null;
  if (active) await active.stop();
}
function clearRendererStabilityResetTimer(): void {
  if (rendererStabilityResetTimer) {
    clearTimeout(rendererStabilityResetTimer);
    rendererStabilityResetTimer = null;
  }
}
const updateShutdownState: UpdateShutdownState = {
  setInstallingUpdate: (value) => {
    isInstallingUpdate = value;
  },
  setQuitting: (value) => {
    isQuitting = value;
    if (value) {
      runtimeState = 'stopping';
      log.info('[Lifecycle] Runtime is stopping');
    }
  },
};

function showMainWindow(expectedWindow?: BrowserWindow): boolean {
  if (isQuitting || isShutdownRequested()) return false;
  if (expectedWindow && mainWindow !== expectedWindow) return false;
  if (!mainWindow || mainWindow.isDestroyed()) return false;
  if (!isRuntimeHealthy(runtimeState, getRuntimeServices(), isShutdownRequested())) {
    void handleMainWindowActivation();
    return false;
  }
  if (isFailedWindowDocument(mainWindow)) {
    recoverFailedWindow(mainWindow);
    return false;
  }
  if (!isWindowRendererReady() && !isRendererReadinessFailSafeShown()) return false;
  // Native E2E drives the real app without popping a window on the developer's
  // desktop; the renderer keeps running unthrottled (see createWindow).
  if (process.env.FLO_E2E_HIDDEN_WINDOW === '1') return true;
  revealMainWindow(mainWindow);
  void closeStatusWhenSeen(WELCOME_VISIBLE_MS);
  return true;
}

function getRuntimeServices() {
  return {
    main: isServerRunning(),
    kds: isKdsServerRunning(),
    serverApp: isServerAppRunning(),
  };
}

function isFailedWindowDocument(window: BrowserWindow): boolean {
  try {
    return window.webContents.getURL().startsWith('chrome-error://');
  } catch {
    return true;
  }
}

const failedWindowRecovery = createFailedWindowRecovery({
  getMainWindow: () => mainWindow,
  isAborted: () => isQuitting || isShutdownRequested() || runtimeState === 'stopping',
  isRuntimeHealthy: () =>
    isRuntimeHealthy(runtimeState, getRuntimeServices(), isShutdownRequested()),
  requestRelaunch: (reason) => requestRuntimeRelaunchOnce(reason),
  createWindow,
  logError: (message, error) => log.error(message, error),
});

function recoverFailedWindow(failedWindow: BrowserWindow): void {
  failedWindowRecovery.recover(failedWindow);
}

// Flag passed in argv to prevent infinite relaunch loops across process restarts.
const RUNTIME_RELAUNCH_ATTEMPT_FLAG = '--flo-runtime-relaunch-attempt';

function hasAlreadyAttemptedRuntimeRelaunch(): boolean {
  return hasRelaunchAttemptFlag(process.argv, RUNTIME_RELAUNCH_ATTEMPT_FLAG);
}

// Gates repeat relaunches across process restarts until runtime recovers.
const relaunchAttemptGuard = createRelaunchAttemptGuard(hasAlreadyAttemptedRuntimeRelaunch());

function performAppRelaunch(): void {
  // Preserve --disable-gpu flag on relaunch if GPU fallback was triggered.
  const wantsGpuDisabled = shouldDisableGpuOnRelaunch || app.commandLine.hasSwitch('disable-gpu');
  if (process.defaultApp || !app.isPackaged) {
    const relaunchArgs = process.argv.slice(1).map((arg) => (arg === '.' ? process.cwd() : arg));
    // Retain sandbox and display flags required under Playwright/CI.
    if (app.commandLine.hasSwitch('no-sandbox') && !relaunchArgs.includes('--no-sandbox')) {
      relaunchArgs.push('--no-sandbox');
    }
    if (wantsGpuDisabled && !relaunchArgs.includes('--disable-gpu')) {
      relaunchArgs.push('--disable-gpu');
    }
    if (
      app.commandLine.hasSwitch('disable-dev-shm-usage') &&
      !relaunchArgs.includes('--disable-dev-shm-usage')
    ) {
      relaunchArgs.push('--disable-dev-shm-usage');
    }
    if (!relaunchArgs.includes(RUNTIME_RELAUNCH_ATTEMPT_FLAG))
      relaunchArgs.push(RUNTIME_RELAUNCH_ATTEMPT_FLAG);
    app.relaunch({ execPath: process.execPath, args: relaunchArgs });
  } else {
    const relaunchArgs = process.argv.slice(1);
    if (wantsGpuDisabled && !relaunchArgs.includes('--disable-gpu')) {
      relaunchArgs.push('--disable-gpu');
    }
    if (!relaunchArgs.includes(RUNTIME_RELAUNCH_ATTEMPT_FLAG))
      relaunchArgs.push(RUNTIME_RELAUNCH_ATTEMPT_FLAG);
    app.relaunch({ args: relaunchArgs });
  }
}

// Dialog shown when runtime repeatedly fails after a restart.
async function showRuntimeStuckDialog(reason: string): Promise<void> {
  const services = getRuntimeServices();
  const detailLines = [
    `Reason: ${reason}`,
    `Server: ${services.main ? 'running' : 'stopped'} | KDS: ${services.kds ? 'running' : 'stopped'} | Server App: ${services.serverApp ? 'running' : 'stopped'}`,
  ];
  if (lastWindowLoadFailure) {
    detailLines.push(
      `Load error: ${lastWindowLoadFailure.errorDescription} (${lastWindowLoadFailure.errorCode})`,
      `URL: ${lastWindowLoadFailure.validatedURL ?? `http://localhost:${getServerPort()}`}`,
    );
  }
  detailLines.push(`Platform: ${process.platform} | Flo: ${app.getVersion()}`);

  const { response } = await dialog.showMessageBox({
    type: 'error',
    title: 'Flo needs to restart',
    message:
      'Flo could not recover automatically. This usually means another program ' +
      '(antivirus, firewall, or a leftover Flo process) is blocking its local server.\n\n' +
      'Please quit and reopen the app. If this keeps happening, sending a diagnostic ' +
      'report helps us fix it — it contains no order, customer, or business data.',
    detail: detailLines.join('\n'),
    buttons: ['Send Diagnostic Report', 'Quit'],
    defaultId: 0,
    cancelId: 1,
    noLink: true,
  });

  if (response !== 0) return;

  cloudSync.captureOperationFailure({
    capture_point: 'fc.electron.runtime.relaunch_exhausted',
    outcome: 'unknown',
  });

  await dialog.showMessageBox({
    type: 'info',
    title: 'Flo',
    message:
      'Diagnostic captured. If sharing is enabled and this device is online, it will be sent automatically.',
    buttons: ['Quit'],
  });
}

function requestRuntimeRelaunch(reason: string): void {
  runtimeState = 'stopping';
  isQuitting = true;
  runtimeRelaunchRequested = true;
  log.error(`[Lifecycle] Runtime recovery relaunch requested: ${reason}`);
  if (process.env.FLO_E2E_PID_FILE) console.log('[Native E2E] runtime relaunch requested');

  const alreadyAttempted = relaunchAttemptGuard.hasExhaustedAttempt();

  const finishRelaunch = (): void => {
    if (alreadyAttempted) {
      log.error(
        `[Lifecycle] Runtime already relaunched once and failed again (${reason}); not relaunching again.`,
      );
      void runModalUnlessBackgroundLaunch(() => showRuntimeStuckDialog(reason))
        .catch((error) => log.error('[Lifecycle] Runtime-stuck dialog failed:', error))
        .finally(() => {
          try {
            app.exit(isBackgroundLaunch() ? 1 : 0);
          } catch (error) {
            log.error('[Lifecycle] Exit after runtime-stuck dialog failed:', error);
            app.exit(1);
          }
        });
      return;
    }
    try {
      log.info('[Lifecycle] Runtime cleanup finished; relaunching Flo');
      performAppRelaunch();
      app.exit(0);
    } catch (error) {
      log.error('[Lifecycle] Runtime relaunch failed after cleanup:', error);
      app.exit(1);
    }
  };

  void runCleanup().then(finishRelaunch, (error) => {
    log.error('[Lifecycle] Runtime recovery cleanup failed; proceeding anyway:', error);
    finishRelaunch();
  });
}

const requestRuntimeRelaunchOnce = createRelaunchGate(requestRuntimeRelaunch);

const isDev = process.env.NODE_ENV === 'development' || !app.isPackaged;

if (gotSingleInstanceLock) {
  app.on('second-instance', (_event, _argv, _cwd, additionalData) => {
    handleSecondInstanceLaunch({
      additionalData,
      mainWindow,
      platform: process.platform,
      activateMainWindow: () => void handleMainWindowActivation(),
      focusApp: () => app.focus(),
    });
  });
}

const MODE_SWITCH_DELAY_MS = 750;

/** Restarts into the mode the marker now records. */
function restartForModeSwitch(onFailure?: (error: unknown) => void): void {
  // Store sandboxes may refuse a self-restart, so the user reopens the app.
  if (isStoreBuild) {
    void dialog
      .showMessageBox({
        type: 'info',
        title: 'Flo',
        message: 'Open Flo again to finish switching modes.',
        buttons: ['OK'],
      })
      .finally(() => app.quit());
    return;
  }
  try {
    const args = modeSwitchArguments(process.argv.slice(1), [RUNTIME_RELAUNCH_ATTEMPT_FLAG]);
    if (process.defaultApp || !app.isPackaged) {
      app.relaunch({
        execPath: process.execPath,
        args: args.map((value) => (value === '.' ? process.cwd() : value)),
      });
    } else {
      app.relaunch({ args });
    }
    app.quit();
  } catch (error) {
    log.error('[Demo] Failed to restart for mode switch:', error);
    onFailure?.(error);
  }
}

function createWindow(): void {
  if (isQuitting || isShutdownRequested()) return;
  if (!isRuntimeHealthy(runtimeState, getRuntimeServices(), isShutdownRequested())) {
    log.error('[Lifecycle] Refusing to create a POS window without a healthy runtime');
    requestRuntimeRelaunchOnce('create-window-without-healthy-runtime');
    return;
  }

  // Clear stale GPU/code caches when Electron version upgrades.
  clearStaleRenderCachesOnVersionChange(app.getPath('userData'), process.versions.electron, log);

  // Initialize readiness fail-safe and start document epoch.
  initWindowReadiness(() => {
    showMainWindow();
  });
  beginRendererDocument();

  // Resolve whether native title bar overlay is supported or if fallback is required.
  resolvedTitleBarMode = resolveTitleBarMode({
    platform: process.platform,
    electronVersion: process.versions.electron,
    overlayApiPresent: typeof BrowserWindow.prototype?.setTitleBarOverlay === 'function',
  });
  // Direct read: createWindow() runs before IPC handlers exist; re-read on
  // crash-recovery re-entry. Absent/invalid rows resolve to 'system'.
  let themeMode: ThemeMode = 'system';
  try {
    const row = getDatabase()
      .prepare("SELECT value FROM settings WHERE key = 'theme_mode'")
      .get() as { value?: string } | undefined;
    themeMode = resolveThemeMode(row?.value);
  } catch {
    // No DB yet (first boot edge) → 'system'.
  }
  const initialIsDark = resolveInitialIsDark(themeMode, nativeTheme.shouldUseDarkColors);
  currentEffectiveIsDark = initialIsDark;
  const createdWindow = createMainWindow(
    BrowserWindow,
    path.join(__dirname, 'preload.js'),
    process.platform,
    initialIsDark,
    resolvedTitleBarMode,
    // Hidden windows are throttled by Chromium; the native E2E harness still
    // needs live timers and WebSocket traffic from a window it never shows.
    process.env.FLO_E2E_HIDDEN_WINDOW === '1'
      ? { webPreferences: { backgroundThrottling: false } }
      : undefined,
  );
  mainWindow = createdWindow;

  if (isDemoMode()) {
    // Pages set their own titles; every one of them is marked.
    createdWindow.on('page-title-updated', (event, title) => {
      event.preventDefault();
      createdWindow.setTitle(
        title.startsWith(DEMO_TITLE_PREFIX) ? title : `${DEMO_TITLE_PREFIX}${title}`,
      );
    });
    createdWindow.setTitle(`${DEMO_TITLE_PREFIX}Flo`);
    createdWindow.webContents.session.webRequest.onBeforeRequest((details, callback) => {
      callback({
        cancel: !isDemoSafeUrl(details.url, {
          hosts: getAllLocalIPs(),
          ports: [getServerPort(), getKdsPort(), getServerAppPort()],
        }),
      });
    });
  }
  // Demo mode opens nothing outside the app.
  const openExternal = (url: string) =>
    isDemoMode() ? Promise.resolve() : shell.openExternal(url);

  mainWindow.once('ready-to-show', () => {
    // The native E2E harness drives the app through Playwright from a window it
    // never shows, so it must not spawn DevTools on the developer's desktop.
    if (isDev && process.env.FLO_E2E_HIDDEN_WINDOW !== '1' && !isBackgroundLaunch()) {
      mainWindow?.webContents.openDevTools();
    }
  });

  // Track full navigations to begin new readiness epochs.
  mainWindow.webContents.on('did-start-navigation', (_event, _url, isSameDocument, isMainFrame) => {
    if (isFullDocumentMainFrameNavigation({ isSameDocument, isMainFrame })) {
      beginRendererDocument();
    }
  });

  // Always load from the embedded Express server (serves static Next.js export).
  // This avoids file:// protocol issues and keeps dev/prod behaviour identical.
  mainWindow.loadURL(`http://localhost:${getServerPort()}`);

  const mainWindowWillNavigateHandler = createMainWindowWillNavigateHandler(
    isAllowedLocalWindowUrl,
    getServerPort,
    getLocalIP,
    isSafeExternalUrl,
    openExternal,
    (msg, ...args) => console.warn(msg, ...args),
  );
  const mainWindowWillRedirectHandler = createMainWindowWillRedirectHandler(
    isAllowedLocalWindowUrl,
    getServerPort,
    getLocalIP,
    (msg, ...args) => console.warn(msg, ...args),
  );
  mainWindow.webContents.on('will-navigate', mainWindowWillNavigateHandler);
  mainWindow.webContents.on('will-redirect', mainWindowWillRedirectHandler);

  // Allow target="_blank" links to open new windows for local URLs (e.g. the KDS page)
  // and blank popup windows (e.g. browser print popups). External URLs are sent to the system browser.
  const localWindowOpenHandler = createLocalWindowOpenHandler(
    isAllowedLocalWindowUrl,
    getServerPort,
    getLocalIP,
  );
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    const localWindowResponse = localWindowOpenHandler({ url });
    if (localWindowResponse) return localWindowResponse;

    if (isSafeExternalUrl(url)) {
      openExternal(url).catch((err) =>
        console.warn('[Flo] Failed to open external URL:', err?.message || err),
      );
    } else {
      console.warn('[Flo] Blocked unsafe external URL scheme:', url);
    }
    return { action: 'deny' };
  });
  attachChildWindowLifecycleGuards(
    mainWindow.webContents,
    mainWindowWillNavigateHandler,
    mainWindowWillRedirectHandler,
  );

  // Intercept all renderer downloads and show a save dialog instead of
  // auto-saving to Downloads — required for MAS sandbox compliance.
  mainWindow.webContents.session.on('will-download', (_event, item) => {
    item.setSaveDialogOptions({
      defaultPath: path.join(
        app.getPath('documents'),
        isDemoMode() && !item.getFilename().startsWith(DEMO_FILE_PREFIX)
          ? `${DEMO_FILE_PREFIX}${item.getFilename()}`
          : item.getFilename(),
      ),
    });
  });

  // Register WebUSB permissions for direct thermal printer connection.
  if (!usbDevicePermissionsRegistered) {
    const trustedOrigin = `http://localhost:${getServerPort()}`;
    registerUsbDevicePermissions(mainWindow.webContents.session, trustedOrigin);
    registerAiAudioPermission(mainWindow.webContents.session, trustedOrigin);
    usbDevicePermissionsRegistered = true;
  }

  const sendWindowState = () => {
    if (!createdWindow || createdWindow.isDestroyed()) return;
    try {
      createdWindow.webContents.send('window-state-changed', {
        isMaximized: createdWindow.isMaximized(),
        isFullScreen: createdWindow.isFullScreen(),
      });
    } catch {
      // Ignored if webContents destroyed
    }
  };

  createdWindow.on('maximize', sendWindowState);
  createdWindow.on('unmaximize', sendWindowState);
  createdWindow.on('enter-full-screen', sendWindowState);
  createdWindow.on('leave-full-screen', sendWindowState);

  mainWindow.on('close', (event) => {
    if (!isQuitting) {
      event.preventDefault();
      mainWindow?.hide();
    }
  });

  mainWindow.on('closed', () => {
    if (mainWindow === createdWindow) mainWindow = null;
  });

  mainWindow.webContents.once('did-finish-load', () => {
    failedWindowRecovery.markLoadSucceeded();
    lastWindowLoadFailure = null;
    clearRendererStabilityResetTimer();
    rendererStabilityResetTimer = setTimeout(() => {
      rendererStabilityResetTimer = null;
      consecutiveRendererCrashes = 0;
    }, RENDERER_STABILITY_RESET_MS);
  });

  mainWindow.webContents.on('render-process-gone', (event, details) => {
    log.error('[Window] Renderer process gone:', details.reason);
    console.error('[Window] Renderer process gone:', details.reason);

    if (details.reason !== 'clean-exit') {
      // Crash invalidated stability; cancel reset timer.
      clearRendererStabilityResetTimer();
      if (!isQuitting && !isShutdownRequested()) {
        consecutiveRendererCrashes++;
        cloudSync.captureOperationFailure({
          capture_point: 'fc.electron.renderer.process_gone',
          outcome: 'unknown',
        });
      }
      if (consecutiveRendererCrashes >= GPU_FALLBACK_CRASH_THRESHOLD) {
        shouldDisableGpuOnRelaunch = true;
        log.error(
          '[Window] Repeated renderer crashes — requesting relaunch with hardware acceleration disabled.',
        );
        requestRuntimeRelaunchOnce('renderer-repeated-crash-gpu-fallback');
      }
    }

    if (details.reason !== 'clean-exit' && mainWindow === createdWindow) {
      void runModalUnlessBackgroundLaunch(() =>
        dialog.showMessageBox(buildRendererCrashDialogOptions(details.reason, resolveAppLanguage)),
      )
        .then(() => {
          if (mainWindow !== createdWindow) return;
          failedWindowRecovery.suppressAllClosedQuit(() => {
            createdWindow.destroy();
            if (mainWindow === createdWindow) mainWindow = null;
            void handleMainWindowActivation();
          });
        })
        .catch((error) => {
          log.error('[Window] Renderer crash recovery failed:', error);
          if (!isQuitting && !isShutdownRequested()) {
            requestRuntimeRelaunchOnce('renderer-crash-recovery-failed');
          }
        });
    }
  });

  setupWindowLoadRetry(createdWindow, () => `http://localhost:${getServerPort()}`, {
    log,
    onRetryExhausted: ({ errorCode, errorDescription, validatedURL, retries }) => {
      log.error(
        '[Window] Load retry exhaustion:',
        errorCode,
        errorDescription,
        validatedURL,
        `retries=${retries}`,
      );
      lastWindowLoadFailure = { errorCode, errorDescription, validatedURL };
      recoverFailedWindow(createdWindow);
    },
  });

  unresponsiveController?.dispose();
  unresponsiveController = attachRendererUnresponsiveRecovery(createdWindow, {
    isAborted: () => isQuitting || isShutdownRequested(),
    getLanguage: resolveAppLanguage,
    powerMonitor,
    showMessageBox: (win, opts) => dialog.showMessageBox(win as BrowserWindow, opts),
    onDiagnostic: (event) => cloudSync.captureOperationFailure(event),
    log,
  });
}

async function handleMainWindowActivation(): Promise<void> {
  const services = getRuntimeServices();
  const hasWindow = Boolean(mainWindow && !mainWindow.isDestroyed());
  const action = decideRuntimeActivationAction({
    state: runtimeState,
    hasWindow,
    services,
    shutdownRequested: isQuitting || isShutdownRequested(),
  });
  log.info(
    `[Lifecycle] Activation action=${action} state=${runtimeState}` +
      ` services=${services.main ? 'main' : 'no-main'},${services.kds ? 'kds' : 'no-kds'},${services.serverApp ? 'server-app' : 'no-server-app'}`,
  );

  if (action === 'show') {
    // Confirm backend HTTP listeners are actively responding before showing window.
    const reallyHealthy = await probeBackendHealth({
      server: getServerPort(),
      kds: getKdsPort(),
      serverApp: getServerAppPort(),
    });
    // Ignore probe results if shutdown or update was initiated while probing.
    if (isQuitting || isShutdownRequested()) return;
    if (!reallyHealthy) {
      requestRuntimeRelaunchOnce('activation-health-probe-failed');
      return;
    }
    showMainWindow();
    return;
  }
  if (action === 'create') {
    createWindow();
    return;
  }
  if (action === 'wait') {
    if (!initializationPromise) {
      activationPending = true;
      return;
    }
    void initializationPromise.then(
      () => {
        void handleMainWindowActivation();
      },
      (error) => {
        log.error('[Lifecycle] Startup failed while activation was waiting:', error);
        requestRuntimeRelaunchOnce('activation-startup-failed');
      },
    );
    return;
  }
  if (action === 'ignore') return;

  requestRuntimeRelaunchOnce(`activation-runtime-unavailable-${runtimeState}`);
}

// Sleep/wake recovery: nudge window dimensions on resume to force GPU compositor repaint.
function registerPowerMonitorRecovery(): void {
  powerMonitor.on('resume', () => {
    console.log('[Window] System resumed from sleep, forcing repaint');
    handleWhatsAppSystemResume();
    gatewayConnector.resume();
    connectConnector.resume();
    void triggerScheduledOrderSweep('resume');
    // Allow display pipeline to wake before nudging.
    setTimeout(() => {
      if (!mainWindow || mainWindow.isDestroyed() || !mainWindow.isVisible()) return;
      const [width, height] = mainWindow.getSize();
      mainWindow.setSize(width + 1, height);
      mainWindow.setSize(width, height);
    }, 1000);
  });
}

// Track child process crashes and trigger GPU fallback relaunch on GPU crash.
function registerChildProcessCrashTelemetry(): void {
  app.on('child-process-gone', (_event, details) => {
    const systemErrorCode =
      'systemErrorCode' in details
        ? (details as { systemErrorCode?: number }).systemErrorCode
        : undefined;
    log.error(
      '[Process] Child process gone:',
      details.type,
      details.reason,
      details.exitCode,
      systemErrorCode !== undefined ? `systemErrorCode=${systemErrorCode}` : '',
    );
    console.error(
      '[Process] Child process gone:',
      details.type,
      details.reason,
      details.exitCode,
      systemErrorCode !== undefined ? `systemErrorCode=${systemErrorCode}` : '',
    );
    // Ignore normal shutdown/clean-exit signals.
    const isGpuFailure =
      details.type === 'GPU' &&
      details.reason !== 'clean-exit' &&
      !isQuitting &&
      !isShutdownRequested();
    if (isGpuFailure) {
      // Cancel the stability reset timer after a GPU crash.
      clearRendererStabilityResetTimer();
    }
    if (details.reason !== 'clean-exit' && !isQuitting && !isShutdownRequested()) {
      cloudSync.captureOperationFailure({
        capture_point: 'fc.electron.child.process_gone',
        outcome: 'unknown',
      });
    }
    if (isGpuFailure) {
      // Hardware acceleration fallback after GPU process crash.
      shouldDisableGpuOnRelaunch = true;
      log.error(
        '[Process] GPU process crashed — requesting relaunch with hardware acceleration disabled.',
      );
      requestRuntimeRelaunchOnce('gpu-process-crashed');
    }
  });
}

function createTray(): void {
  if (process.platform === 'linux') {
    // Linux tray: provides persistent icon to restore or quit the app.
    const linuxIconPath = isDev
      ? path.join(__dirname, '../../assets/icon-512.png')
      : path.join(process.resourcesPath, 'assets/icon-512.png');

    try {
      const linuxIcon = nativeImage.createFromPath(linuxIconPath);
      tray = new Tray(linuxIcon.resize({ width: 22, height: 22 }));

      const linuxMenu = Menu.buildFromTemplate([
        {
          label: 'Show',
          click: () => {
            if (mainWindow && showMainWindow() && !isBackgroundLaunch()) mainWindow.focus();
          },
        },
        { type: 'separator' },
        {
          label: 'Quit',
          click: () => {
            isQuitting = true;
            // On Debian/AppIndicator, quitting while the context menu is open
            // can cause a deadlock. Defer the teardown so the menu can close.
            setTimeout(() => {
              if (mainWindow && !mainWindow.isDestroyed()) {
                mainWindow.destroy();
              }
              // Explicitly destroy tray to release the AppIndicator lock
              if (tray) {
                tray.destroy();
                tray = null;
              }
              // Defer quit so context menu can close and drain resources cleanly.
              app.quit();
            }, 100);
          },
        },
      ]);

      tray.setToolTip(`${isDemoMode() ? DEMO_TITLE_PREFIX : ''}Flo Cafe`);
      tray.setContextMenu(linuxMenu);
      // Single-click also shows the window on Linux (no double-click standard).
      tray.on('click', () => {
        if (mainWindow && showMainWindow() && !isBackgroundLaunch()) mainWindow.focus();
      });

      console.log('[Tray] Linux tray created');
    } catch {
      console.log('[Tray] Linux icon not found, skipping tray');
    }
    return;
  }

  // ── macOS / Windows tray ─────────────────────────────────────────────────
  const iconPath = isDev
    ? path.join(__dirname, '../../assets/icon.png')
    : path.join(process.resourcesPath, 'assets/icon.png');

  try {
    const icon = nativeImage.createFromPath(iconPath);
    tray = new Tray(icon.resize({ width: 16, height: 16 }));

    const contextMenu = Menu.buildFromTemplate([
      {
        label: 'Open Flo',
        click: () => {
          showMainWindow();
        },
      },
      { type: 'separator' },
      {
        label: 'Quit',
        click: () => {
          isQuitting = true;
          app.quit();
        },
      },
    ]);

    tray.setToolTip(`${isDemoMode() ? DEMO_TITLE_PREFIX : ''}Flo`);
    tray.setContextMenu(contextMenu);
    tray.on('double-click', () => {
      showMainWindow();
    });
  } catch {
    console.log('[Tray] Icon not found, skipping tray');
  }
}

/** HTTPS endpoints and CA fingerprint for the mDNS TXT record; empty when Secure Network is not serving. */
function secureNetworkTxt(): Record<string, string> {
  const httpsPort = getHttpsPort();
  if (!httpsPort) return {};
  const kdsPort = getKdsHttpsPort();
  const serverAppPort = getServerAppHttpsPort();
  const fingerprint = getSecureNetwork()?.getPublicCa()?.fingerprints.sha256.replace(/:/g, '');
  return {
    https_port: String(httpsPort),
    ...(kdsPort ? { https_kds_port: String(kdsPort) } : {}),
    ...(serverAppPort ? { https_server_app_port: String(serverAppPort) } : {}),
    ...(fingerprint ? { ca_sha256: fingerprint } : {}),
  };
}

function startMdns(): void {
  try {
    bonjour = new Bonjour();
    bonjour.publish({
      name: 'Flo',
      type: 'http',
      port: getServerPort(),
      host: 'flo', // resolves as flo.local on the LAN
      txt: {
        version: app.getVersion(),
        ...(isDemoMode() ? { demo: '1' } : {}),
        kds: `/kds`,
        kds_port: String(getKdsPort()),
        server_app: '/server-standalone',
        server_app_port: String(getServerAppPort()),
        ...secureNetworkTxt(),
      },
    });
    const ip = getLocalIP();
    console.log(
      `[mDNS] Advertising flo.local:${getServerPort()}  (IP fallback: http://${ip}:${getServerPort()})`,
    );
    console.log(
      `[mDNS] KDS available at http://flo.local:${getKdsPort()}  (IP fallback: http://${ip}:${getKdsPort()})`,
    );
    console.log(
      `[mDNS] Server App available at http://flo.local:${getServerAppPort()}  (IP fallback: http://${ip}:${getServerAppPort()})`,
    );
    if (getHttpsPort()) {
      console.log(`[mDNS] Secure POS available at https://flo.local:${getHttpsPort()}`);
    }
  } catch (err) {
    console.warn('[mDNS] Could not start Bonjour:', err);
  }
}

/** Secure Network changed its ports or CA, so the advertised HTTPS endpoints must follow. */
function republishMdns(): void {
  if (!bonjour || isShutdownRequested()) return;
  void stopMdns()
    .then(() => {
      if (!isShutdownRequested()) startMdns();
    })
    .catch((error) => console.warn('[mDNS] Could not republish:', error));
}

function stopMdns(): Promise<void> {
  // Capture the instance before clearing the global reference. Bonjour invokes
  // this callback later, after unpublishAll has finished.
  const instance = bonjour;
  bonjour = null;
  if (!instance) return Promise.resolve();

  return new Promise<void>((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => {
      finish(new Error(`Bonjour shutdown timed out after ${SHUTDOWN_TIMEOUT_MS}ms`));
    }, SHUTDOWN_TIMEOUT_MS);

    const finish = (unpublishError?: unknown): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        instance.destroy();
      } catch (destroyError) {
        if (unpublishError) {
          reject(new AggregateError([unpublishError, destroyError], 'Bonjour shutdown failed'));
        } else {
          reject(destroyError);
        }
        return;
      }
      if (unpublishError) reject(unpublishError);
      else resolve();
    };

    try {
      instance.unpublishAll(() => finish());
    } catch (error) {
      finish(error);
    }
  });
}

function createMenu(): void {
  const template: Electron.MenuItemConstructorOptions[] = [
    ...(process.platform === 'darwin'
      ? [
          {
            label: app.getName(),
            submenu: [
              { label: `About ${app.getName()}`, click: () => showAbout() },
              { type: 'separator' as const },
              { role: 'services' as const },
              { type: 'separator' as const },
              { role: 'hide' as const },
              { role: 'hideOthers' as const },
              { role: 'unhide' as const },
              { type: 'separator' as const },
              {
                label: 'Quit',
                accelerator: 'Cmd+Q',
                click: () => {
                  isQuitting = true;
                  app.quit();
                },
              },
            ],
          },
        ]
      : []),
    {
      label: 'File',
      submenu: [
        {
          label: 'New Order',
          accelerator: 'CmdOrCtrl+N',
          click: () => mainWindow?.webContents.send('new-order'),
        },
        {
          label: 'Quick Search',
          accelerator: 'CmdOrCtrl+K',
          click: () => mainWindow?.webContents.send('quick-search'),
        },
        { type: 'separator' },
        { label: 'Backup Database', click: () => mainWindow?.webContents.send('backup-database') },
        {
          label: 'Restore Backup',
          accelerator: 'CmdOrCtrl+Shift+R',
          click: () => mainWindow?.webContents.send('menu-restore-from-file'),
        },
        { type: 'separator' },
        {
          label: 'Database Health Check',
          click: () => mainWindow?.webContents.send('menu-db-health-check'),
        },
        {
          label: 'Initialize Database',
          click: () => mainWindow?.webContents.send('menu-db-initialize'),
        },
        { label: 'Master PIN…', click: () => mainWindow?.webContents.send('menu-master-pin') },
        { type: 'separator' },
        {
          label: 'Exit',
          accelerator: process.platform === 'darwin' ? undefined : 'CmdOrCtrl+Q',
          click: () => {
            isQuitting = true;
            app.quit();
          },
        },
      ],
    },
    {
      label: 'Edit',
      submenu: [
        { role: 'undo' },
        { role: 'redo' },
        { type: 'separator' },
        { role: 'cut' },
        { role: 'copy' },
        { role: 'paste' },
        { role: 'selectAll' },
      ],
    },
    {
      label: 'View',
      submenu: [
        {
          label: 'POS',
          accelerator: 'CmdOrCtrl+1',
          click: () => mainWindow?.webContents.send('go-pos'),
        },
        {
          label: 'Dashboard',
          accelerator: 'CmdOrCtrl+2',
          click: () => mainWindow?.webContents.send('go-dashboard'),
        },
        {
          label: 'Orders',
          accelerator: 'CmdOrCtrl+3',
          click: () => mainWindow?.webContents.send('go-orders'),
        },
        {
          label: 'Kitchen Display',
          accelerator: 'CmdOrCtrl+4',
          click: () => mainWindow?.webContents.send('go-kds'),
        },
        {
          label: 'Tables',
          accelerator: 'CmdOrCtrl+5',
          click: () => mainWindow?.webContents.send('go-tables'),
        },
        {
          label: 'Catalog',
          accelerator: 'CmdOrCtrl+6',
          click: () => mainWindow?.webContents.send('go-products'),
        },
        {
          label: 'Inventory',
          accelerator: 'CmdOrCtrl+7',
          click: () => mainWindow?.webContents.send('go-inventory'),
        },
        {
          label: 'Customers',
          accelerator: 'CmdOrCtrl+8',
          click: () => mainWindow?.webContents.send('go-customers'),
        },
        {
          label: 'Staff',
          accelerator: 'CmdOrCtrl+9',
          click: () => mainWindow?.webContents.send('go-staff'),
        },
      ],
    },
    {
      label: 'Orders',
      submenu: [
        {
          label: 'View All Orders',
          accelerator: 'CmdOrCtrl+O',
          click: () => mainWindow?.webContents.send('view-orders'),
        },
      ],
    },
    {
      label: 'Reports',
      submenu: [
        { label: 'Daily Summary', click: () => mainWindow?.webContents.send('report-daily') },
        { label: 'Sales Report', click: () => mainWindow?.webContents.send('report-sales') },
        { label: 'X Report', click: () => mainWindow?.webContents.send('report-x') },
        { label: 'Z Report', click: () => mainWindow?.webContents.send('report-z') },
      ],
    },
    {
      label: 'Settings',
      submenu: [
        {
          label: 'Business Settings',
          click: () => mainWindow?.webContents.send('settings-business'),
        },
        { label: 'Tax Settings', click: () => mainWindow?.webContents.send('settings-tax') },
        { label: 'Printer Setup', click: () => mainWindow?.webContents.send('settings-printer') },
        {
          label: 'Kitchen Stations',
          click: () => mainWindow?.webContents.send('settings-kitchen'),
        },
      ],
    },
    {
      label: 'Window',
      submenu: [
        {
          label: 'Flo Cafe',
          click: () => {
            if (showMainWindow() && !isBackgroundLaunch()) mainWindow?.focus();
          },
        },
        { type: 'separator' },
        { role: 'minimize' },
        ...(process.platform === 'darwin'
          ? [{ role: 'zoom' as const }, { type: 'separator' as const }, { role: 'front' as const }]
          : []),
      ],
    },
    {
      label: 'Help',
      submenu: [
        ...(process.platform !== 'darwin'
          ? [{ label: 'About Flo', click: () => showAbout() }]
          : []),
        ...(isStoreBuild ? [] : [{ label: 'Check for Updates', click: () => checkForUpdates() }]),
        {
          label: 'Open Logs Folder',
          click: () => shell.showItemInFolder(log.transports.file.getFile().path),
        },
      ],
    },
  ];

  if (isDev) {
    template.push({
      label: 'Developer',
      submenu: [
        {
          label: 'Toggle DevTools',
          accelerator: 'F12',
          click: () => mainWindow?.webContents.toggleDevTools(),
        },
        {
          label: 'Reload',
          accelerator: 'CmdOrCtrl+R',
          click: () => mainWindow?.webContents.reload(),
        },
      ],
    });
  }

  const menu = Menu.buildFromTemplate(template);
  Menu.setApplicationMenu(menu);
}

function showAbout(): void {
  const ip = getLocalIP();
  const kdsPort = getKdsPort();
  const serverAppPort = getServerAppPort();
  dialog.showMessageBox({
    type: 'info',
    title: 'About Flo',
    message: 'Flo Cafe',
    detail: [
      `Version: ${app.getVersion()}`,
      `Electron: ${process.versions.electron}`,
      `Node: ${process.versions.node}`,
      '',
      'A self-hosted, offline-first Point of Sale system.',
      'Your data stays yours.',
      '',
      `POS URL: http://flo.local:${getServerPort()}`,
      `KDS URL: http://flo.local:${kdsPort}`,
      `Server App URL: http://flo.local:${serverAppPort}`,
      '',
      `KDS IP fallback: http://${ip}:${kdsPort}`,
      `Server App IP fallback: http://${ip}:${serverAppPort}`,
    ].join('\n'),
  });
}

async function initialize(): Promise<void> {
  while (true) {
    runtimeState = 'starting';
    startupFailure = false;
    log.info('[Lifecycle] Runtime is starting');
    try {
      if (isShutdownRequested()) return;
      console.log('[Flo] Initializing...');

      await showStatus('starting');
      await showStatus('checking');
      await waitForPaint();
      console.log('[Flo] Initializing database...');
      initDatabase();
      autoRepairSchemaDrift();
      if (isDemoMode()) applyDemoSeed();
      else recordPendingModeEvents();
      setDemoRestartHandler((onFailure) => {
        setTimeout(() => restartForModeSwitch(onFailure), MODE_SWITCH_DELAY_MS);
      });
      setStatusLanguage(getSettingValue('language'));
      if (isShutdownRequested()) return;

      if (localBackup.isSessionBackupWanted()) {
        await showStatus('backingUp');
        await localBackup.backupForSession(SESSION_BACKUP_MIN_AGE_MS);
        if (isShutdownRequested()) return;
      }
      await showStatus('services');

      console.log('[Flo] Starting local server...');
      await startServer();
      if (isShutdownRequested()) return;

      // Demo mode has nothing to synchronise, report or upload.
      if (!isDemoMode()) {
        cloudSync.start();
        telemetry.start();
        startPostHog();
        startCloudBackup();
        startWebhooks();
      }
      // Local only, so it runs in Demo mode too.
      startChannelOrderSweep();
      // Connects only once the owner has enrolled a gateway, and never in Demo or Offline mode.
      if (process.env.FLO_E2E_SKIP_OPTIONAL_NETWORK !== '1') {
        gatewayConnector.start();
        // Connects only after the owner turns FloConnect on, and never in Demo or Offline mode.
        connectConnector.start();
      }
      localBackup.start();

      console.log('[Flo] Starting KDS server on port 3002...');
      await startKdsServer();
      if (isShutdownRequested()) return;

      console.log('[Flo] Starting Server App on port 3003...');
      await startServerApp();
      if (isShutdownRequested()) return;

      // Native E2E owns an offline fixture; optional LAN discovery must not
      // contend with a developer session or keep the test process alive.
      if (process.env.FLO_E2E_SKIP_OPTIONAL_NETWORK !== '1') {
        // Off in Demo mode: a second certificate authority would force devices to re-trust.
        if (!isDemoMode()) {
          console.log('[Flo] Starting Secure Network (HTTPS)...');
          await startSecureNetwork(republishMdns);
          if (isShutdownRequested()) return;
        }
        console.log('[Flo] Starting mDNS advertisement...');
        startMdns();
      }

      console.log('[Flo] Initializing printer...');
      await initPrinter();
      if (isShutdownRequested()) return;

      console.log('[Flo] Registering IPC handlers...');
      registerIpcHandlers(
        shutdownSignal,
        () => mainWindow,
        showMainWindow,
        () => currentEffectiveIsDark,
      );

      registerDirectUpdateIpcHandlers({
        ipcMain,
        getMainWindow: () => mainWindow,
        getServerPort,
        getStoredUpdateStatus: () => storedUpdateStatus,
        getStagedUpdateReady: () => stagedUpdateReady,
        getUpdaterPhase: () => updaterPhase,
        getAppVersion: () => app.getVersion(),
        checkForUpdates,
        downloadUpdate: () => downloadUpdate(),
        readAutoUpdateCheckEnabled,
        writeAutoUpdateCheckEnabled,
        readBetaChannelEnabled,
        writeBetaChannelEnabled,
        enqueueBetaChannelTransition,
        configureAutoUpdaterChannel,
        setUpdateStatus,
        restartAndInstallHandler: createRestartAndInstallHandler({
          isInstallReady: () => isInstallReady(storedUpdateStatus, stagedUpdateReady),
          authorize: (pin) => authorizeMasterPin(pin, 'ipc:restart-and-install'),
          runCleanup,
          quitAndInstall: (isSilent, isForceRunAfter) =>
            autoUpdater.quitAndInstall(isSilent, isForceRunAfter),
          updateState: updateShutdownState,
          onInstallFailure: () => requestRuntimeRelaunchOnce('update-install-failed'),
          warn: (message) => log.warn(message),
          error: (message, error) => log.error(message, error),
        }),
        isServerRunning,
        isKdsServerRunning,
        isServerAppRunning,
        getResolvedTitleBarMode: () => resolvedTitleBarMode,
        getRendererReadinessEpoch,
        getRendererDocumentNonce,
        getCurrentEffectiveIsDark: () => currentEffectiveIsDark,
        setCurrentEffectiveIsDark: (isDark) => {
          currentEffectiveIsDark = isDark;
        },
        applyTitleBarOverlayTheme,
        resolveTitleBarOverlayColors,
        withDatabaseRequest,
        log,
      });

      runtimeState = 'ready';
      relaunchAttemptGuard.markRuntimeRecovered();
      log.info('[Lifecycle] Runtime is ready');
      console.log('[Flo] Creating window...');
      void showStatus('welcome');
      createWindow();
      registerPowerMonitorRecovery();
      registerChildProcessCrashTelemetry();
      if (!hangWatchdog) {
        hangWatchdog = createMainThreadHangWatchdog({
          powerMonitor,
          log,
          onDiagnostic: (event) => cloudSync.captureOperationFailure(event),
        });
        hangWatchdog.start();
      }
      createTray();
      createMenu();
      // Auto-updater configured on non-store platforms.
      if (!isStoreBuild) {
        if (process.env.FLO_E2E_SKIP_OPTIONAL_NETWORK !== '1' && !isDemoMode()) {
          setupAutoUpdater();
          if (readAutoUpdateCheckEnabled()) {
            setTimeout(() => checkForUpdates(), 5000);
          } else {
            log.info('[Update] Automatic update check disabled; waiting for a manual check');
          }
        }
      } else {
        // Store builds skip auto-updater and report store-managed status.
        setUpdateStatus(oneShotUpdateState('store-managed'));
      }
      if (process.env.FLO_E2E_SKIP_OPTIONAL_NETWORK !== '1' && !isDemoMode()) {
        setTimeout(() => {
          void checkTaxPackUpdatesOnStartup();
        }, 5000);
      }

      console.log('[Flo] Ready!');
      return;
    } catch (error) {
      // The status window may be the only window; closing it must not quit mid-recovery.
      failedWindowRecovery.suppressAllClosedQuit(() => closeStatus());
      let fatalStartupError: unknown = error;
      if (isSchemaVersionMismatchError(error) && !isBackgroundLaunch()) {
        try {
          log.warn('[Lifecycle] Newer database schema detected during startup:', error);
          closeDatabase();
          if (isShutdownRequested()) {
            try {
              await runCleanup();
            } catch (cleanupError) {
              console.error('[Flo] Cleanup after interrupted initialization failed:', cleanupError);
            }
            return;
          }

          const recoveryOutcome = await runDowngradeRecoveryFlow(error, {
            appVersion: app.getVersion(),
            dialog,
            shell,
            log,
            isShutdownRequested,
            discoverBackups: () => discoverDowngradeBackupsAsync({ signal: shutdownSignal }),
            planPreservedArchivePath: planNewerDatabaseArchivePath,
            restoreBackup: (backupPath, options) =>
              restoreCompatibleBackupForDowngrade(backupPath, {
                ...options,
                signal: options?.signal
                  ? AbortSignal.any([shutdownSignal, options.signal])
                  : shutdownSignal,
              }),
            getBackupDir,
            getDbPath,
          });

          if (recoveryOutcome.outcome === 'restored' && !isShutdownRequested()) {
            log.info(
              `[Lifecycle] Compatible backup restored (${recoveryOutcome.result.restoredBackupPath}); continuing startup`,
            );
            continue;
          }

          if (isShutdownRequested()) {
            try {
              await runCleanup();
            } catch (cleanupError) {
              console.error('[Flo] Cleanup after interrupted initialization failed:', cleanupError);
            }
            return;
          }

          isQuitting = true;
          runtimeState = 'stopping';
          try {
            await runCleanup();
          } catch (cleanupError) {
            console.error('[Flo] Cleanup after newer-database recovery exit failed:', cleanupError);
          }
          app.exit(0);
          return;
        } catch (recoveryFlowError) {
          fatalStartupError = recoveryFlowError;
        }
      }

      runtimeState = 'failed';
      const liveDirectory = realUserDataDirectory();
      // A broken demo must not be what every later start tries to open.
      if (liveDirectory) fallBackToLive(liveDirectory);
      log.error('[Lifecycle] Runtime initialization failed:', fatalStartupError);
      console.error('[Flo] Initialization error:', fatalStartupError);
      const errorDetails = fatalStartupError as { code?: unknown; name?: unknown } | null;
      const expectedShutdownCancellation =
        errorDetails?.code === 'ERR_SHUTDOWN_ABORTED' ||
        errorDetails?.code === 'ABORT_ERR' ||
        errorDetails?.name === 'AbortError';
      if (!expectedShutdownCancellation) startupFailure = true;
      if (isShutdownRequested()) {
        try {
          await runCleanup();
        } catch (cleanupError) {
          console.error('[Flo] Cleanup after interrupted initialization failed:', cleanupError);
        }
        return;
      }
      try {
        if (!isBackgroundLaunch()) {
          dialog.showErrorBox(
            'Initialization Error',
            liveDirectory
              ? `Demo mode could not start: ${fatalStartupError}\n\nFlo will open in live mode the next time.`
              : `Failed to start Flo: ${fatalStartupError}`,
          );
        }
      } catch (dialogError) {
        console.error('[Flo] Failed to display initialization error dialog:', dialogError);
      }

      // Capture only a safe classification; exception text can contain business data.
      try {
        cloudSync.captureOperationFailure({
          capture_point: 'fc.electron.startup.failure',
          outcome: 'not_applied',
        });
      } catch (diagnosticError) {
        console.error('[Flo] Failed to capture startup failure:', diagnosticError);
      }

      isQuitting = true;
      try {
        await runCleanup();
      } catch (cleanupError) {
        console.error('[Flo] Cleanup after initialization failure failed:', cleanupError);
      }
      // Cleanup has settled (or reported its bounded failure) before exiting.
      app.exit(1);
      return;
    } finally {
      if (isShutdownRequested() && runtimeState === 'starting') runtimeState = 'stopping';
    }
  }
}

app.whenReady().then(() => {
  applyBackgroundLaunchAppPolicy(app);
  initializationPromise = initialize();
  void initializationPromise.then(
    () => {
      if (!activationPending) return;
      activationPending = false;
      void handleMainWindowActivation();
    },
    (error) => {
      log.error('[Lifecycle] Unhandled startup error:', error);
      if (activationPending) {
        activationPending = false;
        if (!isQuitting && !isShutdownRequested()) {
          requestRuntimeRelaunchOnce('activation-startup-failed');
          return;
        }
      }
      if (!isQuitting && !isShutdownRequested()) {
        isQuitting = true;
        runtimeState = 'failed';
        void runCleanup()
          .catch((cleanupError) => {
            console.error('[Flo] Cleanup after unhandled startup error failed:', cleanupError);
          })
          .finally(() => {
            app.exit(1);
          });
      }
    },
  );
});

app.on('window-all-closed', () => {
  if (
    shouldQuitOnAllWindowsClosed(
      process.platform,
      failedWindowRecovery.isReplacingWindow(),
      runtimeState === 'starting',
    )
  ) {
    app.quit();
  }
});

app.on('activate', () => {
  void handleMainWindowActivation();
});

if (process.env.NODE_ENV === 'test' && process.env.FLO_E2E_PID_FILE) {
  try {
    fs.writeFileSync(process.env.FLO_E2E_PID_FILE, String(process.pid));
  } catch (error) {
    log.error('[Native E2E] Could not write Electron PID:', error);
  }
}

function shouldShowShutdownStatus(): boolean {
  return !isInstallingUpdate && !startupFailure && !runtimeRelaunchRequested;
}

async function backupOnShutdown(): Promise<void> {
  if (!shouldShowShutdownStatus() || !localBackup.isSessionBackupWanted()) return;
  // Stay well inside the coordinator's per-step timeout, which force-exits the app.
  const deadline = new Promise<boolean>((resolve) => {
    setTimeout(() => resolve(false), SHUTDOWN_BACKUP_DEADLINE_MS).unref?.();
  });
  void showStatus('shutdownBackup', true);
  const saved = await Promise.race([
    localBackup.backupForSession(SESSION_BACKUP_MIN_AGE_MS, 5_000),
    deadline,
  ]);
  if (saved) {
    await Promise.race([
      showStatus('saved', true),
      new Promise<void>((resolve) => {
        setTimeout(resolve, SHUTDOWN_MESSAGE_VISIBLE_MS).unref?.();
      }),
    ]);
  }
}

const SHUTDOWN_BACKUP_DEADLINE_MS = 7_000;
const WELCOME_VISIBLE_MS = 900;
const SHUTDOWN_MESSAGE_VISIBLE_MS = 1_500;

// --- Cleanup function (idempotent — safe to call from every entrypoint) ---
const cleanupCoordinator = createShutdownCoordinator(
  () => [
    { name: 'hang watchdog', run: () => stopHangWatchdog() },
    {
      name: 'tray',
      run: () => {
        const currentTray = tray;
        tray = null;
        if (currentTray) currentTray.destroy();
      },
    },
    { name: 'raster surface', run: () => destroySharedRasterRenderer() },
    // HTTPS fronts forward to the HTTP listeners, so they drain first.
    { name: 'Secure Network', run: () => stopSecureNetwork(), blocksDatabase: true },
    // Drain Server App before shutting down main API.
    { name: 'Server App', run: () => stopServerApp(), blocksDatabase: true },
    { name: 'Main server', run: () => stopServer(), blocksDatabase: true },
    { name: 'KDS server', run: () => stopKdsServer(), blocksDatabase: true },
    { name: 'cloud sync', run: () => cloudSync.shutdown(), blocksDatabase: true },
    { name: 'channel orders', run: () => stopChannelOrderSweep(), blocksDatabase: true },
    { name: 'gateway', run: () => gatewayConnector.stop(), blocksDatabase: true },
    { name: 'connect', run: () => connectConnector.stop(), blocksDatabase: true },
    { name: 'webhooks', run: () => stopWebhooks(), blocksDatabase: true },
    { name: 'telemetry', run: () => telemetry.stop(), blocksDatabase: true },
    { name: 'posthog', run: () => stopPostHog(), blocksDatabase: true },
    { name: 'cloud backup on quit', run: () => backupCloudOnGracefulQuit(), blocksDatabase: true },
    { name: 'cloud backup', run: () => stopCloudBackup(), blocksDatabase: true },
    { name: 'local backup', run: () => localBackup.stop(), blocksDatabase: true },
    { name: 'WhatsApp', run: () => shutdownWhatsApp(), blocksDatabase: true },
    { name: 'shutdown backup', run: () => backupOnShutdown(), blocksDatabase: true },
    { name: 'Bonjour', run: () => stopMdns() },
    { name: 'HTTP handler cleanup', run: () => waitForHttpShutdownWork(), blocksDatabase: true },
    { name: 'database admission', run: () => beginDatabaseShutdown(), blocksDatabase: true },
    { name: 'database requests', run: () => waitForDatabaseRequests(), blocksDatabase: true },
    // Close database after all in-flight handlers have finished.
    { name: 'database', run: () => closeDatabase(), databaseClose: true },
  ],
  {
    onFatalTimeout: () => {
      // Avoid exit(1) on timeout during update installation so updater can hand off.
      if (!isInstallingUpdate && !runtimeRelaunchRequested) {
        app.exit(1);
      }
    },
  },
);

const { runCleanup, isShutdownRequested, shutdownSignal } = createShutdownEntrypoints({
  app: app as unknown as ShutdownEntrypointApp,
  process: process as unknown as ShutdownEntrypointProcess,
  cleanup: async () => {
    log.info('[Lifecycle] Cleanup started');
    console.log('[Flo] Running cleanup...');
    if (shouldShowShutdownStatus()) {
      if (mainWindow && !mainWindow.isDestroyed()) mainWindow.hide();
      void showStatus('closing', true);
    }
    try {
      await cleanupCoordinator();
      await holdStatus(SHUTDOWN_MESSAGE_VISIBLE_MS);
      log.info('[Lifecycle] Cleanup completed');
      console.log('[Flo] Goodbye!');
    } catch (error) {
      log.error('[Lifecycle] Cleanup failed:', error);
      console.error('[Flo] Cleanup failed:', error);
      throw error;
    }
  },
  setQuitting: () => {
    isQuitting = true;
    runtimeState = 'stopping';
  },
  onShutdownRequested: () => {
    unresponsiveController?.dispose();
    unresponsiveController = null;
    hangWatchdog?.pause('shutdown');
    requestWhatsAppShutdown();
  },
  destroyWindow: () => {
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.destroy();
  },
  isInstallingUpdate: () => isInstallingUpdate,
  reportFailure: (context, error) => {
    console.error(`[Flo] Cleanup failed before ${context}:`, error);
  },
  getSignalExitCode: () => (startupFailure ? 1 : 0),
  getQuitExitCode: () => (startupFailure ? 1 : 0),
});

process.on('uncaughtException', (error) => {
  log.error('[Flo] Uncaught exception:', error);
  console.error('[Flo] Uncaught exception:', error);
  if (!isQuitting && !isShutdownRequested()) {
    cloudSync.captureOperationFailure({
      capture_point: 'fc.electron.main.uncaught',
      outcome: 'unknown',
    });
    capturePostHogException('uncaughtException', error);
  }
});

process.on('unhandledRejection', (reason) => {
  log.error('[Flo] Unhandled rejection:', reason);
  console.error('[Flo] Unhandled rejection:', reason);
  if (!isQuitting && !isShutdownRequested()) {
    cloudSync.captureOperationFailure({
      capture_point: 'fc.electron.main.unhandled_rejection',
      outcome: 'unknown',
    });
    capturePostHogException('unhandledRejection', reason);
  }
});
