/**
 * Empties the menu after a setup mistake. Only possible while nothing has been
 * sold; records with stock history are archived because ledgers are never touched.
 */
import type Database from 'better-sqlite3';
import type { BulkRemovalResult, RemovalImpact } from '../../../shared/removal';
import { getDatabase } from '../../db';
import { recordAudit } from '../audit-log';
import { RemovalError, countRows, performBulkRemoval } from './engine';

export type CatalogClearImpact = {
  allowed: boolean;
  blockers: RemovalImpact['blockers'];
  products: number;
  categories: number;
  addon_groups: number;
};

export function assessCatalogClear(db: Database.Database = getDatabase()): CatalogClearImpact {
  const sales = countRows(db, 'SELECT COUNT(*) AS n FROM order_items');
  const held = countRows(db, 'SELECT COUNT(*) AS n FROM held_orders');
  const blockers: RemovalImpact['blockers'] = [];
  if (sales > 0) {
    blockers.push({ key: 'sales_exist', count: sales, actions: ['delete'], resolutions: [] });
  }
  if (held > 0) {
    blockers.push({ key: 'held_orders', count: held, actions: ['delete'], resolutions: [] });
  }
  return {
    allowed: blockers.length === 0,
    blockers,
    products: countRows(db, 'SELECT COUNT(*) AS n FROM products'),
    categories: countRows(db, 'SELECT COUNT(*) AS n FROM categories'),
    addon_groups: countRows(db, 'SELECT COUNT(*) AS n FROM addon_groups'),
  };
}

function ids(db: Database.Database, sql: string): string[] {
  return (db.prepare(sql).all() as { id: string }[]).map((row) => row.id);
}

function tally(results: BulkRemovalResult[]) {
  return results.reduce(
    (counts, result) => {
      counts[result.outcome] = (counts[result.outcome] ?? 0) + 1;
      return counts;
    },
    {} as Partial<Record<BulkRemovalResult['outcome'], number>>,
  );
}

export function clearCatalog(actorId: string, db: Database.Database = getDatabase()) {
  // One outer transaction: the menu is either cleared or left as it was.
  return db
    .transaction(() => {
      if (!assessCatalogClear(db).allowed) {
        throw new RemovalError(
          'removal_blocked',
          'The menu cannot be cleared once the store has orders or held carts',
          409,
        );
      }
      const request = {
        action: 'auto' as const,
        resolve: ['unlink' as const, 'archive_products' as const],
        reason: 'catalog cleared',
      };
      const products = performBulkRemoval(
        'product',
        ids(db, 'SELECT id FROM products'),
        request,
        actorId,
        db,
      );
      const addonGroups = performBulkRemoval(
        'addon_group',
        ids(db, 'SELECT id FROM addon_groups'),
        request,
        actorId,
        db,
      );
      // Children first, so a parent is free by the time it is reached.
      const categories = performBulkRemoval(
        'category',
        ids(
          db,
          `WITH RECURSIVE tree(id, depth) AS (
             SELECT id, 0 FROM categories WHERE parent_id IS NULL OR parent_id = ''
             UNION ALL
             SELECT c.id, tree.depth + 1 FROM categories c JOIN tree ON c.parent_id = tree.id
             WHERE tree.depth < 20
           )
           SELECT c.id AS id FROM categories c LEFT JOIN tree ON tree.id = c.id
           ORDER BY COALESCE(tree.depth, 0) DESC`,
        ),
        request,
        actorId,
        db,
      );
      const summary = {
        products: tally(products),
        addon_groups: tally(addonGroups),
        categories: tally(categories),
      };
      recordAudit({ action: 'catalog.cleared', details: summary, db });
      return summary;
    })
    .immediate();
}
