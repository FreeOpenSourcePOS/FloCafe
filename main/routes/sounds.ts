import { Router, type Request, type Response } from 'express';
import expressRateLimit from 'express-rate-limit';
import { requirePermission } from '../services/authorization';
import {
  SoundError,
  audibleAlerts,
  createSound,
  deleteSound,
  getSoundConfig,
  getSoundData,
  listSounds,
  readAlertFeed,
  saveSoundConfig,
  updateSound,
} from '../services/sounds';

const router = Router();

const uploadRateLimit = expressRateLimit({
  windowMs: 60 * 1000,
  limit: 60,
  standardHeaders: true,
  legacyHeaders: false,
});
// Terminals poll the feed every few seconds and share one address behind a proxy.
const readRateLimit = expressRateLimit({
  windowMs: 60 * 1000,
  limit: 1200,
  standardHeaders: true,
  legacyHeaders: false,
});

function userId(req: Request): string {
  return String((req as Request & { user?: { userId?: string } }).user?.userId || '');
}

function sendError(res: Response, error: unknown): void {
  if (error instanceof SoundError) {
    res.status(error.statusCode).json({ error: error.message, code: error.code, ...error.details });
    return;
  }
  res.locals.postHogError = error;
  console.error('[API] Sound request failed:', error);
  res.status(500).json({ error: 'Internal server error' });
}

// The read handlers are shared with the kitchen display server, which mounts its
// own authentication in front of them.
export function handleSoundLibrary(req: Request, res: Response): void {
  try {
    res.json({
      config: getSoundConfig(),
      sounds: listSounds(),
      audible: audibleAlerts(userId(req)),
    });
  } catch (error) {
    sendError(res, error);
  }
}

export function handleSoundData(req: Request, res: Response): void {
  try {
    const sound = getSoundData(String(req.params.id));
    const etag = `"${sound.sha256}"`;
    res.setHeader('ETag', etag);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'private, no-cache');
    if (req.headers['if-none-match'] === etag) {
      res.status(304).end();
      return;
    }
    res.setHeader('Content-Type', sound.mimeType);
    res.end(sound.data);
  } catch (error) {
    sendError(res, error);
  }
}

router.get('/', readRateLimit, requirePermission('settings.view'), handleSoundLibrary);

router.get('/alerts', readRateLimit, requirePermission('settings.view'), (req, res) => {
  try {
    const raw = req.query.after;
    const after = raw === undefined || raw === '' ? null : Number(raw);
    if (after !== null && (!Number.isSafeInteger(after) || after < 0)) {
      res.status(400).json({ error: 'after must be a non-negative integer' });
      return;
    }
    res.json(readAlertFeed(userId(req), after));
  } catch (error) {
    sendError(res, error);
  }
});

router.get('/:id/data', readRateLimit, requirePermission('settings.view'), handleSoundData);

router.put('/config', uploadRateLimit, requirePermission('settings.manage'), (req, res) => {
  try {
    res.json({ config: saveSoundConfig(req.body?.config) });
  } catch (error) {
    sendError(res, error);
  }
});

router.post('/', uploadRateLimit, requirePermission('settings.manage'), (req, res) => {
  try {
    res.status(201).json({ sound: createSound(req.body ?? {}, userId(req) || null) });
  } catch (error) {
    sendError(res, error);
  }
});

router.put('/:id', uploadRateLimit, requirePermission('settings.manage'), (req, res) => {
  try {
    res.json({ sound: updateSound(String(req.params.id), req.body ?? {}) });
  } catch (error) {
    sendError(res, error);
  }
});

router.delete('/:id', uploadRateLimit, requirePermission('settings.manage'), (req, res) => {
  try {
    res.json(deleteSound(String(req.params.id), req.query.confirm === '1'));
  } catch (error) {
    sendError(res, error);
  }
});

export const soundRoutes = router;
