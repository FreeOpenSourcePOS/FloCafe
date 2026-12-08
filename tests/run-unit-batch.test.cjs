'use strict';

const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {
  PURE_UNIT_BATCH_FILES,
  validateBatchFile,
  validateBatchFiles,
} = require('../scripts/run-unit-batch.cjs');
const {
  collectReachableScripts,
  collectBatchedTestFiles,
} = require('../scripts/ci/validate-test-script-coverage.cjs');
const { createShardExecutor } = require('../scripts/ci/run-test-shard.cjs');
const { REQUIRED_OUTPUTS, isDistFresh } = require('../scripts/ensure-dist.cjs');

const repoRoot = path.resolve(__dirname, '..');
const batchScript = path.join(repoRoot, 'scripts/run-unit-batch.cjs');

// 1. Every file in the real PURE_UNIT_BATCH_FILES manifest must exist and pass all static guards.
assert.ok(
  PURE_UNIT_BATCH_FILES.length >= 20,
  `Expected at least 20 pure-unit manifest files, got ${PURE_UNIT_BATCH_FILES.length}`,
);
const manifestViolations = validateBatchFiles(PURE_UNIT_BATCH_FILES, repoRoot);
assert.deepEqual(
  manifestViolations,
  [],
  `PURE_UNIT_BATCH_FILES must have zero static-guard violations: ${JSON.stringify(manifestViolations)}`,
);
const pkg = require(path.join(repoRoot, 'package.json'));
const allBatchedFiles = [
  ...collectBatchedTestFiles(pkg.scripts, collectReachableScripts(pkg.scripts)),
];
const allBatchedViolations = validateBatchFiles(allBatchedFiles, repoRoot);
assert.deepEqual(
  allBatchedViolations,
  [],
  `All batched package.json test files must have zero static-guard violations: ${JSON.stringify(allBatchedViolations)}`,
);

// 2. Every forbidden side-effect / isolation hazard must be rejected by validateBatchFile.
const forbiddenCases = [
  { name: 'Module._load', code: "const m = require('module'); m._load = () => {};" },
  {
    name: 'Module._resolveFilename',
    code: "const mod = require('module'); mod._resolveFilename = () => '';",
  },
  { name: 'require.cache', code: "delete require.cache['foo'];" },
  { name: 'better-sqlite3', code: "const Database = require('better-sqlite3');" },
  { name: 'initTestDb', code: 'initTestDb();' },
  { name: 'initDatabase', code: 'initDatabase();' },
  { name: 'supertest', code: "const request = require('supertest');" },
  { name: 'express', code: "const express = require('express');" },
  { name: '.listen(', code: 'server.listen(0);' },
  { name: 'net.createServer', code: 'net.createServer();' },
  { name: 'http.createServer', code: 'http.createServer();' },
  { name: 'globalThis.setTimeout', code: 'globalThis.setTimeout = (() => 0) as any;' },
  { name: 'globalThis write', code: '(globalThis as any).window = {};' },
  { name: 'process.env write', code: "process.env.FLO_MODE = 'test';" },
  { name: 'process.env delete', code: 'delete process.env.FLO_MODE;' },
  { name: 'spawn', code: "spawn('node', ['-v']);" },
  { name: 'execSync', code: "execSync('echo hi');" },
  { name: 'fork', code: "fork('./worker.js');" },
  { name: 'require.main guard', code: 'if (require.main === module) { run(); }' },
  { name: 'process.exit(0)', code: 'process.exit(0);' },
  { name: 'process.exit()', code: 'process.exit();' },
  { name: 'process.exit(77)', code: 'process.exit(77);' },
  { name: 'process.exit ternary', code: 'process.exit(failed > 0 ? 1 : 0);' },
  { name: 'process.exit dynamic', code: 'process.exit(failed === 0 ? 0 : 1);' },
  { name: 'process.on', code: "process.on('exit', () => {});" },
  { name: 'React hook patch', code: 'React.useState = () => [0, () => {}];' },
  { name: 'electron import', code: "import { app } from 'electron';" },
  {
    name: 'helpers/test-setup import',
    code: "import { assertEqualOrThrow } from './helpers/test-setup';",
  },
  {
    name: 'unmanaged async without node:test',
    code: 'async function main() { await Promise.resolve(); } main();',
  },
];

for (const tc of forbiddenCases) {
  const hits = validateBatchFile(`tests/fake-${tc.name}.test.ts`, tc.code);
  assert.ok(hits.length > 0, `Static guard must reject ${tc.name} in batched pure-unit file`);
}

// 3. Comments mentioning forbidden APIs, read-only process.env, and node:test async must be accepted.
const allowedCode = `
// Comment mentioning better-sqlite3, Module._load, spawn(), and process.env.FOO = 'bar'.
/* Multi-line comment mentioning supertest, initDatabase(), and process.exit(0) */
import test from 'node:test';
import assert from 'node:assert/strict';

const envVal = process.env.NODE_ENV === 'production';
if (false) process.exit(1);
test('pure check', async () => {
  assert.equal(typeof envVal, 'boolean');
  await Promise.resolve();
});
`;
assert.deepEqual(
  validateBatchFile('tests/allowed-example.test.ts', allowedCode),
  [],
  'Comments, read-only process.env checks, and node:test async tests must be allowed',
);

// 4. End-to-end CLI execution: reject unsafe fixture, pass clean fixtures, fail on assertion throw.
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flo-unit-batch-test-'));
try {
  const cleanA = path.join(tmpDir, 'clean-a.test.ts');
  const cleanB = path.join(tmpDir, 'clean-b.test.ts');
  const unsafe = path.join(tmpDir, 'unsafe.test.ts');
  const failing = path.join(tmpDir, 'failing.test.ts');

  fs.writeFileSync(
    cleanA,
    "import assert from 'node:assert/strict';\nassert.equal(1 + 1, 2);\nconsole.log('BATCH_CLEAN_A');\n",
  );
  fs.writeFileSync(
    cleanB,
    "import assert from 'node:assert/strict';\nassert.equal(2 + 2, 4);\nconsole.log('BATCH_CLEAN_B');\n",
  );
  fs.writeFileSync(unsafe, "process.env.BAD_MUTATION = '1';\n");
  fs.writeFileSync(
    failing,
    "import assert from 'node:assert/strict';\nassert.equal(1, 2, 'deliberate batch failure');\n",
  );

  const okRes = spawnSync(process.execPath, [batchScript, cleanA, cleanB], {
    cwd: repoRoot,
    encoding: 'utf8',
  });
  assert.equal(okRes.status, 0, `Expected clean batch to pass: ${okRes.stderr}`);
  assert.match(okRes.stdout, /BATCH_CLEAN_A/);
  assert.match(okRes.stdout, /BATCH_CLEAN_B/);

  const guardRes = spawnSync(process.execPath, [batchScript, cleanA, unsafe], {
    cwd: repoRoot,
    encoding: 'utf8',
  });
  assert.equal(guardRes.status, 1, 'Expected unsafe file to be rejected before execution');
  assert.match(guardRes.stderr, /forbidden process\.env write/);
  assert.doesNotMatch(
    guardRes.stdout,
    /BATCH_CLEAN_A/,
    'Batch runner must refuse to load any file when static guard fails',
  );

  const failRes = spawnSync(process.execPath, [batchScript, cleanA, failing], {
    cwd: repoRoot,
    encoding: 'utf8',
  });
  assert.equal(failRes.status, 1, 'Expected failing assertion inside batch to exit 1');
  assert.match(failRes.stderr, /deliberate batch failure/);

  const assertionsPath = path.join(repoRoot, 'tests/helpers/assertions.ts');
  const countingFail = path.join(tmpDir, 'counting-fail.test.ts');
  fs.writeFileSync(
    countingFail,
    `import { assert } from ${JSON.stringify(assertionsPath)};\nassert(false, 'deliberate counting failure');\n`,
  );
  const countingFailRes = spawnSync(process.execPath, [batchScript, cleanA, countingFail], {
    cwd: repoRoot,
    encoding: 'utf8',
  });
  assert.equal(
    countingFailRes.status,
    1,
    'Expected non-throwing counting assertion failure via tests/helpers/assertions.ts to exit 1',
  );
  assert.match(countingFailRes.stderr, /deliberate counting failure/);
  assert.match(countingFailRes.stderr, /counting assertion\(s\) failed/);

  const asyncNodeTestFail = path.join(tmpDir, 'async-node-test-fail.test.ts');
  fs.writeFileSync(
    asyncNodeTestFail,
    "import test from 'node:test';\ntest('deliberate rejected async case', async () => {\n  await Promise.resolve();\n  throw new Error('deliberate async node:test rejection');\n});\n",
  );
  const asyncFailRes = spawnSync(process.execPath, [batchScript, cleanA, asyncNodeTestFail], {
    cwd: repoRoot,
    encoding: 'utf8',
  });
  assert.equal(
    asyncFailRes.status,
    1,
    'Expected rejected async node:test case inside batch to exit 1',
  );
  assert.match(
    `${asyncFailRes.stdout}\n${asyncFailRes.stderr}`,
    /deliberate async node:test rejection/,
  );
} finally {
  fs.rmSync(tmpDir, { recursive: true, force: true });
}

// 5. Verify ensure-dist.cjs freshness detection on a temp fixture.
const distFixture = fs.mkdtempSync(path.join(os.tmpdir(), 'flo-ensure-dist-test-'));
try {
  fs.mkdirSync(path.join(distFixture, 'main'), { recursive: true });
  fs.mkdirSync(path.join(distFixture, 'shared'), { recursive: true });
  fs.mkdirSync(path.join(distFixture, 'scripts'), { recursive: true });
  const srcFile = path.join(distFixture, 'main/index.ts');
  fs.writeFileSync(srcFile, 'export const ok = true;\n');
  fs.writeFileSync(path.join(distFixture, 'tsconfig.json'), '{}');
  fs.writeFileSync(path.join(distFixture, 'package.json'), '{}');
  fs.writeFileSync(path.join(distFixture, 'scripts/copy-runtime-assets.cjs'), '');

  assert.equal(isDistFresh(distFixture, {}), false, 'Missing dist outputs must be reported stale');
  assert.equal(
    isDistFresh(distFixture, { FLO_DIST_BUILT: '1' }),
    false,
    'Missing dist outputs must still be reported stale when FLO_DIST_BUILT=1',
  );

  const mockBin = path.join(distFixture, 'bin');
  const buildLog = path.join(distFixture, 'build.log');
  const mockNpmScript = path.join(mockBin, 'mock-npm.cjs');
  const mockNpmPath = path.join(mockBin, process.platform === 'win32' ? 'npm.cmd' : 'npm');
  fs.mkdirSync(mockBin, { recursive: true });
  fs.copyFileSync(
    path.join(repoRoot, 'scripts/ensure-dist.cjs'),
    path.join(distFixture, 'scripts/ensure-dist.cjs'),
  );
  const mockNpmSource = `'use strict';
const fs = require('node:fs');
const path = require('node:path');
fs.appendFileSync(process.env.FLO_TEST_BUILD_LOG, process.argv.slice(2).join(' ') + '\\n');
for (const rel of ${JSON.stringify(REQUIRED_OUTPUTS)}) {
  const outPath = path.join(process.cwd(), rel);
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, '// built');
}
`;
  fs.writeFileSync(mockNpmScript, mockNpmSource);
  if (process.platform === 'win32') {
    fs.writeFileSync(mockNpmPath, `@echo off\r\n"${process.execPath}" "${mockNpmScript}" %*\r\n`);
  } else {
    fs.writeFileSync(mockNpmPath, `#!/usr/bin/env node\n${mockNpmSource}`, { mode: 0o755 });
  }

  const pathKey = Object.keys(process.env).find((key) => key.toLowerCase() === 'path') || 'PATH';
  const shardExecutor = createShardExecutor(distFixture, {
    ...process.env,
    [pathKey]: `${mockBin}${path.delimiter}${process.env[pathKey] || ''}`,
    FLO_TEST_BUILD_LOG: buildLog,
    FLO_DIST_BUILT: '1',
  });
  assert.equal(
    shardExecutor.runLeaf('node scripts/ensure-dist.cjs'),
    true,
    'Shard executor must invoke ensure-dist.cjs to build missing dist outputs even when FLO_DIST_BUILT=1',
  );
  assert.equal(
    fs.existsSync(path.join(distFixture, REQUIRED_OUTPUTS[0])),
    true,
    'Missing dist outputs must be built when FLO_DIST_BUILT=1 is set in baseEnv',
  );
  assert.equal(
    shardExecutor.runLeaf('node scripts/ensure-dist.cjs'),
    true,
    'Subsequent ensure-dist.cjs leaf in same shard must succeed via cache',
  );
  assert.deepEqual(
    fs.readFileSync(buildLog, 'utf8').trim().split(/\r?\n/),
    ['run build'],
    'Shard executor must build missing dist outputs once and cache distBuilt afterwards',
  );

  const older = new Date(Date.now() - 10_000);
  const newer = new Date(Date.now() - 2_000);
  for (const rel of [
    'main/index.ts',
    'tsconfig.json',
    'package.json',
    'scripts/copy-runtime-assets.cjs',
  ]) {
    fs.utimesSync(path.join(distFixture, rel), older, older);
  }
  for (const rel of REQUIRED_OUTPUTS) {
    const outPath = path.join(distFixture, rel);
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    fs.writeFileSync(outPath, '// built');
    fs.utimesSync(outPath, newer, newer);
  }
  assert.equal(
    isDistFresh(distFixture, {}),
    true,
    'Complete dist outputs newer than sources must be reported fresh',
  );

  const future = new Date(Date.now() + 5_000);
  fs.utimesSync(srcFile, future, future);
  assert.equal(
    isDistFresh(distFixture, {}),
    false,
    'Modified source file newer than dist outputs must be reported stale',
  );
  assert.equal(
    isDistFresh(distFixture, { FLO_DIST_BUILT: '1' }),
    true,
    'FLO_DIST_BUILT=1 fast-path honors pre-built outputs when all required files exist',
  );

  // Deleting a dev-server runtime output (dist/main/db.js) must invalidate freshness.
  fs.unlinkSync(path.join(distFixture, 'dist/main/db.js'));
  assert.equal(
    isDistFresh(distFixture, {}),
    false,
    'Deleting dist/main/db.js must make isDistFresh() return false',
  );
  assert.equal(
    isDistFresh(distFixture, { FLO_DIST_BUILT: '1' }),
    false,
    'Deleting dist/main/db.js must make isDistFresh() return false even with FLO_DIST_BUILT=1',
  );
} finally {
  fs.rmSync(distFixture, { recursive: true, force: true });
}

console.log('Unit-batch runner static guard and ensure-dist freshness checks passed.');
