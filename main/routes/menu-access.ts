import { Router, type Request, type Response } from 'express';
import { requirePermission } from '../services/authorization';
import {
  listMenuAccess,
  MenuAccessError,
  saveRoleMenuAccess,
  saveUserMenuAccess,
} from '../services/menu-access';

const router = Router();
router.use(requirePermission('authorization.manage'));

function handle(work: (id: string, body: Record<string, unknown>) => unknown) {
  return (req: Request, res: Response): void => {
    try {
      const body = req.body && typeof req.body === 'object' ? req.body : {};
      res.json(work(String(req.params.id ?? ''), body as Record<string, unknown>));
    } catch (error) {
      if (error instanceof MenuAccessError) {
        res.status(error.statusCode).json({
          code: error.code,
          error: error.message,
          ...(error.current ? { current: error.current } : {}),
        });
        return;
      }
      res.locals.postHogError = error;
      console.error('[API] Menu access request failed:', error);
      res.status(500).json({ error: 'Internal server error' });
    }
  };
}

router.get('/', handle(listMenuAccess));
router.put('/roles/:id', handle(saveRoleMenuAccess));
router.put('/users/:id', handle(saveUserMenuAccess));

export const menuAccessRoutes = router;
