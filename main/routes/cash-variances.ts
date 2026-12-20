import { Router, type Request, type Response } from 'express';
import { getDatabase, now, withTxn } from '../db';
import { recordAudit } from '../services/audit-log';
import { fromMinorUnits } from '../services/audit-amount';
import { requireAnyPermission, requirePermission } from '../services/authorization';
import {
  countUnreviewedVariances,
  getShiftNoticeConfig,
  readVarianceTolerance,
  saveShiftNoticeConfig,
  saveVarianceTolerance,
  systemClosedSql,
} from '../services/cash-variance';

const router = Router();
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const review = requirePermission('cash.variance.review');

function actor(req: Request) {
  const user = (req as Request & { user?: { userId?: string; role?: string } }).user;
  return { id: String(user?.userId || ''), role: user?.role };
}

// GET /policy — the tolerance, so a close dialog can show the flag before submitting.
router.get(
  '/policy',
  requireAnyPermission('cash.shifts.close', 'cash.variance.review'),
  (_req: Request, res: Response) => res.json({ tolerance_cents: readVarianceTolerance() }),
);

router.get('/count', review, (_req: Request, res: Response) => {
  res.json({ unreviewed: countUnreviewedVariances() });
});

router.get('/settings', review, (_req: Request, res: Response) => {
  res.json({ tolerance_cents: readVarianceTolerance(), shift_notice: getShiftNoticeConfig() });
});

// PUT /settings — owner only, because the notice recipient is the owner's own number.
router.put('/settings', review, (req: Request, res: Response) => {
  if (actor(req).role !== 'owner') {
    return res.status(403).json({ error: 'Only the owner can change these settings' });
  }
  try {
    const body = (req.body ?? {}) as Record<string, unknown>;
    getDatabase().transaction(() => {
      if ('tolerance_cents' in body) saveVarianceTolerance(body.tolerance_cents);
      if (body.shift_notice !== undefined) saveShiftNoticeConfig(body.shift_notice);
    })();
    res.json({ tolerance_cents: readVarianceTolerance(), shift_notice: getShiftNoticeConfig() });
  } catch (error) {
    res.status(400).json({ error: error instanceof Error ? error.message : 'Invalid settings' });
  }
});

// GET / — flagged and system-closed closures, newest first.
router.get('/', review, (req: Request, res: Response) => {
  try {
    const db = getDatabase();
    const where = [`(c.variance_flag IS NOT NULL OR ${systemClosedSql('c')})`];
    const params: unknown[] = [];
    const staff = typeof req.query.staff_id === 'string' ? req.query.staff_id.trim() : '';
    if (staff) {
      where.push('COALESCE(s.opened_by, c.closed_by) = ?');
      params.push(staff);
    }
    for (const [key, op] of [
      ['from', '>='],
      ['to', '<='],
    ] as const) {
      const value = req.query[key];
      if (value === undefined || value === '') continue;
      if (typeof value !== 'string' || !DATE_RE.test(value)) {
        return res.status(400).json({ error: `${key} must be YYYY-MM-DD`, code: 'invalid_range' });
      }
      where.push(`c.business_date ${op} ?`);
      params.push(value);
    }
    if (req.query.reviewed === 'true') where.push('r.closure_id IS NOT NULL');
    else if (req.query.reviewed === 'false') where.push('r.closure_id IS NULL');
    const limit = Math.min(
      500,
      Math.max(1, Number.parseInt(String(req.query.limit ?? '100'), 10) || 100),
    );
    const offset = Math.max(0, Number.parseInt(String(req.query.offset ?? '0'), 10) || 0);
    const from = `FROM cash_closures c
      LEFT JOIN cash_sessions s ON s.closure_id = c.id
      LEFT JOIN cash_closure_reviews r ON r.closure_id = c.id
      WHERE ${where.join(' AND ')}`;
    const rows = db
      .prepare(
        `SELECT c.id, c.scope, c.business_date, c.period_start, c.period_end, c.z_number,
                c.closed_by, (SELECT name FROM users WHERE id = c.closed_by) AS closed_by_name,
                COALESCE(s.opened_by, c.closed_by) AS staff_id,
                (SELECT name FROM users WHERE id = COALESCE(s.opened_by, c.closed_by)) AS staff_name,
                c.expected_cash_cents, c.counted_cash_cents, c.variance_cents,
                c.variance_flag, c.variance_tolerance_cents, c.notes,
                ${systemClosedSql('c')} AS system_closed,
                r.reviewed_by, (SELECT name FROM users WHERE id = r.reviewed_by) AS reviewed_by_name,
                r.reviewed_at, r.note AS review_note
         ${from} ORDER BY c.created_at DESC, c.id DESC LIMIT ? OFFSET ?`,
      )
      .all(...params, limit, offset) as Array<Record<string, unknown>>;
    const total = (db.prepare(`SELECT COUNT(*) AS n ${from}`).get(...params) as { n: number }).n;
    res.json({
      total,
      unreviewed_count: countUnreviewedVariances(),
      items: rows.map((r) => ({
        id: r.id,
        scope: r.scope,
        kind: r.system_closed ? 'system_closed' : 'flagged',
        business_date: r.business_date,
        period_start: r.period_start,
        period_end: r.period_end,
        z_number: r.z_number ?? null,
        staff_id: r.staff_id,
        staff_name: r.staff_name ?? null,
        closed_by: r.closed_by,
        closed_by_name: r.closed_by_name ?? null,
        expected_cash_cents: r.expected_cash_cents,
        counted_cash_cents: r.counted_cash_cents,
        variance_cents: r.variance_cents,
        variance_flag: r.variance_flag ?? null,
        variance_tolerance_cents: r.variance_tolerance_cents ?? null,
        notes: r.notes ?? null,
        review: r.reviewed_at
          ? {
              reviewed_by: r.reviewed_by,
              reviewed_by_name: r.reviewed_by_name ?? null,
              reviewed_at: r.reviewed_at,
              note: r.review_note ?? null,
            }
          : null,
      })),
    });
  } catch (error) {
    res.locals.postHogError = error;
    console.error('[API] cash-variances list error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// POST /:closureId/review — records the review once; repeating it changes nothing.
router.post('/:closureId/review', review, (req: Request, res: Response) => {
  try {
    const closureId = Number(req.params.closureId);
    if (!Number.isInteger(closureId) || closureId <= 0) {
      return res.status(400).json({ error: 'Invalid closure id', code: 'closure_invalid' });
    }
    const rawNote = (req.body ?? {}).note;
    const note =
      typeof rawNote === 'string' && rawNote.trim() ? rawNote.trim().slice(0, 500) : null;
    const db = getDatabase();
    const outcome = withTxn(() => {
      const closure = db
        .prepare(
          `SELECT c.id, c.business_date, c.variance_cents, c.variance_flag,
                  ${systemClosedSql('c')} AS system_closed
           FROM cash_closures c WHERE c.id = ?`,
        )
        .get(closureId) as
        | {
            id: number;
            business_date: string;
            variance_cents: number;
            variance_flag: string | null;
            system_closed: number;
          }
        | undefined;
      if (!closure) return { status: 404 as const };
      if (!closure.variance_flag && !closure.system_closed) return { status: 400 as const };
      const reviewer = actor(req).id;
      const inserted = db
        .prepare(
          `INSERT OR IGNORE INTO cash_closure_reviews (closure_id, reviewed_by, reviewed_at, note)
           VALUES (?, ?, ?, ?)`,
        )
        .run(closureId, reviewer, now(), note);
      if (inserted.changes > 0) {
        recordAudit({
          action: 'cash_variance.reviewed',
          entityId: closureId,
          entityName: closure.business_date,
          amount: fromMinorUnits(Math.abs(closure.variance_cents)),
          details: {
            variance_cents: closure.variance_cents,
            variance_flag: closure.variance_flag,
            system_closed: Boolean(closure.system_closed),
            note,
          },
        });
      }
      return { status: 200 as const, already: inserted.changes === 0 };
    });
    if (outcome.status === 404) {
      return res.status(404).json({ error: 'Closure not found', code: 'closure_not_found' });
    }
    if (outcome.status === 400) {
      return res
        .status(400)
        .json({ error: 'This closure has nothing to review', code: 'not_reviewable' });
    }
    const saved = db
      .prepare(
        `SELECT reviewed_by, reviewed_at, note FROM cash_closure_reviews WHERE closure_id = ?`,
      )
      .get(closureId);
    res.json({ closure_id: closureId, already_reviewed: outcome.already, review: saved });
  } catch (error) {
    res.locals.postHogError = error;
    console.error('[API] cash-variances review error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

export { router as cashVarianceRoutes };
