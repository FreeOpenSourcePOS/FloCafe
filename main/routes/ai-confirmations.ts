import { Router, type Request, type Response } from 'express';
import expressRateLimit, { ipKeyGenerator } from 'express-rate-limit';
import { sanitizeLogTail } from '../lib/log-sanitizer';
import { AiError } from '../services/ai-error';
import { requirePermission } from '../services/authorization';
import { buildMenuDraftCsv } from '../services/ai/confirmations/menu-import';
import { getConfirmationRow, sweepConfirmations } from '../services/ai/confirmations/store';
import {
  cancelConfirmation,
  confirmConfirmation,
  listConfirmations,
} from '../services/ai/confirmations/service';

const router = Router();

function userId(req: Request): string {
  return String((req as Request & { user?: { userId?: string } }).user?.userId || '');
}

const limiter = expressRateLimit({
  windowMs: 60_000,
  limit: 30,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => userId(req) || ipKeyGenerator(req.ip || '127.0.0.1'),
});

function handleError(res: Response, err: unknown): void {
  if (err instanceof AiError) {
    const code = (err as AiError & { code?: string }).code;
    res
      .status(err.statusCode)
      .json({ error: sanitizeLogTail(err.message), ...(code ? { code } : {}) });
    return;
  }
  res.locals.postHogError = err;
  res.status(500).json({ error: 'Internal server error' });
}

function idParam(req: Request): string {
  const id = String(req.params.id || '').trim();
  if (!id || id.length > 64) throw new AiError(400, 'Invalid confirmation id');
  return id;
}

router.get('/confirmations', requirePermission('ai.use'), limiter, (req, res) => {
  try {
    const conversationId =
      typeof req.query.conversationId === 'string' ? req.query.conversationId.trim() : '';
    res.json({
      confirmations: listConfirmations(userId(req), {
        ...(conversationId ? { conversationId: conversationId.slice(0, 128) } : {}),
        pendingOnly: req.query.pending === 'true',
      }),
    });
  } catch (err) {
    handleError(res, err);
  }
});

/** The draft CSV behind a menu import card, for the products import review; read-only. */
router.get(
  '/confirmations/:id/menu-draft',
  requirePermission('ai.use'),
  requirePermission('catalog.import-export'),
  limiter,
  (req, res) => {
    try {
      sweepConfirmations(userId(req));
      const row = getConfirmationRow(idParam(req));
      if (!row || row.user_id !== userId(req) || row.tool_id !== 'menu.import.propose') {
        throw new AiError(404, 'Menu import draft not found');
      }
      if (row.status !== 'pending') throw new AiError(409, `This draft is ${row.status}`);
      res.json({
        csv: buildMenuDraftCsv(JSON.parse(row.args_json)),
        filename: 'ai-menu-draft.csv',
      });
    } catch (err) {
      handleError(res, err);
    }
  },
);

router.post(
  '/confirmations/:id/confirm',
  requirePermission('ai.use'),
  limiter,
  async (req, res) => {
    try {
      res.json({ confirmation: await confirmConfirmation(userId(req), idParam(req)) });
    } catch (err) {
      handleError(res, err);
    }
  },
);

router.post('/confirmations/:id/cancel', requirePermission('ai.use'), limiter, (req, res) => {
  try {
    res.json({ confirmation: cancelConfirmation(userId(req), idParam(req)) });
  } catch (err) {
    handleError(res, err);
  }
});

export const aiConfirmationRoutes = router;
