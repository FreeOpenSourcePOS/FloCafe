/**
 * Demo mode: environment selection, isolation guards, training data, and a
 * scripted training session that leaves the live data directory byte-identical,
 * opens no outside connection and sends nothing to a printer.
 *
 * Usage: node tests/run-electron-node-test.cjs tests/demo-mode.test.ts
 */
const Module = require('module');
const originalLoad = Module._load;
const fs = require('fs');
const os = require('os');
const path = require('path');
const net = require('net');
const crypto = require('crypto');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'flo-demo-mode-'));
const liveDir = path.join(root, 'userData');
const documentsDir = path.join(root, 'documents');
fs.mkdirSync(liveDir);
fs.mkdirSync(documentsDir);
let userData = liveDir;
const electronApp = {
  isPackaged: true,
  getPath: (name: string) => (name === 'documents' ? documentsDir : userData),
  setPath: (_name: string, value: string) => {
    userData = value;
  },
  setAppLogsPath: () => undefined,
  getVersion: () => 'test',
};
Module._load = function (request: string, parent: unknown, isMain: boolean) {
  if (request === 'electron')
    return {
      app: electronApp,
      safeStorage: {
        isEncryptionAvailable: () => true,
        encryptString: (value: string) => Buffer.from(value, 'utf8'),
        decryptString: (value: Buffer) => value.toString('utf8'),
      },
    };
  return originalLoad.apply(this, arguments as any);
};
process.env.NODE_ENV = 'test';
delete process.env.JWT_SECRET;

const request = require('supertest');
const express = require('express');
const {
  billPrintCounterMiddleware,
  exportCounterMiddleware,
} = require('../main/services/usage-counters');
const { readDailyUsageSummary } = require('../main/services/posthog');
const expressRateLimit = require('express-rate-limit');
const {
  seedOwnerUser,
  seedManagerUser,
  assertOrThrow,
  assertEqualOrThrow,
  now,
} = require('./helpers/test-setup');
const db_ = require('../main/db');
const { requireAuth } = require('../main/server');
const { registerRoutes } = require('../main/routes');
const { changeContextMiddleware } = require('../main/services/change-context');
const { setMasterPin } = require('../main/services/master-pin');
const { applyStartupMode, fallBackToLive, modeSwitchArguments } = require('../main/demo/startup');
const marker = require('../main/demo/marker');
const runtime = require('../main/demo/runtime');
const guard = require('../main/demo/guard');
const network = require('../main/demo/network-guard');
const { applyDemoSeed, isCopiedSetting } = require('../main/demo/seed');
const control = require('../main/demo/control');
const { watermarkForDemo } = require('../main/demo/watermark');
const {
  listVirtualPrints,
  clearVirtualPrints,
  recordVirtualPrint,
  virtualPrintDirectory,
  VIRTUAL_PRINT_RETENTION,
} = require('../main/demo/virtual-printer');
const { getLocalBackupDir, localBackup } = require('../main/services/local-backup');
const { isOfflineMode } = require('../main/services/offline-mode');
const { setHtmlToPdfRendererForTests } = require('../main/services/html-to-pdf');
const { clearJWTSecretCache } = require('../main/security/jwt-secret');
const { DEMO_OWNER_EMAIL, DEMO_PASSWORD, DEMO_PIN } = require('../shared/demo');

function one(sql: string, ...params: unknown[]): any {
  return db_
    .getDatabase()
    .prepare(sql)
    .get(...params);
}

function run(sql: string, ...params: unknown[]) {
  return db_
    .getDatabase()
    .prepare(sql)
    .run(...params);
}

/** Every file under the live directory except the demo environment and the mode marker. */
function snapshot(directory: string): string {
  const lines: string[] = [];
  const walk = (current: string) => {
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const full = path.join(current, entry.name);
      const relative = path.relative(directory, full);
      if (relative === runtime.DEMO_DIRECTORY || relative === marker.MODE_MARKER_FILE) continue;
      if (entry.isDirectory()) walk(full);
      else {
        const digest = crypto.createHash('sha256').update(fs.readFileSync(full)).digest('hex');
        lines.push(`${relative} ${digest}`);
      }
    }
  };
  walk(directory);
  return lines.sort().join('\n');
}

function appFor() {
  const app = express();
  // The same order as main/server.ts: the counters sit before the body parser and read the parsed
  // body when the response finishes.
  app.use(billPrintCounterMiddleware);
  app.use(exportCounterMiddleware);
  app.use(express.json({ limit: '2mb' }));
  app.use(expressRateLimit({ windowMs: 60 * 1000, limit: 1000 }));
  app.use(requireAuth);
  app.use(changeContextMiddleware('pos'));
  registerRoutes(app);
  return app;
}

function connectError(host: string, port = 80): Promise<string> {
  return new Promise((resolve) => {
    const socket = net.connect({ host, port });
    socket.once('error', (error: any) => resolve(String(error.code)));
    socket.once('connect', () => {
      socket.destroy();
      resolve('connected');
    });
  });
}

async function environmentSelection() {
  const base = path.join(root, 'selection');
  fs.mkdirSync(base);
  let current = base;
  const fake = {
    getPath: () => current,
    setPath: (_name: string, value: string) => {
      current = value;
    },
  };
  assertEqualOrThrow(applyStartupMode(fake, []).demo, false, 'no marker starts live');
  fs.writeFileSync(path.join(base, marker.MODE_MARKER_FILE), 'not json');
  assertEqualOrThrow(applyStartupMode(fake, []).demo, false, 'a damaged marker starts live');

  marker.writeMarker(base, { ...marker.defaultMarker(), mode: 'demo' });
  assertEqualOrThrow(applyStartupMode(fake, []).demo, true, 'a demo marker starts demo');
  assertEqualOrThrow(current, runtime.demoDirectory(base), 'the data directory is switched');
  runtime.deactivateDemoRuntime();

  current = base;
  assertEqualOrThrow(applyStartupMode(fake, ['--live']).demo, false, '--live overrides demo');
  assertEqualOrThrow(marker.readMarker(base).mode, 'live', 'and is remembered');
  assertEqualOrThrow(marker.readMarker(base).events.at(-1).from, 'command_line', 'and logged');

  const demo = runtime.demoDirectory(base);
  fs.writeFileSync(path.join(demo, marker.DEMO_SEED_FILE), '{}');
  fs.writeFileSync(path.join(demo, 'flo.db'), 'x');
  marker.writeMarker(base, { ...marker.defaultMarker(), mode: 'demo', pending: 'reset' });
  applyStartupMode(fake, []);
  assertEqualOrThrow(
    fs
      .readdirSync(demo)
      .filter((name: string) => name !== 'logs')
      .join(),
    marker.DEMO_SEED_FILE,
    'reset keeps only the seed',
  );
  runtime.deactivateDemoRuntime();

  current = base;
  fs.writeFileSync(path.join(base, 'flo.db'), 'live');
  marker.writeMarker(base, { ...marker.defaultMarker(), pending: 'delete' });
  applyStartupMode(fake, []);
  assertEqualOrThrow(fs.existsSync(demo), false, 'delete removes the demo directory');
  assertEqualOrThrow(fs.readFileSync(path.join(base, 'flo.db'), 'utf8'), 'live', 'and only it');

  const outside = path.join(root, 'outside');
  fs.mkdirSync(outside);
  fs.writeFileSync(path.join(outside, 'keep'), 'keep');
  fs.symlinkSync(outside, demo);
  marker.removeDemoData(base);
  assertOrThrow(fs.existsSync(path.join(outside, 'keep')), 'a link is never followed');
  fs.unlinkSync(demo);

  marker.writeMarker(base, { ...marker.defaultMarker(), mode: 'demo' });
  fallBackToLive(base);
  assertEqualOrThrow(marker.readMarker(base).mode, 'live', 'a failed demo start cannot loop');

  // --live escape hatch must not wipe demo data if a stale pending reset was recorded.
  current = base;
  fs.mkdirSync(demo, { recursive: true });
  fs.writeFileSync(path.join(demo, marker.DEMO_SEED_FILE), '{}');
  fs.writeFileSync(path.join(demo, 'flo.db'), 'keep-me');
  marker.writeMarker(base, { ...marker.defaultMarker(), mode: 'demo', pending: 'reset' });
  assertEqualOrThrow(
    applyStartupMode(fake, ['--live']).demo,
    false,
    '--live exits demo with stale pending reset',
  );
  assertEqualOrThrow(marker.readMarker(base).pending, null, 'stale pending reset is cleared');
  assertEqualOrThrow(
    fs.readFileSync(path.join(demo, 'flo.db'), 'utf8'),
    'keep-me',
    '--live does not wipe demo data when clearing stale pending reset',
  );

  // Stale pending reset while already in live mode clears pending without wiping demo data.
  marker.writeMarker(base, { ...marker.defaultMarker(), mode: 'live', pending: 'reset' });
  assertEqualOrThrow(applyStartupMode(fake, []).demo, false, 'live mode stays live');
  assertEqualOrThrow(marker.readMarker(base).pending, null, 'live startup clears stale reset');
  assertEqualOrThrow(
    fs.readFileSync(path.join(demo, 'flo.db'), 'utf8'),
    'keep-me',
    'live startup preserves demo database when clearing stale reset',
  );

  assertEqualOrThrow(
    modeSwitchArguments(['.', '--live', '--flag', '--keep'], ['--flag']).join(),
    '.,--keep',
    'restart arguments drop the escape hatch and recovery flags',
  );
}

async function guards() {
  assertEqualOrThrow(isOfflineMode(), false, 'live is not forced offline');
  assertEqualOrThrow(
    guard.isRefusedInDemo('GET', '/api/whatsapp/status'),
    false,
    'reads stay open',
  );
  assertEqualOrThrow(
    guard.isRefusedInDemo('GET', '/api/connect/status'),
    false,
    'FloConnect status reads stay open',
  );
  for (const url of [
    '/api/whatsapp/send',
    '/api/connect/enabled',
    '/api/connect/server',
    '/api/connect/pairing',
    '/api/connect/devices/0123456789abcdef',
    '/API/Settings/Google-Drive/backup-now',
    '/api/settings/dropbox/backup-now',
    '/api/settings/cloud-backup',
    '/api//settings/cloud/register',
    '/api/db/restore',
    '/api/db-tools/initialize',
    '/api/support-ticket',
  ]) {
    assertEqualOrThrow(guard.isRefusedInDemo('POST', url), true, `${url} is refused`);
  }
  assertEqualOrThrow(
    guard.isRefusedInDemo('PUT', '/api/connect/enabled'),
    true,
    'PUT /api/connect/enabled is refused in Demo mode',
  );
  assertEqualOrThrow(
    guard.isRefusedInDemo('DELETE', '/api/connect/devices'),
    true,
    'DELETE /api/connect/devices is refused in Demo mode',
  );
  assertEqualOrThrow(guard.isRefusedInDemo('POST', '/api/orders'), false, 'orders are allowed');
  assertEqualOrThrow(
    guard.prefixAttachmentName('attachment; filename="report.csv"'),
    'attachment; filename="DEMO-report.csv"',
    'downloads are marked',
  );
  assertEqualOrThrow(
    guard.prefixAttachmentName('attachment; filename="DEMO-print.pdf"'),
    'attachment; filename="DEMO-print.pdf"',
    'quoted DEMO- filenames are not broken or double-prefixed',
  );
  assertEqualOrThrow(
    guard.prefixAttachmentName('attachment; filename=DEMO-print.pdf'),
    'attachment; filename=DEMO-print.pdf',
    'bare DEMO- filenames are not double-prefixed',
  );
  assertEqualOrThrow(
    guard.prefixAttachmentName('attachment; filename="report.csv"; filename*=UTF-8\'\'report.csv'),
    'attachment; filename="DEMO-report.csv"; filename*=UTF-8\'\'DEMO-report.csv',
    'both filename and filename* parameters are marked',
  );
  assertEqualOrThrow(watermarkForDemo('<body></body>'), '<body></body>', 'live PDFs are unmarked');
  for (const key of [
    'cloud_api_key',
    'jwt_secret',
    'whatsapp_enabled',
    'google_drive_tokens',
    'dropbox_account_id',
  ]) {
    assertEqualOrThrow(isCopiedSetting(key), false, `${key} never reaches the seed`);
  }
  assertEqualOrThrow(isCopiedSetting('currency'), true, 'regional settings are copied');
  assertEqualOrThrow(isCopiedSetting('taxes_enabled'), true, 'taxes_enabled is copied to demo');
  assertEqualOrThrow(isCopiedSetting('custom_charges'), true, 'custom_charges is copied to demo');
  assertEqualOrThrow(isCopiedSetting('currency_display'), true, 'currency_display is copied');
  assertEqualOrThrow(isCopiedSetting('number_digits'), true, 'number_digits is copied');
  assertEqualOrThrow(isCopiedSetting('calendar'), true, 'calendar is copied');
  assertEqualOrThrow(
    network.isDemoSafeUrl('http://localhost:3001/pos'),
    true,
    'the app loads itself',
  );
  assertEqualOrThrow(
    network.isDemoSafeUrl('http://10.0.0.37:3002/kds?theme=light', {
      hosts: ['10.0.0.37'],
      ports: [3001, 3002, 3003],
    }),
    true,
    'local host listener URLs are allowed when explicitly bound',
  );
  assertEqualOrThrow(
    network.isDemoSafeUrl('http://10.0.0.37:9100/raw', {
      hosts: ['10.0.0.37'],
      ports: [3001, 3002, 3003],
    }),
    false,
    'non-listener ports on local host stay blocked',
  );
  assertEqualOrThrow(
    network.isDemoSafeUrl('http://10.0.0.99:3002/kds', {
      hosts: ['10.0.0.37'],
      ports: [3001, 3002, 3003],
    }),
    false,
    'other LAN hosts stay blocked',
  );
  assertEqualOrThrow(network.isDemoSafeUrl('https://example.com/a.png'), false, 'nothing else');
}

async function session(seedKind: 'copy' | 'sample') {
  // ── Live store ────────────────────────────────────────────────────────────
  userData = liveDir;
  db_.initDatabase();
  const owner = seedOwnerUser(db_.getDatabase());
  if (!one(`SELECT 1 FROM settings WHERE key = 'seeded_for_demo_test'`)) {
    seedManagerUser(db_.getDatabase());
    setMasterPin('4321');
    const settings: Record<string, string> = {
      // ASCII currency keeps receipts printable without the Chromium raster surface.
      country: 'US',
      currency: 'USD',
      timezone: 'Asia/Kolkata',
      language: 'en',
      business_name: 'Live Cafe',
      service_model: 'qsr',
      custom_charges: JSON.stringify([{ id: 'svc-1', name: 'Service', rate: 5 }]),
      currency_display: 'symbol',
      number_digits: 'western',
      calendar: 'gregorian',
      cloud_api_key: 'live-cloud-secret',
      onboarding_completed: 'true',
      seeded_for_demo_test: '1',
    };
    db_.upsertSettings(settings);
    run(`INSERT INTO categories (id, name) VALUES ('c1', 'Coffee')`);
    run(
      `INSERT INTO products (id, name, price, category_id, requires_kitchen)
       VALUES ('p1', 'Live Latte', 120, 'c1', 1)`,
    );
    run(`INSERT INTO tables (id, number) VALUES ('t1', 'T1')`);
    run(
      `INSERT INTO customers (id, name, phone) VALUES ('cust-1', 'Private Person', '+919800000099')`,
    );
    run(
      `INSERT INTO printers (id, name, connection_type, ip_address, port, is_default)
       VALUES ('live-printer', 'Counter', 'network', '192.168.1.80', 9100, 1)`,
    );
  }
  const live = appFor();
  const asLive = (method: string, url: string) =>
    (request(live) as any)[method](url).set(owner.authHeader);
  const enter = () =>
    asLive('post', '/api/demo/enter')
      .set('x-master-pin', '4321')
      .send({ seed: seedKind, history: true, confirm: true });

  let restarts = 0;
  control.setDemoRestartHandler(() => {
    restarts += 1;
  });
  const shift = await asLive('post', '/api/cash-sessions/open').send({ opening_float_cents: 0 });
  assertEqualOrThrow(shift.status < 300, true, `live shift opens: ${JSON.stringify(shift.body)}`);
  let response = await enter();
  assertEqualOrThrow(response.body.code, 'demo_blocked', 'an open shift blocks entry');
  assertEqualOrThrow(response.body.blockers.open_shifts.length, 1, 'and is listed');
  run(`UPDATE cash_sessions SET status = 'closed', closed_at = ? WHERE status = 'open'`, now());
  run(
    `INSERT INTO orders (order_number, user_id, type, status, total)
     VALUES (?, ?, 'takeaway', 'pending', 10)`,
    `LIVE-${seedKind}`,
    owner.userId,
  );
  response = await enter();
  assertEqualOrThrow(
    response.body.blockers.active_orders.length,
    1,
    'an active order blocks entry',
  );
  run(`UPDATE orders SET status = 'completed' WHERE order_number = ?`, `LIVE-${seedKind}`);
  response = await asLive('post', '/api/demo/enter').send({ seed: seedKind, confirm: true });
  assertEqualOrThrow(response.status, 403, 'entry needs the Master PIN');
  response = await enter();
  assertEqualOrThrow(response.status, 200, `enter demo: ${JSON.stringify(response.body)}`);
  assertEqualOrThrow(restarts, 1, 'the app restarts');
  assertEqualOrThrow(
    db_.getDatabase().pragma('query_only', { simple: true }),
    1,
    'live writes are disabled while waiting for restart',
  );
  assertEqualOrThrow(marker.readMarker(liveDir).mode, 'demo', 'the marker records demo');

  const seedText = fs.readFileSync(
    path.join(runtime.demoDirectory(liveDir), marker.DEMO_SEED_FILE),
    'utf8',
  );
  for (const secret of [
    'live-cloud-secret',
    'Private Person',
    '+919800000099',
    'owner@test.local',
    '$2a$',
    '$2b$',
    '192.168.1.80',
  ]) {
    assertOrThrow(!seedText.includes(secret), `the seed never holds ${secret}`);
  }
  db_.closeDatabase();
  clearJWTSecretCache();
  assertEqualOrThrow(
    fs.existsSync(path.join(liveDir, 'flo.db-wal')) ||
      fs.existsSync(path.join(liveDir, 'flo.db-shm')),
    false,
    'closing live database leaves no active WAL/SHM sidecars',
  );
  const before = snapshot(liveDir);

  // ── Demo process ──────────────────────────────────────────────────────────
  process.env.FLO_E2E_DB_PATH = path.join(liveDir, 'flo.db');
  assertEqualOrThrow(applyStartupMode(electronApp, []).demo, true, 'restart enters demo');
  network.installDemoNetworkGuard();
  assertEqualOrThrow(
    db_.getDbPath(),
    path.join(runtime.demoDirectory(liveDir), 'flo.db'),
    'no override can point demo at the live database',
  );
  delete process.env.FLO_E2E_DB_PATH;
  assertOrThrow(
    getLocalBackupDir().startsWith(runtime.demoDirectory(liveDir)),
    'backups stay inside demo',
  );
  assertEqualOrThrow(isOfflineMode(), true, 'demo is offline');
  const pdfs: string[] = [];
  setHtmlToPdfRendererForTests(async ({ html }: { html: string }) => {
    pdfs.push(html);
    return Buffer.from('%PDF-test');
  });
  clearVirtualPrints();

  db_.initDatabase();
  assertEqualOrThrow(applyDemoSeed(), true, 'a fresh demo database is migrated and seeded');
  assertEqualOrThrow(applyDemoSeed(), false, 'and seeded only once');
  assertEqualOrThrow(
    db_.getDatabase().pragma('foreign_key_check').length,
    0,
    'seeded data is consistent',
  );
  // The sample cafe ships made-up customers; no live one may ever be copied.
  assertEqualOrThrow(
    one(`SELECT COUNT(*) AS n FROM customers WHERE id = 'cust-1' OR name = 'Private Person'`).n,
    0,
    'no live customers',
  );
  if (seedKind === 'copy') {
    assertEqualOrThrow(one('SELECT COUNT(*) AS n FROM customers').n, 0, 'a copy has no customers');
  }
  assertEqualOrThrow(
    one(`SELECT COUNT(*) AS n FROM orders WHERE order_number LIKE 'LIVE-%'`).n,
    0,
    'no live orders',
  );
  assertOrThrow(
    one(`SELECT COUNT(*) AS n FROM orders WHERE order_number LIKE 'TRAIN-%'`).n > 0,
    'sample history exists',
  );
  assertEqualOrThrow(
    one('SELECT COUNT(*) AS n FROM printers WHERE id != ?', 'demo-printer').n,
    0,
    'only the virtual printer',
  );
  if (seedKind === 'copy') {
    assertEqualOrThrow(one(`SELECT name FROM products WHERE id = 'p1'`).name, 'Live Latte', 'menu');
    assertOrThrow(one(`SELECT 1 FROM users WHERE name = 'Test Manager'`), 'staff names copied');
    assertOrThrow(
      String(one(`SELECT value FROM settings WHERE key = 'custom_charges'`)?.value || '').includes(
        'svc-1',
      ),
      'custom_charges copied to demo',
    );
    assertEqualOrThrow(
      one(`SELECT value FROM settings WHERE key = 'currency_display'`)?.value,
      'symbol',
      'currency_display copied to demo',
    );
  }

  const demo = appFor();
  const anonymous = (method: string, url: string) => (request(demo) as any)[method](url);
  response = await anonymous('post', '/api/auth/login').send({
    email: DEMO_OWNER_EMAIL,
    password: DEMO_PASSWORD,
  });
  assertEqualOrThrow(response.status, 200, `demo sign-in: ${JSON.stringify(response.body)}`);
  const token = response.body.access_token;
  const asDemo = (method: string, url: string) =>
    anonymous(method, url).set({ Authorization: `Bearer ${token}` });
  const succeed = async (label: string, pending: Promise<any>) => {
    const result = await pending;
    assertOrThrow(result.status < 300, `${label}: ${result.status} ${JSON.stringify(result.body)}`);
    return result.body;
  };

  const product = one(
    'SELECT id FROM products WHERE deleted_at IS NULL AND is_active = 1 AND price > 0 LIMIT 1',
  ).id;
  const session_ = await succeed(
    'open shift',
    asDemo('post', '/api/cash-sessions/open').send({ opening_float_cents: 10000 }),
  );
  const created = await succeed(
    'create order',
    asDemo('post', '/api/orders').send({
      type: 'takeaway',
      items: [{ product_id: product, quantity: 1 }],
    }),
  );
  await succeed(
    'print kitchen ticket',
    asDemo('post', '/api/printers/print-kot').send({
      orderId: created.order.id,
      items: created.order.items,
      stationName: 'Kitchen',
    }),
  );
  const bill = (
    await succeed(
      'generate bill',
      asDemo('post', '/api/bills/generate').send({ order_id: created.order.id }),
    )
  ).bill;
  run(`UPDATE order_items SET status = 'served' WHERE order_id = ?`, created.order.id);
  await succeed(
    'take payment',
    asDemo('post', `/api/bills/${bill.id}/payment`).send({ method: 'cash', amount: bill.total }),
  );
  await succeed(
    'print receipt',
    asDemo('post', '/api/printers/print-bill').send({ billId: bill.id }),
  );
  // The real route and the real counter: one backend print, and a preview is not one.
  assertEqualOrThrow(
    readDailyUsageSummary().bill_prints_24h,
    1,
    'the print through the real route is one backend print',
  );
  await succeed(
    'preview receipt',
    asDemo('post', '/api/printers/print-bill').send({ billId: bill.id, preview: true }),
  );
  assertEqualOrThrow(
    readDailyUsageSummary().bill_prints_24h,
    0,
    'a preview through the real route adds nothing',
  );
  await succeed('open drawer', asDemo('post', '/api/printers/kick-drawer').send({}));
  await succeed('test printer', asDemo('post', '/api/printers/demo-printer/test').send({}));
  const discovered = await succeed('discover printers', asDemo('get', '/api/printers/discover'));
  assertEqualOrThrow(discovered.printers.length, 0, 'demo skips LAN printer discovery');
  const detected = await succeed('detect printers', asDemo('get', '/api/printers/detect'));
  assertEqualOrThrow(detected.printers.length, 0, 'demo skips OS printer detection');
  await succeed(
    'refund',
    asDemo('post', '/api/refunds').send({
      bill_id: bill.id,
      amount: 1,
      method: 'cash',
      reason: 'training',
      approver_id: 'demo-owner',
      override_pin: DEMO_PIN,
    }),
  );
  await succeed(
    'close shift',
    asDemo('post', `/api/cash-sessions/${session_.id}/close`).send({ counted_cash_cents: 10000 }),
  );
  const businessDate = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(
    new Date(),
  );
  await succeed(
    'close day',
    asDemo('post', '/api/cash-closures').send({
      business_date: businessDate,
      opening_float_cents: 10000,
      counted_cash_cents: 10000,
    }),
  );
  assertEqualOrThrow(await localBackup.backupForSession(0), true, 'a local backup is written');
  for (const url of [
    '/api/settings/google-drive/backup-now',
    '/api/settings/dropbox/backup-now',
    '/api/settings/cloud/register',
    '/api/whatsapp/connect',
    '/api/db/restore',
  ]) {
    response = await asDemo('post', url).send({});
    assertEqualOrThrow(response.body.code, 'demo_mode', `${url} is refused`);
  }
  assertEqualOrThrow(fs.readdirSync(documentsDir).length, 0, 'nothing reaches Documents');

  const prints = listVirtualPrints();
  assertOrThrow(prints.length >= 3, `print jobs are captured (${prints.length})`);
  assertOrThrow(
    prints.some((job: any) => job.drawer_pulse),
    'including the drawer pulse',
  );
  await new Promise((resolve) => setImmediate(resolve));
  assertOrThrow(
    pdfs.length > 0 && pdfs.every((html) => html.includes('>DEMO</div>')),
    'every PDF is watermarked',
  );
  response = await asDemo('get', '/api/demo/virtual-prints');
  assertEqualOrThrow(response.body.prints.length, prints.length, 'the preview lists them');

  // Prior-session PDFs on disk expire across restarts, and evicted in-flight renders never write.
  clearVirtualPrints();
  const printDir = virtualPrintDirectory();
  fs.mkdirSync(printDir, { recursive: true });
  for (let i = 0; i < VIRTUAL_PRINT_RETENTION + 10; i += 1) {
    const staleId = `${String(i).padStart(8, '0')}-0000-4000-8000-000000000000`;
    fs.writeFileSync(path.join(printDir, `DEMO-print-${staleId}.pdf`), Buffer.from('%PDF-stale'));
  }
  const pendingRenders: Array<() => void> = [];
  setHtmlToPdfRendererForTests(
    () =>
      new Promise<Buffer>((resolve) => {
        pendingRenders.push(() => resolve(Buffer.from('%PDF-delayed')));
      }),
  );
  const firstBurst = recordVirtualPrint(Buffer.from('burst-0'), 'Counter');
  const afterRestartFiles = fs
    .readdirSync(printDir)
    .filter((name: string) => name.startsWith('DEMO-print-') && name.endsWith('.pdf'));
  assertOrThrow(
    afterRestartFiles.length <= VIRTUAL_PRINT_RETENTION,
    `stale PDFs from prior sessions are pruned (${afterRestartFiles.length})`,
  );
  for (let i = 1; i <= VIRTUAL_PRINT_RETENTION + 5; i += 1) {
    recordVirtualPrint(Buffer.from(`burst-${i}`), 'Counter');
  }
  // Finish every delayed render including the ones already evicted from memory.
  while (pendingRenders.length > 0) pendingRenders.shift()!();
  await new Promise((resolve) => setImmediate(resolve));
  assertEqualOrThrow(
    fs.existsSync(path.join(printDir, `DEMO-print-${firstBurst.id}.pdf`)),
    false,
    'evicted in-flight PDF render does not write to disk',
  );
  const finalPdfCount = fs
    .readdirSync(printDir)
    .filter((name: string) => name.startsWith('DEMO-print-') && name.endsWith('.pdf')).length;
  assertOrThrow(
    finalPdfCount <= VIRTUAL_PRINT_RETENTION,
    `virtual print PDF count stays within retention (${finalPdfCount})`,
  );
  setHtmlToPdfRendererForTests(async ({ html }: { html: string }) => {
    pdfs.push(html);
    return Buffer.from('%PDF-1.4\n%demo\n');
  });
  assertEqualOrThrow(
    network.blockedDemoConnections().join(),
    '',
    'no outside connection was even attempted',
  );
  assertEqualOrThrow(await connectError('93.184.216.34'), 'demo_mode', 'the internet is refused');
  assertEqualOrThrow(await connectError('192.168.1.80', 9100), 'demo_mode', 'so is the printer');
  for (let i = 0; i < 120; i += 1) {
    assertEqualOrThrow(
      await connectError(`198.51.100.${(i % 200) + 1}`, 9100),
      'demo_mode',
      'refused',
    );
  }
  assertOrThrow(
    network.blockedDemoConnections().length <= 100,
    `blocked connection history is bounded (${network.blockedDemoConnections().length})`,
  );
  const listener = net.createServer((socket: any) => socket.end());
  await new Promise<void>((resolve) => listener.listen(0, '127.0.0.1', resolve));
  assertEqualOrThrow(
    await connectError('127.0.0.1', listener.address().port),
    'connected',
    'the app still reaches itself',
  );
  listener.close();
  assertOrThrow(
    one(`SELECT COUNT(*) AS n FROM audit_log WHERE action = 'bill.payment_recorded'`).n > 0,
    'demo has its own audit log',
  );

  // Failed relaunches from demo mode must roll back mode.json across exit, reset, and delete.
  const markerBeforeDemoRelaunchFailure = marker.readMarker(liveDir);
  control.setDemoRestartHandler(() => {
    throw new Error('relaunch unavailable in demo');
  });
  for (const endpoint of ['/api/demo/exit', '/api/demo/reset', '/api/demo/delete']) {
    response = await asDemo('post', endpoint).send({});
    assertEqualOrThrow(response.status, 500, `${endpoint} relaunch failure surfaces as 500`);
    assertEqualOrThrow(
      JSON.stringify(marker.readMarker(liveDir)),
      JSON.stringify(markerBeforeDemoRelaunchFailure),
      `${endpoint} rolls back mode.json when relaunch throws`,
    );
  }
  control.setDemoRestartHandler(() => {
    restarts += 1;
  });

  // If a pending reset exists when exitDemo runs, exiting to live must clear pending.
  marker.writeMarker(liveDir, { ...marker.readMarker(liveDir), pending: 'reset' });
  response = await asDemo('post', '/api/demo/exit').send({});
  assertEqualOrThrow(response.status, 200, `exit demo: ${JSON.stringify(response.body)}`);
  assertEqualOrThrow(
    marker.readMarker(liveDir).pending,
    null,
    'exitDemo clears any pending reset flag',
  );
  db_.closeDatabase();
  clearJWTSecretCache();

  // The live directory is exactly as the live process left it.
  assertEqualOrThrow(snapshot(liveDir), before, 'the live data directory is byte-identical');

  // ── Back to live ──────────────────────────────────────────────────────────
  network.removeDemoNetworkGuard();
  runtime.deactivateDemoRuntime();
  setHtmlToPdfRendererForTests(null);
  userData = liveDir;
  assertEqualOrThrow(applyStartupMode(electronApp, []).demo, false, 'restart returns to live');
  db_.initDatabase();
  assertEqualOrThrow(control.recordPendingModeEvents(), 2, 'mode changes reach the live log');
  assertEqualOrThrow(control.recordPendingModeEvents(), 0, 'once');
  assertOrThrow(
    one(
      `SELECT 1 FROM audit_log WHERE action = 'demo_mode.entered' AND actor_id = ?`,
      owner.userId,
    ),
    'who entered is recorded',
  );
  assertOrThrow(one(`SELECT 1 FROM audit_log WHERE action = 'demo_mode.exited'`), 'and the exit');
  assertEqualOrThrow(
    one(`SELECT COUNT(*) AS n FROM orders WHERE order_number LIKE 'TRAIN-%'`).n,
    0,
    'no training order reached live',
  );
  return { owner, live: appFor() };
}

async function main() {
  console.log('Demo mode test');
  console.log('='.repeat(50));
  await environmentSelection();
  await guards();
  await session('copy');
  const { owner } = await session('sample');

  const live = appFor();
  const asLive = (method: string, url: string) =>
    (request(live) as any)[method](url).set(owner.authHeader);
  let response = await asLive('get', '/api/demo/status');
  assertEqualOrThrow(response.body.has_demo_data, true, 'demo data is kept after exit');
  response = await asLive('post', '/api/demo/delete').send({});
  assertEqualOrThrow(response.status, 403, 'deleting from live needs the Master PIN');
  response = await asLive('post', '/api/demo/delete').set('x-master-pin', '4321').send({});
  assertEqualOrThrow(response.status, 200, 'demo data is deleted');
  assertEqualOrThrow(fs.existsSync(runtime.demoDirectory(liveDir)), false, 'the folder is gone');
  assertOrThrow(one(`SELECT 1 FROM products WHERE id = 'p1'`), 'the live data is untouched');
  response = await asLive('post', '/api/demo/exit').send({});
  assertEqualOrThrow(response.body.code, 'demo_not_active', 'exit means nothing in live');
  response = await asLive('get', '/api/demo/virtual-prints');
  assertEqualOrThrow(response.status, 404, 'there is no virtual printer in live');
  // If relaunch throws during enterDemo, live DB must not remain stranded in query_only=ON or mode=demo.
  control.setDemoRestartHandler(() => {
    throw new Error('relaunch unavailable');
  });
  response = await asLive('post', '/api/demo/enter')
    .set('x-master-pin', '4321')
    .send({ seed: 'sample', confirm: true });
  assertEqualOrThrow(response.status, 500, 'relaunch failure surfaces as 500');
  assertEqualOrThrow(
    db_.getDatabase().pragma('query_only', { simple: true }),
    0,
    'live DB query_only is restored when relaunch throws',
  );
  assertEqualOrThrow(
    marker.readMarker(liveDir).mode,
    'live',
    'mode marker rolls back to live when relaunch throws',
  );

  // Delayed relaunch failure (matching main/index.ts setTimeout wrapper) must also roll back
  // both mode marker and live DB query_only=OFF so the live store is never stranded read-only.
  let delayedRestartSettled!: () => void;
  const delayedRestartDone = new Promise<void>((resolve) => {
    delayedRestartSettled = resolve;
  });
  control.setDemoRestartHandler((onFailure) => {
    setTimeout(() => {
      try {
        throw new Error('delayed app.relaunch failed');
      } catch (error) {
        onFailure?.(error);
      } finally {
        delayedRestartSettled();
      }
    }, 10);
  });
  response = await asLive('post', '/api/demo/enter')
    .set('x-master-pin', '4321')
    .send({ seed: 'sample', confirm: true });
  assertEqualOrThrow(response.status, 200, 'delayed relaunch schedules mode switch');
  assertEqualOrThrow(
    db_.getDatabase().pragma('query_only', { simple: true }),
    1,
    'live DB enters query_only while scheduled restart is pending',
  );
  await delayedRestartDone;
  assertEqualOrThrow(
    db_.getDatabase().pragma('query_only', { simple: true }),
    0,
    'live DB query_only is restored when delayed relaunch throws',
  );
  assertEqualOrThrow(
    marker.readMarker(liveDir).mode,
    'live',
    'mode marker rolls back to live when delayed relaunch throws',
  );
  db_
    .getDatabase()
    .prepare(
      `INSERT OR REPLACE INTO settings (key, value, updated_at) VALUES ('demo_rollback_probe', 'ok', datetime('now'))`,
    )
    .run();
  assertEqualOrThrow(
    one(`SELECT value FROM settings WHERE key = 'demo_rollback_probe'`)?.value,
    'ok',
    'live DB accepts writes again after delayed relaunch rollback',
  );

  control.setDemoRestartHandler(null);
  response = await asLive('post', '/api/demo/enter')
    .set('x-master-pin', '4321')
    .send({ seed: 'sample', confirm: true });
  assertEqualOrThrow(response.body.code, 'demo_unsupported', 'hosts without restart refuse');

  console.log('Demo mode tests passed');
  process.exit(0);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
