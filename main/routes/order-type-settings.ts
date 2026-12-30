import { Router, Request, Response } from 'express';
import { getDatabase } from '../db';
import { requireAnyPermission, requirePermission } from '../services/authorization';
import { auditedSettings } from '../services/settings-audit';
import {
  OrderTypeSettingsError,
  getOrderTypeSettings,
  saveOrderTypeSettings,
} from '../services/order-type-settings';

const router = Router();

function fail(res: Response, error: unknown) {
  if (error instanceof OrderTypeSettingsError)
    return res.status(error.statusCode).json({ error: error.message, code: error.code });
  res.locals.postHogError = error;
  console.error('[API] Order type settings error:', error);
  return res.status(500).json({ error: 'Internal server error' });
}

router.get(
  '/',
  requireAnyPermission('settings.view', 'orders.create', 'orders.status.update'),
  (_req: Request, res: Response) => {
    try {
      res.json({ order_types: getOrderTypeSettings(getDatabase()) });
    } catch (error) {
      fail(res, error);
    }
  },
);

router.put('/', requirePermission('settings.manage'), (req: Request, res: Response) => {
  try {
    const user = (req as Request & { user?: { role?: string } }).user;
    if (user?.role !== 'owner')
      return res.status(403).json({ error: 'Only the store owner can change order types' });
    const order_types = auditedSettings('order-types', () =>
      saveOrderTypeSettings(getDatabase(), req.body),
    );
    res.json({ order_types });
  } catch (error) {
    fail(res, error);
  }
});

export { router as orderTypeSettingsRoutes };
