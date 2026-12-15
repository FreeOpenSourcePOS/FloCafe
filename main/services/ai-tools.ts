import type { PermissionId } from '../../shared/permissions';
import type { AiConfirmedToolId } from '../../shared/ai-confirmations';
import { AI_TOOL_RESULT_MAX_BYTES, type AiSemanticToolName, type AiToolId } from '../../shared/ai';
import type { AiToolDefinition } from './ai-provider';
import { hasPermission } from './authorization';
import type { AiContextKind } from './ai/page-context';
import { executeTool, executeToolSync, sanitizeToolName } from './ai/tools/executor';
import { findAiTool, listAiTools, toolNameForId } from './ai/tools/registry';
import { getAiToolSettings, isAiToolAvailable } from './ai/tools/settings';
import type { AiTool, ToolResult } from './ai/tools/types';
import {
  hasToolPermission,
  type AiToolExecutionContext,
  type AiToolExecutionResult,
} from './ai-tools-shared';

export type { AiToolExecutionContext, AiToolExecutionResult };
export { sanitizeToolName };

const nameOf = (tool: AiTool) => toolNameForId(tool.id) as AiSemanticToolName;

function userHasAllPermissions(userId: string, permissions: readonly PermissionId[]): boolean {
  if (!userId) return false;
  return permissions.every((perm) => hasPermission(userId, perm));
}

/** Tools the user may use now: live permissions, owner switches, and the conversation kind. */
function permittedTools(userId: string, contextKind?: AiContextKind): AiTool[] {
  if (!userId || !hasPermission(userId, 'ai.use')) return [];
  const settings = getAiToolSettings();
  return listAiTools().filter(
    (tool) =>
      userHasAllPermissions(userId, tool.permissions) &&
      isAiToolAvailable(tool, settings) &&
      (!contextKind || !tool.contexts || tool.contexts.includes(contextKind)),
  );
}

export function listPermittedAiTools(userId: string): {
  name: AiSemanticToolName;
  toolId: AiToolId | AiConfirmedToolId | 'read';
  mode: 'read' | 'propose';
  permissions: readonly PermissionId[];
}[] {
  return permittedTools(userId).map((tool) => ({
    name: nameOf(tool),
    toolId: tool.family,
    mode: tool.tier === 0 ? ('read' as const) : ('propose' as const),
    permissions: tool.permissions,
  }));
}

export type ReadOnlyAiToolDescriptor = {
  name: AiSemanticToolName;
  description: string;
  inputSchema: Record<string, unknown>;
  permissions: readonly PermissionId[];
};

export type ReadOnlyAiToolExecutionResult =
  | {
      ok: true;
      toolName: AiSemanticToolName;
      data: Record<string, unknown>;
    }
  | {
      ok: false;
      toolName: string;
      error: string;
      reasonCode: 'unknown_tool' | 'permission_denied' | 'execution_error';
    };

export function getReadOnlyAiToolPermissionIds(): readonly PermissionId[] {
  const unique = new Set<PermissionId>();
  for (const tool of listAiTools()) {
    if (tool.tier !== 0 || tool.chatOnly) continue;
    for (const perm of tool.permissions) unique.add(perm);
    for (const perm of tool.optionalPermissions ?? []) unique.add(perm);
  }
  return [...unique];
}

export function getPermittedReadOnlyAiTools(
  userId: string,
  allowedPermissions?: ReadonlySet<PermissionId>,
): ReadOnlyAiToolDescriptor[] {
  if (allowedPermissions && !allowedPermissions.has('ai.use')) return [];
  return permittedTools(userId)
    .filter(
      (tool) =>
        tool.tier === 0 &&
        !tool.chatOnly &&
        (!allowedPermissions || tool.permissions.every((perm) => allowedPermissions.has(perm))),
    )
    .map((tool) => ({
      name: nameOf(tool),
      description: tool.description,
      inputSchema: tool.inputSchema as Record<string, unknown>,
      permissions: tool.permissions,
    }));
}

function toLegacyResult(result: ToolResult): AiToolExecutionResult {
  const known = findAiTool(result.source.tool);
  const toolName = known ? nameOf(known) : result.source.tool;
  if (result.ok) {
    return {
      ok: true,
      toolName: toolName as AiSemanticToolName,
      data: result.data,
      ...(result.truncated ? { truncated: true } : {}),
      asOf: result.source.asOf,
      params: result.source.params,
      ...(result.source.businessDate ? { businessDate: result.source.businessDate } : {}),
      ...(result.proposalId ? { proposalId: result.proposalId } : {}),
      ...(result.confirmationId ? { confirmationId: result.confirmationId } : {}),
    };
  }
  return { ok: false, toolName, error: result.error.message };
}

export function executeReadOnlyAiTool(
  ctx: AiToolExecutionContext,
  toolName: string,
  rawArgs: string | Record<string, unknown>,
  allowedPermissions?: ReadonlySet<PermissionId>,
): ReadOnlyAiToolExecutionResult {
  const normalizedName = typeof toolName === 'string' ? toolName.trim() : '';
  const tool = findAiTool(normalizedName);
  if (!tool || tool.tier !== 0 || tool.chatOnly) {
    return {
      ok: false,
      toolName: sanitizeToolName(normalizedName, 'unknown'),
      error: 'Unknown or prohibited tool',
      reasonCode: 'unknown_tool',
    };
  }
  const effectiveAllowedPermissions =
    ctx.allowedPermissions && allowedPermissions
      ? new Set<PermissionId>(
          [...allowedPermissions].filter((perm) => ctx.allowedPermissions!.has(perm)),
        )
      : (allowedPermissions ?? ctx.allowedPermissions);
  const scopedCtx: AiToolExecutionContext = effectiveAllowedPermissions
    ? { ...ctx, allowedPermissions: effectiveAllowedPermissions }
    : ctx;
  if (!tool.permissions.every((perm) => hasToolPermission(scopedCtx, perm))) {
    return {
      ok: false,
      toolName: nameOf(tool),
      error: 'Permission denied for this tool',
      reasonCode: 'permission_denied',
    };
  }
  const result = executeAiTool(scopedCtx, nameOf(tool), rawArgs);
  if (result.ok) {
    return { ok: true, toolName: result.toolName, data: result.data };
  }
  return {
    ok: false,
    toolName: result.toolName,
    error: result.error,
    reasonCode: 'execution_error',
  };
}

/** Function definitions offered to the model for one conversation kind. */
export function getPermittedAiToolDefinitions(
  userId: string,
  contextKind?: AiContextKind,
  options: { includeSuperseded?: boolean } = {},
): AiToolDefinition[] {
  return permittedTools(userId, contextKind)
    .filter((tool) => options.includeSuperseded || !tool.superseded)
    .map((tool) => ({
      type: 'function' as const,
      function: {
        name: nameOf(tool),
        description: tool.description,
        parameters: tool.inputSchema as Record<string, unknown>,
      },
    }));
}

export function executeAiTool(
  ctx: AiToolExecutionContext,
  toolName: string,
  rawArgs: string | Record<string, unknown>,
): AiToolExecutionResult {
  return toLegacyResult(executeToolSync(ctx, toolName, rawArgs));
}

/** Chat-loop variant: time-capped, scoped to the conversation kind, audited. */
export async function executeAiToolAsync(
  ctx: AiToolExecutionContext & { contextKind?: AiContextKind },
  toolName: string,
  rawArgs: string | Record<string, unknown>,
): Promise<AiToolExecutionResult> {
  return toLegacyResult(await executeTool(ctx, toolName, rawArgs));
}

function truncateUtf8(text: string, maxBytes: number): string {
  if (Buffer.byteLength(text, 'utf8') <= maxBytes) return text;
  const buf = Buffer.from(text, 'utf8').subarray(0, maxBytes);
  return buf.toString('utf8').replace(/\uFFFD+$/, '');
}

export function serializeBoundedJsonPayload(
  payload: Record<string, unknown>,
  truncatedFields: Record<string, unknown>,
  maxBytes = AI_TOOL_RESULT_MAX_BYTES,
  transform?: (serialized: string) => string,
): string {
  const applyTransform = (raw: string): string => (transform ? transform(raw) : raw);
  const serialized = applyTransform(JSON.stringify(payload));
  if (Buffer.byteLength(serialized, 'utf8') <= maxBytes) {
    return serialized;
  }

  const buildTruncated = (previewBytes: number): string =>
    applyTransform(
      JSON.stringify({
        ...truncatedFields,
        truncated: true,
        maxBytes,
        preview: previewBytes > 0 ? truncateUtf8(serialized, previewBytes) : '',
      }),
    );

  let low = 0;
  let high = Math.min(Buffer.byteLength(serialized, 'utf8'), maxBytes);
  let best = buildTruncated(0);
  if (Buffer.byteLength(best, 'utf8') <= maxBytes) {
    while (low < high) {
      const mid = Math.ceil((low + high) / 2);
      const candidate = buildTruncated(mid);
      if (Buffer.byteLength(candidate, 'utf8') <= maxBytes) {
        best = candidate;
        low = mid;
      } else {
        high = mid - 1;
      }
    }
  }
  return best;
}

export function formatUntrustedToolResult(
  toolName: string,
  result: AiToolExecutionResult,
  nonce: string,
  maxBytes = AI_TOOL_RESULT_MAX_BYTES,
): string {
  const safeName = sanitizeToolName(toolName, 'tool');
  const tagName = `untrusted_tool_result_${nonce}`;
  const payload = result.ok
    ? {
        ok: true,
        tool: safeName,
        data: result.data,
        ...(result.truncated ? { truncated: true } : {}),
        ...(result.asOf ? { asOf: result.asOf } : {}),
        ...(result.businessDate ? { businessDate: result.businessDate } : {}),
      }
    : { ok: false, tool: safeName, error: result.error };
  const tagPattern = new RegExp(`untrusted_tool_result_${nonce}`, 'gi');
  const serialized = serializeBoundedJsonPayload(
    payload,
    { ok: result.ok, tool: safeName },
    maxBytes,
    (raw) => raw.replace(tagPattern, 'untrusted_tool_result'),
  );

  return `<${tagName} tool=${JSON.stringify(safeName)}>\n${serialized}\n</${tagName}>`;
}
