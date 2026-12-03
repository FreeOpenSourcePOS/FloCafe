/**
 * Table QR codes, how the customer ordering page behaves, and how a printed
 * code looks. A code's token is kept here so it can be printed again; the
 * gateway is told only the token's SHA-256.
 */
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import type Database from 'better-sqlite3';
import {
  DEFAULT_ORDERING_SITE,
  DEFAULT_TABLE_QR_DESIGN,
  ORDERING_MODES,
  TABLE_QR_LIMITS,
  normalizeTableQrDesign,
  type OrderingMode,
  type OrderingSiteSettings,
  type TableQrCode,
  type TableQrDesign,
} from '../../shared/table-qr';
import { getDatabase, getSettingValue, now, upsertSettings, withTxn } from '../db';
import { recordAudit } from './audit-log';
import { notifyChannelSettingsChanged } from './channel-orders';
import { readGatewaySettings } from './gateway/settings';

export class TableQrError extends Error {
  constructor(
    public readonly statusCode: number,
    public readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'TableQrError';
  }
}

const SITE_SETTING = 'ordering_site_settings';
const DESIGN_SETTING = 'table_qr_design';

type Row = {
  id: string;
  kind: 'table' | 'counter';
  table_id: string | null;
  token: string;
  enabled: number;
  created_at: string;
  rotated_at: string | null;
  label?: string | null;
};

export function newToken(): string {
  return randomBytes(TABLE_QR_LIMITS.tokenBytes).toString('base64url');
}

export function tokenHash(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

// ── Page settings ───────────────────────────────────────────────────────────

export function readOrderingSite(): OrderingSiteSettings {
  let stored: Record<string, unknown> = {};
  try {
    const parsed = JSON.parse(getSettingValue(SITE_SETTING) || '{}');
    if (parsed && typeof parsed === 'object') stored = parsed;
  } catch {
    stored = {};
  }
  const flag = (name: keyof OrderingSiteSettings) =>
    typeof stored[name] === 'boolean' ? (stored[name] as boolean) : !!DEFAULT_ORDERING_SITE[name];
  return {
    mode: (ORDERING_MODES as readonly unknown[]).includes(stored.mode)
      ? (stored.mode as OrderingMode)
      : DEFAULT_ORDERING_SITE.mode,
    pay_note:
      typeof stored.pay_note === 'string' ? stored.pay_note.slice(0, TABLE_QR_LIMITS.payNote) : '',
    call_waiter: flag('call_waiter'),
    request_bill: flag('request_bill'),
    counter_ordering: flag('counter_ordering'),
    ask_name: flag('ask_name'),
    ask_phone: flag('ask_phone'),
  };
}

export function updateOrderingSite(input: Record<string, unknown>): OrderingSiteSettings {
  if (input.mode !== undefined && !(ORDERING_MODES as readonly unknown[]).includes(input.mode)) {
    throw new TableQrError(400, 'invalid_settings', 'mode is not valid');
  }
  if (
    input.pay_note !== undefined &&
    (typeof input.pay_note !== 'string' || input.pay_note.length > TABLE_QR_LIMITS.payNote)
  ) {
    throw new TableQrError(400, 'invalid_settings', 'pay_note is not valid');
  }
  for (const name of [
    'call_waiter',
    'request_bill',
    'counter_ordering',
    'ask_name',
    'ask_phone',
  ] as const) {
    if (input[name] !== undefined && typeof input[name] !== 'boolean') {
      throw new TableQrError(400, 'invalid_settings', `${name} must be a boolean`);
    }
  }
  const updated = withTxn(() => {
    const before = readOrderingSite();
    const after: OrderingSiteSettings = {
      mode: (input.mode as OrderingMode | undefined) ?? before.mode,
      pay_note: typeof input.pay_note === 'string' ? input.pay_note.trim() : before.pay_note,
      call_waiter: (input.call_waiter as boolean | undefined) ?? before.call_waiter,
      request_bill: (input.request_bill as boolean | undefined) ?? before.request_bill,
      counter_ordering: (input.counter_ordering as boolean | undefined) ?? before.counter_ordering,
      ask_name: (input.ask_name as boolean | undefined) ?? before.ask_name,
      ask_phone: (input.ask_phone as boolean | undefined) ?? before.ask_phone,
    };
    upsertSettings({ [SITE_SETTING]: JSON.stringify(after) });
    recordAudit({
      action: 'channel_order_settings.updated',
      details: { ordering_page: true },
      before,
      after,
    });
    return after;
  });
  notifyChannelSettingsChanged();
  return updated;
}

// ── Codes ───────────────────────────────────────────────────────────────────

function link(token: string, domain: string | null): string | null {
  return domain ? `https://${domain}/t/${token}` : null;
}

function model(row: Row, domain: string | null): TableQrCode {
  return {
    id: row.id,
    kind: row.kind,
    table_id: row.table_id,
    label: row.label ?? '',
    enabled: row.enabled === 1,
    token: row.token,
    link: link(row.token, domain),
    created_at: row.created_at,
    rotated_at: row.rotated_at,
  };
}

/** Gives every active table, and the counter, a code if it has none. */
function ensureCodes(): void {
  const db = getDatabase();
  const missing = db
    .prepare(
      `SELECT t.id FROM tables t
       WHERE t.is_active = 1 AND NOT EXISTS (SELECT 1 FROM table_qr_codes c WHERE c.table_id = t.id)`,
    )
    .all() as { id: string }[];
  const counter = db.prepare(`SELECT 1 FROM table_qr_codes WHERE kind = 'counter'`).get();
  if (missing.length === 0 && counter) return;
  withTxn(() => {
    const insert = db.prepare(
      `INSERT INTO table_qr_codes (id, kind, table_id, token, created_at) VALUES (?, ?, ?, ?, ?)`,
    );
    for (const table of missing) insert.run(randomUUID(), 'table', table.id, newToken(), now());
    if (!counter) insert.run(randomUUID(), 'counter', null, newToken(), now());
  });
}

export function listTableQrCodes(): TableQrCode[] {
  ensureCodes();
  const domain = readGatewaySettings().domain;
  return (
    getDatabase()
      .prepare(
        `SELECT c.*, t.number AS label FROM table_qr_codes c
         LEFT JOIN tables t ON t.id = c.table_id
         WHERE c.kind = 'counter' OR t.is_active = 1
         ORDER BY c.kind DESC, t.floor, t.number`,
      )
      .all() as Row[]
  ).map((row) => model(row, domain));
}

function loadCode(id: string): Row {
  const row = getDatabase()
    .prepare(
      `SELECT c.*, t.number AS label FROM table_qr_codes c
       LEFT JOIN tables t ON t.id = c.table_id WHERE c.id = ?`,
    )
    .get(id) as Row | undefined;
  if (!row) throw new TableQrError(404, 'not_found', 'Code not found');
  return row;
}

/** Replaces one code's token, or every code's. Old printed codes then stop working. */
export function rotateTableQr(target: string): { rotated: number } {
  ensureCodes();
  const db = getDatabase();
  const rotated = withTxn(() => {
    const rows =
      target === 'all'
        ? (db
            .prepare(
              `SELECT c.id FROM table_qr_codes c LEFT JOIN tables t ON t.id = c.table_id
               WHERE c.kind = 'counter' OR t.is_active = 1`,
            )
            .all() as { id: string }[])
        : [{ id: loadCode(target).id }];
    const update = db.prepare('UPDATE table_qr_codes SET token = ?, rotated_at = ? WHERE id = ?');
    for (const row of rows) update.run(newToken(), now(), row.id);
    recordAudit({
      action: 'table_qr.rotated',
      entityId: target === 'all' ? null : target,
      entityName: target === 'all' ? 'all' : (loadCode(target).label ?? 'counter'),
      details: { count: rows.length },
    });
    return rows.length;
  });
  notifyChannelSettingsChanged();
  return { rotated };
}

export function setTableQrEnabled(id: string, enabled: boolean): TableQrCode {
  if (typeof enabled !== 'boolean') {
    throw new TableQrError(400, 'invalid_settings', 'enabled must be a boolean');
  }
  const row = loadCode(id);
  withTxn(() => {
    getDatabase()
      .prepare('UPDATE table_qr_codes SET enabled = ? WHERE id = ?')
      .run(enabled ? 1 : 0, id);
    recordAudit({
      action: 'table_qr.updated',
      entityId: id,
      entityName: row.label ?? 'counter',
      details: { enabled },
    });
  });
  notifyChannelSettingsChanged();
  return model(loadCode(id), readGatewaySettings().domain);
}

/** Called when a table is archived: its printed code must not work again if it returns. */
export function revokeTableCode(
  tableId: string,
  options: { db?: Database.Database; notify?: boolean } = {},
): void {
  (options.db ?? getDatabase())
    .prepare(`UPDATE table_qr_codes SET enabled = 0, token = ?, rotated_at = ? WHERE table_id = ?`)
    .run(newToken(), now(), tableId);
  if (options.notify !== false) notifyChannelSettingsChanged();
}

/** What the gateway is told: a hash per orderable table and for the counter. */
export function publicCodeHashes(): {
  tables: Map<string, string | null>;
  counter: string | null;
} {
  ensureCodes();
  const tables = new Map<string, string | null>();
  let counter: string | null = null;
  const rows = getDatabase()
    .prepare(
      `SELECT c.kind, c.table_id, c.token, c.enabled FROM table_qr_codes c
       LEFT JOIN tables t ON t.id = c.table_id WHERE c.kind = 'counter' OR t.is_active = 1`,
    )
    .all() as Row[];
  for (const row of rows) {
    const hash = row.enabled === 1 ? tokenHash(row.token) : null;
    if (row.kind === 'counter') counter = hash;
    else if (row.table_id) tables.set(row.table_id, hash);
  }
  return { tables, counter };
}

/** Whether a customer-page order may be placed for this table, or at the counter. */
export function isQrOrderingOpen(tableId: string | null): boolean {
  if (readOrderingSite().mode === 'menu_only') return false;
  ensureCodes();
  const row = getDatabase()
    .prepare(
      tableId
        ? 'SELECT enabled FROM table_qr_codes WHERE table_id = ?'
        : `SELECT enabled FROM table_qr_codes WHERE kind = 'counter'`,
    )
    .get(...(tableId ? [tableId] : [])) as { enabled: number } | undefined;
  if (!tableId && !readOrderingSite().counter_ordering) return false;
  return row?.enabled === 1;
}

// ── Design ──────────────────────────────────────────────────────────────────

export function readTableQrDesign(): TableQrDesign {
  try {
    return normalizeTableQrDesign(JSON.parse(getSettingValue(DESIGN_SETTING) || '{}'));
  } catch {
    return { ...DEFAULT_TABLE_QR_DESIGN };
  }
}

export function saveTableQrDesign(input: unknown): TableQrDesign {
  const design = normalizeTableQrDesign(input);
  withTxn(() => {
    upsertSettings({ [DESIGN_SETTING]: JSON.stringify(design) });
    recordAudit({ action: 'table_qr.updated', details: { design: true } });
  });
  return design;
}

export function resetTableQrDesign(): TableQrDesign {
  withTxn(() => {
    upsertSettings({ [DESIGN_SETTING]: JSON.stringify(DEFAULT_TABLE_QR_DESIGN) });
    recordAudit({ action: 'table_qr.updated', details: { design: 'reset' } });
  });
  return { ...DEFAULT_TABLE_QR_DESIGN };
}
