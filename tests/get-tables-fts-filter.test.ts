/**
 * getTables() hides FTS shadow tables but keeps real tables whose names merely contain "fts".
 *
 * Usage: node tests/run-electron-node-test.cjs tests/get-tables-fts-filter.test.ts
 */
const Module = require('module');
const fs = require('fs');
const os = require('os');
const path = require('path');
const originalLoad = Module._load;
const testDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flo-get-tables-'));
Module._load = function (request: string, parent: unknown, isMain: boolean) {
  if (request === 'electron')
    return { app: { isPackaged: true, getPath: () => testDir, getVersion: () => 'test' } };
  return originalLoad.apply(this, arguments as any);
};

const Database = require('better-sqlite3');
const { getTables } = require('../main/db');
const { assertOrThrow } = require('./helpers/test-setup');

const db = new Database(':memory:');
db.exec(`
  CREATE TABLE shifts (id INTEGER PRIMARY KEY);
  CREATE TABLE gifts (id INTEGER PRIMARY KEY);
  CREATE TABLE items (id INTEGER PRIMARY KEY, name TEXT);
  CREATE VIRTUAL TABLE items_fts USING fts5(name);
`);
const tables = getTables(db);
for (const name of ['shifts', 'gifts', 'items']) {
  assertOrThrow(tables.includes(name), `getTables() must keep ${name}`);
}
for (const name of ['items_fts', 'items_fts_data', 'items_fts_idx', 'items_fts_config']) {
  assertOrThrow(!tables.includes(name), `getTables() must hide FTS table ${name}`);
}
db.close();
fs.rmSync(testDir, { recursive: true, force: true });
console.log('get-tables-fts-filter: ok');
