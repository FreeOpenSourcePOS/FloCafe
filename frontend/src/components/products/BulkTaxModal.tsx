'use client';

import { X } from 'lucide-react';
import { useTranslations } from 'use-intl';
import { Button } from '@/components/ui/button';
import { Overlay } from '@/components/ui/overlay';

/** Assigns one tax category to every product that still lacks one. */
export default function BulkTaxModal({
  count,
  options,
  value,
  onChange,
  applying,
  onApply,
  onClose,
}: {
  count: number;
  options: { id: string | number; label: string }[];
  value: string;
  onChange: (value: string) => void;
  applying: boolean;
  onApply: () => void;
  onClose: () => void;
}) {
  const t = useTranslations('products');
  const tCommon = useTranslations('common');
  return (
    <Overlay
      onEscape={applying ? undefined : onClose}
      className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4"
    >
      <div className="bg-card rounded-2xl p-6 w-full max-w-md">
        <div className="flex justify-between items-center mb-4">
          <h2 className="text-lg font-bold">{t('assignTaxCategory')}</h2>
          <button
            onClick={onClose}
            aria-label={tCommon('close')}
            className="text-gray-400 hover:text-muted-foreground"
          >
            <X size={20} />
          </button>
        </div>
        {count === 0 ? (
          <p className="text-sm text-muted-foreground">{t('taxAllAssigned')}</p>
        ) : (
          <>
            <p className="text-sm text-muted-foreground mb-4">{t('taxBulkBody', { count })}</p>
            <label className="block text-sm font-medium text-foreground mb-1">
              {t('taxRateGroupLabel')}
            </label>
            <select
              value={value}
              onChange={(e) => onChange(e.target.value)}
              className="w-full px-3 py-2 border border-gray-300 dark:border-border rounded-lg focus:ring-2 focus:ring-brand outline-none mb-5"
            >
              <option value="">{t('selectPlaceholder')}</option>
              {options.map((option) => (
                <option key={option.id} value={option.id}>
                  {option.label}
                </option>
              ))}
            </select>
            <div className="flex justify-end gap-2">
              <Button variant="outline" onClick={onClose}>
                {tCommon('cancel')}
              </Button>
              <Button onClick={onApply} disabled={!value || applying}>
                {applying ? t('csvImporting') : t('taxApplyToProducts', { count })}
              </Button>
            </div>
          </>
        )}
      </div>
    </Overlay>
  );
}
