import type { PermissionId } from '../../shared/permissions';
import {
  AI_TOOL_MAX_ROWS,
  AI_TOOL_RESULT_MAX_BYTES,
  type AiSemanticToolName,
  type AiToolId,
} from '../../shared/ai';
import { AUDIT_CATEGORIES, AUDIT_OUTCOMES } from '../../shared/audit';
import { sanitizeLogTail } from '../lib/log-sanitizer';
import { AiError } from './ai-error';
import type { AiToolDefinition } from './ai-provider';
import { hasPermission } from './authorization';
import { executeAuditFilter } from './ai-tools-audit';
import {
  executeCatalogDescribe,
  executeCatalogInspect,
  executeCatalogPropose,
  executeSettingsTextPropose,
} from './ai-tools-catalog';
import { executeInventoryStatus } from './ai-tools-inventory';
import {
  executeMenuPerformance,
  executeSalesSummary,
  executeShiftsSummary,
} from './ai-tools-reports';
import {
  assertAllowedObjectKeys,
  hasToolPermission,
  type AiToolExecutionContext,
  type AiToolExecutionResult,
  type SemanticToolSpec,
} from './ai-tools-shared';

export type { AiToolExecutionContext, AiToolExecutionResult };

const SEMANTIC_TOOLS: readonly SemanticToolSpec[] = [
  {
    name: 'reports_sales_summary',
    toolId: 'reports.read',
    mode: 'read',
    permissions: ['ai.use', 'reports.view'],
    description:
      'Read aggregated store sales metrics (revenue, order count, average ticket, discounts, refunds, taxes, payment method, channel, and daily/hourly breakdown) for a bounded business-date range up to 90 days. Contains no customer or staff PII.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        start_date: {
          type: 'string',
          description: 'Inclusive store business date in YYYY-MM-DD format (defaults to today).',
        },
        end_date: {
          type: 'string',
          description:
            'Inclusive store business date in YYYY-MM-DD format (defaults to start_date).',
        },
        group_by: {
          type: 'string',
          enum: ['none', 'day', 'hour'],
          description: 'Optional time-series breakdown grouping (default: day).',
        },
      },
    },
    execute: executeSalesSummary,
  },
  {
    name: 'reports_menu_performance',
    toolId: 'reports.read',
    mode: 'read',
    permissions: ['ai.use', 'reports.view'],
    description:
      'Read menu performance over a bounded business-date range up to 90 days: top sellers, slow movers, zero-sale active items, and category totals (excluding cancelled orders and voided/refunded items).',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        start_date: {
          type: 'string',
          description: 'Inclusive store business date in YYYY-MM-DD format (defaults to today).',
        },
        end_date: {
          type: 'string',
          description:
            'Inclusive store business date in YYYY-MM-DD format (defaults to start_date).',
        },
        limit: {
          type: 'integer',
          minimum: 1,
          maximum: AI_TOOL_MAX_ROWS,
          description: 'Maximum rows per list (1-50, default 10).',
        },
        category_id: {
          type: 'string',
          description: 'Optional category ID filter.',
        },
        include_zero_sales: {
          type: 'boolean',
          description: 'Include active menu items with zero sales in the range (default true).',
        },
      },
    },
    execute: executeMenuPerformance,
  },
  {
    name: 'shifts_summary',
    toolId: 'reports.read',
    mode: 'read',
    permissions: ['ai.use', 'reports.view', 'cash.day-close'],
    optionalPermissions: ['cash.shifts.view'],
    description:
      'Read shift and day-close cash summaries: expected vs counted cash, variance, open sessions, and void/refund counts and totals over a bounded date range up to 90 days (no staff PII or PINs).',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        start_date: {
          type: 'string',
          description: 'Inclusive business date in YYYY-MM-DD format (defaults to 7-day window).',
        },
        end_date: {
          type: 'string',
          description: 'Inclusive business date in YYYY-MM-DD format (defaults to today).',
        },
        limit: {
          type: 'integer',
          minimum: 1,
          maximum: AI_TOOL_MAX_ROWS,
          description: 'Maximum closures to return (1-50, default 20).',
        },
      },
    },
    execute: executeShiftsSummary,
  },
  {
    name: 'catalog_inspect',
    toolId: 'catalog.propose',
    mode: 'read',
    permissions: ['ai.use', 'catalog.manage'],
    description:
      'Inspect menu products and categories (read-only): search products, check availability, prices, descriptions, image presence, dietary tags, and catalog gaps.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        search: {
          type: 'string',
          description: 'Optional substring search across product name, SKU, or description.',
        },
        category_id: {
          type: 'string',
          description: 'Optional category ID filter.',
        },
        gap: {
          type: 'string',
          enum: [
            'all',
            'missing_description',
            'missing_image',
            'missing_dietary_tags',
            'unavailable',
          ],
          description: 'Optional catalog gap filter (default: all).',
        },
        include_inactive: {
          type: 'boolean',
          description: 'Whether to include unavailable products (default true).',
        },
        limit: {
          type: 'integer',
          minimum: 1,
          maximum: AI_TOOL_MAX_ROWS,
          description: 'Maximum products to return (1-50, default 25).',
        },
      },
    },
    execute: executeCatalogInspect,
  },
  {
    name: 'inventory_status',
    toolId: 'inventory.propose',
    mode: 'read',
    permissions: ['ai.use', 'inventory.manage'],
    optionalPermissions: ['supplies.manage'],
    description:
      'Read tracked inventory stock levels for products, supplies, and add-ons, including low-stock and out-of-stock status.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        filter: {
          type: 'string',
          enum: ['all', 'low_stock', 'out_of_stock'],
          description: 'Filter tracked items by stock health (default: all).',
        },
        search: {
          type: 'string',
          description: 'Optional item name filter.',
        },
        limit: {
          type: 'integer',
          minimum: 1,
          maximum: AI_TOOL_MAX_ROWS,
          description: 'Maximum combined items to return (1-50, default 30).',
        },
      },
    },
    execute: executeInventoryStatus,
  },
  {
    name: 'audit_filter',
    toolId: 'audit.filter',
    mode: 'read',
    permissions: ['ai.use', 'audit.view'],
    optionalPermissions: ['audit.security.view'],
    description:
      'Read PII-scrubbed store audit events filtered by bounded date range (max 90 days), entity type, action, category, or outcome.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        start_date: {
          type: 'string',
          description: 'Inclusive business date in YYYY-MM-DD format (defaults to last 7 days).',
        },
        end_date: {
          type: 'string',
          description: 'Inclusive business date in YYYY-MM-DD format (defaults to today).',
        },
        entity_type: {
          type: 'string',
          description: 'Optional entity type filter (e.g. product, order, settings).',
        },
        entity_id: {
          type: 'string',
          description: 'Optional entity ID filter (used together with entity_type).',
        },
        action: {
          type: 'string',
          description: 'Optional exact audit action filter (e.g. product.updated).',
        },
        category: {
          type: 'string',
          description: 'Optional audit category filter.',
        },
        outcome: {
          type: 'string',
          enum: ['success', 'failure', 'denied', 'rate_limited'],
          description: 'Optional audit outcome filter.',
        },
        limit: {
          type: 'integer',
          minimum: 1,
          maximum: AI_TOOL_MAX_ROWS,
          description: 'Maximum events to return (1-50, default 25).',
        },
      },
    },
    execute: executeAuditFilter,
  },
  {
    name: 'catalog_describe',
    toolId: 'catalog.describe',
    mode: 'propose',
    permissions: ['ai.use', 'catalog.manage'],
    description:
      'Create a pending human-reviewed proposal to update one or more product descriptions. Never mutates the catalog directly; staff must review and apply the proposal.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['changes'],
      properties: {
        changes: {
          type: 'array',
          minItems: 1,
          maxItems: AI_TOOL_MAX_ROWS,
          items: {
            type: 'object',
            additionalProperties: false,
            required: ['product_id', 'description'],
            properties: {
              product_id: { type: 'string', description: 'Existing product ID.' },
              description: {
                type: ['string', 'null'],
                description:
                  'Proposed product description (max 2000 chars). Must not add unverified allergen, dietary, nutrition, origin, or health claims.',
              },
            },
          },
        },
      },
    },
    execute: executeCatalogDescribe,
  },
  {
    name: 'catalog_propose',
    toolId: 'catalog.propose',
    mode: 'propose',
    permissions: ['ai.use', 'catalog.manage'],
    description:
      'Create a pending human-reviewed proposal to update product name, description, or availability (is_available). Never mutates the catalog directly.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['changes'],
      properties: {
        changes: {
          type: 'array',
          minItems: 1,
          maxItems: AI_TOOL_MAX_ROWS,
          items: {
            type: 'object',
            additionalProperties: false,
            required: ['product_id', 'field', 'value'],
            properties: {
              product_id: { type: 'string', description: 'Existing product ID.' },
              field: {
                type: 'string',
                enum: ['name', 'description', 'is_available'],
                description: 'Allowed product field to propose changing.',
              },
              value: {
                description:
                  'Proposed value (string for name/description, boolean for is_available).',
              },
            },
          },
        },
      },
    },
    execute: executeCatalogPropose,
  },
  {
    name: 'settings_text_propose',
    toolId: 'settings.text.propose',
    mode: 'propose',
    permissions: ['ai.use', 'settings.manage'],
    description:
      'Create a pending human-reviewed proposal to update store receipt footer or QR table card text. Never mutates settings directly.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['field', 'value'],
      properties: {
        field: {
          type: 'string',
          enum: ['receipt_footer', 'qr_card_text'],
          description: 'Allowed text setting to propose changing.',
        },
        value: {
          type: 'string',
          description: 'Proposed text value.',
        },
      },
    },
    execute: executeSettingsTextPropose,
  },
];

const SEMANTIC_TOOLS_BY_NAME = new Map<string, SemanticToolSpec>(
  SEMANTIC_TOOLS.map((spec) => [spec.name, spec]),
);

function userHasAllPermissions(userId: string, permissions: readonly PermissionId[]): boolean {
  if (!userId) return false;
  return permissions.every((perm) => hasPermission(userId, perm));
}

export function listPermittedAiTools(userId: string): {
  name: AiSemanticToolName;
  toolId: AiToolId;
  mode: 'read' | 'propose';
  permissions: readonly PermissionId[];
}[] {
  if (!userId || !hasPermission(userId, 'ai.use')) return [];
  return SEMANTIC_TOOLS.filter((spec) => userHasAllPermissions(userId, spec.permissions)).map(
    (spec) => ({
      name: spec.name,
      toolId: spec.toolId,
      mode: spec.mode,
      permissions: spec.permissions,
    }),
  );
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
  for (const spec of SEMANTIC_TOOLS) {
    if (spec.mode !== 'read') continue;
    for (const perm of spec.permissions) {
      unique.add(perm);
    }
    for (const perm of spec.optionalPermissions ?? []) {
      unique.add(perm);
    }
  }
  return [...unique];
}

export function getPermittedReadOnlyAiTools(
  userId: string,
  allowedPermissions?: ReadonlySet<PermissionId>,
): ReadOnlyAiToolDescriptor[] {
  if (!userId || !hasPermission(userId, 'ai.use')) return [];
  if (allowedPermissions && !allowedPermissions.has('ai.use')) return [];
  return SEMANTIC_TOOLS.filter(
    (spec) =>
      spec.mode === 'read' &&
      userHasAllPermissions(userId, spec.permissions) &&
      (!allowedPermissions || spec.permissions.every((perm) => allowedPermissions.has(perm))),
  ).map((spec) => ({
    name: spec.name,
    description: spec.description,
    inputSchema: spec.parameters,
    permissions: spec.permissions,
  }));
}

export function executeReadOnlyAiTool(
  ctx: AiToolExecutionContext,
  toolName: string,
  rawArgs: string | Record<string, unknown>,
  allowedPermissions?: ReadonlySet<PermissionId>,
): ReadOnlyAiToolExecutionResult {
  const normalizedName = typeof toolName === 'string' ? toolName.trim() : '';
  const spec = SEMANTIC_TOOLS_BY_NAME.get(normalizedName);
  if (!spec || spec.mode !== 'read') {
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
  if (!spec.permissions.every((perm) => hasToolPermission(scopedCtx, perm))) {
    return {
      ok: false,
      toolName: spec.name,
      error: 'Permission denied for this tool',
      reasonCode: 'permission_denied',
    };
  }
  const result = executeAiTool(scopedCtx, spec.name, rawArgs);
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

export function getPermittedAiToolDefinitions(userId: string): AiToolDefinition[] {
  if (!userId || !hasPermission(userId, 'ai.use')) return [];
  return SEMANTIC_TOOLS.filter((spec) => userHasAllPermissions(userId, spec.permissions)).map(
    (spec) => ({
      type: 'function' as const,
      function: {
        name: spec.name,
        description: spec.description,
        parameters: spec.parameters,
      },
    }),
  );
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

export function sanitizeToolName(raw: unknown, fallback = 'unknown'): string {
  if (typeof raw !== 'string') return fallback;
  return raw.replace(/[^a-zA-Z0-9_.-]/g, '').slice(0, 64) || fallback;
}

export function executeAiTool(
  ctx: AiToolExecutionContext,
  toolName: string,
  rawArgs: string | Record<string, unknown>,
): AiToolExecutionResult {
  const normalizedName = typeof toolName === 'string' ? toolName.trim() : '';
  const spec = SEMANTIC_TOOLS_BY_NAME.get(normalizedName);
  if (!spec) {
    return {
      ok: false,
      toolName: sanitizeToolName(normalizedName, 'unknown'),
      error: 'Unknown or prohibited tool',
    };
  }
  if (!spec.permissions.every((perm) => hasToolPermission(ctx, perm))) {
    return {
      ok: false,
      toolName: spec.name,
      error: 'Permission denied for this tool',
    };
  }
  try {
    const args = parseToolArgs(rawArgs);
    const props = spec.parameters.properties;
    if (
      spec.parameters.additionalProperties === false &&
      props &&
      typeof props === 'object' &&
      !Array.isArray(props)
    ) {
      assertAllowedObjectKeys(args, new Set(Object.keys(props)), 'argument');
    }
    const result = spec.execute(ctx, args);
    return {
      ok: true,
      toolName: spec.name,
      data: result.data,
      ...(result.proposalId ? { proposalId: result.proposalId } : {}),
    };
  } catch (err) {
    if (err instanceof AiError) {
      return {
        ok: false,
        toolName: spec.name,
        error: err.message,
      };
    }
    // Log unexpected tool failures without raw arguments and with secret redaction.
    const rawDetail = err instanceof Error ? err.stack || err.message : String(err);
    console.error(`[AI] Tool ${spec.name} failed unexpectedly:`, sanitizeLogTail(rawDetail));
    return {
      ok: false,
      toolName: spec.name,
      error: 'Tool execution failed',
    };
  }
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
    ? { ok: true, tool: safeName, data: result.data }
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
