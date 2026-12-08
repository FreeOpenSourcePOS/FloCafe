/**
 * Shared secret-redaction patterns used by both main-process log/audit sanitizers
 * and renderer/main PostHog exception scrubbing.
 */

// AI provider API keys (OpenRouter, Anthropic, OpenAI scoped/legacy, Google/Gemini).
const AI_PROVIDER_KEY_RE =
  /\b(?:sk-(?:or-(?:v1-)?|ant-(?:api\d{2}-|admin\d{2}-|oat\d{2}-|ort\d{2}-)?|proj-|svcacct-|admin-|live-|test-|none-)[A-Za-z0-9_-]{8,}|sk-[A-Za-z0-9]{20,}|AIza[0-9A-Za-z_-]{20,})(?![A-Za-z0-9_-])/g;

// URL query-string secrets (e.g., Gemini `?key=...`, `?api_key=...`, `?token=...`).
const QUERY_SECRET_PARAM_RE =
  /([?&](?:key|api_?key|x-api-key|x-goog-api-key|access_token|refresh_token|id_token|token)=)(?!\[REDACTED\])[^&\s"'<>)}\]]+/gi;

// Embedded URL userinfo credentials (`https://user:pass@host`).
const URL_USERINFO_SECRET_RE = /(\bhttps?:\/\/[^/\s:@"'<>]+:)(?!\[REDACTED\])[^/\s@"'<>]+(@)/gi;

// HTTP Authorization headers across common schemes.
const AUTH_HEADER_SECRET_RE =
  /(\bauthorization["']?\s*[:=]\s*["']?(?:bearer|basic|token|api[-_]?key|key)\s+)(?!\[REDACTED\])[^\s"',;}\]]+/gi;

// Standalone Bearer tokens.
const BEARER_SECRET_RE = /\b(Bearer\s+)(?!\[REDACTED\])[A-Za-z0-9._~+/=-]{6,}/gi;

const AI_HEADER_KEY_PATTERN =
  'x-api-key|x-goog-api-key|anthropic-api-key|openai-api-key|openrouter-api-key|ai_api_key|aiApiKey|openai_api_key|anthropic_api_key|gemini_api_key|openrouter_api_key|google_api_key|provider_api_key|providerApiKey';

const AI_QUOTED_KEY_VALUE_RE = new RegExp(
  `(\\b(?:${AI_HEADER_KEY_PATTERN})\\b["']?\\s*[:=]\\s*)(["'])(?:\\\\.|(?!\\2)[^\\\\])*\\2`,
  'gi',
);

const AI_UNQUOTED_KEY_VALUE_RE = new RegExp(
  `(\\b(?:${AI_HEADER_KEY_PATTERN})\\b["']?\\s*[:=]\\s*)(?!["']|\\[REDACTED\\])([^\\s&"',;}\\]]+)`,
  'gi',
);

/**
 * Idempotently redacts AI provider API keys, Bearer/Authorization headers,
 * query-string API keys (e.g. Gemini `?key=`), and URL userinfo credentials.
 */
export function redactApiSecrets(text: string): string {
  if (!text) return text;
  return text
    .replace(URL_USERINFO_SECRET_RE, '$1[REDACTED]$2')
    .replace(QUERY_SECRET_PARAM_RE, '$1[REDACTED]')
    .replace(AI_PROVIDER_KEY_RE, '[REDACTED]')
    .replace(AUTH_HEADER_SECRET_RE, '$1[REDACTED]')
    .replace(BEARER_SECRET_RE, '$1[REDACTED]')
    .replace(AI_QUOTED_KEY_VALUE_RE, '$1$2[REDACTED]$2')
    .replace(AI_UNQUOTED_KEY_VALUE_RE, '$1[REDACTED]');
}
