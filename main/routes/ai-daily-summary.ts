import { Router, type Request, type Response } from 'express';
import { withTxn } from '../db';
import { requirePermission } from '../services/authorization';
import { AiError } from '../services/ai-error';
import { recordAudit } from '../services/audit-log';
import {
  buildDailySummaryText,
  getDailySummaryConfig,
  getDailySummaryState,
  saveDailySummaryConfig,
} from '../services/ai/daily-summary';

const router = Router();
const manage = requirePermission('ai.manage');

const handle = (fn: (req: Request, res: Response) => unknown) => (req: Request, res: Response) => {
  try {
    fn(req, res);
  } catch (error) {
    if (error instanceof AiError) {
      res.status(error.statusCode).json({ error: error.message });
      return;
    }
    console.error('[AI] Daily summary request failed');
    res.status(500).json({ error: 'The request failed' });
  }
};

router.get(
  '/daily-summary',
  manage,
  handle((_req, res) => {
    const { body, generatedFor, generatedAt, deliveredFor } = getDailySummaryState();
    res.json({
      config: getDailySummaryConfig(),
      latest: body ? { businessDate: generatedFor, generatedAt, deliveredFor, body } : null,
    });
  }),
);

// Owner only; delivery is a separate switch from the schedule and both start off.
router.put(
  '/daily-summary',
  manage,
  handle((req, res) => {
    const before = getDailySummaryConfig();
    const config = saveDailySummaryConfig(req.body ?? {});
    const changed = (Object.keys(config) as (keyof typeof config)[]).filter(
      (key) => config[key] !== before[key],
    );
    withTxn(() =>
      recordAudit({
        action: 'settings.updated',
        entityId: 'ai_daily_summary',
        entityName: 'ai_daily_summary',
        details: { area: 'ai_daily_summary', changed: changed.join(',') },
      }),
    );
    res.json({ config });
  }),
);

// Builds today's figures for the owner to read; it neither stores nor sends anything.
router.post(
  '/daily-summary/preview',
  manage,
  handle((_req, res) => {
    res.json(buildDailySummaryText());
  }),
);

export const aiDailySummaryRoutes = router;
