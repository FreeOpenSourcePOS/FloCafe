import { getDatabase } from '../../db';
import { adapterFor } from './adapters';
import { readPartnerCredentials } from './credentials';
import { getConnection } from './connections';
import { pushMenuNow, pushStoreOpenNow } from './menu-push';
import { failUnconfirmedJob, receiverId } from './job-state';
import { parseOutboundUrl } from '../../security/outbound-url';
import { app } from 'electron';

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
  | {
      kind: 'webhook';
      provider: string;
      key: string;
      event: string;
      /** The exact JSON body; signed afresh on every attempt. */
      body: string;
      /** receiverId() of the address the first attempt went to. */
      target: string;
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
      : push.kind === 'webhook'
        ? { event: push.event, body: push.body, target: push.target }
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

interface QueueRow {
  id: number;
  provider: string;
  kind: string;
  payload_json: string;
}

interface QueuedDispatch {
  jobId: string;
  target?: string;
}

/** The delivery request a queued row carries, if it carries one. */
function queuedDispatch(row: QueueRow): QueuedDispatch | null {
  if (row.kind !== 'webhook') return null;
  const payload = JSON.parse(row.payload_json);
  if (payload.event !== 'delivery.requested') return null;
  return { jobId: String(JSON.parse(payload.body).data.job_id), target: payload.target };
}

function currentReceiver(provider: string): string {
  const url = readPartnerCredentials(provider)?.webhook_url;
  try {
    return receiverId(url ? parseOutboundUrl(url, !app.isPackaged).href : '');
  } catch {
    return '';
  }
}

/** A stored delivery request goes out only while the grant, receiver and job still match. */
function dropStaleDispatch(db: Db, row: QueueRow, dispatch: QueuedDispatch): boolean {
  const connection = getConnection(db, row.provider);
  const job = db.prepare('SELECT status FROM delivery_jobs WHERE id = ?').get(dispatch.jobId) as
    | { status: string }
    | undefined;
  let reason: string | null = null;
  if (job?.status !== 'requested') reason = 'the job is no longer waiting';
  else if (!connection?.enabled || !connection.capabilities.outboundDispatch)
    reason = 'rider dispatch was turned off';
  else if (dispatch.target !== currentReceiver(row.provider)) reason = 'the receiver changed';
  if (!reason) return false;
  db.prepare('DELETE FROM partner_push_queue WHERE id = ?').run(row.id);
  failUnconfirmedJob(db, dispatch.jobId, reason);
  return true;
}

async function deliver(row: Record<string, any>): Promise<void> {
  const adapter = adapterFor(row.provider);
  const payload = JSON.parse(row.payload_json);
  if (row.kind === 'status') {
    if (!adapter?.pushOrderStatus) throw new Error('Partner no longer supports status push');
    await adapter.pushOrderStatus(payload.gatewayOrderId, payload.status);
  } else if (row.kind === 'webhook') {
    if (!adapter?.pushWebhook) throw new Error('Partner no longer supports webhooks');
    await adapter.pushWebhook(payload.event, payload.body);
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
export async function processPartnerPushQueue(openDb?: Db): Promise<number> {
  let delivered = 0;
  try {
    // Resolved inside the try: the timer can tick while the database is closed.
    const db = openDb ?? getDatabase();
    const due = db
      .prepare(
        'SELECT * FROM partner_push_queue WHERE attempts < ? AND next_attempt_at <= ? ORDER BY id LIMIT 50',
      )
      .all(MAX_PUSH_ATTEMPTS, Date.now()) as (QueueRow & { attempts: number })[];
    for (const row of due) {
      const dispatch = queuedDispatch(row);
      if (dispatch && dropStaleDispatch(db, row, dispatch)) continue;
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
        if (dispatch && attempts >= MAX_PUSH_ATTEMPTS)
          failUnconfirmedJob(db, dispatch.jobId, `no answer after ${attempts} attempts`);
      }
    }
  } catch (error) {
    console.warn('[Partners] Push retry skipped:', error);
  }
  return delivered;
}

export interface PartnerQueueStatus {
  provider: string;
  pending: number;
  gave_up: number;
  next_attempt_at: number | null;
  attempts: number;
  last_error: string | null;
}

/** Per-provider retry state: items still retrying, items past the attempt cap, and the latest error. */
export function getPartnerQueueStatus(db: Db = getDatabase()): PartnerQueueStatus[] {
  return db
    .prepare(
      `SELECT provider,
              SUM(attempts < ?) AS pending,
              SUM(attempts >= ?) AS gave_up,
              MIN(CASE WHEN attempts < ? THEN next_attempt_at END) AS next_attempt_at,
              MAX(attempts) AS attempts,
              (SELECT q2.last_error FROM partner_push_queue q2
                WHERE q2.provider = q.provider ORDER BY q2.id DESC LIMIT 1) AS last_error
         FROM partner_push_queue q GROUP BY provider ORDER BY provider`,
    )
    .all(MAX_PUSH_ATTEMPTS, MAX_PUSH_ATTEMPTS, MAX_PUSH_ATTEMPTS) as PartnerQueueStatus[];
}

/** Makes a provider's retrying items due now and processes them; returns how many were delivered. */
export async function retryPartnerQueueNow(db: Db, provider: string): Promise<number> {
  db.prepare(
    'UPDATE partner_push_queue SET next_attempt_at = ? WHERE provider = ? AND attempts < ?',
  ).run(Date.now(), provider, MAX_PUSH_ATTEMPTS);
  return processPartnerPushQueue(db);
}

/** Removes a provider's items that hit the attempt cap; returns how many were removed. */
export function clearGaveUpPartnerPushes(db: Db, provider: string): number {
  const removed = db
    .prepare('DELETE FROM partner_push_queue WHERE provider = ? AND attempts >= ?')
    .run(provider, MAX_PUSH_ATTEMPTS).changes;
  const left = db
    .prepare('SELECT 1 FROM partner_push_queue WHERE provider = ? LIMIT 1')
    .get(provider);
  if (!left)
    db.prepare('UPDATE partner_connections SET last_error = NULL WHERE provider = ?').run(provider);
  return removed;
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
