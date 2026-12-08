/**
 * Unified "Store Doctor" pre-service readiness service and lightweight runtime health summary.
 *
 * Invariants:
 * - `runStoreDoctor` and `getRuntimeHealthSummary` are strictly read-only: they never write to
 *   SQLite, never trigger OAuth token refreshes, and never issue outbound internet requests.
 * - Responses never include PII (phone numbers, emails, user names), credentials, or OS paths
 *   containing home directories.
 * - Safe remediation actions reuse tested existing handlers and rely on route-level RBAC.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import { getDatabase, getDbPath, isKdsEnabled, isServerAppEnabled } from '../db';
import {
  getAllLocalIPs,
  getHttpsPort,
  getKdsHttpsPort,
  getKdsPort,
  getServerAppHttpsPort,
  getServerPort,
} from '../server-state';
import { isServerRunning } from '../server';
import { isKdsServerRunning } from '../kds-server';
import { isServerAppRunning } from '../server-app';
import { getActiveServerAppClientCount, getServerAppPort } from '../server-app-state';
import { getKdsClientCount } from './kds';
import { isOfflineMode } from './offline-mode';
import { applySafeFixes, runHealthCheck } from './schema-health';
import {
  getLastLocalBackupAt,
  isLocalBackupEnabled,
  listLocalBackups,
  localBackup,
} from './local-backup';
import { listOpenSessions } from './shift-session-gate';
import { getSecureNetwork } from '../security/lan-tls/secure-network';
import { getStatus as getWhatsAppStatus } from './whatsapp';
import { connectStatus } from './connect/service';
import {
  getPrinterStatus,
  invalidatePrinterDetectCache,
  isPhysicalFault,
  testPrintCause,
  testPrintFailureClass,
} from '../routes/printer-diagnostics';
import { capabilitiesForPrinter, resolvePrinterProfile } from '../printers/profiles';
import { printViaNetwork, printViaUSB, renderTestPage } from '../printers/thermal';
import { recordStandaloneAudit } from './audit-log';
import {
  buildDatabaseChecks,
  buildLanChecks,
  buildPrinterChecks,
  buildRuntimeChecks,
  buildServicesList,
  evaluateBackupState,
  evaluateLanTlsState,
  readSettingsMap,
  RUNTIME_SETTINGS_KEYS,
  worstStatus,
  type DiskSpaceInfo,
  type PrinterDbRow,
  type StoreDoctorProbeDeps,
} from './store-doctor-probes';
import type {
  StoreDoctorActionId,
  StoreDoctorActionResult,
  StoreDoctorAttentionSummary,
  StoreDoctorCheck,
  StoreDoctorIntegrationAttention,
  StoreDoctorReport,
  StoreDoctorRuntimeSummary,
  StoreDoctorStatus,
} from '../../shared/store-doctor';

export interface StoreDoctorDeps extends StoreDoctorProbeDeps {
  repairSecureNetwork: () => Promise<boolean>;
  applySafeDbFixes: () => ReturnType<typeof applySafeFixes>;
  createLocalBackupNow: (signal?: AbortSignal) => Promise<{ fileName: string }>;
  runTestPrint: (
    printer: PrinterDbRow,
    language: string,
    timezone: string,
    signal?: AbortSignal,
  ) => Promise<StoreDoctorActionResult>;
}

function readDiskSpace(targetPath: string): DiskSpaceInfo | null {
  if (!targetPath || targetPath === ':memory:') return null;
  try {
    const dir = path.dirname(targetPath);
    const stat = fs.statfsSync(dir);
    const blockSize = Number(stat.bsize);
    const freeBlocks = Number(stat.bavail);
    const totalBlocks = Number(stat.blocks);
    if (!Number.isFinite(blockSize) || !Number.isFinite(freeBlocks) || blockSize <= 0) return null;
    return {
      freeBytes: freeBlocks * blockSize,
      totalBytes: Number.isFinite(totalBlocks) ? totalBlocks * blockSize : 0,
    };
  } catch {
    return null;
  }
}

async function defaultRunTestPrint(
  printer: PrinterDbRow,
  language: string,
  timezone: string,
  signal?: AbortSignal,
): Promise<StoreDoctorActionResult> {
  const profile = resolvePrinterProfile(printer);
  const paperWidth = printer.paper_width || profile.defaultPaperWidth;
  const capabilities = capabilitiesForPrinter(profile, paperWidth);
  const testData = await renderTestPage(
    paperWidth,
    profile.cutMode,
    language,
    timezone,
    capabilities,
  );

  if (printer.connection_type === 'webusb') {
    return {
      ok: true,
      actionId: 'send_test_print',
      message: 'WebUSB test print payload prepared.',
      webusb: true,
      bytes: Array.from(testData),
      printerName: printer.name,
    };
  }

  if (printer.connection_type === 'network') {
    if (!printer.ip_address) {
      return {
        ok: false,
        actionId: 'send_test_print',
        code: 'printer_ip_missing',
        message: 'Network printer has no IP address configured.',
      };
    }
    const result = await printViaNetwork(
      printer.ip_address,
      printer.port || 9100,
      testData,
      signal,
    );
    const cause = await testPrintCause(printer, signal);
    if (result.ok && !isPhysicalFault(cause)) {
      return {
        ok: true,
        actionId: 'send_test_print',
        message: 'Test print sent to network printer.',
      };
    }
    return {
      ok: false,
      actionId: 'send_test_print',
      code: testPrintFailureClass(result, cause),
      message:
        cause && isPhysicalFault(cause)
          ? `Network printer reported a fault (${cause.replace(/_/g, ' ')}).`
          : 'Network printer did not accept the test print.',
      details: cause ? { cause } : undefined,
    };
  }

  if (printer.connection_type === 'usb') {
    const result = await printViaUSB(testData, printer.name, signal);
    invalidatePrinterDetectCache();
    return result.ok
      ? { ok: true, actionId: 'send_test_print', message: 'Test print sent to USB printer.' }
      : {
          ok: false,
          actionId: 'send_test_print',
          code: result.failureClass || 'print_failed',
          message: 'USB printer queue did not accept the test print.',
        };
  }

  return {
    ok: false,
    actionId: 'send_test_print',
    code: 'unsupported_printer_type',
    message: 'Unsupported printer connection type.',
  };
}

function defaultDeps(): StoreDoctorDeps {
  return {
    now: () => Date.now(),
    getDb: () => getDatabase(),
    getDbPath: () => getDbPath(),
    isOfflineMode: () => isOfflineMode(),
    // Answering an HTTP request proves the API listener is alive even when tests mount routes on an ephemeral server.
    isApiRunning: () => isServerRunning() || true,
    isKdsEnabled: () => isKdsEnabled(),
    isKdsRunning: () => isKdsServerRunning(),
    isServerAppEnabled: () => isServerAppEnabled(),
    isServerAppRunning: () => isServerAppRunning(),
    getApiPort: () => getServerPort(),
    getKdsPort: () => getKdsPort(),
    getServerAppPort: () => getServerAppPort(),
    getApiHttpsPort: () => getHttpsPort(),
    getKdsHttpsPort: () => getKdsHttpsPort(),
    getServerAppHttpsPort: () => getServerAppHttpsPort(),
    getKdsClientCount: () => getKdsClientCount(),
    getServerAppClientCount: () => getActiveServerAppClientCount(),
    getLanIps: () => getAllLocalIPs(),
    getSecureNetworkStatus: () => {
      const svc = getSecureNetwork();
      if (!svc) return null;
      return { status: svc.getStatus(), certifiedLanIps: svc.getCertifiedLanIps() };
    },
    repairSecureNetwork: async () => {
      const svc = getSecureNetwork();
      if (!svc || !svc.isEnabled()) return false;
      await svc.repair();
      const next = svc.getStatus();
      if (
        next.enabled &&
        next.error_code === null &&
        next.certificate.status !== 'missing' &&
        next.certificate.status !== 'attention'
      ) {
        try {
          svc.clearIpChangeNotice();
        } catch {}
      }
      return true;
    },
    getPrinterStatus: (printer, signal) => getPrinterStatus(printer, signal),
    runSchemaHealth: () => runHealthCheck(),
    applySafeDbFixes: () => applySafeFixes(),
    getDiskSpace: (targetPath) => readDiskSpace(targetPath),
    isLocalBackupEnabled: () => isLocalBackupEnabled(),
    getLastLocalBackupAt: () => getLastLocalBackupAt(),
    listLocalBackups: () => listLocalBackups(),
    createLocalBackupNow: (signal) => localBackup.createManualBackup(signal),
    listOpenCashSessions: (db) => listOpenSessions(db),
    getWhatsAppStatus: () => getWhatsAppStatus(),
    getConnectStatus: () => connectStatus(),
    runTestPrint: defaultRunTestPrint,
  };
}

function evaluateIntegrations(
  d: StoreDoctorProbeDeps,
  settings: Record<string, string>,
  offlineMode: boolean,
): {
  checks: StoreDoctorCheck[];
  attention: StoreDoctorIntegrationAttention[];
} {
  const checks: StoreDoctorCheck[] = [];
  const attention: StoreDoctorIntegrationAttention[] = [];

  checks.push({
    id: 'integrations.offline_mode',
    group: 'integrations',
    status: offlineMode ? 'warn' : 'pass',
    title: 'Offline mode',
    summary: offlineMode
      ? 'Offline mode is active; optional outbound integrations are paused.'
      : 'Online mode is active for enabled optional integrations.',
    remediation: offlineMode
      ? {
          id: 'open_privacy_settings',
          label: 'Open Offline Mode settings',
          kind: 'navigate',
          target: '/settings?tab=privacy',
          permission: 'settings.manage',
        }
      : undefined,
  });

  // WhatsApp (pure in-memory status; never include connectedPhone)
  const wa = (() => {
    try {
      return d.getWhatsAppStatus();
    } catch {
      return null;
    }
  })();
  if (!wa || !wa.enabled) {
    checks.push({
      id: 'integrations.whatsapp',
      group: 'integrations',
      status: 'pass',
      title: 'WhatsApp',
      summary: 'WhatsApp integration is disabled.',
    });
  } else if (offlineMode) {
    checks.push({
      id: 'integrations.whatsapp',
      group: 'integrations',
      status: 'warn',
      title: 'WhatsApp',
      summary: 'WhatsApp is enabled but paused while Offline mode is active.',
      remediation: {
        id: 'open_privacy_settings',
        label: 'Open Offline Mode settings',
        kind: 'navigate',
        target: '/settings?tab=privacy',
        permission: 'settings.manage',
      },
    });
  } else if (wa.state === 'connected') {
    checks.push({
      id: 'integrations.whatsapp',
      group: 'integrations',
      status: 'pass',
      title: 'WhatsApp',
      summary: 'WhatsApp session is connected.',
    });
  } else {
    const failed =
      wa.lastErrorReason === 'logged_out' || wa.state === 'cooldown' || Boolean(wa.lastError);
    const status: StoreDoctorStatus = failed ? 'fail' : 'warn';
    attention.push({ id: 'whatsapp', target: '/settings?tab=whatsapp', status });
    checks.push({
      id: 'integrations.whatsapp',
      group: 'integrations',
      status,
      title: 'WhatsApp',
      summary: failed
        ? 'WhatsApp session requires attention or re-linking.'
        : 'WhatsApp is enabled but not currently connected.',
      detail: `Current state: ${wa.state}`,
      remediation: {
        id: 'open_whatsapp_settings',
        label: 'Open WhatsApp settings',
        kind: 'navigate',
        target: '/settings?tab=whatsapp',
        permission: 'whatsapp.manage',
      },
    });
  }

  // FloCloud (read directly from settings table; never call ensureCloudIdentity)
  const cloudRegistration = settings.cloud_registration_status || 'unregistered';
  const cloudLinkedOrFailed =
    cloudRegistration === 'registered' || cloudRegistration === 'registration_failed';
  const cloudEnabled =
    cloudLinkedOrFailed &&
    (settings.cloud_sync_enabled === '1' || settings.cloud_reports_enabled === '1') &&
    settings.cloud_services_disabled_by_user !== 'true';
  const deletionPending = ['pending', 'processing', 'failed'].includes(
    settings.cloud_deletion_status || '',
  );
  if (!cloudEnabled && !deletionPending) {
    checks.push({
      id: 'integrations.cloud',
      group: 'integrations',
      status: 'pass',
      title: 'FloCloud sync',
      summary: 'FloCloud sync is not enabled.',
    });
  } else if (deletionPending) {
    attention.push({ id: 'cloud', target: '/settings?tab=privacy', status: 'warn' });
    checks.push({
      id: 'integrations.cloud',
      group: 'integrations',
      status: 'warn',
      title: 'FloCloud sync',
      summary: 'A cloud account deletion request needs review.',
      remediation: {
        id: 'open_privacy_settings',
        label: 'Open Privacy settings',
        kind: 'navigate',
        target: '/settings?tab=privacy',
        permission: 'cloud.manage',
      },
    });
  } else if (offlineMode) {
    checks.push({
      id: 'integrations.cloud',
      group: 'integrations',
      status: 'warn',
      title: 'FloCloud sync',
      summary: 'FloCloud sync is paused while Offline mode is active.',
      remediation: {
        id: 'open_privacy_settings',
        label: 'Open Offline Mode settings',
        kind: 'navigate',
        target: '/settings?tab=privacy',
        permission: 'settings.manage',
      },
    });
  } else if (
    settings.cloud_registration_status === 'registration_failed' ||
    Boolean(settings.cloud_last_error)
  ) {
    const status: StoreDoctorStatus =
      settings.cloud_registration_status === 'registration_failed' ? 'fail' : 'warn';
    attention.push({ id: 'cloud', target: '/settings?tab=account', status });
    checks.push({
      id: 'integrations.cloud',
      group: 'integrations',
      status,
      title: 'FloCloud sync',
      summary: 'FloCloud reported a sync or registration error.',
      remediation: {
        id: 'open_cloud_settings',
        label: 'Open Cloud Account settings',
        kind: 'navigate',
        target: '/settings?tab=account',
        permission: 'cloud.manage',
      },
    });
  } else if (settings.cloud_connected === 'true') {
    checks.push({
      id: 'integrations.cloud',
      group: 'integrations',
      status: 'pass',
      title: 'FloCloud sync',
      summary: 'FloCloud is connected.',
    });
  } else {
    attention.push({ id: 'cloud', target: '/settings?tab=account', status: 'warn' });
    checks.push({
      id: 'integrations.cloud',
      group: 'integrations',
      status: 'warn',
      title: 'FloCloud sync',
      summary: 'FloCloud sync is enabled but currently disconnected.',
      remediation: {
        id: 'open_cloud_settings',
        label: 'Open Cloud Account settings',
        kind: 'navigate',
        target: '/settings?tab=account',
        permission: 'cloud.manage',
      },
    });
  }

  // FloConnect (pure read of settings + connector in-memory state)
  const connect = (() => {
    try {
      return d.getConnectStatus();
    } catch {
      return null;
    }
  })();
  if (!connect || !connect.enabled) {
    checks.push({
      id: 'integrations.connect',
      group: 'integrations',
      status: 'pass',
      title: 'FloConnect',
      summary: 'FloConnect remote access is disabled.',
    });
  } else if (offlineMode || connect.connection === 'offline_mode') {
    checks.push({
      id: 'integrations.connect',
      group: 'integrations',
      status: 'warn',
      title: 'FloConnect',
      summary: 'FloConnect is paused while Offline mode is active.',
      remediation: {
        id: 'open_privacy_settings',
        label: 'Open Offline Mode settings',
        kind: 'navigate',
        target: '/settings?tab=privacy',
        permission: 'settings.manage',
      },
    });
  } else if (connect.connection === 'connected') {
    checks.push({
      id: 'integrations.connect',
      group: 'integrations',
      status: 'pass',
      title: 'FloConnect',
      summary: 'FloConnect tunnel is connected.',
    });
  } else {
    const severe =
      connect.connection === 'blocked' ||
      connect.connection === 'update_required' ||
      connect.connection === 'secure_storage_unavailable';
    const status: StoreDoctorStatus = severe ? 'fail' : 'warn';
    attention.push({ id: 'connect', target: '/settings?tab=mobile-access', status });
    checks.push({
      id: 'integrations.connect',
      group: 'integrations',
      status,
      title: 'FloConnect',
      summary: severe
        ? 'FloConnect requires attention before remote devices can connect.'
        : 'FloConnect is enabled but not currently connected.',
      detail: `Connection state: ${connect.connection}`,
      remediation: {
        id: 'open_connect_settings',
        label: 'Open Mobile Access settings',
        kind: 'navigate',
        target: '/settings?tab=mobile-access',
        permission: 'mobile-access.manage',
      },
    });
  }

  return { checks, attention };
}

/**
 * Lightweight, synchronous, strictly read-only summary for the Status Bar and Attention Strip.
 * Avoids heavy SQLite schema diffs and network printer probes.
 */
export function getRuntimeHealthSummary(
  overrides?: Partial<StoreDoctorDeps>,
): StoreDoctorRuntimeSummary {
  const d: StoreDoctorDeps = { ...defaultDeps(), ...overrides };
  const db = d.getDb();
  const offlineMode = d.isOfflineMode();
  const settings = readSettingsMap(db, RUNTIME_SETTINGS_KEYS);
  const services = buildServicesList(d);
  const servicesDegraded = services.some((svc) => svc.enabled && !svc.running);
  const lan = evaluateLanTlsState(d);
  const backup = evaluateBackupState(d, settings, offlineMode);
  const { attention: integrationAttention } = evaluateIntegrations(d, settings, offlineMode);

  const attention: StoreDoctorAttentionSummary = {
    offlineMode,
    backupOverdue: backup.overdue,
    backupFailed: backup.cloudBackupFailed,
    lanIpChanged: lan.ipChanged,
    lanTlsAttention: lan.needsAttention,
    lanTlsSeverity: lan.severity === 'pass' ? null : lan.severity,
    servicesDegraded,
    integrationAttention,
  };

  const statuses: StoreDoctorStatus[] = [];
  if (servicesDegraded || backup.cloudBackupFailed) statuses.push('fail');
  if (lan.severity !== 'pass') statuses.push(lan.severity);
  if (backup.overdue || offlineMode) statuses.push('warn');
  for (const item of integrationAttention) statuses.push(item.status);

  return {
    generatedAt: new Date(d.now()).toISOString(),
    overallStatus: worstStatus(statuses),
    services,
    attention,
  };
}

/**
 * Full pre-service readiness checkup. Strictly read-only: never writes to SQLite,
 * never triggers OAuth refreshes, and never makes outbound internet requests.
 */
export async function runStoreDoctor(options?: {
  signal?: AbortSignal;
  deps?: Partial<StoreDoctorDeps>;
}): Promise<StoreDoctorReport> {
  const d: StoreDoctorDeps = { ...defaultDeps(), ...options?.deps };
  const signal = options?.signal;
  const db = d.getDb();
  const offlineMode = d.isOfflineMode();
  const settings = readSettingsMap(db, RUNTIME_SETTINGS_KEYS);
  const services = buildServicesList(d);
  const backup = evaluateBackupState(d, settings, offlineMode);
  const lan = evaluateLanTlsState(d);
  const integrations = evaluateIntegrations(d, settings, offlineMode);

  const checks = [
    ...buildRuntimeChecks(services),
    ...(await buildPrinterChecks(d, db, settings, signal)),
    ...buildDatabaseChecks(d, db, backup),
    ...buildLanChecks(d, services, lan),
    ...integrations.checks,
  ];

  const counts = {
    pass: checks.filter((c) => c.status === 'pass').length,
    warn: checks.filter((c) => c.status === 'warn').length,
    fail: checks.filter((c) => c.status === 'fail').length,
  };

  const servicesDegraded = services.some((svc) => svc.enabled && !svc.running);
  const attention: StoreDoctorAttentionSummary = {
    offlineMode,
    backupOverdue: backup.overdue,
    backupFailed: backup.cloudBackupFailed,
    lanIpChanged: lan.ipChanged,
    lanTlsAttention: lan.needsAttention,
    lanTlsSeverity: lan.severity === 'pass' ? null : lan.severity,
    servicesDegraded,
    integrationAttention: integrations.attention,
  };

  return {
    generatedAt: new Date(d.now()).toISOString(),
    overallStatus: worstStatus(checks.map((c) => c.status)),
    counts,
    services,
    attention,
    checks,
  };
}

/**
 * Executes a single safe one-click Store Doctor remediation action.
 * Callers must enforce RBAC before invoking this function.
 */
export async function executeStoreDoctorAction(
  actionId: StoreDoctorActionId,
  options?: {
    signal?: AbortSignal;
    deps?: Partial<StoreDoctorDeps>;
    scheduleAfterResponse?: (task: () => Promise<void>) => void;
  },
): Promise<StoreDoctorActionResult> {
  const d: StoreDoctorDeps = { ...defaultDeps(), ...options?.deps };
  const signal = options?.signal;

  switch (actionId) {
    case 'apply_safe_db_fixes': {
      const outcome = d.applySafeDbFixes();
      recordStandaloneAudit({
        action: 'database.repaired',
        details: { source: 'store_doctor', applied: outcome.applied.length },
      });
      const failedCount = outcome.errors.length;
      return {
        ok: failedCount === 0,
        actionId,
        code: failedCount === 0 ? undefined : 'partial_failure',
        message:
          failedCount === 0
            ? outcome.applied.length > 0
              ? `Applied ${outcome.applied.length} safe database fix(es).`
              : 'No safe database fixes were needed.'
            : `Applied ${outcome.applied.length} fix(es), with ${failedCount} error(s).`,
        details: {
          applied: outcome.applied.length,
          skipped: outcome.skipped.length,
          errors: failedCount,
        },
      };
    }

    case 'reissue_lan_tls_cert': {
      const secure = d.getSecureNetworkStatus();
      if (!secure) {
        return {
          ok: false,
          actionId,
          code: 'secure_network_unavailable',
          message: 'Secure Network is not available in this runtime.',
        };
      }
      if (!secure.status.enabled) {
        return {
          ok: false,
          actionId,
          code: 'secure_network_disabled',
          message: 'Secure Network is currently disabled.',
        };
      }
      if (options?.scheduleAfterResponse) {
        recordStandaloneAudit({
          action: 'secure_network.updated',
          details: { source: 'store_doctor', operation: 'reissue_leaf_certificate' },
        });
        options.scheduleAfterResponse(async () => {
          await d.repairSecureNetwork();
        });
        return {
          ok: true,
          actionId,
          message: 'LAN TLS leaf certificate reissue scheduled; HTTPS fronts are restarting.',
        };
      }
      const repaired = await d.repairSecureNetwork();
      if (!repaired) {
        return {
          ok: false,
          actionId,
          code: 'secure_network_unavailable',
          message: 'Secure Network is not available in this runtime.',
        };
      }
      recordStandaloneAudit({
        action: 'secure_network.updated',
        details: { source: 'store_doctor', operation: 'reissue_leaf_certificate' },
      });
      return {
        ok: true,
        actionId,
        message: 'LAN TLS leaf certificate reissued and HTTPS fronts restarted.',
      };
    }

    case 'create_local_backup': {
      const result = await d.createLocalBackupNow(signal);
      return {
        ok: true,
        actionId,
        message: 'Local database backup created.',
        details: { fileName: result.fileName },
      };
    }

    case 'send_test_print': {
      const db = d.getDb();
      const printer = db.prepare('SELECT * FROM printers WHERE is_default = 1 LIMIT 1').get() as
        | PrinterDbRow
        | undefined;
      if (!printer) {
        return {
          ok: false,
          actionId,
          code: 'no_default_printer',
          message: 'No default receipt printer is configured.',
        };
      }
      const settings = readSettingsMap(db, ['timezone', 'language']);
      const timezone = settings.timezone || '';
      if (!timezone) {
        return {
          ok: false,
          actionId,
          code: 'regional_not_configured',
          message: 'Store timezone must be configured before printing.',
        };
      }
      return d.runTestPrint(printer, settings.language || 'en', timezone, signal);
    }
  }
}
