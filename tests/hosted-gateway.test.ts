/**
 * The hosted gateway: free stores enroll with no setup code and get a free name,
 * the operator's code still takes any domain, and free stores have limits.
 *
 * Usage: node tests/run-electron-node-test.cjs tests/hosted-gateway.test.ts
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
process.env.NODE_ENV = 'test';

const { assertOrThrow, assertEqualOrThrow } = require('./helpers/test-setup');
const { Gateway } = require('../gateway/src/server');
const { loadConfig } = require('../gateway/src/config');

const CODE = 'operator-setup-code-for-hosting-01';
const ADMIN = 'admin-token-for-billing-and-ops-0001';
const FREE = 'order.flopos.test';

function request(
  port: number,
  method: string,
  url: string,
  options: { host?: string; headers?: Record<string, string>; body?: unknown } = {},
): Promise<{ status: number; body: any }> {
  return new Promise((resolve, reject) => {
    const payload = options.body === undefined ? undefined : JSON.stringify(options.body);
    const req = http.request(
      {
        host: '127.0.0.1',
        port,
        method,
        path: url,
        headers: {
          Host: options.host ?? '127.0.0.1',
          ...(payload ? { 'Content-Type': 'application/json' } : {}),
          ...options.headers,
        },
      },
      (res: any) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          let body: any = text;
          try {
            body = JSON.parse(text);
          } catch {
            // not JSON
          }
          resolve({ status: res.statusCode, body });
        });
      },
    );
    req.on('error', reject);
    req.end(payload);
  });
}

const resolver = {
  resolveCname: async () => {
    throw new Error('ENODATA');
  },
  resolveTxt: async () => {
    throw new Error('ENODATA');
  },
  resolve4: async () => {
    throw new Error('ENODATA');
  },
  resolve6: async () => {
    throw new Error('ENODATA');
  },
};

async function start(env: Record<string, string>) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'flo-hosted-'));
  const gateway = new Gateway(
    loadConfig({ GATEWAY_HOST: '127.0.0.1', GATEWAY_PORT: '0', GATEWAY_DATA_DIR: dir, ...env }),
    { resolver, tlsProbe: async () => true, verifyIntervalMs: 0 },
  );
  const port: number = await gateway.listen();
  return { gateway, port, dir };
}

async function main() {
  // Nothing is open unless the operator opens it.
  let hosted = await start({ GATEWAY_ENROLLMENT_TOKEN: CODE });
  let result = await request(hosted.port, 'POST', '/v1/enroll', {
    body: { domain: 'a.example.test' },
  });
  assertEqualOrThrow(result.status, 401, 'without open enrollment a setup code is needed');
  await hosted.gateway.close();
  hosted = await start({});
  result = await request(hosted.port, 'POST', '/v1/enroll', { body: { domain: 'a.example.test' } });
  assertEqualOrThrow(result.status, 503, 'with neither, enrollment is off');
  await hosted.gateway.close();

  for (const bad of [
    { GATEWAY_FREE_DOMAIN: 'not a domain' },
    { GATEWAY_ADMIN_TOKEN: 'short' },
    { GATEWAY_FREE_ORDERS_PER_HOUR: '0' },
  ]) {
    let threw = false;
    try {
      loadConfig({ GATEWAY_HOST: 'gw.example.test', ...bad });
    } catch {
      threw = true;
    }
    assertOrThrow(threw, `a bad hosting setting is refused: ${JSON.stringify(bad)}`);
  }

  hosted = await start({
    GATEWAY_ENROLLMENT_TOKEN: CODE,
    GATEWAY_OPEN_ENROLLMENT: 'true',
    GATEWAY_FREE_DOMAIN: FREE,
    GATEWAY_ADMIN_TOKEN: ADMIN,
    GATEWAY_FREE_REQUESTS_PER_MINUTE: '5',
  });
  const { gateway, port } = hosted;
  const gw = (method: string, url: string, options: any = {}) =>
    request(port, method, url, options);

  // A free store: no code, a free name.
  result = await gw('POST', '/v1/enroll', { body: { name: "Mario's Café & Bar!" } });
  assertEqualOrThrow(result.status, 201, `a free enrollment: ${JSON.stringify(result.body)}`);
  const free = result.body;
  assertEqualOrThrow(free.plan, 'free', 'is on the free plan');
  assertOrThrow(
    new RegExp(`^mario-s-cafe-bar-[0-9a-f]{4}\\.${FREE.replace(/\./g, '\\.')}$`).test(free.domain),
    `with a name made from the store's: ${free.domain}`,
  );
  result = await gw('GET', '/v1/pos/status', {
    headers: { Authorization: `Bearer ${free.credential}` },
  });
  assertEqualOrThrow(result.body.plan, 'free', 'the status says so');
  assertEqualOrThrow(result.body.dns, 'ok', 'a free name needs no records from the owner');
  result = await gw('POST', '/v1/pos/verify', {
    headers: { Authorization: `Bearer ${free.credential}` },
  });
  assertEqualOrThrow(result.body.tls, 'ok', 'and only its certificate is checked');
  assertEqualOrThrow(
    (await gw('GET', `/v1/tls/allow?domain=${free.domain}&key=x`)).status,
    403,
    'the proxy is not told without its key',
  );

  // A free name is never guessable from the store's name alone.
  const second = await gw('POST', '/v1/enroll', { body: { name: "Mario's Café & Bar!" } });
  assertOrThrow(second.body.domain !== free.domain, 'two stores of one name get two names');
  const unnamed = await gw('POST', '/v1/enroll', { body: {} });
  assertOrThrow(
    /^store-[0-9a-f]{4}\./.test(unnamed.body.domain),
    'a store with no name is "store"',
  );

  // The fourth free enrollment from one address in an hour is refused.
  result = await gw('POST', '/v1/enroll', { body: {} });
  assertEqualOrThrow(result.status, 429, 'free enrollments are limited per address');

  // A wrong code is refused even though enrollment is open.
  result = await gw('POST', '/v1/enroll', {
    headers: { Authorization: 'Bearer wrong-code-wrong-code-wrong-1' },
    body: { domain: 'b.example.test' },
  });
  assertEqualOrThrow(result.status, 401, 'a wrong setup code is refused');

  // The operator's code gives a paid store, and may take a domain over; a free store may not.
  result = await gw('POST', '/v1/enroll', {
    headers: { Authorization: `Bearer ${CODE}` },
    body: { domain: 'cafe.example.test' },
  });
  assertEqualOrThrow(result.status, 201, 'the operator enrolls a domain');
  assertEqualOrThrow(result.body.plan, 'paid', 'on the paid plan');
  assertEqualOrThrow(result.body.domain, 'cafe.example.test', 'as asked');
  const paid = result.body;
  const again = await new Promise<number>((resolve) => {
    // A fresh address, so the enrollment limit above does not answer first.
    request(port, 'POST', '/v1/enroll', {
      headers: { 'X-Forwarded-For': '203.0.113.9' },
      body: { domain: 'cafe.example.test' },
    }).then((r) => resolve(r.status));
  });
  assertOrThrow(again === 409 || again === 429, `a free store cannot take a domain over: ${again}`);
  result = await gw('POST', '/v1/enroll', {
    headers: { Authorization: `Bearer ${CODE}` },
    body: { domain: 'cafe.example.test' },
  });
  assertEqualOrThrow(result.status, 201, 'the operator can take it over');
  const taken = result.body;
  assertEqualOrThrow(
    (await gw('GET', '/v1/pos/status', { headers: { Authorization: `Bearer ${paid.credential}` } }))
      .status,
    401,
    'and the earlier credential stops working',
  );

  // Nobody may name the operator's free domain or the gateway itself.
  for (const domain of [`mine.${FREE}`, '127.0.0.1', 'sub.127.0.0.1']) {
    result = await gw('POST', '/v1/enroll', {
      headers: { Authorization: `Bearer ${CODE}` },
      body: { domain },
    });
    assertEqualOrThrow(result.status, 400, `refused: ${domain}`);
  }

  // Plans: free stores serve little, and have no API relay.
  const asFree = (url: string, options: any = {}) =>
    request(port, 'GET', url, { host: free.domain, ...options });
  let limited = 0;
  for (let i = 0; i < 12; i += 1) {
    if ((await asFree('/api/v1/status')).status === 429) limited += 1;
  }
  assertOrThrow(limited > 0, 'a free store is limited in requests a minute');
  result = await request(port, 'GET', '/api/integrations/v1/orders', {
    host: taken.domain,
    headers: { Authorization: 'Bearer flo_ik_aaaaaaaaaaaa_bbbbbbbbbbbbbbbb' },
  });
  assertOrThrow(result.status !== 429, 'a paid store is not held to the free limit');

  // The operator's tools.
  assertEqualOrThrow(
    (await gw('GET', '/v1/admin/stores')).status,
    401,
    'the list needs the admin token',
  );
  assertEqualOrThrow(
    (await gw('GET', '/v1/admin/stores', { headers: { Authorization: `Bearer ${CODE}` } })).status,
    401,
    'and the setup code is not it',
  );
  const admin = { headers: { Authorization: `Bearer ${ADMIN}` } };
  result = await gw('GET', '/v1/admin/stores', admin);
  assertEqualOrThrow(result.status, 200, 'the list is served');
  assertOrThrow(
    result.body.stores.length === 4 &&
      result.body.stores.every((s: any) => !('secret_hash' in s) && !('txt_token' in s)),
    'it names stores without a secret',
  );
  result = await gw('PUT', '/v1/admin/plan', {
    ...admin,
    body: { domain: free.domain, plan: 'paid' },
  });
  assertEqualOrThrow(result.status, 200, 'a store moves to the paid plan');
  let remaining = 0;
  for (let i = 0; i < 12; i += 1) {
    if ((await asFree('/api/v1/status')).status === 429) remaining += 1;
  }
  assertEqualOrThrow(remaining, 0, 'and is no longer held to the free limit');
  assertEqualOrThrow(
    (await gw('PUT', '/v1/admin/plan', { ...admin, body: { domain: free.domain, plan: 'gold' } }))
      .status,
    400,
    'an unknown plan is refused',
  );
  assertEqualOrThrow(
    (
      await gw('PUT', '/v1/admin/plan', {
        ...admin,
        body: { domain: 'none.example.test', plan: 'free' },
      })
    ).status,
    404,
    'an unknown store is not found',
  );
  const saved = JSON.parse(fs.readFileSync(path.join(hosted.dir, 'stores.json'), 'utf8'));
  assertEqualOrThrow(
    saved.stores.find((s: any) => s.domain === free.domain).plan,
    'paid',
    'the plan is kept on disk',
  );
  assertEqualOrThrow(
    (fs.statSync(path.join(hosted.dir, 'stores.json')).mode & 0o777).toString(8),
    '600',
    'in a private file',
  );

  // A store saved before plans existed is paid.
  const legacy = JSON.parse(JSON.stringify(saved));
  delete legacy.stores[0].plan;
  await gateway.close();
  fs.writeFileSync(path.join(hosted.dir, 'stores.json'), JSON.stringify(legacy));
  const restarted = new Gateway(
    loadConfig({
      GATEWAY_HOST: '127.0.0.1',
      GATEWAY_PORT: '0',
      GATEWAY_DATA_DIR: hosted.dir,
      GATEWAY_ADMIN_TOKEN: ADMIN,
    }),
    { resolver, tlsProbe: async () => true },
  );
  const port2: number = await restarted.listen();
  result = await request(port2, 'GET', '/v1/admin/stores', {
    headers: { Authorization: `Bearer ${ADMIN}` },
  });
  assertEqualOrThrow(result.body.stores[0].plan, 'paid', 'an older record is a paid store');
  await restarted.close();

  console.log('Hosted gateway tests passed');
  process.exit(0);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
