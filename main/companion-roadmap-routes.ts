import type { Express, RequestHandler } from 'express';
import expressRateLimit from 'express-rate-limit';
import { forwardToMainApi } from './main-api-forward';
import { ROADMAP_ID_RE } from './services/roadmap';

/**
 * Roadmap routes of the Server App and the KDS server. The main API checks the session again, so
 * the vote belongs to whoever is signed in on the device.
 */
export function mountRoadmapRoutes(app: Express, requireAuth: RequestHandler): void {
  const limit = expressRateLimit({
    windowMs: 60_000,
    limit: 120,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: 'Too many tries. Wait a moment and try again.', code: 'rate_limited' },
  });

  app.get('/api/roadmap', limit, requireAuth, (req, res) => forwardToMainApi(req, res, '/roadmap'));
  app.put('/api/roadmap/:id/vote', limit, requireAuth, (req, res) => {
    const id = String(req.params.id);
    // Checked here because the ID becomes part of the forwarded path.
    if (!ROADMAP_ID_RE.test(id)) {
      return res
        .status(400)
        .json({ error: 'That request was not valid.', code: 'invalid_request' });
    }
    return forwardToMainApi(req, res, `/roadmap/${id}/vote`);
  });
}
