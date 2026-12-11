import { getDatabase } from '../../db';
import { adapterFor } from './adapters';
import { readPartnerCredentials } from './credentials';
import { getConnection } from './connections';
import { pushMenuNow, pushStoreOpenNow } from './menu-push';

type Db = ReturnType<typeof getDatabase>;

export const MAX_PUSH_ATTEMPTS = 8;
const BASE_DELAY_MS = 30_000;
const MAX_DELAY_MS = 60 * 60_000;
const TICK_MS = 30_000;

export type QueuedPush =
  | {
      kind: 'status';
      provider: string;
      key: string;
      gatewayOrderId: string;
      status: string;
    }
  | {
      kind: 'availability';
      provider: string;
      key: string;
      items: { external_id: string; in_stock: boolean }[];
    }
  | { kind: 'menu'; provider: string; key: string }
  | { kind: 'store'; provider: string; key: string; open: boolean };

export const backoffMs = (attempts: number) =>
  Math.min(BASE_DELAY_MS * 2 ** Math.max(0, attempts - 1), MAX_DELAY_MS);

const message = (error: unknown, fallback: string) =>
  (error instanceof Error ? error.message : fallback).slice(0, 300);

/** Remembers a failed push; the same key replaces the earlier entry so the newest state wins. */
export function enqueuePartnerPush(db: Db, push: QueuedPush, error: unknown): void {
  const payload = JSON.stringify(
    push.kind === 'status'
      ? { gatewayOrderId: push.gatewayOrderId, status: push.status }
      : push.kind === 'availability'
        ? { items: push.items }
        : push.kind === 'store'
          ? { open: push.open }
          : {},
  );
  const text = message(error, 'Partner push failed');
  db.prepare(
    `INSERT INTO partner_push_queue
       (dedupe_key, provider, kind, payload_json, attempts, next_attempt_at, last_error, created_at)
     VALUES (?, ?, ?, ?, 1, ?, ?, ?)
     ON CONFLICT(dedupe_key) DO UPDATE SET payload_json = excluded.payload_json,
       attempts = 1, next_attempt_at = excluded.next_attempt_at, last_error = excluded.last_error`,
  ).run(
    push.key,
    push.provider,
    push.kind,
    payload,
    Date.now() + backoffMs(1),
    text,
    new Date().toISOString(),
  );
  db.prepare('UPDATE partner_connections SET last_error = ? WHERE provider = ?').run(
    text,
    push.provider,
  );
}

async function deliver(row: Record<string, any>): Promise<void> {
  const adapter = adapterFor(row.provider);
  const payload = JSON.parse(row.payload_json);
  if (row.kind === 'status') {
    if (!adapter?.pushOrderStatus) throw new Error('Partner no longer supports status push');
    await adapter.pushOrderStatus(payload.gatewayOrderId, payload.status);
  } else if (row.kind === 'menu') {
    await pushMenuNow(getDatabase(), row.provider);
  } else if (row.kind === 'store') {
    await pushStoreOpenNow(getDatabase(), row.provider, payload.open === true);
  } else {
    if (!adapter?.pushAvailability) throw new Error('Partner no longer supports availability sync');
    await adapter.pushAvailability(readPartnerCredentials(row.provider) ?? {}, payload.items);
  }
}

/** Retries due pushes with backoff; entries past the attempt cap stay for diagnosis. Never throws. */
export async function processPartnerPushQueue(db: Db = getDatabase()): Promise<number> {
  let delivered = 0;
  try {
    const due = db
      .prepare(
        'SELECT * FROM partner_push_queue WHERE attempts < ? AND next_attempt_at <= ? ORDER BY id LIMIT 50',
      )
      .all(MAX_PUSH_ATTEMPTS, Date.now()) as Record<string, any>[];
    for (const row of due) {
      if (!getConnection(db, row.provider)?.enabled) {
        db.prepare('DELETE FROM partner_push_queue WHERE id = ?').run(row.id);
        continue;
      }
      try {
        await deliver(row);
        db.prepare('DELETE FROM partner_push_queue WHERE id = ?').run(row.id);
        const pending = db
          .prepare('SELECT 1 FROM partner_push_queue WHERE provider = ? LIMIT 1')
          .get(row.provider);
        if (!pending)
          db.prepare('UPDATE partner_connections SET last_error = NULL WHERE provider = ?').run(
            row.provider,
          );
        delivered++;
      } catch (error) {
        const attempts = row.attempts + 1;
        const text = message(error, 'Partner push failed');
        db.prepare(
          'UPDATE partner_push_queue SET attempts = ?, next_attempt_at = ?, last_error = ? WHERE id = ?',
        ).run(attempts, Date.now() + backoffMs(attempts), text, row.id);
        db.prepare('UPDATE partner_connections SET last_error = ? WHERE provider = ?').run(
          attempts >= MAX_PUSH_ATTEMPTS ? `Gave up after ${attempts} attempts: ${text}` : text,
          row.provider,
        );
      }
    }
  } catch (error) {
    console.warn('[Partners] Push retry skipped:', error);
  }
  return delivered;
}

let timer: NodeJS.Timeout | null = null;

export function startPartnerPushRetry(): () => void {
  if (!timer) {
    timer = setInterval(() => void processPartnerPushQueue(), TICK_MS);
    timer.unref?.();
  }
  return () => {
    if (timer) clearInterval(timer);
    timer = null;
  };
}
