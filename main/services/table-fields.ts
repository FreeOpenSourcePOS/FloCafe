import { TABLE_SHAPES, type TableShape } from '../../shared/table-layout';

/** Normalize a customer-facing table name without coercing objects or nullish values. */
export function normalizeTableNumber(value: unknown): string | null {
  if (typeof value !== 'string' && typeof value !== 'number') return null;
  if (typeof value === 'number' && !Number.isFinite(value)) return null;
  const normalized = String(value).trim();
  return normalized || null;
}

/** Normalize optional floor/section labels and flag non-string payloads as invalid. */
export function normalizeOptionalTableLabel(value: unknown): string | null | undefined {
  if (value === null || value === undefined) return null;
  if (typeof value !== 'string') return undefined;
  return value.trim() || null;
}

/** Accept only positive integer number primitives or their non-empty string representation. */
export function normalizeTableCapacity(value: unknown): number | null {
  if (typeof value !== 'string' && typeof value !== 'number') return null;
  if (typeof value === 'string' && !value.trim()) return null;
  const normalized = Number(value);
  return Number.isInteger(normalized) && normalized > 0 ? normalized : null;
}

/** Null means the shape follows the capacity; undefined means the value is not a shape. */
export function normalizeTableShape(value: unknown): TableShape | null | undefined {
  if (value === null || value === undefined || value === '') return null;
  return (TABLE_SHAPES as readonly unknown[]).includes(value) ? (value as TableShape) : undefined;
}
