import assert from 'node:assert/strict';

import { suggestionKey, topSuggestions } from '../frontend/src/lib/partners';

const candidate = (id: string, name: string) => ({ product_id: id, name, variant_id: null });

const picked = topSuggestions([
  { provider: 'zomato', external_id: '42', candidates: [candidate('p-latte', 'Latte')] },
  { provider: 'swiggy', external_id: '42', candidates: [candidate('p-tea', 'Tea')] },
  { provider: 'swiggy', external_id: '43', candidates: [] },
]);

assert.equal(picked[suggestionKey('zomato', '42')].name, 'Latte');
assert.equal(picked[suggestionKey('swiggy', '42')].name, 'Tea');
assert.equal(picked[suggestionKey('swiggy', '43')], undefined, 'no candidates, no suggestion');
assert.equal(Object.keys(picked).length, 2);

console.log('partner suggestion keys: ok');
