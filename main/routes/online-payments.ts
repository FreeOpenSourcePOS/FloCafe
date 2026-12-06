import { Router } from 'express';
import expressRateLimit from 'express-rate-limit';
import { requirePermission } from '../services/authorization';
import { ChannelOrderError } from '../services/channel-orders';
import {
  deleteManualMethod,
  listManualMethods,
  saveManualMethod,
} from '../services/online-payments/manual';
import {
  onlinePaymentProviders,
  readOnlinePaymentSettings,
  updateOnlinePaymentSettings,
} from '../services/online-payments/settings';

const router = Router();
router.use(
  expressRateLimit({ windowMs: 60_000, limit: 60, standardHeaders: true, legacyHeaders: false }),
  requirePermission('online-payments.manage'),
);
router.get('/', (_req, res) =>
  res.json({ settings: readOnlinePaymentSettings(), providers: onlinePaymentProviders() }),
);
router.put('/', (req, res) => {
  try {
    res.json({ settings: updateOnlinePaymentSettings(req.body ?? {}) });
  } catch (error) {
    const failure = error as { statusCode?: number; message?: string };
    res
      .status(failure.statusCode ?? 500)
      .json({ error: failure.statusCode ? failure.message : 'Internal server error' });
  }
});

const manualFailure = (res: import('express').Response, error: unknown) => {
  if (error instanceof ChannelOrderError)
    return res.status(error.statusCode).json({ error: error.message, code: error.code });
  throw error;
};
router.get('/manual-methods', (_req, res) => res.json({ methods: listManualMethods() }));
router.post('/manual-methods', (req, res) => {
  try {
    res.status(201).json({ method: saveManualMethod(req.body ?? {}) });
  } catch (error) {
    manualFailure(res, error);
  }
});
router.put('/manual-methods/:id', (req, res) => {
  try {
    res.json({ method: saveManualMethod(req.body ?? {}, String(req.params.id)) });
  } catch (error) {
    manualFailure(res, error);
  }
});
router.delete('/manual-methods/:id', (req, res) => {
  try {
    deleteManualMethod(String(req.params.id));
    res.json({ deleted: true });
  } catch (error) {
    manualFailure(res, error);
  }
});
export const onlinePaymentRoutes = router;
