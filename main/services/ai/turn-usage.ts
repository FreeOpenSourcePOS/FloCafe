import { holdCredits, releaseCredits } from './usage';

/** Usage of one accounting unit in a turn: dollars for an own-key provider, credits for Flo Credits. */
export type TurnUsageBucket = {
  model: string;
  inputTokens: number;
  outputTokens: number;
  costMicros: number;
  cachedTokens?: number;
  creditsChargedMicro: number;
};

export type TurnUsageState = {
  anyRoundCompleted: boolean;
  lastModel: string;
  servedKind?: string;
  totalUsage: {
    inputTokens: number;
    outputTokens: number;
    costMicros: number;
    cachedTokens?: number;
    creditsChargedMicro?: number;
  };
  /** Usage split by provider kind, so a credits round and an own-key round are each recorded. */
  byKind?: Record<string, TurnUsageBucket>;
};

export const CREDITS_KIND = 'flo-credits';

export type RoundUsage = {
  inputTokens: number;
  outputTokens: number;
  costMicros: number;
  cachedTokens?: number;
  creditsChargedMicro?: number;
};

/** The unit a round was billed in: a reported credit charge always means Flo Credits. */
export function usageKindOf(usage: RoundUsage, endpointKind: string): string {
  return usage.creditsChargedMicro !== undefined ? CREDITS_KIND : endpointKind;
}

/**
 * Adds one finished round, summary or failed-but-billed request to the turn. Credits are held in
 * the budget counter from here until the turn is persisted, so the next round sees them.
 */
export function addRoundUsage(
  state: TurnUsageState,
  endpointKind: string,
  model: string,
  usage: RoundUsage,
): string {
  const kind = usageKindOf(usage, endpointKind);
  state.anyRoundCompleted = true;
  state.lastModel = model || state.lastModel;
  const total = state.totalUsage;
  total.inputTokens += usage.inputTokens;
  total.outputTokens += usage.outputTokens;
  total.costMicros += usage.costMicros;
  if (usage.cachedTokens) total.cachedTokens = (total.cachedTokens ?? 0) + usage.cachedTokens;
  if (usage.creditsChargedMicro) {
    total.creditsChargedMicro = (total.creditsChargedMicro ?? 0) + usage.creditsChargedMicro;
    holdCredits(usage.creditsChargedMicro);
  }
  const buckets = (state.byKind ??= {});
  const bucket = (buckets[kind] ??= {
    model: model || state.lastModel,
    inputTokens: 0,
    outputTokens: 0,
    costMicros: 0,
    creditsChargedMicro: 0,
  });
  bucket.model = model || bucket.model;
  bucket.inputTokens += usage.inputTokens;
  bucket.outputTokens += usage.outputTokens;
  bucket.costMicros += usage.costMicros;
  if (usage.cachedTokens) bucket.cachedTokens = (bucket.cachedTokens ?? 0) + usage.cachedTokens;
  bucket.creditsChargedMicro += usage.creditsChargedMicro ?? 0;
  return kind;
}

/** Stops counting the turn's credit charges as unpersisted; call once they are in usage rows. */
export function releaseTurnCredits(state: TurnUsageState): void {
  const held = Object.values(state.byKind ?? {}).reduce(
    (sum, bucket) => sum + bucket.creditsChargedMicro,
    0,
  );
  releaseCredits(held);
}

/** One usage row per accounting unit; the kind that answered last comes last. */
export function usageRowsFor(
  state: TurnUsageState,
  fallbackKind: string,
): { kind: string; model: string; usage: TurnUsageBucket | TurnUsageState['totalUsage'] }[] {
  const entries = Object.entries(state.byKind ?? {});
  if (entries.length === 0) {
    return [
      { kind: state.servedKind ?? fallbackKind, model: state.lastModel, usage: state.totalUsage },
    ];
  }
  const last = state.servedKind;
  entries.sort(([a], [b]) => Number(a === last) - Number(b === last));
  return entries.map(([kind, bucket]) => ({ kind, model: bucket.model, usage: bucket }));
}
