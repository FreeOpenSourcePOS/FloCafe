import type { Express, Request, RequestHandler, Response } from 'express';
import expressRateLimit from 'express-rate-limit';
import { forwardToMainApi } from './main-api-forward';

const perMinute = (limit: number) =>
  expressRateLimit({ windowMs: 60_000, limit, standardHeaders: true, legacyHeaders: false });

/**
 * Kitchen ticket routes of the Server App and the KDS server. The main API checks printing.execute,
 * so a companion device can print only what its user could print there.
 */
export function mountKitchenTicketRoutes(
  app: Express,
  requireAuth: RequestHandler,
  print: RequestHandler = perMinute(30),
): void {
  const read = perMinute(600);
  const forward = (path: (id: string) => string) => (req: Request, res: Response) =>
    forwardToMainApi(req, res, path(encodeURIComponent(String(req.params.id ?? ''))));

  app.post(
    '/api/printers/print-kot',
    print,
    requireAuth,
    forward(() => '/printers/print-kot'),
  );
  app.get(
    '/api/printers/kot-stations/:id',
    read,
    requireAuth,
    forward((id) => `/printers/kot-stations/${id}`),
  );
  app.get(
    '/api/kitchen-tickets/unprinted',
    read,
    requireAuth,
    forward(() => '/kitchen-tickets/unprinted'),
  );
  for (const action of ['print', 'dismiss']) {
    app.post(
      `/api/kitchen-tickets/unprinted/:id/${action}`,
      print,
      requireAuth,
      forward((id) => `/kitchen-tickets/unprinted/${id}/${action}`),
    );
  }
}
