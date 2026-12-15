import { Router, type Request } from 'express';
import expressRateLimit, { ipKeyGenerator } from 'express-rate-limit';
import { requirePermission } from '../services/authorization';
import { aiErrorBody, classifyAiError, type AiStructuredError } from '../services/ai/errors';
import { parseChatRequest, runAiChatTurn, watchRequestAbort } from '../services/ai/chat-turn';

const router = Router();

const MAX_CONCURRENT_STREAMS_PER_USER = 2;
const activeStreams = new Map<string, number>();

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

export type AiStreamError = AiStructuredError;

/** Map a failure to the structured error codes of the assistant; messages never carry keys. */
export function toAiStreamError(err: unknown): AiStreamError {
  return classifyAiError(err);
}

router.post('/chat/stream', requirePermission('ai.use'), limiter, async (req, res) => {
  const actorId = userId(req);
  const open = activeStreams.get(actorId) ?? 0;
  if (open >= MAX_CONCURRENT_STREAMS_PER_USER) {
    const error: AiStreamError = {
      code: 'rate_limited',
      message: 'Too many AI replies are running; wait for one to finish',
      retryable: true,
      status: 429,
    };
    return res.status(429).json(aiErrorBody(error));
  }
  activeStreams.set(actorId, open + 1);
  let abort: ReturnType<typeof watchRequestAbort> | null = null;
  let started = false;
  const send = (event: string, data: unknown) => {
    if (res.writableEnded || res.destroyed) return;
    if (!started) {
      started = true;
      res.status(200);
      res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
      res.setHeader('Cache-Control', 'no-cache, no-transform');
      res.setHeader('X-Accel-Buffering', 'no');
      res.flushHeaders();
    }
    res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  };
  try {
    const parsed = parseChatRequest(req.body, actorId, { allowPreview: false, allowRetry: true });
    abort = watchRequestAbort(req, res);
    const result = await runAiChatTurn({
      actorId,
      parsed,
      signal: abort.signal,
      events: {
        onDelta: (text) => send('delta', { text }),
        onToolStart: (call) => send('tool.start', call),
        onToolResult: (outcome) => send('tool.result', outcome),
        onUi: (patch) => send('ui', patch),
        onConfirmation: (view) => send('confirmation.required', view),
        onFallback: (notice) => send('fallback', notice),
      },
    });
    send('usage', { ...result.usage, model: result.model });
    const rest = { ...result, usage: undefined };
    send('done', {
      ...rest,
      ...(parsed.retry ? { retryOf: parsed.retry.assistantMessageId } : {}),
    });
    res.end();
  } catch (err) {
    const failure = toAiStreamError(err);
    if (failure.status === 500) res.locals.postHogError = err;
    if (!started) {
      if (!res.headersSent) res.status(failure.status).json(aiErrorBody(failure));
    } else {
      send('error', aiErrorBody(failure));
      res.end();
    }
  } finally {
    abort?.dispose();
    const left = (activeStreams.get(actorId) ?? 1) - 1;
    if (left > 0) activeStreams.set(actorId, left);
    else activeStreams.delete(actorId);
  }
});

export const aiStreamRoutes = router;
