/** Query parameter that makes a repeated open of the same search count as a new request. */
export const SEARCH_STAMP_PARAM = 'opened';

/** Screen link that pre-fills the search box; `stamp` distinguishes repeated opens of one search. */
export function preparedScreenHref(screen: string, search: string, stamp: number): string {
  const query = `search=${encodeURIComponent(search)}&${SEARCH_STAMP_PARAM}=${stamp}`;
  return screen === 'categories' ? `/products?tab=categories&${query}` : `/${screen}?${query}`;
}

/** The pending search request in a URL, or null; the stamp changes on every new open. */
export function readSearchRequest(
  params: {
    get(name: string): string | null;
  } | null,
): { search: string; stamp: string } | null {
  const search = params?.get('search')?.trim();
  if (!search) return null;
  return { search, stamp: params?.get(SEARCH_STAMP_PARAM) ?? '' };
}
