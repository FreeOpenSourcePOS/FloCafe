import { Router, type Request, type Response } from 'express';
import expressRateLimit, { ipKeyGenerator } from 'express-rate-limit';
import { AI_IMAGE_ASPECTS, AI_IMAGE_STYLES } from '../../shared/ai-images';
import { getDatabase, withTxn } from '../db';
import { sanitizeLogTail } from '../lib/log-sanitizer';
import { OutboundUrlError } from '../security/outbound-url';
import { getHttpRequestSignal } from '../shutdown';
import { AiError } from '../services/ai-error';
import { createProposal } from '../services/ai-proposals';
import { recordAudit } from '../services/audit-log';
import { requirePermission } from '../services/authorization';
import { CapabilityUnavailableError } from '../services/ai/assignments';
import {
  deleteGeneratedAsset,
  getGeneratedAsset,
  listGeneratedAssets,
  readGeneratedAssetBytes,
} from '../services/ai/image-assets';
import { AiImageError } from '../services/ai/image-providers';
import { estimateImageJob, imageAvailability, runImageJob } from '../services/ai/image-service';
import { toAiStreamError } from './ai-stream';

const router = Router();
const userId = (req: Request) =>
  String((req as Request & { user?: { userId?: string } }).user?.userId || '');
const keyGenerator = (req: Request) => userId(req) || ipKeyGenerator(req.ip || '127.0.0.1');
const limiter = (limit: number) =>
  expressRateLimit({
    windowMs: 60_000,
    limit,
    standardHeaders: true,
    legacyHeaders: false,
    keyGenerator,
  });
const readLimit = limiter(60);
// Every image card loads its record and file, and a reopened conversation can hold dozens.
const viewLimit = limiter(300);
// Generating costs money, so it is limited well below the other AI routes.
const generateLimit = limiter(6);
const access = [requirePermission('ai.use'), requirePermission('catalog.manage')];

function fail(res: Response, error: unknown): void {
  if (error instanceof AiImageError || error instanceof CapabilityUnavailableError) {
    res.status(error.statusCode).json({
      error: sanitizeLogTail(error.message),
      code: error.code,
      retryable: false,
      ...(error instanceof CapabilityUnavailableError ? { reason: error.reason } : {}),
    });
    return;
  }
  if (error instanceof AiError || error instanceof OutboundUrlError) {
    const mapped = toAiStreamError(error);
    res
      .status(mapped.status)
      .json({ error: mapped.message, code: mapped.code, retryable: mapped.retryable });
    return;
  }
  res.locals.postHogError = error;
  res.status(500).json({ error: 'Internal server error', code: 'internal', retryable: false });
}

const idParam = (req: Request) => {
  const id = String(req.params.id || '').trim();
  if (!id || id.length > 64) throw new AiImageError(400, 'invalid_request', 'Invalid image id');
  return id;
};

const audit = (id: string, change: string) =>
  withTxn(() =>
    recordAudit({
      action: 'settings.updated',
      entityId: id,
      entityName: 'ai_images',
      details: { area: 'ai_images', change },
    }),
  );

router.get('/options', ...access, readLimit, (_req, res) => {
  res.json({ ...imageAvailability(), styles: AI_IMAGE_STYLES, allAspects: AI_IMAGE_ASPECTS });
});

router.post('/estimate', ...access, readLimit, (req, res) => {
  try {
    res.json({ estimate: estimateImageJob(req.body ?? {}) });
  } catch (error) {
    fail(res, error);
  }
});

router.post('/generate', ...access, generateLimit, async (req, res) => {
  const abort = new AbortController();
  const onClose = () => {
    if (!res.writableEnded) abort.abort();
  };
  res.on('close', onClose);
  try {
    // The person has seen the estimate and pressed the button; a bare call never spends money.
    if (req.body?.confirmed !== true) {
      throw new AiImageError(400, 'confirmation_required', 'Confirm the estimated cost first');
    }
    const shutdown = getHttpRequestSignal(req);
    const result = await runImageJob(
      userId(req),
      req.body,
      shutdown ? AbortSignal.any([abort.signal, shutdown]) : abort.signal,
    );
    audit(result.assets[0]?.id ?? 'none', `${result.assets.length} image(s) saved`);
    res.status(201).json(result);
  } catch (error) {
    fail(res, error);
  } finally {
    res.off('close', onClose);
  }
});

router.get('/', ...access, readLimit, (req, res) => {
  const limit = Number(req.query.limit);
  const offset = Number(req.query.offset);
  res.json({
    assets: listGeneratedAssets(
      Number.isFinite(limit) ? limit : 30,
      Number.isFinite(offset) ? offset : 0,
    ),
  });
});

router.get('/:id/file', ...access, viewLimit, (req, res) => {
  try {
    const stored = readGeneratedAssetBytes(idParam(req));
    if (!stored) throw new AiImageError(404, 'invalid_request', 'Image not found');
    res.setHeader('Content-Type', stored.mimeType);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'private, no-store');
    if (req.query.download === '1') {
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="flo-image.${stored.mimeType.slice(6).replace('jpeg', 'jpg')}"`,
      );
    }
    res.send(stored.data);
  } catch (error) {
    fail(res, error);
  }
});

/**
 * Turns a generated image into a reviewable product-image proposal. The renderer sends the
 * downscaled picture; the current image and version are read here so the proposal's conflict
 * check matches what is stored. Nothing is written to the product until the proposal is applied.
 */
router.post('/:id/attach', ...access, readLimit, (req, res) => {
  try {
    const asset = getGeneratedAsset(idParam(req));
    if (!asset) throw new AiImageError(404, 'invalid_request', 'Image not found');
    const productId = typeof req.body?.productId === 'string' ? req.body.productId.trim() : '';
    const image = req.body?.image;
    if (!productId || productId.length > 128 || typeof image !== 'string') {
      throw new AiImageError(400, 'invalid_request', 'Choose a product and an image');
    }
    const product = getDatabase()
      .prepare('SELECT image_url, updated_at FROM products WHERE id = ? AND deleted_at IS NULL')
      .get(productId) as { image_url: string | null; updated_at: string | null } | undefined;
    if (!product) throw new AiImageError(404, 'invalid_request', 'Product not found');
    const proposalId = createProposal(userId(req), {
      modelId: asset.model,
      changes: [
        {
          tool: 'images.propose',
          entityType: 'product',
          entityId: productId,
          field: 'image_url',
          before: product.image_url ?? null,
          after: image,
          expectedUpdatedAt: product.updated_at,
        },
      ],
    });
    res.status(201).json({ proposalId });
  } catch (error) {
    fail(res, error);
  }
});

router.get('/:id', ...access, viewLimit, (req, res) => {
  try {
    const asset = getGeneratedAsset(idParam(req));
    if (!asset) throw new AiImageError(404, 'invalid_request', 'Image not found');
    res.json({ asset });
  } catch (error) {
    fail(res, error);
  }
});

router.delete('/:id', ...access, readLimit, (req, res) => {
  try {
    const id = idParam(req);
    if (!deleteGeneratedAsset(id))
      throw new AiImageError(404, 'invalid_request', 'Image not found');
    audit(id, 'image deleted');
    res.json({ ok: true });
  } catch (error) {
    fail(res, error);
  }
});

export const aiImageRoutes = router;
