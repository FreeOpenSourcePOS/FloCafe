/**
 * Connecting another system: the new Integration API scopes, a key's own webhooks,
 * the agent's integration tools, and a real receiver that proves both directions.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { electronApp, openStore } from './helpers/mcp-store';

const assert = require('node:assert/strict');
const bcrypt = require('bcryptjs');

const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'flo-receiver-'));
let receiver: ChildProcess | null = null;

async function startReceiver(code: string, port: number, env: Record<string, string>) {
  receiver?.kill();
  const file = path.join(folder, 'receiver.mjs');
  fs.writeFileSync(file, code.replace('8787', String(port)));
  receiver = spawn(process.execPath, [file], {
    env: { PATH: process.env.PATH ?? '', ELECTRON_RUN_AS_NODE: '1', ...env },
    stdio: 'inherit',
  });
  for (let i = 0; i < 100; i += 1) {
    const up = await fetch(`http://127.0.0.1:${port}`, { method: 'POST' }).catch(() => null);
    if (up) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error('The sample receiver did not start');
}

const staffHook = (store: any, session: string, port: number) =>
  store.app(session, 'POST', '/api/integrations/webhooks', {
    label: 'Other',
    url: `http://127.0.0.1:${port}/other`,
    event_types: ['table.created'],
  });

async function main() {
  electronApp.isPackaged = false;
  const store = await openStore();
  const { db, ownerId, base } = store;
  const { PERMISSION_DEFINITIONS } = require('../shared/permissions');
  const { INTEGRATION_SCOPES } = require('../shared/integrations');
  db.prepare('UPDATE users SET password = ? WHERE id = ?').run(
    bcrypt.hashSync('Secret-123', 4),
    ownerId,
  );
  const session = store.signIn(ownerId, 'owner');
  const agent = store.token(
    ownerId,
    'write',
    PERMISSION_DEFINITIONS.map((entry: any) => entry.id),
  );
  const tool = (name: string, args = {}) => store.tool(agent.token, name, args);
  const ok = async (name: string, args = {}) => {
    const reply = await tool(name, args);
    assert.equal(reply.ok, true, `${name}: ${JSON.stringify(reply)}`);
    return reply.data;
  };
  const approve = async (id: string) => {
    const done = await store.app(session, 'POST', `/api/ai/mcp/approvals/${id}/approve`, {
      secret: 'Secret-123',
    });
    assert.equal(done.status, 200, JSON.stringify(done.body));
    return done.body.reply.body;
  };
  await store.app(session, 'PUT', '/api/integrations/settings', { api_enabled: true });

  let calls = 0;
  const v1 = (key: string, method: string, url: string, body?: unknown, repeat?: string) =>
    store.request(
      method,
      `${base}/api/integrations/v1${url}`,
      { Authorization: `Bearer ${key}`, 'Idempotency-Key': repeat ?? `k-${(calls += 1)}` },
      body,
    );
  const newKey = async (label: string, scopes: string[]) =>
    (
      await store.app(session, 'POST', '/api/integrations/keys', {
        label,
        external_system: label.toLowerCase(),
        scopes,
      })
    ).body as { secret: string; key: { id: string } };

  // ── The guide, and a key the agent asks for but never sees ──
  const guide = await ok('integration_guide');
  assert.equal(guide.base_url, `${base}/api/integrations/v1`);
  assert.equal(
    (await ok('integration_guide', { section: 'scopes' })).scopes.length,
    INTEGRATION_SCOPES.length,
  );
  const one = await ok('integration_guide', { section: 'endpoints', endpoint: 'POST /coupons' });
  assert.ok(one.openapi['/coupons'].post.requestBody);
  assert.equal(
    (await tool('integration_guide', { section: 'constructor' })).code,
    'invalid_request',
  );

  const asked = await ok('integration_request_key', {
    label: 'Website',
    system: 'website',
    scopes: ['webhooks:manage', 'tables:write', 'tables:read', 'customers:write', 'coupons:write'],
    reason: 'Connect the website',
  });
  const website = await approve(asked.request_id);
  assert.match(website.secret, /^flo_ik_/);
  const status = await ok('integration_status');
  assert.equal(status.keys[0].label, 'Website');
  const outcome = await ok('approvals_get', { request_id: asked.request_id });
  assert.equal(outcome.status, 'executed');
  assert.ok(!JSON.stringify([status, outcome]).includes(website.secret));

  // ── New scopes: refused without them, one change per repeat key ──
  const bare = await newKey('Bare', ['menu:read']);
  for (const [method, url] of [
    ['POST', '/tables'],
    ['POST', '/coupons'],
    ['GET', '/coupons'],
    ['POST', '/customers'],
    ['GET', '/reports/summary'],
    ['GET', '/webhooks'],
    ['POST', '/webhook-requests'],
  ] as const) {
    const refused = await v1(bare.secret, method, url, method === 'GET' ? undefined : {});
    assert.equal(refused.status, 403, `${method} ${url}`);
    assert.equal(refused.body.error.code, 'missing_scope');
  }

  const table = await v1(website.secret, 'POST', '/tables', { number: 'W1' }, 'same');
  assert.equal(table.status, 201, JSON.stringify(table.body));
  const again = await v1(website.secret, 'POST', '/tables', { number: 'W1' }, 'same');
  assert.deepEqual(again.body, table.body);
  const tableId = table.body.table.id;
  const seats = await v1(website.secret, 'PATCH', `/tables/${tableId}`, { capacity: 6 });
  assert.equal(seats.body.table.capacity, 6);
  assert.equal(seats.body.table.number, 'W1', 'fields that were not sent stay');
  const off = await v1(website.secret, 'PUT', `/tables/${tableId}/availability`, {
    available: false,
  });
  assert.equal(off.body.table.available, false);
  const range = { prefix: 'T', start: 1, end: 3 };
  const count = () => db.prepare('SELECT COUNT(*) FROM tables').pluck().get();
  const before = count();
  const plan = await v1(website.secret, 'POST', '/tables/bulk?validate_only=true', range);
  assert.equal(plan.status, 200, JSON.stringify(plan.body));
  assert.equal(count(), before, 'a preview creates nothing');
  assert.equal((await v1(website.secret, 'POST', '/tables/bulk', range)).status, 201);
  assert.equal(count(), before + 3);

  const phone = '+14155550123';
  const person = { name: 'Asha', phone };
  const customer = await v1(website.secret, 'POST', '/customers', person);
  assert.equal(customer.status, 201, JSON.stringify(customer.body));
  assert.deepEqual(
    Object.keys(customer.body.customer),
    ['id'],
    'no details without customers:read',
  );
  const duplicate = await v1(website.secret, 'POST', '/customers', person);
  assert.equal(duplicate.body.error.code, 'customer_exists');
  assert.equal(duplicate.body.error.details, undefined);
  const renamed = await v1(website.secret, 'PATCH', `/customers/${customer.body.customer.id}`, {
    name: 'Asha K',
  });
  assert.equal(renamed.status, 200);
  assert.equal(
    db.prepare('SELECT phone FROM customers WHERE id = ?').pluck().get(customer.body.customer.id),
    phone,
  );

  const coupon = await v1(website.secret, 'POST', '/coupons', {
    name: 'Ten off',
    discount_type: 'percentage',
    value: 10,
  });
  assert.equal(coupon.status, 201, JSON.stringify(coupon.body));
  const couponPath = `/coupons/${coupon.body.coupon.id}`;
  const codes = await v1(website.secret, 'POST', `${couponPath}/codes`, { phones: [phone] });
  assert.equal(codes.body.codes.length, 1, JSON.stringify(codes.body));
  assert.equal('phone' in codes.body.codes[0], false);
  const ended = await v1(website.secret, 'PATCH', couponPath, { is_active: false });
  assert.equal(ended.body.coupon.is_active, false);
  const bad = await v1(website.secret, 'POST', '/coupons', { name: 'x', secret_field: 1 });
  assert.equal(bad.body.error.code, 'unknown_field');

  const reports = await newKey('Books', ['reports:read', 'coupons:read', 'customers:read']);
  for (const url of ['/reports/summary', '/reports/sales', '/reports/top-products']) {
    const reply = await v1(reports.secret, 'GET', url);
    assert.equal(reply.status, 200, `${url} ${JSON.stringify(reply.body)}`);
    assert.ok(!/cost|profit|staff/.test(JSON.stringify(reply.body)), url);
  }
  const personal = await v1(reports.secret, 'GET', `${couponPath}/codes`);
  assert.equal(personal.body.data[0].phone, phone, 'phone numbers need customers:read');

  // ── A key asks for a webhook; the person decides ──
  const port = 20_000 + Math.floor(Math.random() * 20_000);
  const hook = {
    label: 'Website hook',
    url: `http://127.0.0.1:${port}/flo`,
    event_types: ['table.created'],
  };
  const wanted = await v1(website.secret, 'POST', '/webhook-requests', hook);
  assert.equal(wanted.status, 201, JSON.stringify(wanted.body));
  const requestId = wanted.body.request.request_id;
  assert.equal((await v1(bare.secret, 'GET', `/webhook-requests/${requestId}`)).status, 403);
  const [waiting] = (await store.app(session, 'GET', '/api/ai/mcp/approvals')).body.approvals;
  assert.equal(waiting.agent, 'Website');
  assert.equal(db.prepare('SELECT COUNT(*) FROM webhook_endpoints').pluck().get(), 0);
  const made = await approve(requestId);
  const webhookId = made.webhook.id;
  assert.equal(made.webhook.api_key_id, website.key.id);
  const told = await v1(website.secret, 'GET', `/webhook-requests/${requestId}`);
  assert.equal(told.body.request.status, 'executed');
  assert.ok(!JSON.stringify(told.body).includes(made.secret));

  // ── Both directions, with the sample from the guide ──
  const { code } = await ok('integration_guide', { section: 'sample' });
  const env = {
    FLOCAFE_URL: `${base}/api/integrations/v1`,
    FLOCAFE_KEY: website.secret,
    FLOCAFE_WEBHOOK_SECRET: made.secret,
  };
  await startReceiver(code, port, env);
  const passed = await ok('integration_check', { webhook_id: webhookId });
  assert.equal(passed.check.status, 'passed', JSON.stringify(passed));
  assert.equal(passed.check.answer.key, 'Website');
  const own = await v1(website.secret, 'POST', `/webhooks/${webhookId}/check`);
  assert.equal(own.body.check.event.ok, true, JSON.stringify(own.body));
  const checks = require('../main/services/integrations/connection-check');
  await staffHook(store, session, port);
  const otherHook = db
    .prepare("SELECT id FROM webhook_endpoints WHERE label = 'Other'")
    .pluck()
    .get();
  for (let i = 0; i < 7; i += 1) await checks.startConnectionCheck(otherHook, null);
  assert.equal(checks.readConnectionCheck(own.body.check.id).id, own.body.check.id);
  await store.app(session, 'DELETE', `/api/integrations/webhooks/${otherHook}`);
  const stranger = await newKey('Stranger', ['webhooks:manage']);
  for (const url of [
    `/webhooks/${webhookId}/deliveries`,
    `/connection-checks/${own.body.check.id}`,
  ]) {
    assert.equal(
      (await v1(stranger.secret, 'GET', url)).status,
      404,
      'webhooks of others are hidden',
    );
  }
  assert.equal(
    (await v1(website.secret, 'POST', '/connection-checks', { code: 'guess' })).status,
    404,
  );

  await startReceiver(code, port, { ...env, FLOCAFE_KEY: stranger.secret });
  const wrongKey = await ok('integration_check', { webhook_id: webhookId });
  assert.equal(wrongKey.check.problem, 'wrong_key', JSON.stringify(wrongKey));
  await startReceiver(code, port, { ...env, FLOCAFE_WEBHOOK_SECRET: 'whsec_wrong' });
  const unsigned = await ok('integration_check', { webhook_id: webhookId });
  assert.equal(unsigned.check.problem, 'event');
  assert.equal(unsigned.check.event.status_code, 401);

  // ── Deliveries, resending and links ──
  const { deliveries } = await ok('integration_deliveries', { webhook_id: webhookId });
  const failedDelivery = deliveries[0];
  assert.equal(failedDelivery.status, 'dead');
  await startReceiver(code, port, env);
  await ok('integration_resend', { delivery_id: failedDelivery.id });
  const { deliverDueWebhooks } = require('../main/services/integrations/webhooks');
  await deliverDueWebhooks();
  assert.equal(
    db.prepare('SELECT status FROM webhook_deliveries WHERE id = ?').pluck().get(failedDelivery.id),
    'delivered',
  );
  assert.equal(
    (await v1(stranger.secret, 'POST', `/webhooks/${webhookId}/deliveries/1/resend`)).status,
    404,
  );

  const link = { system: 'website', entity_type: 'product', external_id: 'sku-1' };
  await ok('integration_map', { ...link, entity_id: 'p1' });
  const links = () => ok('integration_mappings', { system: 'website' });
  assert.equal((await links()).data[0].entity_id, 'p1');
  const removal = await ok('integration_map', { ...link, remove: true });
  assert.equal(removal.status, 'pending');
  assert.equal((await links()).data.length, 1, 'a link stays until a person agrees');
  await approve(removal.request_id);
  assert.equal((await links()).data.length, 0);

  // ── Losing access ──
  const second = await v1(website.secret, 'POST', '/webhook-requests', { ...hook, label: 'Two' });
  await store.app(session, 'DELETE', `/api/integrations/keys/${website.key.id}`);
  const late = await store.app(
    session,
    'POST',
    `/api/ai/mcp/approvals/${second.body.request.request_id}/approve`,
    {},
  );
  assert.equal(late.status, 409, 'revoking a key ends its requests');
  assert.equal(db.prepare('SELECT COUNT(*) FROM webhook_endpoints').pluck().get(), 1);
  const reader = store.token(ownerId, 'read', ['integrations.manage']);
  assert.equal((await store.tool(reader.token, 'integration_status')).ok, true);
  assert.equal((await store.tool(reader.token, 'integration_test_webhook', {})).ok, false);
  const narrow = store.token(ownerId, 'write', ['catalog.view']);
  assert.equal((await store.tool(narrow.token, 'integration_status')).code, 'permission_denied');

  await store.close();
  console.log('MCP integrations: all checks passed');
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => {
    receiver?.kill();
    fs.rmSync(folder, { recursive: true, force: true });
    process.exit();
  });
