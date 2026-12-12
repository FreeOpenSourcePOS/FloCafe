import { Router, Request, Response } from 'express';
import { getDatabase } from '../db';
import { requirePermission } from '../services/authorization';
import { channelMoneyBreakdown } from '../services/partners/money';
import { reportDate, reportDayBounds, reportToday } from './reports';

const router = Router();

/** Sales, commission, delivery cost and net by channel over `from`..`to` (or `date`), tenant-local YYYY-MM-DD. */
router.get('/', requirePermission('reports.view'), (req: Request, res: Response) => {
  try {
    const today = reportToday();
    const [start] = reportDayBounds(reportDate(req.query.from ?? req.query.date, today));
    const [, end] = reportDayBounds(reportDate(req.query.to ?? req.query.date, today));
    const channels = channelMoneyBreakdown(
      getDatabase(),
      'SELECT id FROM orders WHERE created_at >= ? AND created_at < ?',
      [start, end],
    );
    res.json({ channels });
  } catch (error) {
    const status = (error as { statusCode?: number }).statusCode;
    res.status(status || 500).json({
      error: status ? (error as Error).message : 'Internal server error',
    });
  }
});

export { router as partnerReportRoutes };
