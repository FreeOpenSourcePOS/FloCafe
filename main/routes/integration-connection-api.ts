/** Integration API routes a key uses to look after its own webhooks and test the connection. */
import {
  answerConnectionCheck,
  readConnectionCheck,
  startConnectionCheck,
} from '../services/integrations/connection-check';
import { IntegrationError } from '../services/integrations/errors';
import { objectInput, optionalText } from '../services/integrations/input';
import { listDeliveries, listWebhooks, replayDelivery } from '../services/integrations/webhooks';
import { id, list, text, type ApiRequest, type Route } from '../services/integrations/route';
import { agentApprovals, prepareOperation } from '../services/mcp/approvals';
import { McpError } from '../services/mcp/errors';
import { resolveKeyRequester } from '../services/mcp/requesters';

const ownWebhooks = (keyId: string) =>
  listWebhooks().filter((webhook) => webhook.api_key_id === keyId);

function ownWebhook(req: ApiRequest): string {
  const webhook = ownWebhooks(req.apiKey!.id).find((entry) => entry.id === id(req));
  if (!webhook) throw new IntegrationError(404, 'webhook_not_found', 'Webhook not found');
  return webhook.id;
}

async function asRequester<T>(
  req: ApiRequest,
  work: (auth: NonNullable<ReturnType<typeof resolveKeyRequester>>) => T | Promise<T>,
): Promise<T> {
  const auth = resolveKeyRequester(req.apiKey!.id);
  if (!auth) throw new IntegrationError(403, 'missing_scope', 'This key may not ask for webhooks');
  try {
    return await work(auth);
  } catch (error) {
    if (!(error instanceof McpError)) throw error;
    const status =
      error.code === 'not_found' ? 404 : error.code === 'too_many_requests' ? 429 : 400;
    throw new IntegrationError(status, error.code, error.message, error.details);
  }
}

export const CONNECTION_ROUTES: readonly Route[] = [
  {
    method: 'get',
    path: '/webhooks',
    scope: 'webhooks:manage',
    summary: "This key's own webhooks and their state, without secrets",
    read: (_req, key) => ({ data: ownWebhooks(key.id) }),
  },
  {
    method: 'post',
    path: '/webhook-requests',
    scope: 'webhooks:manage',
    summary: 'Ask for a webhook; a person approves it in FloCafe and copies its secret there',
    created: true,
    body: { label: text, url: text, event_types: list(text), reason: text },
    required: ['label', 'url', 'event_types'],
    write: async (context, req) => {
      const { reason, ...webhook } = objectInput(req.body, [
        'label',
        'url',
        'event_types',
        'reason',
      ]);
      const request = await asRequester(req, (auth) =>
        prepareOperation(
          { auth, correlationId: context.idempotencyKey },
          {
            operation: 'POST /api/integrations/webhooks',
            body: { ...webhook, api_key_id: context.key.id },
            reason: optionalText(reason, 'reason', 300),
          },
        ),
      );
      return { request };
    },
  },
  {
    method: 'get',
    path: '/webhook-requests/:id',
    scope: 'webhooks:manage',
    summary: 'Whether a person has decided about a webhook this key asked for',
    read: async (req: ApiRequest) => ({
      request: await asRequester(req, (auth) => agentApprovals(auth, { request_id: id(req) })),
    }),
  },
  {
    method: 'get',
    path: '/webhooks/:id/deliveries',
    scope: 'webhooks:manage',
    summary: 'Recent deliveries of an own webhook, newest first',
    query: ['before_id'],
    read: (req) => ({ data: listDeliveries(ownWebhook(req), req.query.before_id) }),
  },
  {
    method: 'post',
    path: '/webhooks/:id/deliveries/:delivery_id/resend',
    scope: 'webhooks:manage',
    summary: 'Send a delivery of an own webhook again, with the same event id',
    write: (_context, req) => {
      replayDelivery(Number(id(req, 'delivery_id')), ownWebhook(req));
      return { queued: true };
    },
  },
  {
    method: 'post',
    path: '/webhooks/:id/check',
    scope: 'webhooks:manage',
    direct: true,
    summary:
      'Send a signed webhook.test event with data.check_code; the receiver sends the code back to /connection-checks',
    read: async (req, key) => ({
      check: await startConnectionCheck(ownWebhook(req), key.id, {
        admission: req.databaseAdmissionReservation,
      }),
    }),
  },
  {
    method: 'post',
    path: '/connection-checks',
    scope: null,
    direct: true,
    summary: 'Send back the check_code of a webhook.test event, to prove both directions work',
    body: { code: text },
    required: ['code'],
    read: (req, key) => answerConnectionCheck(key, objectInput(req.body, ['code']).code),
  },
  {
    method: 'get',
    path: '/connection-checks/:id',
    scope: 'webhooks:manage',
    summary: 'The state of a connection check: waiting, passed or failed',
    read: (req, key) => ({
      check: readConnectionCheck(
        id(req),
        new Set(ownWebhooks(key.id).map((webhook) => webhook.id)),
      ),
    }),
  },
];
