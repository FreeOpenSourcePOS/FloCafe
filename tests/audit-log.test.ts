/**
 * Audit log: schema guarantees, one entry per mutation in the same transaction,
 * redaction, the unified read API, security gating and archive-then-prune.
 *
 * Usage: node tests/run-electron-node-test.cjs tests/audit-log.test.ts
 */
const Module = require('module');
const originalLoad = Module._load;
const fs = require('fs');
const os = require('os');
const path = require('path');
const testDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flo-audit-log-'));
Module._load = function (request: string, parent: unknown, isMain: boolean) {
  if (request === 'electron')
    return {
      app: { isPackaged: true, getPath: () => testDir, getVersion: () => 'test' },
      safeStorage: {
        isEncryptionAvailable: () => true,
        encryptString: (value: string) => Buffer.from(value, 'utf8'),
        decryptString: (value: Buffer) => value.toString('utf8'),
      },
    };
  return originalLoad.apply(this, arguments as any);
};
process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'audit-log-test-secret';

const request = require('supertest');
const express = require('express');
const {
  initTestDb,
  seedOwnerUser,
  seedManagerUser,
  assertOrThrow,
  assertEqualOrThrow,
  now,
} = require('./helpers/test-setup');
const { getDatabase, withTxn, recordOrderAudit, recordAuthAudit } = require('../main/db');
const { requireAuth } = require('../main/server');
const { registerRoutes } = require('../main/routes');
const { changeContextMiddleware, setRefusalObserver } = require('../main/services/change-context');
const { observeApprovalRefusal } = require('../main/services/approval-audit');
const { recordAudit } = require('../main/services/audit-log');
const {
  subscribeDomainEvents,
  pruneDomainEvents,
  dispatchPendingEvents,
} = require('../main/services/domain-events');
const { setMasterPin } = require('../main/services/master-pin');

const SECRETS = ['hunter2-password', 'Sup3rSecretPass', '482913', 'cloud-api-key-value-123'];
const PERSONAL = [
  'Priya Personal',
  '+919876500001',
  '9876500001',
  'priya@example.com',
  '12 Secret Lane',
  'Allergic to peanuts',
  'Ravi Renamed Customer',
];

function lastLogId(): number {
  return getDatabase().prepare('SELECT COALESCE(MAX(id), 0) AS id FROM audit_log').get().id;
}

function lastOrderAuditId(): number {
  return getDatabase().prepare('SELECT COALESCE(MAX(id), 0) AS id FROM order_audit_log').get().id;
}

function logSince(id: number): any[] {
  return getDatabase().prepare('SELECT * FROM audit_log WHERE id > ? ORDER BY id').all(id);
}

function eventCount(type: string): number {
  return getDatabase()
    .prepare('SELECT COUNT(*) AS n FROM integration_events WHERE type = ?')
    .get(type).n;
}

async function main() {
  console.log('Audit log test');
  console.log('='.repeat(50));
  const db = initTestDb();
  const owner = seedOwnerUser(db);
  const manager = seedManagerUser(db);
  setMasterPin('4321');

  setRefusalObserver(observeApprovalRefusal);
  const app = express();
  app.use(express.json({ limit: '10mb' }));
  app.use(requireAuth);
  app.use(changeContextMiddleware('pos'));
  registerRoutes(app);

  const asOwner = (method: string, url: string) =>
    (request(app) as any)[method](url).set(owner.authHeader);
  const asManager = (method: string, url: string) =>
    (request(app) as any)[method](url).set(manager.authHeader);

  // ── Schema guarantees ─────────────────────────────────────────────────────
  withTxn(() => recordAudit({ action: 'counter.created', entityId: 'seed' }));
  const seeded = lastLogId();
  for (const [label, statement] of [
    ['UPDATE', `UPDATE audit_log SET outcome = 'failure' WHERE id = ${seeded}`],
    ['DELETE', `DELETE FROM audit_log WHERE id = ${seeded}`],
    ['REPLACE', `INSERT OR REPLACE INTO audit_log SELECT * FROM audit_log WHERE id = ${seeded}`],
  ]) {
    let refused = '';
    try {
      db.prepare(statement).run();
    } catch (error: any) {
      refused = error.message;
    }
    assertOrThrow(/append-only/.test(refused), `${label} on audit_log is refused`);
  }

  let outside = '';
  try {
    recordAudit({ action: 'counter.created' });
  } catch (error: any) {
    outside = error.message;
  }
  assertOrThrow(/business transaction/.test(outside), 'recordAudit refuses to run unwrapped');

  // ── Rollback leaves neither an entry nor an event ─────────────────────────
  const beforeRollback = lastLogId();
  const eventsBefore = eventCount('menu.product.created');
  try {
    withTxn(() => {
      recordAudit({ action: 'product.created', entityId: 'ghost', entityName: 'Ghost' });
      throw new Error('rollback');
    });
  } catch {}
  assertEqualOrThrow(lastLogId(), beforeRollback, 'a rolled-back change leaves no audit entry');
  assertEqualOrThrow(
    eventCount('menu.product.created'),
    eventsBefore,
    'a rolled-back change leaves no domain event',
  );

  // ── Dispatch happens after commit and cannot affect the write ─────────────
  const delivered: string[] = [];
  const unsubscribeBroken = subscribeDomainEvents(() => {
    throw new Error('consumer is broken');
  });
  const unsubscribe = subscribeDomainEvents((event: any) => delivered.push(event.type));
  withTxn(() => {
    recordAudit({ action: 'product.created', entityId: 'p-dispatch', entityName: 'Dispatch' });
    assertEqualOrThrow(delivered.length, 0, 'nothing is dispatched inside the transaction');
  });
  await new Promise((resolve) => setImmediate(resolve));
  assertOrThrow(
    delivered.includes('menu.product.created'),
    'the event is delivered after commit even when another consumer throws',
  );
  unsubscribe();
  unsubscribeBroken();

  // ── Exactly one entry per mutation, attributed to the actor ───────────────
  const ids: Record<string, any> = {};
  type Step = {
    name: string;
    action: string | null;
    run: () => Promise<any>;
    keep?: (body: any) => void;
  };
  const steps: Step[] = [
    {
      name: 'create category',
      action: 'category.created',
      run: () => asOwner('post', '/api/categories').send({ name: 'Audit Drinks' }),
      keep: (body) => (ids.category = body.category.id),
    },
    {
      name: 'update category',
      action: 'category.updated',
      run: () =>
        asOwner('put', `/api/categories/${ids.category}`).send({ name: 'Audit Hot Drinks' }),
    },
    {
      name: 'create product',
      action: 'product.created',
      run: () =>
        asOwner('post', '/api/products').send({
          name: 'Audit Latte',
          price: 120,
          category_id: ids.category,
          track_inventory: true,
          stock_quantity: 10,
          low_stock_threshold: 2,
        }),
      keep: (body) => (ids.product = body.product.id),
    },
    {
      name: 'change product price',
      action: 'product.price_changed',
      run: () => asOwner('put', `/api/products/${ids.product}`).send({ price: 140 }),
    },
    {
      name: 'change availability',
      action: 'product.availability_changed',
      run: () => asOwner('put', `/api/products/${ids.product}`).send({ is_active: false }),
    },
    {
      name: 'restore availability',
      action: 'product.availability_changed',
      run: () => asOwner('put', `/api/products/${ids.product}`).send({ is_active: true }),
    },
    {
      name: 'adjust stock',
      action: 'product.stock_adjusted',
      run: () =>
        asOwner('post', `/api/products/${ids.product}/stock`).send({
          action: 'set',
          quantity: 20,
        }),
    },
    {
      name: 'create add-on group',
      action: 'addon_group.created',
      run: () =>
        asOwner('post', '/api/addon-groups').send({
          name: 'Audit Milk',
          max_selection: 1,
          addons: [{ name: 'Oat', price: 20 }],
        }),
      keep: (body) => (ids.group = body.addon_group.id),
    },
    {
      name: 'archive add-on group',
      action: 'addon_group.archived',
      run: () => asOwner('delete', `/api/addon-groups/${ids.group}`),
    },
    {
      name: 'create staff',
      action: 'staff.created',
      run: () =>
        asOwner('post', '/api/staff').send({
          name: 'Audit Cashier',
          email: 'audit.cashier@test.local',
          password: 'hunter2-password',
          role: 'cashier',
          pin: '482913',
        }),
      keep: (body) => (ids.staff = body.staff.id),
    },
    {
      name: 'reset staff password',
      action: 'staff.credentials_changed',
      run: () => asOwner('put', `/api/staff/${ids.staff}`).send({ password: 'Sup3rSecretPass' }),
    },
    {
      name: 'change staff role',
      action: 'staff.role_changed',
      run: () => asOwner('put', `/api/staff/${ids.staff}`).send({ role: 'server' }),
    },
    {
      name: 'deactivate staff',
      action: 'staff.archived',
      run: () => asOwner('post', `/api/staff/${ids.staff}/deactivate`),
    },
    {
      name: 'reactivate staff',
      action: 'staff.restored',
      run: () => asOwner('post', `/api/staff/${ids.staff}/reactivate`),
    },
    {
      name: 'create customer',
      action: 'customer.created',
      run: () =>
        asOwner('post', '/api/customers').send({
          name: 'Priya Personal',
          phone: '+919876500001',
          email: 'priya@example.com',
          address: '12 Secret Lane',
          notes: 'Allergic to peanuts',
        }),
      keep: (body) => (ids.customer = body.customer.id),
    },
    {
      name: 'edit customer',
      action: 'customer.updated',
      run: () =>
        asOwner('put', `/api/customers/${ids.customer}`).send({ name: 'Ravi Renamed Customer' }),
    },
    {
      name: 'change a setting',
      action: 'settings.updated',
      run: () => asOwner('put', '/api/settings/auto_lock_minutes').send({ value: '5' }),
    },
    {
      name: 'save the same setting again',
      action: null,
      run: () => asOwner('put', '/api/settings/auto_lock_minutes').send({ value: '5' }),
    },
    {
      name: 'change charges',
      action: 'charges.updated',
      run: () =>
        asOwner('put', '/api/settings/charges').send({
          charges: [
            {
              id: 'audit-charge',
              name: 'Box',
              type: 'fixed',
              calculation_basis: 'net',
              value: 5,
              order_types: ['takeaway'],
              is_active: true,
            },
          ],
        }),
    },
    {
      name: 'create table',
      action: 'table.created',
      run: () => asOwner('post', '/api/tables').send({ number: 'AUD-1' }),
      keep: (body) => (ids.table = body.table.id),
    },
    {
      name: 'reserve table',
      action: 'table.status_changed',
      run: () => asOwner('patch', `/api/tables/${ids.table}/status`).send({ status: 'reserved' }),
    },
    {
      name: 'archive table',
      action: 'table.archived',
      run: () => asOwner('post', `/api/tables/${ids.table}/deactivate`),
    },
    {
      name: 'restore table',
      action: 'table.restored',
      run: () => asOwner('post', `/api/tables/${ids.table}/reactivate`),
    },
    {
      name: 'create kitchen station',
      action: 'kitchen_station.created',
      run: () => asOwner('post', '/api/kitchen-stations').send({ name: 'Audit Bar' }),
    },
    {
      name: 'create payment method',
      action: 'payment_method.created',
      run: () => asOwner('post', '/api/payment-methods').send({ name: 'Audit Voucher' }),
      keep: (body) => (ids.method = body.payment_method.id),
    },
    {
      name: 'delete payment method',
      action: 'payment_method.deleted',
      run: () => asOwner('delete', `/api/payment-methods/${ids.method}`),
    },
    {
      name: 'create printer',
      action: 'printer.created',
      run: () =>
        asOwner('post', '/api/printers').send({
          name: 'Audit Printer',
          connection_type: 'network',
          ip_address: '192.168.1.55',
        }),
    },
    {
      name: 'create supply',
      action: 'supply.created',
      run: () => asOwner('post', '/api/supplies').send({ name: 'Audit Beans', base_unit: 'g' }),
      keep: (body) => (ids.supply = body.supply.id),
    },
    {
      name: 'receive supply',
      action: 'supply.stock_adjusted',
      run: () =>
        asOwner('post', `/api/supplies/${ids.supply}/movements`).send({
          movement_type: 'receive',
          quantity: 500,
        }),
    },
    {
      name: 'archive supply',
      action: 'supply.archived',
      run: () => asOwner('delete', `/api/supplies/${ids.supply}`),
    },
    {
      name: 'create counter',
      action: 'counter.created',
      run: () => asOwner('post', '/api/counters').send({ name: 'Audit Counter', role: 'combined' }),
    },
    {
      name: 'open shift',
      action: 'cash_session.opened',
      run: () => asOwner('post', '/api/cash-sessions/open').send({ opening_float_cents: 1000 }),
      keep: (body) => (ids.session = body.id),
    },
    {
      name: 'create order',
      action: 'order.created',
      run: () =>
        asOwner('post', '/api/orders').send({
          type: 'takeaway',
          customer_id: ids.customer,
          items: [{ product_id: ids.product, quantity: 1 }],
        }),
      keep: (body) => (ids.order = body.order.id),
    },
    {
      name: 'generate bill',
      action: 'bill.generated',
      run: () => asOwner('post', '/api/bills/generate').send({ order_id: ids.order }),
      keep: (body) => (ids.bill = body.bill),
    },
    {
      name: 'record payment',
      action: 'bill.payment_recorded',
      run: () => {
        // Kitchen delivery is not under test here.
        db.prepare("UPDATE order_items SET status = 'served' WHERE order_id = ?").run(ids.order);
        return asOwner('post', `/api/bills/${ids.bill.id}/payment`).send({
          method: 'cash',
          amount: ids.bill.total,
        });
      },
    },
    {
      name: 'close shift',
      action: 'cash_session.closed',
      run: () =>
        asOwner('post', `/api/cash-sessions/${ids.session}/close`).send({
          counted_cash_cents: 15000,
        }),
    },
    {
      name: 'archive product',
      action: 'product.archived',
      run: () => asOwner('delete', `/api/products/${ids.product}`),
    },
    {
      name: 'archive category',
      action: 'category.archived',
      run: () => asOwner('delete', `/api/categories/${ids.category}`),
    },
  ];

  for (const step of steps) {
    const before = lastLogId();
    const response = await step.run();
    assertOrThrow(
      response.status < 300,
      `${step.name} succeeds (${response.status} ${JSON.stringify(response.body).slice(0, 200)})`,
    );
    step.keep?.(response.body);
    const added = logSince(before);
    if (step.action === null) {
      assertEqualOrThrow(added.length, 0, `${step.name} writes no entry`);
      continue;
    }
    assertEqualOrThrow(
      added.map((row) => row.action).join(','),
      step.action,
      `${step.name} writes exactly one entry`,
    );
    assertEqualOrThrow(added[0].actor_id, owner.userId, `${step.name} is attributed to the actor`);
    assertEqualOrThrow(added[0].actor_name, 'Test Owner', `${step.name} snapshots the name`);
    assertEqualOrThrow(added[0].source, 'pos', `${step.name} records the surface`);
  }

  assertOrThrow(eventCount('order.created') === 1, 'order.created is emitted once');
  assertOrThrow(eventCount('bill.created') >= 1, 'bill.created is emitted');
  assertEqualOrThrow(eventCount('bill.paid'), 1, 'bill.paid is emitted once');
  assertOrThrow(eventCount('menu.product.price_changed') === 1, 'price changes emit an event');
  assertOrThrow(eventCount('inventory.stock_changed') >= 3, 'stock changes emit events');

  // A failed mutation records nothing.
  const beforeFailure = lastLogId();
  const duplicate = await asOwner('post', '/api/tables').send({ number: 'AUD-1' });
  assertEqualOrThrow(duplicate.status, 400, 'a duplicate table is refused');
  assertEqualOrThrow(lastLogId(), beforeFailure, 'a refused change writes no entry');

  // Orders already covered by order_audit_log are not written twice.
  const orderForStatus = await asOwner('post', '/api/orders').send({
    type: 'takeaway',
    items: [],
  });
  void orderForStatus;
  const legacyBefore = lastOrderAuditId();
  const logBefore = lastLogId();
  withTxn(() =>
    recordOrderAudit(db, {
      orderId: ids.order,
      actorUserId: owner.userId,
      action: 'status_changed',
      details: { from: 'pending', to: 'cancelled' },
    }),
  );
  assertEqualOrThrow(lastOrderAuditId(), legacyBefore + 1, 'the legacy writer is unchanged');
  assertEqualOrThrow(lastLogId(), logBefore, 'legacy order actions are not duplicated');
  assertEqualOrThrow(eventCount('order.cancelled'), 1, 'legacy order actions still raise events');

  // ── Sign-ins and refused approvals ────────────────────────────────────────
  let before = lastLogId();
  await request(app)
    .post('/api/auth/login')
    .send({ email: 'owner@test.local', password: 'wrong-password-value' });
  let added = logSince(before);
  assertEqualOrThrow(added.length, 1, 'a failed password sign-in is recorded once');
  assertEqualOrThrow(added[0].outcome, 'failure', 'with a failure outcome');
  assertEqualOrThrow(added[0].category, 'security', 'in the security category');

  before = lastLogId();
  await asOwner('post', '/api/db-tools/master-pin/reset')
    .set('x-master-pin', '0000')
    .send({ pin: '1111', confirm_pin: '1111' });
  assertEqualOrThrow(
    logSince(before)
      .map((row) => row.action)
      .join(','),
    'master_pin.failed',
    'a wrong Master PIN is recorded',
  );

  // ── Redaction scan over everything written by the scripted session ─────────
  const dump = JSON.stringify([
    db.prepare('SELECT * FROM audit_log').all(),
    db.prepare('SELECT data_json FROM integration_events').all(),
  ]);
  for (const secret of [...SECRETS, 'wrong-password-value', '"4321"']) {
    assertOrThrow(!dump.includes(secret), `secret ${secret} never appears`);
  }
  for (const value of PERSONAL) {
    assertOrThrow(
      !dump.toLowerCase().includes(value.toLowerCase()),
      `customer data "${value}" never appears`,
    );
  }
  assertOrThrow(!/\$2[aby]\$/.test(dump), 'no password hash appears');

  // ── Unified read API ──────────────────────────────────────────────────────
  withTxn(() =>
    recordAuthAudit(db, {
      userId: manager.userId,
      eventType: 'pin_login',
      outcome: 'failure',
      ipAddress: '192.168.1.9',
    }),
  );
  db.prepare(
    `INSERT INTO authorization_audit_log (batch_id, actor_user_id, target_type, target_id, permission_id, previous_effect, next_effect, created_at)
     VALUES ('b1', ?, 'role', 'cashier', 'reports.view', NULL, 'allow', ?)`,
  ).run(owner.userId, now());
  db.prepare(
    `INSERT INTO tax_config_audit (action, pack_id, actor_user_id, details_json, created_at)
     VALUES ('activate', 'pack-1', ?, '{"version":"1"}', ?)`,
  ).run(owner.userId, now());

  const total =
    db.prepare('SELECT COUNT(*) AS n FROM audit_log').get().n +
    db.prepare('SELECT COUNT(*) AS n FROM order_audit_log').get().n +
    db.prepare('SELECT COUNT(*) AS n FROM auth_audit_log').get().n +
    db.prepare('SELECT COUNT(*) AS n FROM authorization_audit_log').get().n +
    db.prepare('SELECT COUNT(*) AS n FROM tax_config_audit').get().n;

  async function pageThrough(query: string, limit: number, between?: () => void) {
    const entries: any[] = [];
    let cursor = '';
    do {
      const response = await asOwner(
        'get',
        `/api/audit?limit=${limit}${query}${cursor ? `&cursor=${cursor}` : ''}`,
      );
      assertEqualOrThrow(response.status, 200, `page of ${query || 'everything'} loads`);
      entries.push(...response.body.entries);
      cursor = response.body.next_cursor;
      between?.();
    } while (cursor);
    return entries;
  }

  const everything = await pageThrough('', 200);
  assertEqualOrThrow(everything.length, total, 'the unified view contains all five sources');
  assertEqualOrThrow(
    new Set(everything.map((entry) => entry.id)).size,
    total,
    'namespaced ids are unique',
  );

  // Concurrent writes only ever add newer rows: no duplicates, no gaps.
  const paged = await pageThrough('', 7, () =>
    withTxn(() => recordAudit({ action: 'counter.updated', entityId: 'concurrent' })),
  );
  const pagedIds = new Set(paged.map((entry) => entry.id));
  assertEqualOrThrow(pagedIds.size, paged.length, 'paging under writes yields no duplicates');
  for (const entry of everything) {
    assertOrThrow(pagedIds.has(entry.id), `paging under writes does not skip ${entry.id}`);
  }
  const ascending = await pageThrough('&order=oldest', 9);
  assertEqualOrThrow(
    new Set(ascending.map((entry) => entry.id)).size,
    ascending.length,
    'oldest-first paging yields no duplicates',
  );
  assertEqualOrThrow(
    ascending.map((entry) => entry.id).join(','),
    (await pageThrough('', 200))
      .map((entry) => entry.id)
      .reverse()
      .join(','),
    'oldest-first is the exact mirror of newest-first',
  );

  const all = await pageThrough('', 200);
  const filterCases: [string, (entry: any) => boolean][] = [
    ['&category=catalog', (e) => e.category === 'catalog'],
    ['&category=security', (e) => e.category === 'security'],
    ['&category=catalog,staff', (e) => ['catalog', 'staff'].includes(e.category)],
    ['&action=order.status_changed', (e) => e.action === 'order.status_changed'],
    ['&severity=critical', (e) => e.severity === 'critical'],
    ['&outcome=failure', (e) => e.outcome === 'failure'],
    [
      '&category=security&outcome=failure&severity=critical',
      (e) => e.category === 'security' && e.outcome === 'failure' && e.severity === 'critical',
    ],
    [`&actor=${manager.userId}`, (e) => e.actor.id === manager.userId],
    ['&actor=system', (e) => e.actor.type === 'system'],
    ['&role=manager', (e) => e.actor.role === 'manager'],
    ['&source=pos', (e) => e.source === 'pos'],
    ['&terminal=192.168.1.9', (e) => e.terminal === '192.168.1.9'],
    ['&entity_type=table', (e) => e.entity.type === 'table'],
    [
      `&entity_type=product&entity_id=${ids.product}`,
      (e) => ['product', 'recipe'].includes(e.entity.type) && e.entity.id === ids.product,
    ],
    [
      '&amount_min=100&amount_max=200',
      (e) => e.amount !== null && e.amount >= 100 && e.amount <= 200,
    ],
  ];
  for (const [query, predicate] of filterCases) {
    const got = (await pageThrough(query, 200)).map((entry) => entry.id).sort();
    const want = all
      .filter(predicate)
      .map((entry) => entry.id)
      .sort();
    assertOrThrow(want.length > 0, `filter ${query} has something to match`);
    assertEqualOrThrow(got.join(','), want.join(','), `filter ${query} combines correctly`);
  }

  const orderHistory = await pageThrough(`&entity_type=order&entity_id=${ids.order}`, 200);
  assertOrThrow(
    orderHistory.some((e) => e.id.startsWith('order:')) &&
      orderHistory.some((e) => e.action === 'order.created') &&
      orderHistory.some((e) => e.action === 'bill.payment_recorded'),
    'order history joins legacy entries, creation and payments',
  );

  for (const [term, label] of [
    ['audit latte', 'a product name'],
    ['la', 'a two-character term'],
    ['status_changed', 'an action'],
  ]) {
    const found = await pageThrough(`&q=${encodeURIComponent(term)}`, 200);
    assertOrThrow(found.length > 0, `search finds ${label}`);
  }
  assertEqualOrThrow(
    (await pageThrough('&q=zzzz-no-such-thing', 50)).length,
    0,
    'search returns nothing for an absent term',
  );
  assertEqualOrThrow(
    (await pageThrough(`&q=${encodeURIComponent('"; DROP TABLE audit_log; --')}`, 50)).length,
    0,
    'search treats quotes as text',
  );

  const legacy = all.find((entry) => entry.id.startsWith('auth:'));
  assertEqualOrThrow(legacy.action, 'auth.pin_login', 'legacy sign-ins keep their meaning');
  assertEqualOrThrow(legacy.terminal, '192.168.1.9', 'with their address');
  const single = await asOwner('get', `/api/audit/${legacy.id}`);
  assertEqualOrThrow(single.body.entry.id, legacy.id, 'a legacy entry opens by id');

  const today = await asOwner('get', '/api/audit?preset=today&limit=1');
  assertEqualOrThrow(today.body.entries.length, 1, 'the today preset resolves');
  const shift = await asOwner('get', '/api/audit?preset=shift');
  assertEqualOrThrow(shift.body.code, 'no_open_shift', 'the shift preset needs an open shift');
  const future = await asOwner('get', '/api/audit?preset=custom&from=2999-01-01');
  assertEqualOrThrow(future.body.entries.length, 0, 'a future range is empty');
  for (const bad of ['category=nope', 'cursor=nonsense', 'time_from=25:00', 'amount_min=abc']) {
    const response = await asOwner('get', `/api/audit?${bad}`);
    assertEqualOrThrow(response.status, 400, `${bad} is rejected`);
  }
  const timed = await asOwner('get', '/api/audit?time_from=00:00&time_to=23:59&limit=200');
  assertOrThrow(timed.body.entries.length > 0, 'time-of-day filter evaluates');

  const facets = await asOwner('get', '/api/audit/facets');
  assertEqualOrThrow(
    facets.body.categories.catalog,
    (await pageThrough('&category=catalog', 200)).length,
    'facet counts match the filtered list',
  );

  // ── Security category gating and permissions ──────────────────────────────
  const managerPage = await asManager('get', '/api/audit?limit=200');
  assertEqualOrThrow(managerPage.status, 200, 'a manager reads the audit log');
  assertEqualOrThrow(managerPage.body.can_view_security, false, 'without security access');
  assertOrThrow(
    !managerPage.body.entries.some((e: any) => e.category === 'security'),
    'security entries are hidden',
  );
  assertEqualOrThrow(
    (await asManager('get', '/api/audit?category=security')).body.entries.length,
    0,
    'asking for the security category returns nothing',
  );
  assertEqualOrThrow(
    (await asManager('get', `/api/audit/${legacy.id}`)).status,
    404,
    'a security entry cannot be opened by id',
  );
  assertOrThrow(
    !(await asManager('get', '/api/audit/facets')).body.categories.security,
    'facets do not count security entries',
  );
  assertEqualOrThrow(
    (await asManager('get', '/api/audit/export')).status,
    403,
    'a manager cannot export',
  );
  assertEqualOrThrow((await request(app).get('/api/audit')).status, 401, 'anonymous is refused');
  for (const method of ['put', 'patch', 'delete']) {
    const response = await asOwner(method, `/api/audit/log:${seeded}`);
    assertEqualOrThrow(response.status, 404, `there is no ${method} route`);
  }

  // ── Export ────────────────────────────────────────────────────────────────
  withTxn(() =>
    recordAudit({ action: 'counter.updated', entityId: 'x', entityName: '=HYPERLINK("bad")' }),
  );
  before = lastLogId();
  const csv = await asOwner('get', '/api/audit/export?format=csv');
  assertEqualOrThrow(csv.status, 200, 'CSV export succeeds');
  assertOrThrow(csv.text.includes('Time (Asia/Kolkata)'), 'the header states the timezone');
  assertOrThrow(csv.text.includes("'=HYPERLINK"), 'spreadsheet formulas are neutralised');
  assertEqualOrThrow(
    logSince(before)
      .map((row) => row.action)
      .join(','),
    'audit.exported',
    'exporting is audited',
  );
  const xlsx = await asOwner('get', '/api/audit/export?format=xlsx')
    .buffer(true)
    .parse((res: any, done: any) => {
      const chunks: Buffer[] = [];
      res.on('data', (chunk: Buffer) => chunks.push(chunk));
      res.on('end', () => done(null, Buffer.concat(chunks)));
    });
  assertEqualOrThrow(xlsx.body.subarray(0, 2).toString(), 'PK', 'XLSX export is a workbook');

  // ── Archive then prune ────────────────────────────────────────────────────
  db.prepare(
    `INSERT INTO audit_log (occurred_at, actor_type, category, action, entity_type, severity, outcome, source, search_text)
     VALUES ('2000-01-01 00:00:00', 'system', 'system', 'backup.created', 'backup', 'info', 'success', 'system', 'ancient entry')`,
  ).run();
  assertEqualOrThrow(
    (await asManager('post', '/api/audit/prune').send({ older_than_months: 12 })).status,
    403,
    'only the owner may prune',
  );
  assertEqualOrThrow(
    (await asOwner('post', '/api/audit/prune').send({ older_than_months: 12 })).status,
    403,
    'pruning requires the Master PIN',
  );
  const kept = db.prepare("SELECT COUNT(*) AS n FROM audit_log WHERE occurred_at > '2001'").get().n;
  const pruned = await asOwner('post', '/api/audit/prune')
    .set('x-master-pin', '4321')
    .send({ older_than_months: 12 });
  assertEqualOrThrow(pruned.body.pruned, 1, 'only the old entry is pruned');
  assertOrThrow(
    fs.readFileSync(pruned.body.archivePath, 'utf8').includes('2000-01-01 00:00:00'),
    'the archive holds the pruned entry',
  );
  assertOrThrow(
    db.prepare("SELECT COUNT(*) AS n FROM audit_log WHERE occurred_at > '2001'").get().n > kept,
    'recent entries stay and the prune is audited',
  );
  assertEqualOrThrow(
    db.prepare('SELECT COUNT(*) AS n FROM audit_prune_window').get().n,
    0,
    'the maintenance window is closed again',
  );
  assertEqualOrThrow(
    (await pageThrough('&q=ancient%20entry', 50)).length,
    0,
    'the search index forgets pruned rows',
  );

  // ── Event retention ───────────────────────────────────────────────────────
  dispatchPendingEvents();
  pruneDomainEvents(getDatabase(), { maxRows: 5 });
  assertEqualOrThrow(
    db.prepare('SELECT COUNT(*) AS n FROM integration_events').get().n,
    5,
    'the event table is capped',
  );

  console.log('\nAudit log test passed');
}

main()
  .then(() => process.exit(0))
  .catch((error) => {
    console.error(error);
    process.exit(1);
  });
