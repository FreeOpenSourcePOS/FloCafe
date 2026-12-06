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
const crypto = require('crypto');
const vm = require('vm');
const { Readable } = require('stream');
const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'flo-ordering-page-'));
const gatewayData = fs.mkdtempSync(path.join(os.tmpdir(), 'flo-ordering-page-gw-'));
Module._load = function (request: string, parent: unknown, isMain: boolean) {
  if (request === 'electron')
    return {
      app: { isPackaged: false, getPath: () => userData, getVersion: () => '9.9.9-test' },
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

const jwt = require('jsonwebtoken');
const { seedOwnerUser, assertOrThrow, assertEqualOrThrow, now } = require('./helpers/test-setup');
const db_ = require('../main/db');
const { startServer, stopServer } = require('../main/server');
const { getServerPort } = require('../main/server-state');
const { getJWTSecret } = require('../main/routes/auth');
const { Gateway } = require('../gateway/src/server');
const { RequestFailed } = require('../gateway/src/hub');
const { PublicSite } = require('../gateway/src/public');
const { loadConfig } = require('../gateway/src/config');
const { replyOk, replyError } = require('../shared/gateway-protocol');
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
  const expectedHtml = fs.readFileSync(
    path.resolve(__dirname, '../gateway/site/index.html'),
    'utf8',
  );
  assertEqualOrThrow(result.body, expectedHtml, 'served page matches static index.html');
  assertOrThrow(
    result.body.includes('<link rel="stylesheet" href="/assets/order.css">') &&
      result.body.includes('<script src="/assets/order.js" defer></script>'),
    'uses only the expected external stylesheet and script',
  );
  const htmlTags = result.body
    .split('<')
    .slice(1)
    .map((part: string) => part.split('>')[0].trim());
  assertOrThrow(
    htmlTags.filter((tag: string) => tag.toLowerCase().startsWith('script')).length === 1 &&
      htmlTags.every((tag: string) => {
        const lower = tag.toLowerCase();
        if (lower === 'style' || lower.startsWith('style ') || lower.startsWith('style\t')) {
          return false;
        }
        const attrs = lower.split(/\s+/).slice(1);
        return attrs.every((attr) => !attr.startsWith('on') && !attr.startsWith('style='));
      }),
    'and no inline script, event handler, or style attribute for the policy to refuse',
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

  result = await post('/api/v1/orders', order({ note: 'No sugar', customer: { name: 'Sam' } }));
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

  // ── Manual-confirm payment through the public page ────────────────────────
  const manualMethod = require('../main/services/online-payments/manual').saveManualMethod({
    name: 'Bank transfer',
    instructions: 'Send to IBAN 1',
  });
  clock.time += 120_000;
  await until(
    'the manual method reaches the page',
    () => (replica().menu.store.payments?.manual_methods ?? []).length === 1,
  );
  const billsBefore = one(`SELECT COUNT(*) AS n FROM bills`).n;
  const manualBody = (overrides: Record<string, unknown> = {}) => ({
    token: counterCode.token,
    client_ref: 'manual_reference_0001',
    items: [{ product_id: 'p1', quantity: 1 }],
    customer: { name: 'Mia', phone: null },
    payment_intent: 'pay_now',
    manual_method_id: manualMethod.id,
    ...overrides,
  });
  clock.time += 20_000;
  result = await post('/api/v1/orders', manualBody({ manual_method_id: 'nope' }));
  assertEqualOrThrow(
    result.status,
    400,
    `a method the store does not offer is refused at the gateway ${JSON.stringify(result.body)}`,
  );
  assertEqualOrThrow(
    (await post('/api/v1/orders', manualBody({ payment_intent: 'pay_later' }))).status,
    400,
    'a method needs Pay now',
  );
  assertEqualOrThrow(
    (await post('/api/v1/orders', manualBody({ manual_method_id: undefined }))).status,
    409,
    'Pay now with no provider and no method is refused',
  );
  result = await post('/api/v1/orders', manualBody());
  assertEqualOrThrow(result.status, 201, `manual order: ${JSON.stringify(result.body)}`);
  assertEqualOrThrow(
    result.body.manual_payment.name,
    'Bank transfer',
    'the page gets the instructions',
  );
  const manualToken = result.body.order_token;
  result = await post('/api/v1/orders', manualBody());
  assertEqualOrThrow(
    result.body.manual_payment?.name,
    'Bank transfer',
    'a resent order shows the same instructions',
  );
  result = await asStore('GET', `/api/v1/orders/${manualToken}`);
  assertEqualOrThrow(
    result.body.manual_payment.instructions,
    'Send to IBAN 1',
    'and can reopen them',
  );
  assertEqualOrThrow(
    (await post(`/api/v1/orders/${manualToken}/payment`, { reference: 'x' })).status,
    400,
    'a short reference is refused',
  );
  assertEqualOrThrow(
    (await post(`/api/v1/orders/${'D'.repeat(22)}/payment`, { reference: 'REF-PAGE-0001' })).status,
    404,
    'an unknown order cannot claim',
  );
  result = await post(`/api/v1/orders/${manualToken}/payment`, { reference: 'REF-PAGE-0001' });
  assertEqualOrThrow(result.status, 200, `claim: ${JSON.stringify(result.body)}`);
  result = await asStore('GET', `/api/v1/orders/${manualToken}`);
  assertEqualOrThrow(
    result.body.manual_payment.claimed_reference,
    'REF-PAGE-0001',
    'the page remembers the reference',
  );
  const manualInbox = one(`SELECT * FROM channel_orders WHERE gateway_order_id = ?`, manualToken);
  assertEqualOrThrow(manualInbox.payment_state, 'pay_now_pending', 'but the order is not paid');
  assertEqualOrThrow(one(`SELECT COUNT(*) AS n FROM bills`).n, billsBefore, 'and no bill was made');
  assertEqualOrThrow(
    (await post(`/api/v1/orders/${manualToken}/payment`, { reference: 'REF-PAGE-0002' })).status,
    409,
    'a different reference cannot replace it',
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
  // Terminal order status and counter orders are rejected for order-scoped assist.
  assertEqualOrThrow(
    (await post(`/api/v1/orders/${second.gateway_order_id}/assist`, { kind: 'call_waiter' }))
      .status,
    409,
    'rejected order cannot trigger assist',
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
  assertEqualOrThrow(
    (await post(`/api/v1/orders/${result.body.order_token}/assist`, { kind: 'call_waiter' }))
      .status,
    409,
    'counter order assist returns 409 assist_unavailable, not 404',
  );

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
  // After T1's QR was rotated, the prior order placed with the old QR can no longer trigger assist.
  clock.time += 120_000;
  assertEqualOrThrow(
    (await asStore('GET', `/api/v1/orders/${placed}`)).body.can_assist,
    false,
    'rotated table QR disables can_assist on earlier order',
  );
  assertEqualOrThrow(
    (await post(`/api/v1/orders/${placed}/assist`, { kind: 'call_waiter' })).status,
    409,
    'rotated table QR rejects earlier order assist',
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
  const liveCounter = current.find((c: any) => c.kind === 'counter').token;
  await until(
    'the gateway learns every new hash',
    () =>
      replica().menu.tables.find((t: any) => t.id === 't1').token_hash === tableQr.tokenHash(live),
  );
  clock.time += 20_000;
  const committedCounterReq = {
    token: liveCounter,
    client_ref: 'committed_retry_ref_01',
    items: [{ product_id: 'p2', quantity: 1 }],
    customer: { name: 'Pat', phone: null },
  };
  const committedCounterRes = await post('/api/v1/orders', committedCounterReq);
  assertEqualOrThrow(committedCounterRes.status, 201, 'counter order commits before pause');
  const committedCounterToken = committedCounterRes.body.order_token;

  const posCounterSub = {
    gateway_order_id: 'gw_pos_retry_counter_1',
    source: 'qr',
    order_type: 'takeaway',
    table_id: null,
    customer: { name: 'RetryGuest', phone: null },
    note: null,
    items: [{ product_id: 'p2', quantity: 1 }],
  };
  const posDineInSub = {
    gateway_order_id: 'gw_pos_retry_dinein_1',
    source: 'qr',
    order_type: 'dine_in',
    table_id: 't1',
    customer: null,
    note: null,
    items: [{ product_id: 'p2', quantity: 1 }],
  };
  const firstPosCounter = await gateway.hub.request(storeId, 'order.submit', posCounterSub);
  assertEqualOrThrow(firstPosCounter.ok, true, 'real POS commits counter order');
  assertEqualOrThrow(firstPosCounter.payload.duplicate, false, 'counter order is new');
  const firstPosDineIn = await gateway.hub.request(storeId, 'order.submit', posDineInSub);
  assertEqualOrThrow(firstPosDineIn.ok, true, 'real POS commits dine-in order');
  assertEqualOrThrow(firstPosDineIn.payload.duplicate, false, 'dine-in order is new');
  const countBeforeRetries = one('SELECT COUNT(*) AS n FROM channel_orders').n;

  await staff('PUT', '/api/table-qr/site', owner.token, { ask_phone: true });
  await staff('PUT', '/api/channel-orders/pause', owner.token, { paused: true });
  await until('the pause reaches the page', () => replica().status.paused === true);
  assertEqualOrThrow(
    (await asStore('GET', `/api/v1/table/${live}`)).body.closed,
    'paused',
    'the page says paused',
  );
  const pausedCommittedRetry = await post('/api/v1/orders', committedCounterReq);
  assertEqualOrThrow(
    pausedCommittedRetry.status,
    201,
    'committed retry still returns 201 while store is paused',
  );
  assertEqualOrThrow(
    pausedCommittedRetry.body.order_token,
    committedCounterToken,
    'committed retry returns original order_token while paused',
  );
  assertEqualOrThrow(pausedCommittedRetry.body.duplicate, true, 'marked duplicate while paused');

  run(`UPDATE products SET is_active = 0 WHERE id = 'p2'`);
  run(`UPDATE tables SET is_active = 0 WHERE id = 't1'`);
  const retryPosCounter = await gateway.hub.request(storeId, 'order.submit', posCounterSub);
  assertEqualOrThrow(
    retryPosCounter.ok,
    true,
    'POS idempotent retry succeeds after ask_phone, pause, and product deactivation',
  );
  assertEqualOrThrow(retryPosCounter.payload.duplicate, true, 'POS reports counter duplicate');
  const retryPosDineIn = await gateway.hub.request(storeId, 'order.submit', posDineInSub);
  assertEqualOrThrow(
    retryPosDineIn.ok,
    true,
    'POS idempotent retry succeeds after table deactivation, pause, and product deactivation',
  );
  assertEqualOrThrow(retryPosDineIn.payload.duplicate, true, 'POS reports dine-in duplicate');

  const newWhileClosed = await gateway.hub.request(storeId, 'order.submit', {
    ...posDineInSub,
    gateway_order_id: 'gw_pos_new_closed_1',
  });
  assertEqualOrThrow(
    newWhileClosed.error?.code,
    'table_unavailable',
    'new dine-in order on deactivated table is still refused',
  );
  run(`UPDATE tables SET is_active = 1 WHERE id = 't1'`);
  await staff('PUT', '/api/channel-orders/pause', owner.token, { paused: false });
  await until('the pause lifts', () => replica().status.paused === false);
  const newNoPhone = await gateway.hub.request(storeId, 'order.submit', {
    ...posCounterSub,
    gateway_order_id: 'gw_pos_new_nophone_1',
  });
  assertEqualOrThrow(
    newNoPhone.error?.code,
    'contact_required',
    'new counter order without phone is still refused when ask_phone is on',
  );
  const newInactiveProduct = await gateway.hub.request(storeId, 'order.submit', {
    ...posCounterSub,
    gateway_order_id: 'gw_pos_new_soldout_1',
    customer: { name: 'RetryGuest', phone: '555-0199' },
  });
  assertEqualOrThrow(
    newInactiveProduct.error?.code,
    'product_unavailable',
    'new order for deactivated product is still refused',
  );
  assertEqualOrThrow(
    one('SELECT COUNT(*) AS n FROM channel_orders').n,
    countBeforeRetries,
    'retries and refusals create no duplicate channel_orders',
  );
  run(`UPDATE products SET is_active = 1 WHERE id = 'p2'`);
  await staff('PUT', '/api/table-qr/site', owner.token, { ask_phone: false });
  await until(
    'restored table and contact settings reach the gateway',
    () =>
      replica().menu.store.ordering.ask_phone === false &&
      replica().menu.tables.some(
        (t: any) => t.id === 't1' && t.token_hash === tableQr.tokenHash(live),
      ),
  );
  await staff('PUT', '/api/channel-orders/pause', owner.token, { paused: true });
  await until('the pause reaches the page', () => replica().status.paused === true);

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
  const menuOnlyCommittedRetry = await post('/api/v1/orders', committedCounterReq);
  assertEqualOrThrow(
    menuOnlyCommittedRetry.status,
    201,
    'committed retry still returns 201 while store is menu_only',
  );
  assertEqualOrThrow(
    menuOnlyCommittedRetry.body.order_token,
    committedCounterToken,
    'committed retry returns original order_token while menu_only',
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
  const offlineCommittedRetry = await post('/api/v1/orders', committedCounterReq);
  assertEqualOrThrow(
    offlineCommittedRetry.status,
    201,
    'committed retry returns 201 even while POS is offline',
  );
  assertEqualOrThrow(
    offlineCommittedRetry.body.order_token,
    committedCounterToken,
    'committed retry returns original order_token while offline',
  );
  assertEqualOrThrow(offlineCommittedRetry.body.duplicate, true, 'marked duplicate while offline');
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

  // ── Public site idempotency, free quota, TTL/assist, and 503 behavior ─────
  {
    const sitePost = async (
      site: any,
      store: any,
      pathname: string,
      body: unknown,
      ip = '198.51.100.10',
      method = 'POST',
    ) => {
      const raw = body === undefined ? '' : typeof body === 'string' ? body : JSON.stringify(body);
      const req: any = Readable.from(raw ? [Buffer.from(raw)] : []);
      req.method = method;
      req.headers = raw ? { 'content-type': 'application/json' } : {};
      let status = 0;
      let text = '';
      const res: any = {
        writeHead(code: number) {
          status = code;
        },
        end(data?: Buffer | string) {
          text = data ? String(data) : '';
        },
      };
      try {
        await site.serve(req, res, new URL(`http://store.test${pathname}`), store, ip);
      } catch (err: any) {
        if (typeof err?.status === 'number' && typeof err?.code === 'string') {
          return { status: err.status, body: { error: { code: err.code } } };
        }
        throw err;
      }
      let parsed: any = text;
      try {
        parsed = JSON.parse(text);
      } catch {
        // not JSON
      }
      return { status, body: parsed };
    };

    const tToken = 'a'.repeat(22);
    const tHash = crypto.createHash('sha256').update(tToken).digest('hex');
    const store = { id: 'unit-store', domain: 'unit.test', plan: 'free' };
    let nowMs = 1_700_000_000_000;
    const baseMenu = () => ({
      store: {
        name: 'Unit Cafe',
        currency: 'USD',
        fraction_digits: 2,
        timezone: 'UTC',
        language: 'en',
        counter_token_hash: null,
        ordering: {
          mode: 'order',
          pay_note: '',
          call_waiter: true,
          request_bill: true,
          ask_name: false,
          ask_phone: false,
          counter: false,
        },
      },
      categories: [],
      products: [
        { id: 'p1', name: 'Latte', price: 4.5, available: true, variants: [], addon_group_ids: [] },
      ],
      addon_groups: [],
      tables: [{ id: 't1', label: 'T1', token_hash: tHash }],
    });

    // 503 menu_unavailable never burns badCodes.
    {
      const emptyReplica = {
        menu: null,
        menuVersion: 0,
        status: { accepting: true, paused: false },
        orders: new Map(),
      };
      const hubStub = {
        replica: () => emptyReplica,
        connected: () => true,
        request: async () => replyOk('x', {}),
      };
      const site = new PublicSite(hubStub as any, siteDir, () => nowMs, { ordersPerMinute: 100 });
      for (let i = 0; i < 35; i += 1) {
        const r = await sitePost(
          site,
          store,
          `/api/v1/table/${tToken}`,
          undefined,
          '198.51.100.200',
          'GET',
        );
        assertEqualOrThrow(r.status, 503, `503 menu_unavailable #${i} never turns into 429`);
      }
    }

    // client_ref idempotency across timeouts, concurrent coalescing, conflicts, and free quota.
    {
      const rep: any = {
        menu: baseMenu(),
        menuVersion: 1,
        status: { accepting: true, paused: false },
        orders: new Map(),
      };
      const seenIds: string[] = [];
      let handler!: (type: string, payload: any) => Promise<any>;
      const hubStub = {
        replica: () => rep,
        connected: () => true,
        request: (_id: string, type: string, payload: any) => handler(type, payload),
      };
      const site = new PublicSite(hubStub as any, siteDir, () => nowMs, {
        ordersPerMinute: 100,
        freeOrdersPerHour: 2,
        isFree: () => true,
      });

      // Invalid requests burn zero free quota.
      assertEqualOrThrow(
        (await sitePost(site, store, '/api/v1/orders', { bad: true })).status,
        400,
        'bad field',
      );
      assertEqualOrThrow(
        (await sitePost(site, store, '/api/v1/orders', '{not-json')).status,
        400,
        'bad json',
      );
      assertEqualOrThrow(
        (
          await sitePost(site, store, '/api/v1/orders', {
            token: 'Z'.repeat(22),
            client_ref: 'ref_0000000000000001',
            items: [{ product_id: 'p1', quantity: 1 }],
          })
        ).status,
        404,
        'unknown token',
      );
      handler = async () => replyError('x', 'product_unavailable', 'sold out', 409);
      assertEqualOrThrow(
        (
          await sitePost(site, store, '/api/v1/orders', {
            token: tToken,
            client_ref: 'ref_0000000000000002',
            items: [{ product_id: 'p1', quantity: 1 }],
          })
        ).status,
        409,
        'definitive POS refusal does not consume free quota or cooldown',
      );

      // Concurrent duplicate client_ref coalesces into 1 POS call, and conflicting payload gets 409.
      let releaseFirst!: () => void;
      handler = async (_type, payload) => {
        seenIds.push(payload.gateway_order_id);
        await new Promise<void>((resolve) => (releaseFirst = resolve));
        return replyOk('x', { status: 'pending_review', duplicate: false });
      };
      const reqBody = {
        token: tToken,
        client_ref: 'ref_concurrent_00001',
        items: [{ product_id: 'p1', quantity: 1 }],
      };
      const p1 = sitePost(site, store, '/api/v1/orders', reqBody);
      const p2 = sitePost(site, store, '/api/v1/orders', reqBody);
      const conflict = await sitePost(site, store, '/api/v1/orders', {
        ...reqBody,
        items: [{ product_id: 'p1', quantity: 2 }],
      });
      assertEqualOrThrow(
        conflict.status,
        409,
        'conflicting payload for same client_ref returns 409',
      );
      releaseFirst();
      const [r1, r2] = await Promise.all([p1, p2]);
      assertEqualOrThrow(r1.status, 201, 'first concurrent submit succeeds');
      assertEqualOrThrow(r2.status, 201, 'second concurrent submit coalesces');
      assertEqualOrThrow(
        r1.body.order_token,
        r2.body.order_token,
        'both receive the same order_token',
      );
      assertEqualOrThrow(seenIds.length, 1, 'POS only received one order.submit');

      // Retrying accepted order does not consume a second free slot.
      handler = async (_type, payload) => {
        seenIds.push(payload.gateway_order_id);
        return replyOk('x', { status: 'pending_review', duplicate: true });
      };
      const retryAccepted = await sitePost(site, store, '/api/v1/orders', reqBody);
      assertEqualOrThrow(retryAccepted.status, 201, 'retry of accepted order succeeds');
      assertEqualOrThrow(retryAccepted.body.order_token, r1.body.order_token, 'same order_token');

      // Ambiguous timeout preserves client_ref -> id AND holds the last free slot until settled.
      nowMs += 20_000;
      const timeoutIds: string[] = [];
      handler = async (_type, payload) => {
        timeoutIds.push(payload.gateway_order_id);
        return timeoutIds.length === 1
          ? replyError('x', 'pos_timeout', 'timeout', 504)
          : replyOk('x', { status: 'pending_review', duplicate: true });
      };
      const req2 = {
        token: tToken,
        client_ref: 'ref_timeout_retry_01',
        items: [{ product_id: 'p1', quantity: 1 }],
      };
      const timedOut = await sitePost(site, store, '/api/v1/orders', req2);
      assertEqualOrThrow(timedOut.status, 504, 'first attempt times out');

      // Another order cannot overshoot freeOrdersPerHour (2) while slot 2 is reserved.
      nowMs += 20_000;
      const overshoot = await sitePost(site, store, '/api/v1/orders', {
        token: tToken,
        client_ref: 'ref_overshoot_000001',
        items: [{ product_id: 'p1', quantity: 1 }],
      });
      assertEqualOrThrow(
        overshoot.status,
        429,
        'cannot overshoot free quota while timeout slot reserved',
      );
      assertEqualOrThrow(overshoot.body.error.code, 'plan_limit', 'plan_limit code');

      // Retrying the timed-out order uses the EXACT same gateway_order_id and succeeds.
      const retried = await sitePost(site, store, '/api/v1/orders', req2);
      assertEqualOrThrow(retried.status, 201, 'retry after timeout succeeds');
      assertEqualOrThrow(timeoutIds[0], timeoutIds[1], 'retry sends identical gateway_order_id');

      // Overlapping assist requests enforce cooldown; failed relay releases the reservation.
      let releaseAssist!: () => void;
      handler = async () => {
        await new Promise<void>((resolve) => (releaseAssist = resolve));
        return replyError('x', 'pos_timeout', 'timeout', 504);
      };
      const assist1 = sitePost(site, store, `/api/v1/orders/${retried.body.order_token}/assist`, {
        kind: 'call_waiter',
      });
      const assist2 = await sitePost(
        site,
        store,
        `/api/v1/orders/${retried.body.order_token}/assist`,
        { kind: 'call_waiter' },
      );
      assertEqualOrThrow(assist2.status, 429, 'overlapping assist request hits cooldown');
      assertEqualOrThrow(
        assist2.body.error.code,
        'slow_down',
        'overlapping assist returns slow_down',
      );
      releaseAssist();
      assertEqualOrThrow((await assist1).status, 504, 'failed assist relay returns 504');
      handler = async () => replyOk('x', { duplicate: false });
      assertEqualOrThrow(
        (
          await sitePost(site, store, `/api/v1/orders/${retried.body.order_token}/assist`, {
            kind: 'call_waiter',
          })
        ).status,
        200,
        'immediate retry succeeds because failed relay released cooldown reservation',
      );
      nowMs += 49 * 3_600_000;
      assertEqualOrThrow(
        (
          await sitePost(
            site,
            store,
            `/api/v1/orders/${retried.body.order_token}`,
            undefined,
            '198.51.100.10',
            'GET',
          )
        ).status,
        404,
        'order expires after 48h TRACK_MS on track()',
      );
      assertEqualOrThrow(
        (
          await sitePost(site, store, `/api/v1/orders/${retried.body.order_token}/assist`, {
            kind: 'request_bill',
          })
        ).status,
        404,
        'expired order removed from registry',
      );
      // badCodes.blocked(ip) is enforced on order-scoped assist.
      for (let i = 0; i < 31; i += 1) {
        await sitePost(
          site,
          store,
          `/api/v1/orders/${'D'.repeat(22)}/assist`,
          { kind: 'call_waiter' },
          '198.51.100.55',
        );
      }
      const blockedAssist = await sitePost(
        site,
        store,
        `/api/v1/orders/${'D'.repeat(22)}/assist`,
        { kind: 'call_waiter' },
        '198.51.100.55',
      );
      assertEqualOrThrow(blockedAssist.status, 429, 'order assist enforces badCodes.blocked');
    }

    // client_ref fingerprint covers customer/note; uncertain timeouts survive later refusals.
    {
      const rep: any = {
        menu: {
          ...baseMenu(),
          store: {
            ...baseMenu().store,
            ordering: { ...baseMenu().store.ordering, ask_name: true, ask_phone: true },
          },
        },
        menuVersion: 1,
        status: { accepting: true, paused: false },
        orders: new Map(),
      };
      let handler!: (type: string, payload: any) => Promise<any>;
      const hubStub = {
        replica: () => rep,
        connected: () => true,
        request: (_id: string, type: string, payload: any) => handler(type, payload),
      };
      let tMs = 1_800_000_000_000;
      const site = new PublicSite(hubStub as any, siteDir, () => tMs, {
        ordersPerMinute: 100,
        freeOrdersPerHour: 2,
        isFree: () => true,
      });

      // RequestFailed on fresh attempt rolls back free reservation, uncommitted ref, and cooldown.
      handler = async () => {
        throw new RequestFailed('pos_offline', 'The store is not connected', 503);
      };
      const offlineFresh = await sitePost(site, store, '/api/v1/orders', {
        token: tToken,
        client_ref: 'ref_offline_fresh_01',
        items: [{ product_id: 'p1', quantity: 1 }],
        customer: { name: 'Ana', phone: '555-1' },
        note: 'no ice',
      });
      assertEqualOrThrow(offlineFresh.status, 503, 'fresh RequestFailed returns 503');
      // Same client_ref with modified note succeeds immediately (ref and cooldown were rolled back).
      handler = async () => replyOk('x', { status: 'pending_review', duplicate: false });
      const afterOffline = await sitePost(site, store, '/api/v1/orders', {
        token: tToken,
        client_ref: 'ref_offline_fresh_01',
        items: [{ product_id: 'p1', quantity: 1 }],
        customer: { name: 'Ana', phone: '555-1' },
        note: 'allergy: nuts',
      });
      assertEqualOrThrow(
        afterOffline.status,
        201,
        'fresh RequestFailed did not stick ref or cooldown',
      );

      // Reusing client_ref with different note or customer returns 409 client_ref_conflict.
      const noteConflict = await sitePost(site, store, '/api/v1/orders', {
        token: tToken,
        client_ref: 'ref_offline_fresh_01',
        items: [{ product_id: 'p1', quantity: 1 }],
        customer: { name: 'Ana', phone: '555-1' },
        note: 'extra hot',
      });
      assertEqualOrThrow(noteConflict.status, 409, 'changed note triggers client_ref_conflict');
      assertEqualOrThrow(noteConflict.body.error.code, 'client_ref_conflict', 'note conflict code');

      // Timeout followed by a definitive refusal still retains the original gateway_order_id for retry.
      tMs += 20_000;
      const guardedIds: string[] = [];
      let attempt = 0;
      handler = async (_type, payload) => {
        attempt += 1;
        guardedIds.push(payload.gateway_order_id);
        if (attempt === 1) return replyError('x', 'pos_timeout', 'timeout', 504);
        if (attempt === 2) return replyError('x', 'ordering_paused', 'paused', 409);
        return replyOk('x', { status: 'pending_review', duplicate: true });
      };
      const guardedBody = {
        token: tToken,
        client_ref: 'ref_timeout_refusal_01',
        items: [{ product_id: 'p1', quantity: 1 }],
        customer: { name: 'Bea', phone: '555-2' },
        note: 'hot',
      };
      assertEqualOrThrow(
        (await sitePost(site, store, '/api/v1/orders', guardedBody)).status,
        504,
        'initial attempt times out',
      );
      assertEqualOrThrow(
        (await sitePost(site, store, '/api/v1/orders', guardedBody)).status,
        409,
        'subsequent refusal returns 409',
      );
      const recoveredSubmit = await sitePost(site, store, '/api/v1/orders', guardedBody);
      assertEqualOrThrow(recoveredSubmit.status, 201, 'final retry succeeds after refusal');
      assertEqualOrThrow(
        guardedIds[0],
        guardedIds[1],
        'refusal retry keeps original gateway_order_id',
      );
      assertEqualOrThrow(
        guardedIds[0],
        guardedIds[2],
        'final retry after refusal still keeps original gateway_order_id',
      );
      const customerConflict = await sitePost(site, store, '/api/v1/orders', {
        token: tToken,
        client_ref: 'ref_offline_fresh_01',
        items: [{ product_id: 'p1', quantity: 1 }],
        customer: { name: 'Ben', phone: '555-1' },
        note: 'allergy: nuts',
      });
      assertEqualOrThrow(
        customerConflict.status,
        409,
        'changed customer triggers client_ref_conflict',
      );

      // Toggling ask_name/ask_phone mid-retry keeps client_ref identity and replays original submission.
      tMs += 2 * 3_600_000;
      const toggledPayloads: any[] = [];
      let toggleAttempt = 0;
      handler = async (_type, payload) => {
        toggleAttempt += 1;
        toggledPayloads.push(payload);
        if (toggleAttempt === 1) return replyError('x', 'pos_timeout', 'timeout', 504);
        return replyOk('x', { status: 'pending_review', duplicate: true });
      };
      const tableRetryBody = {
        token: tToken,
        client_ref: 'ref_toggle_contact_01',
        items: [{ product_id: 'p1', quantity: 1 }],
        customer: { name: 'Cara', phone: '555-9' },
        note: 'extra hot',
      };
      assertEqualOrThrow(
        (await sitePost(site, store, '/api/v1/orders', tableRetryBody)).status,
        504,
        'table order times out before contact setting toggle',
      );
      rep.menu = {
        ...rep.menu,
        store: {
          ...rep.menu.store,
          ordering: { ...rep.menu.store.ordering, ask_name: false, ask_phone: false },
        },
      };
      rep.menuVersion += 1;
      const tableRetryAfterToggle = await sitePost(site, store, '/api/v1/orders', tableRetryBody);
      assertEqualOrThrow(
        tableRetryAfterToggle.status,
        201,
        'table retry succeeds after ask_name/ask_phone toggle instead of client_ref_conflict',
      );
      assertEqualOrThrow(
        toggledPayloads[1].gateway_order_id,
        toggledPayloads[0].gateway_order_id,
        'table retry after contact toggle reuses original gateway_order_id',
      );
      assertEqualOrThrow(
        JSON.stringify(toggledPayloads[1].customer),
        JSON.stringify({ name: 'Cara', phone: '555-9' }),
        'table retry after contact toggle replays original submitted customer fields',
      );

      // Counter retry after ask_phone turns on still replays the original submission cleanly.
      tMs += 20_000;
      const counterToken = 'c'.repeat(22);
      const counterHash = crypto.createHash('sha256').update(counterToken).digest('hex');
      rep.menu = {
        ...rep.menu,
        store: {
          ...rep.menu.store,
          counter_token_hash: counterHash,
          ordering: {
            ...rep.menu.store.ordering,
            counter: true,
            ask_name: false,
            ask_phone: false,
          },
        },
      };
      rep.menuVersion += 1;
      const counterPayloads: any[] = [];
      let counterAttempt = 0;
      handler = async (_type, payload) => {
        counterAttempt += 1;
        counterPayloads.push(payload);
        if (counterAttempt === 1) return replyError('x', 'pos_timeout', 'timeout', 504);
        return replyOk('x', { status: 'pending_review', duplicate: true });
      };
      const counterRetryBody = {
        token: counterToken,
        client_ref: 'ref_toggle_counter_01',
        items: [{ product_id: 'p1', quantity: 1 }],
        customer: { name: 'Dan', phone: null },
      };
      assertEqualOrThrow(
        (await sitePost(site, store, '/api/v1/orders', counterRetryBody)).status,
        504,
        'counter order times out before ask_phone toggle',
      );
      rep.menu = {
        ...rep.menu,
        store: {
          ...rep.menu.store,
          ordering: { ...rep.menu.store.ordering, counter: true, ask_name: true, ask_phone: true },
        },
      };
      rep.menuVersion += 1;
      const counterRetryAfterToggle = await sitePost(
        site,
        store,
        '/api/v1/orders',
        counterRetryBody,
      );
      assertEqualOrThrow(
        counterRetryAfterToggle.status,
        201,
        'counter retry succeeds after ask_phone turns on instead of contact_required',
      );
      assertEqualOrThrow(
        counterPayloads[1].gateway_order_id,
        counterPayloads[0].gateway_order_id,
        'counter retry after ask_phone toggle reuses original gateway_order_id',
      );

      // Committed retry short-circuits locally when POS is offline/paused without re-sending.
      let posCalls = 0;
      handler = async () => {
        posCalls += 1;
        return replyOk('x', { status: 'pending_review', duplicate: true });
      };
      rep.status = { accepting: false, paused: true };
      const committedWhilePaused = await sitePost(site, store, '/api/v1/orders', counterRetryBody);
      assertEqualOrThrow(
        committedWhilePaused.status,
        201,
        'committed retry short-circuits while store is paused',
      );
      assertEqualOrThrow(
        committedWhilePaused.body.order_token,
        counterRetryAfterToggle.body.order_token,
        'short-circuited retry returns original order_token',
      );
      assertEqualOrThrow(committedWhilePaused.body.duplicate, true, 'short-circuited as duplicate');
      assertEqualOrThrow(posCalls, 0, 'committed retry does not re-send order.submit to POS');
      rep.status = { accepting: true, paused: false };

      // Uncertain retry still asks a connected paused POS so an already-committed order can settle.
      tMs += 2 * 3_600_000;
      let pausedUncertainAttempts = 0;
      handler = async () => {
        pausedUncertainAttempts += 1;
        if (pausedUncertainAttempts === 1) return replyError('x', 'pos_timeout', 'timeout', 504);
        return replyOk('x', { status: 'pending_review', duplicate: true });
      };
      const uncertainPauseBody = {
        token: tToken,
        client_ref: 'ref_uncertain_pause_01',
        items: [{ product_id: 'p1', quantity: 1 }],
      };
      assertEqualOrThrow(
        (await sitePost(site, store, '/api/v1/orders', uncertainPauseBody)).status,
        504,
        'uncertain order times out before pause',
      );
      rep.status = { accepting: false, paused: true };
      const settledWhilePaused = await sitePost(site, store, '/api/v1/orders', uncertainPauseBody);
      assertEqualOrThrow(
        settledWhilePaused.status,
        201,
        'uncertain retry forwards to paused POS and settles duplicate',
      );
      assertEqualOrThrow(
        pausedUncertainAttempts,
        2,
        'paused POS was consulted for uncertain retry',
      );
      rep.status = { accepting: true, paused: false };

      // Expired reservation at t+61m is purged before needsFreeSlot so retry re-reserves and blocks overshoot.
      tMs += 2 * 3_600_000;
      const retryIds: string[] = [];
      handler = async (_type, payload) => {
        retryIds.push(payload.gateway_order_id);
        return replyError('x', 'pos_timeout', 'timeout', 504);
      };
      const r1Req = {
        token: tToken,
        client_ref: 'ref_expired_res_0001',
        items: [{ product_id: 'p1', quantity: 1 }],
      };
      assertEqualOrThrow(
        (await sitePost(site, store, '/api/v1/orders', r1Req)).status,
        504,
        'R1 times out at t=0',
      );

      // RequestFailed during retry of a prior timeout preserves client_ref -> gateway_order_id.
      handler = async () => {
        throw new RequestFailed('pos_offline', 'The store is not connected', 503);
      };
      assertEqualOrThrow(
        (await sitePost(site, store, '/api/v1/orders', r1Req)).status,
        503,
        'R1 retry fails offline',
      );

      tMs += 30 * 60_000;
      handler = async () => replyOk('x', { status: 'pending_review', duplicate: false });
      assertEqualOrThrow(
        (
          await sitePost(site, store, '/api/v1/orders', {
            token: tToken,
            client_ref: 'ref_mid_window_00001',
            items: [{ product_id: 'p1', quantity: 1 }],
          })
        ).status,
        201,
        'R2 takes 1 of 2 free slots at t=30m',
      );

      // Advance to t=61m: R1's t=0 reservation has expired while R2 still counts (1/2).
      tMs += 31 * 60_000;
      let releaseR1!: () => void;
      handler = async (_type, payload) => {
        retryIds.push(payload.gateway_order_id);
        await new Promise<void>((resolve) => (releaseR1 = resolve));
        return replyOk('x', { status: 'pending_review', duplicate: true });
      };
      const r1InFlight = sitePost(site, store, '/api/v1/orders', r1Req);
      await new Promise((resolve) => setImmediate(resolve));
      const r3 = await sitePost(site, store, '/api/v1/orders', {
        token: tToken,
        client_ref: 'ref_concurrent_r3_01',
        items: [{ product_id: 'p1', quantity: 1 }],
      });
      assertEqualOrThrow(
        r3.status,
        429,
        'concurrent R3 blocked while retried R1 holds re-acquired slot',
      );
      assertEqualOrThrow(
        r3.body.error.code,
        'plan_limit',
        'plan_limit enforced across expired reservation retry',
      );
      releaseR1();
      const r1Done = await r1InFlight;
      assertEqualOrThrow(r1Done.status, 201, 'retried R1 completes');
      assertEqualOrThrow(
        retryIds[0],
        retryIds[1],
        'prior timeout gateway_order_id survived offline retry',
      );

      // Submission payloads are cleared on commit and after the short uncertain-retry window.
      tMs += 2 * 3_600_000;
      const refs = (site as any).registries.get(store.id).refs as Map<string, any>;
      handler = async () => replyOk('x', { status: 'pending_review', duplicate: false });
      const commitClearRes = await sitePost(site, store, '/api/v1/orders', {
        token: tToken,
        client_ref: 'ref_clear_on_commit_01',
        items: [{ product_id: 'p1', quantity: 1 }],
        customer: { name: 'Eli', phone: '555-3' },
        note: 'no sugar',
      });
      assertEqualOrThrow(commitClearRes.status, 201, 'normal order commits');
      assertEqualOrThrow(
        refs.get('ref_clear_on_commit_01')?.submission,
        null,
        'committed ref clears submission immediately',
      );

      tMs += 20_000;
      const expirePayloads: any[] = [];
      handler = async (_type, payload) => {
        expirePayloads.push(payload);
        return replyError('x', 'pos_timeout', 'timeout', 504);
      };
      const expirePruneBody = {
        token: tToken,
        client_ref: 'ref_expire_prune_001',
        items: [{ product_id: 'p1', quantity: 1 }],
        customer: { name: 'Fay', phone: '555-4' },
        note: 'warm',
      };
      assertEqualOrThrow(
        (await sitePost(site, store, '/api/v1/orders', expirePruneBody)).status,
        504,
        'uncertain order times out before expiry',
      );
      assertOrThrow(
        Boolean(refs.get('ref_expire_prune_001')?.submission),
        'uncertain ref holds submission briefly for immediate retry',
      );
      tMs += 60 * 60_000;
      handler = async () => replyOk('x', { status: 'pending_review', duplicate: false });
      assertEqualOrThrow(
        (
          await sitePost(site, store, '/api/v1/orders', {
            token: tToken,
            client_ref: 'ref_prune_trigger_01',
            items: [{ product_id: 'p1', quantity: 1 }],
          })
        ).status,
        201,
        'subsequent order triggers prune',
      );
      assertEqualOrThrow(
        refs.get('ref_expire_prune_001')?.submission,
        null,
        'prune clears expired uncertain submission',
      );
      handler = async (_type, payload) => {
        expirePayloads.push(payload);
        return replyOk('x', { status: 'pending_review', duplicate: true });
      };
      const postExpiryRetry = await sitePost(site, store, '/api/v1/orders', expirePruneBody);
      assertEqualOrThrow(postExpiryRetry.status, 201, 'post-expiry retry still succeeds');
      assertEqualOrThrow(
        expirePayloads[1].gateway_order_id,
        expirePayloads[0].gateway_order_id,
        'post-expiry retry rebuilds submission with preserved gateway_order_id',
      );
      assertEqualOrThrow(
        refs.get('ref_expire_prune_001')?.submission,
        null,
        'post-expiry retry leaves submission cleared',
      );

      // Direct lookup after expiry clears submission without needing another order to prune first.
      tMs += 2 * 3_600_000;
      const lookupPayloads: any[] = [];
      handler = async (_type, payload) => {
        lookupPayloads.push(payload);
        return replyError('x', 'pos_timeout', 'timeout', 504);
      };
      const expireLookupBody = {
        token: tToken,
        client_ref: 'ref_expire_lookup_01',
        items: [{ product_id: 'p1', quantity: 1 }],
        customer: { name: 'Gus', phone: '555-5' },
      };
      assertEqualOrThrow(
        (await sitePost(site, store, '/api/v1/orders', expireLookupBody)).status,
        504,
        'lookup-expiry order times out',
      );
      assertOrThrow(
        Boolean(refs.get('ref_expire_lookup_01')?.submission),
        'lookup-expiry ref holds submission before TTL',
      );
      tMs += 60 * 60_000;
      assertEqualOrThrow(
        (await sitePost(site, store, '/api/v1/orders', expireLookupBody)).status,
        504,
        'late lookup retry forwards and stays uncertain on timeout',
      );
      assertEqualOrThrow(
        lookupPayloads[1].gateway_order_id,
        lookupPayloads[0].gateway_order_id,
        'late lookup retry preserves gateway_order_id',
      );
      assertEqualOrThrow(
        refs.get('ref_expire_lookup_01')?.submission,
        null,
        'late lookup clears expired submission and does not re-retain it',
      );
    }
  }

  // ── Customer ordering page (order.js) VM DOM regression tests ─────────────
  {
    const orderJs = fs.readFileSync(path.join(siteDir, 'order.js'), 'utf8');
    const enJson = JSON.parse(fs.readFileSync(path.join(siteDir, 'i18n/en.json'), 'utf8'));

    class MockNode {
      nodeType = 1;
      tagName: string;
      children: any[] = [];
      parentNode: any = null;
      attrs = new Map<string, string>();
      listeners = new Map<string, ((ev: any) => void)[]>();
      dataset: Record<string, string> = {};
      className = '';
      value = '';
      disabled = false;
      hidden = false;
      checked = false;
      open = false;
      private _text = '';

      constructor(tag: string) {
        this.tagName = tag.toUpperCase();
      }
      get id() {
        return this.attrs.get('id') ?? '';
      }
      get textContent(): string {
        if (this.children.length === 0) return this._text;
        return this.children.map((c) => c.textContent).join('');
      }
      set textContent(v: string) {
        this.children = [];
        this._text = String(v);
      }
      setAttribute(name: string, val: string) {
        this.attrs.set(name, String(val));
        if (name === 'disabled') this.disabled = true;
        if (name === 'hidden') this.hidden = true;
      }
      removeAttribute(name: string) {
        this.attrs.delete(name);
        if (name === 'disabled') this.disabled = false;
        if (name === 'hidden') this.hidden = false;
      }
      getAttribute(name: string) {
        return this.attrs.get(name) ?? null;
      }
      addEventListener(name: string, fn: (ev: any) => void) {
        const list = this.listeners.get(name) ?? [];
        list.push(fn);
        this.listeners.set(name, list);
      }
      dispatch(name: string, ev: any = {}) {
        const event = { target: this, preventDefault() {}, ...ev };
        for (const fn of this.listeners.get(name) ?? []) fn(event);
      }
      append(...nodes: any[]) {
        for (const n of nodes) {
          if (n.parentNode) {
            const idx = n.parentNode.children.indexOf(n);
            if (idx >= 0) n.parentNode.children.splice(idx, 1);
          }
          n.parentNode = this;
          this.children.push(n);
        }
      }
      replaceChildren(...nodes: any[]) {
        for (const c of this.children) c.parentNode = null;
        this.children = [];
        this._text = '';
        this.append(...nodes);
      }
      replaceWith(node: any) {
        if (!this.parentNode) return;
        const idx = this.parentNode.children.indexOf(this);
        if (idx >= 0) {
          this.parentNode.children[idx] = node;
          node.parentNode = this.parentNode;
          this.parentNode = null;
        }
      }
      remove() {
        if (!this.parentNode) return;
        const idx = this.parentNode.children.indexOf(this);
        if (idx >= 0) this.parentNode.children.splice(idx, 1);
        this.parentNode = null;
      }
      showModal() {
        this.open = true;
      }
      close() {
        this.open = false;
        this.dispatch('close');
      }
      walk(fn: (n: any) => void) {
        fn(this);
        for (const c of this.children) if (c.walk) c.walk(fn);
      }
      findAll(pred: (n: any) => boolean): MockNode[] {
        const out: MockNode[] = [];
        this.walk((n) => {
          if (n.nodeType === 1 && pred(n)) out.push(n);
        });
        return out;
      }
      querySelectorAll(sel: string): MockNode[] {
        if (sel.startsWith('#')) {
          const target = sel.slice(1);
          return this.findAll((n) => n.id === target);
        }
        if (sel.startsWith('.')) {
          const cls = sel.slice(1);
          return this.findAll((n) => n.className.split(/\s+/).includes(cls));
        }
        const attrMatch = /^\[name=([^\]]+)\]$/.exec(sel);
        if (attrMatch) {
          return this.findAll((n) => n.getAttribute('name') === attrMatch[1]);
        }
        return this.findAll((n) => n.tagName.toLowerCase() === sel.toLowerCase());
      }
      querySelector(sel: string): MockNode | null {
        return this.querySelectorAll(sel)[0] ?? null;
      }
    }

    const createDomHarness = (options: {
      pathname: string;
      blockStorage?: boolean;
      initialLocal?: Record<string, string>;
      fetchHandler: (
        url: string,
        init?: any,
      ) => Promise<{ ok: boolean; status: number; json: () => Promise<any> }>;
    }) => {
      const appNode = new MockNode('div');
      appNode.setAttribute('id', 'app');
      const bodyNode = new MockNode('body');
      bodyNode.append(appNode);
      const doc: any = {
        title: '',
        documentElement: { lang: 'en', dir: 'ltr' },
        body: bodyNode,
        createElement: (tag: string) => new MockNode(tag),
        createTextNode: (text: string) => ({ nodeType: 3, textContent: String(text) }),
        getElementById: (id: string) => bodyNode.querySelector(`#${id}`),
      };
      const timers = new Map<number, { fn: () => void; ms: number }>();
      let nextTimer = 1;
      const winListeners = new Map<string, (() => void)[]>();
      const loc = { pathname: options.pathname };
      const deniedStorage = {
        getItem() {
          throw new Error('SecurityError: blocked');
        },
        setItem() {
          throw new Error('SecurityError: blocked');
        },
      };
      const memStorage = (seed?: Record<string, string>) => {
        const m = new Map<string, string>(Object.entries(seed ?? {}));
        return {
          getItem: (k: string) => (m.has(k) ? m.get(k)! : null),
          setItem: (k: string, v: string) => m.set(k, String(v)),
        };
      };
      const local = options.blockStorage ? deniedStorage : memStorage(options.initialLocal);
      const session = options.blockStorage ? deniedStorage : memStorage();
      const sandbox: any = {
        document: doc,
        location: loc,
        navigator: { languages: ['en'], language: 'en' },
        localStorage: local,
        sessionStorage: session,
        history: {
          pushState: (_s: unknown, _t: string, nextPath: string) => {
            loc.pathname = nextPath;
          },
        },
        crypto: {
          getRandomValues: (arr: Uint8Array) => crypto.randomFillSync(arr),
        },
        btoa: (str: string) => Buffer.from(str, 'binary').toString('base64'),
        Intl,
        fetch: options.fetchHandler,
        setTimeout: (fn: () => void, ms: number) => {
          const id = nextTimer++;
          timers.set(id, { fn, ms });
          return id;
        },
        clearTimeout: (id: number) => {
          timers.delete(id);
        },
        window: null as any,
      };
      sandbox.window = {
        addEventListener: (name: string, fn: () => void) => {
          const list = winListeners.get(name) ?? [];
          list.push(fn);
          winListeners.set(name, list);
        },
        dispatch: (name: string) => {
          for (const fn of winListeners.get(name) ?? []) fn();
        },
      };
      const flush = async () => {
        for (let i = 0; i < 3; i += 1) await new Promise((resolve) => setImmediate(resolve));
      };
      vm.runInNewContext(orderJs, sandbox);
      return { doc, bodyNode, appNode, loc, timers, win: sandbox.window, local, flush };
    };

    const vmToken = 'T'.repeat(22);
    const vmOrderToken = 'O'.repeat(22);
    const sampleMenu = {
      store: {
        name: 'VM Cafe',
        currency: 'USD',
        fraction_digits: 2,
        timezone: 'UTC',
        language: 'en',
        ordering: {
          mode: 'order',
          pay_note: '',
          call_waiter: true,
          request_bill: true,
          ask_name: true,
          ask_phone: false,
          counter: false,
        },
      },
      categories: [{ id: 'c1', name: 'Coffee', parent_id: null, sort_order: 1 }],
      products: [
        {
          id: 'p1',
          category_id: 'c1',
          name: 'Espresso',
          description: null,
          price: 3,
          tags: [],
          dietary_tags: [],
          available: true,
          has_image: false,
          image_version: null,
          variants: [],
          addon_group_ids: ['g1'],
          sort_order: 1,
        },
      ],
      addon_groups: [
        {
          id: 'g1',
          name: 'Shots',
          required: true,
          min_selection: 2,
          max_selection: 3,
          allow_multiple_quantities: true,
          addons: [{ id: 'a1', name: 'Extra Shot', price: 1, available: true }],
        },
      ],
    };

    // Blocked storage renders menu, assists, multi-qty add-ons, focus preservation, and retry locking.
    const calls: { url: string; body: any }[] = [];
    const deferredQuotes: ((value: any) => void)[] = [];
    let submitCount = 0;
    let releaseRetrySubmit: ((value: any) => void) | null = null;
    const h1 = createDomHarness({
      pathname: `/t/${vmToken}`,
      blockStorage: true,
      fetchHandler: async (url, init) => {
        const parsedBody = init?.body ? JSON.parse(init.body) : null;
        calls.push({ url, body: parsedBody });
        if (url === '/assets/i18n/en.json')
          return { ok: true, status: 200, json: async () => enJson };
        if (url === '/api/v1/menu')
          return { ok: true, status: 200, json: async () => ({ menu: sampleMenu }) };
        if (url === `/api/v1/table/${vmToken}`) {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              kind: 'table',
              label: 'T1',
              closed: null,
              call_waiter: true,
              request_bill: true,
              ask_name: true,
              ask_phone: false,
              name_required: false,
              phone_required: false,
              pay_note: '',
            }),
          };
        }
        if (url === '/api/v1/assist')
          return { ok: true, status: 200, json: async () => ({ duplicate: false }) };
        if (url === '/api/v1/quote') {
          return await new Promise((resolve) => deferredQuotes.push(resolve));
        }
        if (url === '/api/v1/orders') {
          submitCount += 1;
          if (submitCount === 1) {
            return {
              ok: false,
              status: 409,
              json: async () => ({ error: { code: 'product_unavailable' } }),
            };
          }
          if (submitCount === 2) {
            return {
              ok: false,
              status: 504,
              json: async () => ({ error: { code: 'pos_timeout' } }),
            };
          }
          return await new Promise((resolve) => (releaseRetrySubmit = resolve));
        }
        if (url === `/api/v1/orders/${vmOrderToken}`) {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              status: 'received',
              display_number: 'Q-1',
              connected: true,
              can_assist: true,
            }),
          };
        }
        return { ok: false, status: 404, json: async () => ({}) };
      },
    });
    await h1.flush();
    assertOrThrow(h1.appNode.children.length > 0, 'blocked storage still renders ordering page');

    // Menu view includes Call waiter / Request the bill buttons calling POST /api/v1/assist.
    const waiterBtn = h1.appNode.findAll(
      (n) => n.tagName === 'BUTTON' && n.textContent === 'Call waiter',
    )[0];
    assertOrThrow(waiterBtn, 'menuView renders Call waiter button');
    waiterBtn.dispatch('click');
    await h1.flush();
    assertOrThrow(
      calls.some(
        (c) =>
          c.url === '/api/v1/assist' && c.body?.token === vmToken && c.body?.kind === 'call_waiter',
      ),
      'menuView assist calls POST /api/v1/assist with token and kind',
    );

    // Product dialog renders multi-quantity stepper and preserves textarea node identity across clicks.
    const itemBtn = h1.appNode.findAll((n) => n.className === 'item')[0];
    itemBtn.dispatch('click');
    const prodDlg = h1.doc.getElementById('productdlg');
    const noteArea = prodDlg.querySelector('textarea');
    const addBtn = prodDlg.findAll(
      (n) => n.tagName === 'BUTTON' && n.textContent === 'Add to order',
    )[0];
    const moreShot = prodDlg.findAll(
      (n) => n.tagName === 'BUTTON' && n.getAttribute('aria-label') === 'More Extra Shot',
    )[0];
    assertOrThrow(
      moreShot && addBtn.disabled,
      'multi-qty add-on stepper starts with Add disabled below min_selection',
    );
    moreShot.dispatch('click');
    moreShot.dispatch('click');
    assertEqualOrThrow(
      addBtn.disabled,
      false,
      'Add to order enables once multi-qty reaches min_selection=2',
    );
    moreShot.dispatch('click');
    assertEqualOrThrow(moreShot.disabled, true, 'stepper caps at max_selection=3');
    assertEqualOrThrow(
      prodDlg.querySelector('textarea'),
      noteArea,
      'product dialog preserves textarea node across clicks',
    );
    addBtn.dispatch('click');

    // Open cart dialog and verify stale quote does NOT re-enable checkout & inputs stay intact.
    const cartBarBtn = h1.appNode.findAll(
      (n) => n.tagName === 'BUTTON' && n.textContent.includes('View order'),
    )[0];
    cartBarBtn.dispatch('click');
    const cartDlg = h1.doc.getElementById('cartdlg');
    const nameInput = cartDlg.querySelector('[name=name]');
    const submitBtn = cartDlg.querySelector('#cartsubmit');
    assertEqualOrThrow(submitBtn.disabled, true, 'checkout disabled before quote resolves');
    // Fire quote timer 1 so Quote A is in flight.
    const timer1 = [...h1.timers.entries()][0];
    h1.timers.delete(timer1[0]);
    timer1[1].fn();
    await h1.flush();
    assertEqualOrThrow(deferredQuotes.length, 1, 'Quote A is in flight');
    // Add another item while Quote A is in flight (synchronously advances quoteSeq).
    itemBtn.dispatch('click');
    const prodDlg2 = h1.doc.getElementById('productdlg');
    const moreShot2 = prodDlg2.findAll(
      (n) => n.tagName === 'BUTTON' && n.getAttribute('aria-label') === 'More Extra Shot',
    )[0];
    moreShot2.dispatch('click');
    moreShot2.dispatch('click');
    prodDlg2
      .findAll((n) => n.tagName === 'BUTTON' && n.textContent === 'Add to order')[0]
      .dispatch('click');
    // Resolve stale Quote A BEFORE Quote B's timer runs.
    deferredQuotes.shift()!({
      ok: true,
      status: 200,
      json: async () => ({ subtotal: 6, tax: 0, total: 6, lines: [{ line_total: 6 }] }),
    });
    await h1.flush();
    assertEqualOrThrow(
      submitBtn.disabled,
      true,
      'stale Quote A is ignored and does not enable checkout',
    );
    assertEqualOrThrow(
      cartDlg.querySelector('[name=name]'),
      nameInput,
      'cart dialog preserves name input node across quote updates',
    );

    // Fire Quote B and resolve it.
    const timer2 = [...h1.timers.entries()][0];
    h1.timers.delete(timer2[0]);
    timer2[1].fn();
    await h1.flush();
    deferredQuotes.shift()!({
      ok: true,
      status: 200,
      json: async () => ({
        subtotal: 11,
        tax: 0,
        total: 11,
        lines: [{ line_total: 6 }, { line_total: 5 }],
      }),
    });
    await h1.flush();
    assertEqualOrThrow(submitBtn.disabled, false, 'fresh Quote B enables checkout');

    // Definitive refusal (409) clears cart.ref so edits get a fresh ref; uncertain timeout (504) locks
    // cart edits and preserves cart.ref so retrying never duplicates an already-committed order.
    const cartErr = cartDlg.querySelector('#carterr');
    submitBtn.dispatch('click');
    await h1.flush();
    assertEqualOrThrow(cartErr.hidden, false, 'definitive refusal unhides #carterr');
    assertEqualOrThrow(nameInput.disabled, false, 'definitive refusal keeps cart editable');
    const firstOrderCall = calls.filter((c) => c.url === '/api/v1/orders')[0];
    nameInput.value = 'Alex';
    nameInput.dispatch('input');
    assertEqualOrThrow(cartErr.hidden, true, 'editing cart field clears #carterr');
    submitBtn.dispatch('click');
    await h1.flush();
    assertEqualOrThrow(cartErr.hidden, false, 'uncertain 504 timeout shows #carterr');
    assertEqualOrThrow(
      nameInput.disabled,
      true,
      'uncertain 504 locks contact inputs against edits',
    );
    assertEqualOrThrow(itemBtn.disabled, true, 'uncertain 504 locks menu item buttons');
    const removeButtons = cartDlg.findAll((n) => n.getAttribute('aria-label') === 'Remove');
    assertOrThrow(
      removeButtons.length > 0 && removeButtons.every((b) => b.disabled),
      'uncertain 504 disables line removal buttons',
    );
    const secondOrderCall = calls.filter((c) => c.url === '/api/v1/orders')[1];
    assertOrThrow(
      firstOrderCall.body.client_ref !== secondOrderCall.body.client_ref,
      'editing cart after definitive refusal uses a fresh client_ref',
    );
    // Attempting to mutate input while locked cannot alter cart or clear client_ref.
    nameInput.value = 'Tampered';
    nameInput.dispatch('input');
    submitBtn.dispatch('click');
    await h1.flush();
    assertEqualOrThrow(cartErr.hidden, true, 'retrying submit hides stale #carterr while sending');
    const thirdOrderCall = calls.filter((c) => c.url === '/api/v1/orders')[2];
    assertEqualOrThrow(
      thirdOrderCall.body.client_ref,
      secondOrderCall.body.client_ref,
      'retry after uncertain 504 preserves the exact same client_ref',
    );
    assertEqualOrThrow(
      thirdOrderCall.body.customer.name,
      'Alex',
      'locked edit cannot alter submitted customer name before retry settles',
    );
    releaseRetrySubmit!({
      ok: true,
      status: 201,
      json: async () => ({ order_token: vmOrderToken, status: 'received', duplicate: false }),
    });
    await h1.flush();
    assertEqualOrThrow(
      h1.loc.pathname,
      `/o/${vmOrderToken}`,
      'post-submit navigates to tracking even with blocked sessionStorage',
    );

    // Non-404 /api/v1/table error renders errorText(result), not hardcoded err.code.
    const h2 = createDomHarness({
      pathname: `/t/${vmToken}`,
      fetchHandler: async (url) => {
        if (url === '/assets/i18n/en.json')
          return { ok: true, status: 200, json: async () => enJson };
        if (url === '/api/v1/menu')
          return { ok: true, status: 200, json: async () => ({ menu: sampleMenu }) };
        return {
          ok: false,
          status: 503,
          json: async () => ({ error: { code: 'menu_unavailable' } }),
        };
      },
    });
    await h2.flush();
    assertEqualOrThrow(
      h2.appNode.findAll((n) => n.className === 'notice error')[0]?.textContent,
      enJson['err.offline'],
      '503 /api/v1/table shows offline error text, not invalid QR code',
    );

    // Initial trackView non-404 failure shows header and error notice; route changes cancel in-flight polls.
    let resolvePoll!: (v: any) => void;
    let pollCalls = 0;
    const h3 = createDomHarness({
      pathname: `/o/${vmOrderToken}`,
      fetchHandler: async (url) => {
        if (url === '/assets/i18n/en.json')
          return { ok: true, status: 200, json: async () => enJson };
        if (url === '/api/v1/menu')
          return { ok: true, status: 200, json: async () => ({ menu: sampleMenu }) };
        if (url === `/api/v1/orders/${vmOrderToken}`) {
          pollCalls += 1;
          if (pollCalls === 1) {
            return {
              ok: false,
              status: 503,
              json: async () => ({ error: { code: 'pos_offline' } }),
            };
          }
          return await new Promise((resolve) => (resolvePoll = resolve));
        }
        return { ok: false, status: 404, json: async () => ({}) };
      },
    });
    await h3.flush();
    assertOrThrow(
      h3.appNode.querySelector('header') &&
        h3.appNode.findAll((n) => n.className === 'notice error')[0]?.textContent ===
          enJson['err.offline'],
      'initial trackView non-404 failure renders header and error notice instead of blank screen',
    );
    // Start second poll, navigate away to '/' while it is in flight, then resolve it.
    const pollTimer = [...h3.timers.entries()][0];
    h3.timers.delete(pollTimer[0]);
    pollTimer[1].fn();
    await h3.flush();
    h3.loc.pathname = '/';
    h3.win.dispatch('popstate');
    await h3.flush();
    assertEqualOrThrow(h3.timers.size, 0, 'navigating away clears poll timer');
    resolvePoll({
      ok: true,
      status: 200,
      json: async () => ({ status: 'received', connected: true, can_assist: false }),
    });
    await h3.flush();
    assertEqualOrThrow(
      h3.timers.size,
      0,
      'in-flight poll resolving after route change does not leak a timer',
    );

    // An accepted order with an open manual payment still lets the customer send a reference.
    const hAccepted = createDomHarness({
      pathname: `/o/${vmOrderToken}`,
      fetchHandler: async (url) => {
        if (url === '/assets/i18n/en.json')
          return { ok: true, status: 200, json: async () => enJson };
        if (url === '/api/v1/menu')
          return { ok: true, status: 200, json: async () => ({ menu: sampleMenu }) };
        if (url === `/api/v1/orders/${vmOrderToken}`) {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              status: 'accepted',
              display_number: 'Q-9',
              connected: true,
              can_assist: false,
              manual_payment: {
                method_id: 'm1',
                name: 'Bank transfer',
                instructions: 'Send to IBAN 1',
                payment_url: null,
                qr_svg_base64: null,
                amount: '9.00',
                currency: 'USD',
                expires_at: '2100-01-01T00:00:00Z',
                claimed_reference: null,
              },
            }),
          };
        }
        return { ok: false, status: 404, json: async () => ({}) };
      },
    });
    await hAccepted.flush();
    assertOrThrow(
      hAccepted.appNode.querySelector('[name=reference]'),
      'the reference field stays after the order is accepted',
    );

    // Uncertain cart reload/retry recovery: preserves locked payload across reload and language
    // switch, keeps retry enabled despite quote failure, stays locked on transient refusals, and
    // unlocks cleanly on permanent non-retryable 4xx refusals while keeping sold-out items disabled.
    const h4Menu = {
      ...sampleMenu,
      products: [
        { ...sampleMenu.products[0], addon_group_ids: [] },
        {
          ...sampleMenu.products[0],
          id: 'p_soldout',
          name: 'Sold Out Cake',
          available: false,
          addon_group_ids: [],
          sort_order: 2,
        },
      ],
    };
    const lockedRef = 'locked_ref_01234567';
    const h4OrderBodies: any[] = [];
    const h4Responses: { ok: boolean; status: number; body: any }[] = [
      { ok: false, status: 409, body: { error: { code: 'ordering_paused' } } },
      { ok: false, status: 429, body: { error: { code: 'slow_down' } } },
      { ok: false, status: 409, body: { error: { code: 'product_unavailable' } } },
      {
        ok: true,
        status: 201,
        body: { order_token: vmOrderToken, status: 'received', duplicate: false },
      },
    ];
    let h4QuoteOk = false;
    const h4 = createDomHarness({
      pathname: `/t/${vmToken}`,
      initialLocal: {
        [`flo:cart:${vmToken}`]: JSON.stringify({
          ref: lockedRef,
          uncertain: true,
          lines: [
            { product_id: 'p1', variant_id: null, quantity: 1, note: '', addons: [] },
            { product_id: 'p_removed', variant_id: null, quantity: 1, note: '', addons: [] },
          ],
          note: 'no ice',
          name: 'Sam',
          phone: '',
        }),
      },
      fetchHandler: async (url, init) => {
        const parsedBody = init?.body ? JSON.parse(init.body) : null;
        if (url.startsWith('/assets/i18n/'))
          return { ok: true, status: 200, json: async () => enJson };
        if (url === '/api/v1/menu')
          return { ok: true, status: 200, json: async () => ({ menu: h4Menu }) };
        if (url === `/api/v1/table/${vmToken}`) {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              kind: 'table',
              label: 'T1',
              closed: null,
              call_waiter: false,
              request_bill: false,
              ask_name: true,
              ask_phone: false,
              name_required: false,
              phone_required: false,
              pay_note: '',
            }),
          };
        }
        if (url === '/api/v1/quote') {
          if (!h4QuoteOk) {
            return {
              ok: false,
              status: 409,
              json: async () => ({ error: { code: 'product_unavailable' } }),
            };
          }
          return {
            ok: true,
            status: 200,
            json: async () => ({ subtotal: 3, tax: 0, total: 3, lines: [{ line_total: 3 }] }),
          };
        }
        if (url === '/api/v1/orders') {
          h4OrderBodies.push(parsedBody);
          const next = h4Responses.shift()!;
          return { ok: next.ok, status: next.status, json: async () => next.body };
        }
        if (url === `/api/v1/orders/${vmOrderToken}`) {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              status: 'received',
              display_number: 'Q-2',
              connected: true,
              can_assist: false,
            }),
          };
        }
        return { ok: false, status: 404, json: async () => ({}) };
      },
    });
    await h4.flush();
    // Language switch re-runs route() and still preserves the locked payload including p_removed.
    const langSelect = h4.appNode.querySelector('select');
    assertOrThrow(langSelect, 'language selector rendered');
    langSelect.value = 'es';
    langSelect.dispatch('change');
    await h4.flush();

    const h4Items = h4.appNode.findAll((n) => n.className === 'item');
    assertEqualOrThrow(h4Items.length, 2, 'renders usable and sold-out items');
    assertEqualOrThrow(
      h4Items[0].disabled,
      true,
      'usable item disabled while cart.uncertain is true',
    );
    assertEqualOrThrow(
      h4Items[1].disabled,
      true,
      'sold-out item disabled while cart.uncertain is true',
    );

    const h4CartBarBtn = h4.appNode.findAll(
      (n) => n.tagName === 'BUTTON' && n.textContent.includes('View order'),
    )[0];
    h4CartBarBtn.dispatch('click');
    const h4CartDlg = h4.doc.getElementById('cartdlg');
    const h4SubmitBtn = h4CartDlg.querySelector('#cartsubmit');
    const h4NameInput = h4CartDlg.querySelector('[name=name]');
    assertEqualOrThrow(
      h4SubmitBtn.disabled,
      false,
      'locked cart retry stays enabled before quote resolves',
    );
    // Fire quote timer -> fails with quote.error; locked retry must STILL stay enabled.
    const h4QuoteTimer = [...h4.timers.entries()][0];
    h4.timers.delete(h4QuoteTimer[0]);
    h4QuoteTimer[1].fn();
    await h4.flush();
    assertEqualOrThrow(
      h4SubmitBtn.disabled,
      false,
      'locked cart retry stays enabled even when quote fails with error',
    );
    assertOrThrow(
      h4CartDlg.querySelector('#cartlines').textContent.includes(enJson.itemGone),
      'removed menu item stays in locked cart instead of being silently filtered out',
    );

    // Transient 409 ordering_paused and 429 slow_down preserve cart.uncertain and exact locked payload.
    h4SubmitBtn.dispatch('click');
    await h4.flush();
    assertEqualOrThrow(h4OrderBodies[0].client_ref, lockedRef, 'retry preserves locked client_ref');
    assertEqualOrThrow(
      h4OrderBodies[0].items.map((i: any) => i.product_id).join(','),
      'p1,p_removed',
      'retry preserves exact locked items across reload and language switch',
    );
    assertEqualOrThrow(
      JSON.parse(h4.local.getItem(`flo:cart:${vmToken}`)!).uncertain,
      true,
      '409 ordering_paused keeps cart.uncertain locked',
    );
    assertEqualOrThrow(h4NameInput.disabled, true, '409 ordering_paused keeps inputs locked');
    assertEqualOrThrow(h4Items[0].disabled, true, '409 ordering_paused keeps menu items locked');
    assertEqualOrThrow(h4SubmitBtn.disabled, false, '409 ordering_paused keeps retry enabled');

    h4SubmitBtn.dispatch('click');
    await h4.flush();
    assertEqualOrThrow(
      JSON.parse(h4.local.getItem(`flo:cart:${vmToken}`)!).uncertain,
      true,
      '429 slow_down keeps cart.uncertain locked',
    );

    // Permanent 409 product_unavailable unlocks cart, clears ref, and re-enables only usable items.
    h4SubmitBtn.dispatch('click');
    await h4.flush();
    const unlockedSaved = JSON.parse(h4.local.getItem(`flo:cart:${vmToken}`)!);
    assertEqualOrThrow(
      unlockedSaved.uncertain,
      false,
      '409 product_unavailable clears cart.uncertain',
    );
    assertEqualOrThrow(unlockedSaved.ref, '', '409 product_unavailable clears cart.ref');
    assertEqualOrThrow(h4NameInput.disabled, false, 'unlocking re-enables contact input');
    assertEqualOrThrow(h4Items[0].disabled, false, 'unlocking re-enables usable menu item button');
    assertEqualOrThrow(
      h4Items[1].disabled,
      true,
      'unlocking keeps sold-out menu item button disabled',
    );
    const h4RemoveBtns = h4CartDlg.findAll((n) => n.getAttribute('aria-label') === 'Remove');
    assertOrThrow(
      h4RemoveBtns.length === 2 && h4RemoveBtns.every((b) => !b.disabled),
      'unlocking re-enables line removal buttons',
    );
    assertEqualOrThrow(
      h4SubmitBtn.disabled,
      true,
      'after unlock, failed quote disables submit until cart is edited and re-quoted',
    );

    // Customer removes p_removed, fresh quote succeeds, and submits with a new client_ref.
    h4QuoteOk = true;
    h4RemoveBtns[1].dispatch('click');
    const h4QuoteTimer2 = [...h4.timers.entries()][0];
    h4.timers.delete(h4QuoteTimer2[0]);
    h4QuoteTimer2[1].fn();
    await h4.flush();
    assertEqualOrThrow(
      h4SubmitBtn.disabled,
      false,
      'removing unavailable item and quoting re-enables submit',
    );
    h4SubmitBtn.dispatch('click');
    await h4.flush();
    assertOrThrow(
      h4OrderBodies[3].client_ref !== lockedRef && h4OrderBodies[3].items.length === 1,
      'recovered submission uses a fresh client_ref with the edited cart',
    );
    assertEqualOrThrow(
      h4.loc.pathname,
      `/o/${vmOrderToken}`,
      'recovered order completes and navigates',
    );

    // Permanent 400/409 refusals (including addon_unavailable and server-side contact_required
    // when ask_phone turned on) unlock locked carts and re-schedule quoting on stale quote errors.
    for (const scenario of [
      {
        label: '400 contact_required',
        phoneRequired: true,
        status: 400,
        code: 'contact_required',
        expectedError: enJson['err.contact'],
      },
      {
        label: '409 client_ref_conflict',
        phoneRequired: false,
        status: 409,
        code: 'client_ref_conflict',
        expectedError: enJson['err.generic'],
      },
      {
        label: '409 addon_unavailable',
        phoneRequired: false,
        status: 409,
        code: 'addon_unavailable',
        expectedError: enJson['err.item'],
      },
      {
        label: '409 table_unavailable',
        phoneRequired: false,
        status: 409,
        code: 'table_unavailable',
        expectedError: enJson['err.code'],
      },
    ]) {
      let quoteAttempts = 0;
      let orderAttempts = 0;
      const h5 = createDomHarness({
        pathname: `/t/${vmToken}`,
        initialLocal: {
          [`flo:cart:${vmToken}`]: JSON.stringify({
            ref: 'locked_ref_scenario1',
            uncertain: true,
            lines: [{ product_id: 'p1', variant_id: null, quantity: 1, note: '', addons: [] }],
            note: '',
            name: 'Sam',
            phone: '',
          }),
        },
        fetchHandler: async (url) => {
          if (url === '/assets/i18n/en.json')
            return { ok: true, status: 200, json: async () => enJson };
          if (url === '/api/v1/menu')
            return { ok: true, status: 200, json: async () => ({ menu: h4Menu }) };
          if (url === `/api/v1/table/${vmToken}`) {
            return {
              ok: true,
              status: 200,
              json: async () => ({
                kind: 'counter',
                label: 'Counter',
                closed: null,
                call_waiter: false,
                request_bill: false,
                ask_name: true,
                ask_phone: true,
                name_required: true,
                phone_required: scenario.phoneRequired,
                pay_note: '',
              }),
            };
          }
          if (url === '/api/v1/quote') {
            quoteAttempts += 1;
            if (quoteAttempts === 1) {
              return {
                ok: false,
                status: 503,
                json: async () => ({ error: { code: 'pos_offline' } }),
              };
            }
            return {
              ok: true,
              status: 200,
              json: async () => ({ subtotal: 3, tax: 0, total: 3, lines: [{ line_total: 3 }] }),
            };
          }
          if (url === '/api/v1/orders') {
            orderAttempts += 1;
            return {
              ok: false,
              status: scenario.status,
              json: async () => ({ error: { code: scenario.code } }),
            };
          }
          return { ok: false, status: 404, json: async () => ({}) };
        },
      });
      await h5.flush();
      const h5CartBtn = h5.appNode.findAll(
        (n) => n.tagName === 'BUTTON' && n.textContent.includes('View order'),
      )[0];
      h5CartBtn.dispatch('click');
      const h5Dlg = h5.doc.getElementById('cartdlg');
      const h5Submit = h5Dlg.querySelector('#cartsubmit');
      const initialQuoteTimer = [...h5.timers.entries()][0];
      h5.timers.delete(initialQuoteTimer[0]);
      initialQuoteTimer[1].fn();
      await h5.flush();
      assertEqualOrThrow(
        h5Submit.disabled,
        false,
        `${scenario.label} keeps retry enabled while locked after transient quote error`,
      );
      h5Submit.dispatch('click');
      await h5.flush();
      assertEqualOrThrow(
        orderAttempts,
        1,
        `${scenario.label} asks gateway/POS before unlocking locked cart`,
      );
      const saved = JSON.parse(h5.local.getItem(`flo:cart:${vmToken}`)!);
      assertEqualOrThrow(saved.uncertain, false, `${scenario.label} unlocks cart.uncertain`);
      assertEqualOrThrow(saved.ref, '', `${scenario.label} clears cart.ref`);
      assertEqualOrThrow(
        h5Dlg.querySelector('#carterr').textContent,
        scenario.expectedError,
        `${scenario.label} shows expected customer error message`,
      );
      assertEqualOrThrow(
        h5Dlg.querySelector('[name=phone]').disabled,
        false,
        `${scenario.label} re-enables contact fields`,
      );
      const h5Items = h5.appNode.findAll((n) => n.className === 'item');
      assertEqualOrThrow(h5Items[0].disabled, false, `${scenario.label} re-enables usable item`);
      assertEqualOrThrow(
        h5Items[1].disabled,
        true,
        `${scenario.label} keeps sold-out item disabled`,
      );
      assertEqualOrThrow(
        h5Submit.disabled,
        true,
        `${scenario.label} disables submit while fresh quote is pending after unlock`,
      );
      assertEqualOrThrow(
        h5.timers.size,
        1,
        `${scenario.label} schedules a fresh quote after unlocking with stale quote error`,
      );
      const recoveryQuoteTimer = [...h5.timers.entries()][0];
      h5.timers.delete(recoveryQuoteTimer[0]);
      recoveryQuoteTimer[1].fn();
      await h5.flush();
      assertEqualOrThrow(
        h5Submit.disabled,
        false,
        `${scenario.label} automatically re-enables submit once fresh quote succeeds`,
      );
    }

    // Locked retry keeps client_ref when phone_required turned on or store paused.
    for (const closedState of [null, 'paused'] as const) {
      const sentRefs: string[] = [];
      const h6 = createDomHarness({
        pathname: `/t/${vmToken}`,
        initialLocal: {
          [`flo:cart:${vmToken}`]: JSON.stringify({
            ref: 'locked_ref_commit_01',
            uncertain: true,
            lines: [{ product_id: 'p1', variant_id: null, quantity: 1, note: '', addons: [] }],
            note: '',
            name: 'Sam',
            phone: '',
          }),
        },
        fetchHandler: async (url, init) => {
          const parsedBody = init?.body ? JSON.parse(init.body) : null;
          if (url === '/assets/i18n/en.json')
            return { ok: true, status: 200, json: async () => enJson };
          if (url === '/api/v1/menu')
            return { ok: true, status: 200, json: async () => ({ menu: h4Menu }) };
          if (url === `/api/v1/table/${vmToken}`) {
            return {
              ok: true,
              status: 200,
              json: async () => ({
                kind: 'counter',
                label: 'Counter',
                closed: closedState,
                call_waiter: false,
                request_bill: false,
                ask_name: true,
                ask_phone: true,
                name_required: true,
                phone_required: true,
                pay_note: '',
              }),
            };
          }
          if (url === '/api/v1/orders') {
            sentRefs.push(parsedBody.client_ref);
            return {
              ok: true,
              status: 201,
              json: async () => ({
                order_token: vmOrderToken,
                status: 'received',
                duplicate: true,
              }),
            };
          }
          if (url === `/api/v1/orders/${vmOrderToken}`) {
            return {
              ok: true,
              status: 200,
              json: async () => ({
                status: 'received',
                display_number: 'Q-3',
                connected: true,
                can_assist: false,
              }),
            };
          }
          return { ok: false, status: 404, json: async () => ({}) };
        },
      });
      await h6.flush();
      const h6CartBtn = h6.appNode.findAll(
        (n) => n.tagName === 'BUTTON' && n.textContent.includes('View order'),
      )[0];
      assertOrThrow(
        h6CartBtn,
        `locked cart stays reachable when phone_required=true and closed=${String(closedState)}`,
      );
      h6CartBtn.dispatch('click');
      const h6Submit = h6.doc.getElementById('cartdlg').querySelector('#cartsubmit');
      assertEqualOrThrow(h6Submit.disabled, false, 'locked retry button enabled');
      h6Submit.dispatch('click');
      await h6.flush();
      assertEqualOrThrow(
        sentRefs.join(','),
        'locked_ref_commit_01',
        'locked retry sends original client_ref instead of unlocking locally',
      );
      assertEqualOrThrow(
        h6.loc.pathname,
        `/o/${vmOrderToken}`,
        'settled locked retry navigates to tracking page',
      );
    }

    // Unlocked submit still validates phone_required client-side without calling /api/v1/orders.
    {
      let unlockedOrderPosts = 0;
      const h7 = createDomHarness({
        pathname: `/t/${vmToken}`,
        initialLocal: {
          [`flo:cart:${vmToken}`]: JSON.stringify({
            ref: '',
            uncertain: false,
            lines: [{ product_id: 'p1', variant_id: null, quantity: 1, note: '', addons: [] }],
            note: '',
            name: 'Sam',
            phone: '',
          }),
        },
        fetchHandler: async (url) => {
          if (url === '/assets/i18n/en.json')
            return { ok: true, status: 200, json: async () => enJson };
          if (url === '/api/v1/menu')
            return { ok: true, status: 200, json: async () => ({ menu: h4Menu }) };
          if (url === `/api/v1/table/${vmToken}`) {
            return {
              ok: true,
              status: 200,
              json: async () => ({
                kind: 'counter',
                label: 'Counter',
                closed: null,
                call_waiter: false,
                request_bill: false,
                ask_name: true,
                ask_phone: true,
                name_required: true,
                phone_required: true,
                pay_note: '',
              }),
            };
          }
          if (url === '/api/v1/quote') {
            return {
              ok: true,
              status: 200,
              json: async () => ({ subtotal: 3, tax: 0, total: 3, lines: [{ line_total: 3 }] }),
            };
          }
          if (url === '/api/v1/orders') {
            unlockedOrderPosts += 1;
            return { ok: false, status: 400, json: async () => ({}) };
          }
          return { ok: false, status: 404, json: async () => ({}) };
        },
      });
      await h7.flush();
      const h7CartBtn = h7.appNode.findAll(
        (n) => n.tagName === 'BUTTON' && n.textContent.includes('View order'),
      )[0];
      h7CartBtn.dispatch('click');
      const h7QuoteTimer = [...h7.timers.entries()][0];
      h7.timers.delete(h7QuoteTimer[0]);
      h7QuoteTimer[1].fn();
      await h7.flush();
      const h7Dlg = h7.doc.getElementById('cartdlg');
      h7Dlg.querySelector('#cartsubmit').dispatch('click');
      await h7.flush();
      assertEqualOrThrow(
        unlockedOrderPosts,
        0,
        'unlocked submit validates missing required phone client-side',
      );
      assertEqualOrThrow(
        h7Dlg.querySelector('#carterr').textContent,
        enJson['err.contact'],
        'unlocked submit displays contact required error',
      );
    }
  }

  await stopServer();
  db_.closeDatabase();
  console.log('Ordering page tests passed');
  process.exit(0);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
