/**
 * Privacy rules for read tools. Tools build their output from explicit field lists; this module
 * is the second line of defence. Contact data, credentials, payment references and free-text notes
 * never reach the model, whatever the user's permissions.
 */

const SENSITIVE_TOKENS = new Set([
  'phone',
  'mobile',
  'tel',
  'whatsapp',
  'email',
  'mail',
  'address',
  'pin',
  'password',
  'passcode',
  'hash',
  'salt',
  'token',
  'secret',
  'credential',
  'credentials',
  'apikey',
  'key',
  'note',
  'notes',
  'instruction',
  'instructions',
  'comment',
  'comments',
  'reason',
  'reference',
  'transactionid',
  'iban',
  'card',
]);

function keyTokens(key: string): string[] {
  return key
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
}

export function isSensitiveKey(key: string): boolean {
  const tokens = keyTokens(key);
  if (tokens.some((token) => SENSITIVE_TOKENS.has(token))) return true;
  const joined = tokens.join('');
  return (
    joined.includes('transactionid') || joined.includes('apikey') || joined.includes('pinhash')
  );
}

const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
const PHONE_RE = /(?<![\w])\+?\d[\d\s().-]{5,}\d(?![\w])/g;
const CONTROL_RE = new RegExp(
  '[\\u0000-\\u001f\\u007f\\u200b-\\u200f\\u2028-\\u202e\\u2060-\\u206f\\ufeff]',
  'g',
);

/** Names and titles are data, not instructions: strip control characters, contact details and length. */
export function safeText(value: unknown, maxLength = 120): string {
  if (typeof value !== 'string') return '';
  return value
    .replace(CONTROL_RE, ' ')
    .replace(EMAIL_RE, '[removed]')
    .replace(PHONE_RE, '[removed]')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLength);
}

/** Drops sensitive keys at every depth and masks e-mail addresses left in any string. */
export function scrubOutput<T>(value: T): T {
  if (typeof value === 'string') return value.replace(EMAIL_RE, '[removed]') as T;
  if (Array.isArray(value)) return value.map((entry) => scrubOutput(entry)) as T;
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
      if (isSensitiveKey(key)) continue;
      out[key] = scrubOutput(entry);
    }
    return out as T;
  }
  return value;
}
