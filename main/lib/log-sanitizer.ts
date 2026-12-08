import { redactApiSecrets } from '../../shared/secret-redaction';

const JWT_TOKEN_RE = /\beyJ[A-Za-z0-9_-]+\.eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g;

const AUTH_HEADER_RE =
  /(\bauthorization["']?\s*[:=]\s*["']?(?:bearer|basic)\s+)(?!\[REDACTED\])[^\s"',;}\]]+/gi;

const BEARER_TOKEN_RE = /\b(Bearer\s+)(?!\[REDACTED\])[A-Za-z0-9._~+/=-]{8,}/gi;

const GOOGLE_OAUTH_ACCESS_TOKEN_RE = /\bya29\.[A-Za-z0-9._-]+/g;
const GOOGLE_OAUTH_REFRESH_TOKEN_RE = /\b1\/\/[A-Za-z0-9._-]{10,}/g;

// Integration API keys and all-hex webhook signing secrets, wherever they appear.
const INTEGRATION_API_KEY_RE = /\b(flo_ik_[0-9a-f]{12}_)[0-9a-f]{8,}/gi;
const INTEGRATION_WEBHOOK_SECRET_RE = /\b(whsec_)[0-9a-f]{8,}(?![A-Za-z0-9_-]|\.[A-Za-z0-9._-])/gi;

// Gateway credentials, which name their store before the secret.
const GATEWAY_CREDENTIAL_RE = /\bflo_gw_[0-9a-f]{16}_[A-Za-z0-9_-]{8,}/gi;

const PAYMENT_PROVIDER_SECRET_RE =
  /\b(?:sk_(?:live|test|sbox)_|rk_(?:live|test)_|rzp_(?:live|test)_|whsec_|FLWSECK(?:_TEST)?-|APP_USR-|TEST-(?=\d{8,}-)|xkeysib-)[A-Za-z0-9._-]{6,}/gi;

// FloConnect store credentials and device tokens, wherever they appear.
const CONNECT_CREDENTIAL_RE = /\b(flo_(?:cn|dv|dev)_)[A-Za-z0-9_-]{8,}/gi;

// FloConnect QR pairing URI secret (`k=...` query parameter).
const CONNECT_PAIR_QR_SECRET_RE = /(flo:\/\/pair\?(?:[^\s"'<>]*?&)?k=)[A-Za-z0-9_-]+/gi;

// A table code or an order tracking token in a customer page address.
const CUSTOMER_PAGE_TOKEN_RE = /(\/[to]\/)[A-Za-z0-9_-]{22}\b/g;

const SENSITIVE_KEY_PATTERN =
  'setup_code|setupCode|x-master-pin|master_pin|masterPin|new_password|current_password|password|new_pin|current_pin|pin|x-api-key|api_key|apiKey|cloud_api_key|cloudApiKey|cloud_device_secret|cloudDeviceSecret|jwt_secret|jwtSecret|access_token|accessToken|refresh_token|refreshToken|id_token|idToken|client_secret|clientSecret|secretKey|webhookSecret|oauth_token|oauthToken|recovery_token|recoveryToken|pairing_token|pairingToken|display_token|displayToken';

const QUOTED_KEY_VALUE_RE = new RegExp(
  `(\\b(?:${SENSITIVE_KEY_PATTERN})\\b["']?\\s*[:=]\\s*)(["'])(?:\\\\.|(?!\\2)[^\\\\])*\\2`,
  'gi',
);

const UNQUOTED_KEY_VALUE_RE = new RegExp(
  `(\\b(?:${SENSITIVE_KEY_PATTERN})\\b["']?\\s*[:=]\\s*)(?!["']|\\[REDACTED\\])([^\\s&"',;}\\]]+)`,
  'gi',
);

/** Redacts credentials, tokens, and secrets from diagnostic log tails while preserving stack traces and error codes. */
export function sanitizeLogTail(text: string): string {
  if (!text) return text;
  return redactApiSecrets(text)
    .replace(JWT_TOKEN_RE, '[REDACTED]')
    .replace(INTEGRATION_API_KEY_RE, '$1[REDACTED]')
    .replace(INTEGRATION_WEBHOOK_SECRET_RE, '$1[REDACTED]')
    .replace(GATEWAY_CREDENTIAL_RE, 'flo_gw_[REDACTED]')
    .replace(PAYMENT_PROVIDER_SECRET_RE, '[REDACTED]')
    .replace(CUSTOMER_PAGE_TOKEN_RE, '$1[REDACTED]')
    .replace(AUTH_HEADER_RE, '$1[REDACTED]')
    .replace(BEARER_TOKEN_RE, '$1[REDACTED]')
    .replace(CONNECT_CREDENTIAL_RE, '$1[REDACTED]')
    .replace(CONNECT_PAIR_QR_SECRET_RE, '$1[REDACTED]')
    .replace(GOOGLE_OAUTH_ACCESS_TOKEN_RE, '[REDACTED]')
    .replace(GOOGLE_OAUTH_REFRESH_TOKEN_RE, '[REDACTED]')
    .replace(QUOTED_KEY_VALUE_RE, '$1$2[REDACTED]$2')
    .replace(UNQUOTED_KEY_VALUE_RE, '$1[REDACTED]');
}
