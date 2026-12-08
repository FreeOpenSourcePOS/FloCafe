#!/usr/bin/env node
// Enforces downward-only file-line, frontend hex-color, and Zustand selector ratchets.
// Usage: node scripts/ci/check-ratchets.cjs [--root <dir>] [--baseline <file>] [--base <ref>]
'use strict';

const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const REPO_ROOT = path.resolve(__dirname, '..', '..');
const DEFAULT_BASELINE_PATH = path.join(__dirname, 'file-lines-ratchet.json');
const DEFAULT_MAX_FILE_LINES = 1000;

const IGNORED_DIRS = new Set(['node_modules', 'dist', '.next', 'out', '.git']);
const LINE_BUDGET_ROOTS = ['main', 'shared', 'frontend/src'];
const FRONTEND_SRC_ROOT = 'frontend/src';
const TS_SOURCE_EXT_RE = /\.(?:ts|tsx)$/;
const FRONTEND_SOURCE_EXT_RE = /\.(?:ts|tsx|js|jsx|mjs|cjs)$/;

const EXACT_QUOTED_HEX_RE =
  /(['"`])#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})\1/g;
const TAILWIND_HEX_RE =
  /\b(?:bg|text|border(?:-[setrblxy])?|ring(?:-offset)?|fill|stroke|from|via|to|outline|accent|caret|decoration|divide(?:-[xy])?|placeholder|shadow)-\[#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})(?:\/[0-9.]+)?\]/g;
const CSS_PROP_HEX_RE =
  /(?:(?:color|background(?:-color)?|border(?:-[a-z]+)?|outline|fill|stroke|box-shadow)\s*:|var\([^)]*,)\s*[^;'"`]*#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})\b/gi;
const WHOLE_STORE_SELECTOR_RE =
  /\b(?:use[A-Z][A-Za-z0-9]*Store|useThemeMode)\(\s*(?:(?:function\s*\(\s*([A-Za-z_$][\w$]*)(?:\s*:\s*[^)]+)?\s*\)(?:\s*:\s*[^{]+)?\s*\{\s*return\s+\(?\s*\1\s*\)?\s*;?\s*\}|\(?\s*([A-Za-z_$][\w$]*)(?:\s*:\s*[^)]+)?\s*\)?(?:\s*:\s*[^=>]+)?\s*=>\s*(?:\{\s*return\s+\(?\s*\2\s*\)?\s*;?\s*\}|\(?\s*\2\s*\)?))\s*,?\s*)?\)/g;

function toPosix(filePath) {
  return filePath.split(path.sep).join('/');
}

function countLines(content) {
  if (!content) return 0;
  const trimmed = content.endsWith('\n')
    ? content.endsWith('\r\n')
      ? content.slice(0, -2)
      : content.slice(0, -1)
    : content;
  if (!trimmed) return 0;
  return trimmed.split(/\r?\n/).length;
}

function stripBlockComments(source) {
  return source.replace(/\/\*[\s\S]*?\*\//g, (match) => match.replace(/[^\n]/g, ' '));
}

function stripLineComment(line) {
  return line.replace(/(^|[^:\\])\/\/.*$/, '$1');
}

function stripCommentsAndStrings(source) {
  return source.replace(
    /\/\*[\s\S]*?\*\/|\/\/[^\n]*|'(?:\\[\s\S]|[^'\\\n])*'|"(?:\\[\s\S]|[^"\\\n])*"|`(?:\\[\s\S]|[^`\\])*`/g,
    (match) => {
      const first = match[0];
      if (first === "'" || first === '"' || first === '`') {
        return first + match.slice(1, -1).replace(/[^\n]/g, ' ') + first;
      }
      return match.replace(/[^\n]/g, ' ');
    },
  );
}

function lineNumberAt(source, index) {
  let line = 1;
  for (let i = 0; i < index; i += 1) {
    if (source.charCodeAt(i) === 10) line += 1;
  }
  return line;
}

function walkSourceFiles(rootDir, relRoots, extRe = TS_SOURCE_EXT_RE) {
  const out = [];
  function walk(absDir) {
    if (!fs.existsSync(absDir)) return;
    for (const entry of fs.readdirSync(absDir, { withFileTypes: true })) {
      if (entry.isDirectory()) {
        if (IGNORED_DIRS.has(entry.name)) continue;
        walk(path.join(absDir, entry.name));
      } else if (
        entry.isFile() &&
        extRe.test(entry.name) &&
        !entry.name.endsWith('.d.ts') &&
        !entry.name.endsWith('.generated.ts')
      ) {
        out.push(path.join(absDir, entry.name));
      }
    }
  }
  for (const relRoot of relRoots) {
    walk(path.join(rootDir, relRoot));
  }
  out.sort();
  return out;
}

function findHexColorsInSource(source) {
  const cleaned = stripBlockComments(source);
  const lines = cleaned.split(/\r?\n/);
  const hits = [];
  lines.forEach((rawLine, index) => {
    const line = stripLineComment(rawLine);
    const seen = new Set();
    for (const pattern of [EXACT_QUOTED_HEX_RE, TAILWIND_HEX_RE, CSS_PROP_HEX_RE]) {
      pattern.lastIndex = 0;
      let match;
      while ((match = pattern.exec(line)) !== null) {
        const key = `${index + 1}:${match.index}`;
        if (!seen.has(key)) {
          seen.add(key);
          hits.push({ line: index + 1, match: match[0].trim() });
        }
      }
    }
  });
  return hits;
}

function findWholeStoreSelectorsInSource(source) {
  const cleaned = stripCommentsAndStrings(source);
  const hits = [];
  WHOLE_STORE_SELECTOR_RE.lastIndex = 0;
  let match;
  while ((match = WHOLE_STORE_SELECTOR_RE.exec(cleaned)) !== null) {
    hits.push({
      line: lineNumberAt(cleaned, match.index),
      match: match[0].replace(/\s+/g, ' ').trim(),
    });
  }
  return hits;
}

function isAllowlisted(relPath, allowlist) {
  return allowlist.some((entry) =>
    entry.endsWith('/') ? relPath.startsWith(entry) : relPath === entry,
  );
}

function validateCountMap(name, map) {
  if (!map || typeof map !== 'object' || Array.isArray(map)) {
    throw new Error(`Invalid ratchet baseline: "${name}" must be an object.`);
  }
  for (const [key, value] of Object.entries(map)) {
    if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) {
      throw new Error(`Invalid ratchet baseline: "${name}.${key}" must be a non-negative integer.`);
    }
  }
}

function parseBaselineData(data) {
  const maxFileLines = data?.maxFileLines ?? DEFAULT_MAX_FILE_LINES;
  if (typeof maxFileLines !== 'number' || !Number.isInteger(maxFileLines) || maxFileLines < 1) {
    throw new Error('Invalid ratchet baseline: "maxFileLines" must be a positive integer.');
  }
  if (!Array.isArray(data?.hexColorAllowlist)) {
    throw new Error('Invalid ratchet baseline: "hexColorAllowlist" must be an array.');
  }
  validateCountMap('fileLines', data.fileLines);
  validateCountMap('hexColorRatchet', data.hexColorRatchet);
  validateCountMap('wholeStoreSelectorRatchet', data.wholeStoreSelectorRatchet);
  return {
    maxFileLines,
    fileLines: data.fileLines,
    hexColorAllowlist: data.hexColorAllowlist,
    hexColorRatchet: data.hexColorRatchet,
    wholeStoreSelectorRatchet: data.wholeStoreSelectorRatchet,
  };
}

function loadBaseline(baselinePath) {
  const raw = fs.readFileSync(baselinePath, 'utf8');
  return parseBaselineData(JSON.parse(raw));
}

function compareBaselines(baseBaseline, currentBaseline) {
  const errors = [];
  if (currentBaseline.maxFileLines > baseBaseline.maxFileLines) {
    errors.push(
      `[baseline-ratchet] maxFileLines raised (${baseBaseline.maxFileLines} -> ${currentBaseline.maxFileLines}). Ratchets move downward only.`,
    );
  }
  for (const mapName of ['fileLines', 'hexColorRatchet', 'wholeStoreSelectorRatchet']) {
    const baseMap = baseBaseline[mapName];
    const currentMap = currentBaseline[mapName];
    for (const [relPath, currentVal] of Object.entries(currentMap)) {
      const baseVal = baseMap[relPath];
      if (baseVal === undefined) {
        errors.push(
          `[baseline-ratchet] New grandfathered entry added to ${mapName}: ${relPath} (${currentVal}). Ratchets move downward only.`,
        );
      } else if (currentVal > baseVal) {
        errors.push(
          `[baseline-ratchet] Limit raised in ${mapName}: ${relPath} (${baseVal} -> ${currentVal}). Ratchets move downward only.`,
        );
      }
    }
  }
  const baseAllowlist = new Set(baseBaseline.hexColorAllowlist);
  for (const entry of currentBaseline.hexColorAllowlist) {
    if (!baseAllowlist.has(entry)) {
      errors.push(
        `[baseline-ratchet] New entry added to hexColorAllowlist: ${entry}. Ratchets move downward only.`,
      );
    }
  }
  return errors;
}

function runGit(args, cwd) {
  return spawnSync('git', args, {
    cwd,
    encoding: 'utf8',
    maxBuffer: 16 * 1024 * 1024,
  });
}

function gitCommitExists(ref, cwd) {
  const res = runGit(['rev-parse', '--verify', '--quiet', `${ref}^{commit}`], cwd);
  return !res.error && res.status === 0;
}

function resolveNativeRealpath(targetPath) {
  const realpath =
    typeof fs.realpathSync.native === 'function' ? fs.realpathSync.native : fs.realpathSync;
  try {
    return realpath(targetPath);
  } catch {
    return path.resolve(targetPath);
  }
}

function normalizePathForComparison(
  targetPath,
  { platform = process.platform, resolve = resolveNativeRealpath } = {},
) {
  const resolved = resolve(targetPath);
  if (platform === 'win32') {
    const unprefixed = resolved.startsWith('\\\\?\\UNC\\')
      ? `\\\\${resolved.slice(8)}`
      : resolved.replace(/^\\\\\?\\/, '');
    const normalized = unprefixed.replace(/\//g, '\\').replace(/\\+$/, '');
    const withRootSlash = /^[A-Za-z]:$/.test(normalized) ? `${normalized}\\` : normalized;
    return withRootSlash.toLowerCase();
  }
  const trimmed = resolved.replace(/\/+$/, '');
  return trimmed || '/';
}

function loadBaseBaseline({ rootDir, baselinePath, explicitBase = null, env = process.env }) {
  const realRoot = resolveNativeRealpath(rootDir);
  const topRes = runGit(['rev-parse', '--show-toplevel'], rootDir);
  const gitTopDir = !topRes.error && topRes.status === 0 ? topRes.stdout.trim() : '';
  const isGitRoot =
    Boolean(gitTopDir) &&
    fs.existsSync(gitTopDir) &&
    normalizePathForComparison(gitTopDir) === normalizePathForComparison(realRoot);

  if (!isGitRoot) {
    if (explicitBase) {
      throw new Error(
        `Cannot compare against --base "${explicitBase}": ${rootDir} is not a git repository.`,
      );
    }
    return { checked: false, reason: 'not-git-repo', baseRef: null, baseline: null };
  }

  const realBaseline = resolveNativeRealpath(baselinePath);
  const relBaseline = toPosix(path.relative(realRoot, realBaseline));
  if (!relBaseline || relBaseline.startsWith('..') || path.isAbsolute(relBaseline)) {
    if (explicitBase) {
      throw new Error(
        `Cannot compare against --base "${explicitBase}": baseline file is outside ${rootDir}.`,
      );
    }
    return { checked: false, reason: 'baseline-outside-repo', baseRef: null, baseline: null };
  }

  let baseRef = explicitBase;
  if (explicitBase) {
    if (!gitCommitExists(explicitBase, rootDir)) {
      throw new Error(`Base ref "${explicitBase}" does not resolve to a local commit.`);
    }
  } else {
    const candidates = env.GITHUB_BASE_REF
      ? [`origin/${env.GITHUB_BASE_REF}`, env.GITHUB_BASE_REF]
      : ['origin/main', 'main'];
    baseRef = candidates.find((ref) => gitCommitExists(ref, rootDir)) ?? null;
    if (!baseRef) {
      return { checked: false, reason: 'no-base-ref', baseRef: null, baseline: null };
    }
  }

  let compareCommit = baseRef;
  if (baseRef !== 'HEAD') {
    const mb = runGit(['merge-base', baseRef, 'HEAD'], rootDir);
    if (!mb.error && mb.status === 0 && mb.stdout.trim()) {
      compareCommit = mb.stdout.trim();
    } else if (!explicitBase) {
      return { checked: false, reason: 'no-merge-base', baseRef, baseline: null };
    }
  }

  const lsTree = runGit(['ls-tree', '--name-only', compareCommit, '--', relBaseline], rootDir);
  if (lsTree.error || lsTree.status !== 0) {
    const details = (lsTree.stderr || lsTree.stdout || lsTree.error?.message || '').trim();
    throw new Error(`git ls-tree failed for ${compareCommit}:${relBaseline}: ${details}`);
  }
  if (!lsTree.stdout.trim()) {
    // Baseline file does not exist on the base revision yet; allow initial creation.
    return { checked: true, reason: 'initial-baseline', baseRef, baseline: null };
  }

  const show = runGit(['show', `${compareCommit}:${relBaseline}`], rootDir);
  if (show.error || show.status !== 0) {
    const details = (show.stderr || show.stdout || show.error?.message || '').trim();
    throw new Error(`git show failed for ${compareCommit}:${relBaseline}: ${details}`);
  }
  return {
    checked: true,
    reason: 'loaded',
    baseRef,
    baseline: parseBaselineData(JSON.parse(show.stdout)),
  };
}

function evaluateRatchets(rootDir, baseline) {
  const errors = [];
  const shrinkCandidates = [];

  // 1. Source file line-count ratchet across main/, shared/, frontend/src/.
  const allSourceFiles = walkSourceFiles(rootDir, LINE_BUDGET_ROOTS);
  const seenSourceFiles = new Set();
  let overCeilingFiles = 0;
  for (const absFile of allSourceFiles) {
    const relPath = toPosix(path.relative(rootDir, absFile));
    seenSourceFiles.add(relPath);
    const lines = countLines(fs.readFileSync(absFile, 'utf8'));
    const recorded = baseline.fileLines[relPath];
    if (lines > baseline.maxFileLines) {
      overCeilingFiles += 1;
      if (recorded === undefined) {
        errors.push(
          `[file-lines] New file exceeds ${baseline.maxFileLines}-line ceiling: ${relPath} (${lines} lines). Split the module rather than growing a new god-file.`,
        );
      } else if (lines > recorded) {
        errors.push(
          `[file-lines] File grew past ratchet ceiling: ${relPath} (${lines} lines > baseline ${recorded}). Extract logic instead of growing this file.`,
        );
      } else if (lines < recorded) {
        shrinkCandidates.push(`fileLines:${relPath} (${recorded} -> ${lines})`);
      }
    } else if (recorded !== undefined) {
      shrinkCandidates.push(`fileLines:${relPath} (${recorded} -> ${lines}, can be removed)`);
    }
  }
  for (const [relPath, recorded] of Object.entries(baseline.fileLines)) {
    if (!seenSourceFiles.has(relPath)) {
      shrinkCandidates.push(`fileLines:${relPath} (${recorded} -> missing, can be removed)`);
    }
  }

  // 2 & 3. Frontend design-system hex color & whole-store Zustand selector ratchets.
  const frontendFiles = walkSourceFiles(rootDir, [FRONTEND_SRC_ROOT], FRONTEND_SOURCE_EXT_RE);
  const seenHexFiles = new Set();
  const seenStoreFiles = new Set();
  let hexFilesChecked = 0;
  let storeFilesChecked = 0;

  for (const absFile of frontendFiles) {
    const relPath = toPosix(path.relative(rootDir, absFile));
    const source = fs.readFileSync(absFile, 'utf8');

    if (!isAllowlisted(relPath, baseline.hexColorAllowlist)) {
      seenHexFiles.add(relPath);
      hexFilesChecked += 1;
      const hexHits = findHexColorsInSource(source);
      const recordedHex = baseline.hexColorRatchet[relPath];
      if (hexHits.length > 0) {
        const first = hexHits[0];
        if (recordedHex === undefined) {
          errors.push(
            `[hex-color] Hardcoded hex color outside allowlist: ${relPath} (${hexHits.length} hit(s), first at L${first.line}: ${first.match}). Use semantic tokens from docs/STYLEGUIDE.md.`,
          );
        } else if (hexHits.length > recordedHex) {
          errors.push(
            `[hex-color] Hardcoded hex color count grew: ${relPath} (${hexHits.length} > baseline ${recordedHex}, e.g. L${first.line}: ${first.match}).`,
          );
        } else if (hexHits.length < recordedHex) {
          shrinkCandidates.push(`hexColorRatchet:${relPath} (${recordedHex} -> ${hexHits.length})`);
        }
      } else if (recordedHex !== undefined && recordedHex > 0) {
        shrinkCandidates.push(`hexColorRatchet:${relPath} (${recordedHex} -> 0, can be removed)`);
      }
    }

    seenStoreFiles.add(relPath);
    storeFilesChecked += 1;
    const storeHits = findWholeStoreSelectorsInSource(source);
    const recordedStore = baseline.wholeStoreSelectorRatchet[relPath];
    if (storeHits.length > 0) {
      const first = storeHits[0];
      if (recordedStore === undefined) {
        errors.push(
          `[zustand-selector] Whole-store Zustand subscription without selector: ${relPath} (${storeHits.length} hit(s), first at L${first.line}: ${first.match}). Pass a selector: useXxxStore((s) => s.field).`,
        );
      } else if (storeHits.length > recordedStore) {
        errors.push(
          `[zustand-selector] Whole-store Zustand subscription count grew: ${relPath} (${storeHits.length} > baseline ${recordedStore}, e.g. L${first.line}: ${first.match}).`,
        );
      } else if (storeHits.length < recordedStore) {
        shrinkCandidates.push(
          `wholeStoreSelectorRatchet:${relPath} (${recordedStore} -> ${storeHits.length})`,
        );
      }
    } else if (recordedStore !== undefined && recordedStore > 0) {
      shrinkCandidates.push(
        `wholeStoreSelectorRatchet:${relPath} (${recordedStore} -> 0, can be removed)`,
      );
    }
  }
  for (const [relPath, recorded] of Object.entries(baseline.hexColorRatchet)) {
    if (!seenHexFiles.has(relPath)) {
      shrinkCandidates.push(
        `hexColorRatchet:${relPath} (${recorded} -> missing/allowlisted, can be removed)`,
      );
    }
  }
  for (const [relPath, recorded] of Object.entries(baseline.wholeStoreSelectorRatchet)) {
    if (!seenStoreFiles.has(relPath)) {
      shrinkCandidates.push(
        `wholeStoreSelectorRatchet:${relPath} (${recorded} -> missing, can be removed)`,
      );
    }
  }

  return {
    ok: errors.length === 0,
    errors,
    shrinkCandidates,
    stats: {
      sourceFilesScanned: allSourceFiles.length,
      overCeilingFiles,
      hexFilesChecked,
      storeFilesChecked,
    },
  };
}

function parseArgs(argv) {
  const options = { root: REPO_ROOT, baseline: DEFAULT_BASELINE_PATH, base: null };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--root' || arg === '--baseline' || arg === '--base') {
      const value = argv[i + 1];
      if (!value || value.startsWith('--')) {
        throw new Error(`Missing value for ${arg}.`);
      }
      i += 1;
      if (arg === '--root') options.root = path.resolve(value);
      else if (arg === '--baseline') options.baseline = path.resolve(value);
      else options.base = value;
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  return options;
}

function main() {
  const options = parseArgs(process.argv.slice(2));
  const baseline = loadBaseline(options.baseline);
  const result = evaluateRatchets(options.root, baseline);
  const baseInfo = loadBaseBaseline({
    rootDir: options.root,
    baselinePath: options.baseline,
    explicitBase: options.base,
  });
  const monotonicityErrors = baseInfo.baseline ? compareBaselines(baseInfo.baseline, baseline) : [];
  const allErrors = [...monotonicityErrors, ...result.errors];

  if (allErrors.length > 0) {
    console.error(`Ratchet check FAILED (${allErrors.length} violation(s)):`);
    for (const err of allErrors) console.error(`  ${err}`);
    console.error(
      '\nFix the violation rather than raising scripts/ci/file-lines-ratchet.json; ratchets move downward only.',
    );
    process.exit(1);
  }

  console.log(
    `Ratchets OK: ${result.stats.sourceFilesScanned} TS/TSX files checked (${result.stats.overCeilingFiles} grandfathered >${baseline.maxFileLines} lines), ${result.stats.hexFilesChecked} frontend files checked for hex colors, ${result.stats.storeFilesChecked} checked for whole-store Zustand selectors.`,
  );
  if (result.shrinkCandidates.length > 0) {
    console.log(
      `Note: ${result.shrinkCandidates.length} ratchet ceiling(s) can be lowered in scripts/ci/file-lines-ratchet.json:`,
    );
    for (const candidate of result.shrinkCandidates) {
      console.log(`  - ${candidate}`);
    }
  }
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
  DEFAULT_MAX_FILE_LINES,
  parseArgs,
  countLines,
  findHexColorsInSource,
  findWholeStoreSelectorsInSource,
  parseBaselineData,
  loadBaseline,
  compareBaselines,
  resolveNativeRealpath,
  normalizePathForComparison,
  loadBaseBaseline,
  evaluateRatchets,
};
