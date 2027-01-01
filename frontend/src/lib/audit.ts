import { auditActionParts, type AuditQuickFilter } from '@shared/audit';

/** Query parameters the audit screen keeps in the URL and sends to the API. */
export const AUDIT_QUERY_KEYS = [
  'q',
  'preset',
  'from',
  'to',
  'time_from',
  'time_to',
  'actor',
  'actor_type',
  'role',
  'category',
  'action',
  'severity',
  'outcome',
  'source',
  'entity_type',
  'entity_id',
  'terminal',
  'amount_min',
  'amount_max',
  'order',
] as const;

export type AuditQueryKey = (typeof AUDIT_QUERY_KEYS)[number];
export type AuditQuery = Partial<Record<AuditQueryKey, string>>;

export function auditQueryFromSearch(search: URLSearchParams): AuditQuery {
  const query: AuditQuery = {};
  for (const key of AUDIT_QUERY_KEYS) {
    const value = search.get(key);
    if (value) query[key] = value;
  }
  return query;
}

export function auditSearchString(query: AuditQuery): string {
  const params = new URLSearchParams();
  for (const key of AUDIT_QUERY_KEYS) {
    const value = query[key];
    if (value) params.set(key, value);
  }
  return params.toString();
}

export function quickFilterQuery(filter: AuditQuickFilter): AuditQuery {
  const query: AuditQuery = {};
  if (filter.actions) query.action = filter.actions.join(',');
  if (filter.outcomes) query.outcome = filter.outcomes.join(',');
  if (filter.sources) query.source = filter.sources.join(',');
  if (filter.actorTypes) query.actor_type = filter.actorTypes.join(',');
  if (filter.timeFrom) query.time_from = filter.timeFrom;
  if (filter.timeTo) query.time_to = filter.timeTo;
  return query;
}

// Verbs that read the same to an owner share one translated label.
const VERB_ALIASES: Readonly<Record<string, string>> = {
  bulk_updated: 'updated',
  changed: 'updated',
  order_moved: 'moved',
  items_moved: 'moved',
  payment_recorded: 'paid',
  schedule_updated: 'rescheduled',
  recorded: 'created',
  checkout_created: 'created',
  manual_started: 'created',
  verified: 'paid',
  manual_confirmed: 'paid',
  mismatch: 'failed',
  manual_declined: 'rejected',
  manual_claimed: 'received',
  refunded: 'payment_reversed',
  refund_requested: 'payment_reversed',
  refund_failed: 'failed',
  manual_refund_required: 'failed',
  settings_updated: 'updated',
};

export function auditVerbKey(action: string): string {
  const { verb } = auditActionParts(action);
  return VERB_ALIASES[verb] ?? verb;
}

export type SavedAuditView = { name: string; query: AuditQuery };

const SAVED_VIEWS_KEY = 'flo-audit-views';
const MAX_SAVED_VIEWS = 20;

export function loadSavedAuditViews(userId: string | number): SavedAuditView[] {
  try {
    const raw = window.localStorage.getItem(`${SAVED_VIEWS_KEY}:${userId}`);
    const parsed = raw ? (JSON.parse(raw) as unknown) : [];
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (view): view is SavedAuditView =>
        Boolean(view) && typeof view.name === 'string' && typeof view.query === 'object',
    );
  } catch {
    return [];
  }
}

export function storeSavedAuditViews(userId: string | number, views: SavedAuditView[]): void {
  try {
    window.localStorage.setItem(
      `${SAVED_VIEWS_KEY}:${userId}`,
      JSON.stringify(views.slice(0, MAX_SAVED_VIEWS)),
    );
  } catch {
    // Saved views are a convenience; a full or blocked store only loses them.
  }
}
