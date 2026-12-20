import type { Request, Response } from 'express';
import type { getDatabase } from '../db';
import type { AuthedRequest } from '../routes/cash-sessions';
import { hasPermission } from './authorization';
import type { CashSessionRow } from './shift-session-gate';

/** Resolves ?session_id= for the X report routes; null when absent, 'responded' after an error reply. */
export function resolveRequestedCashSession(
  db: ReturnType<typeof getDatabase>,
  req: Request,
  res: Response,
): CashSessionRow | null | 'responded' {
  if (req.query.session_id === undefined || String(req.query.session_id).trim() === '') {
    return null;
  }
  const sessionId = Number(req.query.session_id);
  if (!Number.isInteger(sessionId) || sessionId <= 0) {
    res.status(400).json({ error: 'Invalid session_id', code: 'session_id_invalid' });
    return 'responded';
  }
  const session = db
    .prepare(
      `SELECT id, opened_by, opened_by_name, opened_at, opening_float_cents, status, closed_at, closed_by, closure_id
       FROM cash_sessions WHERE id = ?`,
    )
    .get(sessionId) as CashSessionRow | undefined;
  if (!session) {
    res.status(404).json({ error: 'Shift not found', code: 'session_unavailable' });
    return 'responded';
  }
  const actor = (req as AuthedRequest).user;
  const actorUserId = String(actor?.userId || '');
  const actorRole = String(actor?.role || '');
  const seesAllShifts =
    (actorRole === 'owner' || actorRole === 'manager') &&
    hasPermission(actorUserId, 'reports.view');
  if (String(session.opened_by) !== actorUserId && !seesAllShifts) {
    res.status(403).json({
      error: "Only owners and managers can view another staff member's shift report",
      code: 'shift_access_forbidden',
    });
    return 'responded';
  }
  return session;
}
