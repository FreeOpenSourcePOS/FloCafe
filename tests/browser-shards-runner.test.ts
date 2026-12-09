import assert from 'node:assert/strict';
import path from 'node:path';

const rootDir = path.resolve(__dirname, '..');

process.env.PLAYWRIGHT_RESULTS_ROOT = 'test-results/parallel-x/shard-2';

const { buildShardEnv, resolveShardCount } = require(
  path.join(rootDir, 'scripts/run-browser-shards.cjs'),
) as {
  buildShardEnv: (
    baseEnv: NodeJS.ProcessEnv,
    shard: { ports: number[]; resultsRoot: string; index: number; total: number },
  ) => NodeJS.ProcessEnv;
  resolveShardCount: (value: string | undefined) => number;
};
const { buildRunPlan } = require(path.join(rootDir, 'scripts/ci/run-playwright-shard.cjs')) as {
  buildRunPlan: (input: {
    mode: string;
    selectedSpecs: string[];
    playwrightCli: string;
    index1: number;
    total: number;
  }) => Array<{ label: string; args: string[] }>;
};

assert.equal(resolveShardCount(undefined), 3);
assert.equal(resolveShardCount(''), 3);
assert.equal(resolveShardCount('5'), 5);
for (const invalid of ['0', '-1', '2.5', 'abc']) {
  assert.throws(() => resolveShardCount(invalid), /FLO_BROWSER_SHARDS/, `rejects ${invalid}`);
}

const first = buildShardEnv(
  { KEEP: 'yes' },
  { ports: [4001, 4002, 4003], resultsRoot: 'r/shard-1', index: 1, total: 3 },
);
const second = buildShardEnv(
  { KEEP: 'yes' },
  { ports: [4011, 4012, 4013], resultsRoot: 'r/shard-2', index: 2, total: 3 },
);
assert.equal(first.KEEP, 'yes');
assert.equal(first.SHARD_TOTAL, '3');
assert.equal(first.SHARD_INDEX, '1');
assert.equal(first.E2E_BASE_URL, 'http://127.0.0.1:4001');
assert.equal(first.E2E_KDS_BASE_URL, 'http://127.0.0.1:4002');
assert.equal(first.E2E_SERVER_APP_BASE_URL, 'http://127.0.0.1:4003');
assert.notEqual(first.PLAYWRIGHT_RESULTS_ROOT, second.PLAYWRIGHT_RESULTS_ROOT);
assert.notEqual(first.E2E_BASE_URL, second.E2E_BASE_URL);

const plan = buildRunPlan({
  mode: 'all',
  selectedSpecs: ['e2e/auth.spec.ts'],
  playwrightCli: '',
  index1: 1,
  total: 1,
});
const standard = plan.find((run) => run.label === 'standard');
assert.ok(standard, 'standard stage is planned');
assert.ok(
  standard.args.includes('--output=test-results/parallel-x/shard-2/standard'),
  'PLAYWRIGHT_RESULTS_ROOT redirects the Playwright output folder',
);

console.log('✓ parallel browser shard runner configuration verified');
