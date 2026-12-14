import {
  AI_TOOL_RATE_LIMITS_PER_MINUTE,
  AI_TOOL_RATE_LIMIT_WINDOW_MS,
} from '../../../../shared/ai';
import { getDatabase } from '../../../db';
import type { AiTool } from './types';

export type RateLimitVerdict =
  | { limited: false }
  | { limited: true; limit: number; retryAfterSeconds: number };

/** Calls of one tool one person may make per minute: the tool's own cap, else its tier's. */
export function toolLimitPerMinute(tool: AiTool): number {
  return tool.rateLimitPerMinute ?? AI_TOOL_RATE_LIMITS_PER_MINUTE[tool.tier];
}

const stampAt = (ms: number): string =>
  new Date(ms).toISOString().replace('T', ' ').replace(/\..*$/, '');

/**
 * Per-user, per-tool limit over a sliding minute, counted from `ai_tool_calls`. Only calls that
 * ran count, so refused and rate-limited calls never extend a lock-out.
 */
export function checkToolRateLimit(userId: string, tool: AiTool): RateLimitVerdict {
  const limit = toolLimitPerMinute(tool);
  const since = stampAt(Date.now() - AI_TOOL_RATE_LIMIT_WINDOW_MS);
  const row = getDatabase()
    .prepare(
      `SELECT COUNT(*) AS n, MIN(created_at) AS oldest FROM ai_tool_calls
       WHERE user_id = ? AND tool_id = ? AND created_at >= ? AND status IN ('ok','error','timeout')`,
    )
    .get(userId, tool.id, since) as { n: number; oldest: string | null };
  if (row.n < limit) return { limited: false };
  const oldestMs = row.oldest ? Date.parse(`${row.oldest.replace(' ', 'T')}Z`) : Date.now();
  const retryAfterSeconds = Math.max(
    1,
    Math.ceil((oldestMs + AI_TOOL_RATE_LIMIT_WINDOW_MS - Date.now()) / 1000),
  );
  return { limited: true, limit, retryAfterSeconds };
}
