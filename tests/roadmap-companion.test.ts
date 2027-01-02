/**
 * The KDS server and the Server App pass the roadmap to the main API as the signed-in person.
 *
 * Usage: node tests/run-electron-node-test.cjs tests/roadmap-companion.test.ts
 */
const Module = require('module');
const originalLoad = Module._load;
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const assert = require('node:assert/strict');
const testDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flo-roadmap-companion-'));
Module._load = function (request: string, parent: unknown, isMain: boolean) {
  if (request === 'electron') {
    return {
      app: { isPackaged: true, getPath: () => testDir, getVersion: () => 'test' },
      safeStorage: { isEncryptionAvailable: () => true },
      ipcMain: { on: () => {}, removeListener: () => {}, handle: () => {} },
      BrowserWindow: class {},
    };
  }
  return originalLoad.apply(this, arguments as any);
};
delete process.env.FLO_MATRIX_OFFLINE;

const { api } = require('./helpers/test-setup');

const feature = {
  id: 'ft_1',
  title: 'Gift cards',
  summary: 'Summary',
  category: 'Payments',
  status: 'under_review',
  note: null,
  issue_number: null,
  issue_url: null,
  can_vote: true,
  voted: false,
  store_count: 4,
};
const calls: { method: string; url: string; body: string }[] = [];
const floadmin = http.createServer((req: any, res: any) => {
  let body = '';
  req.on('data', (chunk: Buffer) => (body += chunk));
  req.on('end', () => {
    calls.push({ method: req.method, url: req.url, body });
    res.writeHead(200, { 'Content-Type': 'application/json', Connection: 'close' });
    res.end(
      JSON.stringify(
        req.method === 'PUT'
          ? { id: 'ft_1', voted: JSON.parse(body).voted, store_count: 5 }
          : { items: [feature], page: 2, total: 51, total_pages: 2, votes_count_from: null },
      ),
    );
  });
});

const listen = (server: any): Promise<number> =>
  new Promise((resolve) =>
    server.listen(0, '127.0.0.1', () => resolve((server.address() as { port: number }).port)),
  );
async function freePort(): Promise<string> {
  const probe = http.createServer();
  const port = await listen(probe);
  await new Promise((resolve) => probe.close(resolve));
  return String(port);
}

async function main() {
  process.env.FLO_ROADMAP_BASE_URL = `http://127.0.0.1:${await listen(floadmin)}`;
  process.env.PORT = await freePort();
  process.env.KDS_PORT = await freePort();
  process.env.SERVER_APP_PORT = await freePort();

  const jwt = require('jsonwebtoken');
  const { initDatabase, getDatabase, closeDatabase, upsertSettings } = require('../main/db');
  const { getJWTSecret } = require('../main/security/jwt-secret');
  const { roadmapStaffId } = require('../main/services/roadmap');
  const { startServer, stopServer } = require('../main/server');
  const { startKdsServer, stopKdsServer, getKdsPort } = require('../main/kds-server');
  const { startServerApp, stopServerApp, getServerAppPort } = require('../main/server-app');

  initDatabase();
  for (const role of ['chef', 'server']) {
    getDatabase()
      .prepare(
        `INSERT INTO users (id, name, email, password, role, is_active, created_at, updated_at)
         VALUES (?, ?, ?, 'x', ?, 1, datetime('now'), datetime('now'))`,
      )
      .run(`${role}-1`, role, `${role}@test.local`, role);
  }
  upsertSettings({
    cloud_registration_status: 'registered',
    cloud_api_key: 'floc_roadmap_companion_key',
    cloud_pos_hash: 'pos_roadmap_companion',
    cloud_services_disabled_by_user: 'false',
    cloud_deletion_status: '',
    offline_mode: 'false',
  });
  const auth = (role: string) => ({
    Authorization: `Bearer ${jwt.sign({ userId: `${role}-1`, role }, getJWTSecret(), { expiresIn: '1d' })}`,
  });

  await startServer();
  await startKdsServer();
  await startServerApp();
  try {
    const screens = [
      { name: 'KDS', url: `http://127.0.0.1:${getKdsPort()}`, role: 'chef', outsider: 'server' },
      {
        name: 'Server App',
        url: `http://127.0.0.1:${getServerAppPort()}`,
        role: 'server',
        outsider: 'chef',
      },
    ];
    for (const { name, url, role, outsider } of screens) {
      console.log(name);
      const headers = auth(role);
      const vote = (id: string, as: Record<string, string> = headers) =>
        api(url, `/api/roadmap/${id}/vote`, { method: 'PUT', headers: as, body: { voted: true } });
      calls.length = 0;

      assert.equal((await api(url, '/api/roadmap')).status, 401);
      assert.equal((await vote('ft_1', {})).status, 401);
      assert.equal((await api(url, '/api/roadmap', { headers: auth(outsider) })).status, 403);
      assert.equal((await vote('ft_1', auth(outsider))).status, 403);
      assert.equal(calls.length, 0, 'nothing leaves the POS for a refused caller');

      let res = await api(url, '/api/roadmap?group=vote&q=gift%20cards&page=2', { headers });
      assert.equal(res.status, 200);
      assert.deepEqual([res.data.access, res.data.page], ['open', 2]);
      assert.equal(res.data.items[0].title, 'Gift cards');
      const sent = new URL(calls[0].url, url).searchParams;
      assert.deepEqual([sent.get('q'), sent.get('page')], ['gift cards', '2']);
      assert.equal(sent.get('staff_id'), roadmapStaffId(`${role}-1`));

      res = await vote('ft_1');
      assert.equal(res.status, 200);
      assert.deepEqual(res.data, { id: 'ft_1', voted: true, store_count: 5 });
      assert.deepEqual(JSON.parse(calls[1].body), {
        staff_id: roadmapStaffId(`${role}-1`),
        voted: true,
      });

      res = await vote('..%2Forders');
      assert.deepEqual([res.status, res.data.code], [400, 'invalid_request']);
      assert.equal(calls.length, 2);

      upsertSettings({ cloud_services_disabled_by_user: 'true' });
      res = await vote('ft_1');
      assert.deepEqual([res.status, res.data.code], [409, 'cloud_off'], 'error codes pass through');
      assert.equal(calls.length, 2);
      upsertSettings({ cloud_services_disabled_by_user: 'false' });
    }

    let limited: any;
    for (let i = 0; i < 125 && limited?.status !== 429; i += 1) {
      limited = await api(screens[1].url, '/api/roadmap');
    }
    assert.deepEqual([limited.status, limited.data.code], [429, 'rate_limited']);
    const orders = await api(screens[1].url, '/api/orders', { headers: auth('server') });
    assert.equal(orders.status, 200, 'roadmap traffic never blocks orders');
  } finally {
    await stopServerApp();
    await stopKdsServer();
    await stopServer();
    floadmin.close();
    closeDatabase();
    fs.rmSync(testDir, { recursive: true, force: true });
  }
  console.log('All roadmap companion tests passed');
}

main().then(
  () => process.exit(0),
  (error) => {
    console.error(error);
    process.exit(1);
  },
);
