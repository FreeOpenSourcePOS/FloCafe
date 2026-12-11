import { randomUUID } from 'node:crypto';
import type {
  PartnerAdapter,
  PartnerDispatchRequest,
  PartnerInboundOrder,
  PartnerJobUpdate,
} from './types';

/** Deterministic simulated partner: no network, so tests and tutorials run offline. */
export const MOCK_MENU = [
  { external_id: 'mock-latte', name: 'Latte' },
  { external_id: 'mock-croissant', name: 'Croissant' },
  { external_id: 'mock-unmapped', name: 'Seasonal special' },
] as const;

let orderCounter = 0;
const pushed: { externalOrderId: string; status: string }[] = [];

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
        ? [{ external_id: 'mock-unmapped', name: 'Seasonal special', quantity: 1 }]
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
  async cancel(externalId) {
    return { event_id: randomUUID(), external_id: externalId, status: 'cancelled' };
  },
};
