/**
 * Roadmap backend: routes, signed calls to a stand-in FloAdmin, caching and fallbacks.
 *
 * Usage: node tests/run-electron-node-test.cjs tests/roadmap.test.ts
 */
const Module = require('module');
const originalLoad = Module._load;
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const assert = require('node:assert/strict');
const testDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flo-roadmap-'));
Module._load = function (request: string, parent: unknown, isMain: boolean) {
  if (request === 'electron') {
    return {
      app: { isPackaged: true, getPath: () => testDir, getVersion: () => '3.19.0' },
      safeStorage: { isEncryptionAvailable: () => true },
    };
  }
  return originalLoad.apply(this, arguments as any);
};
delete process.env.FLO_MATRIX_OFFLINE;

const {
  initTestDb,
  createApp,
  startServer,
  seedOwnerUser,
  api,
  closeDatabase,
} = require('./helpers/test-setup');
const jwt = require('jsonwebtoken');
const { registerRoutes } = require('../main/routes/index');
const { getJWTSecret } = require('../main/routes/auth');
const { getSettingValue, upsertSettings, captureRestoreProtectedSettings } = require('../main/db');
const { verifySignedHeaders } = require('../main/services/cloud-signer');
const { sanitizeLogTail } = require('../main/lib/log-sanitizer');
const { notifyOfflineModeEnabled } = require('../main/services/offline-mode');
const roadmap = require('../main/services/roadmap');
const { nextSnapshot } = require('../scripts/update-roadmap-snapshot.cjs');

const API_KEY = 'floc_roadmap_test_key';
const ISSUE = 'https://github.com/FreeOpenSourcePOS/FloCafe/issues/363';

const item = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  title: `Feature ${id}`,
  summary: 'Summary',
  category: 'Payments',
  status: 'under_review',
  note: null,
  issue_number: 363,
  issue_url: ISSUE,
  can_vote: true,
  voted: false,
  store_count: 12,
  people_count: 31,
  ...extra,
});
const listBody = (items: unknown[] = [item('ft_1')]) => ({
  items,
  page: 1,
  per_page: 50,
  total: items.length,
  total_pages: 1,
  votes_count_from: '2027-01-08T09:30:00Z',
});

type Call = { method: string; url: string; body: string; signed: boolean };
type Reply = { status?: number; body?: unknown; headers?: Record<string, string> };

const calls: Call[] = [];
let respond: (call: Call) => Reply | Promise<Reply> = () => ({ body: listBody() });

const floadmin = http.createServer((req: any, res: any) => {
  let body = '';
  req.on('data', (chunk: Buffer) => (body += chunk));
  req.on('end', async () => {
    const check = verifySignedHeaders(
      req.headers,
      req.method,
      req.url,
      body,
      API_KEY,
      new Date().getTime(),
    );
    const call = { method: req.method, url: req.url, body, signed: check.ok };
    calls.push(call);
    const reply = await respond(call);
    res.writeHead(reply.status ?? 200, {
      'Content-Type': 'application/json',
      Connection: 'close',
      ...reply.headers,
    });
    res.end(typeof reply.body === 'string' ? reply.body : JSON.stringify(reply.body ?? {}));
  });
});

const reset = () => {
  roadmap.clearRoadmapCache();
  calls.length = 0;
  respond = () => ({ body: listBody() });
};

const cloudOnSettings = {
  cloud_registration_status: 'registered',
  cloud_api_key: API_KEY,
  cloud_pos_hash: 'pos_roadmap_test',
  cloud_services_disabled_by_user: 'false',
  cloud_deletion_status: '',
  offline_mode: 'false',
};

async function main() {
  await new Promise<void>((resolve) => floadmin.listen(0, '127.0.0.1', resolve));
  const floadminUrl = `http://127.0.0.1:${floadmin.address().port}`;
  process.env.FLO_ROADMAP_BASE_URL = floadminUrl;

  const db = initTestDb();
  const owner = seedOwnerUser(db);
  db.prepare(
    `INSERT INTO users (id, name, email, password, role, is_active, created_at, updated_at)
     VALUES ('chef-roadmap', 'Chef Name', 'chef@test.local', 'x', 'chef', 1, datetime('now'), datetime('now'))`,
  ).run();
  const token = (userId: string, role: string) => ({
    Authorization: `Bearer ${jwt.sign({ userId, role }, getJWTSecret(), { expiresIn: '1d' })}`,
  });
  const ownerAuth = token(owner.userId, 'owner');
  const chefAuth = token('chef-roadmap', 'chef');
  upsertSettings(cloudOnSettings);

  const app = createApp({});
  registerRoutes(app);
  const { baseUrl, server } = await startServer(app);

  const list = (query = '', headers = ownerAuth) =>
    api(baseUrl, `/api/roadmap${query}`, { headers });
  const vote = (id: string, body: unknown, headers = ownerAuth) =>
    api(baseUrl, `/api/roadmap/${id}/vote`, { method: 'PUT', headers, body });

  console.log('1. Signed list, opaque staff ID, any role');
  assert.equal((await api(baseUrl, '/api/roadmap')).status, 401);
  reset();
  let res = await list('?q=gift%20cards&page=2');
  assert.equal(res.status, 200);
  assert.equal(res.data.access, 'open');
  assert.equal(res.data.votes_count_from, '2027-01-08T09:30:00Z');
  assert.equal(calls[0].signed, true, 'the signature covers the query string');
  const sent = new URL(calls[0].url, floadminUrl);
  assert.equal(sent.pathname, '/api/pos/roadmap');
  assert.equal(sent.searchParams.get('q'), 'gift cards');
  assert.equal(sent.searchParams.get('page'), '2');
  assert.equal(sent.searchParams.get('group'), 'vote');
  const ownerStaffId = sent.searchParams.get('staff_id')!;
  assert.match(ownerStaffId, /^[0-9a-f]{64}$/);
  assert.equal(ownerStaffId, roadmap.roadmapStaffId(owner.userId), 'stable for one person');
  assert.notEqual(ownerStaffId, roadmap.roadmapStaffId('chef-roadmap'), 'differs between people');
  for (const private_ of [owner.userId, 'owner@test.local', 'Test Owner']) {
    assert.ok(!calls[0].url.includes(private_) && !calls[0].url.includes(encodeURI(private_)));
  }
  assert.equal((await list('', chefAuth)).status, 200, 'a chef can read');
  for (const bad of ['?group=all', '?page=0', '?page=x', `?q=${'a'.repeat(101)}`, '?q=a&q=b']) {
    res = await list(bad);
    assert.equal(res.status, 400, bad);
    assert.equal(res.data.code, 'invalid_request', bad);
  }

  console.log('2. Cache, and a fresh read after a vote');
  reset();
  await list();
  await list();
  assert.equal(calls.length, 1, 'served from memory');
  await list('', chefAuth);
  assert.equal(calls.length, 2, 'each person has their own copy');
  respond = (call) =>
    call.method === 'PUT'
      ? { body: { id: 'ft_1', voted: true, store_count: 13, people_count: 32 } }
      : { body: listBody([item('ft_1', { voted: true, store_count: 13 })]) };
  res = await vote('ft_1', { voted: true, staff_id: 'f'.repeat(64), user_id: 'someone' });
  assert.equal(res.status, 200);
  assert.deepEqual(res.data, { id: 'ft_1', voted: true, store_count: 13 });
  const put = calls[2];
  assert.equal(put.signed, true);
  assert.equal(put.url, '/api/pos/roadmap/ft_1/vote');
  assert.deepEqual(JSON.parse(put.body), { staff_id: ownerStaffId, voted: true });
  res = await list();
  assert.equal(calls.length, 4, 'read again after the vote');
  assert.equal(res.data.items[0].voted, true);
  await list('', chefAuth);
  assert.equal(calls.length, 5, 'nobody keeps a stale count');

  console.log('3. A read in flight while a vote lands is not cached');
  reset();
  let release = () => {};
  let arrived = () => {};
  const inFlight = new Promise<void>((resolve) => (arrived = resolve));
  respond = async (call) => {
    if (call.method === 'PUT') return { body: { id: 'ft_1', voted: true, store_count: 13 } };
    arrived();
    await new Promise<void>((resolve) => (release = resolve));
    return { body: listBody() };
  };
  const slow = list();
  await inFlight;
  assert.equal((await vote('ft_1', { voted: true })).status, 200);
  release();
  await slow;
  respond = () => ({ body: listBody([item('ft_1', { voted: true, store_count: 13 })]) });
  res = await list();
  assert.equal(res.data.items[0].store_count, 13, 'the stale reply was not kept');

  console.log('4. Unreachable: last known list, even expired, else the bundled one');
  reset();
  await list();
  const realNow = Date.now;
  Date.now = () => realNow() + 2 * 60 * 60_000;
  try {
    for (const failure of [500, 401, 429]) {
      respond = () => ({ status: failure, body: { error: 'no' } });
      res = await list();
      assert.equal(res.data.access, 'unreachable', String(failure));
      assert.equal(res.data.items[0].id, 'ft_1');
      assert.equal(res.data.items[0].can_vote, false);
    }
  } finally {
    Date.now = realNow;
  }
  assert.equal(calls.length, 4, 'an expired copy is asked for again');
  res = await list('?group=shipped');
  assert.deepEqual([res.status, res.data.access, res.data.items], [200, 'unreachable', []]);
  process.env.FLO_ROADMAP_BASE_URL = 'http://127.0.0.1:1';
  res = await list('?group=planned');
  assert.deepEqual([res.status, res.data.access], [200, 'unreachable'], 'network failure');
  process.env.FLO_ROADMAP_BASE_URL = floadminUrl;

  console.log('5. Cloud off and Offline mode send nothing');
  for (const [settings, access] of [
    [{ cloud_services_disabled_by_user: 'true' }, 'cloud_off'],
    [{ cloud_registration_status: 'unregistered' }, 'cloud_off'],
    [{ offline_mode: 'true' }, 'offline'],
  ] as const) {
    reset();
    await list();
    calls.length = 0;
    upsertSettings(settings);
    res = await list();
    assert.equal(res.data.access, access);
    assert.equal(res.data.items[0].can_vote, false, 'the last known copy is locked');
    res = await list('?q=unseen');
    assert.deepEqual([res.data.access, res.data.items], [access, []]);
    res = await vote('ft_1', { voted: true });
    assert.deepEqual([res.status, res.data.code], [409, access]);
    assert.equal(calls.length, 0, `${access} makes no request`);
    upsertSettings(cloudOnSettings);
  }
  reset();
  respond = async () => {
    upsertSettings({ offline_mode: 'true' });
    notifyOfflineModeEnabled();
    await new Promise((resolve) => setTimeout(resolve, 200));
    return { body: listBody() };
  };
  res = await list();
  assert.equal(res.data.access, 'offline', 'Offline mode aborts a call in flight');
  upsertSettings(cloudOnSettings);

  console.log('6. Vote errors');
  const failures: [number, unknown, number, string][] = [
    [404, { code: 'feature_not_found' }, 404, 'feature_not_found'],
    [404, { code: 'store_not_found' }, 502, 'unreachable'],
    [409, { code: 'voting_closed' }, 409, 'voting_closed'],
    [409, { code: 'vote_limit_reached' }, 409, 'vote_limit_reached'],
    [429, { code: 'rate_limited' }, 429, 'rate_limited'],
    [401, { error: 'bad signature' }, 502, 'unreachable'],
    [500, 'oops', 502, 'unreachable'],
    [200, { id: 'other', voted: true, store_count: 1 }, 502, 'unreachable'],
  ];
  for (const [status, body, expected, code] of failures) {
    reset();
    await list();
    respond = (call) =>
      call.method === 'PUT'
        ? { status, body, headers: status === 429 ? { 'Retry-After': '42' } : {} }
        : { body: listBody() };
    const raw = await fetch(`${baseUrl}/api/roadmap/ft_1/vote`, {
      method: 'PUT',
      headers: { ...ownerAuth, 'Content-Type': 'application/json' },
      body: JSON.stringify({ voted: true }),
    });
    const data = (await raw.json()) as { error: string; code: string };
    assert.deepEqual([raw.status, data.code], [expected, code], `${status} ${code}`);
    assert.ok(data.error);
    assert.equal(raw.headers.get('retry-after'), status === 429 ? '42' : null);
    if (code === 'feature_not_found' || code === 'voting_closed') {
      calls.length = 0;
      await list();
      assert.equal(calls.length, 1, `${code} drops the cache`);
    }
  }
  reset();
  for (const [id, body] of [
    ['ft_1', { voted: 'yes' }],
    ['ft_1', {}],
    ['bad.id', { voted: true }],
    ['a'.repeat(33), { voted: true }],
  ] as const) {
    res = await vote(id, body);
    assert.deepEqual([res.status, res.data.code], [400, 'invalid_request'], id);
  }
  assert.equal(calls.length, 0);

  console.log('7. Server data is not trusted');
  reset();
  respond = () => ({
    body: listBody([
      item('ft_ok', { issue_url: 'https://evil.example/issues/1', extra: 'dropped' }),
      item('bad id'),
      item('ft_2', { title: 5 }),
      item('ft_3', { status: 'unknown' }),
      item('ft_4', { store_count: -1 }),
      item('ft_5', { can_vote: 'yes' }),
      null,
    ]),
  });
  res = await list();
  assert.deepEqual(
    res.data.items.map((entry: any) => entry.id),
    ['ft_ok'],
  );
  assert.equal(res.data.items[0].issue_url, null);
  assert.ok(!('extra' in res.data.items[0]) && !('people_count' in res.data.items[0]));
  for (const body of ['not json', { items: 'none' }, 'x'.repeat(600 * 1024)]) {
    reset();
    respond = () => ({ body });
    res = await list();
    assert.deepEqual([res.status, res.data.access], [200, 'unreachable']);
  }

  console.log('8. The staff secret stays secret');
  const secret = getSettingValue('roadmap_staff_secret');
  assert.match(secret, /^[0-9a-f]{64}$/);
  res = await api(baseUrl, '/api/settings', { headers: ownerAuth });
  assert.equal(res.data.settings.roadmap_staff_secret, `****${secret.slice(-4)}`);
  res = await api(baseUrl, '/api/settings/roadmap_staff_secret', { headers: ownerAuth });
  assert.equal(res.status, 403);
  for (const route of ['/api/settings/roadmap_staff_secret', '/api/settings']) {
    // A route that does not exist answers with a non-JSON 404, so no JSON helper here.
    await fetch(`${baseUrl}${route}`, {
      method: 'PUT',
      headers: { ...ownerAuth, 'Content-Type': 'application/json' },
      body: JSON.stringify({ value: 'overwritten', roadmap_staff_secret: 'overwritten' }),
    });
    assert.equal(getSettingValue('roadmap_staff_secret'), secret, route);
  }
  res = await api(baseUrl, '/api/db/export', { headers: ownerAuth });
  const exported = res.data.data.settings.find((row: any) => row.key === 'roadmap_staff_secret');
  assert.equal(exported.value, '[REDACTED]');
  assert.ok(!sanitizeLogTail(`roadmap_staff_secret=${secret}`).includes(secret));
  assert.ok(
    !captureRestoreProtectedSettings(db).some((s: any) => s.key === 'roadmap_staff_secret'),
    'a restored backup keeps its own secret',
  );

  console.log('9. Bundled list and the snapshot script');
  const many = Array.from({ length: 60 }, (_, i) => item(`ft_${i}`));
  const items = [
    ...many,
    item('ft_planned', { status: 'in_progress', title: 'Gift cards' }),
    { id: 'broken' },
  ];
  let page = roadmap.bundledRoadmapPage({ group: 'vote', q: '', page: 2 }, 'cloud_off', items);
  assert.deepEqual([page.items.length, page.total, page.total_pages], [10, 60, 2]);
  assert.deepEqual(
    [page.items[0].id, page.items[0].voted, page.items[0].can_vote, page.items[0].store_count],
    ['ft_50', false, false, null],
  );
  page = roadmap.bundledRoadmapPage({ group: 'planned', q: 'GIFT', page: 1 }, 'offline', items);
  assert.deepEqual(
    page.items.map((entry: any) => entry.id),
    ['ft_planned'],
  );
  const filled = { items: [item('ft_old')] };
  assert.throws(() => nextSnapshot({ items: [] }, filled), /empty/);
  assert.throws(() => nextSnapshot({ items: [{ id: 'x' }] }, filled), /malformed/);
  assert.throws(() => nextSnapshot({}, { items: [] }), /malformed/);
  assert.deepEqual(Object.keys(JSON.parse(nextSnapshot(filled, filled)).items[0]), [
    'id',
    'title',
    'summary',
    'category',
    'status',
    'note',
    'issue_number',
    'issue_url',
  ]);

  console.log('All roadmap tests passed');
  floadmin.close();
  server.close();
  closeDatabase();
  fs.rmSync(testDir, { recursive: true, force: true });
}

main().then(
  () => process.exit(0),
  (error) => {
    console.error(error);
    process.exit(1);
  },
);
