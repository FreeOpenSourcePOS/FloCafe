'use client';

import { useTranslations } from 'use-intl';
import { Button } from '@/components/ui/button';

/**
 * "Select all" and "Clear" for a list of checkboxes. Sensitive options are never selected for the
 * user; one ticked by hand stays ticked until Clear.
 */
export function SelectAllControl<T extends string>({
  options,
  sensitive = [],
  selected,
  onChange,
}: {
  options: readonly T[];
  sensitive?: readonly T[];
  selected: readonly T[];
  onChange: (next: T[]) => void;
}) {
  const t = useTranslations('common');
  const missing = options.filter(
    (option) => !selected.includes(option) && !sensitive.includes(option),
  );
  return (
    <div className="flex flex-wrap gap-2 py-1">
      <Button
        type="button"
        size="sm"
        variant="outline"
        disabled={missing.length === 0}
        onClick={() => onChange([...selected, ...missing])}
      >
        {t('selectAll')}
      </Button>
      <Button
        type="button"
        size="sm"
        variant="outline"
        disabled={selected.length === 0}
        onClick={() => onChange([])}
      >
        {t('clear')}
      </Button>
    </div>
  );
}
