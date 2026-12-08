'use strict';

const assert = require('node:assert/strict');
const path = require('node:path');
const {
  extractExecutedTestScripts,
  extractReferencedTestFiles,
  collectReachableScripts,
  collectBatchedTestFiles,
  isScriptCoveredByBatch,
  listTestFiles,
  TEST_FILE_EXCLUSIONS,
} = require('../scripts/ci/validate-test-script-coverage.cjs');

assert.deepEqual(
  extractExecutedTestScripts(
    'npm run test:direct && node scripts/run-test.cjs npm run test:wrapped',
  ),
  ['test:direct', 'test:wrapped'],
);
assert.deepEqual(
  extractExecutedTestScripts('echo "npm run test:not-executed" && npm run test:executed'),
  ['test:executed'],
);
assert.deepEqual(extractExecutedTestScripts('node helper.cjs npm run test:argument'), []);
assert.deepEqual(extractExecutedTestScripts('echo "&& npm run test:phantom --note"'), []);
assert.deepEqual(
  extractExecutedTestScripts("echo '; npm run test:phantom' && npm run test:executed"),
  ['test:executed'],
);
assert.deepEqual(
  extractExecutedTestScripts('node scripts/run-release-regressions.cjs test:alpha test:beta'),
  ['test:alpha', 'test:beta'],
  'shared release-regressions runner expands its positional test:* script arguments',
);
assert.deepEqual(
  extractExecutedTestScripts('node scripts/run-release-regressions.cjs --flag test:alpha'),
  [],
  'shared release-regressions runner stops on a leading non-test flag token',
);
assert.deepEqual(
  extractExecutedTestScripts(
    'node scripts/run-release-regressions.cjs test:alpha --flag test:beta',
  ),
  ['test:alpha'],
  'shared release-regressions runner stops at the first non-test argument token',
);

assert.deepEqual(
  extractReferencedTestFiles(
    'node tests/run-electron-node-test.cjs tests/held-orders.test.ts && tsx --tsconfig tests/tsconfig.json tests/db.test.cjs && node tests/helper.cjs',
  ),
  ['tests/held-orders.test.ts', 'tests/db.test.cjs'],
  'only suite files a command actually executes are extracted',
);
assert.deepEqual(
  extractReferencedTestFiles(
    'node tests/run-electron-node-test.cjs tests/held-orders.test.ts tests/held-orders.test.ts',
  ),
  ['tests/held-orders.test.ts'],
  'a file named twice is reported once',
);
assert.deepEqual(
  extractReferencedTestFiles('node tests/tables-string-ids.test.ts && tsx tests/db.test.cjs'),
  ['tests/tables-string-ids.test.ts', 'tests/db.test.cjs'],
  'paths stay intact across runner-prefixed commands and segments',
);
assert.deepEqual(
  extractReferencedTestFiles('tests/held-orders.test.ts'),
  [],
  'a command that is only a suite path invokes no runner, so it runs nothing',
);
assert.deepEqual(
  extractReferencedTestFiles('echo "tests/only-printed.test.ts"'),
  [],
  'a command that only prints a suite path does not mark that suite covered',
);
assert.deepEqual(
  extractReferencedTestFiles(
    'node tests/run-electron-node-test.cjs tests/held-orders.test.ts && echo "tests/only-printed.test.ts"',
  ),
  ['tests/held-orders.test.ts'],
  'a printed path is not counted even alongside a suite that really runs',
);
assert.deepEqual(
  extractReferencedTestFiles('node scripts/run-test.cjs node tests/wrapped.test.ts'),
  ['tests/wrapped.test.ts'],
  'a runner invoked through the run-test.cjs wrapper still counts',
);
assert.deepEqual(
  extractReferencedTestFiles('node scripts/run-unit-batch.cjs', [
    'tests/alpha.test.ts',
    'tests/beta.test.ts',
  ]),
  ['tests/alpha.test.ts', 'tests/beta.test.ts'],
  'default-manifest unit-batch invocation expands all manifest files',
);
assert.deepEqual(
  extractReferencedTestFiles('node scripts/run-unit-batch.cjs tests/explicit.test.ts', [
    'tests/alpha.test.ts',
  ]),
  ['tests/explicit.test.ts'],
  'explicit file arguments on unit-batch count only the named files',
);
assert.deepEqual(
  extractReferencedTestFiles('node scripts/run-unit-batch.cjs ./tests/foo.test.ts', [
    'tests/alpha.test.ts',
  ]),
  [],
  'unit-batch with trailing arguments does not fall back to default manifest',
);
assert.deepEqual(
  extractReferencedTestFiles('node scripts/run-unit-batch.cjs tests/not-a-test-file.ts', [
    'tests/alpha.test.ts',
  ]),
  [],
  'unit-batch with non-test trailing argument does not fall back to default manifest',
);
assert.equal(
  isScriptCoveredByBatch(
    'tsx --tsconfig tests/tsconfig.json -r ./tests/register-tsx.cjs tests/alpha.test.ts',
    new Set(['tests/alpha.test.ts']),
  ),
  true,
  'standalone script running only a batched test file is covered',
);
assert.equal(
  isScriptCoveredByBatch(
    'tsx --tsconfig tests/tsconfig.json -r ./tests/register-tsx.cjs tests/alpha.test.ts && node scripts/extra.cjs',
    new Set(['tests/alpha.test.ts']),
  ),
  false,
  'standalone script with an extra non-test command is not covered by batch alone',
);
assert.equal(
  isScriptCoveredByBatch(
    'tsx --tsconfig tests/tsconfig.json -r ./tests/register-tsx.cjs tests/unbatched.test.ts',
    new Set(['tests/alpha.test.ts']),
  ),
  false,
  'standalone script referencing an unbatched file is not covered',
);
assert.deepEqual(
  collectBatchedTestFiles(
    {
      test: 'npm run test:batch',
      'test:batch': 'node scripts/run-unit-batch.cjs',
    },
    new Set(['test', 'test:batch']),
    ['tests/alpha.test.ts'],
  ),
  new Set(['tests/alpha.test.ts']),
  'collectBatchedTestFiles collects manifest files from reachable unit-batch commands',
);
assert.deepEqual(
  collectBatchedTestFiles(
    {
      test: 'npm run test:batch',
      'test:batch': 'node scripts/run-unit-batch.cjs ./tests/foo.test.ts',
    },
    new Set(['test', 'test:batch']),
    ['tests/alpha.test.ts'],
  ),
  new Set(),
  'collectBatchedTestFiles does not expand manifest when unit-batch has trailing args',
);
assert.equal(
  isScriptCoveredByBatch(
    'node scripts/run-unit-batch.cjs ./tests/foo.test.ts',
    new Set(['tests/alpha.test.ts']),
  ),
  false,
  'unit-batch script with unrecognized trailing args is not treated as covered by manifest',
);
assert.equal(
  isScriptCoveredByBatch(
    'tsx --tsconfig tests/tsconfig.json -r ./tests/register-tsx.cjs -r ./tests/extra-preload.cjs tests/alpha.test.ts',
    new Set(['tests/alpha.test.ts']),
  ),
  false,
  'standalone script with extra -r preload is not treated as covered by unit-batch',
);
assert.equal(
  isScriptCoveredByBatch(
    'node tests/run-electron-node-test.cjs tests/alpha.test.ts',
    new Set(['tests/alpha.test.ts']),
  ),
  false,
  'standalone script using Electron runner is not treated as covered by unit-batch',
);
assert.equal(
  isScriptCoveredByBatch(
    'tsx --tsconfig tests/tsconfig.json -r ./tests/register-tsx.cjs tests/alpha.test.ts --mode=strict',
    new Set(['tests/alpha.test.ts']),
  ),
  false,
  'standalone script passing extra CLI flags is not treated as covered by unit-batch',
);
assert.equal(
  isScriptCoveredByBatch(
    'node --conditions=production --import tsx tests/alpha.test.ts',
    new Set(['tests/alpha.test.ts']),
  ),
  false,
  'standalone script with custom Node flags is not treated as covered by unit-batch',
);
assert.equal(
  isScriptCoveredByBatch(
    'node scripts/custom-runner.cjs tests/alpha.test.ts',
    new Set(['tests/alpha.test.ts']),
  ),
  false,
  'standalone script with a custom runner is not treated as covered by unit-batch',
);
assert.deepEqual(
  collectReachableScripts({
    pretest: 'npm run test:outer',
    test: 'npm run test:inner && npm run lint',
    'test:outer': 'npm run test:deepest && node x.cjs',
    'test:inner': 'node y.cjs',
    'test:deepest': 'node z.cjs',
    'test:unrelated': 'node orphan.cjs',
    lint: 'eslint main/',
  }),
  new Set(['pretest', 'test', 'test:outer', 'test:inner', 'test:deepest']),
  'the closure follows nested test scripts and stops at non-test scripts',
);

// This repository, not a fixture: the eight suites that no script referenced must
// now be covered by the default run, and nothing may be allowlisted that the
// closure already reaches.
const pkg = require(path.join(__dirname, '..', 'package.json'));
const reachable = collectReachableScripts(pkg.scripts);
const referenced = new Set();
for (const name of reachable) {
  for (const file of extractReferencedTestFiles(pkg.scripts[name] || '')) referenced.add(file);
}
const testFiles = listTestFiles();
assert.deepEqual(
  testFiles.filter((file) => !referenced.has(file) && !TEST_FILE_EXCLUSIONS[file]),
  [],
  'every tests/*.test.* file is executed by a script the default run reaches',
);
assert.ok(
  reachable.has('test:release-regressions') && referenced.has('tests/browser-receipts.test.ts'),
  'suites reached only through pretest are covered without an allowlist entry',
);
for (const file of [
  'tests/issue-646-floor-management.test.ts',
  'tests/windows-backup-unlink-ebusy.test.ts',
]) {
  assert.ok(referenced.has(file), `${file} is now wired into the default run`);
}
for (const [file, reason] of Object.entries(TEST_FILE_EXCLUSIONS)) {
  assert.ok(testFiles.includes(file), `allowlisted ${file} still exists`);
  assert.ok(!referenced.has(file), `allowlisted ${file} is not reachable (${reason})`);
}
// An exclusion may be justified by a specific command, and that command has to
// keep naming the file: otherwise retargeting or deleting the command would
// leave the file run by nothing while the validator and this test stay green.
// Only exclusions justified that way appear here. A suite parked on a product
// bug has no command by definition and is deliberately not in this map.
const EXCLUSION_RUN_BY = {
  'tests/db-audit.test.ts': 'audit:db',
};
for (const [file, scriptName] of Object.entries(EXCLUSION_RUN_BY)) {
  assert.ok(
    extractReferencedTestFiles(pkg.scripts[scriptName] || '').includes(file),
    `the ${scriptName} command still runs the allowlisted ${file}`,
  );
}
assert.ok(
  !EXCLUSION_RUN_BY['tests/whatsapp-shutdown-timeout.test.ts'],
  'the parked WhatsApp suite is not justified by a command, so it is not in this map',
);

console.log('Test-script command parsing verified.');
