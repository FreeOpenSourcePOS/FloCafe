/**
 * Read-only probe evaluators for each Store Doctor check group.
 *
 * Every function in this module is strictly read-only: no SQLite writes,
 * no OAuth token refreshes, no outbound internet requests, and no PII/secrets.
 */

import type Database from 'better-sqlite3';
import { parseDbTimestamp } from '../db';
import { isLocalBackupDue, parseLocalBackupTime } from './local-backup';
import type { HealthCheckReport } from './schema-health';
import type { CashSessionRow } from './shift-session-gate';
import type { SecureNetworkStatus } from '../security/lan-tls/secure-network';
import type { getStatus as getWhatsAppStatus } from './whatsapp';
import type { connectStatus } from './connect/service';
import type { PrinterRow, PrinterStatusBody } from '../routes/printer-diagnostics';
import {
  STORE_DOCTOR_ACTION_PERMISSIONS,
  type StoreDoctorCheck,
  type StoreDoctorServiceStatus,
  type StoreDoctorStatus,
} from '../../shared/store-doctor';

const LOW_DISK_FAIL_BYTES = 250 * 1024 * 1024;
const LOW_DISK_WARN_BYTES = 1024 * 1024 * 1024;
const STALE_SHIFT_MS = 24 * 60 * 60 * 1000;
const QUICK_CHECK_TTL_MS = 5 * 60 * 1000;

let quickCheckCache: { db: Database.Database; ok: boolean; checkedAt: number } | null = null;

/** Clears the cached `PRAGMA quick_check(1)` verdict (call after repairs or restores). */
export function invalidateQuickCheckCache(): void {
  quickCheckCache = null;
}

function runCachedQuickCheck(db: Database.Database, nowMs: number): boolean {
  if (
    quickCheckCache &&
    quickCheckCache.db === db &&
    nowMs >= quickCheckCache.checkedAt &&
    nowMs - quickCheckCache.checkedAt < QUICK_CHECK_TTL_MS
  ) {
    return quickCheckCache.ok;
  }
  const qc = db.pragma('quick_check(1)') as Array<{ quick_check?: string }>;
  const ok = qc.length > 0 && qc.every((row) => row.quick_check === 'ok');
  quickCheckCache = { db, ok, checkedAt: nowMs };
  return ok;
}

export interface PrinterDbRow extends PrinterRow {
  is_default: number;
  paper_width?: string | null;
  profile_id?: string | null;
  character_encoding?: string | null;
  cut_mode?: string | null;
  cash_drawer_pulse_enabled?: number | null;
}

export interface DiskSpaceInfo {
  freeBytes: number;
  totalBytes: number;
}

export interface DropboxReadiness {
  configured: boolean;
  secureStorageAvailable: boolean;
  connected: boolean;
}

export interface StoreDoctorProbeDeps {
  now: () => number;
  getDb: () => Database.Database;
  getDbPath: () => string;
  isOfflineMode: () => boolean;
  isApiRunning: () => boolean;
  isKdsEnabled: () => boolean;
  isKdsRunning: () => boolean;
  isServerAppEnabled: () => boolean;
  isServerAppRunning: () => boolean;
  getApiPort: () => number;
  getKdsPort: () => number;
  getServerAppPort: () => number;
  getApiHttpsPort: () => number | null;
  getKdsHttpsPort: () => number | null;
  getServerAppHttpsPort: () => number | null;
  getKdsClientCount: () => number;
  getServerAppClientCount: () => number;
  getLanIps: () => string[];
  getSecureNetworkStatus: () => {
    status: SecureNetworkStatus;
    certifiedLanIps: string[];
  } | null;
  getPrinterStatus: (printer: PrinterRow, signal?: AbortSignal) => Promise<PrinterStatusBody>;
  runSchemaHealth: () => HealthCheckReport;
  getDiskSpace: (targetPath: string) => DiskSpaceInfo | null;
  isLocalBackupEnabled: () => boolean;
  getLastLocalBackupAt?: () => string | null;
  listLocalBackups: () => string[];
  getDropboxReadiness?: (settings: Record<string, string>) => DropboxReadiness;
  listOpenCashSessions: (db: Database.Database) => CashSessionRow[];
  getWhatsAppStatus: () => ReturnType<typeof getWhatsAppStatus>;
  getConnectStatus: () => ReturnType<typeof connectStatus>;
}

export const RUNTIME_SETTINGS_KEYS = [
  'cloud_sync_enabled',
  'cloud_reports_enabled',
  'cloud_services_disabled_by_user',
  'cloud_registration_status',
  'cloud_connected',
  'cloud_last_error',
  'cloud_deletion_status',
  'google_drive_last_backup_status',
  'google_drive_last_error_code',
  'dropbox_enabled',
  'dropbox_account_id',
  'dropbox_last_backup_status',
  'dropbox_last_error_code',
  'dropbox_consecutive_failures',
  'cash_drawer_pulse_enabled',
] as const;

export function readSettingsMap(
  db: Database.Database,
  keys: readonly string[],
): Record<string, string> {
  if (keys.length === 0) return {};
  try {
    const placeholders = keys.map(() => '?').join(', ');
    const rows = db
      .prepare(`SELECT key, value FROM settings WHERE key IN (${placeholders})`)
      .all(...keys) as Array<{ key: string; value: string | null }>;
    const out: Record<string, string> = {};
    for (const row of rows) {
      if (row.value !== null && row.value !== undefined) out[row.key] = String(row.value);
    }
    return out;
  } catch {
    return {};
  }
}

function formatSize(bytes: number): string {
  const gb = bytes / (1024 * 1024 * 1024);
  if (gb >= 1) return `${gb.toFixed(1)} GB`;
  return `${Math.max(0, Math.round(bytes / (1024 * 1024)))} MB`;
}

export function buildServicesList(d: StoreDoctorProbeDeps): StoreDoctorServiceStatus[] {
  const kdsEnabled = d.isKdsEnabled();
  const serverAppEnabled = d.isServerAppEnabled();
  return [
    {
      id: 'api',
      running: d.isApiRunning(),
      enabled: true,
      port: d.getApiPort(),
      httpsPort: d.getApiHttpsPort(),
      connectedClients: null,
    },
    {
      id: 'kds',
      running: d.isKdsRunning(),
      enabled: kdsEnabled,
      port: d.getKdsPort(),
      httpsPort: d.getKdsHttpsPort(),
      connectedClients: kdsEnabled ? d.getKdsClientCount() : 0,
    },
    {
      id: 'server_app',
      running: d.isServerAppRunning(),
      enabled: serverAppEnabled,
      port: d.getServerAppPort(),
      httpsPort: d.getServerAppHttpsPort(),
      connectedClients: serverAppEnabled ? d.getServerAppClientCount() : 0,
    },
  ];
}

export function evaluateBackupState(
  d: StoreDoctorProbeDeps,
  settings: Record<string, string>,
  offlineMode: boolean,
) {
  const localEnabled = d.isLocalBackupEnabled();
  const backups = d.listLocalBackups();
  const newestTime = backups[0] ? parseLocalBackupTime(backups[0]) : null;
  const lastLocalAt =
    newestTime !== null ? new Date(newestTime).toISOString() : (d.getLastLocalBackupAt?.() ?? null);
  const overdue = localEnabled && isLocalBackupDue(backups[0], d.now());

  const driveCancelled = settings.google_drive_last_error_code === 'cancelled';
  const driveLastError =
    (!driveCancelled && settings.google_drive_last_backup_status === 'error') ||
    settings.google_drive_last_error_code === 'reauth_required';
  const dropboxEnabled = settings.dropbox_enabled === 'true';
  const dropboxFailures = Math.max(0, Number(settings.dropbox_consecutive_failures) || 0);
  const dropboxCancelled = settings.dropbox_last_error_code === 'cancelled';
  const dropboxFailed =
    dropboxEnabled &&
    (dropboxFailures >= 3 ||
      (!dropboxCancelled && settings.dropbox_last_backup_status === 'error') ||
      settings.dropbox_last_error_code === 'reauth_required');
  const dropboxReadiness =
    dropboxEnabled && !offlineMode && d.getDropboxReadiness
      ? d.getDropboxReadiness(settings)
      : null;
  const dropboxUnavailable = Boolean(
    dropboxReadiness &&
    (!dropboxReadiness.configured ||
      !dropboxReadiness.secureStorageAvailable ||
      !dropboxReadiness.connected),
  );
  const cloudBackupFailed = !offlineMode && (driveLastError || dropboxFailed);

  return {
    localEnabled,
    lastLocalAt,
    backupCount: backups.length,
    overdue,
    cloudBackupFailed,
    dropboxUnavailable,
    dropboxFailures,
  };
}

export function worstStatus(statuses: readonly StoreDoctorStatus[]): StoreDoctorStatus {
  if (statuses.includes('fail')) return 'fail';
  if (statuses.includes('warn')) return 'warn';
  return 'pass';
}

export function buildRuntimeChecks(services: StoreDoctorServiceStatus[]): StoreDoctorCheck[] {
  const [apiSvc, kdsSvc, serverAppSvc] = services;
  return [
    {
      id: 'runtime.api',
      group: 'runtime',
      status: apiSvc.running ? 'pass' : 'fail',
      title: 'Core POS API',
      titleKey: 'checkTitleApi',
      summary: apiSvc.running
        ? `API server is listening on port ${apiSvc.port}.`
        : `API server is not running on port ${apiSvc.port}.`,
      summaryKey: apiSvc.running ? 'summaryApiRunning' : 'summaryApiStopped',
      summaryParams: { port: apiSvc.port },
      detail: apiSvc.httpsPort ? `HTTPS front active on port ${apiSvc.httpsPort}.` : undefined,
      detailKey: apiSvc.httpsPort ? 'detailHttpsPort' : undefined,
      detailParams: apiSvc.httpsPort ? { port: apiSvc.httpsPort } : undefined,
    },
    {
      id: 'runtime.kds',
      group: 'runtime',
      status: !kdsSvc.enabled ? 'pass' : kdsSvc.running ? 'pass' : 'fail',
      title: 'Kitchen Display (KDS)',
      titleKey: 'checkTitleKds',
      summary: !kdsSvc.enabled
        ? 'KDS service is disabled in settings.'
        : kdsSvc.running
          ? `KDS server is running on port ${kdsSvc.port} (${kdsSvc.connectedClients ?? 0} connected).`
          : `KDS is enabled but not listening on port ${kdsSvc.port}.`,
      summaryKey: !kdsSvc.enabled
        ? 'summaryKdsDisabled'
        : kdsSvc.running
          ? 'summaryKdsRunning'
          : 'summaryKdsStopped',
      summaryParams: !kdsSvc.enabled
        ? undefined
        : kdsSvc.running
          ? { port: kdsSvc.port, count: kdsSvc.connectedClients ?? 0 }
          : { port: kdsSvc.port },
      remediation:
        kdsSvc.enabled && !kdsSvc.running
          ? {
              id: 'open_kds_settings',
              label: 'Open KDS settings',
              labelKey: 'remediateOpenKds',
              kind: 'navigate',
              target: '/settings?tab=kds',
              permission: 'settings.manage',
            }
          : undefined,
    },
    {
      id: 'runtime.server_app',
      group: 'runtime',
      status: !serverAppSvc.enabled ? 'pass' : serverAppSvc.running ? 'pass' : 'fail',
      title: 'Server App companion',
      titleKey: 'checkTitleServerApp',
      summary: !serverAppSvc.enabled
        ? 'Server App companion service is disabled.'
        : serverAppSvc.running
          ? `Server App is running on port ${serverAppSvc.port} (${serverAppSvc.connectedClients ?? 0} active).`
          : `Server App is enabled but not listening on port ${serverAppSvc.port}.`,
      summaryKey: !serverAppSvc.enabled
        ? 'summaryServerAppDisabled'
        : serverAppSvc.running
          ? 'summaryServerAppRunning'
          : 'summaryServerAppStopped',
      summaryParams: !serverAppSvc.enabled
        ? undefined
        : serverAppSvc.running
          ? { port: serverAppSvc.port, count: serverAppSvc.connectedClients ?? 0 }
          : { port: serverAppSvc.port },
      remediation:
        serverAppSvc.enabled && !serverAppSvc.running
          ? {
              id: 'open_server_app_settings',
              label: 'Open Server App settings',
              labelKey: 'remediateOpenServerApp',
              kind: 'navigate',
              target: '/settings?tab=server-app',
              permission: 'settings.manage',
            }
          : undefined,
    },
  ];
}

export async function buildPrinterChecks(
  d: StoreDoctorProbeDeps,
  db: Database.Database,
  settings: Record<string, string>,
  signal?: AbortSignal,
): Promise<StoreDoctorCheck[]> {
  const checks: StoreDoctorCheck[] = [];
  const defaultPrinter = (() => {
    try {
      return db
        .prepare(
          'SELECT id, name, connection_type, ip_address, port, is_default, paper_width, cash_drawer_pulse_enabled FROM printers WHERE is_default = 1 LIMIT 1',
        )
        .get() as PrinterDbRow | undefined;
    } catch {
      return undefined;
    }
  })();

  if (!defaultPrinter) {
    checks.push({
      id: 'printers.default',
      group: 'printers',
      status: 'warn',
      title: 'Receipt printer',
      titleKey: 'checkTitlePrinter',
      summary: 'No default receipt printer is configured.',
      summaryKey: 'summaryPrinterNone',
      remediation: {
        id: 'open_printer_setup',
        label: 'Open Printer Setup',
        labelKey: 'remediateOpenPrinters',
        kind: 'navigate',
        target: '/settings?tab=receipts-printers',
        permission: 'printers.manage',
      },
    });
  } else {
    let probe: PrinterStatusBody | null = null;
    try {
      probe = await d.getPrinterStatus(defaultPrinter, signal);
    } catch {
      probe = null;
    }

    if (defaultPrinter.connection_type === 'network' && !defaultPrinter.ip_address) {
      checks.push({
        id: 'printers.default',
        group: 'printers',
        status: 'fail',
        title: 'Receipt printer',
        titleKey: 'checkTitlePrinter',
        summary: 'Default network receipt printer is missing its IP address.',
        summaryKey: 'summaryPrinterMissingIp',
        remediation: {
          id: 'open_printer_setup',
          label: 'Open Printer Setup',
          labelKey: 'remediateOpenPrinters',
          kind: 'navigate',
          target: '/settings?tab=receipts-printers',
          permission: 'printers.manage',
        },
      });
    } else if (!probe) {
      checks.push({
        id: 'printers.default',
        group: 'printers',
        status: 'warn',
        title: 'Receipt printer',
        titleKey: 'checkTitlePrinter',
        summary: 'Could not check the default receipt printer right now.',
        summaryKey: 'summaryPrinterProbeFailed',
        remediation: {
          id: 'send_test_print',
          label: 'Send test print',
          labelKey: 'remediateSendTestPrint',
          kind: 'action',
          permission: STORE_DOCTOR_ACTION_PERMISSIONS.send_test_print,
        },
      });
    } else if (probe.cause === null && defaultPrinter.connection_type === 'webusb') {
      // Backend cannot verify browser-owned WebUSB attachment; renderer overlays live readiness.
      checks.push({
        id: 'printers.default',
        group: 'printers',
        status: 'warn',
        title: 'Receipt printer',
        titleKey: 'checkTitlePrinter',
        summary:
          'Default receipt printer uses browser WebUSB and has not been verified on this terminal.',
        summaryKey: 'summaryPrinterWebusbUnverified',
        remediation: {
          id: 'send_test_print',
          label: 'Send test print',
          labelKey: 'remediateSendTestPrint',
          kind: 'action',
          permission: STORE_DOCTOR_ACTION_PERMISSIONS.send_test_print,
        },
      });
    } else if (probe.cause === null) {
      checks.push({
        id: 'printers.default',
        group: 'printers',
        status: 'pass',
        title: 'Receipt printer',
        titleKey: 'checkTitlePrinter',
        summary: `Default receipt printer (${defaultPrinter.connection_type}) is reachable.`,
        summaryKey: 'summaryPrinterReachable',
        summaryParams: { type: defaultPrinter.connection_type },
        remediation: {
          id: 'send_test_print',
          label: 'Send test print',
          labelKey: 'remediateSendTestPrint',
          kind: 'action',
          permission: STORE_DOCTOR_ACTION_PERMISSIONS.send_test_print,
        },
      });
    } else {
      const causeLabel = probe.cause.replace(/_/g, ' ');
      checks.push({
        id: 'printers.default',
        group: 'printers',
        status: 'fail',
        title: 'Receipt printer',
        titleKey: 'checkTitlePrinter',
        summary: `Default receipt printer needs attention (${causeLabel}).`,
        summaryKey: 'summaryPrinterFault',
        summaryParams: { cause: causeLabel },
        remediation: {
          id: 'open_printer_setup',
          label: 'Open Printer Setup',
          labelKey: 'remediateOpenPrinters',
          kind: 'navigate',
          target: '/settings?tab=receipts-printers',
          permission: 'printers.manage',
        },
      });
    }
  }

  const cashDrawerEnabled =
    settings.cash_drawer_pulse_enabled === 'true'
      ? true
      : settings.cash_drawer_pulse_enabled === 'false'
        ? false
        : Boolean(defaultPrinter?.cash_drawer_pulse_enabled);
  checks.push({
    id: 'printers.cash_drawer',
    group: 'printers',
    status: cashDrawerEnabled && !defaultPrinter ? 'warn' : 'pass',
    title: 'Cash drawer',
    titleKey: 'checkTitleCashDrawer',
    summary: !cashDrawerEnabled
      ? 'Cash drawer kick pulse is not enabled.'
      : defaultPrinter
        ? 'Cash drawer kick is configured on the default receipt printer.'
        : 'Cash drawer kick is enabled, but no default printer is assigned.',
    summaryKey: !cashDrawerEnabled
      ? 'summaryCashDrawerDisabled'
      : defaultPrinter
        ? 'summaryCashDrawerReady'
        : 'summaryCashDrawerNoPrinter',
    remediation:
      cashDrawerEnabled && !defaultPrinter
        ? {
            id: 'open_printer_setup',
            label: 'Open Printer Setup',
            labelKey: 'remediateOpenPrinters',
            kind: 'navigate',
            target: '/settings?tab=receipts-printers',
            permission: 'printers.manage',
          }
        : undefined,
  });

  return checks;
}

export function buildDatabaseChecks(
  d: StoreDoctorProbeDeps,
  db: Database.Database,
  backup: ReturnType<typeof evaluateBackupState>,
): StoreDoctorCheck[] {
  const checks: StoreDoctorCheck[] = [];

  let integrityOk = false;
  let schemaReport: HealthCheckReport | null = null;
  try {
    integrityOk = runCachedQuickCheck(db, d.now());
    schemaReport = d.runSchemaHealth();
  } catch {
    integrityOk = false;
  }

  if (!integrityOk) {
    checks.push({
      id: 'database.integrity',
      group: 'database',
      status: 'fail',
      title: 'SQLite integrity & schema',
      titleKey: 'checkTitleDbIntegrity',
      summary: 'SQLite integrity check reported an issue.',
      summaryKey: 'summaryDbIntegrityFail',
      remediation: {
        id: 'open_database_settings',
        label: 'Open Database settings',
        labelKey: 'remediateOpenDatabase',
        kind: 'navigate',
        target: '/settings?tab=data',
        permission: 'database.manage',
      },
    });
  } else if (schemaReport && schemaReport.summary.safeCount > 0) {
    checks.push({
      id: 'database.integrity',
      group: 'database',
      status: 'warn',
      title: 'SQLite integrity & schema',
      titleKey: 'checkTitleDbIntegrity',
      summary: `${schemaReport.summary.safeCount} safe database schema fix(es) available.`,
      summaryKey: 'summaryDbSafeFixes',
      summaryParams: { count: schemaReport.summary.safeCount },
      detail: `Live schema v${schemaReport.liveSchemaVersion} / expected v${schemaReport.idealSchemaVersion}.`,
      detailKey: 'detailDbSchemaVersions',
      detailParams: {
        live: schemaReport.liveSchemaVersion,
        ideal: schemaReport.idealSchemaVersion,
      },
      remediation: {
        id: 'apply_safe_db_fixes',
        label: 'Apply safe DB fixes',
        labelKey: 'remediateApplySafeDbFixes',
        kind: 'action',
        permission: STORE_DOCTOR_ACTION_PERMISSIONS.apply_safe_db_fixes,
      },
    });
  } else if (schemaReport && schemaReport.summary.manualReviewCount > 0) {
    checks.push({
      id: 'database.integrity',
      group: 'database',
      status: 'warn',
      title: 'SQLite integrity & schema',
      titleKey: 'checkTitleDbIntegrity',
      summary: `${schemaReport.summary.manualReviewCount} database schema difference(s) need manual review.`,
      summaryKey: 'summaryDbManualReview',
      summaryParams: { count: schemaReport.summary.manualReviewCount },
      remediation: {
        id: 'open_database_settings',
        label: 'Open Database settings',
        labelKey: 'remediateOpenDatabase',
        kind: 'navigate',
        target: '/settings?tab=data&action=health-check',
        permission: 'database.manage',
      },
    });
  } else {
    checks.push({
      id: 'database.integrity',
      group: 'database',
      status: 'pass',
      title: 'SQLite integrity & schema',
      titleKey: 'checkTitleDbIntegrity',
      summary: schemaReport
        ? `Database integrity OK (schema v${schemaReport.liveSchemaVersion}).`
        : 'Database integrity OK.',
      summaryKey: schemaReport ? 'summaryDbOkVersion' : 'summaryDbOk',
      summaryParams: schemaReport ? { version: schemaReport.liveSchemaVersion } : undefined,
    });
  }

  const dbPath = d.getDbPath();
  const isInMemoryDb = !dbPath || dbPath === ':memory:';
  const disk = isInMemoryDb ? null : d.getDiskSpace(dbPath);
  if (isInMemoryDb) {
    checks.push({
      id: 'database.disk_space',
      group: 'database',
      status: 'pass',
      title: 'Disk space',
      titleKey: 'checkTitleDiskSpace',
      summary: 'Free disk space check is not applicable for this storage mode.',
      summaryKey: 'summaryDiskNotApplicable',
    });
  } else if (!disk) {
    checks.push({
      id: 'database.disk_space',
      group: 'database',
      status: 'warn',
      title: 'Disk space',
      titleKey: 'checkTitleDiskSpace',
      summary: 'Could not read free disk space for the database volume.',
      summaryKey: 'summaryDiskUnreadable',
      remediation: {
        id: 'open_database_settings',
        label: 'Open Database settings',
        labelKey: 'remediateOpenDatabase',
        kind: 'navigate',
        target: '/settings?tab=data',
        permission: 'database.manage',
      },
    });
  } else if (disk.freeBytes < LOW_DISK_FAIL_BYTES) {
    const free = formatSize(disk.freeBytes);
    checks.push({
      id: 'database.disk_space',
      group: 'database',
      status: 'fail',
      title: 'Disk space',
      titleKey: 'checkTitleDiskSpace',
      summary: `Critically low disk space: ${free} remaining.`,
      summaryKey: 'summaryDiskCritical',
      summaryParams: { free },
      remediation: {
        id: 'open_database_settings',
        label: 'Open Database settings',
        labelKey: 'remediateOpenDatabase',
        kind: 'navigate',
        target: '/settings?tab=data',
        permission: 'database.manage',
      },
    });
  } else if (disk.freeBytes < LOW_DISK_WARN_BYTES) {
    const free = formatSize(disk.freeBytes);
    checks.push({
      id: 'database.disk_space',
      group: 'database',
      status: 'warn',
      title: 'Disk space',
      titleKey: 'checkTitleDiskSpace',
      summary: `Low disk space: ${free} remaining.`,
      summaryKey: 'summaryDiskLow',
      summaryParams: { free },
      remediation: {
        id: 'open_database_settings',
        label: 'Open Database settings',
        labelKey: 'remediateOpenDatabase',
        kind: 'navigate',
        target: '/settings?tab=data',
        permission: 'database.manage',
      },
    });
  } else {
    const free = formatSize(disk.freeBytes);
    checks.push({
      id: 'database.disk_space',
      group: 'database',
      status: 'pass',
      title: 'Disk space',
      titleKey: 'checkTitleDiskSpace',
      summary: `${free} free on the database volume.`,
      summaryKey: 'summaryDiskOk',
      summaryParams: { free },
    });
  }

  if (backup.cloudBackupFailed) {
    checks.push({
      id: 'database.backups',
      group: 'database',
      status: 'fail',
      title: 'Backups',
      titleKey: 'checkTitleBackups',
      summary:
        'A configured cloud backup failed recently - create a local backup or review backup settings.',
      summaryKey: 'summaryBackupCloudFailed',
      detail: backup.lastLocalAt
        ? `Last local backup: ${backup.lastLocalAt}`
        : 'No local backup recorded yet.',
      detailKey: backup.lastLocalAt ? 'detailLastLocalBackup' : 'detailNoLocalBackup',
      detailParams: backup.lastLocalAt ? { timestamp: backup.lastLocalAt } : undefined,
      remediation: {
        id: 'create_local_backup',
        label: 'Create local backup now',
        labelKey: 'remediateCreateBackup',
        kind: 'action',
        permission: STORE_DOCTOR_ACTION_PERMISSIONS.create_local_backup,
      },
    });
  } else if (backup.dropboxUnavailable) {
    checks.push({
      id: 'database.backups',
      group: 'database',
      status: 'warn',
      title: 'Backups',
      titleKey: 'checkTitleBackups',
      summary:
        'Dropbox backup is enabled but not ready - reconnect Dropbox or create a local backup.',
      summaryKey: 'summaryBackupDropboxUnavailable',
      detail: backup.lastLocalAt ? `Last local backup: ${backup.lastLocalAt}` : undefined,
      detailKey: backup.lastLocalAt ? 'detailLastLocalBackup' : undefined,
      detailParams: backup.lastLocalAt ? { timestamp: backup.lastLocalAt } : undefined,
      remediation: {
        id: 'open_database_settings',
        label: 'Open Database settings',
        labelKey: 'remediateOpenDatabase',
        kind: 'navigate',
        target: '/settings?tab=data',
        permission: 'database.manage',
      },
    });
  } else if (!backup.localEnabled) {
    checks.push({
      id: 'database.backups',
      group: 'database',
      status: 'warn',
      title: 'Backups',
      titleKey: 'checkTitleBackups',
      summary: 'Automatic local backups are turned off.',
      summaryKey: 'summaryBackupLocalDisabled',
      remediation: {
        id: 'create_local_backup',
        label: 'Create local backup now',
        labelKey: 'remediateCreateBackup',
        kind: 'action',
        permission: STORE_DOCTOR_ACTION_PERMISSIONS.create_local_backup,
      },
    });
  } else if (backup.overdue) {
    checks.push({
      id: 'database.backups',
      group: 'database',
      status: 'warn',
      title: 'Backups',
      titleKey: 'checkTitleBackups',
      summary: backup.lastLocalAt
        ? 'Last local backup is older than 24 hours.'
        : 'No local backup has been created yet.',
      summaryKey: backup.lastLocalAt ? 'summaryBackupOverdue' : 'summaryBackupNone',
      detail: backup.lastLocalAt ? `Last local backup: ${backup.lastLocalAt}` : undefined,
      detailKey: backup.lastLocalAt ? 'detailLastLocalBackup' : undefined,
      detailParams: backup.lastLocalAt ? { timestamp: backup.lastLocalAt } : undefined,
      remediation: {
        id: 'create_local_backup',
        label: 'Create local backup now',
        labelKey: 'remediateCreateBackup',
        kind: 'action',
        permission: STORE_DOCTOR_ACTION_PERMISSIONS.create_local_backup,
      },
    });
  } else {
    checks.push({
      id: 'database.backups',
      group: 'database',
      status: 'pass',
      title: 'Backups',
      titleKey: 'checkTitleBackups',
      summary: 'Local automatic backups are current.',
      summaryKey: 'summaryBackupCurrent',
      detail: backup.lastLocalAt ? `Last local backup: ${backup.lastLocalAt}` : undefined,
      detailKey: backup.lastLocalAt ? 'detailLastLocalBackup' : undefined,
      detailParams: backup.lastLocalAt ? { timestamp: backup.lastLocalAt } : undefined,
    });
  }

  const openSessions = (() => {
    try {
      return d.listOpenCashSessions(db);
    } catch {
      return [];
    }
  })();
  if (openSessions.length === 0) {
    checks.push({
      id: 'database.cash_shift',
      group: 'database',
      status: 'warn',
      title: 'Cash shift',
      titleKey: 'checkTitleCashShift',
      summary: 'No cash shift is open yet. Open a shift before accepting cash payments.',
      summaryKey: 'summaryShiftNone',
      remediation: {
        id: 'open_dashboard_shift',
        label: 'Open Dashboard',
        labelKey: 'remediateOpenDashboard',
        kind: 'navigate',
        target: '/dashboard',
        permission: 'dashboard.view',
      },
    });
  } else {
    const oldestOpenedMs = Math.min(
      ...openSessions
        .map((s) => parseDbTimestamp(s.opened_at).getTime())
        .filter((ms) => Number.isFinite(ms)),
    );
    const stale = Number.isFinite(oldestOpenedMs) && d.now() - oldestOpenedMs > STALE_SHIFT_MS;
    checks.push({
      id: 'database.cash_shift',
      group: 'database',
      status: stale ? 'warn' : 'pass',
      title: 'Cash shift',
      titleKey: 'checkTitleCashShift',
      summary: stale
        ? 'An open cash shift has been active for more than 24 hours.'
        : openSessions.length === 1
          ? 'Cash shift is open and ready for service.'
          : `${openSessions.length} cash shifts are currently open.`,
      summaryKey: stale
        ? 'summaryShiftStale'
        : openSessions.length === 1
          ? 'summaryShiftOpenSingle'
          : 'summaryShiftOpenMulti',
      summaryParams: !stale && openSessions.length > 1 ? { count: openSessions.length } : undefined,
      remediation: stale
        ? {
            id: 'open_dashboard_shift',
            label: 'Review shift on Dashboard',
            labelKey: 'remediateReviewShift',
            kind: 'navigate',
            target: '/dashboard',
            permission: 'dashboard.view',
          }
        : undefined,
    });
  }

  return checks;
}
