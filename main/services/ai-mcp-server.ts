import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { AI_TOOL_MAX_CALL_ARGS_BYTES, AI_TOOL_RESULT_MAX_BYTES } from '../../shared/ai';
import { isPermissionId, type PermissionId } from '../../shared/permissions';
import { getSettingValue, now, upsertSettings, withTxn } from '../db';
import { getAiMcpBindError, getAiMcpPort, getAppVersion } from '../server-state';
import { AiError } from './ai-error';
import {
  executeReadOnlyAiTool,
  getPermittedReadOnlyAiTools,
  getReadOnlyAiToolPermissionIds,
  sanitizeToolName,
  serializeBoundedJsonPayload,
} from './ai-tools';
import { recordAudit, recordStandaloneAudit } from './audit-log';
import { hasPermission, resolveEffectivePermissions } from './authorization';

export const AI_MCP_SERVER_NAME = 'flocafe-local-mcp';
export const AI_MCP_PROTOCOL_VERSIONS = ['2025-06-18', '2025-03-26'] as const;
export const AI_MCP_MAX_BATCH_SIZE = 10;
export const AI_MCP_TOKEN_PREFIX = 'flo_mcp_';
export const AI_MCP_BODY_LIMIT = '64kb';
export const AI_MCP_TENANT_HEADER = 'x-flocafe-tenant-id';

const MCP_TOOL_CALL_WINDOW_MS = 60_000;
const DEFAULT_MCP_TOOL_CALL_LIMIT = 60;
const toolCallWindows = new Map<string, { count: number; resetAt: number; audited: boolean }>();
let mcpToolCallLimit = DEFAULT_MCP_TOOL_CALL_LIMIT;

export function resetAiMcpToolCallBudgetForTests(limit?: number): void {
  mcpToolCallLimit = limit ?? DEFAULT_MCP_TOOL_CALL_LIMIT;
  toolCallWindows.clear();
}

function consumeMcpToolCallBudget(tokenId: string): { allowed: boolean; shouldAudit: boolean } {
  const nowMs = Date.now();
  if (toolCallWindows.size >= 100) {
    for (const [key, entry] of toolCallWindows.entries()) {
      if (entry.resetAt <= nowMs) toolCallWindows.delete(key);
    }
  }
  let entry = toolCallWindows.get(tokenId);
  if (!entry || nowMs >= entry.resetAt) {
    entry = { count: 0, resetAt: nowMs + MCP_TOOL_CALL_WINDOW_MS, audited: false };
    toolCallWindows.set(tokenId, entry);
  }
  entry.count += 1;
  if (entry.count <= mcpToolCallLimit) {
    return { allowed: true, shouldAudit: false };
  }
  const shouldAudit = !entry.audited;
  entry.audited = true;
  return { allowed: false, shouldAudit };
}

function extractBearerToken(authHeader: string | undefined): string | null {
  if (typeof authHeader !== 'string') return null;
  const trimmed = authHeader.trim();
  if (trimmed.length <= 7) return null;
  if (trimmed.slice(0, 6).toLowerCase() !== 'bearer') return null;
  const sep = trimmed.charCodeAt(6);
  if (sep !== 0x20 && sep !== 0x09) return null;
  const token = trimmed.slice(7).trim();
  return token.length > 0 ? token : null;
}

const TOKEN_FORMAT_RE = /^flo_mcp_[0-9a-f]{12}_[0-9a-f]{64}$/;
const STORED_TOKEN_HASH_RE = /^[0-9a-f]{32}:[0-9a-f]{64}$/;
const LOOPBACK_HOST_RE = /^127\.0\.0\.1(?::(\d{1,5}))?$/;

export const JSON_RPC_ERRORS = {
  PARSE_ERROR: -32700,
  INVALID_REQUEST: -32600,
  METHOD_NOT_FOUND: -32601,
  INVALID_PARAMS: -32602,
  INTERNAL_ERROR: -32603,
} as const;

export type JsonRpcId = string | number | null;

export type JsonRpcErrorResponse = {
  jsonrpc: '2.0';
  id: JsonRpcId;
  error: {
    code: number;
    message: string;
  };
};

export type JsonRpcSuccessResponse = {
  jsonrpc: '2.0';
  id: JsonRpcId;
  result: Record<string, unknown>;
};

export type JsonRpcResponse = JsonRpcSuccessResponse | JsonRpcErrorResponse;

export type AiMcpStatus = {
  enabled: boolean;
  configured: boolean;
  tokenHint: string | null;
  tokenCreatedAt: string | null;
  tenantId: string | null;
  boundRole: string | null;
  allowedPermissions: PermissionId[];
  availableTools: string[];
  endpointPath: '/mcp';
  endpointUrl: string | null;
  bindError: string | null;
};

export type VerifiedAiMcpAuth = {
  tokenId: string;
  tenantId: string;
  userId: string;
  role: string;
  allowedPermissions: ReadonlySet<PermissionId>;
};

export type AiMcpAuthResult =
  | { ok: true; auth: VerifiedAiMcpAuth }
  | { ok: false; statusCode: 401 | 403; reasonCode: string; error: string };

export function jsonRpcError(id: JsonRpcId, code: number, message: string): JsonRpcErrorResponse {
  return { jsonrpc: '2.0', id, error: { code, message } };
}

export function isStrictLoopbackAddress(address: string | undefined | null): boolean {
  if (!address || typeof address !== 'string') return false;
  return address.trim() === '127.0.0.1';
}

export function isValidLoopbackHostHeader(host: string | undefined): boolean {
  if (typeof host !== 'string') return false;
  const trimmed = host.trim();
  if (!trimmed) return false;
  const match = LOOPBACK_HOST_RE.exec(trimmed);
  if (!match) return false;
  if (match[1] !== undefined) {
    const port = Number(match[1]);
    if (!Number.isInteger(port) || port < 1 || port > 65535) return false;
  }
  return true;
}

export function isValidLoopbackOriginHeader(origin: string | undefined): boolean {
  if (origin === undefined || origin === '') return true;
  if (typeof origin !== 'string') return false;
  try {
    const parsed = new URL(origin);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
    if (parsed.username || parsed.password) return false;
    return parsed.hostname === '127.0.0.1';
  } catch {
    return false;
  }
}

export function isAiMcpEnabled(): boolean {
  return getSettingValue('ai_mcp_enabled') === 'true';
}

export function getPersistedAiMcpPort(): number | null {
  const raw = (getSettingValue('ai_mcp_port') || '').trim();
  if (!/^\d+$/.test(raw)) return null;
  const port = Number(raw);
  return Number.isInteger(port) && port >= 1024 && port <= 65535 ? port : null;
}

function readStoredPermissions(): PermissionId[] {
  const raw = getSettingValue('ai_mcp_allowed_permissions');
  if (!raw) return [];
  const validSet = new Set<PermissionId>(getReadOnlyAiToolPermissionIds());
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is PermissionId => isPermissionId(item) && validSet.has(item),
    );
  } catch {
    return [];
  }
}

function hashTokenWithSalt(token: string, saltHex: string): string {
  return createHash('sha256').update(`${saltHex}:${token}`).digest('hex');
}

function mintTokenMaterial(): {
  rawToken: string;
  tokenId: string;
  tokenHint: string;
  saltedHash: string;
} {
  const tokenId = randomBytes(6).toString('hex');
  const secret = randomBytes(32).toString('hex');
  const rawToken = `${AI_MCP_TOKEN_PREFIX}${tokenId}_${secret}`;
  const salt = randomBytes(16).toString('hex');
  const saltedHash = `${salt}:${hashTokenWithSalt(rawToken, salt)}`;
  return {
    rawToken,
    tokenId,
    tokenHint: `${AI_MCP_TOKEN_PREFIX}${tokenId}`,
    saltedHash,
  };
}

function resolveActorPermissionsForMcp(
  actorId: string,
  requested?: unknown,
): {
  role: string;
  permissions: PermissionId[];
} {
  const effective = resolveEffectivePermissions(actorId);
  if (!effective) {
    throw new AiError(403, 'Active staff account required');
  }
  if (!effective.permissionIds.has('ai.use')) {
    throw new AiError(403, 'You need the ai.use permission to manage the local MCP server');
  }

  const readOnlyPerms = getReadOnlyAiToolPermissionIds();
  const readOnlySet = new Set<PermissionId>(readOnlyPerms);

  if (requested === undefined) {
    return {
      role: effective.role,
      permissions: readOnlyPerms.filter((perm) => effective.permissionIds.has(perm)),
    };
  }

  if (!Array.isArray(requested) || requested.length === 0) {
    throw new AiError(400, 'permissions must be a non-empty list of read-only AI permissions');
  }

  const normalized = new Set<PermissionId>(['ai.use']);
  for (const entry of requested) {
    if (!isPermissionId(entry) || !readOnlySet.has(entry)) {
      throw new AiError(400, `Unsupported MCP permission: ${String(entry)}`);
    }
    if (!hasPermission(actorId, entry)) {
      throw new AiError(403, `You need the ${entry} permission to grant it to local MCP`);
    }
    normalized.add(entry);
  }

  return { role: effective.role, permissions: [...normalized] };
}

function ensureTenantId(): string {
  const existing = getSettingValue('ai_mcp_tenant_id')?.trim();
  if (existing) return existing;
  return `store_${randomUUID()}`;
}

function isValidStoredTokenHash(storedHash: string | null | undefined): boolean {
  return Boolean(storedHash && STORED_TOKEN_HASH_RE.test(storedHash));
}

export function getAiMcpStatus(): AiMcpStatus {
  const enabled = isAiMcpEnabled();
  const tokenHash = getSettingValue('ai_mcp_token_hash');
  const configured = isValidStoredTokenHash(tokenHash);
  const tokenHint = configured ? getSettingValue('ai_mcp_token_hint') || null : null;
  const tokenCreatedAt = configured ? getSettingValue('ai_mcp_token_created_at') || null : null;
  const tenantId = getSettingValue('ai_mcp_tenant_id') || null;
  const boundUserId = getSettingValue('ai_mcp_bound_user_id') || '';
  const boundRole = configured ? getSettingValue('ai_mcp_bound_role') || null : null;
  const storedPerms = readStoredPermissions();
  const effectiveUser = boundUserId ? resolveEffectivePermissions(boundUserId) : null;
  const effectivePermSet =
    configured && effectiveUser
      ? new Set<PermissionId>(storedPerms.filter((perm) => effectiveUser.permissionIds.has(perm)))
      : new Set<PermissionId>();
  const availableTools =
    configured && boundUserId && effectiveUser
      ? getPermittedReadOnlyAiTools(boundUserId, effectivePermSet).map((tool) => tool.name)
      : [];

  const listeningPort = getAiMcpPort();
  const endpointUrl =
    enabled && listeningPort !== null ? `http://127.0.0.1:${listeningPort}/mcp` : null;
  const bindError = enabled && listeningPort === null ? getAiMcpBindError() : null;

  return {
    enabled,
    configured,
    tokenHint,
    tokenCreatedAt,
    tenantId,
    boundRole,
    allowedPermissions: [...effectivePermSet],
    availableTools,
    endpointPath: '/mcp',
    endpointUrl,
    bindError,
  };
}

export function validateAiMcpConfigInput(
  actorId: string,
  input: { enabled: unknown; permissions?: unknown },
): boolean {
  if (typeof input.enabled !== 'boolean') {
    throw new AiError(400, 'enabled must be a boolean');
  }
  if (input.enabled) {
    resolveActorPermissionsForMcp(actorId, input.permissions);
  }
  return input.enabled;
}

export function configureAiMcp(
  actorId: string,
  input: { enabled: unknown; permissions?: unknown; port?: number },
): { status: AiMcpStatus; token: string | null } {
  if (typeof input.enabled !== 'boolean') {
    throw new AiError(400, 'enabled must be a boolean');
  }
  const enable = input.enabled;

  return withTxn(() => {
    const wasEnabled = isAiMcpEnabled();
    const existingHash = getSettingValue('ai_mcp_token_hash');
    const hasExistingToken = isValidStoredTokenHash(existingHash);

    if (!enable) {
      upsertSettings({ ai_mcp_enabled: 'false' });
      if (wasEnabled) {
        recordAudit({
          action: 'ai_mcp.disabled',
          entityId: 'local_mcp',
          details: { tenant_id: getSettingValue('ai_mcp_tenant_id') || null },
          actor: { type: 'staff', id: actorId },
          events: null,
        });
      }
      return { status: getAiMcpStatus(), token: null };
    }

    const existingBoundUserId = (getSettingValue('ai_mcp_bound_user_id') || '').trim();
    const existingPerms = readStoredPermissions().filter((perm) => hasPermission(actorId, perm));
    const preserveExistingScope =
      hasExistingToken &&
      input.permissions === undefined &&
      existingBoundUserId === actorId &&
      existingPerms.length > 0;
    const { role, permissions } = resolveActorPermissionsForMcp(
      actorId,
      preserveExistingScope ? existingPerms : input.permissions,
    );
    const tenantId = ensureTenantId();
    let mintedToken: string | null = null;
    const updates: Record<string, string> = {
      ai_mcp_enabled: 'true',
      ai_mcp_tenant_id: tenantId,
      ai_mcp_bound_user_id: actorId,
      ai_mcp_bound_role: role,
      ai_mcp_allowed_permissions: JSON.stringify(permissions),
      ...(typeof input.port === 'number' &&
      Number.isInteger(input.port) &&
      input.port >= 1024 &&
      input.port <= 65535
        ? { ai_mcp_port: String(input.port) }
        : {}),
    };

    const mustMintToken = !hasExistingToken || existingBoundUserId !== actorId;
    if (mustMintToken) {
      const minted = mintTokenMaterial();
      mintedToken = minted.rawToken;
      updates.ai_mcp_token_hash = minted.saltedHash;
      updates.ai_mcp_token_id = minted.tokenId;
      updates.ai_mcp_token_hint = minted.tokenHint;
      updates.ai_mcp_token_created_at = now();
    }

    upsertSettings(updates);
    recordAudit({
      action: 'ai_mcp.enabled',
      entityId: 'local_mcp',
      details: {
        tenant_id: tenantId,
        bound_role: role,
        permissions_count: permissions.length,
        initial_mint: mintedToken !== null,
      },
      actor: { type: 'staff', id: actorId },
      events: null,
    });
    return { status: getAiMcpStatus(), token: mintedToken };
  });
}

export function rotateAiMcpToken(
  actorId: string,
  input: { permissions?: unknown } = {},
): { status: AiMcpStatus; token: string } {
  return withTxn(() => {
    const existingBoundUserId = (getSettingValue('ai_mcp_bound_user_id') || '').trim();
    const existingPerms = readStoredPermissions().filter((perm) => hasPermission(actorId, perm));
    const preserveExistingScope =
      input.permissions === undefined &&
      existingBoundUserId === actorId &&
      existingPerms.length > 0;
    const { role, permissions } = resolveActorPermissionsForMcp(
      actorId,
      preserveExistingScope ? existingPerms : input.permissions,
    );
    const tenantId = ensureTenantId();
    const minted = mintTokenMaterial();

    upsertSettings({
      ai_mcp_token_hash: minted.saltedHash,
      ai_mcp_token_id: minted.tokenId,
      ai_mcp_token_hint: minted.tokenHint,
      ai_mcp_token_created_at: now(),
      ai_mcp_bound_user_id: actorId,
      ai_mcp_bound_role: role,
      ai_mcp_allowed_permissions: JSON.stringify(permissions),
      ai_mcp_tenant_id: tenantId,
    });

    recordAudit({
      action: 'ai_mcp.rotated',
      entityId: minted.tokenId,
      details: {
        tenant_id: tenantId,
        bound_role: role,
        permissions_count: permissions.length,
      },
      actor: { type: 'staff', id: actorId },
      events: null,
    });

    return { status: getAiMcpStatus(), token: minted.rawToken };
  });
}

function timingSafeStringEquals(left: string, right: string): boolean {
  const leftBuf = Buffer.from(left, 'utf8');
  const rightBuf = Buffer.from(right, 'utf8');
  if (leftBuf.length !== rightBuf.length) return false;
  return timingSafeEqual(leftBuf, rightBuf);
}

export function authenticateAiMcpBearerToken(
  authHeader: string | undefined,
  tenantHeader?: string | undefined,
): AiMcpAuthResult {
  if (!isAiMcpEnabled()) {
    return {
      ok: false,
      statusCode: 401,
      reasonCode: 'mcp_disabled',
      error: 'Local MCP server is disabled',
    };
  }
  const presented = extractBearerToken(authHeader);
  if (!presented) {
    return {
      ok: false,
      statusCode: 401,
      reasonCode: 'missing_bearer',
      error: 'Bearer token required',
    };
  }
  if (!TOKEN_FORMAT_RE.test(presented)) {
    return {
      ok: false,
      statusCode: 401,
      reasonCode: 'invalid_token',
      error: 'Invalid or expired MCP bearer token',
    };
  }

  const storedHash = getSettingValue('ai_mcp_token_hash') || '';
  const separator = storedHash.indexOf(':');
  if (separator <= 0) {
    return {
      ok: false,
      statusCode: 401,
      reasonCode: 'token_not_configured',
      error: 'Invalid or expired MCP bearer token',
    };
  }
  const salt = storedHash.slice(0, separator);
  const expectedHex = storedHash.slice(separator + 1);
  if (!/^[0-9a-f]{32}$/.test(salt) || !/^[0-9a-f]{64}$/.test(expectedHex)) {
    return {
      ok: false,
      statusCode: 401,
      reasonCode: 'token_corrupt',
      error: 'Invalid or expired MCP bearer token',
    };
  }

  const expectedBuf = Buffer.from(expectedHex, 'hex');
  const actualBuf = Buffer.from(hashTokenWithSalt(presented, salt), 'hex');
  if (expectedBuf.length !== actualBuf.length || !timingSafeEqual(expectedBuf, actualBuf)) {
    return {
      ok: false,
      statusCode: 401,
      reasonCode: 'invalid_token',
      error: 'Invalid or expired MCP bearer token',
    };
  }

  const tenantId = (getSettingValue('ai_mcp_tenant_id') || '').trim();
  if (!tenantId) {
    return {
      ok: false,
      statusCode: 401,
      reasonCode: 'missing_tenant_binding',
      error: 'Invalid MCP configuration',
    };
  }

  if (typeof tenantHeader === 'string' && tenantHeader.trim().length > 0) {
    if (!timingSafeStringEquals(tenantHeader.trim(), tenantId)) {
      return {
        ok: false,
        statusCode: 403,
        reasonCode: 'tenant_mismatch',
        error: 'Tenant scope mismatch',
      };
    }
  }

  const boundUserId = (getSettingValue('ai_mcp_bound_user_id') || '').trim();
  const effective = boundUserId ? resolveEffectivePermissions(boundUserId) : null;
  if (!effective || !effective.permissionIds.has('ai.use')) {
    return {
      ok: false,
      statusCode: 401,
      reasonCode: 'inactive_or_unpermitted_actor',
      error: 'MCP token principal is no longer active or authorized',
    };
  }

  const storedPerms = readStoredPermissions();
  const allowedPermissions = new Set<PermissionId>(
    storedPerms.filter((perm) => effective.permissionIds.has(perm)),
  );
  const tokenId = (getSettingValue('ai_mcp_token_id') || 'local_mcp').trim();

  return {
    ok: true,
    auth: {
      tokenId,
      tenantId,
      userId: effective.userId,
      role: effective.role,
      allowedPermissions,
    },
  };
}

function serializeBoundedToolPayload(
  payload: Record<string, unknown>,
  toolName: string,
  tenantId: string,
): string {
  return serializeBoundedJsonPayload(
    payload,
    { ok: payload.ok === true, tool: toolName, tenant_id: tenantId },
    AI_TOOL_RESULT_MAX_BYTES,
  );
}

function recordMcpToolAudit(
  auth: VerifiedAiMcpAuth,
  toolName: string,
  outcome: 'success' | 'denied' | 'failure' | 'rate_limited',
  reasonCode?: string,
): void {
  const safeTool = sanitizeToolName(toolName, 'unknown');
  recordStandaloneAudit({
    action: 'ai_mcp.tool_called',
    entityId: safeTool,
    outcome,
    source: 'ai',
    actor: {
      type: 'api_key',
      id: auth.tokenId,
      name: 'Local MCP',
      role: auth.role,
    },
    details: {
      tool_name: safeTool,
      tenant_id: auth.tenantId,
      bound_user_id: auth.userId,
      token_id: auth.tokenId,
      ...(reasonCode ? { reason_code: reasonCode } : {}),
    },
    events: null,
  });
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function isValidJsonRpcId(value: unknown): value is JsonRpcId {
  return (
    value === null ||
    typeof value === 'string' ||
    (typeof value === 'number' && Number.isFinite(value))
  );
}

function handleSingleAiMcpJsonRpc(
  body: unknown,
  auth: VerifiedAiMcpAuth,
): { statusCode: number; body: JsonRpcResponse | null } {
  if (!isPlainObject(body)) {
    return {
      statusCode: 400,
      body: jsonRpcError(null, JSON_RPC_ERRORS.INVALID_REQUEST, 'Invalid Request'),
    };
  }

  const hasId = Object.prototype.hasOwnProperty.call(body, 'id') && body.id !== undefined;
  if (hasId && !isValidJsonRpcId(body.id)) {
    return {
      statusCode: 400,
      body: jsonRpcError(null, JSON_RPC_ERRORS.INVALID_REQUEST, 'Invalid request id'),
    };
  }
  const reqId: JsonRpcId = hasId ? (body.id as JsonRpcId) : null;

  if (body.jsonrpc !== '2.0' || typeof body.method !== 'string' || !body.method.trim()) {
    return {
      statusCode: 400,
      body: jsonRpcError(reqId, JSON_RPC_ERRORS.INVALID_REQUEST, 'Invalid Request'),
    };
  }

  // JSON-RPC 2.0 §4.1: notifications (requests without id) must not receive error or result replies.
  if (!hasId) {
    return { statusCode: 202, body: null };
  }

  const method = body.method.trim();
  const params = body.params;
  if (params !== undefined && !isPlainObject(params)) {
    return {
      statusCode: 200,
      body: jsonRpcError(reqId, JSON_RPC_ERRORS.INVALID_PARAMS, 'params must be an object'),
    };
  }

  if (method === 'notifications/initialized') {
    return { statusCode: 200, body: { jsonrpc: '2.0', id: reqId, result: {} } };
  }

  if (method === 'ping') {
    return { statusCode: 200, body: { jsonrpc: '2.0', id: reqId, result: {} } };
  }

  if (method === 'initialize') {
    const requestedVersion =
      params && typeof params.protocolVersion === 'string' ? params.protocolVersion.trim() : '';
    const protocolVersion = (AI_MCP_PROTOCOL_VERSIONS as readonly string[]).includes(
      requestedVersion,
    )
      ? requestedVersion
      : AI_MCP_PROTOCOL_VERSIONS[0];
    return {
      statusCode: 200,
      body: {
        jsonrpc: '2.0',
        id: reqId,
        result: {
          protocolVersion,
          capabilities: {
            tools: { listChanged: false },
          },
          serverInfo: {
            name: AI_MCP_SERVER_NAME,
            version: getAppVersion(),
          },
        },
      },
    };
  }

  if (method === 'tools/list') {
    const tools = getPermittedReadOnlyAiTools(auth.userId, auth.allowedPermissions).map((tool) => ({
      name: tool.name,
      description: tool.description,
      inputSchema: tool.inputSchema,
    }));
    return {
      statusCode: 200,
      body: {
        jsonrpc: '2.0',
        id: reqId,
        result: { tools },
      },
    };
  }

  if (method === 'tools/call') {
    if (!params || typeof params.name !== 'string' || !params.name.trim()) {
      return {
        statusCode: 200,
        body: jsonRpcError(
          reqId,
          JSON_RPC_ERRORS.INVALID_PARAMS,
          'tools/call requires a non-empty string params.name',
        ),
      };
    }
    const toolName = params.name.trim();
    const rawArgs = params.arguments;
    if (rawArgs !== undefined && !isPlainObject(rawArgs)) {
      return {
        statusCode: 200,
        body: jsonRpcError(
          reqId,
          JSON_RPC_ERRORS.INVALID_PARAMS,
          'tools/call params.arguments must be an object',
        ),
      };
    }
    const toolArgs = (rawArgs ?? {}) as Record<string, unknown>;
    if (Buffer.byteLength(JSON.stringify(toolArgs), 'utf8') > AI_TOOL_MAX_CALL_ARGS_BYTES) {
      return {
        statusCode: 200,
        body: jsonRpcError(
          reqId,
          JSON_RPC_ERRORS.INVALID_PARAMS,
          'Tool arguments exceed maximum size',
        ),
      };
    }

    const budget = consumeMcpToolCallBudget(auth.tokenId);
    if (!budget.allowed) {
      if (budget.shouldAudit) {
        recordMcpToolAudit(auth, toolName, 'rate_limited', 'tool_call_rate_limited');
      }
      return {
        statusCode: 200,
        body: jsonRpcError(
          reqId,
          JSON_RPC_ERRORS.INVALID_REQUEST,
          'MCP tool call rate limit exceeded',
        ),
      };
    }

    try {
      const execution = executeReadOnlyAiTool(
        {
          userId: auth.userId,
          modelId: AI_MCP_SERVER_NAME,
          runId: randomUUID(),
        },
        toolName,
        toolArgs,
        auth.allowedPermissions,
      );

      if (!execution.ok) {
        if (execution.reasonCode === 'unknown_tool') {
          recordMcpToolAudit(auth, execution.toolName, 'denied', 'unknown_or_prohibited_tool');
          return {
            statusCode: 200,
            body: jsonRpcError(reqId, JSON_RPC_ERRORS.INVALID_PARAMS, execution.error),
          };
        }
        const outcome = execution.reasonCode === 'permission_denied' ? 'denied' : 'failure';
        recordMcpToolAudit(auth, execution.toolName, outcome, execution.reasonCode);
        const errorText = serializeBoundedToolPayload(
          {
            ok: false,
            tool: execution.toolName,
            tenant_id: auth.tenantId,
            error: execution.error,
            code: execution.reasonCode,
          },
          execution.toolName,
          auth.tenantId,
        );
        return {
          statusCode: 200,
          body: {
            jsonrpc: '2.0',
            id: reqId,
            result: {
              content: [{ type: 'text', text: errorText }],
              isError: true,
            },
          },
        };
      }

      recordMcpToolAudit(auth, execution.toolName, 'success');
      const successText = serializeBoundedToolPayload(
        {
          ok: true,
          tool: execution.toolName,
          tenant_id: auth.tenantId,
          data: execution.data,
        },
        execution.toolName,
        auth.tenantId,
      );
      return {
        statusCode: 200,
        body: {
          jsonrpc: '2.0',
          id: reqId,
          result: {
            content: [{ type: 'text', text: successText }],
            isError: false,
          },
        },
      };
    } catch (err) {
      recordMcpToolAudit(auth, toolName, 'failure', 'internal_error');
      console.error(
        '[AI-MCP] Tool %s failed unexpectedly: %s',
        sanitizeToolName(toolName, 'unknown'),
        err instanceof Error ? err.message : 'Unknown error',
      );
      return {
        statusCode: 500,
        body: jsonRpcError(reqId, JSON_RPC_ERRORS.INTERNAL_ERROR, 'Internal error'),
      };
    }
  }

  return {
    statusCode: 200,
    body: jsonRpcError(
      reqId,
      JSON_RPC_ERRORS.METHOD_NOT_FOUND,
      `Method not found: ${method.slice(0, 64)}`,
    ),
  };
}

export function handleAiMcpJsonRpc(
  body: unknown,
  auth: VerifiedAiMcpAuth,
): { statusCode: number; body: JsonRpcResponse | JsonRpcResponse[] | null } {
  if (Array.isArray(body)) {
    if (body.length === 0) {
      return {
        statusCode: 400,
        body: jsonRpcError(null, JSON_RPC_ERRORS.INVALID_REQUEST, 'Invalid Request'),
      };
    }
    if (body.length > AI_MCP_MAX_BATCH_SIZE) {
      return {
        statusCode: 400,
        body: jsonRpcError(
          null,
          JSON_RPC_ERRORS.INVALID_REQUEST,
          `Batch size cannot exceed ${AI_MCP_MAX_BATCH_SIZE}`,
        ),
      };
    }
    const responses: JsonRpcResponse[] = [];
    for (const item of body) {
      const single = handleSingleAiMcpJsonRpc(item, auth);
      if (single.body !== null) {
        responses.push(single.body);
      }
    }
    if (responses.length === 0) {
      return { statusCode: 202, body: null };
    }
    return { statusCode: 200, body: responses };
  }
  return handleSingleAiMcpJsonRpc(body, auth);
}
