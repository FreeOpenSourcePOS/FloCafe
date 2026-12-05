/** The inbox for orders that arrive from outside the till. */
import { Router, type Request, type Response } from 'express';
import expressRateLimit from 'express-rate-limit';
import type { ChannelOrderEdit, ChannelOrderType } from '../../shared/channel-orders';
import { CHANNEL_ORDER_TYPES } from '../../shared/channel-orders';
import { requireAnyPermission, requirePermission } from '../services/authorization';
import { confirmManualPayment, declineManualPayment } from '../services/online-payments/manual';
import { AssistError, listOpenAssists, resolveAssist } from '../services/table-assist';
import {
  acceptChannelOrder,
  channelSummary,
  ChannelOrderError,
  getChannelOrder,
  listChannelOrders,
  readChannelSettings,
  rejectChannelOrder,
  simulateChannelOrder,
  updateChannelSettings,
} from '../services/channel-orders';

const router = Router();

const limit = expressRateLimit({
  windowMs: 60 * 1000,
  limit: 300,
  standardHeaders: true,
  legacyHeaders: false,
});
const manage = [limit, requirePermission('channel-orders.manage')];

const userId = (req: Request): string =>
  String((req as Request & { user?: { userId?: string } }).user?.userId || '');

function handle(work: (req: Request, res: Response) => unknown) {
  return async (req: Request, res: Response): Promise<void> => {
    try {
      const body = await work(req, res);
      if (!res.headersSent) res.json(body);
    } catch (error) {
      if (error instanceof ChannelOrderError || error instanceof AssistError) {
        res.status(error.statusCode).json({ error: error.message, code: error.code });
        return;
      }
      const refusal = error as { statusCode?: number; code?: string; message?: string };
      // The order handlers refuse with a status and a readable reason.
      if (refusal.statusCode && refusal.statusCode < 500) {
        res
          .status(refusal.statusCode)
          .json({ error: refusal.message, code: String(refusal.code ?? 'order_refused') });
        return;
      }
      res.locals.postHogError = error;
      console.error('[API] Channel order request failed:', error);
      res.status(500).json({ error: 'Internal server error' });
    }
  };
}

router.get(
  '/summary',
  ...manage,
  handle(() => channelSummary()),
);

router.get(
  '/settings',
  limit,
  requireAnyPermission('channel-orders.manage', 'settings.view', 'settings.manage'),
  handle(() => ({ settings: readChannelSettings() })),
);

router.put(
  '/settings',
  limit,
  requirePermission('settings.manage'),
  handle((req) => ({ settings: updateChannelSettings(req.body ?? {}) })),
);

router.put(
  '/pause',
  ...manage,
  handle((req) => ({
    settings: updateChannelSettings({ paused: req.body?.paused }),
  })),
);

router.post(
  '/simulate',
  ...manage,
  handle(async (req, res) => {
    const type = (CHANNEL_ORDER_TYPES as readonly unknown[]).includes(req.body?.order_type)
      ? (req.body.order_type as ChannelOrderType)
      : 'dine_in';
    res.status(201);
    return { order: await simulateChannelOrder(type) };
  }),
);

router.get(
  '/',
  ...manage,
  handle((req) => ({ orders: listChannelOrders(req.query.status) })),
);

router.get(
  '/assists',
  ...manage,
  handle(() => ({ assists: listOpenAssists() })),
);

router.post(
  '/assists/:id/resolve',
  ...manage,
  handle((req) => ({ assist: resolveAssist(String(req.params.id), userId(req)) })),
);

router.get(
  '/:id',
  ...manage,
  handle((req) => ({ order: getChannelOrder(String(req.params.id)) })),
);

router.post(
  '/:id/accept',
  ...manage,
  handle(async (req) => {
    const edits = Array.isArray(req.body?.edits) ? (req.body.edits as ChannelOrderEdit[]) : [];
    return {
      order: await acceptChannelOrder(
        String(req.params.id),
        { userId: userId(req), request: req },
        edits,
      ),
    };
  }),
);

router.post(
  '/:id/reject',
  ...manage,
  handle(async (req) => ({
    order: await rejectChannelOrder(String(req.params.id), userId(req), req.body ?? {}),
  })),
);

router.post(
  '/:id/payment/confirm',
  ...manage,
  handle(async (req) => {
    await confirmManualPayment(String(req.params.id), { userId: userId(req), request: req });
    return { order: getChannelOrder(String(req.params.id)) };
  }),
);

router.post(
  '/:id/payment/decline',
  ...manage,
  handle((req) => {
    declineManualPayment(String(req.params.id), userId(req));
    return { order: getChannelOrder(String(req.params.id)) };
  }),
);

export const channelOrderRoutes = router;
