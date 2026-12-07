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
const {
  checkDns,
  checkDomain,
  createSafeTlsLookup,
  isPublicProbeAddress,
  probeTls,
} = require('../gateway/src/domain-check');
const { createPublicLookupGuard } = require('../shared/public-address');
const { PENDING_CLAIM_TTL_MS, StoreRegistry } = require('../gateway/src/store');
const { WebhookRelay } = require('../gateway/src/webhooks');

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
    { GATEWAY_FREE_DOMAIN: 'a..example.com' },
    { GATEWAY_FREE_DOMAIN: 'a.-b.example.com' },
    {
      GATEWAY_FREE_DOMAIN: `${'a'.repeat(55)}.${'b'.repeat(55)}.${'c'.repeat(55)}.${'d'.repeat(55)}.example.com`,
    },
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
    /^mario-s-cafe-bar-[0-9a-f]{4}\./.test(free.domain) && free.domain.endsWith(`.${FREE}`),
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

  // Nobody may name the operator's free domain (subdomains, apex, or parent) or the gateway itself.
  for (const domain of [`mine.${FREE}`, FREE, 'flopos.test', '127.0.0.1', 'sub.127.0.0.1']) {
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
  for (const rawBody of [null, []]) {
    assertEqualOrThrow(
      (await gw('PUT', '/v1/admin/plan', { ...admin, body: rawBody })).status,
      400,
      `non-object JSON is refused on admin plan: ${JSON.stringify(rawBody)}`,
    );
  }
  const saved = JSON.parse(fs.readFileSync(path.join(hosted.dir, 'stores.json'), 'utf8'));
  assertEqualOrThrow(
    saved.stores.find((s: any) => s.domain === free.domain).plan,
    'paid',
    'the plan is kept on disk',
  );
  if (process.platform !== 'win32') {
    assertEqualOrThrow(
      (fs.statSync(path.join(hosted.dir, 'stores.json')).mode & 0o777).toString(8),
      '600',
      'in a private file',
    );
  }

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

  // Open enrollment squatting protections: pending claims do not fill free capacity,
  // cannot be evicted by unauthenticated callers while unexpired, and expire after PENDING_CLAIM_TTL_MS.
  const openDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flo-hosted-open-'));
  let openClock = Date.now();
  const openDns: Record<string, { cname: string[]; txt: string[][] }> = {};
  const openGateway = new Gateway(
    loadConfig({
      GATEWAY_HOST: '127.0.0.1',
      GATEWAY_PORT: '0',
      GATEWAY_DATA_DIR: openDir,
      GATEWAY_ENROLLMENT_TOKEN: CODE,
      GATEWAY_ADMIN_TOKEN: ADMIN,
      GATEWAY_OPEN_ENROLLMENT: 'true',
      GATEWAY_FREE_DOMAIN: FREE,
      GATEWAY_MAX_FREE_STORES: '1',
      GATEWAY_TRUST_PROXY: 'true',
    }),
    {
      clock: () => openClock,
      verifyIntervalMs: 0,
      tlsProbe: async () => true,
      resolver: {
        resolveCname: async (name: string) => {
          const entry = openDns[name];
          if (!entry?.cname.length) throw new Error('ENODATA');
          return entry.cname;
        },
        resolveTxt: async (name: string) => {
          const domain = name.replace(/^_flo-verify\./, '');
          const entry = openDns[domain];
          if (!entry?.txt.length) throw new Error('ENODATA');
          return entry.txt;
        },
        resolve4: async () => {
          throw new Error('ENODATA');
        },
        resolve6: async () => {
          throw new Error('ENODATA');
        },
      },
    },
  );
  const openPort: number = await openGateway.listen();
  const openReq = (method: string, url: string, options: any = {}) =>
    request(openPort, method, url, options);

  // Apex and parent of FREE cannot be squatted even on open enrollment.
  for (const blocked of [FREE, 'flopos.test']) {
    const res = await openReq('POST', '/v1/enroll', {
      headers: { 'X-Forwarded-For': '198.51.100.1' },
      body: { domain: blocked },
    });
    assertEqualOrThrow(res.status, 400, `open enrollment refuses ${blocked}`);
  }

  // An unverified free claim does not consume maxFreeStores and cannot be evicted
  // by another unauthenticated caller until its 24h claim TTL expires.
  const squat = await openReq('POST', '/v1/enroll', {
    headers: { 'X-Forwarded-For': '198.51.100.2' },
    body: { domain: 'pizzeria.example.test' },
  });
  assertEqualOrThrow(squat.status, 201, 'unverified claim accepted');
  assertEqualOrThrow(openGateway.registry.freeCount(), 0, 'pending claims excluded from freeCount');
  const squatVerify = await openReq('POST', '/v1/pos/verify', {
    headers: { Authorization: `Bearer ${squat.body.credential}` },
  });
  assertEqualOrThrow(squatVerify.body.dns, 'failed', 'unverified claim fails DNS check');

  const earlyEvict = await openReq('POST', '/v1/enroll', {
    headers: { 'X-Forwarded-For': '198.51.100.3' },
    body: { domain: 'pizzeria.example.test' },
  });
  assertEqualOrThrow(
    earlyEvict.status,
    409,
    'unexpired pending claim cannot be evicted without operator authorization',
  );
  assertEqualOrThrow(
    earlyEvict.body.error.code,
    'domain_taken',
    'unexpired pending claim returns domain_taken',
  );
  assertEqualOrThrow(
    (
      await openReq('GET', '/v1/pos/status', {
        headers: { Authorization: `Bearer ${squat.body.credential}` },
      })
    ).status,
    200,
    'active pending credential stays intact before expiry',
  );

  // Never-verified claims expire after PENDING_CLAIM_TTL_MS even after failing verify().
  const stale = await openReq('POST', '/v1/enroll', {
    headers: { 'X-Forwarded-For': '198.51.100.4' },
    body: { domain: 'stale.example.test' },
  });
  assertEqualOrThrow(stale.status, 201, 'second unverified claim accepted');
  const staleVerify = await openReq('POST', '/v1/pos/verify', {
    headers: { Authorization: `Bearer ${stale.body.credential}` },
  });
  assertEqualOrThrow(
    staleVerify.body.dns,
    'failed',
    'stale unverified claim transitions to failed',
  );
  openClock += PENDING_CLAIM_TTL_MS + 1000;
  const listed = await openReq('GET', '/v1/admin/stores', {
    headers: { Authorization: `Bearer ${ADMIN}` },
  });
  assertEqualOrThrow(listed.body.stores.length, 0, 'expired never-verified claims are pruned');
  assertEqualOrThrow(
    (
      await openReq('GET', '/v1/pos/status', {
        headers: { Authorization: `Bearer ${squat.body.credential}` },
      })
    ).status,
    401,
    'expired pending credential is revoked once pruned',
  );

  // Once verified via DNS, a free store counts toward maxFreeStores and cannot be replaced without setup code.
  const verifiedEnroll = await openReq('POST', '/v1/enroll', {
    headers: { 'X-Forwarded-For': '198.51.100.5' },
    body: { domain: 'verified.example.test' },
  });
  assertEqualOrThrow(verifiedEnroll.status, 201, 'enroll domain for verification');
  const secondPending = await openReq('POST', '/v1/enroll', {
    headers: { 'X-Forwarded-For': '198.51.100.8' },
    body: { domain: 'second-pending.example.test' },
  });
  assertEqualOrThrow(secondPending.status, 201, 'enroll second pending claim while capacity open');
  openDns['verified.example.test'] = {
    cname: ['127.0.0.1.'],
    txt: [[verifiedEnroll.body.dns.txt.value]],
  };
  openDns['second-pending.example.test'] = {
    cname: ['127.0.0.1.'],
    txt: [[secondPending.body.dns.txt.value]],
  };
  const verified = await openReq('POST', '/v1/pos/verify', {
    headers: { Authorization: `Bearer ${verifiedEnroll.body.credential}` },
  });
  assertEqualOrThrow(verified.body.dns, 'ok', 'domain verifies');
  assertEqualOrThrow(openGateway.registry.freeCount(), 1, 'verified free store counts');

  const secondVerify = await openReq('POST', '/v1/pos/verify', {
    headers: { Authorization: `Bearer ${secondPending.body.credential}` },
  });
  assertEqualOrThrow(secondVerify.status, 503, 'verify enforces maxFreeStores for pending claims');
  assertEqualOrThrow(secondVerify.body.error.code, 'gateway_full', 'verify returns gateway_full');
  assertEqualOrThrow(
    openGateway.registry.freeCount(),
    1,
    'freeCount does not exceed maxFreeStores',
  );
  assertOrThrow(
    openGateway.registry.byDomain('second-pending.example.test')?.dns !== 'ok',
    'rejected pending claim remains unverified',
  );

  const takeover = await openReq('POST', '/v1/enroll', {
    headers: { 'X-Forwarded-For': '198.51.100.6' },
    body: { domain: 'verified.example.test' },
  });
  assertEqualOrThrow(
    takeover.status,
    409,
    'verified domain returns 409 domain_taken even when full',
  );
  assertEqualOrThrow(takeover.body.error.code, 'domain_taken', 'domain_taken error code');
  const full = await openReq('POST', '/v1/enroll', {
    headers: { 'X-Forwarded-For': '198.51.100.7' },
    body: { name: 'Another Cafe' },
  });
  assertEqualOrThrow(full.status, 503, 'verified free store enforces maxFreeStores');

  // A previously verified free store (>24h old) whose DNS later fails is never pruned,
  // hijacked, or evicted from its free slot, and can re-verify when DNS recovers.
  openClock += PENDING_CLAIM_TTL_MS + 1000;
  const savedDns = openDns['verified.example.test'];
  delete openDns['verified.example.test'];
  const failedRecheck = await openReq('POST', '/v1/pos/verify', {
    headers: { Authorization: `Bearer ${verifiedEnroll.body.credential}` },
  });
  assertEqualOrThrow(failedRecheck.status, 200, 'recheck on verified free store succeeds');
  assertEqualOrThrow(failedRecheck.body.dns, 'failed', 'transient DNS outage sets dns=failed');
  const afterFailureList = await openReq('GET', '/v1/admin/stores', {
    headers: { Authorization: `Bearer ${ADMIN}` },
  });
  assertEqualOrThrow(
    afterFailureList.body.stores.map((s: any) => s.domain).join(','),
    'verified.example.test',
    'verified free store survives pruning while expired unverified pending claim is dropped',
  );
  assertEqualOrThrow(
    openGateway.registry.freeCount(),
    1,
    'verified free store retains its free slot during transient DNS failure',
  );
  assertEqualOrThrow(
    openGateway.registry.pendingFreeCount(),
    0,
    'verified free store is not reclassified as pending on DNS failure',
  );
  const failedTakeover = await openReq('POST', '/v1/enroll', {
    headers: { 'X-Forwarded-For': '198.51.100.9' },
    body: { domain: 'verified.example.test' },
  });
  assertEqualOrThrow(
    failedTakeover.status,
    409,
    'previously verified free store cannot be hijacked while dns=failed',
  );
  const stillFull = await openReq('POST', '/v1/enroll', {
    headers: { 'X-Forwarded-For': '198.51.100.10' },
    body: { name: 'Slot Stealer' },
  });
  assertEqualOrThrow(
    stillFull.status,
    503,
    'another free store cannot steal the slot of a verified store with dns=failed',
  );
  openDns['verified.example.test'] = savedDns;
  const recovered = await openReq('POST', '/v1/pos/verify', {
    headers: { Authorization: `Bearer ${verifiedEnroll.body.credential}` },
  });
  assertEqualOrThrow(recovered.status, 200, 'verified free store can re-verify at capacity');
  assertEqualOrThrow(recovered.body.dns, 'ok', 'verified free store recovers to dns=ok');

  await openGateway.close();

  // Legacy stores.json records omitting verified_at survive pruning even when dns='failed' and >24h old.
  const openStoresPath = path.join(openDir, 'stores.json');
  const legacyOpen = JSON.parse(fs.readFileSync(openStoresPath, 'utf8'));
  delete legacyOpen.stores[0].verified_at;
  legacyOpen.stores[0].dns = 'failed';
  legacyOpen.stores[0].created_at = new Date(openClock - PENDING_CLAIM_TTL_MS * 2).toISOString();
  fs.writeFileSync(openStoresPath, JSON.stringify(legacyOpen));
  const legacyRegistry = new StoreRegistry(openDir, () => openClock + PENDING_CLAIM_TTL_MS * 2);
  const legacyRecord = legacyRegistry.byDomain('verified.example.test')!;
  assertEqualOrThrow(
    legacyRegistry.isPendingClaim(legacyRecord),
    false,
    'legacy pre-upgrade record without verified_at is grandfathered',
  );
  assertEqualOrThrow(
    legacyRegistry.pruneExpired().length,
    0,
    'legacy pre-upgrade failed record (>24h old) survives pruneExpired',
  );
  assertEqualOrThrow(
    legacyRegistry.enroll('verified.example.test', { plan: 'free', replace: false }),
    null,
    'legacy pre-upgrade record cannot be replaced without operator authorization',
  );
  assertEqualOrThrow(
    legacyRegistry.byDomain('verified.example.test')?.id,
    legacyRecord.id,
    'refused enrollment leaves legacy pre-upgrade record untouched',
  );
  const replacedLegacy = legacyRegistry.enroll('verified.example.test', {
    plan: 'paid',
    replace: true,
  });
  assertOrThrow(
    replacedLegacy !== null && replacedLegacy.record.id !== legacyRecord.id,
    'operator authorization can still replace legacy record',
  );

  // Revoking or replacing a store purges its queued webhooks from memory and disk,
  // and stray non-directory files in the webhooks directory do not crash startup.
  const webhookDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flo-hosted-webhooks-'));
  const webhookGateway = new Gateway(
    loadConfig({
      GATEWAY_BIND: '127.0.0.1',
      GATEWAY_PORT: '0',
      GATEWAY_HOST: 'gw.test',
      GATEWAY_FREE_DOMAIN: 'order.gw-sites.test',
      GATEWAY_DATA_DIR: webhookDir,
      GATEWAY_SITE_DIR: path.resolve(__dirname, '../gateway/site'),
      GATEWAY_ENROLLMENT_TOKEN: CODE,
      GATEWAY_ADMIN_TOKEN: ADMIN,
      GATEWAY_TLS_ASK_KEY: 'tls-ask-key-for-hosted-test',
    }),
  );
  const webhookPort = await webhookGateway.listen();
  try {
    const enrolled = await request(webhookPort, 'POST', '/v1/enroll', {
      host: 'gw.test',
      headers: { Authorization: `Bearer ${CODE}` },
      body: { domain: 'revoke-hooks.example.test' },
    });
    assertEqualOrThrow(enrolled.status, 201, 'enroll store for webhook revoke test');
    const storeId = enrolled.body.store_id as string;
    assertEqualOrThrow(
      webhookGateway.webhooks.accept(storeId, {
        provider_id: 'stripe',
        body_base64: Buffer.from('{"id":"evt_revoke"}').toString('base64'),
        headers: {},
        queuedAt: Date.now(),
      }),
      true,
      'queued webhook accepted before revoke',
    );
    const revoked = await request(webhookPort, 'DELETE', '/v1/pos/enrollment', {
      host: 'gw.test',
      headers: { Authorization: `Bearer ${enrolled.body.credential}` },
    });
    assertEqualOrThrow(revoked.status, 200, 'revoke enrollment succeeds');
    assertEqualOrThrow(
      webhookGateway.webhooks.pending(storeId),
      0,
      'revoke clears queued webhooks in memory',
    );
    assertEqualOrThrow(
      fs.existsSync(path.join(webhookDir, 'webhooks', storeId)),
      false,
      'revoke deletes queued webhook files on disk',
    );

    const first = await request(webhookPort, 'POST', '/v1/enroll', {
      host: 'gw.test',
      headers: { Authorization: `Bearer ${CODE}` },
      body: { domain: 'replace-hooks.example.test' },
    });
    const firstId = first.body.store_id as string;
    webhookGateway.webhooks.accept(firstId, {
      provider_id: 'stripe',
      body_base64: Buffer.from('{"id":"evt_replace"}').toString('base64'),
      headers: {},
      queuedAt: Date.now(),
    });
    const replacement = await request(webhookPort, 'POST', '/v1/enroll', {
      host: 'gw.test',
      headers: { Authorization: `Bearer ${CODE}` },
      body: { domain: 'replace-hooks.example.test' },
    });
    assertEqualOrThrow(replacement.status, 201, 'operator domain replacement succeeds');
    assertEqualOrThrow(
      webhookGateway.webhooks.pending(firstId),
      0,
      'domain replacement clears queued webhooks for replaced store',
    );
    assertEqualOrThrow(
      fs.existsSync(path.join(webhookDir, 'webhooks', firstId)),
      false,
      'domain replacement deletes webhook directory for replaced store',
    );

    // Mid-flight webhook body cannot recreate a queue after enrollment revocation.
    const raced = await request(webhookPort, 'POST', '/v1/enroll', {
      host: 'gw.test',
      headers: { Authorization: `Bearer ${CODE}` },
      body: { name: 'race-hooks' },
    });
    assertEqualOrThrow(raced.status, 201, 'enroll verified free store for mid-flight race test');
    const raceId = raced.body.store_id as string;
    const raceDomain = raced.body.domain as string;
    const raceResponse = new Promise<{ status: number; body: string }>((resolve, reject) => {
      const req = http.request(
        {
          hostname: '127.0.0.1',
          port: webhookPort,
          method: 'POST',
          path: `/webhooks/stripe/${raceId}`,
          headers: {
            Host: raceDomain,
            'Content-Type': 'application/json',
            'Transfer-Encoding': 'chunked',
          },
        },
        (res) => {
          const chunks: Buffer[] = [];
          res.on('data', (chunk: Buffer) => chunks.push(chunk));
          res.on('end', () =>
            resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString('utf8') }),
          );
        },
      );
      req.on('error', reject);
      req.write('{"id":"evt_');
      setTimeout(async () => {
        try {
          const revokeRace = await request(webhookPort, 'DELETE', '/v1/pos/enrollment', {
            host: 'gw.test',
            headers: { Authorization: `Bearer ${raced.body.credential}` },
          });
          assertEqualOrThrow(revokeRace.status, 200, 'revoke succeeds while webhook body is open');
          req.end('race"}');
        } catch (err) {
          req.destroy(err as Error);
          reject(err);
        }
      }, 30);
    });
    const raceResult = await raceResponse;
    assertEqualOrThrow(
      raceResult.status,
      404,
      'in-flight webhook for revoked store is rejected with 404 after body completes',
    );
    assertEqualOrThrow(
      webhookGateway.webhooks.pending(raceId),
      0,
      'in-flight webhook does not re-queue for revoked store',
    );
    assertEqualOrThrow(
      fs.existsSync(path.join(webhookDir, 'webhooks', raceId)),
      false,
      'in-flight webhook does not recreate deleted webhook directory on disk',
    );
  } finally {
    await webhookGateway.close();
  }
  const strayDir = path.join(webhookDir, 'webhooks-stray');
  fs.mkdirSync(strayDir, { recursive: true });
  fs.writeFileSync(path.join(strayDir, '.DS_Store'), 'junk');
  const strayRelay = new WebhookRelay(
    strayDir,
    () => false,
    async () => true,
  );
  assertEqualOrThrow(
    strayRelay.pending('.DS_Store'),
    0,
    'WebhookRelay startup ignores non-directory entries like .DS_Store',
  );
  fs.rmSync(webhookDir, { recursive: true, force: true });

  // Domain verification rejects mixed public+private A/AAAA records and blocks non-public TLS probe targets.
  {
    const cfg = loadConfig({
      GATEWAY_HOST: 'gw.example.test',
      GATEWAY_PUBLIC_IPS: '93.184.216.34',
    });
    const probeStore = {
      id: '0123456789abcdef',
      secret_hash: '0'.repeat(64),
      domain: 'mixed.example.test',
      txt_token: 'verify-tok-1',
      dns: 'pending' as const,
      tls: 'unknown' as const,
      checked_at: null,
      detail: null,
      created_at: new Date().toISOString(),
    };
    const mixedDns = await checkDns(probeStore, cfg, {
      resolveCname: async () => [],
      resolveTxt: async () => [['flo-verify=verify-tok-1']],
      resolve4: async () => ['93.184.216.34', '127.0.0.1'],
      resolve6: async () => [],
    });
    assertEqualOrThrow(
      mixedDns.state,
      'failed',
      'checkDns refuses domains with mixed gateway and non-gateway A records',
    );
    assertEqualOrThrow(mixedDns.detail, 'cname_missing', 'mixed records fail pointing check');

    const purePublicDns = await checkDns(probeStore, cfg, {
      resolveCname: async () => {
        throw new Error('ENODATA');
      },
      resolveTxt: async () => [['flo-verify=verify-tok-1']],
      resolve4: async () => ['93.184.216.34'],
      resolve6: async () => {
        throw new Error('ENODATA');
      },
    });
    assertEqualOrThrow(
      purePublicDns.state,
      'ok',
      'IPv4-only gateway public IP record with ENODATA on AAAA passes checkDns',
    );

    const wrongCnameDns = await checkDns(probeStore, cfg, {
      resolveCname: async () => ['other.example.test'],
      resolveTxt: async () => [['flo-verify=verify-tok-1']],
      resolve4: async () => ['93.184.216.34'],
      resolve6: async () => {
        throw new Error('ENODATA');
      },
    });
    assertEqualOrThrow(
      wrongCnameDns.state,
      'failed',
      'non-matching CNAME does not fall back to GATEWAY_PUBLIC_IPS',
    );
    assertEqualOrThrow(
      wrongCnameDns.detail,
      'cname_missing',
      'non-matching CNAME reports cname_missing',
    );

    const transientV6Dns = await checkDns(probeStore, cfg, {
      resolveCname: async () => {
        throw new Error('ENODATA');
      },
      resolveTxt: async () => [['flo-verify=verify-tok-1']],
      resolve4: async () => ['93.184.216.34'],
      resolve6: async () => {
        throw Object.assign(new Error('queryAaaa ETIMEOUT'), { code: 'ETIMEOUT' });
      },
    });
    assertEqualOrThrow(
      transientV6Dns.state,
      'failed',
      'transient AAAA DNS failure fails closed instead of accepting partial A-only answer',
    );

    const transientCnameDns = await checkDns(probeStore, cfg, {
      resolveCname: async () => {
        throw Object.assign(new Error('queryCname ESERVFAIL'), { code: 'ESERVFAIL' });
      },
      resolveTxt: async () => [['flo-verify=verify-tok-1']],
      resolve4: async () => ['93.184.216.34'],
      resolve6: async () => {
        throw new Error('ENODATA');
      },
    });
    assertEqualOrThrow(
      transientCnameDns.state,
      'failed',
      'transient CNAME DNS failure fails closed instead of falling back to public IPs',
    );

    for (const privateAddr of [
      '127.0.0.1',
      '10.0.0.1',
      '169.254.169.254',
      '192.168.1.1',
      '::1',
      'fc00::1',
      '::ffff:127.0.0.1',
      '::ffff:169.254.169.254',
    ]) {
      assertEqualOrThrow(
        isPublicProbeAddress(privateAddr),
        false,
        `TLS probe rejects non-public IP ${privateAddr}`,
      );
    }
    assertEqualOrThrow(isPublicProbeAddress('93.184.216.34'), true, 'public IPv4 is allowed');

    const safeLookup = createSafeTlsLookup(['93.184.216.34']);
    const loopbackErr = await new Promise<Error | null>((resolve) => {
      safeLookup('127.0.0.1', { all: true }, (err: Error | null) => resolve(err));
    });
    assertOrThrow(
      loopbackErr instanceof Error,
      'createSafeTlsLookup rejects loopback targets before TLS connect',
    );
    const unpinnedErr = await new Promise<Error | null>((resolve) => {
      safeLookup('1.1.1.1', { all: true }, (err: Error | null) => resolve(err));
    });
    assertOrThrow(
      unpinnedErr instanceof Error,
      'createSafeTlsLookup rejects public IPs outside configured GATEWAY_PUBLIC_IPS',
    );

    // Explicit empty allowedIps fails closed and undefined lookupOptions does not throw.
    const emptyPinLookup = createSafeTlsLookup([]);
    const emptyPinErr = await new Promise<Error | null>((resolve) => {
      emptyPinLookup('93.184.216.34', undefined as any, (err: Error | null) => resolve(err));
    });
    assertOrThrow(
      emptyPinErr instanceof Error,
      'createSafeTlsLookup([]) fails closed instead of treating empty array as unpinned',
    );

    // Direct IP-literal calls to probeTls fail closed before tls.connect skips lookup.
    assertEqualOrThrow(
      await probeTls('127.0.0.1'),
      false,
      'probeTls fails closed on IPv4 loopback literal',
    );
    assertEqualOrThrow(
      await probeTls('::1'),
      false,
      'probeTls fails closed on IPv6 loopback literal',
    );
    assertEqualOrThrow(
      await probeTls('[::1]'),
      false,
      'probeTls fails closed on bracketed IPv6 literal',
    );

    // checkDomain exercises the matchedViaPublicIps TLS pinning branch against both
    // a public IP outside GATEWAY_PUBLIC_IPS (rejected) and a matching pinned IP (accepted).
    const apexResolver = {
      resolveCname: async () => {
        throw new Error('ENODATA');
      },
      resolveTxt: async () => [['flo-verify=verify-tok-1']],
      resolve4: async () => ['93.184.216.34'],
      resolve6: async () => {
        throw new Error('ENODATA');
      },
    };
    let rejectedLookupError: Error | null = null;
    const reboundResult = await checkDomain(
      { ...probeStore, domain: 'apex.example.test' },
      cfg,
      apexResolver,
      probeTls,
      {
        dnsLookup: (_host: string, _opts: Record<string, unknown>, cb: any) =>
          cb(null, [{ address: '1.1.1.1', family: 4 }]),
        probeWithLookup: (domain: string, lookup: any) =>
          new Promise<boolean>((resolve) => {
            lookup(domain, { all: true }, (err: Error | null) => {
              rejectedLookupError = err;
              resolve(err === null);
            });
          }),
      },
    );
    assertEqualOrThrow(
      reboundResult.dns,
      'ok',
      'checkDomain accepts apex domain pointing at GATEWAY_PUBLIC_IPS',
    );
    assertOrThrow(
      rejectedLookupError instanceof Error,
      'checkDomain TLS pinning rejects public IP outside GATEWAY_PUBLIC_IPS',
    );
    assertEqualOrThrow(
      reboundResult.tls,
      'pending',
      'checkDomain reports tls=pending when pinned TLS lookup rejects unpinned public IP',
    );
    assertEqualOrThrow(
      reboundResult.detail,
      'tls_pending',
      'checkDomain reports tls_pending when pinned TLS lookup fails',
    );

    let acceptedAddresses: Array<{ address: string; family: number }> = [];
    const matchingResult = await checkDomain(
      { ...probeStore, domain: 'apex.example.test' },
      cfg,
      apexResolver,
      probeTls,
      {
        dnsLookup: (_host: string, _opts: Record<string, unknown>, cb: any) =>
          cb(null, [{ address: '93.184.216.34', family: 4 }]),
        probeWithLookup: (domain: string, lookup: any) =>
          new Promise<boolean>((resolve) => {
            lookup(domain, { all: true }, (err: Error | null, addresses: any) => {
              if (!err && Array.isArray(addresses)) acceptedAddresses = addresses;
              resolve(err === null);
            });
          }),
      },
    );
    assertEqualOrThrow(
      matchingResult.tls,
      'ok',
      'checkDomain TLS pinning accepts matching GATEWAY_PUBLIC_IPS address',
    );
    assertEqualOrThrow(
      matchingResult.detail,
      null,
      'checkDomain clears detail when pinned TLS probe succeeds',
    );
    assertEqualOrThrow(
      acceptedAddresses.map((entry) => entry.address).join(','),
      '93.184.216.34',
      'checkDomain pinned TLS lookup returns the configured gateway IP',
    );

    // Non-canonical IPv6 entries in GATEWAY_PUBLIC_IPS match RFC 5952 canonical DNS/lookup results.
    const v6Cfg = loadConfig({
      GATEWAY_HOST: 'gw.example.test',
      GATEWAY_PUBLIC_IPS: '2606:4700:4700:0000::1111, 2606:4700::ABCD',
    });
    assertEqualOrThrow(
      v6Cfg.publicIps.join(','),
      '2606:4700:4700::1111,2606:4700::abcd',
      'loadConfig canonicalizes IPv6 GATEWAY_PUBLIC_IPS entries',
    );
    const v6Dns = await checkDns(
      probeStore,
      { ...v6Cfg, publicIps: ['2606:4700:4700:0000::1111'] },
      {
        resolveCname: async () => {
          throw new Error('ENODATA');
        },
        resolveTxt: async () => [['flo-verify=verify-tok-1']],
        resolve4: async () => {
          throw new Error('ENODATA');
        },
        resolve6: async () => ['2606:4700:4700::1111'],
      },
    );
    assertEqualOrThrow(
      v6Dns.state,
      'ok',
      'checkDns matches canonical IPv6 DNS record against non-canonical GATEWAY_PUBLIC_IPS',
    );
    const v6Guard = createPublicLookupGuard({
      lookup: (_host: string, _opts: Record<string, unknown>, cb: any) =>
        cb(null, [{ address: '2606:4700::abcd', family: 6 }]),
      isPublicAddress: isPublicProbeAddress,
      allowedIps: ['2606:4700::ABCD'],
    });
    const v6GuardResult = await new Promise<{ err: Error | null; addr: unknown }>((resolve) => {
      v6Guard('ipv6.example.test', undefined, (err: Error | null, addr: unknown) =>
        resolve({ err, addr }),
      );
    });
    assertEqualOrThrow(
      v6GuardResult.err,
      null,
      'createPublicLookupGuard matches canonical IPv6 address against uppercase allowedIps',
    );
    assertEqualOrThrow(
      v6GuardResult.addr,
      '2606:4700::abcd',
      'createPublicLookupGuard returns matched canonical IPv6 address with undefined options',
    );
  }

  console.log('Hosted gateway tests passed');
  process.exit(0);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
