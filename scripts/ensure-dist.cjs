#!/usr/bin/env node
'use strict';

// Ensures compiled backend artifacts in dist/ exist and are up to date with main/ and shared/.
// Skips redundant `npm run build` compiles during test runs while keeping standalone runs working.

const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const REPO_ROOT = path.resolve(__dirname, '..');
const REQUIRED_OUTPUTS = Object.freeze([
  'dist/main/index.js',
  'dist/main/db.js',
  'dist/main/server.js',
  'dist/main/shutdown.js',
  'dist/main/kds-server.js',
  'dist/main/server-app.js',
  'dist/main/services/whatsapp.js',
  'dist/main/standalone-startup.js',
  'dist/main/printers/raster-renderer.js',
  'dist/main/raster-preload.js',
  'dist/main/baileys-loader.cjs',
  'dist/main/build-identity.json',
  'dist/package.json',
]);
const INPUT_DIRS = Object.freeze(['main', 'shared']);
const INPUT_FILES = Object.freeze([
  'tsconfig.json',
  'package.json',
  'scripts/copy-runtime-assets.cjs',
]);
const SOURCE_EXT_RE = /\.(?:ts|tsx|mts|cts|js|cjs|mjs|json)$/;

function statMtimeMs(filePath) {
  try {
    return fs.statSync(filePath).mtimeMs;
  } catch {
    return null;
  }
}

function newestMtimeUnder(dirPath) {
  let newest = 0;
  if (!fs.existsSync(dirPath)) return newest;
  const stack = [dirPath];
  while (stack.length > 0) {
    const current = stack.pop();
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const fullPath = path.join(current, entry.name);
      if (entry.isDirectory()) {
        if (entry.name === 'node_modules' || entry.name === '.git') continue;
        stack.push(fullPath);
      } else if (entry.isFile() && SOURCE_EXT_RE.test(entry.name)) {
        const mtime = statMtimeMs(fullPath);
        if (mtime !== null && mtime > newest) newest = mtime;
      }
    }
  }
  return newest;
}

function isDistFresh(repoRoot = REPO_ROOT, env = process.env) {
  let oldestOutput = Number.POSITIVE_INFINITY;
  for (const rel of REQUIRED_OUTPUTS) {
    const mtime = statMtimeMs(path.join(repoRoot, rel));
    if (mtime === null) return false;
    if (mtime < oldestOutput) oldestOutput = mtime;
  }

  if (env.FLO_DIST_BUILT === '1') {
    return true;
  }

  let newestInput = 0;
  for (const rel of INPUT_FILES) {
    const mtime = statMtimeMs(path.join(repoRoot, rel));
    if (mtime !== null && mtime > newestInput) newestInput = mtime;
  }
  for (const relDir of INPUT_DIRS) {
    const mtime = newestMtimeUnder(path.join(repoRoot, relDir));
    if (mtime > newestInput) newestInput = mtime;
  }

  return oldestOutput >= newestInput;
}

function ensureDist(repoRoot = REPO_ROOT, env = process.env) {
  if (isDistFresh(repoRoot, env)) {
    return { built: false, status: 0 };
  }

  const result =
    process.platform === 'win32'
      ? spawnSync('npm.cmd run build', {
          cwd: repoRoot,
          stdio: 'inherit',
          env,
          shell: true,
        })
      : spawnSync('npm', ['run', 'build'], {
          cwd: repoRoot,
          stdio: 'inherit',
          env,
          shell: false,
        });

  if (result.error) {
    console.error(`[ensure-dist] Failed to run npm run build: ${result.error.message}`);
    return { built: true, status: 1 };
  }
  if (result.signal) {
    console.error(`[ensure-dist] npm run build killed by signal: ${result.signal}`);
    return { built: true, status: 1 };
  }
  return { built: true, status: result.status ?? 1 };
}

if (require.main === module) {
  const res = ensureDist();
  process.exit(res.status);
}

module.exports = {
  REQUIRED_OUTPUTS,
  isDistFresh,
  ensureDist,
};
