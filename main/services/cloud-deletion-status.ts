/** Cloud deletion status rules: which states block local deletion, and response validation. */

const CLOUD_DELETION_BLOCKING_STATUSES = new Set([
  'pending',
  'processing',
  'approved',
  'completed',
  'deleted',
  'failed',
  'unknown',
]);
const CLOUD_DELETION_KNOWN_STATUSES = new Set([
  'pending',
  'processing',
  'approved',
  'completed',
  'deleted',
  'cancelled',
  'rejected',
]);
export const CLOUD_DELETION_FINAL_STATUSES = new Set(['approved', 'completed', 'deleted']);

export function isCloudDeletionBlocking(status?: string | null): boolean {
  return CLOUD_DELETION_BLOCKING_STATUSES.has(status || '');
}

export function validateCloudDeletionResponse(
  data: Record<string, unknown> | null,
  fallbackRequestId = '',
  fallbackStatusToken = '',
): { status: string; requestId: string; statusToken: string } {
  const status = typeof data?.status === 'string' ? data.status.trim().toLowerCase() : '';
  if (!CLOUD_DELETION_KNOWN_STATUSES.has(status)) {
    throw new Error('Cloud deletion returned an unknown or missing status');
  }
  const requestId =
    typeof data?.request_id === 'string' && data.request_id.trim()
      ? data.request_id.trim()
      : fallbackRequestId;
  const statusToken =
    typeof data?.status_token === 'string' && data.status_token.trim()
      ? data.status_token.trim()
      : fallbackStatusToken;
  if ((status === 'pending' || status === 'processing') && (!requestId || !statusToken)) {
    throw new Error('Cloud deletion response omitted tracking details');
  }
  return { status, requestId, statusToken };
}
