import * as assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const rootDir = path.resolve(__dirname, '..');
const ratchetsScript = path.join(rootDir, 'scripts/ci/check-ratchets.cjs');
const checkChangedScript = path.join(rootDir, 'scripts/ci/check-changed.cjs');
const checkDocsScript = path.join(rootDir, 'scripts/docs/check-docs.cjs');

const checkRatchets = require(ratchetsScript) as {
  DEFAULT_MAX_FILE_LINES: number;
  countLines: (content: string) => number;
  findHexColorsInSource: (source: string) => Array<{ line: number; match: string }>;
  findWholeStoreSelectorsInSource: (source: string) => Array<{ line: number; match: string }>;
  evaluateRatchets: (
    root: string,
    baseline: {
      maxFileLines: number;
      fileLines: Record<string, number>;
      hexColorAllowlist: string[];
      hexColorRatchet: Record<string, number>;
      wholeStoreSelectorRatchet: Record<string, number>;
    },
  ) => { ok: boolean; errors: string[]; shrinkCandidates: string[] };
};

const checkChanged = require(checkChangedScript) as {
  collectChangedFiles: (
    baseRef: string | null,
    cwd?: string,
  ) => { base: string; from: string; files: string[] };
  mapFocusedTests: (files: string[], scripts: Record<string, string>) => string[];
  planChecks: (
    files: string[],
    scripts: Record<string, string>,
    repoRoot?: string,
  ) => Array<{ id: string; label: string; command: string; args: string[]; cwd: string }>;
};

const checkDocs = require(checkDocsScript) as {
  ROOT_AGENTS_MAX_BYTES: number;
  AREA_AGENTS_MAX_BYTES: number;
  listAgentsFiles: (rootDir: string) => string[];
  checkLinks: (rootDir: string) => { name: string; errors: string[]; detail: string };
  checkIndex: (rootDir: string) => { name: string; errors: string[]; detail: string };
  checkAgentsBudget: (rootDir: string) => { name: string; errors: string[]; detail: string };
};

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function writeFile(dir: string, relPath: string, content: string): void {
  const target = path.join(dir, relPath);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, content, 'utf8');
}

function linesOf(count: number): string {
  return (
    Array.from({ length: count }, (_, i) => `export const line_${i} = ${i};`).join('\n') + '\n'
  );
}

try {
  // ── 1. check-ratchets: baseline pass + synthetic violations ───────────────────
  console.log('Testing check-ratchets baseline and synthetic regressions...');

  const realRatchets = spawnSync(process.execPath, [ratchetsScript], {
    cwd: rootDir,
    encoding: 'utf8',
  });
  assert.equal(
    realRatchets.status,
    0,
    `Real repo must pass check-ratchets: ${realRatchets.stdout}${realRatchets.stderr}`,
  );
  assert.match(realRatchets.stdout, /Ratchets OK:/);

  const ratchetFixture = makeTempDir('flo-ratchets-test-');
  const baselinePath = path.join(ratchetFixture, 'baseline.json');
  const fixtureBaseline = {
    maxFileLines: 1000,
    fileLines: {
      'main/grandfathered.ts': 1050,
    },
    hexColorAllowlist: ['frontend/src/lib/printer/'],
    hexColorRatchet: {
      'frontend/src/components/LegacyBadge.tsx': 1,
    },
    wholeStoreSelectorRatchet: {
      'frontend/src/components/LegacyCart.tsx': 1,
    },
  };
  fs.writeFileSync(baselinePath, JSON.stringify(fixtureBaseline, null, 2));

  writeFile(ratchetFixture, 'main/grandfathered.ts', linesOf(1050));
  writeFile(ratchetFixture, 'main/small.ts', linesOf(50));
  writeFile(
    ratchetFixture,
    'frontend/src/components/LegacyBadge.tsx',
    'export const a = "bg-[#112233]";\n// Refs #241 comment hex must be ignored\n',
  );
  writeFile(
    ratchetFixture,
    'frontend/src/components/LegacyCart.tsx',
    'export function LegacyCart() { return useCartStore(); }\n',
  );
  writeFile(
    ratchetFixture,
    'frontend/src/lib/printer/web-print.ts',
    'export const printCss = "color: #000; background: #fff;";\n',
  );
  writeFile(
    ratchetFixture,
    'frontend/src/components/GoodPos.tsx',
    'export function GoodPos() { return useCartStore((s) => s.items); }\n',
  );

  const cleanRun = spawnSync(
    process.execPath,
    [ratchetsScript, '--root', ratchetFixture, '--baseline', baselinePath],
    { encoding: 'utf8' },
  );
  assert.equal(
    cleanRun.status,
    0,
    `Clean fixture must pass check-ratchets: ${cleanRun.stdout}${cleanRun.stderr}`,
  );

  // Downward shrink must pass and note shrink candidate.
  writeFile(ratchetFixture, 'main/grandfathered.ts', linesOf(1020));
  const shrunk = checkRatchets.evaluateRatchets(ratchetFixture, fixtureBaseline);
  assert.equal(shrunk.ok, true, 'Shrinking a grandfathered file must pass');
  assert.equal(shrunk.shrinkCandidates.length, 1);

  // Growing a grandfathered god-file past its ceiling must fail.
  writeFile(ratchetFixture, 'main/grandfathered.ts', linesOf(1051));
  const grownRun = spawnSync(
    process.execPath,
    [ratchetsScript, '--root', ratchetFixture, '--baseline', baselinePath],
    { encoding: 'utf8' },
  );
  assert.equal(grownRun.status, 1, 'Growing a grandfathered >1000-line file must fail');
  assert.match(grownRun.stderr, /File grew past ratchet ceiling: main\/grandfathered\.ts/);
  writeFile(ratchetFixture, 'main/grandfathered.ts', linesOf(1050));

  // Introducing a new >1,000-line file must fail.
  writeFile(ratchetFixture, 'main/new-god.ts', linesOf(1001));
  const newGod = checkRatchets.evaluateRatchets(ratchetFixture, fixtureBaseline);
  assert.equal(newGod.ok, false, 'New >1000-line file must fail');
  assert.match(newGod.errors.join('\n'), /New file exceeds 1000-line ceiling: main\/new-god\.ts/);
  fs.rmSync(path.join(ratchetFixture, 'main/new-god.ts'));

  // Introducing a new hardcoded hex color outside allowlist must fail (including logical borders and JS modules).
  writeFile(
    ratchetFixture,
    'frontend/src/components/BadColor.tsx',
    'export const cls = "border-s-[#abcdef] border-e border-border";\n',
  );
  const badHex = checkRatchets.evaluateRatchets(ratchetFixture, fixtureBaseline);
  assert.equal(badHex.ok, false, 'New hardcoded hex color in logical border utility must fail');
  assert.match(
    badHex.errors.join('\n'),
    /Hardcoded hex color outside allowlist: frontend\/src\/components\/BadColor\.tsx/,
  );
  fs.rmSync(path.join(ratchetFixture, 'frontend/src/components/BadColor.tsx'));

  writeFile(
    ratchetFixture,
    'frontend/src/components/GoodLogicalBorder.tsx',
    'export const cls = "border-s border-e border-border bg-card";\n',
  );
  assert.equal(
    checkRatchets.evaluateRatchets(ratchetFixture, fixtureBaseline).ok,
    true,
    'Semantic logical border utilities must pass hex check',
  );
  fs.rmSync(path.join(ratchetFixture, 'frontend/src/components/GoodLogicalBorder.tsx'));

  writeFile(
    ratchetFixture,
    'frontend/src/lib/bad-palette.mjs',
    'export const accent = "#123456";\n',
  );
  const badJsHex = checkRatchets.evaluateRatchets(ratchetFixture, fixtureBaseline);
  assert.equal(badJsHex.ok, false, 'Non-allowlisted frontend JS module hex color must fail');
  assert.match(
    badJsHex.errors.join('\n'),
    /Hardcoded hex color outside allowlist: frontend\/src\/lib\/bad-palette\.mjs/,
  );
  fs.rmSync(path.join(ratchetFixture, 'frontend/src/lib/bad-palette.mjs'));

  // Introducing a new whole-store Zustand subscription (including useThemeMode, typed identity
  // selectors, and string literals containing "//" before the call) must fail.
  for (const snippet of [
    'export function BadStore() { const auth = useAuthStore(); return auth; }\n',
    'export function BadTheme() { const t = useThemeMode(); return t; }\n',
    'export function BadIdentity() { const c = useCartStore((s) => s); return c; }\n',
    'export function BadTypedIdentity() { const c = useCartStore((s: CartState) => s); return c; }\n',
    'export function BadAfterSlashes() { const s = "a // b"; const a = useAuthStore(); return [s, a]; }\n',
  ]) {
    writeFile(ratchetFixture, 'frontend/src/components/BadStore.tsx', snippet);
    const badStore = checkRatchets.evaluateRatchets(ratchetFixture, fixtureBaseline);
    assert.equal(badStore.ok, false, `Whole-store subscription must fail: ${snippet.trim()}`);
    assert.match(
      badStore.errors.join('\n'),
      /Whole-store Zustand subscription without selector: frontend\/src\/components\/BadStore\.tsx/,
    );
  }
  // String literals mentioning hook names and narrow selectors must pass.
  writeFile(
    ratchetFixture,
    'frontend/src/components/BadStore.tsx',
    'export const hint = "avoid useAuthStore()";\nexport function GoodTheme() { return useThemeMode((s: ThemeStore) => s.mode); }\n',
  );
  assert.equal(
    checkRatchets.evaluateRatchets(ratchetFixture, fixtureBaseline).ok,
    true,
    'Narrow useThemeMode selector and string literal mentions must pass',
  );
  fs.rmSync(path.join(ratchetFixture, 'frontend/src/components/BadStore.tsx'));

  // Stale/deleted baseline keys must be surfaced as shrink candidates and printed by the CLI.
  const staleBaselinePath = path.join(ratchetFixture, 'stale-baseline.json');
  const staleBaseline = {
    ...fixtureBaseline,
    fileLines: { ...fixtureBaseline.fileLines, 'main/deleted-god.ts': 1100 },
    hexColorRatchet: {
      ...fixtureBaseline.hexColorRatchet,
      'frontend/src/components/DeletedBadge.tsx': 2,
    },
    wholeStoreSelectorRatchet: {
      ...fixtureBaseline.wholeStoreSelectorRatchet,
      'frontend/src/components/DeletedCart.tsx': 1,
    },
  };
  fs.writeFileSync(staleBaselinePath, JSON.stringify(staleBaseline, null, 2));
  const staleRun = spawnSync(
    process.execPath,
    [ratchetsScript, '--root', ratchetFixture, '--baseline', staleBaselinePath],
    { encoding: 'utf8' },
  );
  assert.equal(staleRun.status, 0, `Stale baseline keys must warn, not fail: ${staleRun.stderr}`);
  assert.match(
    staleRun.stdout,
    /fileLines:main\/deleted-god\.ts \(1100 -> missing, can be removed\)/,
  );
  assert.match(
    staleRun.stdout,
    /hexColorRatchet:frontend\/src\/components\/DeletedBadge\.tsx \(2 -> missing\/allowlisted, can be removed\)/,
  );
  assert.match(
    staleRun.stdout,
    /wholeStoreSelectorRatchet:frontend\/src\/components\/DeletedCart\.tsx \(1 -> missing, can be removed\)/,
  );

  // Missing CLI flag values must fail loudly instead of silently resolving to cwd.
  for (const args of [['--root'], ['--baseline'], ['--root', '--baseline', baselinePath]]) {
    const missingVal = spawnSync(process.execPath, [ratchetsScript, ...args], {
      encoding: 'utf8',
    });
    assert.equal(missingVal.status, 1, `check-ratchets ${args.join(' ')} must exit 1`);
    assert.match(missingVal.stderr, /Missing value for --(?:root|baseline)\./);
  }

  console.log('✓ check-ratchets baseline and synthetic violation checks passed');

  // ── 2. check-changed: file-to-check mapping and CLI dry-run ────────────────
  console.log('Testing check-changed file-to-check mapping...');

  const pkg = JSON.parse(fs.readFileSync(path.join(rootDir, 'package.json'), 'utf8')) as {
    scripts: Record<string, string>;
  };
  const scripts = pkg.scripts;

  assert.deepEqual(checkChanged.planChecks([], scripts, rootDir), []);

  const printerSteps = checkChanged
    .planChecks(['main/printers/thermal.ts'], scripts, rootDir)
    .map((s) => s.id);
  assert.ok(printerSteps.includes('format:root'));
  assert.ok(printerSteps.includes('lint:root'));
  assert.ok(printerSteps.includes('ratchets'));
  assert.ok(printerSteps.includes('tsc:backend'));
  assert.ok(printerSteps.includes('test:test:receipt-column-oracle'));
  assert.ok(printerSteps.includes('test:test:print-kernel'));
  assert.ok(printerSteps.includes('test:test:print-document'));
  assert.ok(!printerSteps.includes('tsc:frontend'));
  assert.ok(!printerSteps.includes('docs:check'));
  assert.ok(!printerSteps.includes('i18n:check'));

  const frontendSteps = checkChanged
    .planChecks(['frontend/src/components/pos/CartPanel.tsx'], scripts, rootDir)
    .map((s) => s.id);
  assert.ok(frontendSteps.includes('format:frontend'));
  assert.ok(frontendSteps.includes('lint:frontend'));
  assert.ok(frontendSteps.includes('ratchets'));
  assert.ok(frontendSteps.includes('tsc:frontend'));
  assert.ok(!frontendSteps.includes('tsc:backend'));
  assert.ok(!frontendSteps.includes('docs:check'));

  const sharedPrintSteps = checkChanged
    .planChecks(['shared/print/width.ts'], scripts, rootDir)
    .map((s) => s.id);
  assert.ok(sharedPrintSteps.includes('tsc:backend'));
  assert.ok(sharedPrintSteps.includes('tsc:frontend'));
  assert.ok(sharedPrintSteps.includes('test:test:receipt-column-oracle'));

  const docsOnlySteps = checkChanged
    .planChecks(['docs/STYLEGUIDE.md', 'main/printers/AGENTS.md'], scripts, rootDir)
    .map((s) => s.id);
  assert.deepEqual(docsOnlySteps, ['docs:check']);

  const i18nSteps = checkChanged
    .planChecks(['frontend/src/lib/i18n/messages/en.json'], scripts, rootDir)
    .map((s) => s.id);
  assert.deepEqual(i18nSteps, ['i18n:check']);

  const generatedLabelsSteps = checkChanged
    .planChecks(['main/print/print-labels.generated.ts'], scripts, rootDir)
    .map((s) => s.id);
  assert.ok(generatedLabelsSteps.includes('i18n:check'));

  const paymentRegistrySteps = checkChanged
    .planChecks(['shared/payment-providers/registry.ts'], scripts, rootDir)
    .map((s) => s.id);
  assert.ok(paymentRegistrySteps.includes('docs:check'));
  assert.ok(paymentRegistrySteps.includes('tsc:gateway'));

  const tableQrSteps = checkChanged
    .planChecks(['shared/table-qr.ts'], scripts, rootDir)
    .map((s) => s.id);
  assert.ok(tableQrSteps.includes('tsc:backend'));
  assert.ok(tableQrSteps.includes('tsc:frontend'));
  assert.ok(tableQrSteps.includes('tsc:gateway'));

  const packageJsonSteps = checkChanged
    .planChecks(['package.json'], scripts, rootDir)
    .map((s) => s.id);
  assert.ok(packageJsonSteps.includes('test:test:script-coverage'));

  const newUnwiredTestSteps = checkChanged
    .planChecks(['tests/brand-new-unwired.test.ts'], scripts, rootDir)
    .map((s) => s.id);
  assert.ok(newUnwiredTestSteps.includes('test:test:script-coverage'));

  const gatewaySteps = checkChanged
    .planChecks(['gateway/src/server.ts'], scripts, rootDir)
    .map((s) => s.id);
  assert.ok(gatewaySteps.includes('tsc:gateway'));
  assert.ok(gatewaySteps.includes('test:test:gateway'));

  const frontendConfigSteps = checkChanged
    .planChecks(['frontend/next.config.ts'], scripts, rootDir)
    .map((s) => s.id);
  assert.ok(frontendConfigSteps.includes('tsc:frontend'));

  const frontendE2eSteps = checkChanged
    .planChecks(['frontend/e2e/helpers/urls.ts'], scripts, rootDir)
    .map((s) => s.id);
  assert.ok(frontendE2eSteps.includes('tsc:frontend'));

  const frontendJsSteps = checkChanged
    .planChecks(['frontend/src/lib/theme-palette.mjs'], scripts, rootDir)
    .map((s) => s.id);
  assert.ok(frontendJsSteps.includes('ratchets'));

  const capabilityDbSteps = checkChanged
    .planChecks(['main/printers/capability-db.ts'], scripts, rootDir)
    .map((s) => s.id);
  assert.ok(capabilityDbSteps.includes('test:test:capability-db'));
  assert.ok(capabilityDbSteps.includes('test:test:receipt-column-oracle'));

  const escposDbSteps = checkChanged
    .planChecks(['main/printers/escpos-printer-db.json'], scripts, rootDir)
    .map((s) => s.id);
  assert.ok(escposDbSteps.includes('test:test:capability-db'));

  const windowOptionsSteps = checkChanged
    .planChecks(['main/window-options.ts'], scripts, rootDir)
    .map((s) => s.id);
  assert.ok(windowOptionsSteps.includes('test:test:titlebar-window-options'));

  const directTestSteps = checkChanged
    .planChecks(['tests/window-readiness.test.ts'], scripts, rootDir)
    .map((s) => s.id);
  assert.ok(directTestSteps.includes('format:root'));
  assert.ok(directTestSteps.includes('test:test:window-readiness'));

  const deletedOnlySteps = checkChanged
    .planChecks(
      ['main/printers/__deleted_module__.ts', 'docs/__deleted_doc__.md'],
      scripts,
      rootDir,
    )
    .map((s) => s.id);
  assert.ok(!deletedOnlySteps.includes('format:root'));
  assert.ok(!deletedOnlySteps.includes('lint:root'));
  assert.ok(deletedOnlySteps.includes('ratchets'));
  assert.ok(deletedOnlySteps.includes('tsc:backend'));
  assert.ok(deletedOnlySteps.includes('docs:check'));
  assert.ok(deletedOnlySteps.includes('test:test:receipt-column-oracle'));

  const mixedDeletedAndExisting = checkChanged.planChecks(
    ['main/printers/__deleted_module__.ts', 'main/printers/thermal.ts'],
    scripts,
    rootDir,
  );
  const formatRootStep = mixedDeletedAndExisting.find((s) => s.id === 'format:root');
  const lintRootStep = mixedDeletedAndExisting.find((s) => s.id === 'lint:root');
  assert.ok(formatRootStep);
  assert.ok(lintRootStep);
  assert.ok(!formatRootStep.args.includes('main/printers/__deleted_module__.ts'));
  assert.ok(formatRootStep.args.includes('main/printers/thermal.ts'));
  assert.ok(!lintRootStep.args.includes('main/printers/__deleted_module__.ts'));
  assert.ok(lintRootStep.args.includes('main/printers/thermal.ts'));

  const gitFixture = makeTempDir('flo-check-changed-git-');
  const gitFixtureEnv = {
    ...process.env,
    GIT_CONFIG_GLOBAL: process.platform === 'win32' ? 'NUL' : '/dev/null',
    GIT_CONFIG_NOSYSTEM: '1',
  };
  const runGit = (args: string[], cwd: string = gitFixture) => {
    const res = spawnSync('git', ['-c', 'commit.gpgsign=false', ...args], {
      cwd,
      env: gitFixtureEnv,
      encoding: 'utf8',
    });
    assert.equal(res.status, 0, `git ${args.join(' ')} failed: ${res.stderr}`);
  };
  runGit(['init', '-b', 'main']);
  runGit(['config', 'user.email', 'test@flocafe.local']);
  runGit(['config', 'user.name', 'Test']);
  writeFile(gitFixture, 'docs/old-page.md', '# Old\n');
  writeFile(gitFixture, 'main/removed-service.ts', 'export const x = 1;\n');
  runGit(['add', '.']);
  runGit(['commit', '-m', 'init']);
  runGit(['checkout', '-b', 'feature']);
  fs.rmSync(path.join(gitFixture, 'docs/old-page.md'));
  runGit(['add', '-A']);
  runGit(['commit', '-m', 'delete doc']);
  fs.rmSync(path.join(gitFixture, 'main/removed-service.ts'));

  const deletedDiff = checkChanged.collectChangedFiles('main', gitFixture);
  assert.deepEqual(deletedDiff.files, ['docs/old-page.md', 'main/removed-service.ts']);

  // External symlinks inside a checkout must not be passed to Oxfmt/Oxlint.
  // Use a directory junction on Windows so the test does not require SeCreateSymbolicLinkPrivilege.
  const externalFileDir = makeTempDir('flo-check-changed-external-');
  const externalTarget = path.join(externalFileDir, 'secret.ts');
  fs.writeFileSync(externalTarget, 'export const outside = 1;\n', 'utf8');
  const symlinkDirPath = path.join(gitFixture, 'main/external-dir');
  fs.symlinkSync(
    externalFileDir,
    symlinkDirPath,
    process.platform === 'win32' ? 'junction' : 'dir',
  );
  const dirSymlinkSteps = checkChanged.planChecks(
    ['main/external-dir/secret.ts'],
    scripts,
    gitFixture,
  );
  assert.ok(
    !dirSymlinkSteps.some((s) => s.id === 'format:root' || s.id === 'lint:root'),
    'out-of-tree directory symlink/junction targets must be excluded from Oxfmt and Oxlint invocations',
  );
  if (process.platform !== 'win32') {
    const symlinkPath = path.join(gitFixture, 'main/external-link.ts');
    fs.symlinkSync(externalTarget, symlinkPath);
    const symlinkSteps = checkChanged.planChecks(['main/external-link.ts'], scripts, gitFixture);
    assert.ok(
      !symlinkSteps.some((s) => s.id === 'format:root' || s.id === 'lint:root'),
      'out-of-tree file symlink targets must be excluded from Oxfmt and Oxlint invocations',
    );
  }

  // Missing default base refs (neither origin/main nor main) must fail instead of falling back to HEAD.
  const noMainFixture = makeTempDir('flo-check-changed-nomain-');
  runGit(['init', '-b', 'topic'], noMainFixture);
  runGit(['config', 'user.email', 'test@flocafe.local'], noMainFixture);
  runGit(['config', 'user.name', 'Test'], noMainFixture);
  writeFile(noMainFixture, 'main/a.ts', 'export const a = 1;\n');
  runGit(['add', '.'], noMainFixture);
  runGit(['commit', '-m', 'init'], noMainFixture);
  assert.throws(
    () => checkChanged.collectChangedFiles(null, noMainFixture),
    /Could not resolve a default base ref/,
    'missing origin/main and main must fail instead of silently diffing HEAD..HEAD',
  );
  assert.deepEqual(checkChanged.collectChangedFiles('HEAD', noMainFixture).files, []);

  // Unrelated history (merge-base failure) must fail instead of substituting raw endpoint diff.
  runGit(['checkout', '--orphan', 'orphan-branch'], noMainFixture);
  runGit(['rm', '-rf', '.'], noMainFixture);
  writeFile(noMainFixture, 'main/b.ts', 'export const b = 2;\n');
  runGit(['add', '.'], noMainFixture);
  runGit(['commit', '-m', 'orphan'], noMainFixture);
  assert.throws(
    () => checkChanged.collectChangedFiles('topic', noMainFixture),
    /Could not determine merge-base/,
    'missing merge-base must fail clearly rather than substituting endpoint diff',
  );

  const dryRun = spawnSync(process.execPath, [checkChangedScript, '--base', 'HEAD', '--dry-run'], {
    cwd: rootDir,
    encoding: 'utf8',
  });
  assert.equal(
    dryRun.status,
    0,
    `check-changed --dry-run must exit 0: ${dryRun.stdout}${dryRun.stderr}`,
  );
  assert.match(dryRun.stdout, /check:changed \(base: HEAD\):/);

  console.log('✓ check-changed file-to-check mapping verified');

  // ── 3. check-docs: AGENTS.md char-budget enforcement ───────────────────────
  console.log('Testing check-docs AGENTS.md char-budget guard...');

  assert.equal(checkDocs.ROOT_AGENTS_MAX_BYTES, 12 * 1024);
  assert.equal(checkDocs.AREA_AGENTS_MAX_BYTES, 6 * 1024);

  const realAgentsBudget = spawnSync(process.execPath, [checkDocsScript, '--agents-budget'], {
    cwd: rootDir,
    encoding: 'utf8',
  });
  assert.equal(
    realAgentsBudget.status,
    0,
    `Real repo AGENTS.md files must fit budget: ${realAgentsBudget.stdout}${realAgentsBudget.stderr}`,
  );
  assert.match(realAgentsBudget.stdout, /Docs AGENTS\.md budget OK:/);

  const docsFixture = makeTempDir('flo-agents-budget-test-');
  writeFile(docsFixture, 'AGENTS.md', 'a'.repeat(checkDocs.ROOT_AGENTS_MAX_BYTES));
  writeFile(docsFixture, 'frontend/AGENTS.md', 'b'.repeat(checkDocs.AREA_AGENTS_MAX_BYTES));
  writeFile(docsFixture, 'main/printers/AGENTS.md', 'c'.repeat(1024));

  const exactPass = checkDocs.checkAgentsBudget(docsFixture);
  assert.equal(exactPass.errors.length, 0, 'Exact byte limits must pass');

  // Exceed root 12 KB budget by 1 byte -> must fail via CLI too.
  writeFile(docsFixture, 'AGENTS.md', 'a'.repeat(checkDocs.ROOT_AGENTS_MAX_BYTES + 1));
  const rootFail = spawnSync(
    process.execPath,
    [checkDocsScript, '--agents-budget', '--root', docsFixture],
    { encoding: 'utf8' },
  );
  assert.equal(rootFail.status, 1, 'Root AGENTS.md > 12 KB must fail');
  assert.match(rootFail.stderr, /AGENTS\.md: 12289 bytes exceeds 12288-byte \(12 KB\) root/);
  writeFile(docsFixture, 'AGENTS.md', 'a'.repeat(512));

  // Exceed area 6 KB budget using multi-byte UTF-8 characters -> must fail on UTF-8 byte count.
  writeFile(docsFixture, 'frontend/AGENTS.md', 'é'.repeat(3073)); // 6146 UTF-8 bytes
  const areaFail = spawnSync(
    process.execPath,
    [checkDocsScript, '--agents-budget', '--root', docsFixture],
    { encoding: 'utf8' },
  );
  assert.equal(areaFail.status, 1, 'Area AGENTS.md > 6 KB must fail');
  assert.match(areaFail.stderr, /frontend\/AGENTS\.md: 6146 bytes exceeds 6144-byte \(6 KB\) area/);

  writeFile(docsFixture, 'frontend/AGENTS.md', 'b'.repeat(512));
  writeFile(docsFixture, 'docs/README.md', '# Docs\n');
  for (const ignored of [
    'specs/AGENTS.md',
    '.claude/AGENTS.md',
    '.agents/AGENTS.md',
    'release/AGENTS.md',
    'mas-build-output/AGENTS.md',
    'brain/AGENTS.md',
    'docs/superpowers/AGENTS.md',
    'docs/superpowers/draft-plan.md',
  ]) {
    writeFile(
      docsFixture,
      ignored,
      '[broken](./does-not-exist.md)\n' + 'x'.repeat(checkDocs.ROOT_AGENTS_MAX_BYTES + 100),
    );
  }
  assert.deepEqual(
    checkDocs.listAgentsFiles(docsFixture).map((f) => path.relative(docsFixture, f)),
    ['AGENTS.md', path.join('frontend', 'AGENTS.md'), path.join('main', 'printers', 'AGENTS.md')],
  );
  assert.equal(checkDocs.checkAgentsBudget(docsFixture).errors.length, 0);
  assert.equal(checkDocs.checkLinks(docsFixture).errors.length, 0);
  assert.equal(checkDocs.checkIndex(docsFixture).errors.length, 0);

  // Missing --root value and unknown CLI flags must fail loudly.
  for (const [args, pattern] of [
    [['--root'], /Missing value for --root\./],
    [['--root', '--agents-budget'], /Missing value for --root\./],
    [['--unknown-flag'], /Unknown argument: --unknown-flag/],
  ] as const) {
    const badDocsCli = spawnSync(process.execPath, [checkDocsScript, ...args], {
      encoding: 'utf8',
    });
    assert.equal(badDocsCli.status, 1, `check-docs ${args.join(' ')} must exit 1`);
    assert.match(badDocsCli.stderr, pattern);
  }

  console.log('✓ check-docs AGENTS.md char-budget enforcement verified');
  console.log('All devex tooling & ratchet tests passed!');
} finally {
  for (const dir of tempDirs) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
