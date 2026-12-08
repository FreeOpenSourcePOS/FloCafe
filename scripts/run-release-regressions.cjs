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

function withNodeModulesBinInPath(baseEnv, repoRoot) {
  const env = { ...baseEnv };
  const binDir = path.join(repoRoot, 'node_modules', '.bin');
  const pathKey = Object.keys(env).find((key) => key.toLowerCase() === 'path') || 'PATH';
  const currentPath = env[pathKey] || '';
  env[pathKey] = currentPath ? `${binDir}${path.delimiter}${currentPath}` : binDir;
  return env;
}

function terminateChild(child, isDetached, signal) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  if (isDetached && typeof child.pid === 'number' && child.pid > 0) {
    try {
      process.kill(-child.pid, signal);
      return;
    } catch {
      /* fall through to direct child.kill */
    }
  }
  try {
    child.kill(signal);
  } catch {
    /* ignore exit race */
  }
}

function runSuiteCommand(suiteName, command, env, tsxTooling, onChild) {
  if (!command || typeof command !== 'string') {
    console.error(`[release-regressions] Missing script in package.json: ${suiteName}`);
    return Promise.resolve(false);
  }

  const trimmed = command.trim();
  const tokens = !SHELL_META_RE.test(trimmed) ? trimmed.split(/\s+/).filter(Boolean) : null;

  return new Promise((resolve) => {
    let child;
    let isDetached = false;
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
      isDetached = process.platform !== 'win32';
      child = spawn(trimmed, {
        cwd: REPO_ROOT,
        stdio: 'inherit',
        env: withNodeModulesBinInPath(env, REPO_ROOT),
        shell: true,
        detached: isDetached,
      });
    }

    let resolveExit;
    const exitPromise = new Promise((r) => {
      resolveExit = r;
    });

    if (onChild) onChild({ child, isDetached, exitPromise });

    let killEscalationTimer = null;
    const timer = setTimeout(() => {
      console.error(`[release-regressions] ${suiteName} timed out after 600s`);
      terminateChild(child, isDetached, 'SIGTERM');
      killEscalationTimer = setTimeout(() => {
        terminateChild(child, isDetached, 'SIGKILL');
      }, 2_000);
      killEscalationTimer.unref?.();
    }, 600_000);

    const cleanup = () => {
      clearTimeout(timer);
      if (killEscalationTimer) clearTimeout(killEscalationTimer);
      if (onChild) onChild(null);
      resolveExit();
    };

    child.once('error', (error) => {
      cleanup();
      console.error(`[release-regressions] ${suiteName} failed to spawn: ${error.message}`);
      resolve(false);
    });

    child.once('exit', (code, signal) => {
      cleanup();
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
        args: process.platform === 'linux' ? ['--disable-dev-shm-usage'] : [],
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

  let closePromise = null;
  const closeServer = () => {
    if (!closePromise) {
      closePromise = (async () => {
        if (!browserServer) return;
        const srv = browserServer;
        browserServer = null;
        try {
          await srv.close();
        } catch {
          /* ignore shutdown race */
        }
      })();
    }
    return closePromise;
  };

  let activeChildHandle = null;
  let interrupted = false;

  const stopActiveChild = async (signal) => {
    const handle = activeChildHandle;
    if (!handle) return;
    const { child, isDetached, exitPromise } = handle;
    if (child.exitCode !== null || child.signalCode !== null) return;
    terminateChild(child, isDetached, signal);
    let graceTimer = null;
    try {
      await Promise.race([
        exitPromise,
        new Promise((resolve) => {
          graceTimer = setTimeout(() => {
            terminateChild(child, isDetached, 'SIGKILL');
            resolve();
          }, 2_000);
          graceTimer.unref?.();
        }),
      ]);
      if (child.exitCode === null && child.signalCode === null) {
        let killWaitTimer = null;
        try {
          await Promise.race([
            exitPromise,
            new Promise((resolve) => {
              killWaitTimer = setTimeout(resolve, 500);
              killWaitTimer.unref?.();
            }),
          ]);
        } finally {
          if (killWaitTimer) clearTimeout(killWaitTimer);
        }
      }
    } finally {
      if (graceTimer) clearTimeout(graceTimer);
    }
  };

  const onSignal = (signal) => {
    interrupted = true;
    const exitCode = signal === 'SIGINT' ? 130 : 143;
    process.exitCode = exitCode;
    void Promise.allSettled([stopActiveChild(signal), closeServer()]).finally(() => {
      process.exit(exitCode);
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
      if (interrupted) return;
      const ok = await runSuiteCommand(
        suiteName,
        scripts[suiteName],
        childEnv,
        tsxTooling,
        (handle) => {
          activeChildHandle = handle;
        },
      );
      if (interrupted) return;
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
