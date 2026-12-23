import { createHash, randomUUID } from 'node:crypto';
import type Database from 'better-sqlite3';
import {
  AI_CONFIRMATION_EXECUTION_STALE_MS,
  AI_CONFIRMATION_TTL_MS,
  type AiConfirmationPreview,
  type AiConfirmationResult,
  type AiConfirmationStatus,
  type AiConfirmedToolId,
} from '../../../../shared/ai-confirmations';
import type {
  MCP_OPERATION_TOOL,
  McpApprovalPreview,
  McpApprovalResult,
} from '../../../../shared/ai-mcp';
import { getDatabase, now } from '../../../db';

export type ConfirmationRow = {
  id: string;
  user_id: string;
  conversation_id: string | null;
  message_id: string | null;
  run_id: string | null;
  tool_id: AiConfirmedToolId | typeof MCP_OPERATION_TOOL;
  args_json: string;
  args_hash: string;
  preview_json: string;
  state_hash: string;
  customer_id: string | null;
  status: AiConfirmationStatus;
  result_json: string | null;
  error_code: string | null;
  error_message: string | null;
  created_at: string;
  expires_at: string;
  decided_at: string | null;
  /** Set when an outside agent asked, not the in-app assistant. */
  mcp_token_id: string | null;
};

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .filter(([, entry]) => entry !== undefined)
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([key, entry]) => [key, canonical(entry)]),
    );
  }
  return value;
}

/** Stable SHA-256 of a JSON value, independent of key order. */
export function hashJson(value: unknown): string {
  return createHash('sha256')
    .update(JSON.stringify(canonical(value) ?? null))
    .digest('hex');
}

const db = (): Database.Database => getDatabase();

/** The database's own `YYYY-MM-DD HH:MM:SS` UTC format, so stored times compare as text. */
const stampAt = (ms: number): string =>
  new Date(ms).toISOString().replace('T', ' ').replace(/\..*$/, '');

export function getConfirmationRow(id: string): ConfirmationRow | undefined {
  return db().prepare('SELECT * FROM ai_confirmations WHERE id = ?').get(id) as
    | ConfirmationRow
    | undefined;
}

/** Confirmations this process is executing right now; the sweep must not fail them. */
const inFlight = new Set<string>();

/** Marks stale pending rows expired and abandoned executions failed; run before every read. */
export function sweepConfirmations(userId?: string): void {
  const stamp = now();
  const scope = userId ? ' AND user_id = ?' : '';
  const args = userId ? [userId] : [];
  db()
    .prepare(
      `UPDATE ai_confirmations SET status = 'expired', decided_at = ?
       WHERE status = 'pending' AND expires_at <= ?${scope}`,
    )
    .run(stamp, stamp, ...args);
  const staleBefore = stampAt(Date.now() - AI_CONFIRMATION_EXECUTION_STALE_MS);
  const running = [...inFlight];
  const skipRunning = running.length ? ` AND id NOT IN (${running.map(() => '?').join(',')})` : '';
  db()
    .prepare(
      `UPDATE ai_confirmations SET status = 'failed', error_code = 'interrupted',
         error_message = 'The action did not finish; check the record before trying again'
       WHERE status = 'executing' AND decided_at <= ?${scope}${skipRunning}`,
    )
    .run(staleBefore, ...args, ...running);
}

export function insertConfirmation(input: {
  userId: string;
  runId?: string | null;
  conversationId?: string | null;
  toolId: ConfirmationRow['tool_id'];
  args: Record<string, unknown>;
  preview: AiConfirmationPreview | McpApprovalPreview;
  customerId?: string | null;
  mcpTokenId?: string;
}): ConfirmationRow {
  const id = randomUUID();
  const created = now();
  const expires = stampAt(Date.now() + AI_CONFIRMATION_TTL_MS);
  db()
    .prepare(
      `INSERT INTO ai_confirmations
       (id,user_id,conversation_id,run_id,tool_id,args_json,args_hash,preview_json,state_hash,customer_id,mcp_token_id,status,created_at,expires_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,'pending',?,?)`,
    )
    .run(
      id,
      input.userId,
      input.conversationId ?? null,
      input.runId ?? null,
      input.toolId,
      JSON.stringify(input.args),
      hashJson(input.args),
      JSON.stringify(input.preview),
      hashJson(input.preview),
      input.customerId ?? null,
      input.mcpTokenId ?? null,
      created,
      expires,
    );
  return getConfirmationRow(id)!;
}

/** Atomically takes a pending, unexpired confirmation for execution; false when already taken. */
export function claimConfirmation(id: string, userId: string): boolean {
  const stamp = now();
  const claimed =
    db()
      .prepare(
        `UPDATE ai_confirmations SET status = 'executing', decided_at = ?
         WHERE id = ? AND user_id = ? AND status = 'pending' AND expires_at > ?`,
      )
      .run(stamp, id, userId, stamp).changes === 1;
  if (claimed) inFlight.add(id);
  return claimed;
}

export function finishConfirmation(
  id: string,
  outcome:
    | { ok: true; result: AiConfirmationResult | McpApprovalResult }
    | { ok: false; code: string; message: string },
): void {
  try {
    if (outcome.ok) {
      db()
        .prepare(
          "UPDATE ai_confirmations SET status = 'executed', result_json = ? WHERE id = ? AND status = 'executing'",
        )
        .run(JSON.stringify(outcome.result), id);
      return;
    }
    db()
      .prepare(
        "UPDATE ai_confirmations SET status = 'failed', error_code = ?, error_message = ? WHERE id = ? AND status = 'executing'",
      )
      .run(outcome.code.slice(0, 64), outcome.message.slice(0, 300), id);
  } finally {
    inFlight.delete(id);
  }
}

/** Ends a pending confirmation without running it. */
export function closePending(
  id: string,
  status: 'cancelled' | 'expired',
  code?: string,
  message?: string,
): boolean {
  return (
    db()
      .prepare(
        `UPDATE ai_confirmations SET status = ?, decided_at = ?, error_code = ?, error_message = ?
         WHERE id = ? AND status = 'pending'`,
      )
      .run(status, now(), code ?? null, message?.slice(0, 300) ?? null, id).changes === 1
  );
}

/** Cancels pending confirmations of the named tools (all when none named), for owner switches. */
export function cancelPendingForTools(toolIds?: readonly string[]): number {
  if (toolIds && toolIds.length === 0) return 0;
  const scope = toolIds ? ` AND tool_id IN (${toolIds.map(() => '?').join(',')})` : '';
  return db()
    .prepare(
      `UPDATE ai_confirmations SET status = 'cancelled', decided_at = ?, error_code = 'disabled'
       WHERE status = 'pending'${scope}`,
    )
    .run(now(), ...(toolIds ?? [])).changes;
}

/** Attaches this run's confirmations to the stored conversation and reply, and ends the replaced reply's. */
export function bindRunToConversation(
  runId: string,
  conversationId: string,
  messageId: string,
  replacedMessageId?: string,
): void {
  if (replacedMessageId) {
    db()
      .prepare(
        `UPDATE ai_confirmations SET status = 'cancelled', decided_at = ?, error_code = 'superseded'
         WHERE message_id = ? AND status = 'pending'`,
      )
      .run(now(), replacedMessageId);
  }
  db()
    .prepare(
      'UPDATE ai_confirmations SET conversation_id = ?, message_id = ? WHERE run_id = ? AND message_id IS NULL',
    )
    .run(conversationId, messageId, runId);
}

export function listConfirmationRows(
  userId: string,
  filter: { conversationId?: string; pendingOnly?: boolean },
): ConfirmationRow[] {
  const conditions = ['user_id = ?', 'conversation_id IS NOT NULL'];
  const params: unknown[] = [userId];
  if (filter.conversationId) {
    conditions.push('conversation_id = ?');
    params.push(filter.conversationId);
  }
  if (filter.pendingOnly) conditions.push("status = 'pending'");
  return db()
    .prepare(
      `SELECT * FROM ai_confirmations WHERE ${conditions.join(' AND ')}
       ORDER BY created_at DESC, rowid DESC LIMIT 50`,
    )
    .all(...params) as ConfirmationRow[];
}

/** The pending confirmation this run already prepared for the same call, if any. */
export function findRunDuplicate(
  runId: string,
  toolId: string,
  argsHash: string,
): ConfirmationRow | undefined {
  return db()
    .prepare(
      `SELECT * FROM ai_confirmations WHERE run_id = ? AND tool_id = ? AND args_hash = ? AND status = 'pending'`,
    )
    .get(runId, toolId, argsHash) as ConfirmationRow | undefined;
}

/** Requests an outside agent left for this person, or those of one token; newest first. */
export function listMcpRows(filter: { userId: string } | { tokenId: string }): ConfirmationRow[] {
  const byUser = 'userId' in filter;
  return db()
    .prepare(
      `SELECT * FROM ai_confirmations
       WHERE mcp_token_id IS NOT NULL AND ${byUser ? 'user_id' : 'mcp_token_id'} = ?
       ORDER BY status = 'pending' DESC, created_at DESC, rowid DESC LIMIT 50`,
    )
    .all(byUser ? filter.userId : filter.tokenId) as ConfirmationRow[];
}

export function cancelPendingForMcpToken(tokenId: string): void {
  db()
    .prepare(
      `UPDATE ai_confirmations SET status = 'cancelled', decided_at = ?, error_code = 'token_revoked'
       WHERE mcp_token_id = ? AND status = 'pending'`,
    )
    .run(now(), tokenId);
}
