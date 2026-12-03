/** Every integration write is claimed by its Idempotency-Key before it runs. */
import { createHash } from 'node:crypto';
import { getDatabase, now } from '../../db';
import { IntegrationError } from './errors';

const KEY_PATTERN = /^[\x21-\x7e]{1,128}$/;
const RETENTION = '-1 day';

export type StoredReply = { status: number; body: unknown };

const running = new Set<string>();

export function requireIdempotencyKey(value: string | undefined): string {
  const key = value?.trim() ?? '';
  if (!KEY_PATTERN.test(key)) {
    throw new IntegrationError(
      400,
      'idempotency_key_required',
      'Send an Idempotency-Key header of 1 to 128 printable characters',
    );
  }
  return key;
}

function stable(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stable).join(',')}]`;
  if (value && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, child]) => child !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([key, child]) => `${JSON.stringify(key)}:${stable(child)}`).join(',')}}`;
  }
  return JSON.stringify(value ?? null);
}

export function requestFingerprint(method: string, path: string, body: unknown): string {
  return createHash('sha256')
    .update(`${method} ${path} ${stable(body)}`)
    .digest('hex');
}

/**
 * Runs `work` once per key. A success is stored and replayed; a refusal releases
 * the key so a corrected request may reuse it.
 */
export async function runIdempotent(
  apiKeyId: string,
  idempotencyKey: string,
  fingerprint: string,
  work: () => Promise<StoredReply>,
): Promise<StoredReply & { replayed: boolean }> {
  const db = getDatabase();
  db.prepare("DELETE FROM integration_idempotency WHERE created_at < datetime('now', ?)").run(
    RETENTION,
  );
  const claim = db
    .prepare(
      `INSERT OR IGNORE INTO integration_idempotency
         (api_key_id, idempotency_key, request_hash, created_at) VALUES (?, ?, ?, ?)`,
    )
    .run(apiKeyId, idempotencyKey, fingerprint, now());
  const slot = `${apiKeyId} ${idempotencyKey}`;
  if (claim.changes === 0) {
    const prior = db
      .prepare(
        `SELECT request_hash, status_code, response_json FROM integration_idempotency
         WHERE api_key_id = ? AND idempotency_key = ?`,
      )
      .get(apiKeyId, idempotencyKey) as {
      request_hash: string;
      status_code: number | null;
      response_json: string | null;
    };
    if (prior.request_hash !== fingerprint) {
      throw new IntegrationError(
        409,
        'idempotency_conflict',
        'This Idempotency-Key was already used for a different request',
      );
    }
    if (prior.status_code !== null && prior.response_json !== null) {
      return { status: prior.status_code, body: JSON.parse(prior.response_json), replayed: true };
    }
    throw running.has(slot)
      ? new IntegrationError(409, 'request_in_progress', 'This request is still running')
      : new IntegrationError(
          409,
          'outcome_unknown',
          'An earlier attempt was interrupted. Check the result before sending a new key',
        );
  }

  running.add(slot);
  try {
    const reply = await work();
    db.prepare(
      `UPDATE integration_idempotency SET status_code = ?, response_json = ?
       WHERE api_key_id = ? AND idempotency_key = ?`,
    ).run(reply.status, JSON.stringify(reply.body), apiKeyId, idempotencyKey);
    return { ...reply, replayed: false };
  } catch (error) {
    db.prepare(
      'DELETE FROM integration_idempotency WHERE api_key_id = ? AND idempotency_key = ?',
    ).run(apiKeyId, idempotencyKey);
    throw error;
  } finally {
    running.delete(slot);
  }
}
