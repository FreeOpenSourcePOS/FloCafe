/** A throwaway store with a small menu and the API on, for the channel inbox tests. */
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

const Module = require('module');
const originalLoad = Module._load;
const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'flo-inbox-'));
Module._load = function (request: string, parent: unknown, isMain: boolean) {
  if (request === 'electron')
    return {
      app: {
        isPackaged: true,
        getPath: () => userData,
        getVersion: () => 'test',
      },
      safeStorage: {
        isEncryptionAvailable: () => true,
        encryptString: (value: string) => Buffer.from(value, 'utf8'),
        decryptString: (value: Buffer) => value.toString('utf8'),
      },
    };
  return originalLoad.apply(this, [request, parent, isMain]);
};
process.env.NODE_ENV = 'test';
process.env.PORT = String(20_000 + Math.floor(Math.random() * 20_000));
delete process.env.JWT_SECRET;
process.env.FLO_E2E_DB_PATH = path.join(userData, 'flo.db');

const { seedOwnerUser, seedManagerUser } = require('./test-setup');
const db_ = require('../../main/db');
const { startServer } = require('../../main/server');
const { getServerPort } = require('../../main/server-state');

export const past = '2026-01-01 00:00:00';
export const db = () => db_.getDatabase();
export const all = (sql: string, ...params: unknown[]): any[] =>
  db()
    .prepare(sql)
    .all(...params);
export const one = (sql: string, ...params: unknown[]): any => all(sql, ...params)[0];
export const run = (sql: string, ...params: unknown[]) =>
  db()
    .prepare(sql)
    .run(...params);
export const count = (table: string, where = '1', ...params: unknown[]): number =>
  one(`SELECT COUNT(*) AS n FROM ${table} WHERE ${where}`, ...params).n;

function seedMenu() {
  run(
    `INSERT INTO categories (id, name, created_at, updated_at) VALUES ('c1', 'Coffee', ?, ?)`,
    past,
    past,
  );
  for (const [id, name, price, active] of [
    ['p1', 'Latte', 4.5, 1],
    ['p2', 'Muffin', 3, 1],
    ['p3', 'Off menu', 2, 0],
    ['p4', 'Sized tea', 2.5, 1],
  ] as const) {
    run(
      `INSERT INTO products (id, name, price, category_id, requires_kitchen, track_inventory,
                             stock_quantity, is_active, created_at, updated_at)
       VALUES (?, ?, ?, 'c1', 1, 0, 0, ?, ?, ?)`,
      id,
      name,
      price,
      active,
      past,
      past,
    );
  }
  for (const [id, name, price, online] of [
    ['v1', 'Small', 2.5, 4],
    ['v2', 'Large', 3.5, null],
  ] as const) {
    run(
      `INSERT INTO product_variants (id, product_id, name, price, online_price, track_inventory,
                                     stock_quantity, recipe_multiplier, is_active, created_at,
                                     updated_at)
       VALUES (?, 'p4', ?, ?, ?, 0, 0, 1, 1, ?, ?)`,
      id,
      name,
      price,
      online,
      past,
      past,
    );
  }
  run(
    `INSERT INTO addon_groups (id, name, min_selection, max_selection, is_active, created_at,
                               updated_at) VALUES ('g1', 'Extras', 0, 3, 1, ?, ?)`,
    past,
    past,
  );
  run(
    `INSERT INTO addons (id, addon_group_id, name, price, is_active, created_at, updated_at)
     VALUES ('a1', 'g1', 'Oat milk', 0.5, 1, ?, ?)`,
    past,
    past,
  );
  run(`INSERT INTO addon_group_product (product_id, addon_group_id) VALUES ('p1', 'g1')`);
  run(`INSERT INTO tables (id, number) VALUES ('t1', 'T1'), ('t2', 'T2'), ('t3', 'T3')`);
}

/** `prefix` names the keys and idempotency keys; recorded replies carry both. */
export async function openInbox(prefix: string, businessName: string) {
  db_.initDatabase();
  await startServer();
  const base = `http://127.0.0.1:${getServerPort()}`;
  const owner = seedOwnerUser(db());
  const manager = seedManagerUser(db());
  db_.upsertSettings({
    country: 'US',
    currency: 'USD',
    timezone: 'America/New_York',
    business_name: businessName,
    service_model: 'qsr',
    onboarding_completed: 'true',
  });
  seedMenu();

  let sequence = 0;
  const nextKey = () => `${prefix}-${(sequence += 1)}`;
  async function call(
    method: string,
    url: string,
    token: string,
    body?: unknown,
    idempotency?: string,
  ) {
    const response = await fetch(`${base}${url}`, {
      method,
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
        ...(idempotency ? { 'Idempotency-Key': idempotency } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await response.text();
    let parsed: any = text;
    try {
      parsed = JSON.parse(text);
    } catch {
      // A route that does not exist answers in HTML.
    }
    const replayed = response.headers.get('idempotent-replayed');
    return { status: response.status, body: parsed, replayed };
  }
  const staff = async (method: string, url: string, body?: unknown, token = manager.token) => {
    const reply = await call(method, url, token, body);
    assert.equal(reply.status, 200, `${url}: ${JSON.stringify(reply.body)}`);
    return reply.body;
  };
  const accept = async (id: string) =>
    (await staff('POST', `/api/channel-orders/${id}/accept`, {})).order;
  const createKey = async (system: string, scopes: string[]) => {
    const created = await call('POST', '/api/integrations/keys', owner.token, {
      label: nextKey(),
      external_system: system,
      scopes,
    });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    return {
      id: created.body.key.id as string,
      secret: created.body.secret as string,
    };
  };
  const enabled = await call('PUT', '/api/integrations/settings', owner.token, {
    api_enabled: true,
  });
  assert.equal(enabled.status, 200, JSON.stringify(enabled.body));
  return { owner, manager, nextKey, call, staff, accept, createKey };
}
