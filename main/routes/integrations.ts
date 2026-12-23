/** Staff management of the integration API: its switch, keys and webhooks. */
import { Router, type Request, type Response } from 'express';
import expressRateLimit from 'express-rate-limit';
import type { DatabaseAdmissionReservation } from '../db';
import { EXTERNAL_SYSTEM_PATTERN } from '../../shared/integrations';
import {
  readConnectionCheck,
  startConnectionCheck,
} from '../services/integrations/connection-check';
import { IntegrationError } from '../services/integrations/errors';
import { deleteMapping, listMappings, putMapping } from '../services/integrations/menu-sync';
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

function externalSystem(req: Request): string {
  const system = String(req.params.system).toLowerCase();
  if (!EXTERNAL_SYSTEM_PATTERN.test(system)) {
    throw new IntegrationError(400, 'invalid_external_system', 'The system id is not valid');
  }
  return system;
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

router.post(
  '/webhooks/:id/check',
  ...manage,
  handle(async (req) => ({
    check: await startConnectionCheck(
      String(req.params.id),
      typeof req.body?.api_key_id === 'string' ? req.body.api_key_id : null,
      {
        admission: (
          req as Request & { databaseAdmissionReservation?: DatabaseAdmissionReservation }
        ).databaseAdmissionReservation,
      },
    ),
  })),
);

router.get(
  '/checks/:id',
  ...manage,
  handle((req) => ({ check: readConnectionCheck(String(req.params.id)) })),
);

const mapRecords = [...manage, requirePermission('catalog.manage')];

router.get(
  '/mappings/:system',
  ...mapRecords,
  handle((req) => listMappings(externalSystem(req))),
);

router.put(
  '/mappings/:system',
  ...mapRecords,
  handle((req) => ({ mapping: putMapping(externalSystem(req), req.body) })),
);

router.delete(
  '/mappings/:system',
  ...mapRecords,
  handle((req) => deleteMapping(externalSystem(req), req.body)),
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
