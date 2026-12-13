import { AI_TOOL_RESULT_MAX_BYTES } from '../../../../shared/ai';
import { businessDateForInstant } from '../../../../shared/business-date';
import { getDatabase, tenantBusinessDayStartTime } from '../../../db';
import { sanitizeLogTail } from '../../../lib/log-sanitizer';
import { AiError } from '../../ai-error';
import { hasToolPermission } from '../../ai-tools-shared';
import { resolveStoreTimezone } from '../../scheduled-orders';
import { recordToolCall, redactedArgsJson, type ToolCallStatus } from './audit';
import { checkToolRateLimit } from './rate-limit';
import { findAiTool, toolNameForId } from './registry';
import { validateAgainstSchema } from './schema';
import { getAiToolSettings, isAiToolAvailable } from './settings';
import type { AiTool, ToolContext, ToolErrorCode, ToolResult, ToolRunOutput } from './types';

export const AI_TOOL_DEFAULT_TIMEOUT_MS = 10_000;

type Prepared =
  | { tool: AiTool; args: Record<string, unknown> }
  | { failure: Extract<ToolResult, { ok: false }>; toolId: string; args: unknown };

/** Strips characters a provider would reject from a tool name echoed in an error. */
export function sanitizeToolName(raw: unknown, fallback = 'unknown'): string {
  if (typeof raw !== 'string') return fallback;
  return raw.replace(/[^a-zA-Z0-9_.-]/g, '').slice(0, 64) || fallback;
}

function parseToolArgs(rawArgs: string | Record<string, unknown>): Record<string, unknown> {
  if (typeof rawArgs === 'string') {
    const trimmed = rawArgs.trim();
    if (!trimmed) return {};
    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      throw new AiError(400, 'Invalid JSON tool arguments');
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new AiError(400, 'Tool arguments must be a JSON object');
    }
    return parsed as Record<string, unknown>;
  }
  if (!rawArgs || typeof rawArgs !== 'object' || Array.isArray(rawArgs)) {
    throw new AiError(400, 'Tool arguments must be an object');
  }
  return rawArgs;
}

function fail(
  tool: string,
  code: ToolErrorCode,
  message: string,
): Extract<ToolResult, { ok: false }> {
  return { ok: false, error: { code, message }, source: { tool } };
}

/** Resolve, authorise (live), check switches and context, then validate the arguments. */
function prepare(
  ctx: ToolContext,
  toolName: string,
  rawArgs: string | Record<string, unknown>,
  options: { sync?: boolean } = {},
): Prepared {
  const requested = typeof toolName === 'string' ? toolName.trim() : '';
  const found = findAiTool(requested);
  // A confirmed operation is prepared only by the chat loop, never by MCP or server-side lookups.
  const tool = found && options.sync && found.tier >= 2 ? undefined : found;
  if (!tool) {
    const name = sanitizeToolName(requested, 'unknown');
    return {
      failure: fail(name, 'unknown_tool', 'Unknown or prohibited tool'),
      toolId: name,
      args: {},
    };
  }
  if (!tool.permissions.every((perm) => hasToolPermission(ctx, perm))) {
    return {
      failure: fail(tool.id, 'permission_denied', 'Permission denied for this tool'),
      toolId: tool.id,
      args: {},
    };
  }
  if (!isAiToolAvailable(tool)) {
    const message = getAiToolSettings().enabled
      ? 'This tool was turned off by the owner'
      : 'AI tools are turned off';
    return { failure: fail(tool.id, 'disabled', message), toolId: tool.id, args: {} };
  }
  if (ctx.contextKind && tool.contexts && !tool.contexts.includes(ctx.contextKind)) {
    return {
      failure: fail(tool.id, 'not_in_context', 'This tool is not available in this conversation'),
      toolId: tool.id,
      args: {},
    };
  }
  let args: Record<string, unknown>;
  try {
    args = parseToolArgs(rawArgs);
  } catch (err) {
    const message = err instanceof AiError ? err.message : 'Invalid tool arguments';
    return {
      failure: fail(tool.id, 'invalid_arguments', message),
      toolId: tool.id,
      args: {},
    };
  }
  const problem = validateAgainstSchema(args, tool.inputSchema);
  if (problem) {
    return {
      failure: fail(tool.id, 'invalid_arguments', problem),
      toolId: tool.id,
      args,
    };
  }
  const verdict = ctx.userId && ctx.audit !== false ? checkToolRateLimit(ctx.userId, tool) : null;
  if (verdict?.limited) {
    const message = `Too many ${tool.id} calls: the limit is ${verdict.limit} a minute per person. Try again in about ${verdict.retryAfterSeconds} seconds, and tell the user it is a rate limit.`;
    return { failure: fail(tool.id, 'rate_limited', message), toolId: tool.id, args };
  }
  return { tool, args };
}

function statusFor(result: ToolResult): ToolCallStatus {
  if (result.ok) return 'ok';
  switch (result.error.code) {
    case 'permission_denied':
    case 'rate_limited':
      return 'denied';
    case 'invalid_arguments':
    case 'unknown_tool':
      return 'invalid';
    case 'disabled':
    case 'not_in_context':
      return 'disabled';
    case 'timeout':
      return 'timeout';
    default:
      return 'error';
  }
}

function storeBusinessDate(): string | undefined {
  try {
    const db = getDatabase();
    return businessDateForInstant({
      instant: new Date(),
      timezone: resolveStoreTimezone(db),
      startTime: tenantBusinessDayStartTime(db),
    });
  } catch {
    return undefined;
  }
}

function succeed(tool: AiTool, args: Record<string, unknown>, out: ToolRunOutput): ToolResult {
  const cap = tool.maxResultBytes ?? AI_TOOL_RESULT_MAX_BYTES;
  const bytes = Buffer.byteLength(JSON.stringify(out.data), 'utf8');
  const businessDate = out.businessDate ?? storeBusinessDate();
  return {
    ok: true,
    data: out.data,
    source: {
      tool: tool.id,
      params: JSON.parse(
        redactedArgsJson(tool.argsSummary ? tool.argsSummary(args) : args),
      ) as Record<string, unknown>,
      asOf: out.asOf ?? new Date().toISOString(),
      ...(businessDate ? { businessDate } : {}),
    },
    ...(bytes > cap || out.truncated ? { truncated: true } : {}),
    ...(out.proposalId ? { proposalId: out.proposalId } : {}),
    ...(out.confirmationId ? { confirmationId: out.confirmationId } : {}),
  };
}

function runFailure(tool: AiTool, err: unknown): ToolResult {
  if (err instanceof AiError) return fail(tool.id, 'execution_error', err.message);
  const rawDetail = err instanceof Error ? err.stack || err.message : String(err);
  console.error(
    `[AI] Tool ${toolNameForId(tool.id)} failed unexpectedly:`,
    sanitizeLogTail(rawDetail),
  );
  return fail(tool.id, 'execution_error', 'Tool execution failed');
}

function finish(
  ctx: ToolContext,
  toolId: string,
  args: unknown,
  result: ToolResult,
  startedAt: number,
): ToolResult {
  if (ctx.audit !== false && ctx.userId) {
    const summarise = findAiTool(toolId)?.argsSummary;
    recordToolCall({
      userId: ctx.userId,
      runId: ctx.runId,
      toolId,
      args:
        summarise && args && typeof args === 'object' && !Array.isArray(args)
          ? summarise(args as Record<string, unknown>)
          : args,
      status: statusFor(result),
      ...(result.ok ? {} : { errorCode: result.error.code }),
      durationMs: Date.now() - startedAt,
      modelId: ctx.modelId,
      confirmationId: result.ok ? (result.confirmationId ?? null) : null,
    });
  }
  return result;
}

const timeoutFailure = (tool: AiTool) => fail(tool.id, 'timeout', 'The tool took too long');

/**
 * Runs a tool synchronously (local MCP and server-side lookups). Tools backed by synchronous
 * SQLite cannot be pre-empted, so the time cap discards a result that arrived too late.
 */
export function executeToolSync(
  ctx: ToolContext,
  toolName: string,
  rawArgs: string | Record<string, unknown>,
): ToolResult {
  const startedAt = Date.now();
  const prepared = prepare(ctx, toolName, rawArgs, { sync: true });
  if ('failure' in prepared) {
    return finish(ctx, prepared.toolId, prepared.args, prepared.failure, startedAt);
  }
  const { tool, args } = prepared;
  let result: ToolResult;
  try {
    const out = tool.run(ctx, args);
    if (out instanceof Promise) {
      void out.catch(() => undefined);
      result = fail(tool.id, 'execution_error', 'Tool execution failed');
    } else if (Date.now() - startedAt > (tool.timeoutMs ?? AI_TOOL_DEFAULT_TIMEOUT_MS)) {
      result = timeoutFailure(tool);
    } else {
      result = succeed(tool, args, out);
    }
  } catch (err) {
    result = runFailure(tool, err);
  }
  return finish(ctx, tool.id, args, result, startedAt);
}

/** Runs a tool for the chat loop, racing it against its time cap. */
export async function executeTool(
  ctx: ToolContext,
  toolName: string,
  rawArgs: string | Record<string, unknown>,
): Promise<ToolResult> {
  const startedAt = Date.now();
  const prepared = prepare(ctx, toolName, rawArgs);
  if ('failure' in prepared) {
    return finish(ctx, prepared.toolId, prepared.args, prepared.failure, startedAt);
  }
  const { tool, args } = prepared;
  const limitMs = tool.timeoutMs ?? AI_TOOL_DEFAULT_TIMEOUT_MS;
  let timer: NodeJS.Timeout | undefined;
  let result: ToolResult;
  try {
    const pending = Promise.resolve().then(() => tool.run(ctx, args));
    const timeout = new Promise<'timeout'>((resolve) => {
      timer = setTimeout(() => resolve('timeout'), limitMs);
    });
    const out = await Promise.race([pending, timeout]);
    if (out === 'timeout') {
      void pending.catch(() => undefined);
      result = timeoutFailure(tool);
    } else if (Date.now() - startedAt > limitMs) {
      result = timeoutFailure(tool);
    } else {
      result = succeed(tool, args, out);
    }
  } catch (err) {
    result = runFailure(tool, err);
  } finally {
    clearTimeout(timer);
  }
  return finish(ctx, tool.id, args, result, startedAt);
}
