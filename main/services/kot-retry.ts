import type Database from 'better-sqlite3';
import type { UnprintedKitchenTicket } from '../../shared/kitchen-tickets';
import {
  getDatabase,
  isDatabaseMaintenanceActive,
  isKotPrintingEnabled,
  parseDbTimestamp,
  withDatabaseRequest,
} from '../db';
import { printStoredKot } from '../routes/printers';
import { emitDomainEvent } from './domain-events';
import { listUnprintedKitchenTickets, pruneKotFailures } from './kot-failures';

const RETRY_INTERVAL_MS = 20_000;
/** After this long the kitchen may have been told in person, so only staff print it. */
const RETRY_WINDOW_MS = 10 * 60_000;

let timer: ReturnType<typeof setInterval> | null = null;
let sweeping = false;
const printing = new Set<number>();

/** Only a ticket that never reached the printer is retried: the kitchen must not cook it twice. */
export function isRetrying(ticket: UnprintedKitchenTicket, nowMs = Date.now()): boolean {
  if (ticket.may_have_printed) return false;
  return nowMs - parseDbTimestamp(ticket.created_at).getTime() < RETRY_WINDOW_MS;
}

/** Prints a missed ticket again. Undefined when another attempt is already running. */
export async function printMissedTicket(
  db: Database.Database,
  ticket: UnprintedKitchenTicket,
): Promise<{ printed: number; failed: number } | undefined> {
  if (printing.has(ticket.id)) return undefined;
  printing.add(ticket.id);
  try {
    const outcome = await printStoredKot(db, ticket.order_id, {
      itemIds: new Set(ticket.item_ids),
      stationId: ticket.station_id,
      isReprint: ticket.may_have_printed,
    });
    if (outcome.printed > 0) {
      emitDomainEvent('kitchen.ticket_printed', { order_id: String(ticket.order_id) });
    }
    return outcome;
  } finally {
    printing.delete(ticket.id);
  }
}

export async function retryMissedTickets(db: Database.Database): Promise<void> {
  pruneKotFailures(db);
  if (!isKotPrintingEnabled()) return;
  const failedStations = new Set<string | null>();
  for (const { id } of listUnprintedKitchenTickets(db).filter((ticket) => isRetrying(ticket))) {
    // Read again: staff may have reprinted or dismissed it while an earlier ticket was printing.
    const ticket = listUnprintedKitchenTickets(db).find((entry) => entry.id === id);
    if (!ticket || !isRetrying(ticket) || failedStations.has(ticket.station_id)) continue;
    const outcome = await printMissedTicket(db, ticket);
    if (outcome?.failed) failedStations.add(ticket.station_id);
  }
}

async function sweep(): Promise<void> {
  if (sweeping || isDatabaseMaintenanceActive()) return;
  sweeping = true;
  try {
    await withDatabaseRequest(() => retryMissedTickets(getDatabase()));
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (!/shutting down|maintenance|not initialized/.test(message)) {
      console.error('[Print KOT] Retrying missed kitchen tickets failed:', error);
    }
  } finally {
    sweeping = false;
  }
}

export function startKotRetrySweep(intervalMs: number = RETRY_INTERVAL_MS): void {
  stopKotRetrySweep();
  timer = setInterval(() => void sweep(), intervalMs);
  timer.unref?.();
}

export function stopKotRetrySweep(): void {
  if (timer) clearInterval(timer);
  timer = null;
}
