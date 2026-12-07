#!/usr/bin/env node
// Source-budget and structural ratchets for FloCafe.
//
// Enforces downward-only ceilings recorded in scripts/ci/file-lines-ratchet.json:
//   1. No new TS/TSX source file may exceed 1,000 lines, and existing >1,000-line
//      files cannot grow past their recorded ceiling.
//   2. No new hardcoded CSS hex colors in frontend/src outside the explicit palette
//      allowlist (AccentTheme, theme-palette, print renderers) and recorded baseline.
//   3. No new whole-store Zustand subscriptions (`useXxxStore()` without selector)
//      in frontend/src beyond the recorded baseline.
//
// Usage: node scripts/ci/check-ratchets.cjs [--root <dir>] [--baseline <file>]
'use strict';

const fs = require('node:fs');
const path = require('node:path');

const REPO_ROOT = path.resolve(__dirname, '..', '..');
const DEFAULT_BASELINE_PATH = path.join(__dirname, 'file-lines-ratchet.json');
const DEFAULT_MAX_FILE_LINES = 1000;

const IGNORED_DIRS = new Set(['node_modules', 'dist', '.next', 'out', '.git']);
const LINE_BUDGET_ROOTS = ['main', 'shared', 'frontend/src'];
const FRONTEND_SRC_ROOT = 'frontend/src';

const EXACT_QUOTED_HEX_RE =
  /(['"`])#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})\1/g;
const TAILWIND_HEX_RE =
  /\b(?:bg|text|border|ring|fill|stroke|from|via|to|outline|accent|caret|decoration|divide|placeholder|shadow)-\[#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})(?:\/[0-9.]+)?\]/g;
const CSS_PROP_HEX_RE =
  /(?:(?:color|background(?:-color)?|border(?:-[a-z]+)?|outline|fill|stroke|box-shadow)\s*:|var\([^)]*,)\s*[^;'"`]*#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})\b/gi;
const WHOLE_STORE_SELECTOR_RE = /\buse[A-Z][A-Za-z0-9]*Store\(\s*\)/g;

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

function walkSourceFiles(rootDir, relRoots) {
  const out = [];
  function walk(absDir) {
    if (!fs.existsSync(absDir)) return;
    for (const entry of fs.readdirSync(absDir, { withFileTypes: true })) {
      if (entry.isDirectory()) {
        if (IGNORED_DIRS.has(entry.name)) continue;
        walk(path.join(absDir, entry.name));
      } else if (
        entry.isFile() &&
        /\.(ts|tsx)$/.test(entry.name) &&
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
  const cleaned = stripBlockComments(source);
  const lines = cleaned.split(/\r?\n/);
  const hits = [];
  lines.forEach((rawLine, index) => {
    const line = stripLineComment(rawLine);
    WHOLE_STORE_SELECTOR_RE.lastIndex = 0;
    let match;
    while ((match = WHOLE_STORE_SELECTOR_RE.exec(line)) !== null) {
      hits.push({ line: index + 1, match: match[0] });
    }
  });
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

function loadBaseline(baselinePath) {
  const raw = fs.readFileSync(baselinePath, 'utf8');
  const data = JSON.parse(raw);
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

function evaluateRatchets(rootDir, baseline) {
  const errors = [];
  const shrinkCandidates = [];

  // 1. Source file line-count ratchet across main/, shared/, frontend/src/.
  const allSourceFiles = walkSourceFiles(rootDir, LINE_BUDGET_ROOTS);
  let overCeilingFiles = 0;
  for (const absFile of allSourceFiles) {
    const relPath = toPosix(path.relative(rootDir, absFile));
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

  // 2 & 3. Frontend design-system hex color & whole-store Zustand selector ratchets.
  const frontendFiles = walkSourceFiles(rootDir, [FRONTEND_SRC_ROOT]);
  let hexFilesChecked = 0;
  let storeFilesChecked = 0;

  for (const absFile of frontendFiles) {
    const relPath = toPosix(path.relative(rootDir, absFile));
    const source = fs.readFileSync(absFile, 'utf8');

    if (!isAllowlisted(relPath, baseline.hexColorAllowlist)) {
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
  const options = { root: REPO_ROOT, baseline: DEFAULT_BASELINE_PATH };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--root') {
      options.root = path.resolve(argv[++i] || '');
    } else if (arg === '--baseline') {
      options.baseline = path.resolve(argv[++i] || '');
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

  if (!result.ok) {
    console.error(`Ratchet check FAILED (${result.errors.length} violation(s)):`);
    for (const err of result.errors) console.error(`  ${err}`);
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
      `Note: ${result.shrinkCandidates.length} ratchet ceiling(s) can be lowered in scripts/ci/file-lines-ratchet.json.`,
    );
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
  countLines,
  findHexColorsInSource,
  findWholeStoreSelectorsInSource,
  loadBaseline,
  evaluateRatchets,
};
