/**
 * Payload builders for published-standard payment QR codes (Manual-confirm methods). They only
 * produce the text a customer's banking app scans; FloCafe never learns that a payment happened.
 */

export type QrPayloadResult = { ok: true; payload: string } | { ok: false; error: string };

const fail = (error: string): QrPayloadResult => ({ ok: false, error });

/** CRC-16/CCITT-FALSE (poly 0x1021, init 0xFFFF) as used by EMVCo merchant-presented QR. */
export function crc16Ccitt(text: string): string {
  let crc = 0xffff;
  for (const byte of new TextEncoder().encode(text)) {
    crc ^= byte << 8;
    for (let bit = 0; bit < 8; bit += 1) {
      crc = crc & 0x8000 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
    }
  }
  return crc.toString(16).toUpperCase().padStart(4, '0');
}

const byteLength = (value: string) => new TextEncoder().encode(value).length;
const tlv = (id: string, value: string) =>
  `${id}${String(byteLength(value)).padStart(2, '0')}${value}`;
const withCrc = (body: string) => {
  const open = `${body}6304`;
  return `${open}${crc16Ccitt(open)}`;
};

/** CPF, CNPJ, phone (+55), e-mail or random (EVP) key: all ASCII. */
const PIX_KEY =
  /^(?:\d{11}|[A-Za-z0-9]{14}|\+55\d{10,11}|[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}|[0-9a-fA-F]{8}(?:-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12})$/;

const MAJOR_AMOUNT = /^\d{1,10}(\.\d{1,2})?$/;

/** UPI deep link (NPCI linking specification). INR only. */
export function upiPayload(input: {
  payeeAddress: string;
  payeeName: string;
  amount?: string;
  note?: string;
  reference?: string;
}): QrPayloadResult {
  if (!/^[A-Za-z0-9._-]{2,256}@[A-Za-z0-9.-]{2,64}$/.test(input.payeeAddress))
    return fail('invalid_upi_address');
  if (!input.payeeName.trim()) return fail('payee_name_required');
  if (input.amount !== undefined && !MAJOR_AMOUNT.test(input.amount)) return fail('invalid_amount');
  const query = new URLSearchParams({
    pa: input.payeeAddress,
    pn: input.payeeName.trim().slice(0, 99),
  });
  if (input.amount !== undefined) query.set('am', input.amount);
  query.set('cu', 'INR');
  if (input.note) query.set('tn', input.note.slice(0, 80));
  if (input.reference) query.set('tr', input.reference.slice(0, 35));
  return { ok: true, payload: `upi://pay?${query.toString().replace(/\+/g, '%20')}` };
}

const asciiUpper = (value: string, max: number) =>
  value
    .normalize('NFD')
    .replace(/[^\x20-\x7e]/g, '')
    .trim()
    .slice(0, max)
    .toUpperCase();

/** PIX static BR Code (Banco Central do Brasil). BRL only. */
export function pixPayload(input: {
  key: string;
  merchantName: string;
  merchantCity: string;
  amount?: string;
  transactionId?: string;
}): QrPayloadResult {
  const key = input.key.trim();
  if (!PIX_KEY.test(key) || byteLength(key) > 77) return fail('invalid_pix_key');
  const name = asciiUpper(input.merchantName, 25);
  const city = asciiUpper(input.merchantCity, 15);
  if (!name || !city) return fail('merchant_name_and_city_required');
  if (
    input.amount !== undefined &&
    (!MAJOR_AMOUNT.test(input.amount) || Number(input.amount) <= 0)
  ) {
    return fail('invalid_amount');
  }
  const transactionId = input.transactionId
    ? input.transactionId.replace(/[^A-Za-z0-9]/g, '').slice(0, 25)
    : '***';
  const body =
    tlv('00', '01') +
    tlv('26', tlv('00', 'br.gov.bcb.pix') + tlv('01', key)) +
    tlv('52', '0000') +
    tlv('53', '986') +
    (input.amount === undefined ? '' : tlv('54', Number(input.amount).toFixed(2))) +
    tlv('58', 'BR') +
    tlv('59', name) +
    tlv('60', city) +
    tlv('62', tlv('05', transactionId || '***'));
  return { ok: true, payload: withCrc(body) };
}

/** PromptPay credit transfer (Bank of Thailand / EMVCo). THB only. `target` is a phone or 13-digit ID. */
export function promptPayPayload(input: { target: string; amount?: string }): QrPayloadResult {
  const digits = input.target.replace(/[\s-]/g, '');
  let proxy: string;
  if (/^0\d{9}$/.test(digits)) proxy = tlv('01', `0066${digits.slice(1)}`);
  else if (/^\+66\d{9}$/.test(digits)) proxy = tlv('01', `0066${digits.slice(3)}`);
  else if (/^\d{13}$/.test(digits)) proxy = tlv('02', digits);
  else return fail('invalid_promptpay_target');
  if (
    input.amount !== undefined &&
    (!MAJOR_AMOUNT.test(input.amount) || Number(input.amount) <= 0)
  ) {
    return fail('invalid_amount');
  }
  const body =
    tlv('00', '01') +
    tlv('01', input.amount === undefined ? '11' : '12') +
    tlv('29', tlv('00', 'A000000677010111') + proxy) +
    tlv('53', '764') +
    (input.amount === undefined ? '' : tlv('54', Number(input.amount).toFixed(2))) +
    tlv('58', 'TH');
  return { ok: true, payload: withCrc(body) };
}
