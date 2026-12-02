/**
 * Read model over `audit_log` and the four older audit tables. Each source is
 * filtered and ordered by its own index, and the pages are merged on the keyset
 * (occurred_at, source rank, id), so concurrent writes cannot duplicate or skip
 * a row between pages.
 */
import type Database from 'better-sqlite3';
import {
  AUDIT_ACTIONS,
  AUDIT_CATEGORIES,
  AUDIT_OUTCOMES,
  AUDIT_PAGE_SIZE_DEFAULT,
  AUDIT_PAGE_SIZE_MAX,
  AUDIT_SECURITY_CATEGORY,
  AUDIT_SEVERITIES,
  AUDIT_SOURCES,
  LEGACY_ORDER_ACTIONS,
  type AuditActionId,
  type AuditChange,
  type AuditDatePreset,
  type AuditEntry,
} from '../../shared/audit';
import {
  businessDateForInstant,
  dayBoundsInTimezone,
  formatStoreLocalDateTime,
} from '../../shared/business-date';
import { getCurrencyMinorUnitFactor } from '../countries';
import { getDatabase, getSettingValue, tenantBusinessDayStartTime } from '../db';

export class AuditQueryError extends Error {
  constructor(
    message: string,
    readonly statusCode = 400,
    readonly code = 'invalid_audit_filter',
  ) {
    super(message);
  }
}

export type AuditFilters = {
  search?: string;
  /** Resolved UTC bounds, half-open `[from, to)`. */
  from?: string;
  to?: string;
  timeFrom?: string;
  timeTo?: string;
  actors?: string[];
  actorTypes?: string[];
  roles?: string[];
  categories?: string[];
  actions?: string[];
  severities?: string[];
  outcomes?: string[];
  sources?: string[];
  entityType?: string;
  entityId?: string;
  terminal?: string;
  amountMin?: number;
  amountMax?: number;
  order?: 'newest' | 'oldest';
};

export type AuditViewer = { canViewSecurity: boolean };

type Column =
  | 'actor_type'
  | 'actor_id'
  | 'actor_name'
  | 'actor_role'
  | 'category'
  | 'action'
  | 'entity_type'
  | 'entity_id'
  | 'entity_name'
  | 'severity'
  | 'outcome'
  | 'source'
  | 'terminal'
  | 'amount'
  | 'correlation_id'
  | 'changes_json'
  | 'details_json';

type SourceDefinition = {
  key: 'log' | 'order' | 'auth' | 'authz' | 'tax';
  rank: number;
  from: string;
  time: string;
  id: string;
  columns: Record<Column, string>;
  /** Every registry action this source can contain, used to skip impossible sources. */
  actions: readonly AuditActionId[];
  entity: (type: string, id: string) => { sql: string; params: unknown[] } | null;
  searchText: string;
};

function quote(value: string): string {
  return `'${value.replace(/'/g, "''")}'`;
}

function caseOf(
  column: string,
  mapping: Readonly<Record<string, string>>,
  fallback: string,
): string {
  const branches = Object.entries(mapping)
    .map(([from, to]) => `WHEN ${quote(from)} THEN ${quote(to)}`)
    .join(' ');
  return `CASE ${column} ${branches} ELSE ${quote(fallback)} END`;
}

function legacyOrderCase(field: 'category' | 'severity'): string {
  const mapping = Object.fromEntries(
    Object.entries(LEGACY_ORDER_ACTIONS).map(([legacy, action]) => [
      legacy,
      AUDIT_ACTIONS[action][field],
    ]),
  );
  return caseOf('a.action', mapping, AUDIT_ACTIONS['order.other'][field]);
}

/** A value `recordOrderAudit` adds to the details of a write made with an API key. */
function orderKey(key: 'api_key_id' | 'api_key_label' | 'actor_type'): string {
  return `CASE WHEN json_valid(a.details_json) THEN json_extract(a.details_json, '$.${key}') END`;
}

function minorUnitFactor(): number {
  const currency = getSettingValue('currency');
  return currency ? getCurrencyMinorUnitFactor(currency) : 1;
}

function sourceDefinitions(): SourceDefinition[] {
  const NONE = 'NULL';
  const orderAmount = `CASE WHEN json_valid(a.details_json) THEN COALESCE(
    json_extract(a.details_json, '$.amount'),
    json_extract(a.details_json, '$.amount_cents') / ${minorUnitFactor()}.0) END`;
  return [
    {
      key: 'log',
      rank: 0,
      from: 'audit_log a',
      time: 'a.occurred_at',
      id: 'a.id',
      columns: {
        actor_type: 'a.actor_type',
        actor_id: 'a.actor_id',
        actor_name: 'a.actor_name',
        actor_role: 'a.actor_role',
        category: 'a.category',
        action: 'a.action',
        entity_type: 'a.entity_type',
        entity_id: 'a.entity_id',
        entity_name: 'a.entity_name',
        severity: 'a.severity',
        outcome: 'a.outcome',
        source: 'a.source',
        terminal: 'a.terminal',
        amount: 'a.amount',
        correlation_id: 'a.correlation_id',
        changes_json: 'a.changes_json',
        details_json: 'a.details_json',
      },
      actions: Object.keys(AUDIT_ACTIONS) as AuditActionId[],
      entity: (type, id) => {
        if (type === 'order') return { sql: 'a.order_ref = ?', params: [id] };
        const types =
          type === 'staff'
            ? ['staff', 'auth']
            : type === 'product'
              ? ['product', 'recipe']
              : [type];
        return {
          sql: `a.entity_id = ? AND a.entity_type IN (${types.map(() => '?').join(', ')})`,
          params: [id, ...types],
        };
      },
      searchText: 'a.search_text',
    },
    {
      key: 'order',
      rank: 1,
      from: `order_audit_log a
        LEFT JOIN users u ON u.id = a.actor_user_id
        LEFT JOIN orders o ON o.id = a.order_id`,
      time: 'a.created_at',
      id: 'a.id',
      columns: {
        actor_type: `CASE WHEN ${orderKey('api_key_id')} IS NULL THEN 'staff'
          ELSE COALESCE(${orderKey('actor_type')}, 'api_key') END`,
        actor_id: `COALESCE(${orderKey('api_key_id')}, a.actor_user_id)`,
        actor_name: `COALESCE(${orderKey('api_key_label')}, u.name)`,
        actor_role: `CASE WHEN ${orderKey('api_key_id')} IS NULL THEN u.role END`,
        category: legacyOrderCase('category'),
        action: caseOf('a.action', LEGACY_ORDER_ACTIONS, 'order.other'),
        entity_type: `CASE WHEN a.order_item_id IS NULL THEN 'order' ELSE 'order_item' END`,
        entity_id: 'CAST(COALESCE(a.order_item_id, a.order_id) AS TEXT)',
        entity_name: 'o.order_number',
        severity: legacyOrderCase('severity'),
        outcome: `'success'`,
        source: NONE,
        terminal: NONE,
        amount: orderAmount,
        correlation_id: NONE,
        changes_json: NONE,
        details_json: 'a.details_json',
      },
      actions: [...new Set([...Object.values(LEGACY_ORDER_ACTIONS), 'order.other' as const])],
      entity: (type, id) => {
        if (type === 'order') return { sql: 'a.order_id = ?', params: [id] };
        if (type === 'order_item') return { sql: 'a.order_item_id = ?', params: [id] };
        if (type === 'bill') {
          return {
            sql: `json_valid(a.details_json) AND CAST(json_extract(a.details_json, '$.bill_id') AS TEXT) = ?`,
            params: [id],
          };
        }
        return null;
      },
      searchText: `lower(COALESCE(o.order_number, '') || ' ' || COALESCE(u.name, '') || ' ' || a.action || ' ' || COALESCE(a.details_json, ''))`,
    },
    {
      key: 'auth',
      rank: 2,
      from: 'auth_audit_log a LEFT JOIN users u ON u.id = a.user_id',
      time: 'a.created_at',
      id: 'a.id',
      columns: {
        actor_type: `CASE WHEN a.user_id IS NULL THEN 'system' ELSE 'staff' END`,
        actor_id: 'a.user_id',
        actor_name: 'u.name',
        actor_role: 'u.role',
        category: `'security'`,
        action: `'auth.pin_login'`,
        entity_type: `'auth'`,
        entity_id: 'a.user_id',
        entity_name: 'u.name',
        severity: `CASE a.outcome WHEN 'success' THEN 'info' ELSE 'critical' END`,
        outcome: 'a.outcome',
        source: `CASE WHEN json_valid(a.details_json) THEN
          CASE json_extract(a.details_json, '$.service')
            WHEN 'kds' THEN 'kds' WHEN 'server-app' THEN 'server_app' ELSE 'pos' END END`,
        terminal: 'a.ip_address',
        amount: NONE,
        correlation_id: NONE,
        changes_json: NONE,
        details_json: 'a.details_json',
      },
      actions: ['auth.pin_login'],
      entity: (type, id) =>
        type === 'staff' || type === 'auth' ? { sql: 'a.user_id = ?', params: [id] } : null,
      searchText: `lower(COALESCE(u.name, '') || ' ' || a.event_type || ' ' || a.outcome || ' ' || COALESCE(a.ip_address, ''))`,
    },
    {
      key: 'authz',
      rank: 3,
      from: `authorization_audit_log a
        LEFT JOIN users u ON u.id = a.actor_user_id
        LEFT JOIN users t ON a.target_type = 'user' AND t.id = a.target_id`,
      time: 'a.created_at',
      id: 'a.id',
      columns: {
        actor_type: `'staff'`,
        actor_id: 'a.actor_user_id',
        actor_name: 'u.name',
        actor_role: 'u.role',
        category: `'security'`,
        action: `'permission.changed'`,
        entity_type: `CASE a.target_type WHEN 'user' THEN 'staff' ELSE 'role' END`,
        entity_id: 'a.target_id',
        entity_name: 'COALESCE(t.name, a.target_id)',
        severity: `'critical'`,
        outcome: `'success'`,
        source: NONE,
        terminal: NONE,
        amount: NONE,
        correlation_id: 'a.batch_id',
        changes_json: `json_object(a.permission_id, json_object('from', a.previous_effect, 'to', a.next_effect))`,
        details_json: `json_object('permission_id', a.permission_id)`,
      },
      actions: ['permission.changed'],
      entity: (type, id) => {
        if (type === 'staff') {
          return { sql: `a.target_type = 'user' AND a.target_id = ?`, params: [id] };
        }
        if (type === 'role') {
          return { sql: `a.target_type = 'role' AND a.target_id = ?`, params: [id] };
        }
        return null;
      },
      searchText: `lower(COALESCE(u.name, '') || ' ' || COALESCE(t.name, '') || ' ' || a.permission_id || ' ' || a.target_id)`,
    },
    {
      key: 'tax',
      rank: 4,
      from: 'tax_config_audit a LEFT JOIN users u ON u.id = a.actor_user_id',
      time: 'a.created_at',
      id: 'a.id',
      columns: {
        actor_type: `CASE WHEN a.actor_user_id IS NULL THEN 'system' ELSE 'staff' END`,
        actor_id: 'a.actor_user_id',
        actor_name: 'u.name',
        actor_role: 'u.role',
        category: `'tax'`,
        action: `'tax_config.changed'`,
        entity_type: `'tax_config'`,
        entity_id: 'COALESCE(a.override_id, a.pack_id)',
        entity_name: 'a.action',
        severity: `'critical'`,
        outcome: `'success'`,
        source: NONE,
        terminal: NONE,
        amount: NONE,
        correlation_id: NONE,
        changes_json: NONE,
        details_json: 'a.details_json',
      },
      actions: ['tax_config.changed'],
      entity: (type, id) =>
        type === 'tax_config'
          ? { sql: 'COALESCE(a.override_id, a.pack_id) = ?', params: [id] }
          : null,
      searchText: `lower(COALESCE(u.name, '') || ' ' || a.action || ' ' || COALESCE(a.pack_id, '') || ' ' || COALESCE(a.details_json, ''))`,
    },
  ];
}

// ── Parsing ─────────────────────────────────────────────────────────────────

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
const MAX_LIST_VALUES = 200;
const MAX_SEARCH_LENGTH = 100;

function single(query: Record<string, unknown>, key: string): string | undefined {
  const value = query[key];
  if (value === undefined || value === '') return undefined;
  if (typeof value !== 'string') throw new AuditQueryError(`${key} must be a single value`);
  return value;
}

function list(
  query: Record<string, unknown>,
  key: string,
  allowed?: readonly string[],
): string[] | undefined {
  const raw = query[key];
  if (raw === undefined || raw === '') return undefined;
  const values = (Array.isArray(raw) ? raw : [raw]).flatMap((value) => {
    if (typeof value !== 'string') throw new AuditQueryError(`${key} is invalid`);
    return value.split(',');
  });
  const cleaned = [...new Set(values.map((value) => value.trim()).filter(Boolean))];
  if (cleaned.length === 0) return undefined;
  if (cleaned.length > MAX_LIST_VALUES) throw new AuditQueryError(`${key} has too many values`);
  if (allowed) {
    const unknown = cleaned.find((value) => !allowed.includes(value));
    if (unknown) throw new AuditQueryError(`${key} has an unknown value`);
  }
  return cleaned;
}

function amount(query: Record<string, unknown>, key: string): number | undefined {
  const value = single(query, key);
  if (value === undefined) return undefined;
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) throw new AuditQueryError(`${key} must be a number`);
  return parsed;
}

function shiftDate(date: string, days: number): string {
  const instant = new Date(`${date}T12:00:00Z`);
  instant.setUTCDate(instant.getUTCDate() + days);
  return instant.toISOString().slice(0, 10);
}

function storeTimezone(): string {
  const timezone = getSettingValue('timezone');
  if (!timezone) {
    throw new AuditQueryError('Store timezone is not configured', 409, 'regional_not_configured');
  }
  return timezone;
}

/** Resolves a named range to UTC bounds using the store timezone and business day. */
export function resolveAuditRange(
  preset: AuditDatePreset,
  options: { from?: string; to?: string; userId?: string | null; now?: Date } = {},
): { from?: string; to?: string } {
  const instant = options.now ?? new Date();
  if (preset === 'shift') {
    const db = getDatabase();
    const session = db
      .prepare(
        `SELECT opened_at FROM cash_sessions WHERE status = 'open'
         ORDER BY CASE WHEN opened_by = ? THEN 0 ELSE 1 END, opened_at DESC LIMIT 1`,
      )
      .get(options.userId ?? '') as { opened_at: string } | undefined;
    if (!session) throw new AuditQueryError('No shift is open', 409, 'no_open_shift');
    return { from: session.opened_at };
  }
  const timezone = storeTimezone();
  const startTime = tenantBusinessDayStartTime();
  const bounds = (date: string, start: string) => dayBoundsInTimezone(date, timezone, start);
  if (preset === 'today' || preset === 'yesterday') {
    const today = businessDateForInstant({ instant, timezone, startTime: '00:00' });
    const date = preset === 'today' ? today : shiftDate(today, -1);
    const [from, to] = bounds(date, '00:00');
    return { from, to };
  }
  if (preset === 'custom') {
    for (const [key, value] of [
      ['from', options.from],
      ['to', options.to],
    ] as const) {
      if (value !== undefined && (!DATE_RE.test(value) || Number.isNaN(Date.parse(value)))) {
        throw new AuditQueryError(`${key} must be a YYYY-MM-DD date`);
      }
    }
    if (options.from && options.to && options.from > options.to) {
      throw new AuditQueryError('from must not be after to');
    }
    return {
      from: options.from ? bounds(options.from, startTime)[0] : undefined,
      to: options.to ? bounds(options.to, startTime)[1] : undefined,
    };
  }
  const businessDate = businessDateForInstant({ instant, timezone, startTime });
  const days = preset === 'business_day' ? 1 : preset === 'last_7_days' ? 7 : 30;
  return {
    from: bounds(shiftDate(businessDate, 1 - days), startTime)[0],
    to: bounds(businessDate, startTime)[1],
  };
}

export function parseAuditFilters(
  query: Record<string, unknown>,
  userId?: string | null,
): AuditFilters {
  const preset = single(query, 'preset') as AuditDatePreset | undefined;
  const from = single(query, 'from');
  const to = single(query, 'to');
  const presets: AuditDatePreset[] = [
    'today',
    'yesterday',
    'business_day',
    'shift',
    'last_7_days',
    'last_30_days',
    'custom',
  ];
  if (preset && !presets.includes(preset)) throw new AuditQueryError('preset is invalid');
  const range =
    preset || from || to
      ? resolveAuditRange(preset ?? 'custom', { from, to, userId })
      : { from: undefined, to: undefined };
  const timeFrom = single(query, 'time_from');
  const timeTo = single(query, 'time_to');
  for (const value of [timeFrom, timeTo]) {
    if (value !== undefined && !TIME_RE.test(value)) {
      throw new AuditQueryError('time_from and time_to must be HH:MM');
    }
  }
  if (timeFrom || timeTo) storeTimezone();
  const search = single(query, 'q')?.trim();
  if (search && search.length > MAX_SEARCH_LENGTH) {
    throw new AuditQueryError('q is too long');
  }
  const order = single(query, 'order');
  if (order !== undefined && order !== 'newest' && order !== 'oldest') {
    throw new AuditQueryError('order must be newest or oldest');
  }
  const entityType = single(query, 'entity_type');
  const entityId = single(query, 'entity_id');
  if (entityId && !entityType) throw new AuditQueryError('entity_id needs entity_type');
  return {
    search: search || undefined,
    ...range,
    timeFrom,
    timeTo,
    actors: list(query, 'actor'),
    actorTypes: list(query, 'actor_type', ['staff', 'api_key', 'channel', 'system']),
    roles: list(query, 'role'),
    categories: list(query, 'category', AUDIT_CATEGORIES),
    actions: list(query, 'action', Object.keys(AUDIT_ACTIONS)),
    severities: list(query, 'severity', AUDIT_SEVERITIES),
    outcomes: list(query, 'outcome', AUDIT_OUTCOMES),
    sources: list(query, 'source', AUDIT_SOURCES),
    entityType,
    entityId,
    terminal: single(query, 'terminal'),
    amountMin: amount(query, 'amount_min'),
    amountMax: amount(query, 'amount_max'),
    order,
  };
}

// ── Querying ────────────────────────────────────────────────────────────────

type Cursor = { t: string; r: number; i: number };

export function encodeAuditCursor(cursor: Cursor): string {
  return Buffer.from(JSON.stringify(cursor)).toString('base64url');
}

export function decodeAuditCursor(raw: string): Cursor {
  try {
    const parsed = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8')) as Cursor;
    if (typeof parsed.t === 'string' && Number.isInteger(parsed.r) && Number.isInteger(parsed.i)) {
      return parsed;
    }
  } catch {
    // Reported below with the same message as a well-formed but wrong cursor.
  }
  throw new AuditQueryError('cursor is invalid', 400, 'invalid_cursor');
}

const localMinuteFunctions = new WeakMap<Database.Database, string>();
const offsetCache = new Map<string, number>();

/** Minutes east of UTC for a stored timestamp, cached per timezone and UTC hour. */
function offsetMinutes(timestamp: string, timezone: string): number {
  const hour = timestamp.slice(0, 13);
  const key = `${timezone}|${hour}`;
  let offset = offsetCache.get(key);
  if (offset === undefined) {
    const instant = new Date(`${hour.replace(' ', 'T')}:00:00Z`);
    const local = formatStoreLocalDateTime(instant, timezone);
    offset = Math.round((Date.parse(`${local.replace(' ', 'T')}Z`) - instant.getTime()) / 60_000);
    if (offsetCache.size > 50_000) offsetCache.clear();
    offsetCache.set(key, offset);
  }
  return offset;
}

function ensureLocalMinuteFunction(db: Database.Database): void {
  const timezone = storeTimezone();
  if (localMinuteFunctions.get(db) === timezone) return;
  db.function('flo_audit_local_minute', { deterministic: false }, (value: unknown) => {
    if (typeof value !== 'string' || value.length < 16) return null;
    const utc = Number(value.slice(11, 13)) * 60 + Number(value.slice(14, 16));
    return (((utc + offsetMinutes(value, timezone)) % 1440) + 1440) % 1440;
  });
  localMinuteFunctions.set(db, timezone);
}

function minuteOfDay(value: string): number {
  return Number(value.slice(0, 2)) * 60 + Number(value.slice(3, 5));
}

/** Above this many full-text hits, scanning the time index finds a page sooner. */
const SELECTIVE_MATCH_LIMIT = 5_000;

function logSearchClause(
  db: Database.Database,
  search: string,
): { sql: string; params: unknown[] } {
  const needle = search.toLowerCase();
  const scan = { sql: 'instr(a.search_text, ?) > 0', params: [needle] as unknown[] };
  // The trigram index cannot match fewer than three characters.
  if ([...needle].length < 3) return scan;
  const phrase = `"${needle.replace(/"/g, '""')}"`;
  try {
    const hits = db
      .prepare(
        `SELECT COUNT(*) AS count FROM (
           SELECT 1 FROM audit_log_fts WHERE audit_log_fts MATCH ? LIMIT ?)`,
      )
      .get(phrase, SELECTIVE_MATCH_LIMIT + 1) as { count: number };
    if (hits.count > SELECTIVE_MATCH_LIMIT) return scan;
  } catch {
    return scan;
  }
  return {
    sql: 'a.id IN (SELECT rowid FROM audit_log_fts WHERE audit_log_fts MATCH ?)',
    params: [phrase],
  };
}

type Where = { clauses: string[]; params: unknown[] };

function sourceCanMatch(
  source: SourceDefinition,
  filters: AuditFilters,
  viewer: AuditViewer,
): boolean {
  return source.actions.some((id) => {
    const definition = AUDIT_ACTIONS[id];
    if (!viewer.canViewSecurity && definition.category === AUDIT_SECURITY_CATEGORY) return false;
    if (filters.actions && !filters.actions.includes(id)) return false;
    if (filters.categories && !filters.categories.includes(definition.category)) return false;
    return true;
  });
}

/** Returns null when this source cannot contain a matching row. */
function buildWhere(
  db: Database.Database,
  source: SourceDefinition,
  filters: AuditFilters,
  viewer: AuditViewer,
): Where | null {
  if (!sourceCanMatch(source, filters, viewer)) return null;
  const where: Where = { clauses: [], params: [] };
  const add = (sql: string, ...params: unknown[]) => {
    where.clauses.push(`(${sql})`);
    where.params.push(...params);
  };
  const within = (expression: string, values: string[]) =>
    add(`${expression} IN (${values.map(() => '?').join(', ')})`, ...values);
  const columns = source.columns;

  if (!viewer.canViewSecurity) add(`${columns.category} <> ?`, AUDIT_SECURITY_CATEGORY);
  if (filters.from) add(`${source.time} >= ?`, filters.from);
  if (filters.to) add(`${source.time} < ?`, filters.to);
  if (filters.categories) within(columns.category, filters.categories);
  if (filters.actions) within(columns.action, filters.actions);
  if (filters.severities) within(columns.severity, filters.severities);
  if (filters.outcomes) within(columns.outcome, filters.outcomes);
  if (filters.sources) {
    if (columns.source === 'NULL') return null;
    within(columns.source, filters.sources);
  }
  if (filters.terminal) {
    if (columns.terminal === 'NULL') return null;
    add(`${columns.terminal} = ?`, filters.terminal);
  }
  if (filters.actorTypes) within(columns.actor_type, filters.actorTypes);
  if (filters.roles) within(columns.actor_role, filters.roles);
  if (filters.actors) {
    const ids = filters.actors.filter((actor) => actor !== 'system');
    const parts: string[] = [];
    if (ids.length > 0) parts.push(`${columns.actor_id} IN (${ids.map(() => '?').join(', ')})`);
    if (filters.actors.includes('system')) parts.push(`${columns.actor_type} = 'system'`);
    add(parts.join(' OR '), ...ids);
  }
  if (filters.amountMin !== undefined || filters.amountMax !== undefined) {
    if (columns.amount === 'NULL') return null;
    if (filters.amountMin !== undefined) add(`${columns.amount} >= ?`, filters.amountMin);
    if (filters.amountMax !== undefined) add(`${columns.amount} <= ?`, filters.amountMax);
  }
  if (filters.entityType) {
    if (filters.entityId) {
      const match = source.entity(filters.entityType, filters.entityId);
      if (!match) return null;
      add(match.sql, ...match.params);
    } else {
      add(`${columns.entity_type} = ?`, filters.entityType);
    }
  }
  if (filters.timeFrom || filters.timeTo) {
    ensureLocalMinuteFunction(db);
    const start = minuteOfDay(filters.timeFrom ?? '00:00');
    const end = filters.timeTo ? minuteOfDay(filters.timeTo) : 1440;
    const local = `flo_audit_local_minute(${source.time})`;
    // A range that ends before it starts wraps past midnight.
    add(
      start <= end ? `${local} >= ? AND ${local} < ?` : `${local} >= ? OR ${local} < ?`,
      start,
      end,
    );
  }
  if (filters.search) {
    if (source.key === 'log') {
      const clause = logSearchClause(db, filters.search);
      add(clause.sql, ...clause.params);
    } else {
      add(`instr(${source.searchText}, ?) > 0`, filters.search.toLowerCase());
    }
  }
  return where;
}

function selectList(source: SourceDefinition): string {
  const columns = Object.entries(source.columns)
    .map(([name, expression]) => `${expression} AS ${name}`)
    .join(', ');
  return `${source.id} AS row_id, ${source.time} AS occurred_at, ${columns}`;
}

type Row = Record<Column, unknown> & { row_id: number; occurred_at: string };

function parseJsonObject(value: unknown): Record<string, unknown> | null {
  if (typeof value !== 'string' || !value) return null;
  try {
    const parsed = JSON.parse(value) as unknown;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : { value: parsed };
  } catch {
    return { value };
  }
}

function text(value: unknown): string | null {
  return value === null || value === undefined ? null : String(value);
}

function toEntry(source: SourceDefinition, row: Row): AuditEntry {
  return {
    id: `${source.key}:${row.row_id}`,
    occurred_at: row.occurred_at,
    actor: {
      type: String(row.actor_type),
      id: text(row.actor_id),
      name: text(row.actor_name),
      role: text(row.actor_role),
    },
    category: row.category as AuditEntry['category'],
    action: row.action as AuditActionId,
    entity: {
      type: String(row.entity_type),
      id: text(row.entity_id),
      name: text(row.entity_name),
    },
    severity: row.severity as AuditEntry['severity'],
    outcome: row.outcome as AuditEntry['outcome'],
    source: text(row.source) as AuditEntry['source'],
    terminal: text(row.terminal),
    amount: row.amount === null || row.amount === undefined ? null : Number(row.amount),
    correlation_id: text(row.correlation_id),
    changes: parseJsonObject(row.changes_json) as Record<string, AuditChange> | null,
    details: parseJsonObject(row.details_json),
  };
}

export type AuditPage = { entries: AuditEntry[]; next_cursor: string | null };

export function queryAudit(
  filters: AuditFilters,
  viewer: AuditViewer,
  page: { limit?: number; cursor?: string | null } = {},
  db: Database.Database = getDatabase(),
): AuditPage {
  const limit = Math.min(
    AUDIT_PAGE_SIZE_MAX,
    Math.max(1, Math.trunc(page.limit ?? AUDIT_PAGE_SIZE_DEFAULT) || AUDIT_PAGE_SIZE_DEFAULT),
  );
  const oldest = filters.order === 'oldest';
  const direction = oldest ? 'ASC' : 'DESC';
  const cursor = page.cursor ? decodeAuditCursor(page.cursor) : null;
  const candidates: { source: SourceDefinition; row: Row }[] = [];

  for (const source of sourceDefinitions()) {
    const where = buildWhere(db, source, filters, viewer);
    if (!where) continue;
    if (cursor) {
      // Newest order is (time DESC, rank ASC, id DESC); oldest is its mirror.
      const after = oldest ? '>' : '<';
      const sameInstantRankFollows = oldest ? source.rank < cursor.r : source.rank > cursor.r;
      if (source.rank === cursor.r) {
        where.clauses.push(
          `(${source.time} ${after}= ? AND (${source.time} ${after} ? OR ${source.id} ${after} ?))`,
        );
        where.params.push(cursor.t, cursor.t, cursor.i);
      } else {
        where.clauses.push(`${source.time} ${after}${sameInstantRankFollows ? '=' : ''} ?`);
        where.params.push(cursor.t);
      }
    }
    const sql = `SELECT ${selectList(source)} FROM ${source.from}
      ${where.clauses.length ? `WHERE ${where.clauses.join(' AND ')}` : ''}
      ORDER BY ${source.time} ${direction}, ${source.id} ${direction}
      LIMIT ?`;
    for (const row of db.prepare(sql).all(...where.params, limit + 1) as Row[]) {
      candidates.push({ source, row });
    }
  }

  const sign = oldest ? -1 : 1;
  candidates.sort((a, b) => {
    if (a.row.occurred_at !== b.row.occurred_at) {
      return sign * (a.row.occurred_at < b.row.occurred_at ? 1 : -1);
    }
    if (a.source.rank !== b.source.rank) return sign * (a.source.rank - b.source.rank);
    return sign * (b.row.row_id - a.row.row_id);
  });

  const selected = candidates.slice(0, limit);
  const last = selected[selected.length - 1];
  return {
    entries: selected.map(({ source, row }) => toEntry(source, row)),
    next_cursor:
      candidates.length > limit && last
        ? encodeAuditCursor({
            t: last.row.occurred_at,
            r: last.source.rank,
            i: last.row.row_id,
          })
        : null,
  };
}

export function getAuditEntry(
  id: string,
  viewer: AuditViewer,
  db: Database.Database = getDatabase(),
): AuditEntry | null {
  const match = /^([a-z]+):(\d{1,15})$/.exec(id);
  const source = match && sourceDefinitions().find((candidate) => candidate.key === match[1]);
  if (!match || !source) return null;
  const where = buildWhere(db, source, {}, viewer);
  if (!where) return null;
  const row = db
    .prepare(
      `SELECT ${selectList(source)} FROM ${source.from}
       WHERE ${[...where.clauses, `${source.id} = ?`].join(' AND ')}`,
    )
    .get(...where.params, Number(match[2])) as Row | undefined;
  return row ? toEntry(source, row) : null;
}

/** Facets count at most this many of the newest matching rows per source. */
export const AUDIT_FACET_SCAN_LIMIT = 50_000;

export type AuditFacets = {
  categories: Record<string, number>;
  actions: Record<string, number>;
  severities: Record<string, number>;
  outcomes: Record<string, number>;
  actors: { id: string; name: string | null; role: string | null; count: number }[];
  truncated: boolean;
};

export function auditFacets(
  filters: AuditFilters,
  viewer: AuditViewer,
  db: Database.Database = getDatabase(),
): AuditFacets {
  const facets: AuditFacets = {
    categories: {},
    actions: {},
    severities: {},
    outcomes: {},
    actors: [],
    truncated: false,
  };
  const actors = new Map<string, AuditFacets['actors'][number]>();
  const bump = (bucket: Record<string, number>, key: string, count: number) => {
    bucket[key] = (bucket[key] ?? 0) + count;
  };
  for (const source of sourceDefinitions()) {
    const where = buildWhere(db, source, filters, viewer);
    if (!where) continue;
    const columns = source.columns;
    const rows = db
      .prepare(
        `SELECT category, action, severity, outcome, actor_type, actor_id,
                MAX(actor_name) AS actor_name, MAX(actor_role) AS actor_role, COUNT(*) AS count
         FROM (
           SELECT ${columns.category} AS category, ${columns.action} AS action,
                  ${columns.severity} AS severity, ${columns.outcome} AS outcome,
                  ${columns.actor_type} AS actor_type, ${columns.actor_id} AS actor_id,
                  ${columns.actor_name} AS actor_name, ${columns.actor_role} AS actor_role
           FROM ${source.from}
           ${where.clauses.length ? `WHERE ${where.clauses.join(' AND ')}` : ''}
           ORDER BY ${source.time} DESC LIMIT ?
         )
         GROUP BY category, action, severity, outcome, actor_type, actor_id`,
      )
      .all(...where.params, AUDIT_FACET_SCAN_LIMIT) as {
      category: string;
      action: string;
      severity: string;
      outcome: string;
      actor_type: string;
      actor_id: string | null;
      actor_name: string | null;
      actor_role: string | null;
      count: number;
    }[];
    let scanned = 0;
    for (const row of rows) {
      scanned += row.count;
      bump(facets.categories, row.category, row.count);
      bump(facets.actions, row.action, row.count);
      bump(facets.severities, row.severity, row.count);
      bump(facets.outcomes, row.outcome, row.count);
      const actorId = row.actor_type === 'system' ? 'system' : row.actor_id;
      if (!actorId) continue;
      const actor = actors.get(actorId) ?? {
        id: actorId,
        name: row.actor_name,
        role: row.actor_role,
        count: 0,
      };
      actor.count += row.count;
      actor.name ??= row.actor_name;
      actor.role ??= row.actor_role;
      actors.set(actorId, actor);
    }
    if (scanned >= AUDIT_FACET_SCAN_LIMIT) facets.truncated = true;
  }
  facets.actors = [...actors.values()].sort((a, b) => b.count - a.count).slice(0, 100);
  return facets;
}
