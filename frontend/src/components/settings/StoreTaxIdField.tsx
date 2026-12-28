import { useTranslations } from 'use-intl';
import { Ltr } from '@/components/layout/Ltr';
import { getCountryByCode } from '@/lib/countries';

/** Countries where every business has this ID, registered for the tax or not. */
const TAX_ID_WITHOUT_REGISTRATION: ReadonlySet<string> = new Set(['NP']);

interface Props {
  countryCode: string;
  registered: boolean;
  value: string;
  editable: boolean;
  /** Expected format, when the entered value does not match it. */
  warning: string | null;
  onChange: (value: string) => void;
}

export function StoreTaxIdField({
  countryCode,
  registered,
  value,
  editable,
  warning,
  onChange,
}: Props) {
  const t = useTranslations('settings');
  if (!registered && !TAX_ID_WITHOUT_REGISTRATION.has(countryCode)) {
    return <div className="hidden md:block" />;
  }
  const localName = getCountryByCode(countryCode)?.taxIdLabel;
  return (
    <div>
      <label htmlFor="store-tax-id-input" className="block text-sm text-muted-foreground mb-1">
        {t('taxIdLabel')}
        {localName ? ` (${localName})` : ''}
      </label>
      {editable ? (
        <>
          <input
            id="store-tax-id-input"
            type="text"
            value={value}
            onChange={(e) => onChange(e.target.value)}
            placeholder={t('taxIdPlaceholder')}
            className="w-full px-3 py-2 text-sm border border-border rounded-lg outline-none focus:ring-2 focus:ring-brand"
            dir="ltr"
          />
          {warning ? (
            <p className="mt-1 text-xs text-amber-600">
              {t('taxIdFormatWarning', { country: countryCode, format: warning })}
            </p>
          ) : null}
        </>
      ) : (
        <p className="font-medium text-foreground">
          <Ltr>{value || '-'}</Ltr>
        </p>
      )}
    </div>
  );
}
