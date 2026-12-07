#!/usr/bin/env node
/*
 * Weighted Playwright browser E2E shard runner for CI.
 *
 * Playwright's built-in `--shard=i/N` splits specs alphabetically, which places
 * the heaviest specs (`e2e/guided-tour.spec.ts` + `e2e/layout-integrity.spec.ts`)
 * onto the same shard (~10m vs ~4.5m on sibling shards). This helper discovers
 * every browser spec matching `frontend/playwright.config.ts` at run time (so new
 * specs are never missed), partitions them with deterministic LPT bin-packing,
 * and invokes Playwright on this shard's exact spec list.
 *
 * Usage (from repository root or frontend/):
 *   SHARD_TOTAL=5 SHARD_INDEX=1 node scripts/ci/run-playwright-shard.cjs --mode=standard
 *   SHARD_TOTAL=5 SHARD_INDEX=1 node scripts/ci/run-playwright-shard.cjs --mode=tier
 */

'use strict';

const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const REPO_ROOT = path.resolve(__dirname, '..', '..');
const FRONTEND_DIR = path.join(REPO_ROOT, 'frontend');
const E2E_DIR = path.join(FRONTEND_DIR, 'e2e');

const DEFAULT_SPEC_WEIGHT = 6;
// Account for extra suites attached to shard 1 (release regressions ~45s)
// and shard 2 (demo browser tests ~25s) when sharding across >= 2 runners.
const DEFAULT_SHARD_OVERHEAD = Object.freeze([45, 25]);

// Measured CI durations (seconds) for the heaviest browser specs.
// Unlisted or newly added specs receive DEFAULT_SPEC_WEIGHT automatically.
const SPEC_WEIGHTS = Object.freeze({
  'e2e/guided-tour.spec.ts': 341,
  'e2e/layout-integrity.spec.ts': 103,
  'e2e/qa-settings-receipts-printers.spec.ts': 103,
  'e2e/settings-request-budget.spec.ts': 79,
  'e2e/orders-master-detail.spec.ts': 53,
  'e2e/equal-share-payments.spec.ts': 49,
  'e2e/checkout-discounts-disabled.spec.ts': 39,
  'e2e/customer-display-kds-readiness.spec.ts': 38,
  'e2e/scheduled-orders.spec.ts': 38,
  'e2e/floorplan-editor.spec.ts': 37,
  'e2e/session-auth-kds-regressions.spec.ts': 36,
  'e2e/pos-keyboard-shortcuts.spec.ts': 34,
  'e2e/selected-guest-checkout.spec.ts': 32,
  'e2e/multi-counter-ordering.spec.ts': 29,
  'e2e/self-service-credentials-live.spec.ts': 22,
  'e2e/checkout-viewport-geometry.spec.ts': 21,
  'e2e/ops-admin/order-history.spec.ts': 19,
  'e2e/onboarding-walkthrough.spec.ts': 18,
  'e2e/order-attempt-storage.spec.ts': 17,
  'e2e/dark-calendar-inputs.spec.ts': 16,
  'e2e/server-app-ordering.spec.ts': 15,
  'e2e/settings-rbac-readonly-nav.spec.ts': 15,
  'e2e/diagnostics-checkout-recovery.spec.ts': 14,
  'e2e/diagnostics-screen.spec.ts': 14,
  'e2e/qa-settings-store-locale.spec.ts': 12,
  'e2e/staff-permission-editor.spec.ts': 12,
  'e2e/ops-admin/orders-appearance-hold.spec.ts': 12,
  'e2e/prepaid-payment-reconciliation.spec.ts': 11,
  'e2e/rtl-dashboard-pos-common.spec.ts': 11,
  'e2e/expenses.spec.ts': 11,
  'e2e/title-bar-platform.spec.ts': 11,
  'e2e/customer-display-pairing.spec.ts': 11,
  'e2e/auth.spec.ts': 10,
  'e2e/kds-kanban-skip-confirm.spec.ts': 10,
  'e2e/qa-settings-permissions-roles.spec.ts': 10,
  'e2e/ops-admin/staff-roles.spec.ts': 9,
  'e2e/qa-settings-tax.spec.ts': 9,
  'e2e/pos-order-type-tabs-i18n.spec.ts': 9,
  'e2e/i18n-batch-5e.spec.ts': 9,
  'e2e/ops-admin/dashboard-reconciliation.spec.ts': 9,
  'e2e/ops-admin/customers.spec.ts': 8,
  'e2e/qa-print-test-page.spec.ts': 8,
  'e2e/ops-admin/orders-lifecycle.spec.ts': 8,
});

const STANDARD_GREP_INVERT =
  'FINDING:|a paid order offers a refund, and issuing it settles against the recorded sale|@ci-tier1|@ci-tier2';
const TIER_GREP = '@ci-tier1|@ci-tier2';
const TIER_GREP_INVERT =
  'FINDING:|a paid order offers a refund, and issuing it settles against the recorded sale';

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

function hasMatchingPlaywrightTests(playwrightCli, modeArgs, specPatterns, env) {
  const listResult = spawnSync(
    process.execPath,
    [
      playwrightCli,
      'test',
      '--config=playwright.config.ts',
      '--project=chromium',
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
  if (mode !== 'standard' && mode !== 'tier') {
    console.error(`Invalid --mode=${mode}: expected "standard" or "tier".`);
    process.exit(2);
  }
  return { mode };
}

function main() {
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
  const specPatterns = selectedSpecs.map(escapeSpecRegex);
  const modeArgs =
    mode === 'tier'
      ? [
          '--retries=0',
          '--output=test-results/tier',
          `--grep=${TIER_GREP}`,
          `--grep-invert=${TIER_GREP_INVERT}`,
        ]
      : ['--output=test-results/standard', `--grep-invert=${STANDARD_GREP_INVERT}`];

  const env = {
    ...process.env,
    PLAYWRIGHT_HTML_OUTPUT_DIR:
      process.env.PLAYWRIGHT_HTML_OUTPUT_DIR ||
      (mode === 'tier' ? 'playwright-report/tier' : 'playwright-report/standard'),
  };

  if (mode === 'tier' && !hasMatchingPlaywrightTests(playwrightCli, modeArgs, specPatterns, env)) {
    console.log(
      `[playwright-shard] No ${mode} tests registered in shard ${index1}/${total}; skipping.`,
    );
    return;
  }

  const args = [
    playwrightCli,
    'test',
    '--config=playwright.config.ts',
    '--project=chromium',
    '--pass-with-no-tests',
    ...modeArgs,
    ...specPatterns,
  ];

  const result = spawnSync(process.execPath, args, {
    cwd: FRONTEND_DIR,
    stdio: 'inherit',
    env,
    shell: false,
  });

  if (result.error) {
    console.error(result.error);
    process.exit(1);
  }
  process.exit(result.status ?? 1);
}

if (require.main === module) main();

module.exports = {
  discoverBrowserSpecs,
  escapeSpecRegex,
  partitionSpecs,
};
