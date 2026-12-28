/**
 * Item note mode: the setting's default, validation, read access and audit, plus the shared
 * helper that decides where staff see the note input.
 *
 * Run: npm run test:item-note-settings
 */

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { strict as assert } from 'node:assert';

import { showItemNoteInput } from '../shared/item-note';

const Module = require('module');
const originalLoad = Module._load;
const express = require('express');
const http = require('http');

const testDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flo-item-note-settings-'));

Module._load = function (request: string, parent: unknown, isMain: boolean) {
  if (request === 'electron') {
    return {
      app: {
        isPackaged: true,
        getPath: () => testDir,
        getName: () => 'FloCafe',
        getVersion: () => '0.0.0-test',
      },
    };
  }
  return originalLoad.apply(this, arguments as any);
};

async function httpRequest(baseUrl: string, urlPath: string, options: any = {}): Promise<any> {
  const url = new URL(urlPath, baseUrl);
  const headers: any = { 'Content-Type': 'application/json', ...(options.headers || {}) };
  return new Promise<any>((resolve) => {
    const req = http.request(
      {
        hostname: url.hostname,
        port: url.port,
        path: url.pathname,
        method: options.method || 'GET',
        headers,
      },
      (res: any) => {
        let body = '';
        res.on('data', (chunk: any) => (body += chunk));
        res.on('end', () => {
          try {
            resolve({ status: res.statusCode, data: JSON.parse(body) });
          } catch {
            resolve({ status: res.statusCode, data: body });
          }
        });
      },
    );
    if (options.body) req.write(options.body);
    req.end();
  });
}

async function main() {
  const { initDatabase, getDatabase, closeDatabase, now } = require('../main/db');
  const { settingsRoutes } = require('../main/routes/settings');

  try {
    initDatabase();
  } catch (e: any) {
    if (e?.message?.includes('ABI')) {
      console.log('  ⚠ Skipping: better-sqlite3 ABI mismatch (run via Electron)');
      process.exit(77);
    }
    throw e;
  }

  const db = getDatabase();
  const seedUser = (id: string, role: string) =>
    db
      .prepare(
        `INSERT INTO users (id, name, email, password, role, is_active, created_at, updated_at)
         VALUES (?, ?, ?, 'unused', ?, 1, ?, ?) ON CONFLICT(id) DO NOTHING`,
      )
      .run(id, id, `${id}@test.local`, role, now(), now());
  seedUser('note-owner', 'owner');
  seedUser('note-server', 'server');
  db.prepare("DELETE FROM user_permission_overrides WHERE user_id = 'note-server'").run();
  db.prepare(
    `INSERT INTO user_permission_overrides (user_id, permission_id, effect, updated_by, created_at, updated_at)
     VALUES ('note-server', 'settings.view', 'deny', 'note-owner', ?, ?)`,
  ).run(now(), now());

  const readStored = (key: string): string | undefined =>
    (
      db.prepare('SELECT value FROM settings WHERE key = ?').get(key) as
        | { value: string }
        | undefined
    )?.value;

  const app = express();
  app.use(express.json());
  app.use((req: any, _res: any, next: any) => {
    req.user = {
      userId: String(req.headers['x-test-user'] || 'note-owner'),
      role: 'owner',
      name: 'Test',
    };
    next();
  });
  app.use('/api/settings', settingsRoutes);

  let server: any;
  try {
    const baseUrl: string = await new Promise((resolve) => {
      server = app.listen(0, () => resolve(`http://127.0.0.1:${(server.address() as any).port}`));
    });
    const put = (key: string, value: unknown, headers?: Record<string, string>) =>
      httpRequest(baseUrl, `/api/settings/${key}`, {
        method: 'PUT',
        headers,
        body: JSON.stringify({ value }),
      });

    console.log('1. Defaults to always, on both read routes');
    db.prepare("DELETE FROM settings WHERE key = 'item_note_mode'").run();
    let res = await httpRequest(baseUrl, '/api/settings/item-notes');
    assert.equal(res.status, 200);
    assert.deepEqual(res.data, { item_note_mode: 'always' });
    res = await httpRequest(baseUrl, '/api/settings/item_note_mode');
    assert.equal(res.data.setting.value, 'always');

    console.log('2. Invalid values are refused and never persisted');
    for (const value of ['bogus', 'Always', '', 1, false, null]) {
      res = await put('item_note_mode', value);
      assert.equal(res.status, 400, `rejects ${JSON.stringify(value)}`);
    }
    assert.equal(readStored('item_note_mode'), undefined);

    console.log('3. Valid values persist, are served back and are audited');
    for (const value of ['never', 'always', 'without_options']) {
      res = await put('item_note_mode', value);
      assert.equal(res.status, 200, `accepts ${value}`);
      assert.equal(readStored('item_note_mode'), value);
      res = await httpRequest(baseUrl, '/api/settings/item-notes');
      assert.deepEqual(res.data, { item_note_mode: value });
    }
    const audit = db
      .prepare(
        "SELECT COUNT(*) AS n FROM audit_log WHERE action = 'settings.updated' AND changes_json LIKE '%without_options%'",
      )
      .get() as { n: number };
    assert.ok(audit.n > 0, 'the change is in the audit log');

    console.log('4. A role denied settings.view can read but not write');
    const restricted = { 'x-test-user': 'note-server' };
    res = await httpRequest(baseUrl, '/api/settings/item-notes', { headers: restricted });
    assert.equal(res.status, 200);
    res = await put('item_note_mode', 'never', restricted);
    assert.equal(res.status, 403);
    assert.equal(readStored('item_note_mode'), 'without_options');

    console.log('5. A corrupt stored value reads as always');
    db.prepare("UPDATE settings SET value = 'garbage' WHERE key = 'item_note_mode'").run();
    res = await httpRequest(baseUrl, '/api/settings/item-notes');
    assert.deepEqual(res.data, { item_note_mode: 'always' });

    console.log('6. The shared helper decides where the note input shows');
    const plain = { variants: [], addon_groups: [] };
    const withVariant = { variants: [{ is_active: 1 }] };
    const withAddons = { addon_groups: [{ is_active: true }] };
    const noChoices = { addon_groups: [{ is_active: true, addons: [{ is_active: false }] }] };
    const inactiveOnly = { variants: [{ is_active: 0 }], addon_groups: [{ is_active: false }] };
    for (const product of [plain, withVariant, withAddons]) {
      assert.equal(showItemNoteInput('always', product), true);
      assert.equal(showItemNoteInput('never', product), false);
    }
    assert.equal(showItemNoteInput('without_options', plain), true);
    assert.equal(showItemNoteInput('without_options', inactiveOnly), true);
    assert.equal(showItemNoteInput('without_options', noChoices), true);
    assert.equal(showItemNoteInput('without_options', withVariant), false);
    assert.equal(showItemNoteInput('without_options', withAddons), false);
    assert.equal(showItemNoteInput('never', plain, 'no onions'), true);
    assert.equal(showItemNoteInput('without_options', withVariant, 'no onions'), true);
    assert.equal(showItemNoteInput('never', plain, '   '), false);

    console.log('\nitem-note-settings: all assertions passed');
  } finally {
    if (server) server.close();
    closeDatabase();
    Module._load = originalLoad;
    fs.rmSync(testDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error('Test error:', err);
  process.exit(1);
});
