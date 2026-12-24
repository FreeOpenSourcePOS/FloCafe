import { isItemNoteMode } from '../../shared/item-note';
import { isPosCategorySort, isPosItemSort } from '../../shared/pos-sort';
import { isThemeMode } from '../title-bar-theme';

/** Fixed-choice settings written through the generic settings route. */
const CHOICE_SETTINGS = new Map<string, [(value: unknown) => boolean, string]>([
  ['theme_mode', [isThemeMode, 'Invalid theme_mode value']],
  ['pos_category_sort', [isPosCategorySort, 'pos_category_sort must be "saved" or "name"']],
  [
    'pos_item_sort',
    [isPosItemSort, 'pos_item_sort must be "saved", "name", "price_asc" or "price_desc"'],
  ],
  [
    'item_note_mode',
    [isItemNoteMode, 'item_note_mode must be "always", "without_options" or "never"'],
  ],
]);

export function choiceSettingError(key: string, value: unknown): string | null {
  const rule = CHOICE_SETTINGS.get(key);
  return rule && !rule[0](value) ? rule[1] : null;
}
