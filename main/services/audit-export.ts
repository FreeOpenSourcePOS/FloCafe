/** CSV and XLSX export of a filtered audit view, and the export-then-prune routine. */
import fs from 'fs';
import path from 'path';
import ExcelJS from 'exceljs';
import type Database from 'better-sqlite3';
import { app } from 'electron';
import { AUDIT_EXPORT_ROW_CAP, AUDIT_PAGE_SIZE_MAX, type AuditEntry } from '../../shared/audit';
import { formatStoreLocalDateTime } from '../../shared/business-date';
import { getDatabase, getSettingValue, parseDbTimestamp } from '../db';
import { toCsvRow } from '../lib/csv';
import { recordAudit } from './audit-log';
import { queryAudit, type AuditFilters, type AuditViewer } from './audit-query';

function headers(timezone: string): string[] {
  return [
    `Time (${timezone})`,
    'Actor',
    'Role',
    'Actor type',
    'Category',
    'Action',
    'Entity type',
    'Entity ID',
    'Entity',
    'Severity',
    'Outcome',
    'Source',
    'Terminal',
    'Amount',
    'Changes',
    'Details',
    'Entry ID',
  ];
}

function cells(entry: AuditEntry, timezone: string): (string | number | null)[] {
  const stored = parseDbTimestamp(entry.occurred_at);
  return [
    timezone === 'UTC' || Number.isNaN(stored.getTime())
      ? entry.occurred_at
      : formatStoreLocalDateTime(stored, timezone),
    entry.actor.name ?? entry.actor.id,
    entry.actor.role,
    entry.actor.type,
    entry.category,
    entry.action,
    entry.entity.type,
    entry.entity.id,
    entry.entity.name,
    entry.severity,
    entry.outcome,
    entry.source,
    entry.terminal,
    entry.amount,
    entry.changes ? JSON.stringify(entry.changes) : null,
    entry.details ? JSON.stringify(entry.details) : null,
    entry.id,
  ];
}

/** Without a configured store timezone the file is written, and labelled, in UTC. */
function exportTimezone(): string {
  return getSettingValue('timezone') || 'UTC';
}

export function collectAuditRows(
  filters: AuditFilters,
  viewer: AuditViewer,
  cap: number = AUDIT_EXPORT_ROW_CAP,
): { entries: AuditEntry[]; truncated: boolean } {
  const entries: AuditEntry[] = [];
  let cursor: string | null = null;
  do {
    const page = queryAudit(filters, viewer, { limit: AUDIT_PAGE_SIZE_MAX, cursor });
    entries.push(...page.entries);
    cursor = page.next_cursor;
  } while (cursor && entries.length < cap);
  return {
    entries: entries.slice(0, cap),
    truncated: entries.length > cap || cursor !== null,
  };
}

export async function renderAuditExport(
  entries: AuditEntry[],
  format: 'csv' | 'xlsx',
): Promise<{ body: Buffer; contentType: string; fileName: string }> {
  const timezone = exportTimezone();
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const fileName = `flo-audit-${stamp}.${format}`;
  if (format === 'csv') {
    const lines = [
      toCsvRow(headers(timezone)),
      ...entries.map((entry) => toCsvRow(cells(entry, timezone))),
    ];
    return {
      body: Buffer.from(`﻿${lines.join('\r\n')}\r\n`, 'utf8'),
      contentType: 'text/csv; charset=utf-8',
      fileName,
    };
  }
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet('Audit');
  sheet.addRow(headers(timezone)).font = { bold: true };
  // Cells are written as values, never formulas, so stored text cannot execute.
  for (const entry of entries) sheet.addRow(cells(entry, timezone));
  sheet.views = [{ state: 'frozen', ySplit: 1 }];
  return {
    body: Buffer.from(await workbook.xlsx.writeBuffer()),
    contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    fileName,
  };
}

export function auditArchiveDir(): string {
  return path.join(app.getPath('userData'), 'audit-archives');
}

const ARCHIVE_BATCH = 2_000;

/** UTC cutoff `months` calendar months before `now`, in the stored timestamp shape. */
export function auditPruneCutoff(months: number, now: Date = new Date()): string {
  const cutoff = new Date(now.getTime());
  cutoff.setUTCDate(1);
  cutoff.setUTCMonth(cutoff.getUTCMonth() - months);
  const lastDay = new Date(
    Date.UTC(cutoff.getUTCFullYear(), cutoff.getUTCMonth() + 1, 0),
  ).getUTCDate();
  cutoff.setUTCDate(Math.min(now.getUTCDate(), lastDay));
  return cutoff.toISOString().slice(0, 19).replace('T', ' ');
}

/**
 * Writes every `audit_log` row older than the cutoff to a durable CSV archive,
 * then removes exactly those rows through the one maintenance path the
 * append-only triggers allow. The four older audit tables are never pruned.
 */
export function archiveAndPruneAudit(
  months: number,
  db: Database.Database = getDatabase(),
): { pruned: number; archivePath: string | null; cutoff: string } {
  const cutoff = auditPruneCutoff(months);
  const { maxId, count } = db
    .prepare(
      'SELECT COALESCE(MAX(id), 0) AS maxId, COUNT(*) AS count FROM audit_log WHERE occurred_at < ?',
    )
    .get(cutoff) as { maxId: number; count: number };
  if (count === 0) return { pruned: 0, archivePath: null, cutoff };

  const dir = auditArchiveDir();
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const archivePath = path.join(
    dir,
    `flo-audit-archive-${new Date().toISOString().replace(/[:.]/g, '-')}.csv`,
  );
  const select = db.prepare(
    `SELECT * FROM audit_log WHERE occurred_at < ? AND id > ? AND id <= ? ORDER BY id LIMIT ?`,
  );
  const handle = fs.openSync(archivePath, 'wx', 0o600);
  let written = 0;
  try {
    let after = 0;
    let columns: string[] | null = null;
    for (;;) {
      const rows = select.all(cutoff, after, maxId, ARCHIVE_BATCH) as Record<string, unknown>[];
      if (rows.length === 0) break;
      const lines: string[] = [];
      if (!columns) {
        columns = Object.keys(rows[0]).filter((name) => name !== 'search_text');
        lines.push(toCsvRow(columns));
      }
      for (const row of rows) {
        lines.push(toCsvRow(columns.map((name) => row[name] as string | number | null)));
      }
      fs.writeSync(handle, `${lines.join('\r\n')}\r\n`);
      written += rows.length;
      after = Number(rows[rows.length - 1].id);
    }
    fs.fsyncSync(handle);
  } finally {
    fs.closeSync(handle);
  }

  const pruned = db.transaction(() => {
    db.prepare('INSERT INTO audit_prune_window (id, prune_before) VALUES (1, ?)').run(cutoff);
    const removed = db
      .prepare('DELETE FROM audit_log WHERE occurred_at < ? AND id <= ?')
      .run(cutoff, maxId).changes;
    db.prepare('DELETE FROM audit_prune_window WHERE id = 1').run();
    // Anything that does not match the archive aborts the whole removal.
    if (removed !== written) {
      throw new Error(`Audit prune would remove ${removed} rows but archived ${written}`);
    }
    recordAudit({
      action: 'audit.pruned',
      details: { months, cutoff, removed, archive: path.basename(archivePath) },
      db,
    });
    return removed;
  })();
  return { pruned, archivePath, cutoff };
}
