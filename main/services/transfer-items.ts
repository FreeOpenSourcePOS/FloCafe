import type Database from 'better-sqlite3';
import { isTerminalItemStatus } from '../../shared/order-item-status';
import { getCurrencyFractionDigits } from '../countries';
import {
  generateOrderNumber,
  getSettingValue,
  now,
  recordOrderAudit,
  releaseTableIfUnoccupied,
} from '../db';
import { syncUnpaidBillsForOrder } from '../routes/bills';
import { getAppliedItemDiscountDetails, resolveEngineCharges } from '../routes/orders';
import { validateProductQuantity } from '../routes/orders-validation';
import { recordAudit } from './audit-log';
import { getChargeDefinitions } from './charges';
import {
  calculateOrderTotals,
  reconcileActiveOrderStatusFromItems,
  recomputeOrderTotals,
} from './orders';
import { getTenantCurrency } from './refund';
import { splitOrderItem } from './split-order-item';
import { getConfiguredChargeTaxCategories } from './tax';

/** Order, table and line rows are read whole, so their columns stay loosely typed. */
type Row = Record<string, any>;
type Db = Database.Database;

const MAX_LINES = 100;
const ACTIVE = "status NOT IN ('completed', 'cancelled')";

const refuse = (statusCode: number, message: string, code?: string) =>
  Object.assign(new Error(message), { statusCode, ...(code ? { code } : {}) });

const locked = (order: Row, reason: string) =>
  refuse(
    409,
    `Items cannot be moved: order ${order.order_number} ${reason}`,
    'TRANSFER_ORDER_LOCKED',
  );

const exists = (db: Db, sql: string, ...params: unknown[]) =>
  Boolean(db.prepare(`SELECT 1 FROM ${sql} LIMIT 1`).get(...params));

/** Why an order's lines must stay where they are, or null when they may move. */
function lockReason(db: Db, order: Row): string | null {
  if (order.type !== 'dine_in') return 'is not a dine-in order';
  if ((order.release_status || 'released') !== 'released' || order.dispatch_policy === 'on_payment')
    return 'has not been released';
  if (Number(order.discount_amount) > 0 || Number(order.discount_value) > 0)
    return 'has a discount';
  if (order.coupon_code) return 'has a coupon';
  if (exists(db, 'coupon_redemptions WHERE order_id = ? AND released_at IS NULL', order.id))
    return 'has a coupon';
  if (
    order.online_platform ||
    order.external_order_id ||
    order.fulfilled_by ||
    exists(db, 'channel_orders WHERE order_id = ?', order.id) ||
    exists(db, 'integration_order_origins WHERE order_id = ?', order.id)
  )
    return 'came from an online or external channel';

  const bills = db.prepare('SELECT * FROM bills WHERE order_id = ?').all(order.id) as Row[];
  for (const bill of bills) {
    if (bill.split_group_id) return 'has a split bill';
    if (
      bill.payment_status !== 'unpaid' ||
      Number(bill.paid_amount) > 0 ||
      bill.paid_at ||
      bill.payment_details
    )
      return 'has a payment or refund';
    if (bill.printed_at || bill.archived_at) return 'has a printed or closed bill';
    if (Number(bill.discount_amount) > 0 || Number(bill.discount_value) > 0 || bill.coupon_code)
      return 'has a discount';
    const used = [
      'refunds',
      'loyalty_ledger',
      'print_logs',
      'whatsapp_messages',
      'payment_transaction_refs',
      'payment_idempotency',
    ].some((table) => exists(db, `${table} WHERE bill_id = ?`, bill.id));
    if (used) return 'has a bill that was already used';
  }
  return null;
}

function activeOrders(db: Db, tableId: string): Row[] {
  return db
    .prepare(`SELECT * FROM orders WHERE table_id = ? AND ${ACTIVE} ORDER BY created_at DESC`)
    .all(tableId) as Row[];
}

function findTargetTable(db: Db, tableId: string): Row {
  const table = db.prepare('SELECT * FROM tables WHERE id = ?').get(tableId) as Row | undefined;
  if (!table) throw refuse(404, 'Target table not found');
  if (!table.is_active) throw refuse(400, 'Target table is not active');
  const held = exists(db, 'held_orders WHERE table_id = ?', tableId);
  if (held || table.status === 'held') throw refuse(409, 'Target table has a held order');
  if (table.status === 'reserved') throw refuse(409, 'Target table is reserved');
  return table;
}

type Selection = { item: Row; quantity: number };

function selectLines(db: Db, orderId: number, requested: unknown): Selection[] {
  if (!Array.isArray(requested) || requested.length === 0 || requested.length > MAX_LINES)
    throw refuse(400, `Choose between 1 and ${MAX_LINES} items to move`);
  const seen = new Set<number>();
  return requested.map((entry) => {
    const id = Number(entry?.item_id);
    if (!Number.isSafeInteger(id) || id <= 0 || seen.has(id))
      throw refuse(400, 'Each item_id must be a different item of this order');
    seen.add(id);
    const item = db
      .prepare('SELECT * FROM order_items WHERE id = ? AND order_id = ?')
      .get(id, orderId) as Row | undefined;
    if (!item) throw refuse(404, 'Item not found in this order', 'TRANSFER_STALE_ITEMS');
    if (isTerminalItemStatus(item.status))
      throw refuse(409, `${item.product_name} can no longer be moved`, 'TRANSFER_STALE_ITEMS');

    // A repeated request sees the smaller quantity left behind and moves nothing.
    if (entry.expected_quantity !== undefined && entry.expected_quantity !== item.quantity)
      throw refuse(409, `${item.product_name} has changed`, 'TRANSFER_STALE_ITEMS');

    const quantity = entry.quantity === undefined ? item.quantity : entry.quantity;
    if (typeof quantity !== 'number' || !(quantity > 0) || quantity > item.quantity)
      throw refuse(400, `Invalid quantity for ${item.product_name}`, 'TRANSFER_STALE_ITEMS');
    if (quantity < item.quantity) {
      const product = db.prepare('SELECT * FROM products WHERE id = ?').get(item.product_id) as
        | Row
        | undefined;
      validateProductQuantity(product ?? { name: item.product_name }, quantity);
    }
    return { item, quantity };
  });
}

/** Waived and chosen optional charges follow the party to its new order. */
function carriedCharges(source: Row): string | null {
  let entries: Row[];
  try {
    entries = JSON.parse(source.charges_breakdown || '[]');
  } catch {
    return null;
  }
  const definitions = new Map(getChargeDefinitions().map((entry) => [entry.id, entry]));
  const carried = entries.filter((charge) => {
    const definition = definitions.get(charge.id);
    return (
      definition?.is_active &&
      definition.order_types.includes('dine_in') &&
      (charge.waived || !definition.is_default_active)
    );
  });
  return carried.length ? JSON.stringify(carried) : null;
}

function createTargetOrder(db: Db, source: Row, tableId: string): Row {
  const categories = getConfiguredChargeTaxCategories(getSettingValue('country') || '');
  const timestamp = now();
  const result = db
    .prepare(`
      INSERT INTO orders (order_number, table_id, user_id, type, status, cooking_started_at,
        ready_at, served_at, packaging_tax_category_id, delivery_tax_category_id,
        service_charge_tax_category_id, charges_breakdown, checkout_stage, dispatch_policy,
        release_status, created_at, updated_at)
      VALUES (?, ?, ?, 'dine_in', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'released', ?, ?)
    `)
    .run(
      generateOrderNumber(),
      tableId,
      source.user_id,
      source.status,
      source.cooking_started_at,
      source.ready_at,
      source.served_at,
      categories.packaging?.categoryId || null,
      categories.delivery?.categoryId || null,
      categories.service_charge?.categoryId || null,
      carriedCharges(source),
      source.checkout_stage,
      source.dispatch_policy,
      timestamp,
      timestamp,
    );
  return db.prepare('SELECT * FROM orders WHERE id = ?').get(result.lastInsertRowid) as Row;
}

/** Recalculates an order and its open bill from its lines. `emptied` drops the order's charges. */
function retotal(db: Db, orderId: number, emptied = false): void {
  const order = db.prepare('SELECT * FROM orders WHERE id = ?').get(orderId) as Row;
  const country = getSettingValue('country') || '';
  const tenantInfo = {
    country,
    business_type: getSettingValue('business_type') || 'restaurant',
    state_code: getSettingValue('state_code') || '',
    currency: getTenantCurrency(),
    taxes_enabled: getSettingValue('taxes_enabled') === 'true',
  };
  const customer = order.customer_id
    ? (db.prepare('SELECT * FROM customers WHERE id = ?').get(order.customer_id) as Row)
    : null;
  const totals = calculateOrderTotals(db, orderId);
  const engine = resolveEngineCharges(order, totals.subtotal, 0);
  const dropped = emptied && engine;
  const { taxRollup, total, roundOff } = recomputeOrderTotals({
    tenantInfo,
    chargeContext: order,
    customer,
    totals,
    discountAmount: 0,
    taxScaling: 'when-discounted',
    appliedCharges: dropped ? [] : (engine?.appliedCharges ?? null),
    chargeColumnOverrides: dropped
      ? {
          ...(engine.ownsServiceChargeColumn ? { service_charge: 0 } : {}),
          ...(engine.ownsPackagingChargeColumn ? { packaging_charge: 0 } : {}),
        }
      : engine?.chargeColumnOverrides,
  });
  const serviceCharge =
    emptied && engine?.ownsServiceChargeColumn
      ? 0
      : (engine?.columns.service_charge ?? (order.service_charge || 0));
  const packagingCharge =
    emptied && engine?.ownsPackagingChargeColumn
      ? 0
      : (engine?.columns.packaging_charge ?? (order.packaging_charge || 0));
  const chargesBreakdown = dropped
    ? '[]'
    : engine
      ? engine.chargesJson
      : (order.charges_breakdown ?? null);
  const values = {
    subtotal: totals.subtotal,
    taxAmount: taxRollup.taxAmount,
    taxBreakdown: JSON.stringify(taxRollup.breakdowns),
    taxSnapshot: taxRollup.snapshotJson,
    discountAmount: 0,
    deliveryCharge: order.delivery_charge || 0,
    packagingCharge,
    serviceCharge,
    chargesBreakdown,
    total,
  };
  db.prepare(`
    UPDATE orders SET subtotal = ?, tax_amount = ?, tax_breakdown = ?, tax_snapshot = ?, total = ?,
      service_charge = ?, packaging_charge = ?, charges_breakdown = ?, round_off = ?, updated_at = ?
    WHERE id = ?
  `).run(
    values.subtotal,
    values.taxAmount,
    values.taxBreakdown,
    values.taxSnapshot,
    total,
    serviceCharge,
    packagingCharge,
    chargesBreakdown,
    roundOff,
    now(),
    orderId,
  );
  syncUnpaidBillsForOrder(db, orderId, values, country);
}

/** Points missed kitchen tickets at the order their items are on now. */
function moveKotFailures(
  db: Db,
  sourceOrderId: number,
  targetOrderId: number,
  movedIds: Map<number, number>,
): void {
  const rows = db
    .prepare('SELECT * FROM kot_print_failures WHERE order_id = ?')
    .all(sourceOrderId) as Row[];
  for (const row of rows) {
    const ids = JSON.parse(row.item_ids) as number[];
    const toTarget = ids.flatMap((id) => (movedIds.has(id) ? [movedIds.get(id)!] : []));
    if (toTarget.length === 0) continue;
    // A split line keeps its id on the source; a whole move takes the id with it.
    const left = ids.filter((id) => movedIds.get(id) !== id);
    if (left.length === 0) db.prepare('DELETE FROM kot_print_failures WHERE id = ?').run(row.id);
    else
      db.prepare('UPDATE kot_print_failures SET item_ids = ? WHERE id = ?').run(
        JSON.stringify(left),
        row.id,
      );
    db.prepare(
      `INSERT INTO kot_print_failures
         (order_id, station_id, station_name, item_ids, not_sent, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
    ).run(
      targetOrderId,
      row.station_id,
      row.station_name,
      JSON.stringify(toTarget),
      row.not_sent,
      row.created_at,
    );
  }
}

/** A flat item discount is stored per line, so a split line needs its share recorded. */
function shareItemDiscount(
  db: Db,
  args: { item: Row; newId: number; targetOrderId: number; actorUserId: string },
): void {
  const { item, newId, targetOrderId, actorUserId } = args;
  const details = getAppliedItemDiscountDetails(db, item.id);
  if (!details) return;
  const lines = [
    { orderId: targetOrderId, itemId: newId },
    { orderId: item.order_id, itemId: item.id },
  ];
  for (const line of lines) {
    const share = db
      .prepare('SELECT discount_amount FROM order_items WHERE id = ?')
      .get(line.itemId) as { discount_amount: number };
    recordOrderAudit(db, {
      orderId: line.orderId,
      orderItemId: line.itemId,
      actorUserId,
      action: 'item_discount_applied',
      details:
        details.discount_type === 'amount'
          ? { ...details, discount_value: share.discount_amount }
          : details,
    });
  }
}

export interface TransferItemsInput {
  sourceTableId: string;
  targetTableId: unknown;
  orderId: unknown;
  items: unknown;
  actorUserId: string;
}

/** Moves lines, or part of their quantity, to another dine-in table. Call in a transaction. */
export function transferItems(db: Db, input: TransferItemsInput) {
  const { sourceTableId, targetTableId, orderId, actorUserId } = input;
  if (typeof targetTableId !== 'string' || !targetTableId)
    throw refuse(400, 'target_table_id is required');
  if (targetTableId === sourceTableId) throw refuse(400, 'Items are already on this table');
  const sourceTable = db.prepare('SELECT * FROM tables WHERE id = ?').get(sourceTableId) as
    | Row
    | undefined;
  if (!sourceTable) throw refuse(404, 'Source table not found');
  const targetTable = findTargetTable(db, targetTableId);

  const source = activeOrders(db, sourceTableId).find(
    (order) => orderId === undefined || orderId === null || String(order.id) === String(orderId),
  );
  if (!source) throw refuse(404, 'Active order not found on source table', 'TRANSFER_STALE_ITEMS');
  const targets = activeOrders(db, targetTableId);
  if (targets.length > 1)
    throw refuse(409, 'Target table has more than one open order', 'TRANSFER_ORDER_LOCKED');
  for (const order of [source, ...targets]) {
    const reason = lockReason(db, order);
    if (reason) throw locked(order, reason);
  }

  const selection = selectLines(db, source.id, input.items);
  const wholeIds = new Set(
    selection.filter((line) => line.quantity === line.item.quantity).map((line) => line.item.id),
  );
  const emptied = (
    db.prepare('SELECT id, status FROM order_items WHERE order_id = ?').all(source.id) as Row[]
  ).every((item) => isTerminalItemStatus(item.status) || wholeIds.has(item.id));
  if (emptied) {
    if (!targets.length)
      throw refuse(
        409,
        'Every item would move. Use Move order to move the whole order to an empty table.',
        'TRANSFER_USE_MOVE_ORDER',
      );
    const engine = resolveEngineCharges(source, 0, 0);
    if (
      Number(source.delivery_charge) > 0 ||
      (Number(source.service_charge) > 0 && !engine?.ownsServiceChargeColumn) ||
      (Number(source.packaging_charge) > 0 && !engine?.ownsPackagingChargeColumn)
    )
      throw locked(source, 'has a manual charge that would be lost');
  }

  const isNewOrder = targets.length === 0;
  const target = targets[0] ?? createTargetOrder(db, source, targetTableId);
  const decimals = getCurrencyFractionDigits(getTenantCurrency());
  const movedIds = new Map<number, number>();
  const moved = selection.map(({ item, quantity }) => {
    let newId = item.id as number;
    if (wholeIds.has(item.id)) {
      db.prepare('UPDATE order_items SET order_id = ? WHERE id = ?').run(target.id, item.id);
    } else {
      newId = splitOrderItem(db, item, quantity, target.id, decimals);
      shareItemDiscount(db, { item, newId, targetOrderId: target.id, actorUserId });
    }
    movedIds.set(item.id, newId);
    // The latest audit row is the line's edit version, so stale edits of either part are refused.
    const lines = [{ orderId: target.id, itemId: newId }];
    if (newId !== item.id) lines.push({ orderId: source.id, itemId: item.id });
    for (const line of lines)
      recordOrderAudit(db, {
        orderId: line.orderId,
        orderItemId: line.itemId,
        actorUserId,
        action: 'item_moved',
        details: { from_order_id: source.id, to_order_id: target.id, quantity },
      });
    return { item_id: item.id, new_item_id: newId, product_name: item.product_name, quantity };
  });
  moveKotFailures(db, source.id, target.id, movedIds);

  retotal(db, source.id, emptied);
  retotal(db, target.id);

  // Retotalling rounds tax per order and stamps the line; a move is not an edit of it.
  const stamp = db.prepare('UPDATE order_items SET updated_at = ? WHERE id = ?');
  for (const { item } of selection) {
    stamp.run(item.updated_at, item.id);
    stamp.run(item.updated_at, movedIds.get(item.id));
  }

  const timestamp = now();
  if (emptied) {
    const reason = 'All items moved to another table';
    db.prepare(
      "UPDATE orders SET status = 'cancelled', cancelled_at = ?, cancellation_reason = ?, updated_at = ? WHERE id = ?",
    ).run(timestamp, reason, timestamp, source.id);
    releaseTableIfUnoccupied(db, sourceTableId, timestamp);
    recordOrderAudit(db, {
      orderId: source.id,
      actorUserId,
      action: 'status_changed',
      details: { from: source.status, to: 'cancelled', reason },
    });
  } else {
    reconcileActiveOrderStatusFromItems(db, source.id, actorUserId);
  }
  db.prepare("UPDATE tables SET status = 'occupied', updated_at = ? WHERE id = ?").run(
    timestamp,
    targetTableId,
  );
  recordOrderAudit(db, {
    orderId: target.id,
    actorUserId,
    action: 'items_added',
    details: { item_ids: [...movedIds.values()], from_order_id: source.id },
  });
  reconcileActiveOrderStatusFromItems(db, target.id, actorUserId);

  if (isNewOrder) {
    const created = db.prepare('SELECT * FROM orders WHERE id = ?').get(target.id) as Row;
    const data = {
      order_number: created.order_number,
      type: created.type,
      table_id: targetTableId,
      release_status: created.release_status,
      item_count: moved.length,
    };
    recordAudit({
      action: 'order.created',
      entityId: Number(created.id),
      entityName: created.order_number,
      amount: created.total,
      details: data,
      eventData: data,
    });
  }
  recordAudit({
    action: 'table.items_moved',
    entityId: targetTableId,
    entityName: targetTable.number,
    details: {
      items: moved,
      from_table: sourceTable.number,
      to_table: targetTable.number,
      from_order_id: source.id,
      from_order_number: source.order_number,
      to_order_id: target.id,
      to_order_number: target.order_number,
    },
    eventData: { source_table_id: sourceTableId, order_id: target.id },
  });

  return { sourceOrderId: source.id as number, targetOrderId: target.id as number, emptied };
}
