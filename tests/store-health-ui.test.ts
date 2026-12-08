/**
 * Frontend logic & wiring tests for Status Bar multi-service health pills,
 * GlobalNotifications priority-capped attention strip (max 1 banner, dismiss/snooze),
 * and Store Doctor shared trigger contract.
 *
 * Run: npm run test:store-health-ui
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import type { StoreDoctorRuntimeSummary } from '../shared/store-doctor';

const ROOT = path.join(__dirname, '..');
const Module = require('node:module') as {
  createRequire: (filename: string) => NodeRequire;
  _resolveFilename: (...args: any[]) => string;
  _load: (request: string, parent: any, isMain: boolean) => any;
};
const frontendRequire = Module.createRequire(path.join(ROOT, 'frontend/package.json'));
const zustandPath = frontendRequire.resolve('zustand');
const originalResolveFilename = Module._resolveFilename;
const originalLoad = Module._load;

function makeSummary(
  overrides: Partial<StoreDoctorRuntimeSummary> = {},
  attentionOverrides: Partial<StoreDoctorRuntimeSummary['attention']> = {},
): StoreDoctorRuntimeSummary {
  return {
    generatedAt: '2026-12-07T12:00:00.000Z',
    overallStatus: 'pass',
    services: [
      {
        id: 'api',
        running: true,
        enabled: true,
        port: 3001,
        httpsPort: 3443,
        connectedClients: null,
      },
      { id: 'kds', running: true, enabled: true, port: 3002, httpsPort: 3444, connectedClients: 2 },
      {
        id: 'server_app',
        running: true,
        enabled: true,
        port: 3003,
        httpsPort: 3445,
        connectedClients: 1,
      },
    ],
    attention: {
      offlineMode: false,
      backupOverdue: false,
      backupFailed: false,
      lanIpChanged: false,
      lanTlsAttention: false,
      servicesDegraded: false,
      integrationAttention: [],
      ...attentionOverrides,
    },
    ...overrides,
  };
}

async function run() {
  let summaryFetchCount = 0;
  let mockSummaryResponse: StoreDoctorRuntimeSummary = makeSummary();

  Module._resolveFilename = function (request: string, parent: any, ...rest: any[]) {
    if (request.startsWith('@/')) {
      const target = path.join(ROOT, 'frontend/src', request.slice(2));
      return originalResolveFilename.call(this, target, parent, ...rest);
    }
    if (request.startsWith('@shared/')) {
      const target = path.join(ROOT, 'shared', request.slice(8));
      return originalResolveFilename.call(this, target, parent, ...rest);
    }
    if (request === 'zustand') {
      return zustandPath;
    }
    return originalResolveFilename.call(this, request, parent, ...rest);
  };

  Module._load = function (request: string, parent: any, isMain: boolean) {
    if (request === '@/lib/api') {
      return {
        __esModule: true,
        default: {
          get: async () => {
            summaryFetchCount += 1;
            return { data: mockSummaryResponse };
          },
        },
      };
    }
    return originalLoad.apply(this, arguments as any);
  };

  try {
    const storePath = require.resolve('../frontend/src/store/store-health');
    delete require.cache[storePath];
    const {
      DEFAULT_ATTENTION_SNOOZE_MS,
      OPEN_STORE_DOCTOR_EVENT,
      deriveAttentionStripCandidates,
      deriveStatusBarHealthPills,
      requestOpenStoreDoctor,
      selectTopAttentionBanner,
      useStoreHealthStore,
    } =
      require('../frontend/src/store/store-health') as typeof import('../frontend/src/store/store-health');
    const { notifySessionBoundary } =
      require('../frontend/src/store/session-events') as typeof import('../frontend/src/store/session-events');

    // 1. Status Bar zero-clutter pill derivation when everything is healthy
    const healthy = deriveStatusBarHealthPills(makeSummary());
    assert.equal(healthy.servicesPill.status, 'healthy');
    assert.equal(healthy.servicesPill.degradedCount, 0);
    assert.equal(healthy.servicesPill.connectedCompanions, 3);
    assert.equal(healthy.attentionPill, null, 'no extra pill shown when store is healthy');

    // 2. Status Bar shows degraded services & merges Electron IPC overrides
    const degraded = deriveStatusBarHealthPills(makeSummary(), {
      server: 'running',
      kdsServer: 'stopped',
      serverApp: 'running',
      port: 3001,
      kdsPort: 3022,
      serverAppPort: 3023,
      kdsClients: 0,
      serverAppClients: 4,
    });
    assert.equal(degraded.servicesPill.status, 'fail');
    assert.equal(degraded.servicesPill.degradedCount, 1);
    assert.equal(degraded.servicesPill.services[1].port, 3022);
    assert.equal(degraded.servicesPill.services[2].connectedClients, 4);

    // 3. Status Bar LAN TLS warning pill state
    const lanWarn = deriveStatusBarHealthPills(makeSummary({}, { lanIpChanged: true }));
    assert.equal(lanWarn.servicesPill.status, 'warn');
    assert.equal(lanWarn.servicesPill.lanAttention, true);

    // 4. Status Bar right-rail attention pill priority: backup_failed > offline > integration fail > backup_overdue
    const offlinePill = deriveStatusBarHealthPills(
      makeSummary({}, { offlineMode: true }),
    ).attentionPill;
    assert.equal(offlinePill?.kind, 'offline');
    assert.equal(offlinePill?.target, '/settings?tab=privacy');

    const backupFailPill = deriveStatusBarHealthPills(
      makeSummary({}, { offlineMode: true, backupFailed: true }),
    ).attentionPill;
    assert.equal(backupFailPill?.kind, 'backup_failed');
    assert.equal(backupFailPill?.opensDoctor, true);

    const backupOverduePill = deriveStatusBarHealthPills(
      makeSummary({}, { backupOverdue: true }),
    ).attentionPill;
    assert.equal(backupOverduePill?.kind, 'backup_overdue');

    const integrationPill = deriveStatusBarHealthPills(
      makeSummary(
        {},
        {
          integrationAttention: [
            { id: 'whatsapp', target: '/settings?tab=whatsapp', status: 'fail' },
          ],
        },
      ),
    ).attentionPill;
    assert.equal(integrationPill?.kind, 'integration');
    assert.equal(integrationPill?.target, '/settings?tab=whatsapp');

    // 5. GlobalNotifications attention strip: priority cap (max 1 visible) + invalid phones preservation
    const multiSummary = makeSummary(
      {
        overallStatus: 'fail',
        services: [
          {
            id: 'api',
            running: true,
            enabled: true,
            port: 3001,
            httpsPort: null,
            connectedClients: null,
          },
          {
            id: 'kds',
            running: false,
            enabled: true,
            port: 3002,
            httpsPort: null,
            connectedClients: 0,
          },
          {
            id: 'server_app',
            running: true,
            enabled: true,
            port: 3003,
            httpsPort: null,
            connectedClients: 0,
          },
        ],
      },
      {
        servicesDegraded: true,
        backupFailed: true,
        lanIpChanged: true,
        offlineMode: true,
      },
    );
    const allCandidates = deriveAttentionStripCandidates({
      summary: multiSummary,
      invalidPhonesCount: 3,
    });
    assert.equal(allCandidates.length, 5);
    assert.deepEqual(
      allCandidates.map((c) => c.id),
      ['services_degraded', 'backup_failed', 'lan_ip_changed', 'invalid_phones', 'offline_mode'],
    );

    const top1 = selectTopAttentionBanner({
      summary: multiSummary,
      invalidPhonesCount: 3,
      dismissedUntil: {},
      nowMs: 1_000,
    });
    assert.equal(top1?.id, 'services_degraded');

    // Dismissing top banner reveals the next highest priority (backup_failed)
    const top2 = selectTopAttentionBanner({
      summary: multiSummary,
      invalidPhonesCount: 3,
      dismissedUntil: { [top1!.dismissKey]: Infinity },
      nowMs: 1_000,
    });
    assert.equal(top2?.id, 'backup_failed');

    // Invalid phones banner preserves existing /customers?filter=invalid_phones behavior
    const onlyPhones = selectTopAttentionBanner({
      summary: makeSummary(),
      invalidPhonesCount: 4,
      dismissedUntil: {},
      nowMs: 1_000,
    });
    assert.equal(onlyPhones?.id, 'invalid_phones');
    assert.equal(onlyPhones?.target, '/customers?filter=invalid_phones');
    assert.equal(onlyPhones?.invalidPhonesCount, 4);

    // Snoozing suppresses until expiry, then re-surfaces automatically
    const snoozeExpiry = 1_000 + DEFAULT_ATTENTION_SNOOZE_MS;
    assert.equal(
      selectTopAttentionBanner({
        summary: makeSummary(),
        invalidPhonesCount: 4,
        dismissedUntil: { [onlyPhones!.dismissKey]: snoozeExpiry },
        nowMs: snoozeExpiry - 1,
      }),
      null,
      'banner stays hidden while snoozed',
    );
    assert.equal(
      selectTopAttentionBanner({
        summary: makeSummary(),
        invalidPhonesCount: 4,
        dismissedUntil: { [onlyPhones!.dismissKey]: snoozeExpiry },
        nowMs: snoozeExpiry,
      })?.id,
      'invalid_phones',
      'banner reappears once snooze expires',
    );

    // Changing invalid phone count creates a new dismissKey fingerprint so new alerts surface
    assert.equal(
      selectTopAttentionBanner({
        summary: makeSummary(),
        invalidPhonesCount: 5,
        dismissedUntil: { [onlyPhones!.dismissKey]: Infinity },
        nowMs: 1_000,
      })?.id,
      'invalid_phones',
      'updated invalid phone count resurfaces even after prior count was dismissed',
    );

    // 6. Store actions, deduplicated fetch, shared trigger, and session-boundary reset
    mockSummaryResponse = makeSummary({}, { backupOverdue: true });
    await Promise.all([
      useStoreHealthStore.getState().fetchSummary(),
      useStoreHealthStore.getState().fetchSummary(),
    ]);
    assert.equal(summaryFetchCount, 1, 'concurrent fetchSummary calls are deduplicated');
    assert.equal(useStoreHealthStore.getState().summary?.attention.backupOverdue, true);

    assert.equal(useStoreHealthStore.getState().doctorOpen, false);
    requestOpenStoreDoctor();
    assert.equal(useStoreHealthStore.getState().doctorOpen, true);
    assert.equal(OPEN_STORE_DOCTOR_EVENT, 'flo:open-store-doctor');

    useStoreHealthStore.getState().dismissBanner('backup_overdue');
    assert.equal(useStoreHealthStore.getState().dismissedUntil.backup_overdue, Infinity);

    notifySessionBoundary();
    assert.equal(useStoreHealthStore.getState().doctorOpen, false);
    assert.equal(useStoreHealthStore.getState().summary, null);
    assert.deepEqual(useStoreHealthStore.getState().dismissedUntil, {});

    // 7. Static wiring assertions across frontend entry points
    const statusBarSrc = fs.readFileSync(
      path.join(ROOT, 'frontend/src/components/layout/StatusBar.tsx'),
      'utf8',
    );
    const servicesCardSrc = fs.readFileSync(
      path.join(ROOT, 'frontend/src/components/layout/StatusBarServicesCard.tsx'),
      'utf8',
    );
    const diagnosticsPanelSrc = fs.readFileSync(
      path.join(ROOT, 'frontend/src/components/support/DiagnosticsPanel.tsx'),
      'utf8',
    );
    const layoutSrc = fs.readFileSync(
      path.join(ROOT, 'frontend/src/app/(dashboard)/layout.tsx'),
      'utf8',
    );

    assert.ok(
      statusBarSrc.includes('deriveStatusBarHealthPills'),
      'StatusBar derives health pills',
    );
    assert.ok(statusBarSrc.includes('requestOpenStoreDoctor'), 'StatusBar triggers Store Doctor');
    assert.ok(
      !/['"`]:?(3001|3002|3003)['"`]/.test(statusBarSrc) &&
        !/['"`]:?(3001|3002|3003)['"`]/.test(servicesCardSrc),
      'StatusBar never hardcodes :3001/:3002/:3003 ports',
    );
    assert.ok(
      diagnosticsPanelSrc.includes('requestOpenStoreDoctor'),
      'DiagnosticsPanel exposes Run Store Doctor trigger',
    );
    assert.ok(
      layoutSrc.includes('<StoreDoctorDialog />'),
      'Dashboard layout mounts StoreDoctorDialog',
    );
    assert.ok(
      layoutSrc.includes('{!isPos && <GlobalNotifications />}'),
      'GlobalNotifications stays suppressed on /pos and /kds',
    );

    console.log('All Store Health UI & Attention Strip tests passed.');
  } finally {
    Module._resolveFilename = originalResolveFilename;
    Module._load = originalLoad;
  }
}

run().catch((err) => {
  console.error('Store Health UI tests failed:', err);
  process.exit(1);
});
