/**
 * GET /api/settings/business says whether the shown time zone is stored, so Settings can offer to
 * save the country default it is showing.
 *
 * Usage: node tests/run-electron-node-test.cjs tests/settings-timezone-saved.test.ts
 */
import assert from 'node:assert/strict';
import request from 'supertest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

const Module = require('module');
const originalLoad = Module._load;
const testDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flo-settings-timezone-'));
Module._load = function (requestName: string, parent: unknown, isMain: boolean) {
  if (requestName === 'electron') {
    return { app: { isPackaged: true, getPath: () => testDir, getVersion: () => 'test' } };
  }
  return originalLoad.apply(this, arguments as any);
};
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret-settings-timezone';

const { initDatabase, closeDatabase, getDatabase, now } =
  require('../main/db') as typeof import('../main/db');
const { createApp, seedOwnerUser } = require('./helpers/test-setup');
const { settingsRoutes } = require('../main/routes/settings');

async function main() {
  initDatabase();
  try {
    const db = getDatabase();
    const set = (key: string, value: string) =>
      db
        .prepare('INSERT OR REPLACE INTO settings (key, value, updated_at) VALUES (?, ?, ?)')
        .run(key, value, now());
    set('country', 'BR');
    set('currency', 'BRL');
    db.prepare("DELETE FROM settings WHERE key = 'timezone'").run();
    const { authHeader: auth } = seedOwnerUser(db);
    const app = createApp({ '/api/settings': settingsRoutes });
    const read = async () => (await request(app).get('/api/settings/business').set(auth)).body;

    for (const stored of [undefined, 'Not/AZone']) {
      if (stored) set('timezone', stored);
      const shown = await read();
      assert.equal(shown.timezone, 'America/Sao_Paulo', `stored=${stored}`);
      assert.equal(shown.timezone_saved, false, `stored=${stored}`);
    }

    const saved = await request(app)
      .put('/api/settings/business')
      .set(auth)
      .send({ timezone: 'America/Sao_Paulo' });
    assert.equal(saved.status, 200);
    const after = await read();
    assert.equal(after.timezone, 'America/Sao_Paulo');
    assert.equal(after.timezone_saved, true);
    console.log('settings timezone saved tests passed');
  } finally {
    closeDatabase();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
