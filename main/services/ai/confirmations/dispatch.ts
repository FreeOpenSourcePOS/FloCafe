import type { Request, Router } from 'express';
import { AiError } from '../../ai-error';
import { runAsAiUser } from '../../change-context';
import { invokeRoute, routeHandler } from '../../integrations/invoke';

type Call = {
  userId: string;
  router: Router;
  method: 'post' | 'put' | 'patch';
  /** The route's own pattern, for example `/:id/stock`. */
  path: string;
  params?: Record<string, string>;
  body: Record<string, unknown>;
  headers?: Record<string, string>;
  /** Pass a server-side failure message through (print errors say why the printer failed). */
  exposeServerErrors?: boolean;
};

// Handlers only read the address and socket of the request they are given.
const LOCAL_SOURCE = {
  ip: '127.0.0.1',
  socket: { remoteAddress: '127.0.0.1' },
} as unknown as Request;

/**
 * Runs the real staff route handler for the confirming user, attributed to the AI source. The
 * handler enforces its own role, shift, cash, schedule and PIN rules; a refusal comes back as an
 * `AiError` carrying the route's own message and status, and never retries.
 */
export async function callStaffRoute(call: Call): Promise<Record<string, any>> {
  const result = await runAsAiUser(call.userId, () =>
    invokeRoute(routeHandler(call.router, call.method, call.path), LOCAL_SOURCE, {
      method: call.method,
      path: call.path,
      params: call.params,
      body: call.body,
      headers: call.headers,
      userId: call.userId,
    }),
  );
  if (result.status < 400) return (result.body ?? {}) as Record<string, any>;
  const body = (result.body ?? {}) as { error?: unknown; code?: unknown };
  if (result.status >= 500 && !(call.exposeServerErrors && typeof body.error === 'string')) {
    throw new AiError(500, 'The POS could not complete the request');
  }
  const message = typeof body.error === 'string' ? body.error : 'The POS refused the request';
  const error = new AiError(result.status, message.slice(0, 300));
  if (typeof body.code === 'string') Object.assign(error, { code: body.code });
  throw error;
}
