import { AiError } from '../ai-error';

const API_ORIGIN = 'https://api.cloudflare.com';
const ACCOUNT_ID_RE = /^[0-9a-f]{32}$/;
const BASE_PATH_RE = /^\/client\/v4\/accounts\/([0-9a-f]{32})\/ai(?:\/v1)?\/*$/i;

/** Workers AI stops at 256 tokens unless told otherwise, too few for a reasoning model to answer. */
const MAX_OUTPUT_TOKENS = 8_192;
const MAX_OUTPUT_UNKNOWN_CONTEXT = 4_096;
const MIN_OUTPUT_TOKENS = 1_024;
const CONTEXT_MARGIN_TOKENS = 256;
/** Deliberately pessimistic, so input plus output stays inside the context window. */
const CHARS_PER_TOKEN = 3;

export function cloudflareBaseUrl(accountId: unknown): string {
  const id = typeof accountId === 'string' ? accountId.trim().toLowerCase() : '';
  if (!ACCOUNT_ID_RE.test(id)) {
    throw new AiError(400, 'Enter the Cloudflare Account ID: 32 characters, 0-9 and a-f');
  }
  return `${API_ORIGIN}/client/v4/accounts/${id}/ai/v1`;
}

/** The account a Workers AI address belongs to, or null for any other address. */
export function cloudflareAccountId(baseUrl: string): string | null {
  try {
    const url = new URL(baseUrl);
    if (url.origin !== API_ORIGIN) return null;
    return BASE_PATH_RE.exec(url.pathname)?.[1].toLowerCase() ?? null;
  } catch {
    return null;
  }
}

/** Workers AI has no `/models`; its catalogue has its own address, page numbers and shape. */
export function cloudflareModelsUrl(accountId: string): URL {
  const url = new URL(`${API_ORIGIN}/client/v4/accounts/${accountId}/ai/models/search`);
  url.searchParams.set('per_page', '100');
  return url;
}

/** An output limit that fits what is left of the model's context window. */
export function cloudflareMaxTokens(contextLength: number | null, inputChars: number): number {
  if (!contextLength) return MAX_OUTPUT_UNKNOWN_CONTEXT;
  const left = contextLength - Math.ceil(inputChars / CHARS_PER_TOKEN) - CONTEXT_MARGIN_TOKENS;
  return Math.min(MAX_OUTPUT_TOKENS, Math.max(MIN_OUTPUT_TOKENS, left));
}
