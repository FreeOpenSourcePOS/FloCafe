/** Returns KDS access URLs (mDNS and local IP) for POS QR code generation. */
import { Router, Request, Response } from 'express';
import QRCode from 'qrcode';
import { getLocalIP, getAllLocalIPs } from '../server-state';
import { getKdsPort } from '../kds-server';
import { authRateLimit, requireKdsEnabled } from '../middleware/security';
import { isKdsEnabled } from '../db';
import { asyncHandler } from '../middleware/async-handler';

const router = Router();

router.use(requireKdsEnabled);

router.get(
  '/',
  asyncHandler(async (_req: Request, res: Response) => {
    try {
      const kdsPort = getKdsPort();
      const ip = getLocalIP();
      const allIps = getAllLocalIPs();

      const mdnsUrl = `http://flo.local:${kdsPort}`;
      const ipUrl = `http://${ip}:${kdsPort}`;
      const qrUrl = ipUrl;

      const ipsData = await Promise.all(
        allIps.map(async (localIp) => {
          const url = `http://${localIp}:${kdsPort}`;
          try {
            const qr_data = await QRCode.toDataURL(url, { errorCorrectionLevel: 'M', width: 256 });
            return { ip: localIp, url, qr_data };
          } catch {
            return { ip: localIp, url, qr_data: null };
          }
        }),
      );

      const primaryIpData = ipsData.find((entry) => entry.ip === ip);
      const qrDataUrl = primaryIpData?.qr_data ?? null;

      res.json({
        mdns_url: mdnsUrl,
        ip_url: ipUrl,
        qr_url: qrUrl,
        qr_data_url: qrDataUrl,
        ips_data: ipsData,
      });
    } catch (error: any) {
      res.locals.postHogError = error;
      console.error('[API] Internal error:', error);
      res.status(500).json({ error: 'Internal server error' });
    }
  }),
);

export const kdsInfoRoutes = router;

// Mounted under /api/auth: public, so a disabled KDS is reported before sign-in.
export const kdsStatusRoutes = Router();

kdsStatusRoutes.get('/', authRateLimit({ max: 600 }), (_req: Request, res: Response) => {
  try {
    res.json({ enabled: isKdsEnabled() });
  } catch (error: unknown) {
    res.locals.postHogError = error;
    console.error('[API] Internal error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});
