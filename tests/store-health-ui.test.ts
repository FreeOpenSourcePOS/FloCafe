/**
 * Frontend logic & wiring tests for Status Bar multi-service health pills,
 * GlobalNotifications priority-capped attention strip (max 1 banner, dismiss/snooze),
 * and Store Doctor shared trigger contract.
 *
 * Run: npm run test:store-health-ui
 */

import assert from 'node:assert/strict';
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
const frontendReact = frontendRequire('react');
const frontendReactJsxRuntime = frontendRequire('react/jsx-runtime');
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
      lanTlsSeverity: null,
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
  let customApiGet: (() => Promise<{ data: StoreDoctorRuntimeSummary }>) | null = null;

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
    try {
      return originalResolveFilename.call(this, request, parent, ...rest);
    } catch {
      return frontendRequire.resolve(request);
    }
  };

  Module._load = function (request: string, parent: any, isMain: boolean) {
    if (request === '@/lib/api') {
      return {
        __esModule: true,
        default: {
          get: async () => {
            summaryFetchCount += 1;
            if (customApiGet) return customApiGet();
            return { data: mockSummaryResponse };
          },
        },
      };
    }
    if (request === 'react') return frontendReact;
    if (request === 'react/jsx-runtime') return frontendReactJsxRuntime;
    if (request === 'lucide-react') return new Proxy({}, { get: () => () => null });
    if (request === 'use-intl') {
      return {
        __esModule: true,
        useTranslations: (ns: string) => (key: string, params?: Record<string, string | number>) =>
          params ? `${ns}.${key}:${JSON.stringify(params)}` : `${ns}.${key}`,
      };
    }
    return originalLoad.apply(this, arguments as any);
  };

  try {
    const storePath = require.resolve('../frontend/src/store/store-health');
    delete require.cache[storePath];
    const {
      DEFAULT_ATTENTION_SNOOZE_MS,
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

    // 3. Status Bar LAN TLS warning and failure pill states
    const lanWarn = deriveStatusBarHealthPills(makeSummary({}, { lanIpChanged: true }));
    assert.equal(lanWarn.servicesPill.status, 'warn');
    assert.equal(lanWarn.servicesPill.lanAttention, true);
    assert.equal(lanWarn.servicesPill.lanSeverity, 'warn');

    const lanFail = deriveStatusBarHealthPills(
      makeSummary({}, { lanTlsAttention: true, lanTlsSeverity: 'fail' }),
    );
    assert.equal(lanFail.servicesPill.status, 'fail');
    assert.equal(lanFail.servicesPill.lanAttention, true);
    assert.equal(lanFail.servicesPill.lanSeverity, 'fail');

    // 4. Status Bar right-rail attention pill priority: backup_failed > offline > integration fail > backup_overdue
    const offlinePill = deriveStatusBarHealthPills(
      makeSummary({}, { offlineMode: true }),
    ).attentionPill;
    assert.equal(offlinePill?.kind, 'offline');
    assert.equal(offlinePill?.target, '/settings?tab=privacy');
    assert.equal(offlinePill?.requiredPermission, 'offline-mode.manage');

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
    assert.equal(integrationPill?.requiredPermission, 'whatsapp.manage');

    // 4b. Multiple integration alerts emit separate candidates so dismissing one surfaces the next
    const multiIntSummary = makeSummary(
      { overallStatus: 'fail' },
      {
        integrationAttention: [
          { id: 'whatsapp', target: '/settings?tab=whatsapp', status: 'fail' },
          { id: 'cloud', target: '/settings?tab=cloud', status: 'fail' },
          { id: 'connect', target: '/settings?tab=mobile-access', status: 'warn' },
        ],
      },
    );
    const multiIntCandidates = deriveAttentionStripCandidates({
      summary: multiIntSummary,
      invalidPhonesCount: 0,
    });
    assert.equal(multiIntCandidates.length, 3);
    assert.deepEqual(
      multiIntCandidates.map((c) => c.integrationId),
      ['whatsapp', 'cloud', 'connect'],
    );
    assert.deepEqual(
      multiIntCandidates.map((c) => c.requiredPermission),
      ['whatsapp.manage', 'cloud.manage', 'mobile-access.manage'],
    );
    const afterDismissWa = selectTopAttentionBanner({
      summary: multiIntSummary,
      invalidPhonesCount: 0,
      dismissedUntil: { [multiIntCandidates[0].dismissKey]: Infinity },
      nowMs: 1_000,
    });
    assert.equal(
      afterDismissWa?.integrationId,
      'cloud',
      'dismissing WhatsApp alert promotes remaining FloCloud alert',
    );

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

    useStoreHealthStore.getState().dismissBanner('backup_overdue');
    assert.equal(useStoreHealthStore.getState().dismissedUntil.backup_overdue, Infinity);

    notifySessionBoundary();
    assert.equal(useStoreHealthStore.getState().doctorOpen, false);
    assert.equal(useStoreHealthStore.getState().summary, null);
    assert.deepEqual(useStoreHealthStore.getState().dismissedUntil, {});

    // 7. LAN TLS banner severity and dismissKey stay decoupled from unrelated overallStatus failures
    const lanWarnWithUnrelatedFail = makeSummary(
      { overallStatus: 'fail' },
      {
        lanTlsAttention: true,
        lanTlsSeverity: 'warn',
        integrationAttention: [
          { id: 'whatsapp', target: '/settings?tab=whatsapp', status: 'fail' },
        ],
      },
    );
    const lanWarnCandidate = deriveAttentionStripCandidates({
      summary: lanWarnWithUnrelatedFail,
      invalidPhonesCount: 0,
    }).find((c) => c.id === 'lan_tls_attention');
    assert.equal(lanWarnCandidate?.severity, 'warn');
    assert.equal(lanWarnCandidate?.dismissKey, 'lan_tls_attention:warn');

    const dismissedMap = { [lanWarnCandidate!.dismissKey]: Infinity };
    const lanWarnAfterUnrelatedFix = makeSummary(
      { overallStatus: 'warn' },
      { lanTlsAttention: true, lanTlsSeverity: 'warn' },
    );
    assert.equal(
      selectTopAttentionBanner({
        summary: lanWarnAfterUnrelatedFix,
        invalidPhonesCount: 0,
        dismissedUntil: dismissedMap,
        nowMs: 1_000,
      }),
      null,
      'dismissed warn-level LAN TLS banner does not resurface when unrelated failures clear',
    );

    const lanFailCandidate = deriveAttentionStripCandidates({
      summary: makeSummary(
        { overallStatus: 'fail' },
        { lanTlsAttention: true, lanTlsSeverity: 'fail' },
      ),
      invalidPhonesCount: 0,
    }).find((c) => c.id === 'lan_tls_attention');
    assert.equal(lanFailCandidate?.severity, 'fail');
    assert.equal(lanFailCandidate?.dismissKey, 'lan_tls_attention:fail');

    const lanIpAndFailCandidates = deriveAttentionStripCandidates({
      summary: makeSummary(
        { overallStatus: 'fail' },
        { lanIpChanged: true, lanTlsAttention: true, lanTlsSeverity: 'fail' },
      ),
      invalidPhonesCount: 0,
    });
    assert.equal(lanIpAndFailCandidates[0]?.id, 'lan_tls_attention');
    assert.equal(lanIpAndFailCandidates[0]?.severity, 'fail');
    assert.equal(lanIpAndFailCandidates[0]?.dismissKey, 'lan_tls_attention:fail');

    // 8. In-flight fetchSummary started before session boundary does not commit stale summary
    let resolveStaleFetch!: (value: { data: StoreDoctorRuntimeSummary }) => void;
    customApiGet = () =>
      new Promise<{ data: StoreDoctorRuntimeSummary }>((resolve) => {
        resolveStaleFetch = resolve;
      });
    const staleFetchPromise = useStoreHealthStore.getState().fetchSummary();
    notifySessionBoundary();
    resolveStaleFetch({ data: makeSummary({}, { backupFailed: true }) });
    await staleFetchPromise;
    assert.equal(
      useStoreHealthStore.getState().summary,
      null,
      'stale in-flight summary from prior session is discarded after reset',
    );

    customApiGet = null;
    mockSummaryResponse = makeSummary({}, { offlineMode: true });
    await useStoreHealthStore.getState().fetchSummary();
    assert.equal(
      useStoreHealthStore.getState().summary?.attention.offlineMode,
      true,
      'fresh post-reset fetchSummary commits normally',
    );

    // 8b. Revoking support.use clears summary, closes doctor, and discards in-flight fetches
    let resolveRevokedFetch!: (value: { data: StoreDoctorRuntimeSummary }) => void;
    customApiGet = () =>
      new Promise<{ data: StoreDoctorRuntimeSummary }>((resolve) => {
        resolveRevokedFetch = resolve;
      });
    useStoreHealthStore.getState().openDoctor();
    const revokedFetchPromise = useStoreHealthStore.getState().fetchSummary();
    useStoreHealthStore.getState().setSummary(null);
    assert.equal(useStoreHealthStore.getState().summary, null);
    assert.equal(useStoreHealthStore.getState().doctorOpen, false);
    resolveRevokedFetch({ data: makeSummary({}, { backupFailed: true }) });
    await revokedFetchPromise;
    assert.equal(
      useStoreHealthStore.getState().summary,
      null,
      'in-flight summary is discarded after setSummary(null)',
    );

    // 8c. Non-null setSummary (e.g. post-remediation applyReport) invalidates older in-flight polls
    let resolveBackgroundPoll!: (value: { data: StoreDoctorRuntimeSummary }) => void;
    customApiGet = () =>
      new Promise<{ data: StoreDoctorRuntimeSummary }>((resolve) => {
        resolveBackgroundPoll = resolve;
      });
    const bgPollPromise = useStoreHealthStore.getState().fetchSummary();
    useStoreHealthStore.getState().setSummary(makeSummary({}, { backupOverdue: false }));
    assert.equal(useStoreHealthStore.getState().loading, false);
    assert.equal(useStoreHealthStore.getState().summary?.attention.backupOverdue, false);
    resolveBackgroundPoll({ data: makeSummary({}, { backupOverdue: true }) });
    await bgPollPromise;
    assert.equal(
      useStoreHealthStore.getState().summary?.attention.backupOverdue,
      false,
      'older in-flight fetchSummary does not overwrite fresher non-null setSummary',
    );
    customApiGet = null;

    // 8d. Consecutive fetch failures mark store health stale and degrade services pill status
    useStoreHealthStore.getState().setSummary(makeSummary());
    assert.equal(useStoreHealthStore.getState().stale, false);
    assert.equal(useStoreHealthStore.getState().consecutiveErrors, 0);
    assert.ok(typeof useStoreHealthStore.getState().lastFetchedAt === 'number');
    customApiGet = () => Promise.reject(new Error('network down'));
    await useStoreHealthStore.getState().fetchSummary();
    assert.equal(useStoreHealthStore.getState().consecutiveErrors, 1);
    assert.equal(
      useStoreHealthStore.getState().stale,
      false,
      'single transient error is not stale yet',
    );
    await useStoreHealthStore.getState().fetchSummary();
    assert.equal(useStoreHealthStore.getState().consecutiveErrors, 2);
    assert.equal(
      useStoreHealthStore.getState().stale,
      true,
      '2 consecutive errors mark health stale',
    );

    const stalePills = deriveStatusBarHealthPills(useStoreHealthStore.getState().summary, null, {
      stale: true,
    });
    assert.equal(
      stalePills.servicesPill.status,
      'unknown',
      'stale summary without Electron IPC degrades services pill away from false-green healthy',
    );
    assert.equal(stalePills.servicesPill.stale, true);

    customApiGet = null;
    mockSummaryResponse = makeSummary();
    await useStoreHealthStore.getState().fetchSummary();
    assert.equal(useStoreHealthStore.getState().stale, false, 'successful fetch clears stale flag');
    assert.equal(useStoreHealthStore.getState().consecutiveErrors, 0);

    // 9. Rendered StatusBarServicesCard displays runtime ports from props (never hardcoded defaults)
    const React = frontendReact as typeof import('react');
    const { renderToStaticMarkup } = frontendRequire(
      'react-dom/server',
    ) as typeof import('react-dom/server');
    const { StatusBarAttentionChip, StatusBarServicesCard } =
      require('../frontend/src/components/layout/StatusBarServicesCard') as typeof import('../frontend/src/components/layout/StatusBarServicesCard');
    const customPortPills = deriveStatusBarHealthPills(
      makeSummary({
        services: [
          {
            id: 'api',
            running: true,
            enabled: true,
            port: 4101,
            httpsPort: null,
            connectedClients: null,
          },
          {
            id: 'kds',
            running: true,
            enabled: true,
            port: 4102,
            httpsPort: null,
            connectedClients: 3,
          },
          {
            id: 'server_app',
            running: true,
            enabled: true,
            port: 4103,
            httpsPort: null,
            connectedClients: 2,
          },
        ],
      }),
    );
    const servicesCardHtml = renderToStaticMarkup(
      React.createElement(StatusBarServicesCard, {
        servicesPill: customPortPills.servicesPill,
        onRunDoctor: () => requestOpenStoreDoctor(),
      }),
    );
    assert.ok(servicesCardHtml.includes(':4101'), 'renders runtime API port');
    assert.ok(servicesCardHtml.includes(':4102'), 'renders runtime KDS port');
    assert.ok(servicesCardHtml.includes(':4103'), 'renders runtime Server App port');
    assert.ok(!servicesCardHtml.includes(':3001'), 'does not hardcode default API port');
    assert.ok(!servicesCardHtml.includes(':3002'), 'does not hardcode default KDS port');
    assert.ok(!servicesCardHtml.includes(':3003'), 'does not hardcode default Server App port');

    const lanWarnCardHtml = renderToStaticMarkup(
      React.createElement(StatusBarServicesCard, {
        servicesPill: lanWarn.servicesPill,
        onRunDoctor: () => requestOpenStoreDoctor(),
      }),
    );
    assert.ok(lanWarnCardHtml.includes('storeDoctor.lanHttpsWarn'));
    assert.ok(lanWarnCardHtml.includes('bg-amber-50'));
    assert.ok(!lanWarnCardHtml.includes('storeDoctor.lanHttpsFail'));

    const lanFailCardHtml = renderToStaticMarkup(
      React.createElement(StatusBarServicesCard, {
        servicesPill: lanFail.servicesPill,
        onRunDoctor: () => requestOpenStoreDoctor(),
      }),
    );
    assert.ok(lanFailCardHtml.includes('storeDoctor.lanHttpsFail'));
    assert.ok(lanFailCardHtml.includes('bg-red-50'));
    assert.ok(!lanFailCardHtml.includes('storeDoctor.lanHttpsWarn'));
    assert.ok(lanFailCardHtml.includes('btn-telemetry-run-store-doctor'));

    // StatusBarAttentionChip renders non-clickable span when user lacks both target and doctor permissions
    const unpermittedChipHtml = renderToStaticMarkup(
      React.createElement(StatusBarAttentionChip, {
        pill: offlinePill!,
        canNavigate: false,
        canOpenDoctor: false,
        onNavigate: () => {},
        onOpenDoctor: () => {},
      }),
    );
    assert.ok(
      unpermittedChipHtml.startsWith('<span'),
      'unpermitted attention pill renders non-clickable span',
    );
    assert.ok(
      !unpermittedChipHtml.includes('<button'),
      'unpermitted attention pill does not render dead button',
    );

    const fallbackDoctorChipHtml = renderToStaticMarkup(
      React.createElement(StatusBarAttentionChip, {
        pill: offlinePill!,
        canNavigate: false,
        canOpenDoctor: true,
        onNavigate: () => {},
        onOpenDoctor: () => {},
      }),
    );
    assert.ok(
      fallbackDoctorChipHtml.startsWith('<button'),
      'attention pill falls back to Store Doctor when permitted',
    );

    const gatedCardHtml = renderToStaticMarkup(
      React.createElement(StatusBarServicesCard, {
        servicesPill: lanWarn.servicesPill,
      }),
    );
    assert.ok(
      !gatedCardHtml.includes('btn-telemetry-run-store-doctor'),
      'Run Store Doctor button is hidden when onRunDoctor is omitted',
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
