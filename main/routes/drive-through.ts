import { Router, Request, Response } from 'express';
import { getDatabase, withTxn } from '../db';
import { requireAnyPermission, requirePermission } from '../services/authorization';
import { notifyKdsUpdate } from '../services/kds';
import {
  DriveThroughError,
  getDriveThroughConfig,
  driveThroughQueue,
  driveThroughSnapshot,
  driveThroughStats,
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
    const db = getDatabase();
    const plateWasShown = getDriveThroughConfig(db).print_plate;
    const config = saveDriveThroughConfig(db, req.body);
    // Open kitchen screens hold the last snapshot, so push one that adds or drops the plate.
    if (config.print_plate !== plateWasShown) notifyKdsUpdate();
    res.json({ config });
  } catch (error) {
    fail(res, error);
  }
});

router.get('/orders/:id', requirePermission('orders.read'), (req: Request, res: Response) => {
  const row = getOrderDriveThrough(getDatabase(), Number(req.params.id));
  if (!row) return res.status(404).json({ error: 'Drive-through order not found' });
  res.json({ driveThrough: driveThroughSnapshot(getDatabase(), row) });
});

for (const [path, stage] of [
  ['arrived', 'arrived'],
  ['handed-off', 'handed_off'],
] as const) {
  router.post(`/orders/:id/${path}`, guard, (req: Request, res: Response) => {
    try {
      const row = withTxn(() => markDriveThroughStage(getDatabase(), Number(req.params.id), stage));
      res.json({ driveThrough: driveThroughSnapshot(getDatabase(), row) });
    } catch (error) {
      fail(res, error);
    }
  });
}

router.get('/queue', requirePermission('orders.read'), (_req: Request, res: Response) => {
  res.json(driveThroughQueue(getDatabase()));
});

/** Cars waiting (arrived or placed, not handed off) plus speed of service by lane. */
router.get('/stats', guard, (req: Request, res: Response) => {
  const from = typeof req.query.from === 'string' ? req.query.from : '0000-01-01';
  const to = typeof req.query.to === 'string' ? req.query.to : '9999-12-31';
  res.json(driveThroughStats(getDatabase(), from, to));
});

export { router as driveThroughRoutes };
