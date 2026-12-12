import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { PartnerError } from './credentials';
import type {
  PartnerAdapter,
  PartnerDispatchRequest,
  PartnerInboundOrder,
  PartnerJobUpdate,
  PartnerMenuSnapshot,
} from './types';

/** Deterministic simulated partner: no network, so tests and tutorials run offline. */
export const MOCK_MENU = [
  { external_id: 'mock-latte', name: 'Latte' },
  { external_id: 'mock-croissant', name: 'Croissant' },
  { external_id: 'mock-unmapped', name: 'Seasonal special' },
] as const;

let orderCounter = 0;
const pushed: { externalOrderId: string; status: string }[] = [];

const stocked: { external_id: string; in_stock: boolean }[] = [];

const menuPushes: PartnerMenuSnapshot[] = [];
const storeStates: boolean[] = [];

export function mockMenuPushes() {
  return menuPushes.slice();
}

export function mockStoreStates() {
  return storeStates.slice();
}

export function mockStockPushes() {
  return stocked.slice();
}

export function mockSign(rawBody: Buffer, secret: string): string {
  return createHmac('sha256', secret).update(rawBody).digest('hex');
}

export function mockPushedStatuses() {
  return pushed.slice();
}

export function nextMockOrder(withUnmapped = false): PartnerInboundOrder {
  orderCounter += 1;
  return {
    external_order_id: `MOCK-${orderCounter}`,
    order_type: 'delivery',
    customer: { name: 'Mock Customer', phone: '+14155550199' },
    note: 'Simulated partner order',
    payment: orderCounter % 2 === 0 ? 'cod' : 'prepaid',
    fulfilled_by: 'platform',
    pickup_code: String(1000 + orderCounter),
    items: [
      { external_id: 'mock-latte', name: 'Latte', quantity: 1 },
      ...(withUnmapped
        ? [
            {
              external_id: 'mock-unmapped',
              name: 'Seasonal special',
              quantity: 1,
            },
          ]
        : [{ external_id: 'mock-croissant', name: 'Croissant', quantity: 2 }]),
    ],
  };
}

export const mockAdapter: PartnerAdapter = {
  id: 'mock',
  async testConnection(credentials) {
    return credentials.api_key ? { ok: true } : { ok: false, message: 'API key missing' };
  },
  async pollInboundOrders() {
    return [nextMockOrder()];
  },
  async pushOrderStatus(externalOrderId, status) {
    pushed.push({ externalOrderId, status });
  },
  async quote(request: PartnerDispatchRequest) {
    const base = 300 + (request.dropoff_address.length % 7) * 50;
    return { provider: 'mock', fee_minor: base, eta_minutes: 20 };
  },
  async dispatch(request: PartnerDispatchRequest): Promise<PartnerJobUpdate> {
    return {
      event_id: randomUUID(),
      external_id: `mock-job-${request.order_id}`,
      status: 'assigned',
      rider_name: 'Mock Rider',
      rider_phone: '+14155550123',
      rider_vehicle: 'Bike',
      tracking_url: `https://example.invalid/track/${request.order_id}`,
      eta_minutes: 20,
      proof_code: String(4000 + (request.order_id % 1000)),
    };
  },
  parseWebhook(rawBody, headers, credentials) {
    const given = String(headers['x-mock-signature'] ?? '');
    const expected = mockSign(rawBody, credentials.api_key ?? '');
    const ok =
      given.length === expected.length &&
      timingSafeEqual(Buffer.from(given), Buffer.from(expected));
    if (!ok) throw new PartnerError(401, 'Bad signature', 'bad_signature');
    let body: any;
    try {
      body = JSON.parse(rawBody.toString('utf8'));
    } catch {
      throw new PartnerError(400, 'Invalid JSON', 'invalid_webhook');
    }
    return {
      orders: body?.type === 'order' && body.order ? [body.order] : [],
      jobUpdates:
        body?.type === 'delivery' && body.update
          ? [
              {
                external_id: String(body.update.external_id),
                update: body.update,
              },
            ]
          : [],
    };
  },
  async pushAvailability(_credentials, items) {
    stocked.push(...items);
  },
  async pushMenu(_credentials, snapshot) {
    menuPushes.push(snapshot);
    return {
      items: snapshot.items.map((item) => ({
        product_id: item.product_id,
        variant_id: item.variant_id,
        external_id: `mock-item-${item.product_id}${item.variant_id ? `-${item.variant_id}` : ''}`,
      })),
      modifiers: snapshot.modifier_groups.flatMap((group) =>
        group.modifiers.map((m) => ({
          addon_id: m.addon_id,
          external_id: `mock-mod-${m.addon_id}`,
        })),
      ),
    };
  },
  async pushStoreOpen(_credentials, open) {
    storeStates.push(open);
  },
  async cancel(externalId) {
    return {
      event_id: randomUUID(),
      external_id: externalId,
      status: 'cancelled',
    };
  },
};
