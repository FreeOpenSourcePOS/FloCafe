#!/usr/bin/env node
// Checks developer documentation for broken relative links, index gaps, AGENTS.md
// byte budgets, and development-process material that docs/ is not meant to preserve.
// Zero dependencies: Node built-ins only, matching scripts/ci house style.
'use strict';

const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..', '..');
const ROOT_AGENTS_MAX_BYTES = 12 * 1024;
const AREA_AGENTS_MAX_BYTES = 6 * 1024;

// Skipped everywhere: generated trees, vendored output, and machine-owned
// changelogs whose links are not authored by hand.
const IGNORED_DIRS = new Set([
  'node_modules',
  'dist',
  'out',
  'specs',
  'release',
  'mas-build-output',
  'backups',
  'brain',
  'code-review',
  'whatsapp-auth',
  'vuln',
  'xcode',
  'test-results',
  'playwright-report',
]);
const IGNORED_REL_DIRS = new Set(['docs/superpowers']);
const IGNORED_ROOT_MD = new Set(['CHANGELOG.md']);

// Policy patterns that only development-process material matches. Anything
// listed in a file's `docs:policy-allow` front-matter list is exempt.
const POLICY_RULES = [
  {
    id: 'phase-numbering',
    pattern: /\bPhase\s+\d+\b/,
    allow: ['decisions/', 'maintainers/', 'guides/'],
  },
  {
    id: 'implementation-plan',
    pattern: /\b(implementation (plan|sequence)|order of work|rolling out in)\b/i,
    allow: [],
  },
  {
    id: 'research-record',
    pattern: /\b(research report|this (study|doc) (compares|evaluated)|vendor research study)\b/i,
    allow: [],
  },
  {
    id: 'handoff',
    pattern: /\bhand-?off\b/i,
    allow: ['maintainers/'],
  },
  {
    id: 'challenge-review',
    pattern: /\bchallenge review\b/i,
    allow: [],
  },
  {
    id: 'branch-name',
    // Lookbehind keeps URL paths (`.../docs/tutorials/...`) out; the lookahead
    // keeps repository paths (`docs/images/flo-cafe-pos.webp`) out.
    pattern: /(?<![/\w.-])\b(feat|fix|docs|refactor|chore|fm)\/[a-z0-9-]+(?![\w-]*[/.])/,
    allow: ['guides/adding-a-language.md', 'guides/adding-a-tax-pack.md'],
  },
  {
    id: 'workflow-run-link',
    pattern: /\/actions\/runs\/\d+/,
    allow: [],
  },
  {
    id: 'verification-transcript',
    pattern: /\bNOT-RUN\b|\bverdict:\s*(PASS|FAIL)\b/i,
    allow: ['maintainers/'],
  },
  {
    id: 'dated-status-banner',
    pattern: /^\*\*Status:/m,
    allow: ['decisions/'],
  },
  {
    id: 'issue-reference',
    pattern: /\b(issue|pull request|PR|epic)\s*#\d+|#\d{3}\b|owning issues\b/i,
    allow: [],
  },
];

// "Describe the present." Sentence-anchored past narration with nothing
// checkable next to it is the failure mode this migration removes. Anchoring
// keeps legitimate mid-sentence state descriptions ("a payload that no longer
// validates") out of the report.
const PRESENT_TENSE_RULE = {
  id: 'past-tense-without-verification',
  pattern: /(^|[.;!?]\s+)(previously|formerly|used to|no longer|now uses|now instead)\b/i,
};

function toPosix(p) {
  return p.split(path.sep).join('/');
}

function relFrom(rootDir, abs) {
  return toPosix(path.relative(rootDir, abs));
}

function shouldSkipDir(rootDir, absDir, name) {
  if (name.startsWith('.')) return true;
  if (IGNORED_DIRS.has(name)) return true;
  return IGNORED_REL_DIRS.has(relFrom(rootDir, absDir));
}

function listMarkdown(dir, rootDir = ROOT) {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const abs = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (shouldSkipDir(rootDir, abs, entry.name)) continue;
      out.push(...listMarkdown(abs, rootDir));
    } else if (entry.isFile() && entry.name.endsWith('.md')) {
      out.push(abs);
    }
  }
  return out;
}

function listAgentsFiles(rootDir = ROOT) {
  const out = [];
  function walk(dir) {
    if (!fs.existsSync(dir)) return;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const abs = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (shouldSkipDir(rootDir, abs, entry.name)) continue;
        walk(abs);
      } else if (entry.isFile() && entry.name === 'AGENTS.md') {
        out.push(abs);
      }
    }
  }
  walk(rootDir);
  out.sort();
  return out;
}

function docFiles(rootDir = ROOT) {
  return listMarkdown(path.join(rootDir, 'docs'), rootDir);
}

function rootFiles(rootDir = ROOT) {
  if (!fs.existsSync(rootDir)) return [];
  return fs
    .readdirSync(rootDir, { withFileTypes: true })
    .filter((e) => e.isFile() && e.name.endsWith('.md') && !IGNORED_ROOT_MD.has(e.name))
    .map((e) => path.join(rootDir, e.name));
}

// Link and policy scope. Index completeness reads docFiles() directly, since
// only docs/ owns the index.
function checkedFiles(rootDir = ROOT) {
  const extraDocRoots = [path.join(rootDir, 'frontend')];
  return [
    ...new Set([
      ...docFiles(rootDir),
      ...rootFiles(rootDir),
      ...extraDocRoots.flatMap((dir) => listMarkdown(dir, rootDir)),
      ...listAgentsFiles(rootDir),
    ]),
  ];
}

// Strips fenced code blocks and inline code so policy rules read prose only.
function proseLines(file) {
  const raw = fs.readFileSync(file, 'utf8').split(/\r?\n/);
  const out = [];
  let fence = null;
  raw.forEach((line, i) => {
    const fenceMatch = /^\s*(```+|~~~+)/.exec(line);
    if (fenceMatch) {
      if (fence === null) fence = fenceMatch[1][0];
      else if (fenceMatch[1][0] === fence) fence = null;
      out.push({ line: i + 1, text: '' });
      return;
    }
    if (fence !== null) {
      out.push({ line: i + 1, text: '' });
      return;
    }
    out.push({ line: i + 1, text: line.replace(/`[^`]*`/g, '``') });
  });
  return out;
}

const LINK_RE = /\[[^\]]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g;
const HTML_ATTR_RE = /\b(href|src|srcset)\s*=\s*(?:"([^"]+)"|'([^']+)')/gi;
const ROOT_LOCALIZED_README_RE = /^README\..+\.md$/i;

function isExternal(target) {
  return /^(https?:|mailto:|tel:|data:|#|\/)/i.test(target);
}

function srcsetTargets(value) {
  const targets = [];
  let i = 0;
  while (i < value.length) {
    while (i < value.length && /[\s,]/.test(value[i])) i += 1;
    if (i >= value.length) break;
    const start = i;
    while (i < value.length && !/\s/.test(value[i])) i += 1;
    let url = value.slice(start, i);
    if (url.endsWith(',')) {
      url = url.replace(/,+$/, '');
    } else {
      while (i < value.length && value[i] !== ',') i += 1;
      if (i < value.length && value[i] === ',') i += 1;
    }
    if (url) targets.push(url);
  }
  return targets;
}

function checkLinks(rootDir = ROOT) {
  const errors = [];
  let checked = 0;

  function validateTarget(file, line, rawTarget) {
    let target = rawTarget.trim();
    if (target.startsWith('<') && target.endsWith('>')) target = target.slice(1, -1);
    if (!target || isExternal(target)) return;
    const bare = target.split('#')[0].split('?')[0];
    if (!bare) return;
    checked += 1;
    const resolved = path.resolve(path.dirname(file), bare);
    if (!fs.existsSync(resolved)) {
      errors.push(`${relFrom(rootDir, file)}:${line} -> ${target}`);
    }
  }

  for (const file of checkedFiles(rootDir)) {
    const proseText = proseLines(file)
      .map((entry) => entry.text)
      .join('\n');
    let match;
    LINK_RE.lastIndex = 0;
    while ((match = LINK_RE.exec(proseText)) !== null) {
      const line = proseText.slice(0, match.index).split('\n').length;
      validateTarget(file, line, match[1]);
    }
    HTML_ATTR_RE.lastIndex = 0;
    while ((match = HTML_ATTR_RE.exec(proseText)) !== null) {
      const line = proseText.slice(0, match.index).split('\n').length;
      const attr = match[1].toLowerCase();
      const value = (match[2] ?? match[3] ?? '').trim();
      const candidates = attr === 'srcset' ? srcsetTargets(value) : [value];
      for (const candidate of candidates) {
        validateTarget(file, line, candidate);
      }
    }
  }
  return { name: 'relative links', errors, detail: `${checked} checked` };
}

function indexTargets(indexText) {
  const targets = new Set();
  let match;
  LINK_RE.lastIndex = 0;
  while ((match = LINK_RE.exec(indexText)) !== null) {
    let target = match[1];
    if (target.startsWith('<') && target.endsWith('>')) target = target.slice(1, -1);
    if (isExternal(target)) continue;
    targets.add(target.split('#')[0]);
  }
  return targets;
}

function checkIndex(rootDir = ROOT) {
  const errors = [];
  const docsDir = path.join(rootDir, 'docs');
  const indexPath = path.join(docsDir, 'README.md');
  const files = docFiles(rootDir).filter((f) => f !== indexPath);
  if (!fs.existsSync(indexPath)) {
    return {
      name: 'index completeness',
      errors: ['docs/README.md is missing'],
      detail: `${files.length} pages`,
    };
  }
  const linked = indexTargets(fs.readFileSync(indexPath, 'utf8'));
  for (const file of files) {
    const target = toPosix(path.relative(docsDir, file));
    if (!linked.has(target)) errors.push(`${target} is not linked from docs/README.md`);
  }
  for (const target of linked) {
    if (!fs.existsSync(path.join(docsDir, target))) {
      errors.push(`docs/README.md links to ${target}, which does not exist`);
    }
  }
  for (const rootFile of rootFiles(rootDir)) {
    const name = path.basename(rootFile);
    if (ROOT_LOCALIZED_README_RE.test(name)) {
      errors.push(`${name} must live under docs/i18n/${name} rather than the repository root`);
    }
  }
  return {
    name: 'index completeness',
    errors,
    detail: `${files.length} pages, ${linked.size} index links`,
  };
}

function checkAgentsBudget(rootDir = ROOT) {
  const errors = [];
  const files = listAgentsFiles(rootDir);
  for (const file of files) {
    const relPath = relFrom(rootDir, file);
    const isRoot = relPath === 'AGENTS.md';
    const maxBytes = isRoot ? ROOT_AGENTS_MAX_BYTES : AREA_AGENTS_MAX_BYTES;
    const bytes = Buffer.byteLength(fs.readFileSync(file, 'utf8'), 'utf8');
    if (bytes > maxBytes) {
      const kind = isRoot ? 'root' : 'area';
      errors.push(
        `${relPath}: ${bytes} bytes exceeds ${maxBytes}-byte (${maxBytes / 1024} KB) ${kind} AGENTS.md budget`,
      );
    }
  }
  return { name: 'AGENTS.md budget', errors, detail: `${files.length} checked` };
}

// Front-matter escape hatch: a page that legitimately needs a pattern (an ADR
// citing the issue it supersedes, a guide showing a branch name) lists it as
//   <!-- docs:policy-allow: phase-numbering, dated-status-banner -->
function policyAllowList(file, prose, rootDir = ROOT) {
  const allow = new Set();
  for (const entry of prose) {
    const m = /<!--\s*docs:policy-allow:\s*([a-z-]+(?:\s*,\s*[a-z-]+)*)\s*-->/.exec(entry.raw);
    if (m) for (const id of m[1].split(',')) allow.add(id.trim());
  }
  const relPath = relFrom(rootDir, file);
  for (const rule of POLICY_RULES) {
    for (const prefix of rule.allow) {
      if (
        relPath === prefix ||
        relPath.startsWith(prefix) ||
        (prefix.includes('/') === false && relPath === prefix)
      ) {
        allow.add(rule.id);
      }
    }
  }
  return allow;
}

function checkPolicy(rootDir = ROOT) {
  const errors = [];
  const files = checkedFiles(rootDir);
  for (const file of files) {
    const relPath = relFrom(rootDir, file);
    const entries = proseLines(file);
    const allow = policyAllowList(
      file,
      entries.map((e) => ({ raw: e.text })),
      rootDir,
    );
    for (const rule of POLICY_RULES) {
      if (allow.has(rule.id)) continue;
      for (const entry of entries) {
        if (entry.text && rule.pattern.test(entry.text)) {
          errors.push(`${relPath}:${entry.line} ${rule.id}: ${entry.text.trim().slice(0, 120)}`);
        }
      }
    }
    if (!allow.has(PRESENT_TENSE_RULE.id)) {
      for (const entry of entries) {
        if (!entry.text || !PRESENT_TENSE_RULE.pattern.test(entry.text)) continue;
        if (entry.text.includes('`') && /`[^`]*`/.test(entry.text)) continue;
        errors.push(
          `${relPath}:${entry.line} ${PRESENT_TENSE_RULE.id}: ${entry.text.trim().slice(0, 120)}`,
        );
      }
    }
  }
  return { name: 'process-material policy', errors, detail: `${files.length} pages` };
}

const RUNNERS = {
  links: checkLinks,
  index: checkIndex,
  'agents-budget': checkAgentsBudget,
  policy: checkPolicy,
};

function parseCliArgs(argv) {
  let rootDir = ROOT;
  const selected = [];
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--root') {
      const value = argv[i + 1];
      if (!value || value.startsWith('--')) {
        throw new Error('Missing value for --root.');
      }
      i += 1;
      rootDir = path.resolve(value);
    } else if (arg === '--links') {
      selected.push('links');
    } else if (arg === '--index') {
      selected.push('index');
    } else if (arg === '--agents-budget') {
      selected.push('agents-budget');
    } else if (arg === '--policy') {
      selected.push('policy');
    } else {
      throw new Error(
        `Unknown argument: ${arg}. Usage: check-docs.cjs [--root <dir>] [--links] [--index] [--agents-budget] [--policy]`,
      );
    }
  }
  const checks = selected.length === 0 ? ['links', 'index', 'agents-budget', 'policy'] : selected;
  return { rootDir, checks };
}

function main() {
  const { rootDir, checks } = parseCliArgs(process.argv.slice(2));
  let failed = false;
  let warned = false;
  for (const name of checks) {
    const result = RUNNERS[name](rootDir);
    if (result.errors.length === 0) {
      console.log(`Docs ${result.name} OK: ${result.detail}.`);
      continue;
    }
    const header = `Docs ${result.name} FAILED (${result.errors.length}):`;
    // Policy output is a ratchet: it is reported but does not gate until the
    // corpus is clean. Link, index, and AGENTS.md budget output always gates.
    if (name === 'policy') {
      console.warn(`${header}`);
      for (const line of result.errors) console.warn(`  ${line}`);
      warned = true;
      continue;
    }
    console.error(`${header}`);
    for (const line of result.errors) console.error(`  ${line}`);
    console.error('\nFix the violations above rather than loosening the check.');
    failed = true;
  }

  if (failed) process.exit(1);
  if (warned) {
    console.log('\nPolicy findings above are warnings: they are reported, not gated.');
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
  ROOT_AGENTS_MAX_BYTES,
  AREA_AGENTS_MAX_BYTES,
  parseCliArgs,
  listAgentsFiles,
  checkLinks,
  checkIndex,
  checkAgentsBudget,
  checkPolicy,
};
