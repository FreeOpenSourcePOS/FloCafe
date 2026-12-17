import { strict as assert } from 'node:assert';
import {
  AI_UI_PAGE_ROUTES,
  applyUiPatch,
  chartGeometry,
  isKnownElement,
  safeActions,
  stripUiFence,
} from '../frontend/src/lib/ai-ui-spec';
import { preparedScreenHref, readSearchRequest } from '../frontend/src/lib/prepared-search';
import { decodeAiStreamFrame } from '../frontend/src/lib/ai-sse';
import { AI_UI_OPEN_PAGES, type AiUiSpec } from '../shared/ai-ui';

// Patches build a spec one element at a time; a half-built spec is still a safe value.
let spec: AiUiSpec | undefined;
spec = applyUiPatch(spec, { op: 'replace', path: '/root', value: 'main' });
assert.deepEqual(spec, { root: 'main', elements: {} }, 'root alone is a valid partial spec');
spec = applyUiPatch(spec, {
  op: 'add',
  path: '/elements/main',
  value: { type: 'stack', props: {}, children: ['late'] },
});
assert.equal(spec.elements.late, undefined, 'a child that has not arrived is simply absent');
spec = applyUiPatch(spec, {
  op: 'add',
  path: '/elements/late',
  value: { type: 'text', props: { text: 'hi' } },
});
assert.equal(Object.keys(spec.elements).length, 2, 'later patches fill the gap');
const before = spec;
assert.equal(
  applyUiPatch(before, { op: 'add', path: '/elements/../x', value: {} } as never),
  before,
  'bad id ignored',
);
assert.equal(
  applyUiPatch(before, { op: 'remove', path: '/root' } as never),
  before,
  'unknown op ignored',
);
assert.equal(applyUiPatch(before, null as never), before, 'garbage patch ignored');

// Only catalogue types reach a component.
assert.equal(isKnownElement({ type: 'text', props: {} }), true);
assert.equal(isKnownElement({ type: 'iframe', props: {} }), false);
assert.equal(isKnownElement({ type: 'text' }), false);
assert.equal(isKnownElement(null), false);

// Actions: only copy and open-a-known-page survive on the client too.
const actions = safeActions({
  type: 'stat',
  props: {},
  actions: [
    { type: 'copy', label: 'c', text: 't' },
    { type: 'open', label: 'o', page: 'reports' },
    { type: 'open', label: 'x', page: 'settings' },
    { type: 'delete', label: 'd' },
  ] as never,
});
assert.deepEqual(
  actions.map((a) => a.type),
  ['copy', 'open'],
);
for (const page of AI_UI_OPEN_PAGES)
  assert.ok(AI_UI_PAGE_ROUTES[page].startsWith('/'), `${page} has a route`);

// The spec block never shows while the reply streams in.
assert.equal(stripUiFence('Answer\n```flo-ui\n{"ro'), 'Answer');
assert.equal(stripUiFence('Answer\n``'), 'Answer');
assert.equal(stripUiFence('Plain `code` text'), 'Plain `code` text');

// Chart layout: bars grow from the zero line, an all-zero series does not divide by zero.
const geo = chartGeometry(
  [
    { label: 'a', value: 10 },
    { label: 'b', value: 5 },
  ],
  100,
  50,
);
assert.ok(geo.bars[0].height > geo.bars[1].height, 'taller value, taller bar');
assert.equal(geo.line.length, 2);
const flat = chartGeometry([{ label: 'a', value: 0 }], 100, 50);
assert.ok(
  Number.isFinite(flat.bars[0].y) && Number.isFinite(flat.line[0].y),
  'flat series is finite',
);
assert.equal(chartGeometry([], 100, 50).bars.length, 0, 'empty series');

// The stream decoder accepts ui patches and drops malformed ones.
const ok = decodeAiStreamFrame({
  event: 'ui',
  data: '{"op":"replace","path":"/root","value":"a"}',
});
assert.equal(ok?.type, 'ui');
assert.equal(decodeAiStreamFrame({ event: 'ui', data: '{"x":1}' }), null);

// Opening the same search twice must produce two distinct requests.
const first = new URL(preparedScreenHref('customers', 'Ravi K', 1), 'http://x').searchParams;
const again = new URL(preparedScreenHref('customers', 'Ravi K', 2), 'http://x').searchParams;
assert.equal(readSearchRequest(first)?.search, 'Ravi K');
assert.notDeepEqual(readSearchRequest(first), readSearchRequest(again), 'repeat open is distinct');
assert.equal(readSearchRequest(new URLSearchParams('search=%20')), null, 'blank search is ignored');
assert.equal(
  preparedScreenHref('categories', 'x', 3),
  '/products?tab=categories&search=x&opened=3',
  'categories open the products tab',
);

console.log('✓ AI rich UI helpers');
