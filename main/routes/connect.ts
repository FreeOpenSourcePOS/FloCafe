/** FloConnect settings: on/off, server URL, pairing a phone, and the paired phones. */
import { Router, type Request, type Response } from 'express';
import expressRateLimit from 'express-rate-limit';
import QRCode from 'qrcode';
import type { ConnectStatus } from '../../shared/connect-protocol';
import { hasPermission, requireAnyPermission, requirePermission } from '../services/authorization';
import {
  connectStatus,
  decideConnectPairing,
  listConnectDevices,
  openConnectPairing,
  renameConnectDevice,
  revokeConnectDevice,
  setConnectEnabledFlag,
  setConnectServer,
  toConnectError,
} from '../services/connect/service';

const router = Router();

const limit = expressRateLimit({
  windowMs: 60 * 1000,
  limit: 120,
  standardHeaders: true,
  legacyHeaders: false,
});
const view = [limit, requireAnyPermission('cloud.manage', 'mobile-access.manage')];
const settingsOwner = [limit, requirePermission('cloud.manage'), requireOwner];
const pairing = [limit, requirePermission('mobile-access.manage')];

type Authed = Request & { user?: { userId?: string; role?: string } };

function requireOwner(req: Request, res: Response, next: () => void) {
  if ((req as Authed).user?.role !== 'owner') {
    res.status(403).json({ error: 'Only the store owner can change FloConnect settings' });
    return;
  }
  next();
}

function handle(work: (req: Request) => Promise<unknown> | unknown) {
  return async (req: Request, res: Response): Promise<void> => {
    try {
      res.json(await work(req));
    } catch (error) {
      const known = toConnectError(error);
      if (known) {
        res.status(known.statusCode).json({ error: known.message, code: known.code });
        return;
      }
      res.locals.postHogError = error;
      console.error('[API] FloConnect request failed:', (error as Error)?.message);
      res.status(500).json({ error: 'Internal server error' });
    }
  };
}

/** The pairing secret goes only to staff allowed to pair phones. */
async function present(
  req: Request,
  status: ConnectStatus = connectStatus(),
): Promise<ConnectStatus> {
  const userId = String((req as Authed).user?.userId ?? '');
  if (!userId || !hasPermission(userId, 'mobile-access.manage')) {
    return { ...status, pairing: null, attempt: null };
  }
  if (!status.pairing) return status;
  const qr_data_url = await QRCode.toDataURL(status.pairing.qr, {
    errorCorrectionLevel: 'M',
    width: 256,
  });
  return { ...status, pairing: { ...status.pairing, qr_data_url } };
}

router.get(
  '/status',
  ...view,
  handle((req) => present(req)),
);

router.put(
  '/enabled',
  ...settingsOwner,
  handle(async (req) => present(req, await setConnectEnabledFlag(req.body?.enabled))),
);

router.put(
  '/server',
  ...settingsOwner,
  handle(async (req) => present(req, await setConnectServer(req.body?.url))),
);

/** Shows a new code and QR; `revoke_all` first removes every paired phone. */
router.post(
  '/pairing',
  ...pairing,
  handle(async (req) => {
    await openConnectPairing(req.body?.revoke_all);
    return present(req);
  }),
);

router.post(
  '/pairing/decision',
  ...pairing,
  handle(async (req) =>
    present(req, await decideConnectPairing(req.body?.attempt_id, req.body?.approve)),
  ),
);

router.get(
  '/devices',
  ...pairing,
  handle(async () => ({ devices: await listConnectDevices() })),
);

router.put(
  '/devices/:deviceId/name',
  ...pairing,
  handle(async (req) => ({
    devices: await renameConnectDevice(req.params.deviceId, req.body?.name),
  })),
);

router.delete(
  '/devices/:deviceId',
  ...pairing,
  handle((req) => revokeConnectDevice({ deviceId: req.params.deviceId })),
);

router.delete(
  '/devices',
  ...pairing,
  handle(() => revokeConnectDevice({ all: true })),
);

export const connectRoutes = router;
