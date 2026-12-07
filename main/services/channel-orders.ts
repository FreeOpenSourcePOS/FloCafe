/** Staff accept external orders through the same order handlers as the POS. */
import { autoPrintReleasedOrderKot } from '../routes/printers';
import { randomUUID } from 'node:crypto';
import type { Request } from 'express';
import { app } from 'electron';
import {
  CHANNEL_ACCEPTANCE_MODES,
  CHANNEL_LIMITS,
  CHANNEL_ORDER_TYPES,
  isChannelRejectReason,
  type ChannelAcceptanceMode,
  type ChannelOrder,
  type ChannelOrderEdit,
  type ChannelOrderItem,
  type ChannelOrderLine,
  type ChannelOrderSettings,
  type ChannelOrderStatus,
  type ChannelOrderSubmission,
  type ChannelOrderSummary,
  type ChannelOrderType,
} from '../../shared/channel-orders';
import {
  getDatabase,
  getSettingValue,
  now,
  upsertSettings,
  withDatabaseRequest,
  withTxn,
} from '../db';
import { isDemoMode } from '../demo/runtime';
import { orderRoutes, resolveItemAddons } from '../routes/orders';
import { recordAudit } from './audit-log';
import { hasPermission } from './authorization';
import { runAsChannel } from './change-context';
import { IntegrationError } from './integrations/errors';
import { objectInput, optionalText, textInput } from './integrations/input';
import { expectSuccess, invokeRoute, routeHandler } from './integrations/invoke';
import { accountableUserId } from './integrations/keys';
import { getTenantCurrency } from './refund';
import {
  closeHostedPaymentFor,
  flagInvalidatedPaidAttempt,
  flagUnsettledPayment,
  paidAttemptId,
  paidQuoteStillHolds,
  reconcileOnlinePayments,
  refundOnlinePayment,
  requestRefund,
  retryPendingRefunds,
  settleAcceptedOnlinePayment,
  TOTAL_MISMATCH,
} from './online-payments/lifecycle';
import {
  closeManualPaymentFor,
  extendManualPaymentOnAccept,
  manualPaymentSummary,
  sweepManualPayments,
} from './online-payments/manual';

export class ChannelOrderError extends Error {
  constructor(
    public readonly statusCode: number,
    public readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'ChannelOrderError';
  }
}

const MODE_SETTING = 'channel_acceptance_mode';
const TYPES_SETTING = 'channel_auto_accept_types';
const EXPIRY_SETTING = 'channel_expiry_minutes';
const PAUSED_SETTING = 'channel_ordering_paused';
const SEQUENCE_SETTING = 'channel_order_seq';
const SWEEP_MS = 30_000;
const RECONCILE_EVERY_TICKS = 10;
const APPENDABLE_STATUSES = ['pending', 'preparing', 'ready', 'served'];

type Row = Record<string, any>;

// ── Settings ────────────────────────────────────────────────────────────────

export function readChannelSettings(): ChannelOrderSettings {
  const mode = getSettingValue(MODE_SETTING);
  let types: ChannelOrderType[] = [];
  try {
    const parsed = JSON.parse(getSettingValue(TYPES_SETTING) || '[]');
    types = CHANNEL_ORDER_TYPES.filter((type) => Array.isArray(parsed) && parsed.includes(type));
  } catch {
    types = [];
  }
  const minutes = Number(getSettingValue(EXPIRY_SETTING));
  const { min, max, default: fallback } = CHANNEL_LIMITS.expiryMinutes;
  return {
    acceptance_mode: (CHANNEL_ACCEPTANCE_MODES as readonly unknown[]).includes(mode)
      ? (mode as ChannelAcceptanceMode)
      : 'cashier',
    auto_accept_types: types,
    expiry_minutes:
      Number.isInteger(minutes) && minutes >= min && minutes <= max ? minutes : fallback,
    paused: getSettingValue(PAUSED_SETTING) === '1',
  };
}

const settingsListeners = new Set<() => void>();

/** Calls `listener` after the owner changes how online orders are taken or paused. */
export function onChannelSettingsChanged(listener: () => void): () => void {
  settingsListeners.add(listener);
  return () => settingsListeners.delete(listener);
}

/** Tells the connector that how the ordering page behaves has changed. */
export function notifyChannelSettingsChanged(): void {
  for (const listener of settingsListeners) listener();
}

export function updateChannelSettings(
  input: Partial<Record<keyof ChannelOrderSettings, unknown>>,
): ChannelOrderSettings {
  const { min, max } = CHANNEL_LIMITS.expiryMinutes;
  if (
    input.acceptance_mode !== undefined &&
    !(CHANNEL_ACCEPTANCE_MODES as readonly unknown[]).includes(input.acceptance_mode)
  ) {
    throw new ChannelOrderError(400, 'invalid_settings', 'acceptance_mode is not valid');
  }
  if (
    input.auto_accept_types !== undefined &&
    (!Array.isArray(input.auto_accept_types) ||
      !input.auto_accept_types.every((type) =>
        (CHANNEL_ORDER_TYPES as readonly unknown[]).includes(type),
      ))
  ) {
    throw new ChannelOrderError(400, 'invalid_settings', 'auto_accept_types is not valid');
  }
  if (
    input.expiry_minutes !== undefined &&
    (!Number.isInteger(input.expiry_minutes) ||
      (input.expiry_minutes as number) < min ||
      (input.expiry_minutes as number) > max)
  ) {
    throw new ChannelOrderError(400, 'invalid_settings', `expiry_minutes must be ${min} to ${max}`);
  }
  if (input.paused !== undefined && typeof input.paused !== 'boolean') {
    throw new ChannelOrderError(400, 'invalid_settings', 'paused must be a boolean');
  }
  const updated = withTxn(() => {
    const before = readChannelSettings();
    upsertSettings({
      ...(input.acceptance_mode === undefined
        ? {}
        : { [MODE_SETTING]: String(input.acceptance_mode) }),
      ...(input.auto_accept_types === undefined
        ? {}
        : { [TYPES_SETTING]: JSON.stringify([...new Set(input.auto_accept_types as string[])]) }),
      ...(input.expiry_minutes === undefined
        ? {}
        : { [EXPIRY_SETTING]: String(input.expiry_minutes) }),
      ...(input.paused === undefined ? {} : { [PAUSED_SETTING]: input.paused ? '1' : '0' }),
    });
    const after = readChannelSettings();
    recordAudit({ action: 'channel_order_settings.updated', before, after });
    return after;
  });
  notifyChannelSettingsChanged();
  return updated;
}

export function simulateAvailable(): boolean {
  return isDemoMode() || !app.isPackaged;
}

export function channelSummary(): ChannelOrderSummary {
  return {
    pending: (
      getDatabase()
        .prepare(`SELECT COUNT(*) AS n FROM channel_orders WHERE status = 'pending_review'`)
        .get() as { n: number }
    ).n,
    assists: (
      getDatabase()
        .prepare('SELECT COUNT(*) AS n FROM table_assists WHERE resolved_at IS NULL')
        .get() as { n: number }
    ).n,
    paused: readChannelSettings().paused,
    payments_attention: (
      getDatabase()
        .prepare(`SELECT COUNT(*) AS n FROM channel_orders WHERE payment_state = 'needs_attention'`)
        .get() as { n: number }
    ).n,
    simulate_available: simulateAvailable(),
  };
}

// ── Reading ─────────────────────────────────────────────────────────────────

function lines(items: ChannelOrderItem[]): ChannelOrderLine[] {
  const db = getDatabase();
  const product = db.prepare('SELECT name FROM products WHERE id = ?');
  const variant = db.prepare('SELECT name FROM product_variants WHERE id = ?');
  const addon = db.prepare('SELECT name FROM addons WHERE id = ?');
  return items.map((item) => ({
    ...item,
    name: (product.get(item.product_id) as { name: string } | undefined)?.name ?? item.product_id,
    variant_name: item.variant_id
      ? ((variant.get(item.variant_id) as { name: string } | undefined)?.name ?? null)
      : null,
    addons: (item.addons ?? []).map((entry) => ({
      id: entry.id,
      name: (addon.get(entry.id) as { name: string } | undefined)?.name ?? entry.id,
      quantity: entry.quantity ?? 1,
    })),
  }));
}

function model(row: Row): ChannelOrder {
  const db = getDatabase();
  const table = row.table_id
    ? (db.prepare('SELECT number FROM tables WHERE id = ?').get(row.table_id) as
        | { number: string }
        | undefined)
    : undefined;
  const order = row.order_id
    ? (db.prepare('SELECT order_number FROM orders WHERE id = ?').get(row.order_id) as
        | { order_number: string }
        | undefined)
    : undefined;
  const utc = (value: string | null) => (value ? `${value.replace(' ', 'T')}Z` : null);
  return {
    id: row.id,
    gateway_order_id: row.gateway_order_id,
    source: row.source,
    order_type: row.order_type,
    table_id: row.table_id,
    table_label: table?.number ?? null,
    display_number: row.display_number,
    customer_name: row.customer_name,
    customer_phone: row.customer_phone,
    note: row.note,
    items: lines(JSON.parse(row.payload_json) as ChannelOrderItem[]),
    estimated_subtotal: Number(row.estimated_subtotal),
    currency: row.currency,
    status: row.status,
    reason: row.reason,
    last_error: row.last_error ?? null,
    payment_state: row.payment_state,
    manual_payment: manualPaymentSummary(row.id),
    order_id: row.order_id,
    order_number: order?.order_number ?? null,
    edited: row.edited === 1,
    received_at: utc(row.received_at)!,
    expires_at: utc(row.expires_at)!,
    decided_at: utc(row.decided_at),
    decided_by: row.decided_by,
  };
}

function load(id: string): Row {
  const row = getDatabase().prepare('SELECT * FROM channel_orders WHERE id = ?').get(id) as
    | Row
    | undefined;
  if (!row) throw new ChannelOrderError(404, 'not_found', 'Order not found');
  return row;
}

export function getChannelOrder(id: string): ChannelOrder {
  return model(load(id));
}

export function listChannelOrders(status?: unknown): ChannelOrder[] {
  const wanted: ChannelOrderStatus[] =
    status === 'pending_review' ? ['pending_review'] : ['accepted', 'rejected', 'expired'];
  return (
    getDatabase()
      .prepare(
        `SELECT * FROM channel_orders WHERE status IN (${wanted.map(() => '?').join(', ')})
         ORDER BY received_at DESC, rowid DESC LIMIT 100`,
      )
      .all(...wanted) as Row[]
  ).map(model);
}

// ── Receiving ───────────────────────────────────────────────────────────────

const SOURCE_PREFIX: Readonly<Record<string, string>> = { qr: 'Q', api: 'A', simulator: 'S' };

function displayNumber(source: string): string {
  const next = Number(getSettingValue(SEQUENCE_SETTING) || 0) + 1;
  upsertSettings({ [SEQUENCE_SETTING]: String(next) });
  const prefix =
    SOURCE_PREFIX[source] ??
    (source.startsWith('api:') ? 'A' : source.startsWith('orderflow:') ? 'O' : 'X');
  return `${prefix}-${String(next).padStart(4, '0')}`;
}

function parseOrderItemShapes(value: unknown): ChannelOrderItem[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > CHANNEL_LIMITS.items) {
    throw new ChannelOrderError(
      400,
      'invalid_items',
      `items must hold 1 to ${CHANNEL_LIMITS.items} lines`,
    );
  }
  return value.map((entry, index) => {
    try {
      const item = objectInput(
        entry,
        ['product_id', 'variant_id', 'quantity', 'special_instructions', 'addons'],
        `items[${index}]`,
      );
      const productId = textInput(item.product_id, 'product_id', 100);
      const quantity = item.quantity;
      if (
        typeof quantity !== 'number' ||
        !Number.isInteger(quantity) ||
        quantity < 1 ||
        quantity > CHANNEL_LIMITS.quantity
      ) {
        throw new ChannelOrderError(
          400,
          'invalid_items',
          'quantity must be a whole number of 1 to 99',
        );
      }
      const variantId = optionalText(item.variant_id, 'variant_id', 100) ?? null;
      const rawAddons = item.addons ?? [];
      if (!Array.isArray(rawAddons) || rawAddons.length > CHANNEL_LIMITS.addonsPerItem) {
        throw new ChannelOrderError(400, 'invalid_items', 'addons is not valid');
      }
      const addons = rawAddons.map((raw) => {
        const addon = objectInput(raw, ['id', 'quantity'], 'addon');
        const addonQuantity = addon.quantity ?? 1;
        if (
          !Number.isInteger(addonQuantity) ||
          (addonQuantity as number) < 1 ||
          (addonQuantity as number) > 99
        ) {
          throw new ChannelOrderError(400, 'invalid_items', 'addon quantity is not valid');
        }
        return { id: textInput(addon.id, 'addon id', 100), quantity: addonQuantity as number };
      });
      return {
        product_id: productId,
        variant_id: variantId,
        quantity,
        special_instructions:
          optionalText(item.special_instructions, 'special_instructions', CHANNEL_LIMITS.text) ??
          null,
        addons,
      };
    } catch (error) {
      if (error instanceof IntegrationError) {
        throw new ChannelOrderError(error.statusCode, 'invalid_items', error.message);
      }
      throw error;
    }
  });
}

function validateOrderItems(items: ChannelOrderItem[]): void {
  const db = getDatabase();
  const product = db.prepare(
    'SELECT 1 FROM products WHERE id = ? AND deleted_at IS NULL AND is_active = 1',
  );
  const variant = db.prepare(
    'SELECT 1 FROM product_variants WHERE id = ? AND product_id = ? AND is_active = 1',
  );
  for (const item of items) {
    if (!product.get(item.product_id)) {
      throw new ChannelOrderError(409, 'product_unavailable', 'A product is not available');
    }
    if (item.variant_id && !variant.get(item.variant_id, item.product_id)) {
      throw new ChannelOrderError(409, 'product_unavailable', 'A variant is not available');
    }
    try {
      resolveItemAddons(db, item.product_id, item.addons ?? [], item.quantity, {
        deferStockDeduction: true,
      });
    } catch (error) {
      const message =
        error instanceof Error ? error.message : 'An add-on is not available for this product';
      if (message.includes('is not available') || message.includes('was not found')) {
        throw new ChannelOrderError(
          409,
          'addon_unavailable',
          'An add-on is not available for this product',
        );
      }
      throw new ChannelOrderError(400, 'invalid_items', message);
    }
  }
}

export function parseOrderItems(value: unknown): ChannelOrderItem[] {
  const items = parseOrderItemShapes(value);
  validateOrderItems(items);
  return items;
}

function estimate(items: ChannelOrderItem[]): number {
  const db = getDatabase();
  const product = db.prepare('SELECT price FROM products WHERE id = ?');
  const variant = db.prepare('SELECT price FROM product_variants WHERE id = ?');
  const addon = db.prepare('SELECT price FROM addons WHERE id = ?');
  let total = 0;
  for (const item of items) {
    const unit = Number(
      (
        (item.variant_id ? variant.get(item.variant_id) : product.get(item.product_id)) as
          | { price: number }
          | undefined
      )?.price ?? 0,
    );
    const extras = (item.addons ?? []).reduce(
      (sum, entry) =>
        sum +
        Number((addon.get(entry.id) as { price: number } | undefined)?.price ?? 0) *
          (entry.quantity ?? 1),
      0,
    );
    total += (unit + extras) * item.quantity;
  }
  return Math.round(total * 100) / 100;
}

function parseSubmission(input: unknown): ChannelOrderSubmission {
  let body;
  try {
    body = objectInput(input, [
      'gateway_order_id',
      'source',
      'order_type',
      'table_id',
      'customer',
      'note',
      'items',
      'payment_intent',
      'manual_method_id',
    ]);
  } catch (error) {
    if (error instanceof IntegrationError)
      throw new ChannelOrderError(400, error.code, error.message);
    throw error;
  }
  try {
    const type = body.order_type;
    if (!(CHANNEL_ORDER_TYPES as readonly unknown[]).includes(type)) {
      throw new ChannelOrderError(400, 'invalid_order_type', 'order_type is not valid');
    }
    const source = textInput(body.source, 'source', CHANNEL_LIMITS.sourceId);
    if (!/^[a-z0-9][a-z0-9:_-]*$/.test(source)) {
      throw new ChannelOrderError(400, 'invalid_source', 'source is not valid');
    }
    const customer =
      body.customer === undefined || body.customer === null
        ? null
        : objectInput(body.customer, ['name', 'phone'], 'customer');
    return {
      gateway_order_id: textInput(
        body.gateway_order_id,
        'gateway_order_id',
        CHANNEL_LIMITS.gatewayOrderId,
      ),
      source,
      order_type: type as ChannelOrderType,
      table_id: optionalText(body.table_id, 'table_id', 100) ?? null,
      customer: customer
        ? {
            name: optionalText(customer.name, 'customer.name', CHANNEL_LIMITS.name) ?? null,
            phone: optionalText(customer.phone, 'customer.phone', CHANNEL_LIMITS.phone) ?? null,
          }
        : null,
      note: optionalText(body.note, 'note', CHANNEL_LIMITS.text) ?? null,
      items: parseOrderItemShapes(body.items),
      payment_intent:
        body.payment_intent === undefined || body.payment_intent === 'pay_later'
          ? 'pay_later'
          : body.payment_intent === 'pay_now'
            ? 'pay_now'
            : (() => {
                throw new ChannelOrderError(
                  400,
                  'invalid_payment_intent',
                  'payment_intent is not valid',
                );
              })(),
      ...(body.manual_method_id === undefined
        ? {}
        : { manual_method_id: textInput(body.manual_method_id, 'manual_method_id', 64) }),
    };
  } catch (error) {
    if (error instanceof IntegrationError)
      throw new ChannelOrderError(400, error.code, error.message);
    throw error;
  }
}

/**
 * Takes an order into the inbox. The same `(source, gateway_order_id)` returns
 * the order already held, so a resent submission never makes a second one.
 */
export async function receiveChannelOrder(
  input: unknown,
  options: {
    viaGateway?: boolean;
    checkNewOrder?: (submission: ChannelOrderSubmission) => void;
  } = {},
): Promise<{ order: ChannelOrder; duplicate: boolean }> {
  const submission = parseSubmission(input);
  const db = getDatabase();
  const existing = db
    .prepare('SELECT * FROM channel_orders WHERE source = ? AND gateway_order_id = ?')
    .get(submission.source, submission.gateway_order_id) as Row | undefined;
  if (existing) {
    return { order: model(existing), duplicate: true };
  }

  options.checkNewOrder?.(submission);
  validateOrderItems(submission.items);

  const settings = readChannelSettings();
  if (settings.paused) {
    throw new ChannelOrderError(409, 'ordering_paused', 'Ordering is paused');
  }
  if (submission.order_type === 'dine_in') {
    const table = submission.table_id
      ? db.prepare('SELECT 1 FROM tables WHERE id = ? AND is_active = 1').get(submission.table_id)
      : null;
    if (!table) throw new ChannelOrderError(409, 'table_unavailable', 'The table is not available');
  } else if (submission.table_id) {
    throw new ChannelOrderError(400, 'invalid_table', 'Only a dine-in order names a table');
  }

  const id = randomUUID();
  const received = withTxn(() => {
    const pending = (where: string, ...args: unknown[]) =>
      (
        db
          .prepare(
            `SELECT COUNT(*) AS n FROM channel_orders WHERE status = 'pending_review' ${where}`,
          )
          .get(...args) as { n: number }
      ).n;
    if (pending('') >= CHANNEL_LIMITS.pendingTotal) {
      throw new ChannelOrderError(429, 'inbox_full', 'There are too many orders waiting');
    }
    if (
      submission.table_id &&
      pending('AND table_id = ?', submission.table_id) >= CHANNEL_LIMITS.pendingPerTable
    ) {
      throw new ChannelOrderError(429, 'table_busy', 'This table has too many orders waiting');
    }
    const display = displayNumber(submission.source);
    const expires = new Date(Date.now() + settings.expiry_minutes * 60_000)
      .toISOString()
      .slice(0, 19)
      .replace('T', ' ');
    db.prepare(
      `INSERT INTO channel_orders
         (id, gateway_order_id, source, order_type, table_id, display_number, customer_name,
          customer_phone, note, payload_json, estimated_subtotal, currency, received_at, expires_at,
          via_gateway, payment_state)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      id,
      submission.gateway_order_id,
      submission.source,
      submission.order_type,
      submission.table_id ?? null,
      display,
      submission.customer?.name ?? null,
      submission.customer?.phone ?? null,
      submission.note ?? null,
      JSON.stringify(submission.items),
      estimate(submission.items),
      getTenantCurrency(),
      now(),
      expires,
      options.viaGateway ? 1 : 0,
      submission.payment_intent === 'pay_now' ? 'pay_now_pending' : 'pay_later',
    );
    const eventData = {
      source: submission.source,
      order_type: submission.order_type,
      table_id: submission.table_id ?? null,
      display_number: display,
    };
    recordAudit({
      action: 'channel_order.received',
      entityId: id,
      entityName: display,
      details: { ...eventData, item_count: submission.items.length },
      eventData,
    });
    return load(id);
  });

  const automatic =
    submission.payment_intent !== 'pay_now' &&
    settings.acceptance_mode === 'auto' &&
    settings.auto_accept_types.includes(submission.order_type);
  if (automatic) {
    try {
      await acceptChannelOrder(id, { userId: null });
    } catch (error) {
      // The order stays in the inbox for staff, with the reason it was not taken.
      const message = error instanceof Error ? error.message : 'Automatic acceptance failed';
      db.prepare('UPDATE channel_orders SET last_error = ? WHERE id = ?').run(
        message.slice(0, 300),
        id,
      );
    }
    return { order: getChannelOrder(id), duplicate: false };
  }
  return { order: model(received), duplicate: false };
}

// ── Deciding ────────────────────────────────────────────────────────────────

const accepting = new Set<string>();

export function isChannelOrderDecisionInProgress(id: string): boolean {
  return accepting.has(id);
}

function applyEdits(items: ChannelOrderItem[], edits: ChannelOrderEdit[]): ChannelOrderItem[] {
  const next = items.map((item) => ({ ...item }));
  const removed = new Set<number>();
  for (const edit of edits) {
    if (
      !edit ||
      typeof edit !== 'object' ||
      Array.isArray(edit) ||
      !Number.isInteger(edit.index) ||
      edit.index < 0 ||
      edit.index >= next.length
    ) {
      throw new ChannelOrderError(400, 'invalid_edit', 'An edit names a line that does not exist');
    }
    if (edit.remove === true) {
      removed.add(edit.index);
    } else if (edit.quantity !== undefined) {
      if (
        !Number.isInteger(edit.quantity) ||
        edit.quantity < 1 ||
        edit.quantity > CHANNEL_LIMITS.quantity
      ) {
        throw new ChannelOrderError(
          400,
          'invalid_edit',
          'quantity must be a whole number of 1 to 99',
        );
      }
      next.splice(edit.index, 1, { ...next[edit.index], quantity: edit.quantity });
    }
  }
  const kept = next.filter((_, index) => !removed.has(index));
  if (kept.length === 0) {
    throw new ChannelOrderError(400, 'invalid_edit', 'An accepted order needs at least one line');
  }
  return kept;
}

function maxNoteLength(settingKey: string, fallback: number): number {
  const rawLimit = Number.parseInt(getSettingValue(settingKey) || '', 10);
  return Number.isFinite(rawLimit) && rawLimit > 0 ? rawLimit : fallback;
}

function routeItems(items: ChannelOrderItem[]) {
  const itemNoteLimit = maxNoteLength('max_item_notes_length', 100);
  return items.map((item) => ({
    product_id: item.product_id,
    variant_id: item.variant_id ?? undefined,
    quantity: item.quantity,
    special_instructions: item.special_instructions
      ? item.special_instructions.slice(0, itemNoteLimit)
      : undefined,
    addons: (item.addons ?? []).map((addon) => ({ id: addon.id, quantity: addon.quantity ?? 1 })),
  }));
}

/** An unpaid order still being served on the table, which the new items join. */
function openOrderOnTable(tableId: string): number | null {
  const row = getDatabase()
    .prepare(
      `SELECT o.id FROM orders o
       WHERE o.table_id = ? AND o.type = 'dine_in' AND o.status IN (${APPENDABLE_STATUSES.map(() => '?').join(', ')})
         AND o.release_status = 'released' AND COALESCE(o.dispatch_policy, 'immediate') = 'immediate'
         AND NOT EXISTS (
           SELECT 1 FROM bills b
           WHERE b.order_id = o.id
             AND (b.payment_status != 'unpaid' OR b.split_group_id IS NOT NULL)
         )
       ORDER BY o.id DESC LIMIT 1`,
    )
    .get(tableId, ...APPENDABLE_STATUSES) as { id: number } | undefined;
  return row?.id ?? null;
}

function composeNote(row: Row): string | undefined {
  const parts = [row.customer_name ? `${row.customer_name}` : null, row.note].filter(Boolean);
  const text = parts.join(' - ');
  if (!text) return undefined;
  const maxLength = Math.min(CHANNEL_LIMITS.text, maxNoteLength('max_order_notes_length', 200));
  return text.slice(0, maxLength);
}

function mergeOrderNote(orderId: number, incoming: string | undefined): string | undefined {
  if (!incoming) return undefined;
  const maxLength = maxNoteLength('max_order_notes_length', 200);
  const clampedIncoming = incoming.trim().slice(0, maxLength).trim();
  if (!clampedIncoming) return undefined;
  const existing = (
    getDatabase().prepare('SELECT special_instructions FROM orders WHERE id = ?').get(orderId) as
      | { special_instructions: string | null }
      | undefined
  )?.special_instructions?.trim();
  if (!existing) return clampedIncoming;
  const existingLines = existing
    .split(/\r?\n/)
    .map((line) => line.trim())
    .join('\n');
  const incomingLines = clampedIncoming
    .split(/\r?\n/)
    .map((line) => line.trim())
    .join('\n');
  if (`\n${existingLines}\n`.includes(`\n${incomingLines}\n`)) return undefined;
  const combined = `${existing}\n${clampedIncoming}`;
  if (combined.length <= maxLength) return combined;
  if (existing.length >= maxLength) return undefined;
  const remaining = maxLength - existing.length - 1;
  return remaining > 0 ? `${existing}\n${clampedIncoming.slice(0, remaining)}` : undefined;
}

/**
 * Turns an inbox order into a real order. A `pay_later` dine-in order for a table with an
 * open, unpaid, unsplit order is added to that order; anything else is a new order.
 * `userId` is the accepting staff member, or null for an automatic acceptance.
 */
export async function acceptChannelOrder(
  id: string,
  actor: { userId: string | null; request?: Request },
  edits: ChannelOrderEdit[] = [],
): Promise<ChannelOrder> {
  const row = load(id);
  if (row.status !== 'pending_review') {
    throw new ChannelOrderError(409, 'not_pending', 'This order was already decided');
  }
  if (row.expires_at <= now()) {
    expireChannelOrder(row.id);
    throw new ChannelOrderError(409, 'expired', 'This order has expired');
  }
  if (accepting.has(id)) {
    throw new ChannelOrderError(409, 'in_progress', 'This order is being accepted');
  }
  accepting.add(id);
  try {
    if (row.payment_state === 'paid' && edits.length > 0) {
      throw new ChannelOrderError(409, 'paid_order_locked', 'A paid order cannot be edited');
    }
    const expectedPaidAttemptId = row.payment_state === 'paid' ? paidAttemptId(id) : null;
    if (row.payment_state === 'paid' && !expectedPaidAttemptId) {
      throw new ChannelOrderError(
        409,
        'payment_not_open',
        'No verified online payment is available to settle this order',
      );
    }
    const original = JSON.parse(row.payload_json) as ChannelOrderItem[];
    const items = edits.length > 0 ? applyEdits(original, edits) : original;
    const invoker = actor.userId ?? accountableUserId(null);
    if (!invoker)
      throw new ChannelOrderError(409, 'no_owner', 'There is no active owner to act for');
    if (actor.userId && !hasPermission(actor.userId, 'orders.create')) {
      throw new ChannelOrderError(403, 'permission_denied', 'You may not create orders');
    }
    if (row.payment_state === 'paid' && !(await paidQuoteStillHolds(id))) {
      throw new ChannelOrderError(
        409,
        'paid_total_changed',
        'The price changed since this order was paid; reject it to refund the customer',
      );
    }
    if (expectedPaidAttemptId && paidAttemptId(id) !== expectedPaidAttemptId) {
      throw new ChannelOrderError(
        409,
        'payment_not_open',
        'No verified online payment is available to settle this order',
      );
    }
    const request = actor.request ?? ({ ip: '', socket: {} } as unknown as Request);
    const key = {
      'Idempotency-Key': `channel-${id}`,
      ...(row.payment_state === 'paid' ? { 'X-Flo-Channel-Prepaid': '1' } : {}),
    };
    const marketplace = row.source.startsWith('orderflow:')
      ? row.source.slice('orderflow:'.length)
      : null;

    const appendTo =
      row.order_type === 'dine_in' && row.table_id && row.payment_state === 'pay_later'
        ? openOrderOnTable(row.table_id)
        : null;
    let addedIds: Set<number> | undefined;
    let orderId: number;
    if (appendTo !== null) {
      const mergedNote = mergeOrderNote(appendTo, composeNote(row));
      const result = await invokeRoute(routeHandler(orderRoutes, 'post', '/:id/items'), request, {
        method: 'post',
        path: `/${appendTo}/items`,
        params: { id: String(appendTo) },
        body: {
          items: routeItems(items),
          ...(mergedNote !== undefined ? { special_instructions: mergedNote } : {}),
        },
        headers: key,
        userId: invoker,
      });
      addedIds = new Set(expectSuccess(result, 'order_refused').added_item_ids);
      orderId = appendTo;
    } else {
      const result = await invokeRoute(routeHandler(orderRoutes, 'post', '/'), request, {
        method: 'post',
        path: '/',
        body: {
          type: row.order_type,
          items: routeItems(items),
          table_id: row.table_id ?? undefined,
          special_instructions: composeNote(row),
          external_order_id: row.display_number,
          ...(marketplace ? { online_platform: marketplace } : {}),
          ...(row.payment_state === 'paid'
            ? { dispatch_policy: 'on_payment', checkout_stage: 'awaiting_payment' }
            : {}),
        },
        headers: key,
        userId: invoker,
      });
      orderId = Number(expectSuccess(result, 'order_refused').order.id);
      // Nobody on staff took an automatic order; the audit log names the channel.
      if (actor.userId === null) {
        getDatabase().prepare('UPDATE orders SET user_id = NULL WHERE id = ?').run(orderId);
      }
    }

    // A bill that no longer matches the paid amount is flagged for staff; the order still links.
    const settled = await settleAcceptedOnlinePayment(
      id,
      orderId,
      request,
      actor.userId,
      expectedPaidAttemptId,
    ).catch((error) => {
      if (error instanceof Error && error.message === TOTAL_MISMATCH) return true;
      throw error;
    });

    const accepted = withTxn(() => {
      const edited = edits.length > 0;
      const subtotal = edited ? estimate(items) : Number(row.estimated_subtotal);
      const updated = getDatabase()
        .prepare(
          `UPDATE channel_orders SET status = 'accepted', order_id = ?, payload_json = ?,
             estimated_subtotal = ?, edited = ?, last_error = NULL, decided_at = ?, decided_by = ?
           WHERE id = ? AND status = 'pending_review'`,
        )
        .run(orderId, JSON.stringify(items), subtotal, edited ? 1 : 0, now(), actor.userId, id);
      if (updated.changes !== 1) {
        throw new ChannelOrderError(409, 'not_pending', 'This order was already decided');
      }
      if (!settled) flagUnsettledPayment(id, expectedPaidAttemptId);
      else if (expectedPaidAttemptId) flagInvalidatedPaidAttempt(id, expectedPaidAttemptId);
      extendManualPaymentOnAccept(id);
      const data = {
        source: row.source,
        order_id: String(orderId),
        display_number: row.display_number,
        appended: appendTo !== null,
      };
      if (edited) {
        recordAudit({
          action: 'channel_order.edited',
          entityId: id,
          entityName: row.display_number,
          details: { lines_before: original.length, lines_after: items.length },
        });
      }
      recordAudit({
        action: 'channel_order.accepted',
        entityId: id,
        entityName: row.display_number,
        details: data,
        eventData: data,
      });
      return model(load(id));
    });
    await autoPrintReleasedOrderKot(getDatabase(), orderId, addedIds);
    return accepted;
  } finally {
    accepting.delete(id);
  }
}

export async function rejectChannelOrder(
  id: string,
  userId: string,
  input: { reason?: unknown; note?: unknown },
): Promise<ChannelOrder> {
  if (!isChannelRejectReason(input.reason)) {
    throw new ChannelOrderError(400, 'invalid_reason', 'Choose a reason');
  }
  if (accepting.has(id)) {
    throw new ChannelOrderError(409, 'in_progress', 'This order is being accepted');
  }
  accepting.add(id);
  try {
    const note =
      typeof input.note === 'string' && input.note.trim() ? input.note.trim().slice(0, 200) : null;
    const pending = load(id);
    if (pending.status !== 'pending_review') {
      throw new ChannelOrderError(409, 'not_pending', 'This order was already decided');
    }
    withTxn(() => {
      const row = load(id);
      if (row.status !== 'pending_review') {
        throw new ChannelOrderError(409, 'not_pending', 'This order was already decided');
      }
      requestRefund(id, 'order_rejected');
      closeManualPaymentFor(id);
      closeHostedPaymentFor(id);
      getDatabase()
        .prepare(
          `UPDATE channel_orders SET status = 'rejected', reason = ?, reason_note = ?,
             decided_at = ?, decided_by = ? WHERE id = ?`,
        )
        .run(input.reason, note, now(), userId, id);
      const data = { source: row.source, display_number: row.display_number, reason: input.reason };
      recordAudit({
        action: 'channel_order.rejected',
        entityId: id,
        entityName: row.display_number,
        details: data,
        eventData: data,
      });
    });
    await refundOnlinePayment(id);
    return model(load(id));
  } finally {
    accepting.delete(id);
  }
}

export function expireChannelOrder(id: string): void {
  if (accepting.has(id)) return;
  const refundRecorded = withTxn(() => {
    const row = getDatabase().prepare('SELECT * FROM channel_orders WHERE id = ?').get(id) as
      | Row
      | undefined;
    if (!row || row.status !== 'pending_review') return false;
    getDatabase()
      .prepare(`UPDATE channel_orders SET status = 'expired', decided_at = ? WHERE id = ?`)
      .run(now(), id);
    closeManualPaymentFor(id);
    closeHostedPaymentFor(id);
    const refund = requestRefund(id, 'order_expired');
    const data = { source: row.source, display_number: row.display_number };
    recordAudit({
      action: 'channel_order.expired',
      entityId: id,
      entityName: row.display_number,
      details: data,
      eventData: data,
    });
    return refund !== null;
  });
  if (refundRecorded) void retryPendingRefunds().catch(() => undefined);
}

/** Expires unattended orders and erases the contact details of old decisions. */
export function sweepChannelOrders(): number {
  const db = getDatabase();
  const due = db
    .prepare(
      `SELECT id, source FROM channel_orders WHERE status = 'pending_review' AND expires_at <= ?`,
    )
    .all(now()) as { id: string; source: string }[];
  for (const entry of due)
    runAsChannel(entry.source, 'Order inbox', () => expireChannelOrder(entry.id));
  sweepManualPayments();
  db.prepare(
    `UPDATE channel_orders SET customer_name = NULL, customer_phone = NULL
     WHERE status != 'pending_review' AND (customer_name IS NOT NULL OR customer_phone IS NOT NULL)
       AND decided_at < datetime('now', ?)`,
  ).run(`-${CHANNEL_LIMITS.contactRetentionDays} days`);
  // A customer's request for the waiter that nobody answered in a day is closed.
  db.prepare(
    `UPDATE table_assists SET resolved_at = ?, resolved_by = NULL
     WHERE resolved_at IS NULL AND requested_at < datetime('now', '-1 day')`,
  ).run(now());
  db.prepare(`DELETE FROM table_assists WHERE resolved_at < datetime('now', '-7 days')`).run();
  return due.length;
}

let sweepTimer: NodeJS.Timeout | null = null;

export function startChannelOrderSweep(): void {
  if (sweepTimer) return;
  let ticks = 0;
  const reconcile = () =>
    void withDatabaseRequest(() => reconcileOnlinePayments()).catch((error) => {
      if (!String(error?.message).includes('shutting down')) {
        console.warn('[OnlinePayments] Reconciliation failed:', error);
      }
    });
  reconcile();
  sweepTimer = setInterval(() => {
    void withDatabaseRequest(() => sweepChannelOrders()).catch((error) => {
      if (!String(error?.message).includes('shutting down')) {
        console.warn('[ChannelOrders] Sweep failed:', error);
      }
    });
    ticks += 1;
    if (ticks % RECONCILE_EVERY_TICKS === 0) reconcile();
  }, SWEEP_MS);
  sweepTimer.unref?.();
}

export function stopChannelOrderSweep(): void {
  if (sweepTimer) clearInterval(sweepTimer);
  sweepTimer = null;
}

// ── Simulation ──────────────────────────────────────────────────────────────

/** A made-up customer order, for practising the inbox with no network. */
export async function simulateChannelOrder(
  type: ChannelOrderType = 'dine_in',
): Promise<ChannelOrder> {
  if (!simulateAvailable()) {
    throw new ChannelOrderError(404, 'not_found', 'Simulated orders exist only in Demo mode');
  }
  const db = getDatabase();
  const products = db
    .prepare(
      `SELECT p.id, (SELECT v.id FROM product_variants v WHERE v.product_id = p.id AND v.is_active = 1
                      ORDER BY v.sort_order LIMIT 1) AS variant_id
       FROM products p
       WHERE p.deleted_at IS NULL AND p.is_active = 1 AND p.price > 0
         AND NOT EXISTS (SELECT 1 FROM addon_group_product g WHERE g.product_id = p.id)
         AND NOT EXISTS (SELECT 1 FROM category_addon_groups c WHERE c.category_id = p.category_id)
       ORDER BY random() LIMIT 3`,
    )
    .all() as { id: string; variant_id: string | null }[];
  if (products.length === 0) {
    throw new ChannelOrderError(409, 'no_products', 'Add a product to the menu first');
  }
  const table =
    type === 'dine_in'
      ? (db.prepare('SELECT id FROM tables WHERE is_active = 1 ORDER BY random() LIMIT 1').get() as
          | { id: string }
          | undefined)
      : undefined;
  if (type === 'dine_in' && !table) {
    throw new ChannelOrderError(409, 'table_unavailable', 'Add a table first');
  }
  return runAsChannel('simulator', 'Simulated customer', async () => {
    const { order } = await receiveChannelOrder({
      gateway_order_id: `sim-${randomUUID()}`,
      source: 'simulator',
      order_type: type,
      table_id: table?.id ?? null,
      customer: type === 'dine_in' ? null : { name: 'Test customer', phone: null },
      note: 'Simulated order',
      items: products.map((product, index) => ({
        product_id: product.id,
        variant_id: product.variant_id,
        quantity: index + 1,
      })),
    });
    return order;
  });
}
