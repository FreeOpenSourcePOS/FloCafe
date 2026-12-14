#!/usr/bin/env node

'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { PURE_UNIT_BATCH_FILES } = require('../run-unit-batch.cjs');

const TEST_EXCLUSIONS = {
  'test:e2e:server': 'Long-running server process used by the dedicated Playwright jobs.',
  'test:e2e:browser': 'Runs in the dedicated browser Playwright CI job.',
  'test:e2e:browser:parallel':
    'Local concurrent runner for the browser suite; CI shards it itself.',
  'test:e2e:demo': 'Part of test:e2e:browser and the browser Playwright CI job.',
  'test:e2e:browser:tier1': 'Runs in the dedicated verified headless Playwright CI tier.',
  'test:e2e:browser:tier2': 'Runs in the dedicated verified headless Playwright CI tier.',
  'test:e2e:electron': 'Runs in the dedicated native Electron Playwright CI job.',
  'test:e2e': 'Alias for the dedicated browser Playwright job.',
  'test:upgrade-regression': 'Alias of test:upgrade-path, which is in the default suite.',
  'test:currency-split': 'Subset alias already executed by test:currency in the default suite.',
};

// Suite files that a real script runs but that `pretest`/`test` does not reach.
// Every file the closure does cover - including everything `pretest` pulls in via
// test:release-regressions - must be absent from this list.
const TEST_FILE_EXCLUSIONS = {
  'tests/db-audit.test.ts':
    'Run by the dedicated `npm run audit:db` command, not by the default suite.',
  'tests/ai-images-live.test.ts':
    'Opt-in `npm run live:ai-images`: spends real money on provider keys, so it never runs in CI.',
};

// Splits on top-level `&&`, `||`, and `;`, leaving text inside '...' or "..."
// quotes untouched so a quoted operator can't fake a command boundary.
function splitTopLevelCommands(command) {
  const segments = [];
  let current = '';
  let quote = null;
  for (let i = 0; i < command.length; i++) {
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
    if ((ch === '&' && command[i + 1] === '&') || (ch === '|' && command[i + 1] === '|')) {
      segments.push(current);
      current = '';
      i++;
      continue;
    }
    if (ch === ';') {
      segments.push(current);
      current = '';
      continue;
    }
    current += ch;
  }
  segments.push(current);
  return segments;
}

function extractExecutedTestScripts(command) {
  const commandStartPattern =
    /^(?:node\s+scripts\/run-test\.cjs\s+)?npm\s+run\s+(test(?::[\w:-]+)?)(?:\s|$)/;
  const releaseRegressionsPattern =
    /^(?:node\s+scripts\/run-test\.cjs\s+)?node\s+(?:\.\/)?scripts\/run-release-regressions\.cjs\s+(.+)$/;
  const out = [];
  for (const rawSegment of splitTopLevelCommands(command)) {
    const segment = rawSegment.trim();
    const match = segment.match(commandStartPattern);
    if (match) {
      out.push(match[1]);
      continue;
    }
    const rrMatch = segment.match(releaseRegressionsPattern);
    if (rrMatch) {
      for (const token of rrMatch[1].trim().split(/\s+/)) {
        if (!/^test(?::[\w:-]+)?$/.test(token)) break;
        out.push(token);
      }
    }
  }
  return out;
}

// Transitive closure of the default run: `pretest` and `test` plus everything
// they invoke. Suite files wired only through `pretest` (test:release-
// regressions, test:payment-methods-split) or through another reachable
// `test:*` script are covered, which is why the orphan check below does not
// accept "named by any script" as proof a test file actually runs.
function collectReachableScripts(scripts) {
  const reachable = new Set(['pretest', 'test']);
  const pending = ['pretest', 'test'];
  while (pending.length > 0) {
    const scriptName = pending.shift();
    const command = scripts[scriptName] || '';
    for (const dependency of extractExecutedTestScripts(command)) {
      if (!reachable.has(dependency)) {
        reachable.add(dependency);
        pending.push(dependency);
      }
    }
  }
  return reachable;
}

// A referenced path only counts when the segment actually invokes a test
// runner. Without this, `echo "tests/foo.test.ts"` would mark that suite
// covered, and the validator would report a file as run that nothing runs.
const TEST_RUNNER_PATTERN = /^(?:npx\s+)?(?:node|tsx|bun|deno|electron)\b/;
const UNIT_BATCH_SEGMENT_PATTERN = /^node\s+(?:\.\/)?scripts\/run-unit-batch\.cjs(?:\s|$)/;
const UNIT_BATCH_DEFAULT_MANIFEST_PATTERN = /^node\s+(?:\.\/)?scripts\/run-unit-batch\.cjs$/;
const TEST_FILE_PATTERN = /(?:^|[\s'"])(tests\/[\w.\/-]+\.test\.(?:ts|cjs|js|mjs))/g;

function unwrapRunTestPrefix(segment) {
  return segment.trim().replace(/^node\s+scripts\/run-test\.cjs\s+/, '');
}

function segmentInvokesTestRunner(segment) {
  return TEST_RUNNER_PATTERN.test(unwrapRunTestPrefix(segment));
}

function segmentInvokesUnitBatch(segment) {
  return UNIT_BATCH_SEGMENT_PATTERN.test(unwrapRunTestPrefix(segment));
}

function segmentInvokesDefaultUnitBatch(segment) {
  return UNIT_BATCH_DEFAULT_MANIFEST_PATTERN.test(unwrapRunTestPrefix(segment));
}

function extractSegmentTestFiles(segment, batchManifest = PURE_UNIT_BATCH_FILES) {
  if (!segmentInvokesTestRunner(segment)) return [];
  if (segmentInvokesDefaultUnitBatch(segment)) {
    return [...batchManifest];
  }
  return [...segment.matchAll(TEST_FILE_PATTERN)].map((match) => match[1]);
}

// Suite files a command actually executes, e.g.
// `node tests/run-electron-node-test.cjs tests/held-orders.test.ts` or
// `node scripts/run-unit-batch.cjs` (which executes its verified manifest).
function extractReferencedTestFiles(command, batchManifest = PURE_UNIT_BATCH_FILES) {
  // match[1], not match.slice(1): the boundary alternates a real character with
  // the zero-width `^`, so slicing by one drops the leading `t` on a match that
  // anchors at the start of a string. Requiring a runner means a counted
  // segment begins with a runner token, so `^` does not currently fire here;
  // reading the capture group keeps the extractor correct if that ever changes.
  return [
    ...new Set(
      splitTopLevelCommands(command).flatMap((segment) =>
        extractSegmentTestFiles(segment, batchManifest),
      ),
    ),
  ];
}

function collectBatchedTestFiles(scripts, reachable, batchManifest = PURE_UNIT_BATCH_FILES) {
  const batched = new Set();
  for (const name of reachable) {
    for (const segment of splitTopLevelCommands(scripts[name] || '')) {
      if (!segmentInvokesUnitBatch(segment)) continue;
      for (const file of extractSegmentTestFiles(segment, batchManifest)) {
        batched.add(file);
      }
    }
  }
  return batched;
}

const STANDALONE_TSX_BATCH_EQUIVALENT_PATTERN =
  /^tsx\s+--tsconfig\s+tests\/tsconfig\.json\s+-r\s+(?:\.\/)?tests\/register-tsx\.cjs\s+(tests\/[\w./-]+\.test\.(?:ts|cjs|js|mjs))$/;
const EXPLICIT_UNIT_BATCH_SEGMENT_PATTERN =
  /^node\s+(?:\.\/)?scripts\/run-unit-batch\.cjs(?:\s+tests\/[\w./-]+\.test\.(?:ts|cjs|js|mjs))+$/;

// A standalone `test:*` script stays covered only when every top-level `&&` segment
// uses the exact runtime invocation form reproduced by `scripts/run-unit-batch.cjs`
// and every referenced test file is executed by a reachable unit-batch invocation.
function isScriptCoveredByBatch(command, batchedTestFiles, batchManifest = PURE_UNIT_BATCH_FILES) {
  if (typeof command !== 'string' || command.trim().length === 0) return false;
  // Reject shell control operators (`||`, `;`) that do not match batch `&&` semantics.
  let quote = null;
  for (let i = 0; i < command.length; i += 1) {
    const ch = command[i];
    if (quote) {
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (ch === ';' || (ch === '|' && command[i + 1] === '|')) return false;
  }

  const segments = splitTopLevelCommands(command).map((segment) => segment.trim());
  if (segments.length === 0 || segments.some((segment) => segment.length === 0)) {
    return false;
  }
  let fileCount = 0;
  for (const segment of segments) {
    const unwrapped = unwrapRunTestPrefix(segment);
    let files = null;
    const standaloneTsxMatch = unwrapped.match(STANDALONE_TSX_BATCH_EQUIVALENT_PATTERN);
    if (standaloneTsxMatch) {
      files = [standaloneTsxMatch[1]];
    } else if (UNIT_BATCH_DEFAULT_MANIFEST_PATTERN.test(unwrapped)) {
      files = [...batchManifest];
    } else if (EXPLICIT_UNIT_BATCH_SEGMENT_PATTERN.test(unwrapped)) {
      files = [...unwrapped.matchAll(TEST_FILE_PATTERN)].map((match) => match[1]);
    }
    if (!files || files.length === 0) return false;
    for (const file of files) {
      if (!batchedTestFiles.has(file)) return false;
      fileCount += 1;
    }
  }
  return fileCount > 0;
}

function listTestFiles() {
  const testsDir = path.join(__dirname, '..', '..', 'tests');
  return fs
    .readdirSync(testsDir)
    .filter((name) => /\.test\.(ts|cjs|js|mjs)$/.test(name))
    .sort()
    .map((name) => `tests/${name}`);
}

function main() {
  const packagePath = path.join(__dirname, '..', '..', 'package.json');
  const pkg = JSON.parse(fs.readFileSync(packagePath, 'utf8'));
  const scripts = pkg.scripts || {};
  const reachable = collectReachableScripts(scripts);
  const batchedTestFiles = collectBatchedTestFiles(scripts, reachable);

  const testScripts = Object.keys(scripts).filter((name) => name.startsWith('test:'));
  const coveredByBatch = new Set(
    testScripts.filter(
      (name) =>
        !reachable.has(name) && isScriptCoveredByBatch(scripts[name] || '', batchedTestFiles),
    ),
  );
  const missing = testScripts.filter(
    (name) => !reachable.has(name) && !coveredByBatch.has(name) && !TEST_EXCLUSIONS[name],
  );
  const stale = Object.keys(TEST_EXCLUSIONS).filter(
    (name) => !scripts[name] || reachable.has(name) || coveredByBatch.has(name),
  );
  const invalidReasons = Object.entries(TEST_EXCLUSIONS)
    .filter(([, reason]) => typeof reason !== 'string' || reason.trim().length < 12)
    .map(([name]) => name);

  const referencedTestFiles = new Set();
  for (const name of reachable) {
    for (const file of extractReferencedTestFiles(scripts[name] || '')) {
      referencedTestFiles.add(file);
    }
  }
  const testFiles = listTestFiles();
  const missingManifestFiles = [...batchedTestFiles].filter((file) => !testFiles.includes(file));
  const orphaned = testFiles
    .filter((file) => !referencedTestFiles.has(file))
    .filter((file) => !TEST_FILE_EXCLUSIONS[file]);
  const staleFileExclusions = Object.keys(TEST_FILE_EXCLUSIONS).filter(
    (file) => !testFiles.includes(file) || referencedTestFiles.has(file),
  );
  const invalidFileReasons = Object.entries(TEST_FILE_EXCLUSIONS)
    .filter(([, reason]) => typeof reason !== 'string' || reason.trim().length < 12)
    .map(([file]) => file);

  if (
    missing.length ||
    stale.length ||
    invalidReasons.length ||
    missingManifestFiles.length ||
    orphaned.length ||
    staleFileExclusions.length ||
    invalidFileReasons.length
  ) {
    if (missing.length) console.error(`Uncovered test scripts: ${missing.join(', ')}`);
    if (stale.length) console.error(`Stale test exclusions: ${stale.join(', ')}`);
    if (invalidReasons.length)
      console.error(`Test exclusions without a useful reason: ${invalidReasons.join(', ')}`);
    if (missingManifestFiles.length)
      console.error(`Missing unit-batch manifest files: ${missingManifestFiles.join(', ')}`);
    if (orphaned.length)
      console.error(`Test files no reachable script runs: ${orphaned.join(', ')}`);
    if (staleFileExclusions.length)
      console.error(`Stale test-file exclusions: ${staleFileExclusions.join(', ')}`);
    if (invalidFileReasons.length)
      console.error(
        `Test-file exclusions without a useful reason: ${invalidFileReasons.join(', ')}`,
      );
    process.exit(1);
  }

  console.log(
    `Test script coverage OK: ${testScripts.length - Object.keys(TEST_EXCLUSIONS).length} covered (${coveredByBatch.size} via pure-unit batch), ${Object.keys(TEST_EXCLUSIONS).length} explicitly excluded.`,
  );
  console.log(
    `Test file coverage OK: ${testFiles.length - Object.keys(TEST_FILE_EXCLUSIONS).length} run by the default suite (${batchedTestFiles.size} batched), ${Object.keys(TEST_FILE_EXCLUSIONS).length} excluded with a stated reason.`,
  );
}

if (require.main === module) main();

module.exports = {
  extractExecutedTestScripts,
  extractReferencedTestFiles,
  collectReachableScripts,
  collectBatchedTestFiles,
  isScriptCoveredByBatch,
  listTestFiles,
  TEST_FILE_EXCLUSIONS,
};
