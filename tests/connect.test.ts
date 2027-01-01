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
const realHttps = require('node:https');
const { EventEmitter } = require('node:events');
let serverPort = 0;

class TestWebSocket extends realWs.WebSocket {
  constructor(url: string, options?: any) {
    TestWebSocket.options.push(options);
    const { lookup, ...rest } = options ?? {};
    const targetHost = TestWebSocket.passthroughLookup ? 'localhost' : '127.0.0.1';
    super(
      url.replace(/^wss:\/\/[^/]+/, `ws://${targetHost}:${serverPort}`),
      TestWebSocket.passthroughLookup ? { ...rest, lookup } : rest,
    );
    TestWebSocket.requested.push(url);
  }
  static requested: string[] = [];
  static options: any[] = [];
  static passthroughLookup = false;
}

const enrolCalls: { origin: string; body: any; options: any }[] = [];
let enrolMode:
  | 'ok'
  | 'capped'
  | 'oversized'
  | 'oversized_valid_prefix'
  | 'oversized_426'
  | 'oversized_429'
  | 'premature_close'
  | 'exact_limit'
  | 'private_dns' = 'ok';
let enrolCount = 0;
let oversizedDestroyed = false;
let privateLookupError: Error | null = null;

function mockHttpsRequest(urlInput: any, options: any, callback: any) {
  const url = urlInput instanceof URL ? urlInput : new URL(String(urlInput));
  const req = new EventEmitter() as any;
  const chunks: Buffer[] = [];
  req.write = (chunk: any) => {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
    return true;
  };
  req.destroy = () => {};
  req.end = (chunk?: any) => {
    if (chunk !== undefined) req.write(chunk);
    const rawBody = Buffer.concat(chunks).toString('utf8');
    setImmediate(() => {
      const sendResponse = () => {
        if (url.pathname !== '/v1/enroll') {
          const res = new EventEmitter() as any;
          res.statusCode = 404;
          res.headers = {};
          res.destroy = () => {};
          callback(res);
          res.emit('data', Buffer.from('{}'));
          res.emit('end');
          return;
        }
        enrolCalls.push({ origin: url.origin, body: JSON.parse(rawBody), options });
        const res = new EventEmitter() as any;
        res.destroy = () => {
          if (
            enrolMode === 'oversized' ||
            enrolMode === 'oversized_valid_prefix' ||
            enrolMode === 'oversized_426' ||
            enrolMode === 'oversized_429'
          ) {
            oversizedDestroyed = true;
          }
        };
        if (enrolMode === 'oversized') {
          res.statusCode = 201;
          res.headers = {};
          callback(res);
          res.emit('data', Buffer.alloc(16 * 1024, 65));
          return;
        }
        if (enrolMode === 'oversized_426') {
          res.statusCode = 426;
          res.headers = {};
          callback(res);
          res.emit('data', Buffer.alloc(16 * 1024, 65));
          return;
        }
        if (enrolMode === 'oversized_429') {
          res.statusCode = 429;
          res.headers = { 'retry-after': '45' };
          callback(res);
          res.emit('data', Buffer.alloc(16 * 1024, 65));
          return;
        }
        if (enrolMode === 'premature_close') {
          res.statusCode = 201;
          res.headers = {};
          callback(res);
          res.emit('data', Buffer.from('{"store_id":"partial"'));
          res.emit('close');
          return;
        }
        if (enrolMode === 'oversized_valid_prefix') {
          const storeId = require('crypto').randomBytes(12).toString('hex');
          const prefix = JSON.stringify({
            store_id: storeId,
            credential: `flo_cn_${storeId}_${require('crypto').randomBytes(32).toString('base64url')}`,
          });
          res.statusCode = 201;
          res.headers = {};
          callback(res);
          res.emit('data', Buffer.from(prefix.padEnd(8 * 1024 + 1, ' ')));
          return;
        }
        if (enrolMode === 'exact_limit') {
          enrolCount += 1;
          const storeId = require('crypto').randomBytes(12).toString('hex');
          const body = JSON.stringify({
            store_id: storeId,
            credential: `flo_cn_${storeId}_${require('crypto').randomBytes(32).toString('base64url')}`,
          }).padEnd(8 * 1024, ' ');
          res.statusCode = 201;
          res.headers = {};
          callback(res);
          res.emit('data', Buffer.from(body));
          res.emit('end');
          return;
        }
        if (enrolMode === 'capped') {
          res.statusCode = 503;
          res.headers = { 'retry-after': '120' };
          callback(res);
          res.emit('data', Buffer.from(JSON.stringify({ error: { code: 'enrol_capped' } })));
          res.emit('end');
          return;
        }
        enrolCount += 1;
        const storeId = require('crypto').randomBytes(12).toString('hex');
        res.statusCode = 201;
        res.headers = {};
        callback(res);
        res.emit(
          'data',
          Buffer.from(
            JSON.stringify({
              store_id: storeId,
              credential: `flo_cn_${storeId}_${require('crypto').randomBytes(32).toString('base64url')}`,
            }),
          ),
        );
        res.emit('end');
      };
      if (enrolMode === 'private_dns' && typeof options?.lookup === 'function') {
        options.lookup('127.0.0.1', { all: true }, (err: Error | null) => {
          privateLookupError = err;
          if (err) {
            req.emit('error', err);
            return;
          }
          sendResponse();
        });
        return;
      }
      sendResponse();
    });
  };
  return req;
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
  if (request === 'node:https' || request === 'https')
    return { ...realHttps, request: mockHttpsRequest };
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
const { publicLookup } = require('../main/security/outbound-url');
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
const flushEventLoop = async (turns = 3) => {
  for (let i = 0; i < turns; i++) {
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
};

async function until(label: string, check: () => unknown, ms = 8000): Promise<void> {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (await check()) return;
    await sleep(5);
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
const hex = (n: number) => randomBytes(n).toString('hex');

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
  malformedDevicesList = false;
  helloDevices: any[] | undefined = undefined;
  decisionMode: 'ok' | 'pos_timeout' | 'pair_expired' = 'ok';
  onDecisionHook: (() => Promise<void>) | null = null;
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
        return reply({
          server_time: Date.now(),
          min_proto: 1,
          ...(this.helloDevices !== undefined ? { devices: this.helloDevices } : {}),
        });
      case 'pair.open': {
        this.opens += 1;
        const store = (this.headers.authorization as string).split('_')[2];
        const prefix = shared.CODE_ALPHABET[this.opens % shared.CODE_ALPHABET.length];
        const host = new URL(TestWebSocket.requested.at(-1) ?? 'wss://connect.example.com').host;
        return reply({
          code: `${prefix}K3M9Q2X`,
          qr: `flo://pair?s=${store}&p=${randomBytes(16).toString('base64url')}&h=${host}`,
          expires_at: Date.now() + 300_000,
        });
      }
      case 'pair.decision': {
        const respond = () => {
          if (this.decisionMode === 'pos_timeout') {
            socket.send(
              JSON.stringify({
                v: 1,
                type: 'reply',
                re: frame.id,
                ok: false,
                error: { code: 'pos_timeout', message: 'timeout', status: 504 },
              }),
            );
            return;
          }
          if (this.decisionMode === 'pair_expired') {
            socket.send(
              JSON.stringify({
                v: 1,
                type: 'reply',
                re: frame.id,
                ok: false,
                error: { code: 'pair_expired', message: 'expired', status: 410 },
              }),
            );
            return;
          }
          reply({ ok: true });
        };
        if (this.onDecisionHook) {
          const hook = this.onDecisionHook;
          this.onDecisionHook = null;
          void hook().then(respond);
          return;
        }
        return respond();
      }
      case 'devices.list':
        return reply(this.malformedDevicesList ? {} : { devices: this.devices });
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
  await flushEventLoop();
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
    ['PUT', '/api/connect/devices/0123456789abcdef/name', { name: 'x' }],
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
  await flushEventLoop();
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
  assertEqualOrThrow(
    one(`SELECT value FROM settings WHERE key = 'revflo_activated'`)?.value,
    '1',
    'pairing marks the store as activated',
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
  assertEqualOrThrow(result.body.devices[0].label, null, 'a phone has no local name at first');

  const rename = (id: string, name: unknown) =>
    staff('PUT', `/api/connect/devices/${id}/name`, owner.token, { name });
  const sentBeforeRename = server.seen.length;
  result = await rename(qrDevice, '  Owner’s iPhone ');
  assertEqualOrThrow(result.status, 200, 'the owner names a phone');
  assertEqualOrThrow(result.body.devices[0].label, 'Owner’s iPhone', 'the name is trimmed');
  assertEqualOrThrow(result.body.devices[0].name, 'Phone', 'the phone’s own name is kept');
  assertEqualOrThrow(result.body.devices[1].label, null, 'other phones are not renamed');
  assertEqualOrThrow(server.seen.length, sentBeforeRename, 'the server is not told the name');
  for (const bad of [undefined, 7, 'x'.repeat(41), 'a\nb']) {
    assertEqualOrThrow((await rename(qrDevice, bad)).status, 400, 'an invalid name is refused');
  }
  assertEqualOrThrow(
    (await rename('ffffffffffffffff', 'Ghost')).status,
    404,
    'an unpaired phone cannot be named',
  );
  await rename(device3, 'Manager');
  result = await rename(qrDevice, '');
  assertEqualOrThrow(result.body.devices[0].label, null, 'an empty name clears it');
  assertEqualOrThrow(
    one(`SELECT COUNT(*) AS n FROM audit_log WHERE action = 'connect.device_renamed'`).n,
    3,
    'each rename is audited',
  );

  result = await staff('DELETE', `/api/connect/devices/${device3}`, owner.token);
  assertEqualOrThrow(result.body.revoked, 1, 'a device is revoked');
  assertEqualOrThrow(
    one(`SELECT value FROM settings WHERE key = 'connect_device_names'`).value,
    '',
    'and its local name is forgotten',
  );
  // A store whose pairing left no flag, name or audit row is recognised from its phone list.
  const auditGuard = one(`SELECT sql FROM sqlite_master WHERE name = 'trg_audit_log_no_update'`);
  const renameAction = (from: string, to: string) =>
    db().prepare('UPDATE audit_log SET action = ? WHERE action = ?').run(to, from);
  db().exec('DROP TRIGGER trg_audit_log_no_update');
  renameAction('connect.device_paired', 'test.hidden');
  db().prepare(`DELETE FROM settings WHERE key = 'revflo_activated'`).run();
  await staff('GET', '/api/connect/devices', owner.token);
  assertEqualOrThrow(
    one(`SELECT value FROM settings WHERE key = 'revflo_activated'`)?.value,
    '1',
    'listing a paired phone marks the store as activated',
  );
  renameAction('test.hidden', 'connect.device_paired');
  db().exec(auditGuard.sql);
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
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('pong barrier timed out')), 5000);
      server.conn.once('pong', () => {
        clearTimeout(timer);
        resolve();
      });
      server.conn.ping();
    });
    await flushEventLoop();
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
  await flushEventLoop();
  assertEqualOrThrow(server.connections, connectionsBefore, 'after 4429 the POS holds off');
  assertOrThrow(connectConnector.status().retry_at > Date.now() + 30_000, 'for about a minute');
  connectConnector.resume();
  await until(
    'wake from sleep reconnects',
    () =>
      server.connections === connectionsBefore + 1 &&
      connectConnector.status().connection === 'connected',
  );

  // ── Backoff on a flapping link ────────────────────────────────────────────
  const realPerfNow = performance.now.bind(performance);
  const realLog = console.log;
  const logged: string[] = [];
  let skipped = 0;
  performance.now = () => realPerfNow() + skipped;
  console.log = (...args: unknown[]) => {
    logged.push(args.join(' '));
  };
  const up = () => server.conn && connectConnector.status().connection === 'connected';
  const drop = async () => {
    const before = server.connections;
    await until('connected before a drop', () => server.connections >= before && up());
    server.conn.terminate();
    await until('the drop is noticed', () => connectConnector.status().retry_at !== null);
    return connectConnector.status().retry_at - Date.now();
  };
  try {
    connectConnector.resume();
    await until('connected for the flapping test', up);
    assertOrThrow((await drop()) <= 2_600, 'the first drop retries at the minimum delay');
    assertOrThrow((await drop()) > 2_600, 'a drop soon after reconnecting backs off further');
    await until('reconnects after backing off', up);
    skipped += 61_000;
    assertOrThrow((await drop()) <= 2_600, 'a stable connection resets the backoff');
    await until('reconnects after the stable drop', up);
    assertOrThrow((await drop()) > 2_600, 'and flapping after it backs off again');
    connectConnector.resume();
    await until('wake reconnects without waiting', up);
    assertOrThrow((await drop()) <= 2_600, 'wake resets the backoff');
    connectConnector.settingsChanged();
    await until('a settings change reconnects without waiting', up);
    assertOrThrow((await drop()) <= 2_600, 'a settings change resets the backoff');
    server.wss.options.verifyClient = (_info: unknown, done: any) => done(false, 401);
    connectConnector.resume();
    await until('the refusal is logged', () => logged.some((line) => /refused_401/.test(line)));
    delete server.wss.options.verifyClient;
    await flushEventLoop(10);
    connectConnector.resume();
    await until('connected after the refusal', up);
    const from = logged.length;
    server.conn.terminate();
    await until('the next drop is logged', () => logged.length > from);
    assertOrThrow(
      /code=1006 reason=remote_close/.test(logged[from]),
      'a refused handshake leaves no reason behind for the next socket',
    );
    connectConnector.resume();
    await until('connected again after the flapping test', up);
  } finally {
    performance.now = realPerfNow;
    console.log = realLog;
  }
  assertOrThrow(
    logged.every((line) => !/code=0 /.test(line)),
    'a refused handshake logs no close code',
  );
  assertOrThrow(
    logged.some((line) => /socket closed code=1006 reason=remote_close up_s=\d+/.test(line)),
    'a drop logs its close code and reason',
  );
  assertOrThrow(
    logged.some((line) => /code=none reason=resume/.test(line)),
    'a socket the POS closes logs why',
  );
  assertOrThrow(
    !logged.join('\n').includes('flo_cn_') &&
      !logged.join('\n').includes(String(connectConnector.status().store_id)),
    'logs carry no credential or store id',
  );

  server.conn.close(4426, 'update');
  await until(
    'the POS stops on 4426',
    () => connectConnector.status().connection === 'update_required',
  );
  assertOrThrow(connectConnector.status().retry_at > Date.now() + 3_000_000, 'for an hour');
  const stopped = server.connections;
  connectConnector.resume();
  await flushEventLoop();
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

  // ── Reconnect reconciliation, pending QR retention, and decision races ────
  {
    const resetPairOpenBudget = () => {
      (connectConnector as any).pairOpenTokens = shared.LIMITS.pairOpenBurst;
      (connectConnector as any).pairOpenStamp = Date.now();
    };
    const manualAttemptReady = async (deviceId: string, deviceName: string) => {
      resetPairOpenBudget();
      const openRes = await staff('POST', '/api/connect/pairing', owner.token, {});
      assertEqualOrThrow(openRes.status, 200, 'pairing opens for manual attempt');
      const attemptId = storeId + hex(8);
      const claim = await server.ask('pair.claim', {
        attempt_id: attemptId,
        device_id: deviceId,
        device_name: deviceName,
        platform: 'ios',
      });
      assertEqualOrThrow(claim.ok, true, 'manual claim accepted');
      const phone = await phoneSide(deviceId, deviceName, attemptId, openRes.body.pairing.code);
      const reveal = await server.ask('pair.reveal', {
        attempt_id: attemptId,
        pka: b64u(phone.pka),
        na: b64u(phone.na),
      });
      assertEqualOrThrow(reveal.ok, true, 'manual reveal accepted');
      return { attemptId, phone, reveal };
    };

    // 1. openPairing() keeps prior unexpired keys.pending and clears only on revokeAll.
    resetPairOpenBudget();
    assertEqualOrThrow(
      (await staff('POST', '/api/connect/pairing', owner.token, {})).status,
      200,
      'first QR pairing opens',
    );
    const firstKeyId = server.last('pair.open')!.payload.key_id as string;
    assertEqualOrThrow(
      (await staff('POST', '/api/connect/pairing', owner.token, {})).status,
      200,
      'second QR pairing opens without overwriting the first',
    );
    const secondKeyId = server.last('pair.open')!.payload.key_id as string;
    assertOrThrow(firstKeyId !== secondKeyId, 'each pairing open generates a fresh key_id');
    const afterTwoOpens = credential.readKeys(storeId);
    assertOrThrow(
      Boolean(afterTwoOpens.pending[firstKeyId] && afterTwoOpens.pending[secondKeyId]),
      'both in-flight QR pending keys survive opening a new code',
    );
    // An in-flight QR paired event for the first code still binds its key.
    const lateQrDevice = 'cccccccccccccccc';
    server.event({
      kind: 'paired',
      device: {
        device_id: lateQrDevice,
        name: 'Late QR Phone',
        platform: 'ios',
        key_id: firstKeyId,
      },
    });
    await until(
      'first QR key still binds after second code opened',
      () => credential.readKeys(storeId).devices[lateQrDevice]?.keyId === firstKeyId,
    );
    // Cap enforcement & expired pruning in openPairing().
    const preCap = credential.readKeys(storeId);
    preCap.pending['expiredKey'] = {
      k: b64u(new Uint8Array(32)),
      keyId: 'expiredKey',
      at: Date.now() - 1_000_000,
      expiresAt: Date.now() - 1,
    };
    for (let i = 0; i < 10; i++) {
      const kid = b64u(new Uint8Array([i, 1, 2, 3, 4, 5, 6, 7]));
      preCap.pending[kid] = {
        k: b64u(new Uint8Array(32)),
        keyId: kid,
        at: Date.now() - (20 - i) * 1000,
        expiresAt: Date.now() + 300_000,
      };
    }
    credential.writeKeys(preCap);
    (connectConnector as any).keys = null;
    resetPairOpenBudget();
    assertEqualOrThrow(
      (await staff('POST', '/api/connect/pairing', owner.token, {})).status,
      200,
      'openPairing prunes expired entries and enforces cap',
    );
    const cappedPending = credential.readKeys(storeId).pending;
    assertEqualOrThrow(cappedPending['expiredKey'], undefined, 'expired pending key is pruned');
    assertOrThrow(
      Object.keys(cappedPending).length <= 10,
      'pending keys map is capped at 10 entries',
    );
    // revokeAll clears prior keys.pending and keys.devices.
    resetPairOpenBudget();
    assertEqualOrThrow(
      (await staff('POST', '/api/connect/pairing', owner.token, { revoke_all: true })).status,
      200,
      'revokeAll opens fresh pairing',
    );
    const revokeKeyId = server.last('pair.open')!.payload.key_id as string;
    const afterRevokeOpen = credential.readKeys(storeId);
    assertEqualOrThrow(
      Object.keys(afterRevokeOpen.devices).length,
      0,
      'revokeAll clears paired devices',
    );
    assertEqualOrThrow(
      JSON.stringify(Object.keys(afterRevokeOpen.pending)),
      JSON.stringify([revokeKeyId]),
      'revokeAll clears prior pending keys and keeps only the new one',
    );

    // 2. hello.devices reconnect reconciliation: offline QR pairing binds on reconnect,
    //    and offline revocation deletes a confirmed key immediately (no 150s grace).
    const offlineQrDevice = 'dddddddddddddddd';
    server.helloDevices = [
      {
        device_id: offlineQrDevice,
        name: 'Offline QR Phone',
        platform: 'android',
        key_id: revokeKeyId,
        created_at: Date.now(),
        last_used_day: null,
      },
    ];
    server.devices = [...server.helloDevices];
    const connCountBeforeHello = server.connections;
    const listCountBeforeHello = server.seen.filter((s) => s.type === 'devices.list').length;
    connectConnector.resume();
    await until(
      'reconnects with hello.devices',
      () =>
        server.connections === connCountBeforeHello + 1 &&
        connectConnector.status().connection === 'connected',
    );
    assertEqualOrThrow(
      server.seen.filter((s) => s.type === 'devices.list').length,
      listCountBeforeHello,
      'hello.devices reconciles without a redundant devices.list round-trip',
    );
    assertEqualOrThrow(
      credential.readKeys(storeId).devices[offlineQrDevice]?.keyId,
      revokeKeyId,
      'offline QR pairing binds K_dev on reconnect via hello.devices',
    );
    assertEqualOrThrow(
      credential.readKeys(storeId).devices[offlineQrDevice]?.unconfirmed,
      undefined,
      'QR-bound key is confirmed immediately',
    );
    {
      const reply = await server.ask('report.get', {
        rid: b64u(new Uint8Array(randomBytes(16))),
        device_id: offlineQrDevice,
        kid: revokeKeyId,
        query: { view: 'dashboard' },
      });
      assertEqualOrThrow(
        reply.ok,
        true,
        'offline-paired QR phone can fetch reports immediately after reconnect',
      );
    }

    // Revoke that confirmed device while POS is offline; reconnect must drop K_dev immediately (< 150s).
    server.helloDevices = [];
    server.devices = [];
    const connCountBeforeRevokeSync = server.connections;
    connectConnector.resume();
    await until(
      'reconnects after offline revoke',
      () =>
        server.connections === connCountBeforeRevokeSync + 1 &&
        connectConnector.status().connection === 'connected',
    );
    assertEqualOrThrow(
      credential.readKeys(storeId).devices[offlineQrDevice],
      undefined,
      'confirmed device revoked offline is deleted immediately on reconnect without waiting 150s',
    );

    // 3. Fallback to devices.list when hello omits `devices`.
    resetPairOpenBudget();
    assertEqualOrThrow(
      (await staff('POST', '/api/connect/pairing', owner.token, {})).status,
      200,
      'QR opens for devices.list fallback check',
    );
    const fallbackKeyId = server.last('pair.open')!.payload.key_id as string;
    const fallbackDevice = 'eeeeeeeeeeeeeeee';
    server.helloDevices = undefined;
    server.devices = [
      {
        device_id: fallbackDevice,
        name: 'Fallback Phone',
        platform: 'ios',
        key_id: fallbackKeyId,
        created_at: Date.now(),
        last_used_day: null,
      },
    ];
    const connCountBeforeFallback = server.connections;
    connectConnector.resume();
    await until(
      'reconnects and falls back to devices.list',
      () =>
        server.connections === connCountBeforeFallback + 1 &&
        connectConnector.status().connection === 'connected',
    );
    assertEqualOrThrow(
      credential.readKeys(storeId).devices[fallbackDevice]?.keyId,
      fallbackKeyId,
      'onOpen falls back to devices.list when hello omits devices',
    );

    server.malformedDevicesList = true;
    const connCountBeforeMalformedFallback = server.connections;
    connectConnector.resume();
    await until(
      'reconnects with malformed devices.list fallback',
      () =>
        server.connections === connCountBeforeMalformedFallback + 1 &&
        connectConnector.status().connection === 'connected',
    );
    assertEqualOrThrow(
      credential.readKeys(storeId).devices[fallbackDevice]?.keyId,
      fallbackKeyId,
      'malformed devices.list fallback during onOpen does not wipe existing device keys',
    );
    const malformedListRes = await staff('GET', '/api/connect/devices', owner.token);
    assertEqualOrThrow(malformedListRes.status, 502, 'malformed devices.list returns 502');
    assertEqualOrThrow(malformedListRes.body.code, 'bad_reply', 'as bad_reply');
    assertEqualOrThrow(
      credential.readKeys(storeId).devices[fallbackDevice]?.keyId,
      fallbackKeyId,
      'malformed devices.list in listDevices does not wipe existing device keys',
    );
    server.malformedDevicesList = false;

    const preDisconnectList = await staff('GET', '/api/connect/devices', owner.token);
    assertEqualOrThrow(preDisconnectList.status, 200, 'listDevices populates cache');
    assertEqualOrThrow(
      preDisconnectList.body.devices.length,
      1,
      'cache holds pre-disconnect device list',
    );
    const rotatedDevice = 'ffffffffffffffff';
    server.helloDevices = [
      {
        device_id: fallbackDevice,
        name: 'Fallback Phone',
        platform: 'ios',
        key_id: fallbackKeyId,
        created_at: Date.now(),
        last_used_day: null,
      },
      {
        device_id: rotatedDevice,
        name: 'Post-Reconnect Phone',
        platform: 'android',
        key_id: b64u(new Uint8Array(8)),
        created_at: Date.now(),
        last_used_day: null,
      },
    ];
    const connCountBeforeFastDrop = server.connections;
    server.conn.terminate();
    await until(
      'disconnect clears socket state',
      () => connectConnector.status().connection === 'disconnected',
    );
    const whileDisconnected = await staff('GET', '/api/connect/devices', owner.token);
    assertEqualOrThrow(
      whileDisconnected.status,
      409,
      'listDevices does not return cached pre-disconnect devices while disconnected',
    );
    const listCountBeforeDrop = server.seen.filter((s) => s.type === 'devices.list').length;
    await until(
      'fast reconnect completes with updated hello.devices',
      () =>
        server.connections === connCountBeforeFastDrop + 1 &&
        connectConnector.status().connection === 'connected',
    );
    const postReconnectList = await staff('GET', '/api/connect/devices', owner.token);
    assertEqualOrThrow(postReconnectList.status, 200, 'listDevices succeeds after reconnect');
    assertEqualOrThrow(
      postReconnectList.body.devices.length,
      2,
      'listDevices reflects devices reconciled on reconnect instead of stale cache',
    );
    assertEqualOrThrow(
      server.seen.filter((s) => s.type === 'devices.list').length,
      listCountBeforeDrop,
      'onOpen hello.devices reconciliation warms deviceCache without an extra devices.list call',
    );

    // 4. decide(approve: true) keeps K_dev on pos_timeout/store_offline (with unconfirmed grace),
    //    confirms it via hello.devices, prunes unconfirmed keys past grace, and deletes on definite error.
    server.helloDevices = [];
    server.devices = [];
    const uncertainDevice = '1111111111111111';
    const uncertain = await manualAttemptReady(uncertainDevice, 'Uncertain Phone');
    server.decisionMode = 'pos_timeout';
    result = await staff('POST', '/api/connect/pairing/decision', owner.token, {
      attempt_id: uncertain.attemptId,
      approve: true,
    });
    server.decisionMode = 'ok';
    assertEqualOrThrow(result.status, 504, 'pos_timeout decision surfaces timeout error');
    const uncertainKey = credential.readKeys(storeId).devices[uncertainDevice];
    assertOrThrow(
      Boolean(uncertainKey && uncertainKey.unconfirmed === true),
      'K_dev is kept as unconfirmed on pos_timeout transport uncertainty',
    );
    // Within 150s grace window, empty hello.devices preserves the unconfirmed manual key.
    const connCountBeforeGrace = server.connections;
    connectConnector.resume();
    await until(
      'reconnects within grace window',
      () =>
        server.connections === connCountBeforeGrace + 1 &&
        connectConnector.status().connection === 'connected',
    );
    assertOrThrow(
      Boolean(credential.readKeys(storeId).devices[uncertainDevice]?.unconfirmed),
      'unconfirmed manual key survives within the 150s grace window',
    );
    // Once hello.devices confirms it, unconfirmed is cleared.
    server.helloDevices = [
      {
        device_id: uncertainDevice,
        name: 'Uncertain Phone',
        platform: 'ios',
        key_id: uncertainKey.keyId,
        created_at: Date.now(),
        last_used_day: null,
      },
    ];
    const connCountBeforeConfirm = server.connections;
    connectConnector.resume();
    await until(
      'reconnects and confirms unconfirmed manual key',
      () =>
        server.connections === connCountBeforeConfirm + 1 &&
        connectConnector.status().connection === 'connected',
    );
    assertEqualOrThrow(
      credential.readKeys(storeId).devices[uncertainDevice]?.unconfirmed,
      undefined,
      'hello.devices clears unconfirmed flag once server confirms the device',
    );
    // An unconfirmed key past the 150s grace window is pruned when absent from hello.devices.
    const staleUnconfirmed = '2222222222222222';
    const withExpiredUnconfirmed = credential.readKeys(storeId);
    withExpiredUnconfirmed.devices[staleUnconfirmed] = {
      k: b64u(new Uint8Array(32)),
      keyId: b64u(new Uint8Array(8)),
      at: Date.now() - (shared.LIMITS.attemptDeadlineMs + 31_000),
      unconfirmed: true,
    };
    credential.writeKeys(withExpiredUnconfirmed);
    (connectConnector as any).keys = null;
    server.helloDevices = [];
    server.devices = [];
    const connCountBeforePrune = server.connections;
    connectConnector.resume();
    await until(
      'reconnects to prune expired unconfirmed key',
      () =>
        server.connections === connCountBeforePrune + 1 &&
        connectConnector.status().connection === 'connected',
    );
    assertEqualOrThrow(
      credential.readKeys(storeId).devices[staleUnconfirmed],
      undefined,
      'unconfirmed manual key past 150s grace window is pruned',
    );

    // Definite rejection (pair_expired) deletes K_dev immediately.
    const rejectedDevice = '3333333333333333';
    const rejectedAttempt = await manualAttemptReady(rejectedDevice, 'Expired Phone');
    server.decisionMode = 'pair_expired';
    result = await staff('POST', '/api/connect/pairing/decision', owner.token, {
      attempt_id: rejectedAttempt.attemptId,
      approve: true,
    });
    server.decisionMode = 'ok';
    assertEqualOrThrow(result.status, 410, 'definite rejection returns server error status');
    assertEqualOrThrow(
      credential.readKeys(storeId).devices[rejectedDevice],
      undefined,
      'K_dev is removed on definite pair.decision rejection',
    );
    server.helloDevices = undefined;
  }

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

  // ── Stale-key race: forgetEnrollment() during in-flight pair.decision ─────
  {
    const {
      clearConnectEnrollment,
      saveConnectEnrollment,
    } = require('../main/services/connect/settings');
    (connectConnector as any).pairOpenTokens = shared.LIMITS.pairOpenBurst;
    (connectConnector as any).pairOpenStamp = Date.now();
    const openRes = await staff('POST', '/api/connect/pairing', owner.token, {});
    assertEqualOrThrow(openRes.status, 200, 'pairing opens for stale-key race check');
    const raceStoreId = renewed.storeId;
    const raceDevice = '4444444444444444';
    const raceAttempt = raceStoreId + hex(8);
    const claim = await server.ask('pair.claim', {
      attempt_id: raceAttempt,
      device_id: raceDevice,
      device_name: 'Race Phone',
      platform: 'ios',
    });
    assertEqualOrThrow(claim.ok, true, 'race claim accepted');
    const ska = createECDH('prime256v1');
    ska.generateKeys();
    const reveal = await server.ask('pair.reveal', {
      attempt_id: raceAttempt,
      pka: b64u(new Uint8Array(ska.getPublicKey())),
      na: b64u(new Uint8Array(randomBytes(16))),
    });
    assertEqualOrThrow(reveal.ok, true, 'race reveal accepted');
    (connectConnector as any).reconcile = () => {};
    try {
      server.decisionMode = 'pair_expired';
      server.onDecisionHook = async () => {
        db().transaction(() => clearConnectEnrollment())();
        enroll.forgetEnrollment();
      };
      const raceResult = await staff('POST', '/api/connect/pairing/decision', owner.token, {
        attempt_id: raceAttempt,
        approve: true,
      });
      assertEqualOrThrow(raceResult.status, 410, 'raced decision surfaces server rejection');
      assertEqualOrThrow(
        fs.existsSync(path.join(userData, 'connect-keys.bin')),
        false,
        'stale keys are not written back to connect-keys.bin after forgetEnrollment()',
      );
    } finally {
      server.decisionMode = 'ok';
      server.onDecisionHook = null;
      credential.saveCredential(renewed);
      db().transaction(() => saveConnectEnrollment(renewed.storeId, renewed.origin))();
      delete (connectConnector as any).reconcile;
    }
  }

  // ── Turning it off ────────────────────────────────────────────────────────
  result = await staff('PUT', '/api/connect/enabled', owner.token, { enabled: false });
  assertEqualOrThrow(result.body.connection, 'disabled', 'turning it off disconnects');
  await until('the socket closes', () => !server.conn);
  const all =
    JSON.stringify(db().prepare('SELECT * FROM settings').all()) +
    JSON.stringify(db().prepare('SELECT * FROM audit_log').all());
  const renewedSecret = shared.parseCredential(renewed.credential)!.secret;
  assertOrThrow(
    !all.includes(renewedSecret) && !all.includes(secret),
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

  // ── SSRF / DNS-pinning and oversized-response guards on enrollment & WebSocket ──
  assertOrThrow(
    enrolCalls.length > 0 &&
      enrolCalls.every(
        (call) => call.options?.lookup === publicLookup && call.options?.agent === false,
      ),
    'enrollment pins outbound HTTPS requests with publicLookup and disables pooled agents',
  );
  assertOrThrow(
    TestWebSocket.options.length > 0 &&
      TestWebSocket.options.every(
        (opt) => opt?.lookup === publicLookup && opt?.followRedirects === false,
      ),
    'FloConnect WebSocket pins outbound connections with publicLookup and disables redirects',
  );
  for (const badHost of ['https://metadata.google.internal', 'https://printer.local']) {
    const res = await staff('PUT', '/api/connect/server', owner.token, { url: badHost });
    assertEqualOrThrow(res.status, 400, `private hostname rejected: ${badHost}`);
    assertEqualOrThrow(res.body.code, 'invalid_server_url', `invalid_server_url for ${badHost}`);
  }
  {
    db_.upsertSettings({
      connect_enabled: '1',
      connect_server_url: 'https://ssrf-check.example.com',
      connect_store_id: '',
      connect_enrolled_origin: '',
    });
    credential.deleteCredential();
    enroll.clearEnrollFailure();
    privateLookupError = null;
    enrolMode = 'private_dns';
    let privateErr: any = null;
    try {
      await enroll.enrollNow();
    } catch (err) {
      privateErr = err;
    }
    assertOrThrow(
      privateLookupError instanceof Error,
      'publicLookup rejects private/loopback IP with an error',
    );
    assertEqualOrThrow(
      privateErr?.code,
      'unreachable',
      'enrollment fails closed when publicLookup rejects private/loopback resolution',
    );
    enroll.clearEnrollFailure();
    oversizedDestroyed = false;
    enrolMode = 'oversized';
    let oversizedErr: any = null;
    try {
      await enroll.enrollNow();
    } catch (err) {
      oversizedErr = err;
    }
    assertEqualOrThrow(
      oversizedErr?.code,
      'enroll_failed',
      'oversized enrollment reply is rejected',
    );
    assertEqualOrThrow(
      oversizedDestroyed,
      true,
      'oversized enrollment response stream is destroyed at the byte limit',
    );

    // Valid-looking 201 JSON prefix padded beyond MAX_REPLY_BYTES must be rejected without saving.
    enroll.clearEnrollFailure();
    oversizedDestroyed = false;
    enrolMode = 'oversized_valid_prefix';
    let prefixErr: any = null;
    try {
      await enroll.enrollNow();
    } catch (err) {
      prefixErr = err;
    }
    assertEqualOrThrow(
      prefixErr?.code,
      'enroll_failed',
      'valid-looking 201 prefix exceeding MAX_REPLY_BYTES is rejected',
    );
    assertEqualOrThrow(
      oversizedDestroyed,
      true,
      'oversized valid-prefix response stream is destroyed',
    );
    assertEqualOrThrow(
      credential.readCredential(),
      null,
      'oversized valid-prefix reply never persists a credential',
    );

    // Oversized 426 / 429 replies preserve protocol status semantics and destroy the stream.
    credential.deleteCredential();
    enroll.clearEnrollFailure();
    oversizedDestroyed = false;
    enrolMode = 'oversized_426';
    let oversized426Err: any = null;
    try {
      await enroll.enrollNow();
    } catch (err) {
      oversized426Err = err;
    }
    assertEqualOrThrow(
      oversized426Err?.code,
      'update_required',
      'oversized 426 enrollment reply preserves update_required status error',
    );
    assertEqualOrThrow(
      oversizedDestroyed,
      true,
      'oversized 426 enrollment response stream is destroyed',
    );
    db_.upsertSettings({ connect_stop: '' });

    enroll.clearEnrollFailure();
    oversizedDestroyed = false;
    enrolMode = 'oversized_429';
    let oversized429Err: any = null;
    try {
      await enroll.enrollNow();
    } catch (err) {
      oversized429Err = err;
    }
    assertEqualOrThrow(
      oversized429Err?.code,
      'rate_limited',
      'oversized 429 enrollment reply preserves rate_limited status error',
    );
    assertEqualOrThrow(
      oversizedDestroyed,
      true,
      'oversized 429 enrollment response stream is destroyed',
    );

    // Premature socket truncation without end fails closed and never persists a credential.
    enroll.clearEnrollFailure();
    enrolMode = 'premature_close';
    let prematureErr: any = null;
    try {
      await enroll.enrollNow();
    } catch (err) {
      prematureErr = err;
    }
    assertEqualOrThrow(
      prematureErr?.code,
      'unreachable',
      'premature enrollment socket close without end fails closed as unreachable',
    );
    assertEqualOrThrow(
      credential.readCredential(),
      null,
      'premature enrollment socket close persists no credential',
    );

    // Complete 201 reply of exactly MAX_REPLY_BYTES succeeds on normal end.
    enroll.clearEnrollFailure();
    enrolMode = 'exact_limit';
    await enroll.enrollNow();
    assertOrThrow(
      credential.readCredential()?.origin === 'https://ssrf-check.example.com',
      'complete enrollment reply at exactly MAX_REPLY_BYTES succeeds',
    );

    // Real WebSocket handshake enforces publicLookup before opening a TCP socket.
    const connectionsBefore = server.connections;
    TestWebSocket.passthroughLookup = true;
    try {
      connectConnector.settingsChanged();
      await until(
        'real WebSocket lookup rejects loopback target',
        () => connectConnector.status().last_error === 'unreachable',
        3000,
      );
      assertEqualOrThrow(
        server.connections,
        connectionsBefore,
        'WebSocket handshake blocked by publicLookup never reaches loopback server',
      );
    } finally {
      TestWebSocket.passthroughLookup = false;
    }

    // Disallowed saved server URL after upgrade fails closed: no silent fallback to connect.flo.best,
    // and existing credential + pairing keys remain intact until the owner chooses a valid server.
    const legacyStoreId = hex(12);
    const legacyCred = {
      storeId: legacyStoreId,
      credential: `flo_cn_${legacyStoreId}_${randomBytes(32).toString('base64url')}`,
      origin: 'https://legacy.internal',
    };
    credential.saveCredential(legacyCred);
    credential.writeKeys({
      storeId: legacyStoreId,
      devices: {
        '0123456789abcdef': { k: b64u(randomBytes(32)), keyId: 'aaaaaaaaaaa', at: Date.now() },
      },
      pending: {},
    });
    db_.upsertSettings({
      connect_enabled: '1',
      connect_server_url: 'https://legacy.internal',
      connect_store_id: legacyStoreId,
      connect_enrolled_origin: 'https://legacy.internal',
    });
    const enrolsBeforeLegacy = enrolCalls.length;
    const connsBeforeLegacy = server.connections;
    enroll.clearEnrollFailure();
    connectConnector.settingsChanged();
    await until(
      'disallowed saved URL surfaces invalid_server_url',
      () => connectConnector.status().last_error === 'invalid_server_url',
    );
    await flushEventLoop();
    const legacyStatus = connectConnector.status();
    assertEqualOrThrow(
      legacyStatus.connection,
      'disconnected',
      'disallowed saved URL stays disconnected',
    );
    assertEqualOrThrow(
      legacyStatus.server_url,
      'https://legacy.internal',
      'disallowed saved URL is not replaced with default hosted origin',
    );
    assertEqualOrThrow(
      legacyStatus.last_error,
      'invalid_server_url',
      'disallowed saved URL surfaces invalid_server_url',
    );
    assertEqualOrThrow(
      enrolCalls.length,
      enrolsBeforeLegacy,
      'disallowed saved URL triggers no enrollment to connect.flo.best',
    );
    assertEqualOrThrow(
      server.connections,
      connsBeforeLegacy,
      'disallowed saved URL opens no WebSocket connection',
    );
    let legacyEnrollErr: any = null;
    try {
      await enroll.enrollNow();
    } catch (err) {
      legacyEnrollErr = err;
    }
    assertEqualOrThrow(
      legacyEnrollErr?.code,
      'invalid_server_url',
      'enrollNow refuses disallowed saved URL',
    );
    assertEqualOrThrow(
      credential.readCredential()?.credential,
      legacyCred.credential,
      'existing credential is preserved when saved URL is disallowed',
    );
    assertOrThrow(
      Boolean(credential.readKeys(legacyStoreId).devices['0123456789abcdef']),
      'existing pairing keys are preserved when saved URL is disallowed',
    );

    enrolMode = 'ok';
    enroll.clearEnrollFailure();
    credential.deleteCredential();
    credential.deleteKeys();
    db_.upsertSettings({ connect_enabled: '0', connect_server_url: '' });
  }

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
