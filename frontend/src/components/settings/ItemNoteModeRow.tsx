'use client';

import { useState } from 'react';
import toast from 'react-hot-toast';
import { useTranslations } from 'use-intl';
import api from '@/lib/api';
import { ITEM_NOTE_MODES, type ItemNoteMode } from '@/lib/item-note';
import { rememberItemNoteMode, useStoredItemNoteMode } from '@/hooks/useItemNoteMode';
import { useAuthStore } from '@/store/auth';
import { SettingsControlRow } from '@/components/settings/SettingsSectionCard';

export function ItemNoteModeRow({ disabled }: { disabled: boolean }) {
  const t = useTranslations('settings');
  const tenantId = useAuthStore((s) => s.currentTenant?.id);
  const stored = useStoredItemNoteMode();
  const [chosen, setChosen] = useState<ItemNoteMode | undefined>();
  const [saving, setSaving] = useState(false);
  const value = chosen ?? stored;

  const save = async (next: ItemNoteMode) => {
    const previous = value;
    setChosen(next);
    setSaving(true);
    try {
      await api.put('/settings/item_note_mode', { value: next });
      rememberItemNoteMode(tenantId, next);
    } catch {
      setChosen(previous);
      toast.error(t('saveFailed'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <SettingsControlRow
      divided
      data-setting-section="pos-item-notes"
      className="rounded-lg"
      title={t('itemNoteModeLabel')}
      description={t('itemNoteModeHint')}
      control={
        <select
          data-testid="setting-item-note-mode"
          aria-label={t('itemNoteModeLabel')}
          value={value ?? ''}
          disabled={disabled || saving || value === undefined}
          onChange={(e) => void save(e.target.value as ItemNoteMode)}
          className="w-64 max-w-full px-3 py-1.5 text-sm border border-border rounded-lg outline-none focus:ring-1 focus:ring-brand bg-card"
        >
          {value === undefined && <option value="">—</option>}
          {ITEM_NOTE_MODES.map((mode) => (
            <option key={mode} value={mode}>
              {t(
                `itemNoteMode_${mode}` as
                  | 'itemNoteMode_always'
                  | 'itemNoteMode_without_options'
                  | 'itemNoteMode_never',
              )}
            </option>
          ))}
        </select>
      }
    />
  );
}
