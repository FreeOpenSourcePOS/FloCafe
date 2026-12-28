import { Router, Request, Response } from 'express';
import { attachEffectiveAddons, getDatabase, parseItemJson, parseRowJson, withTxn } from '../db';
import { requirePermission } from '../services/authorization';
import { notifyKdsUpdate } from '../services/kds';
import { transferItems } from '../services/transfer-items';

const router = Router();

function orderWithItems(db: ReturnType<typeof getDatabase>, orderId: number) {
  const order = parseRowJson(db.prepare('SELECT * FROM orders WHERE id = ?').get(orderId));
  const items = db
    .prepare('SELECT * FROM order_items WHERE order_id = ? ORDER BY id')
    .all(orderId)
    .map(parseItemJson) as { id: number }[];
  return { ...order, items: attachEffectiveAddons(db, items) };
}

router.post(
  '/:id/transfer-items',
  requirePermission('tables.orders.move'),
  (req: Request, res: Response) => {
    try {
      const db = getDatabase();
      const { target_table_id, order_id, items } = req.body || {};
      const response = withTxn(() => {
        const result = transferItems(db, {
          sourceTableId: String(req.params.id),
          targetTableId: target_table_id,
          orderId: order_id,
          items,
          actorUserId: String((req as Request & { user?: { userId?: string } }).user?.userId),
        });
        return {
          sourceOrder: orderWithItems(db, result.sourceOrderId),
          targetOrder: orderWithItems(db, result.targetOrderId),
          sourceOrderClosed: result.emptied,
        };
      });
      notifyKdsUpdate();
      res.json(response);
    } catch (caught) {
      const error = caught as Error & { statusCode?: number; code?: string };
      res.locals.postHogError = error;
      const statusCode = error.statusCode || 500;
      if (statusCode >= 500) console.error('[API] Item transfer failed:', error);
      res.status(statusCode).json({
        error: statusCode >= 500 ? 'Item transfer failed' : error.message,
        ...(statusCode < 500 && error.code ? { code: error.code } : {}),
      });
    }
  },
);

export const transferItemRoutes = router;
