const Module = require('module');
const originalLoad = Module._load;
const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');
const WebSocket = require('ws');
const assert = require('assert').strict;

const testDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flo-static-routes-'));
Object.defineProperty(process, 'resourcesPath', { value: testDir, configurable: true });

Module._load = function (request: string, parent: unknown, isMain: boolean) {
  if (request === 'electron') {
    return { app: { isPackaged: true, getPath: () => testDir, getVersion: () => 'test' } };
  }
  return originalLoad.apply(this, arguments as any);
};

const { initDatabase, getDatabase, closeDatabase, now } = require('../main/db');
const { resolveStaticPage, startServer, stopServer, getServerPort } = require('../main/server');

const fixture = path.join(testDir, 'frontend-out');
fs.mkdirSync(fixture, { recursive: true });
fs.writeFileSync(path.join(fixture, 'index.html'), 'root');
fs.mkdirSync(path.join(fixture, 'whatsapp'));
fs.writeFileSync(path.join(fixture, 'whatsapp', 'index.html'), 'whatsapp');
fs.mkdirSync(path.join(fixture, 'kds'));
fs.writeFileSync(path.join(fixture, 'kds', 'index.html'), 'kds');
fs.mkdirSync(path.join(fixture, 'kds-standalone'));
fs.writeFileSync(path.join(fixture, 'kds-standalone', 'index.html'), 'kds-standalone');

assert.equal(resolveStaticPage(fixture, '/whatsapp'), path.join(fixture, 'whatsapp', 'index.html'));
assert.equal(
  resolveStaticPage(fixture, '/whatsapp/'),
  path.join(fixture, 'whatsapp', 'index.html'),
);
assert.equal(
  resolveStaticPage(fixture, '/kds-standalone'),
  path.join(fixture, 'kds-standalone', 'index.html'),
);
assert.equal(
  resolveStaticPage(fixture, '/kds-standalone/'),
  path.join(fixture, 'kds-standalone', 'index.html'),
);
assert.equal(resolveStaticPage(fixture, '/unknown'), path.join(fixture, 'index.html'));
assert.equal(resolveStaticPage(fixture, '/../outside'), path.join(fixture, 'index.html'));

async function getFreeTcpPort(): Promise<number> {
  const probe = net.createServer();
  await new Promise<void>((resolve, reject) => {
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', resolve);
  });
  const address = probe.address();
  assert(address && typeof address !== 'string');
  const port = address.port;
  await new Promise<void>((resolve, reject) =>
    probe.close((error: Error | undefined) => (error ? reject(error) : resolve())),
  );
  return port;
}

async function main() {
  let serverStarted = false;
  try {
    process.env.PORT = String(await getFreeTcpPort());
    initDatabase();
    await startServer();
    serverStarted = true;
    const baseUrl = `http://127.0.0.1:${getServerPort()}`;

    const whatsappRes = await fetch(`${baseUrl}/whatsapp`);
    assert.equal(whatsappRes.status, 200);
    assert.equal(await whatsappRes.text(), 'whatsapp');

    const kdsStandaloneRes = await fetch(`${baseUrl}/kds-standalone`);
    assert.equal(kdsStandaloneRes.status, 200);
    assert.equal(await kdsStandaloneRes.text(), 'kds-standalone');

    const kdsStandaloneSlashRes = await fetch(`${baseUrl}/kds-standalone/`);
    assert.equal(kdsStandaloneSlashRes.status, 200);
    assert.equal(await kdsStandaloneSlashRes.text(), 'kds-standalone');

    // Reloading the dashboard KDS page requests it from this server.
    for (const route of ['/kds', '/kds/']) {
      const res = await fetch(`${baseUrl}${route}`);
      assert.equal(res.status, 200, `GET ${route}`);
      assert.equal(await res.text(), 'kds');
    }

    const kdsSubpathRes = await fetch(`${baseUrl}/kds/orders`);
    assert.equal(kdsSubpathRes.status, 404);

    // The dashboard KDS page reads this before sign-in, so it takes no token.
    for (const value of ['false', 'true']) {
      getDatabase()
        .prepare('INSERT OR REPLACE INTO settings (key, value, updated_at) VALUES (?, ?, ?)')
        .run('kds_enabled', value, now());
      const statusRes = await fetch(`${baseUrl}/api/auth/kds-status`);
      assert.equal(statusRes.status, 200, 'GET /api/auth/kds-status needs no session');
      assert.deepEqual(await statusRes.json(), { enabled: value === 'true' });
    }

    // The WebSocket shares the /kds path and must still upgrade.
    const socket = new WebSocket(`${baseUrl.replace('http', 'ws')}/kds`);
    await new Promise<void>((resolve, reject) => {
      socket.once('open', () => resolve());
      socket.once('error', reject);
    });
    socket.close();

    const apiUnknownRes = await fetch(`${baseUrl}/api/auth/nonexistent`);
    assert.equal(apiUnknownRes.status, 404);
  } finally {
    try {
      if (serverStarted) {
        await stopServer();
      }
    } finally {
      closeDatabase();
      fs.rmSync(testDir, { recursive: true, force: true });
    }
  }

  console.log('✅ Static route resolution tests passed');
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
