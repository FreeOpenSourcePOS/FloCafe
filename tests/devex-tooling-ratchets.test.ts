import * as assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const rootDir = path.resolve(__dirname, '..');
const ratchetsScript = path.join(rootDir, 'scripts/ci/check-ratchets.cjs');
const checkChangedScript = path.join(rootDir, 'scripts/ci/check-changed.cjs');
const checkDocsScript = path.join(rootDir, 'scripts/docs/check-docs.cjs');

interface RatchetBaseline {
  maxFileLines: number;
  fileLines: Record<string, number>;
  hexColorAllowlist: string[];
  hexColorRatchet: Record<string, number>;
  wholeStoreSelectorRatchet: Record<string, number>;
}

const checkRatchets = require(ratchetsScript) as {
  DEFAULT_MAX_FILE_LINES: number;
  countLines: (content: string) => number;
  findHexColorsInSource: (source: string) => Array<{ line: number; match: string }>;
  findWholeStoreSelectorsInSource: (source: string) => Array<{ line: number; match: string }>;
  compareBaselines: (base: RatchetBaseline, current: RatchetBaseline) => string[];
  resolveNativeRealpath: (targetPath: string) => string;
  normalizePathForComparison: (
    targetPath: string,
    options?: { platform?: string; resolve?: (targetPath: string) => string },
  ) => string;
  evaluateRatchets: (
    root: string,
    baseline: RatchetBaseline,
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
  // selectors, multiline calls, block-body returns, and string literals containing "//") must fail.
  for (const snippet of [
    'export function BadStore() { const auth = useAuthStore(); return auth; }\n',
    'export function BadTheme() { const t = useThemeMode(); return t; }\n',
    'export function BadIdentity() { const c = useCartStore((s) => s); return c; }\n',
    'export function BadTypedIdentity() { const c = useCartStore((s: CartState) => s); return c; }\n',
    'export function BadAfterSlashes() { const s = "a // b"; const a = useAuthStore(); return [s, a]; }\n',
    'export function BadMultiline() {\n  return useAuthStore(\n    (state) => state,\n  );\n}\n',
    'export function BadBlockBody() {\n  return useAuthStore((state) => { return state; });\n}\n',
    'export function BadMultilineBlock() {\n  return useCartStore(\n    (state: CartState): CartState => {\n      return state;\n    },\n  );\n}\n',
    'export function BadFunctionBlock() {\n  return useAuthStore(function (state) { return state; });\n}\n',
    'export function BadMultilineEmpty() {\n  return useAuthStore(\n    /* whole store */\n  );\n}\n',
  ]) {
    writeFile(ratchetFixture, 'frontend/src/components/BadStore.tsx', snippet);
    const badStore = checkRatchets.evaluateRatchets(ratchetFixture, fixtureBaseline);
    assert.equal(badStore.ok, false, `Whole-store subscription must fail: ${snippet.trim()}`);
    assert.match(
      badStore.errors.join('\n'),
      /Whole-store Zustand subscription without selector: frontend\/src\/components\/BadStore\.tsx/,
    );
  }
  // Line numbers must stay accurate after multiline comments and template literals.
  const multilineHits = checkRatchets.findWholeStoreSelectorsInSource(
    [
      'const doc = `',
      '  avoid useAuthStore()',
      '`;',
      '/* block comment',
      '   useCartStore((s) => s) */',
      'export function LineSix() {',
      '  return useAuthStore(',
      '    (state) => state,',
      '  );',
      '}',
    ].join('\n'),
  );
  assert.equal(multilineHits.length, 1);
  assert.equal(multilineHits[0].line, 7);

  // String/template mentions and narrow selectors (including multiline & block-body) must pass.
  writeFile(
    ratchetFixture,
    'frontend/src/components/BadStore.tsx',
    [
      'export const hint = "avoid useAuthStore()";',
      'export const tpl = `',
      '  useAuthStore((s) => s)',
      '`;',
      'export function GoodTheme() { return useThemeMode((s: ThemeStore) => s.mode); }',
      'export function GoodMultiline() {',
      '  return useAuthStore(',
      '    (state) => state.user,',
      '  );',
      '}',
      'export function GoodBlock() {',
      '  return useAuthStore((state) => {',
      '    return state.user;',
      '  });',
      '}',
    ].join('\n') + '\n',
  );
  assert.equal(
    checkRatchets.evaluateRatchets(ratchetFixture, fixtureBaseline).ok,
    true,
    'Narrow multiline/block selectors and string/template mentions must pass',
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
  for (const args of [
    ['--root'],
    ['--baseline'],
    ['--base'],
    ['--root', '--baseline', baselinePath],
  ]) {
    const missingVal = spawnSync(process.execPath, [ratchetsScript, ...args], {
      encoding: 'utf8',
    });
    assert.equal(missingVal.status, 1, `check-ratchets ${args.join(' ')} must exit 1`);
    assert.match(missingVal.stderr, /Missing value for --(?:root|baseline|base)\./);
  }

  // Baseline monotonicity: direct comparison checks.
  assert.deepEqual(
    checkRatchets.compareBaselines(fixtureBaseline, {
      ...fixtureBaseline,
      fileLines: { 'main/grandfathered.ts': 1040 },
      hexColorRatchet: {},
    }),
    [],
    'lowering or removing baseline entries must pass monotonicity check',
  );
  const directViolations = checkRatchets.compareBaselines(fixtureBaseline, {
    maxFileLines: 1050,
    fileLines: { 'main/grandfathered.ts': 1051, 'main/added.ts': 1010 },
    hexColorAllowlist: [...fixtureBaseline.hexColorAllowlist, 'frontend/src/components/Sneaky.tsx'],
    hexColorRatchet: { 'frontend/src/components/LegacyBadge.tsx': 2 },
    wholeStoreSelectorRatchet: {
      ...fixtureBaseline.wholeStoreSelectorRatchet,
      'frontend/src/components/NewBad.tsx': 1,
    },
  });
  assert.equal(directViolations.length, 6);
  assert.match(directViolations.join('\n'), /maxFileLines raised \(1000 -> 1050\)/);
  assert.match(directViolations.join('\n'), /Limit raised in fileLines: main\/grandfathered\.ts/);
  assert.match(
    directViolations.join('\n'),
    /New grandfathered entry added to fileLines: main\/added\.ts/,
  );
  assert.match(
    directViolations.join('\n'),
    /Limit raised in hexColorRatchet: frontend\/src\/components\/LegacyBadge\.tsx/,
  );
  assert.match(
    directViolations.join('\n'),
    /New grandfathered entry added to wholeStoreSelectorRatchet: frontend\/src\/components\/NewBad\.tsx/,
  );
  assert.match(
    directViolations.join('\n'),
    /New entry added to hexColorAllowlist: frontend\/src\/components\/Sneaky\.tsx/,
  );

  // Baseline monotonicity via git --base and GITHUB_BASE_REF (initial creation, raise, add, shrink/remove).
  const ratchetGitFixture = makeTempDir('flo-ratchets-git-');
  const ratchetGitEnv = {
    ...process.env,
    GIT_CONFIG_GLOBAL: process.platform === 'win32' ? 'NUL' : '/dev/null',
    GIT_CONFIG_NOSYSTEM: '1',
  };
  const runRatchetGit = (args: string[]) => {
    const res = spawnSync('git', ['-c', 'commit.gpgsign=false', ...args], {
      cwd: ratchetGitFixture,
      env: ratchetGitEnv,
      encoding: 'utf8',
    });
    assert.equal(res.status, 0, `git ${args.join(' ')} failed: ${res.stderr}`);
  };
  runRatchetGit(['init', '-b', 'main']);
  runRatchetGit(['config', 'user.email', 'test@flocafe.local']);
  runRatchetGit(['config', 'user.name', 'Test']);
  writeFile(ratchetGitFixture, 'main/grandfathered.ts', linesOf(1050));
  writeFile(
    ratchetGitFixture,
    'frontend/src/components/LegacyBadge.tsx',
    'export const a = "bg-[#112233]";\n',
  );
  runRatchetGit(['add', '.']);
  runRatchetGit(['commit', '-m', 'initial without baseline']);

  // Initial baseline creation when absent on base must pass.
  const gitBaselineRel = 'scripts/ci/file-lines-ratchet.json';
  const gitBaselinePath = path.join(ratchetGitFixture, gitBaselineRel);
  const initialGitBaseline: RatchetBaseline = {
    maxFileLines: 1000,
    fileLines: { 'main/grandfathered.ts': 1050 },
    hexColorAllowlist: [],
    hexColorRatchet: { 'frontend/src/components/LegacyBadge.tsx': 1 },
    wholeStoreSelectorRatchet: {},
  };
  writeFile(ratchetGitFixture, gitBaselineRel, JSON.stringify(initialGitBaseline, null, 2));
  const initialCreationRun = spawnSync(
    process.execPath,
    [ratchetsScript, '--root', ratchetGitFixture, '--baseline', gitBaselinePath, '--base', 'main'],
    { encoding: 'utf8' },
  );
  assert.equal(
    initialCreationRun.status,
    0,
    `Initial baseline creation when absent on base must pass: ${initialCreationRun.stdout}${initialCreationRun.stderr}`,
  );

  // Commit baseline on main, then branch for monotonicity enforcement tests.
  runRatchetGit(['add', '.']);
  runRatchetGit(['commit', '-m', 'add initial baseline']);
  runRatchetGit(['checkout', '-b', 'feature']);

  // Raising an existing fileLines limit even to match a grown file must fail.
  writeFile(ratchetGitFixture, 'main/grandfathered.ts', linesOf(1055));
  writeFile(
    ratchetGitFixture,
    gitBaselineRel,
    JSON.stringify(
      { ...initialGitBaseline, fileLines: { 'main/grandfathered.ts': 1055 } },
      null,
      2,
    ),
  );
  const raisedLimitRun = spawnSync(
    process.execPath,
    [ratchetsScript, '--root', ratchetGitFixture, '--baseline', gitBaselinePath, '--base', 'main'],
    { encoding: 'utf8' },
  );
  assert.equal(raisedLimitRun.status, 1, 'Raising a baseline limit against --base must fail');
  assert.match(
    raisedLimitRun.stderr,
    /Limit raised in fileLines: main\/grandfathered\.ts \(1050 -> 1055\)/,
  );

  // Automatic CI base detection via GITHUB_BASE_REF must catch the same raise without --base.
  const ciBaseRun = spawnSync(
    process.execPath,
    [ratchetsScript, '--root', ratchetGitFixture, '--baseline', gitBaselinePath],
    { encoding: 'utf8', env: { ...ratchetGitEnv, GITHUB_BASE_REF: 'main' } },
  );
  assert.equal(ciBaseRun.status, 1, 'GITHUB_BASE_REF auto-detection must fail on raised limit');
  assert.match(
    ciBaseRun.stderr,
    /Limit raised in fileLines: main\/grandfathered\.ts \(1050 -> 1055\)/,
  );

  // Adding a new grandfathered entry must fail.
  writeFile(ratchetGitFixture, 'main/grandfathered.ts', linesOf(1050));
  writeFile(
    ratchetGitFixture,
    'frontend/src/components/NewWholeStore.tsx',
    'export function NewWholeStore() { return useAuthStore(); }\n',
  );
  writeFile(
    ratchetGitFixture,
    gitBaselineRel,
    JSON.stringify(
      {
        ...initialGitBaseline,
        wholeStoreSelectorRatchet: { 'frontend/src/components/NewWholeStore.tsx': 1 },
      },
      null,
      2,
    ),
  );
  const addedEntryRun = spawnSync(
    process.execPath,
    [ratchetsScript, '--root', ratchetGitFixture, '--baseline', gitBaselinePath, '--base', 'main'],
    { encoding: 'utf8' },
  );
  assert.equal(
    addedEntryRun.status,
    1,
    'Adding a new grandfathered entry against --base must fail',
  );
  assert.match(
    addedEntryRun.stderr,
    /New grandfathered entry added to wholeStoreSelectorRatchet: frontend\/src\/components\/NewWholeStore\.tsx \(1\)/,
  );
  fs.rmSync(path.join(ratchetGitFixture, 'frontend/src/components/NewWholeStore.tsx'));

  // Lowering an existing limit and removing a fixed entry must pass.
  writeFile(ratchetGitFixture, 'main/grandfathered.ts', linesOf(1020));
  writeFile(
    ratchetGitFixture,
    'frontend/src/components/LegacyBadge.tsx',
    'export const a = "bg-primary";\n',
  );
  writeFile(
    ratchetGitFixture,
    gitBaselineRel,
    JSON.stringify(
      {
        ...initialGitBaseline,
        fileLines: { 'main/grandfathered.ts': 1020 },
        hexColorRatchet: {},
      },
      null,
      2,
    ),
  );
  const loweredRun = spawnSync(
    process.execPath,
    [ratchetsScript, '--root', ratchetGitFixture, '--baseline', gitBaselinePath, '--base', 'main'],
    { encoding: 'utf8' },
  );
  assert.equal(
    loweredRun.status,
    0,
    `Lowering and removing baseline entries must pass: ${loweredRun.stdout}${loweredRun.stderr}`,
  );

  // Path normalization for Windows 8.3 short paths, drive/case differences, and symlinks/junctions.
  const winResolveShort = (p: string) => p.replace(/RUNNER~1/i, 'runneradmin');
  assert.equal(
    checkRatchets.normalizePathForComparison(
      'C:\\Users\\RUNNER~1\\AppData\\Local\\Temp\\flo-ratchets-git-abc\\',
      { platform: 'win32', resolve: winResolveShort },
    ),
    checkRatchets.normalizePathForComparison(
      'c:/Users/RunnerAdmin/AppData/Local/Temp/flo-ratchets-git-abc',
      { platform: 'win32', resolve: (p) => p },
    ),
    'Windows 8.3 short paths, drive casing, and slash styles must compare equal',
  );
  assert.equal(
    checkRatchets.normalizePathForComparison('\\\\?\\C:\\Users\\RunnerAdmin\\Repo\\', {
      platform: 'win32',
      resolve: (p) => p,
    }),
    'c:\\users\\runneradmin\\repo',
    'Windows extended-length prefix and trailing slash must normalize cleanly',
  );
  assert.equal(
    checkRatchets.normalizePathForComparison('\\\\?\\UNC\\Server\\Share\\Repo\\', {
      platform: 'win32',
      resolve: (p) => p,
    }),
    '\\\\server\\share\\repo',
    'Windows UNC extended-length prefix must normalize cleanly',
  );
  assert.equal(
    checkRatchets.normalizePathForComparison('\\\\?\\unc\\Server\\Share\\Repo\\', {
      platform: 'win32',
      resolve: (p) => p,
    }),
    '\\\\server\\share\\repo',
    'Windows lowercase UNC extended-length prefix must normalize cleanly',
  );
  assert.equal(
    checkRatchets.normalizePathForComparison('/private/var/folders/repo/', {
      platform: 'darwin',
      resolve: (p) => p,
    }),
    '/private/var/folders/repo',
    'POSIX path normalization must strip trailing slashes',
  );
  assert.notEqual(
    checkRatchets.normalizePathForComparison('/Tmp/Repo', {
      platform: 'linux',
      resolve: (p) => p,
    }),
    checkRatchets.normalizePathForComparison('/tmp/repo', {
      platform: 'linux',
      resolve: (p) => p,
    }),
    'POSIX path normalization must preserve case sensitivity',
  );

  // Symlink / junction alias for --root must still match git rev-parse --show-toplevel.
  const aliasParent = makeTempDir('flo-ratchets-alias-');
  const aliasRoot = path.join(aliasParent, 'repo-link');
  fs.symlinkSync(ratchetGitFixture, aliasRoot, process.platform === 'win32' ? 'junction' : 'dir');
  const aliasPassRun = spawnSync(
    process.execPath,
    [
      ratchetsScript,
      '--root',
      aliasRoot,
      '--baseline',
      path.join(aliasRoot, gitBaselineRel),
      '--base',
      'main',
    ],
    { encoding: 'utf8' },
  );
  assert.equal(
    aliasPassRun.status,
    0,
    `Symlink/junction --root alias must match git toplevel: ${aliasPassRun.stdout}${aliasPassRun.stderr}`,
  );
  const mixedAliasRun = spawnSync(
    process.execPath,
    [ratchetsScript, '--root', aliasRoot, '--baseline', gitBaselinePath, '--base', 'main'],
    { encoding: 'utf8' },
  );
  assert.equal(
    mixedAliasRun.status,
    0,
    `Mixed symlink --root and canonical --baseline must pass: ${mixedAliasRun.stdout}${mixedAliasRun.stderr}`,
  );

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

  const auditSchemaSteps = checkChanged
    .planChecks(['main/services/audit-schema.ts'], scripts, rootDir)
    .map((s) => s.id);
  assert.ok(auditSchemaSteps.includes('test:test:schema-health'));
  assert.ok(auditSchemaSteps.includes('test:test:audit-log'));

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

  // Localized READMEs under docs/i18n/ must be indexed and have valid HTML & Markdown links,
  // and localized README.<lang>.md files must not live at the repository root.
  writeFile(docsFixture, 'README.md', '<p><a href="docs/i18n/README.es.md">Español</a></p>\n');
  writeFile(
    docsFixture,
    'docs/i18n/README.es.md',
    '<p><a href="../../README.md">English</a></p>\n<img src="../../docs/missing.webp" alt="x">\n',
  );
  const brokenHtmlLinks = checkDocs.checkLinks(docsFixture);
  assert.equal(brokenHtmlLinks.errors.length, 1, 'Broken HTML src in docs/i18n/ must fail');
  assert.match(
    brokenHtmlLinks.errors[0],
    /docs\/i18n\/README\.es\.md:2 -> \.\.\/\.\.\/docs\/missing\.webp/,
  );

  const unindexedI18n = checkDocs.checkIndex(docsFixture);
  assert.equal(unindexedI18n.errors.length, 1, 'Unindexed docs/i18n/ README must fail');
  assert.match(unindexedI18n.errors[0], /i18n\/README\.es\.md is not linked from docs\/README\.md/);

  writeFile(docsFixture, 'docs/images/ok.webp', 'webp');
  writeFile(docsFixture, 'docs/images/my file,1.webp', 'webp');
  writeFile(
    docsFixture,
    'docs/i18n/README.es.md',
    [
      '<p><a href="../../README.md">English</a></p>',
      '<img src="../../docs/images/ok.webp" alt="ok">',
      '<img src="data:image/png;base64,iVBORw0KGgo=" alt="inline">',
      '<a href="https://example.com/report?tags=pos,kds">External</a>',
      '<img src="../../docs/images/my file,1.webp" alt="space-and-comma">',
      '<source srcset="https://cdn.example.com/w_400,h_300/a.png 1x, ../../docs/images/ok.webp 2x">',
      '```',
      '<img src="../../docs/ignored-in-fence.webp">',
      '```',
      'See [wrapped',
      'link](../../README.md).',
      '',
    ].join('\n'),
  );
  writeFile(docsFixture, 'docs/README.md', '# Docs\n\n- [ES](i18n/README.es.md)\n');
  assert.equal(checkDocs.checkLinks(docsFixture).errors.length, 0);
  assert.equal(checkDocs.checkIndex(docsFixture).errors.length, 0);

  writeFile(
    docsFixture,
    'docs/i18n/README.es.md',
    [
      '```',
      '[ignored](missing-in-fence.md)',
      '```',
      'See [broken',
      'wrapped link](../../docs/missing-wrapped.md).',
      '<source srcset="../../docs/images/ok.webp 1x, ../../docs/images/missing-2x.webp 2x">',
      '',
    ].join('\n'),
  );
  const wrappedAndSrcsetErrors = checkDocs.checkLinks(docsFixture);
  assert.equal(wrappedAndSrcsetErrors.errors.length, 2);
  assert.match(
    wrappedAndSrcsetErrors.errors[0],
    /docs\/i18n\/README\.es\.md:4 -> \.\.\/\.\.\/docs\/missing-wrapped\.md/,
  );
  assert.match(
    wrappedAndSrcsetErrors.errors[1],
    /docs\/i18n\/README\.es\.md:6 -> \.\.\/\.\.\/docs\/images\/missing-2x\.webp/,
  );

  writeFile(
    docsFixture,
    'docs/i18n/README.es.md',
    [
      '<p><a href="../../README.md">English</a></p>',
      '<img src="../../docs/images/ok.webp" alt="ok">',
      '<img data-src="../../docs/missing-data-src.webp" data-href="../../docs/missing-data-href.md" alt="data-attrs">',
      `<img alt="example src='../../docs/missing-inside-alt.webp' href='../../docs/missing-inside-alt.md'" src="../../docs/images/ok.webp">`,
      'Prose src="../../docs/missing-prose.webp" is ignored outside HTML tags.',
      '<!-- <img src="../../docs/missing-comment.webp"> [commented](../../docs/missing-comment.md) -->',
      '<img src="../../docs/images/my%20file,1.webp" alt="percent-encoded">',
      '<source srcset="../../docs/images/my%20file%2C1.webp 2x">',
      '[percent link](../../docs/images/my%20file,1.webp)',
      '[angle space](<../../docs/images/my file,1.webp>)',
      'Double-backtick syntax: ``[ignored](../../docs/missing-double-tick.md)`` and ``<img src="../../docs/missing-double-tick.webp">``.',
      '````markdown',
      '```sh',
      '[nested-ignored](../../docs/missing-nested-fence.md)',
      '```',
      '````',
      '',
    ].join('\n'),
  );
  assert.equal(
    checkDocs.checkLinks(docsFixture).errors.length,
    0,
    'HTML data-* attrs, prose, comments, percent-encoded paths, double-backticks, and nested 4-backtick fences must pass',
  );

  // Verify every hardened checkLinks edge case fails with exact line numbers (and malformed %ZZ never throws).
  writeFile(
    docsFixture,
    'docs/i18n/README.es.md',
    [
      '<img src=../../docs/missing-unquoted.webp alt=x>',
      "<a href='../../docs/missing-single.md'>Single</a>",
      '````markdown',
      '```',
      '````',
      'See [broken after 4-tick](../../docs/missing-after-4tick.md).',
      '```inline``` see [broken after inline 3-tick](../../docs/missing-inline3.md).',
      'See [wrapped target](',
      '  ../../docs/missing-after-paren.md',
      ').',
      'See [spaced target]( ../../docs/missing-spaced.md ).',
      'See [angle space broken](<../../docs/missing space.md>).',
      'See [malformed percent](../../docs/bad%ZZ.md).',
      '',
    ].join('\n'),
  );
  const edgeErrors = checkDocs.checkLinks(docsFixture).errors;
  assert.deepEqual(edgeErrors, [
    'docs/i18n/README.es.md:6 -> ../../docs/missing-after-4tick.md',
    'docs/i18n/README.es.md:7 -> ../../docs/missing-inline3.md',
    'docs/i18n/README.es.md:8 -> ../../docs/missing-after-paren.md',
    'docs/i18n/README.es.md:11 -> ../../docs/missing-spaced.md',
    'docs/i18n/README.es.md:12 -> ../../docs/missing space.md',
    'docs/i18n/README.es.md:13 -> ../../docs/bad%ZZ.md',
    'docs/i18n/README.es.md:1 -> ../../docs/missing-unquoted.webp',
    'docs/i18n/README.es.md:2 -> ../../docs/missing-single.md',
  ]);

  writeFile(
    docsFixture,
    'docs/i18n/README.es.md',
    '<p><a href="../../README.md">English</a></p>\n<img src="../../docs/images/ok.webp" alt="ok">\n',
  );
  assert.equal(checkDocs.checkLinks(docsFixture).errors.length, 0);

  for (const strayRootReadme of ['README.fr.md', 'README.pt-PT.md', 'README.es-MX.md']) {
    writeFile(docsFixture, strayRootReadme, '# Root localized README\n');
    const rootLocalizedFail = spawnSync(
      process.execPath,
      [checkDocsScript, '--index', '--root', docsFixture],
      { encoding: 'utf8' },
    );
    assert.equal(rootLocalizedFail.status, 1, `Root ${strayRootReadme} must fail CLI --index`);
    const expectedMessage = `${strayRootReadme} must live under docs/i18n/${strayRootReadme} rather than the repository root`;
    assert.ok(
      rootLocalizedFail.stderr.includes(expectedMessage),
      `Expected stderr to include "${expectedMessage}", got: ${rootLocalizedFail.stderr}`,
    );
    fs.rmSync(path.join(docsFixture, strayRootReadme));
  }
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
