/**
 * FloConnect protocol on the POS side, without a network: the shared test vectors (transcript, SAS, key
 * wrapping, report encryption), canonical queries, Server URL rules, the envelope helpers, and the POS's
 * own pairing limits (protocol 5.2).
 *
 * Usage: tsx --tsconfig tests/tsconfig.json -r ./tests/register-tsx.cjs tests/connect-protocol.test.ts
 */
import { createECDH, hkdfSync } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { assertEqualOrThrow, assertOrThrow } from './helpers/test-setup';
import {
  LIMITS,
  b64u,
  canonicalQuery,
  commitment,
  fromB64u,
  fromHex,
  isB64uLen,
  keyId,
  normalizeCode,
  normalizeServerUrl,
  pairCtx,
  parseCredential,
  parseDeviceToken,
  parseFrame,
  qrHostNeedsConfirm,
  queryHash,
  replyFail,
  reportAad,
  sameOrigin,
  sas,
  sha256,
  toHex,
  transcriptHash,
  utf8,
  wrapAadManual,
  wrapAadQr,
  wrapSaltQr,
} from '../shared/connect-protocol';
import {
  encryptReport,
  newPairKeyPair,
  open,
  randomNonce,
  wrapForManual,
  wrapForQr,
} from '../main/services/connect/crypto';
import { PairingError, PosPairing } from '../main/services/connect/pairing';

const vectors = JSON.parse(
  fs.readFileSync(path.join(__dirname, 'fixtures', 'connect-vectors.json'), 'utf8'),
);

async function expectPairingError(
  work: () => Promise<unknown> | void,
  code: string,
  label: string,
) {
  try {
    await work();
  } catch (error) {
    assertOrThrow(error instanceof PairingError, `${label}: a PairingError`);
    assertEqualOrThrow((error as PairingError).code, code, label);
    return;
  }
  throw new Error(`${label}: expected ${code}`);
}

async function main() {
  // ── Codes and queries ─────────────────────────────────────────────────────
  for (const c of vectors.code.normalize) {
    assertEqualOrThrow(normalizeCode(c.in), c.out, `normalizeCode(${JSON.stringify(c.in)})`);
  }
  for (const q of vectors.query) {
    assertEqualOrThrow(canonicalQuery(q.in), q.canonical, `canonical query ${q.canonical}`);
    assertEqualOrThrow(toHex(await queryHash(q.in)), q.hash_hex, `query hash ${q.canonical}`);
  }
  for (const bad of [{ limit: -1 }, { limit: 1.5 }, { view: { a: 1 } }]) {
    let threw = false;
    try {
      canonicalQuery(bad as Record<string, unknown>);
    } catch {
      threw = true;
    }
    assertOrThrow(threw, `a malformed query is refused: ${JSON.stringify(bad)}`);
  }

  // ── Manual route vectors ──────────────────────────────────────────────────
  const v = vectors.pairing;
  const skb = createECDH('prime256v1');
  skb.setPrivateKey(Buffer.from(v.skb_hex, 'hex'));
  const ska = createECDH('prime256v1');
  ska.setPrivateKey(Buffer.from(v.ska_hex, 'hex'));
  assertEqualOrThrow(b64u(new Uint8Array(skb.getPublicKey())), v.pkb, 'pkb from the vector key');
  assertEqualOrThrow(b64u(new Uint8Array(ska.getPublicKey())), v.pka, 'pka from the vector key');
  const ctx = pairCtx({
    proto: v.proto,
    host: v.host,
    storeId: v.store_id,
    deviceId: v.device_id,
    code: v.code,
    deviceName: v.device_name,
    platform: v.platform,
  });
  assertEqualOrThrow(toHex(ctx), v.ctx_hex, 'ctx bytes');
  const pka = fromB64u(v.pka);
  const pkb = fromB64u(v.pkb);
  const na = fromB64u(v.na);
  const nb = fromB64u(v.nb);
  assertEqualOrThrow(toHex(await commitment(ctx, pkb, nb)), v.commit_hex, 'commitment');
  const t = await transcriptHash(ctx, pka, pkb, na, nb);
  assertEqualOrThrow(toHex(t), v.t_hex, 'transcript hash');
  assertEqualOrThrow(await sas(t), v.sas, 'the six-digit number');
  const z = new Uint8Array(skb.computeSecret(pka));
  assertEqualOrThrow(toHex(z), v.z_hex, 'ECDH secret');
  assertEqualOrThrow(toHex(new Uint8Array(ska.computeSecret(pkb))), v.z_hex, 'from either side');
  const w = new Uint8Array(hkdfSync('sha256', z, t, 'floconnect-wrap-v2', 32));
  assertEqualOrThrow(toHex(w), v.w_hex, 'wrap key');
  const aad = wrapAadManual(v.store_id, v.device_id, v.key_id);
  assertEqualOrThrow(toHex(aad), v.wrap_aad_hex, 'wrap AAD');
  const wrappedBytes = fromB64u(v.wrapped_key);
  const kDev = open(w, wrappedBytes.slice(0, 12), wrappedBytes.slice(12), aad);
  assertEqualOrThrow(toHex(kDev), v.k_dev_hex, 'the vector wrapped key unwraps');
  assertEqualOrThrow(await keyId(kDev), v.key_id, 'key id');

  // ── QR route vectors ──────────────────────────────────────────────────────
  const q = vectors.qr;
  const p = fromHex(q.p_hex);
  assertEqualOrThrow(toHex(wrapSaltQr(q.store_id, q.key_id)), q.salt_hex, 'QR salt');
  const wq = new Uint8Array(
    hkdfSync('sha256', p, wrapSaltQr(q.store_id, q.key_id), 'floconnect-wrap-v1', 32),
  );
  assertEqualOrThrow(toHex(wq), q.w_hex, 'QR wrap key');
  assertEqualOrThrow(toHex(wrapAadQr(q.store_id, q.key_id)), q.aad_hex, 'QR AAD');
  const qrWrapped = fromB64u(q.wrapped_key);
  assertEqualOrThrow(
    toHex(open(wq, qrWrapped.slice(0, 12), qrWrapped.slice(12), wrapAadQr(q.store_id, q.key_id))),
    q.k_dev_hex,
    'the vector QR key unwraps',
  );

  // ── Report vector ─────────────────────────────────────────────────────────
  const r = vectors.report;
  const reportAadBytes = await reportAad(r.store_id, r.device_id, r.key_id, r.rid, r.query);
  assertEqualOrThrow(toHex(reportAadBytes), r.aad_hex, 'report AAD');
  const ct = fromB64u(r.ct);
  const plain = open(fromHex(r.k_dev_hex), fromB64u(r.nonce), ct, reportAadBytes);
  assertEqualOrThrow(new TextDecoder().decode(plain), r.plaintext, 'the vector report decrypts');
  for (const wrongAad of [
    await reportAad(r.store_id, 'ffffffffffffffff', r.key_id, r.rid, r.query),
    await reportAad(r.store_id, r.device_id, r.key_id, r.rid, { ...r.query, limit: 11 }),
    await reportAad(r.store_id, r.device_id, r.key_id, 'AAAAAAAAAAAAAAAAAAAAAA', r.query),
  ]) {
    let failed = false;
    try {
      open(fromHex(r.k_dev_hex), fromB64u(r.nonce), ct, wrongAad);
    } catch {
      failed = true;
    }
    assertOrThrow(failed, 'a report does not decrypt under another device, query or request id');
  }

  // ── What this POS builds ──────────────────────────────────────────────────
  const storeId = '0123456789abcdef01234567';
  const qrWrap = await wrapForQr(storeId);
  assertEqualOrThrow(fromB64u(qrWrap.wrappedKey).length, 60, 'a wrapped key is 60 bytes');
  const unwrapped = (() => {
    const key = new Uint8Array(
      hkdfSync('sha256', qrWrap.p, wrapSaltQr(storeId, qrWrap.keyId), 'floconnect-wrap-v1', 32),
    );
    const bytes = fromB64u(qrWrap.wrappedKey);
    return open(key, bytes.slice(0, 12), bytes.slice(12), wrapAadQr(storeId, qrWrap.keyId));
  })();
  assertEqualOrThrow(toHex(unwrapped), toHex(qrWrap.kDev), 'the phone unwraps the QR key with k');
  assertEqualOrThrow(await keyId(qrWrap.kDev), qrWrap.keyId, 'the key id fingerprints K_dev');

  const rid = b64u(randomNonce());
  const query = { view: 'sales', date: '2026-12-04', limit: 10 };
  const sealed = await encryptReport({
    storeId,
    deviceId: v.device_id,
    kDev: qrWrap.kDev,
    keyId: qrWrap.keyId,
    rid: b64u(fromB64u(rid).slice(0, 16)),
    query,
    result: { total: 1 },
  });
  assertEqualOrThrow(sealed.enc, 1, 'an encrypted reply is version 1');
  const opened = open(
    qrWrap.kDev,
    fromB64u(sealed.n),
    fromB64u(sealed.ct),
    await reportAad(storeId, v.device_id, qrWrap.keyId, rid, query),
  );
  assertEqualOrThrow(JSON.parse(new TextDecoder().decode(opened)).result.total, 1, 'and decrypts');

  // ── Envelope helpers ──────────────────────────────────────────────────────
  assertEqualOrThrow(parseFrame('not json'), null, 'garbage is not a frame');
  assertEqualOrThrow(parseFrame('{"v":2,"id":"a","type":"x"}'), null, 'only version 1 frames');
  assertEqualOrThrow(
    parseFrame(JSON.stringify({ v: 1, id: '', type: 'x' })),
    null,
    'an id is required',
  );
  const request = parseFrame(JSON.stringify({ v: 1, id: 'a', type: 'hello', payload: {} }));
  assertEqualOrThrow(request?.kind, 'request', 'a request parses');
  const failed = parseFrame(JSON.stringify({ v: 1, type: 'reply', re: 'a', ok: false }));
  assertEqualOrThrow(
    failed?.kind === 'reply' && !failed.reply.ok && failed.reply.error.code,
    'bad_reply',
    'a failed reply without an error becomes bad_reply',
  );
  assertEqualOrThrow(replyFail('a', 'bad_request', 'no').ok, false, 'replyFail builds a failure');
  assertEqualOrThrow(
    parseCredential(`flo_cn_${storeId}_${'a'.repeat(43)}`)?.storeId,
    storeId,
    'credential shape',
  );
  assertEqualOrThrow(parseCredential('flo_cn_x_y'), null, 'a bad credential is refused');
  assertEqualOrThrow(
    parseDeviceToken(`flo_dv_${storeId}_${v.device_id}_${'a'.repeat(43)}`)?.deviceId,
    v.device_id,
    'device token shape',
  );
  assertOrThrow(isB64uLen(b64u(new Uint8Array(16)), 16), 'a 16-byte value is 22 characters');
  assertOrThrow(!isB64uLen('AAAA', 16), 'a short value is not');
  assertOrThrow(
    toHex(await sha256(utf8('abc'))).startsWith('ba7816bf'),
    'sha256 is the standard one',
  );

  // ── Server URL ────────────────────────────────────────────────────────────
  const good = normalizeServerUrl(' https://Connect.Flo.Best/ ');
  assertOrThrow(good.ok && good.origin === 'https://connect.flo.best', 'an origin is normalised');
  for (const [input, expected] of [
    ['https://123.cafe', 'https://123.cafe'],
    ['https://42.de', 'https://42.de'],
  ] as const) {
    const result = normalizeServerUrl(input);
    assertOrThrow(
      result.ok && result.origin === expected,
      `${input} is accepted as a valid domain`,
    );
  }
  for (const [input, reason] of [
    ['', 'empty'],
    ['connect.flo.best', 'invalid'],
    ['https://localhost.', 'invalid'],
    ['https://intranet.', 'invalid'],
    ['https://connect.flo.best.', 'invalid'],
    ['https://.intranet', 'invalid'],
    ['https://foo..bar', 'invalid'],
    ['http://connect.flo.best', 'not_https'],
    ['https://user:pw@connect.flo.best', 'userinfo'],
    ['https://connect.flo.best/path', 'not_bare_origin'],
    ['https://connect.flo.best/?a=1', 'not_bare_origin'],
    ['https://connect.flo.best/#x', 'not_bare_origin'],
    ['https://192.168.1.5', 'ip_literal'],
    ['https://[::1]', 'ip_literal'],
    ['https://0x7f.1', 'ip_literal'],
    ['https://0x7f000001', 'ip_literal'],
    ['https://123.456', 'ip_literal'],
    ['https://localhost', 'localhost'],
    ['https://printer', 'localhost'],
    ['https://a.localhost', 'localhost'],
    ['https://printer.local', 'localhost'],
    ['https://metadata.google.internal', 'localhost'],
  ] as const) {
    const result = normalizeServerUrl(input);
    assertOrThrow(
      !result.ok && result.reason === reason,
      `${input || '(empty)'} is refused: ${reason}`,
    );
  }
  assertOrThrow(
    !qrHostNeedsConfirm('connect.flo.best', null),
    'the default host needs no confirmation',
  );
  assertOrThrow(qrHostNeedsConfirm('evil.example', null), 'another host does');
  assertOrThrow(!qrHostNeedsConfirm('my.example', 'https://my.example'), 'the saved host does not');
  assertOrThrow(sameOrigin('https://a.example', 'https://a.example/x'), 'same origin');
  assertOrThrow(sameOrigin('https://a.example', 'https://b.example/x') === false, 'another origin');

  // ── POS-side pairing limits ───────────────────────────────────────────────
  let clock = 1_000_000;
  let stored: number[] = [];
  const claimLog = { read: () => [...stored], write: (log: number[]) => (stored = [...log]) };
  const host = 'connect.flo.best';
  const attemptId = (n: number) => storeId + n.toString(16).padStart(16, '0');
  const claim = (pairing: PosPairing, n: number) =>
    pairing.onClaim({
      attemptId: attemptId(n),
      deviceId: n.toString(16).padStart(16, '0'),
      deviceName: 'Ana’s Phone',
      platform: 'ios',
    });
  const pairing = new PosPairing(storeId, host, claimLog, () => clock);

  await expectPairingError(
    () => claim(pairing, 1),
    'pair_unavailable',
    'no claim before pair.open',
  );
  pairing.sessionOpened('7K3M9Q2X', clock + 300_000);
  await expectPairingError(
    () =>
      pairing.onClaim({
        attemptId: 'f'.repeat(40),
        deviceId: '0'.repeat(16),
        deviceName: 'x',
        platform: 'ios',
      }),
    'bad_request',
    'an attempt id of another store is refused',
  );
  await expectPairingError(
    () =>
      pairing.onClaim({
        attemptId: attemptId(1),
        deviceId: 'zz',
        deviceName: 'x',
        platform: 'ios',
      }),
    'bad_request',
    'a malformed device id is refused',
  );
  const commit = await claim(pairing, 1);
  assertEqualOrThrow(commit.length, 64, 'a claim is answered with a commitment');
  assertEqualOrThrow(pairing.current()?.sas, null, 'no number before the phone reveals');
  await expectPairingError(() => claim(pairing, 2), 'pair_unavailable', 'one outstanding attempt');
  await expectPairingError(
    () => pairing.approve(attemptId(1)),
    'pair_unavailable',
    'no approval before the reveal',
  );

  // A relay that tries two (pka, Na) pairs gets only the first.
  const phone = newPairKeyPair();
  const phoneNonce = randomNonce();
  const revealed = await pairing.onReveal(attemptId(1), b64u(phone.publicKey), b64u(phoneNonce));
  await expectPairingError(
    () => pairing.onReveal(attemptId(1), b64u(newPairKeyPair().publicKey), b64u(randomNonce())),
    'pair_unavailable',
    'only the first reveal counts',
  );
  const view = pairing.current();
  assertOrThrow(
    view !== null && /^\d{6}$/.test(view.sas ?? ''),
    'the number is shown after the reveal',
  );
  // The phone computes the same number from what it sent and received.
  const phoneCtx = pairCtx({
    proto: 1,
    host,
    storeId,
    deviceId: (1).toString(16).padStart(16, '0'),
    code: '7K3M9Q2X',
    deviceName: 'Ana’s Phone',
    platform: 'ios',
  });
  assertEqualOrThrow(
    toHex(await commitment(phoneCtx, fromB64u(revealed.pkb), fromB64u(revealed.nb))),
    commit,
    'the phone verifies the commitment',
  );
  const phoneT = await transcriptHash(
    phoneCtx,
    phone.publicKey,
    fromB64u(revealed.pkb),
    phoneNonce,
    fromB64u(revealed.nb),
  );
  assertEqualOrThrow(await sas(phoneT), view!.sas, 'both sides show the same number');

  const approved = await pairing.approve(attemptId(1));
  const phoneKey = new Uint8Array(
    hkdfSync(
      'sha256',
      new Uint8Array(phone.ecdh.computeSecret(fromB64u(revealed.pkb))),
      phoneT,
      'floconnect-wrap-v2',
      32,
    ),
  );
  const wrappedKey = fromB64u(approved.wrappedKey);
  assertEqualOrThrow(
    toHex(
      open(
        phoneKey,
        wrappedKey.slice(0, 12),
        wrappedKey.slice(12),
        wrapAadManual(storeId, approved.deviceId, approved.keyId),
      ),
    ),
    toHex(approved.kDev),
    'the phone unwraps the key it was given',
  );
  await expectPairingError(() => claim(pairing, 3), 'pair_unavailable', 'approval burns the code');

  // Three attempts per code, counted on the POS; the fourth burns it.
  pairing.sessionOpened('AAAAAAAA', clock + 300_000);
  for (const n of [10, 11, 12]) {
    await claim(pairing, n);
    pairing.socketLost();
  }
  await expectPairingError(
    () => claim(pairing, 13),
    'pair_unavailable',
    'a fourth attempt is refused',
  );
  await expectPairingError(
    () => claim(pairing, 14),
    'pair_unavailable',
    'and the code stays burned',
  );

  // A reconnect does not reset the count: a second PosPairing over the same log still counts per code.
  pairing.sessionOpened('BBBBBBBB', clock + 300_000);
  await claim(pairing, 20);
  pairing.reject(attemptId(20));
  await expectPairingError(() => claim(pairing, 21), 'pair_unavailable', 'reject burns the code');

  // An attempt dies at its own 120 s deadline, whatever the server says.
  pairing.sessionOpened('CCCCCCCC', clock + 600_000);
  await claim(pairing, 30);
  clock += LIMITS.attemptDeadlineMs + 1;
  assertEqualOrThrow(pairing.current(), null, 'an attempt ends at its own deadline');
  await expectPairingError(
    () => pairing.onReveal(attemptId(30), b64u(phone.publicKey), b64u(phoneNonce)),
    'pair_unavailable',
    'no reveal after the deadline',
  );

  // The session expires with its code.
  pairing.sessionOpened('DDDDDDDD', clock + 1000);
  clock += 1001;
  await expectPairingError(
    () => claim(pairing, 40),
    'pair_unavailable',
    'an expired code takes no claims',
  );

  // 20 accepted claims in 24 hours over all codes; a restart (a new object over the same log) keeps the count.
  stored = [];
  let day = new PosPairing(storeId, host, claimLog, () => clock);
  let accepted = 0;
  for (let n = 100; accepted < LIMITS.posClaimsPerDay; n += 1) {
    if (accepted % 2 === 0) {
      day = new PosPairing(storeId, host, claimLog, () => clock);
    }
    day.sessionOpened(`E${String(n).padStart(7, '0')}`, clock + 300_000);
    await claim(day, n);
    day.burn();
    accepted += 1;
    clock += 60_000;
  }
  day.sessionOpened('FFFFFFFF', clock + 300_000);
  await expectPairingError(
    () => claim(day, 999),
    'rate_limited',
    'the 21st claim in a day is refused',
  );
  clock += 86_400_000;
  day.sessionOpened('GGGGGGGG', clock + 300_000);
  await claim(day, 1000);
  assertOrThrow(true, 'claims are accepted again after a day');

  // A reveal with a point that is not on the curve ends the attempt.
  day.sessionOpened('HHHHHHHH', clock + 300_000);
  day.burn();
  day.sessionOpened('HHHHHHHH', clock + 300_000);
  await claim(day, 1001).catch(() => undefined);
  const badPoint = new Uint8Array(65);
  badPoint[0] = 4;
  await expectPairingError(
    () => day.onReveal(attemptId(1001), b64u(badPoint), b64u(randomNonce())),
    'bad_request',
    'an invalid key is refused',
  );

  const manual = await wrapForManual({
    storeId,
    deviceId: v.device_id,
    ecdh: skb,
    pka,
    t,
  });
  assertEqualOrThrow(await keyId(manual.kDev), manual.keyId, 'a manual wrap fingerprints its key');

  console.log('FloConnect protocol tests passed');
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
