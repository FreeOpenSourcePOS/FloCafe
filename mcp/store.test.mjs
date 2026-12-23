import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import test from 'node:test';
import { createStore, parseStoreUrl, toJsonSchema } from './store.mjs';

const KEY = 'flo_ik_test_value';

test('plain http is accepted only for this computer or a private network', () => {
  for (const url of [
    'http://127.0.0.1:3001',
    'http://192.168.1.20:3001/',
    'http://10.0.0.4',
    'http://172.31.0.1',
    'http://till.local:3001',
    'http://[::1]:3001',
    'https://shop.example.com/api/integrations/v1',
  ]) {
    assert.match(parseStoreUrl(url), /[^/]\/api\/integrations\/v1$/);
  }
  for (const url of [
    'http://shop.example.com',
    'http://172.32.0.1',
    'http://8.8.8.8',
    'http://127.0.0.1.example.com',
    'http://10.example.com',
    'ftp://127.0.0.1',
    'https://user:pass@shop.example.com',
    'till',
    undefined,
  ]) {
    assert.throws(() => parseStoreUrl(url), /FLOCAFE_URL/, String(url));
  }
});

test('nullable fields accept null', () => {
  assert.deepEqual(
    toJsonSchema({
      type: 'object',
      properties: { nullable: { type: 'string', enum: ['a'], nullable: true } },
    }),
    { type: 'object', properties: { nullable: { type: ['string', 'null'], enum: ['a', null] } } },
  );
});

test('a redirect is not followed and errors never hold the key', async () => {
  let leaked = false;
  const other = createServer((_req, res) => {
    leaked = true;
    res.end('{}');
  }).listen(0);
  const server = createServer((_req, res) => {
    res.writeHead(302, { Location: `http://127.0.0.1:${other.address().port}/` }).end();
  }).listen(0);
  try {
    const store = createStore({ url: `http://127.0.0.1:${server.address().port}`, key: KEY });
    await assert.rejects(store.tools(), (error) => !error.message.includes(KEY));
    assert.equal(leaked, false);
  } finally {
    server.close();
    other.close();
  }
});
