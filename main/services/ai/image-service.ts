import { containsUnsupportedClaim } from '../../../shared/ai';
import {
  AI_IMAGE_MAX_COUNT,
  AI_IMAGE_ASPECTS,
  AI_IMAGE_OPERATIONS,
  AI_IMAGE_PROMPT_MAX_CHARS,
  AI_IMAGE_SOURCE_MAX_BYTES,
  AI_IMAGE_STYLES,
  type AiGeneratedAssetView,
  type AiImageAspect,
  type AiImageEstimate,
  type AiImageOperation,
  type AiImageStyle,
} from '../../../shared/ai-images';
import { getDatabase } from '../../db';
import { isDemoMode } from '../../demo/runtime';
import { tagAiProvider } from './errors';
import { retryBeforeWork } from './resilient-chat';
import { AiError } from '../ai-error';
import {
  CapabilityUnavailableError,
  resolveAiCapability,
  type ResolvedAiModel,
} from './assignments';
import {
  assertNetworkAllowed,
  releaseBudgetReservation,
  reserveMonthlyBudget,
  setting,
  withBudgetLock,
} from './chat-support';
import { assertAiProviderConsent, transportFor } from './chat-target';
import {
  findModelPrice,
  recordUsage,
  releaseCredits,
  reserveCreditsBudget,
  usageErrorCode,
} from './usage';
import { estimateImageCreditsMicro } from './credits/service';
import { currentMonthStartUtcSql } from './chat-support';
import { getGeneratedAsset, readGeneratedAssetBytes, saveGeneratedAssets } from './image-assets';
import {
  AiImageError,
  assertImageRequestSupported,
  imageSupportFor,
  runImageRequest,
  sniffImageMime,
  type ImageSource,
} from './image-providers';
import { getStoredAiModel } from './models';
import { productFacts } from './proposals/product';

export type ImageJobInput = {
  operation?: unknown;
  prompt?: unknown;
  count?: unknown;
  aspect?: unknown;
  style?: unknown;
  /** Product whose photo is the source of an edit, or whose facts the prompt is checked against. */
  productId?: unknown;
  assetId?: unknown;
  /** A data URI of an uploaded photo. */
  sourceImage?: unknown;
  /** The person accepts that a budget cannot limit a job whose price is unknown. */
  acknowledgeUnknownCost?: unknown;
};

type CleanJob = {
  operation: AiImageOperation;
  prompt: string;
  count: number;
  aspect: AiImageAspect | null;
  style: AiImageStyle | null;
  productId: string | null;
  assetId: string | null;
  sourceImage: string | null;
};

const STYLE_PREFIX: Record<AiImageStyle, string> = {
  product: 'A clean, appetising product photo for a menu. ',
  poster: 'A bold promotional poster. ',
  banner: 'A wide banner graphic for a café. ',
  social: 'A friendly social media post graphic. ',
  artwork: 'Decorative artwork for a menu category. ',
};
const EDIT_DEFAULT: Partial<Record<AiImageOperation, string>> = {
  remove_background:
    'Remove the background and keep only the main subject on a transparent background.',
};

const oneOf = <T extends string>(list: readonly T[], value: unknown, label: string): T => {
  if (typeof value !== 'string' || !list.includes(value as T)) {
    throw new AiImageError(400, 'invalid_request', `Choose a valid ${label}`);
  }
  return value as T;
};

export function cleanImageJob(input: ImageJobInput): CleanJob {
  const operation =
    input.operation === undefined
      ? 'generate'
      : oneOf(AI_IMAGE_OPERATIONS, input.operation, 'operation');
  const rawPrompt = typeof input.prompt === 'string' ? input.prompt.trim() : '';
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(rawPrompt)) {
    throw new AiImageError(400, 'invalid_request', 'The prompt contains unsupported characters');
  }
  const prompt = rawPrompt || EDIT_DEFAULT[operation] || '';
  if (!prompt) throw new AiImageError(400, 'invalid_request', 'Describe the image you want');
  if (prompt.length > AI_IMAGE_PROMPT_MAX_CHARS) {
    throw new AiImageError(
      400,
      'invalid_request',
      `The prompt must be at most ${AI_IMAGE_PROMPT_MAX_CHARS} characters`,
    );
  }
  const count = input.count === undefined ? 1 : Number(input.count);
  if (!Number.isInteger(count) || count < 1 || count > AI_IMAGE_MAX_COUNT) {
    throw new AiImageError(400, 'invalid_request', `Choose 1 to ${AI_IMAGE_MAX_COUNT} images`);
  }
  const text = (value: unknown, label: string) => {
    if (value === undefined || value === null || value === '') return null;
    if (typeof value !== 'string' || value.length > 128) {
      throw new AiImageError(400, 'invalid_request', `Invalid ${label}`);
    }
    return value;
  };
  const sourceImage =
    input.sourceImage === undefined || input.sourceImage === null ? null : input.sourceImage;
  if (sourceImage !== null && typeof sourceImage !== 'string') {
    throw new AiImageError(400, 'invalid_request', 'Invalid source image');
  }
  const job: CleanJob = {
    operation,
    prompt,
    count,
    aspect:
      input.aspect === undefined || input.aspect === null
        ? null
        : oneOf(AI_IMAGE_ASPECTS, input.aspect, 'aspect ratio'),
    style:
      input.style === undefined || input.style === null
        ? null
        : oneOf(AI_IMAGE_STYLES, input.style, 'style'),
    productId: text(input.productId, 'product'),
    assetId: text(input.assetId, 'image'),
    sourceImage,
  };
  const sources = [job.assetId, job.sourceImage].filter(Boolean).length;
  if (sources > 1 || (operation !== 'generate' && sources + (job.productId ? 1 : 0) === 0)) {
    throw new AiImageError(400, 'invalid_request', 'Choose one source photo to change');
  }
  if (operation === 'generate' && (job.assetId || job.sourceImage)) {
    throw new AiImageError(400, 'invalid_request', 'A new image does not take a source photo');
  }
  return job;
}

function imageTarget(): ResolvedAiModel {
  const target = resolveAiCapability('image_generation');
  const status = getStoredAiModel(target.provider.id, target.model)?.capabilities.image_generation;
  if (status === 'unsupported') {
    throw new CapabilityUnavailableError('image_generation', 'unsupported_model');
  }
  if (!imageSupportFor(target.provider)) {
    throw new CapabilityUnavailableError('image_generation', 'unsupported_provider');
  }
  return target;
}

export type ImageAvailability =
  | {
      available: true;
      provider: string;
      model: string;
      operations: AiImageOperation[];
      aspects: AiImageAspect[];
    }
  | { available: false; reason: string };

/** Whether `image_generation` can run, and the reason when it cannot; never throws. */
export function imageAvailability(): ImageAvailability {
  try {
    const target = imageTarget();
    const support = imageSupportFor(target.provider)!;
    return {
      available: true,
      provider: target.provider.name,
      model: target.model,
      operations: support.operations,
      aspects: support.aspects,
    };
  } catch (error) {
    if (error instanceof CapabilityUnavailableError) {
      return { available: false, reason: error.reason };
    }
    throw error;
  }
}

function priceFor(target: ResolvedAiModel, count: number) {
  if (isDemoMode() || target.provider.kind === 'mock') return 0;
  const price =
    findModelPrice(target.provider.kind, target.model)?.imagePrice ??
    getStoredAiModel(target.provider.id, target.model)?.imagePrice;
  return typeof price === 'number' && price > 0 ? Math.round(price * 1e6 * count) : null;
}

/** What the person is shown before anything is sent: an estimate, or an honest unknown. */
export function estimateImageJob(input: ImageJobInput): AiImageEstimate {
  const job = cleanImageJob(input);
  const target = imageTarget();
  assertImageRequestSupported(target.provider, job.operation, job.aspect);
  const support = imageSupportFor(target.provider)!;
  if (target.provider.kind === 'flo-credits') {
    return {
      label: 'estimated',
      provider: target.provider.name,
      model: target.model,
      count: job.count,
      costMicros: 0,
      basis: 'credits',
      creditsMicro: estimateImageCreditsMicro(target.model, job.count),
      operations: support.operations,
      aspects: support.aspects,
    };
  }
  const costMicros = priceFor(target, job.count);
  return {
    label: 'estimated',
    provider: target.provider.name,
    model: target.model,
    count: job.count,
    costMicros,
    basis: costMicros === null ? 'unknown' : 'per_image',
    operations: support.operations,
    aspects: support.aspects,
  };
}

function parseDataUri(value: string): ImageSource {
  const match = /^data:image\/(?:png|jpe?g|webp);base64,([A-Za-z0-9+/=\s]+)$/.exec(value);
  const data = match ? Buffer.from(match[1], 'base64') : null;
  const mimeType = data ? sniffImageMime(data) : null;
  if (!data || !mimeType)
    throw new AiImageError(400, 'invalid_request', 'Use a PNG, JPEG or WebP photo');
  if (data.length > AI_IMAGE_SOURCE_MAX_BYTES) {
    throw new AiImageError(400, 'invalid_request', 'The source photo is too large');
  }
  return { mimeType, data };
}

function loadProduct(productId: string) {
  const row = getDatabase()
    .prepare(
      'SELECT id, name, description, image_url, dietary_tags, tags FROM products WHERE id = ? AND deleted_at IS NULL',
    )
    .get(productId) as
    | {
        id: string;
        name: string;
        description: string | null;
        image_url: string | null;
        dietary_tags: string | null;
        tags: string | null;
      }
    | undefined;
  if (!row) throw new AiImageError(404, 'invalid_request', 'Product not found');
  return row;
}

function resolveSource(job: CleanJob): ImageSource | null {
  if (job.operation === 'generate') return null;
  if (job.assetId) {
    const stored = readGeneratedAssetBytes(job.assetId);
    if (!stored) throw new AiImageError(404, 'invalid_request', 'Generated image not found');
    return stored;
  }
  if (job.sourceImage) return parseDataUri(job.sourceImage);
  const image = loadProduct(job.productId!).image_url;
  if (!image) throw new AiImageError(400, 'invalid_request', 'This product has no photo to change');
  return parseDataUri(image);
}

/** The words that end up on the picture are marketing text, so they get the same claim check. */
function assertPromptClaims(job: CleanJob): void {
  const facts = job.productId ? productFacts(loadProduct(job.productId)) : [];
  if (containsUnsupportedClaim(job.prompt, facts)) {
    throw new AiImageError(
      400,
      'claim_unsupported',
      'The prompt makes a dietary, allergen or nutrition claim that the product record does not support',
    );
  }
}

/** Everything a confirmation card shows, built from live data; throws what a run would throw. */
export function previewImageJob(input: ImageJobInput) {
  const job = cleanImageJob(input);
  const estimate = estimateImageJob(input);
  assertPromptClaims(job);
  if (job.operation !== 'generate') resolveSource(job);
  else if (job.productId) loadProduct(job.productId);
  if (job.assetId && !getGeneratedAsset(job.assetId)) {
    throw new AiImageError(404, 'invalid_request', 'Generated image not found');
  }
  return {
    job,
    estimate,
    productName: job.productId ? loadProduct(job.productId).name : null,
  };
}

export type ImageJobResult = {
  assets: AiGeneratedAssetView[];
  estimate: AiImageEstimate;
  usage: {
    imageCount: number;
    reportedCostMicros: number | null;
    costMicros: number;
    /** Micro-credits the gateway charged; present for Flo Credits only. */
    creditsChargedMicro?: number;
  };
  /** Why fewer images than requested were made; the ones made are saved and recorded. */
  incomplete: string | null;
};

/**
 * Runs one image job on the `image_generation` assignment only. The caller has already confirmed
 * the estimate with a person; this checks consent, Offline mode, support and budget, then saves
 * the output as generated assets. Nothing is attached to a product here.
 */
export async function runImageJob(
  actorId: string,
  input: ImageJobInput,
  signal: AbortSignal,
): Promise<ImageJobResult> {
  const job = cleanImageJob(input);
  const target = imageTarget();
  assertImageRequestSupported(target.provider, job.operation, job.aspect);
  const demo = isDemoMode() || target.provider.kind === 'mock';
  if (!demo) {
    assertNetworkAllowed(transportFor(target.provider.kind));
    assertAiProviderConsent(target.provider);
  }
  const source = resolveSource(job);
  assertPromptClaims(job);
  const estimate = estimateImageJob(input);
  const prompt = `${job.style ? STYLE_PREFIX[job.style] : ''}${job.prompt}`;

  const requestCap = Math.max(0, Number(setting('ai_request_budget_micros', '0')) || 0);
  const monthlyCap = Math.max(0, Number(setting('ai_monthly_budget_micros', '0')) || 0);
  if (requestCap > 0 && estimate.costMicros !== null && estimate.costMicros > requestCap) {
    throw new AiError(400, 'The estimated cost is above the per-request budget');
  }
  if (estimate.costMicros === null && (requestCap > 0 || monthlyCap > 0) && !demo) {
    if (input.acknowledgeUnknownCost !== true) {
      throw new AiImageError(
        400,
        'unknown_cost_unacknowledged',
        'This model has no published price, so the AI budget cannot limit it. Acknowledge the unknown cost to continue',
      );
    }
  }
  const credits = target.provider.kind === 'flo-credits';
  // Credits are held to the credits budget by an atomic check and hold; the dollar budget does not apply.
  const creditsHeld = credits
    ? await withBudgetLock('__store_budget__', () =>
        reserveCreditsBudget(currentMonthStartUtcSql(), estimate.creditsMicro ?? 0),
      )
    : 0;
  const reserved = credits
    ? 0
    : await withBudgetLock('__store_budget__', () =>
        reserveMonthlyBudget(monthlyCap, requestCap, estimate.costMicros),
      );
  let result: Awaited<ReturnType<typeof runImageRequest>> | null = null;
  const startedAt = Date.now();
  try {
    result = await retryBeforeWork(
      () =>
        runImageRequest(target.provider, {
          operation: job.operation,
          prompt,
          model: target.model,
          count: job.count,
          aspect: job.aspect,
          source,
          signal,
        }),
      signal,
    );
  } catch (error) {
    tagAiProvider(error, target.provider.name);
    recordImageFailure(actorId, target, startedAt, error);
    throw error;
  } finally {
    if (!result) {
      await withBudgetLock('__store_budget__', () => {
        releaseBudgetReservation(reserved);
        releaseCredits(creditsHeld);
      });
    }
  }
  const ready = result;
  const reported = ready.usage.costMicros;
  const made = ready.images.length;
  // Only a price the provider reported or the catalogue published is recorded, never a guess.
  const costMicros =
    reported ??
    (estimate.costMicros === null ? 0 : Math.round((estimate.costMicros / job.count) * made));
  return withBudgetLock('__store_budget__', () => {
    let usageId: string | null = null;
    const tokens = ready.usage.inputTokens + ready.usage.outputTokens > 0;
    try {
      usageId = recordUsage({
        userId: actorId,
        provider: target.provider.kind,
        model: target.model,
        capability: 'image_generation',
        inputTokens: tokens ? ready.usage.inputTokens : null,
        outputTokens: tokens ? ready.usage.outputTokens : null,
        imageCount: made,
        reportedCostMicros: reported,
        ...(estimate.costMicros === null
          ? {}
          : { estimatedCostMicros: Math.round((estimate.costMicros / job.count) * made) }),
        durationMs: Date.now() - startedAt,
        ...(credits
          ? {
              source: 'credits' as const,
              creditsChargedMicro: ready.usage.creditsChargedMicro ?? 0,
            }
          : {}),
      });
    } catch (error) {
      // The images were paid for; keep them even when the usage row cannot be written.
      usageId = null;
      console.error(
        'Failed to record image usage:',
        error instanceof Error ? error.message : error,
      );
    }
    try {
      const assets = saveGeneratedAssets(
        ready.images.map((image) => ({
          userId: actorId,
          operation: job.operation,
          prompt: job.prompt,
          providerKind: target.provider.kind,
          model: target.model,
          mimeType: image.mimeType,
          data: image.data,
          aspect: job.aspect,
          sourceAssetId: job.assetId,
          sourceProductId: job.productId,
          revisedPrompt: ready.revisedPrompt,
          estimatedCostMicros:
            estimate.costMicros === null ? null : Math.round(estimate.costMicros / job.count),
          reportedCostMicros: reported === null ? null : Math.round(reported / made),
          usageId,
        })),
      );
      return {
        assets,
        estimate,
        usage: {
          imageCount: made,
          reportedCostMicros: reported,
          costMicros,
          ...(credits ? { creditsChargedMicro: ready.usage.creditsChargedMicro ?? 0 } : {}),
        },
        incomplete: ready.incomplete ?? null,
      };
    } finally {
      releaseBudgetReservation(reserved);
      releaseCredits(creditsHeld);
    }
  });
}

/** A failed image request is kept in usage history with its error code and no cost. */
function recordImageFailure(
  actorId: string,
  target: ResolvedAiModel,
  startedAt: number,
  error: unknown,
): void {
  try {
    recordUsage({
      userId: actorId,
      provider: target.provider.kind,
      model: target.model,
      capability: 'image_generation',
      inputTokens: null,
      outputTokens: null,
      reportedCostMicros: null,
      estimatedCostMicros: null,
      durationMs: Date.now() - startedAt,
      status: 'error',
      errorCode: usageErrorCode(error),
      ...(target.provider.kind === 'flo-credits'
        ? {
            source: 'credits' as const,
            // A reply the gateway already charged keeps its charge even when it was unusable.
            ...(error instanceof AiError && error.usage?.creditsChargedMicro
              ? { creditsChargedMicro: error.usage.creditsChargedMicro }
              : {}),
          }
        : {}),
    });
  } catch {
    // History is best effort; the original failure is what the caller sees.
  }
}
