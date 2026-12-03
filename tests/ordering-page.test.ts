/**
 * The customer ordering page and the table codes behind it: tokens, the public
 * API on a store's domain, order tracking, call-waiter requests, product photos,
 * the printable card and the receipt-printer slip.
 *
 * Usage: node tests/run-electron-node-test.cjs tests/ordering-page.test.ts
 */
const Module = require('module');
const originalLoad = Module._load;
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'flo-ordering-page-'));
const gatewayData = fs.mkdtempSync(path.join(os.tmpdir(), 'flo-ordering-page-gw-'));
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
  return originalLoad.apply(this, [request, parent, isMain]);
};
process.env.NODE_ENV = 'test';
process.env.PORT = String(20_000 + Math.floor(Math.random() * 20_000));
delete process.env.JWT_SECRET;
delete process.env.FLO_E2E_DB_PATH;
delete process.env.FLO_MATRIX_OFFLINE;

const jwt = require('jsonwebtoken');
const { seedOwnerUser, assertOrThrow, assertEqualOrThrow, now } = require('./helpers/test-setup');
const db_ = require('../main/db');
const { startServer, stopServer } = require('../main/server');
const { getServerPort } = require('../main/server-state');
const { getJWTSecret } = require('../main/routes/auth');
const { Gateway } = require('../gateway/src/server');
const { loadConfig } = require('../gateway/src/config');
const { gatewayConnector } = require('../main/services/gateway/connector');
const { readGatewaySettings } = require('../main/services/gateway/settings');
const { readAlertFeed } = require('../main/services/sounds');
const tableQr = require('../main/services/table-qr');
const shared = require('../shared/table-qr');
const {
  renderCardSvg,
  qrMatrix,
  codeColor,
  wrapLines,
} = require('../main/services/table-qr-render');
const { qrRasterBytes, slipTextLines } = require('../main/printers/document-table-qr');
const { GENERIC_THERMAL_CAPABILITIES } = require('../shared/print/thermal-capabilities');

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
async function until(label: string, check: () => unknown, ms = 8000): Promise<void> {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (await check()) return;
    await sleep(40);
  }
  throw new Error(`Timed out waiting for: ${label}`);
}

function request(
  port: number,
  method: string,
  url: string,
  options: {
    host?: string;
    headers?: Record<string, string>;
    body?: unknown;
    raw?: string;
  } = {},
): Promise<{ status: number; body: any; headers: Record<string, any>; buffer: Buffer }> {
  return new Promise((resolve, reject) => {
    const payload =
      options.raw ?? (options.body === undefined ? undefined : JSON.stringify(options.body));
    const req = http.request(
      {
        host: '127.0.0.1',
        port,
        method,
        path: url,
        headers: {
          ...(options.host ? { Host: options.host } : {}),
          ...(payload && !options.headers?.['Content-Type']
            ? { 'Content-Type': 'application/json' }
            : {}),
          ...options.headers,
        },
      },
      (res: any) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () => {
          const buffer = Buffer.concat(chunks);
          let body: any = buffer.toString('utf8');
          try {
            body = JSON.parse(body);
          } catch {
            // not JSON
          }
          resolve({ status: res.statusCode, body, headers: res.headers, buffer });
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

const SETUP_CODE = 'setup-code-for-the-ordering-page-0001';
const DOMAIN = 'order.mycafe.test';
const TOKEN = /^[A-Za-z0-9_-]{22}$/;
const WEBP = 'data:image/webp;base64,UklGRhoAAABXRUJQVlA4TA0AAAAvAAAAEAcQERGIiP4HAA==';

async function main() {
  // ── Pure pieces ───────────────────────────────────────────────────────────
  assertEqualOrThrow(
    shared.fillTableQrText('{store_name} · {table_name} {nope}', {
      table_name: 'T1',
      store_name: 'Cafe',
      url: 'u',
    }),
    'Cafe · T1 {nope}',
    'variables are filled and unknown ones are left alone',
  );
  const design = shared.normalizeTableQrDesign({
    header: 'x'.repeat(500),
    accent: 'red',
    size: 'huge',
    error_level: 'Z',
    logo: 'javascript:alert(1)',
    language: 'en US',
    direction: 'up',
    extra: 'dropped',
  });
  assertEqualOrThrow(design.header.length, shared.TABLE_QR_LIMITS.text, 'long text is cut');
  assertEqualOrThrow(design.accent, '', 'a bad colour is dropped');
  assertEqualOrThrow(design.size, 'medium', 'a bad size falls back');
  assertEqualOrThrow(design.error_level, 'M', 'a bad error level falls back');
  assertEqualOrThrow(design.logo, '', 'a logo must be an image data address');
  assertEqualOrThrow(design.language, '', 'a bad language is dropped');
  assertEqualOrThrow(design.direction, 'auto', 'a bad direction falls back');
  assertEqualOrThrow(shared.effectiveErrorLevel({ ...design, logo: WEBP }), 'H', 'a logo forces H');
  assertEqualOrThrow(
    shared.resolveDirection({ ...design, direction: 'auto', language: 'ar' }, 'en'),
    'rtl',
    'Arabic runs right to left',
  );
  assertEqualOrThrow(
    shared.resolveDirection({ ...design, direction: 'ltr', language: 'ar' }, 'en'),
    'ltr',
    'unless the owner says otherwise',
  );

  assertEqualOrThrow(codeColor('#ffff00'), '#000000', 'a light accent never colours the code');
  assertEqualOrThrow(codeColor('#1d4ed8'), '#1d4ed8', 'a dark accent may');
  assertEqualOrThrow(
    wrapLines('one two three four five six', 10, 2).length,
    2,
    'text is wrapped and limited to its lines',
  );
  assertOrThrow(
    qrMatrix('https://a.example/t/x', 'H').size > qrMatrix('https://a.example/t/x', 'L').size - 1,
    'a stronger code is never smaller',
  );

  const { sanitizeLogTail } = require('../main/lib/log-sanitizer');
  const sanitized = sanitizeLogTail(
    `GET /t/${'a'.repeat(22)} 200 and https://order.example.com/o/${'B-_'.repeat(7)}x ok`,
  );
  assertOrThrow(
    !/[aB]{5}/.test(sanitized) &&
      sanitized.includes('/t/[REDACTED]') &&
      sanitized.includes('/o/[REDACTED]'),
    'logs never carry a table code or an order token',
  );
  assertEqualOrThrow(
    sanitizeLogTail('GET /t/short 200 /orders/xyz'),
    'GET /t/short 200 /orders/xyz',
    'and leave other paths alone',
  );

  // ── Setup ─────────────────────────────────────────────────────────────────
  db_.initDatabase();
  assertEqualOrThrow(
    (db().prepare('PRAGMA table_info(table_qr_codes)').all() as any[]).length > 0 &&
      (db().prepare('PRAGMA table_info(table_assists)').all() as any[]).length > 0,
    true,
    'a fresh database has the table code tables',
  );
  await startServer();
  base = `http://127.0.0.1:${getServerPort()}`;
  const owner = seedOwnerUser(db());
  const chefId = 'chef-op-001';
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
    business_name: 'Page Cafe',
    language: 'en',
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
  for (const [id, name, price] of [
    ['p1', 'Latte', 4.5],
    ['p2', 'Muffin', 3],
  ] as const) {
    run(
      `INSERT INTO products (id, name, price, cost, category_id, requires_kitchen, is_active, created_at, updated_at)
       VALUES (?, ?, ?, 1, 'c1', 1, 1, ?, ?)`,
      id,
      name,
      price,
      past,
      past,
    );
  }
  run(`UPDATE products SET image_url = ? WHERE id = 'p1'`, WEBP);
  run(`INSERT INTO tables (id, number) VALUES ('t1', 'T1'), ('t2', 'T2'), ('t3', 'T3')`);

  // Codes exist without a gateway, and the slip needs a domain.
  let result = await staff('GET', '/api/table-qr', owner.token);
  assertEqualOrThrow(result.status, 200, 'the owner reads the table codes');
  assertEqualOrThrow(result.body.codes.length, 4, 'one code per table and one for the counter');
  assertEqualOrThrow(result.body.domain, null, 'there is no domain yet');
  for (const code of result.body.codes) {
    assertOrThrow(TOKEN.test(code.token), `a token has 128 bits as 22 characters: ${code.token}`);
    assertEqualOrThrow(code.link, null, 'and no link until a domain is connected');
  }
  assertEqualOrThrow(
    new Set(result.body.codes.map((c: any) => c.token)).size,
    4,
    'every token is different',
  );
  result = await staff('GET', '/api/table-qr', chefToken);
  assertEqualOrThrow(result.status, 200, 'a chef may view settings and see the list');
  assertOrThrow(
    result.body.codes.length === 4 &&
      result.body.codes.every((c: any) => c.token === '' && c.link === null),
    'but never a token or a link',
  );
  assertEqualOrThrow(
    (await staff('POST', '/api/table-qr/render', chefToken, {})).status,
    403,
    'nor a drawing of a code',
  );
  assertEqualOrThrow(
    (await staff('POST', '/api/table-qr/rotate', chefToken, { target: 'all' })).status,
    403,
    'but may not change them',
  );
  assertEqualOrThrow(
    (await staff('PUT', '/api/table-qr/site', chefToken, { mode: 'menu_only' })).status,
    403,
    'or the ordering page',
  );
  result = await staff('POST', '/api/table-qr/print', owner.token, {});
  assertEqualOrThrow(result.body.code, 'domain_required', 'a slip needs a connected domain');
  result = await staff('POST', '/api/table-qr/render', owner.token, {});
  assertEqualOrThrow(result.body.preview, true, 'a preview is marked as using an example address');
  assertOrThrow(result.body.cards[0].svg.startsWith('<svg'), 'and the cards come back as drawings');

  // Settings are validated and audited.
  for (const body of [
    { mode: 'everything' },
    { pay_note: 'x'.repeat(400) },
    { call_waiter: 'yes' },
  ]) {
    assertEqualOrThrow(
      (await staff('PUT', '/api/table-qr/site', owner.token, body)).status,
      400,
      `a bad page setting is refused: ${JSON.stringify(body).slice(0, 40)}`,
    );
  }
  const auditBefore = one(`SELECT COUNT(*) AS n FROM audit_log`).n;
  result = await staff('PUT', '/api/table-qr/site', owner.token, {
    call_waiter: true,
    request_bill: true,
    counter_ordering: true,
    pay_note: 'Pay at the till, please.',
  });
  assertEqualOrThrow(result.status, 200, 'the owner saves the page settings');
  assertEqualOrThrow(
    one(`SELECT COUNT(*) AS n FROM audit_log WHERE action = 'channel_order_settings.updated'`).n >=
      1 && one(`SELECT COUNT(*) AS n FROM audit_log`).n > auditBefore,
    true,
    'and it is audited',
  );

  // ── The gateway and a verified domain ─────────────────────────────────────
  const dnsState = { cname: ['127.0.0.1.'], txt: [] as string[][] };
  const clock = { time: Date.now() };
  const gateway = new Gateway(
    loadConfig({
      GATEWAY_HOST: '127.0.0.1',
      GATEWAY_PORT: '0',
      GATEWAY_DATA_DIR: gatewayData,
      GATEWAY_ENROLLMENT_TOKEN: SETUP_CODE,
    }),
    {
      resolver: {
        resolveCname: async () => dnsState.cname,
        resolveTxt: async () => dnsState.txt,
        resolve4: async () => {
          throw new Error('ENODATA');
        },
        resolve6: async () => {
          throw new Error('ENODATA');
        },
      },
      tlsProbe: async () => true,
      verifyIntervalMs: 0,
      clock: () => clock.time,
      ordersPerMinute: 1000,
    },
  );
  const port: number = await gateway.listen();
  const asStore = (method: string, url: string, options: any = {}) =>
    request(port, method, url, { host: DOMAIN, ...options });

  gatewayConnector.start();
  result = await staff('POST', '/api/gateway/enroll', owner.token, {
    url: `http://127.0.0.1:${port}`,
    domain: DOMAIN,
    setup_code: SETUP_CODE,
  });
  assertEqualOrThrow(result.status, 200, `enroll: ${JSON.stringify(result.body)}`);
  dnsState.txt = [[readGatewaySettings().dns.txt.value]];
  result = await staff('POST', '/api/gateway/verify', owner.token);
  assertEqualOrThrow(result.body.remote.dns, 'ok', 'the domain is verified');
  const storeId = readGatewaySettings().storeId;
  await until('the menu arrives', () => gateway.hub.replica(storeId).menu !== null);
  const replica = () => gateway.hub.replica(storeId);

  result = await staff('GET', '/api/table-qr', owner.token);
  const codes: any[] = result.body.codes;
  const code = (label: string) => codes.find((c) => c.label === label);
  const counterCode = codes.find((c) => c.kind === 'counter');
  assertEqualOrThrow(
    code('T1').link,
    `https://${DOMAIN}/t/${code('T1').token}`,
    'a code opens a page on the store domain',
  );

  // The replica holds hashes, never tokens.
  const replicaText = JSON.stringify(replica().menu);
  for (const entry of codes) {
    assertOrThrow(!replicaText.includes(entry.token), 'the gateway never holds a printed token');
  }
  assertEqualOrThrow(
    replica().menu.tables.find((t: any) => t.id === 't1').token_hash,
    tableQr.tokenHash(code('T1').token),
    'it holds the SHA-256 of each',
  );
  assertEqualOrThrow(
    replica().menu.store.counter_token_hash,
    tableQr.tokenHash(counterCode.token),
    'and of the counter code once counter ordering is on',
  );
  const publicMenu = await asStore('GET', '/api/v1/menu');
  assertOrThrow(
    !('tables' in publicMenu.body.menu) && !('counter_token_hash' in publicMenu.body.menu.store),
    'the public menu leaves the table list and the hashes out',
  );
  assertEqualOrThrow(
    publicMenu.body.menu.products.find((p: any) => p.id === 'p1').image_version.length,
    16,
    'a product with a photo carries its version',
  );

  // ── Pages and files ───────────────────────────────────────────────────────
  const token1 = code('T1').token;
  result = await asStore('GET', `/t/${token1}`);
  assertEqualOrThrow(result.status, 200, 'a table link opens the page');
  assertOrThrow(
    /text\/html/.test(result.headers['content-type']) &&
      /script-src 'self'/.test(result.headers['content-security-policy']) &&
      result.headers['referrer-policy'] === 'no-referrer' &&
      result.headers['cache-control'] === 'no-store',
    'with a strict policy, no referrer and no caching',
  );
  assertOrThrow(
    !/<script>|onclick=|style=/.test(result.body),
    'and no inline script or style for the policy to refuse',
  );
  for (const bad of ['/t/short', `/t/${token1}/x`, '/t/', '/o/short', '/assets/../index.html']) {
    assertEqualOrThrow((await asStore('GET', bad)).status, 404, `not a page: ${bad}`);
  }
  assertEqualOrThrow((await asStore('GET', '/')).status, 200, 'the plain address shows the menu');
  result = await asStore('GET', '/assets/order.js');
  assertOrThrow(
    result.status === 200 && /javascript/.test(result.headers['content-type']),
    'the script is served',
  );
  assertOrThrow(
    result.buffer.length < 60 * 1024,
    `the script stays small: ${result.buffer.length} bytes`,
  );
  assertOrThrow(
    !/\beval\(|new Function|innerHTML|document\.write|insertAdjacentHTML/.test(result.body),
    'it never builds markup from text',
  );
  assertEqualOrThrow(
    (await asStore('GET', '/assets/order.css')).status,
    200,
    'the styles are served',
  );
  assertEqualOrThrow(
    (await asStore('GET', '/assets/i18n/en.json')).status,
    200,
    'the English words are served',
  );
  for (const bad of [
    '/assets/i18n/xx.json',
    '/assets/i18n/..%2f..%2fpackage.json',
    '/assets/secret.txt',
  ]) {
    assertEqualOrThrow((await asStore('GET', bad)).status, 404, `not an asset: ${bad}`);
  }

  // Every language has the same words, with the same placeholders.
  const siteDir = path.resolve(__dirname, '../gateway/site');
  const english = JSON.parse(fs.readFileSync(path.join(siteDir, 'i18n/en.json'), 'utf8'));
  const script = fs.readFileSync(path.join(siteDir, 'order.js'), 'utf8');
  for (const match of script.matchAll(/\bt\('([A-Za-z0-9_.]+)'/g)) {
    assertOrThrow(match[1] in english, `the page uses a word that exists: ${match[1]}`);
  }
  const listed = (script.match(/const LANGUAGES = \[([\s\S]*?)\];/) ?? [])[1] ?? '';
  const languages = [...listed.matchAll(/'([a-z-]+)'/g)].map((m) => m[1]);
  assertEqualOrThrow(languages.length, 32, 'the page offers the 32 app languages');
  for (const language of languages) {
    const words = JSON.parse(fs.readFileSync(path.join(siteDir, `i18n/${language}.json`), 'utf8'));
    assertEqualOrThrow(
      Object.keys(words).join(),
      Object.keys(english).join(),
      `${language} has every word`,
    );
    for (const key of Object.keys(english)) {
      const want = (english[key].match(/\{\w+\}/g) ?? []).sort().join();
      const got = (words[key].match(/\{\w+\}/g) ?? []).sort().join();
      assertEqualOrThrow(got, want, `${language} keeps the placeholders of ${key}`);
      if (language !== 'en') {
        assertOrThrow(!/https?:\/\//.test(words[key]), `${language} ${key} holds no address`);
      }
    }
  }

  // ── Looking up a code ─────────────────────────────────────────────────────
  result = await asStore('GET', `/api/v1/table/${token1}`);
  assertEqualOrThrow(result.status, 200, 'a code resolves');
  assertEqualOrThrow(result.body.kind, 'table', 'to a table');
  assertEqualOrThrow(result.body.label, 'T1', 'with its label');
  assertEqualOrThrow(result.body.closed, null, 'ordering is open');
  assertEqualOrThrow(result.body.call_waiter, true, 'and the waiter can be called');
  assertEqualOrThrow(result.body.pay_note, 'Pay at the till, please.', 'with the owner words');
  result = await asStore('GET', `/api/v1/table/${counterCode.token}`);
  assertEqualOrThrow(result.body.kind, 'counter', 'the counter code is a counter');
  assertEqualOrThrow(result.body.name_required, true, 'which needs a name');
  assertEqualOrThrow(result.body.call_waiter, false, 'and has no waiter to call');
  assertEqualOrThrow(
    (await asStore('GET', `/api/v1/table/${'A'.repeat(22)}`)).status,
    404,
    'an unknown code is refused',
  );

  // ── Quotes ────────────────────────────────────────────────────────────────
  const post = (route: string, body: unknown, extra: any = {}) =>
    asStore('POST', route, { body, ...extra });
  result = await post('/api/v1/quote', {
    token: token1,
    items: [{ product_id: 'p1', quantity: 2 }],
  });
  assertEqualOrThrow(result.status, 200, `a quote: ${JSON.stringify(result.body)}`);
  assertEqualOrThrow(result.body.total, 9, 'comes from the till prices');
  result = await post('/api/v1/quote', {
    token: token1,
    items: [{ product_id: 'p1', quantity: 2, price: 0.01 }],
  });
  assertEqualOrThrow(result.status, 400, 'a customer cannot name a price');
  assertEqualOrThrow(result.body.error.code, 'invalid_items', 'the refusal says so');
  for (const items of [
    [],
    [{ product_id: 'p1', quantity: 0 }],
    [{ product_id: 'p1', quantity: 100 }],
    'x',
  ]) {
    assertEqualOrThrow(
      (await post('/api/v1/quote', { token: token1, items })).status,
      400,
      `bad items are refused: ${JSON.stringify(items).slice(0, 40)}`,
    );
  }
  assertEqualOrThrow(
    (await post('/api/v1/quote', { token: token1, items: [{ product_id: 'nope', quantity: 1 }] }))
      .status,
    409,
    'an unknown product is refused by the POS',
  );
  assertEqualOrThrow(
    (
      await asStore('POST', '/api/v1/quote', {
        raw: '{"token":"x"}',
        headers: { 'Content-Type': 'text/plain' },
      })
    ).status,
    415,
    'a request that is not JSON is refused',
  );
  assertEqualOrThrow(
    (await asStore('POST', '/api/v1/quote', { raw: '{nope' })).status,
    400,
    'broken JSON is refused',
  );
  assertEqualOrThrow(
    (await asStore('POST', '/api/v1/quote', { raw: JSON.stringify({ pad: 'x'.repeat(70_000) }) }))
      .status,
    413,
    'and so is a body that is too large',
  );

  // ── Ordering ──────────────────────────────────────────────────────────────
  const REF = 'ref_0123456789abcdef';
  const order = (overrides: Record<string, unknown> = {}) => ({
    token: token1,
    client_ref: REF,
    items: [{ product_id: 'p1', quantity: 2 }],
    ...overrides,
  });
  assertEqualOrThrow(
    (await post('/api/v1/orders', order({ client_ref: 'short' }))).status,
    400,
    'a client reference must be long enough to be unique',
  );
  assertEqualOrThrow(
    (await post('/api/v1/orders', order({ source: 'api' }))).status,
    400,
    'unknown fields are refused',
  );
  assertEqualOrThrow(
    (await post('/api/v1/orders', order({ note: 'x'.repeat(501) }))).status,
    400,
    'a long note is refused',
  );
  result = await post('/api/v1/orders', order({ note: 'No sugar', customer: { name: 'Sam' } }));
  assertEqualOrThrow(result.status, 201, `an order: ${JSON.stringify(result.body)}`);
  const placed = result.body.order_token;
  assertOrThrow(TOKEN.test(placed), 'its tracking token is unguessable');
  let inbox = db().prepare('SELECT * FROM channel_orders').all() as any[];
  assertEqualOrThrow(inbox.length, 1, 'the order waits in the inbox');
  assertEqualOrThrow(inbox[0].source, 'qr', 'from the QR source');
  assertEqualOrThrow(inbox[0].table_id, 't1', 'for the table behind the code');
  assertEqualOrThrow(inbox[0].via_gateway, 1, 'having come through the gateway');
  assertEqualOrThrow(
    inbox[0].customer_name,
    null,
    'a name is dropped unless the page asks for one',
  );
  assertEqualOrThrow(inbox[0].gateway_order_id, placed, 'and the tracking token is its id');

  result = await post('/api/v1/orders', order());
  assertEqualOrThrow(result.status, 201, 'sending the same reference again');
  assertEqualOrThrow(result.body.order_token, placed, 'returns the same order');
  assertEqualOrThrow(
    one(`SELECT COUNT(*) AS n FROM channel_orders`).n,
    1,
    'and makes no second one',
  );
  result = await post('/api/v1/orders', order({ client_ref: 'another_reference_0001' }));
  assertEqualOrThrow(result.status, 429, 'a new order from the table must wait');
  assertEqualOrThrow(result.body.error.code, 'slow_down', 'with a reason');
  clock.time += 20_000;
  result = await post('/api/v1/orders', order({ client_ref: 'another_reference_0001' }));
  assertEqualOrThrow(result.status, 201, 'and may follow after the cooldown');

  // Tracking.
  result = await asStore('GET', `/api/v1/orders/${placed}`);
  assertEqualOrThrow(result.body.status, 'received', 'a new order is received');
  assertEqualOrThrow(result.body.can_assist, true, 'and the table may ask for help');
  assertEqualOrThrow(
    (await asStore('GET', `/api/v1/orders/${'B'.repeat(22)}`)).status,
    404,
    'an unknown order is not found',
  );
  assertEqualOrThrow(
    (await asStore('GET', '/api/v1/orders/not-a-token')).status,
    404,
    'nor is a malformed token',
  );
  const first = one(`SELECT id FROM channel_orders WHERE gateway_order_id = ?`, placed).id;
  result = await staff('POST', `/api/channel-orders/${first}/accept`, owner.token, {});
  assertEqualOrThrow(result.status, 200, `accept: ${JSON.stringify(result.body)}`);
  await until('the customer sees it accepted', () =>
    ['accepted', 'preparing'].includes(replica().orders.get(placed)?.status),
  );
  result = await asStore('GET', `/api/v1/orders/${placed}`);
  assertOrThrow(result.body.order_number, 'with the number of the real order');
  assertOrThrow(result.body.display_number, 'and the inbox number');
  const second = db()
    .prepare(`SELECT id, gateway_order_id FROM channel_orders WHERE id != ?`)
    .get(first) as any;
  result = await staff('POST', `/api/channel-orders/${second.id}/reject`, owner.token, {
    reason: 'kitchen_busy',
  });
  assertEqualOrThrow(result.status, 200, 'reject');
  await until(
    'the customer sees the refusal',
    () => replica().orders.get(second.gateway_order_id)?.status === 'rejected',
  );
  result = await asStore('GET', `/api/v1/orders/${second.gateway_order_id}`);
  assertEqualOrThrow(result.body.reason, 'kitchen_busy', 'with one of the fixed reasons');
  assertEqualOrThrow(result.body.can_assist, false, 'and no more help to ask for');

  // A gateway that lost its state is told every status again.
  const forgotten = gateway.hub.replica(storeId);
  forgotten.orders.clear();
  forgotten.menu = null;
  forgotten.menuVersion = 0;
  gatewayConnector.resume();
  await until(
    'the statuses return',
    () => replica().orders.get(second.gateway_order_id)?.status === 'rejected',
  );

  // ── Asking for help ───────────────────────────────────────────────────────
  const seqBefore = readAlertFeed(owner.userId, null).latest_seq;
  result = await post('/api/v1/assist', { token: token1, kind: 'call_waiter' });
  assertEqualOrThrow(result.status, 200, `call the waiter: ${JSON.stringify(result.body)}`);
  assertEqualOrThrow(
    one(`SELECT COUNT(*) AS n FROM table_assists`).n,
    1,
    'the POS has the request',
  );
  await until('staff hear it', () =>
    readAlertFeed(owner.userId, seqBefore).alerts.some(
      (alert: any) => alert.key === 'table_assist',
    ),
  );
  assertEqualOrThrow(
    one(`SELECT COUNT(*) AS n FROM integration_events WHERE type = 'table.assist_requested'`).n,
    1,
    'from an event, with the sound alert',
  );
  assertEqualOrThrow(
    (await post('/api/v1/assist', { token: token1, kind: 'call_waiter' })).status,
    429,
    'asking again at once is refused',
  );
  result = await post(`/api/v1/orders/${placed}/assist`, { kind: 'request_bill' });
  assertEqualOrThrow(result.status, 200, 'the bill can be asked for from the order page');
  result = await staff('GET', '/api/channel-orders/assists', owner.token);
  assertEqualOrThrow(result.body.assists.length, 2, 'the inbox lists both');
  assertEqualOrThrow(result.body.assists[0].table_label, 'T1', 'with the table');
  assertEqualOrThrow(
    (await staff('GET', '/api/channel-orders/summary', owner.token)).body.assists,
    2,
    'and counts them for the badge',
  );
  result = await staff(
    'POST',
    `/api/channel-orders/assists/${result.body.assists[0].id}/resolve`,
    owner.token,
  );
  assertEqualOrThrow(result.status, 200, 'staff clear a request');
  assertEqualOrThrow(
    one(`SELECT COUNT(*) AS n FROM table_assists WHERE resolved_at IS NULL`).n,
    1,
    'which leaves the other',
  );
  assertEqualOrThrow(
    (await post('/api/v1/assist', { token: counterCode.token, kind: 'call_waiter' })).status,
    409,
    'the counter has no waiter to call',
  );
  assertEqualOrThrow(
    (await post(`/api/v1/orders/${'C'.repeat(22)}/assist`, { kind: 'call_waiter' })).status,
    404,
    'help for an unknown order is refused',
  );
  await staff('PUT', '/api/table-qr/site', owner.token, { call_waiter: false });
  clock.time += 120_000;
  await until(
    'the setting reaches the page',
    () => replica().menu.store.ordering.call_waiter === false,
  );
  assertEqualOrThrow(
    (await post('/api/v1/assist', { token: code('T2').token, kind: 'call_waiter' })).status,
    409,
    'a button the owner turned off is refused at the gateway',
  );
  await staff('PUT', '/api/table-qr/site', owner.token, { call_waiter: true });

  // ── The counter code ──────────────────────────────────────────────────────
  clock.time += 20_000;
  result = await post('/api/v1/orders', {
    token: counterCode.token,
    client_ref: 'counter_reference_0001',
    items: [{ product_id: 'p2', quantity: 1 }],
  });
  assertEqualOrThrow(result.body.error.code, 'contact_required', 'a counter order needs a name');
  result = await post('/api/v1/orders', {
    token: counterCode.token,
    client_ref: 'counter_reference_0002',
    items: [{ product_id: 'p2', quantity: 1 }],
    customer: { name: 'Jo', phone: '555-0100' },
  });
  assertEqualOrThrow(result.status, 201, `a counter order: ${JSON.stringify(result.body)}`);
  const takeaway = one(
    `SELECT * FROM channel_orders WHERE gateway_order_id = ?`,
    result.body.order_token,
  );
  assertEqualOrThrow(takeaway.order_type, 'takeaway', 'is takeaway');
  assertEqualOrThrow(takeaway.table_id, null, 'with no table');
  assertEqualOrThrow(takeaway.customer_name, 'Jo', 'and the name it asked for');

  // ── Photos ────────────────────────────────────────────────────────────────
  const version = replica().menu.products.find((p: any) => p.id === 'p1').image_version;
  result = await asStore('GET', `/api/v1/images/p1?v=${version}`);
  assertEqualOrThrow(result.status, 200, 'a photo is served');
  assertEqualOrThrow(result.headers['content-type'], 'image/webp', 'as the image it is');
  assertEqualOrThrow(
    result.buffer.toString('base64'),
    WEBP.split(',')[1],
    'byte for byte as the POS holds it',
  );
  assertOrThrow(
    /immutable/.test(result.headers['cache-control']) &&
      /sandbox/.test(result.headers['content-security-policy']),
    'cached for a day and sandboxed',
  );
  for (const bad of ['/api/v1/images/p2', '/api/v1/images/nope', '/api/v1/images/..%2fp1']) {
    assertEqualOrThrow((await asStore('GET', bad)).status, 404, `no photo: ${bad}`);
  }
  run(`UPDATE products SET image_url = NULL WHERE id = 'p1'`);

  // ── Rotation, disabling and archiving ─────────────────────────────────────
  result = await staff('POST', '/api/table-qr/rotate', owner.token, { target: code('T1').id });
  assertEqualOrThrow(result.body.rotated, 1, 'one code is replaced');
  const renewed = result.body.codes.find((c: any) => c.label === 'T1').token;
  assertOrThrow(renewed !== token1, 'with a new token');
  await until(
    'the gateway learns the new hash',
    () =>
      replica().menu.tables.find((t: any) => t.id === 't1').token_hash ===
      tableQr.tokenHash(renewed),
  );
  assertEqualOrThrow(
    (await asStore('GET', `/api/v1/table/${token1}`)).status,
    404,
    'the old printed code stops working',
  );
  assertEqualOrThrow(
    (await asStore('GET', `/api/v1/table/${renewed}`)).status,
    200,
    'and the new one works',
  );
  result = await staff('PUT', `/api/table-qr/${code('T2').id}/enabled`, owner.token, {
    enabled: false,
  });
  assertEqualOrThrow(result.body.code.enabled, false, 'a code can be turned off');
  await until(
    'the gateway drops it',
    () => replica().menu.tables.find((t: any) => t.id === 't2').token_hash === null,
  );
  assertEqualOrThrow(
    (await asStore('GET', `/api/v1/table/${code('T2').token}`)).status,
    404,
    'a code that is off opens nothing',
  );
  assertEqualOrThrow(
    (await staff('PUT', `/api/table-qr/${code('T2').id}/enabled`, owner.token, { enabled: 'no' }))
      .status,
    400,
    'a bad switch is refused',
  );
  const other = await staff('POST', '/api/tables/t3/deactivate', owner.token);
  assertEqualOrThrow(other.status, 200, 'archive a table');
  assertEqualOrThrow(
    one(`SELECT enabled AS e FROM table_qr_codes WHERE table_id = 't3'`).e,
    0,
    'its printed code is revoked',
  );
  assertOrThrow(
    one(`SELECT token FROM table_qr_codes WHERE table_id = 't3'`).token !== code('T3').token,
    'and replaced, so bringing the table back never revives it',
  );
  result = await staff('POST', '/api/table-qr/rotate', owner.token, { target: 'all' });
  assertOrThrow(result.body.rotated >= 3, 'every code can be replaced at once');
  assertEqualOrThrow(
    (await staff('POST', '/api/table-qr/rotate', owner.token, { target: 'nope' })).status,
    404,
    'an unknown code is not found',
  );

  // ── Closed, paused and away ───────────────────────────────────────────────
  const current = (await staff('GET', '/api/table-qr', owner.token)).body.codes;
  const live = current.find((c: any) => c.label === 'T1').token;
  await until(
    'the gateway learns every new hash',
    () =>
      replica().menu.tables.find((t: any) => t.id === 't1').token_hash === tableQr.tokenHash(live),
  );
  await staff('PUT', '/api/channel-orders/pause', owner.token, { paused: true });
  await until('the pause reaches the page', () => replica().status.paused === true);
  assertEqualOrThrow(
    (await asStore('GET', `/api/v1/table/${live}`)).body.closed,
    'paused',
    'the page says paused',
  );
  result = await post('/api/v1/orders', {
    token: live,
    client_ref: 'paused_reference_00001',
    items: [{ product_id: 'p1', quantity: 1 }],
  });
  assertEqualOrThrow(result.body.error.code, 'paused', 'a paused store takes no order');
  await staff('PUT', '/api/channel-orders/pause', owner.token, { paused: false });
  await until('the pause lifts', () => replica().status.paused === false);
  await staff('PUT', '/api/table-qr/site', owner.token, { mode: 'menu_only' });
  await until(
    'menu-only reaches the page',
    () => replica().menu.store.ordering.mode === 'menu_only',
  );
  result = await post('/api/v1/orders', {
    token: live,
    client_ref: 'menuonly_reference_001',
    items: [{ product_id: 'p1', quantity: 1 }],
  });
  assertEqualOrThrow(result.body.error.code, 'menu_only', 'a menu-only page takes no order');
  assertEqualOrThrow(
    (await asStore('GET', '/api/v1/menu')).body.ordering_available,
    false,
    'and says so',
  );
  await staff('PUT', '/api/table-qr/site', owner.token, { mode: 'order' });
  await until('ordering returns', () => replica().menu.store.ordering.mode === 'order');

  gatewayConnector.stop();
  await until('the POS is away', () => !gateway.hub.connected(storeId));
  result = await asStore('GET', `/api/v1/table/${live}`);
  assertEqualOrThrow(result.body.closed, 'offline', 'a store that is away shows its menu, closed');
  assertEqualOrThrow((await asStore('GET', '/api/v1/menu')).status, 200, 'the menu is still there');
  result = await post('/api/v1/orders', {
    token: live,
    client_ref: 'offline_reference_0001',
    items: [{ product_id: 'p1', quantity: 1 }],
  });
  assertEqualOrThrow(result.body.error.code, 'pos_offline', 'but takes no order, and queues none');
  assertEqualOrThrow(
    one(`SELECT COUNT(*) AS n FROM channel_orders WHERE gateway_order_id LIKE 'offline%'`).n,
    0,
    'nothing waits for the POS to return',
  );

  // ── Guessing codes ────────────────────────────────────────────────────────
  let limited = 0;
  for (let i = 0; i < 40; i += 1) {
    const guess = Buffer.from(`guess-${i}-padding-padding`).toString('base64url').slice(0, 22);
    if ((await asStore('GET', `/api/v1/table/${guess}`)).status === 429) limited += 1;
  }
  assertOrThrow(limited > 0, 'guessing codes is limited');

  // ── Drawing a card ────────────────────────────────────────────────────────
  gatewayConnector.start();
  await until('the POS returns', () => gateway.hub.connected(storeId));
  result = await staff('PUT', '/api/table-qr/design', owner.token, {
    header: '<script>alert(1)</script> {store_name}',
    footer: 'Table {table_name}',
    wifi: 'Wi-Fi: Cafe / secret',
    accent: '#1d4ed8',
    language: 'ar',
  });
  assertEqualOrThrow(result.status, 200, 'the design is saved');
  result = await staff('POST', '/api/table-qr/render', owner.token, { ids: [code('T1').id] });
  assertEqualOrThrow(result.body.preview, false, 'with a domain the cards are real');
  const svg: string = result.body.cards[0].svg;
  assertOrThrow(!svg.includes('<script'), 'text is escaped, never markup');
  assertOrThrow(svg.includes('&#60;script&#62;'), 'and still shown as text');
  assertOrThrow(svg.includes('direction="rtl"'), 'an Arabic design runs right to left');
  assertOrThrow(svg.includes('Page Cafe'), 'the store name variable is filled');
  assertOrThrow(
    !svg.includes(live) && !svg.includes('https://'),
    'the card shows a code, not the address',
  );
  result = await staff('POST', '/api/table-qr/render', owner.token, {
    ids: [code('T1').id],
    design: { accent: '#ffff00', logo: WEBP },
  });
  assertOrThrow(
    result.body.cards[0].svg.includes('fill="#000000"') &&
      result.body.cards[0].svg.includes('<image'),
    'a light accent is kept off the code and a logo sits on it',
  );
  assertEqualOrThrow(
    (await staff('POST', '/api/table-qr/render', owner.token, { ids: 'all' })).status,
    400,
    'a bad selection is refused',
  );
  result = await staff('DELETE', '/api/table-qr/design', owner.token);
  assertEqualOrThrow(result.body.design.footer, '{table_name}', 'the design resets');

  // ── The receipt slip ──────────────────────────────────────────────────────
  const slip = {
    design: shared.DEFAULT_TABLE_QR_DESIGN,
    storeName: 'Page Cafe',
    tableName: 'T1',
    url: `https://${DOMAIN}/t/${live}`,
    language: 'en',
  };
  for (const dots of [384, 576]) {
    const { bytes } = qrRasterBytes(slip, dots);
    assertOrThrow(
      bytes[0] === 0x1d && bytes[1] === 0x76 && bytes[2] === 0x30,
      `a raster band starts the slip at ${dots} dots`,
    );
    assertEqualOrThrow(bytes[4] + bytes[5] * 256, dots / 8, 'across the full paper width');
    assertOrThrow(bytes[6] + bytes[7] * 256 <= 200, 'in bands the printer can take');
  }
  const lines = slipTextLines(slip, 32, GENERIC_THERMAL_CAPABILITIES);
  assertOrThrow(
    lines.before.some((line: string) => line.includes('Scan to order')) &&
      lines.after.some((line: string) => line.includes('T1')) &&
      lines.after.includes('{CUT}'),
    'the slip says what to do, names the table and cuts',
  );
  run(
    `INSERT INTO printers (id, name, connection_type, is_default, paper_width, created_at, updated_at)
     VALUES ('pr1', 'USB slip', 'webusb', 1, 'cols-32', ?, ?)`,
    past,
    past,
  );
  result = await staff('POST', '/api/table-qr/print', owner.token, {
    ids: [code('T1').id],
    paper_width: 58,
  });
  assertEqualOrThrow(result.status, 200, `print: ${JSON.stringify(result.body).slice(0, 200)}`);
  assertEqualOrThrow(result.body.webusb, true, 'a browser printer gets the bytes to send');
  const sent = Buffer.from(result.body.bytes);
  assertOrThrow(sent.includes(Buffer.from([0x1d, 0x76, 0x30, 0x00])), 'including the raster code');
  assertEqualOrThrow(
    (await staff('POST', '/api/table-qr/print', owner.token, { paper_width: 99 })).status,
    400,
    'only the two paper widths are accepted',
  );
  assertEqualOrThrow(
    (
      await staff('POST', '/api/table-qr/print', owner.token, {
        ids: [code('T2').id],
        paper_width: 58,
      })
    ).status,
    422,
    'a code that is off is not printed',
  );

  // ── Restore ───────────────────────────────────────────────────────────────
  const exported = await staff('GET', '/api/db/export', owner.token);
  assertEqualOrThrow(exported.status, 200, 'the owner exports the database');
  const exportedTables = exported.body.data ?? exported.body.tables ?? exported.body;
  assertOrThrow(
    JSON.stringify(exportedTables).includes('table_qr_codes'),
    'an export carries the printed codes, so a restored store keeps its printed tables',
  );
  const printed = (await staff('GET', '/api/table-qr', owner.token)).body.codes
    .map((c: any) => c.token)
    .join();
  db().transaction(() => db_.invalidateIntegrationCredentials(db()))();
  assertEqualOrThrow(
    one(
      `SELECT COUNT(*) AS n FROM settings WHERE key LIKE 'gateway\\_%' ESCAPE '\\' AND value != ''`,
    ).n,
    0,
    'a restore disconnects the gateway',
  );
  assertEqualOrThrow(
    (await staff('GET', '/api/table-qr', owner.token)).body.codes.map((c: any) => c.token).join(),
    printed,
    'but the printed codes stay valid',
  );
  assertEqualOrThrow(
    (await staff('GET', '/api/table-qr', owner.token)).body.site.pay_note,
    'Pay at the till, please.',
    'and so do the page settings',
  );
  gatewayConnector.stop();

  // ── Upgrade ───────────────────────────────────────────────────────────────
  db().exec('DROP TABLE table_assists');
  db().exec('DROP TABLE table_qr_codes');
  db().pragma('user_version = 134');
  db_.closeDatabase();
  db_.initDatabase();
  assertEqualOrThrow(
    (db().prepare('PRAGMA table_info(table_qr_codes)').all() as any[]).length > 0 &&
      (db().prepare('PRAGMA table_info(table_assists)').all() as any[]).length > 0,
    true,
    'an upgraded database gains the table code tables',
  );
  assertEqualOrThrow(
    tableQr.publicCodeHashes().tables.size >= 2,
    true,
    'and codes appear on first use',
  );

  await gateway.close();
  await stopServer();
  db_.closeDatabase();
  console.log('Ordering page tests passed');
  process.exit(0);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
