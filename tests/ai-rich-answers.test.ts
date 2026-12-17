/** Run: node tests/run-electron-node-test.cjs tests/ai-rich-answers.test.ts */
const Module = require('module');
const originalLoad = Module._load;
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');

const testDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flo-ai-rich-'));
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
  closeDatabase,
  now,
  seedOwnerUser,
} = require('./helpers/test-setup');

function parseSse(text: string): { event: string; data: any }[] {
  return text
    .split('\n\n')
    .filter((block) => block.trim())
    .map((block) => ({
      event: /^event: (.*)$/m.exec(block)?.[1] ?? '',
      data: JSON.parse(/^data: (.*)$/m.exec(block)?.[1] ?? 'null'),
    }));
}

const sseChunk = (payload: unknown) => `data: ${JSON.stringify(payload)}\n\n`;
const textChunk = (content: string) => ({ choices: [{ delta: { content } }] });
const fenced = (spec: unknown) => `\n\`\`\`flo-ui\n${JSON.stringify(spec)}\n\`\`\``;

async function main(): Promise<void> {
  initTestDb();
  const { getDatabase } = require('../main/db');
  const ui = require('../main/services/ai/ui-spec');
  const demo = require('../main/services/ai/ui-spec-demo');
  const registry = require('../main/services/ai/registry');
  const assignments = require('../main/services/ai/assignments');
  const express = require('express');
  const request = require('supertest');
  const expressRateLimit = require('express-rate-limit');
  const db = getDatabase();
  db.prepare('INSERT OR REPLACE INTO settings (key, value, updated_at) VALUES (?, ?, ?)').run(
    'ai_consent',
    'true',
    now(),
  );

  // Migration 152 is additive and idempotent.
  const cols = (table: string) =>
    (db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map((c) => c.name);
  assertOrThrow(cols('ai_messages').includes('ui_spec'), 'ai_messages.ui_spec exists');
  assertOrThrow(cols('ai_usage').includes('ui_status'), 'ai_usage.ui_status exists');
  require('../main/db-extra-migrations').aiRichAnswers(db);
  assertOrThrow(
    require('../main/db').MIGRATIONS.some((m: any) => m.version === 152),
    'migration 152 registered',
  );

  // The catalogue is the whitelist.
  const results = [
    {
      id: 'c1',
      name: 'sales',
      data: {
        totals: { net: 1842.5, count: 61 },
        rows: [
          { d: 'Mon', v: 10 },
          { d: 'Tue', v: 20.5 },
        ],
      },
    },
  ];
  const check = (spec: unknown, mode: 'model' | 'stored' = 'model') =>
    ui.validateAiUiSpec(spec, { mode, results });
  const one = (type: string, props: unknown, extra: Record<string, unknown> = {}) => ({
    root: 'a',
    elements: { a: { type, props, ...extra } },
  });
  const bound = { $tool: 'sales', path: 'totals.net', format: 'money' };

  assertEqualOrThrow(check(one('iframe', {})).ok, false, 'unknown component rejected');
  assertEqualOrThrow(
    check(one('text', { text: 'x', html: '<b>' })).ok,
    false,
    'unknown prop rejected',
  );
  for (const type of ['delete_order', 'refund', 'confirm', 'fetch']) {
    assertEqualOrThrow(
      check(one('stat', { label: 'x', value: bound }, { actions: [{ type, label: 'Go' }] })).ok,
      false,
      `write-style action ${type} refused`,
    );
  }
  assertEqualOrThrow(
    check(
      one(
        'stat',
        { label: 'x', value: bound },
        { actions: [{ type: 'open', label: 'Go', page: 'settings' }] },
      ),
    ).ok,
    false,
    'open only reaches the listed pages',
  );
  const good = check(
    one(
      'stat',
      { label: 'Net', value: bound },
      {
        actions: [
          { type: 'open', label: 'Reports', page: 'reports' },
          { type: 'copy', label: 'Copy', text: 'Net' },
        ],
      },
    ),
  );
  assertOrThrow(good.ok && good.unverified === 0, 'bound figure with safe actions is valid');
  assertEqualOrThrow(
    good.spec.elements.a.props.value.value,
    1842.5,
    'figure comes from the tool result',
  );
  assertEqualOrThrow(good.spec.elements.a.props.value.bound, true, 'figure is marked bound');

  // A typed figure is flagged; a forged bound figure and bad paths are refused.
  const typed = check(one('text', { text: 'Net sales were 9,999.99 today' }));
  assertOrThrow(
    typed.ok && typed.unverified === 1 && typed.spec.elements.a.unverified === true,
    'typed figure flagged',
  );
  const traced = check(one('text', { text: 'Net sales were 1,842.50 across 61 orders' }));
  assertOrThrow(
    traced.ok && traced.unverified === 0,
    'a literal that matches a tool result is not flagged',
  );
  assertEqualOrThrow(
    check(one('stat', { label: 'x', value: { kind: 'money', value: 5, bound: true } })).ok,
    false,
    'forged bound figure refused',
  );
  assertEqualOrThrow(
    check(one('stat', { label: 'x', value: 5 })).ok,
    false,
    'numeric literal is not a figure',
  );
  assertEqualOrThrow(
    check(one('stat', { label: 'x', value: { $tool: 'sales', path: '__proto__.x' } })).ok,
    false,
    'prototype path refused',
  );
  assertEqualOrThrow(
    check(one('stat', { label: 'x', value: { $tool: 'ghost', path: 'a' } })).ok,
    false,
    'tool that did not run refused',
  );

  // Structure: missing, shared and over-deep elements fail; unreachable ones are dropped.
  assertEqualOrThrow(check({ root: 'a', elements: {} }).ok, false, 'missing root element');
  assertEqualOrThrow(
    check({ root: 'a', elements: { a: { type: 'stack', props: {}, children: ['a'] } } }).ok,
    false,
    'cycle refused',
  );
  const extra = check({
    root: 'a',
    elements: {
      a: { type: 'text', props: { text: 'hi' } },
      b: { type: 'text', props: { text: 'orphan' } },
    },
  });
  assertOrThrow(extra.ok && !('b' in extra.spec.elements), 'unreachable element dropped');

  // Bulk table and chart sources resolve to bound cells.
  const table = check(
    one('table', {
      columns: [
        { key: 'd', label: 'Day' },
        { key: 'v', label: 'Sales', format: 'money' },
      ],
      source: { $tool: 'sales', path: 'rows' },
    }),
  );
  assertOrThrow(
    table.ok && table.spec.elements.a.props.rows[1].v.value === 20.5,
    'table rows come from the tool',
  );
  const chart = check(
    one('lineChart', {
      source: { $tool: 'sales', path: 'rows', labelKey: 'd', valueKey: 'v', format: 'money' },
    }),
  );
  assertOrThrow(
    chart.ok && chart.spec.elements.a.props.points.length === 2,
    'chart points come from the tool',
  );
  assertEqualOrThrow(
    check(one('barChart', { points: [{ label: 'a', value: 5 }] })).ok,
    false,
    'chart with typed values refused',
  );

  // Stored specs re-validate and a model-shaped spec cannot be stored.
  assertOrThrow(ui.parseStoredUiSpec(JSON.stringify(good.spec)), 'stored spec re-validates');
  assertEqualOrThrow(
    ui.parseStoredUiSpec(JSON.stringify(one('stat', { label: 'x', value: bound }))),
    null,
    'bindings never survive into storage',
  );
  assertEqualOrThrow(ui.parseStoredUiSpec('{bad'), null, 'corrupt stored spec is dropped');

  // The demo sample is valid against its own demo data.
  const demoFence = ui.extractUiFence(demo.DEMO_RICH_REPLY);
  const demoSpec = ui.validateAiUiSpec(JSON.parse(demoFence.json), {
    mode: 'model',
    results: [demo.DEMO_TOOL_RESULT],
  });
  assertOrThrow(demoSpec.ok && demoSpec.unverified === 0, 'demo spec is valid and fully bound');
  assertEqualOrThrow(demoFence.text.includes('flo-ui'), false, 'fence is stripped from the text');
  assertEqualOrThrow(
    ui.extractUiFence('Hi ```flo-ui {"ro').text,
    'Hi',
    'a truncated block is dropped',
  );

  // End to end over the stream.
  const script: ((req: any, res: any) => void)[] = [];
  const upstream = http.createServer((req: any, res: any) => {
    let raw = '';
    req.on('data', (chunk: Buffer) => (raw += chunk));
    req.on('end', () => {
      const handler = script.shift();
      if (!handler) {
        res.statusCode = 500;
        return res.end('unscripted');
      }
      handler(req, res);
    });
  });
  await new Promise<void>((resolve) => upstream.listen(0, '127.0.0.1', resolve));
  const address = `http://127.0.0.1:${upstream.address().port}/v1`;
  const sse = (res: any) => res.writeHead(200, { 'Content-Type': 'text/event-stream' });
  const owner = seedOwnerUser(db);
  const { aiRoutes } = require('../main/routes/ai');
  const app = express();
  app.use(express.json());
  app.use(expressRateLimit({ windowMs: 60 * 1000, limit: 1000 }));
  app.use((req: any, _res: unknown, next: () => void) => {
    req.user = { userId: owner.userId };
    next();
  });
  app.use('/api/ai', aiRoutes);
  const stream = (body: unknown) =>
    request(app)
      .post('/api/ai/chat/stream')
      .send(body)
      .buffer(true)
      .parse((res: any, done: (err: Error | null, body: string) => void) => {
        let text = '';
        res.setEncoding('utf8');
        res.on('data', (chunk: string) => (text += chunk));
        res.on('end', () => done(null, text));
      });
  const provider = registry.createAiProviderConfig({
    name: 'Desk',
    kind: 'local',
    baseUrl: address,
  });
  assignments.setAiAssignment('chat', {
    providerId: provider.id,
    model: 'house-model',
    acknowledged: true,
  });
  registry.updateAiProviderConfig(provider.id, { consent: true });

  const toolRound = (res: any) => {
    sse(res);
    res.write(
      sseChunk({
        choices: [
          {
            delta: {
              tool_calls: [
                {
                  index: 0,
                  id: 'call_1',
                  function: { name: 'reports_sales_summary', arguments: '{}' },
                },
              ],
            },
          },
        ],
      }),
    );
    res.write(sseChunk({ choices: [{ finish_reason: 'tool_calls', delta: {} }] }));
    res.end('data: [DONE]\n\n');
  };
  const answer = (text: string) => (_req: unknown, res: any) => {
    sse(res);
    res.write(sseChunk(textChunk(text)));
    res.end('data: [DONE]\n\n');
  };
  const salesSpec = {
    root: 'k',
    elements: {
      k: {
        type: 'stat',
        props: {
          label: 'Orders',
          value: { $tool: 'reports_sales_summary', path: 'totals.orderCount', format: 'number' },
        },
      },
    },
  };

  script.push((_req, res) => toolRound(res), answer(`Orders are shown below.${fenced(salesSpec)}`));
  const rich = parseSse((await stream({ message: 'Sales today' })).body);
  const names = rich.map((e) => e.event);
  assertOrThrow(names.includes('ui'), `ui event sent: ${names.join(',')}`);
  assertOrThrow(names.indexOf('ui') < names.indexOf('done'), 'ui arrives before done');
  const patches = rich.filter((e) => e.event === 'ui').map((e) => e.data);
  assertEqualOrThrow(patches[0].path, '/root', 'root patch first');
  assertEqualOrThrow(patches[1].path, '/elements/k', 'element patch follows');
  const richDone = rich.at(-1)!.data;
  assertEqualOrThrow(richDone.message, 'Orders are shown below.', 'plain text has no fence');
  assertEqualOrThrow(richDone.ui.elements.k.props.value.bound, true, 'done carries the bound spec');
  assertEqualOrThrow(richDone.ui.elements.k.props.value.value, 0, 'figure equals the tool result');
  assertEqualOrThrow(
    db.prepare('SELECT ui_status s FROM ai_usage ORDER BY rowid DESC LIMIT 1').get().s,
    'valid',
    'usage row flagged valid',
  );

  // History re-renders the saved spec, and a stored row that no longer validates is dropped.
  const history = await request(app).get(`/api/ai/history/${richDone.conversationId}`);
  const saved = history.body.messages.find((m: any) => m.id === richDone.assistantMessageId);
  assertEqualOrThrow(saved.ui.root, 'k', 'history returns the spec');
  assertEqualOrThrow('ui_spec' in saved, false, 'raw column is not exposed');
  db.prepare('UPDATE ai_messages SET ui_spec = ? WHERE id = ?').run(
    '{"root":"k","elements":{"k":{"type":"iframe","props":{}}}}',
    richDone.assistantMessageId,
  );
  const tampered = await request(app).get(`/api/ai/history/${richDone.conversationId}`);
  assertEqualOrThrow(
    tampered.body.messages.find((m: any) => m.id === richDone.assistantMessageId).ui,
    undefined,
    'tampered spec not rendered',
  );

  // Per-reply usage: stored on the assistant message, cost 0 stays unknown, history exposes it.
  assertOrThrow(
    ['input_tokens', 'output_tokens', 'cost_micros'].every((c) => cols('ai_messages').includes(c)),
    'ai_messages usage columns exist',
  );
  require('../main/db-extra-migrations').aiMessageUsage(db);
  assertOrThrow(
    require('../main/db').MIGRATIONS.some((m: any) => m.version === 155),
    'migration 155 registered',
  );
  const { persistAiChatTurn } = require('../main/services/ai-chat-loop');
  const base = {
    actorId: owner.userId,
    prompt: 'cost check',
    finalText: 'ok',
    lastModel: 'm',
    stagedProposals: [],
    historyLimit: 30,
  };
  const priced = persistAiChatTurn({
    ...base,
    requestedConversationId: null,
    usage: { inputTokens: 120, outputTokens: 30, costMicros: 4200 },
  });
  const local = persistAiChatTurn({
    ...base,
    requestedConversationId: null,
    usage: { inputTokens: 50, outputTokens: 10, costMicros: 0 },
  });
  const read = async (r: { conversationId: string; assistantMessageId: string }) =>
    (await request(app).get(`/api/ai/history/${r.conversationId}`)).body.messages.find(
      (m: any) => m.id === r.assistantMessageId,
    );
  assertEqualOrThrow(
    JSON.stringify((await read(priced)).usage),
    JSON.stringify({ inputTokens: 120, outputTokens: 30, costMicros: 4200 }),
    'history returns tokens and cost',
  );
  assertEqualOrThrow(
    JSON.stringify((await read(local)).usage),
    JSON.stringify({ inputTokens: 50, outputTokens: 10, costMicros: 0 }),
    'unknown cost is returned as 0, never invented',
  );
  assertEqualOrThrow(
    db.prepare('SELECT cost_micros c FROM ai_messages WHERE id = ?').get(local.assistantMessageId)
      .c,
    null,
    'unknown cost stored as NULL',
  );
  const noUsage = persistAiChatTurn({ ...base, requestedConversationId: null });
  assertEqualOrThrow((await read(noUsage)).usage, undefined, 'no usage when none was recorded');

  // A typed figure is flagged on the usage row and the element.
  script.push(answer(`Total.${fenced(one('text', { text: 'Sales 4,321.00' }))}`));
  const flagged = parseSse((await stream({ message: 'Typed figure' })).body).at(-1)!.data;
  assertEqualOrThrow(flagged.ui.elements.a.unverified, true, 'unverified element');
  assertEqualOrThrow(
    db.prepare('SELECT ui_status s FROM ai_usage ORDER BY rowid DESC LIMIT 1').get().s,
    'unverified',
    'usage flagged unverified',
  );

  // An invalid spec falls back to the plain answer and flags the usage row.
  script.push(answer(`Plain answer stays.${fenced(one('iframe', {}))}`));
  const bad = parseSse((await stream({ message: 'Bad spec' })).body);
  assertEqualOrThrow(
    bad.some((e) => e.event === 'ui'),
    false,
    'no ui event for an invalid spec',
  );
  assertEqualOrThrow(bad.at(-1)!.data.message, 'Plain answer stays.', 'plain markdown answer kept');
  assertEqualOrThrow(bad.at(-1)!.data.ui, undefined, 'no spec in done');
  assertEqualOrThrow(
    db.prepare('SELECT ui_status s FROM ai_usage ORDER BY rowid DESC LIMIT 1').get().s,
    'invalid',
    'usage flagged invalid',
  );

  // Grounding: an analytical reply is annotated, never changed, and the annotation is persisted.
  assertOrThrow(cols('ai_messages').includes('trace'), 'ai_messages.trace exists');
  require('../main/db-extra-migrations').aiMessageTrace(db);
  assertOrThrow(
    require('../main/db').MIGRATIONS.some((m: any) => m.version === 157),
    'migration 157 registered',
  );
  const groundedReply = 'Net sales were 4,321.00 across 0 orders on 2026-12-14, the 2nd shift.';
  script.push((_req, res) => toolRound(res), answer(groundedReply));
  const grounded = parseSse((await stream({ message: 'Sales yesterday?' })).body).at(-1)!.data;
  assertEqualOrThrow(grounded.message, groundedReply, 'the reply is not altered');
  assertEqualOrThrow(
    JSON.stringify(grounded.trace.unverified),
    JSON.stringify(['4321']),
    'only the untraced figure is flagged',
  );
  assertEqualOrThrow(grounded.trace.calls[0].tool, 'reports_sales_summary', 'trace names the tool');
  assertOrThrow(
    typeof grounded.trace.calls[0].asOf === 'string' && grounded.trace.timezone,
    'trace carries as-of time and store timezone',
  );
  const reopened = await request(app).get(`/api/ai/history/${grounded.conversationId}`);
  const reopenedReply = reopened.body.messages.find(
    (m: any) => m.id === grounded.assistantMessageId,
  );
  assertEqualOrThrow(
    JSON.stringify(reopenedReply.trace),
    JSON.stringify(grounded.trace),
    'the trace survives reopening the conversation',
  );
  assertEqualOrThrow('trace' in reopened.body.messages[0], false, 'user messages carry no trace');
  db.prepare('UPDATE ai_messages SET trace = ? WHERE id = ?').run(
    '{"calls":7}',
    grounded.assistantMessageId,
  );
  const brokenTrace = await request(app).get(`/api/ai/history/${grounded.conversationId}`);
  assertEqualOrThrow(
    brokenTrace.body.messages.find((m: any) => m.id === grounded.assistantMessageId).trace,
    undefined,
    'a malformed stored trace is dropped',
  );

  script.push((_req, res) => toolRound(res), answer('Net sales were 0 across 0 orders.'));
  const clean = parseSse((await stream({ message: 'Sales yesterday?' })).body).at(-1)!.data;
  assertEqualOrThrow(clean.trace.unverified.length, 0, 'traced figures are not flagged');

  script.push(answer('Hello, 4,321 is a number I made up.'));
  const chatty = parseSse((await stream({ message: 'Hi' })).body).at(-1)!.data;
  assertEqualOrThrow(chatty.trace, undefined, 'a turn without analytical tools is not checked');

  // Erasing history erases the specs with it.
  const withSpec = () =>
    db.prepare('SELECT COUNT(*) c FROM ai_messages WHERE ui_spec IS NOT NULL').get().c;
  assertOrThrow(withSpec() > 0, 'a spec is stored');
  await request(app).delete('/api/ai/history');
  assertEqualOrThrow(withSpec(), 0, 'specs erased with history');

  await new Promise((resolve) => upstream.close(resolve));
  console.log('✓ AI rich answers');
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
