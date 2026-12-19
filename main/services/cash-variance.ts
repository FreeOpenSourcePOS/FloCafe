import { getDatabase, getSettingValue, upsertSettings } from '../db';
import { parsePhoneE164 } from '../lib/phone';

export const TOLERANCE_KEY = 'cash_variance_tolerance_cents';
export const SHIFT_NOTICE_KEY = 'shift_close_notice_config';

/** The note written by the stale-shift auto-close; the only way to recognise rows from before the marker. */
export const STALE_AUTO_CLOSE_NOTE = 'System auto-close: stale session, flagged for manager review';

export type VarianceFlag = 'over' | 'short';

/** True for stale-shift auto-closes: the explicit marker, or the legacy note on older rows. */
export function isSystemClosedClosure(row: {
  system_closed?: number | null;
  notes?: string | null;
}): boolean {
  return Number(row.system_closed) === 1 || row.notes === STALE_AUTO_CLOSE_NOTE;
}

/** SQL twin of {@link isSystemClosedClosure} for a `cash_closures` alias. */
export function systemClosedSql(alias = 'c'): string {
  const note = STALE_AUTO_CLOSE_NOTE.replace(/'/g, "''");
  return `(COALESCE(${alias}.system_closed, 0) = 1 OR COALESCE(${alias}.notes, '') = '${note}')`;
}

/** The tolerance in force, or null while the owner has not set one (flagging is off). */
export function readVarianceTolerance(): number | null {
  const raw = (getSettingValue(TOLERANCE_KEY) ?? '').trim();
  if (!/^\d+$/.test(raw)) return null;
  const value = Number(raw);
  return Number.isSafeInteger(value) ? value : null;
}

export function varianceFlagFor(
  varianceCents: number,
  toleranceCents: number | null,
): VarianceFlag | null {
  if (toleranceCents === null || Math.abs(varianceCents) <= toleranceCents) return null;
  return varianceCents > 0 ? 'over' : 'short';
}

/** Flag, tolerance snapshot and system marker stored on a new closure. System closes never flag. */
export function closureVarianceFields(varianceCents: number, systemClosed: boolean) {
  const tolerance = readVarianceTolerance();
  return {
    flag: systemClosed ? null : varianceFlagFor(varianceCents, tolerance),
    tolerance,
    systemClosed: systemClosed ? 1 : 0,
  };
}

/** Owner-set tolerance in minor units, or null to switch flagging off. Throws on invalid input. */
export function saveVarianceTolerance(input: unknown): number | null {
  if (input === null || input === '') {
    upsertSettings({ [TOLERANCE_KEY]: '' });
    return null;
  }
  const value = typeof input === 'string' && /^\d+$/.test(input.trim()) ? Number(input) : input;
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    throw new Error('tolerance_cents must be a whole number of minor units, 0 or more');
  }
  upsertSettings({ [TOLERANCE_KEY]: String(value) });
  return value;
}

export type ShiftNoticeConfig = {
  enabled: boolean;
  onlyFlagged: boolean;
  recipientPhone: string;
};

export const DEFAULT_SHIFT_NOTICE: ShiftNoticeConfig = {
  enabled: false,
  onlyFlagged: true,
  recipientPhone: '',
};

export function getShiftNoticeConfig(): ShiftNoticeConfig {
  try {
    const parsed: unknown = JSON.parse(getSettingValue(SHIFT_NOTICE_KEY) || '{}');
    const o = parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {};
    return {
      enabled: o.enabled === true,
      onlyFlagged: o.onlyFlagged !== false,
      recipientPhone: typeof o.recipientPhone === 'string' ? o.recipientPhone : '',
    };
  } catch {
    return { ...DEFAULT_SHIFT_NOTICE };
  }
}

export function saveShiftNoticeConfig(input: unknown): ShiftNoticeConfig {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new Error('Invalid shift notice settings');
  }
  const body = input as Record<string, unknown>;
  const next = { ...getShiftNoticeConfig() };
  if (body.enabled !== undefined) {
    if (typeof body.enabled !== 'boolean') throw new Error('enabled must be true or false');
    next.enabled = body.enabled;
  }
  if (body.onlyFlagged !== undefined) {
    if (typeof body.onlyFlagged !== 'boolean') throw new Error('onlyFlagged must be true or false');
    next.onlyFlagged = body.onlyFlagged;
  }
  if (body.recipientPhone !== undefined) {
    if (typeof body.recipientPhone !== 'string') throw new Error('recipientPhone invalid');
    const raw = body.recipientPhone.trim();
    if (raw) {
      const parsed = parsePhoneE164(raw, getSettingValue('country') || '');
      if (!parsed) throw new Error('recipientPhone must be a valid phone number');
      next.recipientPhone = parsed.e164;
    } else {
      next.recipientPhone = '';
    }
  }
  if (next.enabled && !next.recipientPhone) {
    throw new Error('A recipient phone number is needed to send shift notices');
  }
  upsertSettings({ [SHIFT_NOTICE_KEY]: JSON.stringify(next) });
  return next;
}

export function countUnreviewedVariances(): number {
  const row = getDatabase()
    .prepare(
      `SELECT COUNT(*) AS n FROM cash_closures c
       LEFT JOIN cash_closure_reviews r ON r.closure_id = c.id
       WHERE r.closure_id IS NULL AND (c.variance_flag IS NOT NULL OR ${systemClosedSql('c')})`,
    )
    .get() as { n: number };
  return row.n;
}
