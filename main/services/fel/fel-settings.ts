import crypto from 'node:crypto';
import type Database from 'better-sqlite3';
import { getDatabase, now, upsertSettings } from '../../db';
import type { FelEnvironment, FelRegime } from './types';

export interface FelSettings {
  enabled: boolean;
  enabledAt: string | null;
  environment: FelEnvironment;
  regime: FelRegime;
  nitEmisor: string;
  establecimiento: number;
  maquina: string;
  nombreComercial: string;
  razonSocial: string;
  direccionEmisor: string;
  contingencyLegend: string;
}

type Db = Database.Database;

// Ainnova's secondary production URL is not used: resending there after an unanswered send could
// issue a second invoice unless both share the Referencia.
const FEL_URLS: Record<FelEnvironment, string> = {
  pruebas: 'https://dte.guatefacturas.com/app/pruebas/fel/dte/ServiciosFEL',
  produccion: 'https://dte.guatefacturas.com/appgf/prima/fel/prod/ServiciosFEL',
};
const DEFAULT_CONTINGENCY_LEGEND =
  'Emisión en contingencia, obtenga su DTE certificado en: https://portal.sat.gob.gt/portal/verificador-integrado/';
const ACCESS_MIN = 100000000;
const ACCESS_MAX = 999999999;

const KEYS = {
  enabled: 'fel_enabled',
  enabledAt: 'fel_enabled_at',
  environment: 'fel_environment',
  regime: 'fel_regime',
  nitEmisor: 'fel_nit_emisor',
  establecimiento: 'fel_establecimiento',
  maquina: 'fel_maquina',
  nombreComercial: 'fel_nombre_comercial',
  razonSocial: 'fel_razon_social',
  direccionEmisor: 'fel_direccion_emisor',
  contingencyLegend: 'fel_contingency_legend',
} as const;

function readSetting(db: Db, key: string): string | null {
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key) as
    | { value: string | null }
    | undefined;
  return row?.value ?? null;
}

function writeSettings(db: Db, entries: Record<string, string>): void {
  if (db === getDatabase()) {
    upsertSettings(entries);
    return;
  }
  const stmt = db.prepare(`
    INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at
  `);
  for (const [key, value] of Object.entries(entries)) stmt.run(key, value, now());
}

export function getFelSettings(db: Db = getDatabase()): FelSettings {
  const get = (name: keyof typeof KEYS) => readSetting(db, KEYS[name]);
  const establecimiento = Number.parseInt(get('establecimiento') ?? '', 10);
  return {
    enabled: get('enabled') === 'true',
    enabledAt: get('enabledAt') || null,
    environment: get('environment') === 'produccion' ? 'produccion' : 'pruebas',
    regime: get('regime') === 'pequeno' ? 'pequeno' : 'general',
    nitEmisor: get('nitEmisor') ?? '',
    establecimiento: Number.isInteger(establecimiento) && establecimiento > 0 ? establecimiento : 1,
    maquina: get('maquina') || '1',
    nombreComercial: get('nombreComercial') ?? '',
    razonSocial: get('razonSocial') ?? '',
    direccionEmisor: get('direccionEmisor') ?? '',
    contingencyLegend: get('contingencyLegend') || DEFAULT_CONTINGENCY_LEGEND,
  };
}

export function updateFelSettings(
  patch: Partial<FelSettings>,
  db: Db = getDatabase(),
): FelSettings {
  const current = getFelSettings(db);
  const entries: Record<string, string> = {};
  for (const name of Object.keys(KEYS) as (keyof typeof KEYS)[]) {
    if (name === 'enabledAt') continue;
    const value = patch[name];
    if (value !== undefined) entries[KEYS[name]] = String(value);
  }
  const switched = patch.environment !== undefined && patch.environment !== current.environment;
  // Sales from before a switch belong to the other environment and are never invoiced in this one.
  if ((patch.enabled === true && !current.enabled) || switched) entries[KEYS.enabledAt] = now();
  writeSettings(db, entries);
  return getFelSettings(db);
}

/** Set by a database restore: issued access numbers may be missing from the restored range. */
export const ACCESS_RANGE_REVIEW_KEY = 'fel_access_range_needs_review';

export function accessRangeNeedsReview(db: Db = getDatabase()): boolean {
  return readSetting(db, ACCESS_RANGE_REVIEW_KEY) === 'true';
}

export function getInstallationId(db: Db = getDatabase()): string {
  const existing = readSetting(db, 'fel_installation_id');
  if (existing && /^[a-z0-9]{8}$/.test(existing)) return existing;
  const alphabet = 'abcdefghijklmnopqrstuvwxyz0123456789';
  const id = Array.from(crypto.randomBytes(8), (b) => alphabet[b % alphabet.length]).join('');
  writeSettings(db, { fel_installation_id: id });
  return id;
}

export function felServiceUrl(): string {
  if (process.env.NODE_ENV === 'test' && process.env.FLO_FEL_URL_OVERRIDE)
    return process.env.FLO_FEL_URL_OVERRIDE;
  return FEL_URLS[getFelSettings().environment];
}

export function setAccessRange(
  establecimiento: number,
  from: number,
  to: number,
  db: Db = getDatabase(),
): void {
  for (const [label, n] of [
    ['establecimiento', establecimiento],
    ['from', from],
    ['to', to],
  ] as const)
    if (!Number.isInteger(n)) throw new Error(`Access range ${label} must be an integer`);
  if (from < ACCESS_MIN || to > ACCESS_MAX || from > to)
    throw new Error(`Access range must satisfy ${ACCESS_MIN} <= from <= to <= ${ACCESS_MAX}`);
  const existing = db
    .prepare('SELECT next_value FROM fel_access_number_ranges WHERE establecimiento = ?')
    .get(establecimiento) as { next_value: number } | undefined;
  // A range starting at or past the next number skips ahead; otherwise it must still contain it.
  const movesAhead = !existing || from >= existing.next_value;
  if (existing && !movesAhead && to < existing.next_value - 1)
    throw new Error(
      `Access range must keep the next number (${existing.next_value}) inside it; issued numbers cannot be reused`,
    );
  db.prepare(
    `INSERT INTO fel_access_number_ranges (establecimiento, range_from, range_to, next_value, updated_at)
     VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(establecimiento) DO UPDATE SET range_from = excluded.range_from,
       range_to = excluded.range_to, updated_at = excluded.updated_at,
       next_value = CASE WHEN ? THEN excluded.next_value ELSE next_value END`,
  ).run(establecimiento, from, to, from, now(), movesAhead ? 1 : 0);
  db.prepare('DELETE FROM settings WHERE key = ?').run(ACCESS_RANGE_REVIEW_KEY);
}

export interface AccessRange {
  establecimiento: number;
  from: number;
  to: number;
  nextValue: number;
}

export function getAccessRange(db: Db, establecimiento: number): AccessRange | null {
  const row = db
    .prepare(
      'SELECT range_from, range_to, next_value FROM fel_access_number_ranges WHERE establecimiento = ?',
    )
    .get(establecimiento) as
    | { range_from: number; range_to: number; next_value: number }
    | undefined;
  if (!row) return null;
  return {
    establecimiento,
    from: row.range_from,
    to: row.range_to,
    nextValue: row.next_value,
  };
}

export function accessRangeStatus(
  db: Db,
  establecimiento: number,
): { remaining: number; total: number; lowWarning: boolean } | null {
  const range = getAccessRange(db, establecimiento);
  if (!range) return null;
  const total = range.to - range.from + 1;
  const remaining = Math.max(0, range.to - range.nextValue + 1);
  return { remaining, total, lowWarning: remaining * 10 < total };
}
