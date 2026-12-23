/**
 * The remote MCP package and the sample integration, each run as its own program
 * against a throwaway store.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { createInterface } from 'node:readline';
import { electronApp, openStore } from './helpers/mcp-store';

const assert = require('node:assert/strict');
const packageDir = path.join(__dirname, '..', 'mcp');
const children: ChildProcess[] = [];

function run(file: string, env: Record<string, string>): ChildProcess {
  const child = spawn(process.execPath, [path.join(packageDir, file)], {
    env: { PATH: process.env.PATH ?? '', ELECTRON_RUN_AS_NODE: '1', ...env },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  children.push(child);
  return child;
}

/** A minimal MCP client on the package's standard input and output. */
function connect(env: Record<string, string>) {
  const child = run('index.mjs', env);
  const waiting = new Map<number, (reply: any) => void>();
  let output = '';
  let next = 0;
  child.stderr!.on('data', (chunk) => (output += chunk));
  createInterface({ input: child.stdout! }).on('line', (line) => {
    output += line;
    const reply = JSON.parse(line);
    waiting.get(reply.id)?.(reply);
  });
  const send = (message: object) => child.stdin!.write(`${JSON.stringify(message)}\n`);
  const request = (method: string, params: object = {}): Promise<any> =>
    new Promise((resolve, reject) => {
      const id = (next += 1);
      const timer = setTimeout(() => reject(new Error(`${method} timed out: ${output}`)), 15_000);
      waiting.set(id, (reply) => {
        clearTimeout(timer);
        resolve(reply);
      });
      send({ jsonrpc: '2.0', id, method, params });
    });
  return {
    output: () => output,
    async open() {
      const reply = await request('initialize', {
        protocolVersion: '2025-06-18',
        capabilities: {},
        clientInfo: { name: 'test', version: '1' },
      });
      send({ jsonrpc: '2.0', method: 'notifications/initialized' });
      return reply.result;
    },
    list: async () => (await request('tools/list')).result.tools as any[],
    async call(name: string, args: object = {}) {
      const { result } = await request('tools/call', { name, arguments: args });
      const [content] = result.content;
      let body: any = content;
      if (content.type === 'text') {
        try {
          body = JSON.parse(content.text);
        } catch {
          body = content.text;
        }
      }
      return { failed: result.isError === true, body };
    },
  };
}

async function until<T>(read: () => Promise<T | null>, what: string): Promise<T> {
  for (let i = 0; i < 100; i += 1) {
    const value = await read().catch(() => null);
    if (value) return value;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`Timed out: ${what}`);
}

async function main() {
  if (!fs.existsSync(path.join(packageDir, 'node_modules'))) {
    if (process.env.CI) throw new Error('Install the package first: npm ci --prefix mcp');
    console.log('  ⚠ Skipping: run npm ci --prefix mcp first');
    process.exit(77);
  }
  electronApp.isPackaged = false;
  const store = await openStore();
  const { db, base, ownerId } = store;
  const session = store.signIn(ownerId, 'owner');
  const staff = async (method: string, url: string, body?: unknown) => {
    const reply = await store.app(session, method, `/api/integrations${url}`, body);
    assert.ok(reply.status < 300, `${method} ${url}: ${JSON.stringify(reply.body)}`);
    return reply.body;
  };
  await staff('PUT', '/settings', { api_enabled: true });
  const makeKey = (label: string, scopes: string[]) =>
    staff('POST', '/keys', { label, external_system: label.toLowerCase(), scopes });

  // ── The remote package ──
  const narrow = await makeKey('Narrow', ['menu:read', 'tables:write', 'tables:read']);
  const client = connect({ FLOCAFE_URL: base, FLOCAFE_API_KEY: narrow.secret });
  const opened = await client.open();
  assert.equal(opened.protocolVersion, '2025-06-18');
  const names = (await client.list()).map((tool) => tool.name);
  assert.ok(names.includes('get_products') && names.includes('post_tables'));
  assert.ok(!names.some((name) => /order|customer|coupon|report|webhook/.test(name)), `${names}`);
  assert.equal(new Set(names).size, names.length);

  const products = await client.call('get_products', { limit: '5' });
  assert.equal(products.body.data[0].name, 'Coffee');
  const made = await client.call('post_tables', { body: { number: 'R1' } });
  assert.equal(made.failed, false, JSON.stringify(made.body));
  const again = await client.call('post_tables', {
    body: { number: 'R1' },
    repeat_key: made.body.repeat_key,
  });
  assert.equal(again.body.table.id, made.body.table.id, 'a repeat changes nothing');
  assert.equal(db.prepare('SELECT COUNT(*) FROM tables').pluck().get(), 1);
  const clash = await client.call('post_tables', { body: { number: 'R1' } });
  assert.equal(clash.failed, true);
  assert.equal(clash.body.error.code.startsWith('table'), true, JSON.stringify(clash.body));
  assert.equal((await client.call('get_orders')).failed, true, 'no tool outside the scopes');
  assert.equal((await client.call('get_products', { nope: 1 })).failed, true);
  await staff('DELETE', `/keys/${narrow.key.id}`);
  assert.equal((await client.call('get_products')).failed, true, 'a revoked key stops at once');
  assert.ok(!client.output().includes(narrow.secret), 'the key is never printed');

  // ── The sample integration, both ways ──
  const port = 20_000 + Math.floor(Math.random() * 20_000);
  const website = await makeKey('Website', [
    'orders:read',
    'orders:write',
    'events:read',
    'menu:read',
  ]);
  const hook = await staff('POST', '/webhooks', {
    label: 'Website',
    url: `http://127.0.0.1:${port}/flocafe`,
    event_types: ['order.created', 'order.status_changed'],
    api_key_id: website.key.id,
  });
  const sample = run('examples/two-way.mjs', {
    FLOCAFE_URL: `${base}/api/integrations/v1`,
    FLOCAFE_API_KEY: website.secret,
    FLOCAFE_WEBHOOK_SECRET: hook.secret,
    WEBSITE_ORDER_TOKEN: 'website-token',
    PORT: String(port),
  });
  let log = '';
  sample.stdout!.on('data', (chunk) => (log += chunk));
  sample.stderr!.on('data', (chunk) => (log += chunk));
  await until(async () => (log.includes('Listening') ? true : null), `sample start: ${log}`);

  const site = (method: string, url: string, body?: unknown) =>
    store.request(
      method,
      `http://127.0.0.1:${port}${url}`,
      { Authorization: 'Bearer website-token' },
      body,
    );
  const { check } = await staff('POST', `/webhooks/${hook.webhook.id}/check`);
  const passed = await until(async () => {
    const reply = await staff('GET', `/checks/${check.id}`);
    return reply.check.status === 'waiting' ? null : reply.check;
  }, 'connection check');
  assert.equal(passed.status, 'passed', JSON.stringify(passed));

  const wanted = { website_order_id: 'web-1', items: [{ product_id: 'p1', quantity: 2 }] };
  const stranger = await store.request('POST', `http://127.0.0.1:${port}/orders`, {}, wanted);
  assert.equal(stranger.status, 401);
  const huge = await store
    .request('POST', `http://127.0.0.1:${port}/flocafe`, {}, 'x'.repeat(5_000_000))
    .catch(() => ({ status: 413 }));
  assert.equal(huge.status, 413, 'an oversized body is refused before it is kept');
  assert.equal(db.prepare('SELECT COUNT(*) FROM orders').pluck().get(), 0);
  const order = await site('POST', '/orders', wanted);
  assert.equal(order.status, 201, `${JSON.stringify(order.body)} ${log}`);
  assert.equal((await site('POST', '/orders', wanted)).body.id, order.body.id);
  assert.equal(db.prepare('SELECT COUNT(*) FROM orders').pluck().get(), 1);

  const moved = await store.app(session, 'PATCH', `/api/orders/${order.body.id}/status`, {
    status: 'preparing',
  });
  assert.ok(moved.status < 300, JSON.stringify(moved.body));
  const {
    deliverDueWebhooks,
    enqueueWebhookEvents,
  } = require('../main/services/integrations/webhooks');
  await until(async () => {
    enqueueWebhookEvents();
    await deliverDueWebhooks();
    const reply = await site('GET', '/orders/web-1');
    return reply.body.status === 'preparing' ? true : null;
  }, 'status on the website');

  const forged = await store.request(
    'POST',
    `http://127.0.0.1:${port}/flocafe`,
    { 'X-Flo-Timestamp': String(Math.floor(Date.now() / 1000)), 'X-Flo-Signature': 'v1=00' },
    { id: 'x' },
  );
  assert.equal(forged.status, 401);
  assert.ok(!log.includes(website.secret) && !log.includes(hook.secret));

  await store.close();
  console.log('Remote MCP and sample integration: all checks passed');
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => {
    for (const child of children) child.kill();
    process.exit();
  });
