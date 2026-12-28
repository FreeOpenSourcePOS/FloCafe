import { Router, Request, Response } from 'express';
import expressRateLimit from 'express-rate-limit';
import { isAllowedPrivateIp } from '../middleware/security';
import { getDatabase, now, withTxn } from '../db';
import { requirePermission } from '../services/authorization';
import { randomUUID } from 'crypto';
import {
  validateItemNotes,
  validateOrderNotes,
  validateProductQuantity,
  normalizeOrderLabel,
} from './orders-validation';
import {
  CHARGE_ID_PATTERN,
  MAX_CHARGE_DEFINITIONS,
  MAX_CHARGE_ID_LENGTH,
} from '../../shared/charges';
import { recordAudit } from '../services/audit-log';
import { emitDomainEvent } from '../services/domain-events';

const router = Router();
const heldOrderReadRateLimit = expressRateLimit({
  windowMs: 60 * 1000,
  limit: 120,
  standardHeaders: true,
  legacyHeaders: false,
  skip: (req: Request) => isAllowedPrivateIp(req.ip || req.socket.remoteAddress || ''),
});
const heldOrderWriteRateLimit = expressRateLimit({
  windowMs: 60 * 1000,
  limit: 60,
  standardHeaders: true,
  legacyHeaders: false,
  skip: (req: Request) => isAllowedPrivateIp(req.ip || req.socket.remoteAddress || ''),
});

const TABLE_STATUS_HELD = 'held';
const TABLE_STATUS_AVAILABLE = 'available';

interface HeldOrderRow {
  id: string;
  table_id: string;
  items: string;
  customer_id: string | null;
  guest_count: number;
  order_notes: string | null;
  order_label: string | null;
  waived_charge_ids: unknown;
  opted_in_charge_ids: unknown;
  created_at: string;
  updated_at: string;
}

const MAX_HELD_ORDER_ITEMS = 100;
const MAX_IDENTIFIER_LENGTH = 128;
// Cart line ids are bounded digests (frontend/src/lib/cart-identity.ts), so this
// only guards against a client sending an oversized identifier.
const MAX_CART_LINE_ID_LENGTH = 2048;

function isRecord(value: unknown): value is Record<string, any> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isValidIdentifier(value: unknown): value is string | number {
  return (
    (typeof value === 'string' &&
      value.trim().length > 0 &&
      value.length <= MAX_IDENTIFIER_LENGTH) ||
    (typeof value === 'number' && Number.isSafeInteger(value) && value > 0)
  );
}

function validateHeldOrderItem(item: unknown, db: any): void {
  if (
    !isRecord(item) ||
    typeof item.id !== 'string' ||
    item.id.length === 0 ||
    item.id.length > MAX_CART_LINE_ID_LENGTH
  ) {
    throw new Error('Each held-order item must have a valid id');
  }
  if (!isRecord(item.product) || !isValidIdentifier(item.product.id)) {
    throw new Error('Each held-order item must have a valid product');
  }
  if (typeof item.quantity !== 'number' || !Number.isFinite(item.quantity) || item.quantity <= 0) {
    throw new Error('Each held-order item must have a positive quantity');
  }
  if (!Number.isInteger(item.quantity)) {
    const product = db
      .prepare(
        'SELECT name, sale_unit, allow_fractional_quantity, weight_precision FROM products WHERE id = ? AND deleted_at IS NULL',
      )
      .get(item.product.id) as any;
    if (!product) throw new Error('Fractional held-order items must reference a catalog product');
    validateProductQuantity(product, item.quantity);
  }
  if (
    !Array.isArray(item.addons) ||
    item.addons.some((addon: unknown) => !isRecord(addon) || !isValidIdentifier(addon.id))
  ) {
    throw new Error('Held-order item addons must be an array of valid addons');
  }
  if (item.special_instructions !== undefined && typeof item.special_instructions !== 'string') {
    throw new Error('Item special instructions must be a string');
  }
  validateItemNotes(db, item.special_instructions);
}

/**
 * Charge choices are identifiers only: the engine stays authoritative about
 * which of them apply, so an id whose definition disappears while a cart sits
 * held is still stored rather than silently dropped.
 */
function sanitizeChargeSelection(value: unknown, field: string): string[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw new Error(`${field} must be an array of charge ids`);
  if (value.length > MAX_CHARGE_DEFINITIONS) {
    throw new Error(`${field} must contain at most ${MAX_CHARGE_DEFINITIONS} charge ids`);
  }
  const ids: string[] = [];
  for (const candidate of value) {
    if (
      typeof candidate !== 'string' ||
      candidate.length === 0 ||
      candidate.length > MAX_CHARGE_ID_LENGTH ||
      !CHARGE_ID_PATTERN.test(candidate)
    ) {
      throw new Error(`${field} must contain valid charge ids`);
    }
    if (!ids.includes(candidate)) ids.push(candidate);
  }
  return ids;
}

/** A selection stored by an older or damaged build degrades to "no choices". */
function parseStoredChargeSelection(raw: unknown): string[] {
  try {
    return sanitizeChargeSelection(
      typeof raw === 'string' ? JSON.parse(raw) : raw,
      'stored charge selection',
    );
  } catch {
    return [];
  }
}

function validateHeldOrderInput(
  body: any,
  db: any,
): {
  tableId: string;
  items: unknown[];
  customerId: string | number | null;
  guestCount: number;
  orderNotes: string;
  orderLabel: string | null;
  waivedChargeIds: string[];
  optedInChargeIds: string[];
} {
  if (!isRecord(body)) {
    throw new Error('Request body must be an object');
  }
  const { tableId, items, customerId, guestCount, orderNotes } = body;
  if (
    typeof tableId !== 'string' ||
    tableId.trim().length === 0 ||
    tableId.length > MAX_IDENTIFIER_LENGTH
  ) {
    throw new Error('tableId must be a non-empty string');
  }
  if (!Array.isArray(items) || items.length === 0 || items.length > MAX_HELD_ORDER_ITEMS) {
    throw new Error(`items must contain between 1 and ${MAX_HELD_ORDER_ITEMS} items`);
  }
  items.forEach((item) => validateHeldOrderItem(item, db));
  if (customerId !== undefined && customerId !== null && !isValidIdentifier(customerId)) {
    throw new Error('customerId must be a valid identifier');
  }
  if (guestCount !== undefined && (!Number.isSafeInteger(guestCount) || guestCount <= 0)) {
    throw new Error('guestCount must be a positive integer');
  }
  if (orderNotes !== undefined && orderNotes !== null && typeof orderNotes !== 'string') {
    throw new Error('orderNotes must be a string');
  }
  validateOrderNotes(db, orderNotes);
  return {
    tableId,
    items,
    customerId: customerId ?? null,
    guestCount: guestCount ?? 1,
    orderNotes: orderNotes ?? '',
    orderLabel: normalizeOrderLabel(body.orderLabel),
    waivedChargeIds: sanitizeChargeSelection(body.waivedChargeIds, 'waivedChargeIds'),
    optedInChargeIds: sanitizeChargeSelection(body.optedInChargeIds, 'optedInChargeIds'),
  };
}

function parseStoredHeldOrder(row: HeldOrderRow): Record<string, unknown> | null {
  try {
    const items = JSON.parse(row.items);
    if (
      !Array.isArray(items) ||
      items.length === 0 ||
      items.length > MAX_HELD_ORDER_ITEMS ||
      items.some((item) => !isRecord(item))
    ) {
      return null;
    }
    return {
      id: row.id,
      tableId: row.table_id,
      items,
      customerId: row.customer_id,
      guestCount:
        Number.isSafeInteger(row.guest_count) && row.guest_count > 0 ? row.guest_count : 1,
      orderNotes: row.order_notes || '',
      orderLabel: row.order_label || '',
      waivedChargeIds: parseStoredChargeSelection(row.waived_charge_ids),
      optedInChargeIds: parseStoredChargeSelection(row.opted_in_charge_ids),
      heldAt: row.created_at,
    };
  } catch {
    return null;
  }
}

router.get(
  '/',
  heldOrderReadRateLimit,
  requirePermission('held-orders.manage'),
  (req: Request, res: Response) => {
    try {
      const db = getDatabase();
      const rows = db
        .prepare('SELECT * FROM held_orders ORDER BY updated_at DESC')
        .all() as HeldOrderRow[];
      const orders: Record<string, unknown>[] = [];
      let skippedCount = 0;
      for (const row of rows) {
        const order = parseStoredHeldOrder(row);
        if (order) orders.push(order);
        else {
          skippedCount++;
          console.warn(`[API] Skipping malformed held order ${row.id}`);
        }
      }
      res.json({ orders, skippedCount });
    } catch (error: any) {
      res.locals.postHogError = error;
      console.error('[API] Held orders fetch error:', error);
      res.status(500).json({ error: 'Internal server error' });
    }
  },
);

router.post(
  '/',
  heldOrderWriteRateLimit,
  requirePermission('held-orders.manage'),
  (req: Request, res: Response) => {
    try {
      const db = getDatabase();
      let input;
      try {
        input = validateHeldOrderInput(req.body, db);
      } catch (error: any) {
        return res.status(400).json({ error: error.message });
      }
      const {
        tableId,
        items,
        customerId,
        guestCount,
        orderNotes,
        orderLabel,
        waivedChargeIds,
        optedInChargeIds,
      } = input;
      const serializedWaivedChargeIds = JSON.stringify(waivedChargeIds);
      const serializedOptedInChargeIds = JSON.stringify(optedInChargeIds);
      let heldOrderId = '';

      withTxn(() => {
        const tableRow = db
          .prepare('SELECT id, is_active FROM tables WHERE id = ?')
          .get(tableId) as { id: string; is_active: number } | undefined;
        if (!tableRow || Number(tableRow.is_active) !== 1) {
          throw Object.assign(new Error('Selected table is no longer available'), {
            statusCode: 409,
            code: 'table_unavailable',
          });
        }

        const activeOrder = db
          .prepare(
            "SELECT id FROM orders WHERE table_id = ? AND status NOT IN ('completed', 'cancelled') LIMIT 1",
          )
          .get(tableId) as { id: number } | undefined;
        if (activeOrder) {
          throw Object.assign(new Error('Table already has an active order'), {
            statusCode: 409,
            code: 'table_occupied',
            existing_order_id: activeOrder.id,
          });
        }

        let verifiedCustomerId: string | null = null;
        if (customerId !== null && customerId !== undefined) {
          const customerRow = db
            .prepare(
              'SELECT id FROM customers WHERE id = ? AND is_active = 1 AND anonymized_at IS NULL',
            )
            .get(String(customerId)) as { id: string } | undefined;
          if (!customerRow) {
            throw Object.assign(new Error('Selected customer is no longer available'), {
              statusCode: 409,
              code: 'customer_unavailable',
            });
          }
          verifiedCustomerId = customerRow.id;
        }

        const existing = db
          .prepare('SELECT id FROM held_orders WHERE table_id = ?')
          .get(tableRow.id) as { id: string } | undefined;
        heldOrderId = `ho-${randomUUID().slice(0, 8)}`;

        if (existing) {
          db.prepare(`
          UPDATE held_orders
          SET id = ?, items = ?, customer_id = ?, guest_count = ?, order_notes = ?,
              order_label = ?, waived_charge_ids = ?, opted_in_charge_ids = ?, updated_at = ?
          WHERE id = ?
        `).run(
            heldOrderId,
            JSON.stringify(items),
            verifiedCustomerId,
            guestCount || 1,
            orderNotes || '',
            orderLabel,
            serializedWaivedChargeIds,
            serializedOptedInChargeIds,
            now(),
            existing.id,
          );
        } else {
          db.prepare(`
          INSERT INTO held_orders (id, table_id, items, customer_id, guest_count, order_notes,
                                   order_label, waived_charge_ids, opted_in_charge_ids, created_at, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(
            heldOrderId,
            tableRow.id,
            JSON.stringify(items),
            verifiedCustomerId,
            guestCount || 1,
            orderNotes || '',
            orderLabel,
            serializedWaivedChargeIds,
            serializedOptedInChargeIds,
            now(),
            now(),
          );
        }

        db.prepare('UPDATE tables SET status = ?, updated_at = ? WHERE id = ?').run(
          TABLE_STATUS_HELD,
          now(),
          tableRow.id,
        );
        recordAudit({
          action: 'held_order.saved',
          entityId: heldOrderId,
          details: { table_id: tableId, item_count: items.length },
        });
        emitDomainEvent('table.status_changed', {
          entity_type: 'table',
          entity_id: String(tableId),
          status: TABLE_STATUS_HELD,
        });
      });

      // Return held order identity so clients can verify snapshot validity on deletion.
      res.json({ success: true, id: heldOrderId });
    } catch (error: any) {
      res.locals.postHogError = error;
      if (error?.statusCode) {
        return res.status(error.statusCode).json({
          error: error.message,
          ...(error.code ? { code: error.code } : {}),
          ...(error.existing_order_id !== undefined
            ? { existing_order_id: error.existing_order_id }
            : {}),
        });
      }
      console.error('[API] Hold order error:', error);
      res.status(500).json({ error: 'Could not hold order' });
    }
  },
);

router.delete(
  '/:tableId',
  heldOrderWriteRateLimit,
  requirePermission('held-orders.manage'),
  (req: Request, res: Response) => {
    try {
      const tableId = req.params.tableId;
      const expectedHeldOrderId =
        typeof req.query.heldOrderId === 'string' && req.query.heldOrderId.length > 0
          ? req.query.heldOrderId
          : null;

      if (!expectedHeldOrderId) {
        return res.json({ success: true, deleted: false });
      }

      const db = getDatabase();

      let deleted = false;
      withTxn(() => {
        const existing = db
          .prepare('SELECT id FROM held_orders WHERE table_id = ?')
          .get(tableId) as { id: string } | undefined;
        if (existing && existing.id === expectedHeldOrderId) {
          db.prepare('DELETE FROM held_orders WHERE table_id = ?').run(tableId);
          db.prepare(
            'UPDATE tables SET status = ?, updated_at = ? WHERE id = ? AND status = ?',
          ).run(TABLE_STATUS_AVAILABLE, now(), tableId, TABLE_STATUS_HELD);
          deleted = true;
          recordAudit({
            action: 'held_order.deleted',
            entityId: expectedHeldOrderId,
            details: { table_id: tableId },
          });
        }
      });

      // Deletion is idempotent; concurrent resumption or deletion is treated as success.
      res.json({ success: true, deleted });
    } catch (error: any) {
      res.locals.postHogError = error;
      console.error('[API] Delete held order error:', error);
      res.status(500).json({ error: 'Could not delete held order' });
    }
  },
);

export const heldOrderRoutes = router;
