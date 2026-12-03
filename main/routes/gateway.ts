/** Settings for the online ordering gateway: enrollment, domain checks, disconnect. */
import { Router, type Request, type Response } from 'express';
import expressRateLimit from 'express-rate-limit';
import { requireAnyPermission, requirePermission } from '../services/authorization';
import {
  disconnectGateway,
  enrollGateway,
  gatewayStatus,
  GatewayServiceError,
  updateApiAccess,
  verifyGateway,
} from '../services/gateway/service';

const router = Router();

const limit = expressRateLimit({
  windowMs: 60 * 1000,
  limit: 60,
  standardHeaders: true,
  legacyHeaders: false,
});
const view = [limit, requireAnyPermission('settings.view', 'settings.manage')];
const manage = [limit, requirePermission('settings.manage')];

function handle(work: (req: Request) => Promise<unknown> | unknown) {
  return async (req: Request, res: Response): Promise<void> => {
    try {
      res.json(await work(req));
    } catch (error) {
      if (error instanceof GatewayServiceError) {
        res.status(error.statusCode).json({ error: error.message, code: error.code });
        return;
      }
      res.locals.postHogError = error;
      console.error('[API] Gateway request failed:', (error as Error)?.message);
      res.status(500).json({ error: 'Internal server error' });
    }
  };
}

router.get(
  '/status',
  ...view,
  handle((req) => gatewayStatus(req.query.refresh === '1')),
);

router.post(
  '/enroll',
  ...manage,
  handle((req) =>
    enrollGateway({
      url: req.body?.url,
      domain: req.body?.domain,
      setupCode: req.body?.setup_code,
    }),
  ),
);

router.post(
  '/verify',
  ...manage,
  handle(() => verifyGateway()),
);

router.put(
  '/api-access',
  ...manage,
  handle((req) => {
    updateApiAccess(req.body?.enabled);
    return gatewayStatus(false);
  }),
);

router.delete(
  '/',
  ...manage,
  handle(() => disconnectGateway()),
);

export const gatewayRoutes = router;
