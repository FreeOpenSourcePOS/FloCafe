#!/usr/bin/env node
/*
 * Weighted Playwright browser E2E shard runner for CI.
 *
 * Playwright's built-in `--shard=i/N` splits specs alphabetically, which places
 * the heaviest specs onto the same shard. This helper discovers every browser
 * spec matching `frontend/playwright.config.ts` at run time (so new specs are
 * never missed), partitions them with deterministic LPT bin-packing, and
 * invokes Playwright on this shard's exact spec list.
 *
 * `--mode=all` boots `tests/e2e-server.cjs` once per shard and keeps it alive
 * across standard (serial), 100%-mocked (parallel), and tier (`--retries=0`)
 * invocations, tearing it down cleanly on completion, failure, or signal.
 *
 * Usage (from repository root or frontend/):
 *   SHARD_TOTAL=5 SHARD_INDEX=1 node scripts/ci/run-playwright-shard.cjs --mode=all
 *   SHARD_TOTAL=5 SHARD_INDEX=1 node scripts/ci/run-playwright-shard.cjs --mode=standard
 *   SHARD_TOTAL=5 SHARD_INDEX=1 node scripts/ci/run-playwright-shard.cjs --mode=tier
 */

'use strict';

const { spawn, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');

const REPO_ROOT = path.resolve(__dirname, '..', '..');
const FRONTEND_DIR = path.join(REPO_ROOT, 'frontend');
const E2E_DIR = path.join(FRONTEND_DIR, 'e2e');
const E2E_SERVER_SCRIPT = path.join(REPO_ROOT, 'tests', 'e2e-server.cjs');

const DEFAULT_SPEC_WEIGHT = 6;
// Account for extra suites attached to shard 1 (release regressions ~15s after shared Chromium)
// and shard 2 (demo browser tests ~25s) when sharding across >= 2 runners.
const DEFAULT_SHARD_OVERHEAD = Object.freeze([20, 25]);

// 100%-mocked API specs that intercept all `/api/**` calls and never touch SQLite.
// Must stay aligned with `MOCKED_PARALLEL_SPECS` in `frontend/playwright.config.ts`.
const MOCKED_PARALLEL_SPECS = Object.freeze(new Set(['e2e/settings-request-budget.spec.ts']));

// Measured CI durations (seconds) for the heaviest browser specs.
// Unlisted or newly added specs receive DEFAULT_SPEC_WEIGHT automatically.
const SPEC_WEIGHTS = Object.freeze({
  'e2e/qa-settings-receipts-printers.spec.ts': 103,
  'e2e/layout-integrity.spec.ts': 55,
  'e2e/orders-master-detail.spec.ts': 55,
  'e2e/equal-share-payments.spec.ts': 49,
  'e2e/guided-tour.spec.ts': 46,
  'e2e/settings-request-budget.spec.ts': 42,
  'e2e/checkout-discounts-disabled.spec.ts': 39,
  'e2e/customer-display-kds-readiness.spec.ts': 38,
  'e2e/scheduled-orders.spec.ts': 38,
  'e2e/floorplan-editor.spec.ts': 37,
  'e2e/session-auth-kds-regressions.spec.ts': 36,
  'e2e/pos-keyboard-shortcuts.spec.ts': 35,
  'e2e/selected-guest-checkout.spec.ts': 35,
  'e2e/multi-counter-ordering.spec.ts': 26,
  'e2e/guided-tour-settings.spec.ts': 24,
  'e2e/self-service-credentials-live.spec.ts': 22,
  'e2e/checkout-viewport-geometry.spec.ts': 21,
  'e2e/onboarding-walkthrough.spec.ts': 18,
  'e2e/order-attempt-storage.spec.ts': 17,
  'e2e/dark-calendar-inputs.spec.ts': 16,
  'e2e/server-app-ordering.spec.ts': 15,
  'e2e/settings-rbac-readonly-nav.spec.ts': 15,
  'e2e/diagnostics-checkout-recovery.spec.ts': 14,
  'e2e/diagnostics-screen.spec.ts': 14,
  'e2e/ops-admin/order-history.spec.ts': 13,
  'e2e/expenses.spec.ts': 12,
  'e2e/qa-settings-store-locale.spec.ts': 12,
  'e2e/staff-permission-editor.spec.ts': 12,
  'e2e/prepaid-payment-reconciliation.spec.ts': 11,
  'e2e/title-bar-platform.spec.ts': 11,
  'e2e/customer-display-pairing.spec.ts': 11,
  'e2e/auth.spec.ts': 10,
  'e2e/kds-kanban-skip-confirm.spec.ts': 10,
  'e2e/qa-settings-permissions-roles.spec.ts': 10,
  'e2e/qa-settings-tax.spec.ts': 9,
  'e2e/pos-order-type-tabs-i18n.spec.ts': 9,
  'e2e/ops-admin/dashboard-reconciliation.spec.ts': 9,
  'e2e/ops-admin/customers.spec.ts': 8,
  'e2e/qa-print-test-page.spec.ts': 8,
  'e2e/ops-admin/orders-lifecycle.spec.ts': 8,
  'e2e/rtl-setup-auth-settings.spec.ts': 8,
  'e2e/settings-subnav-attention.spec.ts': 8,
  'e2e/ops-admin/orders-appearance-hold.spec.ts': 7,
  'e2e/rtl-dashboard-pos-common.spec.ts': 7,
  'e2e/ops-admin/staff-roles.spec.ts': 6,
});

const STANDARD_GREP_INVERT =
  'FINDING:|a paid order offers a refund, and issuing it settles against the recorded sale|@ci-tier1|@ci-tier2';
const TIER_GREP = '@ci-tier1|@ci-tier2';
const TIER_GREP_INVERT =
  'FINDING:|a paid order offers a refund, and issuing it settles against the recorded sale';

// Relative to `frontend/`. Concurrent local shards set this so they do not clear each other's output.
const RESULTS_ROOT = process.env.PLAYWRIGHT_RESULTS_ROOT || 'test-results';

const SERVER_READY_TIMEOUT_MS = 120_000;
const SERVER_POLL_INTERVAL_MS = 200;
const SERVER_STOP_TIMEOUT_MS = 10_000;

function discoverBrowserSpecs() {
  const specs = [];
  function walk(dir) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(fullPath);
        continue;
      }
      if (!entry.isFile()) continue;
      if (!entry.name.endsWith('.spec.ts')) continue;
      if (entry.name.endsWith('.electron.spec.ts') || entry.name.endsWith('.demo.spec.ts')) {
        continue;
      }
      specs.push(path.relative(FRONTEND_DIR, fullPath).split(path.sep).join('/'));
    }
  }
  walk(E2E_DIR);
  specs.sort();
  return specs;
}

function partitionSpecs(specs, total) {
  const weighted = specs.map((spec, order) => ({
    spec,
    order,
    weight: typeof SPEC_WEIGHTS[spec] === 'number' ? SPEC_WEIGHTS[spec] : DEFAULT_SPEC_WEIGHT,
  }));

  const totalWeight = weighted.reduce((sum, item) => sum + item.weight, 0);
  const totalDefaultOverhead = DEFAULT_SHARD_OVERHEAD.reduce((sum, v) => sum + v, 0);
  const applyDefaultOverhead = total >= 2 && totalWeight > totalDefaultOverhead * total;

  const buckets = Array.from({ length: total }, (_, idx) => ({
    load:
      applyDefaultOverhead && idx < DEFAULT_SHARD_OVERHEAD.length ? DEFAULT_SHARD_OVERHEAD[idx] : 0,
    entries: [],
  }));

  weighted.sort((a, b) => b.weight - a.weight || a.order - b.order);

  for (const item of weighted) {
    let bestIndex = 0;
    for (let i = 1; i < buckets.length; i += 1) {
      if (buckets[i].load < buckets[bestIndex].load) {
        bestIndex = i;
      }
    }
    buckets[bestIndex].load += item.weight;
    buckets[bestIndex].entries.push(item);
  }

  return buckets.map((bucket) => {
    bucket.entries.sort((a, b) => a.order - b.order);
    return {
      estimatedSeconds: Math.round(bucket.load * 10) / 10,
      specs: bucket.entries.map((entry) => entry.spec),
    };
  });
}

function escapeSpecRegex(relativeSpecPath) {
  const escaped = relativeSpecPath.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return `(?:^|/)${escaped}$`;
}

function resolveMockedWorkers() {
  // Keep 2 workers on CI (2-4 vCPU) to avoid Chromium memory pressure while halving mocked runtime.
  if (process.env.CI) return 2;
  const cpuCount =
    typeof os.availableParallelism === 'function' ? os.availableParallelism() : os.cpus().length;
  return Math.max(2, Math.min(4, cpuCount || 2));
}

function hasMatchingPlaywrightTests(playwrightCli, project, modeArgs, specPatterns, env) {
  if (specPatterns.length === 0) return false;
  const listResult = spawnSync(
    process.execPath,
    [
      playwrightCli,
      'test',
      '--config=playwright.config.ts',
      `--project=${project}`,
      '--list',
      '--pass-with-no-tests',
      ...modeArgs,
      ...specPatterns,
    ],
    {
      cwd: FRONTEND_DIR,
      encoding: 'utf8',
      env,
      shell: false,
    },
  );
  if (listResult.error || listResult.status !== 0) {
    // Fail open to executing Playwright so loader/config errors surface normally.
    return true;
  }
  const output = `${listResult.stdout || ''}\n${listResult.stderr || ''}`;
  return !/\bTotal:\s*0\s+tests?\b/.test(output);
}

function parseIntEnv(name, value, fallback, min) {
  if (value === undefined || value === '') return fallback;
  const n = Number(value);
  if (!Number.isInteger(n) || n < min) {
    console.error(`Invalid ${name}=${value}: expected an integer >= ${min}.`);
    process.exit(2);
  }
  return n;
}

function parseArgs(argv) {
  let mode = 'standard';
  for (const arg of argv) {
    if (arg.startsWith('--mode=')) {
      mode = arg.slice('--mode='.length);
    } else {
      console.error(`Unknown argument: ${arg}`);
      process.exit(2);
    }
  }
  if (mode !== 'standard' && mode !== 'tier' && mode !== 'all') {
    console.error(`Invalid --mode=${mode}: expected "standard", "tier", or "all".`);
    process.exit(2);
  }
  return { mode };
}

function resolveServerUrls() {
  const kdsPort = process.env.E2E_KDS_PORT || '3002';
  const serverAppPort = process.env.E2E_SERVER_APP_PORT || '3003';
  const baseUrl = process.env.E2E_BASE_URL || 'http://127.0.0.1:3001';
  const kdsBaseUrl =
    process.env.E2E_KDS_BASE_URL ||
    (process.env.E2E_KDS_PORT ? `http://127.0.0.1:${kdsPort}` : process.env.KDS_BASE_URL) ||
    'http://127.0.0.1:3002';
  const serverAppBaseUrl =
    process.env.E2E_SERVER_APP_BASE_URL || `http://127.0.0.1:${serverAppPort}`;
  return { baseUrl, kdsBaseUrl, serverAppBaseUrl };
}

function probeHealth(healthUrl) {
  return new Promise((resolve) => {
    const req = http.get(healthUrl, { timeout: 2000 }, (res) => {
      res.resume();
      resolve(res.statusCode >= 200 && res.statusCode < 400);
    });
    req.on('timeout', () => {
      req.destroy();
      resolve(false);
    });
    req.on('error', () => resolve(false));
  });
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function startSharedE2eServer({ onSpawn } = {}) {
  const { baseUrl, kdsBaseUrl, serverAppBaseUrl } = resolveServerUrls();
  const healthUrl = `${serverAppBaseUrl}/api/health`;
  const allowReuse = !process.env.CI;

  const healthAlreadyUp = await probeHealth(healthUrl);
  if (healthAlreadyUp) {
    if (allowReuse) {
      console.log(`[playwright-shard] Reusing existing E2E server at ${healthUrl}`);
      return {
        child: null,
        stop: async () => {},
      };
    }
    throw new Error(
      `Pre-existing listener already responds healthy at ${healthUrl} while CI reuse is disabled; refusing to run Playwright against an unowned server.`,
    );
  }

  console.log(`[playwright-shard] Starting shared E2E server (${E2E_SERVER_SCRIPT})...`);
  const child = spawn(process.execPath, [E2E_SERVER_SCRIPT], {
    cwd: REPO_ROOT,
    stdio: ['ignore', 'inherit', 'inherit'],
    env: {
      ...process.env,
      E2E_TASK_LOCAL_PORTS: '1',
      E2E_BASE_URL: baseUrl,
      E2E_KDS_BASE_URL: kdsBaseUrl,
      E2E_SERVER_APP_BASE_URL: serverAppBaseUrl,
    },
    shell: false,
  });

  let exited = false;
  let exitCode = null;
  let exitSignal = null;
  let spawnError = null;
  const exitPromise = new Promise((resolve) => {
    child.once('error', (err) => {
      spawnError = err;
      exited = true;
      resolve();
    });
    child.once('exit', (code, signal) => {
      exitCode = code;
      exitSignal = signal;
      exited = true;
      resolve();
    });
  });

  let stopPromise = null;
  const stop = () => {
    if (stopPromise) return stopPromise;
    stopPromise = (async () => {
      if (exited) return;
      try {
        child.kill(process.platform === 'win32' ? undefined : 'SIGTERM');
      } catch {
        return;
      }
      let timer = null;
      const timeout = new Promise((resolve) => {
        timer = setTimeout(() => resolve('timeout'), SERVER_STOP_TIMEOUT_MS);
      });
      try {
        const outcome = await Promise.race([exitPromise.then(() => 'exited'), timeout]);
        if (outcome === 'timeout' && !exited) {
          try {
            child.kill('SIGKILL');
          } catch {
            // Ignore if already dead.
          }
          await exitPromise;
        }
      } finally {
        clearTimeout(timer);
      }
    })();
    return stopPromise;
  };

  const handle = { child, stop };
  if (typeof onSpawn === 'function') {
    onSpawn(handle);
  }

  const deadline = Date.now() + SERVER_READY_TIMEOUT_MS;
  while (Date.now() < deadline) {
    if (exited) {
      const detail = spawnError
        ? spawnError.message
        : `exit code ${exitCode ?? 'null'}, signal ${exitSignal ?? 'null'}`;
      throw new Error(`Shared E2E server exited before becoming healthy (${detail}).`);
    }
    if (await probeHealth(healthUrl)) {
      console.log(`[playwright-shard] Shared E2E server healthy at ${healthUrl}`);
      return handle;
    }
    await sleep(SERVER_POLL_INTERVAL_MS);
  }

  await stop();
  throw new Error(
    `Timed out after ${SERVER_READY_TIMEOUT_MS}ms waiting for shared E2E server at ${healthUrl}.`,
  );
}

function runPlaywrightAsync(playwrightCli, args, env, { onSpawn } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [playwrightCli, ...args], {
      cwd: FRONTEND_DIR,
      stdio: 'inherit',
      env,
      shell: false,
    });
    if (typeof onSpawn === 'function') {
      onSpawn(child);
    }
    child.once('error', reject);
    child.once('exit', (code, signal) => {
      if (signal) {
        resolve(1);
        return;
      }
      resolve(code ?? 1);
    });
  });
}

function buildRunPlan({ mode, selectedSpecs, playwrightCli, index1, total }) {
  const serialSpecs = selectedSpecs.filter((spec) => !MOCKED_PARALLEL_SPECS.has(spec));
  const mockedSpecs = selectedSpecs.filter((spec) => MOCKED_PARALLEL_SPECS.has(spec));
  const serialPatterns = serialSpecs.map(escapeSpecRegex);
  const mockedPatterns = mockedSpecs.map(escapeSpecRegex);
  const runs = [];

  if (mode === 'standard' || mode === 'all') {
    if (serialPatterns.length > 0) {
      const htmlDir =
        mode === 'standard' && process.env.PLAYWRIGHT_HTML_OUTPUT_DIR
          ? process.env.PLAYWRIGHT_HTML_OUTPUT_DIR
          : 'playwright-report/standard';
      runs.push({
        label: 'standard',
        htmlDir,
        args: [
          'test',
          '--config=playwright.config.ts',
          '--project=chromium',
          '--pass-with-no-tests',
          `--output=${RESULTS_ROOT}/standard`,
          `--grep-invert=${STANDARD_GREP_INVERT}`,
          ...serialPatterns,
        ],
      });
    }

    if (mockedPatterns.length > 0) {
      const workers = resolveMockedWorkers();
      const htmlDir =
        mode === 'standard' && serialPatterns.length === 0 && process.env.PLAYWRIGHT_HTML_OUTPUT_DIR
          ? process.env.PLAYWRIGHT_HTML_OUTPUT_DIR
          : 'playwright-report/standard-mocked';
      runs.push({
        label: `standard-mocked (workers=${workers})`,
        htmlDir,
        args: [
          'test',
          '--config=playwright.config.ts',
          '--project=chromium-mocked',
          `--workers=${workers}`,
          '--pass-with-no-tests',
          `--output=${RESULTS_ROOT}/standard-mocked`,
          `--grep-invert=${STANDARD_GREP_INVERT}`,
          ...mockedPatterns,
        ],
      });
    }
  }

  if (mode === 'tier' || mode === 'all') {
    const tierModeArgs = [
      '--retries=0',
      `--output=${RESULTS_ROOT}/tier`,
      `--grep=${TIER_GREP}`,
      `--grep-invert=${TIER_GREP_INVERT}`,
    ];
    const htmlDir =
      mode === 'tier' && process.env.PLAYWRIGHT_HTML_OUTPUT_DIR
        ? process.env.PLAYWRIGHT_HTML_OUTPUT_DIR
        : 'playwright-report/tier';
    const listEnv = {
      ...process.env,
      PLAYWRIGHT_HTML_OUTPUT_DIR: htmlDir,
      PLAYWRIGHT_SKIP_WEBSERVER: '1',
    };

    if (
      serialPatterns.length > 0 &&
      hasMatchingPlaywrightTests(playwrightCli, 'chromium', tierModeArgs, serialPatterns, listEnv)
    ) {
      runs.push({
        label: 'tier',
        htmlDir,
        args: [
          'test',
          '--config=playwright.config.ts',
          '--project=chromium',
          '--pass-with-no-tests',
          ...tierModeArgs,
          ...serialPatterns,
        ],
      });
    } else {
      console.log(
        `[playwright-shard] No tier tests registered in shard ${index1}/${total}; skipping tier pass.`,
      );
    }
  }

  return runs;
}

async function main() {
  const { mode } = parseArgs(process.argv.slice(2));
  const total = parseIntEnv('SHARD_TOTAL', process.env.SHARD_TOTAL, 5, 1);
  // 1-indexed to match Playwright's `--shard=i/N` and CI's `matrix.shard`.
  const index1 = parseIntEnv('SHARD_INDEX', process.env.SHARD_INDEX, 1, 1);
  if (index1 > total) {
    console.error(`Invalid SHARD_INDEX=${index1}: must be between 1 and SHARD_TOTAL=${total}.`);
    process.exit(2);
  }

  const allSpecs = discoverBrowserSpecs();
  if (allSpecs.length === 0) {
    console.error('No browser Playwright spec files found under frontend/e2e.');
    process.exit(2);
  }

  const shards = partitionSpecs(allSpecs, total);
  const mine = shards[index1 - 1];
  const selectedSpecs = mine.specs;

  console.log(
    `[playwright-shard] shard ${index1}/${total} (${mode}): ${selectedSpecs.length}/${allSpecs.length} spec file(s) (shard est. ~${mine.estimatedSeconds}s).`,
  );

  if (selectedSpecs.length === 0) {
    console.log(
      `[playwright-shard] No ${mode} specs assigned to shard ${index1}/${total}; skipping.`,
    );
    return;
  }

  const playwrightCli = path.join(FRONTEND_DIR, 'node_modules', '@playwright', 'test', 'cli.js');
  const runs = buildRunPlan({ mode, selectedSpecs, playwrightCli, index1, total });

  if (runs.length === 0) {
    console.log(
      `[playwright-shard] No ${mode} tests registered in shard ${index1}/${total}; skipping.`,
    );
    return;
  }

  // Manage one shared `tests/e2e-server.cjs` instance whenever multiple Playwright
  // invocations run in the same shard so the backend + SQLite fixture boot only once.
  const shouldManageSharedServer =
    runs.length > 1 &&
    process.env.PLAYWRIGHT_SKIP_WEBSERVER !== '1' &&
    fs.existsSync(E2E_SERVER_SCRIPT);

  let managedServer = null;
  let activePlaywright = null;
  let signalStopPromise = null;
  const onSignal = (sig) => {
    if (!signalStopPromise) {
      signalStopPromise = (async () => {
        if (activePlaywright) {
          try {
            activePlaywright.kill(process.platform === 'win32' ? undefined : sig);
          } catch {
            // Ignore if already exited.
          }
        }
        if (managedServer) await managedServer.stop();
        process.exit(sig === 'SIGINT' ? 130 : 143);
      })();
    }
  };

  if (shouldManageSharedServer) {
    process.on('SIGINT', onSignal);
    process.on('SIGTERM', onSignal);
  }

  let exitStatus = 0;
  try {
    if (shouldManageSharedServer) {
      managedServer = await startSharedE2eServer({
        onSpawn: (server) => {
          managedServer = server;
        },
      });
    }

    for (const run of runs) {
      if (signalStopPromise) break;
      console.log(`[playwright-shard] Running shard ${index1}/${total} stage: ${run.label}`);
      const env = {
        ...process.env,
        PLAYWRIGHT_HTML_OUTPUT_DIR: run.htmlDir,
        ...(shouldManageSharedServer ? { PLAYWRIGHT_SKIP_WEBSERVER: '1' } : {}),
      };
      let status;
      try {
        status = await runPlaywrightAsync(playwrightCli, run.args, env, {
          onSpawn: (child) => {
            activePlaywright = child;
          },
        });
      } finally {
        activePlaywright = null;
      }
      if (status !== 0) {
        exitStatus = status;
        break;
      }
    }
  } catch (error) {
    if (signalStopPromise) {
      await signalStopPromise;
      return;
    }
    throw error;
  } finally {
    if (shouldManageSharedServer) {
      process.removeListener('SIGINT', onSignal);
      process.removeListener('SIGTERM', onSignal);
    }
    if (signalStopPromise) {
      await signalStopPromise;
    } else if (managedServer) {
      await managedServer.stop();
    }
  }

  process.exit(exitStatus);
}

if (require.main === module) {
  main().catch((error) => {
    console.error(error);
    process.exit(1);
  });
}

module.exports = {
  MOCKED_PARALLEL_SPECS,
  SPEC_WEIGHTS,
  TIER_GREP_INVERT,
  buildRunPlan,
  discoverBrowserSpecs,
  escapeSpecRegex,
  partitionSpecs,
  resolveMockedWorkers,
};
