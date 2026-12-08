/**
 * The ordering gateway: its protocol, the reference gateway in gateway/, and the
 * POS connector, run against each other. Covers enrollment, domain checks, the
 * menu replica, order submission, order tracking, API relay and its allow-list,
 * revocation, restore, Offline mode and Demo mode.
 *
 * Usage: node tests/run-electron-node-test.cjs tests/gateway.test.ts
 */
const Module = require('module');
const originalLoad = Module._load;
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const net = require('net');
const { EventEmitter } = require('events');
const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'flo-gateway-'));
const gatewayData = fs.mkdtempSync(path.join(os.tmpdir(), 'flo-gateway-data-'));
const electronApp = { isPackaged: true, getPath: () => userData, getVersion: () => '9.9.9-test' };
Module._load = function (request: string, parent: unknown, isMain: boolean) {
  if (request === 'electron')
    return {
      app: electronApp,
      safeStorage: {
        isEncryptionAvailable: () => true,
        encryptString: (value: string) => Buffer.from(`enc:${value}`, 'utf8'),
        decryptString: (value: Buffer) => value.toString('utf8').replace(/^enc:/, ''),
      },
    };
  return originalLoad.apply(this, [request, parent, isMain]);
};
process.env.NODE_ENV = 'test';
process.env.PORT = String(20_000 + Math.floor(Math.random() * 20_000));
delete process.env.JWT_SECRET;
process.env.FLO_E2E_DB_PATH = path.join(userData, 'flo.db');
delete process.env.FLO_MATRIX_OFFLINE;

const { WebSocket } = require('ws');
const jwt = require('jsonwebtoken');
const { seedOwnerUser, assertOrThrow, assertEqualOrThrow, now } = require('./helpers/test-setup');
const db_ = require('../main/db');
const { startServer, stopServer } = require('../main/server');
const { getServerPort } = require('../main/server-state');
const { getJWTSecret } = require('../main/routes/auth');
const shared = require('../shared/gateway-protocol');
const { Gateway } = require('../gateway/src/server');
const { Hub } = require('../gateway/src/hub');
const { RateLimiter } = require('../gateway/src/limits');
const { loadConfig } = require('../gateway/src/config');
const channel = require('../main/services/channel-orders');
const {
  GatewayConnector,
  gatewayConnector,
  trackingStatus,
  connectUrl,
} = require('../main/services/gateway/connector');
const service = require('../main/services/gateway/service');
const credential = require('../main/services/gateway/credential');
const {
  checkApiRequest,
  forwardApiRequest,
  ForwardError,
  GATEWAY_RELAY_HEADER,
  verifyGatewayRelayKey,
} = require('../main/services/gateway/api-forward');
const { buildPublicMenu, diffMenu } = require('../main/services/gateway/menu');
const {
  clearEnrollment,
  normalizeGatewayUrl,
  readGatewaySettings,
  saveEnrollment,
} = require('../main/services/gateway/settings');
const { sanitizeLogTail } = require('../main/lib/log-sanitizer');
const { emitDomainEvent } = require('../main/services/domain-events');
const { readAlertFeed } = require('../main/services/sounds');
const { createApiKey } = require('../main/services/integrations/keys');
const { activateDemoRuntime, deactivateDemoRuntime } = require('../main/demo/runtime');

const db = () => db_.getDatabase();
const one = (sql: string, ...params: unknown[]): any =>
  db()
    .prepare(sql)
    .get(...params);
const run = (sql: string, ...params: unknown[]) =>
  db()
    .prepare(sql)
    .run(...params);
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

/** A request with a chosen Host header, which fetch does not allow. */
function request(
  port: number,
  method: string,
  url: string,
  options: { host?: string; headers?: Record<string, string>; body?: unknown } = {},
): Promise<{ status: number; body: any; headers: Record<string, any> }> {
  return new Promise((resolve, reject) => {
    const payload = options.body === undefined ? undefined : JSON.stringify(options.body);
    const req = http.request(
      {
        host: '127.0.0.1',
        port,
        method,
        path: url,
        headers: {
          ...(options.host ? { Host: options.host } : {}),
          ...(payload
            ? {
                'Content-Type': 'application/json',
                'Content-Length': String(Buffer.byteLength(payload)),
              }
            : {}),
          ...options.headers,
        },
      },
      (res: any) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          let body: any = text;
          try {
            body = JSON.parse(text);
          } catch {
            // not JSON
          }
          resolve({ status: res.statusCode, body, headers: res.headers });
        });
      },
    );
    req.on('error', reject);
    req.end(payload);
  });
}

let base = '';
async function staff(method: string, url: string, token: string, body?: unknown) {
  const response = await fetch(`${base}${url}`, {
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

let sequence = 0;
const submission = (overrides: Record<string, unknown> = {}) => ({
  gateway_order_id: `gw-${(sequence += 1)}`,
  source: 'qr',
  order_type: 'dine_in',
  table_id: 't1',
  items: [{ product_id: 'p1', quantity: 2 }],
  ...overrides,
});

const SETUP_CODE = 'setup-code-for-the-test-gateway-0001';
const ASK_KEY = 'tls-ask-key-for-the-test-gateway-0001';
const DOMAIN = 'order.mycafe.test';

async function main() {
  // ── The protocol and its guards ───────────────────────────────────────────
  for (const [input, expected] of [
    ['order.mycafe.com', 'order.mycafe.com'],
    ['  Order.MyCafe.COM ', 'order.mycafe.com'],
    ['café.example', 'xn--caf-dma.example'],
    ['mycafe.com.', 'mycafe.com'],
    ['localhost', null],
    ['10.0.0.1', null],
    ['1.2.3.4.5', null],
    ['order.mycafe.com:8443', null],
    ['order.mycafe.com/menu', null],
    ['user@mycafe.com', null],
    ['https://order.mycafe.com', null],
    ['-bad.example.com', null],
    ['bad-.example.com', null],
    ['a..example.com', null],
    ['has space.example.com', null],
    ['[::1]', null],
    ['a.123', null],
    [`${'a'.repeat(64)}.example.com`, null],
    [`${'a.'.repeat(130)}com`, null],
    ['', null],
    [42, null],
  ] as const) {
    assertEqualOrThrow(shared.normalizeStoreDomain(input), expected, `domain ${String(input)}`);
  }
  assertEqualOrThrow(
    normalizeGatewayUrl('https://gw.example.com'),
    'https://gw.example.com',
    'https',
  );
  assertEqualOrThrow(
    normalizeGatewayUrl('https://gw.example.com/'),
    'https://gw.example.com',
    'slash',
  );
  for (const packagedRefused of [
    'http://127.0.0.1:8787',
    'http://localhost:631',
    'http://[::1]:8787',
    'https://169.254.169.254',
    'https://10.0.0.1:8443',
    'https://[fe80::1]',
  ]) {
    assertEqualOrThrow(
      normalizeGatewayUrl(packagedRefused),
      null,
      `packaged build refuses loopback/private gateway address: ${packagedRefused}`,
    );
  }
  electronApp.isPackaged = false;
  assertEqualOrThrow(
    normalizeGatewayUrl('http://127.0.0.1:8787'),
    'http://127.0.0.1:8787',
    'an unpackaged gateway on this computer may use http',
  );
  for (const bad of [
    'http://gw.example.com',
    'https://user:pass@gw.example.com',
    'https://gw.example.com/path',
    'https://gw.example.com/?a=1',
    'ftp://gw.example.com',
    'not a url',
    `https://${'a'.repeat(300)}.com`,
  ]) {
    assertEqualOrThrow(
      normalizeGatewayUrl(bad),
      null,
      `refused gateway address: ${bad.slice(0, 40)}`,
    );
  }
  assertEqualOrThrow(
    connectUrl('https://gw.example.com'),
    'wss://gw.example.com/v1/pos/connect',
    'wss',
  );
  assertEqualOrThrow(
    connectUrl('http://127.0.0.1:1'),
    'ws://127.0.0.1:1/v1/pos/connect',
    'ws on loopback',
  );
  assertEqualOrThrow(shared.parseFrame('not json'), null, 'garbage is not a frame');
  assertEqualOrThrow(shared.parseFrame('{"v":2,"id":"a","type":"ping"}'), null, 'another version');
  assertEqualOrThrow(shared.parseFrame('{"v":1,"type":"ping"}'), null, 'a request needs an id');
  assertOrThrow(shared.parseFrame('{"v":1,"id":"a","type":"ping","payload":{}}'), 'a request');
  assertOrThrow(shared.parseFrame('{"v":1,"type":"reply","re":"a","ok":true}'), 'a reply');

  const limiter = new RateLimiter(2, 1000, () => 0);
  assertOrThrow(limiter.hit('a') && limiter.hit('a') && !limiter.hit('a'), 'a limit holds');
  assertOrThrow(limiter.hit('b'), 'and is per key');

  const secretCredential = `flo_gw_0123456789abcdef_${'Z9_-'.repeat(11)}`;
  const logged = sanitizeLogTail(
    `enroll failed ${secretCredential} Authorization: Bearer ${SETUP_CODE} {"setup_code":"${SETUP_CODE}"}`,
  );
  assertOrThrow(
    !logged.includes(secretCredential) &&
      !logged.includes(SETUP_CODE) &&
      !logged.includes('Z9_-Z9_-'),
    `logs never carry a credential or setup code: ${logged}`,
  );

  for (const [row, expected] of [
    [{ status: 'pending_review', order_status: null }, 'received'],
    [{ status: 'accepted', order_status: 'pending' }, 'accepted'],
    [{ status: 'accepted', order_status: 'preparing' }, 'preparing'],
    [{ status: 'accepted', order_status: 'ready' }, 'ready'],
    [{ status: 'accepted', order_status: 'served' }, 'completed'],
    [{ status: 'accepted', order_status: 'cancelled' }, 'cancelled'],
    [{ status: 'rejected', order_status: null }, 'rejected'],
    [{ status: 'expired', order_status: null }, 'expired'],
  ] as const) {
    assertEqualOrThrow(trackingStatus(row), expected, `tracking ${row.status}/${row.order_status}`);
  }

  // The allow-list: only the integration API, nothing else on this computer.
  const goodKey = `Bearer flo_ik_0123456789ab_${'a'.repeat(48)}`;
  const apiRequest = (overrides: Record<string, unknown> = {}) => ({
    method: 'GET',
    path: '/api/integrations/v1/store',
    query: '',
    headers: { authorization: goodKey },
    body_base64: null,
    ...overrides,
  });
  const forwardRefusal = (input: unknown): string => {
    try {
      checkApiRequest(input as any);
    } catch (error: any) {
      assertOrThrow(error instanceof ForwardError, 'a refusal is a ForwardError');
      return error.code;
    }
    return 'allowed';
  };
  assertEqualOrThrow(forwardRefusal(apiRequest()), 'allowed', 'the integration API is reachable');
  assertEqualOrThrow(
    forwardRefusal(
      apiRequest({ path: '/api/integrations/v1/orders', method: 'POST', body_base64: 'e30=' }),
    ),
    'allowed',
    'writes are reachable',
  );
  for (const [input, code] of [
    [apiRequest({ path: '/api/orders' }), 'path_not_allowed'],
    [apiRequest({ path: '/api/auth/login' }), 'path_not_allowed'],
    [apiRequest({ path: '/api/integrations' }), 'path_not_allowed'],
    [apiRequest({ path: '/api/integrations/v1/../../auth/login' }), 'path_not_allowed'],
    [apiRequest({ path: '/api/integrations/v1//x' }), 'path_not_allowed'],
    [apiRequest({ path: '/api/integrations/v1/%2e%2e/auth' }), 'path_not_allowed'],
    [apiRequest({ path: '/api/integrations/v1/x\\y' }), 'path_not_allowed'],
    [apiRequest({ path: '/api/integrations/v1/x?y' }), 'path_not_allowed'],
    [apiRequest({ path: `/api/integrations/v1/${'a'.repeat(400)}` }), 'path_not_allowed'],
    [apiRequest({ path: '/API/integrations/v1/store' }), 'path_not_allowed'],
    [apiRequest({ method: 'TRACE' }), 'method_not_allowed'],
    [apiRequest({ method: 'CONNECT' }), 'method_not_allowed'],
    [apiRequest({ query: 'a=1&\nb=2' }), 'query_not_allowed'],
    [apiRequest({ query: 'x'.repeat(2000) }), 'query_not_allowed'],
    [apiRequest({ headers: {} }), 'invalid_api_key'],
    [
      apiRequest({ headers: { authorization: 'Bearer eyJhbGciOi.staff.token' } }),
      'invalid_api_key',
    ],
    [apiRequest({ headers: { authorization: 'Basic abc' } }), 'invalid_api_key'],
    [
      apiRequest({ headers: { authorization: goodKey, 'idempotency-key': 'bad key' } }),
      'invalid_request',
    ],
    [apiRequest({ body_base64: 'A'.repeat(400_000) }), 'body_too_large'],
    [null, 'invalid_request'],
  ] as const) {
    assertEqualOrThrow(
      forwardRefusal(input),
      code,
      `refused: ${JSON.stringify(input).slice(0, 80)}`,
    );
  }
  const forwarded = checkApiRequest(
    apiRequest({
      headers: {
        authorization: goodKey,
        'idempotency-key': 'k-1',
        cookie: 'staff=1',
        host: 'evil',
      },
      body_base64: 'e30=',
      method: 'POST',
    }) as any,
  );
  assertOrThrow(
    Object.keys(forwarded.headers).sort().join() === 'Authorization,Content-Type,Idempotency-Key',
    `only three headers travel: ${Object.keys(forwarded.headers)}`,
  );

  // ── The reference gateway, on its own ─────────────────────────────────────
  const dnsState = {
    cname: [] as string[],
    txt: [] as string[][],
  };
  const tlsState = { ready: false };
  const resolver = {
    resolveCname: async () => {
      if (dnsState.cname.length === 0) throw new Error('ENODATA');
      return dnsState.cname;
    },
    resolveTxt: async () => {
      if (dnsState.txt.length === 0) throw new Error('ENODATA');
      return dnsState.txt;
    },
    resolve4: async () => {
      throw new Error('ENODATA');
    },
    resolve6: async () => {
      throw new Error('ENODATA');
    },
  };
  const config = loadConfig({
    GATEWAY_HOST: '127.0.0.1',
    GATEWAY_PORT: '0',
    GATEWAY_DATA_DIR: gatewayData,
    GATEWAY_ENROLLMENT_TOKEN: SETUP_CODE,
    GATEWAY_TLS_ASK_KEY: ASK_KEY,
  });
  for (const bad of [
    { GATEWAY_HOST: '' },
    { GATEWAY_HOST: 'a.com', GATEWAY_PORT: '99999' },
    { GATEWAY_HOST: 'a.com', GATEWAY_ENROLLMENT_TOKEN: 'short' },
    { GATEWAY_HOST: 'a.com', GATEWAY_TLS_ASK_KEY: 'short' },
  ]) {
    let threw = false;
    try {
      loadConfig(bad);
    } catch {
      threw = true;
    }
    assertOrThrow(threw, `a bad configuration is refused: ${JSON.stringify(bad)}`);
  }

  const gateway = new Gateway(config, {
    resolver,
    tlsProbe: async () => tlsState.ready,
    verifyIntervalMs: 0,
  });
  const port: number = await gateway.listen();
  const gw = (method: string, url: string, options: any = {}) =>
    request(port, method, url, { host: '127.0.0.1', ...options });
  const asStore = (method: string, url: string, options: any = {}) =>
    request(port, method, url, { host: DOMAIN, ...options });

  let result = await gw('GET', '/healthz');
  assertEqualOrThrow(result.status, 200, 'the gateway answers');
  assertEqualOrThrow(
    (await request(port, 'GET', '/healthz', { host: 'unknown.example' })).status,
    404,
    'an unknown host gets nothing',
  );
  result = await gw('POST', '/v1/enroll', { body: { domain: DOMAIN } });
  assertEqualOrThrow(result.status, 401, 'enrollment needs the setup code');
  result = await gw('POST', '/v1/enroll', {
    headers: { Authorization: 'Bearer wrong-wrong-wrong-wrong-wrong' },
    body: { domain: DOMAIN },
  });
  assertEqualOrThrow(result.status, 401, 'a wrong setup code is refused');
  assertOrThrow(!JSON.stringify(result.body).includes(SETUP_CODE), 'and the reply never echoes it');
  for (const bad of ['localhost', '127.0.0.1', 'a.com:80', '']) {
    const refused = await gw('POST', '/v1/enroll', {
      headers: { Authorization: `Bearer ${SETUP_CODE}` },
      body: { domain: bad },
    });
    assertOrThrow(
      refused.status === 400 || refused.status === 429,
      `a bad domain is refused: ${bad} → ${refused.status}`,
    );
  }
  const refusedSelf = await gw('POST', '/v1/enroll', {
    headers: { Authorization: `Bearer ${SETUP_CODE}` },
    body: { domain: 'www.127.0.0.1' },
  });
  assertOrThrow(
    refusedSelf.status === 400 || refusedSelf.status === 429,
    'a subdomain of the gateway is refused',
  );

  const attacker = new Gateway(
    loadConfig({
      GATEWAY_HOST: '127.0.0.1',
      GATEWAY_PORT: '0',
      GATEWAY_DATA_DIR: fs.mkdtempSync(path.join(os.tmpdir(), 'flo-gateway-limit-')),
      GATEWAY_ENROLLMENT_TOKEN: SETUP_CODE,
    }),
    { resolver },
  );
  const attackerPort: number = await attacker.listen();
  const guesses = [];
  for (let index = 0; index < 14; index += 1) {
    guesses.push(
      (
        await request(attackerPort, 'POST', '/v1/enroll', {
          host: '127.0.0.1',
          headers: { Authorization: `Bearer guess-${index}-guess-guess-guess-guess` },
          body: { domain: DOMAIN },
        })
      ).status,
    );
  }
  assertOrThrow(
    guesses.slice(0, 10).every((status) => status === 401),
    'wrong codes are refused',
  );
  assertOrThrow(
    guesses.slice(10).every((status) => status === 429),
    'and then rate limited',
  );
  assertEqualOrThrow(
    (
      await request(attackerPort, 'POST', '/v1/enroll', {
        host: '127.0.0.1',
        headers: { Authorization: `Bearer ${SETUP_CODE}` },
        body: { domain: DOMAIN },
      })
    ).status,
    429,
    'even the right code waits out a guessing burst',
  );
  await attacker.close();

  result = await gw('POST', '/v1/enroll', {
    headers: { Authorization: `Bearer ${SETUP_CODE}` },
    body: { domain: DOMAIN },
  });
  assertEqualOrThrow(result.status, 201, `enroll: ${JSON.stringify(result.body)}`);
  const enrolled = result.body;
  assertOrThrow(
    new RegExp(`^flo_gw_${enrolled.store_id}_[A-Za-z0-9_-]{43}$`).test(enrolled.credential),
    'a credential names its store',
  );
  assertEqualOrThrow(enrolled.dns.cname.value, '127.0.0.1', 'the record points at the gateway');
  assertEqualOrThrow(enrolled.dns.txt.name, `_flo-verify.${DOMAIN}`, 'with a verification name');
  const stored = fs.readFileSync(path.join(gatewayData, 'stores.json'), 'utf8');
  assertOrThrow(
    !stored.includes(enrolled.credential.slice(`flo_gw_${enrolled.store_id}_`.length)),
    'the gateway keeps a hash only',
  );
  if (process.platform !== 'win32') {
    assertEqualOrThrow(
      fs.statSync(path.join(gatewayData, 'stores.json')).mode & 0o077,
      0,
      'in a private file',
    );
  }

  // Malformed URLs on upgrade and HTTP routes must return 400 without crashing the gateway.
  const rawTcp = (targetPort: number, payload: string): Promise<string> =>
    new Promise((resolve, reject) => {
      const sock = net.connect(targetPort, '127.0.0.1', () => sock.write(payload));
      let out = '';
      sock.on('data', (chunk: Buffer) => {
        out += chunk.toString('utf8');
      });
      sock.on('end', () => resolve(out));
      sock.on('close', () => resolve(out));
      sock.on('error', reject);
    });
  const badUpgrade = await rawTcp(
    port,
    'GET http://[ HTTP/1.1\r\nHost: 127.0.0.1\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n',
  );
  assertOrThrow(
    badUpgrade.startsWith('HTTP/1.1 400'),
    `malformed upgrade URL is refused cleanly: ${badUpgrade.slice(0, 40)}`,
  );
  const badRoute = await rawTcp(
    port,
    'GET http://[ HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n',
  );
  assertOrThrow(
    badRoute.startsWith('HTTP/1.1 400') && badRoute.includes('invalid_request'),
    `malformed route URL returns 400: ${badRoute.slice(0, 80)}`,
  );
  for (const rawBody of [null, []]) {
    const res = await gw('POST', '/v1/enroll', {
      headers: { Authorization: `Bearer ${SETUP_CODE}` },
      body: rawBody,
    });
    assertEqualOrThrow(
      res.status,
      400,
      `non-object JSON refused on enroll: ${JSON.stringify(rawBody)}`,
    );
    assertEqualOrThrow(res.body.error.code, 'invalid_json', 'with invalid_json code');
  }

  const asPos = (credentialValue: string) => ({
    headers: { Authorization: `Bearer ${credentialValue}` },
  });
  assertEqualOrThrow((await gw('GET', '/v1/pos/status')).status, 401, 'status needs a credential');
  assertEqualOrThrow(
    (await gw('GET', '/v1/pos/status', asPos(`flo_gw_${enrolled.store_id}_${'x'.repeat(43)}`)))
      .status,
    401,
    'a wrong secret is refused',
  );
  assertEqualOrThrow(
    (await gw('GET', '/v1/pos/status', asPos(`flo_gw_${'0'.repeat(16)}_${'x'.repeat(43)}`))).status,
    401,
    'an unknown store is refused the same way',
  );
  result = await gw('GET', '/v1/pos/status', asPos(enrolled.credential));
  assertEqualOrThrow(result.status, 200, 'status');
  assertEqualOrThrow(result.body.dns, 'pending', 'the domain is not verified yet');
  assertEqualOrThrow(result.body.connected, false, 'and the POS is not connected');

  // Domain checks: the gateway is the authority.
  result = await gw('POST', '/v1/pos/verify', asPos(enrolled.credential));
  assertEqualOrThrow(result.body.dns, 'failed', 'no records yet');
  assertEqualOrThrow(result.body.detail, 'no_records', 'and why');
  dnsState.cname = ['127.0.0.1.'];
  result = await gw('POST', '/v1/pos/verify', asPos(enrolled.credential));
  assertEqualOrThrow(result.body.detail, 'txt_missing', 'a CNAME alone is not enough');
  dnsState.txt = [['flo-verify=wrong']];
  result = await gw('POST', '/v1/pos/verify', asPos(enrolled.credential));
  assertEqualOrThrow(result.body.dns, 'failed', 'a wrong token is not enough');
  dnsState.txt = [[enrolled.dns.txt.value.slice(0, 20), enrolled.dns.txt.value.slice(20)]];
  result = await gw('POST', '/v1/pos/verify', asPos(enrolled.credential));
  assertEqualOrThrow(result.body.dns, 'ok', 'both records pass, even split in chunks');
  assertEqualOrThrow(result.body.tls, 'pending', 'a certificate may still be on its way');
  tlsState.ready = true;
  result = await gw('POST', '/v1/pos/verify', asPos(enrolled.credential));
  assertEqualOrThrow(result.body.tls, 'ok', 'and then it is ready');

  // The proxy asks before issuing a certificate.
  const ask = (domain: string, key = ASK_KEY) =>
    gw('GET', `/v1/tls/allow?domain=${encodeURIComponent(domain)}&key=${key}`);
  assertEqualOrThrow((await ask(DOMAIN)).status, 200, 'a verified domain gets a certificate');
  assertEqualOrThrow((await ask('127.0.0.1')).status, 200, 'and so does the gateway');
  assertEqualOrThrow((await ask('stranger.example.com')).status, 403, 'a stranger does not');
  assertEqualOrThrow((await ask(DOMAIN, 'wrong')).status, 403, 'nor anyone without the key');
  assertEqualOrThrow((await asStore('GET', '/v1/tls/allow')).status, 404, 'not on a store domain');
  assertEqualOrThrow(
    (
      await request(port, 'GET', `/v1/tls/allow?domain=${DOMAIN}&key=${ASK_KEY}`, {
        host: 'localhost',
      })
    ).status,
    200,
    'the proxy may ask from a local address, as it does in production',
  );
  assertEqualOrThrow(
    (await request(port, 'GET', `/v1/tls/allow?domain=${DOMAIN}&key=wrong`, { host: 'localhost' }))
      .status,
    403,
    'but only with its key',
  );
  assertEqualOrThrow(
    (await request(port, 'GET', '/healthz', { host: 'localhost' })).status,
    200,
    'and a health probe needs no host name',
  );

  // A store domain serves only its own public paths.
  assertEqualOrThrow(
    (await asStore('GET', '/v1/pos/status', asPos(enrolled.credential))).status,
    404,
    'no management on a store domain',
  );
  assertEqualOrThrow((await asStore('POST', '/v1/enroll')).status, 405, 'nor enrollment');
  result = await asStore('GET', '/api/v1/menu');
  assertEqualOrThrow(result.status, 503, 'no menu before the POS has sent one');
  assertEqualOrThrow(
    (await asStore('GET', '/api/v1/status')).body.connected,
    false,
    'the site reports the POS is away',
  );
  assertEqualOrThrow(
    (await asStore('POST', '/api/v1/menu', { body: {} })).status,
    405,
    'the public site is read-only',
  );
  assertOrThrow(
    (await asStore('GET', '/api/v1/status')).headers['cache-control'] === 'no-store',
    'and never cached',
  );

  // A rogue or broken POS cannot confuse the gateway.
  const rogue = async (frames: string[]) => {
    const socket = new WebSocket(`ws://127.0.0.1:${port}/v1/pos/connect`, {
      headers: { Authorization: `Bearer ${enrolled.credential}`, Host: '127.0.0.1' },
    });
    const received: any[] = [];
    let closed: number | null = null;
    let resolveDone!: () => void;
    const done = new Promise<void>((resolve) => {
      resolveDone = resolve;
    });
    const checkDone = () => {
      if (closed !== null || received.length >= frames.length) resolveDone();
    };
    socket.on('message', (data: Buffer) => {
      received.push(JSON.parse(data.toString()));
      checkDone();
    });
    socket.on('close', (code: number) => {
      closed = code;
      checkDone();
    });
    await new Promise((resolve, reject) => {
      socket.once('open', resolve);
      socket.once('error', reject);
    });
    for (const frame of frames) socket.send(frame);
    let watchdog: NodeJS.Timeout | undefined;
    await Promise.race([
      done,
      new Promise<void>((resolve) => {
        watchdog = setTimeout(resolve, 2_000);
      }),
    ]).finally(() => {
      if (watchdog) clearTimeout(watchdog);
    });
    const code = closed;
    if (code === null) {
      const closedPromise = new Promise<void>((resolve) => socket.once('close', () => resolve()));
      socket.close();
      await closedPromise;
    }
    return { received, closed: code };
  };
  let attempt = await rogue(['{"v":1,"id":"1","type":"nope","payload":{}}']);
  assertEqualOrThrow(attempt.received[0]?.error?.code, 'unknown_type', 'an unknown message type');
  attempt = await rogue([
    '{"v":1,"id":"1","type":"menu.delta","payload":{"base_version":0,"version":1,"changes":{}}}',
  ]);
  assertEqualOrThrow(
    attempt.received[0]?.error?.code,
    'base_mismatch',
    'a delta needs a snapshot first',
  );
  attempt = await rogue(['this is not json']);
  assertEqualOrThrow(attempt.closed, 1008, 'garbage closes the connection');
  attempt = await rogue([
    '{"v":1,"id":"1","type":"menu.snapshot","payload":{"version":1,"menu":{"store":{},"categories":[],"products":[],"addon_groups":[],"tables":[]}}}',
    '{"v":1,"id":"2","type":"menu.delta","payload":{"base_version":1,"version":2,"changes":{"products":{"upsert":5,"remove":[],"order":7}}}}',
  ]);
  assertEqualOrThrow(
    attempt.received[1]?.error?.code,
    'invalid_payload',
    'a malformed delta is refused',
  );
  await flushEventLoop();
  assertEqualOrThrow(
    await new Promise<number>((resolve) => {
      const socket = new WebSocket(`ws://127.0.0.1:${port}/v1/pos/connect`, {
        headers: { Authorization: 'Bearer flo_gw_nope', Host: '127.0.0.1' },
      });
      socket.on('unexpected-response', (_req: unknown, res: any) => resolve(res.statusCode));
      socket.on('error', () => undefined);
    }),
    401,
    'a connection without a credential is refused',
  );
  assertEqualOrThrow(
    await new Promise<number>((resolve) => {
      const socket = new WebSocket(`ws://127.0.0.1:${port}/v1/pos/connect`, {
        headers: { Authorization: `Bearer ${enrolled.credential}`, Host: DOMAIN },
      });
      socket.on('unexpected-response', (_req: unknown, res: any) => resolve(res.statusCode));
      socket.on('error', () => undefined);
    }),
    404,
    'and the POS channel exists only on the gateway host',
  );

  // Revoking removes the store without leaving zombie replicas or lastVerify state.
  const revokeSocket = new WebSocket(`ws://127.0.0.1:${port}/v1/pos/connect`, {
    headers: { Authorization: `Bearer ${enrolled.credential}`, Host: '127.0.0.1' },
  });
  await new Promise((resolve, reject) => {
    revokeSocket.once('open', resolve);
    revokeSocket.once('error', reject);
  });
  await gw('POST', '/v1/pos/verify', asPos(enrolled.credential));
  const revokedId = enrolled.store_id;
  const revokeSocketClosed = new Promise<void>((resolve) =>
    revokeSocket.once('close', () => resolve()),
  );
  result = await gw('DELETE', '/v1/pos/enrollment', asPos(enrolled.credential));
  assertEqualOrThrow(result.status, 200, 'revoke');
  if (revokeSocket.readyState !== WebSocket.CLOSED) await revokeSocketClosed;
  await flushEventLoop();
  assertEqualOrThrow(
    (gateway.hub as any).replicas.has(revokedId),
    false,
    'revoked socket close does not recreate a zombie replica',
  );
  assertEqualOrThrow(
    (gateway as any).lastVerify.has(revokedId),
    false,
    'revoke clears lastVerify entry',
  );
  assertEqualOrThrow(
    (await gw('GET', '/v1/pos/status', asPos(enrolled.credential))).status,
    401,
    'a revoked credential stops working',
  );
  assertEqualOrThrow(
    (await asStore('GET', '/api/v1/status')).status,
    404,
    'and the domain goes dark',
  );

  // ── The POS side ──────────────────────────────────────────────────────────
  db_.initDatabase();
  await startServer();
  base = `http://127.0.0.1:${getServerPort()}`;
  const owner = seedOwnerUser(db());
  const chefId = 'chef-gw-001';
  run(
    `INSERT INTO users (id, name, email, password, role, is_active, created_at, updated_at)
     VALUES (?, 'Chef', 'chef@test.local', 'x', 'chef', 1, ?, ?)`,
    chefId,
    now(),
    now(),
  );
  const chefToken = jwt.sign({ userId: chefId, role: 'chef' }, getJWTSecret(), { expiresIn: '1h' });
  db_.upsertSettings({
    country: 'US',
    currency: 'USD',
    timezone: 'America/New_York',
    business_name: 'Gateway Cafe',
    service_model: 'qsr',
    onboarding_completed: 'true',
    taxes_enabled: 'false',
  });
  const past = '2026-01-01 00:00:00';
  run(
    `INSERT INTO categories (id, name, sort_order, created_at, updated_at) VALUES ('c1', 'Coffee', 1, ?, ?)`,
    past,
    past,
  );
  run(
    `INSERT INTO categories (id, name, is_active, created_at, updated_at) VALUES ('c2', 'Hidden', 0, ?, ?)`,
    past,
    past,
  );
  for (const [id, name, price, cat, active, track, stock] of [
    ['p1', 'Latte', 4.5, 'c1', 1, 0, 0],
    ['p2', 'Muffin', 3, 'c1', 1, 0, 0],
    ['p3', 'Sold out', 5, 'c1', 1, 1, 0],
    ['p4', 'Off menu', 2, 'c1', 0, 0, 0],
    ['p5', 'In hidden category', 2, 'c2', 1, 0, 0],
  ] as const) {
    run(
      `INSERT INTO products (id, name, price, cost, category_id, requires_kitchen, track_inventory,
                             stock_quantity, is_active, created_at, updated_at)
       VALUES (?, ?, ?, 1.25, ?, 1, ?, ?, ?, ?, ?)`,
      id,
      name,
      price,
      cat,
      track,
      stock,
      active,
      past,
      past,
    );
  }
  run(`INSERT INTO tables (id, number) VALUES ('t1', 'T1'), ('t2', 'T2')`);

  const menu = buildPublicMenu();
  assertEqualOrThrow(
    menu.products.map((p: any) => p.id).join(),
    'p1,p2,p3',
    'only sellable products are shown',
  );
  assertEqualOrThrow(
    menu.products.find((p: any) => p.id === 'p3').available,
    false,
    'a sold-out product is marked',
  );
  assertEqualOrThrow(
    menu.categories.map((c: any) => c.id).join(),
    'c1',
    'a hidden category is not shown',
  );
  const menuText = JSON.stringify(menu);
  assertOrThrow(
    !/"cost"|stock_quantity|"sku"|barcode|email|password/.test(menuText) &&
      !menuText.includes('1.25'),
    'the menu carries no cost, stock count or staff data',
  );
  assertEqualOrThrow(
    menu.tables.map((t: any) => t.label).join(),
    'T1,T2',
    'tables are listed by label',
  );
  assertEqualOrThrow(
    diffMenu(menu, buildPublicMenu(), 1, 2),
    null,
    'an unchanged menu has no delta',
  );
  const edited = structuredClone(menu);
  edited.products[0].price = 5;
  let delta = diffMenu(menu, edited, 1, 2);
  assertEqualOrThrow(delta.changes.products.upsert.length, 1, 'one changed product travels');
  assertEqualOrThrow(Object.keys(delta.changes).join(), 'products', 'and nothing else');
  const removed = structuredClone(menu);
  removed.products.pop();
  delta = diffMenu(menu, removed, 1, 2);
  assertEqualOrThrow(delta.changes.products.remove.join(), 'p3', 'a removed product is named');
  const reordered = structuredClone(menu);
  reordered.products.reverse();
  delta = diffMenu(menu, reordered, 1, 2);
  assertEqualOrThrow(delta.changes.products.order.join(), 'p3,p2,p1', 'a reorder travels');

  // Access.
  const viewed = await staff('GET', '/api/gateway/status', chefToken);
  assertOrThrow(
    !JSON.stringify(viewed.body).includes('flo_gw_'),
    'whoever may view settings never sees a credential',
  );
  assertEqualOrThrow(
    (await staff('POST', '/api/gateway/enroll', chefToken, {})).status,
    403,
    'a chef cannot enroll',
  );
  result = await staff('GET', '/api/gateway/status', owner.token);
  assertEqualOrThrow(result.status, 200, 'the owner reads the status');
  assertEqualOrThrow(result.body.connection, 'not_configured', 'nothing is connected by default');
  assertEqualOrThrow(
    result.body.expose_api,
    false,
    'API access through the gateway is off by default',
  );
  assertEqualOrThrow(
    gatewayConnector.status().connection,
    'not_configured',
    'the connector is idle',
  );
  gatewayConnector.start();
  await flushEventLoop();
  assertEqualOrThrow(
    gateway.hub.connected(enrolled.store_id),
    false,
    'nothing dials out before enrollment',
  );

  const gatewayUrl = `http://127.0.0.1:${port}`;
  const enroll = (overrides: Record<string, unknown> = {}) =>
    staff('POST', '/api/gateway/enroll', owner.token, {
      url: gatewayUrl,
      domain: DOMAIN,
      setup_code: SETUP_CODE,
      ...overrides,
    });
  for (const [body, code] of [
    [{ url: 'http://gw.example.com' }, 'invalid_gateway_url'],
    [{ domain: 'localhost' }, 'invalid_domain'],
    [{ setup_code: '' }, 'gateway_rejected'],
    [{ setup_code: 'not-the-code-not-the-code-12345' }, 'gateway_rejected'],
  ] as const) {
    result = await enroll(body);
    assertEqualOrThrow(result.body.code, code, `enroll refused: ${code}`);
  }
  assertEqualOrThrow(
    one(
      `SELECT COUNT(*) AS n FROM settings WHERE key LIKE 'gateway\\_%' ESCAPE '\\' AND value != ''`,
    ).n,
    0,
    'a refused enrollment saves nothing',
  );

  // Demo mode: no enrollment and no connection.
  activateDemoRuntime(userData);
  result = await enroll();
  assertEqualOrThrow(result.status, 403, 'Demo mode refuses enrollment');
  assertEqualOrThrow(gatewayConnector.status().connection, 'demo', 'and the connector reports it');
  deactivateDemoRuntime(userData);

  result = await enroll();
  assertEqualOrThrow(result.status, 200, `enroll: ${JSON.stringify(result.body)}`);
  const secretText = fs.readFileSync(path.join(gatewayData, 'stores.json'), 'utf8');
  const record = JSON.parse(secretText).stores.find((s: any) => s.domain === DOMAIN);
  assertOrThrow(record, 'the gateway knows the store');
  const posSettings = readGatewaySettings();
  assertEqualOrThrow(posSettings.domain, DOMAIN, 'the domain is saved');
  assertEqualOrThrow(posSettings.storeId, record.id, 'with the store id');
  const storedCredential = credential.readCredential();
  assertEqualOrThrow(storedCredential.storeId, record.id, 'the credential is in secure storage');
  const keptSecret = storedCredential.credential.slice(`flo_gw_${record.id}_`.length);
  assertOrThrow(
    !JSON.stringify(db().prepare('SELECT * FROM settings').all()).includes(keptSecret),
    'the credential is not in the database',
  );
  assertOrThrow(
    !JSON.stringify(db().prepare('SELECT * FROM audit_log').all()).includes(keptSecret) &&
      !JSON.stringify(db().prepare('SELECT * FROM audit_log').all()).includes(SETUP_CODE),
    'nor in the audit log, which does record the enrollment',
  );
  assertEqualOrThrow(
    one(`SELECT actor_type AS t FROM audit_log WHERE action = 'gateway.connected'`).t,
    'staff',
    'the owner is the audit actor',
  );
  assertOrThrow(
    !fs.readFileSync(path.join(userData, 'gateway-credential.bin'), 'utf8').startsWith('{'),
    'the credential file is encrypted',
  );

  await until('the POS connects', () => gateway.hub.connected(record.id));
  await until(
    'the connector reports connected',
    () => gatewayConnector.status().connection === 'connected',
  );
  await until('the menu arrives', () => gateway.hub.replica(record.id).menu !== null);
  assertEqualOrThrow(
    gateway.hub.replica(record.id).menu.products.length,
    3,
    'the replica holds the menu',
  );
  assertEqualOrThrow(
    gateway.hub.replica(record.id).status.accepting,
    true,
    'and that ordering is on',
  );

  result = await staff('GET', '/api/gateway/status?refresh=1', owner.token);
  assertEqualOrThrow(result.body.connection, 'connected', 'the screen shows connected');
  assertEqualOrThrow(result.body.ordering, 'accepting', 'and accepting');
  assertEqualOrThrow(
    result.body.remote.dns,
    'pending',
    'with the gateway as the authority on the domain',
  );
  assertEqualOrThrow(
    result.body.dns_instructions.cname.value,
    '127.0.0.1',
    'and the records to create',
  );
  assertOrThrow(result.body.last_heartbeat, 'and a heartbeat');
  assertOrThrow(
    !JSON.stringify(result.body).includes(keptSecret),
    'the status never carries the credential',
  );

  // The domain is not live until verified.
  dnsState.txt = [[posSettings.dns.txt.value]];
  assertEqualOrThrow(
    (await asStore('GET', '/api/v1/menu')).status,
    404,
    'an unverified domain serves nothing',
  );
  result = await staff('POST', '/api/gateway/verify', owner.token);
  assertEqualOrThrow(result.status, 200, 'verify');
  assertEqualOrThrow(result.body.remote.dns, 'ok', 'the gateway verified the records');
  assertEqualOrThrow(result.body.remote.tls, 'ok', 'and the certificate');
  result = await asStore('GET', '/api/v1/menu');
  assertEqualOrThrow(result.status, 200, 'a verified domain serves its menu');
  assertEqualOrThrow(result.body.ordering_available, true, 'and says ordering is open');
  assertEqualOrThrow(result.body.menu.store.name, 'Gateway Cafe', 'the store name');

  // Menu changes travel as deltas.
  run(`UPDATE products SET price = 5.25 WHERE id = 'p1'`);
  db().transaction(() => emitDomainEvent('menu.product.price_changed', { product_id: 'p1' }))();
  await until(
    'the new price reaches the gateway',
    () =>
      gateway.hub.replica(record.id).menu.products.find((p: any) => p.id === 'p1').price === 5.25,
  );
  assertEqualOrThrow(gateway.hub.replica(record.id).menuVersion, 2, 'as the next version');
  run(`UPDATE products SET is_active = 0 WHERE id = 'p2'`);
  db().transaction(() => emitDomainEvent('menu.product.archived', { product_id: 'p2' }))();
  await until(
    'a hidden product leaves the replica',
    () => gateway.hub.replica(record.id).menu.products.length === 2,
  );

  // Pausing reaches the gateway.
  channel.updateChannelSettings({ paused: true });
  await until(
    'pause reaches the gateway',
    () => gateway.hub.replica(record.id).status.paused === true,
  );
  assertEqualOrThrow((await asStore('GET', '/api/v1/menu')).body.paused, true, 'and the site');
  assertEqualOrThrow(
    (await staff('GET', '/api/gateway/status', owner.token)).body.ordering,
    'paused',
    'and the settings screen',
  );
  const refusedPaused = await gateway.hub.request(record.id, 'order.submit', submission());
  assertEqualOrThrow(refusedPaused.error.code, 'ordering_paused', 'a paused store refuses orders');
  channel.updateChannelSettings({ paused: false });
  await until(
    'resume reaches the gateway',
    () => gateway.hub.replica(record.id).status.paused === false,
  );

  // Orders from the gateway.
  const submitted = submission({ customer: { name: 'Sam', phone: '+12025550123' } });
  let reply = await gateway.hub.request(record.id, 'order.submit', submitted);
  assertEqualOrThrow(reply.ok, true, `submit: ${JSON.stringify(reply)}`);
  assertEqualOrThrow(reply.payload.status, 'pending_review', 'the order waits for staff');
  assertEqualOrThrow(reply.payload.duplicate, false, 'as a new order');
  reply = await gateway.hub.request(record.id, 'order.submit', submitted);
  assertEqualOrThrow(reply.payload.duplicate, true, 'a resend is recognised');
  assertEqualOrThrow(
    one('SELECT COUNT(*) AS n FROM channel_orders').n,
    1,
    'and makes no second order',
  );
  const inbox = one('SELECT * FROM channel_orders');
  assertEqualOrThrow(inbox.via_gateway, 1, 'the inbox remembers it came by the gateway');
  assertEqualOrThrow(
    one(`SELECT actor_type AS t FROM audit_log WHERE action = 'channel_order.received'`).t,
    'channel',
    'the audit actor is the channel',
  );
  await until(
    'the gateway learns it was received',
    () =>
      gateway.hub.replica(record.id).orders.get(submitted.gateway_order_id)?.status === 'received',
  );

  for (const [input, code] of [
    [submission({ source: 'simulator' }), 'invalid_source'],
    [submission({ source: 'api' }), 'invalid_source'],
    [submission({ source: 'Bad Source' }), 'invalid_source'],
    [submission({ items: [{ product_id: 'p1', quantity: 1, price: 0 }] }), 'invalid_items'],
    [submission({ items: [{ product_id: 'p4', quantity: 1 }] }), 'product_unavailable'],
    [submission({ table_id: 'nope' }), 'table_unavailable'],
    [submission({ total: 1 }), 'unknown_field'],
  ] as const) {
    reply = await gateway.hub.request(record.id, 'order.submit', input);
    assertEqualOrThrow(reply.error?.code, code, `the POS refuses: ${code}`);
  }
  const orderflow = await gateway.hub.request(
    record.id,
    'order.submit',
    submission({ source: 'orderflow:uber-eats', order_type: 'takeaway', table_id: null }),
  );
  assertEqualOrThrow(orderflow.ok, true, 'a marketplace connector may submit through the gateway');

  // Tracking follows the order through the kitchen.
  const accepted = await channel.acceptChannelOrder(inbox.id, { userId: owner.userId });
  await until(
    'the gateway learns it was accepted',
    () =>
      gateway.hub.replica(record.id).orders.get(submitted.gateway_order_id)?.status === 'accepted',
  );
  assertEqualOrThrow(
    gateway.hub.replica(record.id).orders.get(submitted.gateway_order_id).order_number,
    accepted.order_number,
    'with the order number',
  );
  run(`UPDATE orders SET status = 'preparing' WHERE id = ?`, accepted.order_id);
  db().transaction(() =>
    emitDomainEvent('order.status_changed', {
      order_id: String(accepted.order_id),
      to: 'preparing',
    }),
  )();
  await until(
    'the kitchen status follows',
    () =>
      gateway.hub.replica(record.id).orders.get(submitted.gateway_order_id)?.status === 'preparing',
  );
  run(`UPDATE orders SET status = 'ready' WHERE id = ?`, accepted.order_id);
  db().transaction(() =>
    emitDomainEvent('order.status_changed', { order_id: String(accepted.order_id), to: 'ready' }),
  )();
  await until(
    'ready follows',
    () => gateway.hub.replica(record.id).orders.get(submitted.gateway_order_id)?.status === 'ready',
  );
  const secondInbox = one(`SELECT * FROM channel_orders WHERE source = 'orderflow:uber-eats'`);
  channel.rejectChannelOrder(secondInbox.id, owner.userId, { reason: 'out_of_stock' });
  await until(
    'a rejection reaches the customer with its reason',
    () =>
      gateway.hub.replica(record.id).orders.get(secondInbox.gateway_order_id)?.reason ===
      'out_of_stock',
  );
  assertEqualOrThrow(
    gateway.hub.replica(record.id).orders.get(secondInbox.gateway_order_id).status,
    'rejected',
    'as rejected',
  );
  const trackingText = JSON.stringify([...gateway.hub.replica(record.id).orders.values()]);
  assertOrThrow(
    !trackingText.includes('Sam') && !trackingText.includes('2025550123'),
    'the gateway tracks status only, never who ordered',
  );

  // Quotes come from the till's own pricing.
  reply = await gateway.hub.request(record.id, 'order.quote', {
    order_type: 'dine_in',
    items: [{ product_id: 'p1', quantity: 2 }],
  });
  assertEqualOrThrow(reply.ok, true, `quote: ${JSON.stringify(reply)}`);
  assertEqualOrThrow(reply.payload.total, 10.5, 'a quote prices from the catalog');
  assertEqualOrThrow(reply.payload.currency, 'USD', 'in the store currency');
  assertEqualOrThrow(reply.payload.lines[0].unit_price, 5.25, 'line by line');
  db_.upsertSettings({ taxes_enabled: 'true' });
  const taxed = await gateway.hub.request(record.id, 'order.quote', {
    order_type: 'dine_in',
    items: [{ product_id: 'p1', quantity: 2 }],
  });
  assertEqualOrThrow(taxed.ok, true, 'quote with taxes on');
  db_.upsertSettings({ taxes_enabled: 'false' });
  reply = await gateway.hub.request(record.id, 'order.quote', {
    order_type: 'dine_in',
    items: [{ product_id: 'p4', quantity: 1 }],
  });
  assertEqualOrThrow(
    reply.error?.code,
    'product_unavailable',
    'an unavailable product has no quote',
  );
  reply = await gateway.hub.request(record.id, 'order.quote', {
    order_type: 'dine_in',
    items: [{ product_id: 'p1', quantity: 1, price: 0.01 }],
  });
  assertEqualOrThrow(reply.error?.code, 'invalid_items', 'a client cannot name a price');
  reply = await gateway.hub.request(record.id, 'order.quote', { order_type: 'nope', items: [] });
  assertEqualOrThrow(reply.error?.code, 'invalid_order_type', 'a bad order type');

  // Pay now without a usable checkout is refused before an inbox order exists.
  const inboxBefore = one('SELECT COUNT(*) AS n FROM channel_orders').n;
  reply = await gateway.hub.request(
    record.id,
    'order.submit',
    submission({
      gateway_order_id: 'hosted-gw-1',
      order_type: 'takeaway',
      table_id: null,
      payment_intent: 'pay_now',
    }),
  );
  assertEqualOrThrow(
    reply.error?.code,
    'pay_now_unavailable',
    'an unavailable checkout is refused',
  );
  assertEqualOrThrow(
    one('SELECT COUNT(*) AS n FROM channel_orders').n,
    inboxBefore,
    'and leaves no inbox order behind',
  );

  // A checkout that cannot be created leaves no live order behind a failed submission.
  electronApp.isPackaged = false;
  db_.upsertSettings({ online_payment_provider: 'simulator', online_payment_enabled: '1' });
  const simulatorProvider = require('../main/services/online-payments/providers').paymentProvider(
    'simulator',
  );
  const realCreate = simulatorProvider.createCheckout.bind(simulatorProvider);
  simulatorProvider.createCheckout = async () => {
    throw new Error('provider_down');
  };
  reply = await gateway.hub.request(
    record.id,
    'order.submit',
    submission({
      gateway_order_id: 'hosted-gw-fail',
      source: 'orderflow:uber-eats',
      order_type: 'takeaway',
      table_id: null,
      payment_intent: 'pay_now',
    }),
  );
  simulatorProvider.createCheckout = realCreate;
  db_.upsertSettings({ online_payment_provider: '', online_payment_enabled: '0' });
  electronApp.isPackaged = true;
  assertEqualOrThrow(reply.error?.code, 'pay_now_unavailable', 'the customer is told it failed');
  assertEqualOrThrow(
    one(`SELECT status AS s FROM channel_orders WHERE gateway_order_id = 'hosted-gw-fail'`)?.s,
    'expired',
    'and the entry is not left live for staff',
  );

  // An invalid manual payment method also expires the newly created order so no ghost row remains.
  electronApp.isPackaged = false;
  reply = await gateway.hub.request(
    record.id,
    'order.submit',
    submission({
      gateway_order_id: 'manual-gw-invalid-method',
      source: 'orderflow:uber-eats',
      order_type: 'takeaway',
      table_id: null,
      payment_intent: 'pay_now',
      manual_method_id: 'nonexistent-manual-method',
    }),
  );
  assertEqualOrThrow(reply.ok, false, 'invalid manual method is refused');
  assertEqualOrThrow(
    reply.error?.code,
    'pay_now_unavailable',
    'invalid manual method returns pay_now_unavailable',
  );
  assertEqualOrThrow(
    one(
      `SELECT status AS s FROM channel_orders WHERE gateway_order_id = 'manual-gw-invalid-method'`,
    )?.s,
    'expired',
    'failed manual payment init does not leave a live pending_review ghost order',
  );
  electronApp.isPackaged = true;

  // A webhook the POS refuses for good cannot block the queue; the simulator is not served.
  const junk = await asStore('POST', `/webhooks/simulator/${record.id}`, {
    headers: { 'x-flo-simulator-signature': 'bad' },
    body: { id: 'evt-junk', reference: 'flo-none', state: 'succeeded' },
  });
  assertEqualOrThrow(junk.status, 202, 'a webhook is accepted for delivery');
  await gateway.webhooks.flush(record.id);
  electronApp.isPackaged = false;
  assertEqualOrThrow(
    gateway.webhooks.pending(record.id),
    0,
    'a webhook the POS refused is not kept',
  );
  assertEqualOrThrow(
    (await asStore('POST', `/webhooks/not-a-provider/${record.id}`, { body: { id: 'x' } })).status,
    404,
    'a provider outside the registry is refused',
  );
  assertEqualOrThrow(
    (
      await asStore('POST', `/webhooks/simulator/${record.id}`, {
        body: { pad: 'x'.repeat(70_000) },
      })
    ).status,
    413,
    'a body beyond what a provider sends is refused',
  );

  // Held webhooks survive a restart, are sent once and in order, and are bounded.
  const { WebhookRelay } = require('../gateway/src/webhooks');
  const relayDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flo-relay-'));
  let online = false;
  const delivered: string[] = [];
  let release: () => void = () => undefined;
  const makeRelay = (reply: () => Promise<boolean>) =>
    new WebhookRelay(
      relayDir,
      () => online,
      async (_store: string, hook: any) => {
        delivered.push(hook.body_base64);
        return reply();
      },
    );
  const hook = (body: string) => ({
    provider_id: 'simulator',
    body_base64: body,
    headers: {},
    queuedAt: Date.now(),
  });
  const relayFirst = makeRelay(async () => true);
  assertOrThrow(
    relayFirst.accept('s1', hook('one')),
    'a webhook is heldCount while the POS is away',
  );
  assertOrThrow(relayFirst.accept('s1', hook('two')), 'a second one too');
  const restarted = makeRelay(
    () => new Promise<boolean>((resolve) => (release = () => resolve(true))),
  );
  assertEqualOrThrow(restarted.pending('s1'), 2, 'both survive a restart');
  const bulky = hook('x'.repeat(100_000));
  let heldBig = 0;
  while (restarted.accept('s3', bulky)) heldBig++;
  const reloaded = makeRelay(async () => true);
  assertOrThrow(
    heldBig > 0 && !reloaded.accept('s3', bulky),
    'the per-store byte budget still counts what was held before a restart',
  );
  reloaded.forget('s3');
  online = true;
  const run1 = restarted.flush('s1');
  assertOrThrow(run1 === restarted.flush('s1'), 'callers share one delivery loop');
  await new Promise((resolve) => setTimeout(resolve, 20));
  assertEqualOrThrow(delivered.join(), 'one', 'a slow POS is asked about one entry at a time');
  release();
  await new Promise((resolve) => setTimeout(resolve, 20));
  release();
  await run1;
  assertEqualOrThrow(delivered.join(), 'one,two', 'each is sent exactly once, in order');
  assertEqualOrThrow(restarted.pending('s1'), 0, 'and removed once the POS replied');
  assertEqualOrThrow(fs.readdirSync(path.join(relayDir, 's1')).length, 0, 'including its file');
  const retrying = makeRelay(async () => false);
  retrying.accept('s2', hook('keep'));
  await retrying.flush('s2');
  assertEqualOrThrow(retrying.pending('s2'), 1, 'an entry the POS did not answer for stays hook');
  online = false;
  const big = hook('x'.repeat(64 * 1024));
  let heldCount = 0;
  while (retrying.hasRoom('s3') && retrying.accept('s3', big)) heldCount += 1;
  assertOrThrow(heldCount > 5 && heldCount < 40, `a store's budget is bounded (${heldCount} hook)`);
  let filled = 0;
  for (let index = 0; index < 24; index += 1) {
    while (retrying.hasRoom(`g${index}`) && retrying.accept(`g${index}`, big)) filled += 1;
  }
  assertOrThrow(
    filled * 64 * 1024 <= 32 * 1024 * 1024,
    `the gateway as a whole is bounded (${filled} hook)`,
  );
  assertEqualOrThrow(retrying.hasRoom('g23'), false, 'and refuses more once its budget is spent');
  // Pruning orphaned stores and expired offline webhooks restores global capacity.
  retrying.pruneOrphans(new Set(['s2']));
  assertEqualOrThrow(retrying.hasRoom('s2'), true, 'pruning orphans frees global webhook budget');
  assertOrThrow(
    !fs.existsSync(path.join(relayDir, 'g0')),
    'orphaned webhook directories are removed from disk',
  );
  const { WEBHOOK_TTL_MS } = require('../gateway/src/webhooks');
  const staleHook = { ...hook('stale'), queuedAt: Date.now() - WEBHOOK_TTL_MS - 60_000 };
  assertOrThrow(retrying.accept('offline-ttl', staleHook), 'stale webhook accepted for test');
  retrying.pruneExpired();
  assertEqualOrThrow(
    retrying.pending('offline-ttl'),
    0,
    'expired webhooks for disconnected stores are pruned without waiting for reconnect',
  );

  // Revoking a store via DELETE /v1/pos/enrollment purges its queued webhooks immediately.
  const revokeDomain = 'revoke-webhook-cleanup.example.test';
  const revokeEnroll = await gw('POST', '/v1/enroll', {
    headers: { Authorization: `Bearer ${SETUP_CODE}` },
    body: { domain: revokeDomain, name: 'Revoke Test' },
  });
  assertEqualOrThrow(revokeEnroll.status, 201, 'enroll store for webhook revoke test');
  const revokeStoreId = revokeEnroll.body.store_id;
  const revokeCred = revokeEnroll.body.credential;
  gateway.registry.update(revokeStoreId, { dns: 'ok', tls: 'ok' });
  const queuedForRevoke = await gw('POST', `/webhooks/stripe/${revokeStoreId}`, {
    host: revokeDomain,
    body: { id: 'evt_revoke_cleanup' },
  });
  assertEqualOrThrow(queuedForRevoke.status, 202, 'webhook queued before revoke');
  assertEqualOrThrow(gateway.webhooks.pending(revokeStoreId), 1, 'one webhook pending');
  const revokeRes = await gw('DELETE', '/v1/pos/enrollment', {
    headers: { Authorization: `Bearer ${revokeCred}` },
  });
  assertEqualOrThrow(revokeRes.status, 200, 'store revoked');
  assertEqualOrThrow(
    gateway.webhooks.pending(revokeStoreId),
    0,
    'revoking a store forgets its queued webhooks',
  );
  assertOrThrow(
    !fs.existsSync(path.join(gatewayData, 'webhooks', revokeStoreId)),
    'and deletes its webhook spool directory from disk',
  );

  // Operator domain replacement also forgets the replaced store's queued webhooks.
  const replaceDomain = 'replace-webhook-cleanup.example.test';
  const firstEnroll = await gw('POST', '/v1/enroll', {
    headers: { Authorization: `Bearer ${SETUP_CODE}` },
    body: { domain: replaceDomain, name: 'Replace Old' },
  });
  assertEqualOrThrow(firstEnroll.status, 201, 'enroll original store');
  const oldStoreId = firstEnroll.body.store_id;
  gateway.registry.update(oldStoreId, { dns: 'ok', tls: 'ok' });
  assertEqualOrThrow(
    (
      await gw('POST', `/webhooks/stripe/${oldStoreId}`, {
        host: replaceDomain,
        body: { id: 'evt_replace_cleanup' },
      })
    ).status,
    202,
    'webhook queued for original store',
  );
  const replacedEnroll = await gw('POST', '/v1/enroll', {
    headers: { Authorization: `Bearer ${SETUP_CODE}` },
    body: { domain: replaceDomain, name: 'Replace New' },
  });
  assertEqualOrThrow(replacedEnroll.status, 201, 'operator replaces store');
  assertEqualOrThrow(
    gateway.webhooks.pending(oldStoreId),
    0,
    'replacing a store forgets the previous store webhook queue',
  );
  await gw('DELETE', '/v1/pos/enrollment', {
    headers: { Authorization: `Bearer ${replacedEnroll.body.credential}` },
  });

  // Gateway stamps webhook queuedAt with its injected clock and re-checks store enrollment after readBody.
  {
    const clockDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flo-gw-clock-'));
    let fakeNow = Date.now() + WEBHOOK_TTL_MS + 60_000;
    const clockGateway = new Gateway(
      loadConfig({
        GATEWAY_HOST: '127.0.0.1',
        GATEWAY_PORT: '0',
        GATEWAY_DATA_DIR: clockDir,
        GATEWAY_ENROLLMENT_TOKEN: SETUP_CODE,
      }),
      {
        resolver: {
          resolveCname: async () => ['127.0.0.1.'],
          resolveTxt: async () => [],
          resolve4: async () => {
            throw new Error('ENODATA');
          },
          resolve6: async () => {
            throw new Error('ENODATA');
          },
        },
        tlsProbe: async () => true,
        verifyIntervalMs: 0,
        clock: () => fakeNow,
      },
    );
    const clockPort = await clockGateway.listen();
    try {
      const clockDomain = 'clock-webhook.example.test';
      const enrolledClock = await request(clockPort, 'POST', '/v1/enroll', {
        headers: { Authorization: `Bearer ${SETUP_CODE}` },
        body: { domain: clockDomain, name: 'Clock Store' },
      });
      assertEqualOrThrow(enrolledClock.status, 201, 'enroll store on custom-clock gateway');
      const clockStoreId = enrolledClock.body.store_id;
      const clockCred = enrolledClock.body.credential;
      clockGateway.registry.update(clockStoreId, { dns: 'ok', tls: 'ok' });

      const accepted = await request(clockPort, 'POST', `/webhooks/stripe/${clockStoreId}`, {
        host: clockDomain,
        body: { id: 'evt_clock_ahead' },
      });
      assertEqualOrThrow(accepted.status, 202, 'webhook accepted under custom clock ahead of wall');
      clockGateway.webhooks.pruneExpired();
      assertEqualOrThrow(
        clockGateway.webhooks.pending(clockStoreId),
        1,
        'webhook stamped with custom clock is not immediately expired',
      );
      fakeNow += WEBHOOK_TTL_MS + 1;
      clockGateway.webhooks.pruneExpired();
      assertEqualOrThrow(
        clockGateway.webhooks.pending(clockStoreId),
        0,
        'webhook expires once custom clock passes TTL',
      );

      const inFlightStatus: Promise<number> = new Promise((resolve, reject) => {
        const req = http.request(
          {
            hostname: '127.0.0.1',
            port: clockPort,
            method: 'POST',
            path: `/webhooks/stripe/${clockStoreId}`,
            headers: {
              Host: clockDomain,
              'Content-Type': 'application/json',
              'Transfer-Encoding': 'chunked',
            },
          },
          (res: any) => {
            res.resume();
            res.on('end', () => resolve(res.statusCode ?? 0));
          },
        );
        req.on('error', reject);
        clockGateway.server.once('request', () => {
          setImmediate(() => {
            void request(clockPort, 'DELETE', '/v1/pos/enrollment', {
              headers: { Authorization: `Bearer ${clockCred}` },
            })
              .then((revoked) => {
                assertEqualOrThrow(revoked.status, 200, 'concurrent revoke during webhook upload');
                req.end('"evt_race"}');
              })
              .catch(reject);
          });
        });
        req.write('{"id":');
      });
      assertEqualOrThrow(
        await inFlightStatus,
        404,
        'in-flight webhook for concurrently revoked store is rejected',
      );
      assertEqualOrThrow(
        clockGateway.webhooks.pending(clockStoreId),
        0,
        'concurrently revoked store has no re-created webhook queue',
      );
      assertOrThrow(
        !fs.existsSync(path.join(clockDir, 'webhooks', clockStoreId)),
        'concurrently revoked store has no re-created spool directory',
      );
    } finally {
      await clockGateway.close();
      fs.rmSync(clockDir, { recursive: true, force: true });
    }
  }
  const simulatorPage = await asStore('GET', '/simulator/checkout/flo-none?order=x');
  assertOrThrow(
    simulatorPage.status !== 200 && !String(simulatorPage.body).includes('Simulator checkout'),
    'the public gateway does not serve the simulator unless it is enabled',
  );
  const simulatorPay = await asStore('POST', '/simulator/checkout/flo-none');
  assertOrThrow(simulatorPay.status !== 303, 'and the simulator cannot be paid through it');

  // Manual-confirm payment: instructions, a claim, and no automatic payment.
  const manualMethod = require('../main/services/online-payments/manual').saveManualMethod({
    name: 'Bank transfer',
    instructions: 'Send to IBAN 1',
  });
  const manualOrder = submission({
    gateway_order_id: 'manual-gw-1',
    source: 'orderflow:uber-eats',
    order_type: 'takeaway',
    table_id: null,
    payment_intent: 'pay_now',
    manual_method_id: manualMethod.id,
  });
  reply = await gateway.hub.request(record.id, 'order.submit', manualOrder);
  assertEqualOrThrow(reply.ok, true, `manual submit: ${JSON.stringify(reply)}`);
  assertEqualOrThrow(
    reply.payload.manual_payment.name,
    'Bank transfer',
    'the customer gets the instructions',
  );
  assertEqualOrThrow(reply.payload.checkout_url, undefined, 'and no provider checkout');
  assertEqualOrThrow(
    (await buildPublicMenu()).store.payments.manual_methods[0].id,
    manualMethod.id,
    'the public menu lists the method',
  );
  reply = await gateway.hub.request(record.id, 'payment.claim', {
    gateway_order_id: 'manual-gw-1',
    reference: 'x',
  });
  assertEqualOrThrow(reply.error?.code, 'invalid_reference', 'a bad reference is refused');
  const billsBeforeClaim = one('SELECT COUNT(*) AS n FROM bills').n;
  reply = await gateway.hub.request(record.id, 'payment.claim', {
    gateway_order_id: 'manual-gw-1',
    reference: 'GW-REF-0001',
  });
  assertEqualOrThrow(reply.ok, true, `claim: ${JSON.stringify(reply)}`);
  const manualRow = one(`SELECT * FROM channel_orders WHERE gateway_order_id = 'manual-gw-1'`);
  assertEqualOrThrow(
    manualRow.payment_state,
    'pay_now_pending',
    'a claim never marks the order paid',
  );
  assertEqualOrThrow(
    one(
      `SELECT customer_reference AS r FROM online_payment_attempts WHERE channel_order_id = ?`,
      manualRow.id,
    ).r,
    'GW-REF-0001',
    'it only records the reference for staff',
  );
  assertEqualOrThrow(
    one('SELECT COUNT(*) AS n FROM bills').n,
    billsBeforeClaim,
    'no bill was created',
  );

  // API relay: off until the owner opens it.
  const store = { port, host: DOMAIN };
  const relay = (
    key: string | null,
    url = '/api/integrations/v1/store',
    method = 'GET',
    body?: unknown,
  ) =>
    request(store.port, method, url, {
      host: store.host,
      headers: key ? { Authorization: `Bearer ${key}` } : {},
      body,
    });
  assertEqualOrThrow((await relay(null)).status, 401, 'the gateway refuses a request with no key');
  assertEqualOrThrow(
    (await relay('eyJhbGciOiJIUzI1NiJ9.staff.token')).status,
    401,
    'and a staff token',
  );
  assertEqualOrThrow(
    (await relay(`flo_ik_${'0'.repeat(12)}_${'1'.repeat(48)}`)).status,
    404,
    'the POS has not opened API access through the gateway',
  );
  assertEqualOrThrow(
    (await gateway.hub.request(record.id, 'api.request', apiRequest())).error?.code,
    'api_disabled',
    'and refuses it itself, whatever the gateway sends',
  );

  result = await staff('PUT', '/api/gateway/api-access', owner.token, { enabled: true });
  assertEqualOrThrow(result.status, 200, 'the owner opens API access');
  assertEqualOrThrow(result.body.expose_api, true, 'and the screen shows it');
  await until('the POS reconnects advertising the API', () =>
    gateway.hub.connection(record.id)?.capabilities.includes('api'),
  );
  db_.upsertSettings({ integrations_api_enabled: '1' });
  const key = createApiKey(
    {
      label: 'Website',
      scopes: ['menu:read', 'menu:write', 'orders:read'],
      external_system: 'website',
    },
    owner.userId,
  );
  result = await relay(key.secret);
  assertEqualOrThrow(
    result.status,
    200,
    `the API answers through the gateway: ${JSON.stringify(result.body)}`,
  );
  assertEqualOrThrow(result.body.name, 'Gateway Cafe', 'with real store data');
  assertEqualOrThrow(
    (await relay(key.secret, '/api/integrations/v1/products?limit=1')).body.data.length,
    1,
    'queries travel',
  );

  // DELETE through the API relay preserves its JSON body (e.g. mapping deletion).
  const idempHeaders = (idemp: string) => ({
    Authorization: `Bearer ${key.secret}`,
    'Idempotency-Key': idemp,
  });
  result = await request(store.port, 'PUT', '/api/integrations/v1/mappings', {
    host: store.host,
    headers: idempHeaders('map-put-1'),
    body: { entity_type: 'product', entity_id: 'p1', external_id: 'ext-latte-1' },
  });
  assertEqualOrThrow(result.status, 200, `relayed PUT mapping: ${JSON.stringify(result.body)}`);
  result = await request(store.port, 'DELETE', '/api/integrations/v1/mappings', {
    host: store.host,
    headers: idempHeaders('map-del-1'),
    body: { entity_type: 'product', external_id: 'ext-latte-1' },
  });
  assertEqualOrThrow(result.status, 200, `relayed DELETE mapping: ${JSON.stringify(result.body)}`);
  assertEqualOrThrow(result.body.deleted, true, 'relayed DELETE body deletes mapping');
  result = await request(store.port, 'DELETE', '/api/integrations/v1/mappings', {
    host: store.host,
    headers: idempHeaders('map-del-empty'),
  });
  assertEqualOrThrow(result.status, 400, 'empty DELETE body is rejected cleanly');
  result = await request(store.port, 'DELETE', '/api/integrations/v1/mappings', {
    host: store.host,
    headers: idempHeaders('map-del-big'),
    body: { entity_type: 'product', external_id: 'x'.repeat(270 * 1024) },
  });
  assertEqualOrThrow(result.status, 413, 'oversized DELETE body is refused');

  // Relayed invalid flo_ik_ keys from one remote client must not lock out other clients or 127.0.0.1.
  const bogusKey = `flo_ik_${'0'.repeat(12)}_${'1'.repeat(48)}`;
  for (let i = 0; i < 20; i += 1) {
    const badRes = await forwardApiRequest({
      method: 'GET',
      path: '/api/integrations/v1/store',
      query: '',
      headers: { authorization: `Bearer ${bogusKey}` },
      body_base64: null,
      client_id: 'aaaaaaaaaaaaaaaa',
    });
    assertEqualOrThrow(badRes.status, 401, `relayed bogus key ${i} refused`);
  }
  const attackerBlocked = await forwardApiRequest({
    method: 'GET',
    path: '/api/integrations/v1/store',
    query: '',
    headers: { authorization: `Bearer ${bogusKey}` },
    body_base64: null,
    client_id: 'aaaaaaaaaaaaaaaa',
  });
  assertEqualOrThrow(attackerBlocked.status, 429, 'same remote client bucket is rate limited');
  const otherRemote = await forwardApiRequest({
    method: 'GET',
    path: '/api/integrations/v1/store',
    query: '',
    headers: { authorization: `Bearer ${key.secret}` },
    body_base64: null,
    client_id: 'bbbbbbbbbbbbbbbb',
  });
  assertEqualOrThrow(otherRemote.status, 200, 'other remote client stays unaffected');
  const directLocal = await fetch(`${base}/api/integrations/v1/store`, {
    headers: {
      Authorization: `Bearer ${key.secret}`,
      [GATEWAY_RELAY_HEADER]: 'forged:cccccccccccccccc',
    },
  });
  assertEqualOrThrow(directLocal.status, 200, 'local 127.0.0.1 client stays unaffected');
  assertEqualOrThrow(
    (await relay(`flo_ik_${'0'.repeat(12)}_${'1'.repeat(48)}`)).status,
    401,
    'a key the POS does not know is refused by the POS',
  );
  assertEqualOrThrow(
    (await relay(key.secret, '/api/orders')).status,
    404,
    'staff routes are not on the gateway',
  );
  assertEqualOrThrow(
    (await relay(key.secret, '/api/integrations/v1/../auth/login')).status,
    404,
    'a dot-dot path is folded away before routing and reaches nothing',
  );
  assertEqualOrThrow(
    (await relay(key.secret, '/api/integrations/v1/store%2f..%2fx')).status,
    400,
    'an encoded slash is refused',
  );
  reply = await gateway.hub.request(
    record.id,
    'api.request',
    apiRequest({ path: '/api/auth/login', method: 'POST' }),
  );
  assertEqualOrThrow(
    reply.error?.code,
    'path_not_allowed',
    'the POS refuses what the allow-list excludes',
  );
  reply = await gateway.hub.request(
    record.id,
    'api.request',
    apiRequest({ headers: { authorization: 'Bearer eyJ.staff.token' } }),
  );
  assertEqualOrThrow(
    reply.error?.code,
    'invalid_api_key',
    'and never carries a staff token to the API',
  );
  result = await relay(key.secret, '/api/integrations/v1/orders', 'POST', { items: [] });
  assertEqualOrThrow(result.status, 403, 'a key without the scope is refused by the API itself');

  // A burst of failures from one address is limited at the gateway.
  const statuses: number[] = [];
  for (let index = 0; index < 26; index += 1) statuses.push((await relay(null)).status);
  assertOrThrow(
    statuses.slice(-3).every((status) => status === 429),
    'repeated failures are rate limited',
  );

  // The gateway going away is announced once and recovered from.
  const seqBefore = readAlertFeed(owner.userId, null).latest_seq;
  gateway.hub.connection(record.id).socket.terminate();
  await until('the POS notices', () => gatewayConnector.status().connection !== 'connected');
  await until('staff hear the gateway drop', () =>
    readAlertFeed(owner.userId, seqBefore).alerts.some(
      (alert: any) => alert.key === 'gateway_disconnected',
    ),
  );
  await until(
    'the POS reconnects by itself',
    () => gatewayConnector.status().connection === 'connected',
    20_000,
  );
  assertEqualOrThrow(
    one(`SELECT COUNT(*) AS n FROM integration_events WHERE type = 'gateway.disconnected'`).n,
    1,
    'one event for the drop',
  );

  // Offline mode toggle via settings route immediately closes and reopens the gateway connection.
  result = await staff('PUT', '/api/settings/offline-mode', owner.token, { offline_mode: true });
  assertEqualOrThrow(result.status, 200, 'toggle offline mode on via route');
  await until(
    'Offline mode hook closes the connection immediately',
    () => !gateway.hub.connected(record.id),
  );
  assertEqualOrThrow(
    gatewayConnector.status().connection,
    'offline_mode',
    'and the screen says so',
  );
  assertEqualOrThrow(
    (await staff('POST', '/api/gateway/verify', owner.token)).status,
    409,
    'no checks while offline',
  );
  result = await staff('PUT', '/api/settings/offline-mode', owner.token, { offline_mode: false });
  assertEqualOrThrow(result.status, 200, 'toggle offline mode off via route');
  await until('it reconnects immediately when Offline mode ends', () =>
    gateway.hub.connected(record.id),
  );
  activateDemoRuntime(userData);
  gatewayConnector.reconcile();
  await until('Demo mode closes the connection', () => !gateway.hub.connected(record.id));
  assertEqualOrThrow(gatewayConnector.status().connection, 'demo', 'and nothing reopens it');
  deactivateDemoRuntime(userData);
  gatewayConnector.reconcile();
  await until('and live mode reconnects', () => gateway.hub.connected(record.id));

  // Resume from sleep replaces a connection that may be dead, without letting the old socket overwrite lastSeen.
  const before = gateway.hub.connection(record.id);
  before.lastSeen = 1_000;
  gatewayConnector.resume();
  const beforeSocket = before.socket ?? before.ws;
  await until('resume makes a fresh connection', () => {
    const current = gateway.hub.connection(record.id);
    return current && current !== before;
  });
  if (beforeSocket && beforeSocket.readyState !== WebSocket.CLOSED) {
    await new Promise<void>((resolve) => beforeSocket.once('close', () => resolve()));
  }
  await flushEventLoop();
  assertOrThrow(
    gateway.hub.lastSeen(record.id) > 1_000,
    'replaced socket close does not overwrite newer lastSeen',
  );

  // Re-enrolling under a new domain revokes the previous store and reports remote status immediately.
  const secondDomain = 'order2.mycafe.test';
  const prevStoreId = readGatewaySettings().storeId;
  const reEnrolled = await enroll({ domain: secondDomain });
  assertEqualOrThrow(
    reEnrolled.status,
    200,
    `re-enroll under new domain: ${JSON.stringify(reEnrolled.body)}`,
  );
  assertEqualOrThrow(reEnrolled.body.remote.domain, secondDomain, 'enroll returns remote status');
  assertEqualOrThrow(
    gateway.registry.byId(prevStoreId),
    undefined,
    'previous store is revoked on gateway when switching domains',
  );
  assertEqualOrThrow((await asStore('GET', '/api/v1/status')).status, 404, 'old domain goes dark');
  const connectAudit = one(
    `SELECT details_json FROM audit_log WHERE action = 'gateway.connected' ORDER BY rowid DESC LIMIT 1`,
  );
  assertEqualOrThrow(
    JSON.parse(connectAudit.details_json).previous_revoked,
    true,
    'gateway.connected audit records previous_revoked=true',
  );
  let newStoreId = readGatewaySettings().storeId;
  await until('re-enrolled POS connects', () => gateway.hub.connected(newStoreId));
  await until('re-enrolled POS pushes menu', () => gateway.hub.replica(newStoreId).menu !== null);

  // Database replacement drops the prior socket, clears cached sync state, and resyncs from the replaced DB.
  const connBeforeReplace = gateway.hub.connection(newStoreId);
  run(`UPDATE products SET price = 6.75 WHERE id = 'p1'`);
  db_.notifyDatabaseReplaced();
  await until('database replacement opens a fresh gateway socket', () => {
    const current = gateway.hub.connection(newStoreId);
    return current && current !== connBeforeReplace;
  });
  await until(
    'database replacement pushes fresh menu from restored database',
    () =>
      gateway.hub.replica(newStoreId).menu?.products.find((p: any) => p.id === 'p1')?.price ===
      6.75,
  );
  run(`UPDATE products SET price = 5.25 WHERE id = 'p1'`);

  // Same-domain re-enrollment survives an audit write failure without restoring the revoked credential.
  const storeIdBeforeAuditFail = readGatewaySettings().storeId;
  db().exec(
    `CREATE TRIGGER fail_audit_once BEFORE INSERT ON audit_log
     WHEN NEW.action = 'gateway.connected'
     BEGIN SELECT RAISE(ABORT, 'audit_failed'); END;`,
  );
  try {
    const sameDomainRes = await service.enrollGateway({
      url: gatewayUrl,
      domain: secondDomain,
      setupCode: SETUP_CODE,
    });
    assertEqualOrThrow(
      sameDomainRes.domain,
      secondDomain,
      'same-domain re-enroll succeeds despite audit failure',
    );
  } finally {
    db().exec('DROP TRIGGER IF EXISTS fail_audit_once');
  }
  newStoreId = readGatewaySettings().storeId;
  assertOrThrow(
    newStoreId && newStoreId !== storeIdBeforeAuditFail,
    'audit failure does not roll back the new store enrollment',
  );
  assertEqualOrThrow(
    credential.readCredential()?.storeId,
    newStoreId,
    'audit failure keeps the new credential instead of restoring the revoked one',
  );
  await until('gatewayConnector resumes and connects with the new store id', () =>
    gateway.hub.connected(newStoreId),
  );

  // If saveEnrollment itself fails, the previous credential and settings are restored.
  const credBeforeFail = credential.readCredential();
  const settingsBeforeFail = readGatewaySettings();
  db().exec(
    `CREATE TRIGGER fail_settings_update BEFORE UPDATE ON settings
     WHEN NEW.key = 'gateway_store_id'
     BEGIN SELECT RAISE(ABORT, 'settings_failed'); END;`,
  );
  let enrollFailedErr: any = null;
  try {
    await service.enrollGateway({
      url: gatewayUrl,
      domain: 'rollback.mycafe.test',
      setupCode: SETUP_CODE,
    });
  } catch (error) {
    enrollFailedErr = error;
  } finally {
    db().exec('DROP TRIGGER IF EXISTS fail_settings_update');
  }
  assertOrThrow(enrollFailedErr !== null, 'saveEnrollment DB failure rolls back enrollment');
  assertEqualOrThrow(
    credential.readCredential()?.storeId,
    credBeforeFail?.storeId,
    'failed saveEnrollment restores previous credential',
  );
  assertEqualOrThrow(
    readGatewaySettings().storeId,
    settingsBeforeFail.storeId,
    'failed saveEnrollment preserves previous settings',
  );
  const rolledBackRecord = gateway.registry.byDomain('rollback.mycafe.test');
  if (rolledBackRecord) {
    gateway.hub.forget(rolledBackRecord.id);
    gateway.registry.remove(rolledBackRecord.id);
  }

  // Restore via backup invalidates enrollment and closes connection.
  db_.upsertSettings({ online_payment_enabled: '1' });
  db().transaction(() => db_.invalidateIntegrationCredentials(db()))();
  assertEqualOrThrow(
    one(`SELECT value FROM settings WHERE key = 'online_payment_enabled'`).value,
    '0',
    'a restore switches Pay now off',
  );
  assertEqualOrThrow(readGatewaySettings().storeId, null, 'a restore clears the enrollment');
  gatewayConnector.reconcile();
  await until('and the connection closes', () => !gateway.hub.connected(newStoreId));
  gateway.hub.forget(newStoreId);
  gateway.registry.remove(newStoreId);
  assertOrThrow(
    !fs.existsSync(path.join(userData, 'gateway-credential.bin')),
    'the credential file goes too',
  );
  assertEqualOrThrow(
    gatewayConnector.status().connection,
    'not_configured',
    'the store is not connected',
  );

  // Non-ASCII 48-character relay header must return null / 401 instead of throwing RangeError.
  assertEqualOrThrow(
    verifyGatewayRelayKey(`${'a'.repeat(47)}\u00e9:0123456789abcdef`),
    null,
    'verifyGatewayRelayKey rejects non-ASCII 48-char secret without throwing',
  );
  {
    const rawHeaderRes = await request(getServerPort(), 'GET', '/api/integrations/v1/store', {
      headers: {
        Authorization: 'Bearer flo_ik_invalid_key_for_relay_test',
        [GATEWAY_RELAY_HEADER]: `${'a'.repeat(47)}\u00e9:0123456789abcdef`,
      },
    });
    assertEqualOrThrow(
      rawHeaderRes.status,
      401,
      'non-ASCII relay header does not crash guessLimit with 500',
    );
  }

  // Hub ignores inbound frames on revoked or replaced sockets so no zombie replica is created.
  {
    const hub = new Hub(() => 10_000);
    const makeMockSocket = () => {
      const ee: any = new EventEmitter();
      ee.OPEN = 1;
      ee.readyState = 1;
      ee.close = () => undefined;
      ee.send = () => undefined;
      return ee;
    };
    const revokedSock = makeMockSocket();
    hub.attach('revoked-store', 'revoked.test', revokedSock);
    hub.forget('revoked-store');
    revokedSock.emit(
      'message',
      Buffer.from(
        JSON.stringify({
          v: 1,
          id: 'm1',
          type: 'store.status',
          payload: { accepting: true, paused: true },
        }),
      ),
    );
    assertEqualOrThrow(
      hub.lastSeen('revoked-store'),
      null,
      'revoked socket does not recreate replica',
    );

    const firstSock = makeMockSocket();
    const secondSock = makeMockSocket();
    hub.attach('replaced-store', 'replaced.test', firstSock);
    hub.attach('replaced-store', 'replaced.test', secondSock);
    firstSock.emit(
      'message',
      Buffer.from(
        JSON.stringify({
          v: 1,
          id: 'm2',
          type: 'store.status',
          payload: { accepting: true, paused: true },
        }),
      ),
    );
    assertEqualOrThrow(
      hub.replica('replaced-store').status.paused,
      false,
      'replaced socket frame does not mutate active replica',
    );
  }

  // Async replies in GatewayConnector.onMessage never leak onto a replaced socket.
  {
    const conn: any = new GatewayConnector();
    const sent: string[] = [];
    const oldSock = { readyState: WebSocket.OPEN, send: () => sent.push('old') };
    const newSock = { readyState: WebSocket.OPEN, send: () => sent.push('new') };
    let resolveAnswer!: (value: unknown) => void;
    conn.socket = oldSock;
    conn.answer = () => new Promise((resolve) => (resolveAnswer = resolve));
    conn.onMessage(
      oldSock,
      Buffer.from(JSON.stringify({ v: 1, id: 'req-1', type: 'ping', payload: {} })),
    );
    conn.socket = newSock;
    resolveAnswer(shared.replyOk('req-1', {}));
    await sleep(20);
    assertEqualOrThrow(
      sent.length,
      0,
      'stale async reply is dropped instead of leaking onto socket 2',
    );
    conn.socket = null;
    conn.stop();
  }

  // GatewayConnector recovers from HTTP 502 and 401 unexpected-response instead of wedging in connecting.
  {
    let mode: '502' | '401' | 'ws' = '502';
    let upgrades = 0;
    const { WebSocketServer } = require('ws');
    const flakyWss = new WebSocketServer({ noServer: true });
    const flakyServer = http.createServer();
    flakyServer.on('upgrade', (req: any, sock: any, head: any) => {
      if (mode === '502') {
        sock.write('HTTP/1.1 502 Bad Gateway\r\nContent-Length: 0\r\nConnection: close\r\n\r\n');
        sock.destroy();
        return;
      }
      if (mode === '401') {
        sock.write('HTTP/1.1 401 Unauthorized\r\nContent-Length: 0\r\nConnection: close\r\n\r\n');
        sock.destroy();
        return;
      }
      upgrades += 1;
      flakyWss.handleUpgrade(req, sock, head, (client: any) => {
        client.on('message', (raw: Buffer) => {
          const frame = shared.parseFrame(raw.toString());
          if (frame && frame.type === 'hello') {
            client.send(
              JSON.stringify(
                shared.replyOk(frame.id, {
                  protocol: 1,
                  domain: 'flaky.test',
                  resync: false,
                  server_time: new Date().toISOString(),
                }),
              ),
            );
          } else if (frame && frame.id) {
            client.send(JSON.stringify(shared.replyOk(frame.id, {})));
          }
        });
      });
    });
    const flakyPort: number = await new Promise((resolve) =>
      flakyServer.listen(0, '127.0.0.1', () => resolve((flakyServer.address() as any).port)),
    );
    const flakyStoreId = '0123456789abcdef';
    saveEnrollment({
      url: `http://127.0.0.1:${flakyPort}`,
      domain: 'flaky.test',
      storeId: flakyStoreId,
      dns: {
        cname: { name: 'flaky.test', value: '127.0.0.1' },
        txt: { name: '_flo-verify.flaky.test', value: 'flo-verify=test' },
      },
    });
    credential.saveCredential({
      storeId: flakyStoreId,
      credential: `flo_gw_${flakyStoreId}_${'a'.repeat(43)}`,
    });
    const flakyConn = new GatewayConnector();
    flakyConn.start();
    await until(
      '502 leaves connector disconnected, not wedged in connecting',
      () =>
        flakyConn.status().connection === 'disconnected' &&
        flakyConn.status().last_error === 'gateway_unreachable',
    );
    mode = '401';
    flakyConn.resume();
    await until(
      '401 sets gateway_rejected and leaves connector disconnected',
      () =>
        flakyConn.status().connection === 'disconnected' &&
        flakyConn.status().last_error === 'gateway_rejected',
    );
    mode = 'ws';
    flakyConn.resume();
    await until(
      'connector recovers once gateway accepts upgrades',
      () => flakyConn.status().connection === 'connected',
    );
    assertOrThrow(upgrades >= 1, 'upgrade succeeded after recovery');
    flakyConn.stop();
    for (const c of flakyWss.clients) c.terminate();
    flakyServer.closeAllConnections();
    await new Promise<void>((resolve) => flakyServer.close(() => resolve()));
    db().transaction(() => db_.invalidateIntegrationCredentials(db()))();
    credential.deleteCredential();
  }

  // Mid-stream abort in service.ts maps cleanly to 502 gateway_unreachable.
  {
    const abortServer = http.createServer((_req: any, res: any) => {
      res.writeHead(200, { 'Content-Type': 'application/json', 'Content-Length': '100' });
      res.write('{"partial":');
      setTimeout(() => res.destroy(), 20);
    });
    const abortPort: number = await new Promise((resolve) =>
      abortServer.listen(0, '127.0.0.1', () => resolve((abortServer.address() as any).port)),
    );
    let caught: any = null;
    try {
      await service.enrollGateway({
        url: `http://127.0.0.1:${abortPort}`,
        domain: 'abort.example.test',
        setupCode: SETUP_CODE,
      });
    } catch (err) {
      caught = err;
    }
    assertOrThrow(
      caught instanceof service.GatewayServiceError &&
        caught.statusCode === 502 &&
        caught.code === 'gateway_unreachable',
      `mid-stream body abort maps to 502 gateway_unreachable: ${caught}`,
    );
    abortServer.closeAllConnections();
    await new Promise<void>((resolve) => abortServer.close(() => resolve()));
  }

  // Disconnecting revokes at the gateway and here.
  assertEqualOrThrow((await enroll()).status, 200, 'enroll again');
  const second = JSON.parse(fs.readFileSync(path.join(gatewayData, 'stores.json'), 'utf8'))
    .stores[0];
  assertOrThrow(second.id !== record.id, 'a new enrollment is a new store');
  await until('it connects', () => gateway.hub.connected(second.id));
  result = await staff('DELETE', '/api/gateway', owner.token);
  assertEqualOrThrow(result.status, 200, 'disconnect');
  assertEqualOrThrow(result.body.remote_revoked, true, 'the gateway revoked the credential');
  assertEqualOrThrow(
    JSON.parse(fs.readFileSync(path.join(gatewayData, 'stores.json'), 'utf8')).stores.length,
    0,
    'the gateway forgot the store',
  );
  assertEqualOrThrow(readGatewaySettings().storeId, null, 'the POS forgot the gateway');
  assertEqualOrThrow(readGatewaySettings().exposeApi, false, 'and closed API access');
  assertOrThrow(!credential.readCredential(), 'and the credential');
  await until('the connection closes', () => !gateway.hub.connected(second.id));
  assertEqualOrThrow(
    one(`SELECT COUNT(*) AS n FROM audit_log WHERE action = 'gateway.disconnected'`).n,
    1,
    'the disconnect is audited',
  );
  assertEqualOrThrow(
    (await staff('DELETE', '/api/gateway', owner.token)).body.code,
    'not_configured',
    'there is nothing left to disconnect',
  );

  // The gateway being unreachable at disconnect still clears this computer.
  assertEqualOrThrow((await enroll()).status, 200, 'enroll once more');
  await gateway.close();
  result = await staff('DELETE', '/api/gateway', owner.token);
  assertEqualOrThrow(result.status, 200, 'disconnect with the gateway down');
  assertEqualOrThrow(result.body.remote_revoked, false, 'reports that the gateway was not told');
  assertEqualOrThrow(readGatewaySettings().storeId, null, 'but this computer is clean');
  gatewayConnector.stop();

  // ── Upgrade ───────────────────────────────────────────────────────────────
  run(
    `INSERT INTO channel_orders (id, gateway_order_id, source, order_type, display_number, payload_json,
                                 received_at, expires_at)
     VALUES ('legacy', 'legacy-1', 'qr', 'takeaway', 'Q-9999', '[]', ?, ?)`,
    past,
    past,
  );
  db().exec('ALTER TABLE channel_orders DROP COLUMN via_gateway');
  db().exec('ALTER TABLE channel_orders DROP COLUMN gateway_synced_status');
  db().pragma('user_version = 133');
  db_.closeDatabase();
  gatewayConnector.start();
  assertEqualOrThrow(
    gatewayConnector.status().connection,
    'not_configured',
    'the connector starts without a database and reports nothing configured',
  );
  gatewayConnector.stop();
  db_.initDatabase();
  const columns = (db().prepare('PRAGMA table_info(channel_orders)').all() as any[]).map(
    (c) => c.name,
  );
  assertOrThrow(
    columns.includes('via_gateway') && columns.includes('gateway_synced_status'),
    'an upgraded database gains the gateway columns',
  );
  assertEqualOrThrow(
    one(`SELECT via_gateway AS v FROM channel_orders WHERE id = 'legacy'`).v,
    0,
    'existing orders are local',
  );

  // Database reset and restore immediately reconcile GatewayConnector without waiting for WATCH_MS.
  {
    const { WebSocketServer } = require('ws');
    const recWss = new WebSocketServer({ noServer: true });
    const recServer = http.createServer();
    let activeClients = 0;
    recServer.on('upgrade', (req: any, sock: any, head: any) => {
      recWss.handleUpgrade(req, sock, head, (client: any) => {
        activeClients += 1;
        client.on('close', () => {
          activeClients -= 1;
        });
        client.on('message', (raw: Buffer) => {
          const frame = shared.parseFrame(raw.toString());
          if (frame && frame.type === 'hello') {
            client.send(
              JSON.stringify(
                shared.replyOk(frame.id, {
                  protocol: 1,
                  domain: 'reconcile.test',
                  resync: false,
                  server_time: new Date().toISOString(),
                }),
              ),
            );
          } else if (frame && frame.id) {
            client.send(JSON.stringify(shared.replyOk(frame.id, {})));
          }
        });
      });
    });
    const recPort: number = await new Promise((resolve) =>
      recServer.listen(0, '127.0.0.1', () => resolve((recServer.address() as any).port)),
    );
    const wireStore = () => {
      const storeId = 'fedcba9876543210';
      saveEnrollment({
        url: `http://127.0.0.1:${recPort}`,
        domain: 'reconcile.test',
        storeId,
        dns: {
          cname: { name: 'reconcile.test', value: '127.0.0.1' },
          txt: { name: '_flo-verify.reconcile.test', value: 'flo-verify=rec' },
        },
      });
      credential.saveCredential({
        storeId,
        credential: `flo_gw_${storeId}_${'b'.repeat(43)}`,
      });
    };
    const recConn = new GatewayConnector();
    wireStore();
    recConn.start();
    await until(
      'connector connects before reset',
      () => recConn.status().connection === 'connected',
    );
    const resetRes = await db_.resetDatabaseWithBackup();
    await until(
      'resetDatabaseWithBackup disconnects connector immediately',
      () => recConn.status().connection === 'not_configured' && activeClients === 0,
    );

    wireStore();
    recConn.reconcile();
    await until(
      'connector reconnects before restore',
      () => recConn.status().connection === 'connected',
    );
    const restoreRes = db_.restoreBackup(resetRes.backupPath, true);
    assertEqualOrThrow(restoreRes.success, true, 'restoreBackup succeeds');
    await until(
      'restoreBackup disconnects connector immediately',
      () => recConn.status().connection === 'not_configured' && activeClients === 0,
    );
    recConn.stop();
    for (const c of recWss.clients) c.terminate();
    recServer.closeAllConnections();
    await new Promise<void>((resolve) => recServer.close(() => resolve()));
  }

  // verifyGateway and enrollGateway propagate 503 gateway_full instead of hiding it behind gateway_unreachable.
  {
    let verifyMode: 'full' | 'paced' = 'full';
    const fullServer = http.createServer((req, res) => {
      if (req.method === 'POST' && req.url === '/v1/pos/verify') {
        if (verifyMode === 'full') {
          res.writeHead(503, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: { code: 'gateway_full' } }));
          return;
        }
        res.writeHead(429, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: { code: 'verify_too_soon' } }));
        return;
      }
      if (req.method === 'POST' && req.url === '/v1/enroll') {
        res.writeHead(503, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: { code: 'gateway_full' } }));
        return;
      }
      if (req.method === 'GET' && req.url === '/v1/pos/status') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            domain: 'full-cap.test',
            plan: 'free',
            dns: 'pending',
            tls: 'pending',
            connected: false,
            last_seen: null,
            checked_at: null,
            detail: null,
          }),
        );
        return;
      }
      res.writeHead(404).end();
    });
    const fullPort: number = await new Promise((resolve) =>
      fullServer.listen(0, '127.0.0.1', () => resolve((fullServer.address() as any).port)),
    );
    const fullUrl = `http://127.0.0.1:${fullPort}`;
    const capStoreId = '0123456789abcdef';
    try {
      saveEnrollment({
        url: fullUrl,
        domain: 'full-cap.test',
        storeId: capStoreId,
        dns: {
          cname: { name: 'full-cap.test', value: '127.0.0.1' },
          txt: { name: '_flo-verify.full-cap.test', value: 'flo-verify=cap' },
        },
      });
      credential.saveCredential({
        storeId: capStoreId,
        credential: `flo_gw_${capStoreId}_${'c'.repeat(43)}`,
      });

      let verifyErr: any = null;
      try {
        await service.verifyGateway();
      } catch (error) {
        verifyErr = error;
      }
      assertOrThrow(
        verifyErr instanceof service.GatewayServiceError,
        'verifyGateway throws GatewayServiceError on 503 gateway_full',
      );
      assertEqualOrThrow(verifyErr.statusCode, 503, 'verifyGateway preserves 503 status');
      assertEqualOrThrow(verifyErr.code, 'gateway_full', 'verifyGateway preserves gateway_full');

      verifyMode = 'paced';
      const pacedStatus = await service.verifyGateway();
      assertEqualOrThrow(
        pacedStatus.remote?.dns,
        'pending',
        'verifyGateway still returns current status on 429 verify_too_soon',
      );

      let enrollErr: any = null;
      try {
        await service.enrollGateway({
          url: fullUrl,
          domain: 'full-cap-new.test',
          setupCode: SETUP_CODE,
        });
      } catch (error) {
        enrollErr = error;
      }
      assertOrThrow(
        enrollErr instanceof service.GatewayServiceError,
        'enrollGateway throws GatewayServiceError on 503 gateway_full',
      );
      assertEqualOrThrow(enrollErr.statusCode, 503, 'enrollGateway preserves 503 status');
      assertEqualOrThrow(enrollErr.code, 'gateway_full', 'enrollGateway preserves gateway_full');
    } finally {
      clearEnrollment();
      credential.deleteCredential();
      fullServer.closeAllConnections();
      await new Promise<void>((resolve) => fullServer.close(() => resolve()));
    }
  }

  await stopServer();
  db_.closeDatabase();
  console.log('Gateway tests passed');
  process.exit(0);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
