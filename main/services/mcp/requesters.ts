/** Who may leave a request for a person: a local agent token, or an API key for its own webhooks. */
import type { PermissionId } from '../../../shared/permissions';
import { getDatabase } from '../../db';
import { hasPermission } from '../authorization';
import { accountableUserId, listApiKeys } from '../integrations/keys';
import { isIntegrationApiEnabled } from '../integrations/settings';
import { isAiMcpEnabled, resolveMcpToken, type VerifiedAiMcpAuth } from './tokens';

export const KEY_REQUESTER = 'key:';
const PERMISSION: PermissionId = 'integrations.manage';

const requestingKeys = () =>
  isIntegrationApiEnabled()
    ? listApiKeys().filter((key) => key.scopes.includes('webhooks:manage'))
    : [];

export function resolveKeyRequester(keyId: string): VerifiedAiMcpAuth | null {
  const key = requestingKeys().find((entry) => entry.id === keyId);
  if (!key) return null;
  const { created_by: creator } = getDatabase()
    .prepare('SELECT created_by FROM api_keys WHERE id = ?')
    .get(keyId) as { created_by: string | null };
  const userId = creator ? accountableUserId(creator) : null;
  if (!userId || !hasPermission(userId, PERMISSION)) return null;
  return {
    tokenId: `${KEY_REQUESTER}${key.id}`,
    label: key.label,
    access: 'write',
    tenantId: '',
    userId,
    role: 'api_key',
    allowedPermissions: new Set([PERMISSION]),
  };
}

/** The requester as it stands now, or null once it may no longer ask. */
export function resolveRequester(id: string): VerifiedAiMcpAuth | null {
  return id.startsWith(KEY_REQUESTER)
    ? resolveKeyRequester(id.slice(KEY_REQUESTER.length))
    : resolveMcpToken(id);
}

export const requesterEnabled = (id: string): boolean =>
  id.startsWith(KEY_REQUESTER) ? isIntegrationApiEnabled() : isAiMcpEnabled();

/** Whether the app has any reason to show Agent requests. */
export const canReceiveRequests = (): boolean => isAiMcpEnabled() || requestingKeys().length > 0;
