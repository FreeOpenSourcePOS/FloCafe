import { strict as assert } from 'node:assert';
import {
  createSseParser,
  decodeAiStreamFrame,
  normalizeStreamError,
  type SseFrame,
} from '../frontend/src/lib/ai-sse';
import {
  parseInline,
  parseMarkdown,
  safeHttpUrl,
  type MdInline,
} from '../frontend/src/lib/ai-markdown';
import { aiErrorPresentation } from '../frontend/src/components/ai/ai-errors';
import {
  costUsdFromMicros,
  filterConversationsByTitle,
  usageFromHistory,
} from '../frontend/src/components/ai/panel-helpers';

function frames(chunks: string[]): SseFrame[] {
  const out: SseFrame[] = [];
  const parser = createSseParser((frame) => out.push(frame));
  for (const chunk of chunks) parser.push(chunk);
  parser.end();
  return out;
}

// SSE: frames split at arbitrary byte boundaries still decode identically.
const wire =
  'event: delta\ndata: {"text":"Hel"}\n\nevent: delta\r\ndata: {"text":"lo"}\r\n\r\n: ping\n\nevent: done\ndata: {"message":"Hello"}\n\n';
const whole = frames([wire]);
assert.equal(whole.length, 3);
assert.deepEqual(whole[0], { event: 'delta', data: '{"text":"Hel"}' });
assert.deepEqual(whole[1], { event: 'delta', data: '{"text":"lo"}' });
for (let cut = 1; cut < wire.length; cut += 1) {
  assert.deepEqual(frames([wire.slice(0, cut), wire.slice(cut)]), whole, `split at ${cut}`);
}
assert.deepEqual(frames(['data: a\ndata: b\n\n']), [{ event: 'message', data: 'a\nb' }]);
assert.deepEqual(
  frames(['event: x\ndata: 1']),
  [{ event: 'x', data: '1' }],
  'unterminated final frame flushes',
);
assert.deepEqual(frames(['event: x\n\n']), [], 'no data, no frame');

// SSE decoding.
assert.deepEqual(decodeAiStreamFrame({ event: 'delta', data: '{"text":"hi"}' }), {
  type: 'delta',
  text: 'hi',
});
assert.equal(decodeAiStreamFrame({ event: 'delta', data: 'nope' }), null);
assert.equal(decodeAiStreamFrame({ event: 'delta', data: '{"text":3}' }), null);
assert.equal(decodeAiStreamFrame({ event: 'fallback', data: '{}' }), null);
assert.deepEqual(
  decodeAiStreamFrame({
    event: 'tool.result',
    data: '{"id":"1","name":"get_sales","ok":false,"error":"x"}',
  }),
  {
    type: 'tool.result',
    id: '1',
    name: 'get_sales',
    ok: false,
    error: 'x',
  },
);
assert.deepEqual(
  decodeAiStreamFrame({
    event: 'error',
    data: '{"code":"offline","message":"m","retryable":false,"status":503}',
  }),
  {
    type: 'error',
    error: { code: 'offline', message: 'm', retryable: false, status: 503 },
  },
);
assert.equal(normalizeStreamError({ error: 'plain' }).message, 'plain');
assert.equal(normalizeStreamError(null).code, 'internal');
const done = decodeAiStreamFrame({
  event: 'done',
  data: '{"conversationId":"c","assistantMessageId":"a","message":"ok"}',
});
assert.equal(done?.type === 'done' && done.done.assistantMessageId, 'a');

// Markdown: links.
assert.equal(safeHttpUrl('https://example.com/a?b=1'), 'https://example.com/a?b=1');
assert.equal(safeHttpUrl('javascript:alert(1)'), null);
assert.equal(safeHttpUrl('data:text/html,x'), null);
assert.equal(safeHttpUrl('//evil.example'), null);
assert.equal(safeHttpUrl('ftp://example.com'), null);
const bad = parseInline('[click](javascript:alert(1))');
assert.ok(
  bad.every((node) => node.t === 'text'),
  'unsafe link target is dropped',
);
assert.equal(bad[0].t === 'text' && bad[0].v, 'click');
assert.equal(bad.length, 1, 'no stray ")" is left behind a dropped link');
const nested = parseInline('[w](https://example.com/a_(b)) done');
assert.equal(nested[0].t === 'link' && nested[0].href, 'https://example.com/a_(b)');
assert.equal(nested[1].t === 'text' && nested[1].v, ' done');
const good = parseInline('[docs](https://example.com)');
assert.equal(good[0].t, 'link');

// Markdown: inline formatting and streaming-safe partial input.
assert.deepEqual(parseInline('a **b** `c`'), [
  { t: 'text', v: 'a ' },
  { t: 'strong', c: [{ t: 'text', v: 'b' }] },
  { t: 'text', v: ' ' },
  { t: 'code', v: 'c' },
]);
assert.deepEqual(parseInline('**unclosed'), [{ t: 'text', v: '**unclosed' }]);
assert.deepEqual(parseInline('snake_case_name'), [{ t: 'text', v: 'snake_case_name' }]);
assert.deepEqual(parseInline('2 * 3 * 4'), [{ t: 'text', v: '2 * 3 * 4' }]);
assert.deepEqual(parseInline('\\*lit\\*'), [{ t: 'text', v: '*lit*' }]);

// Markdown: raw HTML stays literal text; no node type can carry markup.
const html = parseMarkdown('<script>alert(1)</script>\n\n<img src=x onerror=alert(1)>');
assert.equal(html.length, 2);
assert.deepEqual(html[0], { t: 'p', c: [{ t: 'text', v: '<script>alert(1)</script>' }] });
const kinds = new Set<string>();
const walk = (nodes: MdInline[]) => nodes.forEach((n) => (kinds.add(n.t), 'c' in n && walk(n.c)));
walk(parseInline('<b>x</b> [a](https://x.y) **s** *e* `c`'));
for (const kind of kinds) assert.ok(['text', 'link', 'strong', 'em', 'code', 'br'].includes(kind));

// Markdown: blocks.
const doc = parseMarkdown(
  [
    '# Title',
    '',
    'para one',
    'still one',
    '',
    '- a',
    '- b',
    '',
    '3. x',
    '4. y',
    '',
    '> quoted',
    '',
    '---',
    '',
    '```js',
    'const a = 1;',
    '```',
  ].join('\n'),
);
assert.deepEqual(
  doc.map((b) => b.t),
  ['h', 'p', 'ul', 'ol', 'quote', 'hr', 'code'],
);
const ol = doc[3];
assert.equal(ol.t === 'ol' && ol.start, 3);
const code = doc[6];
assert.equal(code.t === 'code' && code.v, 'const a = 1;');
assert.equal(
  parseMarkdown('```\nopen fence').at(0)?.t,
  'code',
  'unterminated fence while streaming',
);

// Markdown: tables.
const table = parseMarkdown(
  '| Item | Qty | Note |\n| :-- | --: | :-: |\n| Tea | 2 | a\\|b |\n| Cake | 1 |\n\nafter',
);
assert.equal(table.length, 2);
const tb = table[0];
assert.equal(tb.t, 'table');
if (tb.t === 'table') {
  assert.deepEqual(tb.align, ['start', 'end', 'center']);
  assert.equal(tb.head.length, 3);
  assert.equal(tb.rows.length, 2);
  assert.equal(tb.rows[1].length, 3, 'short rows are padded');
  assert.deepEqual(tb.rows[0][2], [{ t: 'text', v: 'a|b' }]);
}
assert.equal(parseMarkdown('a | b\nplain').at(0)?.t, 'p', 'pipe without separator is not a table');
assert.equal(parseMarkdown('| h |\n| - |').at(0)?.t, 'table', 'header-only table while streaming');

// Pathological input terminates.
parseMarkdown('*'.repeat(5000) + '['.repeat(2000) + '`'.repeat(3000));
parseMarkdown('> '.repeat(500) + 'x');

// Error presentation covers every documented code with a next step where one exists.
assert.equal(aiErrorPresentation('invalid_credentials').action, 'settings');
assert.equal(aiErrorPresentation('consent_required').action, 'settings');
assert.equal(aiErrorPresentation('budget_exceeded').action, 'settings');
assert.equal(aiErrorPresentation('insufficient_credits').messageKey, 'errInsufficientCredits');
assert.equal(aiErrorPresentation('insufficient_credits').action, 'credits');
assert.equal(aiErrorPresentation('insufficient_credits', 'Flo Credits').action, 'credits');
// Another provider's empty account is not a Flo Credits top-up.
assert.equal(aiErrorPresentation('insufficient_credits', 'OpenRouter').action, 'settings');
assert.equal(aiErrorPresentation('insufficient_credits', 'OpenRouter').useServerMessage, true);
assert.equal(aiErrorPresentation('context_limit').action, 'newConversation');
// Each way a provider can fail to answer has its own explanation.
const silent = ['provider_unreachable', 'no_first_response', 'stalled', 'timeout', 'output_limit'];
assert.equal(new Set(silent.map((code) => aiErrorPresentation(code).messageKey)).size, 5);
assert.ok(silent.every((code) => !aiErrorPresentation(code).useServerMessage));
assert.equal(aiErrorPresentation('offline').action, 'none');
assert.equal(aiErrorPresentation('invalid_request').useServerMessage, true);
assert.equal(aiErrorPresentation('something_new').useServerMessage, true);
assert.equal(aiErrorPresentation('cancelled').messageKey, null);

// The per-request cap has its own explanation, separate from the monthly budget.
assert.equal(aiErrorPresentation('request_budget_exceeded').messageKey, 'errRequestBudget');
assert.notEqual(
  aiErrorPresentation('request_budget_exceeded').messageKey,
  aiErrorPresentation('budget_exceeded').messageKey,
);

// Conversation search matches titles only, ignoring case and padding.
const convos = [
  { id: 'a', title: 'Weekly Stock check' },
  { id: 'b', title: 'Birthday messages' },
  { id: 'c', title: '' },
];
assert.deepEqual(
  filterConversationsByTitle(convos, '  stock ').map((c) => c.id),
  ['a'],
);
assert.equal(filterConversationsByTitle(convos, '').length, 3);
assert.equal(filterConversationsByTitle(convos, 'zzz').length, 0);

// Cost is shown only when the provider reported one; unknown stays unknown.
assert.equal(costUsdFromMicros(0), null);
assert.equal(costUsdFromMicros(undefined), null);
assert.equal(costUsdFromMicros(-5), null);
assert.equal(costUsdFromMicros(Number.NaN), null);
assert.equal(costUsdFromMicros(4200), 0.0042);
assert.equal(usageFromHistory(undefined), undefined);
assert.equal(usageFromHistory({ inputTokens: 0, outputTokens: 0, costMicros: 9 }), undefined);
assert.deepEqual(usageFromHistory({ inputTokens: 5, outputTokens: 2 }), {
  inputTokens: 5,
  outputTokens: 2,
  costMicros: 0,
});

console.log('ai panel parser tests passed');
