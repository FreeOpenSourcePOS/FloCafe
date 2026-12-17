/** Shared pieces of the external-reference menu and inventory endpoints. */
import type { MappingEntityType, MenuFieldGroup } from '../../../shared/integrations';
import { getDatabase, withTxn } from '../../db';
import { IntegrationError } from './errors';
import { objectInput, type Input } from './input';
import { changeTime, saveDurableReference, saveMapping } from './menu-sync';
import { isoTime } from './read';

export type Row = Record<string, any>;
export type ReferenceType = Extract<
  MappingEntityType,
  'category' | 'product' | 'product_variant' | 'addon_group' | 'addon'
>;

const LIVE_ROWS: Readonly<Record<ReferenceType, string>> = {
  category: 'SELECT * FROM categories WHERE id = ? AND deleted_at IS NULL',
  product: 'SELECT * FROM products WHERE id = ? AND deleted_at IS NULL',
  product_variant: 'SELECT * FROM product_variants WHERE id = ? AND archived_at IS NULL',
  addon_group: 'SELECT * FROM addon_groups WHERE id = ?',
  addon: 'SELECT * FROM addons WHERE id = ?',
};

export function referencedRow(system: string, type: ReferenceType, reference: string): Row | null {
  const db = getDatabase();
  const read = db.prepare(
    `SELECT entity_id FROM integration_mappings
     WHERE external_system = ? AND entity_type = ? AND external_id = ?`,
  );
  for (const entityType of [`menu_${type}`, type]) {
    const mapped = read.get(system, entityType, reference) as { entity_id: string } | undefined;
    const row = mapped && (db.prepare(LIVE_ROWS[type]).get(mapped.entity_id) as Row | undefined);
    if (row) return row;
  }
  return null;
}

/** This system's reference for each record of one type, keyed by FloCafe id. */
export function referencesById(system: string, type: ReferenceType): Map<string, string> {
  const rows = getDatabase()
    .prepare(
      `SELECT entity_id, external_id FROM integration_mappings
       WHERE external_system = ? AND entity_type IN (?, ?) ORDER BY entity_type`,
    )
    .all(system, type, `menu_${type}`) as { entity_id: string; external_id: string }[];
  return new Map(rows.map((row) => [row.entity_id, row.external_id]));
}

export function saveReference(
  system: string,
  type: ReferenceType,
  entityId: string,
  reference: string,
): void {
  saveMapping(system, type, entityId, reference);
  saveDurableReference(system, type, entityId, reference);
}

export function invalid(
  field: string,
  message: string,
  extra: Record<string, unknown> = {},
  code = 'validation_failed',
  status = 400,
): IntegrationError {
  return new IntegrationError(status, code, message, { field, ...extra });
}

export function referenceInput(value: unknown, field: string): string {
  const reference = typeof value === 'string' ? value.trim() : '';
  if (!reference || reference.length > 100) {
    throw invalid(field, `${field} must be a string of 1 to 100 characters`);
  }
  return reference;
}

export function requiredReference(
  system: string,
  type: ReferenceType,
  reference: string,
  field: string,
  status = 400,
): Row {
  const row = referencedRow(system, type, reference);
  if (!row) {
    throw invalid(
      field,
      `No ${type.replace('_', ' ')} has this external reference`,
      { external_reference: reference },
      'reference_not_found',
      status,
    );
  }
  return row;
}

/** Collects every bad field so a caller can correct a request in one pass. */
export class Checks {
  private readonly errors: Record<string, unknown>[] = [];

  add(ok: boolean, field: string, expected: string, externalReference?: string): void {
    if (ok) return;
    this.errors.push({
      field,
      code: 'invalid_value',
      message: `${field} must be ${expected}`,
      expected,
      ...(externalReference ? { external_reference: externalReference } : {}),
    });
  }

  throwIfAny(): void {
    if (this.errors.length === 0) return;
    const first = this.errors[0];
    throw new IntegrationError(400, 'validation_failed', String(first.message), {
      ...first,
      errors: this.errors,
    });
  }
}

export const isText = (value: unknown, max: number): boolean =>
  typeof value === 'string' && value.trim().length > 0 && value.trim().length <= max;
export const isNullableText = (value: unknown, max: number): boolean =>
  value === null || (typeof value === 'string' && value.length <= max);
export const isAmount = (value: unknown): boolean =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0;
export const isCount = (value: unknown): boolean => isAmount(value) && Number.isInteger(value);
export const isTextList = (value: unknown): boolean =>
  Array.isArray(value) && value.every((entry) => typeof entry === 'string');

export function strictInput(value: unknown, allowed: readonly string[], field = 'body'): Input {
  return objectInput(value, allowed, field);
}

type ChangeRecord = ReferenceType | 'recipe';

/** The record's last change time: the caller's own, unless the POS changed it since. */
export function changedAt(type: ChangeRecord, id: string, rowUpdatedAt: unknown): string {
  const rows = getDatabase()
    .prepare(
      `SELECT field_group, changed_at FROM menu_field_changes
       WHERE entity_type = ? AND entity_id = ? AND field_group IN ('sent_at', 'written_at')`,
    )
    .all(type, id) as { field_group: string; changed_at: string }[];
  const stamp = new Map(rows.map((row) => [row.field_group, row.changed_at]));
  const row = typeof rowUpdatedAt === 'string' ? rowUpdatedAt : '';
  return stamp.get('written_at') === row ? (stamp.get('sent_at') ?? row) : row;
}

/** Records when the caller made a write, so its queued later edits are not refused. */
export function stampRecord(
  type: ChangeRecord,
  id: string,
  sentAt: unknown,
  rowUpdatedAt: unknown,
): void {
  if (sentAt === undefined || typeof rowUpdatedAt !== 'string') return;
  // Either a caller's ISO time or a change time already in storage form.
  const sent = String(sentAt).includes('T') ? changeTime(sentAt) : String(sentAt);
  const write = getDatabase().prepare(
    `INSERT INTO menu_field_changes (entity_type, entity_id, field_group, changed_at)
     VALUES (?, ?, ?, ?)
     ON CONFLICT (entity_type, entity_id, field_group)
     DO UPDATE SET changed_at = excluded.changed_at`,
  );
  write.run(type, id, 'sent_at', sent < rowUpdatedAt ? sent : rowUpdatedAt);
  write.run(type, id, 'written_at', rowUpdatedAt);
}

/** The POS keeps the newer change; a future time is refused outright. */
export function refuseOlder(
  updatedAt: unknown,
  recordChangedAt: string,
  externalReference: string,
): void {
  if (changeTime(updatedAt) < recordChangedAt) {
    throw new IntegrationError(409, 'stale_write', 'The POS holds a newer change', {
      field: 'updated_at',
      external_reference: externalReference,
      pos_updated_at: isoTime(recordChangedAt),
    });
  }
}

export function requireUpdatedAt(value: unknown, externalReference: string): void {
  if (value === undefined) {
    throw invalid(
      'updated_at',
      'updated_at is required to change an existing record',
      { external_reference: externalReference },
      'updated_at_required',
    );
  }
}

export function groupsOf(
  fields: readonly string[],
  groups: Readonly<Record<string, MenuFieldGroup>>,
): Set<MenuFieldGroup> {
  return new Set(fields.flatMap((field) => (groups[field] ? [groups[field]] : [])));
}

class Preview {
  constructor(readonly body: Record<string, unknown>) {}
}

/** Runs one write atomically; a preview runs the same code and rolls it back. */
export function commitOrPreview(
  validateOnly: boolean,
  externalReference: string,
  work: () => Record<string, unknown>,
): Record<string, unknown> {
  try {
    const body = withTxn(() => {
      const result = work();
      if (validateOnly) throw new Preview(result);
      return result;
    });
    return { ...body, validate_only: false, committed: true };
  } catch (error) {
    if (error instanceof Preview) {
      // Ids assigned during a preview are rolled back with it.
      const created = error.body.created === true;
      return {
        ...error.body,
        ...(created ? { id: null } : {}),
        ...(Array.isArray(error.body.options)
          ? {
              options: error.body.options.map((option: Row) =>
                option.created ? { ...option, id: null } : option,
              ),
            }
          : {}),
        validate_only: true,
        committed: false,
      };
    }
    if (error instanceof IntegrationError) {
      throw new IntegrationError(error.statusCode, error.code, error.message, {
        external_reference: externalReference,
        ...error.details,
      });
    }
    throw error;
  }
}
