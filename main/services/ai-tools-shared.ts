import Decimal from 'decimal.js';
import type { PermissionId } from '../../shared/permissions';
import {
  AI_TOOL_MAX_RANGE_DAYS,
  AI_TOOL_MAX_ROWS,
  type AiSemanticToolName,
  type AiToolId,
} from '../../shared/ai';
import { businessDateForInstant, dayBoundsInTimezone } from '../../shared/business-date';
import { getCurrencyFractionDigits, getCurrencyMinorUnitFactor } from '../countries';
import { getDatabase, tenantBusinessDayStartTime } from '../db';
import { AiError } from './ai-error';
import type { PreparedAiProposal } from './ai-proposals';
import { hasPermission } from './authorization';
import { getTenantCurrency } from './refund';
import { resolveStoreTimezone } from './scheduled-orders';

export type AiToolExecutionContext = {
  userId: string;
  modelId: string;
  runId: string;
  stagedProposals?: PreparedAiProposal[];
  allowedPermissions?: ReadonlySet<PermissionId>;
  /** When false the call is not written to `ai_tool_calls` or counted against rate limits. */
  audit?: boolean;
};

export function hasToolPermission(ctx: AiToolExecutionContext, permission: PermissionId): boolean {
  if (!ctx.userId) return false;
  if (ctx.allowedPermissions && !ctx.allowedPermissions.has(permission)) {
    return false;
  }
  return hasPermission(ctx.userId, permission);
}

export type AiToolExecutionResult =
  | {
      ok: true;
      toolName: AiSemanticToolName;
      data: Record<string, unknown>;
      /** The tool capped its rows; the model must not read the list as complete. */
      truncated?: boolean;
      asOf?: string;
      businessDate?: string;
      /** The redacted arguments the tool ran with. */
      params?: Record<string, unknown>;
      proposalId?: string;
      confirmationId?: string;
    }
  | {
      ok: false;
      toolName: string;
      error: string;
    };

export type SemanticToolHandler = (
  ctx: AiToolExecutionContext,
  args: Record<string, unknown>,
) => { data: Record<string, unknown>; proposalId?: string };

export type SemanticToolSpec = {
  name: AiSemanticToolName;
  toolId: AiToolId;
  mode: 'read' | 'propose';
  permissions: readonly PermissionId[];
  optionalPermissions?: readonly PermissionId[];
  description: string;
  parameters: Record<string, unknown>;
  execute: SemanticToolHandler;
};

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
export const RECEIPT_FOOTER_KEY = 'bill_footer_message';
export const TABLE_QR_DESIGN_KEY = 'table_qr_design';

export function roundMoney(value: number, fractionDigits: number): number {
  const rounded = new Decimal(Number.isFinite(value) ? value : 0)
    .toDecimalPlaces(fractionDigits, Decimal.ROUND_HALF_UP)
    .toNumber();
  return Object.is(rounded, -0) ? 0 : rounded;
}

export function currencyMeta(db: ReturnType<typeof getDatabase>): {
  currency: string;
  minorFactor: number;
  fractionDigits: number;
} {
  const currency = getTenantCurrency(db);
  return {
    currency,
    minorFactor: getCurrencyMinorUnitFactor(currency),
    fractionDigits: getCurrencyFractionDigits(currency),
  };
}

function parseIsoDate(raw: unknown, field: string): string {
  if (typeof raw !== 'string' || !ISO_DATE_RE.test(raw.trim())) {
    throw new AiError(400, `${field} must use YYYY-MM-DD format`);
  }
  const value = raw.trim();
  const year = Number(value.slice(0, 4));
  const month = Number(value.slice(5, 7));
  const day = Number(value.slice(8, 10));
  const check = new Date(Date.UTC(year, month - 1, day));
  if (
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() + 1 !== month ||
    check.getUTCDate() !== day
  ) {
    throw new AiError(400, `${field} is not a valid calendar date`);
  }
  return value;
}

function shiftIsoDate(isoDate: string, deltaDays: number): string {
  const [y, m, d] = isoDate.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + deltaDays));
  return dt.toISOString().slice(0, 10);
}

export function resolveBoundedDateRange(
  db: ReturnType<typeof getDatabase>,
  args: Record<string, unknown>,
  options: { defaultLookbackDays?: number; defaultEndToToday?: boolean } = {},
): {
  timezone: string;
  startTime: string;
  startDate: string;
  endDate: string;
  windowStart: string;
  windowEnd: string;
} {
  const defaultLookbackDays = options.defaultLookbackDays ?? 0;
  const defaultEndToToday = options.defaultEndToToday ?? false;
  const timezone = resolveStoreTimezone(db);
  const startTime = tenantBusinessDayStartTime(db);
  const today = businessDateForInstant({ instant: new Date(), timezone, startTime });

  const hasStart =
    args.start_date !== undefined && args.start_date !== null && args.start_date !== '';
  const hasEnd = args.end_date !== undefined && args.end_date !== null && args.end_date !== '';

  let startDate: string;
  let endDate: string;
  if (!hasStart && !hasEnd) {
    endDate = today;
    startDate = defaultLookbackDays > 0 ? shiftIsoDate(today, -defaultLookbackDays) : today;
  } else if (hasStart && !hasEnd) {
    startDate = parseIsoDate(args.start_date, 'start_date');
    endDate = defaultEndToToday ? today : startDate;
  } else if (!hasStart && hasEnd) {
    endDate = parseIsoDate(args.end_date, 'end_date');
    startDate = defaultLookbackDays > 0 ? shiftIsoDate(endDate, -defaultLookbackDays) : endDate;
  } else {
    startDate = parseIsoDate(args.start_date, 'start_date');
    endDate = parseIsoDate(args.end_date, 'end_date');
  }

  if (startDate > endDate) {
    throw new AiError(400, 'start_date must be on or before end_date');
  }

  const startMs = Date.parse(`${startDate}T00:00:00Z`);
  const endMs = Date.parse(`${endDate}T00:00:00Z`);
  const spanDays = Math.round((endMs - startMs) / 86_400_000) + 1;
  if (spanDays > AI_TOOL_MAX_RANGE_DAYS) {
    throw new AiError(400, `Date range cannot exceed ${AI_TOOL_MAX_RANGE_DAYS} days`);
  }

  const [windowStart] = dayBoundsInTimezone(startDate, timezone, startTime);
  const [, windowEnd] = dayBoundsInTimezone(endDate, timezone, startTime);
  return { timezone, startTime, startDate, endDate, windowStart, windowEnd };
}

export function parseBoundedLimit(raw: unknown, defaultLimit: number): number {
  if (raw === undefined || raw === null) return Math.min(defaultLimit, AI_TOOL_MAX_ROWS);
  const n = typeof raw === 'number' ? raw : typeof raw === 'string' ? Number(raw) : NaN;
  if (!Number.isFinite(n) || !Number.isInteger(n) || n < 1) {
    throw new AiError(400, `limit must be an integer between 1 and ${AI_TOOL_MAX_ROWS}`);
  }
  return Math.min(n, AI_TOOL_MAX_ROWS);
}

export function parseOptionalString(
  raw: unknown,
  field: string,
  maxLength = 100,
): string | undefined {
  if (raw === undefined || raw === null || raw === '') return undefined;
  if (typeof raw !== 'string') throw new AiError(400, `${field} must be a string`);
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  if (trimmed.length > maxLength) {
    throw new AiError(400, `${field} must be at most ${maxLength} characters`);
  }
  return trimmed;
}

export function parseOptionalBoolean(raw: unknown, field: string, defaultValue: boolean): boolean {
  if (raw === undefined) return defaultValue;
  if (typeof raw !== 'boolean') {
    throw new AiError(400, `${field} must be a boolean`);
  }
  return raw;
}

export function parseStringArrayJson(raw: string | null | undefined): string[] {
  if (!raw || !raw.trim()) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (Array.isArray(parsed)) {
      return parsed
        .filter((entry): entry is string => typeof entry === 'string' && entry.trim().length > 0)
        .map((entry) => entry.trim().slice(0, 60))
        .slice(0, 20);
    }
    if (typeof parsed === 'string' && parsed.trim()) return [parsed.trim().slice(0, 60)];
  } catch {
    return raw
      .split(',')
      .map((item) => item.trim().slice(0, 60))
      .filter(Boolean)
      .slice(0, 20);
  }
  return [];
}

export function stockStatus(
  stockQuantity: number,
  lowStockThreshold: number | null,
): 'out_of_stock' | 'low_stock' | 'ok' {
  if (stockQuantity <= 0) return 'out_of_stock';
  if (lowStockThreshold !== null && stockQuantity <= lowStockThreshold) return 'low_stock';
  return 'ok';
}

export function queryVoidedItemSummary(
  db: ReturnType<typeof getDatabase>,
  windowStart: string,
  windowEnd: string,
): { voided_item_count: number; voided_item_subtotal: number } {
  // Include explicit voids and started-item waste (status='voided') plus real pending cancels,
  // excluding ordinary pending-item edits marked superseded=true in order_audit_log.
  return db
    .prepare(
      `
      SELECT
        COUNT(*) AS voided_item_count,
        COALESCE(SUM(oi.subtotal), 0) AS voided_item_subtotal
      FROM order_items oi
      JOIN orders o ON o.id = oi.order_id
      WHERE o.created_at >= ? AND o.created_at < ?
        AND (
          COALESCE(oi.status, 'active') = 'voided'
          OR (
            o.status != 'cancelled'
            AND COALESCE(oi.status, 'active') = 'cancelled'
            AND NOT EXISTS (
              SELECT 1
              FROM order_audit_log oal
              WHERE oal.order_id = oi.order_id
                AND oal.order_item_id = oi.id
                AND oal.action = 'item_edited'
                AND json_valid(oal.details_json)
                AND json_type(oal.details_json, '$.superseded') = 'true'
            )
          )
        )
      `,
    )
    .get(windowStart, windowEnd) as {
    voided_item_count: number;
    voided_item_subtotal: number;
  };
}

export function assertAllowedObjectKeys(
  record: Record<string, unknown>,
  allowedKeys: ReadonlySet<string>,
  contextLabel = 'argument',
): void {
  for (const key of Object.keys(record)) {
    if (!allowedKeys.has(key)) {
      throw new AiError(400, `Unknown ${contextLabel}: ${key}`);
    }
  }
}
