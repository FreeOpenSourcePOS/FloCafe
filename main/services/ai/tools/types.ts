import type { PermissionId } from '../../../../shared/permissions';
import type { AiToolId } from '../../../../shared/ai';
import type {
  AiConfirmationPreview,
  AiConfirmationResult,
  AiConfirmedToolId,
} from '../../../../shared/ai-confirmations';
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

/** 0 read, 1 proposal, 2 confirmed operation, 3 prepare-only card (financial; never executable). */
export type AiToolTier = 0 | 1 | 2 | 3;

/** What a tier 2 tool does once the person confirms; the model only ever prepares it. */
export interface ConfirmedOperation<A = Record<string, unknown>> {
  /** Extra permissions this call needs beyond the tool's own, checked again at confirmation. */
  extraPermissions?(args: A): readonly PermissionId[];
  /** Builds the preview from live data; throws `AiError` for a request that cannot run. */
  prepare(args: A): { preview: AiConfirmationPreview; customerId?: string | null };
  /** Runs the real route or service logic for the confirming user. */
  execute(
    ctx: { userId: string; confirmationId: string },
    args: A,
    preview: AiConfirmationPreview,
  ): Promise<AiConfirmationResult>;
}

export type ToolContext = AiToolExecutionContext & {
  /** The conversation kind; narrows which tools are available, never widens permissions. */
  contextKind?: AiContextKind;
  /** When false the call is not written to `ai_tool_calls` (server-side context lookups). */
  audit?: boolean;
};

export type ToolRunOutput<R = Record<string, unknown>> = {
  data: R;
  proposalId?: string;
  confirmationId?: string;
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
  family: AiToolId | AiConfirmedToolId | 'read';
  /** Chat only: never offered or run for local MCP clients, so existing tokens cannot read more. */
  chatOnly?: boolean;
  /** The owner can turn this tool off on its own (read tools always can). */
  switchable?: boolean;
  /** Still runs by name (stored proposals, tests) but is not offered to the model: a newer tool does the job. */
  superseded?: boolean;
  /** Tier 2 only: the prepare and execute halves; `run` creates the confirmation. */
  confirm?: ConfirmedOperation<any>;
  /** Replaces the arguments in audit rows and echoed result parameters when they hold personal data. */
  argsSummary?: (args: Record<string, unknown>) => Record<string, unknown>;
  /** Calls per person per minute; defaults to the tier's limit in `AI_TOOL_RATE_LIMITS_PER_MINUTE`. */
  rateLimitPerMinute?: number;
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
  | 'rate_limited'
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
      confirmationId?: string;
    }
  | {
      ok: false;
      error: { code: ToolErrorCode; message: string };
      source: { tool: string };
    };
