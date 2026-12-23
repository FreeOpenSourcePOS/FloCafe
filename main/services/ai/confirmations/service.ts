import type {
  AiConfirmationPreview,
  AiConfirmationResult,
  AiConfirmationView,
  AiConfirmedToolId,
} from '../../../../shared/ai-confirmations';
import type { PermissionId } from '../../../../shared/permissions';
import { getDatabase } from '../../../db';
import { AiError } from '../../ai-error';
import { hasPermission } from '../../authorization';
import { recordToolCall } from '../tools/audit';
import { findAiTool } from '../tools/registry';
import { isAiToolAvailable } from '../tools/settings';
import type { AiTool, ToolContext } from '../tools/types';
import {
  claimConfirmation,
  closePending,
  findRunDuplicate,
  finishConfirmation,
  getConfirmationRow,
  hashJson,
  insertConfirmation,
  listConfirmationRows,
  sweepConfirmations,
  type ConfirmationRow,
} from './store';

function safeJson<T>(raw: string | null): T | null {
  if (!raw) return null;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

function neededPermissions(tool: AiTool, args: Record<string, unknown>): PermissionId[] {
  return [...tool.permissions, ...(tool.confirm?.extraPermissions?.(args) ?? [])];
}

function holdsAll(userId: string, permissions: readonly PermissionId[]): boolean {
  return permissions.every((permission) => hasPermission(userId, permission));
}

export function toConfirmationView(row: ConfirmationRow): AiConfirmationView {
  const tool = findAiTool(row.tool_id);
  const args = safeJson<Record<string, unknown>>(row.args_json) ?? {};
  const available =
    row.status === 'pending' &&
    !!tool &&
    isAiToolAvailable(tool) &&
    holdsAll(row.user_id, neededPermissions(tool, args));
  return {
    id: row.id,
    toolId: row.tool_id as AiConfirmedToolId,
    status: row.status,
    conversationId: row.conversation_id,
    messageId: row.message_id,
    createdAt: row.created_at,
    expiresAt: row.expires_at,
    decidedAt: row.decided_at,
    preview: safeJson<AiConfirmationPreview>(row.preview_json),
    prepareOnly: tool ? tool.tier >= 3 : false,
    available,
    result: safeJson<AiConfirmationResult>(row.result_json),
    error: row.error_code ? { code: row.error_code, message: row.error_message ?? '' } : null,
  };
}

/**
 * Prepares a tier 2 operation for the person to confirm: the server builds the preview from live
 * data and stores it bound to actor, tool, arguments and expiry. Nothing runs here.
 */
export function prepareConfirmation(
  ctx: ToolContext,
  tool: AiTool,
  args: Record<string, unknown>,
): { confirmationId: string } {
  if (!tool.confirm || !ctx.userId) throw new AiError(403, 'This tool cannot be confirmed');
  if (!holdsAll(ctx.userId, neededPermissions(tool, args))) {
    throw new AiError(403, 'Permission denied for this tool');
  }
  const existing = ctx.runId ? findRunDuplicate(ctx.runId, tool.id, hashJson(args)) : undefined;
  if (existing) return { confirmationId: existing.id };
  const { preview, customerId } = tool.confirm.prepare(args);
  const row = insertConfirmation({
    userId: ctx.userId,
    runId: ctx.runId,
    toolId: tool.id as ConfirmationRow['tool_id'],
    args,
    preview,
    customerId,
  });
  return { confirmationId: row.id };
}

function refuse(status: number, code: string, message: string): never {
  throw Object.assign(new AiError(status, message), { code });
}

/** Rechecks everything live, takes the single-use claim, then runs the operation once. */
export async function confirmConfirmation(userId: string, id: string): Promise<AiConfirmationView> {
  sweepConfirmations(userId);
  const row = getConfirmationRow(id);
  if (!row || row.user_id !== userId) throw new AiError(404, 'Confirmation not found');
  if (row.status !== 'pending') refuse(409, row.status, `This confirmation is ${row.status}`);
  const tool = findAiTool(row.tool_id);
  const args = safeJson<Record<string, unknown>>(row.args_json);
  if (!tool?.confirm || !args || hashJson(args) !== row.args_hash) {
    closePending(id, 'cancelled', 'invalid', 'The prepared action is no longer valid');
    return refuse(409, 'invalid', 'The prepared action is no longer valid');
  }
  // A tier 3 card only opens a screen: it is never claimed or executed from here.
  if (tool.tier >= 3)
    return refuse(403, 'prepare_only', 'This can only be completed on its screen');
  if (!hasPermission(userId, 'ai.use') || !holdsAll(userId, neededPermissions(tool, args))) {
    return refuse(403, 'forbidden', 'You no longer have permission for this action');
  }
  if (!isAiToolAvailable(tool)) {
    closePending(id, 'cancelled', 'disabled', 'The owner turned this tool off');
    return refuse(409, 'disabled', 'The owner turned this tool off');
  }
  const conversation = row.conversation_id
    ? getDatabase()
        .prepare('SELECT 1 FROM ai_conversations WHERE id = ? AND user_id = ?')
        .get(row.conversation_id, userId)
    : null;
  if (!conversation) {
    closePending(id, 'cancelled', 'conversation_gone', 'The conversation no longer exists');
    return refuse(409, 'conversation_gone', 'The conversation no longer exists');
  }
  let fresh: AiConfirmationPreview;
  try {
    fresh = tool.confirm.prepare(args).preview;
  } catch (err) {
    const message = err instanceof AiError ? err.message : 'The data changed';
    closePending(id, 'expired', 'stale', message);
    return refuse(409, 'stale', `${message}. Ask again for a new confirmation.`);
  }
  if (hashJson(fresh) !== row.state_hash) {
    closePending(id, 'expired', 'stale', 'The data changed since this was prepared');
    return refuse(409, 'stale', 'The data changed since this was prepared; ask again.');
  }
  if (!claimConfirmation(id, userId))
    return refuse(409, 'used', 'This confirmation was already used');

  const startedAt = Date.now();
  let failure: { code: string; message: string } | null = null;
  try {
    const result = await tool.confirm.execute({ userId, confirmationId: id }, args, fresh);
    finishConfirmation(id, { ok: true, result });
  } catch (err) {
    failure =
      err instanceof AiError
        ? {
            code: String((err as AiError & { code?: string }).code ?? `http_${err.statusCode}`),
            message: err.message,
          }
        : { code: 'internal', message: 'The action could not be completed' };
    if (!(err instanceof AiError)) console.error('[AI] Confirmed operation failed:', err);
    finishConfirmation(id, { ok: false, ...failure });
  }
  recordToolCall({
    userId,
    toolId: row.tool_id,
    args: tool.argsSummary ? tool.argsSummary(args) : args,
    status: failure ? 'error' : 'ok',
    ...(failure ? { errorCode: failure.code } : {}),
    durationMs: Date.now() - startedAt,
    confirmationId: id,
  });
  return toConfirmationView(getConfirmationRow(id)!);
}

export function cancelConfirmation(userId: string, id: string): AiConfirmationView {
  sweepConfirmations(userId);
  const row = getConfirmationRow(id);
  if (!row || row.user_id !== userId) throw new AiError(404, 'Confirmation not found');
  if (row.status !== 'pending') refuse(409, row.status, `This confirmation is ${row.status}`);
  closePending(id, 'cancelled');
  return toConfirmationView(getConfirmationRow(id)!);
}

export function listConfirmations(
  userId: string,
  filter: { conversationId?: string; pendingOnly?: boolean },
): AiConfirmationView[] {
  sweepConfirmations(userId);
  return listConfirmationRows(userId, filter).map(toConfirmationView);
}

/** Views of specific confirmations, for the stream and the finished turn. */
export function confirmationViews(userId: string, ids: readonly string[]): AiConfirmationView[] {
  sweepConfirmations(userId);
  return ids
    .map((id) => getConfirmationRow(id))
    .filter((row): row is ConfirmationRow => !!row && row.user_id === userId)
    .map(toConfirmationView);
}

const HISTORY_WORDS: Record<string, string> = {
  executed: 'confirmed and done',
  failed: 'confirmed but it failed',
  cancelled: 'cancelled by the user',
  expired: 'expired unused',
};

/** One line telling the model how earlier confirmations ended; tool names and outcomes only. */
export function confirmationHistoryNote(userId: string, conversationId: string): string | null {
  const decided = listConfirmationRows(userId, { conversationId })
    .filter((row) => row.status in HISTORY_WORDS)
    .slice(0, 10)
    .reverse();
  if (decided.length === 0) return null;
  return `Earlier confirmations in this conversation: ${decided
    .map((row) => `${row.tool_id} ${HISTORY_WORDS[row.status]}`)
    .join('; ')}. Never repeat one of them unless the user asks again.`;
}
