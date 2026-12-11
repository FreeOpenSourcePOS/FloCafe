import { getDatabase, getSettingValue, now } from '../db';
import { getBirthdayPerk } from './birthday-perk';

type Db = ReturnType<typeof getDatabase>;

export class ProfileError extends Error {
  readonly statusCode: number;
  constructor(statusCode: number, message: string) {
    super(message);
    this.statusCode = statusCode;
  }
}

const CONSENT_CHANNELS = ['whatsapp', 'sms', 'email', 'any'] as const;

function storeToday(): string {
  const timeZone = getSettingValue('timezone') || 'UTC';
  try {
    return new Intl.DateTimeFormat('en-CA', { timeZone }).format(new Date());
  } catch {
    return new Date().toISOString().slice(0, 10);
  }
}

/**
 * A calendar date kept date-only (no instant, no timezone): `YYYY-MM-DD`, or `--MM-DD` when the
 * year is not known. Full dates may not be in the future and must be 1900 or later.
 */
export function normalizeCalendarDate(value: unknown, field: string): string | null {
  if (value === undefined || value === null || value === '') return null;
  const text = typeof value === 'string' ? value.trim() : '';
  const full = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
  const partial = /^--(\d{2})-(\d{2})$/.exec(text);
  if (!full && !partial) {
    throw new ProfileError(400, `${field} must be YYYY-MM-DD or --MM-DD`);
  }
  const year = full ? Number(full[1]) : 2000; // 2000 is a leap year, so --02-29 stays valid
  const month = Number(full ? full[2] : partial![1]);
  const day = Number(full ? full[3] : partial![2]);
  const probe = new Date(Date.UTC(year, month - 1, day));
  if (
    probe.getUTCFullYear() !== year ||
    probe.getUTCMonth() !== month - 1 ||
    probe.getUTCDate() !== day
  ) {
    throw new ProfileError(400, `${field} is not a real calendar date`);
  }
  if (full) {
    if (year < 1900) throw new ProfileError(400, `${field} year must be 1900 or later`);
    if (text > storeToday()) throw new ProfileError(400, `${field} cannot be in the future`);
  }
  return text;
}

function optionalText(value: unknown, max: number, field: string): string | null {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value !== 'string') throw new ProfileError(400, `${field} must be text`);
  const trimmed = value.trim();
  if (trimmed.length > max) throw new ProfileError(400, `${field} is too long (max ${max})`);
  return trimmed || null;
}

export function getCustomerProfile(db: Db, customerId: string) {
  return (
    (db
      .prepare(
        `SELECT id, birthday, anniversary, nickname, marketing_consent, marketing_consent_at,
                marketing_consent_channel, dietary_note
         FROM customers WHERE id = ?`,
      )
      .get(customerId) as Record<string, unknown> | undefined) ?? null
  );
}

/** Updates only the fields present in `body`; consent changes are timestamped. */
export function saveCustomerProfile(db: Db, customerId: string, body: Record<string, unknown>) {
  const customer = db
    .prepare('SELECT id, anonymized_at FROM customers WHERE id = ?')
    .get(customerId) as { id: string; anonymized_at: string | null } | undefined;
  if (!customer) throw new ProfileError(404, 'Customer not found');
  if (customer.anonymized_at)
    throw new ProfileError(409, 'This customer was anonymized and can no longer be edited');

  const sets: string[] = [];
  const params: unknown[] = [];
  const set = (column: string, value: unknown) => {
    sets.push(`${column} = ?`);
    params.push(value);
  };
  if ('birthday' in body) set('birthday', normalizeCalendarDate(body.birthday, 'birthday'));
  if ('anniversary' in body)
    set('anniversary', normalizeCalendarDate(body.anniversary, 'anniversary'));
  if ('nickname' in body) set('nickname', optionalText(body.nickname, 60, 'nickname'));
  if ('dietary_note' in body)
    set('dietary_note', optionalText(body.dietary_note, 500, 'dietary_note'));
  if ('marketing_consent' in body) {
    if (typeof body.marketing_consent !== 'boolean')
      throw new ProfileError(400, 'marketing_consent must be true or false');
    if (body.marketing_consent) {
      const channel = String(body.marketing_consent_channel ?? '');
      if (!(CONSENT_CHANNELS as readonly string[]).includes(channel)) {
        throw new ProfileError(
          400,
          `marketing_consent_channel must be one of ${CONSENT_CHANNELS.join(', ')}`,
        );
      }
      set('marketing_consent', 1);
      set('marketing_consent_channel', channel);
    } else {
      set('marketing_consent', 0);
      set('marketing_consent_channel', null);
    }
    set('marketing_consent_at', now());
  }
  if (sets.length > 0) {
    db.prepare(`UPDATE customers SET ${sets.join(', ')}, updated_at = ? WHERE id = ?`).run(
      ...params,
      now(),
      customerId,
    );
  }
  return getCustomerProfile(db, customerId);
}

/** Customers whose birthday falls within the next `days` days (inclusive of today), soonest first. */
export function upcomingBirthdays(db: Db, days = 7) {
  const today = storeToday();
  const rows = db
    .prepare(
      `SELECT id, name, nickname, birthday FROM customers
       WHERE birthday IS NOT NULL AND is_active = 1 AND anonymized_at IS NULL`,
    )
    .all() as { id: string; name: string; nickname: string | null; birthday: string }[];
  const start = Date.UTC(
    Number(today.slice(0, 4)),
    Number(today.slice(5, 7)) - 1,
    Number(today.slice(8, 10)),
  );
  const out: {
    id: string;
    name: string;
    nickname: string | null;
    birthday: string;
    in_days: number;
  }[] = [];
  for (const row of rows) {
    const month = Number(row.birthday.slice(-5, -3));
    const day = Number(row.birthday.slice(-2));
    for (const year of [Number(today.slice(0, 4)), Number(today.slice(0, 4)) + 1]) {
      const at = Date.UTC(year, month - 1, day);
      const diff = Math.round((at - start) / 86_400_000);
      if (diff >= 0 && diff <= days && new Date(at).getUTCDate() === day) {
        out.push({ ...row, in_days: diff });
        break;
      }
    }
  }
  return out.sort((a, b) => a.in_days - b.in_days || a.name.localeCompare(b.name));
}

/** Clears birthday, vehicles and drive-through snapshots for an anonymised customer. */
export function anonymizeCustomerProfileData(db: Db, customerId: string): void {
  db.prepare(
    `UPDATE customers SET birthday = NULL, anniversary = NULL, nickname = NULL, dietary_note = NULL,
       marketing_consent = 0, marketing_consent_channel = NULL WHERE id = ?`,
  ).run(customerId);
  db.prepare('DELETE FROM customer_vehicles WHERE customer_id = ?').run(customerId);
  db.prepare(
    `UPDATE order_drive_through SET call_out_name = NULL, vehicle_plate = NULL, vehicle_colour = NULL,
       vehicle_make = NULL, vehicle_model = NULL, customer_vehicle_id = NULL
     WHERE order_id IN (SELECT id FROM orders WHERE customer_id = ?)`,
  ).run(customerId);
}

const PROFILE_ONLY_COLUMNS = [
  'birthday',
  'anniversary',
  'nickname',
  'dietary_note',
  'marketing_consent',
  'marketing_consent_at',
  'marketing_consent_channel',
] as const;

/** Drops profile-only fields from a customer row so bills and tables never carry them. */
export function withoutProfileFields<T>(row: T): T {
  if (!row || typeof row !== 'object') return row;
  const copy = { ...(row as Record<string, unknown>) };
  for (const column of PROFILE_ONLY_COLUMNS) delete copy[column];
  return copy as T;
}

export function customerWithoutProfile(db: Db, customerId: unknown) {
  return withoutProfileFields(db.prepare('SELECT * FROM customers WHERE id = ?').get(customerId));
}

export interface ImportedProfile {
  birthday: string;
  anniversary: string;
  nickname: string;
  dietary_note: string;
}

/** Validates the optional profile columns of a CSV row; null means the row is invalid. Consent is never imported. */
export function parseImportedProfile(raw: ImportedProfile): Record<string, string | null> | null {
  try {
    return {
      birthday: normalizeCalendarDate(raw.birthday, 'birthday'),
      anniversary: normalizeCalendarDate(raw.anniversary, 'anniversary'),
      nickname: optionalText(raw.nickname, 60, 'nickname'),
      dietary_note: optionalText(raw.dietary_note, 500, 'dietary_note'),
    };
  } catch {
    return null;
  }
}

export function applyImportedProfile(
  db: Db,
  customerId: string,
  profile: Record<string, string | null>,
): void {
  if (!Object.values(profile).some(Boolean)) return;
  db.prepare(
    'UPDATE customers SET birthday = ?, anniversary = ?, nickname = ?, dietary_note = ? WHERE id = ?',
  ).run(profile.birthday, profile.anniversary, profile.nickname, profile.dietary_note, customerId);
}

/** 1 unless the customer's birthday is today in the store timezone and a perk is configured. */
export function birthdayCashbackMultiplier(db: Db, customerId: string | null): number {
  if (!customerId) return 1;
  const { multiplier } = getBirthdayPerk(db);
  if (multiplier === 1) return 1;
  return upcomingBirthdays(db, 0).some((row) => String(row.id) === String(customerId))
    ? multiplier
    : 1;
}
