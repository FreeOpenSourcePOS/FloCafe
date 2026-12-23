/** Finds, describes, reads and changes store records for one agent token. */
import { randomUUID } from 'node:crypto';
import type { DatabaseAdmissionReservation } from '../../db';
import {
  requestFingerprint,
  requireIdempotencyKey,
  runIdempotent,
} from '../integrations/idempotency';
import { IntegrationError } from '../integrations/errors';
import { callStoreApi, type AgentActor, type StoreReply } from './agent-call';
import {
  NOT_OFFERED_REASONS,
  OPERATIONS,
  mayUse,
  operationById,
  shadowingRoute,
  type Operation,
  type OperationClass,
} from './catalog';
import { McpError } from './errors';
import { approverFields, effectiveClass, needsPassword } from './rules';
import { hideSecrets, refusedField } from './secrets';
import type { VerifiedAiMcpAuth } from './tokens';

const SEARCH_LIMIT = 40;

export type AgentContext = {
  auth: VerifiedAiMcpAuth;
  correlationId: string;
  slot?: DatabaseAdmissionReservation;
};

export type OperationRequest = {
  operation: Operation;
  class: OperationClass;
  path: Record<string, string>;
  query: Record<string, string>;
  body: Record<string, unknown>;
  url: string;
};

const HOW: Record<OperationClass, string> = {
  read: 'Runs at once with operations_read.',
  write: 'Runs at once with operations_write.',
  approve: 'Prepare it with operations_prepare. It runs after a person approves it in FloCafe.',
  screen:
    'Prepare it with operations_prepare. A person then finishes it on the normal FloCafe screen.',
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === 'object' && !Array.isArray(value);

const missing = (operation: Operation, auth: VerifiedAiMcpAuth) => ({
  all: operation.all.filter((id) => !auth.allowedPermissions.has(id)),
  any: operation.any.some((id) => auth.allowedPermissions.has(id)) ? [] : operation.any,
});

export function searchOperations(auth: VerifiedAiMcpAuth, args: Record<string, unknown>) {
  const terms = String(args.query ?? '')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
  const score = (text: string): number => {
    const lower = text.toLowerCase();
    return terms.filter((term) => lower.includes(term.replace(/s$/, ''))).length;
  };
  const matches = OPERATIONS.filter(
    (operation) =>
      (args.area === undefined || operation.area === args.area) &&
      (args.how === undefined || operation.class === args.how),
  )
    .map((operation) => ({ operation, hits: score(`${operation.id} ${operation.summary}`) }))
    .filter(({ hits }) => terms.length === 0 || hits > 0)
    .sort((a, b) => b.hits - a.hits);
  const best = matches[0]?.hits ?? 0;
  const kept = matches.filter(({ hits }) => hits === best || hits >= Math.max(1, best - 1));
  return {
    total: kept.length,
    operations: kept.slice(0, SEARCH_LIMIT).map(({ operation }) => ({
      operation: operation.id,
      summary: operation.summary,
      how: operation.class,
      allowed: mayUse(operation, auth.allowedPermissions),
    })),
    ...(terms.length
      ? {
          not_offered: [...NOT_OFFERED_REASONS]
            .filter(([id]) => score(id) === terms.length)
            .slice(0, 10)
            .map(([operation, reason]) => ({ operation, reason })),
        }
      : {}),
  };
}

function find(value: unknown): Operation {
  const id = typeof value === 'string' ? value.trim() : '';
  const operation = operationById(id);
  if (operation) return operation;
  const reason = NOT_OFFERED_REASONS.get(id);
  if (reason) throw new McpError('not_offered', `${id} is not offered to agents: ${reason}`);
  throw new McpError(
    'unknown_operation',
    'Unknown operation. Use operations_search, then pass its operation value unchanged.',
  );
}

export function describeOperation(auth: VerifiedAiMcpAuth, args: Record<string, unknown>) {
  const operation = find(args.operation);
  const allowed = mayUse(operation, auth.allowedPermissions);
  return {
    operation: operation.id,
    summary: operation.summary,
    how: operation.class,
    explanation: HOW[operation.class],
    path: operation.pathFields,
    query: operation.query,
    body: operation.body,
    typed_by_the_approver: approverFields(operation),
    asks_for_password: needsPassword(operation, { path: {}, body: {} }),
    permissions: { all: operation.all, any: operation.any },
    allowed,
    ...(allowed ? {} : { missing: missing(operation, auth) }),
  };
}

function record(value: unknown, name: string): Record<string, unknown> {
  if (value === undefined || value === null) return {};
  if (!isRecord(value)) throw new McpError('invalid_request', `${name} must be an object`);
  return value;
}

function onlyKnown(given: Record<string, unknown>, known: readonly string[], name: string): void {
  const unknown = Object.keys(given).filter((key) => !known.includes(key));
  if (unknown.length === 0) return;
  throw new McpError('unknown_field', `Unknown ${name} field: ${unknown.join(', ')}`, {
    accepted: known,
  });
}

/** Checks everything about a request except whether its class may run now. */
export function checkRequest(
  auth: VerifiedAiMcpAuth,
  args: Record<string, unknown>,
): OperationRequest {
  const operation = find(args.operation);
  if (!mayUse(operation, auth.allowedPermissions)) {
    throw new McpError('permission_denied', 'This token does not hold the permission needed', {
      missing: missing(operation, auth),
    });
  }
  const rawPath = record(args.path, 'path');
  const rawQuery = record(args.query, 'query');
  const body = record(args.body, 'body');
  onlyKnown(rawPath, operation.pathFields, 'path');
  onlyKnown(rawQuery, operation.query, 'query');
  onlyKnown(body, operation.body, 'body');
  const refused = refusedField(body) ?? refusedField(rawQuery);
  if (refused) {
    throw new McpError(
      'person_only_field',
      `${refused} is a credential or an approval. A person enters it in FloCafe.`,
    );
  }

  const path: Record<string, string> = {};
  for (const field of operation.pathFields) {
    const value = String(rawPath[field] ?? '').trim();
    if (!value || value === '.' || value === '..' || value.length > 300) {
      throw new McpError('invalid_request', `path.${field} is needed`);
    }
    path[field] = value;
  }
  const url = operation.path.replace(/:(\w+)/g, (_match, field: string) =>
    encodeURIComponent(path[field] as string),
  );
  const other = shadowingRoute(operation, url);
  if (other) throw new McpError('wrong_operation', `Use the operation ${other} for this`);

  const query: Record<string, string> = {};
  for (const [key, value] of Object.entries(rawQuery)) {
    if (value === null || value === undefined) continue;
    if (typeof value === 'object') {
      throw new McpError('invalid_request', `query.${key} must be text, a number or true/false`);
    }
    query[key] = String(value);
  }
  return { operation, class: effectiveClass(operation, { path, body }), path, query, body, url };
}

export const actorOf = (
  auth: VerifiedAiMcpAuth,
  correlationId: string = randomUUID(),
): AgentActor => ({
  userId: auth.userId,
  permissions: auth.allowedPermissions,
  correlationId,
});

export async function runRequest(
  context: AgentContext,
  request: OperationRequest,
): Promise<StoreReply> {
  const { operation, url, query, body } = request;
  const reply = await callStoreApi(
    actorOf(context.auth, context.correlationId),
    { method: operation.method, path: url, query, body },
    context.slot,
  );
  return {
    status: reply.status,
    body: hideSecrets(reply.body, operation.path.startsWith('/api/table-qr')),
  };
}

export function failed(reply: StoreReply): McpError {
  const body = isRecord(reply.body) ? reply.body : {};
  const message = typeof body.error === 'string' ? body.error : 'The store refused the request';
  const code = typeof body.code === 'string' ? body.code : 'refused';
  return new McpError(code, message, { status: reply.status, reply: body });
}

export async function readOperation(context: AgentContext, args: Record<string, unknown>) {
  const request = checkRequest(context.auth, args);
  if (request.class !== 'read') throw wrongTool(request);
  const reply = await runRequest(context, request);
  if (reply.status >= 400) throw failed(reply);
  return reply.body;
}

function wrongTool(request: OperationRequest): McpError {
  return new McpError(
    request.class === 'read' || request.class === 'write' ? 'wrong_tool' : 'approval_needed',
    HOW[request.class],
  );
}

/** Runs an everyday change once per key; the same key and request repeat the first answer. */
export async function writeOperation(context: AgentContext, args: Record<string, unknown>) {
  if (context.auth.access !== 'write') {
    throw new McpError('read_only_token', 'This token may not change anything');
  }
  const request = checkRequest(context.auth, args);
  if (request.class !== 'write') throw wrongTool(request);
  const key = requireIdempotencyKey(
    typeof args.idempotency_key === 'string' ? args.idempotency_key : undefined,
  );
  const { operation, url, query, body } = request;
  const reply = await runIdempotent(
    `mcp:${context.auth.tokenId}`,
    key,
    requestFingerprint(operation.method, url, { query, body }),
    async () => {
      const done = await runRequest(context, request);
      // A refusal frees the key; a server error may have saved something, so it stays taken.
      if (done.status >= 400 && done.status < 500) throw failed(done);
      return done;
    },
  );
  if (reply.status >= 500) throw failed(reply);
  return { result: reply.body, repeated: reply.replayed };
}

export function requirePreparable(request: OperationRequest): void {
  if (request.class === 'read' || request.class === 'write') throw wrongTool(request);
}

export function asMcpError(error: unknown): McpError | null {
  if (error instanceof McpError) return error;
  if (error instanceof IntegrationError) {
    return new McpError(
      error.code,
      error.code === 'idempotency_key_required'
        ? 'Send idempotency_key: 1 to 128 printable characters without spaces, new for each change'
        : error.message,
      error.details,
    );
  }
  return null;
}
