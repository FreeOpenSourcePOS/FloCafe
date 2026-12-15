/**
 * Every AI table is kept out of exports, scrubbed from backups and pre-restore copies, and
 * cleared on restore, import and factory reset. Keys stay in the vault, never in the database.
 * Run: node tests/run-electron-node-test.cjs tests/ai-data-lifecycle.test.ts
 */
const Module = require('module');
const originalLoad = Module._load;
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const testDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flo-ai-lifecycle-'));
Module._load = function (requestName: string, _parent: unknown, _isMain: boolean) {
  if (requestName === 'electron') {
    return {
      app: { isPackaged: true, getPath: () => testDir, getVersion: () => 'test' },
      safeStorage: {
        isEncryptionAvailable: () => true,
        getSelectedStorageBackend: () => 'gnome_libsecret',
        encryptString: (value: string) => Buffer.from(value, 'utf8').reverse(),
        decryptString: (value: Buffer) => Buffer.from(value).reverse().toString('utf8'),
      },
    };
  }
  return originalLoad.apply(this, arguments as any);
};
process.env.NODE_ENV = 'test';

const {
  initTestDb,
  createApp,
  startServer,
  seedOwnerUser,
  api,
  assertOrThrow,
  assertEqualOrThrow,
  closeDatabase,
  now,
} = require('./helpers/test-setup');

const MARK = 'LIFECYCLE_PRIVATE_MARKER';

async function main(): Promise<void> {
  const db = initTestDb();
  const Database = require('better-sqlite3');
  const main = require('../main/db');
  const extra = require('../main/db-extra-migrations');
  const vault = require('../main/services/ai/vault');
  const { databaseRoutes } = require('../main/routes/database');
  const { authHeader } = seedOwnerUser(db);
  const vaultPath = path.join(testDir, 'ai-provider-vault.enc');

  // Every AI table in a fresh database is listed, children before the parents they point to.
  const aiTables = (handle: any): string[] =>
    handle
      .prepare(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'ai\\_%' ESCAPE '\\'",
      )
      .all()
      .map((row: { name: string }) => row.name);
  const listed: string[] = extra.AI_ERASE_TABLES;
  for (const table of aiTables(db)) {
    assertOrThrow(listed.includes(table), `${table} is on the AI erase list`);
  }
  for (const table of [
    'ai_providers',
    'ai_provider_models',
    'ai_capability_assignments',
    'ai_tool_calls',
    'ai_confirmations',
    'ai_generated_assets',
    'ai_messages',
    'ai_conversations',
    'ai_usage',
    'ai_model_pricing',
  ]) {
    assertOrThrow(aiTables(db).includes(table), `${table} exists in a fresh database`);
  }
  for (const table of listed) {
    for (const fk of db.prepare(`PRAGMA foreign_key_list(${table})`).all() as { table: string }[]) {
      if (!listed.includes(fk.table)) continue;
      assertOrThrow(
        listed.indexOf(table) < listed.indexOf(fk.table),
        `${table} is erased before ${fk.table}`,
      );
    }
  }

  // Seed one recognisable row in every AI table.
  function seedAi(handle: any): void {
    handle.pragma('foreign_keys = OFF');
    for (const table of [...listed].reverse()) {
      if (!aiTables(handle).includes(table)) continue;
      const columns = handle.prepare(`PRAGMA table_info(${table})`).all() as {
        name: string;
        type: string;
        notnull: number;
        dflt_value: string | null;
        pk: number;
      }[];
      // Foreign keys point at a row that really exists, so the file stays a valid backup.
      const parents: Record<string, unknown> = {};
      for (const fk of handle.prepare(`PRAGMA foreign_key_list(${table})`).all() as {
        from: string;
        table: string;
        to: string;
      }[]) {
        const parent = handle.prepare(`SELECT ${fk.to} AS v FROM ${fk.table} LIMIT 1`).get();
        if (parent) parents[fk.from] = parent.v;
      }
      const values = columns
        .filter((c) => c.notnull === 1 || c.pk > 0 || /name|title|prompt|content/.test(c.name))
        .filter((c) => !(c.dflt_value !== null && c.notnull === 1 && c.pk === 0))
        .map((c) => [
          c.name,
          c.name in parents
            ? parents[c.name]
            : /INT|REAL|NUM/i.test(c.type)
              ? 1
              : `${MARK}_${table}_${c.name}`.slice(0, 60),
        ]);
      // Columns with CHECK lists take the first value the table accepts.
      const choices = [
        'ok',
        'pending',
        'user',
        'generate',
        'openai',
        'read',
        'proposal',
        'png',
        'manual',
      ];
      const enumColumns = values.filter(
        ([name, v]) => typeof v === 'string' && v.startsWith(MARK) && !(name in parents),
      );
      let saved = false;
      const attempt = (override: Record<string, string>) => {
        const row = values.map(([name, v]) => [name, override[name as string] ?? v]);
        handle
          .prepare(
            `INSERT OR REPLACE INTO ${table} (${row.map(([n]) => n).join(',')}) VALUES (${row.map(() => '?').join(',')})`,
          )
          .run(...row.map(([, v]) => v));
      };
      try {
        attempt({});
        saved = true;
      } catch {
        for (const [name] of enumColumns) {
          for (const choice of choices) {
            if (saved) break;
            try {
              attempt({ [name as string]: choice });
              saved = true;
            } catch {
              /* try the next value */
            }
          }
          if (saved) break;
        }
      }
      if (!saved) attempt({});
    }
    handle.pragma('foreign_keys = ON');
    handle
      .prepare('INSERT OR REPLACE INTO settings (key, value, updated_at) VALUES (?, ?, ?)')
      .run('ai_chat_model', `${MARK}_setting`, now());
    vault.saveAiSecret(
      `${MARK}-provider`,
      { kind: 'openai', baseUrl: 'https://api.openai.com/v1' },
      { apiKey: 'sk-lifecycle-0123456789abcdefghij' },
    );
  }
  const counts = (handle: any) =>
    Object.fromEntries(
      aiTables(handle).map((t) => [t, handle.prepare(`SELECT COUNT(*) n FROM ${t}`).get().n]),
    );
  const assertEmpty = (handle: any, label: string) => {
    for (const [table, n] of Object.entries(counts(handle))) {
      assertEqualOrThrow(n, 0, `${label}: ${table} is empty`);
    }
  };
  seedAi(db);
  for (const [table, n] of Object.entries(counts(db))) {
    assertOrThrow((n as number) > 0, `seeded ${table}`);
  }
  assertOrThrow(fs.existsSync(vaultPath), 'the vault holds the key, not the database');
  assertOrThrow(
    !fs.readFileSync(path.join(testDir, 'flo.db')).includes(Buffer.from('sk-lifecycle')),
    'no API key bytes in the database file',
  );

  // Exports leave every AI table out and say so.
  const app = createApp({ '/api/database': databaseRoutes });
  const { baseUrl, server } = await startServer(app);
  const exported = await api(baseUrl, '/api/database/export', { headers: authHeader });
  assertEqualOrThrow(exported.status, 200, 'export works');
  for (const table of listed) {
    assertOrThrow(!(table in exported.data.data), `${table} is not exported`);
    assertOrThrow(exported.data.redacted_fields.includes(`table:${table}`), `${table} is flagged`);
  }
  assertOrThrow(
    !JSON.stringify(exported.data).includes(MARK + '_ai_'),
    'no AI row text in an export',
  );

  // Imports never write an AI table, even when the file carries one.
  const before = counts(db);
  const imported = await api(baseUrl, '/api/database/import', {
    method: 'POST',
    body: {
      data: {
        version: 1,
        schema_version: String(main.getCurrentSchemaVersion()),
        data: {
          ai_providers: [{ id: 'imported', name: 'Imported', kind: 'openai' }],
          ai_usage: [{ id: 'imported-usage', user_id: 'x' }],
        },
      },
    },
    headers: authHeader,
  });
  assertOrThrow(imported.status < 500, `import answered: ${imported.status}`);
  assertEqualOrThrow(
    JSON.stringify(counts(db)),
    JSON.stringify(before),
    'an import file cannot add AI rows',
  );
  server.close();

  // Backups, the automatic pre-migration copy and the retained pre-restore copy are scrubbed.
  const backupPath = path.join(testDir, 'lifecycle-backup.db');
  await main.createBackup(backupPath);
  const scrubbed = new Database(backupPath, { readonly: true });
  assertEmpty(scrubbed, 'backup');
  scrubbed.close();
  assertOrThrow(!fs.readFileSync(backupPath).includes(Buffer.from(MARK)), 'backup bytes are clean');
  const migrationCopy = main.syncBackupBeforeMigration(157, 157);
  const migrationDb = new Database(migrationCopy, { readonly: true });
  assertEmpty(migrationDb, 'pre-migration copy');
  migrationDb.close();
  assertOrThrow(
    !fs.readFileSync(migrationCopy).includes(Buffer.from(MARK)),
    'pre-migration bytes are clean',
  );
  db.pragma('wal_checkpoint(TRUNCATE)');
  const rawCopy = path.join(testDir, 'raw-live-copy.db');
  fs.copyFileSync(path.join(testDir, 'flo.db'), rawCopy);
  const retained = main.retainRestoreSafetyCopy(rawCopy, 157);
  const retainedDb = new Database(retained, { readonly: true });
  assertEmpty(retainedDb, 'pre-restore copy');
  retainedDb.close();
  assertOrThrow(
    !fs.readFileSync(retained).includes(Buffer.from(MARK)),
    'pre-restore bytes are clean',
  );

  // Restoring a file that still carries AI data (an older or foreign backup) clears it.
  const dirty = path.join(testDir, 'dirty-backup.db');
  await main.createBackup(dirty);
  const staged = new Database(dirty);
  seedAi(staged);
  assertOrThrow(
    Object.values(counts(staged)).some((n) => (n as number) > 0),
    'the file is dirty',
  );
  staged.close();
  fs.writeFileSync(vaultPath, Buffer.from('stale vault'));
  const restored = main.restoreBackup(dirty, true);
  assertEqualOrThrow(restored.success, true, `restore succeeded: ${restored.error ?? ''}`);
  assertEmpty(main.getDatabase(), 'after restore');
  assertEqualOrThrow(
    main
      .getDatabase()
      .prepare(
        "SELECT COUNT(*) n FROM settings WHERE key LIKE 'ai\\_%' ESCAPE '\\' AND key != 'ai_credential_id'",
      )
      .get().n,
    0,
    'after restore: AI settings are cleared',
  );
  assertOrThrow(!fs.existsSync(vaultPath), 'after restore: the vault file is gone');

  // A factory reset leaves no AI data or key behind.
  seedAi(main.getDatabase());
  assertOrThrow(fs.existsSync(vaultPath), 'the vault was written again');
  await main.resetDatabaseWithBackup();
  assertEmpty(main.getDatabase(), 'after factory reset');
  assertOrThrow(!fs.existsSync(vaultPath), 'after factory reset: the vault file is gone');

  closeDatabase();
  fs.rmSync(testDir, { recursive: true, force: true });
  console.log('✓ AI data lifecycle');
}

main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
