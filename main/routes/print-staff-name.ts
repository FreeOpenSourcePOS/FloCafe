/** The "Served by" name for prints rendered in the browser or sent over WebUSB. */

import { Router, type Request, type Response } from 'express';
import expressRateLimit from 'express-rate-limit';
import { getDatabase } from '../db';
import { requireAnyPermission } from '../services/authorization';
import { printedStaffName } from '../services/order-staff-name';

const router = Router();

const limit = expressRateLimit({
  windowMs: 60 * 1000,
  limit: 300,
  standardHeaders: true,
  legacyHeaders: false,
});

// Returns the name only, and null while the store has it off for that document.
router.get(
  '/staff-name/:orderId',
  limit,
  requireAnyPermission('printing.execute', 'orders.read'),
  (req: Request, res: Response) => {
    const setting = req.query.document === 'kot' ? 'kot_show_staff_name' : 'bill_show_staff_name';
    res.json({ staff_name: printedStaffName(getDatabase(), setting, req.params.orderId) });
  },
);

export const printStaffNameRoutes = router;
