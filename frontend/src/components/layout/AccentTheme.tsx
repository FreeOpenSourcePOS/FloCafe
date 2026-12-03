'use client';

import { useId, useSyncExternalStore } from 'react';
import { useAuthStore } from '@/store/auth';
import { accents, accentTokens, normalizeColor } from '@/lib/theme-palette.mjs';

const changed = 'flo:accent-changed';

function subscribe(callback: () => void) {
  window.addEventListener(changed, callback);
  window.addEventListener('storage', callback);
  return () => {
    window.removeEventListener(changed, callback);
    window.removeEventListener('storage', callback);
  };
}

function useAccent() {
  const userId = useAuthStore((state) => state.user?.id);
  const key = userId == null ? null : `flo-accent:user:${userId}`;
  const color = useSyncExternalStore(
    subscribe,
    () => {
      try {
        return key ? normalizeColor(localStorage.getItem(key)) : null;
      } catch {
        return null;
      }
    },
    () => null,
  );

  return {
    color,
    select(next: string | null) {
      if (!key) return;
      try {
        if (next) localStorage.setItem(key, next);
        else localStorage.removeItem(key);
        window.dispatchEvent(new Event(changed));
      } catch {
        // The existing theme remains active when browser storage is unavailable.
      }
    },
  };
}

export function AccentTheme() {
  const { color } = useAccent();
  const tokens = accentTokens(color);
  if (!tokens) return null;
  const declarations = Object.entries(tokens)
    .map(([key, value]) => `${key}:${value}`)
    .join(';');
  return <style>{`:root:root{${declarations}}`}</style>;
}

export function AccentThemePicker() {
  const { color, select } = useAccent();
  const pickerId = useId();
  return (
    <div className="mt-6 border-t border-border pt-5">
      <h3 className="font-medium text-foreground">Accent color</h3>
      <div className="mt-3 flex flex-wrap gap-2" role="group" aria-label="Accent color presets">
        {accents.map((accent) => (
          <button
            key={accent.color}
            type="button"
            aria-pressed={(color ?? accents[0].color) === accent.color}
            className="inline-flex min-h-10 items-center gap-2 rounded-lg border border-border px-3 text-sm aria-pressed:border-brand aria-pressed:bg-brand-light"
            onClick={() => select(accent.color === accents[0].color ? null : accent.color)}
          >
            <span
              aria-hidden="true"
              className="size-4 rounded-full border border-black/10"
              style={{ backgroundColor: accent.color }}
            />
            {accent.name}
          </button>
        ))}
      </div>
      <div className="mt-4 flex flex-wrap items-center gap-3">
        <label htmlFor={pickerId} className="text-sm text-foreground">
          Custom color
        </label>
        <input
          id={pickerId}
          type="color"
          value={color ?? accents[0].color}
          onChange={(event) => select(normalizeColor(event.currentTarget.value))}
          className="h-10 w-14 cursor-pointer rounded-md border border-border bg-card p-1"
        />
        <span className="font-mono text-sm text-muted-foreground">{color ?? accents[0].color}</span>
        <button
          type="button"
          onClick={() => select(null)}
          className="min-h-10 px-2 text-sm underline"
        >
          Reset to Blue
        </button>
      </div>
    </div>
  );
}
