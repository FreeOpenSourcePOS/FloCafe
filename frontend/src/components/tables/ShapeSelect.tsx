'use client';

import { useTranslations } from 'use-intl';
import { TABLE_SHAPES, type TableShape } from '@shared/table-layout';
import { Select } from '@/components/ui/select';

const LABELS = { square: 'shapeSquare', rectangle: 'shapeRectangle', round: 'shapeRound' } as const;

/** Table shape choice; empty follows the seating capacity. `keepLabel` adds a "no change" option. */
export function ShapeSelect({
  id,
  value,
  onChange,
  keepLabel,
}: {
  id: string;
  value: TableShape | '' | 'keep';
  onChange: (value: TableShape | '' | 'keep') => void;
  keepLabel?: string;
}) {
  const t = useTranslations('tables');
  return (
    <Select
      id={id}
      value={value}
      onChange={(event) => onChange(event.target.value as TableShape | '' | 'keep')}
      className="border-border bg-background"
    >
      {keepLabel && <option value="keep">{keepLabel}</option>}
      <option value="">{t('shapeAuto')}</option>
      {TABLE_SHAPES.map((shape) => (
        <option key={shape} value={shape}>
          {t(LABELS[shape])}
        </option>
      ))}
    </Select>
  );
}
