import { useState } from 'react';

/** Tracks one in-flight save so its dialog can stay open and refuse a second submit. */
export function usePendingAction() {
  const [pending, setPending] = useState(false);
  // A set rather than the state above: a second submit can arrive before the next render.
  const [inFlight] = useState(new Set<true>());
  /** Call from the event handler; `event` is passed through to the action. */
  const run = async <E extends { preventDefault?: () => void } | undefined = undefined>(
    action: (event: E) => unknown,
    event?: E,
  ) => {
    if (inFlight.size) {
      event?.preventDefault?.();
      return;
    }
    inFlight.add(true);
    setPending(true);
    try {
      await action(event as E);
    } finally {
      inFlight.clear();
      setPending(false);
    }
  };
  return [pending, run] as const;
}
