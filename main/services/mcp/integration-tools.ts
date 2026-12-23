/** Tools for connecting another system to the store in both directions. */
import {
  INTEGRATION_API_BASE,
  INTEGRATION_SCOPES,
  MAPPING_ENTITY_TYPES,
  SCOPE_PERMISSIONS,
  SENSITIVE_SCOPES,
  WEBHOOK_REPLAY_WINDOW_SECONDS,
  WEBHOOK_RETRY_DELAYS,
  eventScope,
} from '../../../shared/integrations';
import { DOMAIN_EVENT_TYPES } from '../../../shared/domain-events';
import { INTEGRATION_ROUTES } from '../../routes/integration-api';
import { getServerPort } from '../../server-state';
import { buildOpenApi } from '../integrations/openapi';
import { prepareOperation } from './approvals';
import { McpError } from './errors';
import { checkRequest, failed, readOperation, runRequest, type AgentContext } from './operations';
import { CHANGES, READS, object, text, type McpTool } from './tool';

type Args = Record<string, unknown>;
const ANSWER_WAIT_MS = 8_000;
const POLL_MS = 400;

const read = (context: AgentContext, operation: string, rest: Args = {}) =>
  readOperation(context, { operation, ...rest });

/** For changes that are safe to repeat, so the agent needs no repeat key. */
async function change(context: AgentContext, operation: string, rest: Args): Promise<unknown> {
  const reply = await runRequest(context, checkRequest(context.auth, { operation, ...rest }));
  if (reply.status >= 400) throw failed(reply);
  return reply.body;
}

const RECEIVER = `import { createHmac, timingSafeEqual } from 'node:crypto';
import { createServer } from 'node:http';
const { FLOCAFE_URL, FLOCAFE_KEY, FLOCAFE_WEBHOOK_SECRET } = process.env;
createServer(async (req, res) => {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 262144) return res.writeHead(413, { Connection: 'close' }).end();
    chunks.push(chunk);
  }
  const body = Buffer.concat(chunks).toString('utf8');
  const time = req.headers['x-flo-timestamp'];
  const expected = 'v1=' + createHmac('sha256', FLOCAFE_WEBHOOK_SECRET).update(time + '.' + body).digest('hex');
  const given = String(req.headers['x-flo-signature'] ?? '');
  const fresh = Math.abs(Date.now() / 1000 - Number(time)) < ${WEBHOOK_REPLAY_WINDOW_SECONDS};
  if (!fresh || given.length !== expected.length || !timingSafeEqual(Buffer.from(given), Buffer.from(expected))) {
    return res.writeHead(401).end();
  }
  res.writeHead(204).end();
  const event = JSON.parse(body); // event.id repeats on a retry: handle each id once
  if (event.data.check_code) {
    await fetch(FLOCAFE_URL + '/connection-checks', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + FLOCAFE_KEY, 'Content-Type': 'application/json' },
      body: JSON.stringify({ code: event.data.check_code }),
    });
  }
}).listen(8787);`;

const SECTION_NAMES = [
  'overview',
  'endpoints',
  'scopes',
  'events',
  'signatures',
  'sample',
] as const;

const SECTIONS: Record<(typeof SECTION_NAMES)[number], (args: Args) => unknown> = {
  overview: () => ({
    base_url: `http://127.0.0.1:${getServerPort()}${INTEGRATION_API_BASE}`,
    steps: [
      'Look at integration_status. The person turns the API on in Settings, or you prepare it.',
      'Ask for a key with integration_request_key. The person approves it and copies it into the environment of the other system. You never see it.',
      'Run the receiver, then ask for its webhook with integration_request_webhook, passing api_key_id so the system does not hear its own changes.',
      'Prove both directions with integration_check.',
      'Write the integration against the endpoints and events sections.',
    ],
    rules: [
      'Send Authorization: Bearer <key> with every request.',
      'Send a new Idempotency-Key with each change, and the same one when you retry it.',
      'On 429 wait for Retry-After. On 5xx retry with the same Idempotency-Key.',
      'A webhook address must be public https. Another computer reaches the store through the gateway or the local network.',
      'Webhooks can be late or repeated. Use GET /events with after=<last seq> to catch up.',
    ],
    sections: SECTION_NAMES,
  }),
  endpoints: ({ endpoint }: Args) => {
    if (endpoint === undefined) {
      return {
        endpoints: INTEGRATION_ROUTES.map((route) => ({
          endpoint: `${route.method.toUpperCase()} ${route.path}`,
          scope: route.scope,
          summary: route.summary,
        })),
        next: 'Pass one as endpoint to see its fields.',
      };
    }
    const route = INTEGRATION_ROUTES.find(
      (entry) => `${entry.method.toUpperCase()} ${entry.path}` === endpoint,
    );
    if (!route) throw new McpError('not_found', 'Unknown endpoint. List them without endpoint.');
    return { openapi: buildOpenApi([route]).paths };
  },
  scopes: () => ({
    scopes: INTEGRATION_SCOPES.map((scope) => ({
      scope,
      needs_permission: SCOPE_PERMISSIONS[scope],
      sensitive: SENSITIVE_SCOPES.includes(scope),
    })),
  }),
  events: () => ({
    events: DOMAIN_EVENT_TYPES.map((type) => ({ type, read_scope: eventScope(type) })),
    note: 'Events carry ids, not details. Read the record with the key.',
  }),
  signatures: () => ({
    headers: ['X-Flo-Webhook-Id', 'X-Flo-Timestamp', 'X-Flo-Signature'],
    rule: 'X-Flo-Signature is "v1=" + hex HMAC-SHA256 of "<X-Flo-Timestamp>.<raw body>" with the webhook secret.',
    replay_window_seconds: WEBHOOK_REPLAY_WINDOW_SECONDS,
    retry_delays_seconds: WEBHOOK_RETRY_DELAYS,
    answer: 'Any 2xx within 10 seconds. Redirects are not followed.',
  }),
  sample: () => ({ language: 'Node.js 22', file: 'receiver.mjs', code: RECEIVER }),
};

async function checkConnection(context: AgentContext, args: Args) {
  const { check } = (await change(context, 'POST /api/integrations/webhooks/:id/check', {
    path: { id: args.webhook_id },
    body: args.api_key_id === undefined ? {} : { api_key_id: args.api_key_id },
  })) as { check: { id: string; status: string } };
  let latest = check;
  const until = Date.now() + ANSWER_WAIT_MS;
  while (latest.status === 'waiting' && Date.now() < until) {
    await new Promise((resolve) => setTimeout(resolve, POLL_MS));
    ({ check: latest } = (await read(context, 'GET /api/integrations/checks/:id', {
      path: { id: check.id },
    })) as { check: typeof check });
  }
  return { check: latest };
}

const webhookId = text('From integration_status');
const system = text('The system id of the key, such as "website"');
const reason = text('One sentence the person reads before deciding');
const entity = { type: 'string', enum: [...MAPPING_ENTITY_TYPES] };

export const INTEGRATION_TOOLS: readonly McpTool[] = [
  {
    name: 'integration_guide',
    description:
      'How to connect another system: steps, endpoints, scopes, events, webhook signatures and a ' +
      'sample receiver.',
    inputSchema: object({
      section: { type: 'string', enum: [...SECTION_NAMES], description: 'Default: overview' },
      endpoint: text('With section "endpoints": one endpoint, such as "POST /orders"'),
    }),
    annotations: READS,
    run: (_context, args) => {
      const name = SECTION_NAMES.find((entry) => entry === (args.section ?? 'overview'));
      if (!name) {
        throw new McpError('invalid_request', `section must be ${SECTION_NAMES.join(', ')}`);
      }
      return SECTIONS[name](args);
    },
  },
  {
    name: 'integration_status',
    description: 'Whether the integration API is on, with its keys and webhooks. Never a secret.',
    inputSchema: object({}),
    annotations: READS,
    run: async (context) => {
      const [settings, keys, webhooks] = await Promise.all([
        read(context, 'GET /api/integrations/settings'),
        read(context, 'GET /api/integrations/keys'),
        read(context, 'GET /api/integrations/webhooks'),
      ]);
      return { ...(settings as object), ...(keys as object), ...(webhooks as object) };
    },
  },
  {
    name: 'integration_deliveries',
    description: 'Recent deliveries of a webhook, with the answer or error of each.',
    inputSchema: object(
      { webhook_id: webhookId, before_id: { type: 'integer', description: 'For older ones' } },
      ['webhook_id'],
    ),
    annotations: READS,
    run: (context, args) =>
      read(context, 'GET /api/integrations/webhooks/:id/deliveries', {
        path: { id: args.webhook_id },
        query: args.before_id === undefined ? {} : { before_id: args.before_id },
      }),
  },
  {
    name: 'integration_mappings',
    description: 'Links between FloCafe records and the ids another system uses for them.',
    inputSchema: object({ system }, ['system']),
    annotations: READS,
    run: (context, args) =>
      read(context, 'GET /api/integrations/mappings/:system', { path: { system: args.system } }),
  },
  {
    name: 'integration_request_key',
    description:
      'Ask for an API key. The person approves it and copies the key in FloCafe; you never see it.',
    changes: true,
    inputSchema: object(
      {
        label: text('A name the person recognises'),
        system,
        scopes: { type: 'array', items: { type: 'string', enum: [...INTEGRATION_SCOPES] } },
        reason,
      },
      ['label', 'system', 'scopes'],
    ),
    annotations: CHANGES,
    run: (context, args) =>
      prepareOperation(context, {
        operation: 'POST /api/integrations/keys',
        body: { label: args.label, external_system: args.system, scopes: args.scopes },
        reason: args.reason,
      }),
  },
  {
    name: 'integration_request_webhook',
    description:
      'Ask for a webhook. The person approves it and copies its signing secret in FloCafe.',
    changes: true,
    inputSchema: object(
      {
        label: text('A name the person recognises'),
        url: text('Public https address of the receiver'),
        event_types: { type: 'array', items: { type: 'string' } },
        api_key_id: text('Key of the same system; its own changes are then not sent back to it'),
        reason,
      },
      ['label', 'url', 'event_types'],
    ),
    annotations: CHANGES,
    run: (context, { reason: why, ...body }) =>
      prepareOperation(context, {
        operation: 'POST /api/integrations/webhooks',
        body,
        reason: why,
      }),
  },
  {
    name: 'integration_test_webhook',
    description: 'Send one signed test event now and report how the receiver answered.',
    changes: true,
    inputSchema: object({ webhook_id: webhookId }, ['webhook_id']),
    annotations: { ...CHANGES, openWorldHint: true },
    run: (context, args) =>
      change(context, 'POST /api/integrations/webhooks/:id/test', {
        path: { id: args.webhook_id },
      }),
  },
  {
    name: 'integration_resend',
    description: 'Send a delivery again, with the same event id.',
    changes: true,
    inputSchema: object({ delivery_id: { type: 'integer' } }, ['delivery_id']),
    annotations: { ...CHANGES, openWorldHint: true },
    run: (context, args) =>
      change(context, 'POST /api/integrations/deliveries/:id/replay', {
        path: { id: args.delivery_id },
      }),
  },
  {
    name: 'integration_map',
    description:
      'Link a FloCafe record to the id another system uses. With remove, prepare the removal of ' +
      'a link for a person to approve.',
    changes: true,
    inputSchema: object(
      {
        system,
        entity_type: entity,
        external_id: text('The id in the other system'),
        entity_id: text('The FloCafe id; not needed with remove'),
        remove: { type: 'boolean' },
      },
      ['system', 'entity_type', 'external_id'],
    ),
    annotations: CHANGES,
    run: (context, args) => {
      const target = { path: { system: args.system } };
      const link = { entity_type: args.entity_type, external_id: args.external_id };
      return args.remove === true
        ? prepareOperation(context, {
            operation: 'DELETE /api/integrations/mappings/:system',
            ...target,
            body: link,
          })
        : change(context, 'PUT /api/integrations/mappings/:system', {
            ...target,
            body: { ...link, entity_id: args.entity_id },
          });
    },
  },
  {
    name: 'integration_check',
    description:
      'Check a connection both ways: FloCafe sends a signed event with a one-time code, and the ' +
      'other system sends the code back with its key. Changes nothing in the store.',
    changes: true,
    inputSchema: object(
      {
        webhook_id: webhookId,
        api_key_id: text('The key the answer must come from; default: the key of the webhook'),
      },
      ['webhook_id'],
    ),
    annotations: { ...CHANGES, openWorldHint: true },
    run: checkConnection,
  },
];
