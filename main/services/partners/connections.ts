import { getDatabase, now } from '../../db';
import {
  PARTNER_CAPABILITY_KEYS,
  partnerById,
  partnersForCountry,
  type PartnerCapability,
} from '../../../shared/partners';
import { adapterFor } from './adapters';
import {
  PartnerError,
  clearPartnerCredentials,
  maskedPartnerCredentials,
  readPartnerCredentials,
  savePartnerCredentials,
} from './credentials';

type Db = ReturnType<typeof getDatabase>;

export interface PartnerConnection {
  provider: string;
  enabled: boolean;
  capabilities: Partial<Record<PartnerCapability, boolean>>;
  store_ref: string | null;
  status: string;
  last_sync_at: string | null;
  last_error: string | null;
}

function toConnection(row: Record<string, any>): PartnerConnection {
  let capabilities = {};
  try {
    capabilities = JSON.parse(row.capabilities_json || '{}');
  } catch {
    /* reset to none */
  }
  return {
    provider: row.provider,
    enabled: row.enabled === 1,
    capabilities,
    store_ref: row.store_ref,
    status: row.status,
    last_sync_at: row.last_sync_at,
    last_error: row.last_error,
  };
}

export function getConnection(db: Db, provider: string): PartnerConnection | null {
  const row = db.prepare('SELECT * FROM partner_connections WHERE provider = ?').get(provider);
  return row ? toConnection(row as Record<string, any>) : null;
}

/** Partners offered to the store with their connection state; credential values are masked. */
export function listPartners(db: Db, country: string) {
  const legacy =
    (
      db.prepare("SELECT value FROM settings WHERE key = 'cloud_orders_enabled'").get() as
        | { value: string }
        | undefined
    )?.value === 'true'
      ? ['orderflow']
      : [];
  return partnersForCountry(country, legacy).map((definition) => ({
    ...definition,
    connection: getConnection(db, definition.id),
    credentials: maskedPartnerCredentials(definition.id),
  }));
}

/** Saves credentials, tests them with the adapter and records the connection. */
export async function connectPartner(
  db: Db,
  provider: string,
  input: { credentials?: Record<string, unknown>; store_ref?: unknown },
): Promise<PartnerConnection> {
  const definition = partnerById(provider);
  if (!definition) throw new PartnerError(404, 'Unknown partner', 'unknown_partner');
  const adapter = adapterFor(provider);
  if (definition.level === 'manual-confirm' || (!adapter && provider !== 'custom_api')) {
    throw new PartnerError(409, 'This partner needs approved API access first', 'access_required');
  }
  savePartnerCredentials(provider, input.credentials ?? {});
  if (adapter?.testConnection) {
    const result = await adapter.testConnection(readPartnerCredentials(provider) ?? {});
    if (!result.ok) {
      clearPartnerCredentials(provider);
      throw new PartnerError(400, result.message || 'Connection test failed', 'test_failed');
    }
  }
  const storeRef =
    typeof input.store_ref === 'string' ? input.store_ref.trim().slice(0, 100) || null : null;
  const ts = now();
  db.prepare(
    `INSERT INTO partner_connections (provider, enabled, capabilities_json, store_ref, status, created_at, updated_at)
     VALUES (?, 0, '{}', ?, 'connected', ?, ?)
     ON CONFLICT(provider) DO UPDATE SET store_ref = excluded.store_ref, status = 'connected',
       last_error = NULL, updated_at = excluded.updated_at`,
  ).run(provider, storeRef, ts, ts);
  return getConnection(db, provider)!;
}

/** Turns on the chosen capabilities, never more than the partner declares. */
export function setPartnerCapabilities(
  db: Db,
  provider: string,
  wanted: Record<string, unknown>,
): PartnerConnection {
  const definition = partnerById(provider);
  const existing = getConnection(db, provider);
  if (!definition || !existing) throw new PartnerError(404, 'Partner is not connected');
  const chosen: Partial<Record<PartnerCapability, boolean>> = {};
  for (const key of PARTNER_CAPABILITY_KEYS) {
    if (wanted?.[key] === true) {
      if (!definition.capabilities[key]) {
        throw new PartnerError(400, `${definition.name} does not support ${key}`, 'unsupported');
      }
      chosen[key] = true;
    }
  }
  db.prepare(
    'UPDATE partner_connections SET capabilities_json = ?, enabled = ?, updated_at = ? WHERE provider = ?',
  ).run(JSON.stringify(chosen), Object.keys(chosen).length > 0 ? 1 : 0, now(), provider);
  return getConnection(db, provider)!;
}

export function disconnectPartner(db: Db, provider: string): void {
  clearPartnerCredentials(provider);
  db.prepare(
    "UPDATE partner_connections SET enabled = 0, capabilities_json = '{}', status = 'disconnected', updated_at = ? WHERE provider = ?",
  ).run(now(), provider);
}

export function requireCapability(db: Db, provider: string, capability: PartnerCapability) {
  const connection = getConnection(db, provider);
  if (!connection?.enabled || !connection.capabilities[capability]) {
    throw new PartnerError(409, `${provider} is not set up for ${capability}`, 'not_enabled');
  }
  return connection;
}
