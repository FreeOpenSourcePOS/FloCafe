/** Demo mode control and the virtual printer. */
import { Router, type NextFunction, type Request, type Response } from 'express';
import expressRateLimit from 'express-rate-limit';
import { DEMO_SEED_KINDS, type DemoSeedKind } from '../../shared/demo';
import {
  DemoControlError,
  deleteDemo,
  demoStatus,
  enterDemo,
  exitDemo,
  resetDemo,
} from '../demo/control';
import { isDemoMode } from '../demo/runtime';
import {
  listVirtualPrints,
  readVirtualPrintPdf,
  recordVirtualPrint,
} from '../demo/virtual-printer';
import { getDatabase } from '../db';
import { requireMasterPin } from '../middleware/master-pin';
import { requirePermission } from '../services/authorization';

const router = Router();

const MAX_PRINT_BYTES = 1024 * 1024;
const LOOPBACK = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);

const controlRateLimit = expressRateLimit({
  windowMs: 60 * 1000,
  limit: 30,
  standardHeaders: true,
  legacyHeaders: false,
});
const printRateLimit = expressRateLimit({
  windowMs: 60 * 1000,
  limit: 600,
  standardHeaders: true,
  legacyHeaders: false,
});

/** Switching modes restarts the app, so it is only accepted from the POS computer. */
function requirePosComputer(req: Request, res: Response, next: NextFunction): void {
  if (!LOOPBACK.has(req.socket.remoteAddress || '')) {
    res
      .status(403)
      .json({ error: 'Change Demo mode on the POS computer', code: 'demo_local_only' });
    return;
  }
  next();
}

function actor(req: Request): { id: string; name: string | null } {
  const id = String((req as Request & { user?: { userId?: string } }).user?.userId || '');
  const row = getDatabase().prepare('SELECT name FROM users WHERE id = ?').get(id) as
    | { name: string }
    | undefined;
  return { id, name: row?.name ?? null };
}

function handle(work: (req: Request, res: Response) => void) {
  return (req: Request, res: Response): void => {
    try {
      work(req, res);
    } catch (error) {
      if (error instanceof DemoControlError) {
        res
          .status(error.statusCode)
          .json({ error: error.message, code: error.code, blockers: error.blockers });
        return;
      }
      res.locals.postHogError = error;
      console.error('[API] Demo mode request failed:', error);
      res.status(500).json({ error: 'Internal server error' });
    }
  };
}

const control = [controlRateLimit, requirePermission('demo-mode.manage'), requirePosComputer];

router.get(
  '/status',
  controlRateLimit,
  requirePermission('demo-mode.manage'),
  handle((_req, res) => {
    res.json(demoStatus());
  }),
);

router.post(
  '/enter',
  ...control,
  requireMasterPin,
  handle((req, res) => {
    const seed = req.body?.seed as DemoSeedKind;
    if (!(DEMO_SEED_KINDS as readonly string[]).includes(seed) || req.body?.confirm !== true) {
      throw new DemoControlError('demo_invalid', 'Choose the training data and confirm', 400);
    }
    enterDemo({ seed, history: req.body?.history === true }, actor(req));
    res.json({ success: true, restarting: true });
  }),
);

router.post(
  '/exit',
  ...control,
  handle((req, res) => {
    exitDemo(actor(req));
    res.json({ success: true, restarting: true });
  }),
);

router.post(
  '/reset',
  ...control,
  handle((req, res) => {
    resetDemo(actor(req));
    res.json({ success: true, restarting: true });
  }),
);

router.post(
  '/delete',
  ...control,
  // Demo has no Master PIN; in live mode the usual one is required.
  (req: Request, res: Response, next: NextFunction) =>
    isDemoMode() ? next() : requireMasterPin(req, res, next),
  handle((req, res) => {
    res.json({ success: true, ...deleteDemo(actor(req)) });
  }),
);

function requireDemoMode(_req: Request, res: Response, next: NextFunction): void {
  if (!isDemoMode()) {
    res.status(404).json({ error: 'The virtual printer exists only in Demo mode' });
    return;
  }
  next();
}

const printing = [printRateLimit, requirePermission('printing.execute'), requireDemoMode];

router.get(
  '/virtual-prints',
  ...printing,
  handle((_req, res) => {
    res.json({ prints: listVirtualPrints() });
  }),
);

router.get(
  '/virtual-prints/:id/pdf',
  ...printing,
  handle((req, res) => {
    const pdf = readVirtualPrintPdf(String(req.params.id));
    if (!pdf) {
      res.status(404).json({ error: 'Print not found' });
      return;
    }
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', 'attachment; filename="DEMO-print.pdf"');
    res.send(pdf);
  }),
);

// Browser-side printers hand their jobs here instead of sending them to a device.
router.post(
  '/virtual-prints',
  ...printing,
  handle((req, res) => {
    const data = typeof req.body?.data === 'string' ? Buffer.from(req.body.data, 'base64') : null;
    const target = typeof req.body?.target === 'string' ? req.body.target : 'Browser printer';
    if (!data || data.length === 0 || data.length > MAX_PRINT_BYTES) {
      throw new DemoControlError('demo_invalid', 'data must be a print job of at most 1 MB', 400);
    }
    res.status(201).json({ print: recordVirtualPrint(data, target) });
  }),
);

export const demoRoutes = router;
