import { Router, Request, Response } from 'express';
import { getDatabase, getSettingValue, withTxn } from '../db';
import { hasPermission, requirePermission } from '../services/authorization';
import { recordAudit } from '../services/audit-log';
import { webhookDeliveryBlocked } from '../services/integrations/webhooks';
import { ChannelOrderError } from '../services/channel-orders';
import { gatewayConnector } from '../services/gateway/connector';
import { adapterFor } from '../services/partners/adapters';
import {
  connectPartner,
  disconnectPartner,
  getConnection,
  listPartners,
  requireCapability,
  setPartnerCapabilities,
} from '../services/partners/connections';
import { PartnerError } from '../services/partners/credentials';
import {
  cancelDelivery,
  deliveryJobsForOrder,
  dispatchWithFallback,
  quoteDelivery,
} from '../services/partners/dispatch';
import { startPartnerAutoDispatch } from '../services/partners/auto-dispatch';
import { readDispatchSettings, saveDispatchSettings } from '../services/partners/dispatch-settings';
import {
  ingestPartnerOrder,
  discardPendingOrder,
  listPendingMappings,
  partnerOrderMetaFor,
  resolvePendingOrder,
} from '../services/partners/inbound';
import { suggestItemMappings } from '../services/partners/mapping-suggestions';
import { partnerOrderMoneyFor, setPartnerOrderMoney } from '../services/partners/money';
import { riderCashState, setRiderCash } from '../services/partners/rider-cash';
import type { AuthedRequest } from './cash-sessions';
import { startPartnerStatusPush } from '../services/partners/status-push';
import { startPartnerStockSync } from '../services/partners/stock-sync';
import {
  clearGaveUpPartnerPushes,
  getPartnerQueueStatus,
  retryPartnerQueueNow,
  startPartnerPushRetry,
} from '../services/partners/push-queue';
import { pushProductAvailability } from '../services/partners/availability';
import { startPartnerMenuSync } from '../services/partners/menu-sync';
import { pushMenuNow } from '../services/partners/menu-push';
import { enqueuePartnerPush } from '../services/partners/push-queue';
import { nextMockOrder } from '../services/partners/mock-adapter';

/** Accept and reject decisions on partner orders are pushed back to the partner. */
startPartnerStatusPush();
startPartnerStockSync();
startPartnerAutoDispatch();
startPartnerPushRetry();
startPartnerMenuSync();

const router = Router();
const manage = requirePermission('settings.manage');

function fail(res: Response, error: unknown) {
  res.locals.postHogError = error;
  if (error instanceof PartnerError || error instanceof ChannelOrderError) {
    return res.status(error.statusCode).json({ error: error.message, code: error.code });
  }
  console.error('[API] Partner error:', error);
  return res.status(500).json({ error: 'Internal server error' });
}

const handle =
  (fn: (req: Request, res: Response) => Promise<unknown> | unknown) =>
  async (req: Request, res: Response) => {
    try {
      await fn(req, res);
    } catch (error) {
      fail(res, error);
    }
  };

const audit = (
  action:
    | 'partner.connected'
    | 'partner.updated'
    | 'partner.disconnected'
    | 'partner.queue_retried'
    | 'partner.queue_cleared',
  id: string,
) =>
  withTxn(() =>
    recordAudit({
      action,
      entityId: id,
      entityName: id,
      details: { provider: id },
    }),
  );

router.get(
  '/',
  manage,
  handle((_req, res) => {
    res.json({
      partners: listPartners(getDatabase(), getSettingValue('country') || ''),
    });
  }),
);

/** A gateway that was reaching the internet, or tried to, and no longer is. */
function gatewayUnreachable(): boolean {
  const { connection, last_error, last_heartbeat } = gatewayConnector.status();
  return (
    (connection === 'disconnected' || connection === 'connecting') &&
    Boolean(last_error || last_heartbeat)
  );
}

/** Whether a partner is connected, and whether it cannot reach the POS because it is offline. */
router.get(
  '/offline',
  requirePermission('orders.read'),
  handle((_req, res) => {
    const connected = getDatabase()
      .prepare("SELECT 1 FROM partner_connections WHERE enabled = 1 AND status = 'connected'")
      .get();
    const blocked = webhookDeliveryBlocked() === 'offline' || gatewayUnreachable();
    res.json({ connected: Boolean(connected), paused: blocked && Boolean(connected) });
  }),
);

router.get(
  '/dispatch-settings',
  requirePermission('orders.read'),
  handle((_req, res) => {
    res.json({ settings: readDispatchSettings() });
  }),
);

router.put(
  '/dispatch-settings',
  manage,
  handle((req, res) => {
    const settings = saveDispatchSettings(getDatabase(), req.body ?? {});
    withTxn(() =>
      recordAudit({
        action: 'partner.updated',
        entityId: 'dispatch',
        entityName: 'dispatch',
        details: { ...settings },
      }),
    );
    res.json({ settings });
  }),
);

router.get(
  '/queue',
  manage,
  handle((_req, res) => {
    res.json({ queue: getPartnerQueueStatus(getDatabase()) });
  }),
);

router.post(
  '/queue/:provider/retry',
  manage,
  handle(async (req, res) => {
    const delivered = await retryPartnerQueueNow(getDatabase(), String(req.params.provider));
    audit('partner.queue_retried', String(req.params.provider));
    res.json({ delivered, queue: getPartnerQueueStatus(getDatabase()) });
  }),
);

router.delete(
  '/queue/:provider',
  manage,
  handle((req, res) => {
    const cleared = clearGaveUpPartnerPushes(getDatabase(), String(req.params.provider));
    if (cleared > 0) audit('partner.queue_cleared', String(req.params.provider));
    res.json({ cleared, queue: getPartnerQueueStatus(getDatabase()) });
  }),
);

router.post(
  '/:provider/connect',
  manage,
  handle(async (req, res) => {
    const connection = await connectPartner(
      getDatabase(),
      String(req.params.provider),
      req.body ?? {},
    );
    audit('partner.connected', String(req.params.provider));
    res.json({ connection });
  }),
);

router.put(
  '/:provider/capabilities',
  manage,
  handle((req, res) => {
    const connection = setPartnerCapabilities(
      getDatabase(),
      String(req.params.provider),
      req.body ?? {},
    );
    audit('partner.updated', String(req.params.provider));
    res.json({ connection });
  }),
);

router.delete(
  '/:provider',
  manage,
  handle((req, res) => {
    disconnectPartner(getDatabase(), String(req.params.provider));
    audit('partner.disconnected', String(req.params.provider));
    res.json({ ok: true });
  }),
);

router.post(
  '/:provider/poll',
  manage,
  handle(async (req, res) => {
    const db = getDatabase();
    requireCapability(db, String(req.params.provider), 'inboundOrders');
    const adapter = adapterFor(String(req.params.provider));
    if (!adapter?.pollInboundOrders)
      throw new PartnerError(409, 'This partner is not polled', 'unsupported');
    const results = [];
    for (const order of await adapter.pollInboundOrders({})) {
      results.push(await ingestPartnerOrder(String(req.params.provider), order, db));
    }
    res.json({ results });
  }),
);

router.post(
  '/:provider/menu/sync',
  manage,
  handle(async (req, res) => {
    const db = getDatabase();
    const provider = String(req.params.provider);
    requireCapability(db, provider, 'menuSync');
    try {
      res.json({ result: await pushMenuNow(db, provider) });
    } catch (error) {
      if (error instanceof PartnerError) throw error;
      enqueuePartnerPush(db, { kind: 'menu', provider, key: `menu:${provider}` }, error);
      throw new PartnerError(
        502,
        'The partner did not accept the menu; it will be retried',
        'push_failed',
      );
    }
  }),
);

router.post(
  '/mock/simulate-order',
  manage,
  handle(async (req, res) => {
    res.json({
      result: await ingestPartnerOrder('mock', nextMockOrder(req.body?.unmapped === true)),
    });
  }),
);

router.get(
  '/mappings/pending',
  requirePermission('orders.read'),
  handle((req, res) => {
    res.json({
      pending: listPendingMappings(getDatabase(), req.query.provider as string | undefined),
    });
  }),
);

router.get(
  '/mappings/pending/suggestions',
  requirePermission('orders.read'),
  handle((req, res) => {
    res.json(
      suggestItemMappings(getDatabase(), { provider: req.query.provider as string | undefined }),
    );
  }),
);

router.post(
  '/mappings/pending/:id/resolve',
  requirePermission('orders.status.update'),
  handle(async (req, res) => {
    const mappings = Array.isArray(req.body?.mappings) ? req.body.mappings : [];
    res.json({
      result: await resolvePendingOrder(String(req.params.id), mappings),
    });
  }),
);

router.post(
  '/mappings/pending/:id/discard',
  requirePermission('orders.status.update'),
  handle((req, res) => {
    discardPendingOrder(String(req.params.id));
    res.json({ discarded: true });
  }),
);

router.post(
  '/availability',
  requirePermission('orders.status.update'),
  handle(async (req, res) => {
    if (typeof req.body?.product_id !== 'string' || typeof req.body?.in_stock !== 'boolean') {
      throw new PartnerError(400, 'product_id and in_stock are required', 'invalid_input');
    }
    res.json({
      results: await pushProductAvailability(getDatabase(), req.body.product_id, req.body.in_stock),
    });
  }),
);

router.get(
  '/orders/:id/meta',
  requirePermission('orders.read'),
  handle((req, res) => {
    res.json({
      meta: partnerOrderMetaFor(getDatabase(), Number(req.params.id)),
    });
  }),
);

router.get(
  '/orders/:id/money',
  requirePermission('reports.view'),
  handle((req, res) => {
    res.json({ money: partnerOrderMoneyFor(getDatabase(), Number(req.params.id)) });
  }),
);

router.put(
  '/orders/:id/money',
  manage,
  handle((req, res) => {
    const orderId = Number(req.params.id);
    const { rider_cash_returned_minor: riderCash, ...fees } = req.body ?? {};
    const userId = String((req as AuthedRequest).user?.userId || '');
    if (riderCash !== undefined && !hasPermission(userId, 'cash.movements.manage')) {
      return res.status(403).json({ error: 'You may not record cash movements' });
    }
    const db = getDatabase();
    const money = withTxn(() => {
      const saved = setPartnerOrderMoney(db, orderId, fees, 'owner');
      if (riderCash !== undefined) setRiderCash(db, orderId, riderCash, userId);
      recordAudit({
        action: 'partner.updated',
        entityId: String(orderId),
        entityName: `order:${orderId}`,
        details: { order_id: orderId, money: true },
      });
      return riderCash === undefined ? saved : partnerOrderMoneyFor(db, orderId);
    });
    res.json({ money });
  }),
);

const cashMovements = requirePermission('cash.movements.manage');

router.get(
  '/orders/:id/rider-cash',
  cashMovements,
  handle((req, res) => {
    res.json(riderCashState(getDatabase(), Number(req.params.id)));
  }),
);

router.put(
  '/orders/:id/rider-cash',
  cashMovements,
  handle((req, res) => {
    const userId = String((req as AuthedRequest).user?.userId || '');
    res.json(setRiderCash(getDatabase(), Number(req.params.id), req.body?.amount_minor, userId));
  }),
);

router.get(
  '/orders/:id/quotes',
  requirePermission('orders.read'),
  handle(async (req, res) => {
    res.json({
      quotes: await quoteDelivery(getDatabase(), Number(String(req.params.id))),
    });
  }),
);

router.get(
  '/orders/:id/deliveries',
  requirePermission('orders.read'),
  handle((req, res) => {
    res.json({
      deliveries: deliveryJobsForOrder(getDatabase(), Number(String(req.params.id))),
    });
  }),
);

router.post(
  '/orders/:id/dispatch',
  requirePermission('orders.status.update'),
  handle(async (req, res) => {
    const provider = String(req.body?.provider ?? '');
    if (!getConnection(getDatabase(), provider))
      throw new PartnerError(404, 'Partner is not connected');
    const job = await dispatchWithFallback(getDatabase(), Number(String(req.params.id)), provider, {
      customer_fee_minor: req.body?.customer_fee_minor,
    });
    withTxn(() =>
      recordAudit({
        action: 'delivery_job.created',
        entityId: String(job.id),
        entityName: `delivery:${job.provider}`,
        details: { order_id: Number(String(req.params.id)), provider: job.provider },
      }),
    );
    res.status(201).json({ delivery: job });
  }),
);

router.post(
  '/deliveries/:id/cancel',
  requirePermission('orders.status.update'),
  handle(async (req, res) => {
    res.json({
      delivery: await cancelDelivery(getDatabase(), String(req.params.id)),
    });
  }),
);

export { router as partnerRoutes };
