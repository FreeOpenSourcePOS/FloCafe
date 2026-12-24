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
  assertRequiredFields(getDriveThroughConfig(db), input);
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

/** Kitchen view: lane, call-out name, car and, only when the owner shows plates, the plate. */
function kdsDriveThrough(row: Record<string, string | null>, showPlate: boolean) {
  return {
    lane: row.lane,
    call_out_name: row.call_out_name,
    vehicle:
      [row.vehicle_colour, row.vehicle_make, row.vehicle_model].filter(Boolean).join(' ') || null,
    plate: row.vehicle_plate && showPlate ? row.vehicle_plate : null,
    arrived_at: row.arrived_at,
  };
}

/** One read for every drive-through order on the board. */
export function dtKds(db: Db, orders: Array<{ id: number; type?: string }>) {
  const ids = orders.filter((order) => order.type === 'drive_through').map((order) => order.id);
  const rows = ids.length
    ? (db
        .prepare(
          'SELECT * FROM order_drive_through WHERE order_id IN (SELECT value FROM json_each(?))',
        )
        .all(JSON.stringify(ids)) as Array<Record<string, string | null>>)
    : [];
  const showPlate = rows.length > 0 && plateVisible(db);
  const byOrder = new Map(
    rows.map((row) => [Number(row.order_id), kdsDriveThrough(row, showPlate)]),
  );
  return (orderId: number) => ({ drive_through: byOrder.get(orderId) ?? null });
}

export const REQUIRABLE_FIELDS = [
  'call_out_name',
  'lane',
  'vehicle_colour',
  'vehicle_make',
  'vehicle_plate',
] as const;
export type RequirableField = (typeof REQUIRABLE_FIELDS)[number];

export interface DriveThroughConfig {
  enabled: boolean;
  show_plate: boolean;
  print_plate: boolean;
  /** Fields the cashier must fill; empty by default. */
  required_fields: RequirableField[];
  /** Minutes a car may wait before the lane screen flags it; 0 turns the alert off. */
  alert_minutes: number;
}

const MAX_ALERT_MINUTES = 240;
const FLAG_KEYS = ['enabled', 'show_plate', 'print_plate'] as const;

const CONFIG_KEY = 'drive_through_config';
const CONFIG_DEFAULTS: DriveThroughConfig = {
  enabled: false,
  show_plate: false,
  print_plate: false,
  required_fields: [],
  alert_minutes: 5,
};

function isAlertMinutes(value: unknown): value is number {
  return (
    Number.isInteger(value) && (value as number) >= 0 && (value as number) <= MAX_ALERT_MINUTES
  );
}

/** A plate can only be required while the lane asks for it; either make or model satisfies `vehicle_make`. */
function assertRequiredFields(config: DriveThroughConfig, input: DriveThroughInput): void {
  for (const field of config.required_fields) {
    if (field === 'vehicle_plate' && !config.show_plate) continue;
    if (input[field] || (field === 'vehicle_make' && input.vehicle_model)) continue;
    throw new DriveThroughError(
      400,
      `Drive-through ${field.replaceAll('_', ' ')} is required`,
      'drive_through_field_required',
    );
  }
}

export function getDriveThroughConfig(db: Db): DriveThroughConfig {
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(CONFIG_KEY) as
    | { value: string }
    | undefined;
  try {
    const parsed = row ? JSON.parse(row.value) : {};
    return {
      enabled: parsed.enabled === true,
      // Showing the plate everywhere implies asking for it at the lane.
      show_plate: parsed.show_plate === true || parsed.print_plate === true,
      print_plate: parsed.print_plate === true,
      required_fields: REQUIRABLE_FIELDS.filter((f) => parsed.required_fields?.includes(f)),
      alert_minutes: isAlertMinutes(parsed.alert_minutes)
        ? parsed.alert_minutes
        : CONFIG_DEFAULTS.alert_minutes,
    };
  } catch {
    return { ...CONFIG_DEFAULTS, required_fields: [] };
  }
}

/** Accepts the three switches, the required-field list and the alert minutes; anything else is a 400. */
export function saveDriveThroughConfig(db: Db, body: unknown): DriveThroughConfig {
  const input = body && typeof body === 'object' ? (body as Record<string, unknown>) : {};
  const current = getDriveThroughConfig(db);
  const next = { ...current };
  for (const key of FLAG_KEYS) {
    if (key in input) {
      if (typeof input[key] !== 'boolean')
        throw new DriveThroughError(400, `${key} must be true or false`, 'config_invalid');
      next[key] = input[key] as boolean;
    }
  }
  // A plate that is asked for is shown unless the owner opts out, and showing it needs asking for it.
  if (input.print_plate === true) next.show_plate = true;
  else if (input.show_plate === false) next.print_plate = false;
  else if (next.show_plate && !current.show_plate && input.print_plate === undefined)
    next.print_plate = true;
  if ('required_fields' in input) {
    const list = input.required_fields;
    if (!Array.isArray(list) || list.some((f) => !REQUIRABLE_FIELDS.includes(f)))
      throw new DriveThroughError(400, 'required_fields is invalid', 'config_invalid');
    next.required_fields = REQUIRABLE_FIELDS.filter((f) => list.includes(f));
  }
  if ('alert_minutes' in input) {
    if (!isAlertMinutes(input.alert_minutes))
      throw new DriveThroughError(
        400,
        `alert_minutes must be a whole number from 0 to ${MAX_ALERT_MINUTES}`,
        'config_invalid',
      );
    next.alert_minutes = input.alert_minutes;
  }
  db.prepare(
    `INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
  ).run(CONFIG_KEY, JSON.stringify(next), now());
  return next;
}

function plateVisible(db: Db): boolean {
  return getDriveThroughConfig(db).print_plate;
}

function carOf(row: Record<string, string | null>): string {
  return [row.vehicle_colour, row.vehicle_make, row.vehicle_model].filter(Boolean).join(' ');
}

/** "Lane 2 - Blue Toyota". */
function laneAndCarLine(row: Record<string, string | null>, laneLabel: string): string {
  return [row.lane ? `${laneLabel} ${row.lane}` : '', carOf(row)].filter(Boolean).join(' - ');
}

/** "Car number: MH12AB1234", empty unless the owner shows plates. */
function plateLine(db: Db, row: Record<string, string | null>, plateLabel: string): string {
  return plateVisible(db) && row.vehicle_plate ? `${plateLabel}: ${row.vehicle_plate}` : '';
}

/** The lane and car line, then the labelled plate line, for a printed bill. */
export function driveThroughBillLines(
  db: Db,
  orderId: number,
  laneLabel: string,
  plateLabel: string,
): string[] {
  const row = getOrderDriveThrough(db, orderId) as Record<string, string | null> | null;
  if (!row) return [];
  return [laneAndCarLine(row, laneLabel), plateLine(db, row, plateLabel)].filter(Boolean);
}

/** Snapshot for the lane screen and order chips: the plate is replaced by what may be shown. */
export function driveThroughSnapshot(db: Db, row: Record<string, unknown>) {
  const { vehicle_plate, ...safe } = row;
  return { ...safe, print_plate: getDriveThroughConfig(db).print_plate ? vehicle_plate : null };
}

/** Cars not yet handed off, oldest first. Paid (completed) orders stay until the car leaves. */
export function driveThroughQueue(db: Db) {
  const rows = db
    .prepare(
      `SELECT o.id AS order_id, o.order_number, o.status, d.lane, d.call_out_name,
              d.vehicle_colour, d.vehicle_make, d.vehicle_model, d.vehicle_plate, d.arrived_at,
              CAST(MAX(0, (julianday('now') - julianday(COALESCE(d.arrived_at, o.created_at))) * 86400) AS INTEGER)
                AS waiting_seconds
       FROM order_drive_through d JOIN orders o ON o.id = d.order_id
       WHERE d.handed_off_at IS NULL AND o.status != 'cancelled'
         AND julianday(o.created_at) >= julianday('now', '-12 hours')
       ORDER BY o.created_at, o.id`,
    )
    .all() as (Record<string, string | null> & { order_id: number; waiting_seconds: number })[];
  const config = getDriveThroughConfig(db);
  return {
    alert_minutes: config.alert_minutes,
    cars: rows.map(({ vehicle_colour, vehicle_make, vehicle_model, vehicle_plate, ...car }) => ({
      ...car,
      vehicle: carOf({ vehicle_colour, vehicle_make, vehicle_model }) || null,
      plate: config.print_plate ? vehicle_plate : null,
    })),
  };
}

/**
 * Extra ticket fields for a drive-through order: the call-out name stands in for a missing customer,
 * and the lane and car line plus a labelled plate line (when the owner shows plates) join the order note.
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
  plateLabel: string,
): Record<string, string> {
  if (order?.type !== 'drive_through' || typeof order.id !== 'number') return {};
  const row = getOrderDriveThrough(db, order.id) as Record<string, string | null> | null;
  if (!row) return {};
  const lines = [laneAndCarLine(row, laneLabel), plateLine(db, row, plateLabel)].filter(Boolean);
  const fields: Record<string, string> = {};
  if (lines.length) {
    fields.special_instructions = [order.special_instructions?.trim(), ...lines]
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
