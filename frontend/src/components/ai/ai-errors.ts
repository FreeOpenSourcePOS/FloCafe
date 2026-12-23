/** Maps stream error codes to a translated message key and the next step the panel offers. */

export type AiErrorKey =
  | 'errCredentials'
  | 'errModel'
  | 'errToolCalling'
  | 'errContentBlocked'
  | 'errRateLimited'
  | 'errRateLimitedIn'
  | 'errUnreachable'
  | 'errNoFirstResponse'
  | 'errTimedOut'
  | 'errStalled'
  | 'errOutputLimit'
  | 'errEmptyReply'
  | 'errContextLimit'
  | 'errBudget'
  | 'errInsufficientCredits'
  | 'errRequestBudget'
  | 'errConsent'
  | 'errOffline'
  | 'errForbidden'
  | 'errUnauthorized'
  | 'errNetwork'
  | 'errInternal';

export type AiErrorAction = 'settings' | 'credits' | 'newConversation' | 'none';

export type AiErrorPresentation = {
  /** Key in the `ai` namespace; null means the turn was cancelled and shows no error. */
  messageKey: AiErrorKey | null;
  action: AiErrorAction;
  /** Show the server's own message (validation text) instead of a fixed one. */
  useServerMessage?: boolean;
};

const PRESENTATIONS: Record<string, AiErrorPresentation> = {
  invalid_credentials: { messageKey: 'errCredentials', action: 'settings' },
  model_unavailable: { messageKey: 'errModel', action: 'settings' },
  capability_unavailable: { messageKey: 'errModel', action: 'settings', useServerMessage: true },
  tool_calling_unsupported: { messageKey: 'errToolCalling', action: 'settings' },
  content_blocked: { messageKey: 'errContentBlocked', action: 'none' },
  rate_limited: { messageKey: 'errRateLimited', action: 'none' },
  timeout: { messageKey: 'errTimedOut', action: 'none' },
  no_first_response: { messageKey: 'errNoFirstResponse', action: 'settings' },
  stalled: { messageKey: 'errStalled', action: 'none' },
  output_limit: { messageKey: 'errOutputLimit', action: 'settings' },
  empty_reply: { messageKey: 'errEmptyReply', action: 'settings' },
  provider_unreachable: { messageKey: 'errUnreachable', action: 'none' },
  context_limit: { messageKey: 'errContextLimit', action: 'newConversation' },
  budget_exceeded: { messageKey: 'errBudget', action: 'settings' },
  request_budget_exceeded: { messageKey: 'errRequestBudget', action: 'settings' },
  insufficient_credits: { messageKey: 'errInsufficientCredits', action: 'credits' },
  consent_required: { messageKey: 'errConsent', action: 'settings' },
  offline: { messageKey: 'errOffline', action: 'none' },
  forbidden: { messageKey: 'errForbidden', action: 'none' },
  unauthorized: { messageKey: 'errUnauthorized', action: 'none' },
  network: { messageKey: 'errNetwork', action: 'none' },
  internal: { messageKey: 'errInternal', action: 'none' },
  invalid_request: { messageKey: 'errInternal', action: 'none', useServerMessage: true },
  cancelled: { messageKey: null, action: 'none' },
};

/** The name the Flo Credits provider carries in failures. */
const FLO_CREDITS_NAME = 'Flo Credits';

/** `provider` is the failing provider's name; another provider's empty account is not Flo Credits. */
export function aiErrorPresentation(code: string, provider?: string): AiErrorPresentation {
  if (code === 'insufficient_credits' && provider && provider !== FLO_CREDITS_NAME) {
    return { messageKey: 'errInternal', action: 'settings', useServerMessage: true };
  }
  return (
    PRESENTATIONS[code] ?? { messageKey: 'errInternal', action: 'none', useServerMessage: true }
  );
}
