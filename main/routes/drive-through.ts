import { Router, Request, Response } from 'express';
import { getDatabase, withTxn } from '../db';
import { requireAnyPermission, requirePermission } from '../services/authorization';
import {
  DriveThroughError,
  getDriveThroughConfig,
  getOrderDriveThrough,
  saveDriveThroughConfig,
  markDriveThroughStage,
} from '../services/drive-through';

const router = Router();
const guard = requireAnyPermission('orders.create', 'orders.status.update');

function fail(res: Response, error: unknown) {
  res.locals.postHogError = error;
  if (error instanceof DriveThroughError)
    return res.status(error.statusCode).json({ error: error.message });
  console.error('[API] Drive-through error:', error);
  return res.status(500).json({ error: 'Internal server error' });
}

router.get('/config', guard, (_req: Request, res: Response) => {
  res.json({ config: getDriveThroughConfig(getDatabase()) });
});

router.put('/config', requirePermission('settings.manage'), (req: Request, res: Response) => {
  try {
    const user = (req as Request & { user?: { role?: string } }).user;
    if (user?.role !== 'owner')
      return res
        .status(403)
        .json({ error: 'Only the store owner can change drive-through settings' });
    res.json({ config: saveDriveThroughConfig(getDatabase(), req.body) });
  } catch (error) {
    fail(res, error);
  }
});

router.get('/orders/:id', requirePermission('orders.read'), (req: Request, res: Response) => {
  const row = getOrderDriveThrough(getDatabase(), Number(req.params.id));
  if (!row) return res.status(404).json({ error: 'Drive-through order not found' });
  res.json({ driveThrough: row });
});

for (const [path, stage] of [
  ['arrived', 'arrived'],
  ['handed-off', 'handed_off'],
] as const) {
  router.post(`/orders/:id/${path}`, guard, (req: Request, res: Response) => {
    try {
      const row = withTxn(() => markDriveThroughStage(getDatabase(), Number(req.params.id), stage));
      res.json({ driveThrough: row });
    } catch (error) {
      fail(res, error);
    }
  });
}

/** Cars waiting (arrived or placed, not handed off) plus speed of service by lane. */
router.get('/stats', guard, (req: Request, res: Response) => {
  const db = getDatabase();
  const from = typeof req.query.from === 'string' ? req.query.from : '0000-01-01';
  const to = typeof req.query.to === 'string' ? req.query.to : '9999-12-31';
  const lanes = db
    .prepare(
      `SELECT COALESCE(d.lane, '') AS lane, COUNT(*) AS orders,
              SUM(CASE WHEN d.handed_off_at IS NOT NULL THEN 1 ELSE 0 END) AS handed_off,
              AVG(CASE WHEN d.handed_off_at IS NOT NULL
                       THEN (julianday(d.handed_off_at) - julianday(o.created_at)) * 86400 END) AS avg_seconds_to_handoff
       FROM order_drive_through d JOIN orders o ON o.id = d.order_id
       WHERE o.created_at >= ? AND o.created_at < ? AND o.status != 'cancelled'
       GROUP BY COALESCE(d.lane, '')`,
    )
    .all(from, to);
  const waiting = db
    .prepare(
      `SELECT o.id AS order_id, o.order_number, d.lane, d.arrived_at, o.created_at
       FROM order_drive_through d JOIN orders o ON o.id = d.order_id
       WHERE d.handed_off_at IS NULL AND o.status NOT IN ('cancelled', 'completed')
       ORDER BY o.created_at`,
    )
    .all();
  res.json({ lanes, waiting });
});

export { router as driveThroughRoutes };
