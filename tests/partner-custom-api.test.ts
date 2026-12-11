/**
 * Custom API partner: inbound orders and delivery updates through the Integration API (key auth,
 * idempotency, strict input) and signed outbound webhooks (signature, replay window, retry queue,
 * no secrets in the database).
 *
 * Usage: node tests/run-electron-node-test.cjs tests/partner-custom-api.test.ts
 */
const Module = require('module');
const originalLoad = Module._load;
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'flo-custom-api-'));
const electronApp = { isPackaged: false, getPath: () => userData, getVersion: () => 'test' };
Module._load = function (request: string, parent: unknown, isMain: boolean) {
  if (request === 'electron')
    return {
      app: electronApp,
      safeStorage: {
        isEncryptionAvailable: () => true,
        encryptString: (value: string) => Buffer.from(value, 'utf8').reverse(),
        decryptString: (value: Buffer) => Buffer.from(value).reverse().toString('utf8'),
      },
    };
  return originalLoad.apply(this, [request, parent, isMain]);
};
process.env.NODE_ENV = 'test';
process.env.PORT = String(20_000 + Math.floor(Math.random() * 20_000));
delete process.env.JWT_SECRET;
process.env.FLO_E2E_DB_PATH = path.join(userData, 'flo.db');
delete process.env.FLO_E2E_SKIP_OPTIONAL_NETWORK;
delete process.env.FLO_MATRIX_OFFLINE;

const { seedOwnerUser, assertOrThrow, assertEqualOrThrow } = require('./helpers/test-setup');
const db_ = require('../main/db');
const { startServer, stopServer } = require('../main/server');
const { getServerPort } = require('../main/server-state');
const hub = require('../main/services/partners/connections');
const dispatch = require('../main/services/partners/dispatch');
const queue = require('../main/services/partners/push-queue');
const custom = require('../main/services/partners/custom-api');
const { signWebhook } = require('../main/services/integrations/webhooks');
const { INTEGRATION_ROUTES } = require('../main/routes/integration-api');

const SECRET = 'whsec-custom-api-test-secret-0001';
let base = '';
let sequence = 0;
const nextKey = () => `custom-${(sequence += 1)}`;

async function call(
  method: string,
  url: string,
  options: { token?: string; body?: unknown; idempotency?: string } = {},
) {
  const response = await fetch(`${base}${url}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(options.token ? { Authorization: `Bearer ${options.token}` } : {}),
      ...(options.idempotency ? { 'Idempotency-Key': options.idempotency } : {}),
    },
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
  });
  const text = await response.text();
  let body: any = text;
  try {
    body = JSON.parse(text);
  } catch {
    // Not JSON.
  }
  return { status: response.status, body, headers: response.headers };
}

const expectStatus = (r: { status: number; body: unknown }, status: number, label: string) =>
  assertEqualOrThrow(r.status, status, `${label}: ${JSON.stringify(r.body)}`);

type Received = { headers: Record<string, string>; body: string };

function signatureRules() {
  const body = '{"type":"delivery.requested"}';
  const t = 1_700_000_000;
  const signature = signWebhook(SECRET, t, body);
  const check = (over: Record<string, unknown> = {}) =>
    custom.verifyWebhookSignature({
      secret: SECRET,
      rawBody: body,
      timestamp: String(t),
      signature,
      nowSeconds: t + 10,
      ...over,
    });
  assertEqualOrThrow(check().ok, true, 'a good signature verifies');
  assertEqualOrThrow(
    check({ secret: 'another-secret-entirely' }).reason,
    'bad_signature',
    'a wrong secret fails',
  );
  assertEqualOrThrow(
    check({ rawBody: body.replace('requested', 'cancelled') }).reason,
    'bad_signature',
    'a tampered body fails',
  );
  assertEqualOrThrow(
    check({ timestamp: String(t + 1) }).reason,
    'bad_signature',
    'a changed timestamp fails',
  );
  assertEqualOrThrow(check({ signature: undefined }).reason, 'bad_signature', 'missing signature');
  assertEqualOrThrow(check({ signature: 'v1=short' }).reason, 'bad_signature', 'short signature');
  assertEqualOrThrow(
    check({ nowSeconds: t + custom.SIGNATURE_TOLERANCE_SECONDS + 1 }).reason,
    'stale_timestamp',
    'a replay after the window is refused',
  );
  assertEqualOrThrow(
    check({ nowSeconds: t - custom.SIGNATURE_TOLERANCE_SECONDS - 1 }).reason,
    'stale_timestamp',
    'a timestamp from the future is refused',
  );
}

async function main() {
  signatureRules();
  db_.initDatabase();
  const db = db_.getDatabase();
  await startServer();
  base = `http://127.0.0.1:${getServerPort()}`;
  const owner = seedOwnerUser(db);
  db_.upsertSettings({
    country: 'US',
    currency: 'USD',
    timezone: 'America/New_York',
    business_name: 'Custom Cafe',
    service_model: 'qsr',
    onboarding_completed: 'true',
    integrations_api_enabled: '1',
  });
  const past = '2026-01-01 00:00:00';
  db.prepare(
    `INSERT INTO categories (id, name, created_at, updated_at) VALUES ('c1', 'Coffee', ?, ?)`,
  ).run(past, past);
  db.prepare(
    `INSERT INTO products (id, name, price, category_id, requires_kitchen, track_inventory,
       stock_quantity, is_active, created_at, updated_at) VALUES ('p1', 'Latte', 4.5, 'c1', 1, 0, 0, 1, ?, ?)`,
  ).run(past, past);

  // The owner's receiver
  const received: Received[] = [];
  let answer = 200;
  const receiver = http.createServer((req: any, res: any) => {
    let body = '';
    req.on('data', (c: Buffer) => (body += c));
    req.on('end', () => {
      received.push({ headers: req.headers, body });
      res.writeHead(answer);
      res.end('ok');
    });
  });
  await new Promise<void>((resolve) => receiver.listen(0, '127.0.0.1', resolve));
  const hook = `http://127.0.0.1:${(receiver.address() as any).port}/hook`;

  // Keys: the same auth model as the Integration API
  const keyed = async (label: string, scopes: string[]) => {
    const r = await call('POST', '/api/integrations/keys', {
      token: owner.token,
      body: { label, external_system: 'erp', scopes },
    });
    expectStatus(r, 201, `create ${label}`);
    return r.body.secret as string;
  };
  const writer = await keyed('ERP', ['orders:write']);
  const reader = await keyed('Reader', ['orders:read']);
  const api = (url: string, body: unknown, key = writer, idem: string | null = nextKey()) =>
    call('POST', `/api/integrations/v1${url}`, {
      token: key,
      body,
      idempotency: idem ?? undefined,
    });

  assertOrThrow(
    INTEGRATION_ROUTES.some((r: any) => r.path === '/partners/custom-api/orders'),
    'the order route is part of the published API',
  );

  // Setup: credentials live in the encrypted file, never the database
  let refused: any = null;
  try {
    await hub.connectPartner(db, 'custom_api', { credentials: { webhook_url: hook } });
  } catch (e) {
    refused = e;
  }
  assertEqualOrThrow(refused?.statusCode, 400, 'the signing secret is required');
  try {
    await hub.connectPartner(db, 'custom_api', {
      credentials: { webhook_url: hook, webhook_secret: 'too-short' },
    });
    refused = null;
  } catch (e) {
    refused = e;
  }
  assertEqualOrThrow(refused?.statusCode, 400, 'a short secret fails the connection test');
  await hub.connectPartner(db, 'custom_api', {
    credentials: { webhook_url: hook, webhook_secret: SECRET },
  });
  assertOrThrow(
    !JSON.stringify(db.prepare('SELECT * FROM partner_connections').all()).includes(SECRET),
    'no secret in partner_connections',
  );
  let order = await api('/partners/custom-api/orders', { external_order_id: 'E-0' }, writer);
  expectStatus(order, 400, 'invalid body before the partner is enabled');

  const inboundBody = (id: string, itemId = 'sku-latte') => ({
    external_order_id: id,
    order_type: 'delivery',
    customer: { name: 'Ada', phone: '+14155550100' },
    payment: 'cod',
    pickup_code: '4821',
    items: [{ external_id: itemId, name: 'Latte', quantity: 2 }],
  });
  order = await api('/partners/custom-api/orders', inboundBody('E-1'));
  expectStatus(order, 409, 'refused until capabilities are on');
  assertEqualOrThrow(order.body.error.code, 'not_enabled', 'with a stable code');
  hub.setPartnerCapabilities(db, 'custom_api', {
    inboundOrders: true,
    outboundDispatch: true,
    tracking: true,
    cancel: true,
  });
  db.prepare(
    `INSERT INTO partner_menu_mappings (id, provider, kind, external_id, product_id, created_at)
     VALUES ('m1', 'custom_api', 'item', 'sku-latte', 'p1', ?)`,
  ).run(past);

  // Inbound orders: auth, scope, strict input, idempotency
  const url = '/api/integrations/v1/partners/custom-api/orders';
  expectStatus(
    await call('POST', url, { body: inboundBody('E-1'), idempotency: nextKey() }),
    401,
    'no key',
  );
  expectStatus(await api('/partners/custom-api/orders', inboundBody('E-1'), reader), 403, 'scope');
  expectStatus(
    await api('/partners/custom-api/orders', inboundBody('E-1'), writer, null),
    400,
    'an Idempotency-Key is required',
  );
  expectStatus(
    await api('/partners/custom-api/orders', { ...inboundBody('E-1'), extra: 1 }),
    400,
    'unknown fields are refused',
  );
  expectStatus(
    await api('/partners/custom-api/orders', {
      ...inboundBody('E-1'),
      items: [{ external_id: 'x', name: 'x', quantity: 0 }],
    }),
    400,
    'a zero quantity is refused',
  );
  const key1 = nextKey();
  const first = await api('/partners/custom-api/orders', inboundBody('E-1'), writer, key1);
  expectStatus(first, 201, 'order received');
  assertEqualOrThrow(first.body.state, 'received', 'in the channel inbox');
  assertEqualOrThrow(first.body.duplicate, false, 'first time');
  const replay = await api('/partners/custom-api/orders', inboundBody('E-1'), writer, key1);
  expectStatus(replay, 201, 'replayed key');
  assertEqualOrThrow(replay.headers.get('idempotent-replayed'), 'true', 'flagged as a replay');
  const again = await api('/partners/custom-api/orders', inboundBody('E-1'));
  assertEqualOrThrow(again.body.duplicate, true, 'the same external order is a duplicate');
  assertEqualOrThrow(
    db.prepare("SELECT COUNT(*) n FROM channel_orders WHERE source = 'partner:custom_api'").get().n,
    1,
    'one order in the inbox',
  );
  const held = await api('/partners/custom-api/orders', inboundBody('E-2', 'sku-unknown'));
  expectStatus(held, 201, 'unmapped order is held');
  assertEqualOrThrow(held.body.state, 'needs_mapping', 'never guessed');

  // Outbound: dispatch sends a signed delivery.requested
  const created = await call('POST', '/api/orders', {
    token: owner.token,
    body: {
      type: 'delivery',
      delivery_address: '12 Market Street',
      items: [{ product_id: 'p1', quantity: 1 }],
    },
  });
  expectStatus(created, 201, 'delivery order');
  const job = await dispatch.dispatchDelivery(db, created.body.order.id, 'custom_api');
  assertEqualOrThrow(job.status, 'requested', 'rider requested');
  assertEqualOrThrow(job.external_id, job.id, 'the job id is the id your system sees');
  assertEqualOrThrow(received.length, 1, 'one webhook sent');
  const sent = received[0];
  const event = JSON.parse(sent.body);
  assertEqualOrThrow(event.type, 'delivery.requested', 'event type');
  assertEqualOrThrow(event.data.job_id, job.id, 'job id in the body');
  assertEqualOrThrow(event.data.dropoff_address, '12 Market Street', 'address in the body');
  assertEqualOrThrow(sent.headers['x-flo-event'], 'delivery.requested', 'event header');
  assertEqualOrThrow(
    custom.verifyWebhookSignature({
      secret: SECRET,
      rawBody: sent.body,
      timestamp: sent.headers['x-flo-timestamp'],
      signature: sent.headers['x-flo-signature'],
    }).ok,
    true,
    'the owner can verify the signature over the raw body',
  );
  assertEqualOrThrow(
    custom.verifyWebhookSignature({
      secret: 'wrong-secret-wrong-secret',
      rawBody: sent.body,
      timestamp: sent.headers['x-flo-timestamp'],
      signature: sent.headers['x-flo-signature'],
    }).reason,
    'bad_signature',
    'a wrong secret does not verify',
  );
  assertEqualOrThrow(
    custom.verifyWebhookSignature({
      secret: SECRET,
      rawBody: sent.body,
      timestamp: sent.headers['x-flo-timestamp'],
      signature: sent.headers['x-flo-signature'],
      nowSeconds: Number(sent.headers['x-flo-timestamp']) + 3600,
    }).reason,
    'stale_timestamp',
    'replaying the captured request later is refused',
  );

  // Inbound delivery updates: idempotent per event id, never backwards
  const updates = `/partners/custom-api/deliveries/${job.id}/updates`;
  expectStatus(await api(updates, { event_id: 'e1', status: 'requested' }), 400, 'bad status');
  expectStatus(await api(updates, { event_id: 'e1' }), 400, 'status required');
  expectStatus(await api(updates, { status: 'assigned' }), 400, 'event_id required');
  expectStatus(
    await api('/partners/custom-api/deliveries/nope/updates', {
      event_id: 'e1',
      status: 'assigned',
    }),
    404,
    'unknown job',
  );
  expectStatus(
    await api(updates, { event_id: 'e1', status: 'assigned' }, reader),
    403,
    'update needs the write scope',
  );
  const assigned = await api(updates, {
    event_id: 'e1',
    status: 'assigned',
    rider_name: 'Sam',
    rider_phone: '+14155550111',
    tracking_url: 'https://track.example.com/1',
    eta_minutes: 12,
  });
  expectStatus(assigned, 200, 'assigned');
  assertEqualOrThrow(assigned.body.applied, true, 'applied');
  assertEqualOrThrow(assigned.body.delivery.rider_name, 'Sam', 'rider recorded');
  const dupEvent = await api(updates, { event_id: 'e1', status: 'assigned' });
  assertEqualOrThrow(dupEvent.body.applied, false, 'the same event id is applied once');
  const delivered = await api(updates, { event_id: 'e2', status: 'delivered', proof_code: '99' });
  assertEqualOrThrow(delivered.body.delivery.status, 'delivered', 'delivered');
  const late = await api(updates, { event_id: 'e3', status: 'picked_up' });
  assertEqualOrThrow(late.body.applied, false, 'a late event cannot move a finished job back');
  assertEqualOrThrow(
    db.prepare('SELECT status FROM delivery_jobs WHERE id = ?').get(job.id).status,
    'delivered',
    'still delivered',
  );
  assertEqualOrThrow(
    db.prepare('SELECT COUNT(*) n FROM delivery_job_events WHERE job_id = ?').get(job.id).n,
    4,
    'the dispatch event and each distinct update are recorded once',
  );

  // Retry: a down receiver queues the signed cancel; a later attempt re-signs and delivers
  const second = await call('POST', '/api/orders', {
    token: owner.token,
    body: {
      type: 'delivery',
      delivery_address: '9 Elm Road',
      items: [{ product_id: 'p1', quantity: 1 }],
    },
  });
  const job2 = await dispatch.dispatchDelivery(db, second.body.order.id, 'custom_api');
  const before = received.length;
  answer = 500;
  const cancelled = await dispatch.cancelDelivery(db, job2.id);
  assertEqualOrThrow(cancelled.status, 'cancelled', 'the POS cancels even when the owner is down');
  assertEqualOrThrow(received.length, before + 1, 'one attempt was made');
  const rows = db.prepare('SELECT * FROM partner_push_queue').all();
  assertEqualOrThrow(rows.length, 1, 'the failed webhook is queued');
  assertEqualOrThrow(rows[0].kind, 'webhook', 'as a webhook entry');
  assertOrThrow(
    !JSON.stringify(rows).includes(SECRET) &&
      !JSON.stringify(db.prepare('SELECT * FROM partner_connections').all()).includes(SECRET),
    'the queue and the database never hold the secret',
  );
  assertOrThrow(
    !fs.readFileSync(path.join(userData, 'partner-credentials.enc'), 'utf8').includes(SECRET),
    'the credentials file does not hold the secret in plain text',
  );
  const firstAttempt = received[received.length - 1];
  assertEqualOrThrow(JSON.parse(firstAttempt.body).type, 'delivery.cancelled', 'cancel event');

  // Not due yet: backoff holds it back
  assertEqualOrThrow(await queue.processPartnerPushQueue(db), 0, 'nothing is due immediately');
  answer = 200;
  db.prepare('UPDATE partner_push_queue SET next_attempt_at = 0').run();
  await new Promise((r) => setTimeout(r, 1100));
  assertEqualOrThrow(await queue.processPartnerPushQueue(db), 1, 'the retry delivers');
  assertEqualOrThrow(db.prepare('SELECT COUNT(*) n FROM partner_push_queue').get().n, 0, 'drained');
  const retry = received[received.length - 1];
  assertEqualOrThrow(retry.body, firstAttempt.body, 'the same event body is retried');
  assertOrThrow(
    retry.headers['x-flo-timestamp'] !== firstAttempt.headers['x-flo-timestamp'],
    'each attempt is signed with a fresh timestamp',
  );
  assertEqualOrThrow(
    custom.verifyWebhookSignature({
      secret: SECRET,
      rawBody: retry.body,
      timestamp: retry.headers['x-flo-timestamp'],
      signature: retry.headers['x-flo-signature'],
    }).ok,
    true,
    'the retry verifies',
  );

  // A missing or invalid destination fails the dispatch visibly instead of queueing forever
  hub.disconnectPartner(db, 'custom_api');
  const third = await call('POST', '/api/orders', {
    token: owner.token,
    body: {
      type: 'delivery',
      delivery_address: '1 Oak Lane',
      items: [{ product_id: 'p1', quantity: 1 }],
    },
  });
  let blocked: any = null;
  try {
    await dispatch.dispatchDelivery(db, third.body.order.id, 'custom_api');
  } catch (e) {
    blocked = e;
  }
  assertEqualOrThrow(blocked?.statusCode, 409, 'a disconnected partner cannot dispatch');
  receiver.close();
}

main()
  .then(() => {
    console.log('partner-custom-api: ok');
  })
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await stopServer?.();
    db_.closeDatabase?.();
    process.exit(process.exitCode ?? 0);
  });
