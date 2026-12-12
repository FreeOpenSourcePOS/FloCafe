import { AI_TOOL_MAX_RANGE_DAYS, AI_TOOL_MAX_ROWS } from '../../../../../shared/ai';
import { scrubOutput } from '../../reads/privacy';
import type { AiTool, JsonSchema } from '../types';

export const dateRangeProperties: Record<string, JsonSchema> = {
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
        args,
      );
      return { ...out, data: scrubOutput(out.data) as Record<string, unknown> };
    },
  };
}
