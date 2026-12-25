'use client';

import { useEffect, useState } from 'react';
import api from '@/lib/api';
import { isItemNoteMode, type ItemNoteMode } from '@/lib/item-note';
import { useAuthStore } from '@/store/auth';

// Last value seen per tenant, so a reopened customizer does not flash a hidden field.
const lastSeen = new Map<number | undefined, ItemNoteMode>();

/** Saves the store's item note mode; the next screen to open reads it. */
export function rememberItemNoteMode(tenantId: number | undefined, mode: ItemNoteMode): void {
  lastSeen.set(tenantId, mode);
}

/** The store's item note mode: undefined while it is read, null when that failed. */
export function useStoredItemNoteMode(provided?: ItemNoteMode): ItemNoteMode | null | undefined {
  const tenantId = useAuthStore((s) => s.currentTenant?.id);
  const [fetched, setFetched] = useState<ItemNoteMode | null | undefined>(() =>
    lastSeen.get(tenantId),
  );

  useEffect(() => {
    if (provided !== undefined) return;
    let cancelled = false;
    api
      .get('/settings/item-notes')
      .then(({ data }) => {
        if (cancelled || !isItemNoteMode(data?.item_note_mode)) return;
        lastSeen.set(tenantId, data.item_note_mode);
        setFetched(data.item_note_mode);
      })
      .catch(() => {
        // Keeps the last known value; the note field stays available by default.
        if (!cancelled) setFetched((known) => known ?? null);
      });
    return () => {
      cancelled = true;
    };
  }, [provided, tenantId]);

  return provided ?? fetched;
}

/** The store's item note mode. Pass `provided` to skip the fetch; unknown reads as 'always'. */
export function useItemNoteMode(provided?: ItemNoteMode): ItemNoteMode {
  return useStoredItemNoteMode(provided) ?? 'always';
}
