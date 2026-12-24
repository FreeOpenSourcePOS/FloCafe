#!/usr/bin/env node
'use strict';

// Shared tsx batch runner for strictly verified side-effect-free pure-unit tests.
// Runs a static isolation guard across every target file before loading any test module.

const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const REPO_ROOT = path.resolve(__dirname, '..');

// Single-file pure-unit suites executed together in `npm run test:unit-batch`.
// Every file here must pass STATIC_GUARD_RULES with zero side effects or module hooks.
const PURE_UNIT_BATCH_FILES = Object.freeze([
  'tests/addon-inventory-pos-surface.test.ts',
  'tests/cash-session-failure.test.ts',
  'tests/community-knowledge.test.ts',
  'tests/customer-display-config.test.ts',
  'tests/dashboard-business-date.test.ts',
  'tests/desktop-trailing-slash-routing.test.ts',
  'tests/install-manifests.test.ts',
  'tests/issue-475-bill-template-picker-highlight.test.ts',
  'tests/issue-788-order-attempt-storage.test.ts',
  'tests/locale-chunk-splitting.test.ts',
  'tests/mdns-ip-watch.test.ts',
  'tests/menu-csv-validation.test.ts',
  'tests/order-notes-validation.test.ts',
  'tests/password-policy.test.ts',
  'tests/phone.test.ts',
  'tests/pos-catalog-sort.test.ts',
  'tests/pos-info-network-ranking.test.ts',
  'tests/receipt-column-width.test.ts',
  'tests/runtime-recovery.test.ts',
  'tests/startup-cache.test.ts',
  'tests/tax-components.test.ts',
  'tests/tax-engine.test.ts',
  'tests/tax-pack-catalog.test.ts',
  'tests/theme-fouc-script.test.ts',
  'tests/transport-failure-class.test.ts',
  'tests/units.test.ts',
  'tests/update-channel.test.ts',
  'tests/update-state.test.ts',
  'tests/update-ui.test.ts',
  'tests/url-allowlist.test.ts',
]);

const STATIC_GUARD_RULES = Object.freeze([
  { id: 'module-load', label: 'Module._load', pattern: /\._load\b/ },
  { id: 'module-resolve', label: 'Module._resolveFilename', pattern: /\._resolveFilename\b/ },
  { id: 'require-cache', label: 'require.cache', pattern: /\brequire\.cache\b/ },
  { id: 'better-sqlite3', label: 'better-sqlite3', pattern: /\bbetter-sqlite3\b/ },
  { id: 'init-test-db', label: 'initTestDb', pattern: /\binitTestDb\b/ },
  { id: 'init-database', label: 'initDatabase', pattern: /\binitDatabase\b/ },
  { id: 'supertest', label: 'supertest', pattern: /\bsupertest\b/ },
  { id: 'express', label: 'express', pattern: /['"`]express['"`]/ },
  { id: 'listen', label: '.listen(', pattern: /\.listen\s*\(/ },
  { id: 'net-create-server', label: 'net.createServer', pattern: /\bnet\.createServer\b/ },
  { id: 'http-create-server', label: 'http(s).createServer', pattern: /\bhttps?\.createServer\b/ },
  {
    id: 'global-set-timeout',
    label: 'globalThis.setTimeout',
    pattern: /\bglobalThis\.setTimeout\b/,
  },
  {
    id: 'global-write',
    label: 'globalThis/global mutation',
    pattern: /\b(?:globalThis|global)\b[^;\n]*?(?<![=!<>])=(?!=)/,
  },
  {
    id: 'process-env-write',
    label: 'process.env write',
    pattern:
      /\bprocess\.env(?:\.[A-Za-z_$][\w$]*|\[[^\]]+\])\s*(?<![=!<>])=(?!=)|\bdelete\s+process\.env\b/,
  },
  {
    id: 'child-process',
    label: 'spawn/execSync/fork',
    pattern:
      /(?:^|[^\w.$])(?:spawn|spawnSync|execSync|execFile|execFileSync|fork)\s*\(|\bchild_process\b/,
  },
  {
    id: 'require-main',
    label: 'require.main guard',
    pattern: /\brequire\.main\b/,
  },
  {
    id: 'process-exit',
    label: 'non-failure process.exit(...)',
    pattern: /\bprocess\.exit\s*\((?!\s*1\s*\))/,
  },
  {
    id: 'process-listener',
    label: 'process.on/once',
    pattern: /\bprocess\.(?:on|once)\s*\(/,
  },
  {
    id: 'react-hook-patch',
    label: 'React hook monkey-patch',
    pattern: /\bReact\.(?:useState|useEffect|useRef|useMemo|useCallback)\s*=/,
  },
  {
    id: 'electron-import',
    label: 'electron import',
    pattern: /require\s*\(\s*['"]electron['"]\s*\)|from\s+['"]electron['"]/,
  },
  {
    id: 'test-setup-import',
    label: 'helpers/test-setup import',
    pattern: /helpers\/test-setup\b/,
  },
]);

// Strips JS/TS comments while preserving string literals and newline counts for accurate line reporting.
function stripComments(source) {
  return source.replace(
    /\/\*[\s\S]*?\*\/|\/\/[^\n]*|"(?:\\[\s\S]|[^"\\\n])*"|'(?:\\[\s\S]|[^'\\\n])*'|`(?:\\[\s\S]|[^`\\])*`/g,
    (match) =>
      match.startsWith('//') || match.startsWith('/*') ? match.replace(/[^\n]/g, ' ') : match,
  );
}

function lineNumberAt(text, index) {
  let line = 1;
  for (let i = 0; i < index; i += 1) {
    if (text.charCodeAt(i) === 10) line += 1;
  }
  return line;
}

function validateBatchFile(fileLabel, source) {
  const stripped = stripComments(source);
  const violations = [];

  for (const rule of STATIC_GUARD_RULES) {
    const match = rule.pattern.exec(stripped);
    if (match) {
      violations.push({
        file: fileLabel,
        rule: rule.id,
        label: rule.label,
        line: lineNumberAt(stripped, match.index),
      });
    }
  }

  // Non-node:test files that launch unawaited async work would race across batched files.
  const usesNodeTest = /['"]node:test['"]/.test(stripped);
  if (!usesNodeTest) {
    const asyncMatch = /\basync\s+(?:function|\()|\bawait\s+/.exec(stripped);
    if (asyncMatch) {
      violations.push({
        file: fileLabel,
        rule: 'unmanaged-async',
        label: 'async/await outside node:test',
        line: lineNumberAt(stripped, asyncMatch.index),
      });
    }
  }

  return violations;
}

function validateBatchFiles(fileList, repoRoot = REPO_ROOT) {
  const violations = [];
  for (const relOrAbs of fileList) {
    const absPath = path.isAbsolute(relOrAbs) ? relOrAbs : path.resolve(repoRoot, relOrAbs);
    const label = path.isAbsolute(relOrAbs)
      ? path.relative(repoRoot, absPath).split(path.sep).join('/')
      : relOrAbs.split(path.sep).join('/');
    if (!fs.existsSync(absPath)) {
      violations.push({ file: label, rule: 'missing-file', label: 'file does not exist', line: 0 });
      continue;
    }
    const source = fs.readFileSync(absPath, 'utf8');
    violations.push(...validateBatchFile(label, source));
  }
  return violations;
}

function findLoadedTestSetup(repoRoot) {
  const target = path.resolve(repoRoot, 'tests/helpers/assertions.ts');
  const cached = require.cache[target];
  return cached && cached.exports && typeof cached.exports.resetCounters === 'function'
    ? cached.exports
    : null;
}

function runBatch(fileList, repoRoot = REPO_ROOT) {
  const violations = validateBatchFiles(fileList, repoRoot);
  if (violations.length > 0) {
    console.error(
      `[unit-batch] Refusing to batch ${violations.length} unsafe/invalid test file violation(s):`,
    );
    for (const v of violations) {
      const loc = v.line > 0 ? `${v.file}:${v.line}` : v.file;
      console.error(`  - ${loc}: forbidden ${v.label} (${v.rule})`);
    }
    process.exitCode = 1;
    return false;
  }

  for (const relOrAbs of fileList) {
    const absPath = path.isAbsolute(relOrAbs) ? relOrAbs : path.resolve(repoRoot, relOrAbs);
    const label = path.relative(repoRoot, absPath).split(path.sep).join('/');
    const setupBefore = findLoadedTestSetup(repoRoot);
    if (setupBefore) setupBefore.resetCounters();

    try {
      require(absPath);
    } catch (error) {
      console.error(`[unit-batch] FAILED: ${label}`);
      console.error(error);
      process.exitCode = 1;
      return false;
    }

    const setupAfter = findLoadedTestSetup(repoRoot);
    if (setupAfter) {
      const { failed } = setupAfter.getResults();
      if (failed > 0) {
        console.error(`[unit-batch] FAILED: ${label} (${failed} counting assertion(s) failed)`);
        process.exitCode = 1;
        return false;
      }
    }
  }

  return true;
}

function main() {
  const cliArgs = process.argv.slice(2);
  const fileList = cliArgs.length > 0 ? cliArgs : [...PURE_UNIT_BATCH_FILES];

  // Validate before bootstrapping tsx so unsafe files fail immediately even standalone.
  const preViolations = validateBatchFiles(fileList, REPO_ROOT);
  if (preViolations.length > 0) {
    console.error(
      `[unit-batch] Refusing to batch ${preViolations.length} unsafe/invalid test file violation(s):`,
    );
    for (const v of preViolations) {
      const loc = v.line > 0 ? `${v.file}:${v.line}` : v.file;
      console.error(`  - ${loc}: forbidden ${v.label} (${v.rule})`);
    }
    process.exit(1);
  }

  if (process.env.FLO_UNIT_BATCH_BOOTSTRAPPED !== '1') {
    const tsxLoader = pathToFileURL(require.resolve('tsx')).href;
    const registerTsx = path.resolve(REPO_ROOT, 'tests/register-tsx.cjs');
    const testsTsconfig = path.resolve(REPO_ROOT, 'tests/tsconfig.json');
    const result = spawnSync(
      process.execPath,
      ['--import', tsxLoader, '-r', registerTsx, __filename, ...fileList],
      {
        cwd: REPO_ROOT,
        stdio: 'inherit',
        env: {
          ...process.env,
          TSX_TSCONFIG_PATH: testsTsconfig,
          FLO_UNIT_BATCH_BOOTSTRAPPED: '1',
        },
        timeout: 600_000,
      },
    );
    if (result.error || result.signal) {
      console.error(result.error || `Killed by signal ${result.signal}`);
      process.exit(1);
    }
    process.exit(result.status ?? 1);
  }

  runBatch(fileList, REPO_ROOT);
}

if (require.main === module) {
  main();
}

module.exports = {
  PURE_UNIT_BATCH_FILES,
  STATIC_GUARD_RULES,
  stripComments,
  validateBatchFile,
  validateBatchFiles,
  runBatch,
};
