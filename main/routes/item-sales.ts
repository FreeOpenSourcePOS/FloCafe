import { Router, type Request, type Response } from 'express';
import { getDatabase } from '../db';
import { hasPermission, requirePermission } from '../services/authorization';
import { itemSales, itemSalesStaff } from '../services/item-sales';
import { parseItemFilters } from '../services/top-products-query';
import { reportDate, reportDayBounds, reportToday } from './reports';

const router = Router();

router.use(requirePermission('reports.view'));

function fail(res: Response, error: any) {
  if (!error.statusCode) {
    res.locals.postHogError = error;
    console.error('[API] item sales error:', error);
  }
  res
    .status(error.statusCode || 500)
    .json({ error: error.statusCode ? error.message : 'Internal server error' });
}

// GET /?group_by=staff|category — money per waiter needs reports.financial.view.
router.get('/', (req: Request, res: Response) => {
  try {
    const groupBy = req.query.group_by;
    if (groupBy !== 'staff' && groupBy !== 'category') {
      return res.status(400).json({ error: 'group_by must be staff or category' });
    }
    const today = reportToday();
    const startDate = reportDate(req.query.start_date, today);
    const endDate = reportDate(req.query.end_date, today);
    if (startDate > endDate) {
      return res.status(400).json({ error: 'start_date must be on or before end_date' });
    }
    const filters = parseItemFilters(req.query);
    const userId = String((req as Request & { user?: { userId?: string } }).user?.userId || '');
    const maskMoney =
      (groupBy === 'staff' || filters.staffId !== '') &&
      !(userId && hasPermission(userId, 'reports.financial.view'));
    res.json(
      itemSales(getDatabase(), {
        groupBy,
        window: [reportDayBounds(startDate)[0], reportDayBounds(endDate)[1]],
        filters,
        maskMoney,
      }),
    );
  } catch (error) {
    fail(res, error);
  }
});

router.get('/options', (_req: Request, res: Response) => {
  try {
    res.json({ staff: itemSalesStaff(getDatabase()) });
  } catch (error) {
    fail(res, error);
  }
});

export { router as itemSalesRoutes };
