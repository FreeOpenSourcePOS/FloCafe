'use client';

import { useTranslations } from 'use-intl';
import { useItemNoteMode } from '@/hooks/useItemNoteMode';
import { showItemNoteInput } from '@/lib/item-note';
import type { Product } from '@/lib/types';

/** The inline prep note of a line picked in the orders screen's add-items dialog. */
export function OrderSelectionNote({
  item,
  onChange,
}: {
  item: { product: Product; special_instructions: string };
  onChange: (note: string) => void;
}) {
  const t = useTranslations('orders');
  const mode = useItemNoteMode();
  if (!showItemNoteInput(mode, item.product, item.special_instructions)) return null;
  return (
    <input
      type="text"
      placeholder={t('notesOptional')}
      value={item.special_instructions}
      maxLength={100}
      onChange={(e) => onChange(e.target.value.slice(0, 100))}
      className="w-full text-xs text-muted-foreground bg-transparent border-0 p-0 focus:outline-none placeholder:text-muted-foreground/60"
    />
  );
}
