#!/usr/bin/env node
/*
 * CI test sharding for the FloCafe "Core test suite" (`npm test`).
 *
 * The canonical, ordered suite list lives in package.json's "test" script as a
 * chain of `node scripts/run-test.cjs npm run test:<name>` invocations. This helper
 * reads that script at run time (so there is no second list to drift), balances
 * suites across shards with deterministic LPT (Longest Processing Time first)
 * bin-packing using measured suite durations, and executes each suite's leaf test
 * commands directly from Node (handling exit code 77 in-process, verifying Electron's
 * better-sqlite3 binding once per shard, and launching tsx via `node --import tsx`).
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
const { pathToFileURL } = require('node:url');

// Measured post-Phase-1 durations (seconds) for the heaviest suites so shards stay balanced.
// Unlisted or newly added suites receive DEFAULT_SUITE_WEIGHT automatically.
const DEFAULT_SUITE_WEIGHT = 1.0;
const SHARD_ZERO_PRETEST_OVERHEAD = 8;
const SUITE_WEIGHTS = Object.freeze({
  'test:phase2': 45,
  'test:sequence': 35,
  'test:orders-search': 32,
  'test:audit-log': 23,
  'test:lint-engine': 20,
  'test:diagnostics': 19,
  'test:ordering-page': 16,
  'test:phase7-setup-i18n': 16,
  'test:self-service-credentials': 15,
  'test:backup': 15,
  'test:printer': 15,
  'test:server-app-station-routing': 13,
  'test:gateway': 12,
  'test:shutdown-lifecycle': 12,
  'test:database-tools-api': 12,
  'test:integration-payments': 10,
  'test:dev-tooling': 10,
  'test:newer-db-recovery': 10,
  'test:orders-authz': 9,
  'test:release-config': 8,
  'test:security': 8,
  'test:translations': 7,
  'test:telemetry': 7,
  'test:scheduled-orders': 6,
  'test:connect': 6,
  'test:cash-closures': 6,
  'test:currency': 5,
  'test:inventory-ledger': 5,
  'test:variant-pos-surface': 5,
  'test:devex-tooling-ratchets': 4,
  'test:cancel-override': 4,
  'test:reports-export': 4,
  'test:phone-validation': 4,
  'test:issue-terminal-state-guards': 4,
  'test:local-backup': 4,
  'test:financial-safety-remediation': 4,
  'test:cloud-password-recovery': 4,
  'test:demo-mode': 3,
  'test:cash-sessions': 3,
  'test:thermal-capabilities': 3,
  'test:refunds': 3,
  'test:order-audit-log': 3,
  'test:schema-health': 3,
  'test:raster': 3,
  'test:oxc-contributor-checks': 3,
  'test:expenses': 3,
  'test:server-app-server-role': 3,
  'test:unit-batch': 2,
});

const SHELL_META_RE = /[|&;<>`$"'\n\r*?()[\]{}\\]/;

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

function splitTopLevelAnd(command) {
  const segments = [];
  let current = '';
  let quote = null;
  for (let i = 0; i < command.length; i += 1) {
    const ch = command[i];
    if (quote) {
      current += ch;
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      current += ch;
      continue;
    }
    if (ch === '&' && command[i + 1] === '&') {
      segments.push(current.trim());
      current = '';
      i += 1;
      continue;
    }
    current += ch;
  }
  if (current.trim().length > 0) segments.push(current.trim());
  return segments;
}

function expandSuiteLeaves(suiteName, scripts, visiting = new Set()) {
  if (visiting.has(suiteName)) {
    throw new Error(`Circular npm test script reference detected: ${suiteName}`);
  }
  const command = scripts && scripts[suiteName];
  if (typeof command !== 'string' || command.trim().length === 0) {
    throw new Error(`Suite "${suiteName}" is missing from package.json scripts.`);
  }

  visiting.add(suiteName);
  const leaves = [];
  try {
    for (const rawSegment of splitTopLevelAnd(command)) {
      const segment = rawSegment.trim();
      if (!segment) continue;
      const nestedMatch = segment.match(
        /^(?:node\s+scripts\/run-test\.cjs\s+)?npm\s+run\s+(test(?::[\w:-]+)?)$/,
      );
      if (nestedMatch && typeof scripts[nestedMatch[1]] === 'string') {
        leaves.push(...expandSuiteLeaves(nestedMatch[1], scripts, visiting));
      } else {
        leaves.push(segment.replace(/^node\s+scripts\/run-test\.cjs\s+/, ''));
      }
    }
  } finally {
    visiting.delete(suiteName);
  }
  return leaves;
}

function tokenizeSimpleCommand(segment) {
  if (!segment || SHELL_META_RE.test(segment)) return null;
  const tokens = segment.trim().split(/\s+/).filter(Boolean);
  return tokens.length > 0 ? tokens : null;
}

function withNodeModulesBinInPath(baseEnv, repoRoot) {
  const env = { ...baseEnv };
  const binDir = path.join(repoRoot, 'node_modules', '.bin');
  const pathKey = Object.keys(env).find((key) => key.toLowerCase() === 'path') || 'PATH';
  const currentPath = env[pathKey] || '';
  env[pathKey] = currentPath ? `${binDir}${path.delimiter}${currentPath}` : binDir;
  return env;
}

function createShardExecutor(repoRoot, baseEnv = process.env) {
  let tsxTooling = null;
  let electronRunner = null;
  let electronGuiPath = null;
  let sqliteVerified = baseEnv.FLO_SQLITE_VERIFIED === '1';
  let distBuilt = baseEnv.FLO_DIST_BUILT === '1';

  function getTsxTooling() {
    if (!tsxTooling) {
      tsxTooling = {
        tsxLoader: pathToFileURL(require.resolve('tsx', { paths: [repoRoot] })).href,
        registerTsx: path.resolve(repoRoot, 'tests', 'register-tsx.cjs'),
        testsTsconfig: path.resolve(repoRoot, 'tests', 'tsconfig.json'),
      };
    }
    return tsxTooling;
  }

  function ensureElectronRunnerReady() {
    if (!electronRunner) {
      electronRunner = require(path.resolve(repoRoot, 'tests', 'run-electron-node-test.cjs'));
    }
    if (!sqliteVerified) {
      const check = electronRunner.ensureBetterSqlite3();
      if (!check.ok) {
        return { ok: false, status: check.status ?? 1 };
      }
      sqliteVerified = true;
    }
    return { ok: true, runner: electronRunner };
  }

  function getElectronGuiPath() {
    if (!electronGuiPath) {
      electronGuiPath = require(require.resolve('electron', { paths: [repoRoot] }));
    }
    return electronGuiPath;
  }

  function sharedEnv(extra = {}) {
    const env = { ...baseEnv, ...extra };
    if (sqliteVerified) env.FLO_SQLITE_VERIFIED = '1';
    if (distBuilt) env.FLO_DIST_BUILT = '1';
    return env;
  }

  function finalizeResult(result) {
    if (result.error) {
      console.error(result.error.message);
      return false;
    }
    if (result.signal) {
      console.error(`Process killed by signal: ${result.signal}`);
      return false;
    }
    if (result.status === 77) {
      console.log('  ⏭ Skipped (ABI mismatch)');
      return true;
    }
    return result.status === 0;
  }

  function runLeaf(segment) {
    const tokens = tokenizeSimpleCommand(segment);

    if (tokens) {
      // 1. Electron-node leaf: one-shot better-sqlite3 verification + direct Electron spawn.
      if (
        tokens[0] === 'node' &&
        (tokens[1] === 'tests/run-electron-node-test.cjs' ||
          tokens[1] === './tests/run-electron-node-test.cjs') &&
        tokens.length >= 3
      ) {
        const ready = ensureElectronRunnerReady();
        if (!ready.ok) return false;
        const { electronPath, tsxLoader, registerTsx, testsTsconfig } = ready.runner;
        const result = spawnSync(
          electronPath,
          ['--import', tsxLoader, '-r', registerTsx, ...tokens.slice(2)],
          {
            cwd: repoRoot,
            stdio: 'inherit',
            env: sharedEnv({
              ELECTRON_RUN_AS_NODE: '1',
              TSX_TSCONFIG_PATH: testsTsconfig,
              FLO_SQLITE_VERIFIED: '1',
            }),
            timeout: 600_000,
          },
        );
        return finalizeResult(result);
      }

      // 2. Standard tsx leaf: direct `node --import tsx -r tests/register-tsx.cjs` (skips tsx CLI wrapper).
      if (
        tokens[0] === 'tsx' &&
        tokens[1] === '--tsconfig' &&
        tokens[2] === 'tests/tsconfig.json' &&
        tokens[3] === '-r' &&
        (tokens[4] === './tests/register-tsx.cjs' || tokens[4] === 'tests/register-tsx.cjs') &&
        tokens.length >= 6
      ) {
        const { tsxLoader, registerTsx, testsTsconfig } = getTsxTooling();
        const result = spawnSync(
          process.execPath,
          ['--import', tsxLoader, '-r', registerTsx, ...tokens.slice(5)],
          {
            cwd: repoRoot,
            stdio: 'inherit',
            env: sharedEnv({ TSX_TSCONFIG_PATH: testsTsconfig }),
            timeout: 600_000,
          },
        );
        return finalizeResult(result);
      }

      // 3. Pure-unit shared tsx batch runner: launch directly with tsx preloaded (zero re-exec).
      if (
        tokens[0] === 'node' &&
        (tokens[1] === 'scripts/run-unit-batch.cjs' || tokens[1] === './scripts/run-unit-batch.cjs')
      ) {
        const { tsxLoader, registerTsx, testsTsconfig } = getTsxTooling();
        const batchScript = path.resolve(repoRoot, 'scripts', 'run-unit-batch.cjs');
        const result = spawnSync(
          process.execPath,
          ['--import', tsxLoader, '-r', registerTsx, batchScript, ...tokens.slice(2)],
          {
            cwd: repoRoot,
            stdio: 'inherit',
            env: sharedEnv({
              TSX_TSCONFIG_PATH: testsTsconfig,
              FLO_UNIT_BATCH_BOOTSTRAPPED: '1',
            }),
            timeout: 600_000,
          },
        );
        return finalizeResult(result);
      }

      // 4. Built dist/ guard: verify/build at most once per shard.
      if (
        tokens[0] === 'node' &&
        (tokens[1] === 'scripts/ensure-dist.cjs' || tokens[1] === './scripts/ensure-dist.cjs')
      ) {
        if (distBuilt) return true;
        const result = spawnSync(
          process.execPath,
          [path.resolve(repoRoot, 'scripts', 'ensure-dist.cjs'), ...tokens.slice(2)],
          {
            cwd: repoRoot,
            stdio: 'inherit',
            env: sharedEnv(),
            timeout: 600_000,
          },
        );
        const ok = finalizeResult(result);
        if (ok) distBuilt = true;
        return ok;
      }

      // 5. `node --import tsx <file>` leaf: direct spawn with resolved tsx loader URL.
      if (
        tokens[0] === 'node' &&
        tokens[1] === '--import' &&
        tokens[2] === 'tsx' &&
        tokens.length >= 4
      ) {
        const { tsxLoader } = getTsxTooling();
        const result = spawnSync(process.execPath, ['--import', tsxLoader, ...tokens.slice(3)], {
          cwd: repoRoot,
          stdio: 'inherit',
          env: sharedEnv(),
          timeout: 600_000,
        });
        return finalizeResult(result);
      }

      // 6. GUI Electron leaf (e.g. raster-renderer-electron.test.cjs): run Electron directly without ELECTRON_RUN_AS_NODE.
      if (tokens[0] === 'electron' && tokens.length >= 2) {
        const env = sharedEnv();
        delete env.ELECTRON_RUN_AS_NODE;
        const result = spawnSync(getElectronGuiPath(), tokens.slice(1), {
          cwd: repoRoot,
          stdio: 'inherit',
          env,
          timeout: 600_000,
        });
        return finalizeResult(result);
      }

      // 7. Plain `node <script> [args...]`: run directly without shell.
      if (tokens[0] === 'node' && tokens.length >= 2) {
        const result = spawnSync(process.execPath, tokens.slice(1), {
          cwd: repoRoot,
          stdio: 'inherit',
          env: sharedEnv(),
          timeout: 600_000,
        });
        return finalizeResult(result);
      }
    }

    // Fallback for quoted or shell-syntax commands (e.g., `node -e "..."` or arbitrary CLI tools).
    const result = spawnSync(segment, {
      cwd: repoRoot,
      stdio: 'inherit',
      env: withNodeModulesBinInPath(sharedEnv(), repoRoot),
      shell: true,
      timeout: 600_000,
    });
    return finalizeResult(result);
  }

  return { runLeaf };
}

function partitionSuites(suites, total) {
  const weighted = suites.map((suite, order) => ({
    suite,
    order,
    weight: typeof SUITE_WEIGHTS[suite] === 'number' ? SUITE_WEIGHTS[suite] : DEFAULT_SUITE_WEIGHT,
  }));

  const totalWeight = weighted.reduce((sum, item) => sum + item.weight, 0);
  const applyDefaultPretestOverhead =
    total > 1 && totalWeight > SHARD_ZERO_PRETEST_OVERHEAD * total;

  const buckets = Array.from({ length: total }, (_, idx) => ({
    load: applyDefaultPretestOverhead && idx === 0 ? SHARD_ZERO_PRETEST_OVERHEAD : 0,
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

  const repoRoot = path.resolve(__dirname, '..', '..');
  const packageJsonPath = path.join(repoRoot, 'package.json');
  const pkg = JSON.parse(fs.readFileSync(packageJsonPath, 'utf8'));
  const scripts = pkg.scripts || {};
  const testScript = scripts.test;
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

  const executor = createShardExecutor(repoRoot, process.env);
  let failed = false;
  for (const suite of mine.suites) {
    console.log(`\n=== [shard ${index}] ${suite} ===`);
    let leaves;
    try {
      leaves = expandSuiteLeaves(suite, scripts);
    } catch (error) {
      console.error(`[shard ${index}] FAILED: ${suite}: ${error.message}`);
      failed = true;
      break;
    }

    for (const leaf of leaves) {
      if (!executor.runLeaf(leaf)) {
        console.error(`[shard ${index}] FAILED: ${suite}`);
        failed = true;
        break;
      }
    }
    if (failed) break;
  }

  process.exit(failed ? 1 : 0);
}

if (require.main === module) main();

module.exports = {
  SUITE_WEIGHTS,
  extractSuites,
  splitTopLevelAnd,
  expandSuiteLeaves,
  tokenizeSimpleCommand,
  createShardExecutor,
  partitionSuites,
};
