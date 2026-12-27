import assert from 'node:assert';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// Import kill-ports functions
const { isFloProcess, FLO_PATTERNS } = require('../kill-ports.js');
const YAML = require('js-yaml') as { load: (text: string) => unknown };

const rootDir = path.resolve(__dirname, '..');
const resetScript = path.join(rootDir, 'scripts/dev/nuclear-reset.sh');
const i18nAddScript = path.join(rootDir, 'scripts/i18n-add.cjs');
const buildFrontendScript = path.join(rootDir, 'scripts/build-frontend.cjs');

function mkdirp(target: string) {
  fs.mkdirSync(target, { recursive: true });
}

function runReset(platform: string, env: NodeJS.ProcessEnv) {
  return spawnSync('bash', [resetScript, '--electron-cache-only'], {
    encoding: 'utf8',
    env: {
      ...process.env,
      FORCE: '',
      CI: '',
      FLO_RESET_PLATFORM: platform,
      ...env,
    },
  });
}

function renderWorkflowScript(script: string, expressions: Record<string, string>): string {
  return script.replace(/\$\{\{\s*([^}]+?)\s*\}\}/g, (_match, expression: string) => {
    const key = expression.trim();
    assert.ok(Object.hasOwn(expressions, key), `workflow test has no value for expression ${key}`);
    return expressions[key];
  });
}

function makeArgLoggerStub(commandName: string): string {
  return `#!/bin/sh
printf '%s' '${commandName}' >> "$WORKFLOW_TEST_LOG"
for arg in "$@"; do
  printf '\\t%s' "$arg" >> "$WORKFLOW_TEST_LOG"
done
printf '\\n' >> "$WORKFLOW_TEST_LOG"
`;
}

function executeWorkflowStep(
  step: any,
  options: {
    expressions?: Record<string, string>;
    fakeCommands?: Record<string, string>;
  } = {},
): {
  status: number | null;
  stdout: string;
  stderr: string;
  commands: string[][];
} {
  assert.strictEqual(typeof step?.run, 'string', 'workflow step must define a shell run script');
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flo-workflow-step-test-'));
  const binDir = path.join(tempDir, 'bin');
  const logPath = path.join(tempDir, 'commands.log');
  fs.mkdirSync(binDir);
  try {
    for (const [name, script] of Object.entries(options.fakeCommands || {})) {
      const commandPath = path.join(binDir, name);
      fs.writeFileSync(commandPath, script);
      fs.chmodSync(commandPath, 0o755);
      if (process.platform === 'win32') {
        fs.writeFileSync(path.join(binDir, `${name}.cmd`), `@sh "%~dp0\\${name}" %*\n`);
      }
    }

    const bashExecutable = process.platform === 'win32' ? 'bash' : '/bin/bash';
    const result = spawnSync(
      bashExecutable,
      [
        '-e',
        '-u',
        '-o',
        'pipefail',
        '-c',
        renderWorkflowScript(step.run as string, options.expressions || {}),
      ],
      {
        cwd: rootDir,
        env: {
          ...process.env,
          WORKFLOW_TEST_LOG: logPath,
          PATH: `${binDir}${path.delimiter}${process.env.PATH || ''}`,
        },
        encoding: 'utf8',
      },
    );
    const rawLog = fs.existsSync(logPath) ? fs.readFileSync(logPath, 'utf8') : '';
    const commands = rawLog
      .split(/\r?\n/)
      .filter((line) => line.length > 0)
      .map((line) => line.split('\t'));
    return {
      status: result.status,
      stdout: result.stdout || '',
      stderr: result.stderr || String(result.error || ''),
      commands,
    };
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
}

function runTest() {
  console.log('Testing i18n:add scaffolding validation...');
  const existingLanguage = spawnSync(process.execPath, [i18nAddScript, 'en'], {
    encoding: 'utf8',
    cwd: rootDir,
  });
  assert.strictEqual(
    existingLanguage.status,
    1,
    'i18n:add must refuse to overwrite an existing language file',
  );
  assert.match(
    existingLanguage.stderr,
    /Refusing to overwrite existing messages file/,
    'i18n:add must explain why an existing language file was not overwritten',
  );

  const regionalLanguage = spawnSync(process.execPath, [i18nAddScript, 'zh-tw'], {
    encoding: 'utf8',
    cwd: rootDir,
  });
  assert.strictEqual(
    regionalLanguage.status,
    1,
    'i18n:add must accept a regional key before refusing an existing file',
  );
  assert.doesNotMatch(
    regionalLanguage.stderr,
    /Invalid language code/,
    'i18n:add must accept a canonical lowercase regional key',
  );

  const invalidLanguage = spawnSync(process.execPath, [i18nAddScript, 'EN'], {
    encoding: 'utf8',
    cwd: rootDir,
  });
  assert.strictEqual(
    invalidLanguage.status,
    1,
    'i18n:add must reject non-canonical language codes',
  );
  assert.match(invalidLanguage.stderr, /Invalid language code/);

  const extensionLanguage = spawnSync(process.execPath, [i18nAddScript, 'en-u-nu-latn'], {
    encoding: 'utf8',
    cwd: rootDir,
  });
  assert.strictEqual(
    extensionLanguage.status,
    1,
    'i18n:add must reject Unicode-extension locale keys',
  );
  assert.match(extensionLanguage.stderr, /Invalid language code/);
  console.log('✓ i18n:add validation, regional keys, and no-overwrite guard verified');

  console.log('Testing build:frontend dependency validation...');
  const buildFixture = fs.mkdtempSync(path.join(os.tmpdir(), 'flo-build-frontend-test-'));
  try {
    const fixtureFrontend = path.join(buildFixture, 'frontend');
    const fixtureScripts = path.join(buildFixture, 'scripts');
    const mockBin = path.join(buildFixture, 'bin');
    const fixtureBuildScript = path.join(fixtureScripts, 'build-frontend.cjs');
    const mockNpmScript = path.join(mockBin, 'mock-npm.cjs');
    const mockNpmPath = path.join(mockBin, process.platform === 'win32' ? 'npm.cmd' : 'npm');
    const npmLog = path.join(buildFixture, 'npm.log');
    const lockfilePath = path.join(fixtureFrontend, 'package-lock.json');

    fs.mkdirSync(fixtureFrontend, { recursive: true });
    fs.mkdirSync(fixtureScripts, { recursive: true });
    fs.mkdirSync(mockBin, { recursive: true });
    fs.copyFileSync(buildFrontendScript, fixtureBuildScript);

    const lockfile = {
      lockfileVersion: 3,
      packages: {
        '': { name: 'frontend', version: '0.1.0' },
        'node_modules/example': {
          version: '1.0.0',
          resolved: 'https://registry.npmjs.org/example/-/example-1.0.0.tgz',
          integrity: 'sha512-example',
        },
      },
    };
    fs.writeFileSync(lockfilePath, JSON.stringify(lockfile));

    const mockNpmSource = `'use strict';
const fs = require('node:fs');
const path = require('node:path');
const args = process.argv.slice(2);
fs.appendFileSync(process.env.FLO_TEST_NPM_LOG, args.join(' ') + '\\n');
if (args[0] === 'ls') {
  process.exitCode = Number(process.env.FLO_TEST_NPM_LS_STATUS || 0);
} else if (args[0] === 'ci') {
  const lockfile = JSON.parse(fs.readFileSync('package-lock.json', 'utf8'));
  const packages = { ...lockfile.packages };
  delete packages[''];
  fs.rmSync('node_modules', { recursive: true, force: true });
  fs.mkdirSync('node_modules', { recursive: true });
  fs.writeFileSync(path.join('node_modules', '.package-lock.json'), JSON.stringify({ lockfileVersion: lockfile.lockfileVersion, packages }));
} else if (args[0] !== 'run' || args[1] !== 'build') {
  process.exitCode = 9;
}
`;

    fs.writeFileSync(mockNpmScript, mockNpmSource);
    if (process.platform === 'win32') {
      fs.writeFileSync(mockNpmPath, `@echo off\r\n"${process.execPath}" "${mockNpmScript}" %*\r\n`);
    } else {
      fs.writeFileSync(mockNpmPath, `#!/usr/bin/env node\n${mockNpmSource}`, { mode: 0o755 });
    }

    const buildEnv = {
      ...process.env,
      PATH: `${mockBin}${path.delimiter}${process.env.PATH || ''}`,
      FLO_TEST_NPM_LOG: npmLog,
      FLO_TEST_NPM_LS_STATUS: '0',
    };
    const runFrontendBuild = (env: NodeJS.ProcessEnv = buildEnv) =>
      spawnSync(process.execPath, [fixtureBuildScript], {
        encoding: 'utf8',
        cwd: buildFixture,
        env,
      });
    const npmCalls = () => fs.readFileSync(npmLog, 'utf8').trim().split(/\r?\n/);

    const firstBuild = runFrontendBuild();
    assert.strictEqual(
      firstBuild.status,
      0,
      `Expected missing dependencies to install: ${firstBuild.stderr}`,
    );
    assert.deepStrictEqual(
      npmCalls(),
      ['ci', 'run build'],
      'Missing dependencies must be installed before building',
    );

    const currentBuild = runFrontendBuild();
    assert.strictEqual(
      currentBuild.status,
      0,
      `Expected current dependencies to build: ${currentBuild.stderr}`,
    );
    assert.deepStrictEqual(
      npmCalls().slice(2),
      ['ls --all --json', 'run build'],
      'A complete installation matching the lockfile must skip npm ci',
    );

    lockfile.packages['node_modules/example'].version = '1.0.1';
    fs.writeFileSync(lockfilePath, JSON.stringify(lockfile));
    const staleBuild = runFrontendBuild();
    assert.strictEqual(
      staleBuild.status,
      0,
      `Expected stale dependencies to reinstall: ${staleBuild.stderr}`,
    );
    assert.deepStrictEqual(
      npmCalls().slice(-2),
      ['ci', 'run build'],
      'A lockfile change must trigger npm ci',
    );

    const incompleteBuild = runFrontendBuild({ ...buildEnv, FLO_TEST_NPM_LS_STATUS: '1' });
    assert.strictEqual(
      incompleteBuild.status,
      0,
      `Expected incomplete dependencies to reinstall: ${incompleteBuild.stderr}`,
    );
    assert.deepStrictEqual(npmCalls().slice(-3), ['ls --all --json', 'ci', 'run build']);
  } finally {
    fs.rmSync(buildFixture, { recursive: true, force: true });
  }
  console.log('✓ build:frontend lockfile drift and incomplete installation checks verified');

  console.log('Testing kill-ports.js process identity matching...');

  // Positive cases (should match as Flo processes)
  const positiveCases = [
    'node /Users/dev/FloCafe/dist/index.js',
    'node /Users/dev/FloCafe/dist/main/index.js',
    'node C:\\FloCafe\\dist\\main\\index.js',
    '/Applications/Flo Cafe.app/Contents/MacOS/Flo Cafe',
    '/usr/bin/flocafe --no-sandbox',
    'electron . --appName=flo-desktop',
    'node /path/to/FloCafe/dev-server.js',
    'node /path/to/FloCafe/dist/index.js',
    'com.flo.desktop.helper',
    'flo-pos-service',
  ];

  for (const cmd of positiveCases) {
    assert.strictEqual(isFloProcess(cmd), true, `Expected "${cmd}" to match Flo process patterns`);
  }

  // Negative cases (should NOT match as Flo processes)
  const negativeCases = [
    'node /Users/dev/other-project/index.js',
    'node /Users/other-project/dist/index.js',
    'node /Users/other-project/dev-server.js',
    'node /home/user/app/dev-server.js',
    'node /Users/dev/FloCafe/other-server.js',
    'node /Users/dev/FloCafe-tools/dev-server.js',
    'python3 -m http.server 3000',
    'nginx: master process',
    'postgres -D /data',
    'redis-server *:6379',
  ];

  for (const cmd of negativeCases) {
    assert.strictEqual(
      isFloProcess(cmd),
      false,
      `Expected "${cmd}" to NOT match Flo process patterns`,
    );
  }

  console.log('✓ kill-ports.js pattern matching verified');

  console.log('Testing scripts/dev/nuclear-reset.sh confirmation guard...');

  // Running the reset script in non-interactive mode without -y should fail.
  const nonInteractiveResult = spawnSync('bash', [resetScript], {
    encoding: 'utf8',
    env: { ...process.env, FORCE: '', CI: '' },
  });

  assert.strictEqual(
    nonInteractiveResult.status,
    1,
    'Expected non-interactive reset without -y flag to fail with exit code 1',
  );
  assert.match(
    nonInteractiveResult.stdout + nonInteractiveResult.stderr,
    /Non-interactive shell detected/i,
    'Expected output to warn about non-interactive shell',
  );

  console.log('✓ development reset non-interactive confirmation guard verified');

  console.log('Testing nuclear-reset.sh Electron cache paths...');

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flo-reset-cache-test-'));
  try {
    const darwinHome = path.join(tmpDir, 'darwin-home');
    const darwinPaths = [
      path.join(darwinHome, 'Library/Application Support/flo-desktop/Cache'),
      path.join(darwinHome, 'Library/Application Support/flo-desktop/Code Cache'),
      path.join(darwinHome, 'Library/Caches/flo-desktop'),
    ];
    darwinPaths.forEach(mkdirp);
    const darwinResult = runReset('Darwin', { HOME: darwinHome });
    assert.strictEqual(
      darwinResult.status,
      0,
      `Expected Darwin cache cleanup to pass: ${darwinResult.stderr}`,
    );
    darwinPaths.forEach((cachePath) => {
      assert.strictEqual(
        fs.existsSync(cachePath),
        false,
        `Expected Darwin cache path to be removed: ${cachePath}`,
      );
    });
    assert.match(
      darwinResult.stdout,
      /Cleared: Electron app cache/,
      'Expected Darwin app cache removal message',
    );
    assert.match(
      darwinResult.stdout,
      /Cleared: Electron code cache/,
      'Expected Darwin code cache removal message',
    );
    assert.match(
      darwinResult.stdout,
      /Cleared: Electron system cache/,
      'Expected Darwin system cache removal message',
    );

    const linuxHome = path.join(tmpDir, 'linux-home');
    const linuxConfigHome = path.join(tmpDir, 'linux-config');
    const linuxCacheHome = path.join(tmpDir, 'linux-cache');
    const linuxPaths = [
      path.join(linuxConfigHome, 'flo-desktop/Cache'),
      path.join(linuxConfigHome, 'flo-desktop/Code Cache'),
      path.join(linuxCacheHome, 'flo-desktop'),
    ];
    linuxPaths.forEach(mkdirp);
    const linuxResult = runReset('Linux', {
      HOME: linuxHome,
      XDG_CONFIG_HOME: linuxConfigHome,
      XDG_CACHE_HOME: linuxCacheHome,
    });
    assert.strictEqual(
      linuxResult.status,
      0,
      `Expected Linux cache cleanup to pass: ${linuxResult.stderr}`,
    );
    linuxPaths.forEach((cachePath) => {
      assert.strictEqual(
        fs.existsSync(cachePath),
        false,
        `Expected Linux cache path to be removed: ${cachePath}`,
      );
    });

    const windowsAppData = path.join(tmpDir, 'windows-appdata');
    const windowsLocalAppData = path.join(tmpDir, 'windows-localappdata');
    const windowsPaths = [
      path.join(windowsAppData, 'flo-desktop/Cache'),
      path.join(windowsAppData, 'flo-desktop/Code Cache'),
      path.join(windowsLocalAppData, 'flo-desktop'),
    ];
    windowsPaths.forEach(mkdirp);
    const windowsResult = runReset('Windows_NT', {
      APPDATA: windowsAppData,
      LOCALAPPDATA: windowsLocalAppData,
    });
    assert.strictEqual(
      windowsResult.status,
      0,
      `Expected Windows cache cleanup to pass: ${windowsResult.stderr}`,
    );
    windowsPaths.forEach((cachePath) => {
      assert.strictEqual(
        fs.existsSync(cachePath),
        false,
        `Expected Windows cache path to be removed: ${cachePath}`,
      );
    });

    const missingWindowsResult = runReset('Windows_NT', {
      APPDATA: '',
      LOCALAPPDATA: '',
    });
    assert.strictEqual(
      missingWindowsResult.status,
      0,
      'Expected missing Windows cache roots to be reported without failing',
    );
    assert.match(
      missingWindowsResult.stdout,
      /Skipped: Electron app\/code cache unavailable \(APPDATA is not set\)/,
      'Expected missing APPDATA diagnostic',
    );
    assert.match(
      missingWindowsResult.stdout,
      /Skipped: Electron system cache unavailable \(LOCALAPPDATA is not set\)/,
      'Expected missing LOCALAPPDATA diagnostic',
    );
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  console.log('✓ nuclear reset Electron cache paths verified');

  console.log(
    'Testing scripts/ci/run-test-shard.cjs parameter validation and sharding behavior...',
  );

  const shardScript = path.join(rootDir, 'scripts/ci/run-test-shard.cjs');

  // Parameter validation checks
  const invalidCases = [
    {
      env: { SHARD_TOTAL: '0', SHARD_INDEX: '0' },
      expectedErr: /Invalid SHARD_TOTAL=0: expected an integer >= 1/,
    },
    {
      env: { SHARD_TOTAL: '-2', SHARD_INDEX: '0' },
      expectedErr: /Invalid SHARD_TOTAL=-2: expected an integer >= 1/,
    },
    {
      env: { SHARD_TOTAL: 'abc', SHARD_INDEX: '0' },
      expectedErr: /Invalid SHARD_TOTAL=abc: expected an integer >= 1/,
    },
    {
      env: { SHARD_TOTAL: '2.5', SHARD_INDEX: '0' },
      expectedErr: /Invalid SHARD_TOTAL=2.5: expected an integer >= 1/,
    },
    {
      env: { SHARD_TOTAL: '2', SHARD_INDEX: '-1' },
      expectedErr: /Invalid SHARD_INDEX=-1: expected an integer >= 0/,
    },
    {
      env: { SHARD_TOTAL: '2', SHARD_INDEX: '2' },
      expectedErr: /Invalid SHARD_INDEX=2: must be < SHARD_TOTAL=2/,
    },
    {
      env: { SHARD_TOTAL: '2', SHARD_INDEX: '5' },
      expectedErr: /Invalid SHARD_INDEX=5: must be < SHARD_TOTAL=2/,
    },
  ];

  for (const tc of invalidCases) {
    const res = spawnSync('node', [shardScript], {
      encoding: 'utf8',
      cwd: rootDir,
      env: { ...process.env, ...tc.env },
    });
    assert.strictEqual(res.status, 2, `Expected exit status 2 for env ${JSON.stringify(tc.env)}`);
    assert.match(res.stderr, tc.expectedErr, `Expected stderr to match ${tc.expectedErr}`);
  }

  console.log('✓ run-test-shard.cjs parameter validation verified');

  // Execution and partition behavior using temporary fixture
  const fixtureDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flo-shard-test-'));
  try {
    fs.mkdirSync(path.join(fixtureDir, 'scripts/ci'), { recursive: true });
    fs.mkdirSync(path.join(fixtureDir, 'tests'), { recursive: true });

    // Copy run-test-shard.cjs
    fs.copyFileSync(shardScript, path.join(fixtureDir, 'scripts/ci/run-test-shard.cjs'));

    // Create fixture package.json where leaf commands execute directly without scripts/run-test.cjs
    const fixturePkg = {
      name: 'fixture-app',
      scripts: {
        'test:suite-1': `node -e "console.log('RUNNING_MOCK_SUITE:test:suite-1')"`,
        'test:suite-2': `node -e "console.log('RUNNING_MOCK_SUITE:test:suite-2')"`,
        'test:suite-3': `npm run test:suite-3-inner`,
        'test:suite-3-inner': `node -e "console.log('RUNNING_MOCK_SUITE:test:suite-3')"`,
        'test:suite-4': `node -e "console.log('RUNNING_MOCK_SUITE:test:suite-4'); process.exit(77)"`,
        'test:suite-5': `node -e "console.log('RUNNING_MOCK_SUITE:test:suite-5')"`,
        'test:failing-suite': `node -e "console.log('RUNNING_MOCK_SUITE:test:failing-suite'); process.exit(1)"`,
        test: 'node scripts/run-test.cjs npm run test:suite-1 && node scripts/run-test.cjs npm run test:suite-2 && node scripts/run-test.cjs npm run test:suite-3 && node scripts/run-test.cjs npm run test:suite-4 && node scripts/run-test.cjs npm run test:suite-5',
        'test-with-fail':
          'node scripts/run-test.cjs npm run test:suite-1 && node scripts/run-test.cjs npm run test:failing-suite && node scripts/run-test.cjs npm run test:suite-3',
      },
    };
    fs.writeFileSync(path.join(fixtureDir, 'package.json'), JSON.stringify(fixturePkg, null, 2));

    // Test Shard 0 execution (suites 1, 3, 5 — including nested npm run expansion)
    const shard0 = spawnSync('node', ['scripts/ci/run-test-shard.cjs'], {
      encoding: 'utf8',
      cwd: fixtureDir,
      env: { ...process.env, SHARD_TOTAL: '2', SHARD_INDEX: '0' },
    });
    assert.strictEqual(shard0.status, 0, `Expected shard 0 to pass: ${shard0.stderr}`);
    assert.match(shard0.stdout, /RUNNING_MOCK_SUITE:test:suite-1/);
    assert.match(shard0.stdout, /RUNNING_MOCK_SUITE:test:suite-3/);
    assert.match(shard0.stdout, /RUNNING_MOCK_SUITE:test:suite-5/);
    assert.doesNotMatch(shard0.stdout, /RUNNING_MOCK_SUITE:test:suite-2/);
    assert.doesNotMatch(shard0.stdout, /RUNNING_MOCK_SUITE:test:suite-4/);

    // Test Shard 1 execution (suites 2, 4 — including in-process exit code 77 handling)
    const shard1 = spawnSync('node', ['scripts/ci/run-test-shard.cjs'], {
      encoding: 'utf8',
      cwd: fixtureDir,
      env: { ...process.env, SHARD_TOTAL: '2', SHARD_INDEX: '1' },
    });
    assert.strictEqual(shard1.status, 0, `Expected shard 1 to pass: ${shard1.stderr}`);
    assert.match(shard1.stdout, /RUNNING_MOCK_SUITE:test:suite-2/);
    assert.match(shard1.stdout, /RUNNING_MOCK_SUITE:test:suite-4/);
    assert.match(shard1.stdout, /Skipped \(ABI mismatch\)/);
    assert.doesNotMatch(shard1.stdout, /RUNNING_MOCK_SUITE:test:suite-1/);
    assert.doesNotMatch(shard1.stdout, /RUNNING_MOCK_SUITE:test:suite-3/);
    assert.doesNotMatch(shard1.stdout, /RUNNING_MOCK_SUITE:test:suite-5/);

    // Test Fail-fast on failing suite
    fixturePkg.scripts.test = fixturePkg.scripts['test-with-fail'];
    fs.writeFileSync(path.join(fixtureDir, 'package.json'), JSON.stringify(fixturePkg, null, 2));

    const failingShard = spawnSync('node', ['scripts/ci/run-test-shard.cjs'], {
      encoding: 'utf8',
      cwd: fixtureDir,
      env: { ...process.env, SHARD_TOTAL: '2', SHARD_INDEX: '1' }, // failing-suite is at index 1
    });
    assert.strictEqual(failingShard.status, 1, 'Expected failing suite to exit with code 1');
    assert.match(failingShard.stdout, /RUNNING_MOCK_SUITE:test:failing-suite/);
    assert.match(failingShard.stderr, /\[shard 1\] FAILED: test:failing-suite/);
  } finally {
    fs.rmSync(fixtureDir, { recursive: true, force: true });
  }

  console.log('✓ run-test-shard.cjs round-robin execution and fail-fast verified');

  // Real package.json test suite partition & coverage invariance
  const realPkg = JSON.parse(fs.readFileSync(path.join(rootDir, 'package.json'), 'utf8'));
  const testScript = realPkg.scripts?.test;
  assert.ok(
    typeof testScript === 'string' && testScript.length > 0,
    'package.json must define a "test" script',
  );

  const pretestScript = realPkg.scripts?.pretest;
  const releaseRegressionScript = realPkg.scripts?.['test:release-regressions'];
  assert.ok(
    typeof pretestScript === 'string' && pretestScript.includes('npm run test:release-regressions'),
    'npm pretest must run the release regression aggregate before the canonical suite',
  );
  assert.ok(
    typeof releaseRegressionScript === 'string' && releaseRegressionScript.length > 0,
    'package.json must define the release regression aggregate',
  );
  const { extractExecutedTestScripts } = require(
    path.resolve(__dirname, '../scripts/ci/validate-test-script-coverage.cjs'),
  ) as { extractExecutedTestScripts: (command: string) => string[] };
  const releaseRegressionSuites = extractExecutedTestScripts(releaseRegressionScript);
  for (const requiredSuite of [
    'test:browser-receipts',
    'test:decoupled-ui-locale',
    'test:i18n-audit-remediations',
    'test:i18n-ssr-timezone',
    'test:issue-241-localized-errors',
    'test:payment-modal-currency-adapter',
    'test:printer-fallback-and-popup-verification',
  ]) {
    assert.ok(
      releaseRegressionSuites.includes(requiredSuite),
      `release regression aggregate must include ${requiredSuite}`,
    );
  }

  const suitePattern = /(?:bash\s+tests\/run-test\.sh\s+)?npm\s+run\s+(test:[\w-]+)/g;
  const allSuites: string[] = [];
  let match: RegExpExecArray | null;
  while ((match = suitePattern.exec(testScript)) !== null) {
    if (!allSuites.includes(match[1])) allSuites.push(match[1]);
  }

  assert.ok(
    allSuites.length >= 90,
    `Expected at least 90 test suites in "test" script, got ${allSuites.length}`,
  );

  for (const suiteName of allSuites) {
    assert.ok(
      suiteName in realPkg.scripts,
      `Suite "${suiteName}" extracted from "test" script must exist in package.json scripts`,
    );
  }

  const { partitionSuites } = require(shardScript) as {
    partitionSuites: (
      suites: string[],
      total: number,
    ) => Array<{ estimatedSeconds: number; suites: string[] }>;
  };
  for (const shardCount of [2, 3, 4]) {
    const partitions = partitionSuites(allSuites, shardCount);
    assert.strictEqual(partitions.length, shardCount);
    const seen = new Set<string>();
    for (const partition of partitions) {
      assert.ok(partition.suites.length > 0, `Each shard (${shardCount}) must receive suites`);
      for (const suite of partition.suites) {
        assert.ok(!seen.has(suite), `Duplicate suite "${suite}" across ${shardCount} shards`);
        seen.add(suite);
      }
    }
    assert.strictEqual(
      seen.size,
      allSuites.length,
      `Weighted shards (${shardCount}) must cover 100% of package.json suites`,
    );
  }

  console.log(
    `✓ package.json test suite weighted sharding coverage invariance (${allSuites.length} suites across 2/3/4 shards) verified`,
  );

  // Playwright browser E2E weighted sharding coverage invariance
  const playwrightShardScript = path.join(rootDir, 'scripts/ci/run-playwright-shard.cjs');
  const { discoverBrowserSpecs, escapeSpecRegex, partitionSpecs } = require(
    playwrightShardScript,
  ) as {
    discoverBrowserSpecs: () => string[];
    escapeSpecRegex: (spec: string) => string;
    partitionSpecs: (
      specs: string[],
      total: number,
    ) => Array<{ estimatedSeconds: number; specs: string[] }>;
  };
  const browserSpecs = discoverBrowserSpecs();
  assert.ok(browserSpecs.length >= 20, `Expected browser specs, got ${browserSpecs.length}`);
  assert.ok(
    browserSpecs.every(
      (spec) => !spec.endsWith('.electron.spec.ts') && !spec.endsWith('.demo.spec.ts'),
    ),
    'Browser spec discovery must exclude Electron and Demo specs',
  );
  const playwrightShards = partitionSpecs(browserSpecs, 5);
  const seenSpecs = new Set<string>();
  for (const shard of playwrightShards) {
    assert.ok(shard.specs.length > 0, 'Every Playwright shard must receive at least one spec');
    for (const spec of shard.specs) {
      assert.ok(!seenSpecs.has(spec), `Duplicate Playwright spec "${spec}" across shards`);
      seenSpecs.add(spec);
      assert.ok(
        new RegExp(escapeSpecRegex(spec)).test(spec),
        `Escaped Playwright filter regex must match ${spec}`,
      );
    }
  }
  assert.strictEqual(
    seenSpecs.size,
    browserSpecs.length,
    'Weighted Playwright shards must cover 100% of browser specs',
  );

  const pwFixtureDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flo-pw-shard-test-'));
  try {
    const pwFixtureScript = path.join(pwFixtureDir, 'scripts/ci/run-playwright-shard.cjs');
    const pwFixtureFrontend = path.join(pwFixtureDir, 'frontend');
    const pwFixtureCli = path.join(pwFixtureFrontend, 'node_modules/@playwright/test/cli.js');
    const pwLogPath = path.join(pwFixtureDir, 'playwright-invocation.json');

    mkdirp(path.dirname(pwFixtureScript));
    mkdirp(path.join(pwFixtureFrontend, 'e2e'));
    mkdirp(path.dirname(pwFixtureCli));

    fs.copyFileSync(playwrightShardScript, pwFixtureScript);
    fs.writeFileSync(
      path.join(pwFixtureFrontend, 'e2e/alpha.spec.ts'),
      "test('basic', async () => {});\n",
    );
    // Deliberately omit a literal `@ci-tier1` string from beta.spec.ts to prove
    // tier discovery relies on Playwright `--list` rather than regex-scanning source.
    fs.writeFileSync(
      path.join(pwFixtureFrontend, 'e2e/beta.spec.ts'),
      "import { registerDynamicTierTest } from './helper';\nregisterDynamicTierTest();\n",
    );
    fs.writeFileSync(
      pwFixtureCli,
      `const fs = require('node:fs');
const argv = process.argv.slice(2);
if (argv.includes('--list')) {
  const count = process.env.PW_LIST_COUNT || '1';
  console.log('Listing tests:');
  console.log('Total: ' + count + ' ' + (count === '1' ? 'test' : 'tests') + ' in ' + (count === '0' ? '0 files' : '1 file'));
  process.exit(0);
}
fs.writeFileSync(
  process.env.PW_TEST_LOG,
  JSON.stringify({
    cwd: process.cwd(),
    argv,
    htmlDir: process.env.PLAYWRIGHT_HTML_OUTPUT_DIR,
  }),
);
`,
    );

    const standardRun = spawnSync(process.execPath, [pwFixtureScript, '--mode=standard'], {
      cwd: pwFixtureDir,
      encoding: 'utf8',
      env: {
        ...process.env,
        SHARD_TOTAL: '1',
        SHARD_INDEX: '1',
        PW_TEST_LOG: pwLogPath,
        PLAYWRIGHT_HTML_OUTPUT_DIR: '',
      },
    });
    assert.strictEqual(
      standardRun.status,
      0,
      `Playwright shard standard run failed: ${standardRun.stderr}`,
    );
    const standardInvocation = JSON.parse(fs.readFileSync(pwLogPath, 'utf8'));
    assert.strictEqual(fs.realpathSync(standardInvocation.cwd), fs.realpathSync(pwFixtureFrontend));
    assert.strictEqual(standardInvocation.htmlDir, 'playwright-report/standard');
    assert.deepStrictEqual(standardInvocation.argv, [
      'test',
      '--config=playwright.config.ts',
      '--project=chromium',
      '--pass-with-no-tests',
      '--output=test-results/standard',
      '--grep-invert=FINDING:|a paid order offers a refund, and issuing it settles against the recorded sale|@ci-tier1|@ci-tier2',
      '(?:^|/)e2e/alpha\\.spec\\.ts$',
      '(?:^|/)e2e/beta\\.spec\\.ts$',
    ]);

    const tierRun = spawnSync(process.execPath, [pwFixtureScript, '--mode=tier'], {
      cwd: pwFixtureDir,
      encoding: 'utf8',
      env: {
        ...process.env,
        SHARD_TOTAL: '1',
        SHARD_INDEX: '1',
        PW_TEST_LOG: pwLogPath,
        PW_LIST_COUNT: '1',
        PLAYWRIGHT_HTML_OUTPUT_DIR: '',
      },
    });
    assert.strictEqual(tierRun.status, 0, `Playwright shard tier run failed: ${tierRun.stderr}`);
    const tierInvocation = JSON.parse(fs.readFileSync(pwLogPath, 'utf8'));
    assert.strictEqual(tierInvocation.htmlDir, 'playwright-report/tier');
    assert.deepStrictEqual(tierInvocation.argv, [
      'test',
      '--config=playwright.config.ts',
      '--project=chromium',
      '--pass-with-no-tests',
      '--retries=0',
      '--output=test-results/tier',
      '--grep=@ci-tier1|@ci-tier2',
      '--grep-invert=FINDING:|a paid order offers a refund, and issuing it settles against the recorded sale',
      '(?:^|/)e2e/alpha\\.spec\\.ts$',
      '(?:^|/)e2e/beta\\.spec\\.ts$',
    ]);

    fs.rmSync(pwLogPath, { force: true });
    const tierSkipRun = spawnSync(process.execPath, [pwFixtureScript, '--mode=tier'], {
      cwd: pwFixtureDir,
      encoding: 'utf8',
      env: {
        ...process.env,
        SHARD_TOTAL: '1',
        SHARD_INDEX: '1',
        PW_TEST_LOG: pwLogPath,
        PW_LIST_COUNT: '0',
        PLAYWRIGHT_HTML_OUTPUT_DIR: '',
      },
    });
    assert.strictEqual(
      tierSkipRun.status,
      0,
      `Playwright shard empty tier run failed: ${tierSkipRun.stderr}`,
    );
    assert.strictEqual(
      fs.existsSync(pwLogPath),
      false,
      'Playwright shard tier run must skip launching Playwright when --list reports 0 matching tests',
    );

    const rejectedPrintFlag = spawnSync(process.execPath, [pwFixtureScript, '--print'], {
      cwd: pwFixtureDir,
      encoding: 'utf8',
    });
    assert.strictEqual(rejectedPrintFlag.status, 2);
    assert.match(rejectedPrintFlag.stderr, /Unknown argument: --print/);

    // Verify `--mode=all` splits 100%-mocked specs into the parallel `chromium-mocked`
    // project and boots `tests/e2e-server.cjs` ONCE across standard, mocked, and tier runs.
    fs.writeFileSync(
      path.join(pwFixtureFrontend, 'e2e/settings-request-budget.spec.ts'),
      "test('mocked', async () => {});\n",
    );
    const pwMultiLogPath = path.join(pwFixtureDir, 'playwright-invocations.jsonl');
    const serverEventsPath = path.join(pwFixtureDir, 'server-events.jsonl');
    const mockServerScript = path.join(pwFixtureDir, 'tests/e2e-server.cjs');
    mkdirp(path.dirname(mockServerScript));
    fs.writeFileSync(
      pwFixtureCli,
      `const fs = require('node:fs');
const argv = process.argv.slice(2);
if (argv.includes('--list')) {
  const count = process.env.PW_LIST_COUNT || '1';
  console.log('Listing tests:');
  console.log('Total: ' + count + ' ' + (count === '1' ? 'test' : 'tests') + ' in ' + (count === '0' ? '0 files' : '1 file'));
  process.exit(0);
}
fs.appendFileSync(
  process.env.PW_MULTI_LOG,
  JSON.stringify({
    argv,
    htmlDir: process.env.PLAYWRIGHT_HTML_OUTPUT_DIR,
    skipWebServer: process.env.PLAYWRIGHT_SKIP_WEBSERVER,
  }) + '\\n',
);
`,
    );
    fs.writeFileSync(
      mockServerScript,
      `const fs = require('node:fs');
const http = require('node:http');
const port = Number(new URL(process.env.E2E_SERVER_APP_BASE_URL).port);
const logPath = process.env.PW_SERVER_LOG;
fs.appendFileSync(logPath, 'start\\n');
const server = http.createServer((req, res) => {
  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ status: 'ok' }));
});
server.listen(port, '127.0.0.1');
function shutdown() {
  fs.appendFileSync(logPath, 'stop\\n');
  server.close(() => process.exit(0));
}
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
`,
    );
    const freePortResult = spawnSync(
      process.execPath,
      [
        '-e',
        "const s = require('node:net').createServer(); s.listen(0, '127.0.0.1', () => { console.log(s.address().port); s.close(); });",
      ],
      { encoding: 'utf8' },
    );
    assert.strictEqual(freePortResult.status, 0, 'Failed to allocate ephemeral test port');
    const freePort = Number(freePortResult.stdout.trim());
    assert.ok(Number.isInteger(freePort) && freePort > 0, `Invalid free port: ${freePort}`);

    const allRun = spawnSync(process.execPath, [pwFixtureScript, '--mode=all'], {
      cwd: pwFixtureDir,
      encoding: 'utf8',
      env: {
        ...process.env,
        CI: 'true',
        SHARD_TOTAL: '1',
        SHARD_INDEX: '1',
        PW_MULTI_LOG: pwMultiLogPath,
        PW_SERVER_LOG: serverEventsPath,
        PW_LIST_COUNT: '1',
        PLAYWRIGHT_SKIP_WEBSERVER: '',
        E2E_SERVER_APP_BASE_URL: `http://127.0.0.1:${freePort}`,
      },
    });
    assert.strictEqual(allRun.status, 0, `Playwright shard --mode=all failed: ${allRun.stderr}`);

    const allInvocations = fs
      .readFileSync(pwMultiLogPath, 'utf8')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line));
    assert.strictEqual(
      allInvocations.length,
      3,
      `Expected 3 stages (standard, standard-mocked, tier), got ${allInvocations.length}`,
    );
    assert.strictEqual(allInvocations[0].htmlDir, 'playwright-report/standard');
    assert.strictEqual(allInvocations[0].skipWebServer, '1');
    assert.ok(allInvocations[0].argv.includes('--project=chromium'));
    assert.ok(!allInvocations[0].argv.some((a: string) => a.includes('settings-request-budget')));

    assert.strictEqual(allInvocations[1].htmlDir, 'playwright-report/standard-mocked');
    assert.strictEqual(allInvocations[1].skipWebServer, '1');
    assert.ok(allInvocations[1].argv.includes('--project=chromium-mocked'));
    assert.ok(allInvocations[1].argv.includes('--workers=2'));
    assert.ok(allInvocations[1].argv.some((a: string) => a.includes('settings-request-budget')));

    assert.strictEqual(allInvocations[2].htmlDir, 'playwright-report/tier');
    assert.strictEqual(allInvocations[2].skipWebServer, '1');
    assert.ok(allInvocations[2].argv.includes('--retries=0'));

    const serverEvents = fs.readFileSync(serverEventsPath, 'utf8').trim().split('\n');
    assert.strictEqual(
      serverEvents.filter((e) => e === 'start').length,
      1,
      `Shared e2e-server must boot exactly once across all stages, got: ${serverEvents.join(', ')}`,
    );
    if (process.platform !== 'win32') {
      assert.deepStrictEqual(
        serverEvents,
        ['start', 'stop'],
        'Shared e2e-server must shut down cleanly after --mode=all finishes',
      );

      const startupSignalEventsPath = path.join(pwFixtureDir, 'server-startup-signal.jsonl');
      fs.writeFileSync(
        mockServerScript,
        `const fs = require('node:fs');
const logPath = process.env.PW_SERVER_LOG;
const safetyTimer = setTimeout(() => process.exit(2), 10000);
function shutdown() {
  clearTimeout(safetyTimer);
  fs.appendFileSync(logPath, 'stop\\n');
  process.exit(0);
}
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
fs.appendFileSync(logPath, 'start\\n');
`,
      );
      const signalDriver = spawnSync(
        process.execPath,
        [
          '-e',
          `const { spawn } = require('node:child_process');
const fs = require('node:fs');
const logPath = process.env.PW_SERVER_LOG;
const child = spawn(process.execPath, [process.env.PW_FIXTURE_SCRIPT, '--mode=all'], {
  cwd: process.env.PW_FIXTURE_DIR,
  stdio: ['ignore', 'ignore', 'inherit'],
  env: { ...process.env },
});
const deadline = Date.now() + 5000;
const poll = setInterval(() => {
  if (fs.existsSync(logPath) && fs.readFileSync(logPath, 'utf8').includes('start')) {
    clearInterval(poll);
    child.kill('SIGTERM');
  } else if (Date.now() > deadline) {
    clearInterval(poll);
    child.kill('SIGKILL');
    process.exit(99);
  }
}, 25);
child.once('exit', (code, signal) => {
  clearInterval(poll);
  process.stdout.write(JSON.stringify({ code, signal }));
  process.exit(0);
});`,
        ],
        {
          cwd: pwFixtureDir,
          encoding: 'utf8',
          env: {
            ...process.env,
            CI: 'true',
            SHARD_TOTAL: '1',
            SHARD_INDEX: '1',
            PW_FIXTURE_SCRIPT: pwFixtureScript,
            PW_FIXTURE_DIR: pwFixtureDir,
            PW_MULTI_LOG: pwMultiLogPath,
            PW_SERVER_LOG: startupSignalEventsPath,
            PW_LIST_COUNT: '1',
            PLAYWRIGHT_SKIP_WEBSERVER: '',
            E2E_SERVER_APP_BASE_URL: `http://127.0.0.1:${freePort}`,
          },
        },
      );
      assert.strictEqual(
        signalDriver.status,
        0,
        `Startup-signal driver failed: ${signalDriver.stderr}`,
      );
      const signalResult = JSON.parse(signalDriver.stdout.trim()) as {
        code: number | null;
        signal: string | null;
      };
      assert.strictEqual(
        signalResult.code,
        143,
        `Shard runner must exit with 143 on SIGTERM during startup, got ${JSON.stringify(signalResult)}`,
      );
      const startupSignalEvents = fs
        .readFileSync(startupSignalEventsPath, 'utf8')
        .trim()
        .split('\n');
      assert.deepStrictEqual(
        startupSignalEvents,
        ['start', 'stop'],
        'Shared e2e-server must be terminated when SIGTERM arrives before health readiness',
      );
    }

    // Verify `CI=true` fails fast when a pre-existing listener already answers `/api/health`,
    // instead of letting `probeHealth` accept an unowned server before the child binds.
    const occupiedPlaywrightLog = path.join(pwFixtureDir, 'occupied-playwright.jsonl');
    const occupiedServerLog = path.join(pwFixtureDir, 'occupied-server.jsonl');
    const occupiedDriver = spawnSync(
      process.execPath,
      [
        '-e',
        `const http = require('node:http');
const { spawn } = require('node:child_process');
const server = http.createServer((req, res) => {
  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ status: 'ok', stale: true }));
});
server.listen(0, '127.0.0.1', () => {
  const { port } = server.address();
  const child = spawn(process.execPath, [process.env.PW_FIXTURE_SCRIPT, '--mode=all'], {
    cwd: process.env.PW_FIXTURE_DIR,
    stdio: ['ignore', 'ignore', 'pipe'],
    env: {
      ...process.env,
      CI: 'true',
      SHARD_TOTAL: '1',
      SHARD_INDEX: '1',
      PW_MULTI_LOG: process.env.PW_OCCUPIED_LOG,
      PW_SERVER_LOG: process.env.PW_OCCUPIED_SERVER_LOG,
      PW_LIST_COUNT: '1',
      PLAYWRIGHT_SKIP_WEBSERVER: '',
      E2E_SERVER_APP_BASE_URL: 'http://127.0.0.1:' + port,
    },
  });
  let stderr = '';
  child.stderr.on('data', (chunk) => { stderr += chunk; });
  child.once('close', (status) => {
    server.close(() => {
      process.stdout.write(JSON.stringify({ status, stderr }));
      process.exit(0);
    });
  });
});`,
      ],
      {
        cwd: pwFixtureDir,
        encoding: 'utf8',
        env: {
          ...process.env,
          PW_FIXTURE_SCRIPT: pwFixtureScript,
          PW_FIXTURE_DIR: pwFixtureDir,
          PW_OCCUPIED_LOG: occupiedPlaywrightLog,
          PW_OCCUPIED_SERVER_LOG: occupiedServerLog,
        },
      },
    );
    assert.strictEqual(
      occupiedDriver.status,
      0,
      `Pre-existing listener driver failed: ${occupiedDriver.stderr}`,
    );
    const occupiedResult = JSON.parse(occupiedDriver.stdout.trim()) as {
      status: number | null;
      stderr: string;
    };
    assert.notStrictEqual(
      occupiedResult.status,
      0,
      'Shard runner must fail fast when a pre-existing listener answers /api/health under CI=true',
    );
    assert.match(
      occupiedResult.stderr,
      /Pre-existing listener already responds healthy/,
      `Expected pre-existing listener refusal error, got: ${occupiedResult.stderr}`,
    );
    assert.strictEqual(
      fs.existsSync(occupiedPlaywrightLog),
      false,
      'Shard runner must never invoke Playwright against an unowned pre-existing server in CI',
    );
    assert.strictEqual(
      fs.existsSync(occupiedServerLog),
      false,
      'Shard runner must fail fast before spawning e2e-server.cjs when CI port is already healthy',
    );
  } finally {
    fs.rmSync(pwFixtureDir, { recursive: true, force: true });
  }

  console.log(
    `✓ Playwright browser E2E weighted sharding invariance (${browserSpecs.length} specs across 5 shards) verified`,
  );

  // CI Workflow schema and configuration assertions
  const ciWorkflow = fs.readFileSync(path.join(rootDir, '.github/workflows/ci.yml'), 'utf8');
  const ciConfig = YAML.load(ciWorkflow) as any;

  assert.ok(ciConfig?.jobs?.['linux-tests'], 'ci.yml must define a "linux-tests" job');
  const linuxTestsJob = ciConfig.jobs['linux-tests'];
  for (const jobName of [
    'dependency-review',
    'changes',
    'tax-category-invariant',
    'linux-baseline',
    'linux-tests',
    'workflow-config-checks',
    'e2e-playwright-worker',
    'e2e-playwright',
    'native-e2e-playwright',
  ]) {
    assert.strictEqual(
      ciConfig.jobs[jobName]?.['runs-on'],
      'ubuntu-24.04',
      `${jobName} must use the pinned Ubuntu image`,
    );
  }
  assert.strictEqual(ciConfig.jobs['linux-baseline']?.['timeout-minutes'], 25);
  assert.strictEqual(linuxTestsJob['runs-on'], 'ubuntu-24.04');
  assert.strictEqual(linuxTestsJob['timeout-minutes'], 25);
  assert.strictEqual(
    linuxTestsJob.name,
    'Core Test Suite (Shard ${{ matrix.shard_number }}/4)',
    'linux-tests must display 1-indexed shard numbers in job name',
  );
  assert.strictEqual(
    linuxTestsJob.strategy?.['fail-fast'],
    false,
    'linux-tests strategy.fail-fast must be false',
  );
  assert.deepStrictEqual(
    linuxTestsJob.strategy?.matrix?.shard,
    [0, 1, 2, 3],
    'linux-tests matrix.shard must be [0, 1, 2, 3]',
  );
  assert.deepStrictEqual(
    linuxTestsJob.strategy?.matrix?.include?.map((entry: any) => entry.shard_number),
    [1, 2, 3, 4],
    'linux-tests matrix must include 1-indexed shard_number mappings',
  );

  const shardRunStep = linuxTestsJob.steps.find(
    (step: any) => step.name === 'Core test suite (shard ${{ matrix.shard }})',
  );
  assert.ok(shardRunStep, 'linux-tests must define its core test suite step');
  assert.strictEqual(
    shardRunStep.run.trim(),
    "xvfb-run -a --server-args='-screen 0 1280x800x24' env SHARD_TOTAL=4 SHARD_INDEX=${{ matrix.shard }} node scripts/ci/run-test-shard.cjs",
  );
  assert.ok(
    linuxTestsJob.steps.some((step: any) => step.if === 'matrix.shard == 0'),
    'Payment method split check must run only on shard 0',
  );
  assert.ok(
    linuxTestsJob.steps.some(
      (step: any) =>
        step.name === 'Install frontend dependencies' && step['working-directory'] === 'frontend',
    ),
    'linux-tests must include frontend dependencies installation step',
  );

  const linuxBaselineJob = ciConfig.jobs['linux-baseline'];
  const baselineBuildStep = linuxBaselineJob.steps.find(
    (step: any) => step.name === 'Build frontend',
  );
  assert.strictEqual(
    baselineBuildStep.run.trim(),
    'cd frontend && npx cross-env NEXT_BUILD_MODE=desktop npm run build',
    'linux-baseline must reuse its installed frontend dependencies for the build',
  );

  console.log('✓ CI workflow linux-tests matrix and sharding configuration verified');

  // The Windows uninstaller wrapper only uses Node built-ins and probes the
  // Windows runtime/Pester. Keep that job independent from the application's
  // postinstall, which downloads Electron and rebuilds native dependencies.
  const changesJob = ciConfig.jobs.changes;
  const pathFilterStep = changesJob.steps.find((step: any) => step.id === 'filter');
  assert.ok(pathFilterStep, 'changes must define the path filter step');
  const pathFilters = YAML.load(pathFilterStep.with.filters) as any;
  assert.deepStrictEqual(
    changesJob.outputs.uninstaller,
    '${{ steps.filter.outputs.uninstaller }}',
    'changes must expose the uninstaller filter result to dependent jobs',
  );
  assert.deepStrictEqual(
    pathFilters.uninstaller,
    [
      'scripts/uninstallers/**',
      'tests/windows-uninstaller.Tests.ps1',
      'tests/run-windows-uninstaller-tests.cjs',
      'package.json',
      'package-lock.json',
      '.github/workflows/ci.yml',
    ],
    'uninstaller path filtering must remain wired to the Windows test inputs',
  );
  for (const toolingInput of [
    'tests/register-tsx.cjs',
    'tests/tsconfig.json',
    'tests/helpers/test-setup.ts',
  ]) {
    assert.ok(
      Array.isArray(pathFilters.tooling) && pathFilters.tooling.includes(toolingInput),
      `tooling path filter must include ${toolingInput} so windows-tooling triggers on test harness changes`,
    );
  }

  const windowsJob = ciConfig.jobs['windows-uninstaller'];
  assert.ok(windowsJob, 'ci.yml must define a Windows uninstaller job');
  assert.strictEqual(windowsJob.needs, 'changes');
  assert.strictEqual(windowsJob.if, "${{ needs.changes.outputs.uninstaller == 'true' }}");
  assert.strictEqual(windowsJob['runs-on'], 'windows-latest');
  assert.strictEqual(windowsJob['timeout-minutes'], 5);

  const windowsSteps = windowsJob.steps as any[];
  const setupNodeIndex = windowsSteps.findIndex((step) => step.name === 'Set up Node.js 22');
  const uninstallerTestIndex = windowsSteps.findIndex(
    (step) => step.name === 'Run Windows uninstaller Pester tests',
  );
  assert.ok(setupNodeIndex >= 0, 'Windows job must set up Node.js 22');
  assert.ok(uninstallerTestIndex > setupNodeIndex, 'Windows wrapper must run after Node.js setup');
  assert.strictEqual(windowsSteps[setupNodeIndex].with?.['node-version'], '22');

  // YAML parsing normalizes quoted scalars, folded/literal blocks, and
  // indentation. Trimming the parsed scalar keeps formatting changes harmless
  // while preserving command contents and order for the boundary check.
  const windowsRunSteps = windowsSteps
    .map((step, index) => ({
      index,
      command: typeof step.run === 'string' ? step.run.trim() : null,
    }))
    .filter((step): step is { index: number; command: string } => step.command !== null);
  assert.deepStrictEqual(
    windowsRunSteps.map((step) => step.index),
    [uninstallerTestIndex],
    'Windows job must have exactly one shell step, after Node.js setup',
  );
  assert.deepStrictEqual(
    windowsRunSteps.map((step) => step.command),
    ['node tests/run-windows-uninstaller-tests.cjs'],
    'Windows job must invoke the built-in-only uninstaller wrapper directly',
  );
  const windowsRunCommands = windowsRunSteps.map((step) => step.command).join('\n');
  assert.doesNotMatch(windowsRunCommands, /\bnpm(?:\.cmd)?\s+(?:ci|i|install|run\s+postinstall)\b/);
  assert.doesNotMatch(
    windowsRunCommands,
    /install-electron|electron-builder install-app-deps|verify:electron/,
  );

  console.log('✓ Windows uninstaller CI boundary avoids application postinstall');

  // Validate full-cross-platform-matrix.yml build-matrix and sharded test-matrix
  const matrixPath = path.join(rootDir, '.github/workflows/full-cross-platform-matrix.yml');
  const matrixConfig = YAML.load(fs.readFileSync(matrixPath, 'utf8')) as any;
  const buildMatrixJob = matrixConfig.jobs['build-matrix'];
  assert.ok(buildMatrixJob, 'full-cross-platform-matrix.yml must define build-matrix job');
  const buildFrontendVerifyStep = buildMatrixJob.steps.find(
    (step: any) =>
      typeof step.run === 'string' &&
      step.run.includes('npm run test:locale-chunks') &&
      step.run.includes('npm run test:issue-241-localized-errors'),
  );
  assert.ok(
    buildFrontendVerifyStep,
    'build-matrix must run both test:locale-chunks and test:issue-241-localized-errors while frontend/.next is present',
  );
  assert.strictEqual(
    buildFrontendVerifyStep.shell,
    'bash',
    'build-matrix frontend verification step must use shell: bash so non-zero exit codes fail fast on Windows',
  );
  const linuxRow = buildMatrixJob.strategy?.matrix?.include?.find(
    (entry: any) => entry.name === 'linux-x64',
  );
  assert.ok(linuxRow, 'full-cross-platform-matrix.yml matrix must define linux-x64 row');
  const buildDepsStep = buildMatrixJob.steps.find(
    (step: any) => step.name === 'Install platform dependencies',
  );
  assert.ok(buildDepsStep, 'build-matrix must define Install platform dependencies step');
  const aptStubs = {
    sudo: '#!/bin/sh\nexec "$@"\n',
    'apt-get': makeArgLoggerStub('apt-get'),
  };
  const buildLinuxDeps = executeWorkflowStep(buildDepsStep, {
    expressions: { 'matrix.extra-deps': linuxRow['extra-deps'] },
    fakeCommands: aptStubs,
  });
  assert.strictEqual(
    buildLinuxDeps.status,
    0,
    `linux-x64 build-matrix extra-deps failed: ${buildLinuxDeps.stderr}`,
  );
  assert.ok(
    buildLinuxDeps.commands.some(
      (cmd) => cmd[0] === 'apt-get' && cmd.includes('install') && cmd.includes('xvfb'),
    ),
    'linux-x64 build-matrix Install platform dependencies step must invoke apt-get install with xvfb',
  );

  const testMatrixJob = matrixConfig.jobs['test-matrix'];
  assert.ok(testMatrixJob, 'full-cross-platform-matrix.yml must define sharded test-matrix job');
  const testRows = testMatrixJob.strategy?.matrix?.include || [];
  const linuxTestRows = testRows.filter((entry: any) => entry.name === 'linux-x64');
  const macosTestJob = matrixConfig.jobs['test-macos'];
  assert.ok(macosTestJob, 'full-cross-platform-matrix.yml must define test-macos job');
  assert.deepStrictEqual(
    macosTestJob.steps,
    testMatrixJob.steps,
    'test-macos must run the same steps as test-matrix',
  );
  assert.ok(
    !testRows.some((entry: any) => String(entry.os).startsWith('macos')),
    'test-matrix must not run macOS on pushes',
  );
  const macosTestRows = macosTestJob.strategy?.matrix?.include || [];
  const windowsTestRows = testRows.filter((entry: any) => entry.name === 'windows-x64');
  assert.strictEqual(linuxTestRows.length, 2, 'test-matrix must shard linux-x64 across 2 shards');
  assert.strictEqual(macosTestRows.length, 2, 'test-macos must shard macos across 2 shards');
  assert.strictEqual(
    windowsTestRows.length,
    3,
    'test-matrix must shard windows-x64 across 3 shards',
  );
  const testDepsStep = testMatrixJob.steps.find(
    (step: any) => step.name === 'Install platform dependencies',
  );
  assert.ok(testDepsStep, 'test-matrix must define Install platform dependencies step');
  for (const row of linuxTestRows) {
    const linuxDepsResult = executeWorkflowStep(testDepsStep, {
      expressions: { 'matrix.extra-deps': row['extra-deps'] },
      fakeCommands: aptStubs,
    });
    assert.strictEqual(
      linuxDepsResult.status,
      0,
      `linux-x64 test-matrix shard ${row.shard} extra-deps failed: ${linuxDepsResult.stderr}`,
    );
    assert.ok(
      linuxDepsResult.commands.some(
        (cmd) => cmd[0] === 'apt-get' && cmd.includes('install') && cmd.includes('xvfb'),
      ),
      `linux-x64 test-matrix shard ${row.shard} must invoke apt-get install with xvfb`,
    );
  }

  const pretestStep = testMatrixJob.steps.find((step: any) => step.name === 'Run pretest checks');
  assert.ok(pretestStep, 'test-matrix must define Run pretest checks step');
  assert.strictEqual(pretestStep.if, 'matrix.shard == 0');
  assert.strictEqual(
    pretestStep.shell,
    'bash',
    'pretest step must explicitly use bash shell for cross-platform compatibility',
  );
  const pretestStubs = {
    'xvfb-run': makeArgLoggerStub('xvfb-run'),
    npm: makeArgLoggerStub('npm'),
  };
  const pretestLinux = executeWorkflowStep(pretestStep, {
    expressions: { 'runner.os': 'Linux' },
    fakeCommands: pretestStubs,
  });
  assert.strictEqual(pretestLinux.status, 0, `pretest Linux step failed: ${pretestLinux.stderr}`);
  assert.deepStrictEqual(
    pretestLinux.commands,
    [['xvfb-run', '-a', '--server-args=-screen 0 1280x800x24', 'npm', 'run', 'pretest']],
    'pretest step must execute npm run pretest under xvfb-run on Linux',
  );
  for (const nonLinuxOs of ['macOS', 'Windows']) {
    const pretestNonLinux = executeWorkflowStep(pretestStep, {
      expressions: { 'runner.os': nonLinuxOs },
      fakeCommands: pretestStubs,
    });
    assert.strictEqual(
      pretestNonLinux.status,
      0,
      `pretest ${nonLinuxOs} step failed: ${pretestNonLinux.stderr}`,
    );
    assert.deepStrictEqual(
      pretestNonLinux.commands,
      [['npm', 'run', 'pretest']],
      `pretest step must execute npm run pretest directly on ${nonLinuxOs}`,
    );
  }

  const testStep = testMatrixJob.steps.find(
    (step: any) =>
      step.name ===
      'Run platform test shard (${{ matrix.shard_number }}/${{ matrix.shard_total }})',
  );
  assert.ok(testStep, 'test-matrix must define sharded platform test step');
  assert.strictEqual(
    testStep.shell,
    'bash',
    'platform test shard step must explicitly use bash shell for cross-platform compatibility',
  );
  const testShardStubs = {
    'xvfb-run': makeArgLoggerStub('xvfb-run'),
    node: makeArgLoggerStub('node'),
  };
  const testStepLinux = executeWorkflowStep(testStep, {
    expressions: { 'runner.os': 'Linux' },
    fakeCommands: testShardStubs,
  });
  assert.strictEqual(
    testStepLinux.status,
    0,
    `test shard Linux step failed: ${testStepLinux.stderr}`,
  );
  assert.deepStrictEqual(
    testStepLinux.commands,
    [
      [
        'xvfb-run',
        '-a',
        '--server-args=-screen 0 1280x800x24',
        'node',
        'scripts/ci/run-test-shard.cjs',
      ],
    ],
    'test step must execute run-test-shard.cjs under xvfb-run on Linux',
  );
  for (const nonLinuxOs of ['macOS', 'Windows']) {
    const testStepNonLinux = executeWorkflowStep(testStep, {
      expressions: { 'runner.os': nonLinuxOs },
      fakeCommands: testShardStubs,
    });
    assert.strictEqual(
      testStepNonLinux.status,
      0,
      `test shard ${nonLinuxOs} step failed: ${testStepNonLinux.stderr}`,
    );
    assert.deepStrictEqual(
      testStepNonLinux.commands,
      [['node', 'scripts/ci/run-test-shard.cjs']],
      `test step must execute run-test-shard.cjs directly on ${nonLinuxOs}`,
    );
  }

  // Verify GitHub Actions hygiene across all workflows: explicit timeout-minutes,
  // least-privilege top-level permissions, and commit-SHA pinned third-party actions.
  const workflowsDir = path.join(rootDir, '.github/workflows');
  for (const fileName of fs.readdirSync(workflowsDir).filter((f) => f.endsWith('.yml'))) {
    const wf = YAML.load(fs.readFileSync(path.join(workflowsDir, fileName), 'utf8')) as any;
    assert.deepStrictEqual(
      wf.permissions,
      { contents: 'read' },
      `${fileName} must use least-privilege top-level permissions (contents: read)`,
    );
    for (const [jobId, job] of Object.entries<any>(wf.jobs || {})) {
      if (job['runs-on']) {
        assert.ok(
          typeof job['timeout-minutes'] === 'number' && job['timeout-minutes'] > 0,
          `${fileName} job "${jobId}" must declare timeout-minutes`,
        );
      }
      for (const step of job.steps || []) {
        if (typeof step.uses === 'string' && !step.uses.startsWith('./')) {
          assert.match(
            step.uses,
            /@[0-9a-f]{40}$/,
            `${fileName} job "${jobId}" action "${step.uses}" must be pinned to a full 40-char commit SHA`,
          );
        }
      }
    }
  }

  console.log(
    '✓ Full cross-platform matrix sharding and workflow security/timeout invariants verified',
  );

  console.log('All dev tooling script tests passed cleanly!');
}

runTest();
