#!/usr/bin/env node
'use strict';

/**
 * Runs the `test:release-regressions` suite chain while sharing a single headless Chromium
 * BrowserServer across all Playwright-using test files.
 *
 * Each child test process connects over `FLO_SHARED_CHROMIUM_WS_ENDPOINT`, creates its own
 * isolated BrowserContext/page, and closes only its client connection when done.
 *
 * Usage:
 *   node scripts/run-release-regressions.cjs test:browser-receipts test:decoupled-ui-locale ...
 */

const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const REPO_ROOT = path.resolve(__dirname, '..');
const PLAYWRIGHT_PATH = path.resolve(REPO_ROOT, 'frontend', 'node_modules', '@playwright', 'test');
const SHELL_META_RE = /[|&;<>`$"'\n\r*?()[\]{}\\]/;

function loadScripts() {
  const pkgPath = path.join(REPO_ROOT, 'package.json');
  const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
  return pkg.scripts || {};
}

function runSuiteCommand(suiteName, command, env, tsxTooling) {
  if (!command || typeof command !== 'string') {
    console.error(`[release-regressions] Missing script in package.json: ${suiteName}`);
    return Promise.resolve(false);
  }

  const trimmed = command.trim();
  const tokens = !SHELL_META_RE.test(trimmed) ? trimmed.split(/\s+/).filter(Boolean) : null;

  return new Promise((resolve) => {
    let child;
    if (
      tokens &&
      tokens[0] === 'tsx' &&
      tokens[1] === '--tsconfig' &&
      tokens[2] === 'tests/tsconfig.json' &&
      tokens[3] === '-r' &&
      (tokens[4] === './tests/register-tsx.cjs' || tokens[4] === 'tests/register-tsx.cjs') &&
      tokens.length >= 6
    ) {
      // Launch directly with tsx preloaded to skip the tsx CLI parent/child wrapper.
      child = spawn(
        process.execPath,
        ['--import', tsxTooling.tsxLoader, '-r', tsxTooling.registerTsx, ...tokens.slice(5)],
        {
          cwd: REPO_ROOT,
          stdio: 'inherit',
          env: { ...env, TSX_TSCONFIG_PATH: tsxTooling.testsTsconfig },
        },
      );
    } else {
      child = spawn(trimmed, {
        cwd: REPO_ROOT,
        stdio: 'inherit',
        env,
        shell: true,
      });
    }

    const timer = setTimeout(() => {
      console.error(`[release-regressions] ${suiteName} timed out after 600s`);
      child.kill('SIGTERM');
    }, 600_000);

    child.once('error', (error) => {
      clearTimeout(timer);
      console.error(`[release-regressions] ${suiteName} failed to spawn: ${error.message}`);
      resolve(false);
    });

    child.once('exit', (code, signal) => {
      clearTimeout(timer);
      if (signal) {
        console.error(`[release-regressions] ${suiteName} killed by signal ${signal}`);
        resolve(false);
        return;
      }
      resolve(code === 0);
    });
  });
}

async function main() {
  const suiteNames = process.argv.slice(2);
  if (suiteNames.length === 0) {
    console.error(
      'Usage: node scripts/run-release-regressions.cjs <test:script-1> [test:script-2 ...]',
    );
    process.exit(2);
  }

  const scripts = loadScripts();
  const tsxTooling = {
    tsxLoader: pathToFileURL(require.resolve('tsx', { paths: [REPO_ROOT] })).href,
    registerTsx: path.resolve(REPO_ROOT, 'tests', 'register-tsx.cjs'),
    testsTsconfig: path.resolve(REPO_ROOT, 'tests', 'tsconfig.json'),
  };

  let browserServer = null;
  let wsEndpoint = process.env.FLO_SHARED_CHROMIUM_WS_ENDPOINT || '';

  if (!wsEndpoint) {
    try {
      const { chromium } = require(PLAYWRIGHT_PATH);
      browserServer = await chromium.launchServer({
        headless: true,
        args: process.platform === 'linux' ? ['--no-sandbox', '--disable-dev-shm-usage'] : [],
      });
      wsEndpoint = browserServer.wsEndpoint();
    } catch (err) {
      if (process.env.REQUIRE_VISUAL_EVIDENCE === '1') {
        throw err;
      }
      console.warn(
        `[release-regressions] Shared Chromium unavailable (${err?.message || err}); suites will fall back individually.`,
      );
    }
  }

  const closeServer = async () => {
    if (!browserServer) return;
    const srv = browserServer;
    browserServer = null;
    try {
      await srv.close();
    } catch {
      /* ignore shutdown race */
    }
  };

  const onSignal = (signal) => {
    void closeServer().finally(() => {
      process.exit(signal === 'SIGINT' ? 130 : 143);
    });
  };
  process.once('SIGINT', onSignal);
  process.once('SIGTERM', onSignal);

  const childEnv = { ...process.env };
  if (wsEndpoint) {
    childEnv.FLO_SHARED_CHROMIUM_WS_ENDPOINT = wsEndpoint;
  }

  try {
    for (const suiteName of suiteNames) {
      const ok = await runSuiteCommand(suiteName, scripts[suiteName], childEnv, tsxTooling);
      if (!ok) {
        process.exitCode = 1;
        return;
      }
    }
  } finally {
    process.off('SIGINT', onSignal);
    process.off('SIGTERM', onSignal);
    await closeServer();
  }
}

main().catch((err) => {
  console.error('[release-regressions] Fatal error:', err);
  process.exit(1);
});
