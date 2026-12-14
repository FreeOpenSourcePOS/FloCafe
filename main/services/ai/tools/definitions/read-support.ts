import { AI_TOOL_MAX_RANGE_DAYS, AI_TOOL_MAX_ROWS } from '../../../../../shared/ai';
import { PERIOD_VALUES, applyPeriodArgs, withContract } from '../../reads/common';
import { scrubOutput } from '../../reads/privacy';
import type { AiTool, JsonSchema } from '../types';

/** Appended to the description of every tool that returns money. */
export const MAJOR_UNITS =
  ' Money is in major currency units of the store currency (not cents), rounded to its decimals.';

export const periodProperty: JsonSchema = {
  type: 'string',
  enum: [...PERIOD_VALUES],
  description:
    'A named store-local period instead of dates: today, yesterday, this_week and last_week (Monday start), last_7_days, last_30_days, this_month (month to date), last_month, or last_month_to_date (the same elapsed days of last month).',
};

export const dateRangeProperties: Record<string, JsonSchema> = {
  period: periodProperty,
  start_date: {
    type: 'string',
    description: 'Inclusive store business date, YYYY-MM-DD (defaults to today).',
  },
  end_date: {
    type: 'string',
    description: `Inclusive store business date, YYYY-MM-DD (defaults to start_date; at most ${AI_TOOL_MAX_RANGE_DAYS} days).`,
  },
};

export function limitProperty(defaultLimit: number, max = AI_TOOL_MAX_ROWS): JsonSchema {
  return {
    type: 'integer',
    minimum: 1,
    maximum: max,
    description: `Maximum rows to return (1-${max}, default ${defaultLimit}). The result says when it was cut short.`,
  };
}

export function objectSchema(
  properties: Record<string, JsonSchema> = {},
  required: string[] = [],
): JsonSchema {
  return {
    type: 'object',
    additionalProperties: false,
    properties,
    ...(required.length ? { required } : {}),
  };
}

type ReadToolDefinition = Omit<AiTool, 'tier' | 'family' | 'chatOnly' | 'run'> & {
  run: (ctx: never, args: never) => { data: unknown; truncated?: boolean };
};

/**
 * Tier 0 chat-only lookup. Output passes through the privacy scrub whatever the user's
 * permissions: contact data, credentials, payment references and notes never reach the model.
 */
export function readTool(definition: ReadToolDefinition): AiTool {
  const { run, ...rest } = definition;
  return {
    ...rest,
    tier: 0,
    family: 'read',
    chatOnly: true,
    run: (ctx, args) => {
      const out = (run as (c: unknown, a: unknown) => { data: unknown; truncated?: boolean })(
        ctx,
        applyPeriodArgs(args),
      );
      // basisNote is the tool's own method text; it is set aside so the sensitive-key scrub
      // (which drops "note") applies everywhere else, then masked like any other string.
      const raw = out.data as Record<string, unknown>;
      const basisNote = typeof raw?.basisNote === 'string' ? raw.basisNote : undefined;
      const data = scrubOutput(
        basisNote === undefined ? raw : { ...raw, basisNote: undefined },
      ) as Record<string, unknown>;
      if (basisNote !== undefined) data.basisNote = scrubOutput(basisNote);
      const dated = 'startDate' in data || 'businessDate' in data;
      return { ...out, data: dated ? withContract(data) : data };
    },
  };
}
