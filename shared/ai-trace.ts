/** What an analytical answer was built from, recorded by the app from the tool calls themselves. */

export const AI_TRACE_BASES = ['actual', 'estimate'] as const;
export type AiTraceBasis = (typeof AI_TRACE_BASES)[number];

export type AiTraceCall = {
  /** Model-facing tool name, for example `reports_sales_summary`. */
  tool: string;
  /** Redacted arguments the tool ran with. */
  params: Record<string, unknown>;
  /** Business-date range in store time, when the result reports one. */
  period?: { from: string; to: string; timezone?: string };
  /** When the data was read, ISO UTC. */
  asOf?: string;
  basis?: AiTraceBasis;
  /** How an estimate is derived. */
  basisNote?: string;
};

export type AiAnswerTrace = {
  calls: AiTraceCall[];
  /** Store timezone used to show `asOf` in store time. */
  timezone: string;
  /** Figures in the reply text that no tool result of the turn contains. */
  unverified: string[];
};

export const AI_TRACE_LIMITS = { maxCalls: 12, maxUnverified: 12, maxText: 300 } as const;
