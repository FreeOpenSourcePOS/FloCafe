'use client';

import { useEffect, type Dispatch, type SetStateAction } from 'react';
import { useSearchParams } from 'next/navigation';

type OrderFilters = { search: string; table: string; type: string };

/** Applies the `table` and `search` query parameters (deep links, Copilot cards) to the orders filters. */
export function OrdersTableQuerySync<F extends OrderFilters>({
  onFiltersChange,
}: {
  onFiltersChange: Dispatch<SetStateAction<F>>;
}) {
  const params = useSearchParams();
  const tableParam = params?.get('table')?.trim() || '';
  const searchParam = params?.get('search')?.trim() || '';

  useEffect(() => {
    onFiltersChange((prev) => {
      const type =
        tableParam !== '' && prev.type !== '' && prev.type !== 'dine_in' ? '' : prev.type;
      const search = searchParam || prev.search;
      if (prev.table === tableParam && prev.type === type && prev.search === search) return prev;
      return { ...prev, table: tableParam, type, search };
    });
  }, [tableParam, searchParam, onFiltersChange]);

  return null;
}
