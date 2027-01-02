const SETTINGS_TAB_SETTLE_MS = 150;

/** Resolves once a tab has stayed open briefly, or at once when `signal` aborts. Reads sent with
 * the same signal after this never leave the browser for a tab that was only passed through. */
export function waitForTabSettle(signal: AbortSignal): Promise<void> {
  return new Promise<void>((resolve) => {
    const finish = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', finish);
      resolve();
    };
    const timer = setTimeout(finish, SETTINGS_TAB_SETTLE_MS);
    signal.addEventListener('abort', finish, { once: true });
  });
}
