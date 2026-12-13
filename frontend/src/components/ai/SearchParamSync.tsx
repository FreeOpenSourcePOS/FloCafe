'use client';

import { useEffect } from 'react';
import { useSearchParams } from 'next/navigation';

/** Hands the `search` query parameter to a screen's search box (Copilot cards open screens this way). */
export function SearchParamSync({ onSearch }: { onSearch: (value: string) => void }) {
  const search = useSearchParams()?.get('search')?.trim();
  useEffect(() => {
    if (search) onSearch(search);
  }, [search, onSearch]);
  return null;
}
