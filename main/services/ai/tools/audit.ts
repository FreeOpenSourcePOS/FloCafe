import { randomUUID } from 'node:crypto';
import { getDatabase, now } from '../../../db';
import { redactForAudit } from '../../../lib/audit-redaction';

export type ToolCallStatus = 'ok' | 'error' | 'denied' | 'invalid' | 'disabled' | 'timeout';

const MAX_ARGS_JSON = 4000;

/** Redacted, size-bounded JSON of the call arguments (never prompts). */
export function redactedArgsJson(args: unknown): string {
  const json = JSON.stringify(redactForAudit(args ?? {}));
  return json.length > MAX_ARGS_JSON ? JSON.stringify({ truncated: true }) : json;
}

/** Appends one `ai_tool_calls` row. An audit failure never breaks the tool call or the POS. */
export function recordToolCall(entry: {
  userId: string;
  runId?: string;
  toolId: string;
  args: unknown;
  status: ToolCallStatus;
  errorCode?: string;
  durationMs: number;
  modelId?: string;
  confirmationId?: string | null;
}): void {
  try {
    getDatabase()
      .prepare(
        `INSERT INTO ai_tool_calls
         (id,user_id,run_id,tool_id,arguments_json,status,error_code,duration_ms,confirmation_id,model_id,created_at)
         VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
      )
      .run(
        randomUUID(),
        entry.userId,
        entry.runId ?? null,
        entry.toolId.slice(0, 64),
        redactedArgsJson(entry.args),
        entry.status,
        entry.errorCode ?? null,
        Math.max(0, Math.round(entry.durationMs)),
        entry.confirmationId ?? null,
        entry.modelId ? entry.modelId.slice(0, 120) : null,
        now(),
      );
  } catch {
    console.warn('[AI] Could not record tool call');
  }
}
