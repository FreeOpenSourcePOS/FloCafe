import { AiError } from '../../ai-error';

/** Concurrent chat turns one user may have in flight. */
export const AI_MAX_CONCURRENT_TURNS_PER_USER = 3;

const active = new Map<string, number>();

/** Claims a turn slot for the user; call the returned release exactly once when the turn ends. */
export function acquireTurnSlot(userId: string, limit = AI_MAX_CONCURRENT_TURNS_PER_USER) {
  const count = active.get(userId) ?? 0;
  if (count >= limit) {
    throw new AiError(429, 'Too many AI requests are running. Wait for one to finish.');
  }
  active.set(userId, count + 1);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    const left = (active.get(userId) ?? 1) - 1;
    if (left <= 0) active.delete(userId);
    else active.set(userId, left);
  };
}
