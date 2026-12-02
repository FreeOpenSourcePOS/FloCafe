/** Customers asking for the waiter or the bill from the ordering page. */
import { randomUUID } from 'node:crypto';
import { ASSIST_KINDS, type AssistKind, type TableAssist } from '../../shared/table-qr';
import { getDatabase, now, withTxn } from '../db';
import { recordAudit } from './audit-log';
import { readOrderingSite } from './table-qr';

export class AssistError extends Error {
  constructor(
    public readonly statusCode: number,
    public readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'AssistError';
  }
}

const MAX_OPEN = 50;
type Row = {
  id: string;
  kind: AssistKind;
  table_id: string | null;
  requested_at: string;
  resolved_at: string | null;
  label?: string | null;
};

const utc = (value: string | null) => (value ? `${value.replace(' ', 'T')}Z` : null);

function model(row: Row): TableAssist {
  return {
    id: row.id,
    kind: row.kind,
    table_id: row.table_id,
    table_label: row.label ?? null,
    requested_at: utc(row.requested_at)!,
    resolved_at: utc(row.resolved_at),
  };
}

export function listOpenAssists(): TableAssist[] {
  return (
    getDatabase()
      .prepare(
        `SELECT a.*, t.number AS label FROM table_assists a LEFT JOIN tables t ON t.id = a.table_id
         WHERE a.resolved_at IS NULL ORDER BY a.requested_at, a.rowid`,
      )
      .all() as Row[]
  ).map(model);
}

/** Takes a request from the gateway. A repeat of a request, or of one still open, changes nothing. */
export function receiveAssist(input: unknown): { duplicate: boolean } {
  const body = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;
  const kind = body.kind as AssistKind;
  const requestId = body.request_id;
  const tableId = body.table_id;
  if (
    !(ASSIST_KINDS as readonly unknown[]).includes(kind) ||
    typeof requestId !== 'string' ||
    requestId.length < 8 ||
    requestId.length > 100 ||
    typeof tableId !== 'string' ||
    tableId.length > 100
  ) {
    throw new AssistError(400, 'invalid_request', 'The request is not valid');
  }
  const site = readOrderingSite();
  if (!site[kind]) throw new AssistError(409, 'assist_disabled', 'This request is not offered');
  const db = getDatabase();
  const table = db
    .prepare('SELECT number FROM tables WHERE id = ? AND is_active = 1')
    .get(tableId) as { number: string } | undefined;
  if (!table) throw new AssistError(409, 'table_unavailable', 'The table is not available');

  const repeated = db.prepare('SELECT 1 FROM table_assists WHERE request_id = ?').get(requestId);
  if (repeated) return { duplicate: true };
  const open = db
    .prepare('SELECT 1 FROM table_assists WHERE resolved_at IS NULL AND table_id = ? AND kind = ?')
    .get(tableId, kind);
  if (open) return { duplicate: true };
  const openCount = (
    db.prepare('SELECT COUNT(*) AS n FROM table_assists WHERE resolved_at IS NULL').get() as {
      n: number;
    }
  ).n;
  if (openCount >= MAX_OPEN)
    throw new AssistError(429, 'inbox_full', 'There are too many requests');

  withTxn(() => {
    const id = randomUUID();
    db.prepare(
      `INSERT INTO table_assists (id, request_id, kind, table_id, requested_at) VALUES (?, ?, ?, ?, ?)`,
    ).run(id, requestId, kind, tableId, now());
    const data = { kind, table_id: tableId };
    recordAudit({
      action: 'table_assist.received',
      entityId: id,
      entityName: table.number,
      details: data,
      eventData: data,
    });
  });
  return { duplicate: false };
}

export function resolveAssist(id: string, userId: string): TableAssist {
  const db = getDatabase();
  return withTxn(() => {
    const row = db
      .prepare(
        `SELECT a.*, t.number AS label FROM table_assists a LEFT JOIN tables t ON t.id = a.table_id WHERE a.id = ?`,
      )
      .get(id) as Row | undefined;
    if (!row) throw new AssistError(404, 'not_found', 'Request not found');
    if (row.resolved_at) return model(row);
    db.prepare('UPDATE table_assists SET resolved_at = ?, resolved_by = ? WHERE id = ?').run(
      now(),
      userId,
      id,
    );
    recordAudit({
      action: 'table_assist.cleared',
      entityId: id,
      entityName: row.label ?? '',
      details: { kind: row.kind },
    });
    return model({ ...row, resolved_at: now() });
  });
}
