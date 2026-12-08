import {
  AUDIT_CATEGORIES,
  AUDIT_OUTCOMES,
  isAuditActionId,
  type AuditEntry,
  type AuditOutcome,
} from '../../shared/audit';
import { getDatabase } from '../db';
import { sanitizeLogTail } from '../lib/log-sanitizer';
import { AiError } from './ai-error';
import { queryAudit, type AuditFilters } from './audit-query';
import { hasPermission } from './authorization';
import {
  parseBoundedLimit,
  parseOptionalString,
  resolveBoundedDateRange,
  type AiToolExecutionContext,
} from './ai-tools-shared';

const SAFE_ENTITY_TYPE_RE = /^[a-z0-9_]{1,40}$/;

const SAFE_AUDIT_ENTITY_NAME_TYPES: ReadonlySet<string> = new Set([
  'product',
  'product_variant',
  'category',
  'addon_group',
  'addon',
  'catalog',
  'supply',
  'recipe',
  'order',
  'order_item',
  'bill',
  'refund',
  'held_order',
  'channel_order',
  'floor',
  'kitchen_station',
  'counter',
  'cash_day',
  'cash_movement',
  'cash_drawer',
  'expense',
  'expense_category',
  'payment_method',
  'settings',
  'charges',
  'printer',
  'print_template',
  'tax_config',
  'sound',
  'role',
]);

const SAFE_AUDIT_ENTITY_ID_TYPES: ReadonlySet<string> = new Set([
  ...SAFE_AUDIT_ENTITY_NAME_TYPES,
  'cash_session',
  'table',
  'table_qr',
  'table_assist',
]);

const SAFE_AUDIT_DETAIL_KEYS = new Set([
  'operation',
  'report',
  'scope',
  'status',
  'reason_code',
  'count',
  'source',
  'batch_id',
  'model_id',
]);

function safeAuditSummary(entry: AuditEntry): string {
  const parts: string[] = [entry.action];
  if (entry.outcome && entry.outcome !== 'success') {
    parts.push(`outcome=${entry.outcome}`);
  }
  if (entry.amount !== null && Number.isFinite(entry.amount)) {
    parts.push(`amount=${entry.amount}`);
  }
  if (entry.changes && typeof entry.changes === 'object') {
    const fieldNames = Object.keys(entry.changes)
      .filter((key) => /^[a-zA-Z0-9_.-]{1,40}$/.test(key))
      .slice(0, 10);
    if (fieldNames.length > 0) {
      parts.push(`changed=[${fieldNames.join(', ')}]`);
    }
  }
  if (entry.details && typeof entry.details === 'object') {
    const detailTokens: string[] = [];
    for (const [key, val] of Object.entries(entry.details)) {
      if (!SAFE_AUDIT_DETAIL_KEYS.has(key)) continue;
      if (typeof val === 'number' || typeof val === 'boolean') {
        detailTokens.push(`${key}=${String(val)}`);
      } else if (typeof val === 'string' && /^[a-zA-Z0-9_.:/-]{1,64}$/.test(val)) {
        detailTokens.push(`${key}=${val}`);
      }
    }
    if (detailTokens.length > 0) {
      parts.push(detailTokens.slice(0, 5).join(', '));
    }
  }
  return sanitizeLogTail(parts.join('; '));
}

export function executeAuditFilter(ctx: AiToolExecutionContext, args: Record<string, unknown>) {
  const db = getDatabase();
  const { timezone, startDate, endDate, windowStart, windowEnd } = resolveBoundedDateRange(
    db,
    args,
    { defaultLookbackDays: 6, defaultEndToToday: true },
  );
  const limit = parseBoundedLimit(args.limit, 25);

  const entityType = parseOptionalString(args.entity_type, 'entity_type', 40);
  if (entityType && !SAFE_ENTITY_TYPE_RE.test(entityType)) {
    throw new AiError(400, 'Invalid entity_type');
  }
  const entityId = parseOptionalString(args.entity_id, 'entity_id', 128);
  if (entityId && !entityType) {
    throw new AiError(400, 'entity_id requires entity_type');
  }
  if (entityId && entityType && !SAFE_AUDIT_ENTITY_ID_TYPES.has(entityType.toLowerCase())) {
    throw new AiError(400, 'entity_id filtering is not permitted for this entity_type');
  }
  const action = parseOptionalString(args.action, 'action', 80);
  if (action && !isAuditActionId(action)) {
    throw new AiError(400, 'Invalid audit action');
  }
  const category = parseOptionalString(args.category, 'category', 40);
  if (category && !(AUDIT_CATEGORIES as readonly string[]).includes(category)) {
    throw new AiError(400, 'Invalid audit category');
  }
  const outcome = parseOptionalString(args.outcome, 'outcome', 32);
  if (outcome && !(AUDIT_OUTCOMES as readonly string[]).includes(outcome)) {
    throw new AiError(400, 'Invalid audit outcome');
  }

  const filters: AuditFilters = {
    from: windowStart,
    to: windowEnd,
    ...(entityType ? { entityType } : {}),
    ...(entityId ? { entityId } : {}),
    ...(action ? { actions: [action] } : {}),
    ...(category ? { categories: [category] } : {}),
    ...(outcome ? { outcomes: [outcome as AuditOutcome] } : {}),
    order: 'newest',
  };

  const canViewSecurity = hasPermission(ctx.userId, 'audit.security.view');
  const page = queryAudit(filters, { canViewSecurity }, { limit }, db);

  // Strictly project non-PII fields using operational allowlists for entity IDs and names.
  const events = page.entries.slice(0, limit).map((entry) => {
    const normalizedType = entry.entity.type.toLowerCase();
    return {
      timestamp: entry.occurred_at,
      action: entry.action,
      category: entry.category,
      severity: entry.severity,
      outcome: entry.outcome,
      entityType: entry.entity.type,
      entityId: SAFE_AUDIT_ENTITY_ID_TYPES.has(normalizedType) ? entry.entity.id : null,
      entityName: SAFE_AUDIT_ENTITY_NAME_TYPES.has(normalizedType) ? entry.entity.name : null,
      source: entry.source,
      actorType: entry.actor.type,
      actorRole: entry.actor.role,
      summary: safeAuditSummary(entry),
    };
  });

  return {
    data: {
      startDate,
      endDate,
      timezone,
      count: events.length,
      hasMore: Boolean(page.next_cursor),
      events,
    },
  };
}
