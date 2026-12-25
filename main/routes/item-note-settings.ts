import { Router, type Request, type Response } from 'express';
import expressRateLimit from 'express-rate-limit';
import { getDatabase } from '../db';
import { requireAnyPermission } from '../services/authorization';
import { readItemNoteSettings } from '../../shared/item-note';

const router = Router();

const itemNoteReadLimit = expressRateLimit({
  windowMs: 60 * 1000,
  limit: 600,
  standardHeaders: true,
  legacyHeaders: false,
});

// Every role that can ring up orders needs this, not only settings.view.
router.get(
  '/',
  itemNoteReadLimit,
  requireAnyPermission('settings.view', 'orders.read', 'orders.create'),
  (_req: Request, res: Response) => {
    try {
      const rows = getDatabase()
        .prepare("SELECT key, value FROM settings WHERE key = 'item_note_mode'")
        .all() as { key: string; value: string }[];
      res.json(readItemNoteSettings(Object.fromEntries(rows.map((r) => [r.key, r.value]))));
    } catch (error) {
      res.locals.postHogError = error;
      console.error('[API] Internal error:', error);
      res.status(500).json({ error: 'Internal server error' });
    }
  },
);

export const itemNoteSettingsRoutes = router;
