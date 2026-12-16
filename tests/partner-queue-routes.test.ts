/**
 * Partner push queue routes: status per provider, retry now, clearing gave-up items, audit
 * entries and the settings.manage guard.
 *
 * Usage: node tests/run-electron-node-test.cjs tests/partner-queue-routes.test.ts
 */
const Module = require('module');
const originalLoad = Module._load;
const fs = require('fs');
const os = require('os');
const path = require('path');
const express = require('express');
const testDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flo-partner-queue-routes-'));
Module._load = function (request: string, parent: unknown, isMain: boolean) {
  if (request === 'electron')
    return {
      app: {
        isPackaged: true,
        getPath: () => testDir,
        getVersion: () => 'test',
      },
    };
  return originalLoad.apply(this, arguments as any);
};
process.env.JWT_SECRET = 'test-secret-partner-queue-routes';

const { initDatabase, getDatabase, closeDatabase, now } = require('../main/db');
const { seedOwnerUser, assertOrThrow, assertEqualOrThrow } = require('./helpers/test-setup');
const { adapterFor } = require('../main/services/partners/adapters');
const { MAX_PUSH_ATTEMPTS } = require('../main/services/partners/push-queue');
const { partnerRoutes } = require('../main/routes/partners');

async function call(base: string, method: string, url: string, user = 'owner') {
  const res = await fetch(base + url, {
    method,
    headers: { 'x-test-user': user },
  });
  return { status: res.status, body: (await res.json()) as any };
}

async function main() {
  initDatabase();
  const db = getDatabase();
  const owner = seedOwnerUser(db);
  const ts = now();
  db.prepare(
    `INSERT INTO partner_connections (provider, enabled, capabilities_json, status, created_at, updated_at)
     VALUES ('mock', 1, '{"availabilitySync":true}', 'connected', ?, ?)`,
  ).run(ts, ts);
  db.prepare(
    `INSERT INTO users (id, name, email, password, role, is_active, created_at, updated_at)
     VALUES ('srv', 'srv', 'srv@test.local', 'x', 'server', 1, ?, ?)`,
  ).run(ts, ts);
  const insert = (key: string, attempts: number, next: number) =>
    db
      .prepare(
        `INSERT INTO partner_push_queue (dedupe_key, provider, kind, payload_json, attempts, next_attempt_at, last_error, created_at)
         VALUES (?, 'mock', 'availability', '{"items":[{"external_id":"e","in_stock":true}]}', ?, ?, 'boom', ?)`,
      )
      .run(key, attempts, next, ts);

  const adapter = adapterFor('mock');
  const original = adapter.pushAvailability;
  let offline = true;
  adapter.pushAvailability = async () => {
    if (offline) throw new Error('still down');
  };

  const app = express();
  app.use(express.json());
  app.use((req: any, _res: any, next: any) => {
    const id = String(req.headers['x-test-user']);
    req.user = {
      userId: id === 'owner' ? owner.userId : id,
      role: id === 'owner' ? 'owner' : 'server',
      name: id,
    };
    next();
  });
  app.use('/api/partners', partnerRoutes);
  const server: any = await new Promise((resolve) => {
    const s = app.listen(0, () => resolve(s));
  });
  const base = `http://127.0.0.1:${server.address().port}/api/partners`;

  try {
    let res = await call(base, 'GET', '/queue');
    assertEqualOrThrow(res.status, 200, 'status route answers');
    assertEqualOrThrow(res.body.queue.length, 0, 'empty queue');

    res = await call(base, 'GET', '/offline', 'srv');
    assertEqualOrThrow(res.body.paused, false, 'not paused while online');
    db.prepare(
      `INSERT OR REPLACE INTO settings (key, value, updated_at) VALUES ('offline_mode', 'true', ?)`,
    ).run(ts);
    res = await call(base, 'GET', '/offline', 'srv');
    assertEqualOrThrow(res.body.paused, true, 'order staff see partners paused while offline');
    db.prepare(`UPDATE partner_connections SET enabled = 0 WHERE provider = 'mock'`).run();
    res = await call(base, 'GET', '/offline', 'srv');
    assertEqualOrThrow(res.body.paused, false, 'no notice without a connected partner');
    db.prepare(`UPDATE partner_connections SET enabled = 1 WHERE provider = 'mock'`).run();
    db.prepare(`DELETE FROM settings WHERE key = 'offline_mode'`).run();

    // A lost internet connection shows through the gateway connection.
    const { gatewayConnector } = require('../main/services/gateway/connector');
    const gatewayStatus = gatewayConnector.status;
    const link = async (connection: string, lastError: string | null) => {
      gatewayConnector.status = () => ({ connection, last_error: lastError, last_heartbeat: null });
      return (await call(base, 'GET', '/offline', 'srv')).body;
    };
    assertEqualOrThrow(
      (await link('disconnected', 'gateway_unreachable')).paused,
      true,
      'paused when the gateway is unreachable',
    );
    assertEqualOrThrow((await link('connected', null)).paused, false, 'clears on reconnect');
    assertEqualOrThrow((await link('connecting', null)).paused, false, 'first connect is quiet');
    assertEqualOrThrow((await link('not_configured', null)).paused, false, 'no gateway, no guess');
    assertEqualOrThrow((await link('connected', null)).connected, true, 'reports the partner');
    gatewayConnector.status = gatewayStatus;

    const future = Date.now() + 600_000;
    insert('a', 2, future);
    insert('b', MAX_PUSH_ATTEMPTS, 0);
    res = await call(base, 'GET', '/queue');
    const row = res.body.queue[0];
    assertEqualOrThrow(row.provider, 'mock', 'provider listed');
    assertEqualOrThrow(row.pending, 1, 'one pending');
    assertEqualOrThrow(row.gave_up, 1, 'one gave up');
    assertEqualOrThrow(row.next_attempt_at, future, 'next retry is the pending one');
    assertEqualOrThrow(row.attempts, MAX_PUSH_ATTEMPTS, 'highest attempts');
    assertEqualOrThrow(row.last_error, 'boom', 'last error shown');

    for (const [method, url] of [
      ['GET', '/queue'],
      ['POST', '/queue/mock/retry'],
      ['DELETE', '/queue/mock'],
    ])
      assertEqualOrThrow(
        (await call(base, method, url, 'srv')).status,
        403,
        `${method} ${url} guarded`,
      );

    // Retry now bypasses the backoff; a still-failing partner keeps the item queued
    res = await call(base, 'POST', '/queue/mock/retry');
    assertEqualOrThrow(res.status, 200, 'retry answers');
    assertEqualOrThrow(res.body.delivered, 0, 'nothing delivered while down');
    assertEqualOrThrow(
      res.body.queue[0].attempts,
      MAX_PUSH_ATTEMPTS,
      'retry counted as an attempt',
    );
    assertOrThrow(
      res.body.queue[0].pending === 0 || res.body.queue[0].next_attempt_at !== future,
      'backoff bypassed',
    );

    // Clear removes only gave-up items
    insert('c', 1, future);
    res = await call(base, 'DELETE', '/queue/mock');
    assertEqualOrThrow(res.body.cleared >= 1, true, 'gave-up items cleared');
    assertEqualOrThrow(res.body.queue[0].gave_up, 0, 'no gave-up left');
    assertEqualOrThrow(res.body.queue[0].pending, 2, 'pending items kept');

    // Retry succeeds once the partner is back and the connection error clears
    offline = false;
    res = await call(base, 'POST', '/queue/mock/retry');
    assertEqualOrThrow(res.body.delivered, 2, 'delivered on retry');
    assertEqualOrThrow(res.body.queue.length, 0, 'queue drained');

    const audits = db
      .prepare("SELECT action FROM audit_log WHERE action LIKE 'partner.queue_%'")
      .all()
      .map((r: any) => r.action);
    assertOrThrow(audits.includes('partner.queue_retried'), 'retry audited');
    assertOrThrow(audits.includes('partner.queue_cleared'), 'clear audited');
  } finally {
    adapter.pushAvailability = original;
    server.close();
    closeDatabase();
    fs.rmSync(testDir, { recursive: true, force: true });
  }
  console.log('partner queue route checks passed');
  process.exit(0);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
