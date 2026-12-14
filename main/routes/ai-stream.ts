import { Router, type Request } from 'express';
import expressRateLimit, { ipKeyGenerator } from 'express-rate-limit';
import { sanitizeLogTail } from '../lib/log-sanitizer';
import { AiError } from '../services/ai-error';
import { requirePermission } from '../services/authorization';
import { CapabilityUnavailableError } from '../services/ai/assignments';
import { parseChatRequest, runAiChatTurn, watchRequestAbort } from '../services/ai/chat-turn';
import { OutboundUrlError } from '../security/outbound-url';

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

export type AiStreamError = {
  code: string;
  message: string;
  retryable: boolean;
  status: number;
};

/** Map a failure to the structured error codes of the assistant; messages never carry keys. */
export function toAiStreamError(err: unknown): AiStreamError {
  if (err instanceof AiError) {
    const message = sanitizeLogTail(err.message);
    const upstream = /^AI provider returned (\d{3})$/.exec(err.message);
    const make = (code: string, retryable: boolean): AiStreamError => ({
      code,
      message,
      retryable,
      status: err.statusCode,
    });
    if (err instanceof CapabilityUnavailableError) return make('capability_unavailable', false);
    if (err.statusCode === 499) return make('cancelled', true);
    if (err.statusCode === 504) return make('timeout', true);
    if (err.statusCode === 403) return make('forbidden', false);
    if (err.statusCode === 429) return make('rate_limited', true);
    if (upstream) {
      const status = Number(upstream[1]);
      if (status === 401 || status === 403) return make('invalid_credentials', false);
      if (status === 402) return make('insufficient_credits', false);
      if (status === 404) return make('model_unavailable', false);
      if (status === 413) return make('context_limit', false);
      if (status === 429) return make('rate_limited', true);
      return make('provider_unreachable', true);
    }
    if (err.statusCode === 409 && /Choose a provider/.test(err.message)) {
      return make('capability_unavailable', false);
    }
    if (/per-request budget/i.test(err.message)) return make('request_budget_exceeded', false);
    if (/budget/i.test(err.message)) return make('budget_exceeded', false);
    if (/consent/i.test(err.message)) return make('consent_required', false);
    if (/Offline mode|Optional network/i.test(err.message)) return make('offline', true);
    if (err.statusCode === 502) return make('provider_unreachable', true);
    return make('invalid_request', false);
  }
  if (err instanceof OutboundUrlError) {
    return {
      code: 'invalid_request',
      message: sanitizeLogTail(err.message),
      retryable: false,
      status: 400,
    };
  }
  return { code: 'internal', message: 'Internal server error', retryable: false, status: 500 };
}

router.post('/chat/stream', requirePermission('ai.use'), limiter, async (req, res) => {
  const actorId = userId(req);
  const open = activeStreams.get(actorId) ?? 0;
  if (open >= MAX_CONCURRENT_STREAMS_PER_USER) {
    const error = {
      code: 'rate_limited',
      message: 'Too many AI replies are running; wait for one to finish',
      retryable: true,
      status: 429,
    };
    return res.status(429).json({ error: error.message, ...error });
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
      if (!res.headersSent) res.status(failure.status).json({ error: failure.message, ...failure });
    } else {
      send('error', failure);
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
