/**
 * Platform orders on the inbox route: items named by the sender's ids, with the
 * payment and who delivers. An order with unknown items is held until staff link
 * them, and one the sender already sent is never made twice.
 */
import { CHANNEL_LIMITS } from '../../../shared/channel-orders';
import { partnerById } from '../../../shared/partners';
import { getDatabase } from '../../db';
import {
  ChannelOrderError,
  getChannelOrder,
  parseSubmission,
  readChannelSettings,
} from '../channel-orders';
import { trackingStatus } from '../gateway/connector';
import { PartnerError } from '../partners/credentials';
import { ingestPartnerOrder, isBuiltIn, listPendingMappings } from '../partners/inbound';
import type { PartnerInboundItem, PartnerInboundOrder } from '../partners/types';
import { IntegrationError } from './errors';
import { objectInput, oneOf, optionalText, textInput } from './input';
import type { VerifiedKey } from './keys';
import type { WriteContext } from './orders';
import { filterReplyForScopes } from './read';

const ITEM_NAME = 200;

/** Who can fulfil each order type: a rider delivers, the customer collects a takeaway. */
const TERMS = {
  delivery: ['platform', 'own'],
  takeaway: ['customer_pickup'],
} as const;

export function isPlatformBody(body: unknown): boolean {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return false;
  return (body as { platform?: unknown }).platform !== undefined;
}

function invalid(message: string): IntegrationError {
  return new IntegrationError(400, 'invalid_request', message);
}

function entries(value: unknown, field: string, max: number): unknown[] {
  if (!Array.isArray(value) || value.length > max) {
    throw invalid(`${field} must be a list of at most ${max}`);
  }
  return value;
}

function quantity(value: unknown): number {
  const amount = value === undefined ? 1 : value;
  if (
    typeof amount !== 'number' ||
    !Number.isInteger(amount) ||
    amount < 1 ||
    amount > CHANNEL_LIMITS.quantity
  ) {
    throw invalid(`quantity must be a whole number of 1 to ${CHANNEL_LIMITS.quantity}`);
  }
  return amount;
}

function parseItem(value: unknown): PartnerInboundItem {
  const item = objectInput(
    value,
    ['external_id', 'name', 'quantity', 'special_instructions', 'addons'],
    'item',
  );
  return {
    external_id: textInput(item.external_id, 'external_id', 100),
    name: textInput(item.name, 'name', ITEM_NAME),
    quantity: quantity(item.quantity),
    special_instructions:
      optionalText(item.special_instructions, 'special_instructions', CHANNEL_LIMITS.text) ?? null,
    modifiers: entries(item.addons ?? [], 'addons', CHANNEL_LIMITS.addonsPerItem).map((raw) => {
      const addon = objectInput(raw, ['external_id', 'name', 'quantity'], 'addon');
      return {
        external_id: textInput(addon.external_id, 'external_id', 100),
        name: textInput(addon.name, 'name', ITEM_NAME),
        quantity: quantity(addon.quantity),
      };
    }),
  };
}

function parseOrder(body: unknown, name: string): PartnerInboundOrder {
  if ((body as { table_id?: unknown }).table_id !== undefined) {
    throw new IntegrationError(400, 'invalid_table', 'A platform order has no table');
  }
  const input = objectInput(body, [
    'gateway_order_id',
    'source',
    'order_type',
    'platform',
    'customer',
    'note',
    'items',
  ]);
  if (input.source !== undefined && input.source !== `partner:${name}`) {
    throw new IntegrationError(
      400,
      'invalid_source',
      `source must be omitted or "partner:${name}"`,
    );
  }
  const platform = objectInput(
    input.platform,
    ['payment', 'fulfilled_by', 'pickup_code'],
    'platform',
  );
  const customer =
    input.customer === undefined || input.customer === null
      ? undefined
      : objectInput(input.customer, ['name', 'phone'], 'customer');
  const items = entries(input.items, 'items', CHANNEL_LIMITS.items);
  if (items.length === 0) throw invalid('items must hold at least one line');
  // A dine-in order can join an open table, which a platform must never reach.
  const orderType = oneOf(input.order_type, ['delivery', 'takeaway'], 'order_type');
  const fulfilledBy = oneOf(
    platform.fulfilled_by,
    ['platform', 'own', 'customer_pickup'],
    'platform.fulfilled_by',
  );
  const allowed: readonly string[] = TERMS[orderType];
  if (!allowed.includes(fulfilledBy)) {
    throw new IntegrationError(
      400,
      'invalid_fulfillment',
      `A ${orderType} order takes platform.fulfilled_by ${allowed.join(' or ')}`,
    );
  }
  return {
    external_order_id: textInput(
      input.gateway_order_id,
      'gateway_order_id',
      CHANNEL_LIMITS.gatewayOrderId,
    ),
    order_type: orderType,
    customer: customer
      ? {
          name: optionalText(customer.name, 'customer.name', CHANNEL_LIMITS.name) ?? null,
          phone: optionalText(customer.phone, 'customer.phone', CHANNEL_LIMITS.phone) ?? null,
        }
      : undefined,
    note: optionalText(input.note, 'note', CHANNEL_LIMITS.text) ?? null,
    payment: oneOf(platform.payment, ['prepaid', 'cod'], 'platform.payment'),
    fulfilled_by: fulfilledBy,
    pickup_code: optionalText(platform.pickup_code, 'platform.pickup_code', 40) ?? null,
    items: items.map(parseItem),
    inbox_route: true,
  };
}

function channelOrderId(source: string, gatewayOrderId: string): string | undefined {
  const row = getDatabase()
    .prepare('SELECT id FROM channel_orders WHERE source = ? AND gateway_order_id = ?')
    .get(source, gatewayOrderId) as { id: string } | undefined;
  return row?.id;
}

type Held = { heldSince: string } | { discarded: true };

/** An order held for linking, or one staff discarded from there. */
function heldOrder(name: string, gatewayOrderId: string): Held | undefined {
  const row = getDatabase()
    .prepare(
      `SELECT created_at, status FROM partner_pending_orders
        WHERE provider = ? AND external_order_id = ? AND status IN ('needs_mapping', 'discarded')`,
    )
    .get(name, gatewayOrderId) as { created_at: string; status: string } | undefined;
  if (!row) return undefined;
  return row.status === 'discarded' ? { discarded: true } : { heldSince: row.created_at };
}

type Found = { id: string } | Held;

/** Either format, so a connector that changes format does not make an order twice. */
function find(name: string, gatewayOrderId: string): Found | undefined {
  const id =
    channelOrderId(`partner:${name}`, gatewayOrderId) ??
    channelOrderId(`api:${name}`, gatewayOrderId);
  return id ? { id } : heldOrder(name, gatewayOrderId);
}

function view(name: string, gatewayOrderId: string, found: Found) {
  if ('id' in found) return { channel_order: getChannelOrder(found.id), held: null };
  if ('discarded' in found) return { channel_order: null, held: null };
  const pending = listPendingMappings(getDatabase(), name).find(
    (entry) => entry.external_order_id === gatewayOrderId,
  );
  return {
    channel_order: null,
    held: {
      gateway_order_id: gatewayOrderId,
      unmapped: (pending?.unmapped ?? []).map(({ kind, external_id, name: label }) => ({
        kind,
        external_id,
        name: label,
      })),
      received_at: `${found.heldSince.replace(' ', 'T')}Z`,
    },
  };
}

function reply(context: WriteContext, gatewayOrderId: string, found: Found, duplicate: boolean) {
  const body = view(context.key.externalSystem, gatewayOrderId, found);
  return filterReplyForScopes({ ...body, duplicate }, context.key.scopes);
}

export async function submitPlatformOrder(context: WriteContext, body: unknown) {
  const name = context.key.externalSystem;
  // A built-in partner's id stays with its own adapter and connection.
  if (partnerById(name)) {
    throw new IntegrationError(
      400,
      'reserved_name',
      `"${name}" is a built-in partner; create a key with another external_system`,
    );
  }
  const order = parseOrder(body, name);
  const id = order.external_order_id;
  const earlier = find(name, id);
  if (earlier) return reply(context, id, earlier, true);
  if (readChannelSettings().paused) {
    throw new IntegrationError(409, 'ordering_paused', 'Ordering is paused');
  }
  try {
    const result = await ingestPartnerOrder(name, order);
    if (result.state !== 'received') {
      return reply(context, id, heldOrder(name, id)!, result.state === 'discarded');
    }
    return reply(context, id, { id: result.channel_order_id }, result.duplicate);
  } catch (error) {
    if (error instanceof ChannelOrderError || error instanceof PartnerError) {
      throw new IntegrationError(error.statusCode, error.code, error.message);
    }
    throw error;
  }
}

/**
 * For the older format: an id this system already sent as a platform order is
 * answered with that order. Built-in partners keep the two apart, as before.
 */
export function earlierPlatformOrder(context: WriteContext, payload: unknown) {
  const name = context.key.externalSystem;
  if (isBuiltIn(name)) return null;
  // The body is checked as it would be for a new order before an existing one answers it.
  const { gateway_order_id: gatewayOrderId } = parseSubmission(payload);
  if (channelOrderId(`api:${name}`, gatewayOrderId)) return null;
  const platformId = channelOrderId(`partner:${name}`, gatewayOrderId);
  if (platformId) {
    return filterReplyForScopes(
      { channel_order: getChannelOrder(platformId), duplicate: true },
      context.key.scopes,
    );
  }
  const held = heldOrder(name, gatewayOrderId);
  if (!held) return null;
  if ('discarded' in held) {
    throw new IntegrationError(409, 'order_discarded', 'This order was discarded by the store');
  }
  throw new IntegrationError(409, 'order_held', 'This order is held until its items are linked');
}

/**
 * Where an order this key's system sent stands now, in either format. A list, as
 * GET /orders is, so it can grow into one.
 */
export function readInboxOrder(key: VerifiedKey, query: unknown) {
  const id = textInput(query, 'gateway_order_id', CHANNEL_LIMITS.gatewayOrderId);
  const found = find(key.externalSystem, id);
  if (!found) return { data: [], next_cursor: null };
  let progress: string = 'discarded' in found ? 'rejected' : 'held';
  if ('id' in found) {
    progress = trackingStatus(
      getDatabase()
        .prepare(
          `SELECT c.status, o.status AS order_status FROM channel_orders c
             LEFT JOIN orders o ON o.id = c.order_id WHERE c.id = ?`,
        )
        .get(found.id) as { status: string; order_status: string | null },
    );
  }
  const entry = { gateway_order_id: id, ...view(key.externalSystem, id, found), progress };
  return { data: [filterReplyForScopes(entry, key.scopes)], next_cursor: null };
}
