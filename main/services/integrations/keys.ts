/**
 * API keys for outside systems. A key is not a staff token and reaches only the
 * integration API. The secret is shown once; only its hash is stored.
 */
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import type Database from 'better-sqlite3';
import {
  API_KEY_PREFIX,
  EXTERNAL_SYSTEM_PATTERN,
  MAX_API_KEYS,
  MAX_LABEL_LENGTH,
  SCOPE_PERMISSIONS,
  isIntegrationScope,
  type ApiKeySummary,
  type IntegrationScope,
} from '../../../shared/integrations';
import { getDatabase, now, withTxn } from '../../db';
import { cancelPendingForMcpToken } from '../ai/confirmations/store';
import { recordAudit } from '../audit-log';
import { hasPermission } from '../authorization';
import { IntegrationError } from './errors';

const KEY_PATTERN = new RegExp(`^${API_KEY_PREFIX}([0-9a-f]{12})_[0-9a-f]{48}$`);
const LAST_USED_THROTTLE_MS = 60_000;

type KeyRow = {
  id: string;
  label: string;
  key_hash: string;
  scopes: string;
  external_system: string;
  created_by: string | null;
  created_at: string;
  last_used_at: string | null;
};

export type VerifiedKey = {
  id: string;
  label: string;
  scopes: ReadonlySet<IntegrationScope>;
  externalSystem: string;
  createdBy: string | null;
};

const lastUsedWrites = new Map<string, number>();

function hashKey(key: string): Buffer {
  return createHmac('sha256', key).update('FloCafe integration key verifier').digest();
}

function parseScopes(raw: string): IntegrationScope[] {
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter(isIntegrationScope) : [];
  } catch {
    return [];
  }
}

function summary(row: KeyRow): ApiKeySummary {
  return {
    id: row.id,
    label: row.label,
    hint: `${API_KEY_PREFIX}${row.id}`,
    scopes: parseScopes(row.scopes),
    external_system: row.external_system,
    created_at: row.created_at,
    last_used_at: row.last_used_at,
  };
}

export function normalizeLabel(value: unknown): string {
  const label = typeof value === 'string' ? value.trim() : '';
  if (!label || label.length > MAX_LABEL_LENGTH) {
    throw new IntegrationError(
      400,
      'invalid_label',
      `A name of 1 to ${MAX_LABEL_LENGTH} characters is required`,
    );
  }
  return label;
}

function normalizeSystem(value: unknown): string {
  const system = typeof value === 'string' ? value.trim().toLowerCase() : '';
  if (!EXTERNAL_SYSTEM_PATTERN.test(system)) {
    throw new IntegrationError(
      400,
      'invalid_external_system',
      'external_system must be 1 to 40 letters, digits, hyphens or underscores',
    );
  }
  return system;
}

/** Nobody can hand out through a key what they may not do themselves. */
function normalizeScopes(value: unknown, actorId: string): IntegrationScope[] {
  if (!Array.isArray(value) || value.length === 0 || !value.every(isIntegrationScope)) {
    throw new IntegrationError(400, 'invalid_scopes', 'Choose at least one valid scope');
  }
  const scopes = [...new Set(value)];
  for (const scope of scopes) {
    const permission = SCOPE_PERMISSIONS[scope];
    if (permission && !hasPermission(actorId, permission)) {
      throw new IntegrationError(
        403,
        'scope_not_permitted',
        `You need the ${permission} permission to grant ${scope}`,
      );
    }
  }
  return scopes;
}

function activeRow(id: string): KeyRow {
  const row = getDatabase()
    .prepare('SELECT * FROM api_keys WHERE id = ? AND revoked_at IS NULL')
    .get(id) as KeyRow | undefined;
  if (!row) throw new IntegrationError(404, 'key_not_found', 'API key not found');
  return row;
}

export function listApiKeys(): ApiKeySummary[] {
  return (
    getDatabase()
      .prepare('SELECT * FROM api_keys WHERE revoked_at IS NULL ORDER BY created_at DESC, id')
      .all() as KeyRow[]
  ).map(summary);
}

export function createApiKey(
  input: { label: unknown; scopes: unknown; external_system: unknown },
  actorId: string,
): { key: ApiKeySummary; secret: string } {
  const label = normalizeLabel(input.label);
  const system = normalizeSystem(input.external_system);
  const scopes = normalizeScopes(input.scopes, actorId);
  const id = randomBytes(6).toString('hex');
  const secret = `${API_KEY_PREFIX}${id}_${randomBytes(24).toString('hex')}`;
  return withTxn(() => {
    if (listApiKeys().length >= MAX_API_KEYS) {
      throw new IntegrationError(409, 'key_limit', `At most ${MAX_API_KEYS} keys can be active`);
    }
    const createdAt = now();
    getDatabase()
      .prepare(
        `INSERT INTO api_keys (id, label, key_hash, scopes, external_system, created_by,
                               created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        label,
        hashKey(secret).toString('hex'),
        JSON.stringify(scopes),
        system,
        actorId,
        createdAt,
        createdAt,
      );
    recordAudit({
      action: 'api_key.created',
      entityId: id,
      entityName: label,
      details: { scopes, external_system: system },
    });
    return { key: summary(activeRow(id)), secret };
  });
}

export function updateApiKey(
  id: string,
  input: { label?: unknown; scopes?: unknown },
  actorId: string,
): ApiKeySummary {
  return withTxn(() => {
    const before = activeRow(id);
    const label = input.label === undefined ? before.label : normalizeLabel(input.label);
    const scopes =
      input.scopes === undefined
        ? parseScopes(before.scopes)
        : normalizeScopes(input.scopes, actorId);
    // Whoever last changed what a key may do is accountable for it.
    const accountable = input.scopes === undefined ? before.created_by : actorId;
    getDatabase()
      .prepare(
        'UPDATE api_keys SET label = ?, scopes = ?, created_by = ?, updated_at = ? WHERE id = ?',
      )
      .run(label, JSON.stringify(scopes), accountable, now(), id);
    recordAudit({
      action: 'api_key.updated',
      entityId: id,
      entityName: label,
      before: { label: before.label, scopes: parseScopes(before.scopes) },
      after: { label, scopes },
    });
    return summary(activeRow(id));
  });
}

export function revokeApiKey(id: string): void {
  withTxn(() => {
    const row = activeRow(id);
    const db = getDatabase();
    db.prepare('UPDATE api_keys SET revoked_at = ? WHERE id = ?').run(now(), id);
    db.prepare('DELETE FROM integration_idempotency WHERE api_key_id = ?').run(id);
    cancelPendingForMcpToken(`key:${id}`);
    recordAudit({ action: 'api_key.revoked', entityId: id, entityName: row.label });
  });
  lastUsedWrites.delete(id);
}

/** Revokes all active API keys created by a deactivated staff account. */
export function revokeApiKeysByCreator(
  userId: string,
  db: Database.Database = getDatabase(),
): number {
  const rows = db
    .prepare('SELECT id, label FROM api_keys WHERE created_by = ? AND revoked_at IS NULL')
    .all(userId) as { id: string; label: string }[];
  if (rows.length === 0) return 0;
  const revokedAt = now();
  const revoke = db.prepare('UPDATE api_keys SET revoked_at = ? WHERE id = ?');
  const clearIdempotency = db.prepare('DELETE FROM integration_idempotency WHERE api_key_id = ?');
  for (const row of rows) {
    revoke.run(revokedAt, row.id);
    clearIdempotency.run(row.id);
    cancelPendingForMcpToken(`key:${row.id}`);
    lastUsedWrites.delete(row.id);
    recordAudit({
      action: 'api_key.revoked',
      entityId: row.id,
      entityName: row.label,
      details: { reason: 'creator_deactivated' },
      db,
    });
  }
  return rows.length;
}

/** Null for anything that is not an active key. The comparison is constant-time. */
export function verifyApiKey(presented: string): VerifiedKey | null {
  const match = KEY_PATTERN.exec(presented);
  if (!match) return null;
  const row = getDatabase()
    .prepare('SELECT * FROM api_keys WHERE id = ? AND revoked_at IS NULL')
    .get(match[1]) as KeyRow | undefined;
  if (!row) return null;
  const stored = Buffer.from(row.key_hash, 'hex');
  const offered = hashKey(presented);
  if (stored.length !== offered.length || !timingSafeEqual(stored, offered)) return null;
  return {
    id: row.id,
    label: row.label,
    scopes: new Set(parseScopes(row.scopes)),
    externalSystem: row.external_system,
    createdBy: row.created_by,
  };
}

export function touchApiKey(id: string): void {
  const nowMs = Date.now();
  if (nowMs - (lastUsedWrites.get(id) ?? 0) < LAST_USED_THROTTLE_MS) return;
  lastUsedWrites.set(id, nowMs);
  getDatabase().prepare('UPDATE api_keys SET last_used_at = ? WHERE id = ?').run(now(), id);
}

/**
 * The active staff account behind a request. When `createdBy` is named it must
 * remain active; never escalate a deactivated creator's key to an owner.
 */
export function accountableUserId(createdBy: string | null): string | null {
  const db = getDatabase();
  if (createdBy) {
    const creator = db
      .prepare('SELECT id FROM users WHERE id = ? AND is_active = 1')
      .get(createdBy) as { id: string } | undefined;
    return creator?.id ?? null;
  }
  const owner = db
    .prepare(
      "SELECT id FROM users WHERE role = 'owner' AND is_active = 1 ORDER BY created_at, id LIMIT 1",
    )
    .get() as { id: string } | undefined;
  return owner?.id ?? null;
}
