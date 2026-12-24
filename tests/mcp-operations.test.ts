/** Agents read and change the store through its own API, inside the limits of their token. */
import { openStore } from './helpers/mcp-store';

const assert = require('node:assert/strict');
const net = require('node:net');

// The test never reaches the internet: GitHub releases is answered here, everything else is refused.
const RELEASES =
  'https://api.github.com/repos/FreeOpenSourcePOS/FloCafe-Plugins/releases?per_page=100&page=1';
const CATALOG =
  'https://github.com/FreeOpenSourcePOS/FloCafe-Plugins/releases/download/tax-pack-in-v1.0.0/catalog.json';
const replies: Record<string, unknown> = {
  [RELEASES]: [
    {
      tag_name: 'tax-pack-in-v1.0.0',
      assets: [{ name: 'catalog.json', browser_download_url: CATALOG }],
    },
  ],
  [CATALOG]: { schemaVersion: 1, generatedAt: '2026-01-01T00:00:00Z', packs: [] },
};
const loopback = (host: string) => /^(127\.0\.0\.1|localhost|::1|\[::1\])$/.test(host);
const refused: string[] = [];
function refuse(host: string) {
  refused.push(host);
  return new Error(`Unexpected outbound request to ${host}`);
}

const realFetch = globalThis.fetch;
globalThis.fetch = async (input, init) => {
  const url = new URL(input instanceof Request ? input.url : input);
  if (loopback(url.hostname)) return realFetch(input, init);
  if (url.href in replies) return Response.json(replies[url.href]);
  throw refuse(url.hostname);
};
// Catches clients that do not go through fetch.
const realConnect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function (...args: any[]) {
  // net.connect() passes its arguments already normalized, as one array.
  const [first, second] = Array.isArray(args[0]) ? args[0] : args;
  const host =
    typeof first === 'object' ? first.host : typeof second === 'string' ? second : undefined;
  if (!host || loopback(host)) return realConnect.apply(this, args);
  const error = refuse(host);
  // Deferred so the client has attached its error listener.
  setImmediate(() => this.destroy(error));
  return this;
};

async function main() {
  const store = await openStore();
  const { db, ownerId } = store;
  const { PERMISSION_DEFINITIONS } = require('../shared/permissions');
  const { OPERATIONS } = require('../main/services/mcp/catalog');
  const { HIDDEN_VALUE } = require('../main/services/mcp/secrets');
  const everything = PERMISSION_DEFINITIONS.map((entry: any) => entry.id);

  const full = store.token(ownerId, 'write', everything).token;
  const reader = store.token(ownerId, 'read', everything).token;
  const lookups = store.token(ownerId, 'lookups', ['ai.use']).token;
  const narrow = store.token(ownerId, 'write', ['catalog.view', 'orders.create']).token;

  // Each access level sees its own tools.
  const names = async (token: string) =>
    (await store.rpc(token, 'tools/list')).body.result.tools.map((tool: any) => tool.name);
  assert.ok((await names(full)).includes('operations_write'));
  assert.ok(!(await names(reader)).includes('operations_write'));
  assert.ok((await names(reader)).includes('operations_read'));
  assert.ok(!(await names(lookups)).some((name: string) => name.startsWith('operations_')));
  assert.equal((await store.tool(lookups, 'operations_read', { operation: 'x' })).ok, false);
  const hello = await store.rpc(full, 'initialize', { protocolVersion: '2025-06-18' });
  assert.match(hello.body.result.instructions, /operations_search/);

  // Search and describe.
  const found = await store.tool(full, 'operations_search', { query: 'product stock' });
  assert.ok(found.data.operations.some((op: any) => op.operation.includes('/stock')));
  const refusedSearch = await store.tool(full, 'operations_search', { query: 'audit prune' });
  assert.match(refusedSearch.data.not_offered[0].reason, /record/);
  const described = await store.tool(narrow, 'operations_describe', {
    operation: 'PUT /api/products/:id',
  });
  assert.equal(described.data.allowed, false);
  assert.deepEqual(described.data.missing.all, ['catalog.manage']);

  // Every read without a record id answers, and none leaks a credential.
  const hidden = new Set<string>();
  const collect = (value: any, key = '') => {
    if (value === HIDDEN_VALUE) hidden.add(key);
    else if (value && typeof value === 'object') {
      for (const [name, child] of Object.entries(value)) {
        collect(child, Array.isArray(value) ? key : `${key}.${name}`);
      }
    }
  };
  for (const operation of OPERATIONS) {
    if (operation.class !== 'read' || operation.method !== 'GET' || operation.pathFields.length) {
      continue;
    }
    // These look for hardware on this computer and its network.
    if (/printers\/(detect|discover)$/.test(operation.path)) continue;
    const reply = await store.tool(reader, 'operations_read', { operation: operation.id });
    if (reply.ok) collect(reply.data, operation.id);
    assert.ok(
      reply.ok || (reply.details?.status ?? 500) < 500,
      `${operation.id}: ${JSON.stringify(reply).slice(0, 300)}`,
    );
    assert.deepEqual(refused, [], `${operation.id} made an unexpected outbound request`);
  }
  if (process.env.SHOW_HIDDEN) console.log([...hidden]);

  // A write runs with the app's own validation, and the same key runs once.
  const create = {
    operation: 'POST /api/products',
    body: { name: 'Tea', category_id: 'cat-1', price: 40 },
    idempotency_key: 'tea-1',
  };
  const first = await store.tool(full, 'operations_write', create);
  assert.equal(first.ok, true, JSON.stringify(first));
  assert.equal(first.data.repeated, false);
  const again = await store.tool(full, 'operations_write', create);
  assert.equal(again.data.repeated, true);
  const teas = () => db.prepare("SELECT COUNT(*) AS n FROM products WHERE name = 'Tea'").get().n;
  assert.equal(teas(), 1);
  const reused = await store.tool(full, 'operations_write', {
    ...create,
    body: { ...create.body, price: 50 },
  });
  assert.equal(reused.code, 'idempotency_conflict');
  const invalid = await store.tool(full, 'operations_write', {
    ...create,
    body: { name: 'Bad', category_id: 'cat-1', price: -1 },
    idempotency_key: 'bad-1',
  });
  assert.equal(invalid.ok, false);
  assert.equal(invalid.details.status, 400);
  const noKey = await store.tool(full, 'operations_write', { ...create, idempotency_key: 'a b' });
  assert.equal(noKey.code, 'idempotency_key_required');

  // Two calls with one key at the same moment change the store once.
  const twin = { ...create, body: { ...create.body, name: 'Twin' }, idempotency_key: 'twin' };
  await Promise.all([1, 2, 3].map(() => store.tool(full, 'operations_write', twin)));
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM products WHERE name = 'Twin'").get().n, 1);

  // The change is recorded against the person, and tied to the agent's call.
  const change = db
    .prepare(
      "SELECT * FROM audit_log WHERE action = 'product.created' AND entity_name = 'Tea' LIMIT 1",
    )
    .get();
  assert.equal(change.source, 'ai');
  assert.equal(change.actor_id, ownerId);
  const call = db
    .prepare(
      "SELECT * FROM audit_log WHERE action = 'ai_mcp.tool_called' AND correlation_id = ? LIMIT 1",
    )
    .get(change.correlation_id);
  assert.equal(call.actor_type, 'api_key');
  assert.match(call.details_json, /POST \/api\/products/);

  // Refusals.
  const code = async (token: string, tool: string, args: Record<string, unknown>) =>
    (await store.tool(token, tool, args)).code;
  const write = (args: Record<string, unknown>, token = full) =>
    code(token, 'operations_write', { idempotency_key: `k-${Math.random()}`, ...args });
  assert.equal(await write(create, narrow), 'permission_denied');
  assert.equal(
    await write({ operation: 'POST /api/products', body: { ...create.body, colour: 'red' } }),
    'unknown_field',
  );
  assert.equal(
    await write({
      operation: 'PATCH /api/orders/:id/status',
      path: { id: '1' },
      body: { status: 'served', override_pin: '1234' },
    }),
    'unknown_field',
  );
  assert.equal(
    await write({
      operation: 'POST /api/orders',
      body: { type: 'takeaway', items: [{ product_id: 'p1', quantity: 1, approver_id: 'x' }] },
    }),
    'person_only_field',
  );
  assert.equal(
    await write({
      operation: 'POST /api/orders',
      body: {
        type: 'takeaway',
        items: [{ product_id: 'p1', quantity: 1, price_override: { price: 1, reason: 'x' } }],
      },
    }),
    'approval_needed',
  );
  assert.equal(
    await write({
      operation: 'PATCH /api/orders/:id/status',
      path: { id: '1' },
      body: { status: 'cancelled' },
    }),
    'approval_needed',
  );
  assert.equal(
    await write({ operation: 'DELETE /api/products/:id', path: { id: 'p1' } }),
    'approval_needed',
  );
  assert.equal(await write({ operation: 'POST /api/refunds', body: {} }), 'approval_needed');
  assert.equal(await write({ operation: 'POST /api/auth/login' }), 'not_offered');
  assert.equal(await write({ operation: 'DROP TABLE orders' }), 'unknown_operation');
  assert.equal(
    await code(full, 'operations_read', {
      operation: 'GET /api/settings/:key',
      path: { key: 'refunds' },
    }),
    'wrong_operation',
  );
  assert.equal(
    await code(full, 'operations_read', {
      operation: 'GET /api/products/:id',
      path: { id: '..' },
    }),
    'invalid_request',
  );
  const climbing = await store.tool(full, 'operations_read', {
    operation: 'GET /api/products/:id',
    path: { id: 'p1/../../settings' },
  });
  assert.equal(climbing.details.status, 404);

  // A check made inside a handler also sees only the token's permissions.
  const order = {
    operation: 'POST /api/orders',
    body: { type: 'takeaway', items: [{ product_id: 'p1', quantity: 1 }] },
    idempotency_key: 'order-1',
  };
  const placed = await store.tool(narrow, 'operations_write', order);
  assert.equal(placed.ok, true, JSON.stringify(placed));

  // The internal header is worth nothing to anyone else.
  const forged = await store.request('GET', `${store.base}/api/products`, {
    'x-flo-agent-call': 'f'.repeat(64),
  });
  assert.equal(forged.status, 401);
  const session = store.signIn(ownerId, 'owner');
  const forgedWithSession = await store.request('GET', `${store.base}/api/products`, {
    'x-flo-agent-call': 'f'.repeat(64),
    Authorization: `Bearer ${session}`,
  });
  assert.equal(forgedWithSession.status, 401);

  // A long list comes back in whole records.
  const insert = db.prepare(
    `INSERT INTO products (id, category_id, name, price, description, created_at, updated_at)
     VALUES (?, 'cat-1', ?, 5, ?, datetime('now'), datetime('now'))`,
  );
  for (let i = 0; i < 150; i += 1) insert.run(`bulk-${i}`, `Bulk ${i}`, 'x'.repeat(300));
  const seen = new Set<string>();
  let offset: number | null = 0;
  let pages = 0;
  while (offset !== null) {
    const reply: any = await store.tool(reader, 'operations_read', {
      operation: 'GET /api/products',
      offset,
    });
    assert.equal(reply.ok, true, JSON.stringify(reply).slice(0, 300));
    const list = (Object.values(reply.data) as any[]).find(Array.isArray) ?? [];
    for (const product of list) seen.add(product.id);
    offset = reply.page?.next_offset ?? null;
    pages += 1;
  }
  assert.ok(pages > 1);
  assert.equal(seen.size, db.prepare('SELECT COUNT(*) AS n FROM products').get().n);

  // A backup waits for other requests to end, including the agent's own.
  const backup = await store.tool(full, 'operations_write', {
    operation: 'POST /api/db/backup',
    idempotency_key: 'backup-1',
  });
  assert.notEqual(backup.code, 'outcome_unknown', JSON.stringify(backup));

  // A lowered role and a revoked token both take effect on the next call.
  db.prepare("UPDATE users SET role = 'chef' WHERE id = ?").run(ownerId);
  const lowered = await store.tool(full, 'operations_write', { ...create, idempotency_key: 'z' });
  assert.equal(lowered.ok, false);
  db.prepare("UPDATE users SET role = 'owner' WHERE id = ?").run(ownerId);
  const { revokeMcpToken } = require('../main/services/mcp/tokens');
  revokeMcpToken(ownerId, full.split('_')[2]);
  assert.equal((await store.rpc(full, 'tools/list')).status, 401);

  await store.close();
  assert.deepEqual(refused, [], 'unexpected outbound requests');
  console.log('MCP operations: all checks passed');
  process.exit(0);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
