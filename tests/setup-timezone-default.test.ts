import assert from 'node:assert/strict';
import { getCountryByCode, suggestedTimeZone } from '../frontend/src/lib/countries';

const suggest = (code: string, host: string) => suggestedTimeZone(getCountryByCode(code)!, host);

assert.equal(suggest('BR', 'America/Manaus'), 'America/Manaus');
assert.equal(suggest('MX', 'America/Tijuana'), 'America/Tijuana');
assert.equal(suggest('US', 'America/Los_Angeles'), 'America/Los_Angeles');
assert.equal(suggest('BR', 'Europe/Madrid'), 'America/Sao_Paulo', 'zone of another country');
assert.equal(suggest('BR', ''), 'America/Sao_Paulo');
// A one-zone country keeps its own id even when the computer reports an older alias.
assert.equal(suggest('IN', 'Asia/Calcutta'), 'Asia/Kolkata');
console.log('setup timezone default tests passed');
