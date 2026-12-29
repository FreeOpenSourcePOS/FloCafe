import { sanitizeLogTail } from './log-sanitizer';

export const AUDIT_REDACTED = '[REDACTED]';
export const AUDIT_CHANGED = '[changed]';

const MAX_STRING_LENGTH = 300;
const MAX_ARRAY_LENGTH = 50;
const MAX_OBJECT_KEYS = 60;
const MAX_DEPTH = 4;

// Credentials and card data: the value is never stored.
const SECRET_KEY_RE =
  /(^|[-_])(pin|password|passwd|secret|token|api[-_]?key|credentials?|authorization|hash|cvv|cvc|card[-_]?number|pan)($|[-_])|(password|secret|token|apikey|pin[-_]?hash|credential)/i;

// Customer personal data: only ids may be recorded.
const PERSONAL_KEY_RE =
  /^(customer|guest|reservation|delivery|recipient|payer)_?(name|phone|email|address|note|notes)|^(phone|phone_digits|phone_e164|email|address|delivery_address|date_of_birth|dob|birthday|anniversary|nickname|dietary_note|vehicle_plate|plate|call_out_name|order_?label|gst_?in|tax_id|special_instructions)$/i;

const HIDDEN_AUDIT_KEYS = new Set(['ai_base_url']);

export function isSecretKey(key: string): boolean {
  return (
    SECRET_KEY_RE.test(key) && !/[-_](id|set|enabled|count|at|required|required[-_]at)$/i.test(key)
  );
}

/** Setting prefixes owned by dedicated permission-gated routes and never exposed in bulk/scalar settings. */
export function isPrivateSettingsKey(key: string): boolean {
  return (
    key.startsWith('google_drive_') ||
    key.startsWith('dropbox_') ||
    key.startsWith('ai_') ||
    key === 'shift_close_notice_config'
  );
}

export function isPersonalKey(key: string): boolean {
  return PERSONAL_KEY_RE.test(key);
}

function redactString(value: string): string {
  const cleaned = sanitizeLogTail(value);
  return cleaned.length > MAX_STRING_LENGTH ? `${cleaned.slice(0, MAX_STRING_LENGTH)}…` : cleaned;
}

/**
 * Returns a copy of `value` that is safe to persist. `personal` additionally
 * hides every free-text field, for records that describe a customer.
 */
export function redactForAudit(value: unknown, personal = false, depth = 0): unknown {
  if (value === null || value === undefined) return null;
  if (typeof value === 'string') return personal ? AUDIT_REDACTED : redactString(value);
  if (typeof value === 'number' || typeof value === 'boolean') return value;
  if (depth >= MAX_DEPTH) return '…';
  if (Array.isArray(value)) {
    return value.slice(0, MAX_ARRAY_LENGTH).map((v) => redactForAudit(v, personal, depth + 1));
  }
  if (typeof value !== 'object' || Buffer.isBuffer(value)) return null;
  const result: Record<string, unknown> = {};
  for (const [key, child] of Object.entries(value as Record<string, unknown>).slice(
    0,
    MAX_OBJECT_KEYS,
  )) {
    if (isSecretKey(key) || HIDDEN_AUDIT_KEYS.has(key)) {
      result[key] = child === null || child === undefined || child === '' ? null : AUDIT_REDACTED;
    } else if (isPersonalKey(key)) {
      result[key] = child === null || child === undefined || child === '' ? null : AUDIT_REDACTED;
    } else {
      result[key] = redactForAudit(child, personal && !/(^|_)id$/i.test(key), depth + 1);
    }
  }
  return result;
}

const IGNORED_CHANGE_KEYS = new Set(['updated_at', 'created_at']);

function comparable(value: unknown): string {
  if (typeof value === 'boolean') return value ? '1' : '0';
  if (value === null || value === undefined) return '';
  return typeof value === 'object' ? JSON.stringify(value) : String(value);
}

/**
 * Field-level before/after diff of two records. Secret fields, and every field of
 * a personal record, report only that they changed.
 */
export function diffForAudit(
  before: Record<string, unknown> | null | undefined,
  after: Record<string, unknown> | null | undefined,
  personal = false,
): Record<string, { from: unknown; to: unknown }> | null {
  if (!before || !after) return null;
  const changes: Record<string, { from: unknown; to: unknown }> = {};
  for (const key of Object.keys(after)) {
    if (IGNORED_CHANGE_KEYS.has(key) || after[key] === undefined) continue;
    if (comparable(before[key]) === comparable(after[key])) continue;
    const hidden =
      isSecretKey(key) ||
      HIDDEN_AUDIT_KEYS.has(key) ||
      isPersonalKey(key) ||
      (personal && !/(^|_)(id|is_active)$/.test(key));
    changes[key] = hidden
      ? { from: AUDIT_CHANGED, to: AUDIT_CHANGED }
      : {
          from: redactForAudit(before[key], personal),
          to: redactForAudit(after[key], personal),
        };
  }
  return Object.keys(changes).length > 0 ? changes : null;
}
