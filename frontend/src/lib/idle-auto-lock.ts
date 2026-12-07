export const IDLE_ACTIVITY_EVENTS = [
  'pointerdown',
  'keydown',
  'touchstart',
  'wheel',
  'mousemove',
] as const;

export interface IdleActivityTarget {
  addEventListener: (
    type: string,
    listener: EventListener,
    options?: AddEventListenerOptions | boolean,
  ) => void;
  removeEventListener: (
    type: string,
    listener: EventListener,
    options?: EventListenerOptions | boolean,
  ) => void;
}

/**
 * Registers idle-activity listeners in capture phase so bubble-phase key containment
 * (such as the open Command Palette calling stopPropagation on document) still resets
 * the auto-lock idle timer while user input is active.
 */
export function attachIdleActivityListeners(
  target: IdleActivityTarget,
  onActivity: () => void,
): () => void {
  const listener: EventListener = () => onActivity();
  for (const eventName of IDLE_ACTIVITY_EVENTS) {
    target.addEventListener(eventName, listener, { passive: true, capture: true });
  }
  return () => {
    for (const eventName of IDLE_ACTIVITY_EVENTS) {
      target.removeEventListener(eventName, listener, { capture: true });
    }
  };
}
