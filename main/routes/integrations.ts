/** Staff management of the integration API: its switch, keys and webhooks. */
import { Router, type Request, type Response } from 'express';
import expressRateLimit from 'express-rate-limit';
import type { DatabaseAdmissionReservation } from '../db';
import { IntegrationError } from '../services/integrations/errors';
import {
  createApiKey,
  listApiKeys,
  revokeApiKey,
  updateApiKey,
} from '../services/integrations/keys';
import {
  createWebhook,
  deleteWebhook,
  listDeliveries,
  listWebhooks,
  replayDelivery,
  rotateWebhookSecret,
  sendTestEvent,
  updateWebhook,
  webhookDeliveryBlocked,
} from '../services/integrations/webhooks';
import {
  readIntegrationSettings,
  updateIntegrationSettings,
} from '../services/integrations/settings';
import { requirePermission } from '../services/authorization';

const router = Router();

const manageRateLimit = expressRateLimit({
  windowMs: 60 * 1000,
  limit: 120,
  standardHeaders: true,
  legacyHeaders: false,
});
const manage = [manageRateLimit, requirePermission('integrations.manage')];

function actorId(req: Request): string {
  return String((req as Request & { user?: { userId?: string } }).user?.userId || '');
}

function handle(work: (req: Request, res: Response) => unknown) {
  return async (req: Request, res: Response): Promise<void> => {
    try {
      const body = await work(req, res);
      if (!res.headersSent) res.json(body);
    } catch (error) {
      if (error instanceof IntegrationError) {
        res.status(error.statusCode).json({ error: error.message, code: error.code });
        return;
      }
      res.locals.postHogError = error;
      console.error('[API] Integration management failed:', error);
      res.status(500).json({ error: 'Internal server error' });
    }
  };
}

router.get(
  '/settings',
  ...manage,
  handle(() => ({ settings: readIntegrationSettings() })),
);

router.put(
  '/settings',
  ...manage,
  handle((req) => ({ settings: updateIntegrationSettings(req.body ?? {}) })),
);

router.get(
  '/keys',
  ...manage,
  handle(() => ({ keys: listApiKeys() })),
);

router.post(
  '/keys',
  ...manage,
  handle((req, res) => {
    res.status(201);
    return createApiKey(req.body ?? {}, actorId(req));
  }),
);

router.patch(
  '/keys/:id',
  ...manage,
  handle((req) => ({ key: updateApiKey(String(req.params.id), req.body ?? {}, actorId(req)) })),
);

router.delete(
  '/keys/:id',
  ...manage,
  handle((req) => {
    revokeApiKey(String(req.params.id));
    return { success: true };
  }),
);

router.get(
  '/webhooks',
  ...manage,
  handle(() => ({ webhooks: listWebhooks(), paused: webhookDeliveryBlocked() })),
);

router.post(
  '/webhooks',
  ...manage,
  handle((req, res) => {
    res.status(201);
    return createWebhook(req.body ?? {}, actorId(req));
  }),
);

router.patch(
  '/webhooks/:id',
  ...manage,
  handle((req) => ({ webhook: updateWebhook(String(req.params.id), req.body ?? {}) })),
);

router.delete(
  '/webhooks/:id',
  ...manage,
  handle((req) => {
    deleteWebhook(String(req.params.id));
    return { success: true };
  }),
);

router.post(
  '/webhooks/:id/secret',
  ...manage,
  handle((req) => rotateWebhookSecret(String(req.params.id))),
);

router.post(
  '/webhooks/:id/test',
  ...manage,
  handle(async (req) => ({
    delivery: await sendTestEvent(String(req.params.id), {
      admission: (req as Request & { databaseAdmissionReservation?: DatabaseAdmissionReservation })
        .databaseAdmissionReservation,
    }),
  })),
);

router.get(
  '/webhooks/:id/deliveries',
  ...manage,
  handle((req) => ({
    deliveries: listDeliveries(String(req.params.id), req.query.before_id),
  })),
);

router.post(
  '/deliveries/:id/replay',
  ...manage,
  handle((req) => {
    replayDelivery(Number(req.params.id));
    return { success: true };
  }),
);

export const integrationRoutes = router;
