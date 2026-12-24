import assert from 'node:assert/strict';

const { validate, pullRequestErrors, stamp } = require('../scripts/ci/check-knowledge.cjs') as {
  validate: (data: unknown, codeExists: (file: string) => boolean) => string[];
  pullRequestErrors: (input: Record<string, unknown>) => string[];
  stamp: (text: string, version: string, today: string) => string;
};

const REPO = 'https://github.com/FreeOpenSourcePOS/FloCafe/';
const feature = {
  id: 'kds',
  title: 'Kitchen display',
  status: 'shipped',
  summary: 'Shows tickets.',
  code: ['main/kds-server.ts'],
  links: [`${REPO}pull/1`],
};
const planned = {
  id: 'kiosk',
  title: 'Kiosk',
  status: 'planned',
  summary: 'Not built yet.',
  links: [`${REPO}issues/367`],
};
const fix = {
  id: 'logo',
  title: 'Logo missing',
  summary: 'It was dropped.',
  version: 'unreleased',
  code: ['main/printers'],
  links: [`${REPO}pull/2`],
};
const file = (change: Record<string, unknown> = {}) => ({
  schema: 1,
  updated: '2026-12-24',
  features: [feature, planned],
  fixes: [fix],
  known_issues: [],
  ...change,
});
const exists = () => true;

assert.deepEqual(validate(file(), exists), []);

const bad: Array<[string, Record<string, unknown>, RegExp]> = [
  ['a feature without code', { features: [{ ...feature, code: undefined }] }, /name the files/],
  [
    'a planned feature without an issue',
    { features: [{ ...planned, links: [`${REPO}pull/3`] }] },
    /link its issue/,
  ],
  [
    'a planned feature with a version',
    { features: [{ ...planned, version: '3.19.5' }] },
    /no "code" or "version"/,
  ],
  ['a fix without a version', { fixes: [{ ...fix, version: undefined }] }, /"version" is required/],
  ['a beta version', { fixes: [{ ...fix, version: '4.0.0-beta.1' }] }, /must be a release/],
  [
    'a link elsewhere',
    { fixes: [{ ...fix, links: ['https://example.com/'] }] },
    /at least one link/,
  ],
  ['a repeated id', { fixes: [fix, fix] }, /used twice/],
  ['a long summary', { fixes: [{ ...fix, summary: 'x'.repeat(241) }] }, /1 to 240/],
  ['an unknown field', { fixes: [{ ...fix, note: 'x' }] }, /unknown field note/],
  ['a missing section', { known_issues: undefined }, /must be a list/],
];
for (const [name, change, message] of bad) {
  assert.match(validate(file(change), exists).join('\n'), message, name);
}
assert.match(validate(file(), () => false).join('\n'), /does not exist/);

const pull = (title: string, change: Record<string, unknown> = {}) =>
  pullRequestErrors({
    title,
    base: file(),
    data: file(),
    baseVersion: '3.19.5',
    version: '3.19.5',
    ...change,
  });
for (const title of ['feat: x', 'fix(print): x', 'feat(api)!: x', 'Fix: x']) {
  assert.equal(pull(title).length, 1, title);
}
for (const title of ['docs: x', 'test: x', 'chore(release): prepare 3.20.0', 'fixture: x', '']) {
  assert.deepEqual(pull(title), [], title);
}
assert.equal(
  pull('fix: x', { data: file({ updated: '2026-12-25' }) }).length,
  1,
  'a new date is not an update',
);
assert.deepEqual(pull('fix: x', { data: file({ fixes: [] }) }), []);
assert.deepEqual(pull('feat: x', { base: null }), [], 'the pull request that adds the file');

assert.match(
  pull('chore: x', { version: '3.20.0' }).join(),
  /still say "unreleased": fixes\[logo\]/,
);
assert.deepEqual(pull('chore: x', { version: '3.20.0-beta.1' }), [], 'a beta keeps "unreleased"');
const released = JSON.parse(stamp(JSON.stringify(file()), '3.20.0', '2026-12-30'));
assert.deepEqual(pull('chore: x', { version: '3.20.0', data: released }), []);
assert.equal(released.fixes[0].version, '3.20.0');
assert.equal(released.updated, '2026-12-30');
assert.equal(released.features[0].version, undefined);
assert.throws(() => stamp('{}', '3.20.0-beta.1', '2026-12-30'), /not a stable release/);

// A released entry must carry the version it ships in, not another valid one.
const wrong = file({ fixes: [{ ...fix, version: '3.19.5' }] });
assert.match(
  pull('chore: x', { version: '3.20.0', data: wrong }).join(),
  /ship in 3\.20\.0 but say something else: fixes\[logo\]/,
);

// A feature that is new to the file, or no longer just planned, says which version has it.
const added = (entry: object) => ({ data: file({ features: [feature, planned, entry] }) });
assert.match(
  pull('feat: x', added({ ...feature, id: 'new' })).join(),
  /features\[new\].*"version"/,
);
assert.deepEqual(pull('feat: x', added({ ...feature, id: 'new', version: 'unreleased' })), []);
assert.deepEqual(pull('docs: x', added({ ...feature, id: 'old', version: '3.17.0' })), []);
assert.deepEqual(pull('feat: x', added({ ...planned, id: 'idea' })), []);
const built = file({ features: [feature, { ...feature, id: 'kiosk' }] });
assert.match(pull('feat: x', { data: built }).join(), /features\[kiosk\].*"version"/);

const spaced = '{"updated" : "2026-12-24", "fixes": [{"version" : "unreleased"}]}';
assert.equal(JSON.parse(stamp(spaced, '3.20.0', '2026-12-30')).fixes[0].version, '3.20.0');

console.log('community knowledge checks passed');
