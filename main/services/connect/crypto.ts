/** FloConnect POS-side crypto with Node `crypto`: key wrapping, the pairing ECDH, and report encryption. */
import {
  createCipheriv,
  createDecipheriv,
  createECDH,
  hkdfSync,
  randomBytes,
  type ECDH,
} from 'node:crypto';
import {
  SIZES,
  b64u,
  keyId,
  reportAad,
  utf8,
  wrapAadManual,
  wrapAadQr,
  wrapSaltQr,
  type Bytes,
  type EncReport,
} from '../../../shared/connect-protocol';

const TAG_BYTES = 16;

function seal(key: Bytes, plaintext: Bytes, aad: Bytes): { nonce: Bytes; sealed: Bytes } {
  const nonce = randomBytes(SIZES.nonceGcm);
  const cipher = createCipheriv('aes-256-gcm', key, nonce);
  cipher.setAAD(aad);
  const sealed = Buffer.concat([cipher.update(plaintext), cipher.final(), cipher.getAuthTag()]);
  return { nonce: new Uint8Array(nonce), sealed: new Uint8Array(sealed) };
}

export function open(key: Bytes, nonce: Bytes, sealed: Bytes, aad: Bytes): Bytes {
  const decipher = createDecipheriv('aes-256-gcm', key, nonce);
  decipher.setAAD(aad);
  decipher.setAuthTag(sealed.slice(sealed.length - TAG_BYTES));
  return new Uint8Array(
    Buffer.concat([decipher.update(sealed.slice(0, sealed.length - TAG_BYTES)), decipher.final()]),
  );
}

function wrapped(nonce: Bytes, sealed: Bytes): string {
  return b64u(new Uint8Array([...nonce, ...sealed]));
}

export function newDeviceKey(): Bytes {
  return new Uint8Array(randomBytes(SIZES.kDev));
}

export type QrWrap = { kDev: Bytes; keyId: string; wrappedKey: string; p: Bytes };

/** QR route: a fresh K_dev wrapped under the QR secret P (which never leaves the POS except in the QR). */
export async function wrapForQr(storeId: string): Promise<QrWrap> {
  const kDev = newDeviceKey();
  const p = new Uint8Array(randomBytes(SIZES.pSecret));
  const kid = await keyId(kDev);
  const w = new Uint8Array(
    hkdfSync('sha256', p, wrapSaltQr(storeId, kid), 'floconnect-wrap-v1', 32),
  );
  const { nonce, sealed } = seal(w, kDev, wrapAadQr(storeId, kid));
  return { kDev, keyId: kid, wrappedKey: wrapped(nonce, sealed), p };
}

export type PairKeyPair = { ecdh: ECDH; publicKey: Bytes };

export function newPairKeyPair(): PairKeyPair {
  const ecdh = createECDH('prime256v1');
  ecdh.generateKeys();
  return { ecdh, publicKey: new Uint8Array(ecdh.getPublicKey()) };
}

export function randomNonce(): Bytes {
  return new Uint8Array(randomBytes(SIZES.nonceSas));
}

/** Manual route: K_dev wrapped under HKDF(ECDH(skb, pka), salt = T). Throws if `pka` is not a point on the curve. */
export async function wrapForManual(input: {
  storeId: string;
  deviceId: string;
  ecdh: ECDH;
  pka: Bytes;
  t: Bytes;
}): Promise<{ kDev: Bytes; keyId: string; wrappedKey: string }> {
  const kDev = newDeviceKey();
  const kid = await keyId(kDev);
  const z = new Uint8Array(input.ecdh.computeSecret(input.pka));
  const w = new Uint8Array(hkdfSync('sha256', z, input.t, 'floconnect-wrap-v2', 32));
  const { nonce, sealed } = seal(w, kDev, wrapAadManual(input.storeId, input.deviceId, kid));
  return { kDev, keyId: kid, wrappedKey: wrapped(nonce, sealed) };
}

/** Encrypts `{ result }` for one device, bound to this request by the AAD. */
export async function encryptReport(input: {
  storeId: string;
  deviceId: string;
  kDev: Bytes;
  keyId: string;
  rid: string;
  query: Record<string, unknown>;
  result: unknown;
}): Promise<EncReport> {
  const aad = await reportAad(input.storeId, input.deviceId, input.keyId, input.rid, input.query);
  const { nonce, sealed } = seal(input.kDev, utf8(JSON.stringify({ result: input.result })), aad);
  return { enc: 1, kid: input.keyId, n: b64u(nonce), ct: b64u(sealed) };
}
