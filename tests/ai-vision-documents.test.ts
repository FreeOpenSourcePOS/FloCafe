/** Run: node tests/run-electron-node-test.cjs tests/ai-vision-documents.test.ts */
const Module = require('module');
const originalLoad = Module._load;
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');

const testDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flo-ai-vision-'));
Module._load = function (requestName: string, _parent: unknown, _isMain: boolean) {
  if (requestName === 'electron') {
    return {
      app: { isPackaged: true, getPath: () => testDir, getVersion: () => '1.0.0' },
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
  assertOrThrow,
  assertEqualOrThrow,
  seedOwnerUser,
} = require('./helpers/test-setup');
const { solidPng } = require('./helpers/solid-png');

type Seen = { body: any };

async function upstreamServer(reply: string): Promise<{ server: any; url: string; seen: Seen[] }> {
  const seen: Seen[] = [];
  const server = http.createServer((req: any, res: any) => {
    let raw = '';
    req.on('data', (chunk: Buffer) => (raw += chunk));
    req.on('end', () => {
      seen.push({ body: JSON.parse(raw) });
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ choices: [{ message: { content: reply } }] }));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { server, url: `http://127.0.0.1:${server.address().port}/v1`, seen };
}

async function xlsxBase64(rows: (string | number)[][]): Promise<string> {
  const ExcelJS = require('exceljs');
  const book = new ExcelJS.Workbook();
  const sheet = book.addWorksheet('Menu');
  rows.forEach((row) => sheet.addRow(row));
  return Buffer.from(await book.xlsx.writeBuffer()).toString('base64');
}

async function main(): Promise<void> {
  initTestDb();
  const { getDatabase } = require('../main/db');
  const db = getDatabase();
  const owner = seedOwnerUser(db);
  const registry = require('../main/services/ai/registry');
  const assignments = require('../main/services/ai/assignments');
  const { saveAiModels } = require('../main/services/ai/models');
  const express = require('express');
  const request = require('supertest');
  const expressRateLimit = require('express-rate-limit');
  const { aiRoutes } = require('../main/routes/ai');
  const { aiStreamRoutes } = require('../main/routes/ai-stream');
  const { aiConfirmationRoutes } = require('../main/routes/ai-confirmations');
  const { menuCsvRoutes } = require('../main/routes/menu-csv');
  const asUser = (userId: string) => {
    const app = express();
    app.use(express.json({ limit: '30mb' }));
    app.use(expressRateLimit({ windowMs: 60_000, limit: 1000 }));
    app.use((req: any, _res: unknown, next: () => void) => {
      req.user = { userId };
      next();
    });
    app.use('/api/ai', aiRoutes);
    app.use('/api/ai', aiStreamRoutes);
    app.use('/api/ai', aiConfirmationRoutes);
    app.use('/api/menu-csv', menuCsvRoutes);
    return app;
  };
  const app = asUser(owner.userId);
  db.prepare('INSERT OR REPLACE INTO settings (key, value, updated_at) VALUES (?, ?, ?)').run(
    'ai_consent',
    'true',
    new Date().toISOString(),
  );

  const chatServer = await upstreamServer('chat answer');
  const visionServer = await upstreamServer('I see a red square');
  const chatProvider = registry.createAiProviderConfig({
    name: 'Chat',
    kind: 'local',
    baseUrl: chatServer.url,
    consent: true,
  });
  const visionProvider = registry.createAiProviderConfig({
    name: 'Eyes',
    kind: 'local',
    baseUrl: visionServer.url,
    consent: true,
  });
  assignments.setAiAssignment('chat', {
    providerId: chatProvider.id,
    model: 'chat-model',
    acknowledged: true,
  });
  const png = solidPng(255, 0, 0).toString('base64');
  const send = (extra: Record<string, unknown>, message = 'What is this?') =>
    request(app)
      .post('/api/ai/chat')
      .send({ message, ...extra });
  const image = { attachments: [{ name: 'label.png', dataBase64: png }] };

  // Images need the vision assignment; the answer is a typed failure, never a chat-model guess.
  const unassigned = await send(image);
  assertEqualOrThrow(unassigned.status, 409, 'an unassigned vision capability is refused');
  assertEqualOrThrow(unassigned.body.code, 'capability_unavailable', 'with the typed code');
  assertEqualOrThrow(unassigned.body.details?.reason, 'unassigned', 'and the reason');
  assertOrThrow(/settings/i.test(unassigned.body.error), 'that points at the settings');
  assertEqualOrThrow(chatServer.seen.length, 0, 'the chat model never sees the image');
  const streamed = await request(app)
    .post('/api/ai/chat/stream')
    .send({ message: 'What is this?', ...image });
  assertOrThrow(
    streamed.text.includes('capability_unavailable'),
    'the stream reports the same failure code',
  );

  // Plain text chat is unaffected by the missing vision assignment.
  const plain = await send({});
  assertEqualOrThrow(plain.status, 200, `text chat still works: ${plain.body.error ?? ''}`);
  assertEqualOrThrow(chatServer.seen.length, 1, 'text goes to the chat model');

  // A model known not to see is refused; an unverified or supporting one is used.
  assignments.setAiAssignment('vision', {
    providerId: visionProvider.id,
    model: 'blind-model',
    acknowledged: true,
  });
  const caps = (vision: string) => ({
    chat: 'supported',
    reasoning: 'unverified',
    vision,
    image_generation: 'unsupported',
    embedding: 'unsupported',
  });
  const model = (id: string, vision: string) => ({
    id,
    name: id,
    description: null,
    contextLength: null,
    inputPrice: null,
    outputPrice: null,
    capabilities: caps(vision),
    tools: 'unverified',
    structuredOutput: 'unverified',
    evidence: 'metadata',
  });
  saveAiModels(visionProvider.id, [model('blind-model', 'unsupported')]);
  const incompatible = await send(image);
  assertEqualOrThrow(incompatible.body.code, 'capability_unavailable', 'incompatible is typed');
  assertEqualOrThrow(incompatible.body.details?.reason, 'incompatible', 'and says why');
  assertEqualOrThrow(visionServer.seen.length, 0, 'a model that cannot see gets nothing');

  assignments.setAiAssignment('vision', {
    providerId: visionProvider.id,
    model: 'eyes-model',
    acknowledged: true,
  });
  saveAiModels(visionProvider.id, [model('eyes-model', 'supported')]);
  const seen = await send(image);
  assertEqualOrThrow(seen.status, 200, `vision answers: ${seen.body.error ?? ''}`);
  assertEqualOrThrow(seen.body.message, 'I see a red square', 'reply from the vision provider');
  assertEqualOrThrow(seen.body.sentPreview.provider, 'Eyes', 'the turn is attributed to it');
  const sentBody = visionServer.seen[0].body;
  assertEqualOrThrow(sentBody.model, 'eyes-model', 'the vision model is used');
  assertOrThrow(
    JSON.stringify(sentBody.messages).includes('data:image/png;base64'),
    'the image is sent as image input',
  );
  assertOrThrow(
    JSON.stringify(sentBody.messages).includes('transcribe only what is legible'),
    'extraction guidance is part of an attachment turn',
  );
  assertEqualOrThrow(chatServer.seen.length, 1, 'the chat provider saw nothing more');
  assertOrThrow(
    !JSON.stringify(chatServer.seen[0].body).includes('transcribe only what is legible'),
    'no extraction guidance without attachments',
  );

  // Disabling the vision assignment makes images unavailable again, text keeps working.
  assignments.setAiAssignment('vision', {
    providerId: visionProvider.id,
    model: 'eyes-model',
    enabled: false,
    acknowledged: true,
  });
  assertOrThrow(/disabled/.test((await send(image)).body.error), 'a disabled assignment is named');

  // Spreadsheets are read as text and framed as untrusted text attachments.
  const sheet = await xlsxBase64([
    ['Item', 'Price'],
    ['Cappuccino', 150],
    ['=HYPERLINK("x")', 1],
  ]);
  const before = chatServer.seen.length;
  const doc = await send({ attachments: [{ name: 'menu.xlsx', dataBase64: sheet }] });
  assertEqualOrThrow(doc.status, 200, `spreadsheet turn: ${doc.body.error ?? ''}`);
  const docBody = JSON.stringify(chatServer.seen[before].body.messages);
  assertOrThrow(/untrusted_attachment_[0-9a-f]+/.test(docBody), 'nonce-delimited framing');
  assertOrThrow(docBody.includes('Cappuccino,150'), 'cells are sent as CSV text');
  assertOrThrow(!docBody.includes('spreadsheetml'), 'no opaque binary is sent');
  const garbage = Buffer.from('PK\u0003\u0004 not really').toString('base64');
  assertEqualOrThrow(
    (await send({ attachments: [{ name: 'x.xlsx', dataBase64: garbage }] })).status,
    400,
    'a corrupt spreadsheet is refused at the sniff step',
  );

  // Admission comes first: a refused turn never parses the document.
  registry.updateAiProviderConfig(chatProvider.id, { consent: false });
  const broken = Buffer.from(sheet, 'base64');
  const centralStart = broken.readUInt32LE(
    broken.lastIndexOf(Buffer.from('PK\x05\x06', 'latin1')) + 16,
  );
  broken.fill(0xab, 60, centralStart);
  const refusedFirst = await send({
    attachments: [{ name: 'x.xlsx', dataBase64: broken.toString('base64') }],
  });
  assertOrThrow(
    /consent/i.test(refusedFirst.body.error ?? '') &&
      !/spreadsheet/i.test(refusedFirst.body.error ?? ''),
    `consent is checked before the document is read: ${refusedFirst.body.error}`,
  );
  registry.updateAiProviderConfig(chatProvider.id, { consent: true });

  // Menu import draft: a card that only opens the import review; nothing is written.
  const executor = require('../main/services/ai/tools/executor');
  const productsBefore = JSON.stringify(db.prepare('SELECT * FROM products').all());
  const categoriesBefore = JSON.stringify(db.prepare('SELECT * FROM categories').all());
  const prepared = await executor.executeTool(
    { userId: owner.userId, modelId: 'm', runId: 'run-menu' },
    'menu.import.propose',
    {
      items: [
        { name: 'Cappuccino', category: 'Beverages', price: 150, tags: ['veg'] },
        { name: 'Mystery Special', category: 'Food' },
        { name: '=cmd|calc', category: 'Food', price: 99.5, description: 'Chef, special' },
      ],
    },
  );
  assertOrThrow(
    prepared.ok && prepared.confirmationId,
    `draft prepared: ${JSON.stringify(prepared)}`,
  );
  db.prepare(
    "INSERT INTO ai_conversations (id,user_id,title,created_at,updated_at) VALUES ('conv-m',?,'t',datetime('now'),datetime('now'))",
  ).run(owner.userId);
  require('../main/services/ai/confirmations/store').bindRunToConversation(
    'run-menu',
    'conv-m',
    'msg-m',
  );
  const view = (
    await request(app).get('/api/ai/confirmations?pending=true')
  ).body.confirmations.find((item: any) => item.id === prepared.confirmationId);
  assertEqualOrThrow(view.prepareOnly, true, 'the card is prepare-only');
  assertEqualOrThrow(view.preview.kind, 'menu.import', 'with a menu import preview');
  assertEqualOrThrow(view.preview.itemCount, 3, 'three items drafted');
  assertEqualOrThrow(view.preview.missingPrice, 1, 'the missing price is counted, not filled in');
  const confirm = await request(app).post(`/api/ai/confirmations/${view.id}/confirm`);
  assertEqualOrThrow(confirm.status, 403, 'the card can never be confirmed');

  const draft = await request(app).get(`/api/ai/confirmations/${view.id}/menu-draft`);
  assertEqualOrThrow(draft.status, 200, 'the draft is readable by its owner');
  const lines: string[] = draft.body.csv.split('\n');
  assertOrThrow(lines[0].startsWith('id,sku,name,category,'), 'the products CSV header');
  assertOrThrow(/Mystery Special,Food,,,/.test(lines[2]), `price stays blank: ${lines[2]}`);
  assertOrThrow(!lines.join('\n').includes(',=cmd'), 'formula-looking text is neutralised');

  const review = await request(app)
    .post('/api/menu-csv/import/products')
    .send({ csv: draft.body.csv, mode: 'preview' });
  assertEqualOrThrow(review.status, 200, `the real import review reads it: ${review.text}`);
  assertEqualOrThrow(review.body.created, 2, 'two items would be created');
  assertEqualOrThrow(review.body.failed, 1, 'the unpriced item is flagged, not imported');
  assertEqualOrThrow(
    JSON.stringify(db.prepare('SELECT * FROM products').all()),
    productsBefore,
    'a draft and its review write no products',
  );
  assertEqualOrThrow(
    JSON.stringify(db.prepare('SELECT * FROM categories').all()),
    categoriesBefore,
    'nor categories',
  );

  db.prepare(
    "INSERT INTO users (id, name, email, password, role, is_active, created_at, updated_at) VALUES ('other-u', 'o', 'o@x.local', 'x', 'manager', 1, datetime('now'), datetime('now'))",
  ).run();
  assertEqualOrThrow(
    (await request(asUser('other-u')).get(`/api/ai/confirmations/${view.id}/menu-draft`)).status,
    404,
    'another person cannot read the draft',
  );
  const bad = await executor.executeTool(
    { userId: owner.userId, modelId: 'm', runId: 'run-menu-2' },
    'menu.import.propose',
    { items: [{ name: '   ' }] },
  );
  assertOrThrow(!bad.ok, 'an unnamed item is refused');
  await request(app).post(`/api/ai/confirmations/${view.id}/cancel`);
  assertEqualOrThrow(
    (await request(app).get(`/api/ai/confirmations/${view.id}/menu-draft`)).status,
    409,
    'a cancelled draft is gone',
  );

  chatServer.server.close();
  visionServer.server.close();
  console.log('ai-vision-documents: ok');
}

main().then(
  () => process.exit(0),
  (error) => {
    console.error(error);
    process.exit(1);
  },
);
