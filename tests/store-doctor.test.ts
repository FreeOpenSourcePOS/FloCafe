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
const { getJWTSecret } = require('../main/security/jwt-secret');
const {
  runStoreDoctor,
  getRuntimeHealthSummary,
  executeStoreDoctorAction,
} = require('../main/services/store-doctor');
const {
  recordServerAppClientActivity,
  getActiveServerAppClientCount,
  clearServerAppClientActivity,
} = require('../main/server-app-state');
const { createDirectUpdateIpcHandlers } = require('../main/update-ipc');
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
    getLastLocalBackupAt: () => new Date(fixedNow - 60 * 60 * 1000).toISOString(),
    listLocalBackups: () => ['flo-backup-2026-12-07T11-00-00-000Z.db'],
    listOpenCashSessions: () => [
      {
        id: 'shift-1',
        opened_at: new Date(fixedNow - 2 * 60 * 60 * 1000).toISOString(),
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
    testDir,
  ]) {
    assert.ok(
      !serializedHealthy.includes(forbidden),
      `Store Doctor report must never leak PII/secret/path: ${forbidden}`,
    );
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
      getLastLocalBackupAt: () => null,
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
  assert.equal(byId.get('lan.tls').status, 'warn');
  assert.equal(byId.get('lan.tls').remediation?.id, 'reissue_lan_tls_cert');
  assert.equal(byId.get('integrations.whatsapp').status, 'fail');
  assert.equal(degradedReport.attention.servicesDegraded, true);
  assert.equal(degradedReport.attention.lanIpChanged, true);
  assert.equal(degradedReport.attention.backupOverdue, true);
  assert.ok(!JSON.stringify(degradedReport).includes('+15551234567'), 'WA phone never leaked');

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

    // create_local_backup requires settings.manage
    const cashierBackup = await api(
      baseUrl,
      '/api/diagnostics/doctor/actions/create_local_backup',
      { method: 'POST', headers: cashier.authHeader },
    );
    assert.equal(cashierBackup.status, 403);
    assert.equal(cashierBackup.data.permission, 'settings.manage');

    const ownerBackup = await api(baseUrl, '/api/diagnostics/doctor/actions/create_local_backup', {
      method: 'POST',
      headers: owner.authHeader,
    });
    assert.equal(ownerBackup.status, 200);
    assert.equal(ownerBackup.data.ok, true);
    assert.match(ownerBackup.data.details.fileName, /^flo-backup-.*\.db$/);
    assert.ok(
      !JSON.stringify(ownerBackup.data).includes(testDir),
      'backup remediation does not expose OS directory paths',
    );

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

    // Switch default printer to WebUSB so send_test_print returns printable bytes without LAN hardware
    db.prepare(
      `UPDATE printers SET connection_type = 'webusb', ip_address = NULL WHERE id = 'printer-net-1'`,
    ).run();
    const cashierPrint = await api(baseUrl, '/api/diagnostics/doctor/actions/send_test_print', {
      method: 'POST',
      headers: cashier.authHeader,
    });
    assert.equal(cashierPrint.status, 200);
    assert.equal(cashierPrint.data.ok, true);
    assert.equal(cashierPrint.data.webusb, true);
    assert.ok(Array.isArray(cashierPrint.data.bytes) && cashierPrint.data.bytes.length > 0);

    // Direct action unit test for reissue_lan_tls_cert success path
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
