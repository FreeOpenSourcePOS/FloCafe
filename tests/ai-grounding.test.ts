import { strict as assert } from 'node:assert';
import {
  buildAnswerTrace,
  findUnverifiedFigures,
  isAnalyticalTool,
  parseStoredTrace,
} from '../main/services/ai/grounding';
import type { AiUiToolResult } from '../main/services/ai/ui-spec';

const sales: AiUiToolResult = {
  id: 'c1',
  name: 'reports_sales_summary',
  params: { days: 7, top: 3 },
  asOf: '2026-12-15T09:30:00.000Z',
  data: {
    period: { from: '2026-12-08', to: '2026-12-14', timezone: 'Asia/Kolkata' },
    basis: 'actual',
    totals: { netCollected: 1842.5, orderCount: 61, avg: 30.2, margin: 0.125 },
    rows: [
      { name: 'Latte', qty: 40 },
      { name: 'Mocha', qty: 21 },
    ],
  },
};
const check = (reply: string, user = '', results: AiUiToolResult[] = [sales]) =>
  findUnverifiedFigures(reply, results, user);
const flagged = (reply: string, user?: string) => check(reply, user).unverified;

// Which turns are checked.
assert.equal(isAnalyticalTool('reports_sales_summary'), true);
assert.equal(isAnalyticalTool('sales_trend'), true);
assert.equal(isAnalyticalTool('sales_transaction_get'), false, 'a record lookup is not analysis');
assert.equal(isAnalyticalTool('catalog_search'), false);
const lookup: AiUiToolResult = { id: 'x', name: 'catalog_search', data: { price: 5 } };
assert.deepEqual(
  check('Price is 999', '', [lookup]),
  { checked: false, unverified: [] },
  'turns without an analytical tool are not checked',
);
assert.deepEqual(check('Price is 999', '', []), { checked: false, unverified: [] }, 'no tools');

// Figures that trace are not flagged, in any common format.
assert.deepEqual(flagged('Net sales were $1,842.50 from 61 orders.'), []);
assert.deepEqual(flagged('Net sales were ₹1,842.5 (about 1,843).'), []);
assert.deepEqual(flagged('Net sales: 1.842,50 € on 61 orders'), [], 'decimal comma');
assert.deepEqual(flagged('Roughly 1.8k in sales'), [], 'rounded thousands');
assert.deepEqual(flagged('Average ticket 30.20, margin 12.5%'), [], 'a ratio shown as a percent');
assert.deepEqual(flagged('Latte sold 40 and Mocha 21 across 2 items'), [], 'list length counts');
assert.deepEqual(flagged('Top 3 over the last 7 days'), [], 'call arguments are known');

// Figures that do not trace are flagged and reported as written.
assert.deepEqual(flagged('Net sales were 9,999.99 today'), ['9999.99']);
assert.deepEqual(flagged('Revenue grew 37% and 4,321 orders'), ['37', '4321']);
assert.deepEqual(flagged('Revenue rose 12,34,567'), ['1234567'], 'Indian grouping');
assert.deepEqual(flagged('Sales 9999 and again 9999'), ['9999'], 'listed once');

// Dates, times, ordinals, list numbers, ids and typed figures are not figures.
assert.deepEqual(
  flagged(
    [
      'On December 14, 2026 (2026-12-14) at 5 pm, 08:30 and 11:45 AM, the 3rd shift',
      '1. First point',
      '2) Second point',
      '| 4 | Latte | 40 |',
      'See order #8841 and 15 Dec; 14/12/2026 was Monday.',
      'Use `limit=777` and https://example.com/a/12345 ok.',
    ].join('\n'),
  ),
  [],
  'non-figure numbers are ignored',
);
assert.deepEqual(flagged('You asked about 500, and 500 is not in the data', 'Is 500 enough?'), []);
assert.deepEqual(flagged('Not 500 then', 'hello'), ['500'], 'only the user typed figures pass');

// The check annotates only: it has no way to alter or refuse a reply.
const reply = 'Net 9,999.99';
const before = reply;
check(reply);
assert.equal(reply, before);

// Trace: built from the calls, labelled, and bounded.
const estimate: AiUiToolResult = {
  id: 'c2',
  name: 'sales_trend',
  data: {
    period: { from: '2026-11-01', to: '2026-11-30' },
    basis: 'estimate',
    basisNote: 'Projected from the first 10 days.',
    daily: [],
  },
};
const trace = buildAnswerTrace([sales, estimate, lookup], ['37'], 'Asia/Kolkata');
assert.ok(trace);
assert.equal(trace.calls.length, 2, 'only analytical calls are traced');
assert.equal(trace.timezone, 'Asia/Kolkata');
assert.deepEqual(trace.calls[0].params, { days: 7, top: 3 });
assert.deepEqual(trace.calls[0].period, {
  from: '2026-12-08',
  to: '2026-12-14',
  timezone: 'Asia/Kolkata',
});
assert.equal(trace.calls[0].asOf, '2026-12-15T09:30:00.000Z');
assert.equal(trace.calls[0].basis, 'actual');
assert.equal(trace.calls[0].basisNote, undefined, 'an actual needs no derivation note');
assert.equal(trace.calls[1].basis, 'estimate');
assert.equal(trace.calls[1].basisNote, 'Projected from the first 10 days.');
assert.equal(buildAnswerTrace([lookup], [], 'UTC'), null, 'no trace without analysis');

// Stored traces are re-read defensively.
assert.deepEqual(parseStoredTrace(JSON.stringify(trace)), trace, 'round trip');
assert.equal(parseStoredTrace('{"calls":"x","timezone":"UTC"}'), null);
assert.equal(parseStoredTrace('not json'), null);
assert.equal(parseStoredTrace(null), null);
const hostile = parseStoredTrace(
  JSON.stringify({
    timezone: 'UTC',
    unverified: [1, 'a'.repeat(500)],
    calls: [{ tool: 'x'.repeat(500), params: 5, basis: 'guess', asOf: 7 }],
  }),
);
assert.ok(hostile);
assert.equal(hostile.calls[0].tool.length <= 64, true);
assert.equal(hostile.calls[0].basis, undefined, 'unknown basis dropped');
assert.deepEqual(hostile.calls[0].params, {});
assert.equal(hostile.unverified.length, 1);
assert.equal(hostile.unverified[0].length <= 30, true);

// A stored negative change is quoted by direction; "top 5" and "last 30 days" are not figures.
const falling: AiUiToolResult = {
  id: 'c9',
  name: 'reports_performance_summary',
  data: { previousPeriod: { netCollectedChangePercent: -92.06, orderCountChangePercent: -40 } },
};
assert.deepEqual(check('Sales fell 92.06% and orders dropped 40%.', '', [falling]).unverified, []);
assert.deepEqual(
  check('Top 5 sellers over the last 30 days are below.', '', [falling]).unverified,
  [],
);
assert.deepEqual(check('Sales fell 91%.', '', [falling]).unverified, ['91']);

// The two analytical tools without a shared prefix are checked and traced.
assert.equal(isAnalyticalTool('products_margins'), true);
assert.equal(isAnalyticalTool('inventory_restock'), true);

// The persisted trace keeps ids, dates, enums and numbers only: no typed text, no phone-like runs.
const personal: AiUiToolResult = {
  id: 'c10',
  name: 'customers_activity',
  params: {
    customer_id: 'c-123',
    start_date: '2026-03-01',
    limit: 5,
    search: 'Lena',
    customer_name: 'Lena Lapsed',
    note: 'x',
    ref: '9876543210',
    nested: { a: 1 },
    text: 'hello world',
  },
  data: { period: { from: '2026-03-01', to: '2026-03-18' }, orders: 2 },
};
const personalTrace = buildAnswerTrace([personal], [], 'UTC');
assert.deepEqual(personalTrace?.calls[0].params, {
  customer_id: 'c-123',
  start_date: '2026-03-01',
  limit: 5,
});
const reread = parseStoredTrace(
  JSON.stringify({
    timezone: 'UTC',
    unverified: [],
    calls: [{ tool: 'x', params: { search: 'Lena', limit: 3, email: 'a@b.co' } }],
  }),
);
assert.deepEqual(reread?.calls[0].params, { limit: 3 }, 'stored params are re-filtered');

console.log('✓ AI grounding');
