/** Shapes shared by the usage service, its routes and the Usage settings page. */

export const AI_USAGE_SOURCES = ['byok', 'credits'] as const;
export type AiUsageSource = (typeof AI_USAGE_SOURCES)[number];

/** Money is whole millionths of a US dollar; null means the provider or price book gave no figure. */
export type AiUsageTotals = {
  requests: number;
  failed: number;
  inputTokens: number;
  outputTokens: number;
  cachedTokens: number;
  /** Requests whose provider reported no token counts; their tokens are not part of the sums. */
  requestsWithoutTokens: number;
  images: number;
  toolCalls: number;
  /** Computed here from tokens and a stored price. Never a provider bill. */
  estimatedCostMicros: number;
  /** Figure the provider itself reported, kept apart from the estimate. */
  reportedCostMicros: number;
  /** Micro-credits the credits gateway charged; 1,000,000 is one credit. Zero for own-key rows. */
  creditsChargedMicro: number;
};

export type AiUsageGroup = AiUsageTotals & { key: string; label?: string };

export type AiUsageFailure = {
  id: string;
  createdAt: string;
  provider: string;
  model: string;
  capability: string | null;
  errorCode: string | null;
  userName: string | null;
  durationMs: number | null;
};

/** A request a fallback model answered; `model` answered in place of `assignedModel`. */
export type AiUsageFallback = {
  id: string;
  createdAt: string;
  provider: string;
  model: string;
  assignedModel: string;
  capability: string | null;
  failed: boolean;
  userName: string | null;
};

export type AiToolHistoryRow = {
  id: string;
  createdAt: string;
  toolId: string;
  status: string;
  errorCode: string | null;
  durationMs: number;
  userName: string | null;
};

export type AiUsageReport = {
  from: string;
  to: string;
  days: number;
  totals: AiUsageTotals;
  byProvider: AiUsageGroup[];
  byModel: AiUsageGroup[];
  byCapability: AiUsageGroup[];
  byUser: AiUsageGroup[];
  byDay: AiUsageGroup[];
  failures: AiUsageFailure[];
  fallbacks: AiUsageFallback[];
  tools: AiToolHistoryRow[];
  monthlyBudgetMicros: number;
  monthSpentMicros: number;
  /** Monthly cap in micro-credits for Flo Credits requests; 0 means no cap. */
  monthlyCreditsBudgetMicro: number;
  monthCreditsSpentMicro: number;
};

export type AiPriceSource = 'catalogue' | 'manual';

/** US dollars per million tokens (image price per image); null means unknown. */
export type AiModelPrice = {
  providerKind: string;
  modelId: string;
  source: AiPriceSource;
  inputPerMillion: number | null;
  outputPerMillion: number | null;
  cachedInputPerMillion: number | null;
  imagePrice: number | null;
  updatedAt: string;
};
