/** Shared type definitions for Electron API exposed via preload.ts. */

export interface ElectronAPI {
  // Menu
  onMenuAction: (callback: (action: string) => void) => () => void;
  // Windows/Linux title-bar menu row; macOS keeps its native menu bar and the
  // main process answers with an empty entry list there.
  getApplicationMenu: () => Promise<{ entries: ApplicationMenuEntry[] } | ElectronIpcError>;
  openApplicationMenu: (
    key: string,
    x: number,
    y: number,
  ) => Promise<ElectronActionResult | ElectronIpcError>;

  // Window controls
  windowAction: (action: WindowControlAction) => Promise<ElectronActionResult | ElectronIpcError>;
  getWindowState?: () => Promise<{ isMaximized: boolean; isFullScreen: boolean }>;
  onWindowStateChanged?: (
    callback: (state: { isMaximized: boolean; isFullScreen: boolean }) => void,
  ) => () => void;

  // Database
  backupDatabase: (pin?: string) => Promise<{ success: boolean; path?: string; error?: string }>;
  restoreBackup: (
    pin?: string,
    backupPath?: string,
  ) => Promise<{ success: boolean; error?: string }>;
  pickRestoreFile: () => Promise<{ canceled: boolean; path?: string; token?: string }>;
  dbHealthCheck: () => Promise<HealthCheckReport | { error: string }>;
  dbApplySafeFixes: (
    pin: string,
    findingIds?: string[],
  ) => Promise<ElectronDbSafeFixesResult | ElectronIpcError>;
  dbInitialize: (
    pin: string,
    confirmationPhrase: string,
  ) => Promise<{ success: boolean; backupPath?: string; error?: string }>;
  getMasterPinStatus: () => Promise<ElectronMasterPinStatus | ElectronIpcError>;

  // Settings
  getSettings: () => Promise<Record<string, string | null> | ElectronIpcError>;
  setSetting: (key: string, value: string) => Promise<ElectronActionResult | ElectronIpcError>;
  // Effective-theme push (gh-513): renderer resolves the user's theme_mode
  // and tells main so the native titleBarOverlay can follow.
  setThemeEffective: (isDark: boolean) => Promise<ElectronActionResult | ElectronIpcError>;

  // KDS
  getKdsInfo: () => Promise<KdsInfo | ElectronIpcError>;
  openKdsWindow: () => Promise<void | ElectronIpcError>;

  // App info
  getAppInfo: () => Promise<ElectronAppInfo | ElectronIpcError>;
  openSupportLink?: (url: string) => Promise<ElectronActionResult | ElectronIpcError>;
  openReviewLink?: (
    destination: 'mas' | 'msstore' | 'github',
  ) => Promise<ElectronActionResult | ElectronIpcError>;
  // Tail of the current session's log file, for attaching to support tickets.
  getLogTail: () => Promise<{ text: string; truncated: boolean } | ElectronIpcError>;

  // Reports caught renderer errors to anonymous telemetry via main process.
  reportRendererError?: (report: {
    message?: string;
    stack?: string;
    digest?: string;
    route?: string;
  }) => Promise<ElectronActionResult & { correlationId?: string }>;

  getPostHogBootstrap?: () => Promise<
    | { enabled: false }
    | {
        enabled: true;
        distinctId: string;
        identified: boolean;
        token: string;
        host: string;
        telemetryEnabled: boolean;
        accountLinked: boolean;
        diagnosticsEnabled: boolean;
        superProperties: Record<string, string>;
      }
  >;

  // Printers. Writing one goes through the permission-gated HTTP route.
  getPrinters: () => Promise<ElectronPrinter[] | ElectronIpcError>;
  /** Renders print HTML to a PDF file the user picks in a native save dialog. */
  saveHtmlAsPdf?: (request: {
    html: string;
    defaultFileName?: string;
    pageSize?: 'A4' | 'Letter';
  }) => Promise<{
    success: boolean;
    path?: string;
    canceled?: boolean;
    error?: string;
  }>;
  rasterizePrintDocument: (request: unknown) => Promise<{
    ok: boolean;
    data?: Uint8Array;
    rasterSelected?: boolean;
    rasterFailed?: boolean;
    warnings?: Array<{ field: string; text: string; message: string; kind?: string }>;
    error?: string;
  }>;
  rasterizeKotDocument: (request: unknown) => Promise<{
    ok: boolean;
    data?: Uint8Array;
    rasterSelected?: boolean;
    rasterFailed?: boolean;
    warnings?: Array<{ field: string; text: string; message: string; kind?: string }>;
    error?: string;
  }>;

  // Status
  getStatus: () => Promise<ElectronStatus>;
  openWhatsAppShare: (url: string) => Promise<ElectronActionResult | ElectronIpcError>;
  // Reports renderer readiness to main with epoch validation.
  windowReady: (payload: { epoch: number }) => Promise<ElectronActionResult | ElectronIpcError>;

  // Updates
  onUpdateStatus: (callback: (status: UpdateStatus) => void) => () => void;
  getUpdateStatus: () => Promise<{
    status: UpdateStatus['status'];
    version?: string;
    percent?: number;
    reason?: UpdateFailureReason;
    error?: string;
    info: { version: string };
  }>;
  /** Persisted beta opt-in (#463); returns true if subscribed to the beta feed. */
  getBetaChannel: () => Promise<boolean>;
  /** Change the beta channel opt-in; refused while an update is staged or in flight. */
  setBetaChannel: (enabled: boolean) => Promise<ElectronActionResult>;
  checkForUpdates: () => Promise<void>;
  /** Start downloading an available update; refused unless one is waiting. */
  downloadUpdate: () => Promise<ElectronActionResult>;
  /** Persisted preference for the automatic startup update check (default on). */
  getAutoUpdateCheck: () => Promise<boolean>;
  setAutoUpdateCheck: (enabled: boolean) => Promise<ElectronActionResult>;
  // #463: the main process authorizes the manager/owner PIN before quitting
  // to install; a denied request resolves with success:false instead of restarting.
  restartAndInstall: (pin?: string) => Promise<ElectronActionResult>;

  // Platform
  platform: string;
}

export interface ElectronIpcError {
  error: string;
}

export interface ElectronActionResult {
  success: boolean;
  error?: string;
}

/** A top-level application-menu label rendered in the Windows/Linux title bar. */
export interface ApplicationMenuEntry {
  key: string;
  label: string;
}

export interface ElectronDbSafeFixesResult {
  applied: string[];
  skipped: string[];
  errors: { id: string; error: string }[];
}

export interface ElectronMasterPinStatus {
  available: boolean;
  isSet: boolean;
}

export interface ElectronAppInfo {
  version: string;
  name: string;
  electron: string;
  node: string;
  platform: string;
  isStoreBuild: boolean;
  distributionChannel?: 'mas' | 'msstore' | 'snap' | 'flatpak' | 'appimage' | 'direct';
}

export interface ElectronStatus {
  server: string;
  kdsServer: string;
  serverApp: string;
  memory: { heapUsed: number; heapTotal: number; rss: number };
  uptime: number;
  port: number;
  kdsPort?: number;
  serverAppPort?: number;
  kdsClients?: number;
  serverAppClients?: number;
  /** How main supplies window caption controls. */
  titleBarMode?: TitleBarMode;
  /** Current readiness epoch of the loaded document. */
  titleBarEpoch?: number;
  /** Opaque document-scoped readiness nonce, paired with titleBarEpoch. */
  titleBarDocumentNonce?: string;
  /** Effective palette main last applied to the overlay. */
  effectiveTheme?: 'light' | 'dark';
}

export type TitleBarMode = 'native-overlay' | 'html-fallback';

export type WindowControlAction = 'minimize' | 'toggle-maximize' | 'close';

export interface KdsInfo {
  url: string;
  wsUrl: string;
  localIP: string;
  port: number;
}

export type PrinterConnectionType = 'network' | 'usb' | 'webusb';

/** Raw printer row returned by the legacy Electron IPC settings path. */
export interface ElectronPrinter {
  id: string;
  name: string;
  connection_type: PrinterConnectionType;
  ip_address: string | null;
  port: number | null;
  is_default: number;
  paper_width: string | null;
  profile_id?: string | null;
  configured_profile_id?: string | null;
  created_at: string;
  updated_at: string;
}

export type HealthFindingRisk = 'safe' | 'manual_review';

export interface HealthFinding {
  id: string;
  table: string;
  column?: string;
  index?: string;
  kind: string;
  risk: HealthFindingRisk;
  autoApplicable: boolean;
  description: string;
  suggestedDdl?: string;
  currentState?: string;
  idealState?: string;
}

export interface HealthCheckReport {
  generatedAt: string;
  liveSchemaVersion: number;
  idealSchemaVersion: number;
  findings: HealthFinding[];
  summary: { safeCount: number; manualReviewCount: number };
}

/** Why an update check or download failed, when the main process knows. */
export type UpdateFailureReason = 'manifest-missing' | 'download-failed' | 'unknown';

export interface UpdateStatus {
  // #467 honest state model — mirrors main/update-state.ts.
  status:
    | 'not-checked-yet'
    | 'checking'
    | 'up-to-date'
    | 'available'
    | 'downloading'
    | 'ready-to-install'
    | 'check-failed'
    | 'offline'
    | 'store-managed'
    | 'linux-managed'
    | 'dev-mode';
  version?: string;
  releaseDate?: string;
  releaseNotes?: unknown;
  percent?: number;
  reason?: UpdateFailureReason;
  error?: string;
}

declare global {
  interface Window {
    electronAPI?: ElectronAPI;
  }
}

export {};
