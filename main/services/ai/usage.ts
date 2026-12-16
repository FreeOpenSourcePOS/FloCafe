import { randomUUID } from 'node:crypto';
import { getDatabase, now } from '../../db';
import type {
  AiModelPrice,
  AiPriceSource,
  AiToolHistoryRow,
  AiUsageFailure,
  AiUsageFallback,
  AiUsageGroup,
  AiUsageReport,
  AiUsageTotals,
} from '../../../shared/ai-usage';
import { businessDateForInstant, dayBoundsInTimezone } from '../../../shared/business-date';
import { AiCodedError, AiError } from '../ai-error';
import { resolveStoreTimezone } from '../scheduled-orders';
import { classifyAiError } from './errors';

const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};

// ---- Prices -------------------------------------------------------------------------------

type PriceRow = {
  provider_kind: string;
  model_id: string;
  source: AiPriceSource;
  input_per_million: number | null;
  output_per_million: number | null;
  cached_input_per_million: number | null;
  image_price: number | null;
  updated_at: string;
};

const toPrice = (row: PriceRow): AiModelPrice => ({
  providerKind: row.provider_kind,
  modelId: row.model_id,
  source: row.source,
  inputPerMillion: row.input_per_million,
  outputPerMillion: row.output_per_million,
  cachedInputPerMillion: row.cached_input_per_million,
  imagePrice: row.image_price,
  updatedAt: row.updated_at,
});

export function listModelPrices(): AiModelPrice[] {
  return (
    getDatabase()
      .prepare('SELECT * FROM ai_model_pricing ORDER BY provider_kind, model_id, source')
      .all() as PriceRow[]
  ).map(toPrice);
}

/** An owner-entered price wins over one published by the provider's catalogue. */
export function findModelPrice(providerKind: string, modelId: string): AiModelPrice | null {
  const row = getDatabase()
    .prepare(
      `SELECT * FROM ai_model_pricing WHERE provider_kind = ? AND model_id = ?
       ORDER BY CASE source WHEN 'manual' THEN 0 ELSE 1 END LIMIT 1`,
    )
    .get(providerKind, modelId) as PriceRow | undefined;
  return row ? toPrice(row) : null;
}

type CataloguePrice = {
  id: string;
  inputPrice: number | null;
  outputPrice: number | null;
  imagePrice?: number | null;
};

/** Stores the prices a provider's model catalogue published; models without prices are skipped. */
export function saveCataloguePrices(providerKind: string, models: CataloguePrice[]): void {
  const stamp = now();
  const db = getDatabase();
  const insert = db.prepare(
    `INSERT INTO ai_model_pricing
       (provider_kind, model_id, source, input_per_million, output_per_million, image_price, updated_at)
     VALUES (?, ?, 'catalogue', ?, ?, ?, ?)
     ON CONFLICT (provider_kind, model_id, source) DO UPDATE SET
       input_per_million = excluded.input_per_million,
       output_per_million = excluded.output_per_million,
       image_price = excluded.image_price,
       updated_at = excluded.updated_at`,
  );
  db.transaction(() => {
    for (const model of models) {
      const imagePrice = model.imagePrice ?? null;
      if (model.inputPrice === null && model.outputPrice === null && imagePrice === null) continue;
      insert.run(providerKind, model.id, model.inputPrice, model.outputPrice, imagePrice, stamp);
    }
  })();
}

function price(value: unknown, label: string): number | null {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0 || n > 1_000_000) {
    throw new AiError(400, `${label} must be a price of zero or more`);
  }
  return Math.round(n * 1e6) / 1e6;
}

/** Saves an owner-entered price; it overrides the catalogue price for the same model. */
export function saveManualPrice(input: unknown): AiModelPrice {
  const body = record(input);
  const providerKind = typeof body.providerKind === 'string' ? body.providerKind.trim() : '';
  const modelId = typeof body.modelId === 'string' ? body.modelId.trim() : '';
  if (!providerKind || providerKind.length > 40 || !modelId || modelId.length > 200) {
    throw new AiError(400, 'Choose a provider and a model');
  }
  const values = {
    input: price(body.inputPerMillion, 'Input price'),
    output: price(body.outputPerMillion, 'Output price'),
    cached: price(body.cachedInputPerMillion, 'Cached input price'),
    image: price(body.imagePrice, 'Image price'),
  };
  if (Object.values(values).every((v) => v === null)) {
    throw new AiError(400, 'Enter at least one price');
  }
  getDatabase()
    .prepare(
      `INSERT INTO ai_model_pricing
         (provider_kind, model_id, source, input_per_million, output_per_million,
          cached_input_per_million, image_price, updated_at)
       VALUES (?, ?, 'manual', ?, ?, ?, ?, ?)
       ON CONFLICT (provider_kind, model_id, source) DO UPDATE SET
         input_per_million = excluded.input_per_million,
         output_per_million = excluded.output_per_million,
         cached_input_per_million = excluded.cached_input_per_million,
         image_price = excluded.image_price,
         updated_at = excluded.updated_at`,
    )
    .run(providerKind, modelId, values.input, values.output, values.cached, values.image, now());
  return findManual(providerKind, modelId)!;
}

function findManual(providerKind: string, modelId: string): AiModelPrice | null {
  const row = getDatabase()
    .prepare(
      "SELECT * FROM ai_model_pricing WHERE provider_kind = ? AND model_id = ? AND source = 'manual'",
    )
    .get(providerKind, modelId) as PriceRow | undefined;
  return row ? toPrice(row) : null;
}

export function deleteManualPrice(providerKind: string, modelId: string): boolean {
  return (
    getDatabase()
      .prepare(
        "DELETE FROM ai_model_pricing WHERE provider_kind = ? AND model_id = ? AND source = 'manual'",
      )
      .run(providerKind, modelId).changes > 0
  );
}

/**
 * Tokens and images times a stored price, in millionths of a dollar. Null when no price covers
 * what the request used, so an unknown stays unknown instead of becoming zero.
 */
export function estimateCostMicros(
  found: AiModelPrice | null,
  usage: {
    inputTokens: number | null;
    outputTokens: number | null;
    cachedTokens?: number | null;
    imageCount?: number;
  },
): number | null {
  if (!found) return null;
  let total = 0;
  let covered = false;
  if (usage.inputTokens !== null && found.inputPerMillion !== null) {
    const cached = Math.min(usage.cachedTokens ?? 0, usage.inputTokens);
    total += (usage.inputTokens - cached) * found.inputPerMillion;
    total += cached * (found.cachedInputPerMillion ?? found.inputPerMillion);
    covered = true;
  }
  if (usage.outputTokens !== null && found.outputPerMillion !== null) {
    total += usage.outputTokens * found.outputPerMillion;
    covered = true;
  }
  if ((usage.imageCount ?? 0) > 0 && found.imagePrice !== null) {
    total += usage.imageCount! * found.imagePrice * 1e6;
    covered = true;
  }
  return covered ? Math.round(total) : null;
}

// ---- Recording ----------------------------------------------------------------------------

export type UsageRecord = {
  userId: string;
  provider: string;
  model: string;
  capability: string;
  /** Tokens as reported; null when the provider sent none. */
  inputTokens: number | null;
  outputTokens: number | null;
  cachedTokens?: number | null;
  imageCount?: number;
  reportedCostMicros: number | null;
  /** Used when set (the image flow priced the job from the catalogue before it ran). */
  estimatedCostMicros?: number | null;
  durationMs?: number | null;
  status?: 'ok' | 'error';
  errorCode?: string | null;
  toolCallCount?: number;
  source?: 'byok' | 'credits';
  /** Micro-credits the gateway charged; set for credits rows, whose dollar columns stay empty. */
  creditsChargedMicro?: number | null;
  /** The model assigned to the request when a fallback model answered instead. */
  fallbackFrom?: string | null;
};

/**
 * Writes one usage row. `cost_micros` is what the budget counts: the provider's reported cost,
 * else the estimate, else nothing. Both figures are also kept apart for the dashboard.
 */
export function recordUsage(input: UsageRecord): string {
  const id = randomUUID();
  const model = input.model.slice(0, 120);
  const imageCount = input.imageCount ?? 0;
  const estimated =
    input.estimatedCostMicros !== undefined
      ? input.estimatedCostMicros
      : estimateCostMicros(findModelPrice(input.provider, model), { ...input, imageCount });
  const reported = input.reportedCostMicros;
  const tokensReported = input.inputTokens !== null || input.outputTokens !== null ? 1 : 0;
  getDatabase()
    .prepare(
      `INSERT INTO ai_usage
         (id, user_id, provider, model_id, cost_micros, input_tokens, output_tokens, created_at,
          image_count, capability, cached_tokens, tokens_reported, estimated_cost_micros,
          reported_cost_micros, duration_ms, status, error_code, tool_call_count, source, fallback_from, credits_charged_micro)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      id,
      input.userId,
      input.provider,
      model,
      reported ?? estimated ?? 0,
      input.inputTokens ?? 0,
      input.outputTokens ?? 0,
      now(),
      imageCount,
      input.capability,
      input.cachedTokens ?? null,
      tokensReported,
      estimated,
      reported,
      input.durationMs ?? null,
      input.status ?? 'ok',
      input.errorCode ?? null,
      input.toolCallCount ?? 0,
      input.source ?? 'byok',
      input.fallbackFrom ? input.fallbackFrom.slice(0, 120) : null,
      input.creditsChargedMicro ?? null,
    );
  return id;
}

/** A short stable code for a failed request: the shared error classification, `cancelled` kept apart. */
export function usageErrorCode(error: unknown): string {
  if (record(error).statusCode === 499) return 'cancelled';
  return classifyAiError(error).code;
}

// ---- Credits budget -----------------------------------------------------------------------

export const CREDITS_BUDGET_SETTING = 'ai_monthly_credits_budget_micro';

/** The owner's monthly cap for Flo Credits requests in micro-credits; 0 means no cap. */
export function creditsBudgetCapMicro(): number {
  const row = getDatabase()
    .prepare('SELECT value FROM settings WHERE key = ?')
    .get(CREDITS_BUDGET_SETTING) as { value: string } | undefined;
  const cap = Math.floor(Number(row?.value));
  return Number.isSafeInteger(cap) && cap > 0 ? cap : 0;
}

/** Micro-credits charged by the gateway since the given UTC instant. */
export function monthCreditsSpentMicro(fromUtc: string): number {
  const row = getDatabase()
    .prepare(
      'SELECT COALESCE(SUM(credits_charged_micro), 0) AS total FROM ai_usage WHERE created_at >= ?',
    )
    .get(fromUtc) as { total: number };
  return Number(row.total || 0);
}

/** Micro-credits already charged or reserved but not yet written to usage rows. */
const creditsInFlight = { micro: 0 };

/** Counts credits that are spent or reserved and not yet persisted, until `releaseCredits`. */
export function holdCredits(micro: number): void {
  if (Number.isSafeInteger(micro) && micro > 0) creditsInFlight.micro += micro;
}

export function releaseCredits(micro: number): void {
  if (Number.isSafeInteger(micro) && micro > 0) {
    creditsInFlight.micro = Math.max(0, creditsInFlight.micro - micro);
  }
}

/**
 * Refuses a credits request once the month's cap is spent. The server balance stays the authority
 * on what can be charged; this is the owner's own ceiling on top of it. Charges of turns still
 * running and reservations of image jobs in flight count as spent.
 */
export function assertCreditsBudget(fromUtc: string, estimateMicro = 0): void {
  const cap = creditsBudgetCapMicro();
  if (cap === 0) return;
  const used = monthCreditsSpentMicro(fromUtc) + creditsInFlight.micro;
  if (used >= cap || used + estimateMicro > cap) {
    throw new AiCodedError(
      400,
      'budget_exceeded',
      'The monthly Flo Credits budget has been reached',
      {
        retryable: false,
        details: { unit: 'credits' },
      },
    );
  }
}

/** Checks the credits budget and holds the estimate in one step; returns what to release. */
export function reserveCreditsBudget(fromUtc: string, estimateMicro: number): number {
  assertCreditsBudget(fromUtc, estimateMicro);
  const held = creditsBudgetCapMicro() > 0 ? Math.max(0, estimateMicro) : 0;
  holdCredits(held);
  return held;
}

// ---- Reporting ----------------------------------------------------------------------------

const emptyTotals = (): AiUsageTotals => ({
  requests: 0,
  failed: 0,
  inputTokens: 0,
  outputTokens: 0,
  cachedTokens: 0,
  requestsWithoutTokens: 0,
  images: 0,
  toolCalls: 0,
  estimatedCostMicros: 0,
  reportedCostMicros: 0,
  creditsChargedMicro: 0,
});

type UsageRow = {
  id: string;
  user_id: string;
  provider: string;
  model_id: string;
  input_tokens: number;
  output_tokens: number;
  cached_tokens: number | null;
  tokens_reported: number | null;
  image_count: number;
  capability: string | null;
  estimated_cost_micros: number | null;
  reported_cost_micros: number | null;
  cost_micros: number;
  credits_charged_micro: number | null;
  status: string | null;
  tool_call_count: number | null;
  created_at: string;
};

function add(totals: AiUsageTotals, row: UsageRow): void {
  totals.requests += 1;
  if (row.status === 'error') totals.failed += 1;
  // Rows from before migration 158 have no flag; their counts are known when above zero, and
  // their cost_micros was the provider's own figure.
  const legacy = row.tokens_reported === null;
  const known = legacy ? row.input_tokens + row.output_tokens > 0 : row.tokens_reported === 1;
  if (known) {
    totals.inputTokens += row.input_tokens;
    totals.outputTokens += row.output_tokens;
    totals.cachedTokens += row.cached_tokens ?? 0;
  } else if (row.status !== 'error') {
    totals.requestsWithoutTokens += 1;
  }
  totals.images += row.image_count;
  totals.toolCalls += row.tool_call_count ?? 0;
  totals.reportedCostMicros += legacy ? row.cost_micros : (row.reported_cost_micros ?? 0);
  totals.estimatedCostMicros += row.estimated_cost_micros ?? 0;
  totals.creditsChargedMicro += row.credits_charged_micro ?? 0;
}

function group(
  rows: UsageRow[],
  keyOf: (row: UsageRow) => string,
  labelOf?: (key: string) => string | undefined,
): AiUsageGroup[] {
  const map = new Map<string, AiUsageTotals>();
  for (const row of rows) {
    const key = keyOf(row);
    const totals = map.get(key) ?? emptyTotals();
    add(totals, row);
    map.set(key, totals);
  }
  return [...map.entries()]
    .map(([key, totals]) => ({ key, label: labelOf?.(key), ...totals }))
    .sort((a, b) => b.requests - a.requests || a.key.localeCompare(b.key));
}

const MAX_REPORT_DAYS = 366;

/** The report for the last `days` business days of the store timezone, today included. */
export function buildUsageReport(daysInput: unknown): AiUsageReport {
  const days = Math.min(MAX_REPORT_DAYS, Math.max(1, Math.round(Number(daysInput)) || 30));
  const db = getDatabase();
  const timezone = resolveStoreTimezone(db);
  const today = businessDateForInstant({ instant: new Date(), timezone, startTime: '00:00' });
  const first = new Date(`${today}T00:00:00Z`);
  first.setUTCDate(first.getUTCDate() - (days - 1));
  const firstDay = first.toISOString().slice(0, 10);
  const [fromUtc] = dayBoundsInTimezone(firstDay, timezone, '00:00');
  const rows = db
    .prepare(
      `SELECT id, user_id, provider, model_id, input_tokens, output_tokens, cached_tokens,
              tokens_reported, image_count, capability, estimated_cost_micros,
              reported_cost_micros, cost_micros, credits_charged_micro, status, tool_call_count, created_at
       FROM ai_usage WHERE created_at >= ? ORDER BY created_at DESC LIMIT 100000`,
    )
    .all(fromUtc) as UsageRow[];
  const names = new Map(
    (db.prepare('SELECT id, name FROM users').all() as { id: string; name: string | null }[]).map(
      (u) => [u.id, u.name ?? u.id],
    ),
  );
  const dayOf = (row: UsageRow) =>
    businessDateForInstant({ instant: new Date(row.created_at), timezone, startTime: '00:00' });
  const totals = emptyTotals();
  for (const row of rows) add(totals, row);

  const failures = (
    db
      .prepare(
        `SELECT id, created_at, provider, model_id, capability, error_code, user_id, duration_ms
         FROM ai_usage WHERE status = 'error' AND created_at >= ? ORDER BY created_at DESC LIMIT 50`,
      )
      .all(fromUtc) as {
      id: string;
      created_at: string;
      provider: string;
      model_id: string;
      capability: string | null;
      error_code: string | null;
      user_id: string;
      duration_ms: number | null;
    }[]
  ).map((r): AiUsageFailure => ({
    id: r.id,
    createdAt: r.created_at,
    provider: r.provider,
    model: r.model_id,
    capability: r.capability,
    errorCode: r.error_code,
    userName: names.get(r.user_id) ?? null,
    durationMs: r.duration_ms,
  }));
  const fallbacks = (
    db
      .prepare(
        `SELECT id, created_at, provider, model_id, fallback_from, capability, status, user_id
         FROM ai_usage WHERE fallback_from IS NOT NULL AND created_at >= ?
         ORDER BY created_at DESC LIMIT 50`,
      )
      .all(fromUtc) as {
      id: string;
      created_at: string;
      provider: string;
      model_id: string;
      fallback_from: string;
      capability: string | null;
      status: string;
      user_id: string;
    }[]
  ).map((r): AiUsageFallback => ({
    id: r.id,
    createdAt: r.created_at,
    provider: r.provider,
    model: r.model_id,
    assignedModel: r.fallback_from,
    capability: r.capability,
    failed: r.status === 'error',
    userName: names.get(r.user_id) ?? null,
  }));
  const tools = (
    db
      .prepare(
        `SELECT id, created_at, tool_id, status, error_code, duration_ms, user_id
         FROM ai_tool_calls WHERE created_at >= ? ORDER BY created_at DESC LIMIT 100`,
      )
      .all(fromUtc) as {
      id: string;
      created_at: string;
      tool_id: string;
      status: string;
      error_code: string | null;
      duration_ms: number;
      user_id: string;
    }[]
  ).map((r): AiToolHistoryRow => ({
    id: r.id,
    createdAt: r.created_at,
    toolId: r.tool_id,
    status: r.status,
    errorCode: r.error_code,
    durationMs: r.duration_ms,
    userName: names.get(r.user_id) ?? null,
  }));
  const monthStart = `${today.slice(0, 7)}-01`;
  const [monthFrom] = dayBoundsInTimezone(monthStart, timezone, '00:00');
  const spent = db
    .prepare('SELECT COALESCE(SUM(cost_micros), 0) AS total FROM ai_usage WHERE created_at >= ?')
    .get(monthFrom) as { total: number };
  const budget = db
    .prepare("SELECT value FROM settings WHERE key = 'ai_monthly_budget_micros'")
    .get() as { value: string } | undefined;
  return {
    from: firstDay,
    to: today,
    days,
    totals,
    byProvider: group(rows, (r) => r.provider),
    byModel: group(rows, (r) => `${r.provider} / ${r.model_id}`),
    byCapability: group(rows, (r) => r.capability ?? 'chat'),
    byUser: group(
      rows,
      (r) => r.user_id,
      (key) => names.get(key),
    ),
    byDay: group(rows, dayOf).sort((a, b) => b.key.localeCompare(a.key)),
    failures,
    fallbacks,
    tools,
    monthlyBudgetMicros: Math.max(0, Number(budget?.value) || 0),
    monthSpentMicros: Number(spent.total || 0),
    monthlyCreditsBudgetMicro: creditsBudgetCapMicro(),
    monthCreditsSpentMicro: monthCreditsSpentMicro(monthFrom),
  };
}
