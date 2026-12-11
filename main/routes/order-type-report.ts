import { Router, Request, Response } from 'express';
import { getDatabase } from '../db';
import { requirePermission } from '../services/authorization';
import { orderTypeBreakdown } from '../services/order-type-report';
import { reportDate, reportDayBounds, reportToday } from './reports';

const router = Router();

/** Orders and sales by order type over `from`..`to` (or `date`), tenant-local YYYY-MM-DD. */
router.get('/', requirePermission('reports.view'), (req: Request, res: Response) => {
  try {
    const today = reportToday();
    const [start] = reportDayBounds(reportDate(req.query.from ?? req.query.date, today));
    const [, end] = reportDayBounds(reportDate(req.query.to ?? req.query.date, today));
    res.json({ orderTypes: orderTypeBreakdown(getDatabase(), start, end) });
  } catch (error) {
    const status = (error as { statusCode?: number }).statusCode;
    res
      .status(status || 500)
      .json({ error: status ? (error as Error).message : 'Internal server error' });
  }
});

export { router as orderTypeReportRoutes };
