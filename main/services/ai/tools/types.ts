import type { PermissionId } from '../../../../shared/permissions';
import type { AiToolId } from '../../../../shared/ai';
import type { AiToolExecutionContext } from '../../ai-tools-shared';
import type { AiContextKind } from '../page-context';

/** Subset of JSON Schema the validator understands; also what providers and MCP clients receive. */
export type JsonSchema = {
  type?: string | readonly string[];
  description?: string;
  properties?: Record<string, JsonSchema>;
  required?: readonly string[];
  additionalProperties?: boolean;
  items?: JsonSchema;
  enum?: readonly unknown[];
  minimum?: number;
  maximum?: number;
  minItems?: number;
  maxItems?: number;
};

/** 0 read, 1 proposal. Tiers 2 and 3 are not executable through the registry yet. */
export type AiToolTier = 0 | 1;

export type ToolContext = AiToolExecutionContext & {
  /** The conversation kind; narrows which tools are available, never widens permissions. */
  contextKind?: AiContextKind;
  /** When false the call is not written to `ai_tool_calls` (server-side context lookups). */
  audit?: boolean;
};

export type ToolRunOutput<R = Record<string, unknown>> = {
  data: R;
  proposalId?: string;
  asOf?: string;
  businessDate?: string;
  /** The tool capped its own rows; the result is a partial view. */
  truncated?: boolean;
};

export interface AiTool<A = Record<string, unknown>, R = Record<string, unknown>> {
  /** Dotted id, for example `reports.sales_summary`. */
  id: string;
  /** Shown to the model. */
  description: string;
  /** Validated server-side; unknown fields are rejected. */
  inputSchema: JsonSchema;
  tier: AiToolTier;
  /** All required. */
  permissions: readonly PermissionId[];
  /** Extra permissions that only widen what the tool returns. */
  optionalPermissions?: readonly PermissionId[];
  /** Conversation kinds that expose the tool; omitted means every kind. */
  contexts?: readonly AiContextKind[];
  /** The `AI_TOOL_IDS` family the tool belongs to, or `read` for plain data lookups. */
  family: AiToolId | 'read';
  /** Chat only: never offered or run for local MCP clients, so existing tokens cannot read more. */
  chatOnly?: boolean;
  /** The owner can turn this tool off on its own (read tools always can). */
  switchable?: boolean;
  /** Still runs by name (stored proposals, tests) but is not offered to the model: a newer tool does the job. */
  superseded?: boolean;
  /** Replaces the arguments in audit rows and echoed result parameters when they hold personal data. */
  argsSummary?: (args: Record<string, unknown>) => Record<string, unknown>;
  /** Per-tool wall-clock cap and result size cap. */
  timeoutMs?: number;
  maxResultBytes?: number;
  run(ctx: ToolContext, args: A): ToolRunOutput<R> | Promise<ToolRunOutput<R>>;
}

export type ToolErrorCode =
  | 'unknown_tool'
  | 'permission_denied'
  | 'disabled'
  | 'not_in_context'
  | 'invalid_arguments'
  | 'timeout'
  | 'execution_error';

export type ToolResult<R = Record<string, unknown>> =
  | {
      ok: true;
      data: R;
      source: {
        tool: string;
        params: Record<string, unknown>;
        asOf: string;
        businessDate?: string;
      };
      truncated?: boolean;
      proposalId?: string;
    }
  | {
      ok: false;
      error: { code: ToolErrorCode; message: string };
      source: { tool: string };
    };
