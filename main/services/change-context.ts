import { AsyncLocalStorage } from 'async_hooks';
import { randomBytes, randomUUID, timingSafeEqual } from 'crypto';
import type { NextFunction, Request, Response } from 'express';
import type { AuditSource } from '../../shared/audit';
import { isOperationReference } from '../lib/operation-failure';

export type ChangeContext = {
  request: Request | null;
  /** Set for background work done on behalf of an outside source, not a request. */
  integration?: IntegrationActor;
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
    const path = req.path.toLowerCase();
    if (path.startsWith('/api/integrations/v1')) source = 'api';
    else if (proxied !== null) source = 'server_app';
    else if (surface === 'pos' && path.startsWith('/api/kds')) source = 'kds';
    const agent = (req as Request & { agentCall?: { correlationId: string } }).agentCall;
    if (agent) source = 'ai';
    const operationId = req.get('x-operation-id');
    storage.run(
      {
        request: req,
        source,
        ip: normalizeAddress(proxied !== null ? proxied : req.socket.remoteAddress),
        correlationId:
          agent?.correlationId ?? (isOperationReference(operationId) ? operationId : randomUUID()),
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

/** Runs a confirmed AI operation: audit rows carry source `ai` and the staff member who confirmed. */
export function runAsAiUser<T>(userId: string, fn: () => T): T {
  const request = { user: { userId } } as unknown as Request;
  return storage.run({ request, source: 'ai', ip: null, correlationId: randomUUID() }, fn);
}

/**
 * What made a change when no staff member did: an API key, or a channel such as
 * the QR ordering page. Writes are attributed to it, not to a person.
 */
export type IntegrationActor = {
  keyId: string;
  label: string;
  externalSystem: string;
  type?: 'api_key' | 'channel';
};

/** Runs work as an outside channel, for orders accepted without a person. */
export function runAsChannel<T>(source: string, label: string, fn: () => T): T {
  return storage.run(
    {
      request: null,
      source: source === 'qr' ? 'qr' : 'api',
      ip: null,
      correlationId: randomUUID(),
      integration: { keyId: source, label, externalSystem: source, type: 'channel' },
    },
    fn,
  );
}

export function getContextIntegration(): IntegrationActor | null {
  const stored = getChangeContext()?.integration;
  if (stored) return stored;
  const request = getChangeContext()?.request as
    | (Request & { integration?: IntegrationActor })
    | null
    | undefined;
  return request?.integration ?? null;
}

export function getContextUserId(): string | null {
  const request = getChangeContext()?.request as
    | (Request & { user?: { userId?: string; id?: string } })
    | null
    | undefined;
  return request?.user?.userId ?? request?.user?.id ?? null;
}
