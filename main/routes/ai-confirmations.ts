import { Router, type Request, type Response } from 'express';
import expressRateLimit, { ipKeyGenerator } from 'express-rate-limit';
import { sanitizeLogTail } from '../lib/log-sanitizer';
import { AiError } from '../services/ai-error';
import { requirePermission } from '../services/authorization';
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
