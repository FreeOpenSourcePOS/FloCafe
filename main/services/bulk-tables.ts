/** Creates and edits many tables in one transaction each. The dry run and the write share one plan. */
import { randomUUID } from 'crypto';
import type Database from 'better-sqlite3';
import {
  BULK_TABLES_MAX,
  TABLE_SEPARATORS,
  type BulkTableOutcome,
  type BulkTablesPlan,
  type BulkTableUpdateResult,
  type TableSeparator,
} from '../../shared/bulk-tables';
import {
  placeTables,
  shapeFor,
  tablesWithoutRoom,
  type PlacedTable,
  type TableShape,
} from '../../shared/table-layout';
import { getDatabase, now, withTxn } from '../db';
import { recordAudit } from './audit-log';
import {
  normalizeOptionalTableLabel,
  normalizeTableCapacity,
  normalizeTableShape,
} from './table-fields';
import { countOpenTableOrders } from './table-use';

const MAX_NUMBER = 99_999;
const MAX_PREFIX = 20;
const MAX_FLOOR = 100;

export class BulkTablesError extends Error {
  constructor(
    readonly code: 'BULK_TABLES_INVALID' | 'BULK_TABLES_EMPTY' | 'BULK_TABLES_CHANGED',
    message: string,
    readonly statusCode = 400,
    readonly plan?: BulkTablesPlan,
  ) {
    super(message);
  }
}

function invalid(message: string): never {
  throw new BulkTablesError('BULK_TABLES_INVALID', message);
}

function wholeNumber(value: unknown, field: string): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > MAX_NUMBER) {
    invalid(`${field} must be a whole number from 0 to ${MAX_NUMBER}`);
  }
  return value as number;
}

function floorLabel(value: unknown): string | null {
  const floor = normalizeOptionalTableLabel(value);
  if (floor === undefined || (floor && floor.length > MAX_FLOOR)) invalid('floor is not valid');
  return floor as string | null;
}

function capacityOf(value: unknown): number {
  return normalizeTableCapacity(value) ?? invalid('Capacity must be a positive whole number');
}

function shapeOf(value: unknown): TableShape | null {
  const shape = normalizeTableShape(value);
  return shape === undefined ? invalid('shape is not valid') : shape;
}

function parseCreate(body: Record<string, unknown>) {
  const prefix = body.prefix === undefined || body.prefix === null ? '' : body.prefix;
  if (typeof prefix !== 'string' || prefix.trim().length > MAX_PREFIX)
    invalid('prefix is not valid');
  const separator = body.separator ?? 'none';
  if (typeof separator !== 'string' || !Object.hasOwn(TABLE_SEPARATORS, separator)) {
    invalid('separator must be none, hyphen or space');
  }
  const start = wholeNumber(body.start, 'start');
  const end = wholeNumber(body.end, 'end');
  if (end < start) invalid('end must not be before start');
  if (end - start + 1 > BULK_TABLES_MAX) invalid(`At most ${BULK_TABLES_MAX} tables at a time`);
  const exclude = body.exclude ?? [];
  if (!Array.isArray(exclude)) invalid('exclude must be a list of numbers');
  return {
    prefix: (prefix as string).trim(),
    separator: TABLE_SEPARATORS[separator as TableSeparator],
    start,
    end,
    exclude: new Set((exclude as unknown[]).map((value) => wholeNumber(value, 'exclude'))),
    floor: floorLabel(body.floor),
    capacity: body.capacity === undefined ? 4 : capacityOf(body.capacity),
    shape: shapeOf(body.shape),
  };
}

function placedOnFloor(
  db: Database.Database,
  floor: string,
  without: ReadonlySet<string> = new Set(),
): PlacedTable[] {
  const rows = db
    .prepare(
      `SELECT id, position_x AS x, position_y AS y, capacity, shape FROM tables
       WHERE TRIM(floor) = ? AND position_x IS NOT NULL AND position_y IS NOT NULL`,
    )
    .all(floor) as (PlacedTable & { id: string })[];
  return rows.filter((row) => !without.has(row.id));
}

function planCreate(db: Database.Database, input: ReturnType<typeof parseCreate>) {
  const lookup = db.prepare('SELECT is_active FROM tables WHERE number = ?');
  const joiner = input.prefix ? input.separator : '';
  const tables: BulkTablesPlan['tables'] = [];
  for (let value = input.start; value <= input.end; value += 1) {
    const number = `${input.prefix}${joiner}${value}`;
    const existing = lookup.get(number) as { is_active: number } | undefined;
    let outcome: BulkTableOutcome = 'create';
    if (input.exclude.has(value)) outcome = 'excluded';
    else if (existing) outcome = existing.is_active === 0 ? 'exists_inactive' : 'exists';
    tables.push({ number, outcome });
  }
  const names = tables.filter((row) => row.outcome === 'create').map((row) => row.number);
  // Without an area there is no plan to place them on.
  const positions = input.floor
    ? placeTables(
        placedOnFloor(db, input.floor),
        names.map(() => ({ capacity: input.capacity, shape: input.shape })),
      )
    : names.map(() => null);
  const unplaced = input.floor ? positions.filter((position) => !position).length : 0;
  return { plan: { tables, unplaced }, names, positions };
}

export function previewBulkTables(body: Record<string, unknown>): BulkTablesPlan {
  return planCreate(getDatabase(), parseCreate(body)).plan;
}

export function createBulkTables(body: Record<string, unknown>): BulkTablesPlan {
  const input = parseCreate(body);
  const expected = body.expected;
  if (expected !== undefined && !Array.isArray(expected))
    invalid('expected must be a list of names');
  const db = getDatabase();
  return withTxn(() => {
    const { plan, names, positions } = planCreate(db, input);
    if (expected && JSON.stringify(expected) !== JSON.stringify(names)) {
      throw new BulkTablesError(
        'BULK_TABLES_CHANGED',
        'The tables changed since the preview',
        409,
        plan,
      );
    }
    if (names.length === 0) {
      throw new BulkTablesError('BULK_TABLES_EMPTY', 'There is no new table to create', 400, plan);
    }
    const insert = db.prepare(
      `INSERT INTO tables (id, number, capacity, floor, shape, position_x, position_y, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    const time = now();
    const ids = names.map((name, index) => {
      const id = `tbl-${randomUUID()}`;
      const at = positions[index];
      const { capacity, floor, shape } = input;
      insert.run(id, name, capacity, floor, shape, at?.x ?? null, at?.y ?? null, time, time);
      return id;
    });
    recordAudit({
      action: 'table.created',
      entityName: names.length === 1 ? names[0] : `${names[0]} – ${names[names.length - 1]}`,
      details: {
        table_count: names.length,
        tables: names,
        capacity: input.capacity,
        floor: input.floor,
        shape: input.shape,
      },
      eventData: { table_ids: ids },
    });
    return plan;
  });
}

type UpdateRow = {
  id: string;
  number: string;
  capacity: number;
  floor: string | null;
  shape: TableShape | null;
  position_x: number | null;
  position_y: number | null;
};

/**
 * A table that changes area joins the grid of the new one, and one that outgrew its place finds
 * another. Without room it loses its position and waits in the floor plan's tray.
 */
function replaceOnPlan(db: Database.Database, before: UpdateRow[], after: UpdateRow[]): void {
  const byFloor = new Map<string, { moving: UpdateRow[]; resized: UpdateRow[] }>();
  after.forEach((row, index) => {
    const old = before[index];
    const moves = row.floor !== old.floor;
    if (moves) row.position_x = row.position_y = null;
    const floor = row.floor?.trim();
    if (!floor) return;
    const size = shapeFor(row.capacity, 1, row.shape);
    const oldSize = shapeFor(old.capacity, 1, old.shape);
    const resized = size.w !== oldSize.w || size.h !== oldSize.h;
    if (!moves && (!resized || row.position_x === null || row.position_y === null)) return;
    const entry = byFloor.get(floor) ?? { moving: [], resized: [] };
    byFloor.set(floor, entry);
    (moves ? entry.moving : entry.resized).push(row);
  });
  for (const [floor, { moving, resized }] of byFloor) {
    const edited = new Set([...moving, ...resized].map((row) => row.id));
    const others = placedOnFloor(db, floor, edited);
    const sized = resized.map((row) => ({
      row,
      x: row.position_x!,
      y: row.position_y!,
      capacity: row.capacity,
      shape: row.shape,
    }));
    const crowded = tablesWithoutRoom(others, sized);
    const kept = sized.filter((entry) => !crowded.includes(entry));
    const seeking = [...crowded.map((entry) => entry.row), ...moving];
    const places = placeTables([...others, ...kept], seeking);
    seeking.forEach((row, index) => {
      row.position_x = places[index]?.x ?? null;
      row.position_y = places[index]?.y ?? null;
    });
  }
}

/** Changes area, capacity or shape of many tables, leaving out those in use. */
export function updateBulkTables(body: Record<string, unknown>): BulkTableUpdateResult {
  const { ids } = body;
  if (
    !Array.isArray(ids) ||
    ids.length === 0 ||
    ids.length > BULK_TABLES_MAX ||
    ids.some((id) => typeof id !== 'string' || !id)
  ) {
    invalid(`ids must list 1 to ${BULK_TABLES_MAX} tables`);
  }
  const floor = body.floor === undefined ? undefined : floorLabel(body.floor);
  const capacity = body.capacity === undefined ? undefined : capacityOf(body.capacity);
  const shape = body.shape === undefined ? undefined : shapeOf(body.shape);
  if (floor === undefined && capacity === undefined && shape === undefined) {
    invalid('Choose a floor, capacity or shape to change');
  }

  const db = getDatabase();
  return withTxn(() => {
    const find = db.prepare('SELECT * FROM tables WHERE id = ?');
    const heldOrder = db.prepare('SELECT 1 FROM held_orders WHERE table_id = ? LIMIT 1');
    const skipped: BulkTableUpdateResult['skipped'] = [];
    const rows: UpdateRow[] = [];
    for (const id of new Set(ids as string[])) {
      const row = find.get(id) as UpdateRow | undefined;
      const reason = !row
        ? 'not_found'
        : countOpenTableOrders(db, id) > 0
          ? 'open_order'
          : heldOrder.get(id)
            ? 'held_order'
            : null;
      if (reason) skipped.push({ id, name: row?.number ?? null, reason });
      else rows.push(row!);
    }

    const next = rows.map((row) => ({
      ...row,
      floor: floor === undefined ? row.floor : floor,
      capacity: capacity ?? row.capacity,
      shape: shape === undefined ? row.shape : shape,
    }));
    replaceOnPlan(db, rows, next);

    const update = db.prepare(
      `UPDATE tables SET floor = ?, capacity = ?, shape = ?, position_x = ?, position_y = ?,
       updated_at = ? WHERE id = ?`,
    );
    const time = now();
    for (const row of next) {
      update.run(row.floor, row.capacity, row.shape, row.position_x, row.position_y, time, row.id);
    }
    if (next.length > 0) {
      recordAudit({
        action: 'table.updated',
        entityName: next.length === 1 ? next[0].number : undefined,
        details: {
          table_count: next.length,
          tables: next.map((row) => row.number),
          floor,
          capacity,
          shape,
        },
        eventData: { table_ids: next.map((row) => row.id) },
      });
    }
    return { updated: next.length, skipped };
  });
}
