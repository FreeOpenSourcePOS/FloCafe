#!/usr/bin/env node
/*
 * CI test sharding for the FloCafe "Core test suite" (`npm test`).
 *
 * The canonical, ordered suite list lives in package.json's "test" script as a
 * chain of `node scripts/run-test.cjs npm run test:<name>` invocations. This helper
 * reads that script at run time (so there is no second list to drift), balances
 * suites across shards with deterministic LPT (Longest Processing Time first)
 * bin-packing using measured suite durations, and runs this shard's subset with
 * the same `run-test.cjs` wrapper that `npm test` uses.
 *
 * Usage:
 *   SHARD_TOTAL=4 SHARD_INDEX=0 node scripts/ci/run-test-shard.cjs
 *
 * The `pretest` hook is intentionally NOT run here; CI runs it on shard 0, so
 * shard 0's initial load accounts for that overhead when SHARD_TOTAL > 1.
 */

'use strict';

const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

// Measured CI durations (seconds) for the heaviest suites so shards stay balanced.
// Unlisted or newly added suites receive DEFAULT_SUITE_WEIGHT automatically.
const DEFAULT_SUITE_WEIGHT = 1.5;
const SHARD_ZERO_PRETEST_OVERHEAD = 8;
const SUITE_WEIGHTS = Object.freeze({
  'test:dev-tooling': 57,
  'test:phase7-setup-i18n': 28,
  'test:sequence': 27,
  'test:audit-log': 22,
  'test:diagnostics': 20,
  'test:ordering-page': 16,
  'test:orders-search': 16,
  'test:printer': 16,
  'test:backup': 15,
  'test:variant-pos-surface': 15,
  'test:self-service-credentials': 14,
  'test:server-app-station-routing': 14,
  'test:integration-payments': 13,
  'test:shutdown-lifecycle': 13,
  'test:lint-engine': 12,
  'test:gateway': 12,
  'test:database-tools-api': 11,
  'test:orders-authz': 9,
  'test:newer-db-recovery': 9,
  'test:telemetry': 9,
  'test:raster': 8,
  'test:oxc-contributor-checks': 8,
  'test:currency': 7,
  'test:scheduled-orders': 7,
  'test:connect': 7,
  'test:security': 6,
  'test:kds-frontend-conflict': 6,
  'test:translations': 6,
  'test:cash-closures': 5,
  'test:phone-validation': 5,
});

function parseIntEnv(name, value, fallback, min) {
  if (value === undefined || value === '') return fallback;
  const n = Number(value);
  if (!Number.isInteger(n) || n < min) {
    console.error(`Invalid ${name}=${value}: expected an integer >= ${min}.`);
    process.exit(2);
  }
  return n;
}

function extractSuites(testScript) {
  const suitePattern = /(?:node\s+scripts\/run-test\.cjs\s+)?npm\s+run\s+(test:[\w-]+)/g;
  const suites = [];
  let match;
  while ((match = suitePattern.exec(testScript)) !== null) {
    if (!suites.includes(match[1])) suites.push(match[1]);
  }
  return suites;
}

function partitionSuites(
  suites,
  total,
  { weights = SUITE_WEIGHTS, defaultWeight = DEFAULT_SUITE_WEIGHT, initialLoads } = {},
) {
  const weighted = suites.map((suite, order) => ({
    suite,
    order,
    weight: typeof weights[suite] === 'number' ? weights[suite] : defaultWeight,
  }));

  const totalWeight = weighted.reduce((sum, item) => sum + item.weight, 0);
  const applyDefaultPretestOverhead =
    total > 1 && totalWeight > SHARD_ZERO_PRETEST_OVERHEAD * total;

  const buckets = Array.from({ length: total }, (_, idx) => ({
    load:
      Array.isArray(initialLoads) && typeof initialLoads[idx] === 'number'
        ? initialLoads[idx]
        : applyDefaultPretestOverhead && idx === 0
          ? SHARD_ZERO_PRETEST_OVERHEAD
          : 0,
    entries: [],
  }));

  // LPT: place heaviest suites first; break ties deterministically by package.json order.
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
      suites: bucket.entries.map((entry) => entry.suite),
    };
  });
}

function main() {
  const total = parseIntEnv('SHARD_TOTAL', process.env.SHARD_TOTAL, 2, 1);
  const index = parseIntEnv('SHARD_INDEX', process.env.SHARD_INDEX, 0, 0);
  if (index >= total) {
    console.error(`Invalid SHARD_INDEX=${index}: must be < SHARD_TOTAL=${total}.`);
    process.exit(2);
  }

  const packageJsonPath = path.join(__dirname, '..', '..', 'package.json');
  const pkg = JSON.parse(fs.readFileSync(packageJsonPath, 'utf8'));
  const testScript = pkg.scripts && pkg.scripts.test;
  if (typeof testScript !== 'string' || testScript.length === 0) {
    console.error('package.json has no "test" script to shard.');
    process.exit(2);
  }

  const suites = extractSuites(testScript);
  if (suites.length === 0) {
    console.error('Could not extract any test suites from package.json "test" script.');
    process.exit(2);
  }

  const shards = partitionSuites(suites, total);
  const mine = shards[index];
  console.log(
    `[test-shard] shard ${index}/${total}: ${mine.suites.length}/${suites.length} suites (est. ~${mine.estimatedSeconds}s).`,
  );

  let failed = false;
  for (const suite of mine.suites) {
    console.log(`\n=== [shard ${index}] ${suite} ===`);
    const result = spawnSync('node', ['scripts/run-test.cjs', 'npm', 'run', suite], {
      stdio: 'inherit',
      env: process.env,
    });
    if (result.error || result.signal || result.status !== 0) {
      console.error(`[shard ${index}] FAILED: ${suite}`);
      failed = true;
      break;
    }
  }

  process.exit(failed ? 1 : 0);
}

if (require.main === module) main();

module.exports = {
  DEFAULT_SUITE_WEIGHT,
  SHARD_ZERO_PRETEST_OVERHEAD,
  SUITE_WEIGHTS,
  extractSuites,
  partitionSuites,
};
