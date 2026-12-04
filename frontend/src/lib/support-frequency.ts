export const SUPPORT_PROMPT_INTERVAL_MS = 30 * 24 * 60 * 60 * 1000;

export type SupportPromptState = {
  lastPromptAt: number | null;
  promptedVersion: string | null;
  dontRemind: boolean;
};

export function shouldShowSupportPrompt(
  state: SupportPromptState,
  version: string,
  now: number,
): boolean {
  if (!version || state.dontRemind || state.promptedVersion === version) return false;
  return state.lastPromptAt === null || now - state.lastPromptAt >= SUPPORT_PROMPT_INTERVAL_MS;
}
