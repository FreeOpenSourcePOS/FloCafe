/**
 * Shift-session enforcement gate (issue #279). Leaf module: route modules
 * (bills, cash-closures, cash-sessions) import from here so no require
 * cycle exists between them.
 */
import { getDatabase, getSettingValue } from '../db';

function httpError(message: string, statusCode: number, diagnosticCode?: string): Error {
  return Object.assign(new Error(message), {
    statusCode,
    ...(diagnosticCode ? { diagnosticCode } : {}),
  });
}

export interface CashSessionRow {
  id: number;
  opened_by: string;
  opened_by_name: string;
  opened_at: string;
  opening_float_cents: number;
  status: 'open' | 'closed';
  closed_at: string | null;
  closed_by: string | null;
  closure_id: number | null;
}

// NULL is reserved for rows written before session ownership was recorded.
// New cash activity outside a shift uses 0 so it cannot enter a later shift
// through the legacy timestamp fallback.
export const NO_CASH_SESSION_ID = 0;

export function isPerStaffShiftsEnabled(db?: ReturnType<typeof getDatabase>): boolean {
  if (db) {
    const row = db.prepare(`SELECT value FROM settings WHERE key = 'one_shift_per_staff'`).get() as
      | { value?: string }
      | undefined;
    return row?.value === 'true';
  }
  return getSettingValue('one_shift_per_staff') === 'true';
}

export function listOpenSessions(db: ReturnType<typeof getDatabase>): CashSessionRow[] {
  return db
    .prepare(`SELECT * FROM cash_sessions WHERE status = 'open' ORDER BY opened_at ASC, id ASC`)
    .all() as CashSessionRow[];
}

export function getOpenSession(
  db: ReturnType<typeof getDatabase>,
  userId?: string | null,
): CashSessionRow | undefined {
  if (!isPerStaffShiftsEnabled(db)) {
    return db.prepare(`SELECT * FROM cash_sessions WHERE status = 'open' LIMIT 1`).get() as
      | CashSessionRow
      | undefined;
  }
  const normalizedUserId = typeof userId === 'string' ? userId.trim() : '';
  if (!normalizedUserId) return undefined;
  return db
    .prepare(`SELECT * FROM cash_sessions WHERE status = 'open' AND opened_by = ? LIMIT 1`)
    .get(normalizedUserId) as CashSessionRow | undefined;
}

const BUILT_IN_PAYMENT_METHODS = new Set(['cash', 'card', 'wallet']);

/**
 * Effective-method check mirroring preparePaymentBatch (bills.ts) resolution:
 * builtins pass through, `custom` lines resolve via payment_method_id, other
 * names resolve case-insensitively. Anything unresolvable is not cash here —
 * the payment pipeline itself rejects it with 400, so the gate never masks
 * a validation error.
 */
export function isCashTender(db: ReturnType<typeof getDatabase>, payment: unknown): boolean {
  const method = (payment as { method?: unknown } | null)?.method;
  if (typeof method !== 'string') return false;
  if (BUILT_IN_PAYMENT_METHODS.has(method)) return method === 'cash';
  const row = (
    method === 'custom'
      ? db
          .prepare('SELECT name FROM payment_methods WHERE id = ? AND is_active = 1')
          .get((payment as { payment_method_id?: unknown }).payment_method_id)
      : db
          .prepare(
            'SELECT name FROM payment_methods WHERE lower(name) = lower(?) AND is_active = 1',
          )
          .get(method)
  ) as { name?: string } | undefined;
  return typeof row?.name === 'string' && row.name.toLowerCase() === 'cash';
}

/**
 * When the owner opted into `require_open_shift`, cash touching the drawer
 * needs an open session. Non-cash tenders are never gated. Missing setting
 * rows (pre-v90 upgrades) read as off.
 */
export function requireOpenSessionForCash(
  db: ReturnType<typeof getDatabase>,
  userId?: string | null,
): void {
  if (getSettingValue('require_open_shift') !== 'true') return;
  if (!getOpenSession(db, userId)) {
    throw httpError('No open shift: open a shift before taking cash', 409, 'cash_session_required');
  }
}

/**
 * Payment-line variant: gates when any line is effectively cash (see
 * isCashTender), so a custom method named "Cash" cannot bypass the gate.
 */
export function requireOpenSessionForCashTender(
  db: ReturnType<typeof getDatabase>,
  payments: unknown[],
  userId?: string | null,
): void {
  if (getSettingValue('require_open_shift') !== 'true') return;
  if (payments.some((line) => isCashTender(db, line)) && !getOpenSession(db, userId)) {
    throw httpError('No open shift: open a shift before taking cash', 409, 'cash_session_required');
  }
}

/** Shift and collector stamped on every new payment line (`collected_by` is absent for unknown actors). */
export function paymentAttribution(
  db: ReturnType<typeof getDatabase>,
  collectorUserId?: string | null,
): { cash_session_id: number; collected_by?: string } {
  const collectedBy = typeof collectorUserId === 'string' ? collectorUserId.trim() : '';
  return {
    cash_session_id: getOpenSession(db, collectorUserId)?.id ?? NO_CASH_SESSION_ID,
    ...(collectedBy ? { collected_by: collectedBy } : {}),
  };
}
