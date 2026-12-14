'use client';

import { useEffect } from 'react';
import { useSearchParams } from 'next/navigation';
import { readSearchRequest } from '@/lib/prepared-search';

/** Hands the `search` query parameter to a screen's search box (Copilot cards open screens this way). */
export function SearchParamSync({ onSearch }: { onSearch: (value: string) => void }) {
  const request = readSearchRequest(useSearchParams());
  const search = request?.search;
  const stamp = request?.stamp;
  // The stamp re-applies the search when the same one is opened again after the box was edited.
  useEffect(() => {
    if (search) onSearch(search);
  }, [search, stamp, onSearch]);
  return null;
}
