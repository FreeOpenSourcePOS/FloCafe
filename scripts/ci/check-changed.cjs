#!/usr/bin/env node
// Fast changed-file preflight selecting only format, lint, ratchet, typecheck, doc, i18n, and test steps affected by the diff.
// Usage: node scripts/ci/check-changed.cjs [--base <ref>] [--dry-run]
'use strict';

const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const scope = require('../oxc/scope.cjs');

const REPO_ROOT = path.resolve(__dirname, '..', '..');
const NPM_BIN = process.platform === 'win32' ? 'npm.cmd' : 'npm';

// Ordered prefix/exact matchers mapping changed source areas to focused npm test scripts.
const FOCUSED_TEST_RULES = [
  {
    match: (f) =>
      f === 'main/printers/capability-db.ts' || f === 'main/printers/escpos-printer-db.json',
    scripts: ['test:capability-db'],
  },
  {
    match: (f) => f === 'main/printers/escpos-status.ts',
    scripts: ['test:escpos-status'],
  },
  {
    match: (f) =>
      f === 'main/printers/lan-discovery.ts' || f === 'main/printers/network-port-lock.ts',
    scripts: ['test:lan-discovery'],
  },
  {
    match: (f) => f === 'main/printers/windows-queue-bypass.ts',
    scripts: ['test:windows-queue-bypass'],
  },
  {
    match: (f) => f === 'main/printers/print-failure-facts.ts',
    scripts: ['test:print-failure-facts'],
  },
  {
    match: (f) => f === 'main/printers/document-delivery-slip.ts',
    scripts: ['test:delivery-slip'],
  },
  {
    match: (f) => f === 'main/printers/document-menu.ts',
    scripts: ['test:menu-printing'],
  },
  {
    match: (f) => f === 'main/printers/document-merchant.ts',
    scripts: ['test:merchant-print-templates'],
  },
  {
    match: (f) =>
      f.startsWith('main/printers/') ||
      f.startsWith('shared/print/') ||
      f.startsWith('frontend/src/lib/printer/'),
    scripts: ['test:receipt-column-oracle', 'test:print-kernel', 'test:print-document'],
  },
  {
    match: (f) => f.startsWith('gateway/') || f === 'shared/gateway-protocol.ts',
    scripts: ['test:gateway'],
  },
  {
    match: (f) => f.startsWith('mcp/'),
    scripts: ['test:mcp-remote'],
  },
  {
    match: (f) => f === 'main/window-options.ts' || f === 'main/title-bar-theme.ts',
    scripts: ['test:titlebar-window-options'],
  },
  {
    match: (f) => f === 'main/window-readiness.ts',
    scripts: ['test:window-readiness'],
  },
  {
    match: (f) => f === 'main/security/url-allowlist.ts',
    scripts: ['test:url-allowlist'],
  },
  {
    match: (f) => f === 'main/csp.ts',
    scripts: ['test:csp-lan'],
  },
  {
    match: (f) =>
      f === 'main/services/tax.ts' ||
      f.startsWith('main/tax-packs/') ||
      f === 'main/routes/tax-packs.ts',
    scripts: ['test:tax-engine', 'test:tax-pack-catalog'],
  },
  {
    match: (f) => f.startsWith('main/services/charges') || f.startsWith('shared/charges'),
    scripts: ['test:charges', 'test:charges-engine'],
  },
  {
    match: (f) =>
      f === 'main/services/authorization.ts' ||
      f === 'main/routes/authorization.ts' ||
      f === 'shared/permissions.ts' ||
      f === 'shared/role-permissions.ts',
    scripts: ['test:authorization-permissions'],
  },
  {
    match: (f) => f === 'main/routes/orders.ts',
    scripts: ['test:orders-authz', 'test:order-totals-recompute'],
  },
  {
    match: (f) => f === 'main/routes/bills.ts',
    scripts: ['test:bills-print-api', 'test:integration-reconciliation'],
  },
  {
    match: (f) => f === 'main/routes/cash-closures.ts' || f.startsWith('main/routes/cash-sessions'),
    scripts: ['test:cash-sessions', 'test:cash-closures'],
  },
  {
    match: (f) =>
      f === 'main/kds-server.ts' ||
      f === 'frontend/src/hooks/useKdsConnection.ts' ||
      f.startsWith('frontend/src/components/kds/'),
    scripts: ['test:kds-contract', 'test:kds-frontend-conflict'],
  },
  {
    match: (f) => f === 'main/server-app.ts' || f.startsWith('frontend/src/app/server-standalone/'),
    scripts: ['test:server-app-server-role'],
  },
  {
    match: (f) => f === 'main/services/whatsapp.ts' || f.startsWith('main/routes/whatsapp'),
    scripts: ['test:whatsapp-service'],
  },
  {
    match: (f) =>
      f.startsWith('main/routes/database') ||
      f.startsWith('main/services/backup') ||
      f.startsWith('main/services/local-backup'),
    scripts: ['test:backup', 'test:local-backup'],
  },
  {
    match: (f) => f === 'main/db.ts',
    scripts: ['test:schema-health', 'test:migration-registry'],
  },
  {
    match: (f) => f === 'main/services/audit-schema.ts',
    scripts: ['test:schema-health', 'test:audit-log'],
  },
  {
    match: (f) =>
      f === 'main/preload.ts' ||
      f === 'frontend/src/types/electron.d.ts' ||
      f === 'frontend/src/types/electron-api-contract.ts',
    scripts: ['test:electron-api-contract'],
  },
  {
    match: (f) => f === 'main/update-ipc.ts' || f === 'main/update-state.ts',
    scripts: ['test:update-ipc-sender-validation', 'test:update-state'],
  },
  {
    match: (f) => f === 'main/status-messages.ts' || f === 'main/status-window.ts',
    scripts: ['test:status-messages'],
  },
  {
    match: (f) => f === 'main/countries.ts' || f.startsWith('shared/currency'),
    scripts: ['test:currency', 'test:country-localization'],
  },
  {
    match: (f) => f === 'frontend/src/store/cart.ts',
    scripts: ['test:cart-variant-identity', 'test:cart-price-override'],
  },
  {
    match: (f) => f === 'frontend/src/store/held-orders.ts',
    scripts: ['test:held-orders'],
  },
  {
    match: (f) => f === 'frontend/src/lib/pos-home-view.ts',
    scripts: ['test:pos-home-view'],
  },
  {
    match: (f) => f === 'frontend/src/lib/settings-search.ts',
    scripts: ['test:settings-search'],
  },
  {
    match: (f) =>
      f === 'frontend/src/lib/onboarding.ts' || f.startsWith('frontend/src/components/onboarding/'),
    scripts: ['test:onboarding-walkthrough'],
  },
  {
    match: (f) => f === 'frontend/src/components/layout/Ltr.tsx',
    scripts: ['test:rtl-foundation'],
  },
  {
    match: (f) =>
      f.startsWith('scripts/ci/') ||
      f === 'scripts/docs/check-docs.cjs' ||
      f.startsWith('scripts/oxc/'),
    scripts: ['test:script-coverage', 'test:devex-tooling-ratchets'],
  },
  {
    match: (f) => f === 'package.json' || /^tests\/[\w./-]+\.test\.(?:ts|cjs|js|mjs)$/.test(f),
    scripts: ['test:script-coverage'],
  },
];

function toPosix(filePath) {
  return filePath.split(path.sep).join('/');
}

function parseArgs(argv) {
  const options = { base: null, dryRun: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--base') {
      options.base = argv[++i] ?? null;
      if (!options.base) throw new Error('Missing value for --base.');
    } else if (arg === '--dry-run') {
      options.dryRun = true;
    } else {
      throw new Error(
        `Unknown argument: ${arg}. Usage: check-changed.cjs [--base <ref>] [--dry-run]`,
      );
    }
  }
  return options;
}

function git(args, { cwd = REPO_ROOT, allowFailure = false } = {}) {
  const result = spawnSync('git', args, {
    cwd,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  });
  if (result.error)
    throw new Error(`git ${args.join(' ')} failed to start: ${result.error.message}`);
  if (result.status !== 0 && !allowFailure) {
    const details = (result.stderr || result.stdout || '').trim();
    throw new Error(`git ${args.join(' ')} failed (exit ${result.status}): ${details}`);
  }
  return result;
}

function commitExists(ref, cwd = REPO_ROOT) {
  return (
    git(['rev-parse', '--verify', '--quiet', `${ref}^{commit}`], { cwd, allowFailure: true })
      .status === 0
  );
}

function resolveBaseRef(explicitBase, cwd = REPO_ROOT) {
  if (explicitBase) {
    if (!commitExists(explicitBase, cwd)) {
      throw new Error(`Base ref "${explicitBase}" does not resolve to a local commit.`);
    }
    return explicitBase;
  }
  for (const candidate of ['origin/main', 'main']) {
    if (commitExists(candidate, cwd)) return candidate;
  }
  throw new Error(
    'Could not resolve a default base ref (tried origin/main, main). Fetch origin/main or pass --base <ref> (use --base HEAD for working-tree-only changes).',
  );
}

function collectChangedFiles(baseRef, cwd = REPO_ROOT) {
  const resolvedBase = resolveBaseRef(baseRef, cwd);
  let from = resolvedBase;
  if (resolvedBase !== 'HEAD') {
    const mb = git(['merge-base', resolvedBase, 'HEAD'], { cwd, allowFailure: true });
    if (mb.status !== 0) {
      const details = (mb.stderr || mb.stdout || '').trim();
      throw new Error(
        `Could not determine merge-base between "${resolvedBase}" and HEAD. Fetch sufficient history or pass an explicit --base <ref>.${details ? `\n${details}` : ''}`,
      );
    }
    from = mb.stdout.trim();
  }

  const files = new Set();
  const sources = [
    ['diff', '--no-renames', '--name-only', '--diff-filter=ACDMRT', '-z', `${from}..HEAD`],
    ['diff', '--no-renames', '--cached', '--name-only', '--diff-filter=ACDMRT', '-z'],
    ['diff', '--no-renames', '--name-only', '--diff-filter=ACDMRT', '-z'],
    ['ls-files', '--others', '--exclude-standard', '-z'],
  ];

  for (const args of sources) {
    const res = git(args, { cwd });
    for (const raw of res.stdout.split('\0')) {
      if (!raw) continue;
      files.add(toPosix(raw));
    }
  }

  return {
    base: resolvedBase,
    from,
    files: [...files].sort(),
  };
}

function findDirectTestScripts(testFile, scripts) {
  const matches = [];
  for (const [name, command] of Object.entries(scripts)) {
    if (!name.startsWith('test:') || name === 'test:e2e' || name.startsWith('test:e2e:')) continue;
    if (typeof command !== 'string') continue;
    if (command.includes(testFile)) {
      matches.push(name);
    }
  }
  matches.sort();
  return matches;
}

function mapFocusedTests(changedFiles, availableScripts = {}) {
  const selected = new Set();
  const scriptNames = new Set(Object.keys(availableScripts));

  for (const file of changedFiles) {
    if (file.endsWith('.md')) continue;
    for (const rule of FOCUSED_TEST_RULES) {
      if (rule.match(file)) {
        for (const script of rule.scripts) {
          if (scriptNames.has(script)) selected.add(script);
        }
      }
    }
    if (/^tests\/[\w./-]+\.test\.(?:ts|cjs|js|mjs)$/.test(file)) {
      for (const script of findDirectTestScripts(file, availableScripts)) {
        selected.add(script);
      }
    }
  }

  return [...selected];
}

function isTsSource(file) {
  return /\.(ts|tsx|mts|cts)$/.test(file);
}

function isExistingFile(repoRoot, relPath) {
  try {
    const realpath =
      typeof fs.realpathSync.native === 'function' ? fs.realpathSync.native : fs.realpathSync;
    const realRoot = realpath(repoRoot);
    const realTarget = realpath(path.join(repoRoot, relPath));
    const rel = path.relative(realRoot, realTarget);
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return false;
    return fs.statSync(realTarget).isFile();
  } catch {
    return false;
  }
}

function planChecks(changedFiles, availableScripts = {}, repoRoot = REPO_ROOT, baseRef = null) {
  const normalized = [...new Set(changedFiles.map(toPosix))].sort();
  const steps = [];

  if (normalized.length === 0) {
    return steps;
  }

  const existingFiles = normalized.filter((f) => isExistingFile(repoRoot, f));

  // 1. Oxfmt check per Oxc scope (covers committed + local unstaged/untracked files).
  for (const pkg of scope.PACKAGES) {
    const { format } = scope.selectFiles(pkg, existingFiles);
    if (format.length > 0) {
      const inv = scope.oxfmtInvocation(pkg, format, { mode: 'check' });
      steps.push({
        id: `format:${pkg.name}`,
        label: `Oxfmt (${pkg.name}: ${format.length} file(s))`,
        command: inv.command,
        args: inv.args,
        cwd: inv.cwd,
      });
    }
  }

  // 2. Oxlint per Oxc scope on changed lint-eligible files.
  for (const pkg of scope.PACKAGES) {
    const { lint } = scope.selectFiles(pkg, existingFiles);
    if (lint.length > 0) {
      const inv = scope.oxlintInvocation(pkg, lint);
      steps.push({
        id: `lint:${pkg.name}`,
        label: `Oxlint (${pkg.name}: ${lint.length} file(s))`,
        command: inv.command,
        args: inv.args,
        cwd: inv.cwd,
      });
    }
  }

  // 3. Structural & source-budget ratchets.
  const touchesRatchetScope = normalized.some(
    (f) =>
      ((f.startsWith('main/') || f.startsWith('shared/')) && /\.(?:ts|tsx)$/.test(f)) ||
      (f.startsWith('frontend/src/') && /\.(?:ts|tsx|js|jsx|mjs|cjs)$/.test(f)) ||
      f === 'scripts/ci/check-ratchets.cjs' ||
      f === 'scripts/ci/file-lines-ratchet.json',
  );
  if (touchesRatchetScope) {
    const ratchetArgs = [path.join(repoRoot, 'scripts', 'ci', 'check-ratchets.cjs')];
    if (baseRef) ratchetArgs.push('--base', baseRef);
    steps.push({
      id: 'ratchets',
      label: 'Source-budget ratchets (check:ratchets)',
      command: process.execPath,
      args: ratchetArgs,
      cwd: repoRoot,
    });
  }

  // 4. TypeScript typechecking (`tsc --noEmit`) for affected scopes.
  const tscBin = path.join(repoRoot, 'node_modules', 'typescript', 'bin', 'tsc');
  const touchesBackendTypes = normalized.some(
    (f) =>
      ((f.startsWith('main/') || f.startsWith('shared/')) && isTsSource(f)) ||
      f === 'tsconfig.json',
  );
  if (touchesBackendTypes) {
    steps.push({
      id: 'tsc:backend',
      label: 'TypeScript check (backend)',
      command: process.execPath,
      args: [tscBin, '--noEmit'],
      cwd: repoRoot,
    });
  }

  const touchesFrontendTypes = normalized.some(
    (f) =>
      ((f.startsWith('frontend/') || f.startsWith('shared/')) && isTsSource(f)) ||
      f === 'main/countries.ts' ||
      f === 'frontend/tsconfig.json',
  );
  if (touchesFrontendTypes) {
    steps.push({
      id: 'tsc:frontend',
      label: 'TypeScript check (frontend)',
      command: process.execPath,
      args: [tscBin, '--noEmit', '-p', path.join(repoRoot, 'frontend', 'tsconfig.json')],
      cwd: repoRoot,
    });
  }

  const touchesGatewayTypes = normalized.some(
    (f) =>
      (f.startsWith('gateway/src/') && isTsSource(f)) ||
      f === 'gateway/tsconfig.json' ||
      f === 'shared/gateway-protocol.ts' ||
      f === 'shared/channel-orders.ts' ||
      f === 'shared/table-qr.ts' ||
      (f.startsWith('shared/payment-providers/') && isTsSource(f)),
  );
  if (touchesGatewayTypes) {
    steps.push({
      id: 'tsc:gateway',
      label: 'TypeScript check (gateway)',
      command: process.execPath,
      args: [tscBin, '--noEmit', '-p', path.join(repoRoot, 'gateway', 'tsconfig.json')],
      cwd: repoRoot,
    });
  }

  // 5. Docs check when markdown, payment-provider registry, or doc-check tooling changed.
  const touchesDocs = normalized.some(
    (f) =>
      (f.endsWith('.md') && f !== 'CHANGELOG.md') ||
      f === 'scripts/docs/check-docs.cjs' ||
      f === '.markdownlint-cli2.jsonc' ||
      f === 'scripts/generate-payment-providers.ts' ||
      f.startsWith('shared/payment-providers/'),
  );
  if (touchesDocs && availableScripts['docs:check']) {
    steps.push({
      id: 'docs:check',
      label: 'Docs check (docs:check)',
      command: NPM_BIN,
      args: ['run', 'docs:check'],
      cwd: repoRoot,
      useShell: process.platform === 'win32',
    });
  }

  // 6. i18n check when locale/print-label files changed.
  const touchesI18n = normalized.some(
    (f) =>
      f.startsWith('frontend/src/lib/i18n/') ||
      f === 'shared/print/concepts.ts' ||
      f === 'main/print/print-labels.generated.ts' ||
      f === 'scripts/generate-print-labels.cjs' ||
      f === 'scripts/i18n-add.cjs',
  );
  if (touchesI18n && availableScripts['i18n:check']) {
    steps.push({
      id: 'i18n:check',
      label: 'i18n check (i18n:check)',
      command: NPM_BIN,
      args: ['run', 'i18n:check'],
      cwd: repoRoot,
      useShell: process.platform === 'win32',
    });
  }

  // 7. Mapped focused tests.
  const focusedTests = mapFocusedTests(normalized, availableScripts);
  for (const script of focusedTests) {
    steps.push({
      id: `test:${script}`,
      label: `Focused test (${script})`,
      command: NPM_BIN,
      args: ['run', script],
      cwd: repoRoot,
      useShell: process.platform === 'win32',
    });
  }

  return steps;
}

function formatDuration(ms) {
  return ms < 1000 ? `${ms}ms` : `${(ms / 1000).toFixed(1)}s`;
}

function runStep(step) {
  const started = Date.now();
  const result = spawnSync(step.command, step.args, {
    cwd: step.cwd,
    stdio: 'inherit',
    shell: Boolean(step.useShell),
  });
  const elapsedMs = Date.now() - started;
  if (result.error) {
    console.error(`[FAIL] ${step.label}: ${result.error.message}`);
    return { step, ok: false, elapsedMs };
  }
  return { step, ok: result.status === 0, elapsedMs };
}

function main() {
  const options = parseArgs(process.argv.slice(2));
  const pkg = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8'));
  const availableScripts = pkg.scripts ?? {};
  const diff = collectChangedFiles(options.base, REPO_ROOT);

  console.log(
    `check:changed (base: ${diff.base}): ${diff.files.length} changed file(s) inspected.`,
  );

  const steps = planChecks(diff.files, availableScripts, REPO_ROOT, diff.base);
  if (steps.length === 0) {
    console.log('No checks mapped for the current changes.');
    return;
  }

  if (options.dryRun) {
    console.log(`Planned checks (${steps.length}):`);
    for (const step of steps) {
      console.log(`  - [${step.id}] ${step.label}`);
    }
    return;
  }

  const results = [];
  for (const step of steps) {
    console.log(`\n==> ${step.label}`);
    results.push(runStep(step));
  }

  const passed = results.filter((r) => r.ok).length;
  const failed = results.length - passed;
  console.log('\ncheck:changed summary:');
  for (const entry of results) {
    const tag = entry.ok ? 'PASS' : 'FAIL';
    console.log(`  [${tag}] ${entry.step.label} (${formatDuration(entry.elapsedMs)})`);
  }
  console.log(`Result: ${passed}/${results.length} passed, ${failed} failed.`);

  if (failed > 0) process.exit(1);
}

if (require.main === module) {
  try {
    main();
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}

module.exports = {
  FOCUSED_TEST_RULES,
  parseArgs,
  resolveBaseRef,
  collectChangedFiles,
  mapFocusedTests,
  planChecks,
};
