#!/usr/bin/env node
// Validates community/knowledge.json, which the community bot answers from. --base <ref> adds the
// pull request rules (title in PR_TITLE); --release puts the package version on unreleased entries.
'use strict';

const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const REPO_ROOT = path.resolve(__dirname, '..', '..');
const FILE = 'community/knowledge.json';
const REPO_URL = 'https://github.com/FreeOpenSourcePOS/FloCafe/';
const DOCS_URL = 'https://flopos.com/documentation/';
const STABLE_VERSION = /^\d+\.\d+\.\d+$/;
const USER_FACING_TITLE = /^(?:feat|fix)(?:\([^)]*\))?!?:/i;
const STATUSES = ['shipped', 'partial', 'planned'];
const FIELDS = {
  features: ['id', 'title', 'status', 'summary', 'version', 'keywords', 'code', 'links'],
  fixes: ['id', 'title', 'summary', 'version', 'code', 'links'],
  known_issues: ['id', 'title', 'summary', 'links'],
};
const LIMITS = { title: 80, summary: 240 };

const isText = (value, max) =>
  typeof value === 'string' && value.trim() === value && value.length > 0 && value.length <= max;
const isList = (value) =>
  Array.isArray(value) && value.length > 0 && value.every((v) => isText(v, 200));

/** Every problem with the file, as messages a contributor can act on. */
function validate(data, codeExists) {
  if (data?.schema !== 1) return ['"schema" must be 1'];
  const errors = [];
  if (!/^\d{4}-\d{2}-\d{2}$/.test(data.updated ?? '')) errors.push('"updated" must be YYYY-MM-DD');
  for (const [section, fields] of Object.entries(FIELDS)) {
    if (!Array.isArray(data[section])) {
      errors.push(`"${section}" must be a list`);
      continue;
    }
    const seen = new Set();
    for (const [index, entry] of data[section].entries()) {
      const at = `${section}[${entry?.id ?? index}]`;
      const extra = Object.keys(entry ?? {}).filter((key) => !fields.includes(key));
      if (extra.length) errors.push(`${at}: unknown field ${extra.join(', ')}`);
      if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(entry?.id ?? ''))
        errors.push(`${at}: "id" must be lower-case words joined by dashes`);
      if (seen.has(entry?.id)) errors.push(`${at}: "id" is used twice`);
      seen.add(entry?.id);
      for (const [field, max] of Object.entries(LIMITS)) {
        if (!isText(entry?.[field], max))
          errors.push(`${at}: "${field}" must be 1 to ${max} characters`);
      }
      const links = isList(entry?.links) ? entry.links : [];
      if (!links.length || !links.every((l) => l.startsWith(REPO_URL) || l.startsWith(DOCS_URL))) {
        errors.push(`${at}: "links" needs at least one link to this repository or ${DOCS_URL}`);
      }
      if (
        entry?.version !== undefined &&
        entry.version !== 'unreleased' &&
        !STABLE_VERSION.test(entry.version)
      ) {
        errors.push(`${at}: "version" must be a release such as 3.19.5, or "unreleased"`);
      }
      if (section === 'fixes' && entry?.version === undefined)
        errors.push(`${at}: "version" is required`);
      if (section === 'features' && !STATUSES.includes(entry?.status))
        errors.push(`${at}: "status" must be ${STATUSES.join(', ')}`);
      if (entry?.keywords !== undefined && !isList(entry.keywords))
        errors.push(`${at}: "keywords" must be a list of words`);
      if (section === 'known_issues') continue;
      if (entry?.status === 'planned') {
        if (!links.some((l) => l.startsWith(`${REPO_URL}issues/`)))
          errors.push(`${at}: a planned feature must link its issue`);
        if (entry.code !== undefined || entry.version !== undefined)
          errors.push(`${at}: a planned feature has no "code" or "version"`);
      } else if (!isList(entry?.code)) {
        errors.push(`${at}: "code" must name the files that prove it`);
      } else {
        for (const file of entry.code)
          if (!codeExists(file)) errors.push(`${at}: "${file}" does not exist`);
      }
    }
  }
  return errors;
}

const entriesOf = (data) =>
  JSON.stringify(Object.keys(FIELDS).map((section) => data?.[section] ?? []));
const unreleased = (data) =>
  ['features', 'fixes'].flatMap((section) =>
    data[section].filter((e) => e.version === 'unreleased').map((e) => `${section}[${e.id}]`),
  );

/** The rules that need the pull request: its title and the branch it merges into. */
function pullRequestErrors({ title, base, data, baseVersion, version }) {
  const errors = [];
  if (USER_FACING_TITLE.test(title) && entriesOf(base) === entriesOf(data)) {
    errors.push(
      `a feat: or fix: pull request must update ${FILE}. Add or edit the entry people would ask about, with "version": "unreleased". ` +
        'If users will not notice the change, use a title such as test:, ci:, refactor: or chore: and re-run this job.',
    );
  }
  const versions = (file) =>
    new Map(
      (file?.features ?? []).filter((e) => e.status !== 'planned').map((e) => [e.id, e.version]),
    );
  const before = versions(base);
  for (const [id, since] of versions(base && data)) {
    if (!before.has(id) && since === undefined) {
      errors.push(
        `features[${id}] is new here, so it needs a "version": "unreleased", or the release that has it`,
      );
    }
  }
  if (version !== baseVersion && STABLE_VERSION.test(version)) {
    const left = unreleased(data);
    if (left.length) {
      errors.push(
        `run "npm run knowledge:release": these entries ship in ${version} but still say "unreleased": ${left.join(', ')}`,
      );
    }
    const waiting = new Set(base ? unreleased(base) : []);
    const wrong = ['features', 'fixes'].flatMap((section) =>
      data[section]
        .filter(
          (e) => waiting.has(`${section}[${e.id}]`) && ![version, 'unreleased'].includes(e.version),
        )
        .map((e) => `${section}[${e.id}]`),
    );
    if (wrong.length) {
      errors.push(`these entries ship in ${version} but say something else: ${wrong.join(', ')}`);
    }
  }
  return errors;
}

/** Puts the release version into every unreleased entry, leaving the rest of the text alone. */
function stamp(text, version, today) {
  if (!STABLE_VERSION.test(version)) {
    throw new Error(`${version} is not a stable release, so entries stay "unreleased"`);
  }
  return text
    .replace(/("version"\s*:\s*)"unreleased"/g, `$1"${version}"`)
    .replace(/("updated"\s*:\s*)"[^"]*"/, `$1"${today}"`);
}

function main(args) {
  const file = path.join(REPO_ROOT, FILE);
  const text = fs.readFileSync(file, 'utf8');
  const data = JSON.parse(text);
  const { version } = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8'));
  if (args[0] === '--release') {
    const count = unreleased(data).length;
    fs.writeFileSync(file, stamp(text, version, new Date().toISOString().slice(0, 10)));
    console.log(`${count} entries now say ${version}`);
    return 0;
  }
  const errors = validate(
    data,
    (name) =>
      !path.isAbsolute(name) && !name.includes('..') && fs.existsSync(path.join(REPO_ROOT, name)),
  );
  if (args[0] === '--base' && errors.length === 0) {
    const show = (name) =>
      execFileSync('git', ['show', `${args[1]}:${name}`], {
        cwd: REPO_ROOT,
        encoding: 'utf8',
        maxBuffer: 1 << 26,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    const listed = execFileSync('git', ['ls-tree', '--name-only', args[1], FILE], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
    }).trim();
    errors.push(
      ...pullRequestErrors({
        title: process.env.PR_TITLE ?? '',
        base: listed ? JSON.parse(show(FILE)) : null,
        data,
        baseVersion: JSON.parse(show('package.json')).version,
        version,
      }),
    );
  }
  for (const error of errors)
    console.error(`${process.env.GITHUB_ACTIONS ? '::error::' : ''}${error}`);
  if (errors.length === 0) console.log(`${FILE} is valid`);
  return errors.length === 0 ? 0 : 1;
}

if (require.main === module) process.exit(main(process.argv.slice(2)));

module.exports = { validate, pullRequestErrors, stamp };
