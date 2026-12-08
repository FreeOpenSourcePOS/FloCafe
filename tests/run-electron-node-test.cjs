'use strict';

const { spawnSync } = require('node:child_process');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const electronPath = require('electron');
const tsxLoader = pathToFileURL(require.resolve('tsx')).href;
const registerTsx = path.resolve(__dirname, 'register-tsx.cjs');
const testsTsconfig = path.resolve(__dirname, 'tsconfig.json');
const rebuildCli = path.join(path.dirname(require.resolve('@electron/rebuild')), 'cli.js');

function runElectronNode(extraArgs, stdio = 'inherit') {
  return spawnSync(electronPath, extraArgs, {
    stdio,
    env: {
      ...process.env,
      ELECTRON_RUN_AS_NODE: '1',
    },
    encoding: stdio === 'pipe' ? 'utf8' : undefined,
    timeout: 600_000,
  });
}

function verifyBetterSqlite3() {
  const result = runElectronNode(
    [
      '-e',
      "const Database = require('better-sqlite3'); const db = new Database(':memory:'); db.close();",
    ],
    'pipe',
  );
  return {
    ok: result.status === 0 && !result.error && !result.signal,
    error: result.error || result.stderr || result.stdout,
  };
}

function rebuildBetterSqlite3() {
  console.log('[test-runner] Rebuilding better-sqlite3 for the installed Electron runtime...');
  return spawnSync(process.execPath, [rebuildCli, '-f', '-w', 'better-sqlite3'], {
    stdio: 'inherit',
    env: process.env,
    timeout: 600_000,
  });
}

function ensureBetterSqlite3() {
  let sqliteCheck = verifyBetterSqlite3();
  if (sqliteCheck.ok) return { ok: true, status: 0 };

  console.warn('[test-runner] better-sqlite3 failed to load in Electron.');
  if (sqliteCheck.error) console.warn(String(sqliteCheck.error).trim());

  const rebuild = rebuildBetterSqlite3();
  if (rebuild.error || rebuild.signal || rebuild.status !== 0) {
    if (rebuild.error) console.error(rebuild.error);
    if (rebuild.signal) console.error('Process killed by signal:', rebuild.signal);
    return { ok: false, status: rebuild.status ?? 1 };
  }

  sqliteCheck = verifyBetterSqlite3();
  if (!sqliteCheck.ok) {
    console.error('[test-runner] better-sqlite3 still cannot load after rebuild.');
    if (sqliteCheck.error) console.error(String(sqliteCheck.error).trim());
    return { ok: false, status: 1 };
  }
  return { ok: true, status: 0 };
}

function main() {
  const args = process.argv.slice(2);
  if (args.length === 0) {
    console.error('Usage: node tests/run-electron-node-test.cjs <test-file> [args...]');
    process.exit(1);
  }

  if (process.env.FLO_SQLITE_VERIFIED !== '1') {
    const check = ensureBetterSqlite3();
    if (!check.ok) {
      process.exit(check.status);
    }
  }

  const result = spawnSync(electronPath, ['--import', tsxLoader, '-r', registerTsx, ...args], {
    stdio: 'inherit',
    env: {
      ...process.env,
      ELECTRON_RUN_AS_NODE: '1',
      TSX_TSCONFIG_PATH: testsTsconfig,
      FLO_SQLITE_VERIFIED: '1',
    },
    timeout: 600_000,
  });

  if (result.error || result.signal) {
    console.error(result.error);
    process.exit(1);
  }

  process.exit(result.status ?? 1);
}

if (require.main === module) {
  main();
}

module.exports = {
  electronPath,
  tsxLoader,
  registerTsx,
  testsTsconfig,
  verifyBetterSqlite3,
  rebuildBetterSqlite3,
  ensureBetterSqlite3,
};
