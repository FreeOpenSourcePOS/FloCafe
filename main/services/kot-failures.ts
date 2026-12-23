import type Database from 'better-sqlite3';
import { isKitchenItem } from '../../shared/order-item-status';
import type { UnprintedKitchenTicket } from '../../shared/kitchen-tickets';
import { isKotItemPending } from '../../shared/print';
import { now } from '../db';
import {
  getPrinterConfig,
  printKOTDetailed,
  type PrintFailureClass,
  type PrintResult,
} from '../printers/thermal';
import {
  failureClassForStatusCause,
  isPhysicalFault,
  testPrintCause,
} from '../routes/printer-diagnostics';

/** Staff stop seeing a missed ticket after this long. */
const VISIBLE_HOURS = 12;

type FailureRow = {
  id: number;
  order_id: number;
  station_id: string | null;
  station_name: string;
  item_ids: string;
  not_sent: number;
  created_at: string;
};

const storedItemIds = (items: Array<{ id?: unknown }>): number[] =>
  items.map((item) => Number(item.id)).filter((id) => Number.isSafeInteger(id) && id > 0);

function parseIds(row: FailureRow): number[] {
  try {
    const ids = JSON.parse(row.item_ids) as unknown;
    return Array.isArray(ids) ? ids.map(Number) : [];
  } catch {
    return [];
  }
}

/** Takes items off the missed tickets of one station. Returns the tickets that held any of them. */
function releaseItems(
  db: Database.Database,
  orderId: unknown,
  stationId: string | null,
  itemIds: number[],
): FailureRow[] {
  const printed = new Set(itemIds);
  const rows = db
    .prepare('SELECT * FROM kot_print_failures WHERE order_id = ? AND station_id IS ?')
    .all(orderId, stationId) as FailureRow[];
  return rows.filter((row) => {
    const ids = parseIds(row);
    const left = ids.filter((id) => !printed.has(id));
    if (left.length === ids.length) return false;
    if (left.length === 0) db.prepare('DELETE FROM kot_print_failures WHERE id = ?').run(row.id);
    else
      db.prepare('UPDATE kot_print_failures SET item_ids = ? WHERE id = ?').run(
        JSON.stringify(left),
        row.id,
      );
    return true;
  });
}

function recordFailure(
  db: Database.Database,
  orderId: unknown,
  stationId: string | null,
  stationName: string,
  itemIds: number[],
  notSent: boolean,
): void {
  db.transaction(() => {
    const earlier = releaseItems(db, orderId, stationId, itemIds);
    // One attempt that may have printed makes every later automatic attempt unsafe.
    const safe = notSent && earlier.every((row) => row.not_sent === 1);
    const since = earlier.map((row) => row.created_at).sort()[0] ?? now();
    db.prepare(
      `INSERT INTO kot_print_failures
         (order_id, station_id, station_name, item_ids, not_sent, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
    ).run(orderId, stationId, stationName, JSON.stringify(itemIds), safe ? 1 : 0, since);
  })();
}

/** A printer that answers "offline" after a job may have dropped it. Asks again before failing. */
async function confirmPrinted(
  result: PrintResult,
  printer: unknown,
  signal?: AbortSignal,
): Promise<PrintResult> {
  if (!result.ok || !result.reportedOffline) return result;
  const target = (printer ?? getPrinterConfig()) as Parameters<typeof testPrintCause>[0];
  const cause = await testPrintCause(target, signal);
  if (!isPhysicalFault(cause)) return result;
  const reason = String(cause).replace(/_/g, ' ');
  console.warn(`[Print] job=kot outcome=unconfirmed cause=${cause} id=${result.correlationId}`);
  return {
    ...result,
    ok: false,
    code: 'print.kot.failed',
    detail: `The printer reported a fault (${reason}), so the ticket may not have printed.`,
    failureClass: failureClassForStatusCause(cause) as PrintFailureClass,
  };
}

/**
 * Prints one kitchen ticket and remembers it when it does not print. The remaining arguments are
 * those of printKOTDetailed. A staff reprint is not remembered: the person sees its result.
 */
export async function dispatchKitchenTicket(
  db: Database.Database,
  target: { stationId: string | null; isReprint?: boolean },
  ...args: Parameters<typeof printKOTDetailed>
): Promise<PrintResult> {
  const [order, items, stationName, , printer, signal] = args;
  const result = await confirmPrinted(await printKOTDetailed(...args), printer, signal);
  try {
    const itemIds = storedItemIds(items);
    if (result.ok) releaseItems(db, order.id, target.stationId, itemIds);
    else if (!target.isReprint && itemIds.length > 0) {
      const { stationId } = target;
      recordFailure(db, order.id, stationId, stationName, itemIds, result.notSent === true);
    }
  } catch (error) {
    console.error('[Print KOT] Could not update missed kitchen tickets:', error);
  }
  return result;
}

/** Staff took over these items, so nothing may print them automatically any more. */
export function holdKotRetry(
  db: Database.Database,
  orderId: unknown,
  items: Array<{ id?: unknown }>,
): void {
  const ids = new Set(storedItemIds(items));
  const rows = db
    .prepare('SELECT * FROM kot_print_failures WHERE order_id = ? AND not_sent = 1')
    .all(orderId) as FailureRow[];
  for (const row of rows) {
    if (parseIds(row).some((id) => ids.has(id)))
      db.prepare('UPDATE kot_print_failures SET not_sent = 0 WHERE id = ?').run(row.id);
  }
}

/** Missed tickets that still matter: some of their items are waiting for the kitchen. */
export function listUnprintedKitchenTickets(db: Database.Database): UnprintedKitchenTicket[] {
  const rows = db
    .prepare(
      `SELECT f.*, o.order_number FROM kot_print_failures f JOIN orders o ON o.id = f.order_id
       WHERE o.status != 'cancelled' AND datetime(f.created_at) > datetime('now', ?)
       ORDER BY f.id`,
    )
    .all(`-${VISIBLE_HOURS} hours`) as Array<FailureRow & { order_number: string }>;
  const readItem = db.prepare(
    'SELECT status, requires_kitchen FROM order_items WHERE id = ? AND order_id = ?',
  );
  return rows.flatMap((row) => {
    const itemIds = parseIds(row).filter((id) => {
      const item = readItem.get(id, row.order_id) as
        | { status: string; requires_kitchen: number }
        | undefined;
      return item !== undefined && isKitchenItem(item) && isKotItemPending(item.status);
    });
    if (itemIds.length === 0) return [];
    return [
      {
        id: row.id,
        order_id: row.order_id,
        order_number: row.order_number,
        station_id: row.station_id,
        station_name: row.station_name,
        item_ids: itemIds,
        may_have_printed: row.not_sent !== 1,
        created_at: row.created_at,
      },
    ];
  });
}

export function dismissKitchenTicket(db: Database.Database, id: number): boolean {
  return db.prepare('DELETE FROM kot_print_failures WHERE id = ?').run(id).changes > 0;
}

export function pruneKotFailures(db: Database.Database): void {
  db.prepare("DELETE FROM kot_print_failures WHERE datetime(created_at) <= datetime('now', ?)").run(
    `-${VISIBLE_HOURS} hours`,
  );
}
