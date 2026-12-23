/** Signed webhook deliveries use a post-commit outbox and pause offline or in Demo mode. */
import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import * as http from 'node:http';
import * as https from 'node:https';
import { app } from 'electron';
import {
  MAX_WEBHOOK_ENDPOINTS,
  WEBHOOK_RETRY_DELAYS,
  WEBHOOK_SECRET_PREFIX,
  WEBHOOK_TEST_EVENT,
  isDomainEventType,
  type WebhookDelivery,
  type WebhookSummary,
} from '../../../shared/integrations';
import type { DomainEventType } from '../../../shared/domain-events';
import {
  type DatabaseAdmissionReservation,
  getDatabase,
  isDatabaseMaintenanceActive,
  now,
  withDatabaseRequest,
  withTxn,
} from '../../db';
import { isDemoMode } from '../../demo/runtime';
import { electronSecretStorage } from '../../security/lan-tls/ca-store';
import {
  OutboundUrlError,
  isLocalDevelopmentUrl,
  parseOutboundUrl,
  publicLookup,
} from '../../security/outbound-url';
import { recordAudit, recordStandaloneAudit } from '../audit-log';
import { subscribeDomainEvents, toDomainEvent } from '../domain-events';
import { getOfflineModeAbortSignal, isOfflineMode } from '../offline-mode';
import { IntegrationError } from './errors';
import { publicEvent } from './events';
import { normalizeLabel } from './keys';
import { isoTime } from './read';

const TICK_MS = 5_000;
const REQUEST_TIMEOUT_MS = 10_000;
const MAX_RESPONSE_BYTES = 64 * 1024;
const ENQUEUE_BATCH = 500;
const SEND_BATCH = 20;
const MAX_PENDING_PER_ENDPOINT = 5_000;

type EndpointRow = {
  id: string;
  label: string;
  url: string;
  event_types: string;
  secret_encrypted: string | null;
  enabled: number;
  api_key_id: string | null;
  cursor_seq: number;
};

type DeliveryRow = {
  id: number;
  endpoint_id: string;
  event_id: string;
  event_type: string;
  payload_json: string;
  status: WebhookDelivery['status'];
  attempts: number;
  next_attempt_at: string | null;
  last_status_code: number | null;
  last_error: string | null;
  created_at: string;
  delivered_at: string | null;
};

function sqlTime(offsetSeconds = 0): string {
  return new Date(Date.now() + offsetSeconds * 1000).toISOString().slice(0, 19).replace('T', ' ');
}

export function signWebhook(secret: string, timestamp: number, body: string): string {
  return `v1=${createHmac('sha256', secret).update(`${timestamp}.${body}`).digest('hex')}`;
}

function latestSeq(): number {
  return (
    getDatabase().prepare('SELECT COALESCE(MAX(seq), 0) AS seq FROM integration_events').get() as {
      seq: number;
    }
  ).seq;
}

function eventTypes(raw: string): DomainEventType[] {
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter(isDomainEventType) : [];
  } catch {
    return [];
  }
}

function endpoint(id: string): EndpointRow {
  const row = getDatabase().prepare('SELECT * FROM webhook_endpoints WHERE id = ?').get(id) as
    | EndpointRow
    | undefined;
  if (!row) throw new IntegrationError(404, 'webhook_not_found', 'Webhook not found');
  return row;
}

function summary(row: EndpointRow): WebhookSummary {
  const db = getDatabase();
  const counts = db
    .prepare(
      `SELECT COALESCE(SUM(status = 'pending'), 0) AS pending,
              COALESCE(SUM(status = 'dead'), 0) AS dead,
              MAX(delivered_at) AS delivered_at
       FROM webhook_deliveries WHERE endpoint_id = ?`,
    )
    .get(row.id) as { pending: number; dead: number; delivered_at: string | null };
  const failure = db
    .prepare(
      `SELECT last_error FROM webhook_deliveries
       WHERE endpoint_id = ? AND last_error IS NOT NULL AND status != 'delivered'
       ORDER BY id DESC LIMIT 1`,
    )
    .get(row.id) as { last_error: string } | undefined;
  return {
    id: row.id,
    label: row.label,
    url: row.url,
    event_types: eventTypes(row.event_types),
    enabled: row.enabled === 1,
    api_key_id: row.api_key_id,
    needs_secret: !row.secret_encrypted,
    pending: counts.pending,
    dead: counts.dead,
    last_delivered_at: isoTime(counts.delivered_at),
    last_error: failure?.last_error ?? null,
  };
}

// ── Configuration ───────────────────────────────────────────────────────────

function normalizeUrl(value: unknown): string {
  try {
    return parseOutboundUrl(value, !app.isPackaged).toString();
  } catch (error) {
    if (error instanceof OutboundUrlError) {
      throw new IntegrationError(400, 'invalid_url', error.message);
    }
    throw error;
  }
}

function normalizeTypes(value: unknown): string {
  if (!Array.isArray(value) || value.length === 0 || !value.every(isDomainEventType)) {
    throw new IntegrationError(400, 'invalid_event_types', 'Choose at least one event');
  }
  return JSON.stringify([...new Set(value)]);
}

function normalizeOrigin(value: unknown): string | null {
  if (value === null || value === undefined || value === '') return null;
  const found = getDatabase()
    .prepare('SELECT 1 FROM api_keys WHERE id = ? AND revoked_at IS NULL')
    .get(value);
  if (!found) throw new IntegrationError(400, 'key_not_found', 'API key not found');
  return String(value);
}

function newSecret(): { secret: string; sealed: string } {
  const storage = electronSecretStorage();
  if (!storage.isAvailable()) {
    throw new IntegrationError(
      409,
      'secret_storage_unavailable',
      'This computer cannot store secrets safely, so webhooks are unavailable',
    );
  }
  const secret = `${WEBHOOK_SECRET_PREFIX}${randomBytes(32).toString('hex')}`;
  return { secret, sealed: storage.encrypt(secret).toString('base64') };
}

/** What the audit log keeps of an address: paths and queries can hold tokens. */
function auditedUrl(url: string): string {
  return new URL(url).origin;
}

function auditView(row: EndpointRow) {
  return {
    label: row.label,
    url: auditedUrl(row.url),
    event_types: eventTypes(row.event_types),
    enabled: row.enabled === 1,
    api_key_id: row.api_key_id,
  };
}

export const getWebhook = (id: string): WebhookSummary => summary(endpoint(id));

export function listWebhooks(): WebhookSummary[] {
  return (
    getDatabase()
      .prepare('SELECT * FROM webhook_endpoints ORDER BY created_at, rowid')
      .all() as EndpointRow[]
  ).map(summary);
}

export function createWebhook(
  input: { label?: unknown; url?: unknown; event_types?: unknown; api_key_id?: unknown },
  actorId: string,
): { webhook: WebhookSummary; secret: string } {
  const label = normalizeLabel(input.label);
  const url = normalizeUrl(input.url);
  const types = normalizeTypes(input.event_types);
  const origin = normalizeOrigin(input.api_key_id);
  const { secret, sealed } = newSecret();
  const id = randomUUID();
  return withTxn(() => {
    const db = getDatabase();
    const { n } = db.prepare('SELECT COUNT(*) AS n FROM webhook_endpoints').get() as { n: number };
    if (n >= MAX_WEBHOOK_ENDPOINTS) {
      throw new IntegrationError(
        409,
        'webhook_limit',
        `At most ${MAX_WEBHOOK_ENDPOINTS} webhooks can be added`,
      );
    }
    const createdAt = now();
    db.prepare(
      `INSERT INTO webhook_endpoints (id, label, url, event_types, secret_encrypted, enabled,
                                      api_key_id, cursor_seq, created_by, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?)`,
    ).run(id, label, url, types, sealed, origin, latestSeq(), actorId, createdAt, createdAt);
    recordAudit({
      action: 'webhook.created',
      entityId: id,
      entityName: label,
      details: { ...auditView(endpoint(id)) },
    });
    return { webhook: summary(endpoint(id)), secret };
  });
}

export function updateWebhook(
  id: string,
  input: {
    label?: unknown;
    url?: unknown;
    event_types?: unknown;
    api_key_id?: unknown;
    enabled?: unknown;
  },
): WebhookSummary {
  if (input.enabled !== undefined && typeof input.enabled !== 'boolean') {
    throw new IntegrationError(400, 'invalid_settings', 'enabled must be a boolean');
  }
  return withTxn(() => {
    const before = endpoint(id);
    const next = {
      label: input.label === undefined ? before.label : normalizeLabel(input.label),
      url: input.url === undefined ? before.url : normalizeUrl(input.url),
      types:
        input.event_types === undefined ? before.event_types : normalizeTypes(input.event_types),
      origin:
        input.api_key_id === undefined ? before.api_key_id : normalizeOrigin(input.api_key_id),
      enabled: input.enabled === undefined ? before.enabled : input.enabled ? 1 : 0,
    };
    if (next.enabled === 1 && !before.secret_encrypted) {
      throw new IntegrationError(409, 'secret_required', 'Create a new secret first');
    }
    // Turning a webhook back on does not send what happened while it was off.
    const cursor = before.enabled === 0 && next.enabled === 1 ? latestSeq() : before.cursor_seq;
    getDatabase()
      .prepare(
        `UPDATE webhook_endpoints SET label = ?, url = ?, event_types = ?, api_key_id = ?,
           enabled = ?, cursor_seq = ?, updated_at = ? WHERE id = ?`,
      )
      .run(next.label, next.url, next.types, next.origin, next.enabled, cursor, now(), id);
    const after = endpoint(id);
    recordAudit({
      action: 'webhook.updated',
      entityId: id,
      entityName: after.label,
      before: auditView(before),
      after: auditView(after),
    });
    return summary(after);
  });
}

export function rotateWebhookSecret(id: string): { webhook: WebhookSummary; secret: string } {
  const { secret, sealed } = newSecret();
  return withTxn(() => {
    const row = endpoint(id);
    getDatabase()
      .prepare('UPDATE webhook_endpoints SET secret_encrypted = ?, updated_at = ? WHERE id = ?')
      .run(sealed, now(), id);
    recordAudit({ action: 'webhook.rotated', entityId: id, entityName: row.label });
    return { webhook: summary(endpoint(id)), secret };
  });
}

export function deleteWebhook(id: string): void {
  withTxn(() => {
    const row = endpoint(id);
    const db = getDatabase();
    db.prepare('DELETE FROM webhook_deliveries WHERE endpoint_id = ?').run(id);
    db.prepare('DELETE FROM webhook_endpoints WHERE id = ?').run(id);
    recordAudit({ action: 'webhook.deleted', entityId: id, entityName: row.label });
  });
}

function deliveryModel(row: DeliveryRow): WebhookDelivery {
  return {
    id: row.id,
    event_id: row.event_id,
    event_type: row.event_type,
    status: row.status,
    attempts: row.attempts,
    last_status_code: row.last_status_code,
    last_error: row.last_error,
    created_at: isoTime(row.created_at)!,
    next_attempt_at: row.status === 'pending' ? isoTime(row.next_attempt_at) : null,
    delivered_at: isoTime(row.delivered_at),
  };
}

export function listDeliveries(id: string, beforeId?: unknown): WebhookDelivery[] {
  endpoint(id);
  const before = Number(beforeId);
  return (
    getDatabase()
      .prepare(
        `SELECT * FROM webhook_deliveries WHERE endpoint_id = ? AND id < ?
         ORDER BY id DESC LIMIT 50`,
      )
      .all(
        id,
        Number.isSafeInteger(before) && before > 0 ? before : Number.MAX_SAFE_INTEGER,
      ) as DeliveryRow[]
  ).map(deliveryModel);
}

/** Queues the same event, with the same id, so a receiver can recognise it. */
export function replayDelivery(deliveryId: number, webhookId?: string): void {
  withTxn(() => {
    const db = getDatabase();
    const row = db.prepare('SELECT * FROM webhook_deliveries WHERE id = ?').get(deliveryId) as
      | DeliveryRow
      | undefined;
    if (!row || (webhookId !== undefined && row.endpoint_id !== webhookId)) {
      throw new IntegrationError(404, 'delivery_not_found', 'Delivery not found');
    }
    db.prepare(
      `UPDATE webhook_deliveries SET status = 'pending', attempts = 0, next_attempt_at = ?,
         last_error = NULL, delivered_at = NULL WHERE id = ?`,
    ).run(now(), deliveryId);
    recordAudit({
      action: 'webhook.replayed',
      entityId: row.endpoint_id,
      details: { event_type: row.event_type, delivery_id: deliveryId },
    });
  });
  kickWebhooks();
}

// ── Delivery ────────────────────────────────────────────────────────────────

export function webhookDeliveryBlocked(): 'demo' | 'offline' | null {
  if (isDemoMode()) return 'demo';
  if (isOfflineMode() || process.env.FLO_E2E_SKIP_OPTIONAL_NETWORK === '1') return 'offline';
  return null;
}

/** Copies new events into the outbox of every webhook that asked for them. */
export function enqueueWebhookEvents(): number {
  if (isDemoMode()) return 0;
  const db = getDatabase();
  const endpoints = db
    .prepare('SELECT * FROM webhook_endpoints WHERE enabled = 1')
    .all() as EndpointRow[];
  let queued = 0;
  for (const target of endpoints) {
    const wanted = new Set<string>(eventTypes(target.event_types));
    for (;;) {
      const cursor = endpoint(target.id).cursor_seq;
      const rows = db
        .prepare('SELECT * FROM integration_events WHERE seq > ? ORDER BY seq LIMIT ?')
        .all(cursor, ENQUEUE_BATCH) as Parameters<typeof toDomainEvent>[0][];
      if (rows.length === 0) break;
      withTxn(() => {
        const insert = db.prepare(
          `INSERT OR IGNORE INTO webhook_deliveries
             (endpoint_id, event_id, event_type, payload_json, next_attempt_at, created_at)
           VALUES (?, ?, ?, ?, ?, ?)`,
        );
        for (const row of rows) {
          // A change this system made is not sent back to it.
          const ownChange = row.actor_type === 'api_key' && row.actor_id === target.api_key_id;
          if (!wanted.has(row.type) || ownChange) continue;
          const payload = JSON.stringify(publicEvent(toDomainEvent(row)));
          queued += insert.run(target.id, row.id, row.type, payload, now(), now()).changes;
        }
        db.prepare('UPDATE webhook_endpoints SET cursor_seq = ? WHERE id = ?').run(
          rows[rows.length - 1].seq,
          target.id,
        );
      });
      if (rows.length < ENQUEUE_BATCH) break;
    }
    db.prepare(
      `UPDATE webhook_deliveries SET status = 'dead', last_error = 'The queue is full'
       WHERE id IN (
         SELECT id FROM webhook_deliveries WHERE endpoint_id = ? AND status = 'pending'
         ORDER BY id DESC LIMIT -1 OFFSET ?
       )`,
    ).run(target.id, MAX_PENDING_PER_ENDPOINT);
  }
  return queued;
}

export type SendResult = { status: number | null; error: string | null; aborted: boolean };

/** One POST. Redirects are not followed and the answer is read only to a limit. */
export function post(
  url: URL,
  headers: Record<string, string>,
  body: string,
  cancel: AbortSignal,
): Promise<SendResult> {
  const local = isLocalDevelopmentUrl(url, !app.isPackaged);
  const signal = AbortSignal.any([cancel, AbortSignal.timeout(REQUEST_TIMEOUT_MS)]);
  return new Promise((resolve) => {
    const fail = (error: Error) =>
      resolve({
        status: null,
        error: signal.aborted ? 'The receiver did not answer in time' : error.message.slice(0, 200),
        aborted: cancel.aborted,
      });
    const request = (url.protocol === 'https:' ? https : http).request(
      url,
      {
        method: 'POST',
        headers: { ...headers, 'Content-Length': String(Buffer.byteLength(body)) },
        signal,
        agent: false,
        ...(local ? {} : { lookup: publicLookup }),
      },
      (response) => {
        const status = response.statusCode ?? 0;
        const done = () =>
          resolve({
            status,
            error: status >= 200 && status < 300 ? null : `The receiver answered ${status}`,
            aborted: false,
          });
        let received = 0;
        response.on('data', (chunk: Buffer) => {
          received += chunk.length;
          if (received > MAX_RESPONSE_BYTES) {
            done();
            response.destroy();
          }
        });
        response.on('end', done);
        response.on('error', done);
      },
    );
    request.on('error', fail);
    request.end(body);
  });
}

const stopping = { controller: new AbortController() };

type AttemptOutcome = 'delivered' | 'failed' | 'aborted';

function runWithDatabaseAdmission<T>(
  work: () => T,
  admission?: DatabaseAdmissionReservation,
): Promise<T> {
  if (admission?.retain()) {
    try {
      return Promise.resolve(work());
    } catch (error) {
      return Promise.reject(error);
    } finally {
      admission.release();
    }
  }
  return withDatabaseRequest(work);
}

async function attempt(
  target: EndpointRow,
  row: DeliveryRow,
  options?: { admission?: DatabaseAdmissionReservation },
): Promise<AttemptOutcome> {
  let result: SendResult;
  try {
    // Checked again here: the rules apply to addresses saved by any earlier version.
    const url = parseOutboundUrl(target.url, !app.isPackaged);
    const secret = electronSecretStorage().decrypt(
      Buffer.from(target.secret_encrypted ?? '', 'base64'),
    );
    const timestamp = Math.floor(Date.now() / 1000);
    result = await post(
      url,
      {
        'Content-Type': 'application/json',
        'User-Agent': 'FloCafe-Webhooks/1',
        'X-Flo-Webhook-Id': row.event_id,
        'X-Flo-Timestamp': String(timestamp),
        'X-Flo-Signature': signWebhook(secret, timestamp, row.payload_json),
      },
      row.payload_json,
      AbortSignal.any([getOfflineModeAbortSignal(), stopping.controller.signal]),
    );
  } catch (error) {
    const message =
      error instanceof OutboundUrlError ? error.message : 'The webhook secret cannot be read';
    result = { status: null, error: message, aborted: false };
  }
  // Interrupted by Offline mode or shutdown: not the receiver's failure.
  if (result.aborted) return 'aborted';
  const delivered = result.error === null;
  const attempts = row.attempts + 1;
  const delay = WEBHOOK_RETRY_DELAYS[attempts - 1];
  const recordOutcome = () => {
    getDatabase()
      .prepare(
        `UPDATE webhook_deliveries SET status = ?, attempts = ?, next_attempt_at = ?,
           last_status_code = ?, last_error = ?, delivered_at = ?
         WHERE id = ? AND event_id = ?`,
      )
      .run(
        delivered ? 'delivered' : delay === undefined ? 'dead' : 'pending',
        attempts,
        delivered || delay === undefined ? null : sqlTime(delay),
        result.status,
        result.error,
        delivered ? now() : null,
        row.id,
        row.event_id,
      );
  };
  await runWithDatabaseAdmission(recordOutcome, options?.admission);
  return delivered ? 'delivered' : 'failed';
}

async function sendDue(endpointId: string): Promise<void> {
  for (let sent = 0; sent < SEND_BATCH; sent += 1) {
    if (webhookDeliveryBlocked() || stopping.controller.signal.aborted) return;
    const next = await withDatabaseRequest(() => {
      const db = getDatabase();
      // Reload before each attempt so disable, delete, URL edit, or secret rotation takes effect immediately.
      const current = db
        .prepare(
          'SELECT * FROM webhook_endpoints WHERE id = ? AND enabled = 1 AND secret_encrypted IS NOT NULL',
        )
        .get(endpointId) as EndpointRow | undefined;
      if (!current) return null;
      const row = db
        .prepare(
          `SELECT * FROM webhook_deliveries
           WHERE endpoint_id = ? AND status = 'pending' AND next_attempt_at <= ?
           ORDER BY id LIMIT 1`,
        )
        .get(current.id, sqlTime()) as DeliveryRow | undefined;
      return row ? { target: current, row } : null;
    });
    // A failing receiver is left alone until the next tick.
    if (!next || (await attempt(next.target, next.row)) !== 'delivered') return;
  }
}

export async function deliverDueWebhooks(): Promise<void> {
  if (webhookDeliveryBlocked()) return;
  const endpointIds = await withDatabaseRequest(() =>
    (
      getDatabase()
        .prepare(
          'SELECT id FROM webhook_endpoints WHERE enabled = 1 AND secret_encrypted IS NOT NULL',
        )
        .all() as { id: string }[]
    ).map((row) => row.id),
  );
  await Promise.all(endpointIds.map(sendDue));
}

/** Sends a test event now and reports the outcome. */
export async function sendTestEvent(
  id: string,
  options?: { admission?: DatabaseAdmissionReservation; data?: Record<string, string> },
): Promise<WebhookDelivery> {
  if (stopping.controller.signal.aborted) {
    throw new IntegrationError(503, 'shutting_down', 'Server is shutting down');
  }
  const runDb = <T>(work: () => T): Promise<T> =>
    runWithDatabaseAdmission(work, options?.admission);
  const { target, deliveryId, eventId, initialRow } = await runDb(() => {
    const endpointRow = endpoint(id);
    if (!endpointRow.secret_encrypted) {
      throw new IntegrationError(409, 'secret_required', 'Create a new secret first');
    }
    const blocked = webhookDeliveryBlocked();
    if (blocked) {
      throw new IntegrationError(
        409,
        blocked === 'demo' ? 'demo_mode' : 'offline',
        'Webhooks are paused',
      );
    }
    const nextEventId = randomUUID();
    const payload = JSON.stringify({
      seq: null,
      id: nextEventId,
      type: WEBHOOK_TEST_EVENT,
      version: 1,
      occurred_at: new Date().toISOString(),
      actor: { type: 'system', id: null },
      data: options?.data ?? {},
    });
    const db = getDatabase();
    // A far-off attempt time keeps the scheduler from sending it a second time.
    const inserted = db
      .prepare(
        `INSERT INTO webhook_deliveries
           (endpoint_id, event_id, event_type, payload_json, next_attempt_at, created_at)
         VALUES (?, ?, ?, ?, '9999-12-31 00:00:00', ?)`,
      )
      .run(id, nextEventId, WEBHOOK_TEST_EVENT, payload, now());
    const insertedId = Number(inserted.lastInsertRowid);
    const row = db
      .prepare('SELECT * FROM webhook_deliveries WHERE id = ? AND event_id = ?')
      .get(insertedId, nextEventId) as DeliveryRow;
    return { target: endpointRow, deliveryId: insertedId, eventId: nextEventId, initialRow: row };
  });

  // A test is a single attempt.
  const outcome = await attempt(
    target,
    { ...initialRow, attempts: WEBHOOK_RETRY_DELAYS.length },
    options,
  );
  if (outcome === 'aborted') {
    try {
      await runDb(() => {
        getDatabase()
          .prepare('DELETE FROM webhook_deliveries WHERE id = ? AND event_id = ?')
          .run(deliveryId, eventId);
      });
    } catch {
      // Ignore cleanup failure if the database closed during shutdown.
    }
    if (stopping.controller.signal.aborted) {
      throw new IntegrationError(503, 'shutting_down', 'Server is shutting down');
    }
    const paused = webhookDeliveryBlocked();
    throw new IntegrationError(
      409,
      paused === 'demo' ? 'demo_mode' : 'offline',
      'Webhooks are paused',
    );
  }

  return runDb(() => {
    const db = getDatabase();
    const exists = db.prepare('SELECT 1 FROM webhook_endpoints WHERE id = ?').get(id);
    if (!exists) {
      throw new IntegrationError(404, 'webhook_not_found', 'Webhook not found');
    }
    db.prepare(
      `UPDATE webhook_deliveries SET attempts = 1,
         status = CASE WHEN status = 'pending' THEN 'dead' ELSE status END
       WHERE id = ? AND event_id = ?`,
    ).run(deliveryId, eventId);
    const row = db
      .prepare('SELECT * FROM webhook_deliveries WHERE id = ? AND event_id = ?')
      .get(deliveryId, eventId) as DeliveryRow | undefined;
    if (!row) {
      throw new IntegrationError(404, 'webhook_not_found', 'Webhook not found');
    }
    recordStandaloneAudit({ action: 'webhook.sent', entityId: id, entityName: target.label });
    return deliveryModel(row);
  });
}

function pruneDeliveries(): void {
  getDatabase()
    .prepare(
      `DELETE FROM webhook_deliveries
       WHERE (status = 'delivered' AND delivered_at < datetime('now', '-7 days'))
          OR (status = 'dead' AND created_at < datetime('now', '-30 days'))`,
    )
    .run();
}

let timer: NodeJS.Timeout | null = null;
let working: Promise<void> | null = null;
let unsubscribe: (() => void) | null = null;
let again = false;

async function tick(): Promise<void> {
  if (working) {
    again = true;
    return;
  }
  working = (async () => {
    do {
      again = false;
      // A restore or reset owns the database; the next tick picks the work up.
      if (isDatabaseMaintenanceActive()) return;
      await withDatabaseRequest(() => {
        enqueueWebhookEvents();
        pruneDeliveries();
      });
      await deliverDueWebhooks();
    } while (again && !stopping.controller.signal.aborted);
  })()
    .catch((error) => console.warn('[Webhooks] Delivery pass failed:', error))
    .finally(() => {
      working = null;
    });
  await working;
}

export function kickWebhooks(): void {
  if (timer) setImmediate(() => void tick());
}

export function startWebhooks(): void {
  if (timer || isDemoMode()) return;
  stopping.controller = new AbortController();
  timer = setInterval(() => void tick(), TICK_MS);
  timer.unref?.();
  unsubscribe = subscribeDomainEvents(() => kickWebhooks());
  kickWebhooks();
}

export async function stopWebhooks(): Promise<void> {
  if (timer) clearInterval(timer);
  timer = null;
  unsubscribe?.();
  unsubscribe = null;
  stopping.controller.abort();
  await working;
}
