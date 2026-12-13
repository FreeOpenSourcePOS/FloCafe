import type { AiProposalChange, AiProposalRecord, AiToolId } from '../../../../shared/ai';
import { getCurrencyFractionDigits } from '../../../countries';
import { getDatabase, getSettingValue } from '../../../db';
import { AiError } from '../../ai-error';
import {
  CUSTOM_CHARGES_SETTING_KEY,
  ChargeValidationError,
  MAX_CHARGE_ID_LENGTH,
  MAX_CHARGE_NAME_LENGTH,
  getChargeDefinitions,
  normalizeChargeDefinitions,
  type ChargeDefinition,
} from '../../charges';
import { auditedSettings } from '../../settings-audit';
import {
  auditSource,
  isPrimitiveOrNull,
  matchesCreatedRecord,
  normalizeAvailability,
  readRecordObject,
  readText,
} from './shared';
import type { ProposalAdapter, ProposalValue, WriteContext } from './types';

/** Fields of a charge a proposal can edit. Basis, order types and tax category stay on the screen. */
const EDIT_FIELDS = new Set(['name', 'value', 'is_active']);
const CREATE_KEYS = new Set(['id', 'name', 'type', 'value', 'order_types']);
const UPSERT_SQL =
  'INSERT INTO settings (key,value,updated_at) VALUES (?,?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at';

function currencyDecimals(): number {
  return getCurrencyFractionDigits(getSettingValue('currency') || 'USD');
}

/** Runs the Settings > Charges validation, so a proposal can never store what the screen rejects. */
function validated(definitions: unknown): ChargeDefinition[] {
  try {
    return normalizeChargeDefinitions(definitions, currencyDecimals());
  } catch (error) {
    if (error instanceof ChargeValidationError) throw new AiError(400, error.message);
    throw error;
  }
}

function settingUpdatedAt(): string | null {
  const row = getDatabase()
    .prepare('SELECT updated_at FROM settings WHERE key = ?')
    .get(CUSTOM_CHARGES_SETTING_KEY) as { updated_at: string | null } | undefined;
  return row?.updated_at ?? null;
}

function findCharge(definitions: readonly ChargeDefinition[], id: string): ChargeDefinition {
  const found = definitions.find((definition) => definition.id === id);
  if (!found) throw new AiError(409, `Charge ${id} no longer exists`);
  return found;
}

function store(definitions: ChargeDefinition[], ctx: WriteContext): void {
  const attribution = auditSource(ctx).audit;
  auditedSettings(
    'charges',
    () =>
      getDatabase()
        .prepare(UPSERT_SQL)
        .run(CUSTOM_CHARGES_SETTING_KEY, JSON.stringify(definitions), ctx.timestamp),
    'charges.updated',
    attribution,
  );
}

function slug(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, MAX_CHARGE_ID_LENGTH - 4);
}

function uniqueId(name: string, taken: ReadonlySet<string>): string {
  const base = slug(name) || 'charge';
  let id = base;
  for (let n = 2; taken.has(id); n += 1) id = `${base}-${n}`;
  return id;
}

function recordToDefinition(record: AiProposalRecord): ChargeDefinition {
  return {
    id: String(record.id),
    name: String(record.name),
    type: record.type as ChargeDefinition['type'],
    value: Number(record.value),
    calculation_basis: 'net',
    order_types: String(record.order_types).split(',') as ChargeDefinition['order_types'],
    is_optional: false,
    is_default_active: true,
    tax_category_id: null,
    is_active: true,
  };
}

function normalizeRecord(tool: AiToolId, raw: unknown): AiProposalRecord {
  if (tool !== 'setup.propose') {
    throw new AiError(403, `Prohibited AI tool target: ${tool} cannot create charges`);
  }
  const item = readRecordObject(raw, CREATE_KEYS, 'Charge');
  const name = readText(item.name, 'Charge name', MAX_CHARGE_NAME_LENGTH, { required: true })!;
  const orderTypes = item.order_types;
  if (!Array.isArray(orderTypes) && typeof orderTypes !== 'string') {
    throw new AiError(400, 'Charge order_types must be a list');
  }
  const existing = getChargeDefinitions();
  const record: AiProposalRecord = {
    id: uniqueId(name, new Set(existing.map((definition) => definition.id))),
    name,
    type: item.type as string,
    value: item.value as number,
    order_types: (Array.isArray(orderTypes) ? orderTypes : orderTypes.split(',')).join(','),
  };
  const [checked] = validated([...existing, recordToDefinition(record)]).slice(-1);
  return {
    id: checked.id,
    name: checked.name,
    type: checked.type,
    value: checked.value,
    order_types: checked.order_types.join(','),
  };
}

function normalizeAfter(field: string, raw: unknown): ProposalValue {
  if (raw !== undefined && raw !== null && !isPrimitiveOrNull(raw)) {
    throw new AiError(400, `Invalid after value for ${field}`);
  }
  if (field === 'name') {
    return readText(raw, 'Charge name', MAX_CHARGE_NAME_LENGTH, { required: true });
  }
  if (field === 'value') {
    if (typeof raw !== 'number' || !Number.isFinite(raw) || raw < 0) {
      throw new AiError(400, 'Charge value must be zero or greater');
    }
    return raw;
  }
  return normalizeAvailability(raw, 'is_active');
}

function valueOf(definition: ChargeDefinition, field: string): ProposalValue {
  if (field === 'name') return definition.name;
  if (field === 'value') return definition.value;
  return definition.is_active ? 1 : 0;
}

function applyEdit(
  definitions: readonly ChargeDefinition[],
  change: AiProposalChange,
  value: ProposalValue,
): ChargeDefinition[] {
  findCharge(definitions, change.entityId);
  return validated(
    definitions.map((definition) => {
      if (definition.id !== change.entityId) return definition;
      if (change.field === 'name') return { ...definition, name: String(value) };
      if (change.field === 'value') return { ...definition, value: Number(value) };
      return { ...definition, is_active: Number(value) === 1 };
    }),
  );
}

/** Throws when an edit would not pass the Charges screen validation, before anything is staged. */
export function assertChargeEditValid(change: AiProposalChange): void {
  applyEdit(getChargeDefinitions(), change, change.after);
}

export const chargeAdapter: ProposalAdapter = {
  entityType: 'charge',
  allowsTarget: (tool, field) =>
    tool === 'setup.propose' && (field === 'record' || EDIT_FIELDS.has(field)),
  isKnownField: (field) => EDIT_FIELDS.has(field) || field === 'record',
  requiredPermissions: () => ['settings.manage'],
  normalizeRecord,
  normalizeEdit(item, field) {
    const entityId =
      typeof item.entityId === 'string' && item.entityId.trim() && item.entityId.length <= 128
        ? item.entityId.trim()
        : null;
    if (!entityId) throw new AiError(400, 'Charge entityId is required');
    let before: ProposalValue = null;
    if (item.before !== undefined && item.before !== null) {
      if (!isPrimitiveOrNull(item.before) || typeof item.before === 'boolean') {
        throw new AiError(400, `Invalid before value for ${field}`);
      }
      before = field === 'is_active' ? normalizeAvailability(item.before, 'before') : item.before;
    }
    return { entityId, before, after: normalizeAfter(field, item.after) };
  },
  current(change) {
    const definition = findCharge(getChargeDefinitions(), change.entityId);
    return {
      value: valueOf(definition, change.field),
      updatedAt: settingUpdatedAt(),
      entityName: definition.name,
    };
  },
  versionKey: () => `setting:${CUSTOM_CHARGES_SETTING_KEY}`,
  entityName: (entityId) => getChargeDefinitions().find((entry) => entry.id === entityId)?.name,
  write(change, value, ctx) {
    store(applyEdit(getChargeDefinitions(), change, value), ctx);
    return { updatedAt: ctx.timestamp };
  },
  create(change, ctx) {
    const definition = recordToDefinition(change.record ?? {});
    const existing = getChargeDefinitions();
    if (existing.some((entry) => entry.id === definition.id)) {
      throw new AiError(409, `Charge ${definition.id} already exists`);
    }
    store(validated([...existing, definition]), ctx);
    return { entityId: definition.id, updatedAt: ctx.timestamp, entityName: definition.name };
  },
  assertArchivable(change) {
    const definition = getChargeDefinitions().find((entry) => entry.id === change.entityId);
    if (
      !definition ||
      settingUpdatedAt() !== change.expectedUpdatedAt ||
      !matchesCreatedRecord(
        { ...definition, order_types: definition.order_types.join(',') },
        change.record,
        { name: 'name', type: 'type', value: 'value', order_types: 'order_types' },
      )
    ) {
      throw new AiError(409, `Cannot undo: charge ${change.entityId} changed afterwards`);
    }
  },
  archive(change, ctx) {
    const existing = getChargeDefinitions();
    findCharge(existing, change.entityId);
    store(
      existing.filter((entry) => entry.id !== change.entityId),
      ctx,
    );
  },
};
