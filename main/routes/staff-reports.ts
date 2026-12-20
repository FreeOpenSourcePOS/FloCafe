import { Router, type Request, type Response } from 'express';
import { getCurrencyMinorUnitFactor } from '../countries';
import { getDatabase } from '../db';
import { hasPermission, requirePermission } from '../services/authorization';
import { readAllSettings, resolveLiveReportContext } from '../services/live-reports';
import { buildStaffComparison } from '../services/staff-comparison';

const router = Router();
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const MAX_RANGE_DAYS = 370;

router.use(requirePermission('reports.view'));

function validDate(value: unknown): value is string {
  if (typeof value !== 'string' || !DATE_RE.test(value)) return false;
  const d = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === value;
}

// GET /comparison?from&to — staff side by side; money needs reports.financial.view.
router.get('/comparison', (req: Request, res: Response) => {
  try {
    const db = getDatabase();
    const ctx = resolveLiveReportContext(db, readAllSettings(db));
    const from = req.query.from === undefined ? ctx.currentBusinessDate : req.query.from;
    const to = req.query.to === undefined ? from : req.query.to;
    const span = (a: string, b: string) =>
      Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000) + 1;
    if (!validDate(from) || !validDate(to) || from > to || span(from, to) > MAX_RANGE_DAYS) {
      return res.status(400).json({
        error: `from and to must be valid YYYY-MM-DD dates, at most ${MAX_RANGE_DAYS} days apart`,
        code: 'invalid_range',
      });
    }
    const userId = String((req as Request & { user?: { userId?: string } }).user?.userId || '');
    const includeMoney = hasPermission(userId, 'reports.financial.view');
    const minorFactor = getCurrencyMinorUnitFactor(ctx.currency);
    res.json({
      from,
      to,
      timezone: ctx.timezone,
      currency: ctx.currency,
      minor_factor: minorFactor,
      money_masked: !includeMoney,
      staff: buildStaffComparison(db, {
        from,
        to,
        timezone: ctx.timezone,
        businessDayStart: ctx.businessDayStart,
        minorFactor,
        includeMoney,
      }),
    });
  } catch (error) {
    res.locals.postHogError = error;
    console.error('[API] staff comparison error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

export { router as staffReportRoutes };
