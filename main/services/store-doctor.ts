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
import { isKdsServerRunning } from '../kds-server';
import { isServerAppRunning } from '../server-app';
import { getActiveServerAppClientCount, getServerAppPort } from '../server-app-state';
import { getKdsClientCount } from './kds';
import { isOfflineMode } from './offline-mode';
import { applySafeFixes, runHealthCheck } from './schema-health';
import { isLocalBackupEnabled, listLocalBackups, localBackup } from './local-backup';
import { listOpenSessions } from './shift-session-gate';
import { getSecureNetwork } from '../security/lan-tls/secure-network';
import { getStatus as getWhatsAppStatus } from './whatsapp';
import { connectStatus } from './connect/service';
import { emitDomainEvent } from './domain-events';
import {
  getPrinterStatus,
  invalidatePrinterDetectCache,
  isPhysicalFault,
  testPrintCause,
  testPrintFailureClass,
} from '../routes/printer-diagnostics';
import { capabilitiesForPrinter, resolvePrinterProfile } from '../printers/profiles';
import type { TestPageStore } from '../printers/test-page-price';
import { printViaNetwork, printViaUSB, renderTestPage } from '../printers/thermal';
import { recordStandaloneAudit, type AuditActor } from './audit-log';
import {
  buildDatabaseChecks,
  buildPrinterChecks,
  buildRuntimeChecks,
  buildServicesList,
  evaluateBackupState,
  invalidateQuickCheckCache,
  readSettingsMap,
  RUNTIME_SETTINGS_KEYS,
  worstStatus,
  type DiskSpaceInfo,
  type PrinterDbRow,
  type StoreDoctorProbeDeps,
} from './store-doctor-probes';
import {
  buildLanChecks,
  evaluateIntegrations,
  evaluateLanTlsState,
  readDropboxReadiness,
} from './store-doctor-network-probes';
import type {
  StoreDoctorActionId,
  StoreDoctorActionResult,
  StoreDoctorAttentionSummary,
  StoreDoctorReport,
  StoreDoctorRuntimeSummary,
  StoreDoctorStatus,
} from '../../shared/store-doctor';

export { invalidateQuickCheckCache };

export interface StoreDoctorDeps extends StoreDoctorProbeDeps {
  repairSecureNetwork: () => Promise<boolean>;
  applySafeDbFixes: () => ReturnType<typeof applySafeFixes>;
  createLocalBackupNow: (signal?: AbortSignal) => Promise<{ fileName: string }>;
  runTestPrint: (
    printer: PrinterDbRow,
    language: string,
    timezone: string,
    signal?: AbortSignal,
    store?: TestPageStore,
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
  store?: TestPageStore,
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
    { store },
  );

  if (printer.connection_type === 'webusb') {
    return {
      ok: true,
      actionId: 'send_test_print',
      message: 'Test print sent to the default printer.',
      messageKey: 'actionTestPrintSent',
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
        messageKey: 'actionPrinterIpMissing',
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
        message: 'Test print sent to the default printer.',
        messageKey: 'actionTestPrintSent',
      };
    }
    const causeLabel = cause ? cause.replace(/_/g, ' ') : undefined;
    return {
      ok: false,
      actionId: 'send_test_print',
      code: testPrintFailureClass(result, cause),
      message:
        cause && isPhysicalFault(cause)
          ? `Printer reported a fault (${causeLabel}).`
          : 'Printer did not accept the test print.',
      messageKey:
        cause && isPhysicalFault(cause) ? 'actionTestPrintFault' : 'actionTestPrintFailed',
      messageParams:
        cause && isPhysicalFault(cause) && causeLabel ? { cause: causeLabel } : undefined,
      details: cause ? { cause } : undefined,
    };
  }

  if (printer.connection_type === 'usb') {
    const result = await printViaUSB(testData, printer.name, signal);
    invalidatePrinterDetectCache();
    return result.ok
      ? {
          ok: true,
          actionId: 'send_test_print',
          message: 'Test print sent to the default printer.',
          messageKey: 'actionTestPrintSent',
        }
      : {
          ok: false,
          actionId: 'send_test_print',
          code: result.failureClass || 'print_failed',
          message: 'Printer did not accept the test print.',
          messageKey: 'actionTestPrintFailed',
        };
  }

  return {
    ok: false,
    actionId: 'send_test_print',
    code: 'unsupported_printer_type',
    message: 'Printer did not accept the test print.',
    messageKey: 'actionTestPrintFailed',
  };
}

function defaultDeps(): StoreDoctorDeps {
  return {
    now: () => Date.now(),
    getDb: () => getDatabase(),
    getDbPath: () => getDbPath(),
    isOfflineMode: () => isOfflineMode(),
    // Answering this HTTP endpoint proves the Express API listener is active; unit tests inject false.
    isApiRunning: () => true,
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
      return (
        next.enabled &&
        next.error_code === null &&
        next.state === 'running' &&
        next.certificate.status !== 'missing' &&
        next.certificate.status !== 'attention'
      );
    },
    getPrinterStatus: (printer, signal) => getPrinterStatus(printer, signal),
    runSchemaHealth: () => runHealthCheck(),
    applySafeDbFixes: () => applySafeFixes(),
    getDiskSpace: (targetPath) => readDiskSpace(targetPath),
    isLocalBackupEnabled: () => isLocalBackupEnabled(),
    listLocalBackups: () => listLocalBackups(),
    getDropboxReadiness: (settings) => readDropboxReadiness(settings),
    createLocalBackupNow: (signal) => localBackup.createManualBackup(signal),
    listOpenCashSessions: (db) => listOpenSessions(db),
    getWhatsAppStatus: () => getWhatsAppStatus(),
    getConnectStatus: () => connectStatus(),
    runTestPrint: defaultRunTestPrint,
  };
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
    backupOverdue: backup.overdue || backup.dropboxUnavailable,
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
  if (backup.overdue || backup.dropboxUnavailable || offlineMode) statuses.push('warn');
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
    backupOverdue: backup.overdue || backup.dropboxUnavailable,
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
    actor?: AuditActor;
    deps?: Partial<StoreDoctorDeps>;
    scheduleAfterResponse?: (task: () => Promise<void>) => void;
  },
): Promise<StoreDoctorActionResult> {
  const d: StoreDoctorDeps = { ...defaultDeps(), ...options?.deps };
  const signal = options?.signal;
  const actor = options?.actor;

  switch (actionId) {
    case 'apply_safe_db_fixes': {
      const outcome = d.applySafeDbFixes();
      invalidateQuickCheckCache();
      const failedCount = outcome.errors.length;
      const rolledBack = outcome.applied.length === 0 && failedCount > 0;
      recordStandaloneAudit({
        action: 'database.repaired',
        actor,
        outcome: failedCount === 0 ? 'success' : 'failure',
        details: {
          source: 'store_doctor',
          applied: outcome.applied.length,
          errors: failedCount,
        },
      });
      return {
        ok: failedCount === 0,
        actionId,
        code: failedCount === 0 ? undefined : rolledBack ? 'repair_rolled_back' : 'partial_failure',
        message:
          failedCount === 0
            ? outcome.applied.length > 0
              ? `Applied ${outcome.applied.length} safe database fix(es).`
              : 'No safe database fixes were needed.'
            : rolledBack
              ? `Database fixes failed and were rolled back (${failedCount} error(s)).`
              : `Applied ${outcome.applied.length} fix(es), with ${failedCount} error(s).`,
        messageKey:
          failedCount === 0
            ? outcome.applied.length > 0
              ? 'actionDbFixesApplied'
              : 'actionDbFixesNone'
            : rolledBack
              ? 'actionDbFixesRolledBack'
              : 'actionDbFixesPartial',
        messageParams:
          failedCount === 0
            ? outcome.applied.length > 0
              ? { count: outcome.applied.length }
              : undefined
            : rolledBack
              ? { errors: failedCount }
              : { applied: outcome.applied.length, errors: failedCount },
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
          messageKey: 'actionLanTlsUnavailable',
        };
      }
      if (!secure.status.enabled) {
        return {
          ok: false,
          actionId,
          code: 'secure_network_disabled',
          message: 'Secure Network is currently disabled.',
          messageKey: 'actionLanTlsDisabled',
        };
      }
      if (options?.scheduleAfterResponse) {
        options.scheduleAfterResponse(async () => {
          let verified = false;
          try {
            verified = await d.repairSecureNetwork();
          } catch {
            verified = false;
          }
          recordStandaloneAudit({
            action: 'secure_network.updated',
            actor,
            outcome: verified ? 'success' : 'failure',
            details: {
              source: 'store_doctor',
              operation: 'reissue_leaf_certificate',
              verified,
            },
          });
        });
        return {
          ok: true,
          actionId,
          code: 'reissue_scheduled',
          message: 'LAN TLS certificate reissue scheduled - verifying HTTPS restart...',
          messageKey: 'actionLanTlsScheduled',
        };
      }
      const verified = await d.repairSecureNetwork();
      recordStandaloneAudit({
        action: 'secure_network.updated',
        actor,
        outcome: verified ? 'success' : 'failure',
        details: {
          source: 'store_doctor',
          operation: 'reissue_leaf_certificate',
          verified,
        },
      });
      if (!verified) {
        return {
          ok: false,
          actionId,
          code: 'reissue_failed',
          message: 'LAN HTTPS did not come back healthy after certificate reissue.',
          messageKey: 'actionLanTlsRestartFailed',
        };
      }
      return {
        ok: true,
        actionId,
        message: 'LAN TLS leaf certificate reissued and HTTPS fronts restarted.',
        messageKey: 'actionLanTlsReissued',
      };
    }

    case 'create_local_backup': {
      try {
        const result = await d.createLocalBackupNow(signal);
        return {
          ok: true,
          actionId,
          message: 'Local database backup created.',
          messageKey: 'actionBackupCreated',
          details: { fileName: result.fileName },
        };
      } catch (error) {
        const code = (error as { code?: string })?.code;
        if (code === 'backup_empty_database') {
          return {
            ok: false,
            actionId,
            code,
            message: 'Cannot create a local backup from an empty database.',
            messageKey: 'actionBackupEmptyDb',
          };
        }
        if (code === 'backup_too_recent') {
          return {
            ok: false,
            actionId,
            code,
            message: 'A fresh local backup was already created recently.',
            messageKey: 'actionBackupTooRecent',
          };
        }
        throw error;
      }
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
          messageKey: 'actionPrinterNone',
        };
      }
      const settings = readSettingsMap(db, ['timezone', 'language', 'country', 'currency']);
      const timezone = settings.timezone || '';
      if (!timezone) {
        return {
          ok: false,
          actionId,
          code: 'regional_not_configured',
          message: 'Store timezone must be configured before printing.',
          messageKey: 'actionPrinterTimezoneRequired',
        };
      }
      const result = await d.runTestPrint(
        printer,
        settings.language || 'en',
        timezone,
        signal,
        settings,
      );
      if (!result.ok && result.code !== 'printer_ip_missing') {
        try {
          emitDomainEvent(
            'printer.failed',
            { document: 'test' },
            {
              actor: actor
                ? { type: actor.type, id: actor.id, role: actor.role ?? null }
                : { type: 'system', id: null, role: null },
            },
          );
        } catch (error) {
          console.warn('[StoreDoctor] Could not emit printer.failed event:', error);
        }
      }
      return result;
    }
  }
}
