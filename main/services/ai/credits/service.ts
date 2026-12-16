import {
  CREDITS_PATHS,
  validateCheckoutResponse,
  validateCreditsBalance,
  validateCreditsCatalog,
  validateEmbeddingsResponse,
  validateImageResponse,
  validateRedeemResponse,
  validateTranscribeResponse,
  validateUsageResponse,
  type CheckoutResponse,
  type CreditsCatalog,
  type CreditsModel,
  type EmbeddingsResponse,
  type ImageResponse,
  type RedeemResponse,
  type UsageResponse,
} from '../../../../shared/credits-protocol';
import { AI_IMAGE_RESPONSE_MAX_BYTES } from '../../../../shared/ai-images';
import { AiCodedError } from '../../ai-error';
import { assertCreditsUsable, creditsJson, type CreditsCall } from './client';
import { creditsBlocker } from './availability';
import {
  cacheBalance,
  cacheCatalog,
  noteServerBalance,
  readCachedCatalog,
  type CachedBalance,
} from './state';

/** Reads the balance from the server and caches it; the cache is never trusted over the server. */
export async function refreshCreditsBalance(call: CreditsCall = {}): Promise<CachedBalance> {
  const balance = await creditsJson(
    'GET',
    CREDITS_PATHS.credits,
    undefined,
    validateCreditsBalance,
    call,
  );
  return cacheBalance(balance);
}

let refreshing: Promise<unknown> | null = null;

/** Fire-and-forget refresh after a call whose charge is unknown; failures are ignored. */
export function refreshCreditsBalanceQuietly(): void {
  if (refreshing || creditsBlocker({ ignoreServerFlag: true }) !== null) return;
  refreshing = refreshCreditsBalance({ timeoutMs: 15_000 })
    .catch(() => undefined)
    .finally(() => {
      refreshing = null;
    });
}

export async function refreshCreditsCatalog(call: CreditsCall = {}): Promise<CreditsCatalog> {
  const catalog = await creditsJson(
    'GET',
    CREDITS_PATHS.catalog,
    undefined,
    validateCreditsCatalog,
    call,
  );
  cacheCatalog(catalog);
  return catalog;
}

export async function loadCreditsCatalog(): Promise<CreditsCatalog> {
  return readCachedCatalog() ?? refreshCreditsCatalog();
}

export async function creditsModelIds(): Promise<string[]> {
  return (await loadCreditsCatalog()).models.map((model) => model.id);
}

/** The catalogue entry for a model, from the cache only; used where nothing may wait on the network. */
export function cachedCreditsModel(id: string): CreditsModel | null {
  return readCachedCatalog()?.models.find((model) => model.id === id) ?? null;
}

export async function creditsTranscribe(input: {
  audio: Buffer;
  model: string;
  language?: string;
  durationSeconds?: number;
  mimeType?: string;
}): Promise<{ text: string; creditsChargedMicro: number }> {
  assertCreditsUsable();
  const reply = await creditsJson(
    'POST',
    CREDITS_PATHS.transcribe,
    {
      model: input.model,
      audio_base64: input.audio.toString('base64'),
      mime_type: input.mimeType ?? 'audio/webm',
      duration_seconds: Math.min(60, Math.max(0.1, input.durationSeconds ?? 60)),
      ...(input.language ? { language: input.language } : {}),
    },
    validateTranscribeResponse,
  );
  noteServerBalance(reply.balance);
  return { text: reply.text, creditsChargedMicro: reply.credits_charged };
}

export async function creditsEmbed(model: string, input: string[], call: CreditsCall = {}) {
  assertCreditsUsable();
  const reply: EmbeddingsResponse = await creditsJson(
    'POST',
    CREDITS_PATHS.embeddings,
    { model, input },
    validateEmbeddingsResponse,
    call,
  );
  noteServerBalance(reply.balance);
  return {
    vectors: [...reply.data].sort((a, b) => a.index - b.index).map((row) => row.embedding),
    creditsChargedMicro: reply.credits_charged,
  };
}

export async function creditsImages(
  request: { model: string; prompt: string; size?: string; n: number },
  call: CreditsCall = {},
): Promise<ImageResponse> {
  assertCreditsUsable();
  const reply = await creditsJson('POST', CREDITS_PATHS.images, request, validateImageResponse, {
    ...call,
    maxBytes: AI_IMAGE_RESPONSE_MAX_BYTES,
  });
  noteServerBalance(reply.balance);
  return reply;
}

export async function fetchCreditsCharges(limit: number): Promise<UsageResponse> {
  const size = Math.min(200, Math.max(1, Math.floor(limit) || 20));
  return creditsJson(
    'GET',
    `${CREDITS_PATHS.usage}?limit=${size}`,
    undefined,
    validateUsageResponse,
  );
}

export async function createCreditsCheckout(
  packageId: string,
  currency: string,
): Promise<CheckoutResponse> {
  const reply = await creditsJson(
    'POST',
    CREDITS_PATHS.checkout,
    { package_id: packageId, currency },
    validateCheckoutResponse,
    { consentFree: true },
  );
  const url = new URL(reply.checkout_url);
  if (url.protocol !== 'https:') {
    throw new AiCodedError(
      502,
      'provider_unreachable',
      'Flo Credits returned an unsafe checkout link',
      {
        retryable: false,
      },
    );
  }
  return reply;
}

export async function redeemCreditsCode(code: string): Promise<RedeemResponse> {
  const reply = await creditsJson('POST', CREDITS_PATHS.redeem, { code }, validateRedeemResponse, {
    consentFree: true,
  });
  noteServerBalance(reply.balance);
  return reply;
}

/** Micro-credits for the cached catalogue price of `count` images, or null when no price is known. */
export function estimateImageCreditsMicro(model: string, count: number): number | null {
  const perImage = cachedCreditsModel(model)?.price.per_image_micros;
  return typeof perImage === 'number' ? perImage * count : null;
}
