import { getDatabase } from '../../db';
import type { AuditActor } from '../audit-log';
import { isOfflineMode } from '../offline-mode';
import { readFelCredentials } from './credentials';
import {
  attemptCertification,
  closeFinishedContingencyEvents,
  createPendingDocument,
} from './fel-service';
import { getFelSettings } from './fel-settings';

const TICK_MS = 60_000;
const STALE_CERTIFYING_MS = 2 * 60_000;
// Leaves a just-paid bill to the cashier, who may still enter the customer's NIT.
const BACKFILL_GRACE_MS = 5 * 60_000;
const BATCH = 100;
const SWEEP_ACTOR: AuditActor = { type: 'system', id: null };

let timer: NodeJS.Timeout | null = null;
let working: Promise<unknown> | null = null;

function sqlTime(ms: number): string {
  return new Date(ms).toISOString().replace('T', ' ').replace(/\..*$/, '');
}

function logFailure(stage: string, id: number, error: unknown): void {
  console.error(
    `[FEL] Sweep ${stage} failed for ${id}:`,
    error instanceof Error ? error.message : 'unknown error',
  );
}

export async function runFelSweep(
  nowMs: number = Date.now(),
): Promise<{ created: number; attempted: number; certified: number }> {
  const result = { created: 0, attempted: 0, certified: 0 };
  if (isOfflineMode()) return result;
  const db = getDatabase();
  const settings = getFelSettings(db);
  if (!settings.enabled) return result;

  const unbilled = db
    .prepare(
      `SELECT b.id FROM bills b
       WHERE b.payment_status = 'paid' AND b.paid_at IS NOT NULL AND b.paid_at >= ? AND b.paid_at <= ?
         AND NOT EXISTS (SELECT 1 FROM fel_documents f WHERE f.bill_id = b.id)
       ORDER BY b.id LIMIT ?`,
    )
    .all(settings.enabledAt ?? '', sqlTime(nowMs - BACKFILL_GRACE_MS), BATCH) as { id: number }[];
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
      if (isOfflineMode()) break;
      result.attempted += 1;
      try {
        const view = await attemptCertification(id, SWEEP_ACTOR);
        if (view.status === 'certified') result.certified += 1;
      } catch (error) {
        logFailure('certification', id, error);
      }
    }
  }

  closeFinishedContingencyEvents(db);
  return result;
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

export async function stopFelSweeper(): Promise<void> {
  if (timer) clearInterval(timer);
  timer = null;
  await working;
}
