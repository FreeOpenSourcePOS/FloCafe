import { Router, type Request, type Response } from 'express';
import { getCurrencyMinorUnitFactor } from '../countries';
import { dayBoundsInTimezone, getDatabase, now } from '../db';
import { readAllSettings, resolveLiveReportContext } from '../services/live-reports';
import { requireAnyPermission } from '../services/authorization';
import { resolveStaffReportScope } from '../services/staff-report-scope';
import { buildStaffSales } from '../services/staff-sales-report';

const router = Router();
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const MAX_RANGE_DAYS = 370;

router.use(requireAnyPermission('reports.view', 'reports.own.view'));

function actorId(req: Request): string {
  return String((req as Request & { user?: { userId?: string } }).user?.userId || '');
}

function validDate(value: unknown): value is string {
  if (typeof value !== 'string' || !DATE_RE.test(value)) return false;
  const d = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === value;
}

function daySpan(from: string, to: string): number {
  return (
    Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000) + 1
  );
}

/** Resolves the staff member, rejecting a request for someone else unless the caller has reports.view. */
function resolveStaff(req: Request, res: Response): string | null {
  const scope = resolveStaffReportScope(actorId(req), req.query.staff_id);
  if (!scope.ok) {
    res.status(scope.status).json({ error: scope.error, code: scope.code });
    return null;
  }
  // 'all' without a staff_id means "myself" on this per-person page.
  return scope.staffId ?? actorId(req);
}

type AuditAgg = { discounts: number; cancellations: number };

function auditCounts(
  db: ReturnType<typeof getDatabase>,
  staffId: string,
  startUtc: string,
  endUtc: string,
): AuditAgg {
  const rows = db
    .prepare(
      `SELECT action, details_json FROM order_audit_log
       WHERE actor_user_id = ? AND created_at >= ? AND created_at < ?
         AND action IN ('item_discount_applied', 'order_discount_applied', 'status_changed')`,
    )
    .all(staffId, startUtc, endUtc) as Array<{
    action: string;
    details_json: string | null;
  }>;
  const out: AuditAgg = { discounts: 0, cancellations: 0 };
  for (const row of rows) {
    if (row.action === 'status_changed') {
      try {
        const details = JSON.parse(row.details_json || '{}') as {
          to?: unknown;
        };
        if (details.to === 'cancelled') out.cancellations += 1;
      } catch {
        // Unreadable details cannot be classified.
      }
    } else {
      out.discounts += 1;
    }
  }
  return out;
}

// GET /summary — one staff member's collected sales for a business-date range or one shift.
router.get('/summary', (req: Request, res: Response) => {
  try {
    const staffId = resolveStaff(req, res);
    if (!staffId) return;
    const db = getDatabase();
    const ctx = resolveLiveReportContext(db, readAllSettings(db));
    const minorFactor = getCurrencyMinorUnitFactor(ctx.currency);

    const from = req.query.from === undefined ? ctx.currentBusinessDate : req.query.from;
    const to = req.query.to === undefined ? from : req.query.to;
    if (!validDate(from) || !validDate(to) || from > to) {
      return res.status(400).json({
        error: 'from and to must be valid YYYY-MM-DD dates',
        code: 'invalid_range',
      });
    }
    if (daySpan(from, to) > MAX_RANGE_DAYS) {
      return res.status(400).json({
        error: `Range cannot exceed ${MAX_RANGE_DAYS} days`,
        code: 'invalid_range',
      });
    }

    let window: { startUtc: string; endUtc: string } | undefined;
    let sessionId: number | null = null;
    if (req.query.session_id !== undefined && String(req.query.session_id).trim() !== '') {
      sessionId = Number(req.query.session_id);
      const session =
        Number.isInteger(sessionId) && sessionId > 0
          ? (db
              .prepare('SELECT id, opened_by, opened_at, closed_at FROM cash_sessions WHERE id = ?')
              .get(sessionId) as
              | {
                  id: number;
                  opened_by: string;
                  opened_at: string;
                  closed_at: string | null;
                }
              | undefined)
          : undefined;
      if (!session)
        return res.status(404).json({ error: 'Shift not found', code: 'session_unavailable' });
      const scope = resolveStaffReportScope(actorId(req), session.opened_by);
      if (!scope.ok) return res.status(scope.status).json({ error: scope.error, code: scope.code });
      window = {
        startUtc: session.opened_at,
        endUtc: session.closed_at || now(),
      };
    }

    const result = buildStaffSales(db, {
      from,
      to,
      timezone: ctx.timezone,
      businessDayStart: ctx.businessDayStart,
      minorFactor,
      window,
    });
    const row = result.staff.find((r) => r.staff_id === staffId);
    const startUtc =
      window?.startUtc ?? dayBoundsInTimezone(from, ctx.timezone, ctx.businessDayStart)[0];
    const endUtc = window?.endUtc ?? dayBoundsInTimezone(to, ctx.timezone, ctx.businessDayStart)[1];
    const audit = auditCounts(db, staffId, startUtc, endUtc);
    const user = db.prepare('SELECT name FROM users WHERE id = ?').get(staffId) as
      | { name?: string }
      | undefined;

    const collected = row?.collected_cents ?? 0;
    const refunded = row?.refunded_cents ?? 0;
    const billCount = row?.bill_count ?? 0;
    res.json({
      staff: { id: staffId, name: user?.name ?? '' },
      from,
      to,
      session_id: sessionId,
      timezone: ctx.timezone,
      currency: ctx.currency,
      minor_factor: minorFactor,
      collected_cents: collected,
      refunded_cents: refunded,
      net_cents: collected - refunded,
      bill_count: billCount,
      orders_taken: row?.orders_taken ?? 0,
      avg_ticket_cents: billCount > 0 ? Math.round(collected / billCount) : 0,
      payment_methods: Object.entries(row?.methods ?? {})
        .map(([method, cents]) => ({ method, total_cents: cents }))
        .sort((a, b) => b.total_cents - a.total_cents || a.method.localeCompare(b.method)),
      estimated: row?.estimated ?? false,
      discounts_applied: audit.discounts,
      cancellations: audit.cancellations,
    });
  } catch (error: any) {
    res.locals.postHogError = error;
    console.error('[API] my-reports summary error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// GET /shifts — the staff member's shifts (newest first) with their Z results.
router.get('/shifts', (req: Request, res: Response) => {
  try {
    const staffId = resolveStaff(req, res);
    if (!staffId) return;
    const db = getDatabase();
    const ctx = resolveLiveReportContext(db, readAllSettings(db));
    const minorFactor = getCurrencyMinorUnitFactor(ctx.currency);
    const limit = Math.min(
      100,
      Math.max(1, Number.parseInt(String(req.query.limit ?? '30'), 10) || 30),
    );
    const rows = db
      .prepare(
        `SELECT s.id, s.status, s.opened_at, s.closed_at, s.opening_float_cents, s.closure_id,
                c.z_number, c.expected_cash_cents, c.counted_cash_cents, c.variance_cents
         FROM cash_sessions s
         LEFT JOIN cash_closures c ON c.id = s.closure_id
         WHERE s.opened_by = ?
         ORDER BY s.opened_at DESC, s.id DESC LIMIT ?`,
      )
      .all(staffId, limit) as Array<Record<string, unknown>>;
    res.json({
      staff_id: staffId,
      minor_factor: minorFactor,
      currency: ctx.currency,
      shifts: rows.map((r) => ({
        id: r.id,
        status: r.status,
        opened_at: r.opened_at,
        closed_at: r.closed_at ?? null,
        opening_float_cents: Number(r.opening_float_cents || 0),
        closure_id: r.closure_id ?? null,
        z_number: r.z_number ?? null,
        expected_cash_cents: r.expected_cash_cents ?? null,
        counted_cash_cents: r.counted_cash_cents ?? null,
        variance_cents: r.variance_cents ?? null,
      })),
    });
  } catch (error: any) {
    res.locals.postHogError = error;
    console.error('[API] my-reports shifts error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// GET /staff — picker options for callers with store-wide report access.
router.get('/staff', (req: Request, res: Response) => {
  const scope = resolveStaffReportScope(actorId(req), null);
  if (!scope.ok) return res.status(scope.status).json({ error: scope.error, code: scope.code });
  if (scope.mode !== 'all') {
    return res.status(403).json({
      error: 'Only owners and managers can list staff reports',
      code: 'staff_report_forbidden',
    });
  }
  const rows = getDatabase()
    .prepare(`SELECT id, name, role FROM users WHERE is_active = 1 ORDER BY name COLLATE NOCASE`)
    .all();
  res.json({ staff: rows });
});

export { router as myReportsRoutes };
