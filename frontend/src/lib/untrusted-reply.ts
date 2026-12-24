export type UntrustedReason =
  | 'missing_operation_id'
  | 'no_structured_body'
  | 'operation_mismatch'
  | 'unexpected_facts'
  | 'unknown_reason'
  | 'correlation_mismatch'
  | 'unexpected_display_code';

// Long unbroken runs that mix letters and digits are treated as tokens and never quoted.
const TOKEN_SHAPED = /(?=[\w-]*\d)(?=[\w-]*[a-z])[\w-]{24,}/i;

/** Support detail for a reply that carried a status but cannot be trusted. */
export function untrustedReplyDetail(
  baseDetail: string,
  reason: UntrustedReason,
  serverMessage: string | null,
): string {
  const detail = baseDetail.replace(/\)$/, `, ${reason})`);
  return serverMessage && !TOKEN_SHAPED.test(serverMessage)
    ? `${detail}: ${serverMessage}`
    : detail;
}
