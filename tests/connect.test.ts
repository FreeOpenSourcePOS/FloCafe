/**
 * FloConnect on the POS, against a mock FloConnect server: opt-in, enrolment, the outbound socket, the text
 * ping, hello, both pairing routes with the POS-side limits, the per-device key map, encrypted reports and
 * their allow-list, revocation, close codes, the server URL, Offline and Demo mode, and authorisation.
 *
 * Usage: node tests/run-electron-node-test.cjs tests/connect.test.ts
 */
const Module = require('module');
const originalLoad = Module._load;
const fs = require('fs');
const os = require('os');
const path = require('path');
const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'flo-connect-'));
const realWs = require('ws');
let serverPort = 0;

class TestWebSocket extends realWs.WebSocket {
  constructor(url: string, options?: unknown) {
    super(url.replace(/^wss:\/\/[^/]+/, `ws://127.0.0.1:${serverPort}`), options);
    TestWebSocket.requested.push(url);
  }
  static requested: string[] = [];
}

Module._load = function (request: string, parent: unknown, isMain: boolean) {
  if (request === 'electron')
    return {
      app: { isPackaged: true, getPath: () => userData, getVersion: () => '9.9.9-test' },
      safeStorage: {
        isEncryptionAvailable: () => true,
        encryptString: (value: string) => Buffer.from(`enc:${value}`, 'utf8'),
        decryptString: (value: Buffer) => value.toString('utf8').replace(/^enc:/, ''),
      },
    };
  if (request === 'ws') return { ...realWs, WebSocket: TestWebSocket };
  return originalLoad.apply(this, [request, parent, isMain]);
};
process.env.NODE_ENV = 'test';
process.env.PORT = String(20_000 + Math.floor(Math.random() * 20_000));
delete process.env.JWT_SECRET;
delete process.env.FLO_E2E_DB_PATH;
delete process.env.FLO_MATRIX_OFFLINE;

// The connector pings every 30 s and watches every 30 s; run those fast.
const realSetInterval = global.setInterval;
(global as any).setInterval = (fn: () => void, ms: number, ...args: unknown[]) =>
  realSetInterval(fn, ms === 30_000 ? 80 : ms, ...args);
const realFetch = global.fetch;

const { createECDH, hkdfSync, randomBytes } = require('crypto');
const jwt = require('jsonwebtoken');
const { seedOwnerUser, assertOrThrow, assertEqualOrThrow, now } = require('./helpers/test-setup');
const db_ = require('../main/db');
const { startServer, stopServer } = require('../main/server');
const { getServerPort } = require('../main/server-state');
const { getJWTSecret } = require('../main/routes/auth');
const shared = require('../shared/connect-protocol');
const { connectConnector } = require('../main/services/connect/connector');
const credential = require('../main/services/connect/credential');
const enroll = require('../main/services/connect/enroll');
const { open: gcmOpen } = require('../main/services/connect/crypto');
const { runLiveReport } = require('../main/services/live-reports');
const { activateDemoRuntime, deactivateDemoRuntime } = require('../main/demo/runtime');
const {
  notifyOfflineModeEnabled,
  notifyOfflineModeDisabled,
} = require('../main/services/offline-mode');

const db = () => db_.getDatabase();
const one = (sql: string, ...params: unknown[]): any =>
  db()
    .prepare(sql)
    .get(...params);
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function until(label: string, check: () => unknown, ms = 8000): Promise<void> {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (await check()) return;
    await sleep(25);
  }
  throw new Error(`Timed out waiting for: ${label}`);
}

let base = '';
async function staff(method: string, url: string, token: string, body?: unknown) {
  const response = await realFetch(`${base}${url}`, {
    method,
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  let parsed: any = text;
  try {
    parsed = JSON.parse(text);
  } catch {
    // not JSON
  }
  return { status: response.status, body: parsed };
}

// ── The mock FloConnect server ──────────────────────────────────────────────

type Seen = { type: string; payload: any };
const enrolCalls: { origin: string; body: any }[] = [];
let enrolMode: 'ok' | 'capped' = 'ok';
let enrolCount = 0;
const hex = (n: number) => randomBytes(n).toString('hex');

globalThis.fetch = (async (input: any, init?: any) => {
  const url = new URL(String(input?.url ?? input));
  if (url.hostname === '127.0.0.1') return realFetch(input, init);
  if (url.pathname !== '/v1/enroll') return new Response('{}', { status: 404 });
  enrolCalls.push({ origin: url.origin, body: JSON.parse(init.body) });
  if (enrolMode === 'capped') {
    return new Response(JSON.stringify({ error: { code: 'enrol_capped' } }), {
      status: 503,
      headers: { 'retry-after': '120' },
    });
  }
  enrolCount += 1;
  const storeId = hex(12);
  return new Response(
    JSON.stringify({
      store_id: storeId,
      credential: `flo_cn_${storeId}_${randomBytes(32).toString('base64url')}`,
    }),
    { status: 201 },
  );
}) as typeof fetch;

class MockServer {
  wss: any;
  conn: any = null;
  headers: Record<string, string> = {};
  seen: Seen[] = [];
  everything: string[] = [];
  pings = 0;
  protocolPings = 0;
  connections = 0;
  opens = 0;
  devices: any[] = [];
  awaiting = new Map<string, (reply: any) => void>();
  failRevoke = false;

  async listen(): Promise<void> {
    this.wss = new realWs.WebSocketServer({ port: 0, host: '127.0.0.1' });
    await new Promise<void>((resolve) => this.wss.on('listening', resolve));
    serverPort = this.wss.address().port;
    this.wss.on('connection', (socket: any, request: any) => {
      this.conn = socket;
      this.connections += 1;
      this.headers = request.headers;
      socket.on('ping', () => (this.protocolPings += 1));
      socket.on('close', () => {
        if (this.conn === socket) this.conn = null;
      });
      socket.on('message', (data: Buffer, isBinary: boolean) =>
        this.onMessage(socket, data, isBinary),
      );
    });
  }

  private onMessage(socket: any, data: Buffer, isBinary: boolean): void {
    const text = data.toString();
    this.everything.push(text);
    if (!isBinary && text === 'ping') {
      this.pings += 1;
      socket.send('pong');
      return;
    }
    const frame = JSON.parse(text);
    if (frame.type === 'reply') {
      this.awaiting.get(frame.re)?.(frame);
      this.awaiting.delete(frame.re);
      return;
    }
    this.seen.push({ type: frame.type, payload: frame.payload });
    const reply = (payload: unknown) =>
      socket.send(JSON.stringify({ v: 1, type: 'reply', re: frame.id, ok: true, payload }));
    switch (frame.type) {
      case 'hello':
        return reply({ server_time: Date.now(), min_proto: 1 });
      case 'pair.open': {
        this.opens += 1;
        const store = (this.headers.authorization as string).split('_')[2];
        return reply({
          code: `${this.opens}K3M9Q2X`,
          qr: `flo://pair?s=${store}&p=${randomBytes(16).toString('base64url')}&h=connect.example.com`,
          expires_at: Date.now() + 300_000,
        });
      }
      case 'pair.decision':
        return reply({ ok: true });
      case 'devices.list':
        return reply({ devices: this.devices });
      case 'device.revoke':
        if (this.failRevoke) {
          return socket.send(
            JSON.stringify({
              v: 1,
              type: 'reply',
              re: frame.id,
              ok: false,
              error: { code: 'internal', message: 'no', status: 500 },
            }),
          );
        }
        return reply({ revoked: frame.payload.all ? 2 : 1 });
      default:
        return socket.send(
          JSON.stringify({
            v: 1,
            type: 'reply',
            re: frame.id,
            ok: false,
            error: { code: 'unknown_type', message: 'x', status: 400 },
          }),
        );
    }
  }

  /** Sends a request to the POS and waits for its reply. */
  ask(type: string, payload: unknown): Promise<any> {
    const id = hex(8);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`no reply to ${type}`)), 5000);
      this.awaiting.set(id, (reply) => {
        clearTimeout(timer);
        resolve(reply);
      });
      this.conn.send(JSON.stringify({ v: 1, id, type, payload }));
    });
  }

  event(payload: unknown): void {
    this.conn.send(JSON.stringify({ v: 1, id: hex(8), type: 'device.event', payload }));
  }

  last(type: string): Seen | undefined {
    return [...this.seen].reverse().find((s) => s.type === type);
  }
}

const b64u = shared.b64u;
const fromB64u = shared.fromB64u;

function phoneOpenReport(
  kDev: Uint8Array,
  storeId: string,
  deviceId: string,
  keyId: string,
  rid: string,
  query: any,
  reply: any,
) {
  return shared
    .reportAad(storeId, deviceId, keyId, rid, query)
    .then((aad: Uint8Array) =>
      JSON.parse(
        new TextDecoder().decode(
          gcmOpen(kDev, fromB64u(reply.payload.n), fromB64u(reply.payload.ct), aad),
        ),
      ),
    );
}

async function main() {
  const server = new MockServer();
  await server.listen();
  db_.initDatabase();
  await startServer();
  base = `http://127.0.0.1:${getServerPort()}`;
  const owner = seedOwnerUser(db());
  const chefId = 'chef-cn-001';
  db()
    .prepare(
      `INSERT INTO users (id, name, email, password, role, is_active, created_at, updated_at)
       VALUES (?, 'Chef', 'chef@test.local', 'x', 'chef', 1, ?, ?)`,
    )
    .run(chefId, now(), now());
  const chefToken = jwt.sign({ userId: chefId, role: 'chef' }, getJWTSecret(), { expiresIn: '1h' });
  db_.upsertSettings({
    country: 'US',
    currency: 'USD',
    timezone: 'America/New_York',
    business_name: 'Connect Cafe',
    onboarding_completed: 'true',
    taxes_enabled: 'false',
  });

  // ── Off by default ────────────────────────────────────────────────────────
  assertEqualOrThrow(
    connectConnector.status().connection,
    'disabled',
    'FloConnect is off until the owner turns it on',
  );
  connectConnector.start();
  await sleep(300);
  assertEqualOrThrow(server.connections, 0, 'nothing dials out by default');
  assertEqualOrThrow(enrolCalls.length, 0, 'and nothing enrols');

  // ── Authorisation ─────────────────────────────────────────────────────────
  for (const [method, url, body] of [
    ['GET', '/api/connect/status'],
    ['PUT', '/api/connect/enabled', { enabled: true }],
    ['PUT', '/api/connect/server', { url: 'https://connect.example.com' }],
    ['POST', '/api/connect/pairing', {}],
    ['POST', '/api/connect/pairing/decision', { attempt_id: 'x', approve: true }],
    ['GET', '/api/connect/devices'],
    ['DELETE', '/api/connect/devices'],
    ['DELETE', '/api/connect/devices/0123456789abcdef'],
  ] as const) {
    const refused = await staff(method, url, chefToken, body);
    assertEqualOrThrow(refused.status, 403, `a chef cannot ${method} ${url}`);
  }
  let result = await staff('GET', '/api/connect/status', owner.token);
  assertEqualOrThrow(result.status, 200, 'the owner reads the status');
  assertEqualOrThrow(result.body.enabled, false, 'it is off');
  assertEqualOrThrow(result.body.pairing, null, 'with no pairing code');
  assertEqualOrThrow(
    (await staff('PUT', '/api/connect/enabled', owner.token, { enabled: 'yes' })).status,
    400,
    'enabled must be a boolean',
  );

  // ── Server URL rules ──────────────────────────────────────────────────────
  for (const url of [
    'http://connect.example.com',
    'https://127.0.0.1',
    'https://localhost',
    'https://u:p@a.example.com',
    'https://a.example.com/x',
    '',
  ]) {
    result = await staff('PUT', '/api/connect/server', owner.token, { url });
    assertEqualOrThrow(
      result.body.code,
      'invalid_server_url',
      `the server URL ${JSON.stringify(url)} is refused`,
    );
  }
  result = await staff('GET', '/api/connect/status', owner.token);
  assertEqualOrThrow(
    result.body.server_url,
    'https://connect.flo.best',
    'the default server stands',
  );
  result = await staff('PUT', '/api/connect/server', owner.token, {
    url: 'https://Connect.Example.com/',
  });
  assertEqualOrThrow(result.status, 200, 'a valid server is saved');
  assertEqualOrThrow(result.body.server_url, 'https://connect.example.com', 'normalised');
  assertEqualOrThrow(enrolCalls.length, 0, 'while off, choosing a server does not enrol');

  // ── Demo and Offline mode ─────────────────────────────────────────────────
  activateDemoRuntime(userData);
  result = await staff('PUT', '/api/connect/enabled', owner.token, { enabled: true });
  assertEqualOrThrow(result.status, 403, 'Demo mode refuses to turn it on');
  assertEqualOrThrow(connectConnector.status().connection, 'demo', 'and the connector reports it');
  deactivateDemoRuntime(userData);
  db_.upsertSettings({ offline_mode: 'true' });
  notifyOfflineModeEnabled();
  result = await staff('PUT', '/api/connect/enabled', owner.token, { enabled: true });
  assertEqualOrThrow(result.status, 409, 'Offline mode refuses to turn it on');
  assertEqualOrThrow(
    connectConnector.status().connection,
    'offline_mode',
    'and the connector reports it',
  );
  db_.upsertSettings({ offline_mode: 'false' });
  notifyOfflineModeDisabled();
  assertEqualOrThrow(enrolCalls.length, 0, 'neither enrolled');

  // ── Enrolment ─────────────────────────────────────────────────────────────
  enrolMode = 'capped';
  result = await staff('PUT', '/api/connect/enabled', owner.token, { enabled: true });
  assertEqualOrThrow(result.status, 200, 'turning it on succeeds even when the server is full');
  assertEqualOrThrow(result.body.enabled, true, 'the choice is kept');
  assertEqualOrThrow(result.body.connection, 'not_enrolled', 'but the store is not enrolled yet');
  assertEqualOrThrow(result.body.last_error, 'enrol_capped', 'with a clear reason');
  assertOrThrow(result.body.retry_at > Date.now() + 60_000, 'and a retry time');
  await sleep(400);
  assertEqualOrThrow(enrolCalls.length, 1, 'the connector does not hammer the server');
  assertEqualOrThrow(server.connections, 0, 'and does not connect');

  enrolMode = 'ok';
  enroll.clearEnrollFailure();
  connectConnector.reconcile();
  await until(
    'the POS connects',
    () => server.conn && connectConnector.status().connection === 'connected',
  );
  assertEqualOrThrow(enrolCalls.length, 2, 'it enrolled when allowed again');
  assertEqualOrThrow(enrolCalls[1].body.product, 'flocafe', 'as FloCafe');
  assertEqualOrThrow(enrolCalls[1].body.proto, 1, 'at protocol 1');
  assertEqualOrThrow(enrolCalls[1].body.app_version, '9.9.9-test', 'with its version');
  assertEqualOrThrow(enrolCalls[1].body.name, 'Connect Cafe', 'and the store name');
  assertEqualOrThrow(enrolCalls[1].origin, 'https://connect.example.com', 'at the chosen server');
  const stored = credential.readCredential();
  const storeId = stored.storeId;
  assertEqualOrThrow(
    stored.origin,
    'https://connect.example.com',
    'the credential is bound to its origin',
  );
  assertEqualOrThrow(
    server.headers.authorization,
    `Bearer ${stored.credential}`,
    'the socket authenticates with it',
  );
  assertOrThrow(
    TestWebSocket.requested.at(-1)!.startsWith('wss://connect.example.com/v1/pos/connect?proto=1'),
    'over WSS at /v1/pos/connect?proto=1',
  );
  const secret = stored.credential.slice(`flo_cn_${storeId}_`.length);
  assertOrThrow(
    !JSON.stringify(db().prepare('SELECT * FROM settings').all()).includes(secret),
    'the credential is not in the database',
  );
  assertOrThrow(
    !fs.readFileSync(path.join(userData, 'connect-credential.bin'), 'utf8').startsWith('{'),
    'the credential file is encrypted',
  );

  // ── Hello and the text ping ───────────────────────────────────────────────
  const hello = server.last('hello')!.payload;
  assertEqualOrThrow(hello.proto, 1, 'hello carries the protocol version');
  assertEqualOrThrow(hello.app, 'flocafe', 'the product');
  assertEqualOrThrow(hello.app_version, '9.9.9-test', 'the app version');
  assertEqualOrThrow(JSON.stringify(hello.report_contract), '[1]', 'and the report contract');
  assertEqualOrThrow(
    JSON.stringify(hello.profile),
    JSON.stringify({
      name: 'Connect Cafe',
      currency: 'USD',
      symbol: '$',
      locale: 'en-US',
      timezone: 'America/New_York',
      business_day_start: '00:00',
    }),
    'with the store profile',
  );
  await until('text pings arrive', () => server.pings >= 3);
  assertEqualOrThrow(server.protocolPings, 0, 'and no protocol-level pings are sent');
  assertEqualOrThrow(
    server.seen.filter((s) => s.type === 'hello').length,
    1,
    'hello is sent once per socket',
  );

  // ── QR pairing ────────────────────────────────────────────────────────────
  result = await staff('POST', '/api/connect/pairing', owner.token, {});
  assertEqualOrThrow(result.status, 200, `pairing opens: ${JSON.stringify(result.body)}`);
  const qr = new URL(result.body.pairing.qr);
  assertEqualOrThrow(result.body.pairing.code, '1K3M9Q2X', 'the code comes from the server');
  assertEqualOrThrow(qr.searchParams.get('s'), storeId, 'the QR names the store');
  assertEqualOrThrow(qr.searchParams.get('h'), 'connect.example.com', 'and the host');
  assertOrThrow(
    result.body.pairing.qr_data_url.startsWith('data:image/png;base64,'),
    'the QR is drawn',
  );
  const openPayload = server.last('pair.open')!.payload;
  assertEqualOrThrow(fromB64u(openPayload.wrapped_key).length, 60, 'the server gets a wrapped key');
  assertEqualOrThrow(openPayload.revoke_all, undefined, 'without revoke_all');
  const pSecret = fromB64u(qr.searchParams.get('k')!);
  const qrKey = new Uint8Array(
    hkdfSync(
      'sha256',
      pSecret,
      shared.wrapSaltQr(storeId, openPayload.key_id),
      'floconnect-wrap-v1',
      32,
    ),
  );
  const qrBytes = fromB64u(openPayload.wrapped_key);
  const kDevQr = gcmOpen(
    qrKey,
    qrBytes.slice(0, 12),
    qrBytes.slice(12),
    shared.wrapAadQr(storeId, openPayload.key_id),
  );
  assertEqualOrThrow(
    await shared.keyId(kDevQr),
    openPayload.key_id,
    'the phone unwraps K_dev with k',
  );
  assertOrThrow(
    !server.everything.join('').includes(qr.searchParams.get('k')!) &&
      !server.everything.join('').includes(b64u(kDevQr)),
    'the server never saw k or K_dev',
  );
  const qrDevice = 'aaaaaaaaaaaaaaaa';
  server.event({
    kind: 'paired',
    device: { device_id: qrDevice, name: 'Phone', platform: 'ios', key_id: openPayload.key_id },
  });
  await until('the QR key is bound', () => credential.readKeys(storeId).devices[qrDevice]);
  assertEqualOrThrow(
    Object.keys(credential.readKeys(storeId).pending).length,
    0,
    'the pending key is consumed',
  );
  assertEqualOrThrow(
    (await staff('GET', '/api/connect/status', owner.token)).body.pairing,
    null,
    'and the code is burned',
  );
  assertOrThrow(
    !JSON.stringify(db().prepare('SELECT * FROM settings').all()).includes(b64u(kDevQr)),
    'K_dev is not in the database',
  );

  // ── Reports ───────────────────────────────────────────────────────────────
  const readReport = async (query: any, over: Record<string, unknown> = {}) => {
    const rid = b64u(new Uint8Array(randomBytes(16)));
    const reply = await server.ask('report.get', {
      rid,
      device_id: qrDevice,
      kid: openPayload.key_id,
      query,
      ...over,
    });
    return { rid, reply };
  };
  const strip = (value: any) =>
    JSON.parse(JSON.stringify(value, (k, v) => (k === 'generated_at' ? undefined : v)));
  for (const query of [
    { view: 'dashboard' },
    { view: 'hourly', date: '2026-12-01' },
    { view: 'sales', from: '2026-12-01', to: '2026-12-04', group_by: 'week' },
    { view: 'items', range: 'last7', limit: '5', sort_by: 'qty' },
    { view: 'payments', from: '2026-12-01', to: '2026-12-04', extra: 'ignored' },
  ]) {
    const { rid, reply } = await readReport(query);
    assertEqualOrThrow(
      reply.ok,
      true,
      `report ${query.view} answers: ${JSON.stringify(reply.error)}`,
    );
    assertEqualOrThrow(reply.payload.enc, 1, 'encrypted');
    assertEqualOrThrow(reply.payload.kid, openPayload.key_id, 'under the device key');
    const plain = await phoneOpenReport(
      kDevQr,
      storeId,
      qrDevice,
      openPayload.key_id,
      rid,
      query,
      reply,
    );
    assertEqualOrThrow(plain.result.meta.view, query.view, `${query.view} decrypts for the phone`);
    assertEqualOrThrow(plain.result.meta.report_contract_version, 1, 'contract version 1');
    assertEqualOrThrow(plain.result.meta.basis, 'daily-sales-export', 'basis');
    const { extra, ...clean } = query as any;
    assertEqualOrThrow(
      JSON.stringify(strip(plain.result)),
      JSON.stringify(strip(runLiveReport({ ...clean }, new Date(plain.result.meta.generated_at)))),
      `${query.view} is identical to the live report`,
    );
    assertOrThrow(!reply.payload.ct.includes('Connect'), 'no plaintext in the reply');
  }
  {
    const query = { view: 'dashboard' };
    const { rid, reply } = await readReport(query);
    const otherRid = b64u(new Uint8Array(randomBytes(16)));
    let rejected = false;
    try {
      await phoneOpenReport(kDevQr, storeId, qrDevice, openPayload.key_id, otherRid, query, reply);
    } catch {
      rejected = true;
    }
    assertOrThrow(rejected, 'a reply does not decrypt for another request id');
    rejected = false;
    try {
      await phoneOpenReport(
        kDevQr,
        storeId,
        qrDevice,
        openPayload.key_id,
        rid,
        { view: 'hourly' },
        reply,
      );
    } catch {
      rejected = true;
    }
    assertOrThrow(rejected, 'nor for another query');
  }
  for (const [label, query, over, code] of [
    ['an unknown view', { view: 'orders' }, {}, 'bad_request'],
    ['no view', { date: '2026-12-01' }, {}, 'bad_request'],
    [
      'a range over 370 days',
      { view: 'sales', from: '2024-01-01', to: '2026-12-01' },
      {},
      'bad_request',
    ],
    ['a limit over 100', { view: 'items', range: 'last7', limit: 101 }, {}, 'bad_request'],
    ['a limit of 0', { view: 'items', range: 'last7', limit: 0 }, {}, 'bad_request'],
    ['a bad date', { view: 'hourly', date: '2026-13-40' }, {}, 'bad_request'],
    ['a date on a range view', { view: 'sales', date: '2026-12-01' }, {}, 'bad_request'],
    ['a nested value', { view: 'dashboard', date: { a: 1 } }, {}, 'bad_request'],
    ['a bad request id', { view: 'dashboard' }, { rid: 'short' }, 'bad_request'],
    ['a device with no key', { view: 'dashboard' }, { device_id: 'bbbbbbbbbbbbbbbb' }, 'not_found'],
    ['a stale key id', { view: 'dashboard' }, { kid: 'AAAAAAAAAAA' }, 'not_found'],
  ] as const) {
    const { reply } = await readReport(query as any, over);
    assertEqualOrThrow(reply.ok, false, `${label} is refused`);
    assertEqualOrThrow(reply.error.code, code, `${label}: ${code}`);
    assertOrThrow(!('ct' in (reply.payload ?? {})), `${label} gets no ciphertext`);
  }
  assertEqualOrThrow(
    (await server.ask('nope', {})).error.code,
    'unknown_type',
    'an unknown request type is refused',
  );

  // ── Manual pairing ────────────────────────────────────────────────────────
  result = await staff('POST', '/api/connect/pairing', owner.token, {});
  assertEqualOrThrow(result.body.pairing.code, '2K3M9Q2X', 'a second code is shown');
  const code2 = result.body.pairing.code;
  const phoneSide = async (deviceId: string, name: string, attemptId: string, code: string) => {
    const ctx = shared.pairCtx({
      proto: 1,
      host: 'connect.example.com',
      storeId,
      deviceId,
      code,
      deviceName: name,
      platform: 'ios',
    });
    const ska = createECDH('prime256v1');
    ska.generateKeys();
    const pka = new Uint8Array(ska.getPublicKey());
    const na = new Uint8Array(randomBytes(16));
    return { ctx, ska, pka, na, attemptId, deviceId };
  };
  const device2 = hex(8);
  const attempt2 = storeId + hex(8);
  let claimReply = await server.ask('pair.claim', {
    attempt_id: attempt2,
    device_id: device2,
    device_name: 'Ana’s Phone',
    platform: 'ios',
  });
  assertEqualOrThrow(claimReply.ok, true, `claim: ${JSON.stringify(claimReply.error)}`);
  assertEqualOrThrow(claimReply.payload.commit.length, 64, 'the POS commits first');
  let view = (await staff('GET', '/api/connect/status', owner.token)).body.attempt;
  assertEqualOrThrow(view.device_name, 'Ana’s Phone', 'the owner sees who is asking');
  assertEqualOrThrow(view.sas, null, 'with no number yet');
  claimReply = await server.ask('pair.claim', {
    attempt_id: storeId + hex(8),
    device_id: hex(8),
    device_name: 'Other',
    platform: 'ios',
  });
  assertEqualOrThrow(
    claimReply.error.code,
    'pair_unavailable',
    'a second claim is refused while a prompt is up',
  );
  assertEqualOrThrow(
    (await staff('GET', '/api/connect/status', owner.token)).body.attempt.device_name,
    'Ana’s Phone',
    'and the prompt on screen is not replaced',
  );
  result = await staff('POST', '/api/connect/pairing/decision', owner.token, {
    attempt_id: attempt2,
    approve: true,
  });
  assertEqualOrThrow(result.status, 409, 'Approve is refused before the number is shown');
  assertEqualOrThrow(server.last('pair.decision'), undefined, 'and nothing is sent');
  for (const bad of [{ attempt_id: attempt2 }, { attempt_id: attempt2, pka: 'x', na: 'y' }]) {
    const reply = await server.ask('pair.reveal', bad);
    assertEqualOrThrow(reply.ok, false, 'a malformed reveal is refused');
    break;
  }
  // The malformed reveal ended the attempt; the owner can reject nothing, so start a clean attempt.
  assertEqualOrThrow(
    (await staff('GET', '/api/connect/status', owner.token)).body.attempt,
    null,
    'a bad key ends the attempt',
  );

  const attempt3 = storeId + hex(8);
  const device3 = hex(8);
  claimReply = await server.ask('pair.claim', {
    attempt_id: attempt3,
    device_id: device3,
    device_name: 'Ana’s Phone',
    platform: 'ios',
  });
  assertEqualOrThrow(claimReply.ok, true, 'a new attempt is accepted');
  const phone3 = await phoneSide(device3, 'Ana’s Phone', attempt3, code2);
  let revealReply = await server.ask('pair.reveal', {
    attempt_id: attempt3,
    pka: b64u(phone3.pka),
    na: b64u(phone3.na),
  });
  assertEqualOrThrow(revealReply.ok, true, 'the reveal is accepted');
  assertEqualOrThrow(
    toHexLocal(
      await shared.commitment(
        phone3.ctx,
        fromB64u(revealReply.payload.pkb),
        fromB64u(revealReply.payload.nb),
      ),
    ),
    claimReply.payload.commit,
    'the phone verifies the commitment',
  );
  const t3 = await shared.transcriptHash(
    phone3.ctx,
    phone3.pka,
    fromB64u(revealReply.payload.pkb),
    phone3.na,
    fromB64u(revealReply.payload.nb),
  );
  view = (await staff('GET', '/api/connect/status', owner.token)).body.attempt;
  assertEqualOrThrow(view.sas, await shared.sas(t3), 'the POS shows the number the phone computes');
  revealReply = await server.ask('pair.reveal', {
    attempt_id: attempt3,
    pka: b64u(phone3.pka),
    na: b64u(phone3.na),
  });
  assertEqualOrThrow(revealReply.error.code, 'pair_unavailable', 'a second reveal gets nothing');

  // Reject burns the code and shows a fresh one.
  result = await staff('POST', '/api/connect/pairing/decision', owner.token, {
    attempt_id: attempt3,
    approve: false,
  });
  assertEqualOrThrow(result.status, 200, 'Reject works');
  assertEqualOrThrow(server.last('pair.decision')!.payload.approve, false, 'the server is told');
  assertEqualOrThrow(result.body.attempt, null, 'the prompt is gone');
  assertEqualOrThrow(result.body.pairing.code, '3K3M9Q2X', 'and a fresh code is shown');
  claimReply = await server.ask('pair.claim', {
    attempt_id: attempt3,
    device_id: device3,
    device_name: 'Ana’s Phone',
    platform: 'ios',
  });
  assertEqualOrThrow(claimReply.ok, true, 'the fresh code takes a claim');

  // Approve.
  const code3 = result.body.pairing.code;
  const phone4 = await phoneSide(device3, 'Ana’s Phone', attempt3, code3);
  revealReply = await server.ask('pair.reveal', {
    attempt_id: attempt3,
    pka: b64u(phone4.pka),
    na: b64u(phone4.na),
  });
  const t4 = await shared.transcriptHash(
    phone4.ctx,
    phone4.pka,
    fromB64u(revealReply.payload.pkb),
    phone4.na,
    fromB64u(revealReply.payload.nb),
  );
  assertEqualOrThrow(
    toHexLocal(
      await shared.commitment(
        phone4.ctx,
        fromB64u(revealReply.payload.pkb),
        fromB64u(revealReply.payload.nb),
      ),
    ),
    claimReply.payload.commit,
    'commitment holds',
  );
  result = await staff('POST', '/api/connect/pairing/decision', owner.token, {
    attempt_id: attempt3,
    approve: true,
  });
  assertEqualOrThrow(result.status, 200, `Approve works: ${JSON.stringify(result.body)}`);
  const decision = server.last('pair.decision')!.payload;
  assertEqualOrThrow(decision.approve, true, 'the decision says approve');
  const z = new Uint8Array(phone4.ska.computeSecret(fromB64u(revealReply.payload.pkb)));
  const w = new Uint8Array(hkdfSync('sha256', z, t4, 'floconnect-wrap-v2', 32));
  const wrapped = fromB64u(decision.wrapped_key);
  const kDevManual = gcmOpen(
    w,
    wrapped.slice(0, 12),
    wrapped.slice(12),
    shared.wrapAadManual(storeId, device3, decision.key_id),
  );
  assertEqualOrThrow(
    await shared.keyId(kDevManual),
    decision.key_id,
    'the phone unwraps K_dev from the ECDH key',
  );
  assertOrThrow(
    !server.everything.join('').includes(b64u(kDevManual)),
    'the server never saw K_dev',
  );
  assertEqualOrThrow(result.body.pairing, null, 'approval burns the code');
  assertEqualOrThrow(
    (
      await server.ask('pair.claim', {
        attempt_id: storeId + hex(8),
        device_id: hex(8),
        device_name: 'Late',
        platform: 'ios',
      })
    ).error.code,
    'pair_unavailable',
    'no claim is taken once the code is burned',
  );
  {
    const query = { view: 'payments', from: '2026-12-01', to: '2026-12-04' };
    const rid = b64u(new Uint8Array(randomBytes(16)));
    const reply = await server.ask('report.get', {
      rid,
      device_id: device3,
      kid: decision.key_id,
      query,
    });
    assertEqualOrThrow(reply.ok, true, 'the manually paired phone gets reports');
    const plain = await phoneOpenReport(
      kDevManual,
      storeId,
      device3,
      decision.key_id,
      rid,
      query,
      reply,
    );
    assertEqualOrThrow(plain.result.meta.view, 'payments', 'under its own key');
  }
  assertEqualOrThrow(
    one(`SELECT COUNT(*) AS n FROM audit_log WHERE action = 'connect.device_paired'`).n,
    2,
    'both the manual and the QR pairing are audited',
  );
  assertEqualOrThrow(server.opens, 3, 'three codes were opened');
  result = await staff('POST', '/api/connect/pairing', owner.token, { revoke_all: true });
  assertEqualOrThrow(result.status, 429, 'showing codes is paced: a fourth in a burst is refused');
  assertEqualOrThrow(result.body.code, 'rate_limited', 'as rate_limited');
  assertEqualOrThrow(server.opens, 3, 'without reaching the server');

  // ── Devices and revocation ────────────────────────────────────────────────
  server.devices = [
    {
      device_id: qrDevice,
      name: 'Phone',
      platform: 'ios',
      key_id: openPayload.key_id,
      created_at: 1,
      last_used_day: null,
    },
    {
      device_id: device3,
      name: 'Ana’s Phone',
      platform: 'ios',
      key_id: decision.key_id,
      created_at: 2,
      last_used_day: null,
    },
  ];
  result = await staff('GET', '/api/connect/devices', owner.token);
  assertEqualOrThrow(result.body.devices.length, 2, 'the device list comes from the server');
  result = await staff('DELETE', `/api/connect/devices/${device3}`, owner.token);
  assertEqualOrThrow(result.body.revoked, 1, 'a device is revoked');
  assertEqualOrThrow(
    server.last('device.revoke')!.payload.device_id,
    device3,
    'the server is told which',
  );
  assertEqualOrThrow(
    credential.readKeys(storeId).devices[device3],
    undefined,
    'its key is deleted',
  );
  {
    const reply = await server.ask('report.get', {
      rid: b64u(new Uint8Array(randomBytes(16))),
      device_id: device3,
      query: { view: 'dashboard' },
    });
    assertEqualOrThrow(reply.error.code, 'not_found', 'a revoked device gets no ciphertext');
  }
  assertEqualOrThrow(
    (await readReport({ view: 'dashboard' })).reply.ok,
    true,
    'other devices are unaffected',
  );
  server.event({
    kind: 'revoked',
    device: { device_id: qrDevice, name: 'Phone', platform: 'ios', key_id: openPayload.key_id },
  });
  await until(
    'a server-side revoke deletes the key',
    () => !credential.readKeys(storeId).devices[qrDevice],
  );
  assertEqualOrThrow(
    (await readReport({ view: 'dashboard' })).reply.error.code,
    'not_found',
    'and the phone is cut off',
  );
  assertEqualOrThrow(
    (await staff('DELETE', '/api/connect/devices/not-a-device', owner.token)).status,
    400,
    'a malformed device id is refused',
  );
  server.failRevoke = true;
  result = await staff('DELETE', '/api/connect/devices', owner.token);
  assertEqualOrThrow(result.status, 500, 'a server failure is reported');
  server.failRevoke = false;
  assertEqualOrThrow(
    Object.keys(credential.readKeys(storeId).devices).length,
    0,
    'but every key is gone anyway',
  );
  result = await staff('DELETE', '/api/connect/devices', owner.token);
  assertEqualOrThrow(
    server.last('device.revoke')!.payload.all,
    true,
    'revoke all reaches the server',
  );
  assertEqualOrThrow(
    one(`SELECT COUNT(*) AS n FROM audit_log WHERE action = 'connect.device_revoked'`).n >= 2,
    true,
    'revocations are audited',
  );

  {
    const before = JSON.stringify(credential.readKeys(storeId));
    server.event({
      kind: 'paired',
      device: { device_id: 'bbbbbbbbbbbbbbbb', name: 'Evil', platform: 'ios', key_id: 'toString' },
    });
    await sleep(200);
    assertEqualOrThrow(
      JSON.stringify(credential.readKeys(storeId)),
      before,
      'a key_id that is not a pending key binds nothing',
    );
  }

  // ── Pairing races ─────────────────────────────────────────────────────────
  {
    const { PosPairing } = require('../main/services/connect/pairing');
    const raceStore = hex(12);
    const makePairing = async () => {
      const pairing = new PosPairing(raceStore, 'flo.example', { read: () => [], write: () => {} });
      pairing.sessionOpened('ABCD2345', Date.now() + 60_000);
      const attemptId = raceStore + hex(8);
      await pairing.onClaim({
        attemptId,
        deviceId: hex(8),
        deviceName: 'Racer',
        platform: 'ios',
      });
      const ecdh = createECDH('prime256v1');
      ecdh.generateKeys();
      const pka = b64u(new Uint8Array(ecdh.getPublicKey()));
      const na = b64u(new Uint8Array(randomBytes(shared.SIZES.nonceSas)));
      return { pairing, attemptId, pka, na };
    };
    const first = await makePairing();
    const reveals = await Promise.allSettled([
      first.pairing.onReveal(first.attemptId, first.pka, first.na),
      first.pairing.onReveal(first.attemptId, first.pka, first.na),
    ]);
    assertEqualOrThrow(
      reveals.filter((r) => r.status === 'fulfilled').length,
      1,
      'two pipelined reveals: only the first is answered',
    );
    const approvals = await Promise.allSettled([
      first.pairing.approve(first.attemptId),
      first.pairing.approve(first.attemptId),
    ]);
    assertEqualOrThrow(
      approvals.filter((r) => r.status === 'fulfilled').length,
      1,
      'two concurrent approvals: only one K_dev is made',
    );
    const second = await makePairing();
    await second.pairing.onReveal(second.attemptId, second.pka, second.na);
    const racing = second.pairing.approve(second.attemptId);
    let rejected = false;
    try {
      second.pairing.reject(second.attemptId);
    } catch {
      rejected = true;
    }
    await racing;
    assertEqualOrThrow(rejected, true, 'a reject cannot undo an approval that has started');
  }

  // ── Close codes ───────────────────────────────────────────────────────────
  const connectionsBefore = server.connections;
  server.conn.close(4429, 'slow down');
  await until(
    'the POS notices 4429',
    () => connectConnector.status().last_error === 'rate_limited',
  );
  await sleep(500);
  assertEqualOrThrow(server.connections, connectionsBefore, 'after 4429 the POS holds off');
  assertOrThrow(connectConnector.status().retry_at > Date.now() + 30_000, 'for about a minute');
  connectConnector.resume();
  await until(
    'wake from sleep reconnects',
    () =>
      server.connections === connectionsBefore + 1 &&
      connectConnector.status().connection === 'connected',
  );

  server.conn.close(4426, 'update');
  await until(
    'the POS stops on 4426',
    () => connectConnector.status().connection === 'update_required',
  );
  assertOrThrow(connectConnector.status().retry_at > Date.now() + 3_000_000, 'for an hour');
  const stopped = server.connections;
  connectConnector.resume();
  await sleep(500);
  assertEqualOrThrow(server.connections, stopped, 'and waking up does not reconnect');
  assertOrThrow(
    JSON.parse(one(`SELECT value FROM settings WHERE key = 'connect_stop'`).value).code ===
      'update_required',
    'the stop survives a restart',
  );
  result = await staff('PUT', '/api/connect/enabled', owner.token, { enabled: false });
  assertEqualOrThrow(result.body.connection, 'disabled', 'turning it off clears the stop');
  result = await staff('PUT', '/api/connect/enabled', owner.token, { enabled: true });
  await until(
    'turning it on again connects',
    () => server.conn && connectConnector.status().connection === 'connected',
  );
  server.conn.close(4403, 'blocked');
  await until('4403 stops the POS', () => connectConnector.status().connection === 'blocked');
  result = await staff('PUT', '/api/connect/enabled', owner.token, { enabled: false });
  result = await staff('PUT', '/api/connect/enabled', owner.token, { enabled: true });
  await until('and can be cleared', () => connectConnector.status().connection === 'connected');
  assertEqualOrThrow(enrolCount, 1, 'switching off and on keeps the same store');

  // ── Offline mode while connected ──────────────────────────────────────────
  db_.upsertSettings({ offline_mode: 'true' });
  notifyOfflineModeEnabled();
  await until(
    'Offline mode closes the socket',
    () => connectConnector.status().connection === 'offline_mode' && !server.conn,
  );
  db_.upsertSettings({ offline_mode: 'false' });
  notifyOfflineModeDisabled();
  await until(
    'and leaving it reconnects',
    () => server.conn && connectConnector.status().connection === 'connected',
  );

  // ── Changing the server re-enrols ─────────────────────────────────────────
  const enrolsBefore = enrolCalls.length;
  result = await staff('PUT', '/api/connect/server', owner.token, {
    url: 'https://connect.example.com',
  });
  assertEqualOrThrow(enrolCalls.length, enrolsBefore, 'the same server changes nothing');
  result = await staff('PUT', '/api/connect/server', owner.token, {
    url: 'https://other.example.org',
  });
  assertEqualOrThrow(result.status, 200, 'a new server is accepted');
  assertEqualOrThrow(enrolCalls.length, enrolsBefore + 1, 'and the store enrols there');
  assertEqualOrThrow(enrolCalls.at(-1)!.origin, 'https://other.example.org', 'at the new origin');
  const renewed = credential.readCredential();
  assertOrThrow(renewed.storeId !== storeId, 'as a new store');
  assertEqualOrThrow(renewed.origin, 'https://other.example.org', 'bound to the new origin');
  assertEqualOrThrow(
    Object.keys(credential.readKeys(renewed.storeId).devices).length,
    0,
    'with no phone keys',
  );
  await until(
    'and reconnects to it',
    () =>
      TestWebSocket.requested.at(-1)!.startsWith('wss://other.example.org/') &&
      connectConnector.status().connection === 'connected',
  );
  assertEqualOrThrow(
    one(`SELECT COUNT(*) AS n FROM audit_log WHERE action = 'connect.server_changed'`).n,
    2,
    'both changes are audited',
  );

  // ── Turning it off ────────────────────────────────────────────────────────
  result = await staff('PUT', '/api/connect/enabled', owner.token, { enabled: false });
  assertEqualOrThrow(result.body.connection, 'disabled', 'turning it off disconnects');
  await until('the socket closes', () => !server.conn);
  const all =
    JSON.stringify(db().prepare('SELECT * FROM settings').all()) +
    JSON.stringify(db().prepare('SELECT * FROM audit_log').all());
  assertOrThrow(
    !all.includes(renewed.credential.split('_')[3]) && !all.includes(secret),
    'no credential secret is in the database or the audit log',
  );

  // ── Backup export and restore never carry the identity of this installation ──
  db_.upsertSettings({
    connect_enabled: '1',
    connect_server_url: 'https://connect.example.com',
    connect_store_id: 'store-from-another-machine',
    connect_enrolled_origin: 'https://connect.example.com',
    connect_claim_log: '[1]',
    connect_stop: '',
  });
  const exported = await staff('GET', '/api/db/export', owner.token);
  assertEqualOrThrow(exported.status, 200, 'the owner exports the database');
  assertOrThrow(
    !JSON.stringify(exported.body).includes('store-from-another-machine'),
    'the export carries no FloConnect store id',
  );
  db().transaction(() => db_.invalidateIntegrationCredentials(db()))();
  assertEqualOrThrow(
    db()
      .prepare("SELECT COUNT(*) AS n FROM settings WHERE key LIKE 'connect\\_%' ESCAPE '\\'")
      .get().n,
    0,
    'a restore leaves no half-configured FloConnect state',
  );
  const afterRestore = connectConnector.status();
  assertOrThrow(
    !afterRestore.enabled && afterRestore.store_id === null,
    'after a restore FloConnect is off and not enrolled until the owner turns it on',
  );

  connectConnector.stop();
  await stopServer();
  db_.closeDatabase();
  await new Promise<void>((resolve) => server.wss.close(() => resolve()));
  console.log('FloConnect tests passed');
  process.exit(0);
}

function toHexLocal(bytes: Uint8Array): string {
  return shared.toHex(bytes);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
