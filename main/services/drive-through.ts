import { randomUUID } from 'node:crypto';
import { getDatabase, now } from '../db';

export { ON_PAYMENT_ORDER_TYPES, isOrderType } from '../../shared/order-types';

type Db = ReturnType<typeof getDatabase>;

export class DriveThroughError extends Error {
  readonly statusCode: number;
  readonly code: string;
  constructor(statusCode: number, message: string, code: string) {
    super(message);
    this.statusCode = statusCode;
    this.code = code;
  }
}

const FIELD_LIMITS = {
  lane: 20,
  call_out_name: 80,
  vehicle_colour: 40,
  vehicle_make: 60,
  vehicle_model: 60,
  vehicle_plate: 20,
} as const;

export interface DriveThroughInput {
  lane: string | null;
  call_out_name: string | null;
  vehicle_colour: string | null;
  vehicle_make: string | null;
  vehicle_model: string | null;
  vehicle_plate: string | null;
  customer_vehicle_id: string | null;
}

/** Every field is optional: a lane cashier is never forced to capture a plate or a name. */
export function parseDriveThroughInput(raw: unknown): DriveThroughInput {
  const body = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const out: Record<string, string | null> = {};
  for (const [field, max] of Object.entries(FIELD_LIMITS)) {
    const value = body[field];
    if (value === undefined || value === null || value === '') {
      out[field] = null;
      continue;
    }
    if (typeof value !== 'string' && typeof value !== 'number') {
      throw new DriveThroughError(400, `${field} must be text`, 'drive_through_invalid');
    }
    const text = String(value).trim();
    if (text.length > max) {
      throw new DriveThroughError(
        400,
        `${field} is too long (max ${max})`,
        'drive_through_invalid',
      );
    }
    out[field] = text || null;
  }
  const vehicleId = body.customer_vehicle_id;
  out.customer_vehicle_id =
    typeof vehicleId === 'string' && vehicleId.trim() ? vehicleId.trim() : null;
  return out as unknown as DriveThroughInput;
}

/**
 * Stores the order's drive-through snapshot. A saved customer vehicle only fills fields the cashier
 * left empty, and later edits to the vehicle never rewrite this row.
 */
export function saveOrderDriveThrough(
  db: Db,
  orderId: number | bigint,
  type: string,
  raw: unknown,
  customerId: string | null,
): void {
  if (type !== 'drive_through') return;
  const input = parseDriveThroughInput(raw);
  if (input.customer_vehicle_id) {
    const vehicle = db
      .prepare('SELECT * FROM customer_vehicles WHERE id = ? AND (? IS NULL OR customer_id = ?)')
      .get(input.customer_vehicle_id, customerId, customerId) as
      | { plate: string | null; make: string | null; model: string | null; colour: string | null }
      | undefined;
    if (!vehicle) {
      throw new DriveThroughError(
        400,
        'customer_vehicle_id does not match this customer',
        'drive_through_vehicle_invalid',
      );
    }
    input.vehicle_plate ??= vehicle.plate;
    input.vehicle_make ??= vehicle.make;
    input.vehicle_model ??= vehicle.model;
    input.vehicle_colour ??= vehicle.colour;
  }
  db.prepare(
    `INSERT INTO order_drive_through
       (order_id, lane, call_out_name, vehicle_colour, vehicle_make, vehicle_model, vehicle_plate, customer_vehicle_id, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    orderId,
    input.lane,
    input.call_out_name,
    input.vehicle_colour,
    input.vehicle_make,
    input.vehicle_model,
    input.vehicle_plate,
    input.customer_vehicle_id,
    now(),
  );
}

export function getOrderDriveThrough(db: Db, orderId: number) {
  return (
    (db.prepare('SELECT * FROM order_drive_through WHERE order_id = ?').get(orderId) as
      | Record<string, unknown>
      | undefined) ?? null
  );
}

/** Marks the car at the window (`arrived`) or the order handed over (`handed_off`). */
export function markDriveThroughStage(
  db: Db,
  orderId: number,
  stage: 'arrived' | 'handed_off',
): Record<string, unknown> {
  const row = getOrderDriveThrough(db, orderId);
  if (!row)
    throw new DriveThroughError(404, 'Drive-through order not found', 'drive_through_not_found');
  const column = stage === 'arrived' ? 'arrived_at' : 'handed_off_at';
  if (!row[column]) {
    db.prepare(`UPDATE order_drive_through SET ${column} = ? WHERE order_id = ?`).run(
      now(),
      orderId,
    );
  }
  return getOrderDriveThrough(db, orderId) as Record<string, unknown>;
}

export interface VehicleInput {
  plate?: unknown;
  make?: unknown;
  model?: unknown;
  colour?: unknown;
  nickname?: unknown;
  is_default?: unknown;
}

function text(value: unknown, max: number, field: string): string | null {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value !== 'string')
    throw new DriveThroughError(400, `${field} must be text`, 'vehicle_invalid');
  const trimmed = value.trim();
  if (trimmed.length > max)
    throw new DriveThroughError(400, `${field} is too long (max ${max})`, 'vehicle_invalid');
  return trimmed || null;
}

export function addCustomerVehicle(db: Db, customerId: string, input: VehicleInput) {
  const customer = db
    .prepare('SELECT id, anonymized_at FROM customers WHERE id = ?')
    .get(customerId) as { id: string; anonymized_at: string | null } | undefined;
  if (!customer) throw new DriveThroughError(404, 'Customer not found', 'customer_not_found');
  if (customer.anonymized_at)
    throw new DriveThroughError(409, 'This customer was anonymized', 'customer_anonymized');
  const vehicle = {
    plate: text(input.plate, 20, 'plate')?.toUpperCase() ?? null,
    make: text(input.make, 60, 'make'),
    model: text(input.model, 60, 'model'),
    colour: text(input.colour, 40, 'colour'),
    nickname: text(input.nickname, 60, 'nickname'),
  };
  if (!Object.values(vehicle).some(Boolean)) {
    throw new DriveThroughError(
      400,
      'Add at least a plate, make, model, colour or nickname',
      'vehicle_invalid',
    );
  }
  const id = randomUUID();
  const makeDefault = input.is_default === true ? 1 : 0;
  if (makeDefault)
    db.prepare('UPDATE customer_vehicles SET is_default = 0 WHERE customer_id = ?').run(customerId);
  db.prepare(
    `INSERT INTO customer_vehicles (id, customer_id, plate, make, model, colour, nickname, is_default, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    id,
    customerId,
    vehicle.plate,
    vehicle.make,
    vehicle.model,
    vehicle.colour,
    vehicle.nickname,
    makeDefault,
    now(),
    now(),
  );
  return db.prepare('SELECT * FROM customer_vehicles WHERE id = ?').get(id);
}

export function listCustomerVehicles(db: Db, customerId: string) {
  return db
    .prepare(
      'SELECT * FROM customer_vehicles WHERE customer_id = ? ORDER BY is_default DESC, created_at',
    )
    .all(customerId);
}

export function deleteCustomerVehicle(db: Db, customerId: string, vehicleId: string): boolean {
  return (
    db
      .prepare('DELETE FROM customer_vehicles WHERE id = ? AND customer_id = ?')
      .run(vehicleId, customerId).changes > 0
  );
}

/** Finds regulars by plate (exact, case-insensitive) or by customer name or nickname (substring). */
export function lookupVehicles(db: Db, query: string) {
  const q = query.trim();
  if (q.length < 2) return [];
  const like = `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
  return db
    .prepare(
      `SELECT v.*, c.id AS customer_id, c.name AS customer_name
       FROM customer_vehicles v
       JOIN customers c ON c.id = v.customer_id AND c.is_active = 1 AND c.anonymized_at IS NULL
       WHERE v.plate = ? COLLATE NOCASE
          OR c.name LIKE ? ESCAPE '\\' OR v.nickname LIKE ? ESCAPE '\\' OR c.nickname LIKE ? ESCAPE '\\'
       ORDER BY v.is_default DESC, c.name LIMIT 20`,
    )
    .all(q, like, like, like);
}

/** Kitchen-safe view: lane, call-out name and car description. The plate is never sent to the KDS. */
function kdsDriveThrough(order: { id: number; type?: string }) {
  if (order.type !== 'drive_through') return null;
  const row = getOrderDriveThrough(getDatabase(), order.id) as Record<string, string | null> | null;
  if (!row) return null;
  return {
    lane: row.lane,
    call_out_name: row.call_out_name,
    vehicle:
      [row.vehicle_colour, row.vehicle_make, row.vehicle_model].filter(Boolean).join(' ') || null,
    arrived_at: row.arrived_at,
  };
}

export function dtKds(order: { id: number; type?: string }) {
  return { drive_through: kdsDriveThrough(order) };
}

export interface DriveThroughConfig {
  enabled: boolean;
  show_plate: boolean;
  print_plate: boolean;
}

const CONFIG_KEY = 'drive_through_config';
const CONFIG_DEFAULTS: DriveThroughConfig = {
  enabled: false,
  show_plate: false,
  print_plate: false,
};

export function getDriveThroughConfig(db: Db): DriveThroughConfig {
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(CONFIG_KEY) as
    | { value: string }
    | undefined;
  try {
    const parsed = row ? JSON.parse(row.value) : {};
    return {
      enabled: parsed.enabled === true,
      show_plate: parsed.show_plate === true,
      print_plate: parsed.print_plate === true,
    };
  } catch {
    return { ...CONFIG_DEFAULTS };
  }
}

/** Only the three booleans are accepted; anything else is a 400. */
export function saveDriveThroughConfig(db: Db, body: unknown): DriveThroughConfig {
  const input = body && typeof body === 'object' ? (body as Record<string, unknown>) : {};
  const next = { ...getDriveThroughConfig(db) };
  for (const key of Object.keys(CONFIG_DEFAULTS) as (keyof DriveThroughConfig)[]) {
    if (key in input) {
      if (typeof input[key] !== 'boolean')
        throw new DriveThroughError(400, `${key} must be true or false`, 'config_invalid');
      next[key] = input[key] as boolean;
    }
  }
  db.prepare(
    `INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
  ).run(CONFIG_KEY, JSON.stringify(next), now());
  return next;
}

/**
 * Extra ticket fields for a drive-through order: the call-out name stands in for a missing customer,
 * and one line (lane, car, plate only when the owner enabled printing it) joins the order note.
 */
export function driveThroughTicketFields(
  db: Db,
  order: {
    id?: number;
    type?: string;
    special_instructions?: string | null;
    customer?: { name?: string } | null;
    customer_name?: string | null;
  },
  laneLabel: string,
): Record<string, string> {
  if (order?.type !== 'drive_through' || typeof order.id !== 'number') return {};
  const row = getOrderDriveThrough(db, order.id) as Record<string, string | null> | null;
  if (!row) return {};
  const config = getDriveThroughConfig(db);
  const car = [row.vehicle_colour, row.vehicle_make, row.vehicle_model].filter(Boolean).join(' ');
  const line = [
    row.lane ? `${laneLabel} ${row.lane}` : '',
    car,
    config.print_plate ? (row.vehicle_plate ?? '') : '',
  ]
    .filter(Boolean)
    .join(' · ');
  const fields: Record<string, string> = {};
  if (line) {
    fields.special_instructions = [order.special_instructions?.trim(), line]
      .filter(Boolean)
      .join('\n');
  }
  if (row.call_out_name && !order.customer?.name && !order.customer_name)
    fields.customer_name = row.call_out_name;
  return fields;
}

/** Call-out name for a drive-through order, used on the bill when no customer is attached. */
export function callOutNameFor(db: Db, orderId: unknown): string {
  const row = db
    .prepare('SELECT d.call_out_name AS n FROM order_drive_through d WHERE d.order_id = ?')
    .get(orderId) as { n: string | null } | undefined;
  return row?.n ?? '';
}

/** Orders and average seconds to hand-off per lane for orders created in [from, to), plus cars still waiting. */
export function driveThroughStats(db: Db, from: string, to: string) {
  const lanes = db
    .prepare(
      `SELECT COALESCE(d.lane, '') AS lane, COUNT(*) AS orders,
              SUM(CASE WHEN d.handed_off_at IS NOT NULL THEN 1 ELSE 0 END) AS handed_off,
              AVG(CASE WHEN d.handed_off_at IS NOT NULL
                       THEN (julianday(d.handed_off_at) - julianday(o.created_at)) * 86400 END) AS avg_seconds_to_handoff
       FROM order_drive_through d JOIN orders o ON o.id = d.order_id
       WHERE o.created_at >= ? AND o.created_at < ? AND o.status != 'cancelled'
       GROUP BY COALESCE(d.lane, '')`,
    )
    .all(from, to) as {
    lane: string;
    orders: number;
    handed_off: number;
    avg_seconds_to_handoff: number | null;
  }[];
  const waiting = db
    .prepare(
      `SELECT o.id AS order_id, o.order_number, d.lane, d.arrived_at, o.created_at
       FROM order_drive_through d JOIN orders o ON o.id = d.order_id
       WHERE d.handed_off_at IS NULL AND o.status NOT IN ('cancelled', 'completed')
       ORDER BY o.created_at`,
    )
    .all();
  return { lanes, waiting };
}
