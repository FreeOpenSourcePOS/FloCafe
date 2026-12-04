import { getDatabase } from '../../db';
import type { AuditActor } from '../audit-log';
import { isOfflineMode } from '../offline-mode';
import { readFelCredentials } from './credentials';
import {
  attemptCertification,
  closeFinishedContingencyEvents,
  createPendingDocument,
  isBillFelBusy,
} from './fel-service';
import { getFelSettings } from './fel-settings';

const TICK_MS = 60_000;
const STALE_CERTIFYING_MS = 2 * 60_000;
// Longer than a void's two requests at the client timeout.
const STALE_VOIDING_MS = 2 * 60_000;
// Leaves a just-paid bill to the cashier, who may still enter the customer's NIT.
const BACKFILL_GRACE_MS = 5 * 60_000;
const BATCH = 100;
const SWEEP_ACTOR: AuditActor = { type: 'system', id: null };

let timer: NodeJS.Timeout | null = null;
let working: Promise<unknown> | null = null;
let stopping = new AbortController();
const activeRuns = new Set<Promise<unknown>>();
// Bills above this id are scanned next, so bills that stay unbillable never block newer ones.
let backfillCursor = 0;

function sqlTime(ms: number): string {
  return new Date(ms).toISOString().replace('T', ' ').replace(/\..*$/, '');
}

function logFailure(stage: string, id: number, error: unknown): void {
  console.error(
    `[FEL] Sweep ${stage} failed for ${id}:`,
    error instanceof Error ? error.message : 'unknown error',
  );
}

export function runFelSweep(
  nowMs: number = Date.now(),
): Promise<{ created: number; attempted: number; certified: number }> {
  const run = sweep(nowMs, stopping.signal);
  activeRuns.add(run);
  void run.finally(() => activeRuns.delete(run)).catch(() => undefined);
  return run;
}

async function sweep(
  nowMs: number,
  signal: AbortSignal,
): Promise<{ created: number; attempted: number; certified: number }> {
  const result = { created: 0, attempted: 0, certified: 0 };
  if (isOfflineMode() || signal.aborted) return result;
  const db = getDatabase();
  const settings = getFelSettings(db);
  if (!settings.enabled) return result;

  const unbilled = db
    .prepare(
      `SELECT b.id FROM bills b
       WHERE b.id > ? AND b.payment_status IN ('paid', 'partially_refunded') AND b.paid_at IS NOT NULL
         AND b.paid_at >= ? AND b.paid_at <= ?
         AND ROUND((b.total - COALESCE(b.service_charge, 0) - COALESCE(b.round_off, 0)) * 100) > 0
         AND NOT EXISTS (SELECT 1 FROM fel_external_sales e WHERE e.bill_id = b.id)
         AND NOT EXISTS (
           SELECT 1 FROM fel_documents f WHERE f.bill_id = b.id
             AND NOT (f.status = 'voided' AND f.void_reason = 'superseded_external'))
       ORDER BY b.id LIMIT ?`,
    )
    .all(backfillCursor, settings.enabledAt ?? '', sqlTime(nowMs - BACKFILL_GRACE_MS), BATCH) as {
    id: number;
  }[];
  backfillCursor = unbilled.length === BATCH ? unbilled[unbilled.length - 1].id : 0;
  for (const { id } of unbilled) {
    try {
      if (createPendingDocument(id, SWEEP_ACTOR)) result.created += 1;
    } catch (error) {
      logFailure('backfill', id, error);
    }
  }

  if (readFelCredentials()) {
    const due = db
      .prepare(
        `SELECT id FROM fel_documents
         WHERE payload_json IS NOT NULL AND (
           (status = 'pending' AND (next_attempt_at IS NULL OR next_attempt_at <= ?))
           OR (status = 'certifying' AND updated_at <= ?))
         ORDER BY (numero_acceso IS NULL), id LIMIT ?`,
      )
      .all(sqlTime(nowMs), sqlTime(nowMs - STALE_CERTIFYING_MS), BATCH) as {
      id: number;
    }[];
    for (const { id } of due) {
      if (isOfflineMode() || signal.aborted) break;
      result.attempted += 1;
      try {
        const view = await attemptCertification(id, SWEEP_ACTOR, signal);
        if (view.status === 'certified') result.certified += 1;
      } catch (error) {
        logFailure('certification', id, error);
      }
    }
  }

  flagVoidsWithoutRefund(db);
  flagUnconfirmedVoids(db, nowMs);
  closeFinishedContingencyEvents(db);
  return result;
}

/**
 * A void interrupted mid-request (for example, the app closed) may or may not have reached SAT.
 * The manager checks it; the sweep never voids on its own.
 */
function flagUnconfirmedVoids(db: ReturnType<typeof getDatabase>, nowMs: number): void {
  const stale = db
    .prepare(
      `SELECT id, bill_id FROM fel_documents
       WHERE status = 'voiding' AND needs_review = 0 AND updated_at <= ?`,
    )
    .all(sqlTime(nowMs - STALE_VOIDING_MS)) as { id: number; bill_id: number }[];
  for (const { id, bill_id } of stale) {
    if (isBillFelBusy(bill_id)) continue;
    db.prepare(
      `UPDATE fel_documents SET needs_review = 1, last_error = 'internal:void_unconfirmed'
       WHERE id = ? AND status = 'voiding' AND needs_review = 0`,
    ).run(id);
  }
}

/**
 * A bill whose last document was voided with no refund after it and no next sequence lost its
 * invoice mid-refund (for example, the app closed). The manager decides; nothing is reissued here.
 */
function flagVoidsWithoutRefund(db: ReturnType<typeof getDatabase>): void {
  const orphaned = db
    .prepare(
      `SELECT f.id, f.bill_id FROM fel_documents f
       WHERE f.status = 'voided' AND f.needs_review = 0 AND f.voided_at IS NOT NULL
         AND COALESCE(f.void_reason, '') <> 'superseded_external'
         AND NOT EXISTS (SELECT 1 FROM fel_documents n WHERE n.bill_id = f.bill_id AND n.sequence > f.sequence)
         AND NOT EXISTS (SELECT 1 FROM refunds r WHERE r.bill_id = f.bill_id AND r.created_at >= f.voided_at)`,
    )
    .all() as { id: number; bill_id: number }[];
  for (const { id, bill_id } of orphaned) {
    if (isBillFelBusy(bill_id)) continue;
    db.prepare(
      `UPDATE fel_documents SET needs_review = 1, last_error = 'internal:voided_without_refund'
       WHERE id = ? AND needs_review = 0`,
    ).run(id);
  }
}

function tick(): void {
  if (working) return;
  working = runFelSweep()
    .catch((error) => logFailure('run', 0, error))
    .finally(() => {
      working = null;
    });
}

/** Runs every minute; each run is a no-op while Demo or Offline mode is on. */
export function startFelSweeper(): void {
  if (timer) return;
  timer = setInterval(tick, TICK_MS);
  timer.unref?.();
}

/** Cancels the request in flight, so shutdown is not held up by an unreachable Ainnova. */
export async function stopFelSweeper(): Promise<void> {
  if (timer) clearInterval(timer);
  timer = null;
  stopping.abort();
  await Promise.allSettled([working, ...activeRuns]);
  stopping = new AbortController();
}
