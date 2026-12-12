import { Router, type Request, type Response } from 'express';
import expressRateLimit, { ipKeyGenerator } from 'express-rate-limit';
import { getDatabase, now } from '../db';
import { requirePermission } from '../services/authorization';
import { AiError } from '../services/ai-error';
import { sanitizeLogTail } from '../lib/log-sanitizer';

export const AI_CONVERSATION_KINDS = [
  'general',
  'inventory',
  'sales',
  'customers',
  'products',
] as const;
const MAX_TITLE_LENGTH = 120;

const router = Router();

function userId(req: Request): string {
  return String((req as Request & { user?: { userId?: string } }).user?.userId || '');
}

const limiter = expressRateLimit({
  windowMs: 60_000,
  limit: 60,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => userId(req) || ipKeyGenerator(req.ip || '127.0.0.1'),
});

function handleError(res: Response, err: unknown): void {
  if (err instanceof AiError) {
    res.status(err.statusCode).json({ error: sanitizeLogTail(err.message) });
    return;
  }
  res.locals.postHogError = err;
  res.status(500).json({ error: 'Internal server error' });
}

function cleanTitle(value: unknown): string {
  // Strip control characters so a title can never smuggle terminal or markup noise.
  // eslint-disable-next-line no-control-regex
  const title =
    typeof value === 'string' ? value.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim() : '';
  if (!title) throw new AiError(400, 'Title is required');
  if (title.length > MAX_TITLE_LENGTH) throw new AiError(400, 'Title is too long');
  return title;
}

router.patch('/history/:id', requirePermission('ai.use'), limiter, (req, res) => {
  try {
    const db = getDatabase();
    const actorId = userId(req);
    const id = String(req.params.id || '').trim();
    const body = (req.body ?? {}) as { title?: unknown; contextKind?: unknown };
    const hasTitle = body.title !== undefined;
    const hasKind = body.contextKind !== undefined;
    if (!hasTitle && !hasKind) throw new AiError(400, 'Nothing to update');
    const title = hasTitle ? cleanTitle(body.title) : null;
    if (
      hasKind &&
      !(AI_CONVERSATION_KINDS as readonly string[]).includes(String(body.contextKind))
    ) {
      throw new AiError(400, 'Unknown conversation kind');
    }
    const kind = hasKind ? String(body.contextKind) : null;
    // Renaming or re-kinding keeps the conversation's recency order.
    const result = db
      .prepare(
        'UPDATE ai_conversations SET title = COALESCE(?, title), context_kind = COALESCE(?, context_kind) WHERE id = ? AND user_id = ?',
      )
      .run(title, kind, id, actorId);
    if (!result.changes) throw new AiError(404, 'Conversation not found');
    const conversation = db
      .prepare(
        'SELECT id,title,context_kind,created_at,updated_at FROM ai_conversations WHERE id=? AND user_id=?',
      )
      .get(id, actorId);
    res.json({ conversation });
  } catch (err) {
    handleError(res, err);
  }
});

router.delete('/history/:id', requirePermission('ai.use'), limiter, (req, res) => {
  try {
    const db = getDatabase();
    const actorId = userId(req);
    const id = String(req.params.id || '').trim();
    db.transaction(() => {
      const result = db
        .prepare('DELETE FROM ai_conversations WHERE id=? AND user_id=?')
        .run(id, actorId);
      if (!result.changes) throw new AiError(404, 'Conversation not found');
      // Proposals carry no conversation link, so this matches clearing history; applied batches stay undoable.
      db.prepare(
        "DELETE FROM ai_proposals WHERE user_id=? AND status='pending' AND id NOT IN (SELECT proposal_id FROM ai_batches)",
      ).run(actorId);
    })();
    res.json({ ok: true, deletedAt: now() });
  } catch (err) {
    handleError(res, err);
  }
});

export const aiConversationRoutes = router;
