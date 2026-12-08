/**
 * Read-only probe evaluators for each Store Doctor check group.
 *
 * Every function in this module is strictly read-only: no SQLite writes,
 * no OAuth token refreshes, no outbound internet requests, and no PII/secrets.
 */

import type Database from 'better-sqlite3';
import { parseDbTimestamp } from '../db';
import { isLocalBackupDue } from './local-backup';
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
  getLastLocalBackupAt: () => string | null;
  listLocalBackups: () => string[];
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

function sameStringSet(a: string[], b: string[]): boolean {
  const sa = [...new Set(a)].sort();
  const sb = [...new Set(b)].sort();
  return sa.length === sb.length && sa.every((v, i) => v === sb[i]);
}

export function worstStatus(statuses: readonly StoreDoctorStatus[]): StoreDoctorStatus {
  if (statuses.includes('fail')) return 'fail';
  if (statuses.includes('warn')) return 'warn';
  return 'pass';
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
  const lastLocalAt = d.getLastLocalBackupAt();
  const overdue = localEnabled && isLocalBackupDue(backups[0], d.now());

  const driveLastError =
    settings.google_drive_last_backup_status === 'error' ||
    settings.google_drive_last_error_code === 'reauth_required';
  const dropboxEnabled = settings.dropbox_enabled === 'true';
  const dropboxFailures = Math.max(0, Number(settings.dropbox_consecutive_failures) || 0);
  const dropboxFailed =
    dropboxEnabled &&
    (dropboxFailures >= 3 ||
      settings.dropbox_last_backup_status === 'error' ||
      settings.dropbox_last_error_code === 'reauth_required');
  const cloudBackupFailed = !offlineMode && (driveLastError || dropboxFailed);

  return {
    localEnabled,
    lastLocalAt,
    backupCount: backups.length,
    overdue,
    cloudBackupFailed,
    dropboxFailures,
  };
}

export function evaluateLanTlsState(d: StoreDoctorProbeDeps) {
  const secure = d.getSecureNetworkStatus();
  if (!secure) {
    return {
      available: false,
      enabled: false,
      ipChanged: false,
      needsAttention: false,
      severity: 'pass' as StoreDoctorStatus,
      status: null as SecureNetworkStatus | null,
      certifiedIps: [] as string[],
    };
  }
  const { status, certifiedLanIps } = secure;
  const activeLanIps = status.lan_ips;
  const ipDrifted =
    status.enabled &&
    (status.ip_change !== null ||
      (activeLanIps.length > 0 && !sameStringSet(activeLanIps, certifiedLanIps)));
  const certSevere =
    status.enabled &&
    (status.certificate.status === 'attention' || status.certificate.status === 'missing');
  const certExpiring = status.enabled && status.certificate.status === 'expiring';
  const serviceSevere =
    status.enabled &&
    (status.error_code === 'secure_storage_unavailable' ||
      status.state === 'unavailable' ||
      status.state === 'partial');
  const caRegenerated = status.enabled && status.ca_regenerated !== null;
  const severity: StoreDoctorStatus =
    certSevere || serviceSevere
      ? 'fail'
      : ipDrifted || certExpiring || caRegenerated
        ? 'warn'
        : 'pass';
  return {
    available: true,
    enabled: status.enabled,
    ipChanged: ipDrifted,
    needsAttention: severity !== 'pass',
    severity,
    status,
    certifiedIps: certifiedLanIps,
  };
}

export function buildRuntimeChecks(services: StoreDoctorServiceStatus[]): StoreDoctorCheck[] {
  const [apiSvc, kdsSvc, serverAppSvc] = services;
  return [
    {
      id: 'runtime.api',
      group: 'runtime',
      status: apiSvc.running ? 'pass' : 'fail',
      title: 'Core POS API',
      summary: apiSvc.running
        ? `API server is listening on port ${apiSvc.port}.`
        : `API server is not running on port ${apiSvc.port}.`,
      detail: apiSvc.httpsPort ? `HTTPS front active on port ${apiSvc.httpsPort}.` : undefined,
    },
    {
      id: 'runtime.kds',
      group: 'runtime',
      status: !kdsSvc.enabled ? 'pass' : kdsSvc.running ? 'pass' : 'fail',
      title: 'Kitchen Display (KDS)',
      summary: !kdsSvc.enabled
        ? 'KDS service is disabled in settings.'
        : kdsSvc.running
          ? `KDS server is running on port ${kdsSvc.port} (${kdsSvc.connectedClients ?? 0} connected).`
          : `KDS is enabled but not listening on port ${kdsSvc.port}.`,
      remediation:
        kdsSvc.enabled && !kdsSvc.running
          ? {
              id: 'open_kds_settings',
              label: 'Open KDS settings',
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
      summary: !serverAppSvc.enabled
        ? 'Server App companion service is disabled.'
        : serverAppSvc.running
          ? `Server App is running on port ${serverAppSvc.port} (${serverAppSvc.connectedClients ?? 0} active).`
          : `Server App is enabled but not listening on port ${serverAppSvc.port}.`,
      remediation:
        serverAppSvc.enabled && !serverAppSvc.running
          ? {
              id: 'open_server_app_settings',
              label: 'Open Server App settings',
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
      summary: 'No default receipt printer is configured.',
      remediation: {
        id: 'open_printer_setup',
        label: 'Open Printer Setup',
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
        summary: `Default printer "${defaultPrinter.name}" is missing its network IP address.`,
        remediation: {
          id: 'open_printer_setup',
          label: 'Open Printer Setup',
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
        summary: `Could not probe "${defaultPrinter.name}" right now.`,
        remediation: {
          id: 'send_test_print',
          label: 'Send test print',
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
        summary:
          defaultPrinter.connection_type === 'webusb'
            ? `Default printer "${defaultPrinter.name}" is configured for browser WebUSB.`
            : `Default printer "${defaultPrinter.name}" (${defaultPrinter.connection_type}) is reachable.`,
        remediation: {
          id: 'send_test_print',
          label: 'Send test print',
          kind: 'action',
          permission: STORE_DOCTOR_ACTION_PERMISSIONS.send_test_print,
        },
      });
    } else {
      checks.push({
        id: 'printers.default',
        group: 'printers',
        status: 'fail',
        title: 'Receipt printer',
        summary: `Default printer "${defaultPrinter.name}" needs attention (${probe.cause.replace(/_/g, ' ')}).`,
        remediation: {
          id: 'open_printer_setup',
          label: 'Open Printer Setup',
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
    summary: !cashDrawerEnabled
      ? 'Cash drawer kick pulse is not enabled.'
      : defaultPrinter
        ? `Cash drawer kick is configured on "${defaultPrinter.name}".`
        : 'Cash drawer kick is enabled, but no default printer is assigned.',
    remediation:
      cashDrawerEnabled && !defaultPrinter
        ? {
            id: 'open_printer_setup',
            label: 'Open Printer Setup',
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
    const qc = db.pragma('quick_check(1)') as Array<{ quick_check?: string }>;
    integrityOk = qc.length > 0 && qc.every((row) => row.quick_check === 'ok');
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
      summary: 'SQLite integrity check reported an issue.',
      remediation: {
        id: 'open_database_settings',
        label: 'Open Database settings',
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
      summary: `${schemaReport.summary.safeCount} safe database schema fix(es) available.`,
      detail: `Live schema v${schemaReport.liveSchemaVersion} / expected v${schemaReport.idealSchemaVersion}.`,
      remediation: {
        id: 'apply_safe_db_fixes',
        label: 'Apply safe DB fixes',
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
      summary: `${schemaReport.summary.manualReviewCount} database schema difference(s) need manual review.`,
      remediation: {
        id: 'open_database_settings',
        label: 'Open Database settings',
        kind: 'navigate',
        target: '/settings?tab=data',
        permission: 'database.manage',
      },
    });
  } else {
    checks.push({
      id: 'database.integrity',
      group: 'database',
      status: 'pass',
      title: 'SQLite integrity & schema',
      summary: schemaReport
        ? `Database integrity OK (schema v${schemaReport.liveSchemaVersion}).`
        : 'Database integrity OK.',
    });
  }

  const disk = d.getDiskSpace(d.getDbPath());
  if (!disk) {
    checks.push({
      id: 'database.disk_space',
      group: 'database',
      status: 'pass',
      title: 'Disk space',
      summary: 'Free disk space check is not applicable for this database storage mode.',
    });
  } else if (disk.freeBytes < LOW_DISK_FAIL_BYTES) {
    checks.push({
      id: 'database.disk_space',
      group: 'database',
      status: 'fail',
      title: 'Disk space',
      summary: `Critically low disk space: ${formatSize(disk.freeBytes)} remaining.`,
      remediation: {
        id: 'open_database_settings',
        label: 'Open Database settings',
        kind: 'navigate',
        target: '/settings?tab=data',
        permission: 'database.manage',
      },
    });
  } else if (disk.freeBytes < LOW_DISK_WARN_BYTES) {
    checks.push({
      id: 'database.disk_space',
      group: 'database',
      status: 'warn',
      title: 'Disk space',
      summary: `Low disk space: ${formatSize(disk.freeBytes)} remaining.`,
      remediation: {
        id: 'open_database_settings',
        label: 'Open Database settings',
        kind: 'navigate',
        target: '/settings?tab=data',
        permission: 'database.manage',
      },
    });
  } else {
    checks.push({
      id: 'database.disk_space',
      group: 'database',
      status: 'pass',
      title: 'Disk space',
      summary: `${formatSize(disk.freeBytes)} free on the database volume.`,
    });
  }

  if (backup.cloudBackupFailed) {
    checks.push({
      id: 'database.backups',
      group: 'database',
      status: 'fail',
      title: 'Backups',
      summary:
        'A configured cloud backup failed recently; create a fresh local backup or check backup settings.',
      detail: backup.lastLocalAt
        ? `Last local backup: ${backup.lastLocalAt}`
        : 'No local backup recorded yet.',
      remediation: {
        id: 'create_local_backup',
        label: 'Create local backup now',
        kind: 'action',
        permission: STORE_DOCTOR_ACTION_PERMISSIONS.create_local_backup,
      },
    });
  } else if (!backup.localEnabled) {
    checks.push({
      id: 'database.backups',
      group: 'database',
      status: 'warn',
      title: 'Backups',
      summary: 'Automatic local backups are turned off.',
      remediation: {
        id: 'create_local_backup',
        label: 'Create local backup now',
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
      summary: backup.lastLocalAt
        ? 'Last local backup is older than 24 hours.'
        : 'No local backup has been created yet.',
      detail: backup.lastLocalAt ? `Last local backup: ${backup.lastLocalAt}` : undefined,
      remediation: {
        id: 'create_local_backup',
        label: 'Create local backup now',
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
      summary: 'Local automatic backups are current.',
      detail: backup.lastLocalAt ? `Last local backup: ${backup.lastLocalAt}` : undefined,
      remediation: {
        id: 'create_local_backup',
        label: 'Create local backup now',
        kind: 'action',
        permission: STORE_DOCTOR_ACTION_PERMISSIONS.create_local_backup,
      },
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
      summary: 'No cash shift is open yet. Open a shift before accepting cash payments.',
      remediation: {
        id: 'open_dashboard_shift',
        label: 'Open Dashboard',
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
      summary: stale
        ? 'An open cash shift has been active for more than 24 hours.'
        : openSessions.length === 1
          ? 'Cash shift is open and ready for service.'
          : `${openSessions.length} cash shifts are currently open.`,
      remediation: stale
        ? {
            id: 'open_dashboard_shift',
            label: 'Review shift on Dashboard',
            kind: 'navigate',
            target: '/dashboard',
            permission: 'dashboard.view',
          }
        : undefined,
    });
  }

  return checks;
}

export function buildLanChecks(
  d: StoreDoctorProbeDeps,
  services: StoreDoctorServiceStatus[],
  lan: ReturnType<typeof evaluateLanTlsState>,
): StoreDoctorCheck[] {
  const checks: StoreDoctorCheck[] = [];
  if (!lan.available || !lan.status) {
    checks.push({
      id: 'lan.tls',
      group: 'lan',
      status: 'pass',
      title: 'LAN HTTPS certificate',
      summary: 'LAN HTTPS service is not active in this runtime.',
    });
  } else if (!lan.enabled) {
    checks.push({
      id: 'lan.tls',
      group: 'lan',
      status: 'pass',
      title: 'LAN HTTPS certificate',
      summary: 'Secure Network (LAN HTTPS) is disabled.',
      remediation: {
        id: 'open_secure_network_settings',
        label: 'Open Secure Network settings',
        kind: 'navigate',
        target: '/settings?tab=server-app',
        permission: 'settings.manage',
      },
    });
  } else if (lan.status.error_code === 'secure_storage_unavailable') {
    checks.push({
      id: 'lan.tls',
      group: 'lan',
      status: 'fail',
      title: 'LAN HTTPS certificate',
      summary: 'OS secure storage is unavailable for the LAN TLS certificate authority.',
      remediation: {
        id: 'open_secure_network_settings',
        label: 'Open Secure Network settings',
        kind: 'navigate',
        target: '/settings?tab=server-app',
        permission: 'settings.manage',
      },
    });
  } else if (
    lan.status.state === 'unavailable' ||
    lan.status.state === 'partial' ||
    lan.status.certificate.status === 'attention' ||
    lan.status.certificate.status === 'missing'
  ) {
    checks.push({
      id: 'lan.tls',
      group: 'lan',
      status: 'fail',
      title: 'LAN HTTPS certificate',
      summary: 'LAN HTTPS is degraded or its leaf certificate needs reissuing.',
      detail: `Service state: ${lan.status.state}; certificate: ${lan.status.certificate.status}.`,
      remediation: {
        id: 'reissue_lan_tls_cert',
        label: 'Reissue LAN TLS certificate',
        kind: 'action',
        permission: STORE_DOCTOR_ACTION_PERMISSIONS.reissue_lan_tls_cert,
      },
    });
  } else if (lan.ipChanged || lan.status.certificate.status === 'expiring') {
    checks.push({
      id: 'lan.tls',
      group: 'lan',
      status: 'warn',
      title: 'LAN HTTPS certificate',
      summary: lan.ipChanged
        ? 'Store LAN IP address changed since the last leaf certificate was issued.'
        : 'LAN TLS leaf certificate is approaching expiration.',
      remediation: {
        id: 'reissue_lan_tls_cert',
        label: 'Reissue LAN TLS certificate',
        kind: 'action',
        permission: STORE_DOCTOR_ACTION_PERMISSIONS.reissue_lan_tls_cert,
      },
    });
  } else if (lan.status.ca_regenerated) {
    checks.push({
      id: 'lan.tls',
      group: 'lan',
      status: 'warn',
      title: 'LAN HTTPS certificate',
      summary:
        'LAN certificate authority was regenerated; companion devices may need to re-trust it.',
      remediation: {
        id: 'open_secure_network_settings',
        label: 'Open Secure Network settings',
        kind: 'navigate',
        target: '/settings?tab=server-app',
        permission: 'settings.manage',
      },
    });
  } else {
    checks.push({
      id: 'lan.tls',
      group: 'lan',
      status: 'pass',
      title: 'LAN HTTPS certificate',
      summary: 'LAN HTTPS is running with a valid certificate matching current LAN addresses.',
    });
  }

  const [, kdsSvc, serverAppSvc] = services;
  const lanIps = d.getLanIps().filter((ip) => ip !== '127.0.0.1');
  const companionEnabled = kdsSvc.enabled || serverAppSvc.enabled;
  const totalCompanions = (kdsSvc.connectedClients ?? 0) + (serverAppSvc.connectedClients ?? 0);
  checks.push({
    id: 'lan.companions',
    group: 'lan',
    status: companionEnabled && lanIps.length === 0 ? 'warn' : 'pass',
    title: 'Companion devices',
    summary:
      companionEnabled && lanIps.length === 0
        ? 'No non-loopback LAN IPv4 address detected for KDS or Server App devices.'
        : `${kdsSvc.connectedClients ?? 0} KDS display(s) and ${serverAppSvc.connectedClients ?? 0} active Server App client(s).`,
    detail:
      lanIps.length > 0
        ? `LAN addresses detected: ${lanIps.length} (${totalCompanions} connected).`
        : undefined,
  });

  return checks;
}
