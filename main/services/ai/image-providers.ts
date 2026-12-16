import { deflateSync } from 'node:zlib';
import {
  AI_IMAGE_MAX_BYTES,
  AI_IMAGE_RESPONSE_MAX_BYTES,
  type AiImageAspect,
  type AiImageErrorCode,
  type AiImageOperation,
} from '../../../shared/ai-images';
import type { AiProviderSummary, AiRegistryProviderKind } from '../../../shared/ai';
import { isDemoMode } from '../../demo/runtime';
import { AiCodedError, AiError, type AiUsageSnapshot } from '../ai-error';
import { requestJson } from '../ai-provider';
import { ProviderHttpError } from '../ai-provider-errors';
import { getOfflineModeAbortSignal, isOfflineMode } from '../offline-mode';
import { aiCatalogueRequest } from './discovery';
import { creditsImages } from './credits/service';

/** A typed image failure; `code` reaches the client beside the HTTP status. */
export class AiImageError extends AiError {
  constructor(
    statusCode: number,
    public readonly code: AiImageErrorCode,
    message: string,
    usage?: AiUsageSnapshot,
  ) {
    super(statusCode, message, usage);
  }
}

export type ImageSource = { mimeType: string; data: Buffer };
export type ImageRequest = {
  operation: AiImageOperation;
  prompt: string;
  model: string;
  count: number;
  aspect: AiImageAspect | null;
  source: ImageSource | null;
  signal: AbortSignal;
};
export type GeneratedImage = { mimeType: string; data: Buffer };
export type ImageResult = {
  images: GeneratedImage[];
  revisedPrompt: string | null;
  usage: {
    inputTokens: number;
    outputTokens: number;
    costMicros: number | null;
    /** Micro-credits the gateway charged for the whole request (Flo Credits only). */
    creditsChargedMicro?: number;
  };
  /** Set when a multi-call job stopped early; the images already made are still returned. */
  incomplete?: string;
};

const TIMEOUT_MS = 180_000;
const RESPONSE_MAX_BYTES = AI_IMAGE_RESPONSE_MAX_BYTES;

const OPENAI_SIZES: Partial<Record<AiImageAspect, string>> = {
  '1:1': '1024x1024',
  '3:2': '1536x1024',
  '2:3': '1024x1536',
};
const ALL_ASPECTS: AiImageAspect[] = ['1:1', '3:2', '2:3', '4:3', '3:4', '16:9', '9:16'];

type Support = { operations: AiImageOperation[]; aspects: AiImageAspect[] };

/**
 * What each provider's image endpoint really offers. Background removal is listed nowhere: no
 * provider documents it as a feature, and a prompt that asks an editing model to cut a subject
 * out is not a guarantee, so it is refused instead of faked. The demo provider can show the flow.
 */
const SUPPORT: Partial<Record<AiRegistryProviderKind, Support>> = {
  openai: { operations: ['generate', 'edit'], aspects: ['1:1', '3:2', '2:3'] },
  'openai-compatible': { operations: ['generate'], aspects: ['1:1', '3:2', '2:3'] },
  openrouter: {
    operations: ['generate', 'edit'],
    aspects: ['1:1', '3:2', '2:3', '4:3', '3:4', '16:9', '9:16'],
  },
  gemini: {
    operations: ['generate', 'edit'],
    aspects: ['1:1', '3:2', '2:3', '4:3', '3:4', '16:9', '9:16'],
  },
  mock: { operations: ['generate', 'edit', 'remove_background'], aspects: ALL_ASPECTS },
  // The gateway protocol carries a prompt and a size only, so it cannot edit a photo.
  'flo-credits': { operations: ['generate'], aspects: ['1:1', '3:2', '2:3'] },
};

export function imageSupportFor(provider: AiProviderSummary): Support | null {
  return SUPPORT[isDemoMode() ? 'mock' : provider.kind] ?? null;
}

export function sniffImageMime(data: Buffer): 'image/png' | 'image/jpeg' | 'image/webp' | null {
  if (data.length > 12 && data.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))) {
    return 'image/png';
  }
  if (data.length > 3 && data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) {
    return 'image/jpeg';
  }
  if (
    data.length > 12 &&
    data.subarray(0, 4).toString('latin1') === 'RIFF' &&
    data.subarray(8, 12).toString('latin1') === 'WEBP'
  ) {
    return 'image/webp';
  }
  return null;
}

function decodeImage(b64: unknown): GeneratedImage {
  if (typeof b64 !== 'string' || !b64) {
    throw new AiImageError(502, 'provider_error', 'The provider returned no image data');
  }
  const data = Buffer.from(b64.replace(/^data:[^,]*,/, ''), 'base64');
  const mimeType = sniffImageMime(data);
  if (!mimeType) {
    throw new AiImageError(502, 'provider_error', 'The provider returned an unreadable image');
  }
  if (data.length > AI_IMAGE_MAX_BYTES) {
    throw new AiImageError(502, 'provider_error', 'The generated image is too large to keep');
  }
  return { mimeType, data };
}

const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
const num = (value: unknown): number =>
  Number.isFinite(Number(value)) && Number(value) > 0 ? Math.round(Number(value)) : 0;
const dataUrl = (source: ImageSource) =>
  `data:${source.mimeType};base64,${source.data.toString('base64')}`;

/** Provider refusals for the prompt or picture are a content problem, not an outage. */
function mapHttpError(error: unknown): never {
  if (
    error instanceof ProviderHttpError &&
    (error.upstreamStatus === 400 || error.upstreamStatus === 422)
  ) {
    const blocked = /safety|moderation|policy|content[_ ]?(filter|blocked)|blocked/i.test(
      error.upstreamBody,
    );
    throw new AiImageError(
      400,
      blocked ? 'content_blocked' : 'invalid_request',
      blocked
        ? 'The provider refused this image request (content policy)'
        : 'The provider did not accept this image request',
    );
  }
  throw error;
}

function usageFrom(body: Record<string, unknown>) {
  const usage = record(body.usage);
  const cost = Number(usage.cost);
  return {
    inputTokens: num(usage.input_tokens ?? usage.prompt_tokens),
    outputTokens: num(usage.output_tokens ?? usage.completion_tokens),
    costMicros:
      Number.isFinite(cost) && cost >= 0 && 'cost' in usage ? Math.round(cost * 1e6) : null,
  };
}

function endpoint(provider: AiProviderSummary, path: string) {
  const request = aiCatalogueRequest(provider);
  const url = new URL(request.url);
  url.search = '';
  url.pathname = `${url.pathname.replace(/\/models$/, '')}/${path}`;
  return { url, headers: request.headers, lookup: request.lookup };
}

async function openAiStyle(provider: AiProviderSummary, req: ImageRequest, signals: Signals) {
  const edit = req.operation === 'edit';
  const { url, headers, lookup } = endpoint(provider, edit ? 'images/edits' : 'images/generations');
  const body: Record<string, unknown> = { model: req.model, prompt: req.prompt, n: req.count };
  if (req.aspect) body.size = OPENAI_SIZES[req.aspect];
  if (edit) body.images = [{ image_url: dataUrl(req.source!) }];
  // GPT image models always answer in base64 and reject this field; other endpoints need it.
  if (provider.kind !== 'openai') body.response_format = 'b64_json';
  const json = await post(url, body, headers, lookup, signals);
  const data = Array.isArray(json.data) ? json.data : [];
  const revised = data
    .map((item) => record(item).revised_prompt)
    .find((v) => typeof v === 'string');
  return {
    images: data.map((item) => decodeImage(record(item).b64_json)),
    revisedPrompt: (revised as string | undefined) ?? null,
    usage: usageFrom(json),
  };
}

async function openRouterStyle(provider: AiProviderSummary, req: ImageRequest, signals: Signals) {
  const build = (path: string) => endpoint(provider, path);
  const body: Record<string, unknown> = {
    model: req.model,
    prompt: req.prompt,
    n: req.count,
    response_format: 'b64_json',
  };
  if (req.aspect) body.aspect_ratio = req.aspect;
  if (req.operation === 'edit') {
    body.input_references = [{ type: 'image_url', image_url: { url: dataUrl(req.source!) } }];
  }
  let target = build('images');
  let json: Record<string, unknown>;
  try {
    json = await post(target.url, body, target.headers, target.lookup, signals);
  } catch (error) {
    // The guide and the API overview disagree on the path, so the second spelling is tried once.
    if (!(error instanceof ProviderHttpError) || error.upstreamStatus !== 404) throw error;
    target = build('images/generations');
    json = await post(target.url, body, target.headers, target.lookup, signals);
  }
  const data = Array.isArray(json.data) ? json.data : [];
  return {
    images: data.map((item) => decodeImage(record(item).b64_json)),
    revisedPrompt: null,
    usage: usageFrom(json),
  };
}

async function geminiStyle(provider: AiProviderSummary, req: ImageRequest, signals: Signals) {
  const { url, headers, lookup } = endpoint(provider, 'interactions');
  headers['Api-Revision'] = '2026-05-20';
  const input =
    req.operation === 'edit'
      ? [
          { type: 'text', text: req.prompt },
          {
            type: 'image',
            mime_type: req.source!.mimeType,
            data: req.source!.data.toString('base64'),
          },
        ]
      : req.prompt;
  const images: GeneratedImage[] = [];
  // One image per call; the count is a loop. Images already paid for survive a later failure.
  let incomplete: string | undefined;
  for (let i = 0; i < req.count; i += 1) {
    try {
      const body = {
        model: req.model,
        input,
        response_format: { type: 'image', ...(req.aspect ? { aspect_ratio: req.aspect } : {}) },
      };
      const json = await post(url, body, headers, lookup, signals);
      const steps = Array.isArray(json.steps) ? json.steps : [];
      const found = steps
        .filter((step) => record(step).type === 'model_output')
        .flatMap((step) =>
          Array.isArray(record(step).content) ? (record(step).content as unknown[]) : [],
        )
        .map(record)
        .find((part) => part.type === 'image');
      images.push(decodeImage(found?.data));
    } catch (error) {
      if (images.length === 0) throw error;
      incomplete = error instanceof Error ? error.message : 'The provider stopped early';
      break;
    }
  }
  return {
    images,
    revisedPrompt: null,
    usage: { inputTokens: 0, outputTokens: 0, costMicros: null },
    ...(incomplete ? { incomplete } : {}),
  };
}

type Signals = { signal: AbortSignal; abortError: () => AiError | null };

function post(
  url: URL,
  body: unknown,
  headers: Record<string, string>,
  lookup: Parameters<typeof requestJson>[4],
  { signal, abortError }: Signals,
) {
  return requestJson(url, body, headers, signal, lookup, abortError, RESPONSE_MAX_BYTES).catch(
    mapHttpError,
  );
}

// ---- demo provider -------------------------------------------------------------------------

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc32 = (buf: Buffer) => {
  let c = 0xffffffff;
  for (const byte of buf) c = CRC_TABLE[(c ^ byte) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
function chunk(type: string, data: Buffer): Buffer {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(data.length, 0);
  head.write(type, 4, 'latin1');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), data])), 0);
  return Buffer.concat([head, data, crc]);
}

/** A small valid PNG whose colours come from the prompt, so the demo needs no network. */
export function demoPng(seed: string): Buffer {
  const size = 96;
  let hash = 7;
  for (const ch of seed) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0;
  const base = [hash & 255, (hash >> 8) & 255, (hash >> 16) & 255];
  const rows = Buffer.alloc((size * 3 + 1) * size);
  for (let y = 0; y < size; y += 1) {
    const row = y * (size * 3 + 1);
    for (let x = 0; x < size; x += 1) {
      for (let c = 0; c < 3; c += 1) {
        rows[row + 1 + x * 3 + c] = (base[c] + Math.round(((x + y) / (2 * size)) * 120)) & 255;
      }
    }
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(size, 0);
  header.writeUInt32BE(size, 4);
  header[8] = 8;
  header[9] = 2;
  return Buffer.concat([
    Buffer.from('89504e470d0a1a0a', 'hex'),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(rows)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

function demoImages(req: ImageRequest): ImageResult {
  const images = Array.from({ length: req.count }, (_, i) => ({
    mimeType: 'image/png',
    data: demoPng(`${req.operation}:${req.prompt}:${i}`),
  }));
  return { images, revisedPrompt: null, usage: { inputTokens: 0, outputTokens: 0, costMicros: 0 } };
}

/** Refuses an operation or shape the provider does not offer, before anything is reserved or sent. */
export function assertImageRequestSupported(
  provider: AiProviderSummary,
  operation: AiImageOperation,
  aspect: AiImageAspect | null,
): void {
  const support = imageSupportFor(provider);
  if (!support) {
    throw new AiImageError(
      409,
      'capability_unavailable',
      'This provider type cannot generate images',
    );
  }
  if (!support.operations.includes(operation)) {
    throw new AiImageError(
      409,
      'unsupported_operation',
      `${provider.name} does not support ${operation.replace('_', ' ')}`,
    );
  }
  if (aspect && !support.aspects.includes(aspect)) {
    throw new AiImageError(400, 'unsupported_aspect', `${provider.name} does not offer ${aspect}`);
  }
}

/** The gateway's image endpoint: one request for the whole count, charged in credits. */
async function creditsStyle(req: ImageRequest): Promise<ImageResult> {
  const size = OPENAI_SIZES[req.aspect ?? '1:1'];
  const reply = await creditsImages(
    { model: req.model, prompt: req.prompt, n: req.count, ...(size ? { size } : {}) },
    { signal: req.signal, timeoutMs: TIMEOUT_MS },
  );
  // The gateway already charged this reply; an unreadable image must not hide the charge.
  const charged: AiUsageSnapshot = {
    model: req.model,
    inputTokens: 0,
    outputTokens: 0,
    costMicros: 0,
    creditsChargedMicro: reply.credits_charged,
  };
  let images: GeneratedImage[];
  try {
    images = reply.data.map((item) => decodeImage(item.b64_json));
  } catch (error) {
    if (error instanceof AiImageError) {
      throw new AiImageError(error.statusCode, error.code, error.message, charged);
    }
    throw error;
  }
  if (images.length === 0) {
    throw new AiImageError(502, 'provider_error', 'The provider returned no image', charged);
  }
  return {
    images: images.slice(0, req.count),
    revisedPrompt: null,
    usage: {
      inputTokens: 0,
      outputTokens: 0,
      costMicros: null,
      creditsChargedMicro: reply.credits_charged,
    },
  };
}

// ---- entry point ---------------------------------------------------------------------------

/**
 * Sends one image request to the provider's image endpoint, never its chat endpoint. The caller
 * has already checked consent, Offline mode and budget; the abort signals here stop the call.
 */
export async function runImageRequest(
  provider: AiProviderSummary,
  req: ImageRequest,
): Promise<ImageResult> {
  const demo = isDemoMode() || provider.kind === 'mock';
  assertImageRequestSupported(provider, req.operation, req.aspect);
  if (demo) return demoImages(req);
  if (isOfflineMode()) throw new AiError(400, 'AI network calls are unavailable in Offline mode');
  if (provider.kind === 'flo-credits') return creditsStyle(req);
  const offline = getOfflineModeAbortSignal();
  const timeout = AbortSignal.timeout(TIMEOUT_MS);
  const signals: Signals = {
    signal: AbortSignal.any([offline, timeout, req.signal]),
    abortError: () => {
      if (offline.aborted)
        return new AiError(400, 'AI network calls are unavailable in Offline mode');
      if (timeout.aborted)
        return new AiCodedError(504, 'timeout', 'The AI provider timed out', { retryable: true });
      return req.signal.aborted ? new AiError(499, 'The AI request was cancelled') : null;
    },
  };
  const result =
    provider.kind === 'gemini'
      ? await geminiStyle(provider, req, signals)
      : provider.kind === 'openrouter'
        ? await openRouterStyle(provider, req, signals)
        : await openAiStyle(provider, req, signals);
  if (result.images.length === 0) {
    throw new AiImageError(502, 'provider_error', 'The provider returned no image');
  }
  return { ...result, images: result.images.slice(0, req.count) };
}
