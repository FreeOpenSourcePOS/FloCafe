/** Run: node tests/run-electron-node-test.cjs tests/ai-conversations.test.ts */
const Module = require('module');
const originalLoad = Module._load;
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const testDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flo-ai-conversations-'));
Module._load = function (requestName: string, _parent: unknown, _isMain: boolean) {
  if (requestName === 'electron') {
    return { app: { isPackaged: true, getPath: () => testDir, getVersion: () => 'test' } };
  }
  return originalLoad.apply(this, arguments as any);
};
process.env.NODE_ENV = 'test';

const {
  initDatabase,
  getDatabase,
  getCurrentSchemaVersion,
  MIGRATIONS,
  closeDatabase,
} = require('../main/db');
const {
  assertOrThrow,
  assertEqualOrThrow,
  seedOwnerUser,
  seedManagerUser,
} = require('./helpers/test-setup');

const columns = (db: any, table: string): string[] =>
  (db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map((c) => c.name);

async function main(): Promise<void> {
  // Upgrade path: a v150 store keeps its conversations and gains the new columns at v151.
  const original = MIGRATIONS.slice();
  assertOrThrow(
    original.some((m: any) => m.version === 151),
    'migration 151 is registered',
  );
  MIGRATIONS.length = 0;
  MIGRATIONS.push(...original.filter((m: any) => m.version <= 150));
  initDatabase();
  const db = getDatabase();
  assertEqualOrThrow(getCurrentSchemaVersion(), 150, 'store starts at v150');
  assertOrThrow(!columns(db, 'ai_conversations').includes('context_kind'), 'no kind before');
  const owner = seedOwnerUser(db);
  const stamp = '2026-01-01 00:00:00';
  db.prepare(
    'INSERT INTO ai_conversations (id,user_id,title,created_at,updated_at) VALUES (?,?,?,?,?)',
  ).run('legacy', owner.userId, 'Old chat', stamp, stamp);
  MIGRATIONS.length = 0;
  MIGRATIONS.push(...original);
  for (const migration of MIGRATIONS) {
    if (migration.version <= getCurrentSchemaVersion()) continue;
    db.transaction(() => {
      migration.up();
      db.pragma(`user_version = ${migration.version}`);
    })();
  }
  const cols = columns(db, 'ai_conversations');
  for (const c of ['context_kind', 'summary', 'summarized_through'])
    assertOrThrow(cols.includes(c), `column ${c} added`);
  const legacy = db.prepare("SELECT * FROM ai_conversations WHERE id='legacy'").get();
  assertEqualOrThrow(legacy.title, 'Old chat', 'existing row kept');
  assertEqualOrThrow(legacy.context_kind, 'general', 'existing row defaults to general');
  require('../main/db-extra-migrations').aiConversationMeta(db);
  assertEqualOrThrow(columns(db, 'ai_conversations').length, cols.length, 'rerun is a no-op');

  // Backups, export and import treat conversations as private AI data.
  const { AI_ERASE_TABLES } = require('../main/db-extra-migrations');
  assertOrThrow(AI_ERASE_TABLES.includes('ai_conversations'), 'conversations are erase-listed');
  assertOrThrow(
    AI_ERASE_TABLES.indexOf('ai_messages') < AI_ERASE_TABLES.indexOf('ai_conversations'),
    'children erased first',
  );

  const express = require('express');
  const request = require('supertest');
  const { aiConversationRoutes } = require('../main/routes/ai-conversations');
  const other = seedManagerUser(db);
  let active = owner.userId;
  const app = express();
  app.use(express.json());
  app.use((req: any, _res: any, next: any) => {
    req.user = { userId: active, role: 'owner' };
    next();
  });
  app.use('/api/ai', aiConversationRoutes);

  const insert = (id: string, user: string) =>
    db
      .prepare(
        'INSERT INTO ai_conversations (id,user_id,title,created_at,updated_at) VALUES (?,?,?,?,?)',
      )
      .run(id, user, 't-' + id, stamp, stamp);
  insert('mine', owner.userId);
  insert('theirs', other.userId);
  db.prepare(
    "INSERT INTO ai_messages (id,conversation_id,role,content,created_at) VALUES ('m1','mine','user','hi',?)",
  ).run(stamp);

  // Rename and kind
  let res = await request(app).patch('/api/ai/history/mine').send({ title: '  Weekly stock  ' });
  assertEqualOrThrow(res.status, 200, 'rename ok');
  assertEqualOrThrow(res.body.conversation.title, 'Weekly stock', 'title trimmed');
  assertEqualOrThrow(res.body.conversation.context_kind, 'general', 'kind untouched by rename');
  assertEqualOrThrow(res.body.conversation.updated_at, stamp, 'recency order kept');
  res = await request(app).patch('/api/ai/history/mine').send({ contextKind: 'inventory' });
  assertEqualOrThrow(res.body.conversation.context_kind, 'inventory', 'kind switched');
  assertEqualOrThrow(res.body.conversation.title, 'Weekly stock', 'title untouched by kind');
  for (const bad of [{}, { title: '   ' }, { title: 'x'.repeat(121) }, { contextKind: 'tax' }]) {
    res = await request(app).patch('/api/ai/history/mine').send(bad);
    assertEqualOrThrow(res.status, 400, `rejected ${JSON.stringify(bad).slice(0, 30)}`);
  }
  res = await request(app).patch('/api/ai/history/theirs').send({ title: 'mine now' });
  assertEqualOrThrow(res.status, 404, "cannot rename another user's conversation");
  assertEqualOrThrow(
    db.prepare("SELECT title FROM ai_conversations WHERE id='theirs'").get().title,
    't-theirs',
    'other title unchanged',
  );

  // Delete one
  const proposal = (id: string, user: string, status: string) =>
    db
      .prepare(
        "INSERT INTO ai_proposals (id,user_id,run_id,model_id,status,changes_json,created_at) VALUES (?,?,'r','m',?,'[]',?)",
      )
      .run(id, user, status, stamp);
  proposal('p-pending', owner.userId, 'pending');
  proposal('p-applied', owner.userId, 'applied');
  proposal('p-batched', owner.userId, 'pending');
  proposal('p-other', other.userId, 'pending');
  db.prepare(
    "INSERT INTO ai_batches (id,proposal_id,user_id,model_id,inverse_json,applied_json,created_at) VALUES ('b1','p-batched',?,'m','[]','[]',?)",
  ).run(owner.userId, stamp);

  res = await request(app).delete('/api/ai/history/theirs');
  assertEqualOrThrow(res.status, 404, "cannot delete another user's conversation");
  assertOrThrow(
    !!db.prepare("SELECT 1 FROM ai_conversations WHERE id='theirs'").get(),
    'other conversation survives',
  );
  res = await request(app).delete('/api/ai/history/mine');
  assertEqualOrThrow(res.status, 200, 'delete ok');
  assertOrThrow(!db.prepare("SELECT 1 FROM ai_conversations WHERE id='mine'").get(), 'deleted');
  assertEqualOrThrow(
    db.prepare("SELECT COUNT(*) c FROM ai_messages WHERE conversation_id='mine'").get().c,
    0,
    'messages cascade',
  );
  assertOrThrow(
    !!db.prepare("SELECT 1 FROM ai_proposals WHERE id='p-pending'").get(),
    'pending proposals are not tied to a conversation, so they stay',
  );
  assertOrThrow(
    !!db.prepare("SELECT 1 FROM ai_proposals WHERE id='p-applied'").get(),
    'applied kept',
  );
  assertOrThrow(
    !!db.prepare("SELECT 1 FROM ai_proposals WHERE id='p-batched'").get(),
    'batched kept',
  );
  assertOrThrow(
    !!db.prepare("SELECT 1 FROM ai_proposals WHERE id='p-other'").get(),
    'other user kept',
  );
  assertOrThrow(
    !!db.prepare("SELECT 1 FROM ai_conversations WHERE id='legacy'").get(),
    'others kept',
  );
  res = await request(app).delete('/api/ai/history/mine');
  assertEqualOrThrow(res.status, 404, 'second delete is 404');

  console.log('✓ AI conversations');
}

main()
  .then(() => {
    closeDatabase();
    fs.rmSync(testDir, { recursive: true, force: true });
    process.exit(0);
  })
  .catch((error) => {
    console.error(error);
    process.exit(1);
  });
