'use client';

import { useCallback } from 'react';
import { useLocale } from 'use-intl';
import type { AiUiFigure } from '@shared/ai-ui';
import { useFormatCurrency } from '@/hooks/useFormatCurrency';

export const isFigure = (v: unknown): v is AiUiFigure =>
  typeof v === 'object' &&
  v !== null &&
  (v as AiUiFigure).bound === true &&
  typeof (v as AiUiFigure).kind === 'string';

/** Cells and figures as display text: money follows the store's regional settings. */
export function useFigureFormat() {
  const formatMoney = useFormatCurrency();
  const locale = useLocale();
  return useCallback(
    (cell: unknown): string => {
      if (typeof cell === 'string') return cell;
      if (!isFigure(cell)) return '';
      const n = Number(cell.value);
      if (cell.kind === 'text' || !Number.isFinite(n)) return String(cell.value ?? '');
      if (cell.kind === 'money') return formatMoney(n);
      const text = new Intl.NumberFormat(locale, { maximumFractionDigits: 2 }).format(n);
      return cell.kind === 'percent' ? `${text}%` : text;
    },
    [formatMoney, locale],
  );
}

export const asText = (v: unknown): string => (typeof v === 'string' ? v : '');
export const asList = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
export const asRecord = (v: unknown): Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
