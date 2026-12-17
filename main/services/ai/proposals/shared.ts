import { AiError } from '../../ai-error';
import type { AiProposalRecord } from '../../../../shared/ai';

export function isPrimitiveOrNull(value: unknown): value is string | number | boolean | null {
  return (
    value === null ||
    typeof value === 'string' ||
    typeof value === 'number' ||
    typeof value === 'boolean'
  );
}

export function normalizeAvailability(value: unknown, label: string): number {
  if (value === 0 || value === false) return 0;
  if (value === 1 || value === true) return 1;
  throw new AiError(400, `${label} must be 0, 1, or a boolean`);
}

/** A trimmed string within `max` characters; null for empty or absent when `nullable`. */
export function readText(
  raw: unknown,
  label: string,
  max: number,
  options: { required?: boolean } = {},
): string | null {
  if (raw === undefined || raw === null) {
    if (options.required) throw new AiError(400, `${label} is required`);
    return null;
  }
  if (typeof raw !== 'string') throw new AiError(400, `${label} must be a string`);
  const trimmed = raw.trim();
  if (!trimmed) {
    if (options.required) throw new AiError(400, `${label} is required`);
    return null;
  }
  if (trimmed.length > max) throw new AiError(400, `${label} must be at most ${max} characters`);
  return trimmed;
}

/** Rejects keys outside `allowed` and returns the raw record as a plain object. */
export function readRecordObject(
  raw: unknown,
  allowed: ReadonlySet<string>,
  label: string,
): Record<string, unknown> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new AiError(400, `${label} record must be an object`);
  }
  const item = raw as Record<string, unknown>;
  for (const key of Object.keys(item)) {
    if (!allowed.has(key)) throw new AiError(400, `${label} record cannot set ${key}`);
  }
  return item;
}

export function compactRecord(record: AiProposalRecord): AiProposalRecord {
  return Object.fromEntries(Object.entries(record).filter(([, value]) => value !== undefined));
}

export function auditSource(ctx: {
  userId: string;
  modelId: string;
  batchId: string;
  operation: 'apply' | 'undo';
}) {
  return {
    audit: { actor: { type: 'staff' as const, id: ctx.userId }, source: 'ai' as const },
    auditDetails: {
      source: 'ai',
      batch_id: ctx.batchId,
      model_id: ctx.modelId,
      operation: ctx.operation,
    },
  };
}

/** True when every created field still has the value it was created with (null equals absent). */
export function matchesCreatedRecord(
  row: Record<string, unknown>,
  record: AiProposalRecord | undefined,
  columns: Readonly<Record<string, string>>,
): boolean {
  return Object.entries(columns).every(([field, column]) => {
    const created = record?.[field] ?? null;
    const actual = row[column] ?? null;
    return typeof created === 'boolean' ? Number(created) === Number(actual) : created === actual;
  });
}
