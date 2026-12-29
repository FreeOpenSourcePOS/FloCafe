import { Router, Request, Response } from 'express';
import { withoutProfileFields } from '../services/customer-profile';
import {
  attachEffectiveAddons,
  getDatabase,
  now,
  parseItemJson,
  parseRowJson,
  releaseTableIfUnoccupied,
  withTxn,
} from '../db';
import { randomUUID } from 'crypto';
import { hasPermission, requirePermission } from '../services/authorization';
import { notifyKdsUpdate } from '../services/kds';
import { recordAudit } from '../services/audit-log';
import {
  normalizeOptionalTableLabel,
  normalizeTableCapacity,
  normalizeTableNumber,
  normalizeTableShape,
} from '../services/table-fields';
import { revokeTableCode } from '../services/table-qr';
import { bulkTableRoutes } from './bulk-tables';
import { transferItemRoutes } from './transfer-items';
import { compareNatural } from '../../shared/natural-sort';

const router = Router();

const ACTIVE_ORDER_STATUS_SQL = "status NOT IN ('completed', 'cancelled')";

function activeOrderForTable(
  db: ReturnType<typeof getDatabase>,
  tableId: string,
  orderId?: number | string,
  options: { includeItems?: boolean } = {},
) {
  const whereOrder = orderId ? ' AND id = ?' : '';
  const params = orderId ? [tableId, orderId] : [tableId];
  const order = parseRowJson(
    db
      .prepare(`
    SELECT * FROM orders
    WHERE table_id = ? AND ${ACTIVE_ORDER_STATUS_SQL}${whereOrder}
    ORDER BY created_at DESC LIMIT 1
  `)
      .get(...params) as any,
  );
  if (!order) return order;

  const hydratedOrder = options.includeItems
    ? {
        ...order,
        items: attachEffectiveAddons(
          db,
          db
            .prepare('SELECT * FROM order_items WHERE order_id = ?')
            .all(order.id)
            .map(parseItemJson) as Array<{ id: number; [key: string]: unknown }>,
        ),
      }
    : order;
  if (!hydratedOrder.customer_id) return hydratedOrder;

  const customer = withoutProfileFields(
    db.prepare('SELECT * FROM customers WHERE id = ?').get(hydratedOrder.customer_id),
  );
  return { ...hydratedOrder, customer: customer || null };
}

function reservationCustomerShape(
  db: ReturnType<typeof getDatabase>,
  table: { status: string; reservation_customer_id?: string | null },
) {
  const reservationCustomer =
    table.status === 'reserved' && table.reservation_customer_id
      ? (db
          .prepare('SELECT name, phone FROM customers WHERE id = ?')
          .get(table.reservation_customer_id) as { name: string; phone: string | null } | undefined)
      : undefined;
  return {
    reservation_customer_id:
      table.status === 'reserved' ? (table.reservation_customer_id ?? null) : null,
    reservation_customer_name: reservationCustomer?.name ?? null,
    reservation_customer_phone: reservationCustomer?.phone ?? null,
  };
}

function tableShape(
  db: ReturnType<typeof getDatabase>,
  table: any,
  activeOrder?: any,
  includeReservationCustomer = true,
) {
  const currentOrder = activeOrder || null;
  const visibleCurrentOrder =
    currentOrder && !includeReservationCustomer
      ? { ...currentOrder, customer_id: null, customer: null }
      : currentOrder;
  return {
    ...table,
    name: table.number,
    ...(includeReservationCustomer
      ? reservationCustomerShape(db, table)
      : {
          reservation_customer_id: null,
          reservation_customer_name: null,
          reservation_customer_phone: null,
        }),
    activeOrder: visibleCurrentOrder,
    current_order: visibleCurrentOrder,
    seated_at: visibleCurrentOrder?.created_at ?? null,
  };
}

router.use(bulkTableRoutes);
router.use(transferItemRoutes);

router.get('/', requirePermission('tables.view'), (req: Request, res: Response) => {
  try {
    const db = getDatabase();
    let query = 'SELECT * FROM tables WHERE 1=1';
    const params: any[] = [];

    if (req.query.status !== undefined) {
      if (typeof req.query.status !== 'string') {
        return res.status(400).json({ error: 'status must be a single string value' });
      }
      if (req.query.status) {
        query += ' AND status = ?';
        params.push(req.query.status);
      }
    }
    if (req.query.floor !== undefined) {
      if (typeof req.query.floor !== 'string') {
        return res.status(400).json({ error: 'floor must be a single string value' });
      }
      if (req.query.floor) {
        query += ' AND floor = ?';
        params.push(req.query.floor);
      }
    }
    if (req.query.section !== undefined) {
      if (typeof req.query.section !== 'string') {
        return res.status(400).json({ error: 'section must be a single string value' });
      }
      if (req.query.section) {
        query += ' AND section = ?';
        params.push(req.query.section);
      }
    }
    if (req.query.kitchen_station_id !== undefined) {
      if (typeof req.query.kitchen_station_id !== 'string') {
        return res.status(400).json({ error: 'kitchen_station_id must be a single string value' });
      }
      if (req.query.kitchen_station_id) {
        query += ' AND kitchen_station_id = ?';
        params.push(req.query.kitchen_station_id);
      }
    }
    if (req.query.active === 'true' || req.query.active === '1') {
      query += ' AND is_active = 1';
    }

    query += ' ORDER BY number';

    const rows = (db.prepare(query).all(...params) as { number: string }[]).sort((a, b) =>
      compareNatural(a.number, b.number),
    );
    const userId = (req as Request & { user?: { userId?: string } }).user?.userId || '';
    const includeReservationCustomer = hasPermission(userId, 'customers.view');
    const includeOrderItems =
      (req.query.include_items === '1' || req.query.include_items === 'true') &&
      hasPermission(userId, 'orders.read');
    const activeOrdersByTableId = new Map<string, any>();
    for (const t of rows as any[]) {
      const activeOrder = activeOrderForTable(db, t.id, undefined, { includeItems: false });
      if (activeOrder) activeOrdersByTableId.set(t.id, activeOrder);
    }
    if (includeOrderItems && activeOrdersByTableId.size > 0) {
      const orderIds = Array.from(
        new Set(Array.from(activeOrdersByTableId.values()).map((order) => order.id)),
      );
      const placeholders = orderIds.map(() => '?').join(', ');
      const hydratedItems = attachEffectiveAddons(
        db,
        db
          .prepare(`SELECT * FROM order_items WHERE order_id IN (${placeholders})`)
          .all(...orderIds)
          .map(parseItemJson) as Array<{ id: number; order_id: number; [key: string]: unknown }>,
      );
      const itemsByOrderId = new Map<number, Array<Record<string, unknown>>>();
      for (const item of hydratedItems) {
        const list = itemsByOrderId.get(Number(item.order_id)) || [];
        list.push(item);
        itemsByOrderId.set(Number(item.order_id), list);
      }
      for (const [tableId, activeOrder] of activeOrdersByTableId.entries()) {
        activeOrdersByTableId.set(tableId, {
          ...activeOrder,
          items: itemsByOrderId.get(Number(activeOrder.id)) || [],
        });
      }
    }
    // Normalize: frontend expects `name`, schema column is `number`
    const tables = rows.map((t: any) =>
      tableShape(db, t, activeOrdersByTableId.get(t.id) || null, includeReservationCustomer),
    );
    res.json({ tables });
  } catch (error: any) {
    res.locals.postHogError = error;
    console.error('[API] Internal error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

router.get('/:id', requirePermission('tables.view'), (req: Request, res: Response) => {
  try {
    const db = getDatabase();
    const table = db.prepare('SELECT * FROM tables WHERE id = ?').get(req.params.id);
    if (!table) {
      return res.status(404).json({ error: 'Table not found' });
    }

    const userId = (req as Request & { user?: { userId?: string } }).user?.userId || '';
    const activeOrder = activeOrderForTable(db, req.params.id as string, undefined, {
      includeItems: hasPermission(userId, 'orders.read'),
    });
    const includeReservationCustomer = hasPermission(userId, 'customers.view');

    // Normalize: frontend expects `name`, schema column is `number`
    res.json({ table: tableShape(db, table as any, activeOrder, includeReservationCustomer) });
  } catch (error: any) {
    res.locals.postHogError = error;
    console.error('[API] Internal error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// Rename a floor across every table. Renaming to an existing floor name merges
// every row from `:name` into the target in one UPDATE. Issue #646.
router.patch('/floors/:name', requirePermission('tables.manage'), (req: Request, res: Response) => {
  try {
    const oldName = String(req.params.name || '');
    if (!oldName) {
      return res.status(400).json({ code: 'FLOOR_NAME_REQUIRED', error: 'Floor name is required' });
    }
    const newName = normalizeOptionalTableLabel(req.body?.newName);
    if (newName === undefined || newName === null || !newName) {
      return res.status(400).json({ code: 'FLOOR_NAME_REQUIRED', error: 'Floor name is required' });
    }
    if (newName === oldName) {
      return res.json({ floor: newName, affected: 0 });
    }

    const db = getDatabase();
    const result = withTxn(() => {
      const outcome = db
        .prepare(`
        UPDATE tables SET floor = ?, updated_at = ?
        WHERE floor = ?
      `)
        .run(newName, now(), oldName);
      if (outcome.changes > 0) {
        recordAudit({
          action: 'floor.updated',
          entityId: newName,
          entityName: newName,
          before: { floor: oldName },
          after: { floor: newName },
          details: { table_count: outcome.changes },
        });
      }
      return outcome;
    });

    res.json({ floor: newName, previousFloor: oldName, affected: result.changes });
  } catch (error: any) {
    res.locals.postHogError = error;
    console.error('[API] Floor rename failed:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// Remove a floor label from every table that uses it; tables stay and fall
// back into the Unassigned bucket. Issue #646.
router.delete(
  '/floors/:name',
  requirePermission('tables.manage'),
  (req: Request, res: Response) => {
    try {
      const name = String(req.params.name || '');
      if (!name) {
        return res
          .status(400)
          .json({ code: 'FLOOR_NAME_REQUIRED', error: 'Floor name is required' });
      }

      const db = getDatabase();
      const result = withTxn(() => {
        const outcome = db
          .prepare(`
          UPDATE tables SET floor = NULL, position_x = NULL, position_y = NULL, updated_at = ?
          WHERE floor = ?
        `)
          .run(now(), name);
        if (outcome.changes > 0) {
          recordAudit({
            action: 'floor.deleted',
            entityId: name,
            entityName: name,
            details: { table_count: outcome.changes },
          });
        }
        return outcome;
      });

      res.json({ floor: null, removedFloor: name, affected: result.changes });
    } catch (error: any) {
      res.locals.postHogError = error;
      console.error('[API] Floor delete failed:', error);
      res.status(500).json({ error: 'Internal server error' });
    }
  },
);

router.post('/', requirePermission('tables.manage'), (req: Request, res: Response) => {
  try {
    // Accept `number` (schema column) or `name` (legacy frontend field)
    const { number, name, capacity, floor, section, position_x, position_y, kitchen_station_id } =
      req.body;
    const shape = normalizeTableShape(req.body.shape);
    if (shape === undefined) {
      return res.status(400).json({ code: 'TABLE_SHAPE_INVALID', error: 'Shape is not valid' });
    }
    const tableNumber = normalizeTableNumber(number ?? name);

    if (!tableNumber) {
      return res
        .status(400)
        .json({ code: 'TABLE_NAME_REQUIRED', error: 'Table number is required' });
    }

    const normalizedCapacity = capacity === undefined ? 4 : normalizeTableCapacity(capacity);
    if (normalizedCapacity === null) {
      return res.status(400).json({
        code: 'TABLE_CAPACITY_INVALID',
        error: 'Capacity must be a positive whole number',
      });
    }

    const normalizedFloor = normalizeOptionalTableLabel(floor);
    const normalizedSection = normalizeOptionalTableLabel(section);
    if (normalizedFloor === undefined || normalizedSection === undefined) {
      return res
        .status(400)
        .json({ code: 'TABLE_LOCATION_INVALID', error: 'Floor and section must be text values' });
    }
    const normalizedX = normalizePositionCoord(position_x);
    const normalizedY = normalizePositionCoord(position_y);
    if (normalizedX === undefined || normalizedY === undefined) {
      return res
        .status(400)
        .json({ error: 'Coordinates must be numbers between 0 and 100, or null' });
    }

    const db = getDatabase();
    const existing = db.prepare('SELECT * FROM tables WHERE number = ?').get(tableNumber) as any;
    if (existing) {
      if (existing.is_active === 0) {
        return res.status(400).json({
          code: 'TABLE_INACTIVE_DUPLICATE',
          error: `Table ${tableNumber} already exists but is deactivated. Please reactivate it from the list.`,
        });
      } else {
        return res
          .status(400)
          .json({ code: 'TABLE_NAME_DUPLICATE', error: 'Table number already exists' });
      }
    }

    const tableId = `tbl-${randomUUID().slice(0, 8)}`;
    withTxn(() => {
      db.prepare(`
        INSERT INTO tables (id, number, capacity, floor, section, shape, position_x, position_y, kitchen_station_id, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        tableId,
        tableNumber,
        normalizedCapacity,
        normalizedFloor,
        normalizedSection,
        shape,
        normalizedX,
        normalizedY,
        kitchen_station_id || null,
        now(),
        now(),
      );
      recordAudit({
        action: 'table.created',
        entityId: tableId,
        entityName: tableNumber,
        details: { capacity: normalizedCapacity, floor: normalizedFloor },
      });
    });

    const table = db.prepare('SELECT * FROM tables WHERE id = ?').get(tableId);
    res.status(201).json({ table });
  } catch (error: any) {
    res.locals.postHogError = error;
    console.error('[API] Internal error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// Canvas-percentage coordinate: null/undefined clears, otherwise a finite
// 0–100 number. Returns undefined for anything else so callers can reject it.
function normalizePositionCoord(value: unknown): number | null | undefined {
  if (value === null || value === undefined) return null;
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 && n <= 100 ? n : undefined;
}

router.patch('/positions', requirePermission('tables.manage'), (req: Request, res: Response) => {
  try {
    const raw = req.body?.positions;
    if (!Array.isArray(raw)) {
      return res.status(400).json({ error: 'Positions array is required' });
    }

    const updates: Array<{
      id: string;
      position_x: number | null;
      position_y: number | null;
      // Absent keeps the table's current floor.
      floor?: string | null;
    }> = [];
    for (const item of raw) {
      if (!item || typeof item.id !== 'string' || !item.id.trim()) {
        return res.status(400).json({ error: 'Invalid table ID in positions payload' });
      }
      const x = normalizePositionCoord(item.position_x);
      const y = normalizePositionCoord(item.position_y);
      if (x === undefined || y === undefined) {
        return res
          .status(400)
          .json({ error: 'Coordinates must be numbers between 0 and 100, or null' });
      }
      const floor = item.floor === undefined ? undefined : normalizeOptionalTableLabel(item.floor);
      if (item.floor !== undefined && floor === undefined) {
        return res.status(400).json({
          code: 'TABLE_LOCATION_INVALID',
          error: 'Floor must be a text value',
        });
      }
      updates.push({
        id: item.id.trim(),
        position_x: x,
        position_y: y,
        floor,
      });
    }

    const db = getDatabase();
    const previousFloors = new Map<string, string | null>();
    if (updates.length > 0) {
      const rows = db
        .prepare(`SELECT id, floor FROM tables WHERE id IN (${updates.map(() => '?').join(',')})`)
        .all(...updates.map((u) => u.id)) as Array<{ id: string; floor: string | null }>;
      for (const row of rows) previousFloors.set(row.id, row.floor);
      const missing = updates.find((u) => !previousFloors.has(u.id));
      if (missing) {
        return res.status(404).json({ error: `Table not found: ${missing.id}` });
      }
    }
    withTxn(() => {
      const stmt = db.prepare(`
        UPDATE tables SET
          position_x = ?,
          position_y = ?,
          updated_at = ?
        WHERE id = ?
      `);
      const currentTime = now();
      const floorStmt = db.prepare('UPDATE tables SET floor = ? WHERE id = ?');
      for (const u of updates) {
        stmt.run(u.position_x, u.position_y, currentTime, u.id);
        if (u.floor !== undefined) floorStmt.run(u.floor, u.id);
      }
      if (updates.length > 0) {
        recordAudit({
          action: 'table.moved',
          details: {
            table_ids: updates.map((u) => u.id),
            table_count: updates.length,
            floor_changes: updates
              .filter((u) => u.floor !== undefined && u.floor !== previousFloors.get(u.id))
              .map((u) => ({
                id: u.id,
                previous_floor: previousFloors.get(u.id),
                floor: u.floor,
              })),
          },
        });
      }
    });

    res.json({ success: true, count: updates.length });
  } catch (error: any) {
    res.locals.postHogError = error;
    console.error('[API] Internal error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

router.put('/:id', requirePermission('tables.manage'), (req: Request, res: Response) => {
  try {
    const { number, name, capacity, floor, section, position_x, position_y, kitchen_station_id } =
      req.body;
    const has = (key: string) => Object.prototype.hasOwnProperty.call(req.body, key);
    const hasTableNumber = has('number') || has('name');
    const tableNumber = hasTableNumber
      ? normalizeTableNumber(has('number') ? number : name)
      : undefined;
    const db = getDatabase();

    const table = db.prepare('SELECT * FROM tables WHERE id = ?').get(req.params.id) as any;
    if (!table) {
      return res.status(404).json({ error: 'Table not found' });
    }

    if (hasTableNumber && !tableNumber) {
      return res
        .status(400)
        .json({ code: 'TABLE_NAME_REQUIRED', error: 'Table number is required' });
    }

    const normalizedCapacity = has('capacity') ? normalizeTableCapacity(capacity) : table.capacity;
    if (normalizedCapacity === null) {
      return res.status(400).json({
        code: 'TABLE_CAPACITY_INVALID',
        error: 'Capacity must be a positive whole number',
      });
    }

    const shape = has('shape') ? normalizeTableShape(req.body.shape) : table.shape;
    if (shape === undefined) {
      return res.status(400).json({ code: 'TABLE_SHAPE_INVALID', error: 'Shape is not valid' });
    }

    const normalizedFloor = has('floor') ? normalizeOptionalTableLabel(floor) : table.floor;
    const normalizedSection = has('section') ? normalizeOptionalTableLabel(section) : table.section;
    const normalizedX = has('position_x') ? normalizePositionCoord(position_x) : table.position_x;
    const normalizedY = has('position_y') ? normalizePositionCoord(position_y) : table.position_y;
    if (normalizedX === undefined || normalizedY === undefined) {
      return res
        .status(400)
        .json({ error: 'Coordinates must be numbers between 0 and 100, or null' });
    }
    if (normalizedFloor === undefined || normalizedSection === undefined) {
      return res
        .status(400)
        .json({ code: 'TABLE_LOCATION_INVALID', error: 'Floor and section must be text values' });
    }

    if (hasTableNumber) {
      const existing = db
        .prepare('SELECT * FROM tables WHERE number = ? AND id != ?')
        .get(tableNumber, req.params.id);
      if (existing) {
        return res
          .status(400)
          .json({ code: 'TABLE_NAME_DUPLICATE', error: 'Table number already exists' });
      }
    }

    const updated = withTxn(() => {
      db.prepare(`
        UPDATE tables SET
          number = ?,
          capacity = ?,
          floor = ?,
          section = ?,
          shape = ?,
          position_x = ?,
          position_y = ?,
          kitchen_station_id = ?,
          updated_at = ?
        WHERE id = ?
      `).run(
        hasTableNumber ? tableNumber : table.number,
        normalizedCapacity,
        normalizedFloor,
        normalizedSection,
        shape,
        normalizedX,
        normalizedY,
        has('kitchen_station_id') ? kitchen_station_id : table.kitchen_station_id,
        now(),
        req.params.id,
      );
      const saved = db.prepare('SELECT * FROM tables WHERE id = ?').get(req.params.id) as Record<
        string,
        unknown
      >;
      recordAudit({
        action: 'table.updated',
        entityId: String(req.params.id),
        entityName: String(saved.number ?? ''),
        before: table,
        after: saved,
      });
      return saved;
    });
    res.json({
      table: tableShape(db, updated as any, activeOrderForTable(db, req.params.id as string)),
    });
  } catch (error: any) {
    res.locals.postHogError = error;
    console.error('[API] Internal error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

router.post(
  '/:id/deactivate',
  requirePermission('tables.manage'),
  (req: Request, res: Response) => {
    try {
      const db = getDatabase();
      const tableId = String(req.params.id);
      const updated = withTxn(() => {
        const table = db.prepare('SELECT * FROM tables WHERE id = ?').get(tableId) as any;
        if (!table) {
          throw Object.assign(new Error('Table not found'), { status: 404 });
        }
        if (table.is_active === 0) {
          throw Object.assign(new Error('Already deactivated'), { status: 400 });
        }

        const activeOrder = db
          .prepare(`
        SELECT 1 FROM orders WHERE table_id = ? AND ${ACTIVE_ORDER_STATUS_SQL} LIMIT 1
      `)
          .get(tableId);
        if (activeOrder) {
          throw Object.assign(new Error('Cannot deactivate table with active orders'), {
            status: 400,
          });
        }

        const heldOrder = db
          .prepare('SELECT 1 FROM held_orders WHERE table_id = ? LIMIT 1')
          .get(tableId);
        if (heldOrder) {
          throw Object.assign(new Error('Cannot deactivate table with held orders'), {
            status: 400,
          });
        }

        db.prepare(
          "UPDATE tables SET is_active = 0, status = 'available', reservation_customer_id = NULL, updated_at = ? WHERE id = ?",
        ).run(now(), tableId);
        recordAudit({
          action: 'table.archived',
          entityId: tableId,
          entityName: table.number,
        });
        revokeTableCode(tableId);
        return db.prepare('SELECT * FROM tables WHERE id = ?').get(tableId);
      });
      res.json({ table: tableShape(db, updated as any) });
    } catch (error: any) {
      res.locals.postHogError = error;
      if (error?.status) {
        return res.status(error.status).json({ error: error.message });
      }
      console.error('[API] Internal error:', error);
      res.status(500).json({ error: 'Internal server error' });
    }
  },
);

router.post(
  '/:id/reactivate',
  requirePermission('tables.manage'),
  (req: Request, res: Response) => {
    try {
      const db = getDatabase();
      const table = db.prepare('SELECT * FROM tables WHERE id = ?').get(req.params.id) as any;
      if (!table) {
        return res.status(404).json({ error: 'Table not found' });
      }
      if (table.is_active === 1) {
        return res.status(400).json({ error: 'Already active' });
      }

      withTxn(() => {
        db.prepare('UPDATE tables SET is_active = 1, updated_at = ? WHERE id = ?').run(
          now(),
          req.params.id,
        );
        recordAudit({
          action: 'table.restored',
          entityId: String(req.params.id),
          entityName: table.number,
        });
      });
      const updated = db.prepare('SELECT * FROM tables WHERE id = ?').get(req.params.id);
      res.json({ table: tableShape(db, updated as any) });
    } catch (error: any) {
      res.locals.postHogError = error;
      console.error('[API] Internal error:', error);
      res.status(500).json({ error: 'Internal server error' });
    }
  },
);

router.post(
  '/:id/move-order',
  requirePermission('tables.orders.move'),
  (req: Request, res: Response) => {
    try {
      const sourceTableId = req.params.id as string;
      const { target_table_id, order_id } = req.body;

      if (!target_table_id) {
        return res.status(400).json({ error: 'target_table_id is required' });
      }
      if (target_table_id === sourceTableId) {
        return res.status(400).json({ error: 'Order is already on this table' });
      }

      const db = getDatabase();
      const moved = withTxn(() => {
        const sourceTable = db
          .prepare('SELECT * FROM tables WHERE id = ?')
          .get(sourceTableId) as any;
        if (!sourceTable) {
          const error: any = new Error('Source table not found');
          error.status = 404;
          throw error;
        }

        const targetTable = db
          .prepare('SELECT * FROM tables WHERE id = ?')
          .get(target_table_id) as any;
        if (!targetTable) {
          const error: any = new Error('Target table not found');
          error.status = 404;
          throw error;
        }
        if (!targetTable.is_active) {
          throw Object.assign(new Error('Target table is not active'), { status: 400 });
        }

        const order = activeOrderForTable(db, sourceTableId, order_id) as any;
        if (!order) {
          const error: any = new Error(
            order_id
              ? 'Active order not found on source table'
              : 'Source table has no active order',
          );
          error.status = 404;
          throw error;
        }

        const targetActiveOrder = activeOrderForTable(db, target_table_id) as any;
        if (targetActiveOrder) {
          const error: any = new Error('Target table already has an active order');
          error.status = 409;
          throw error;
        }

        const targetHeldOrder = db
          .prepare('SELECT id FROM held_orders WHERE table_id = ?')
          .get(target_table_id);
        const currentTargetTable = db
          .prepare('SELECT * FROM tables WHERE id = ?')
          .get(target_table_id) as { is_active?: number | boolean; status?: string } | undefined;
        if (!currentTargetTable) {
          throw Object.assign(new Error('Target table not found'), { status: 404 });
        }
        if (!currentTargetTable.is_active) {
          throw Object.assign(new Error('Target table is not active'), { status: 400 });
        }
        if (
          targetHeldOrder ||
          targetTable.status === 'held' ||
          currentTargetTable.status === 'held'
        ) {
          const error: any = new Error('Target table has a held order');
          error.status = 409;
          throw error;
        }
        if (targetTable.status === 'reserved' || currentTargetTable.status === 'reserved') {
          throw Object.assign(new Error('Target table is reserved'), { status: 409 });
        }

        const nowStr = now();
        db.prepare('UPDATE orders SET table_id = ?, type = ?, updated_at = ? WHERE id = ?').run(
          target_table_id,
          order.type,
          nowStr,
          order.id,
        );
        releaseTableIfUnoccupied(db, sourceTableId, nowStr);
        db.prepare("UPDATE tables SET status = 'occupied', updated_at = ? WHERE id = ?").run(
          nowStr,
          target_table_id,
        );

        recordAudit({
          action: 'table.order_moved',
          entityId: String(target_table_id),
          entityName: targetTable.number,
          details: {
            order_id: order.id,
            order_number: order.order_number,
            from_table: sourceTable.number,
            to_table: targetTable.number,
          },
          eventData: { source_table_id: sourceTableId, order_id: order.id },
        });

        const updatedOrder = parseRowJson(
          db.prepare('SELECT * FROM orders WHERE id = ?').get(order.id) as any,
        );
        const items = db.prepare('SELECT * FROM order_items WHERE order_id = ?').all(order.id);
        const updatedSource = db
          .prepare('SELECT * FROM tables WHERE id = ?')
          .get(sourceTableId) as any;
        const updatedTarget = db
          .prepare('SELECT * FROM tables WHERE id = ?')
          .get(target_table_id) as any;

        return {
          order: {
            ...updatedOrder,
            items,
            table: { ...updatedTarget, name: updatedTarget.number },
          },
          sourceTable: tableShape(db, updatedSource, activeOrderForTable(db, sourceTableId)),
          targetTable: tableShape(db, updatedTarget, activeOrderForTable(db, target_table_id)),
        };
      });

      notifyKdsUpdate();

      res.json({
        order: moved.order,
        sourceTable: moved.sourceTable,
        targetTable: moved.targetTable,
      });
    } catch (error: any) {
      res.locals.postHogError = error;
      const statusCode = error.status || 500;
      console.error('[API] Table move failed:', error);
      res
        .status(statusCode)
        .json({ error: statusCode >= 500 ? 'Table move failed' : error.message });
    }
  },
);

router.patch('/:id/status', requirePermission('tables.manage'), (req: Request, res: Response) => {
  try {
    const { status } = req.body;
    const reservationCustomerId = req.body.reservation_customer_id;

    if (!status) {
      return res.status(400).json({ error: 'Status is required' });
    }

    const validStatuses = ['available', 'occupied', 'reserved', 'cleaning', 'held'];
    if (!validStatuses.includes(status)) {
      return res.status(400).json({ error: `Invalid status. Use: ${validStatuses.join(', ')}` });
    }
    if (status !== 'reserved' && reservationCustomerId != null) {
      return res
        .status(400)
        .json({ error: 'A reservation customer can only be set for a reserved table' });
    }

    let normalizedReservationCustomerId: string | null = null;
    if (status === 'reserved' && reservationCustomerId != null) {
      if (typeof reservationCustomerId !== 'string' || !reservationCustomerId.trim()) {
        return res
          .status(400)
          .json({ error: 'Reservation customer ID must be a non-empty string' });
      }
      normalizedReservationCustomerId = reservationCustomerId.trim();
    }

    const db = getDatabase();
    const tableId = String(req.params.id);

    const updated = withTxn(() => {
      const table = db.prepare('SELECT * FROM tables WHERE id = ?').get(tableId) as
        | { is_active?: number; status: string; number?: string; [key: string]: unknown }
        | undefined;
      if (!table) {
        throw Object.assign(new Error('Table not found'), { status: 404 });
      }
      if (table.is_active === 0) {
        throw Object.assign(new Error('Cannot change status of a deactivated table'), {
          status: 400,
        });
      }
      if (normalizedReservationCustomerId) {
        const customer = db
          .prepare('SELECT id FROM customers WHERE id = ? AND is_active = 1')
          .get(normalizedReservationCustomerId);
        if (!customer) {
          throw Object.assign(new Error('Reservation customer was not found or is inactive'), {
            status: 400,
          });
        }
      }

      const hasActiveOrder = Boolean(
        db
          .prepare(`SELECT 1 FROM orders WHERE table_id = ? AND ${ACTIVE_ORDER_STATUS_SQL} LIMIT 1`)
          .get(tableId),
      );
      if (hasActiveOrder && status !== 'occupied') {
        throw Object.assign(new Error('Cannot change table status while it has an active order'), {
          status: 409,
        });
      }

      const hasHeldOrder = Boolean(
        db.prepare('SELECT 1 FROM held_orders WHERE table_id = ? LIMIT 1').get(tableId),
      );
      if (hasHeldOrder && !hasActiveOrder && status !== 'held') {
        throw Object.assign(new Error('Cannot change table status while it has a held order'), {
          status: 409,
        });
      }

      if (status === 'reserved') {
        db.prepare(
          'UPDATE tables SET status = ?, reservation_customer_id = ?, updated_at = ? WHERE id = ?',
        ).run(status, normalizedReservationCustomerId, now(), tableId);
      } else {
        db.prepare('UPDATE tables SET status = ?, updated_at = ? WHERE id = ?').run(
          status,
          now(),
          tableId,
        );
      }
      const saved = db.prepare('SELECT * FROM tables WHERE id = ?').get(tableId) as {
        status: string;
        number?: string;
        reservation_customer_id?: string | null;
        [key: string]: unknown;
      };
      recordAudit({
        action: 'table.status_changed',
        entityId: tableId,
        entityName: saved.number,
        before: table as Record<string, unknown>,
        after: saved,
        eventData: { status },
      });
      return saved;
    });
    res.json({ table: { ...updated, ...reservationCustomerShape(db, updated) } });
  } catch (error: any) {
    res.locals.postHogError = error;
    if (error?.status) {
      return res.status(error.status).json({ error: error.message });
    }
    console.error('[API] Internal error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

export const tableRoutes = router;
