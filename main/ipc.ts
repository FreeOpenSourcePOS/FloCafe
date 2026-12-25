import { ipcMain, dialog, app, BrowserWindow, Menu, shell } from 'electron';
import * as path from 'path';
import * as fs from 'fs';
import {
  getDatabase,
  createBackup,
  restoreBackup,
  now,
  getCurrentSchemaVersion,
  getSchemaVersionFromBackup,
  resetDatabaseWithBackup,
  withDatabaseMaintenanceLock,
  withDatabaseRequest,
  isManagedBackupFile,
} from './db';
import { clearInMemoryRevokedTokens, clearUserAuthCache } from './middleware/security';
import { getLocalIP } from './server';
import { getServerPort } from './server-state';
import { clearJWTSecretCache } from './security/jwt-secret';
import { tryClearAiCredential } from './services/ai-credentials';
import { tryDeletePaymentCredentials } from './services/online-payments/credentials';
import { getKdsPort } from './kds-server';
import { authorizeMasterPin, isMasterPinAvailable, isMasterPinSet } from './services/master-pin';
import {
  clearRestoreFileSelection,
  rememberRestoreFileSelection,
} from './services/restore-file-selection';
import { runHealthCheck, applySafeFixes } from './services/schema-health';
import { getStatus as getWhatsAppStatus, sanitizeLogText } from './services/whatsapp';
import {
  createKdsWindow,
  applyWindowControlAction,
  isBackgroundLaunch,
  revealSecondaryWindow,
} from './window-options';
import {
  isApplicationMenuSender,
  listApplicationMenuEntries,
  openApplicationMenuSubmenu,
} from './application-menu';
import {
  isCurrentRendererFrame,
  markWindowRendererReady,
  registerRendererDocument,
} from './window-readiness';
import { isThemeMode, appendThemeQueryParam } from './title-bar-theme';
import { isOrdersLayout } from './routes/settings';
import {
  completeCloudBackupDatabaseRestore,
  prepareCloudBackupForDatabaseRestore,
  releaseCloudBackupDatabaseRestore,
} from './services/cloud-backup';
import { rasterizeKotDocumentForWebUsb, rasterizePrintDocumentForWebUsb } from './printers/thermal';
import { isKotDocument, isPrintDocument } from '../shared/print/document';
import { isPrinterTextSize } from '../shared/print/text-size';
import { isKotLayout } from '../shared/print/kot-layout';
import { isSafeWhatsAppShareUrl } from './security/url-allowlist';
import { authorizeRendererPermission } from './security/ipc-auth';
import log from 'electron-log/main';
import { randomUUID } from 'crypto';
import { cloudSync } from './services/cloud-sync';
import {
  isLocalBackupEnabled,
  retainBackupLocally,
  setLocalBackupEnabled,
} from './services/local-backup';
import { readPostHogBootstrap } from './services/posthog';
import { MAX_PDF_HTML_BYTES, renderHtmlToPdfBuffer } from './services/html-to-pdf';
import { sanitizeLogTail } from './lib/log-sanitizer';
import { recordStandaloneAudit } from './services/audit-log';
import jwt from 'jsonwebtoken';
import { auditedSettings } from './services/settings-audit';
import { DEMO_FILE_PREFIX, DEMO_TITLE_PREFIX } from '../shared/demo';
import { DemoModeError, isDemoMode } from './demo/runtime';
import { isSafeSupportUrl } from '../shared/support-links';
import { isStoreBuild, resolveDistributionChannel } from './build-flavor';
import { openReviewDestination } from './review-ipc';
import { isOfflineMode } from './services/offline-mode';

// Cap on the log content attached to a support ticket (most recent bytes only).
const LOG_TAIL_MAX_BYTES = 200_000;
// Prefer excluding log lines older than this from a support-ticket attachment.
const LOG_TAIL_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
// Matches electron-log's default line prefix, e.g. "[2026-09-13 10:15:30.123] [info] ...".
const LOG_LINE_TIMESTAMP_RE = /^\[(\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2})/;

// Settings keys exposed via Electron IPC; writes require `settings.manage`
// once setup has completed.
const ALLOWED_IPC_KEYS = new Set(['theme_mode', 'orders_layout']);

function getErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

const MIN_RASTER_COLUMNS = 32;
const MAX_RASTER_COLUMNS = 48;

function isValidRasterColumns(value: unknown): value is number {
  return (
    typeof value === 'number' &&
    Number.isSafeInteger(value) &&
    value >= MIN_RASTER_COLUMNS &&
    value <= MAX_RASTER_COLUMNS
  );
}

const TRUSTED_LOOPBACK_HOSTNAMES = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);

/** Verifies that a URL has http: scheme, no credentials, loopback host, and matches the configured port. */
export function isTrustedLoopbackUrl(rawUrl: string, port: number): boolean {
  if (typeof port !== 'number' || !Number.isSafeInteger(port) || port <= 0) {
    return false;
  }
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'http:' || parsed.username || parsed.password) {
      return false;
    }
    const parsedPort = parsed.port ? Number(parsed.port) : 80;
    if (parsedPort !== port) {
      return false;
    }
    return TRUSTED_LOOPBACK_HOSTNAMES.has(parsed.hostname);
  } catch {
    return false;
  }
}

type MainWindowGetter = () => BrowserWindow | null;
type IpcHandler<Args extends unknown[] = unknown[]> = (
  event: Electron.IpcMainInvokeEvent,
  ...args: Args
) => unknown | Promise<unknown>;

let activeMainWindowGetter: MainWindowGetter | undefined;

/** Verifies that IPC sender is the active main BrowserWindow, current top-level frame, and exact local app origin. */
export function isTrustedMainWindowSender(
  event: Pick<Electron.IpcMainInvokeEvent, 'sender' | 'senderFrame'>,
  mainWindowOrGetter:
    | BrowserWindow
    | null
    | (() => BrowserWindow | null)
    | undefined = activeMainWindowGetter,
  port: number = getServerPort(),
  browserWindowClass: {
    fromWebContents: (sender: Electron.WebContents) => BrowserWindow | null;
  } = BrowserWindow,
): boolean {
  if (typeof port !== 'number' || !Number.isSafeInteger(port) || port <= 0) {
    return false;
  }

  const mainWindow =
    typeof mainWindowOrGetter === 'function' ? mainWindowOrGetter() : mainWindowOrGetter;
  if (!mainWindow || mainWindow.isDestroyed()) {
    return false;
  }

  if (!event || !event.sender) {
    return false;
  }

  let senderWindow: BrowserWindow | null = null;
  try {
    senderWindow = browserWindowClass.fromWebContents(event.sender);
  } catch {
    return false;
  }
  if (!senderWindow || senderWindow !== mainWindow) {
    return false;
  }

  let currentFrame: Electron.WebFrameMain | null = null;
  try {
    currentFrame = event.sender.mainFrame;
  } catch {
    return false;
  }
  if (!isCurrentRendererFrame(event.senderFrame, currentFrame)) {
    return false;
  }

  const senderUrl = event.sender?.getURL?.() ?? '';
  if (!isTrustedLoopbackUrl(senderUrl, port)) {
    return false;
  }

  const frameUrl = (event.senderFrame as { url?: string } | null | undefined)?.url;
  if (typeof frameUrl === 'string' && !isTrustedLoopbackUrl(frameUrl, port)) {
    return false;
  }

  return true;
}

/** Preload origin check before Chromium has committed localhost URL. */
function isEarlyMainWindowSender(
  event: Pick<Electron.IpcMainEvent, 'sender'>,
  getMainWindow?: MainWindowGetter,
): boolean {
  if (!getMainWindow) return false;
  try {
    const url = event.sender?.getURL?.() ?? '';
    if (url !== '' && url !== 'about:blank') return false;
    const expectedWindow = getMainWindow();
    return Boolean(
      expectedWindow &&
      !expectedWindow.isDestroyed() &&
      BrowserWindow.fromWebContents(event.sender) === expectedWindow,
    );
  } catch {
    return false;
  }
}

function handle<Args extends unknown[]>(channel: string, listener: IpcHandler<Args>): void {
  ipcMain.handle(channel, (event: Electron.IpcMainInvokeEvent, ...args: Args) => {
    if (!isTrustedMainWindowSender(event)) return { error: 'Unauthorized sender' };
    return listener(event, ...args);
  });
}

export function registerIpcHandlers(
  shutdownSignal?: AbortSignal,
  getMainWindow?: MainWindowGetter,
  showMainWindow: (window: BrowserWindow) => boolean = () => false,
  getCurrentEffectiveIsDark?: () => boolean,
): void {
  activeMainWindowGetter = getMainWindow;
  ipcMain.on('window-document', (event, documentNonce: unknown) => {
    let currentFrame: Electron.WebFrameMain | null = null;
    try {
      currentFrame = event.sender.mainFrame;
    } catch {
      event.returnValue = { success: false, error: 'Invalid document registration' };
      return;
    }
    if (!isCurrentRendererFrame(event.senderFrame, currentFrame)) {
      event.returnValue = { success: false, error: 'Invalid document registration' };
      return;
    }
    if (
      !isTrustedMainWindowSender(event, getMainWindow) &&
      !isEarlyMainWindowSender(event, getMainWindow)
    ) {
      event.returnValue = { error: 'Unauthorized sender' };
      return;
    }
    event.returnValue = registerRendererDocument(documentNonce)
      ? { success: true }
      : { success: false, error: 'Invalid document nonce' };
  });

  // Opens the native picker for "Restore from a file...". It only chooses a
  // path; the restore itself is authorised over HTTP by the session that holds
  // database.manage, so this handler performs no destructive step and is not
  // Master-PIN gated. The picked path is bound to a single-use token.
  handle('pick-restore-file', async () => {
    if (isDemoMode()) return { success: false, error: new DemoModeError('Restore').message };
    const result = await dialog.showOpenDialog({
      filters: [{ name: 'SQLite Database', extensions: ['db'] }],
      properties: ['openFile'],
    });
    if (result.canceled || !result.filePaths.length) return { canceled: true };
    const selection = rememberRestoreFileSelection(result.filePaths[0]);
    return { canceled: false, path: selection.path, token: selection.token };
  });

  // Database backup/restore
  handle('backup-database', async (event, pin?: string) => {
    // Demo has no Master PIN and holds only training data.
    if (!isDemoMode()) {
      const auth = authorizeMasterPin(pin, 'ipc:backup');
      if (!auth.ok) return { success: false, error: auth.error };
    }

    try {
      console.log('[IPC] backup-database: Starting...');

      const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
      const result = await dialog.showSaveDialog({
        defaultPath: path.join(
          app.getPath('documents'),
          `${isDemoMode() ? DEMO_FILE_PREFIX : ''}flo-backup-${timestamp}.db`,
        ),
        filters: [{ name: 'SQLite Database', extensions: ['db'] }],
      });

      if (result.canceled || !result.filePath) {
        return { success: false, error: 'Cancelled' };
      }

      const { path: backupPath, schemaVersion } = await createBackup(
        result.filePath,
        shutdownSignal,
      );

      console.log('[IPC] backup-database: Complete:', backupPath);
      recordStandaloneAudit({
        action: 'backup.created',
        entityName: path.basename(backupPath),
        source: 'pos',
        details: { destination: 'file', kind: 'manual' },
      });
      return {
        success: true,
        path: backupPath,
        schemaVersion,
        message: `Backup saved (Schema v${schemaVersion})`,
      };
    } catch (error: unknown) {
      console.error('[IPC] backup-database: Error:', error);
      return { success: false, error: getErrorMessage(error) };
    }
  });

  handle('restore-backup', async (event, pin?: string, presetBackupPath?: string) => {
    clearRestoreFileSelection();
    // Restoring would copy live records into the training database.
    if (isDemoMode()) return { success: false, error: new DemoModeError('Restore').message };
    const auth = authorizeMasterPin(pin, 'ipc:restore');
    if (!auth.ok) return { success: false, error: auth.error };

    try {
      // A specific backup (e.g. picked from the Backup History list, #120)
      // skips the native file picker entirely.
      let backupPath = presetBackupPath;
      if (!backupPath) {
        const result = await dialog.showOpenDialog({
          filters: [{ name: 'SQLite Database', extensions: ['db'] }],
          properties: ['openFile'],
        });

        if (result.canceled || !result.filePaths.length) {
          return { success: false, error: 'Cancelled' };
        }
        backupPath = result.filePaths[0];
      } else if (!fs.existsSync(backupPath)) {
        return { success: false, error: 'Backup file no longer exists' };
      } else if (!isManagedBackupFile(backupPath)) {
        return { success: false, error: 'Restore source must be a Flo-managed backup file' };
      }

      const backupVersion = getSchemaVersionFromBackup(backupPath);

      if (backupVersion === null) {
        return {
          success: false,
          error:
            'Invalid backup file: missing schema version metadata. This backup may have been created with an older version of FloDesktop.',
        };
      }

      const currentVersion = getCurrentSchemaVersion();
      const versionMismatch = backupVersion !== currentVersion;

      if (backupVersion < currentVersion) {
        const confirmResult = await dialog.showMessageBox({
          type: 'warning',
          buttons: ['Restore Anyway', 'Cancel'],
          defaultId: 1,
          title: 'Schema Version Mismatch',
          message: `Backup was created with Schema v${backupVersion}`,
          detail: `Current database uses Schema v${currentVersion}.\n\nRestoring will replace the current database with this backup and migrate its schema to v${currentVersion}.\n\nDo you want to continue?`,
        });

        if (confirmResult.response !== 0) {
          return { success: false, error: 'Cancelled' };
        }
      }

      await prepareCloudBackupForDatabaseRestore();
      try {
        const restoreResult = await withDatabaseMaintenanceLock(
          (signal) => restoreBackup(backupPath, !versionMismatch, signal),
          shutdownSignal,
        );
        const cleanup = restoreResult.success ? completeCloudBackupDatabaseRestore() : null;
        clearUserAuthCache();
        clearInMemoryRevokedTokens();
        clearJWTSecretCache();
        if (restoreResult.success) {
          recordStandaloneAudit({
            action: 'database.restored',
            source: 'pos',
            details: { source: 'desktop', backup_schema_version: backupVersion },
          });
        }
        const cleanupPending =
          restoreResult.cleanupPending === true || cleanup?.cleanupPending === true;
        return {
          success: restoreResult.success,
          mode: restoreResult.mode,
          backupVersion,
          currentVersion: getCurrentSchemaVersion(),
          tablesRestored: restoreResult.tablesRestored,
          message: restoreResult.success
            ? 'Database restored successfully'
            : `Restore failed: ${restoreResult.error}`,
          error: restoreResult.error,
          cleanupPending,
        };
      } finally {
        releaseCloudBackupDatabaseRestore();
      }
    } catch (error: unknown) {
      console.error('[IPC] restore-backup: Error:', error);
      return { success: false, error: getErrorMessage(error) };
    }
  });

  // DB health check / master PIN / initialize (menu + tray triggered)
  handle('db-health-check', async () => {
    return withDatabaseRequest(async () => {
      try {
        return runHealthCheck();
      } catch (error: unknown) {
        return { error: getErrorMessage(error) };
      }
    });
  });

  handle('db-apply-safe-fixes', async (event, pin?: string, findingIds?: string[]) => {
    const auth = authorizeMasterPin(pin, 'ipc:apply-safe-fixes');
    if (!auth.ok) return { success: false, error: auth.error };
    return withDatabaseRequest(async () => {
      try {
        const outcome = applySafeFixes(findingIds);
        recordStandaloneAudit({
          action: 'database.repaired',
          source: 'pos',
          details: { finding_ids: findingIds, applied: outcome.applied?.length },
        });
        return outcome;
      } catch (error: unknown) {
        return { applied: [], skipped: [], errors: [{ id: 'all', error: getErrorMessage(error) }] };
      }
    });
  });

  handle('master-pin-status', async () => {
    return { available: isMasterPinAvailable(), isSet: isMasterPinSet() };
  });

  handle(
    'db-initialize',
    async (event, { pin, confirmationPhrase }: { pin?: string; confirmationPhrase?: string }) => {
      // Demo data is reset from its own seed, never through the live reset path.
      if (isDemoMode()) {
        return { success: false, error: new DemoModeError('Database initialization').message };
      }
      const auth = authorizeMasterPin(pin, 'ipc:initialize');
      if (!auth.ok) return { success: false, error: auth.error };
      if (confirmationPhrase !== 'INITIALIZE') {
        return { success: false, error: 'Confirmation phrase does not match' };
      }

      let restorePrepared = false;
      try {
        // The owner's typed INITIALIZE may discard a Drive restore boundary that can
        // never resolve on its own; the reset invalidates Drive state either way.
        await prepareCloudBackupForDatabaseRestore({ discardUnresolvedBoundary: true });
        restorePrepared = true;
        const keepLocalBackup = isLocalBackupEnabled();
        const { backupPath, cleanupPending: resetCleanupPending } =
          await resetDatabaseWithBackup(shutdownSignal);
        let localBackupFailed = false;
        if (keepLocalBackup) {
          localBackupFailed = retainBackupLocally(backupPath) === null;
        } else {
          setLocalBackupEnabled(false);
        }
        const cleanup = completeCloudBackupDatabaseRestore();
        clearUserAuthCache();
        clearInMemoryRevokedTokens();
        clearJWTSecretCache();
        const aiCredentialsCleared = tryClearAiCredential();
        const paymentCredentialsCleared = tryDeletePaymentCredentials();
        recordStandaloneAudit({ action: 'database.initialized', source: 'pos' });
        return {
          success: true,
          backupPath,
          cleanupPending:
            resetCleanupPending ||
            cleanup.cleanupPending ||
            !paymentCredentialsCleared ||
            !aiCredentialsCleared,
          localBackupFailed,
        };
      } catch (error: unknown) {
        console.error('[IPC] db-initialize: Error:', error);
        return { success: false, error: getErrorMessage(error) };
      } finally {
        if (restorePrepared) releaseCloudBackupDatabaseRestore();
      }
    },
  );

  // Window-control surface for renderer title bar HTML fallback controls.
  handle('window-action', (event, action: unknown) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (!win || win.isDestroyed()) return { error: 'Window unavailable' };
    return applyWindowControlAction(win, action);
  });

  // Application menu for the frameless Windows/Linux title bar. Electron does
  // not draw a menu bar on a frameless window, so the renderer renders the
  // top-level labels and main pops the matching submenu from the same Menu
  // object createMenu() already applied (accelerators keep working). macOS
  // keeps its authoritative native menu bar and has no title-bar menu.
  handle('get-application-menu', () => {
    if (process.platform === 'darwin') return { entries: [] };
    const menu = Menu.getApplicationMenu() ?? null;
    return { entries: menu ? listApplicationMenuEntries(menu.items) : [] };
  });

  handle('open-application-menu', (event, key: unknown, x: unknown, y: unknown) => {
    if (process.platform === 'darwin') return { error: 'Application menu is native on macOS' };
    // Bind the popup to the main window's own current renderer frame.
    let currentFrame: Electron.WebFrameMain | null = null;
    try {
      currentFrame = event.sender.mainFrame;
    } catch {
      return { error: 'Unauthorized sender' };
    }
    const mainWindow = getMainWindow?.() ?? null;
    if (
      !isApplicationMenuSender(mainWindow, {
        window: BrowserWindow.fromWebContents(event.sender),
        currentFrame,
        senderFrame: event.senderFrame,
      })
    ) {
      return { error: 'Unauthorized sender' };
    }
    return openApplicationMenuSubmenu(Menu.getApplicationMenu() ?? null, key, mainWindow, x, y);
  });

  handle('get-window-state', (event) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (!win || win.isDestroyed()) return { isMaximized: false, isFullScreen: false };
    return {
      isMaximized: win.isMaximized(),
      isFullScreen: win.isFullScreen(),
    };
  });

  handle('window-ready', (event, payload: unknown) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (!win || win.isDestroyed()) return { error: 'Window unavailable' };
    let currentFrame: Electron.WebFrameMain | null = null;
    try {
      currentFrame = event.sender.mainFrame;
    } catch {
      return { success: false, error: 'Stale or invalid readiness report' };
    }
    if (!isCurrentRendererFrame(event.senderFrame, currentFrame)) {
      return { success: false, error: 'Stale or invalid readiness report' };
    }
    // Verify readiness report epoch/nonce before showing window.
    const reported = payload as { epoch?: unknown; documentNonce?: unknown } | null | undefined;
    if (!markWindowRendererReady(reported?.epoch, reported?.documentNonce)) {
      return { success: false, error: 'Stale or invalid readiness report' };
    }
    showMainWindow(win);
    return { success: true };
  });

  // Settings - expose only the UI preference keys needed before login.
  handle('get-settings', async () => {
    return withDatabaseRequest(async () => {
      try {
        const db = getDatabase();
        const allowed = [...ALLOWED_IPC_KEYS];
        const placeholders = allowed.map(() => '?').join(', ');
        const rows = db
          .prepare(`SELECT key, value FROM settings WHERE key IN (${placeholders})`)
          .all(...allowed) as {
          key: string;
          value: string;
        }[];
        const settings: Record<string, string> = {};
        rows.forEach((row) => {
          settings[row.key] = row.value;
        });
        return settings;
      } catch (error: unknown) {
        return { error: getErrorMessage(error) };
      }
    });
  });

  handle('set-setting', async (event, key: string, value: string, authToken?: unknown) => {
    return withDatabaseRequest(async () => {
      try {
        const auth = await authorizeRendererPermission(event, authToken, 'settings.manage', {
          allowPreSetup: key === 'theme_mode',
        });
        if (!auth.ok) {
          return { success: false, error: auth.error || 'Insufficient permissions' };
        }
        if (typeof key !== 'string' || typeof value !== 'string' || value.length > 10_000) {
          return { success: false, error: 'Invalid setting value' };
        }
        if (!ALLOWED_IPC_KEYS.has(key)) {
          return { success: false, error: 'Setting not allowed via IPC' };
        }
        if (key === 'theme_mode' && !isThemeMode(value)) {
          return { success: false, error: 'Invalid theme_mode value' };
        }
        if (key === 'orders_layout' && !isOrdersLayout(value)) {
          return { success: false, error: 'orders_layout must be "split" or "cards"' };
        }
        const db = getDatabase();
        // The token was verified above; before setup there is none.
        const decoded =
          typeof authToken === 'string' ? (jwt.decode(authToken) as { userId?: string }) : null;
        auditedSettings(
          key,
          () =>
            db
              .prepare('INSERT OR REPLACE INTO settings (key, value, updated_at) VALUES (?, ?, ?)')
              .run(key, value, now()),
          'settings.updated',
          {
            source: 'pos',
            actor: decoded?.userId
              ? { type: 'staff', id: decoded.userId }
              : { type: 'system', id: null },
          },
        );
        return { success: true };
      } catch (error: unknown) {
        return { success: false, error: getErrorMessage(error) };
      }
    });
  });

  // WhatsApp status snapshot for renderer polling on app focus
  handle('whatsapp-get-status', async () =>
    withDatabaseRequest(async () => {
      try {
        return getWhatsAppStatus();
      } catch (err: unknown) {
        return { error: getErrorMessage(err) };
      }
    }),
  );

  handle('whatsapp-open-share', async (_event, rawUrl: unknown) => {
    if (isDemoMode()) return { success: false, error: new DemoModeError('WhatsApp').message };
    if (typeof rawUrl !== 'string' || !isSafeWhatsAppShareUrl(rawUrl)) {
      return { success: false, error: 'Invalid WhatsApp share URL' };
    }
    try {
      await shell.openExternal(rawUrl);
      return { success: true };
    } catch (error: unknown) {
      console.error('[IPC] WhatsApp share open failed:', sanitizeLogText(error));
      return { success: false, error: 'Failed to open WhatsApp' };
    }
  });

  // Module-level reference to ensure single instance
  let activeKdsWindow: BrowserWindow | null = null;

  // KDS info
  handle('get-kds-info', async () => {
    const localIP = getLocalIP();
    const port = getKdsPort();
    return {
      url: `http://${localIP}:${port}/kds`,
      wsUrl: `ws://${localIP}:${port}/kds`,
      localIP,
      port,
    };
  });

  // Window management
  handle('open-kds-window', async () => {
    if (activeKdsWindow && !activeKdsWindow.isDestroyed()) {
      revealSecondaryWindow(activeKdsWindow);
      return;
    }

    const port = getKdsPort();
    const kdsHost = isDemoMode() ? '127.0.0.1' : getLocalIP();
    const kdsOrigin = `http://${kdsHost}:${port}`;

    activeKdsWindow = createKdsWindow(BrowserWindow);
    if (isBackgroundLaunch()) {
      const kdsWin = activeKdsWindow;
      kdsWin.once('ready-to-show', () => {
        if (!kdsWin.isDestroyed()) kdsWin.showInactive();
      });
    }

    if (isDemoMode()) {
      const kdsWindow = activeKdsWindow;
      kdsWindow.on('page-title-updated', (event, title) => {
        event.preventDefault();
        kdsWindow.setTitle(
          title.startsWith(DEMO_TITLE_PREFIX) ? title : `${DEMO_TITLE_PREFIX}${title}`,
        );
      });
      kdsWindow.setTitle(`${DEMO_TITLE_PREFIX}Flo - Kitchen Display`);
    }

    activeKdsWindow.on('closed', () => {
      activeKdsWindow = null;
    });

    // Confine KDS window to its own origin and deny external navigation/redirects/windows.
    activeKdsWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    const restrictKdsNavigation = (event: Electron.Event, url: string) => {
      let allowed = false;
      try {
        allowed = new URL(url).origin === kdsOrigin;
      } catch {
        allowed = false;
      }
      if (!allowed) event.preventDefault();
    };
    activeKdsWindow.webContents.on('will-navigate', restrictKdsNavigation);
    activeKdsWindow.webContents.on('will-redirect', restrictKdsNavigation);

    // KDS window has no preload; learns palette from URL param.
    const kdsUrl = appendThemeQueryParam(
      `${kdsOrigin}/kds`,
      getCurrentEffectiveIsDark ? getCurrentEffectiveIsDark() : false,
    );
    activeKdsWindow.loadURL(kdsUrl);
  });

  handle('get-app-info', async () => {
    return {
      version: app.getVersion(),
      name: app.getName(),
      electron: process.versions.electron,
      node: process.versions.node,
      platform: process.platform,
      isStoreBuild: isStoreBuild(),
      distributionChannel: resolveDistributionChannel(),
    };
  });

  handle('support-open-link', async (event, rawUrl: unknown, authToken?: unknown) => {
    return withDatabaseRequest(async () => {
      if (isStoreBuild()) return { success: false, error: 'Support links are unavailable' };
      if (isDemoMode())
        return { success: false, error: new DemoModeError('Support links').message };
      if (
        isOfflineMode() ||
        process.env.FLO_E2E_SKIP_OPTIONAL_NETWORK === '1' ||
        process.env.FLO_MATRIX_OFFLINE === '1'
      ) {
        return { success: false, error: 'Support links are unavailable while offline' };
      }
      const auth = await authorizeRendererPermission(event, authToken, 'settings.manage');
      if (!auth.ok) return { success: false, error: auth.error || 'Insufficient permissions' };
      if (!isSafeSupportUrl(rawUrl)) return { success: false, error: 'Invalid support URL' };
      try {
        await shell.openExternal(rawUrl);
        return { success: true };
      } catch (error) {
        console.error('[IPC] Support link open failed:', sanitizeLogText(error));
        return { success: false, error: 'Failed to open support link' };
      }
    });
  });

  // The renderer names a destination id; main maps it to the allowlisted URL for this install.
  handle('review-open-link', (event, destination: unknown, authToken?: unknown) =>
    openReviewDestination(event, destination, authToken),
  );

  // Tail of the current session's log file, for attaching to support tickets.
  handle('get-log-tail', async () => {
    try {
      // electron-log rotates main.log at ~1MB, so reading it whole is cheap.
      const logFilePath = log.transports.file.getFile().path;
      const content = fs.readFileSync(logFilePath, 'utf8');
      const lines = content.split('\n');

      // Cut at the first line whose timestamp is within the window (a byte
      // cut wouldn't line up with "recent enough" for a quiet store's log).
      const cutoff = Date.now() - LOG_TAIL_MAX_AGE_MS;
      let cutIndex = -1;
      for (let i = 0; i < lines.length; i++) {
        const match = lines[i].match(LOG_LINE_TIMESTAMP_RE);
        if (!match) continue;
        const ts = new Date(match[1].replace(' ', 'T')).getTime();
        if (Number.isFinite(ts) && ts >= cutoff) {
          cutIndex = i;
          break;
        }
      }
      const filtered = cutIndex === -1 ? lines : lines.slice(cutIndex);
      const filteredText = filtered.join('\n');

      // Byte cap stays as a backstop in case even the time-windowed content
      // is still large (e.g. a very chatty week). Sanitize before slicing so a
      // credential crossing the truncation boundary cannot lose its prefix.
      const sanitizedText = sanitizeLogTail(filteredText);
      const buffer = Buffer.from(sanitizedText, 'utf8');
      const overCap = buffer.length > LOG_TAIL_MAX_BYTES;
      const text = overCap ? buffer.subarray(-LOG_TAIL_MAX_BYTES).toString('utf8') : sanitizedText;
      return { text, truncated: overCap || cutIndex > 0 };
    } catch (error: unknown) {
      return { error: getErrorMessage(error) };
    }
  });

  // Renderer failures are classified locally; message, stack, digest, route, and any
  // renderer-supplied identifier are never trusted or persisted as diagnostic metadata.
  handle('report-renderer-error', async () => {
    const correlationId = randomUUID();
    cloudSync.captureOperationFailure({
      capture_point: 'fc.electron.renderer.exception',
      outcome: 'unknown',
      correlation_id: correlationId,
    });
    return { success: true, correlationId };
  });

  handle('get-posthog-bootstrap', async () => {
    try {
      return readPostHogBootstrap();
    } catch {
      return { enabled: false };
    }
  });

  // Printers
  handle('get-printers', async () => {
    return withDatabaseRequest(async () => {
      try {
        const db = getDatabase();
        const printers = db.prepare('SELECT * FROM printers ORDER BY name').all();
        return printers;
      } catch (error: unknown) {
        return { error: getErrorMessage(error) };
      }
    });
  });

  // Saves renderer-built print HTML (the menu, and future documents) as a PDF
  // through an offscreen window, so a merchant can share it without a printer.
  handle('save-html-as-pdf', async (_event, payload: unknown) => {
    if (!payload || typeof payload !== 'object')
      return { success: false, error: 'Invalid PDF request' };
    const { html, defaultFileName, pageSize } = payload as {
      html?: unknown;
      defaultFileName?: unknown;
      pageSize?: unknown;
    };
    if (typeof html !== 'string' || html.length === 0) {
      return { success: false, error: 'Invalid PDF request' };
    }
    if (Buffer.byteLength(html, 'utf8') > MAX_PDF_HTML_BYTES) {
      return { success: false, error: 'Document too large to export' };
    }
    const resolvedPageSize = pageSize === 'Letter' ? 'Letter' : 'A4';
    const requestedName = typeof defaultFileName === 'string' ? defaultFileName.trim() : '';
    const safeName = requestedName.replace(/[^\w.\- ]+/g, '-').slice(0, 80) || 'document.pdf';
    const baseName = isDemoMode() ? `${DEMO_FILE_PREFIX}${safeName}` : safeName;
    const saveResult = await dialog.showSaveDialog({
      defaultPath: path.join(
        app.getPath('documents'),
        baseName.endsWith('.pdf') ? baseName : `${baseName}.pdf`,
      ),
      filters: [{ name: 'PDF', extensions: ['pdf'] }],
    });
    if (saveResult.canceled || !saveResult.filePath) return { success: false, canceled: true };

    try {
      const pdfData = await renderHtmlToPdfBuffer({ html, pageSize: resolvedPageSize });
      await fs.promises.writeFile(saveResult.filePath, pdfData);
      return { success: true, path: saveResult.filePath };
    } catch (error) {
      return { success: false, error: getErrorMessage(error) };
    }
  });

  handle('rasterize-print-document', async (_event, payload: unknown) => {
    if (!payload || typeof payload !== 'object')
      return { ok: false, error: 'Invalid raster document request' };
    const request = payload as {
      document?: unknown;
      template?: unknown;
      profileId?: unknown;
      options?: unknown;
    };
    if (
      !isPrintDocument(request.document) ||
      (request.template !== 'classic' && request.template !== 'compact') ||
      typeof request.profileId !== 'string' ||
      request.profileId.length === 0 ||
      !request.options ||
      typeof request.options !== 'object'
    ) {
      return { ok: false, error: 'Invalid raster document request' };
    }
    const options = request.options as Record<string, unknown>;
    if (
      !isValidRasterColumns(options.columns) ||
      typeof options.language !== 'string' ||
      typeof options.locale !== 'string' ||
      typeof options.currency !== 'string' ||
      typeof options.currencySymbol !== 'string' ||
      typeof options.trimDecimals !== 'boolean' ||
      typeof options.useUnicode !== 'boolean' ||
      typeof options.arabicShaping !== 'boolean' ||
      (options.timezone !== undefined && typeof options.timezone !== 'string') ||
      (options.textSize !== undefined && !isPrinterTextSize(options.textSize))
    ) {
      return { ok: false, error: 'Invalid raster document options' };
    }
    try {
      return await rasterizePrintDocumentForWebUsb(
        request.document as Parameters<typeof rasterizePrintDocumentForWebUsb>[0],
        request.template,
        request.profileId,
        options as Parameters<typeof rasterizePrintDocumentForWebUsb>[3],
      );
    } catch (error: unknown) {
      return { ok: false, error: getErrorMessage(error) };
    }
  });

  handle('rasterize-kot-document', async (_event, payload: unknown) => {
    if (!payload || typeof payload !== 'object')
      return { ok: false, error: 'Invalid raster KOT request' };
    const request = payload as {
      document?: unknown;
      profileId?: unknown;
      options?: unknown;
    };
    if (
      !isKotDocument(request.document) ||
      typeof request.profileId !== 'string' ||
      request.profileId.length === 0 ||
      !request.options ||
      typeof request.options !== 'object'
    ) {
      return { ok: false, error: 'Invalid raster KOT request' };
    }
    const options = request.options as Record<string, unknown>;
    if (
      !isValidRasterColumns(options.columns) ||
      typeof options.language !== 'string' ||
      typeof options.locale !== 'string' ||
      (options.timezone !== undefined && typeof options.timezone !== 'string') ||
      (options.textSize !== undefined && !isPrinterTextSize(options.textSize)) ||
      (options.layout !== undefined && !isKotLayout(options.layout)) ||
      typeof options.useUnicode !== 'boolean' ||
      typeof options.arabicShaping !== 'boolean'
    ) {
      return { ok: false, error: 'Invalid raster KOT options' };
    }
    try {
      return await rasterizeKotDocumentForWebUsb(
        request.document,
        request.profileId,
        options as Parameters<typeof rasterizeKotDocumentForWebUsb>[2],
      );
    } catch (error: unknown) {
      return { ok: false, error: getErrorMessage(error) };
    }
  });

  console.log('[IPC] Handlers registered');
}
