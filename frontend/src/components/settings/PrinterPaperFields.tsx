'use client';

import { useId, useState } from 'react';
import { useTranslations } from 'use-intl';
import type { PrinterTextSize } from '@print/text-size';
import {
  chooseColumns,
  chooseRoll,
  chooseType,
  columnsOf,
  COLUMN_CHOICES,
  EPSON_PROFILE_ID,
  GENERIC_TYPE,
  IMPACT_PROFILE_ID,
  impactWidthTooWide,
  paperRollOf,
  SHIPPED_PROFILE_IDS,
  typeOptionOf,
  XPRINTER_PROFILE_ID,
  type PaperChoice,
  type PaperFields,
} from '@/lib/printer-paper-size';
import { cn } from '@/lib/utils';

const selectClass =
  'w-full px-3 py-2 text-sm border border-border rounded-lg outline-none focus:ring-2 focus:ring-brand';
const labelClass = 'block text-xs text-muted-foreground mb-1';

interface PrinterPaperFieldsProps {
  form: PaperFields & { text_size: PrinterTextSize };
  choice: PaperChoice;
  isNew: boolean;
  /** Name of the saved profile, for one FloCafe does not ship. */
  savedProfileName: string | null;
  onChange: (patch: Partial<PaperFields & { text_size: PrinterTextSize }>) => void;
  onChoice: (choice: PaperChoice) => void;
}

export function PrinterPaperFields({
  form,
  choice,
  isNew,
  savedProfileName,
  onChange,
  onChoice,
}: PrinterPaperFieldsProps) {
  const t = useTranslations('settings');
  const id = useId();
  const roll = paperRollOf(form.paper_width);
  const columns = columnsOf(form.paper_width);
  const isImpact = form.profile_id === IMPACT_PROFILE_ID;
  const tooWide = impactWidthTooWide(form);
  const [advancedOpen, setAdvancedOpen] = useState(tooWide);

  const apply = (result: { fields: PaperFields; choice: PaperChoice }) => {
    if (impactWidthTooWide(result.fields)) setAdvancedOpen(true);
    onChange(result.fields);
    onChoice(result.choice);
  };

  return (
    <>
      {!isImpact && (
        <div className="md:col-span-2" role="group" aria-labelledby={`${id}-size`}>
          <span id={`${id}-size`} className={labelClass}>
            {t('paperSize')}
          </span>
          <div className="grid grid-cols-2 gap-2">
            {([58, 80] as const).map((size) => (
              <button
                key={size}
                type="button"
                aria-pressed={roll === size}
                onClick={() => apply(chooseRoll(form, choice, size))}
                className={cn(
                  'min-h-11 rounded-lg border px-3 py-2 text-center focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand',
                  roll === size
                    ? 'border-brand bg-brand/5 text-foreground dark:bg-brand-light/45'
                    : 'border-border text-muted-foreground hover:bg-muted',
                )}
              >
                <span className="block text-sm font-semibold tabular-nums">
                  {t('paperSizeMm', { size: String(size) })}
                </span>
                <span className="block text-xs">
                  {t(size === 58 ? 'paperSizeNarrow' : 'paperSizeWide')}
                </span>
              </button>
            ))}
          </div>
        </div>
      )}

      <div className="md:col-span-2">
        <label htmlFor={`${id}-type`} className={labelClass}>
          {t('printerProfile')}
        </label>
        <select
          id={`${id}-type`}
          value={typeOptionOf(form.profile_id)}
          onChange={(e) => apply(chooseType(form, choice, e.target.value, isNew))}
          className={selectClass}
        >
          <option value="">{t('printerProfileAuto')}</option>
          {!isNew && form.profile_id && !SHIPPED_PROFILE_IDS.has(form.profile_id) && (
            <option value={form.profile_id}>{savedProfileName || form.profile_id}</option>
          )}
          <option value={EPSON_PROFILE_ID}>{t('printerProfileEpsonTm')}</option>
          {/* Brand name, the same in every language. */}
          <option value={XPRINTER_PROFILE_ID}>Xprinter</option>
          <option value={GENERIC_TYPE}>{t('printerProfileGeneric')}</option>
          <option value={IMPACT_PROFILE_ID}>{t('printerProfileImpact76')}</option>
        </select>
        {isImpact && (
          <p className={cn('mt-1 text-xs', tooWide ? 'text-amber-600' : 'text-muted-foreground')}>
            {t('printerProfileImpactHint')}
          </p>
        )}
        <p aria-live="polite" className="mt-1 text-xs text-muted-foreground tabular-nums">
          {t('printerCharsPerLineCurrent', { cols: String(columns) })}
        </p>
      </div>

      <div>
        <label htmlFor={`${id}-text`} className={labelClass}>
          {t('printerTextSize')}
        </label>
        <select
          id={`${id}-text`}
          value={form.text_size}
          onChange={(e) => onChange({ text_size: e.target.value as PrinterTextSize })}
          className={selectClass}
        >
          <option value="normal">{t('printerTextSizeNormal')}</option>
          <option value="large">{t('printerTextSizeLarge')}</option>
          <option value="extra_large">{t('printerTextSizeExtraLarge')}</option>
        </select>
      </div>

      <details
        className="md:col-span-2"
        open={advancedOpen}
        onToggle={(e) => setAdvancedOpen(e.currentTarget.open)}
      >
        <summary className="min-h-11 cursor-pointer py-3 text-sm font-medium text-foreground">
          {t('printerAdvanced')}
        </summary>
        <label htmlFor={`${id}-columns`} className={labelClass}>
          {t('printerCharsPerLine')}
        </label>
        <select
          id={`${id}-columns`}
          value={`cols-${columns}`}
          onChange={(e) => apply(chooseColumns(form, choice, e.target.value))}
          className={cn(selectClass, 'tabular-nums')}
        >
          {COLUMN_CHOICES.map((cols) => (
            <option key={cols} value={`cols-${cols}`}>
              {cols}
            </option>
          ))}
        </select>
      </details>
    </>
  );
}
