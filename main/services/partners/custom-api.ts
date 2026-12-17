/**
 * Custom API partner: the owner's own system. Outbound, the hub sends signed webhooks
 * (delivery.requested, delivery.cancelled); inbound, the system pushes orders and delivery
 * updates through the Integration API.
 */
import { randomUUID, timingSafeEqual } from 'node:crypto';
import { app } from 'electron';
import { getDatabase } from '../../db';
import { IntegrationError } from '../integrations/errors';
import { objectInput, optionalText, textInput, type Input } from '../integrations/input';
import { parseOutboundUrl } from '../../security/outbound-url';
import { getOfflineModeAbortSignal } from '../offline-mode';
import { post, signWebhook } from '../integrations/webhooks';
import { PartnerError, readPartnerCredentials } from './credentials';
import { requireCapability } from './connections';
import { applyJobUpdate } from './dispatch';
import { receiverId } from './job-state';
import { ingestPartnerOrder } from './inbound';
import { enqueuePartnerPush } from './push-queue';
import type {
  PartnerAdapter,
  PartnerInboundItem,
  PartnerInboundOrder,
  PartnerJobUpdate,
} from './types';

const PROVIDER = 'custom_api';
const MAX_ITEMS = 100;
export const SIGNATURE_TOLERANCE_SECONDS = 300;
export const MIN_SECRET_LENGTH = 16;

/** What the owner's receiver runs: constant-time compare plus a freshness window against replays. */
export function verifyWebhookSignature(input: {
  secret: string;
  rawBody: string;
  timestamp: string | undefined;
  signature: string | undefined;
  nowSeconds?: number;
}): { ok: true } | { ok: false; reason: 'bad_signature' | 'stale_timestamp' } {
  const timestamp = Number(input.timestamp);
  if (!Number.isInteger(timestamp) || !input.signature)
    return { ok: false, reason: 'bad_signature' };
  const expected = Buffer.from(signWebhook(input.secret, timestamp, input.rawBody));
  const given = Buffer.from(input.signature);
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) {
    return { ok: false, reason: 'bad_signature' };
  }
  const age = Math.abs((input.nowSeconds ?? Math.floor(Date.now() / 1000)) - timestamp);
  return age > SIGNATURE_TOLERANCE_SECONDS
    ? { ok: false, reason: 'stale_timestamp' }
    : { ok: true };
}

function webhookTarget(credentials: Record<string, string> | null): {
  url: URL;
  secret: string;
} {
  const raw = credentials?.webhook_url;
  const secret = credentials?.webhook_secret;
  if (!raw || !secret) {
    throw new PartnerError(409, 'The webhook URL and signing secret are not set', 'not_configured');
  }
  try {
    return { url: parseOutboundUrl(raw, !app.isPackaged), secret };
  } catch (error) {
    throw new PartnerError(
      400,
      error instanceof Error ? error.message : 'Invalid URL',
      'invalid_url',
    );
  }
}

/** One signed POST through the shared outbound rules: public HTTPS only, no redirects. */
async function postSigned(event: string, body: string): Promise<void> {
  const { url, secret } = webhookTarget(readPartnerCredentials(PROVIDER));
  const timestamp = Math.floor(Date.now() / 1000);
  const result = await post(
    url,
    {
      'Content-Type': 'application/json',
      'User-Agent': 'FloCafe-Webhooks/1',
      'X-Flo-Event': event,
      'X-Flo-Timestamp': String(timestamp),
      'X-Flo-Signature': signWebhook(secret, timestamp, body),
    },
    body,
    getOfflineModeAbortSignal(),
  );
  if (result.error) throw new Error(result.error);
}

/** Sends now; a failed attempt is queued for retry with backoff so the POS never blocks. */
async function sendEvent(
  type: 'delivery.requested' | 'delivery.cancelled',
  jobId: string,
  data: Record<string, unknown>,
): Promise<void> {
  const target = receiverId(webhookTarget(readPartnerCredentials(PROVIDER)).url.href);
  const body = JSON.stringify({
    id: randomUUID(),
    type,
    created_at: new Date().toISOString(),
    data: { job_id: jobId, ...data },
  });
  try {
    await postSigned(type, body);
  } catch (error) {
    enqueuePartnerPush(
      getDatabase(),
      {
        kind: 'webhook',
        provider: PROVIDER,
        key: `webhook:${PROVIDER}:${type}:${jobId}`,
        event: type,
        body,
        target,
      },
      error,
    );
  }
}

export const customApiAdapter: PartnerAdapter = {
  id: PROVIDER,
  async testConnection(credentials) {
    try {
      webhookTarget(credentials);
    } catch (error) {
      return {
        ok: false,
        message: error instanceof Error ? error.message : 'Invalid settings',
      };
    }
    return credentials.webhook_secret.length >= MIN_SECRET_LENGTH
      ? { ok: true }
      : {
          ok: false,
          message: `The signing secret needs ${MIN_SECRET_LENGTH} or more characters`,
        };
  },
  async dispatch(request) {
    const jobId = request.job_id ?? randomUUID();
    await sendEvent('delivery.requested', jobId, {
      order_id: request.order_id,
      pickup_address: request.pickup_address,
      dropoff_address: request.dropoff_address,
      dropoff_phone: request.dropoff_phone ?? null,
    });
    return { event_id: randomUUID(), external_id: jobId, status: 'requested' };
  },
  async cancel(externalId) {
    await sendEvent('delivery.cancelled', externalId, {});
    return {
      event_id: randomUUID(),
      external_id: externalId,
      status: 'cancelled',
    };
  },
  async pushWebhook(event, body) {
    await postSigned(event, body);
  },
};

const STATUSES = ['assigned', 'picked_up', 'delivered', 'cancelled', 'failed'] as const;
const ORDER_FIELDS = [
  'external_order_id',
  'order_type',
  'customer',
  'note',
  'payment',
  'fulfilled_by',
  'pickup_code',
  'items',
] as const;
const UPDATE_FIELDS = [
  'event_id',
  'status',
  'rider_name',
  'rider_phone',
  'rider_vehicle',
  'tracking_url',
  'eta_minutes',
  'proof_code',
  'failure_reason',
] as const;

const oneOf = <T extends string>(value: unknown, allowed: readonly T[], field: string): T => {
  if (typeof value !== 'string' || !(allowed as readonly string[]).includes(value)) {
    throw new IntegrationError(
      400,
      'invalid_request',
      `${field} must be one of ${allowed.join(', ')}`,
    );
  }
  return value as T;
};

function parseItem(value: unknown): PartnerInboundItem {
  const item = objectInput(
    value,
    ['external_id', 'name', 'quantity', 'special_instructions', 'modifiers'],
    'item',
  );
  const quantity = Number(item.quantity);
  if (!Number.isInteger(quantity) || quantity < 1 || quantity > 999) {
    throw new IntegrationError(
      400,
      'invalid_request',
      'quantity must be a whole number from 1 to 999',
    );
  }
  const modifiers = item.modifiers === undefined ? [] : item.modifiers;
  if (!Array.isArray(modifiers) || modifiers.length > MAX_ITEMS) {
    throw new IntegrationError(400, 'invalid_request', 'modifiers must be a short list');
  }
  return {
    external_id: textInput(item.external_id, 'external_id', 100),
    name: textInput(item.name, 'name', 200),
    quantity,
    special_instructions:
      optionalText(item.special_instructions, 'special_instructions', 300) ?? null,
    modifiers: modifiers.map((m) => {
      const mod = objectInput(m, ['external_id', 'name', 'quantity'], 'modifier');
      const q = mod.quantity === undefined ? 1 : Number(mod.quantity);
      if (!Number.isInteger(q) || q < 1 || q > 99) {
        throw new IntegrationError(400, 'invalid_request', 'modifier quantity must be 1 to 99');
      }
      return {
        external_id: textInput(mod.external_id, 'external_id', 100),
        name: textInput(mod.name, 'name', 200),
        quantity: q,
      };
    }),
  };
}

export function parseCustomApiOrder(body: unknown): PartnerInboundOrder {
  const input: Input = objectInput(body, ORDER_FIELDS);
  if (!Array.isArray(input.items) || input.items.length < 1 || input.items.length > MAX_ITEMS) {
    throw new IntegrationError(400, 'invalid_request', `items must hold 1 to ${MAX_ITEMS} lines`);
  }
  const customer =
    input.customer === undefined || input.customer === null
      ? undefined
      : objectInput(input.customer, ['name', 'phone'], 'customer');
  return {
    external_order_id: textInput(input.external_order_id, 'external_order_id', 100),
    order_type: oneOf(input.order_type, ['delivery', 'takeaway'], 'order_type'),
    customer: customer
      ? {
          name: optionalText(customer.name, 'name', 200) ?? null,
          phone: optionalText(customer.phone, 'phone', 40) ?? null,
        }
      : undefined,
    note: optionalText(input.note, 'note', 500) ?? null,
    payment: oneOf(input.payment, ['prepaid', 'cod'], 'payment'),
    fulfilled_by: oneOf(
      input.fulfilled_by ?? 'own',
      ['platform', 'own', 'customer_pickup'],
      'fulfilled_by',
    ),
    pickup_code: optionalText(input.pickup_code, 'pickup_code', 40) ?? null,
    items: input.items.map(parseItem),
  };
}

export function parseCustomApiUpdate(body: unknown, externalId: string): PartnerJobUpdate {
  const input = objectInput(body, UPDATE_FIELDS);
  const eta = input.eta_minutes;
  if (
    eta !== undefined &&
    eta !== null &&
    (!Number.isInteger(eta) || (eta as number) < 0 || (eta as number) > 1440)
  ) {
    throw new IntegrationError(
      400,
      'invalid_request',
      'eta_minutes must be a whole number of minutes',
    );
  }
  const text = (key: string, max: number) => optionalText(input[key], key, max) ?? null;
  return {
    event_id: textInput(input.event_id, 'event_id', 100),
    external_id: externalId,
    status: oneOf(input.status, STATUSES, 'status'),
    rider_name: text('rider_name', 100),
    rider_phone: text('rider_phone', 40),
    rider_vehicle: text('rider_vehicle', 60),
    tracking_url: text('tracking_url', 500),
    eta_minutes: (eta as number | null | undefined) ?? null,
    proof_code: text('proof_code', 40),
    failure_reason: text('failure_reason', 300),
  };
}

const asIntegrationError = (error: unknown): unknown =>
  error instanceof PartnerError
    ? new IntegrationError(error.statusCode, error.code, error.message)
    : error;

/** Idempotent: a resent external_order_id answers `duplicate: true` and creates nothing. */
export async function pushCustomApiOrder(body: unknown) {
  const order = parseCustomApiOrder(body);
  try {
    return await ingestPartnerOrder(PROVIDER, order);
  } catch (error) {
    throw asIntegrationError(error);
  }
}

/** Idempotent per event_id; a job never moves backwards. */
export function pushCustomApiDeliveryUpdate(jobId: string, body: unknown) {
  const update = parseCustomApiUpdate(body, jobId);
  const db = getDatabase();
  try {
    requireCapability(db, PROVIDER, 'tracking');
    const { applied, job } = applyJobUpdate(db, PROVIDER, jobId, update);
    return { applied, delivery: job };
  } catch (error) {
    throw asIntegrationError(error);
  }
}
