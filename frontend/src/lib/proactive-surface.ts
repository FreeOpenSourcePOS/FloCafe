/**
 * One lock for every unprompted card or dialog, so two never show together. Claiming is
 * synchronous, so surfaces that settle at the same moment cannot both win.
 */
import { useEffect, useSyncExternalStore } from 'react';

export type ProactiveSurface = 'review' | 'revflo' | 'support' | 'diagnostics' | 'whats-new';

let holder: ProactiveSurface | null = null;
const listeners = new Set<() => void>();

function setHolder(next: ProactiveSurface | null): void {
  holder = next;
  for (const listener of listeners) listener();
}

export function claimProactiveSurface(surface: ProactiveSurface): boolean {
  if (holder === surface) return true;
  if (holder !== null) return false;
  setHolder(surface);
  return true;
}

export function releaseProactiveSurface(surface: ProactiveSurface): void {
  if (holder === surface) setHolder(null);
}

export function isProactiveSurfaceTaken(surface: ProactiveSurface): boolean {
  return holder !== null && holder !== surface;
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** True while this surface wants to show and holds the lock; it waits its turn otherwise. */
export function useProactiveSurface(surface: ProactiveSurface, wants: boolean): boolean {
  const current = useSyncExternalStore(
    subscribe,
    () => holder,
    () => null,
  );
  useEffect(() => {
    if (!wants) return;
    return () => releaseProactiveSurface(surface);
  }, [surface, wants]);
  useEffect(() => {
    if (wants && current === null) claimProactiveSurface(surface);
  }, [surface, wants, current]);
  return wants && current === surface;
}
