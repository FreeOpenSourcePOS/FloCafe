/** Invoke a staff route so integration writes share POS pricing, stock and audit rules. */
import type { Request, RequestHandler, Response, Router } from 'express';
import { getDatabase } from '../../db';
import { withFullMenu } from '../menu-access';
import { IntegrationError } from './errors';

type Method = 'get' | 'post' | 'put' | 'patch';

type RouterLayer = {
  route?: { path: string; stack: { method?: string; handle: RequestHandler }[] };
};

export function routeHandler(router: Router, method: Method, path: string): RequestHandler {
  const layers = (router as unknown as { stack: RouterLayer[] }).stack;
  for (const layer of layers) {
    if (layer.route?.path !== path) continue;
    const handlers = layer.route.stack.filter((entry) => entry.method === method);
    if (handlers.length > 0) return handlers[handlers.length - 1].handle;
  }
  throw new Error(`No ${method.toUpperCase()} ${path} route handler`);
}

export type Invocation = {
  method: Method;
  path: string;
  params?: Record<string, string>;
  query?: Record<string, string>;
  body: Record<string, unknown>;
  headers?: Record<string, string>;
  userId: string;
};

export type InvocationResult = { status: number; body: any };

export function invokeRoute(
  handler: RequestHandler,
  source: Request,
  input: Invocation,
): Promise<InvocationResult> {
  const user = getDatabase().prepare('SELECT role FROM users WHERE id = ?').get(input.userId) as
    | { role: string }
    | undefined;
  const headers: Record<string, string> = Object.fromEntries(
    Object.entries(input.headers ?? {}).map(([name, value]) => [name.toLowerCase(), value]),
  );
  const get = (name: string) => headers[name.toLowerCase()];
  const request = {
    method: input.method.toUpperCase(),
    path: input.path,
    url: input.path,
    originalUrl: input.path,
    baseUrl: '',
    params: input.params ?? {},
    query: input.query ?? {},
    body: input.body,
    headers,
    get,
    header: get,
    ip: source.ip,
    socket: source.socket,
    internalInvocation: true,
    user: { userId: input.userId, role: user?.role },
  };

  return new Promise((resolve, reject) => {
    let status = 200;
    const finish = (body: unknown) => {
      resolve({ status, body });
      return response;
    };
    const response = {
      locals: {} as Record<string, unknown>,
      get statusCode() {
        return status;
      },
      status(code: number) {
        status = code;
        return response;
      },
      setHeader: () => response,
      set: () => response,
      getHeader: () => undefined,
      json: finish,
      send: finish,
      end: () => finish(undefined),
    };
    const next = (error?: unknown) =>
      reject(error ?? new Error(`${input.path} passed the request on without answering`));
    try {
      handler(request as unknown as Request, response as unknown as Response, next);
    } catch (error) {
      reject(error);
    }
  });
}

/** For orders a customer placed: the menu limits of the staff member accepting them do not apply. */
export function invokeWithFullMenu(...args: Parameters<typeof invokeRoute>) {
  return withFullMenu(() => invokeRoute(...args));
}

/** Runs a synchronous route handler inline so callers can share a SQLite transaction. */
export function invokeRouteSync(
  handler: RequestHandler,
  source: Request,
  input: Invocation,
): InvocationResult {
  const user = getDatabase().prepare('SELECT role FROM users WHERE id = ?').get(input.userId) as
    | { role: string }
    | undefined;
  const headers: Record<string, string> = Object.fromEntries(
    Object.entries(input.headers ?? {}).map(([name, value]) => [name.toLowerCase(), value]),
  );
  const get = (name: string) => headers[name.toLowerCase()];
  const request = {
    method: input.method.toUpperCase(),
    path: input.path,
    url: input.path,
    originalUrl: input.path,
    baseUrl: '',
    params: input.params ?? {},
    query: input.query ?? {},
    body: input.body,
    headers,
    get,
    header: get,
    ip: source.ip,
    socket: source.socket,
    internalInvocation: true,
    user: { userId: input.userId, role: user?.role },
  };
  let status = 200;
  let settled = false;
  let resultBody: unknown;
  let passedError: unknown;
  const finish = (body: unknown) => {
    settled = true;
    resultBody = body;
    return response;
  };
  const response = {
    locals: {} as Record<string, unknown>,
    get statusCode() {
      return status;
    },
    status(code: number) {
      status = code;
      return response;
    },
    setHeader: () => response,
    set: () => response,
    getHeader: () => undefined,
    json: finish,
    send: finish,
    end: () => finish(undefined),
  };
  const next = (error?: unknown) => {
    passedError = error ?? new Error(`${input.path} passed the request on without answering`);
  };
  const maybePromise = handler(
    request as unknown as Request,
    response as unknown as Response,
    next,
  ) as unknown;
  if (passedError) throw passedError;
  if (maybePromise && typeof (maybePromise as Promise<unknown>).then === 'function') {
    throw new Error(`${input.path} returned a Promise; invokeRouteSync requires a sync handler`);
  }
  if (!settled) {
    throw new Error(`${input.path} finished without answering`);
  }
  return { status, body: resultBody };
}

/** Turns a staff route refusal into the integration error shape. */
export function expectSuccess(result: InvocationResult, fallbackCode: string): any {
  if (result.status < 400) return result.body;
  if (result.status >= 500) {
    throw new IntegrationError(500, 'internal_error', 'The POS could not complete the request');
  }
  const message = String(result.body?.error ?? 'The POS refused the request');
  const code = typeof result.body?.code === 'string' ? result.body.code : fallbackCode;
  throw new IntegrationError(result.status, code.toLowerCase(), message);
}
