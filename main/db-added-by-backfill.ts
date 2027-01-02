import type Database from 'better-sqlite3';

type AuditRow = {
  id: number;
  order_id: number;
  order_item_id: number | null;
  actor_user_id: string | null;
  action: string;
  details_json: string | null;
};

const BATCH = 500;

const rowId = (value: unknown): number | null =>
  Number.isSafeInteger(Number(value)) && Number(value) > 0 ? Number(value) : null;

function parseDetails(raw: string | null): Record<string, unknown> | null {
  try {
    const parsed = JSON.parse(raw ?? '');
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

/** Rebuilds who added each line from the order audit log, in one pass by ascending id. */
function backfill(db: Database.Database): void {
  // A row here is a known credit, which may be nobody; lines without one take the order's user.
  db.exec('CREATE TEMP TABLE added_by_credit (item_id INTEGER PRIMARY KEY, user_id TEXT)');
  const save = db.prepare(
    'INSERT OR REPLACE INTO temp.added_by_credit (item_id, user_id) VALUES (?, ?)',
  );
  const find = db.prepare('SELECT user_id FROM temp.added_by_credit WHERE item_id = ?');
  const orderUser = db.prepare('SELECT user_id FROM orders WHERE id = ?');
  const columns = 'id, order_id, order_item_id, actor_user_id, action, details_json';
  const batch = db.prepare(
    `SELECT ${columns} FROM order_audit_log
     WHERE id > ? AND action IN ('items_added', 'item_edited', 'item_moved') ORDER BY id LIMIT ?`,
  );
  const following = db.prepare(
    `SELECT ${columns} FROM order_audit_log WHERE id > ? ORDER BY id LIMIT 1`,
  );
  const userOfOrder = (id: unknown): string | null =>
    (orderUser.get(rowId(id)) as { user_id: string | null } | undefined)?.user_id ?? null;
  const known = (id: number) => find.get(id) as { user_id: string | null } | undefined;

  const apply = (row: AuditRow) => {
    const details = parseDetails(row.details_json);
    if (!details) return;
    const itemId = rowId(row.order_item_id);
    if (row.action === 'items_added') {
      // With from_order_id the row records a table move, not a sale.
      if (details.from_order_id != null || !Array.isArray(details.item_ids)) return;
      for (const value of details.item_ids) {
        const id = rowId(value);
        if (id) save.run(id, row.actor_user_id);
      }
    } else if (row.action === 'item_edited') {
      const newId = rowId(details.new_item_id);
      if (!newId) return;
      if (details.kind === 'quantity' && details.superseded === true && itemId) {
        const old = known(itemId);
        save.run(newId, old ? old.user_id : userOfOrder(row.order_id));
      } else {
        save.run(newId, row.actor_user_id);
      }
    } else if (itemId && row.order_id === Number(details.to_order_id)) {
      // A partial move logs the new line, then the remaining source line, with equal details.
      const next = following.get(row.id) as AuditRow | undefined;
      const sourceId =
        next?.action === 'item_moved' &&
        next.details_json === row.details_json &&
        next.order_id === Number(details.from_order_id)
          ? rowId(next.order_item_id)
          : null;
      const source = known(sourceId ?? itemId);
      const userId = source ? source.user_id : userOfOrder(details.from_order_id);
      if (!known(itemId)) save.run(itemId, userId);
      if (sourceId && !source) save.run(sourceId, userId);
    }
  };

  let lastId = 0;
  let rows: AuditRow[];
  do {
    rows = batch.all(lastId, BATCH) as AuditRow[];
    for (const row of rows) apply(row);
    lastId = rows.at(-1)?.id ?? lastId;
  } while (rows.length === BATCH);

  db.exec(`
    UPDATE order_items SET added_by = CASE
      WHEN EXISTS (SELECT 1 FROM temp.added_by_credit c WHERE c.item_id = order_items.id)
        THEN (SELECT c.user_id FROM temp.added_by_credit c WHERE c.item_id = order_items.id)
      ELSE (SELECT o.user_id FROM orders o WHERE o.id = order_items.order_id)
    END
    WHERE COALESCE(status, '') != 'void_adjustment';
    DROP TABLE temp.added_by_credit;
  `);
}

/** Migration 172: who added each order line. An existing column means it was already filled. */
export function orderItemAddedBy(db: Database.Database): void {
  const columns = db.pragma('table_info(order_items)') as { name: string }[];
  if (columns.some((column) => column.name === 'added_by')) return;
  db.exec('ALTER TABLE order_items ADD COLUMN added_by TEXT');
  backfill(db);
}
