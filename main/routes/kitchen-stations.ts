import { Router, Request, Response } from 'express';
import { randomUUID } from 'node:crypto';
import { getDatabase, now } from '../db';
import { requirePermission } from '../services/authorization';
import { recordAudit } from '../services/audit-log';

const router = Router();

type StationCategoryRow = { id: string; name: string; category_ids: string | null };

function normalizeCategoryIds(value: unknown): string[] | null {
  if (
    !Array.isArray(value) ||
    value.some((id) => typeof id !== 'string' || id.trim().length === 0)
  ) {
    return null;
  }
  return [...new Set(value.map((id) => id.trim()))];
}

function categoryIdsExist(db: ReturnType<typeof getDatabase>, categoryIds: string[]) {
  if (categoryIds.length === 0) return true;
  const placeholders = categoryIds.map(() => '?').join(',');
  const rows = db
    .prepare(
      `SELECT id FROM categories WHERE deleted_at IS NULL AND is_active = 1 AND id IN (${placeholders})`,
    )
    .all(...categoryIds);
  return rows.length === categoryIds.length;
}

function parseStoredCategoryIds(value: unknown): string[] {
  if (typeof value !== 'string') return [];
  try {
    return normalizeCategoryIds(JSON.parse(value)) || [];
  } catch {
    return [];
  }
}

function removeCategoriesFromOtherStations(
  db: ReturnType<typeof getDatabase>,
  categoryIds: string[],
  excludedStationId: string,
) {
  if (categoryIds.length === 0) return [];

  const stations = db
    .prepare(`
    SELECT id, name, category_ids
    FROM kitchen_stations
    WHERE is_active = 1 AND id != ?
  `)
    .all(excludedStationId) as StationCategoryRow[];

  const claimedIds = new Set(categoryIds);
  const movedFrom: { station_id: string; station_name: string; category_ids: string[] }[] = [];
  const update = db.prepare(
    'UPDATE kitchen_stations SET category_ids = ?, updated_at = ? WHERE id = ?',
  );
  for (const station of stations) {
    let assignedIds: unknown = [];
    try {
      assignedIds = station.category_ids ? JSON.parse(station.category_ids) : [];
    } catch {
      assignedIds = [];
    }
    if (!Array.isArray(assignedIds)) continue;
    const normalizedAssignedIds = assignedIds.map(String);
    const movedCategoryIds = normalizedAssignedIds.filter((categoryId) =>
      claimedIds.has(categoryId),
    );
    if (movedCategoryIds.length === 0) continue;
    const remainingCategoryIds = normalizedAssignedIds.filter(
      (categoryId) => !claimedIds.has(categoryId),
    );
    update.run(JSON.stringify(remainingCategoryIds), now(), station.id);
    movedFrom.push({
      station_id: station.id,
      station_name: station.name,
      category_ids: movedCategoryIds,
    });
  }
  return movedFrom;
}

router.get('/', requirePermission('kitchen.stations.manage'), (req: Request, res: Response) => {
  try {
    const db = getDatabase();
    const stations = db
      .prepare('SELECT * FROM kitchen_stations WHERE is_active = 1 ORDER BY sort_order, name')
      .all();
    res.json({ kitchenStations: stations });
  } catch (error: any) {
    res.locals.postHogError = error;
    console.error('[API] Internal error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

router.get('/:id', requirePermission('kitchen.stations.manage'), (req: Request, res: Response) => {
  try {
    const db = getDatabase();
    const station = db.prepare('SELECT * FROM kitchen_stations WHERE id = ?').get(req.params.id);
    if (!station) {
      return res.status(404).json({ error: 'Kitchen station not found' });
    }

    const tables = db
      .prepare('SELECT * FROM tables WHERE kitchen_station_id = ?')
      .all(req.params.id);
    const users = db
      .prepare(`
      SELECT u.id, u.name, u.role FROM station_users su
      JOIN users u ON u.id = su.user_id
      WHERE su.station_id = ?
    `)
      .all(req.params.id);
    const printer = (station as any).printer_id
      ? db.prepare('SELECT * FROM printers WHERE id = ?').get((station as any).printer_id)
      : null;
    res.json({ kitchenStation: { ...station, tables, users, printer } });
  } catch (error: any) {
    res.locals.postHogError = error;
    console.error('[API] Internal error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

function normalizeStationName(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 100) return null;
  return trimmed;
}

function normalizeOptionalStringField(value: unknown): string | null | undefined {
  if (value === null || value === undefined) return null;
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed || null;
}

function normalizeOptionalPort(value: unknown, fallback: number): number | null {
  if (value === undefined || value === null || value === '') return fallback;
  if (typeof value !== 'number' && typeof value !== 'string') return null;
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed >= 1 && parsed <= 65535 ? parsed : null;
}

function normalizeOptionalSortOrder(value: unknown, fallback: number): number | null {
  if (value === undefined || value === null || value === '') return fallback;
  if (typeof value !== 'number' && typeof value !== 'string') return null;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) ? parsed : null;
}

function normalizeOptionalActiveFlag(value: unknown): 0 | 1 | null {
  if (value === true || value === 1 || value === '1' || value === 'true') return 1;
  if (value === false || value === 0 || value === '0' || value === 'false') return 0;
  return null;
}

router.post('/', requirePermission('kitchen.stations.manage'), (req: Request, res: Response) => {
  try {
    const {
      name,
      description,
      category_ids,
      printer_id,
      printer_ip,
      printer_port,
      printer_name,
      sort_order,
    } = req.body;

    const normalizedName = normalizeStationName(name);
    if (!normalizedName) {
      return res.status(400).json({ error: 'Name is required (1-100 characters)' });
    }
    const normalizedDescription = normalizeOptionalStringField(description);
    if (normalizedDescription === undefined) {
      return res.status(400).json({ error: 'description must be a string or null' });
    }
    const normalizedPrinterIp = normalizeOptionalStringField(printer_ip);
    if (normalizedPrinterIp === undefined) {
      return res.status(400).json({ error: 'printer_ip must be a string or null' });
    }
    const normalizedPrinterName = normalizeOptionalStringField(printer_name);
    if (normalizedPrinterName === undefined) {
      return res.status(400).json({ error: 'printer_name must be a string or null' });
    }
    const normalizedPrinterPort = normalizeOptionalPort(printer_port, 9100);
    if (normalizedPrinterPort === null) {
      return res.status(400).json({ error: 'printer_port must be an integer between 1 and 65535' });
    }
    const normalizedSortOrder = normalizeOptionalSortOrder(sort_order, 0);
    if (normalizedSortOrder === null) {
      return res.status(400).json({ error: 'sort_order must be an integer' });
    }

    const db = getDatabase();

    const normalizedCategoryIds =
      category_ids === undefined ? [] : normalizeCategoryIds(category_ids);
    if (normalizedCategoryIds === null) {
      return res.status(400).json({ error: 'category_ids must be an array of valid category IDs' });
    }
    if (!categoryIdsExist(db, normalizedCategoryIds)) {
      return res
        .status(400)
        .json({ error: 'One or more category_ids do not match an existing category' });
    }
    if (printer_id !== undefined && printer_id !== null) {
      if (typeof printer_id !== 'string' || printer_id.trim().length === 0) {
        return res.status(400).json({ error: 'printer_id must be a valid printer ID or null' });
      }
      const printer = db.prepare('SELECT id FROM printers WHERE id = ?').get(printer_id);
      if (!printer)
        return res.status(400).json({ error: 'printer_id does not match an existing printer' });
    }

    const id = randomUUID();
    const createStation = db.transaction(() => {
      const reassignedFrom = removeCategoriesFromOtherStations(db, normalizedCategoryIds, id);
      db.prepare(`
        INSERT INTO kitchen_stations (id, name, description, category_ids, printer_id, printer_ip, printer_port, printer_name, sort_order, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        id,
        normalizedName,
        normalizedDescription,
        normalizedCategoryIds.length > 0 ? JSON.stringify(normalizedCategoryIds) : null,
        printer_id ?? null,
        normalizedPrinterIp,
        normalizedPrinterPort,
        normalizedPrinterName,
        normalizedSortOrder,
        now(),
        now(),
      );
      recordAudit({
        action: 'kitchen_station.created',
        entityId: id,
        entityName: normalizedName,
        details: { category_ids: normalizedCategoryIds, printer_id: printer_id ?? null },
      });
      return reassignedFrom;
    });
    const reassignedFrom = createStation();

    const station = db.prepare('SELECT * FROM kitchen_stations WHERE id = ?').get(id);
    res.status(201).json({ kitchenStation: station, reassignedFrom });
  } catch (error: any) {
    res.locals.postHogError = error;
    console.error('[API] Internal error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

router.put('/:id', requirePermission('kitchen.stations.manage'), (req: Request, res: Response) => {
  try {
    const {
      name,
      description,
      category_ids,
      printer_id,
      printer_ip,
      printer_port,
      printer_name,
      sort_order,
      is_active,
    } = req.body;
    const db = getDatabase();

    const station = db.prepare('SELECT * FROM kitchen_stations WHERE id = ?').get(req.params.id) as
      | { category_ids: string | null }
      | undefined;
    if (!station) {
      return res.status(404).json({ error: 'Kitchen station not found' });
    }

    const normalizedCategoryIds =
      category_ids === undefined ? undefined : normalizeCategoryIds(category_ids);
    if (normalizedCategoryIds === null) {
      return res.status(400).json({ error: 'category_ids must be an array of valid category IDs' });
    }
    if (normalizedCategoryIds !== undefined) {
      const previouslyAssignedIds = new Set(parseStoredCategoryIds(station.category_ids));
      const newlyAssignedIds = normalizedCategoryIds.filter((id) => !previouslyAssignedIds.has(id));
      // Retain historical assignments, but require newly routed categories to be active.
      if (!categoryIdsExist(db, newlyAssignedIds)) {
        return res
          .status(400)
          .json({ error: 'One or more category_ids do not match an existing category' });
      }
    }
    if (printer_id !== undefined && printer_id !== null) {
      if (typeof printer_id !== 'string' || printer_id.trim().length === 0) {
        return res.status(400).json({ error: 'printer_id must be a valid printer ID or null' });
      }
      const printer = db.prepare('SELECT id FROM printers WHERE id = ?').get(printer_id);
      if (!printer)
        return res.status(400).json({ error: 'printer_id does not match an existing printer' });
    }

    let normalizedName: string | undefined;
    if (name !== undefined) {
      const candidate = normalizeStationName(name);
      if (!candidate) {
        return res.status(400).json({ error: 'Name must be 1-100 characters' });
      }
      normalizedName = candidate;
    }
    let normalizedDescription: string | null | undefined;
    if (description !== undefined) {
      const candidate = normalizeOptionalStringField(description);
      if (candidate === undefined) {
        return res.status(400).json({ error: 'description must be a string or null' });
      }
      normalizedDescription = candidate;
    }
    let normalizedPrinterIp: string | null | undefined;
    if (printer_ip !== undefined) {
      const candidate = normalizeOptionalStringField(printer_ip);
      if (candidate === undefined) {
        return res.status(400).json({ error: 'printer_ip must be a string or null' });
      }
      normalizedPrinterIp = candidate;
    }
    let normalizedPrinterName: string | null | undefined;
    if (printer_name !== undefined) {
      const candidate = normalizeOptionalStringField(printer_name);
      if (candidate === undefined) {
        return res.status(400).json({ error: 'printer_name must be a string or null' });
      }
      normalizedPrinterName = candidate;
    }
    let normalizedPrinterPort: number | undefined;
    if (printer_port !== undefined) {
      const candidate = normalizeOptionalPort(printer_port, 9100);
      if (candidate === null) {
        return res
          .status(400)
          .json({ error: 'printer_port must be an integer between 1 and 65535' });
      }
      normalizedPrinterPort = candidate;
    }
    let normalizedSortOrder: number | undefined;
    if (sort_order !== undefined) {
      const candidate = normalizeOptionalSortOrder(sort_order, 0);
      if (candidate === null) {
        return res.status(400).json({ error: 'sort_order must be an integer' });
      }
      normalizedSortOrder = candidate;
    }
    let normalizedIsActive: 0 | 1 | undefined;
    if (is_active !== undefined) {
      const candidate = normalizeOptionalActiveFlag(is_active);
      if (candidate === null) {
        return res.status(400).json({ error: 'is_active must be a boolean or 0/1' });
      }
      normalizedIsActive = candidate;
    }

    const fields: Record<string, unknown> = {
      name: normalizedName,
      description: normalizedDescription,
      category_ids:
        normalizedCategoryIds !== undefined ? JSON.stringify(normalizedCategoryIds) : undefined,
      printer_id,
      printer_ip: normalizedPrinterIp,
      printer_port: normalizedPrinterPort,
      printer_name: normalizedPrinterName,
      sort_order: normalizedSortOrder,
      is_active: normalizedIsActive,
    };

    const sets: string[] = [];
    const params: unknown[] = [];
    for (const [key, value] of Object.entries(fields)) {
      if (value !== undefined) {
        sets.push(`${key} = ?`);
        params.push(value);
      }
    }
    sets.push('updated_at = ?');
    params.push(now(), req.params.id);

    const updateStation = db.transaction(() => {
      const reassignedFrom = normalizedCategoryIds
        ? removeCategoriesFromOtherStations(db, normalizedCategoryIds, String(req.params.id))
        : [];
      db.prepare(`UPDATE kitchen_stations SET ${sets.join(', ')} WHERE id = ?`).run(...params);
      const saved = db
        .prepare('SELECT * FROM kitchen_stations WHERE id = ?')
        .get(req.params.id) as {
        name: string;
      };
      recordAudit({
        action: 'kitchen_station.updated',
        entityId: String(req.params.id),
        entityName: saved.name,
        before: station as unknown as Record<string, unknown>,
        after: saved,
      });
      return reassignedFrom;
    });
    const reassignedFrom = updateStation();

    const updated = db.prepare('SELECT * FROM kitchen_stations WHERE id = ?').get(req.params.id);
    res.json({ kitchenStation: updated, reassignedFrom });
  } catch (error: any) {
    res.locals.postHogError = error;
    console.error('[API] Internal error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// PUT /api/kitchen-stations/:id/users — replace the full set of staff logins assigned to this station
router.put(
  '/:id/users',
  requirePermission('kitchen.stations.manage'),
  (req: Request, res: Response) => {
    try {
      const { user_ids } = req.body;
      if (!Array.isArray(user_ids)) {
        return res.status(400).json({ error: 'user_ids must be an array' });
      }
      if (
        user_ids.length > 100 ||
        user_ids.some((id) => typeof id !== 'string' || id.length === 0 || id.length > 128)
      ) {
        return res.status(400).json({ error: 'user_ids must contain at most 100 valid user IDs' });
      }

      const db = getDatabase();
      const station = db
        .prepare('SELECT id, name FROM kitchen_stations WHERE id = ?')
        .get(req.params.id);
      if (!station) {
        return res.status(404).json({ error: 'Kitchen station not found' });
      }

      if (user_ids.length > 0) {
        const placeholders = user_ids.map(() => '?').join(',');
        const found = db
          .prepare(
            `SELECT id FROM users WHERE role = 'chef' AND is_active = 1 AND id IN (${placeholders})`,
          )
          .all(...user_ids) as { id: string }[];
        if (found.length !== user_ids.length) {
          return res
            .status(400)
            .json({ error: 'Kitchen stations can only be assigned to active chef accounts' });
        }
      }

      const previousUserIds = (
        db.prepare('SELECT user_id FROM station_users WHERE station_id = ?').all(req.params.id) as {
          user_id: string;
        }[]
      ).map((row) => row.user_id);
      const applyAssignments = db.transaction((ids: string[]) => {
        const affectedUserIds = [...new Set([...previousUserIds, ...ids])];
        if (affectedUserIds.length > 0) {
          const placeholders = affectedUserIds.map(() => '?').join(',');
          db.prepare(
            `UPDATE users SET station_assignments_configured = 1 WHERE id IN (${placeholders})`,
          ).run(...affectedUserIds);
        }
        db.prepare('DELETE FROM station_users WHERE station_id = ?').run(req.params.id);
        const insert = db.prepare(
          'INSERT INTO station_users (user_id, station_id, created_at) VALUES (?, ?, ?)',
        );
        for (const userId of ids) {
          insert.run(userId, req.params.id, now());
        }
        recordAudit({
          action: 'kitchen_station.assigned',
          entityId: String(req.params.id),
          entityName: (station as { name?: string }).name,
          details: { previous_user_ids: previousUserIds, user_ids: ids },
        });
      });
      applyAssignments(user_ids);

      const users = db
        .prepare(`
      SELECT u.id, u.name, u.role FROM station_users su
      JOIN users u ON u.id = su.user_id
      WHERE su.station_id = ?
    `)
        .all(req.params.id);
      res.json({ users });
    } catch (error: any) {
      res.locals.postHogError = error;
      console.error('[API] Internal error:', error);
      res.status(500).json({ error: 'Internal server error' });
    }
  },
);

router.delete(
  '/:id',
  requirePermission('kitchen.stations.manage'),
  (req: Request, res: Response) => {
    try {
      const db = getDatabase();
      const station = db.prepare('SELECT * FROM kitchen_stations WHERE id = ?').get(req.params.id);
      if (!station) {
        return res.status(404).json({ error: 'Kitchen station not found' });
      }

      const assignedTables = db
        .prepare('SELECT * FROM tables WHERE kitchen_station_id = ?')
        .all(req.params.id);
      if (assignedTables.length > 0) {
        return res.status(400).json({ error: 'Cannot delete station with assigned tables' });
      }

      db.transaction(() => {
        db.prepare('UPDATE kitchen_stations SET is_active = 0, updated_at = ? WHERE id = ?').run(
          now(),
          req.params.id,
        );
        recordAudit({
          action: 'kitchen_station.archived',
          entityId: String(req.params.id),
          entityName: (station as { name: string }).name,
        });
      })();
      res.json({ message: 'Kitchen station deleted' });
    } catch (error: any) {
      res.locals.postHogError = error;
      console.error('[API] Internal error:', error);
      res.status(500).json({ error: 'Internal server error' });
    }
  },
);

export const kitchenStationRoutes = router;
