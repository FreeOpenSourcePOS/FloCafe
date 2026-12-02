import { AsyncResource } from 'async_hooks';
import type { NextFunction, Request, Response } from 'express';
import type { AuditActionId } from '../../shared/audit';
import { recordStandaloneAudit, type AuditRecord } from './audit-log';

type Described = Omit<AuditRecord, 'action'> | null;

export type RouteAudit = {
  action: AuditActionId;
  describe?: (req: Request) => Described;
};

/**
 * Audits successful calls to routes whose effect is outside the database (device
 * sessions, certificates, outbound messages), where there is no business
 * transaction to join. Keys are `METHOD /route/pattern`.
 */
export function auditSuccessfulRoutes(routes: Readonly<Record<string, RouteAudit>>) {
  return (req: Request, res: Response, next: NextFunction): void => {
    if (req.method === 'GET' || req.method === 'HEAD') return next();
    res.once(
      'finish',
      AsyncResource.bind(() => {
        if (res.statusCode >= 300 || !req.route) return;
        const entry = routes[`${req.method} ${String(req.route.path)}`];
        if (!entry) return;
        const described = entry.describe ? entry.describe(req) : {};
        if (described) recordStandaloneAudit({ action: entry.action, ...described });
      }),
    );
    next();
  };
}
