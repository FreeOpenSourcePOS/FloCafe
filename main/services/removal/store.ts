/** Floor plan, devices and store configuration. */
import type Database from 'better-sqlite3';
import type { RemovalAction, RemovalBlocker } from '../../../shared/removal';
import { now } from '../../db';
import { isOwnerRole } from '../../routes/counters';
import { countUsage } from '../../routes/payment-methods';
import { notifyChannelSettingsChanged } from '../channel-orders';
import { revokeTableCode } from '../table-qr';
import { RemovalError, countRows, dependencies, registerRemovalAdapter } from './engine';
import { discardHeldCarts } from './held-carts';

const OPEN_ORDER = "status NOT IN ('completed', 'cancelled')";

function blocker(
  key: RemovalBlocker['key'],
  count: number,
  actions: RemovalAction[],
  resolutions: RemovalBlocker['resolutions'] = [],
): RemovalBlocker {
  return { key, count, actions, resolutions };
}

// ── Tables ──────────────────────────────────────────────────────────────────

type TableRow = {
  id: string;
  number: string;
  capacity: number;
  floor: string | null;
  status: string;
  is_active: number;
};

function tableRow(db: Database.Database, id: string): TableRow | undefined {
  return db.prepare('SELECT * FROM tables WHERE id = ?').get(id) as TableRow | undefined;
}

registerRemovalAdapter('table', {
  assess: ({ db }, id) => {
    const table = tableRow(db, id);
    if (!table) return null;
    const orders = countRows(db, 'SELECT COUNT(*) AS n FROM orders WHERE table_id = ?', id);
    const archived = table.is_active === 0;
    const actions: RemovalAction[] = [archived ? 'restore' : 'archive'];
    if (orders === 0) actions.push('delete');
    return {
      name: table.number,
      state: archived ? 'archived' : 'active',
      history: dependencies({ orders }),
      linked: [],
      blockers: [
        blocker(
          'open_orders',
          countRows(
            db,
            `SELECT COUNT(*) AS n FROM orders WHERE table_id = ? AND ${OPEN_ORDER}`,
            id,
          ),
          ['archive', 'delete'],
        ),
        blocker(
          'held_orders',
          countRows(db, 'SELECT COUNT(*) AS n FROM held_orders WHERE table_id = ?', id),
          ['archive', 'delete'],
          ['discard_held_orders'],
        ),
        blocker(
          'reservation',
          table.status === 'reserved' ? 1 : 0,
          ['archive', 'delete'],
          ['clear_reservation'],
        ),
      ],
      actions,
    };
  },
  resolve: {
    discard_held_orders: ({ db }, id) => discardHeldCarts(db, [id]),
    clear_reservation: ({ db }, id) => {
      db.prepare(
        `UPDATE tables SET status = 'available', reservation_customer_id = NULL, updated_at = ?
         WHERE id = ? AND status = 'reserved'`,
      ).run(now(), id);
    },
  },
  apply: ({ db }, id, action) => {
    const table = tableRow(db, id)!;
    if (action === 'delete') {
      db.prepare('DELETE FROM tables WHERE id = ?').run(id);
    } else {
      db.prepare('UPDATE tables SET is_active = ?, updated_at = ? WHERE id = ?').run(
        action === 'restore' ? 1 : 0,
        now(),
        id,
      );
      if (action === 'archive') revokeTableCode(id, { db, notify: false });
    }
    return {
      snapshot: { floor: table.floor, capacity: table.capacity },
      afterCommit: action === 'archive' ? () => notifyChannelSettingsChanged() : undefined,
    };
  },
  listArchived: (db) =>
    db
      .prepare(
        `SELECT id, number AS name, floor AS detail FROM tables WHERE is_active = 0
         ORDER BY updated_at DESC, number`,
      )
      .all() as { id: string; name: string; detail: string | null }[],
});

// ── Kitchen stations ────────────────────────────────────────────────────────

type StationRow = { id: string; name: string; category_ids: string | null; is_active: number };

function stationRow(db: Database.Database, id: string): StationRow | undefined {
  return db.prepare('SELECT * FROM kitchen_stations WHERE id = ?').get(id) as
    | StationRow
    | undefined;
}

function storedIds(value: string | null): string[] {
  try {
    const parsed = value ? JSON.parse(value) : [];
    return Array.isArray(parsed) ? parsed.map(String) : [];
  } catch {
    return [];
  }
}

registerRemovalAdapter('kitchen_station', {
  assess: ({ db }, id) => {
    const station = stationRow(db, id);
    if (!station) return null;
    const archived = station.is_active === 0;
    return {
      name: station.name,
      state: archived ? 'archived' : 'active',
      history: [],
      linked: dependencies({
        assigned_staff: countRows(
          db,
          'SELECT COUNT(*) AS n FROM station_users WHERE station_id = ?',
          id,
        ),
      }),
      blockers: [
        blocker(
          'assigned_tables',
          countRows(db, 'SELECT COUNT(*) AS n FROM tables WHERE kitchen_station_id = ?', id),
          ['archive', 'delete'],
          ['unassign_tables'],
        ),
      ],
      actions: [archived ? 'restore' : 'archive', 'delete'],
    };
  },
  resolve: {
    unassign_tables: ({ db }, id) => {
      db.prepare(
        'UPDATE tables SET kitchen_station_id = NULL, updated_at = ? WHERE kitchen_station_id = ?',
      ).run(now(), id);
    },
  },
  apply: ({ db }, id, action) => {
    const station = stationRow(db, id)!;
    const categories = storedIds(station.category_ids);
    if (action === 'delete') {
      db.prepare('DELETE FROM kds_pairing_tokens WHERE station_id = ?').run(id);
      db.prepare('DELETE FROM station_users WHERE station_id = ?').run(id);
      db.prepare('DELETE FROM kitchen_stations WHERE id = ?').run(id);
      return { snapshot: { category_count: categories.length } };
    }
    if (action === 'restore') {
      // Categories claimed by another station while this one was away stay there.
      const claimed = new Set(
        (
          db
            .prepare('SELECT category_ids FROM kitchen_stations WHERE is_active = 1 AND id != ?')
            .all(id) as { category_ids: string | null }[]
        ).flatMap((row) => storedIds(row.category_ids)),
      );
      const kept = categories.filter((category) => !claimed.has(category));
      db.prepare(
        'UPDATE kitchen_stations SET is_active = 1, category_ids = ?, updated_at = ? WHERE id = ?',
      ).run(JSON.stringify(kept), now(), id);
      return { snapshot: { categories_not_restored: categories.length - kept.length } };
    }
    db.prepare('UPDATE kitchen_stations SET is_active = 0, updated_at = ? WHERE id = ?').run(
      now(),
      id,
    );
    return { snapshot: { category_count: categories.length } };
  },
  listArchived: (db) =>
    db
      .prepare(
        `SELECT id, name, description AS detail FROM kitchen_stations WHERE is_active = 0
         ORDER BY updated_at DESC, name`,
      )
      .all() as { id: string; name: string; detail: string | null }[],
});

// ── Counters ────────────────────────────────────────────────────────────────

registerRemovalAdapter('counter', {
  authorize: ({ db, actorId }) => {
    const actor = db.prepare('SELECT role FROM users WHERE id = ?').get(actorId) as
      | { role: string }
      | undefined;
    if (!isOwnerRole(actor?.role)) {
      throw new RemovalError(
        'removal_forbidden',
        'Only the store owner can modify counter configuration',
        403,
      );
    }
  },
  assess: ({ db }, id) => {
    const counter = db.prepare('SELECT name FROM counters WHERE id = ?').get(id) as
      | { name: string }
      | undefined;
    if (!counter) return null;
    return {
      name: counter.name,
      state: 'active',
      history: [],
      linked: [],
      blockers: [],
      actions: ['delete'],
    };
  },
  apply: ({ db }, id) => {
    const counter = db.prepare('SELECT role FROM counters WHERE id = ?').get(id);
    db.prepare('DELETE FROM counters WHERE id = ?').run(id);
    return { snapshot: counter as Record<string, unknown> };
  },
});

// ── Printers ────────────────────────────────────────────────────────────────

type PrinterRow = { id: string; name: string; connection_type: string; is_default: number };

function printerRow(db: Database.Database, id: string): PrinterRow | undefined {
  return db.prepare('SELECT * FROM printers WHERE id = ?').get(id) as PrinterRow | undefined;
}

registerRemovalAdapter('printer', {
  assess: ({ db }, id) => {
    const printer = printerRow(db, id);
    if (!printer) return null;
    const onlyDefault =
      printer.is_default && countRows(db, 'SELECT COUNT(*) AS n FROM printers') === 1;
    return {
      name: printer.name,
      state: 'active',
      history: [],
      linked: dependencies({
        stations: countRows(
          db,
          'SELECT COUNT(*) AS n FROM kitchen_stations WHERE printer_id = ?',
          id,
        ),
      }),
      blockers: [blocker('only_printer', onlyDefault ? 1 : 0, ['delete'])],
      actions: ['delete'],
    };
  },
  apply: ({ db }, id) => {
    const printer = printerRow(db, id)!;
    db.prepare('DELETE FROM printers WHERE id = ?').run(id);
    if (printer.is_default) {
      const replacement = db
        .prepare('SELECT id FROM printers ORDER BY created_at, name LIMIT 1')
        .get() as { id: string } | undefined;
      if (replacement) {
        db.prepare('UPDATE printers SET is_default = 1, updated_at = ? WHERE id = ?').run(
          now(),
          replacement.id,
        );
      }
    }
    return {
      snapshot: { connection_type: printer.connection_type, was_default: printer.is_default },
    };
  },
});

// ── Payment methods ─────────────────────────────────────────────────────────

registerRemovalAdapter('payment_method', {
  assess: ({ db }, id) => {
    const method = db.prepare('SELECT * FROM payment_methods WHERE id = ?').get(Number(id)) as
      | { name: string; is_active: number }
      | undefined;
    if (!method) return null;
    const payments = countUsage(Number(id));
    const archived = method.is_active === 0;
    const actions: RemovalAction[] = [archived ? 'restore' : 'archive'];
    if (payments === 0) actions.push('delete');
    return {
      name: method.name,
      state: archived ? 'archived' : 'active',
      history: dependencies({ payments }),
      linked: [],
      blockers: [],
      actions,
    };
  },
  apply: ({ db }, id, action) => {
    if (action === 'delete') {
      db.prepare('DELETE FROM payment_methods WHERE id = ?').run(Number(id));
    } else {
      db.prepare('UPDATE payment_methods SET is_active = ?, updated_at = ? WHERE id = ?').run(
        action === 'restore' ? 1 : 0,
        now(),
        Number(id),
      );
    }
    return {};
  },
  listArchived: (db) =>
    (
      db
        .prepare(
          `SELECT id, name, NULL AS detail FROM payment_methods WHERE is_active = 0
           ORDER BY sort_order, id`,
        )
        .all() as { id: number; name: string; detail: string | null }[]
    ).map((row) => ({ ...row, id: String(row.id) })),
});

// ── Expense categories ──────────────────────────────────────────────────────

registerRemovalAdapter('expense_category', {
  assess: ({ db }, id) => {
    const category = db.prepare('SELECT * FROM expense_categories WHERE id = ?').get(id) as
      | { name: string; is_active: number }
      | undefined;
    if (!category) return null;
    const expenses = countRows(db, 'SELECT COUNT(*) AS n FROM expenses WHERE category_id = ?', id);
    const archived = category.is_active === 0;
    const actions: RemovalAction[] = [archived ? 'restore' : 'archive'];
    if (expenses === 0) actions.push('delete');
    return {
      name: category.name,
      state: archived ? 'archived' : 'active',
      history: dependencies({ expenses }),
      linked: [],
      blockers: [],
      actions,
    };
  },
  apply: ({ db, actorId }, id, action) => {
    if (action === 'delete') {
      db.prepare('DELETE FROM expense_categories WHERE id = ?').run(id);
    } else {
      db.prepare(
        'UPDATE expense_categories SET is_active = ?, updated_by = ?, updated_at = ? WHERE id = ?',
      ).run(action === 'restore' ? 1 : 0, actorId, now(), id);
    }
    return {};
  },
  listArchived: (db) =>
    db
      .prepare(
        `SELECT id, name, NULL AS detail FROM expense_categories WHERE is_active = 0
         ORDER BY updated_at DESC, name`,
      )
      .all() as { id: string; name: string; detail: string | null }[],
});
