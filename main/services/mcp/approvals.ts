/**
 * Requests an agent prepares and the person whose token asked decides in the app.
 * Everything is checked again at the moment they agree.
 */
import bcrypt from 'bcryptjs';
import {
  MCP_OPERATION_TOOL,
  type McpApprovalPreview,
  type McpApprovalResult,
  type McpApprovalView,
} from '../../../shared/ai-mcp';
import { getDatabase, verifyPinAsync, type DatabaseAdmissionReservation } from '../../db';
import {
  checkPinRateLimit,
  clearPinRateLimit,
  withPinVerificationLock,
} from '../../middleware/security';
import {
  cancelPendingForMcpToken,
  claimConfirmation,
  closePending,
  finishConfirmation,
  getConfirmationRow,
  hashJson,
  insertConfirmation,
  listMcpRows,
  sweepConfirmations,
  type ConfirmationRow,
} from '../ai/confirmations/store';
import { recordStandaloneAudit } from '../audit-log';
import { callStoreApi } from './agent-call';
import { mayUse, operationById, type Operation } from './catalog';
import { McpError } from './errors';
import {
  actorOf,
  asMcpError,
  checkRequest,
  failed,
  requirePreparable,
  type AgentContext,
  type OperationRequest,
} from './operations';
import { pageReply } from './paging';
import { approverFields, mustConfirmIdentity } from './rules';
import { hideReplySecrets, hideSecrets } from './secrets';
import { requesterEnabled, resolveRequester } from './requesters';
import type { VerifiedAiMcpAuth } from './tokens';

const MAX_PENDING = 20;
const MAX_REASON = 300;
const RESULT_BYTES = 16 * 1024;

type StoredArgs = {
  operation: string;
  path: Record<string, string>;
  query: Record<string, string>;
  body: Record<string, unknown>;
  reason: string | null;
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === 'object' && !Array.isArray(value);

/** Where a person finishes a prepared request, by the first part of its route. */
const SCREENS: Readonly<Record<string, string>> = {
  bills: '/orders',
  orders: '/orders',
  'held-orders': '/pos',
  refunds: '/orders',
  partners: '/orders',
  'channel-orders': '/channel-orders',
  'cash-closures': '/dashboard',
  'cash-sessions': '/dashboard',
  'cash-variances': '/variance-review',
  expenses: '/expenses',
  removal: '/staff',
  printers: '/pos',
  db: '/settings?tab=database',
  'db-tools': '/settings?tab=database',
  settings: '/settings?tab=database',
};

/** The record a request is about: its own address, or the nearest parent that can be read. */
function sourceOf(operation: Operation, auth: VerifiedAiMcpAuth): Operation | null {
  const parts = operation.path.split('/');
  // A list is not one record, but `PUT /settings/refunds` does have its own address.
  const own = operation.method === 'PUT' || operation.method === 'PATCH';
  for (let length = parts.length; length > 2; length -= 1) {
    if (!parts[length - 1]?.startsWith(':') && !(own && length === parts.length)) continue;
    const candidate = operationById(`GET ${parts.slice(0, length).join('/')}`);
    if (candidate?.class === 'read' && mayUse(candidate, auth.allowedPermissions)) {
      return candidate;
    }
  }
  return null;
}

async function currentRecord(
  auth: VerifiedAiMcpAuth,
  request: OperationRequest,
): Promise<Record<string, unknown>> {
  const source = sourceOf(request.operation, auth);
  if (!source) return {};
  const path = source.path.replace(/:(\w+)/g, (_match, field: string) =>
    encodeURIComponent(request.path[field] ?? ''),
  );
  const reply = await callStoreApi(actorOf(auth), { method: 'GET', path });
  if (reply.status === 404) throw new McpError('not_found', 'The record does not exist');
  if (reply.status >= 400 || !isRecord(reply.body)) return {};
  const body = hideSecrets(reply.body) as Record<string, unknown>;
  const inner = Object.values(body).filter(isRecord);
  // Most routes answer `{ product: {…} }`; settings routes answer the fields themselves.
  return Object.keys(body).length <= 2 && inner.length === 1 ? (inner[0] ?? body) : body;
}

function firstText(record: Record<string, unknown>, keys: readonly string[]): string | null {
  for (const key of keys) {
    const value = record[key];
    if (typeof value === 'string' && value.trim()) return value.trim().slice(0, 120);
    if (typeof value === 'number') return String(value);
  }
  return null;
}

async function previewOf(
  auth: VerifiedAiMcpAuth,
  request: OperationRequest,
  reason: string | null,
): Promise<McpApprovalPreview> {
  const { operation, body, path, query } = request;
  const now = await currentRecord(auth, request);
  const current = Object.fromEntries(
    Object.keys(body)
      .filter((name) => name in now)
      .map((name) => [name, now[name]]),
  );
  const orderNumber = firstText(now, ['order_number', 'orderNumber']);
  const area = operation.path.split('/')[2] ?? '';
  const href = SCREENS[area];
  return {
    kind: 'mcp.operation',
    how: request.class === 'screen' ? 'screen' : 'approve',
    operation: operation.id,
    summary: operation.summary,
    subject:
      orderNumber ?? firstText(now, ['name', 'label', 'title', 'bill_number', 'number', 'subject']),
    path,
    query,
    fields: Object.entries(body).map(([name, value]) => ({
      name,
      value,
      ...(name in current ? { current: current[name] } : {}),
    })),
    reason,
    screen:
      request.class === 'screen'
        ? { href: href ?? '/dashboard', search: href === '/orders' ? orderNumber : null }
        : null,
    confirmIdentity: request.class === 'approve' && mustConfirmIdentity(operation, request),
    approverFields: request.class === 'approve' ? approverFields(operation) : [],
    // A deletion is judged on the whole record, a change on the fields it touches.
    version: hashJson(
      Object.keys(body).length === 0 || operation.method === 'DELETE' || area === 'removal'
        ? now
        : { current, updated_at: now.updated_at ?? null },
    ),
  };
}

const view = (row: ConfirmationRow): McpApprovalView => ({
  id: row.id,
  tokenId: row.mcp_token_id ?? '',
  agent: resolveRequester(row.mcp_token_id ?? '')?.label ?? row.mcp_token_id ?? '',
  status: row.status,
  createdAt: row.created_at,
  expiresAt: row.expires_at,
  decidedAt: row.decided_at,
  preview: JSON.parse(row.preview_json) as McpApprovalPreview,
  error: row.error_code ? { code: row.error_code, message: row.error_message ?? '' } : null,
});

/** What the agent is told: the outcome, and the reply once a person agreed. */
function agentView(row: ConfirmationRow) {
  const { preview, status, error, expiresAt } = view(row);
  const next: Partial<Record<ConfirmationRow['status'], string>> = {
    pending:
      preview.how === 'screen'
        ? 'Ask the person to open Agent requests in FloCafe and finish this on its screen.'
        : 'Ask the person to open Agent requests in FloCafe and decide.',
    cancelled: 'It was declined or withdrawn. Do not prepare it again unless the person asks.',
    expired: 'Nobody decided in time, or the record changed. Read the record, then prepare again.',
  };
  return {
    request_id: row.id,
    status,
    how: preview.how,
    operation: preview.operation,
    subject: preview.subject,
    expires_at: expiresAt,
    ...(next[status] ? { next: next[status] } : {}),
    ...(row.error_code === 'outcome_unknown'
      ? { next: 'The change may have been saved. Read the record before you prepare it again.' }
      : {}),
    ...(error ? { error } : {}),
    ...(row.result_json ? { result: JSON.parse(row.result_json) as unknown } : {}),
  };
}

export async function prepareOperation(context: AgentContext, args: Record<string, unknown>) {
  const { auth, correlationId } = context;
  const request = checkRequest(auth, args);
  requirePreparable(request);
  const reason =
    typeof args.reason === 'string' ? args.reason.trim().slice(0, MAX_REASON) || null : null;
  const { path, query, body } = request;
  const stored: StoredArgs = { operation: request.operation.id, path, query, body, reason };

  sweepConfirmations(auth.userId);
  const pending = () =>
    listMcpRows({ tokenId: auth.tokenId }).filter((row) => row.status === 'pending');
  const preview = await previewOf(auth, request, reason);
  const waiting = pending();
  const same = waiting.find((row) => row.args_hash === hashJson(stored));
  if (same) return agentView(same);
  if (waiting.length >= MAX_PENDING) {
    throw new McpError('too_many_requests', 'Too many requests are already waiting for a person');
  }
  const row = insertConfirmation({
    userId: auth.userId,
    toolId: MCP_OPERATION_TOOL,
    args: stored,
    preview,
    mcpTokenId: auth.tokenId,
  });
  recordStandaloneAudit({
    action: 'ai_mcp_request.created',
    entityId: row.id,
    actor: { type: 'api_key', id: auth.tokenId, name: auth.label, role: auth.role },
    source: 'ai',
    correlationId,
    details: { operation: stored.operation, record: path, token_id: auth.tokenId },
    events: null,
  });
  return agentView(row);
}

export function agentApprovals(auth: VerifiedAiMcpAuth, args: Record<string, unknown>) {
  sweepConfirmations(auth.userId);
  const rows = listMcpRows({ tokenId: auth.tokenId });
  if (args.request_id === undefined) return { requests: rows.slice(0, 20).map(agentView) };
  const row = getConfirmationRow(String(args.request_id));
  if (!row || row.mcp_token_id !== auth.tokenId) {
    throw new McpError('not_found', 'No request with this id was prepared with this token');
  }
  return agentView(row);
}

export function withdrawApproval(auth: VerifiedAiMcpAuth, args: Record<string, unknown>) {
  const row = getConfirmationRow(String(args.request_id));
  if (!row || row.mcp_token_id !== auth.tokenId) {
    throw new McpError('not_found', 'No request with this id was prepared with this token');
  }
  closePending(row.id, 'cancelled', 'withdrawn', 'The agent withdrew this request');
  return agentView(getConfirmationRow(row.id)!);
}

// ── The person's side ───────────────────────────────────────────────────────

export function listApprovals(userId: string): McpApprovalView[] {
  sweepConfirmations(userId);
  return listMcpRows({ userId }).map(view);
}

/** An error for the person deciding, with the HTTP status to answer. */
export class ApprovalError extends Error {
  constructor(
    readonly statusCode: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

function ownPending(userId: string, id: string): ConfirmationRow {
  sweepConfirmations(userId);
  const row = getConfirmationRow(id);
  if (!row?.mcp_token_id || row.user_id !== userId) {
    throw new ApprovalError(404, 'not_found', 'Request not found');
  }
  if (row.status !== 'pending') {
    throw new ApprovalError(409, row.status, `This request is ${row.status}`);
  }
  return row;
}

async function checkSecret(userId: string, secret: unknown): Promise<void> {
  const key = `mcp-approval:${userId}`;
  if (typeof secret !== 'string' || !secret) {
    throw new ApprovalError(403, 'password_needed', 'Enter your password or PIN');
  }
  await withPinVerificationLock(key, async () => {
    if (!checkPinRateLimit(key)) {
      throw new ApprovalError(429, 'too_many_attempts', 'Too many attempts. Try again later.');
    }
    const user = getDatabase()
      .prepare('SELECT password, pin_hash FROM users WHERE id = ? AND is_active = 1')
      .get(userId) as { password: string | null; pin_hash: string | null } | undefined;
    const matches =
      (await bcrypt.compare(secret, user?.password ?? '').catch(() => false)) ||
      (await verifyPinAsync(user?.pin_hash, secret).catch(() => false));
    if (!matches) throw new ApprovalError(403, 'password_wrong', 'Wrong password or PIN');
    clearPinRateLimit(key);
  });
}

function recordDecision(row: ConfirmationRow, decision: string, outcome: 'success' | 'failure') {
  const args = JSON.parse(row.args_json) as StoredArgs;
  recordStandaloneAudit({
    action: 'ai_mcp_request.reviewed',
    entityId: row.id,
    outcome,
    correlationId: row.id,
    actor: { type: 'staff', id: row.user_id },
    details: {
      decision,
      operation: args.operation,
      record: args.path,
      token_id: row.mcp_token_id,
    },
    events: null,
  });
}

export async function approveRequest(
  userId: string,
  id: string,
  input: { secret?: unknown; fields?: unknown },
  slot?: DatabaseAdmissionReservation,
): Promise<{ approval: McpApprovalView; reply: McpApprovalResult }> {
  const row = ownPending(userId, id);
  const preview = JSON.parse(row.preview_json) as McpApprovalPreview;
  if (preview.how === 'screen') {
    throw new ApprovalError(403, 'finish_on_screen', 'Finish this on its own screen');
  }
  const auth = requesterEnabled(row.mcp_token_id!) ? resolveRequester(row.mcp_token_id!) : null;
  if (!auth || auth.userId !== userId || auth.access !== 'write') {
    cancelPendingForMcpToken(row.mcp_token_id!);
    throw new ApprovalError(409, 'token_inactive', 'The agent no longer has access');
  }

  const args = JSON.parse(row.args_json) as StoredArgs;
  const typed = isRecord(input.fields) ? input.fields : {};
  const extra: Record<string, string> = {};
  for (const field of preview.approverFields) {
    const value = typed[field];
    if (typeof value !== 'string' || !value) {
      throw new ApprovalError(400, 'field_needed', `Enter the ${field}`);
    }
    extra[field] = value;
  }
  if (preview.confirmIdentity) await checkSecret(userId, input.secret);

  // Checked last, right before the change runs, so little can change in between.
  let request: OperationRequest;
  try {
    request = checkRequest(auth, args);
    if (hashJson(await previewOf(auth, request, args.reason)) !== row.state_hash) {
      closePending(id, 'expired', 'stale', 'The record changed since this was prepared');
      throw new ApprovalError(409, 'stale', 'The record changed since this was prepared');
    }
  } catch (error) {
    const refusal = asMcpError(error);
    if (!refusal) throw error;
    closePending(id, 'expired', refusal.code, refusal.message);
    throw new ApprovalError(409, refusal.code, refusal.message);
  }
  if (!claimConfirmation(id, userId)) {
    throw new ApprovalError(409, 'used', 'This request was already decided');
  }

  let reply: McpApprovalResult;
  try {
    reply = await callStoreApi(
      actorOf(auth, id),
      {
        method: request.operation.method,
        path: request.url,
        query: request.query,
        body: { ...request.body, ...extra },
      },
      slot,
    );
  } catch (error) {
    finishConfirmation(id, { ok: false, code: 'internal', message: 'The request failed' });
    throw error;
  }
  const done = reply.status < 400;
  if (done) {
    const { data, page } = pageReply(
      hideReplySecrets(request.operation.path, reply.body),
      0,
      RESULT_BYTES,
    );
    finishConfirmation(id, {
      ok: true,
      result: { status: reply.status, body: page ? { ...(data as object), page } : data },
    });
  } else {
    const { code, message } = failed({
      ...reply,
      body: hideReplySecrets(request.operation.path, reply.body),
    });
    finishConfirmation(id, { ok: false, code, message });
  }
  recordDecision(row, 'approved', done ? 'success' : 'failure');
  return { approval: view(getConfirmationRow(id)!), reply };
}

/** Ends a request without running it, or marks one the person finished on its screen. */
export function closeRequest(
  userId: string,
  id: string,
  how: 'declined' | 'finished',
): McpApprovalView {
  const row = ownPending(userId, id);
  if (how === 'declined') {
    closePending(id, 'cancelled', 'declined', 'The person declined this request');
  } else {
    const preview = JSON.parse(row.preview_json) as McpApprovalPreview;
    if (preview.how !== 'screen') {
      throw new ApprovalError(400, 'not_a_screen_request', 'Approve or decline this request');
    }
    if (claimConfirmation(id, userId)) {
      finishConfirmation(id, {
        ok: true,
        result: { status: 0, body: { note: 'A person says this is done. Read the record.' } },
      });
    }
  }
  recordDecision(row, how, 'success');
  return view(getConfirmationRow(id)!);
}
