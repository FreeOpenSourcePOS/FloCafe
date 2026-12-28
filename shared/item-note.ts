/** Whether staff screens offer the free-text input for a new per-item prep note. */
export const ITEM_NOTE_MODES = ['always', 'without_options', 'never'] as const;

export type ItemNoteMode = (typeof ITEM_NOTE_MODES)[number];

export function isItemNoteMode(value: unknown): value is ItemNoteMode {
  return ITEM_NOTE_MODES.some((option) => option === value);
}

export function readItemNoteSettings(settings: Record<string, string | undefined>): {
  item_note_mode: ItemNoteMode;
} {
  const mode = settings.item_note_mode;
  return { item_note_mode: isItemNoteMode(mode) ? mode : 'always' };
}

/** A line that already has a note always keeps its input, so it can be read and cleared. */
export function showItemNoteInput(
  mode: ItemNoteMode,
  product: {
    variants?: readonly { is_active?: boolean | number | null }[] | null;
    addon_groups?:
      | readonly {
          is_active?: boolean | number | null;
          addons?: readonly { is_active?: boolean | number | null }[];
        }[]
      | null;
  },
  existingNote?: string | null,
): boolean {
  if (existingNote?.trim() || mode === 'always') return true;
  if (mode === 'never') return false;
  const hasVariants = (product.variants || []).some((variant) => Boolean(variant.is_active));
  const hasAddons = (product.addon_groups || []).some(
    (group) =>
      group.is_active !== false &&
      (!group.addons || group.addons.some((addon) => Boolean(addon.is_active))),
  );
  return !hasVariants && !hasAddons;
}
