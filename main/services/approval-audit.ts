import { AsyncResource } from 'async_hooks';
import type { Request, Response } from 'express';
import { recordStandaloneAudit } from './audit-log';

const PIN_REASON_RE = /pin/i;

/**
 * Records refused Staff Approval PINs by watching responses, so every route that
 * accepts an override PIN is covered without each one remembering to log it.
 */
export function observeApprovalRefusal(req: Request, res: Response): void {
  const body = req.body as { override_pin?: unknown; overridePin?: unknown } | undefined;
  if (!body?.override_pin && !body?.overridePin) return;
  let reason: string | null = null;
  const send = res.json.bind(res);
  res.json = (payload: unknown) => {
    const fields = (payload ?? {}) as Record<string, unknown>;
    reason =
      [fields.code, fields.reason, fields.display_code, fields.error]
        .filter((value): value is string => typeof value === 'string')
        .find((value) => PIN_REASON_RE.test(value)) ?? null;
    return send(payload);
  };
  res.once(
    'finish',
    AsyncResource.bind(() => {
      if (!reason || (res.statusCode !== 403 && res.statusCode !== 429)) return;
      const user = (req as Request & { user?: { userId?: string } }).user;
      recordStandaloneAudit({
        action: 'approval_pin.failed',
        outcome: res.statusCode === 429 ? 'rate_limited' : 'denied',
        actor: user?.userId ? { type: 'staff', id: user.userId } : { type: 'system', id: null },
        details: { method: req.method, route: req.originalUrl.split('?')[0], reason },
      });
    }),
  );
}
