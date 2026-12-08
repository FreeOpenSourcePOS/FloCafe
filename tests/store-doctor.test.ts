/**
 * Store Doctor backend service, offline-mode zero-outbound-call guarantee,
 * strict read-only probe invariant, zero-PII guarantee, and route/RBAC tests.
 *
 * Usage: node tests/run-electron-node-test.cjs tests/store-doctor.test.ts
 */

const Module = require('node:module');
const originalLoad = Module._load;
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const jwt = require('jsonwebtoken');

const testDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flo-store-doctor-'));
Module._load = function (request: string) {
  if (request === 'electron') {
    return {
      app: {
        isPackaged: true,
        getPath: () => testDir,
        getVersion: () => '3.17.0',
      },
      safeStorage: {
        isEncryptionAvailable: () => true,
        encryptString: (value: string) => Buffer.from(value),
        decryptString: (value: Buffer) => value.toString(),
      },
    };
  }
  return originalLoad.apply(this, arguments as any);
};

process.env.JWT_SECRET = 'test-secret-store-doctor-suite';

const {
  initTestDb,
  createApp,
  startServer,
  seedOwnerUser,
  seedManagerUser,
  api,
  closeDatabase,
  now,
} = require('./helpers/test-setup');
const { registerRoutes } = require('../main/routes/index');
const { databaseMaintenanceMiddleware } = require('../main/db');
const { getJWTSecret } = require('../main/security/jwt-secret');
const {
  runStoreDoctor,
  getRuntimeHealthSummary,
  executeStoreDoctorAction,
  invalidateQuickCheckCache,
} = require('../main/services/store-doctor');
const {
  recordServerAppClientActivity,
  getActiveServerAppClientCount,
  clearServerAppClientActivity,
} = require('../main/server-app-state');
const { createDirectUpdateIpcHandlers } = require('../main/update-ipc');
const { SecureNetworkService } = require('../main/security/lan-tls/secure-network');
const { STORE_DOCTOR_GROUPS } = require('../shared/store-doctor');

function seedStaff(db: any, id: string, role: string, email: string) {
  db.prepare(
    `INSERT OR IGNORE INTO users (id, name, email, password, role, is_active, created_at, updated_at)
     VALUES (?, ?, ?, 'hash', ?, 1, ?, ?)`,
  ).run(id, `Test ${role}`, email, role, now(), now());
  const token = jwt.sign({ userId: id, email, role }, getJWTSecret(), { expiresIn: '1h' });
  return { userId: id, token, authHeader: { Authorization: `Bearer ${token}` } };
}

function upsertSetting(db: any, key: string, value: string) {
  db.prepare(
    `INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
  ).run(key, value, now());
}

function makeHealthyDeps(db: any, fixedNow = Date.parse('2026-12-07T12:00:00.000Z')) {
  return {
    now: () => fixedNow,
    getDb: () => db,
    getDbPath: () => path.join(testDir, 'flo.db'),
    isOfflineMode: () => false,
    isApiRunning: () => true,
    isKdsEnabled: () => true,
    isKdsRunning: () => true,
    isServerAppEnabled: () => true,
    isServerAppRunning: () => true,
    getApiPort: () => 3001,
    getKdsPort: () => 3002,
    getServerAppPort: () => 3003,
    getApiHttpsPort: () => 3443,
    getKdsHttpsPort: () => 3444,
    getServerAppHttpsPort: () => 3445,
    getKdsClientCount: () => 2,
    getServerAppClientCount: () => 3,
    getLanIps: () => ['192.168.1.50'],
    getSecureNetworkStatus: () => ({
      certifiedLanIps: ['192.168.1.50'],
      status: {
        enabled: true,
        state: 'running' as const,
        error_code: null,
        certificate: {
          status: 'valid' as const,
          leaf_not_after: '2027-06-01T00:00:00.000Z',
          ca_not_after: '2036-06-01T00:00:00.000Z',
          ca_fingerprint_sha256: 'abc',
        },
        lan_ips: ['192.168.1.50'],
        surfaces: [],
        ip_change: null,
        ca_regenerated: null,
      },
    }),
    repairSecureNetwork: async () => true,
    getPrinterStatus: async () => ({
      connection_type: 'network' as const,
      reachable: true,
      answered: true,
      cause: null,
    }),
    runSchemaHealth: () => ({
      generatedAt: new Date(fixedNow).toISOString(),
      liveSchemaVersion: 100,
      idealSchemaVersion: 100,
      findings: [],
      summary: { safeCount: 0, manualReviewCount: 0 },
    }),
    getDiskSpace: () => ({
      freeBytes: 8 * 1024 * 1024 * 1024,
      totalBytes: 50 * 1024 * 1024 * 1024,
    }),
    isLocalBackupEnabled: () => true,
    listLocalBackups: () => ['flo-backup-2026-12-07T11-00-00-000Z.db'],
    getDropboxReadiness: () => ({
      configured: true,
      secureStorageAvailable: true,
      connected: true,
    }),
    listOpenCashSessions: () => [
      {
        id: 'shift-1',
        opened_at: new Date(fixedNow - 2 * 60 * 60 * 1000)
          .toISOString()
          .replace('T', ' ')
          .slice(0, 19),
        status: 'open',
      },
    ],
    getWhatsAppStatus: () => ({
      enabled: false,
      state: 'disconnected' as const,
      connectedPhone: '+15551234567',
      lastError: null,
      lastErrorReason: null,
      cooldownUntil: null,
      offlineMode: false,
    }),
    getConnectStatus: () => ({
      enabled: false,
      connection: 'disabled' as const,
      server_url: 'https://connect.flo.best',
      default_server_url: 'https://connect.flo.best',
      store_id: null,
      last_error: null,
      retry_at: null,
      last_connected_at: null,
      pairing: null,
      attempt: null,
    }),
  };
}

async function main() {
  console.log('Store Doctor Backend & RBAC Tests');
  console.log('='.repeat(56));

  const db = initTestDb();
  const owner = seedOwnerUser(db);
  const manager = seedManagerUser(db);
  const cashier = seedStaff(db, 'cashier-doctor-01', 'cashier', 'cashier@test.local');
  const chef = seedStaff(db, 'chef-doctor-01', 'chef', 'chef@test.local');

  upsertSetting(db, 'timezone', 'America/New_York');
  upsertSetting(db, 'business_phone', '+15559998888');
  upsertSetting(db, 'email', 'secret-owner@example.com');
  upsertSetting(db, 'cloud_api_key', 'flocafe_secret_token_999');

  db.prepare(
    `INSERT INTO printers (id, name, connection_type, ip_address, port, is_default, created_at, updated_at)
     VALUES ('printer-net-1', 'Front Thermal', 'network', '192.168.1.88', 9100, 1, ?, ?)`,
  ).run(now(), now());

  // ── 1. Healthy pre-service checkup & schema contract ────────────────────────
  console.log('\n1. Healthy pre-service checkup covers all 5 groups with zero PII');
  const healthyDeps = makeHealthyDeps(db);
  const healthyReport = await runStoreDoctor({ deps: healthyDeps });
  assert.equal(healthyReport.overallStatus, 'pass', 'healthy store resolves to pass');
  assert.equal(healthyReport.counts.fail, 0, 'zero failures in healthy store');
  assert.equal(healthyReport.counts.warn, 0, 'zero warnings in healthy store');
  for (const group of STORE_DOCTOR_GROUPS) {
    assert.ok(
      healthyReport.checks.some((c: any) => c.group === group),
      `group ${group} is present in Store Doctor report`,
    );
  }
  const serializedHealthy = JSON.stringify(healthyReport);
  for (const forbidden of [
    '+15551234567',
    '+15559998888',
    'secret-owner@example.com',
    'flocafe_secret_token_999',
    'Front Thermal',
    testDir,
  ]) {
    assert.ok(
      !serializedHealthy.includes(forbidden),
      `Store Doctor report must never leak PII/secret/printer-name/path: ${forbidden}`,
    );
  }
  const healthyBackupCheck = healthyReport.checks.find((c: any) => c.id === 'database.backups');
  assert.equal(healthyBackupCheck?.status, 'pass');
  assert.equal(
    healthyBackupCheck?.remediation,
    undefined,
    'passing database.backups check must not offer create_local_backup remediation',
  );
  for (const check of healthyReport.checks) {
    assert.ok(check.titleKey, `check ${check.id} has titleKey`);
    assert.ok(check.summaryKey, `check ${check.id} has summaryKey`);
  }

  // ── 2. Status mapping across degraded services, disk, schema, backup, LAN, WA ──
  console.log('\n2. Status mapping catches degraded service, disk, schema, backup, LAN drift, WA');
  const degradedReport = await runStoreDoctor({
    deps: {
      ...healthyDeps,
      isKdsRunning: () => false,
      getDiskSpace: () => ({ freeBytes: 120 * 1024 * 1024, totalBytes: 10 * 1024 * 1024 * 1024 }),
      runSchemaHealth: () => ({
        generatedAt: new Date().toISOString(),
        liveSchemaVersion: 99,
        idealSchemaVersion: 100,
        findings: [],
        summary: { safeCount: 2, manualReviewCount: 0 },
      }),
      listLocalBackups: () => [],
      getSecureNetworkStatus: () => ({
        certifiedLanIps: ['192.168.1.40'],
        status: {
          ...healthyDeps.getSecureNetworkStatus().status,
          lan_ips: ['192.168.1.50'],
          ip_change: {
            previous: ['192.168.1.40'],
            current: ['192.168.1.50'],
            at: '2026-12-07T11:30:00.000Z',
          },
        },
      }),
      getWhatsAppStatus: () => ({
        enabled: true,
        state: 'disconnected' as const,
        connectedPhone: '+15551234567',
        lastError: 'Session expired',
        lastErrorReason: 'logged_out' as const,
        cooldownUntil: null,
        offlineMode: false,
      }),
    },
  });

  const byId = new Map(degradedReport.checks.map((c: any) => [c.id, c]));
  assert.equal(degradedReport.overallStatus, 'fail');
  assert.equal(byId.get('runtime.kds').status, 'fail');
  assert.equal(byId.get('database.disk_space').status, 'fail');
  assert.equal(byId.get('database.integrity').status, 'warn');
  assert.equal(byId.get('database.integrity').remediation?.id, 'apply_safe_db_fixes');
  assert.equal(byId.get('database.backups').status, 'warn');
  assert.equal(byId.get('database.backups').remediation?.id, 'create_local_backup');
  assert.equal(byId.get('database.backups').remediation?.permission, 'database.manage');
  assert.equal(byId.get('lan.tls').status, 'warn');
  assert.equal(byId.get('lan.tls').remediation?.id, 'reissue_lan_tls_cert');
  assert.equal(byId.get('integrations.whatsapp').status, 'fail');
  assert.equal(degradedReport.attention.servicesDegraded, true);
  assert.equal(degradedReport.attention.lanIpChanged, true);
  assert.equal(degradedReport.attention.lanTlsSeverity, 'warn');
  assert.equal(degradedReport.attention.backupOverdue, true);
  assert.ok(!JSON.stringify(degradedReport).includes('+15551234567'), 'WA phone never leaked');

  // ── 2b. SQLite UTC shift timestamps, cash drawer false override, LAN TLS parity & ca_regenerated ──
  console.log('\n2b. SQLite UTC timestamps, cash drawer false override, and LAN TLS edge cases');
  const shift23hReport = await runStoreDoctor({
    deps: {
      ...healthyDeps,
      listOpenCashSessions: () => [
        { id: 'shift-23h', opened_at: '2026-12-06 13:00:00', status: 'open' },
      ],
    },
  });
  assert.equal(
    shift23hReport.checks.find((c: any) => c.id === 'database.cash_shift')?.status,
    'pass',
    '23-hour SQLite UTC shift must not trigger stale warning',
  );

  const shift25hReport = await runStoreDoctor({
    deps: {
      ...healthyDeps,
      listOpenCashSessions: () => [
        { id: 'shift-25h', opened_at: '2026-12-06 11:00:00', status: 'open' },
      ],
    },
  });
  const shift25hCheck = shift25hReport.checks.find((c: any) => c.id === 'database.cash_shift');
  assert.equal(
    shift25hCheck?.status,
    'warn',
    '25-hour SQLite UTC shift must trigger stale warning regardless of host timezone',
  );
  assert.equal(
    shift25hCheck?.remediation?.permission,
    'dashboard.view',
    'stale cash shift dashboard remediation requires dashboard.view',
  );

  const noShiftReport = await runStoreDoctor({
    deps: {
      ...healthyDeps,
      listOpenCashSessions: () => [],
    },
  });
  const noShiftCheck = noShiftReport.checks.find((c: any) => c.id === 'database.cash_shift');
  assert.equal(noShiftCheck?.status, 'warn');
  assert.equal(
    noShiftCheck?.remediation?.permission,
    'dashboard.view',
    'open cash shift dashboard remediation requires dashboard.view',
  );

  db.prepare(`UPDATE printers SET cash_drawer_pulse_enabled = 1 WHERE id = 'printer-net-1'`).run();
  upsertSetting(db, 'cash_drawer_pulse_enabled', 'false');
  try {
    const drawerOverrideReport = await runStoreDoctor({ deps: healthyDeps });
    const drawerCheck = drawerOverrideReport.checks.find(
      (c: any) => c.id === 'printers.cash_drawer',
    );
    assert.equal(
      drawerCheck?.summary,
      'Cash drawer kick pulse is not enabled.',
      'explicit global cash_drawer_pulse_enabled=false overrides legacy printer column',
    );
  } finally {
    db.prepare(
      `UPDATE printers SET cash_drawer_pulse_enabled = 0 WHERE id = 'printer-net-1'`,
    ).run();
    db.prepare(`DELETE FROM settings WHERE key = 'cash_drawer_pulse_enabled'`).run();
  }

  for (const lanFailureCase of [
    { label: 'partial', patch: { state: 'partial' as const } },
    {
      label: 'secure_storage_unavailable',
      patch: { state: 'running' as const, error_code: 'secure_storage_unavailable' as const },
    },
  ]) {
    const lanFailDeps = {
      ...healthyDeps,
      getSecureNetworkStatus: () => ({
        certifiedLanIps: ['192.168.1.50'],
        status: {
          ...healthyDeps.getSecureNetworkStatus().status,
          ...lanFailureCase.patch,
        },
      }),
    };
    const lanSummary = getRuntimeHealthSummary(lanFailDeps);
    const lanReport = await runStoreDoctor({ deps: lanFailDeps });
    assert.equal(
      lanSummary.overallStatus,
      'fail',
      `summary classifies ${lanFailureCase.label} as fail`,
    );
    assert.equal(
      lanSummary.attention.lanTlsSeverity,
      'fail',
      `summary sets lanTlsSeverity=fail for ${lanFailureCase.label}`,
    );
    assert.equal(
      lanReport.checks.find((c: any) => c.id === 'lan.tls')?.status,
      'fail',
      `doctor check classifies ${lanFailureCase.label} as fail`,
    );
    assert.equal(lanReport.attention.lanTlsSeverity, 'fail');
  }

  const caRegenReport = await runStoreDoctor({
    deps: {
      ...healthyDeps,
      getSecureNetworkStatus: () => ({
        certifiedLanIps: ['192.168.1.50'],
        status: {
          ...healthyDeps.getSecureNetworkStatus().status,
          ca_regenerated: { reason: 'missing' as const, at: '2026-12-07T10:00:00.000Z' },
        },
      }),
    },
  });
  const caRegenCheck = caRegenReport.checks.find((c: any) => c.id === 'lan.tls');
  assert.equal(caRegenCheck?.status, 'warn');
  assert.equal(caRegenCheck?.remediation?.kind, 'navigate');
  assert.equal(caRegenCheck?.remediation?.target, '/settings?tab=server-app');
  assert.equal(caRegenCheck?.remediation?.id, 'open_secure_network_settings');

  // Informational ip_change notice (cert already covers active LAN IP) routes to settings, not reissue
  const ipNoticeOnlyReport = await runStoreDoctor({
    deps: {
      ...healthyDeps,
      getSecureNetworkStatus: () => ({
        certifiedLanIps: ['192.168.1.50'],
        status: {
          ...healthyDeps.getSecureNetworkStatus().status,
          lan_ips: ['192.168.1.50'],
          ip_change: {
            previous: ['192.168.1.40'],
            current: ['192.168.1.50'],
            at: '2026-12-07T11:30:00.000Z',
          },
        },
      }),
    },
  });
  const ipNoticeCheck = ipNoticeOnlyReport.checks.find((c: any) => c.id === 'lan.tls');
  assert.equal(ipNoticeCheck?.status, 'warn');
  assert.equal(ipNoticeCheck?.summaryKey, 'summaryLanIpNotice');
  assert.equal(ipNoticeCheck?.remediation?.id, 'open_secure_network_settings');
  assert.equal(ipNoticeCheck?.remediation?.kind, 'navigate');
  assert.equal(ipNoticeCheck?.remediation?.target, '/settings?tab=server-app');

  // Cancelled cloud backup error is ignored; Dropbox unavailable warns cleanly without side effects
  upsertSetting(db, 'google_drive_last_backup_status', 'error');
  upsertSetting(db, 'google_drive_last_error_code', 'cancelled');
  try {
    const cancelledBackupReport = await runStoreDoctor({ deps: healthyDeps });
    assert.equal(
      cancelledBackupReport.attention.backupFailed,
      false,
      'cancelled cloud backup error must not flag backupFailed',
    );
    assert.equal(
      cancelledBackupReport.checks.find((c: any) => c.id === 'database.backups')?.status,
      'pass',
    );
  } finally {
    db.prepare(
      `DELETE FROM settings WHERE key IN ('google_drive_last_backup_status', 'google_drive_last_error_code')`,
    ).run();
  }

  upsertSetting(db, 'dropbox_enabled', 'true');
  try {
    const dropboxWarnReport = await runStoreDoctor({
      deps: {
        ...healthyDeps,
        getDropboxReadiness: () => ({
          configured: true,
          secureStorageAvailable: true,
          connected: false,
        }),
      },
    });
    const dropboxBackupCheck = dropboxWarnReport.checks.find(
      (c: any) => c.id === 'database.backups',
    );
    assert.equal(dropboxBackupCheck?.status, 'warn');
    assert.equal(dropboxBackupCheck?.summaryKey, 'summaryBackupDropboxUnavailable');
  } finally {
    db.prepare(`DELETE FROM settings WHERE key = 'dropbox_enabled'`).run();
  }

  // Disk space check distinguishes in-memory DB (pass) from statfs/unreadable failure (warn)
  const inMemoryDiskReport = await runStoreDoctor({
    deps: {
      ...healthyDeps,
      getDbPath: () => ':memory:',
      getDiskSpace: () => null,
    },
  });
  const inMemoryDiskCheck = inMemoryDiskReport.checks.find(
    (c: any) => c.id === 'database.disk_space',
  );
  assert.equal(inMemoryDiskCheck?.status, 'pass', 'in-memory DB disk check stays pass');
  assert.equal(inMemoryDiskCheck?.summaryKey, 'summaryDiskNotApplicable');

  const unreadableDiskReport = await runStoreDoctor({
    deps: {
      ...healthyDeps,
      getDbPath: () => path.join(testDir, 'flo.db'),
      getDiskSpace: () => null,
    },
  });
  const unreadableDiskCheck = unreadableDiskReport.checks.find(
    (c: any) => c.id === 'database.disk_space',
  );
  assert.equal(
    unreadableDiskCheck?.status,
    'warn',
    'failed disk space probe on file-backed DB must warn instead of passing as in-memory',
  );
  assert.equal(unreadableDiskCheck?.summaryKey, 'summaryDiskUnreadable');
  assert.equal(unreadableDiskCheck?.remediation?.id, 'open_database_settings');

  // Real readDiskSpace statfsSync failure on nonexistent parent directory also warns cleanly
  const { getDiskSpace: _omittedDiskOverride, ...depsUsingRealDiskProbe } = healthyDeps;
  const missingDirDiskReport = await runStoreDoctor({
    deps: {
      ...depsUsingRealDiskProbe,
      getDbPath: () => path.join(testDir, 'nonexistent-volume-dir', 'flo.db'),
    },
  });
  const missingDirDiskCheck = missingDirDiskReport.checks.find(
    (c: any) => c.id === 'database.disk_space',
  );
  assert.equal(missingDirDiskCheck?.status, 'warn');
  assert.equal(missingDirDiskCheck?.summaryKey, 'summaryDiskUnreadable');

  // quick_check(1) TTL cache deduplicates repeated checks and invalidateQuickCheckCache clears it
  invalidateQuickCheckCache();
  let quickCheckCalls = 0;
  const cachedDbProxy = new Proxy(db, {
    get(target, prop, receiver) {
      if (prop === 'pragma') {
        return (sql: string, opts?: any) => {
          if (sql.includes('quick_check')) quickCheckCalls += 1;
          return target.pragma(sql, opts);
        };
      }
      const val = Reflect.get(target, prop, receiver);
      return typeof val === 'function' ? val.bind(target) : val;
    },
  });
  await runStoreDoctor({ deps: { ...healthyDeps, getDb: () => cachedDbProxy } });
  await runStoreDoctor({ deps: { ...healthyDeps, getDb: () => cachedDbProxy } });
  assert.equal(quickCheckCalls, 1, 'quick_check(1) is cached across rapid Store Doctor calls');
  invalidateQuickCheckCache();
  await runStoreDoctor({ deps: { ...healthyDeps, getDb: () => cachedDbProxy } });
  assert.equal(quickCheckCalls, 2, 'invalidateQuickCheckCache forces fresh quick_check(1)');

  const snDir = path.join(testDir, 'sn-notice-test');
  fs.mkdirSync(snDir, { recursive: true });
  fs.writeFileSync(
    path.join(snDir, 'config.json'),
    JSON.stringify({
      enabled: true,
      lastLanIps: ['127.0.0.1', '192.168.1.50'],
      ipChange: {
        previous: ['127.0.0.1', '192.168.1.40'],
        current: ['127.0.0.1', '192.168.1.50'],
        at: '2026-12-07T11:30:00.000Z',
      },
    }),
  );
  fs.writeFileSync(
    path.join(snDir, 'ca-meta.json'),
    JSON.stringify({
      regeneratedAt: '2026-12-07T10:00:00.000Z',
      regeneratedBecause: 'missing',
    }),
  );
  const snSvc = new SecureNetworkService({
    directory: snDir,
    storage: {
      isEncryptionAvailable: () => true,
      encryptString: (v: string) => Buffer.from(v),
      decryptString: (b: Buffer) => b.toString(),
    },
    getLanIPs: () => ['192.168.1.50'],
    surfaces: [],
    log: () => {},
  });
  assert.ok(snSvc.getStatus().ip_change !== null);
  assert.ok(snSvc.getStatus().ca_regenerated !== null);
  snSvc.clearIpChangeNotice();
  assert.equal(snSvc.getStatus().ip_change, null, 'clearIpChangeNotice clears ip_change notice');
  assert.ok(
    snSvc.getStatus().ca_regenerated !== null,
    'clearIpChangeNotice preserves ca_regenerated notice',
  );

  // ── 3. Strict read-only & offline-mode zero-outbound-call guarantee ─────────
  console.log('\n3. Offline mode probe is strictly read-only with zero outbound network calls');
  upsertSetting(db, 'offline_mode', 'true');
  upsertSetting(db, 'cloud_sync_enabled', '1');
  const settingsSnapshotBefore = db.prepare('SELECT key, value FROM settings ORDER BY key').all();

  const originalFetch = globalThis.fetch;
  let fetchCalls = 0;
  globalThis.fetch = (async () => {
    fetchCalls += 1;
    throw new Error('Unexpected outbound fetch during offline Store Doctor probe');
  }) as any;

  try {
    const offlineReport = await runStoreDoctor({
      deps: {
        ...healthyDeps,
        isOfflineMode: () => true,
        getWhatsAppStatus: () => ({
          enabled: true,
          state: 'disconnected' as const,
          connectedPhone: null,
          lastError: null,
          lastErrorReason: null,
          cooldownUntil: null,
          offlineMode: true,
        }),
      },
    });
    const offlineSummary = getRuntimeHealthSummary({
      ...healthyDeps,
      isOfflineMode: () => true,
    });
    assert.equal(fetchCalls, 0, 'zero outbound fetch calls during offline probe');
    assert.equal(offlineSummary.attention.offlineMode, true, 'offline mode surfaced in summary');
    const offlineCheck = offlineReport.checks.find(
      (c: any) => c.id === 'integrations.offline_mode',
    );
    assert.equal(offlineCheck?.status, 'warn', 'offline mode reported as warn');
    assert.equal(
      offlineCheck?.remediation?.permission,
      'offline-mode.manage',
      'offline mode remediation requires offline-mode.manage',
    );
    const waOfflineCheck = offlineReport.checks.find((c: any) => c.id === 'integrations.whatsapp');
    assert.equal(
      waOfflineCheck?.remediation?.permission,
      'offline-mode.manage',
      'paused integration offline remediation requires offline-mode.manage',
    );
    const settingsSnapshotAfter = db.prepare('SELECT key, value FROM settings ORDER BY key').all();
    assert.deepEqual(
      settingsSnapshotAfter,
      settingsSnapshotBefore,
      'Store Doctor probe performed zero SQLite settings writes',
    );
  } finally {
    globalThis.fetch = originalFetch;
    upsertSetting(db, 'offline_mode', 'false');
    upsertSetting(db, 'cloud_sync_enabled', '0');
  }

  // ── 4. Server App rolling client count & Electron IPC get-status ────────────
  console.log('\n4. Server App client tracking and Electron get-status fields');
  clearServerAppClientActivity();
  recordServerAppClientActivity('srv-1', 10_000);
  recordServerAppClientActivity('srv-2', 20_000);
  assert.equal(getActiveServerAppClientCount(30_000), 2, 'counts active Server App clients');
  assert.equal(
    getActiveServerAppClientCount(10_000 + 6 * 60 * 1000),
    0,
    'expires stale Server App clients outside rolling window',
  );

  const ipcHandlers = createDirectUpdateIpcHandlers({
    ipcMain: { handle: () => {} } as any,
    getMainWindow: () => null,
    getServerPort: () => 3001,
    getStoredUpdateStatus: () => ({ status: 'idle' }),
    getStagedUpdateReady: () => false,
    getUpdaterPhase: () => 'idle',
    getAppVersion: () => '3.17.0',
    checkForUpdates: () => {},
    downloadUpdate: () => {},
    readAutoUpdateCheckEnabled: () => true,
    writeAutoUpdateCheckEnabled: () => {},
    readBetaChannelEnabled: () => false,
    writeBetaChannelEnabled: () => {},
    enqueueBetaChannelTransition: (action: any) => action(),
    configureAutoUpdaterChannel: () => {},
    setUpdateStatus: () => {},
    restartAndInstallHandler: async () => ({ success: false }),
    isServerRunning: () => true,
    isKdsServerRunning: () => true,
    isServerAppRunning: () => true,
    getKdsPort: () => 3012,
    getServerAppPort: () => 3013,
    getKdsClientCount: () => 4,
    getServerAppClientCount: () => 2,
    getResolvedTitleBarMode: () => 'native-overlay',
    getRendererReadinessEpoch: () => 1,
    getRendererDocumentNonce: () => 'nonce',
    getCurrentEffectiveIsDark: () => false,
    setCurrentEffectiveIsDark: () => {},
    applyTitleBarOverlayTheme: () => {},
    resolveTitleBarOverlayColors: () => ({ color: '#ffffff', symbolColor: '#000000' }),
    withDatabaseRequest: async (action: any) => action(),
    validateSender: () => true,
  });
  const ipcStatus = ipcHandlers['get-status']({}) as any;
  assert.equal(ipcStatus.kdsPort, 3012);
  assert.equal(ipcStatus.serverAppPort, 3013);
  assert.equal(ipcStatus.kdsClients, 4);
  assert.equal(ipcStatus.serverAppClients, 2);

  // ── 5. Express HTTP routes & RBAC enforcement ───────────────────────────────
  console.log('\n5. Express routes enforce authentication and per-action RBAC');
  const app = createApp({});
  app.use('/api', databaseMaintenanceMiddleware);
  registerRoutes(app);
  const { baseUrl, server } = await startServer(app);

  try {
    // Unauthenticated rejected
    assert.equal((await fetch(`${baseUrl}/api/diagnostics/doctor`)).status, 401);
    assert.equal((await fetch(`${baseUrl}/api/diagnostics/runtime-summary`)).status, 401);
    assert.equal(
      (
        await fetch(`${baseUrl}/api/diagnostics/doctor/actions/create_local_backup`, {
          method: 'POST',
        })
      ).status,
      401,
    );

    // Authenticated read works for staff with support.use
    const summaryRes = await api(baseUrl, '/api/diagnostics/runtime-summary', {
      headers: cashier.authHeader,
    });
    assert.equal(summaryRes.status, 200);
    assert.equal(summaryRes.data.services.length, 3);

    // Unknown action rejected with 400
    const unknownAction = await api(baseUrl, '/api/diagnostics/doctor/actions/not_real', {
      method: 'POST',
      headers: owner.authHeader,
    });
    assert.equal(unknownAction.status, 400);

    // apply_safe_db_fixes requires database.manage (owner only by default)
    const cashierDbFix = await api(baseUrl, '/api/diagnostics/doctor/actions/apply_safe_db_fixes', {
      method: 'POST',
      headers: cashier.authHeader,
    });
    assert.equal(cashierDbFix.status, 403);
    assert.equal(cashierDbFix.data.permission, 'database.manage');

    const managerDbFix = await api(baseUrl, '/api/diagnostics/doctor/actions/apply_safe_db_fixes', {
      method: 'POST',
      headers: manager.authHeader,
    });
    assert.equal(managerDbFix.status, 403);

    const ownerDbFix = await api(baseUrl, '/api/diagnostics/doctor/actions/apply_safe_db_fixes', {
      method: 'POST',
      headers: owner.authHeader,
    });
    assert.equal(ownerDbFix.status, 200);
    assert.equal(ownerDbFix.data.ok, true);

    // create_local_backup requires database.manage (owner only by default)
    const cashierBackup = await api(
      baseUrl,
      '/api/diagnostics/doctor/actions/create_local_backup',
      { method: 'POST', headers: cashier.authHeader },
    );
    assert.equal(cashierBackup.status, 403);
    assert.equal(cashierBackup.data.permission, 'database.manage');

    const managerBackup = await api(
      baseUrl,
      '/api/diagnostics/doctor/actions/create_local_backup',
      { method: 'POST', headers: manager.authHeader },
    );
    assert.equal(managerBackup.status, 403);
    assert.equal(managerBackup.data.permission, 'database.manage');

    // Empty database skips manual backup cleanly with 409 backup_empty_database
    const emptyBackup = await api(baseUrl, '/api/diagnostics/doctor/actions/create_local_backup', {
      method: 'POST',
      headers: owner.authHeader,
    });
    assert.equal(emptyBackup.status, 409);
    assert.equal(emptyBackup.data.code, 'backup_empty_database');
    assert.equal(emptyBackup.data.messageKey, 'actionBackupEmptyDb');

    // Seed a business product so manual backup succeeds, then rapid repeat is rate-limited
    db.prepare(
      `INSERT INTO products (id, name, price, created_at, updated_at)
       VALUES ('prod-doctor-1', 'Doctor Latte', 4.5, ?, ?)`,
    ).run(now(), now());

    const ownerBackup = await api(baseUrl, '/api/diagnostics/doctor/actions/create_local_backup', {
      method: 'POST',
      headers: owner.authHeader,
    });
    assert.equal(ownerBackup.status, 200);
    assert.equal(ownerBackup.data.ok, true);
    assert.equal(ownerBackup.data.messageKey, 'actionBackupCreated');
    assert.match(ownerBackup.data.details.fileName, /^flo-backup-.*\.db$/);
    assert.ok(
      !JSON.stringify(ownerBackup.data).includes(testDir),
      'backup remediation does not expose OS directory paths',
    );

    const rapidRepeatBackup = await api(
      baseUrl,
      '/api/diagnostics/doctor/actions/create_local_backup',
      { method: 'POST', headers: owner.authHeader },
    );
    assert.equal(rapidRepeatBackup.status, 409);
    assert.equal(rapidRepeatBackup.data.code, 'backup_too_recent');
    assert.equal(rapidRepeatBackup.data.messageKey, 'actionBackupTooRecent');

    // reissue_lan_tls_cert requires settings.manage
    const cashierTls = await api(baseUrl, '/api/diagnostics/doctor/actions/reissue_lan_tls_cert', {
      method: 'POST',
      headers: cashier.authHeader,
    });
    assert.equal(cashierTls.status, 403);

    const managerTls = await api(baseUrl, '/api/diagnostics/doctor/actions/reissue_lan_tls_cert', {
      method: 'POST',
      headers: manager.authHeader,
    });
    assert.equal(managerTls.status, 409, 'manager passes RBAC; runtime has no TLS service mounted');
    assert.equal(managerTls.data.code, 'secure_network_unavailable');

    // send_test_print requires printing.execute (chef denied, cashier allowed)
    const chefPrint = await api(baseUrl, '/api/diagnostics/doctor/actions/send_test_print', {
      method: 'POST',
      headers: chef.authHeader,
    });
    assert.equal(chefPrint.status, 403);
    assert.equal(chefPrint.data.permission, 'printing.execute');

    // Switch default printer to WebUSB: backend reports warn (unverified) and send_test_print returns bytes
    db.prepare(
      `UPDATE printers SET connection_type = 'webusb', ip_address = NULL WHERE id = 'printer-net-1'`,
    ).run();
    const webusbDoctorReport = await runStoreDoctor({
      deps: {
        ...healthyDeps,
        getPrinterStatus: async () => ({
          connection_type: 'webusb' as const,
          reachable: false,
          answered: false,
          cause: null,
        }),
      },
    });
    const webusbPrinterCheck = webusbDoctorReport.checks.find(
      (c: any) => c.id === 'printers.default',
    );
    assert.equal(
      webusbPrinterCheck?.status,
      'warn',
      'WebUSB printer readiness must not report false-green pass from backend',
    );
    assert.equal(webusbPrinterCheck?.summaryKey, 'summaryPrinterWebusbUnverified');

    const cashierPrint = await api(baseUrl, '/api/diagnostics/doctor/actions/send_test_print', {
      method: 'POST',
      headers: cashier.authHeader,
    });
    assert.equal(cashierPrint.status, 200);
    assert.equal(cashierPrint.data.ok, true);
    assert.equal(cashierPrint.data.webusb, true);
    assert.ok(Array.isArray(cashierPrint.data.bytes) && cashierPrint.data.bytes.length > 0);

    // send_test_print failure emits printer.failed domain event
    db.prepare(
      `UPDATE printers SET connection_type = 'network', ip_address = '127.0.0.1', port = 1 WHERE id = 'printer-net-1'`,
    ).run();
    const eventsBeforePrint = (
      db
        .prepare(`SELECT COUNT(*) AS cnt FROM integration_events WHERE type = 'printer.failed'`)
        .get() as { cnt: number }
    ).cnt;
    const failedPrint = await executeStoreDoctorAction('send_test_print', {
      userId: cashier.userId,
      deps: healthyDeps,
    });
    assert.equal(failedPrint.ok, false);
    const latestPrintEvent = db
      .prepare(
        `SELECT type, data_json FROM integration_events WHERE type = 'printer.failed' ORDER BY seq DESC LIMIT 1`,
      )
      .get() as { type: string; data_json: string } | undefined;
    const eventsAfterPrint = (
      db
        .prepare(`SELECT COUNT(*) AS cnt FROM integration_events WHERE type = 'printer.failed'`)
        .get() as { cnt: number }
    ).cnt;
    assert.equal(
      eventsAfterPrint,
      eventsBeforePrint + 1,
      'printer.failed domain event recorded on failure',
    );
    assert.equal(JSON.parse(latestPrintEvent!.data_json).document, 'test');

    // apply_safe_db_fixes failure/rollback records outcome='failure' in audit_log
    const rolledBackFix = await executeStoreDoctorAction('apply_safe_db_fixes', {
      userId: owner.userId,
      deps: {
        ...healthyDeps,
        applySafeDbFixes: () => ({
          applied: [],
          skipped: [],
          errors: [{ findingId: 'f1', message: 'constraint failed' }],
        }),
      },
    });
    assert.equal(rolledBackFix.ok, false);
    assert.equal(rolledBackFix.code, 'repair_rolled_back');
    assert.equal(rolledBackFix.messageKey, 'actionDbFixesRolledBack');
    const latestRepairAudit = db
      .prepare(
        `SELECT outcome, details_json FROM audit_log WHERE action = 'database.repaired' ORDER BY id DESC LIMIT 1`,
      )
      .get() as { outcome: string; details_json: string } | undefined;
    assert.equal(latestRepairAudit?.outcome, 'failure');

    // Direct action unit test for reissue_lan_tls_cert success & failure paths
    let repaired = false;
    const tlsAction = await executeStoreDoctorAction('reissue_lan_tls_cert', {
      deps: {
        ...healthyDeps,
        repairSecureNetwork: async () => {
          repaired = true;
          return true;
        },
      },
    });
    assert.equal(tlsAction.ok, true);
    assert.equal(repaired, true);

    const tlsFailedDirect = await executeStoreDoctorAction('reissue_lan_tls_cert', {
      deps: {
        ...healthyDeps,
        repairSecureNetwork: async () => false,
      },
    });
    assert.equal(tlsFailedDirect.ok, false);
    assert.equal(tlsFailedDirect.code, 'reissue_failed');
    assert.equal(tlsFailedDirect.messageKey, 'actionLanTlsRestartFailed');

    // Deferred HTTP path responds before restarting HTTPS fronts and audits inside callback
    let deferredRepairRan = false;
    const scheduledTasks: Array<() => Promise<void>> = [];
    const deferredTlsAction = await executeStoreDoctorAction('reissue_lan_tls_cert', {
      userId: owner.userId,
      actor: { type: 'staff', id: owner.userId, name: 'Test Owner', role: 'owner' },
      deps: {
        ...healthyDeps,
        repairSecureNetwork: async () => {
          deferredRepairRan = true;
          return false;
        },
      },
      scheduleAfterResponse: (task: () => Promise<void>) => {
        scheduledTasks.push(task);
      },
    });
    assert.equal(deferredTlsAction.ok, true);
    assert.equal(deferredTlsAction.code, 'reissue_scheduled');
    assert.equal(deferredTlsAction.messageKey, 'actionLanTlsScheduled');
    assert.equal(
      deferredRepairRan,
      false,
      'deferred reissue_lan_tls_cert does not restart fronts before response completes',
    );
    assert.equal(scheduledTasks.length, 1, 'deferred task was scheduled');
    await scheduledTasks[0]();
    assert.equal(deferredRepairRan, true, 'deferred task executes repair after response');
    const latestTlsAudit = db
      .prepare(
        `SELECT outcome, actor_id FROM audit_log WHERE action = 'secure_network.updated' ORDER BY id DESC LIMIT 1`,
      )
      .get() as { outcome: string; actor_id: string } | undefined;
    assert.equal(
      latestTlsAudit?.outcome,
      'failure',
      'deferred failed restart audits outcome=failure',
    );
    assert.equal(
      latestTlsAudit?.actor_id,
      owner.userId,
      'deferred audit preserves pre-captured actor',
    );

    // GET /api/diagnostics/doctor stays strictly read-only even on unexpected errors (zero local_diagnostics writes)
    const diagCountBefore = (
      db.prepare(`SELECT COUNT(*) AS cnt FROM local_diagnostics`).get() as { cnt: number }
    ).cnt;
    const diagRes = await api(baseUrl, '/api/diagnostics/doctor', { headers: owner.authHeader });
    assert.equal(diagRes.status, 200);
    const diagCountAfter = (
      db.prepare(`SELECT COUNT(*) AS cnt FROM local_diagnostics`).get() as { cnt: number }
    ).cnt;
    assert.equal(
      diagCountAfter,
      diagCountBefore,
      'GET /doctor writes zero rows to local_diagnostics',
    );

    // Disabled Secure Network rejects both direct and deferred reissue without auditing or scheduling
    const disabledLanDeps = {
      ...healthyDeps,
      getSecureNetworkStatus: () => ({
        certifiedLanIps: [],
        status: {
          ...healthyDeps.getSecureNetworkStatus().status,
          enabled: false,
          state: 'disabled' as const,
        },
      }),
    };
    const auditBeforeDisabled = (
      db
        .prepare(`SELECT COUNT(*) AS cnt FROM audit_log WHERE action = 'secure_network.updated'`)
        .get() as {
        cnt: number;
      }
    ).cnt;
    let disabledDirectRepairCalled = false;
    const disabledDirect = await executeStoreDoctorAction('reissue_lan_tls_cert', {
      deps: {
        ...disabledLanDeps,
        repairSecureNetwork: async () => {
          disabledDirectRepairCalled = true;
          return true;
        },
      },
    });
    assert.equal(disabledDirect.ok, false);
    assert.equal(disabledDirect.code, 'secure_network_disabled');
    assert.equal(disabledDirectRepairCalled, false);

    let disabledDeferredScheduled = false;
    const disabledDeferred = await executeStoreDoctorAction('reissue_lan_tls_cert', {
      deps: {
        ...disabledLanDeps,
        repairSecureNetwork: async () => {
          disabledDirectRepairCalled = true;
          return true;
        },
      },
      scheduleAfterResponse: () => {
        disabledDeferredScheduled = true;
      },
    });
    assert.equal(disabledDeferred.ok, false);
    assert.equal(disabledDeferred.code, 'secure_network_disabled');
    assert.equal(disabledDeferredScheduled, false);
    const auditAfterDisabled = (
      db
        .prepare(`SELECT COUNT(*) AS cnt FROM audit_log WHERE action = 'secure_network.updated'`)
        .get() as {
        cnt: number;
      }
    ).cnt;
    assert.equal(
      auditAfterDisabled,
      auditBeforeDisabled,
      'disabled Secure Network reissue writes no audit log entry',
    );
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    closeDatabase();
    fs.rmSync(testDir, { recursive: true, force: true });
  }

  console.log('\nAll Store Doctor backend & RBAC tests passed.');
}

main().catch((err) => {
  console.error('Store Doctor tests failed:', err);
  process.exit(1);
});
