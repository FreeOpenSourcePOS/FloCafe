/** An agent prepares; the person whose token it holds decides; nothing runs otherwise. */
import { openStore } from './helpers/mcp-store';

const assert = require('node:assert/strict');
const bcrypt = require('bcryptjs');

async function main() {
  const store = await openStore();
  const { db, ownerId } = store;
  const { PERMISSION_DEFINITIONS } = require('../shared/permissions');
  const everything = PERMISSION_DEFINITIONS.map((entry: any) => entry.id);
  db.prepare('UPDATE users SET password = ?, pin_hash = ? WHERE id = ?').run(
    bcrypt.hashSync('Secret-123', 4),
    bcrypt.hashSync('4321', 4),
    ownerId,
  );
  db.prepare(
    `INSERT INTO users (id, name, email, password, role, is_active, created_at, updated_at)
     VALUES ('o2', 'Second', 'second@x.local', 'x', 'owner', 1, datetime('now'), datetime('now'))`,
  ).run();
  const session = store.signIn(ownerId, 'owner');
  const other = store.signIn('o2', 'owner');
  const agent = store.token(ownerId, 'write', everything);
  const reader = store.token(ownerId, 'read', everything);

  const prepare = (args: Record<string, unknown>, token = agent.token) =>
    store.tool(token, 'operations_prepare', args);
  const approvals = async (who = session) =>
    (await store.app(who, 'GET', '/api/ai/mcp/approvals')).body.approvals;
  const decide = (id: string, action: string, body: unknown = {}, who = session) =>
    store.app(who, 'POST', `/api/ai/mcp/approvals/${id}/${action}`, body);
  const state = async (id: string) =>
    (await store.tool(agent.token, 'approvals_get', { request_id: id })).data;

  // A read-only token cannot prepare, and a plain write needs no approval.
  assert.equal((await prepare({ operation: 'DELETE /api/products/:id' }, reader.token)).ok, false);
  assert.equal(
    (await prepare({ operation: 'POST /api/products', body: { name: 'x' } })).code,
    'wrong_tool',
  );

  // Prepare, repeat, look, approve once.
  const removal = {
    operation: 'POST /api/removal/:entity/:id',
    path: { entity: 'product', id: 'p1' },
    body: { action: 'archive' },
    reason: 'Not sold any more',
  };
  const first = await prepare(removal);
  assert.equal(first.ok, true, JSON.stringify(first));
  const id = first.data.request_id;
  assert.equal(first.data.status, 'pending');
  assert.equal((await prepare(removal)).data.request_id, id, 'a repeat finds the same request');
  const removed = () =>
    db.prepare("SELECT is_active, deleted_at FROM products WHERE id = 'p1'").get();
  const before = JSON.stringify(removed());
  const [shown] = await approvals();
  assert.equal(shown.agent, 'Agent write');
  assert.equal(shown.preview.reason, 'Not sold any more');
  assert.equal((await approvals(other)).length, 0, 'another owner does not see it');
  assert.equal((await decide(id, 'approve', {}, other)).status, 404);
  assert.equal(JSON.stringify(removed()), before);
  const approved = await decide(id, 'approve');
  assert.equal(approved.status, 200, JSON.stringify(approved.body));
  assert.equal(approved.body.approval.status, 'executed', JSON.stringify(approved.body));
  assert.notEqual(JSON.stringify(removed()), before);
  assert.equal((await decide(id, 'approve')).status, 409, 'a request runs once');
  assert.equal((await state(id)).status, 'executed');

  // Charges an agent waives or names are finished on screen; plain orders are not.
  const cart = { type: 'takeaway', items: [{ product_id: 'p1', quantity: 1 }] };
  for (const extra of [{ waived_charge_ids: ['c1'] }, { delivery_charge: 0 }]) {
    const refused = await store.tool(agent.token, 'operations_write', {
      operation: 'POST /api/orders',
      body: { ...cart, ...extra },
      idempotency_key: `charge-${Object.keys(extra)[0]}`,
    });
    assert.equal(refused.code, 'approval_needed', JSON.stringify(refused));
  }
  const { effectiveClass } = require('../main/services/mcp/rules');
  const { operationById } = require('../main/services/mcp/catalog');
  const kind = (id: string, body: object) => effectiveClass(operationById(id), { path: {}, body });
  assert.equal(kind('POST /api/orders', { ...cart, waived_charge_ids: [] }), 'write');
  assert.equal(kind('POST /api/held-orders', { waivedChargeIds: ['c1'] }), 'screen');

  // Rotated table links stay out of the agent's copy of the reply.
  const { hideReplySecrets } = require('../main/services/mcp/secrets');
  const linked = { codes: [{ id: 'q1', token: 'abc', link: 'https://shop.example.com/t/abc' }] };
  assert.ok(!JSON.stringify(hideReplySecrets('/api/table-qr/rotate', linked)).includes('abc'));
  const rotate = await prepare({ operation: 'POST /api/table-qr/rotate', body: { target: 'all' } });
  assert.equal(rotate.ok, true, JSON.stringify(rotate));
  assert.equal((await decide(rotate.data.request_id, 'approve')).status, 200);
  assert.ok(!/https?:\/\//.test(JSON.stringify((await state(rotate.data.request_id)).result)));

  // The audit log holds who asked and who agreed.
  const audit = (action: string) =>
    db.prepare('SELECT * FROM audit_log WHERE action = ? ORDER BY id DESC LIMIT 1').get(action);
  assert.equal(audit('ai_mcp_request.created').actor_id, agent.summary.id);
  assert.equal(audit('ai_mcp_request.reviewed').actor_id, ownerId);

  // Settings show the value now next to the value asked for.
  const discount = await prepare({
    operation: 'PUT /api/settings/discount',
    body: { discount_max_percentage: 20 },
  });
  assert.equal(discount.ok, true, JSON.stringify(discount));
  const discountView = (await approvals()).find((row: any) => row.id === discount.data.request_id);
  assert.equal(discountView.preview.fields[0].value, 20);
  assert.ok('current' in discountView.preview.fields[0], JSON.stringify(discountView.preview));
  assert.equal((await decide(discountView.id, 'decline')).status, 200);
  assert.equal((await state(discountView.id)).error.code, 'declined');

  // A record that changed in the meantime ends the request.
  const counter = await store.app(session, 'POST', '/api/counters', {
    name: 'Front',
    role: 'combined',
  });
  const counterId = (counter.body.counter ?? counter.body).id;
  const rename = await prepare({
    operation: 'PUT /api/counters/:id',
    path: { id: counterId },
    body: { name: 'Back' },
  });
  assert.equal(rename.data.subject, 'Front');
  db.prepare("UPDATE counters SET name = 'Side' WHERE id = ?").run(counterId);
  assert.equal((await decide(rename.data.request_id, 'approve')).body.code, 'stale');
  assert.equal(db.prepare('SELECT name FROM counters WHERE id = ?').get(counterId).name, 'Side');

  // A new key needs a password; the person sees its secret, the agent never does.
  const key = await prepare({
    operation: 'POST /api/integrations/keys',
    body: { label: 'Website', external_system: 'web', scopes: ['menu:read'] },
  });
  const keyId = key.data.request_id;
  assert.equal((await decide(keyId, 'approve')).body.code, 'password_needed');
  assert.equal((await decide(keyId, 'approve', { secret: 'nope' })).body.code, 'password_wrong');
  const made = await decide(keyId, 'approve', { secret: 'Secret-123' });
  assert.equal(made.body.approval.status, 'executed', JSON.stringify(made.body));
  const secret: string = made.body.reply.body.secret;
  assert.match(secret, /^flo_ik_/);
  const told = JSON.stringify(await state(keyId));
  assert.ok(!told.includes(secret) && told.includes('hidden'));
  const kept = db.prepare('SELECT * FROM ai_confirmations WHERE id = ?').get(keyId);
  assert.ok(!JSON.stringify(kept).includes(secret), 'the secret is not stored');
  assert.ok(!JSON.stringify(await approvals()).includes(secret));

  // A new person's password is typed by the approver; an agent may not send one.
  const staffBody = { name: 'Asha', email: 'asha@x.local', role: 'cashier' };
  assert.equal(
    (await prepare({ operation: 'POST /api/staff', body: { ...staffBody, password: 'x' } })).ok,
    false,
  );
  const staff = await prepare({ operation: 'POST /api/staff', body: staffBody });
  const staffId = staff.data.request_id;
  assert.equal((await decide(staffId, 'approve', { secret: '4321' })).body.code, 'field_needed');
  const hired = await decide(staffId, 'approve', {
    secret: '4321',
    fields: { password: 'Longer-pass-1', role: 'owner' },
  });
  assert.equal(hired.body.approval.status, 'executed', JSON.stringify(hired.body));
  assert.equal(
    db.prepare("SELECT role FROM users WHERE email = 'asha@x.local'").get().role,
    'cashier',
    'the approval cannot add fields the preview did not show',
  );
  assert.ok(
    !JSON.stringify(db.prepare('SELECT * FROM ai_confirmations').all()).includes('Longer-pass-1'),
  );

  // Wrong secrets run out.
  const second = await prepare({
    operation: 'POST /api/integrations/keys',
    body: { label: 'Other', external_system: 'web2', scopes: ['menu:read'] },
  });
  const codes: string[] = [];
  for (let i = 0; i < 6; i += 1) {
    codes.push((await decide(second.data.request_id, 'approve', { secret: 'bad' })).body.code);
  }
  assert.equal(codes.at(-1), 'too_many_attempts');

  // Money and cancellations are only prepared.
  const order = await store.tool(agent.token, 'operations_write', {
    operation: 'POST /api/orders',
    body: { type: 'takeaway', items: [{ product_id: 'p2', quantity: 1 }] },
    idempotency_key: 'o-1',
  });
  assert.equal(order.ok, false, 'p2 does not exist');
  db.prepare(
    `INSERT INTO products (id, category_id, name, price, created_at, updated_at)
     VALUES ('p2', 'cat-1', 'Cake', 50, datetime('now'), datetime('now'))`,
  ).run();
  const placed = await store.tool(agent.token, 'operations_write', {
    operation: 'POST /api/orders',
    body: { type: 'takeaway', items: [{ product_id: 'p2', quantity: 1 }] },
    idempotency_key: 'o-1',
  });
  assert.equal(placed.ok, true, JSON.stringify(placed));
  const orderRow = db.prepare('SELECT id, order_number, status FROM orders LIMIT 1').get();
  const cancel = await prepare({
    operation: 'PATCH /api/orders/:id/status',
    path: { id: String(orderRow.id) },
    body: { status: 'cancelled', reason: 'Guest left' },
  });
  assert.equal(cancel.data.how, 'screen');
  const cancelView = (await approvals()).find((row: any) => row.id === cancel.data.request_id);
  assert.equal(cancelView.preview.screen.href, '/orders');
  assert.equal(cancelView.preview.screen.search, orderRow.order_number);
  assert.equal((await decide(cancelView.id, 'approve')).body.code, 'finish_on_screen');
  assert.equal(db.prepare('SELECT status FROM orders').get().status, orderRow.status);
  assert.equal((await decide(cancelView.id, 'finish')).body.approval.status, 'executed');

  // Each agent sees only its own requests, and may take them back.
  const stranger = store.token(ownerId, 'write', everything);
  assert.equal(
    (await store.tool(stranger.token, 'approvals_get', { request_id: keyId })).code,
    'not_found',
  );
  const back = await prepare({ operation: 'DELETE /api/counters/:id', path: { id: counterId } });
  await store.tool(agent.token, 'approvals_withdraw', { request_id: back.data.request_id });
  assert.equal((await decide(back.data.request_id, 'approve')).status, 409);

  // Time runs out, and a revoked token takes its requests with it.
  const late = await prepare({ operation: 'DELETE /api/counters/:id', path: { id: counterId } });
  db.prepare("UPDATE ai_confirmations SET expires_at = '2020-01-01 00:00:00' WHERE id = ?").run(
    late.data.request_id,
  );
  assert.equal((await decide(late.data.request_id, 'approve')).status, 409);
  assert.equal((await state(late.data.request_id)).status, 'expired');
  const orphan = await prepare({ operation: 'DELETE /api/counters/:id', path: { id: counterId } });
  const { revokeMcpToken } = require('../main/services/mcp/tokens');
  revokeMcpToken(ownerId, agent.summary.id);
  assert.equal((await decide(orphan.data.request_id, 'approve')).status, 409);
  assert.ok(db.prepare('SELECT 1 FROM counters WHERE id = ?').get(counterId));

  // The in-app assistant's list does not show agent requests, and cannot run them.
  const chat = await store.app(session, 'GET', '/api/ai/confirmations');
  assert.ok(!JSON.stringify(chat.body).includes('mcp.operation'));

  // Archiving a person ends their tokens for good.
  const theirs = store.token('o2', 'write', everything);
  assert.equal((await store.rpc(theirs.token, 'tools/list')).status, 200);
  for (const action of ['archive', 'restore']) {
    const done = await store.app(session, 'POST', '/api/removal/staff/o2', { action });
    assert.equal(done.status, 200, JSON.stringify(done.body));
  }
  assert.equal((await store.rpc(theirs.token, 'tools/list')).status, 401);

  await store.close();
  console.log('MCP approvals: all checks passed');
  process.exit(0);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
