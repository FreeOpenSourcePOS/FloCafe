/** Keeps credentials out of what an agent sends and out of what it reads back. */
import { isSecretKey } from '../../lib/audit-redaction';

export const HIDDEN_VALUE = '[hidden: shown only in the app]';

// Names that look like credentials but are not.
const HARMLESS = /^(review_?token|token_?(number|no)|next_token)$/i;
const TABLE_LINK = /^(link|url|qr_url|table_url)$/i;
const CREDENTIAL_TEXT =
  /flo_(?:ik|mcp)_[A-Za-z0-9_-]{8,}|whsec_[A-Za-z0-9+/=_-]{8,}|Bearer\s+[A-Za-z0-9._~+/=-]{16,}/g;

const secretName = (key: string): boolean => isSecretKey(key) && !HARMLESS.test(key);

const filled = (value: unknown): boolean =>
  typeof value === 'string' ? value !== '' : typeof value === 'object' && value !== null;

/** Hides credentials at any depth; ids, counts and on/off flags stay readable. */
export function hideSecrets(value: unknown, hideLinks = false): unknown {
  if (typeof value === 'string') return value.replace(CREDENTIAL_TEXT, HIDDEN_VALUE);
  if (Array.isArray(value)) return value.map((entry) => hideSecrets(entry, hideLinks));
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, child]) => {
      const hidden = secretName(key) || (hideLinks && TABLE_LINK.test(key));
      return [key, hidden && filled(child) ? HIDDEN_VALUE : hideSecrets(child, hideLinks)];
    }),
  );
}

/** Table links open an order page, so the replies of those routes hide them too. */
export const hideReplySecrets = (path: string, body: unknown): unknown =>
  hideSecrets(body, path.startsWith('/api/table-qr'));

// Who approved something, or a code that proves it, is never an agent's to say.
const APPROVER = /^(override_?pin|(approver|manager|actor|approved_by)_?(user_?)?id|approved_by)$/i;

/** The first field an agent may not send, at any depth. */
export function refusedField(value: unknown, trail = ''): string | null {
  if (Array.isArray(value)) {
    for (const [index, entry] of value.entries()) {
      const found = refusedField(entry, `${trail}[${index}]`);
      if (found) return found;
    }
    return null;
  }
  if (!value || typeof value !== 'object') return null;
  for (const [key, child] of Object.entries(value)) {
    const name = trail ? `${trail}.${key}` : key;
    if (secretName(key) || APPROVER.test(key)) return name;
    const found = refusedField(child, name);
    if (found) return found;
  }
  return null;
}
