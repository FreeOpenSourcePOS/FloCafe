import { AsyncLocalStorage } from 'async_hooks';
import { randomBytes, randomUUID, timingSafeEqual } from 'crypto';
import type { NextFunction, Request, Response } from 'express';
import type { AuditSource } from '../../shared/audit';
import { isOperationReference } from '../lib/operation-failure';

export type ChangeContext = {
  request: Request | null;
  source: AuditSource;
  ip: string | null;
  correlationId: string;
};

const storage = new AsyncLocalStorage<ChangeContext>();

let observeRefusal: ((req: Request, res: Response) => void) | null = null;

/** Registered by the audit layer; injected to keep this module free of the database. */
export function setRefusalObserver(observer: (req: Request, res: Response) => void): void {
  observeRefusal = observer;
}

// Lets the Server App proxy hand the real client address to the main API. The
// secret never leaves this process, so a LAN client cannot claim another address.
const forwardingSecret = randomBytes(32);
const FORWARD_SECRET_HEADER = 'x-flo-forward-secret';
const FORWARD_IP_HEADER = 'x-flo-forward-ip';

export function forwardedAttributionHeaders(req: Request): Record<string, string> {
  return {
    [FORWARD_SECRET_HEADER]: forwardingSecret.toString('hex'),
    [FORWARD_IP_HEADER]: req.socket.remoteAddress || '',
  };
}

function forwardedIp(req: Request): string | null {
  const presented = req.headers[FORWARD_SECRET_HEADER];
  if (typeof presented !== 'string') return null;
  const candidate = Buffer.from(presented, 'hex');
  if (candidate.length !== forwardingSecret.length) return null;
  if (!timingSafeEqual(candidate, forwardingSecret)) return null;
  const ip = req.headers[FORWARD_IP_HEADER];
  return typeof ip === 'string' ? ip : '';
}

function normalizeAddress(address: string | undefined | null): string | null {
  if (!address) return null;
  return address.toLowerCase().replace(/^::ffff:/, '');
}

/** Install after body parsing: stream callbacks would otherwise drop the context. */
export function changeContextMiddleware(surface: 'pos' | 'kds' | 'server_app') {
  return (req: Request, res: Response, next: NextFunction): void => {
    const proxied = surface === 'pos' ? forwardedIp(req) : null;
    let source: AuditSource = surface;
    if (proxied !== null) source = 'server_app';
    else if (surface === 'pos' && req.path.toLowerCase().startsWith('/api/kds')) source = 'kds';
    const operationId = req.get('x-operation-id');
    storage.run(
      {
        request: req,
        source,
        ip: normalizeAddress(proxied !== null ? proxied : req.socket.remoteAddress),
        correlationId: isOperationReference(operationId) ? operationId : randomUUID(),
      },
      () => {
        observeRefusal?.(req, res);
        next();
      },
    );
  };
}

export function getChangeContext(): ChangeContext | null {
  return storage.getStore() ?? null;
}

/** Runs background work (sweepers, schedulers) attributed to the system actor. */
export function runAsSystem<T>(fn: () => T): T {
  return storage.run(
    { request: null, source: 'system', ip: null, correlationId: randomUUID() },
    fn,
  );
}

export function getContextUserId(): string | null {
  const request = getChangeContext()?.request as
    | (Request & { user?: { userId?: string; id?: string } })
    | null
    | undefined;
  return request?.user?.userId ?? request?.user?.id ?? null;
}
