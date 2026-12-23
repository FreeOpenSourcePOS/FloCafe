/** Cases where what is asked matters more than which route is asked. */
import type { Operation, OperationClass } from './catalog';

type Request = {
  path: Record<string, string>;
  body: Record<string, unknown>;
};

const carries = (value: unknown, names: ReadonlySet<string>): boolean => {
  if (Array.isArray(value)) return value.some((entry) => carries(entry, names));
  if (!value || typeof value !== 'object') return false;
  return Object.entries(value).some(([key, child]) => names.has(key) || carries(child, names));
};

const PRICE_FIELDS = new Set([
  'price_override',
  'discount_type',
  'discount_value',
  'discount_amount',
  'discount_percentage',
]);

const CHARGE_FIELDS = [
  'waived_charge_ids',
  'waivedChargeIds',
  'packaging_charge',
  'delivery_charge',
  'service_charge',
];

/** An agent may leave charges to the store, but not waive one or name its amount. */
const changesCharges = (body: Record<string, unknown>): boolean =>
  CHARGE_FIELDS.some((name) => {
    const value = body[name];
    return Array.isArray(value) ? value.length > 0 : value !== undefined && value !== null;
  });

/** How far this exact request may go. */
export function effectiveClass(operation: Operation, request: Request): OperationClass {
  const { id } = operation;
  if (id === 'PATCH /api/orders/:id/status' && request.body.status === 'cancelled') return 'screen';
  // Deleting a person needs the Master PIN, which only the normal screen asks for.
  if (
    id === 'POST /api/removal/:entity/:id' &&
    request.path.entity === 'staff' &&
    request.body.action === 'delete'
  ) {
    return 'screen';
  }
  if (
    ['POST /api/orders', 'POST /api/orders/:id/items', 'POST /api/held-orders'].includes(id) &&
    (carries(request.body.items, PRICE_FIELDS) || changesCharges(request.body))
  ) {
    return 'screen';
  }
  return operation.class;
}

/** Requests that also ask for the person's password or PIN before they run. */
export function mustConfirmIdentity(operation: Operation, request: Request): boolean {
  if (/^\/api\/(authorization|staff|integrations\/(keys|settings))(\/|$)/.test(operation.path)) {
    return true;
  }
  return (
    operation.path === '/api/integrations/webhooks/:id/secret' ||
    operation.path === '/api/gateway/api-access' ||
    (operation.path.startsWith('/api/removal/:entity') && request.path.entity === 'staff')
  );
}

/** What the approver types in the app because no agent may send it. */
export function approverFields(operation: Operation): readonly string[] {
  return operation.id === 'POST /api/staff' ? ['password'] : [];
}
