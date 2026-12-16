/** AI image generation: operations, limits and the shapes the API and the panel share. */

export const AI_IMAGE_OPERATIONS = ['generate', 'edit', 'remove_background'] as const;
export type AiImageOperation = (typeof AI_IMAGE_OPERATIONS)[number];

export const AI_IMAGE_ASPECTS = ['1:1', '3:2', '2:3', '4:3', '3:4', '16:9', '9:16'] as const;
export type AiImageAspect = (typeof AI_IMAGE_ASPECTS)[number];

/** Presets that prefix the prompt; the person's own words always follow. */
export const AI_IMAGE_STYLES = ['product', 'poster', 'banner', 'social', 'artwork'] as const;
export type AiImageStyle = (typeof AI_IMAGE_STYLES)[number];

export const AI_IMAGE_MAX_COUNT = 4;
export const AI_IMAGE_PROMPT_MAX_CHARS = 2000;
/** One provider image, decoded; larger output is refused rather than stored. */
export const AI_IMAGE_MAX_BYTES = 10 * 1024 * 1024;
/** A decoded image is capped at 10 MB, so a reply of up to four base64 images stays under this. */
export const AI_IMAGE_RESPONSE_MAX_BYTES = Math.ceil((AI_IMAGE_MAX_BYTES * 4) / 3) * 4 + 65_536;
/** An uploaded or stored source photo for edits, decoded. */
export const AI_IMAGE_SOURCE_MAX_BYTES = 4 * 1024 * 1024;
/** Newest assets kept; older ones are deleted when a new one is saved. */
export const AI_IMAGE_MAX_ASSETS = 60;
export const AI_IMAGE_MIME_TYPES = ['image/png', 'image/jpeg', 'image/webp'] as const;

/** Failure codes of the image endpoints, beside the shared AI error codes. */
export type AiImageErrorCode =
  | 'capability_unavailable'
  | 'unsupported_operation'
  | 'unsupported_aspect'
  | 'confirmation_required'
  | 'unknown_cost_unacknowledged'
  | 'claim_unsupported'
  | 'content_blocked'
  | 'provider_error'
  | 'invalid_request';

export type AiImageEstimate = {
  /** Always an estimate, never the provider's bill. */
  label: 'estimated';
  provider: string;
  model: string;
  count: number;
  /** Millionths of USD for the whole request; null when the provider publishes no image price. */
  costMicros: number | null;
  /** Where the figure comes from; `unknown` means no price is known and none is invented. */
  basis: 'per_image' | 'unknown' | 'credits';
  /**
   * Flo Credits only (`basis` is `credits`, `costMicros` is 0): estimated micro-credits from the
   * gateway catalogue, or null when it lists no price. The server still decides the charge.
   */
  creditsMicro?: number | null;
  operations: AiImageOperation[];
  aspects: AiImageAspect[];
};

export type AiGeneratedAssetView = {
  id: string;
  operation: AiImageOperation;
  prompt: string;
  providerKind: string;
  model: string;
  mimeType: string;
  byteSize: number;
  aspect: AiImageAspect | null;
  sourceAssetId: string | null;
  sourceProductId: string | null;
  /** The provider's rewritten prompt, when it returned one. */
  revisedPrompt: string | null;
  estimatedCostMicros: number | null;
  /** Cost the provider reported for the request, when it did. */
  reportedCostMicros: number | null;
  createdAt: string;
  createdBy: string;
};
