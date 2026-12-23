/** Named tokens of the local MCP server. The secret is shown once; only a salted hash is stored. */
import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import {
  MAX_MCP_LABEL_LENGTH,
  MAX_MCP_TOKENS,
  MCP_TOKEN_DEFAULT_DAYS,
  MCP_TOKEN_MAX_DAYS,
  isMcpAccess,
  type McpAccess,
  type McpTokenSummary,
} from '../../../shared/ai-mcp';
import { isPermissionId, type PermissionId } from '../../../shared/permissions';
import { getDatabase, getSettingValue, now, upsertSettings, withTxn } from '../../db';
import { getAiMcpBindError, getAiMcpPort } from '../../server-state';
import { cancelPendingForMcpToken } from '../ai/confirmations/store';
import { AiError } from '../ai-error';
import { getReadOnlyAiToolPermissionIds } from '../ai-tools';
import { recordAudit } from '../audit-log';
import { resolveEffectivePermissions } from '../authorization';

const TOKEN_PREFIX = 'flo_mcp_';
const TOKEN_RE = /^flo_mcp_([0-9a-f]{12})_[0-9a-f]{64}$/;
const LAST_USED_THROTTLE_MS = 60_000;

type TokenRow = {
  id: string;
  label: string;
  token_hash: string;
  user_id: string;
  access: McpAccess;
  permissions_json: string;
  created_at: string;
  expires_at: string | null;
  last_used_at: string | null;
};

export type AiMcpStatus = {
  enabled: boolean;
  tenantId: string | null;
  tokens: McpTokenSummary[];
  /** Permissions a lookups token can use; the others need a wider access level. */
  lookupPermissions: PermissionId[];
  endpointPath: '/mcp';
  endpointUrl: string | null;
  bindError: string | null;
};

export type VerifiedAiMcpAuth = {
  tokenId: string;
  label: string;
  access: McpAccess;
  tenantId: string;
  userId: string;
  role: string;
  allowedPermissions: ReadonlySet<PermissionId>;
};

export type AiMcpAuthResult =
  | { ok: true; auth: VerifiedAiMcpAuth }
  | { ok: false; statusCode: 401 | 403; reasonCode: string; error: string };

const lastUsedWrites = new Map<string, number>();

export function isAiMcpEnabled(): boolean {
  return getSettingValue('ai_mcp_enabled') === 'true';
}

const hashWithSalt = (token: string, salt: string): string =>
  createHash('sha256').update(`${salt}:${token}`).digest('hex');

function sameText(left: string, right: string): boolean {
  const a = Buffer.from(left, 'utf8');
  const b = Buffer.from(right, 'utf8');
  return a.length === b.length && timingSafeEqual(a, b);
}

function parsePermissions(raw: string): PermissionId[] {
  try {
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? parsed.filter(isPermissionId) : [];
  } catch {
    return [];
  }
}

function rows(): TokenRow[] {
  return getDatabase()
    .prepare('SELECT * FROM ai_mcp_tokens ORDER BY created_at, rowid')
    .all() as TokenRow[];
}

function rowById(id: string): TokenRow | undefined {
  return getDatabase().prepare('SELECT * FROM ai_mcp_tokens WHERE id = ?').get(id) as
    | TokenRow
    | undefined;
}

const expired = (row: TokenRow): boolean => row.expires_at !== null && row.expires_at <= now();

/** The token's permissions as they stand now; null when its staff member can no longer use it. */
function liveScope(row: TokenRow): { role: string; permissions: PermissionId[] } | null {
  const effective = resolveEffectivePermissions(row.user_id);
  if (!effective?.permissionIds.has('ai.use')) return null;
  return {
    role: effective.role,
    permissions: parsePermissions(row.permissions_json).filter((id) =>
      effective.permissionIds.has(id),
    ),
  };
}

function summary(row: TokenRow): McpTokenSummary {
  const scope = liveScope(row);
  const user = getDatabase().prepare('SELECT name FROM users WHERE id = ?').get(row.user_id) as
    | { name: string | null }
    | undefined;
  return {
    id: row.id,
    label: row.label,
    hint: `${TOKEN_PREFIX}${row.id}`,
    access: row.access,
    permissions: scope?.permissions ?? [],
    user_id: row.user_id,
    user_name: user?.name ?? null,
    created_at: row.created_at,
    expires_at: row.expires_at,
    last_used_at: row.last_used_at,
    active: scope !== null && !expired(row),
  };
}

export function getAiMcpStatus(): AiMcpStatus {
  const enabled = isAiMcpEnabled();
  const port = getAiMcpPort();
  return {
    enabled,
    tenantId: getSettingValue('ai_mcp_tenant_id') || null,
    tokens: rows().map(summary),
    lookupPermissions: [...getReadOnlyAiToolPermissionIds()],
    endpointPath: '/mcp',
    endpointUrl: enabled && port !== null ? `http://127.0.0.1:${port}/mcp` : null,
    bindError: enabled && port === null ? getAiMcpBindError() : null,
  };
}

function normalizeLabel(value: unknown): string {
  const label = typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '';
  if (!label || label.length > MAX_MCP_LABEL_LENGTH) {
    throw new AiError(400, `Name the token in at most ${MAX_MCP_LABEL_LENGTH} characters`);
  }
  return label;
}

function normalizeAccess(value: unknown): McpAccess {
  if (!isMcpAccess(value)) throw new AiError(400, 'Choose what the token may do');
  return value;
}

function normalizePermissions(actorId: string, value: unknown, access: McpAccess): PermissionId[] {
  const held = resolveEffectivePermissions(actorId);
  if (!held?.permissionIds.has('ai.use')) {
    throw new AiError(403, 'You need the ai.use permission to manage the local MCP server');
  }
  if (!Array.isArray(value) || value.length === 0) {
    throw new AiError(400, 'permissions must be a non-empty list');
  }
  const lookups = new Set(getReadOnlyAiToolPermissionIds());
  const picked = new Set<PermissionId>(['ai.use']);
  for (const id of value) {
    if (!isPermissionId(id) || (access === 'lookups' && !lookups.has(id))) {
      throw new AiError(400, `Unsupported MCP permission: ${String(id).slice(0, 64)}`);
    }
    if (!held.permissionIds.has(id)) {
      throw new AiError(403, `You need the ${id} permission to grant it to local MCP`);
    }
    picked.add(id);
  }
  return [...picked];
}

function normalizeExpiry(value: unknown): string | null {
  if (value === null) return null;
  const days = value === undefined ? MCP_TOKEN_DEFAULT_DAYS : value;
  if (
    typeof days !== 'number' ||
    !Number.isInteger(days) ||
    days < 1 ||
    days > MCP_TOKEN_MAX_DAYS
  ) {
    throw new AiError(400, `Expiry must be 1 to ${MCP_TOKEN_MAX_DAYS} days, or none`);
  }
  return new Date(Date.now() + days * 86_400_000).toISOString().replace('T', ' ').slice(0, 19);
}

export type McpTokenInput = {
  label?: unknown;
  access?: unknown;
  permissions?: unknown;
  expires_in_days?: unknown;
};

function insertToken(actorId: string, input: McpTokenInput): { row: TokenRow; token: string } {
  const label = normalizeLabel(input.label);
  const access = normalizeAccess(input.access);
  const permissions = normalizePermissions(actorId, input.permissions, access);
  const expiresAt = normalizeExpiry(input.expires_in_days);
  if (rows().length >= MAX_MCP_TOKENS) {
    throw new AiError(409, `At most ${MAX_MCP_TOKENS} tokens can exist. Revoke one first`);
  }
  const id = randomBytes(6).toString('hex');
  const token = `${TOKEN_PREFIX}${id}_${randomBytes(32).toString('hex')}`;
  const salt = randomBytes(16).toString('hex');
  getDatabase()
    .prepare(
      `INSERT INTO ai_mcp_tokens
         (id, label, token_hash, user_id, access, permissions_json, created_at, expires_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      id,
      label,
      `${salt}:${hashWithSalt(token, salt)}`,
      actorId,
      access,
      JSON.stringify(permissions),
      now(),
      expiresAt,
    );
  recordAudit({
    action: 'ai_mcp_token.created',
    entityId: id,
    entityName: label,
    details: { access, permissions, expires: expiresAt },
    actor: { type: 'staff', id: actorId },
    events: null,
  });
  return { row: rowById(id)!, token };
}

export function createMcpToken(
  actorId: string,
  input: McpTokenInput,
): { summary: McpTokenSummary; token: string } {
  return withTxn(() => {
    const created = insertToken(actorId, input);
    return { summary: summary(created.row), token: created.token };
  });
}

/** Changes a token's name, access or permissions. Only its own staff member may, so it never escalates. */
export function updateMcpToken(actorId: string, id: string, input: McpTokenInput): McpTokenSummary {
  return withTxn(() => {
    const row = rowById(id);
    if (!row) throw new AiError(404, 'Token not found');
    if (row.user_id !== actorId) {
      throw new AiError(403, 'Only the person who created this token can change it');
    }
    const label = input.label === undefined ? row.label : normalizeLabel(input.label);
    const access = input.access === undefined ? row.access : normalizeAccess(input.access);
    const permissions = normalizePermissions(
      actorId,
      input.permissions ?? liveScope(row)?.permissions,
      access,
    );
    const expiresAt =
      input.expires_in_days === undefined ? row.expires_at : normalizeExpiry(input.expires_in_days);
    getDatabase()
      .prepare(
        `UPDATE ai_mcp_tokens SET label = ?, access = ?, permissions_json = ?, expires_at = ?
         WHERE id = ?`,
      )
      .run(label, access, JSON.stringify(permissions), expiresAt, id);
    recordAudit({
      action: 'ai_mcp_token.updated',
      entityId: id,
      entityName: label,
      details: { access, permissions, expires: expiresAt },
      actor: { type: 'staff', id: actorId },
      events: null,
    });
    return summary(rowById(id)!);
  });
}

/** Ends every token of a staff member who is archived, so a restore brings none back. */
export function revokeMcpTokensOfUser(userId: string): void {
  const rows = getDatabase()
    .prepare('SELECT id, label FROM ai_mcp_tokens WHERE user_id = ?')
    .all(userId) as Pick<TokenRow, 'id' | 'label'>[];
  for (const row of rows) endToken(row);
}

function endToken(row: Pick<TokenRow, 'id' | 'label'>, actorId?: string): void {
  getDatabase().prepare('DELETE FROM ai_mcp_tokens WHERE id = ?').run(row.id);
  cancelPendingForMcpToken(row.id);
  recordAudit({
    action: 'ai_mcp_token.revoked',
    entityId: row.id,
    entityName: row.label,
    ...(actorId ? { actor: { type: 'staff' as const, id: actorId } } : {}),
    events: null,
  });
}

export function revokeMcpToken(actorId: string, id: string): void {
  withTxn(() => {
    const row = rowById(id);
    if (!row) throw new AiError(404, 'Token not found');
    endToken(row, actorId);
  });
}

export function validateAiMcpConfigInput(actorId: string, enabled: unknown): boolean {
  if (typeof enabled !== 'boolean') throw new AiError(400, 'enabled must be a boolean');
  if (enabled && !resolveEffectivePermissions(actorId)?.permissionIds.has('ai.use')) {
    throw new AiError(403, 'You need the ai.use permission to manage the local MCP server');
  }
  return enabled;
}

/** Switches the server. The first switch-on also makes a lookups token, returned once. */
export function configureAiMcp(
  actorId: string,
  input: { enabled: boolean; port?: number },
): { token: string | null } {
  return withTxn(() => {
    if (!input.enabled) {
      const wasEnabled = isAiMcpEnabled();
      upsertSettings({ ai_mcp_enabled: 'false' });
      if (wasEnabled) {
        recordAudit({
          action: 'ai_mcp.disabled',
          entityId: 'local_mcp',
          actor: { type: 'staff', id: actorId },
          events: null,
        });
      }
      return { token: null };
    }
    const tenantId = getSettingValue('ai_mcp_tenant_id')?.trim() || `store_${randomUUID()}`;
    upsertSettings({
      ai_mcp_enabled: 'true',
      ai_mcp_tenant_id: tenantId,
      ...(input.port ? { ai_mcp_port: String(input.port) } : {}),
    });
    const held = resolveEffectivePermissions(actorId)?.permissionIds;
    const minted =
      rows().length === 0
        ? insertToken(actorId, {
            label: 'Local MCP',
            access: 'lookups',
            permissions: getReadOnlyAiToolPermissionIds().filter((id) => held?.has(id)),
          })
        : null;
    recordAudit({
      action: 'ai_mcp.enabled',
      entityId: 'local_mcp',
      details: { tenant_id: tenantId, initial_mint: minted !== null },
      actor: { type: 'staff', id: actorId },
      events: null,
    });
    return { token: minted?.token ?? null };
  });
}

function bearerToken(header: string | undefined): string | null {
  if (typeof header !== 'string') return null;
  const trimmed = header.trim();
  if (trimmed.slice(0, 6).toLowerCase() !== 'bearer') return null;
  const separator = trimmed.charCodeAt(6);
  if (separator !== 0x20 && separator !== 0x09) return null;
  return trimmed.slice(7).trim() || null;
}

const refuse = (
  reasonCode: string,
  error = 'Invalid or expired MCP bearer token',
  statusCode: 401 | 403 = 401,
): AiMcpAuthResult => ({ ok: false, statusCode, reasonCode, error });

/** The token's identity as it stands now, or null once it is revoked, expired or its person left. */
export function resolveMcpToken(id: string): VerifiedAiMcpAuth | null {
  const row = rowById(id);
  if (!row || expired(row)) return null;
  const scope = liveScope(row);
  if (!scope) return null;
  return {
    tokenId: row.id,
    label: row.label,
    access: row.access,
    tenantId: (getSettingValue('ai_mcp_tenant_id') || '').trim(),
    userId: row.user_id,
    role: scope.role,
    allowedPermissions: new Set(scope.permissions),
  };
}

export function authenticateAiMcpBearerToken(
  authHeader: string | undefined,
  tenantHeader?: string,
): AiMcpAuthResult {
  if (!isAiMcpEnabled()) return refuse('mcp_disabled', 'Local MCP server is disabled');
  const presented = bearerToken(authHeader);
  if (!presented) return refuse('missing_bearer', 'Bearer token required');
  const id = TOKEN_RE.exec(presented)?.[1];
  const row = id ? rowById(id) : undefined;
  if (!row) return refuse('invalid_token');
  const [salt, expected] = row.token_hash.split(':');
  if (!salt || !expected || !sameText(expected, hashWithSalt(presented, salt))) {
    return refuse('invalid_token');
  }
  if (expired(row)) return refuse('expired_token');
  const auth = resolveMcpToken(row.id);
  if (!auth) {
    return refuse(
      'inactive_or_unpermitted_actor',
      'MCP token principal is no longer active or authorized',
    );
  }
  if (!auth.tenantId) return refuse('missing_tenant_binding', 'Invalid MCP configuration');
  if (tenantHeader?.trim() && !sameText(tenantHeader.trim(), auth.tenantId)) {
    return refuse('tenant_mismatch', 'Tenant scope mismatch', 403);
  }
  const nowMs = Date.now();
  if (nowMs - (lastUsedWrites.get(row.id) ?? 0) >= LAST_USED_THROTTLE_MS) {
    lastUsedWrites.set(row.id, nowMs);
    getDatabase()
      .prepare('UPDATE ai_mcp_tokens SET last_used_at = ? WHERE id = ?')
      .run(now(), row.id);
  }
  return { ok: true, auth };
}
