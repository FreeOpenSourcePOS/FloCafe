#!/usr/bin/env node
/*
 * Runs the browser E2E suite as concurrent shards on one machine.
 *
 * Each shard is `scripts/ci/run-playwright-shard.cjs --mode=all` with its own E2E server ports,
 * temporary database (created by `tests/e2e-server.cjs`), and results folder, so shards cannot
 * collide. Demo and Electron specs are not part of the shards; run `npm run test:e2e:demo` for
 * the Demo suite.
 *
 * Usage (from the repository root):
 *   npm run test:e2e:browser:parallel
 *   npm run test:e2e:browser:parallel -- auth.spec.ts      # focused: one isolated server
 *
 * Environment:
 *   FLO_BROWSER_SHARDS=N       concurrent shards (default 3)
 *   FLO_BROWSER_REUSE_BUILD=1  skip `npm run build` and `npm run build:frontend`
 */

'use strict';

const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { createWriteStream } = require('node:fs');
const { mkdir, mkdtemp } = require('node:fs/promises');
const { createServer } = require('node:net');
const path = require('node:path');

const { TIER_GREP_INVERT } = require('./ci/run-playwright-shard.cjs');

const REPO_ROOT = path.resolve(__dirname, '..');
const FRONTEND_DIR = path.join(REPO_ROOT, 'frontend');
const SHARD_RUNNER = path.join(__dirname, 'ci', 'run-playwright-shard.cjs');
const PLAYWRIGHT_CLI = path.join(FRONTEND_DIR, 'node_modules', '@playwright', 'test', 'cli.js');
const DEFAULT_SHARDS = 3;

function resolveShardCount(value) {
  if (value === undefined || value === '') return DEFAULT_SHARDS;
  const count = Number(value);
  if (!Number.isInteger(count) || count < 1) {
    throw new Error(`Invalid FLO_BROWSER_SHARDS=${value}: expected an integer >= 1.`);
  }
  return count;
}

function buildShardEnv(baseEnv, { ports, resultsRoot, index, total }) {
  const [api, kds, serverApp] = ports;
  return {
    ...baseEnv,
    SHARD_TOTAL: String(total),
    SHARD_INDEX: String(index),
    PLAYWRIGHT_RESULTS_ROOT: resultsRoot,
    E2E_BASE_URL: `http://127.0.0.1:${api}`,
    E2E_KDS_BASE_URL: `http://127.0.0.1:${kds}`,
    E2E_SERVER_APP_BASE_URL: `http://127.0.0.1:${serverApp}`,
  };
}

function exited(child) {
  return once(child, 'close').then(([code, signal]) => (signal ? 1 : (code ?? 1)));
}

async function run(command, args, options) {
  const code = await exited(spawn(command, args, options));
  if (code !== 0) throw new Error(`${command} ${args.join(' ')} exited with ${code}`);
}

async function allocatePorts(count) {
  const listeners = [];
  try {
    for (let index = 0; index < count; index++) {
      const listener = createServer();
      listeners.push(listener);
      listener.listen(0, '127.0.0.1');
      await once(listener, 'listening');
    }
    return listeners.map((listener) => listener.address().port);
  } finally {
    await Promise.all(
      listeners.map((listener) => new Promise((resolve) => listener.close(resolve))),
    );
  }
}

async function main() {
  const focused = process.argv.slice(2);
  const shards = focused.length ? 1 : resolveShardCount(process.env.FLO_BROWSER_SHARDS);
  const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';

  if (process.env.FLO_BROWSER_REUSE_BUILD !== '1') {
    for (const task of ['build', 'build:frontend']) {
      await run(npm, ['run', task], {
        cwd: REPO_ROOT,
        stdio: 'inherit',
        shell: process.platform === 'win32',
      });
    }
  }
  await run(process.execPath, [PLAYWRIGHT_CLI, 'install', 'chromium'], {
    cwd: FRONTEND_DIR,
    stdio: 'inherit',
  });

  const resultsParent = path.join(FRONTEND_DIR, 'test-results');
  await mkdir(resultsParent, { recursive: true });
  const directory = await mkdtemp(path.join(resultsParent, 'parallel-'));
  const ports = await allocatePorts(shards * 3);
  console.log(`Browser test logs and artifacts: ${directory}`);

  const children = new Set();
  let interrupted = false;
  const forward = (signal) => {
    interrupted = true;
    for (const child of children) child.kill(signal);
  };
  process.on('SIGINT', () => forward('SIGINT'));
  process.on('SIGTERM', () => forward('SIGTERM'));

  async function runShard(index) {
    const name = focused.length ? 'focused' : `shard-${index}`;
    const logfile = path.join(directory, `${name}.log`);
    const output = createWriteStream(logfile);
    await once(output, 'open');
    const resultsRoot = path.relative(FRONTEND_DIR, path.join(directory, name));
    const env = buildShardEnv(process.env, {
      ports: ports.slice((index - 1) * 3, index * 3),
      resultsRoot,
      index,
      total: shards,
    });
    const [command, args] = focused.length
      ? [
          process.execPath,
          [
            PLAYWRIGHT_CLI,
            'test',
            '--config=playwright.config.ts',
            '--project=chromium',
            '--project=chromium-mocked',
            '--reporter=line',
            `--output=${path.join(directory, name)}`,
            `--grep-invert=${TIER_GREP_INVERT}`,
            ...focused,
          ],
        ]
      : [process.execPath, [SHARD_RUNNER, '--mode=all']];
    const child = spawn(command, args, {
      cwd: focused.length ? FRONTEND_DIR : REPO_ROOT,
      env,
      stdio: ['ignore', output.fd, output.fd],
    });
    children.add(child);
    const startedAt = Date.now();
    try {
      const code = await exited(child);
      const seconds = Math.round((Date.now() - startedAt) / 1000);
      if (code !== 0) {
        const verb = interrupted ? 'interrupted' : 'failed';
        throw new Error(`${name} ${verb} after ${seconds}s. See ${logfile}`);
      }
      console.log(`${name} passed in ${seconds}s`);
    } finally {
      children.delete(child);
      output.end();
    }
  }

  const results = await Promise.allSettled(
    Array.from({ length: shards }, (_, index) => runShard(index + 1)),
  );
  const failures = results.filter((result) => result.status === 'rejected');
  for (const failure of failures) console.error(failure.reason.message);
  if (interrupted) throw new Error('Interrupted.');
  if (failures.length) throw new Error(`${failures.length} browser shard(s) failed.`);
}

if (require.main === module) {
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}

module.exports = { buildShardEnv, resolveShardCount };
