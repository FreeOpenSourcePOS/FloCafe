import { Router, type Request, type Response } from 'express';
import expressRateLimit, { ipKeyGenerator } from 'express-rate-limit';
import { withTxn } from '../db';
import { requirePermission } from '../services/authorization';
import { AiError } from '../services/ai-error';
import { recordAudit } from '../services/audit-log';
import {
  buildUsageReport,
  deleteManualPrice,
  listModelPrices,
  saveManualPrice,
} from '../services/ai/usage';

const router = Router();
const manage = requirePermission('ai.manage');
// The report scans a month of rows; one dashboard refreshes a few times a minute at most.
const limiter = expressRateLimit({
  windowMs: 60_000,
  limit: 60,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) =>
    String((req as Request & { user?: { userId?: string } }).user?.userId || '') ||
    ipKeyGenerator(req.ip || '127.0.0.1'),
});

const handle = (fn: (req: Request, res: Response) => unknown) => (req: Request, res: Response) => {
  try {
    fn(req, res);
  } catch (error) {
    if (error instanceof AiError) {
      res.status(error.statusCode).json({ error: error.message });
      return;
    }
    console.error('[AI] Usage request failed');
    res.status(500).json({ error: 'The request failed' });
  }
};

const audit = (entityId: string, change: string) =>
  withTxn(() =>
    recordAudit({
      action: 'settings.updated',
      entityId,
      entityName: entityId,
      details: { area: 'ai_pricing', change },
    }),
  );

router.get(
  '/usage',
  manage,
  limiter,
  handle((req, res) => {
    res.json(buildUsageReport(req.query.days));
  }),
);

router.get(
  '/pricing',
  manage,
  limiter,
  handle((_req, res) => {
    res.json({ prices: listModelPrices() });
  }),
);

router.put(
  '/pricing',
  manage,
  limiter,
  handle((req, res) => {
    const price = saveManualPrice(req.body);
    audit(`${price.providerKind}/${price.modelId}`, 'manual price saved');
    res.json({ price });
  }),
);

router.delete(
  '/pricing',
  manage,
  limiter,
  handle((req, res) => {
    const providerKind = String(req.query.providerKind ?? '');
    const modelId = String(req.query.modelId ?? '');
    if (!deleteManualPrice(providerKind, modelId)) throw new AiError(404, 'Price not found');
    audit(`${providerKind}/${modelId}`, 'manual price removed');
    res.json({ ok: true });
  }),
);

export const aiUsageRoutes = router;
