'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import axios from 'axios';
import api from '@/lib/api';
import type { AuditEntry } from '@shared/audit';
import { auditSearchString, type AuditQuery } from '@/lib/audit';

export type AuditLoadError = 'no_open_shift' | 'regional_not_configured' | 'failed';

type Page = {
  key: string;
  entries: AuditEntry[];
  cursor: string | null;
  error: AuditLoadError | null;
};

function classify(error: unknown): AuditLoadError {
  const code = axios.isAxiosError(error) ? error.response?.data?.code : null;
  return code === 'no_open_shift' || code === 'regional_not_configured' ? code : 'failed';
}

/** Keyset-paginated audit entries for one filter. A newer filter supersedes older responses. */
export function useAuditEntries(query: AuditQuery, pageSize = 50) {
  const queryString = auditSearchString(query);
  const [refreshKey, setRefreshKey] = useState(0);
  const key = `${queryString}#${refreshKey}#${pageSize}`;
  const [page, setPage] = useState<Page>({ key: '', entries: [], cursor: null, error: null });
  const [loadingMore, setLoadingMore] = useState(false);
  const activeKey = useRef(key);

  useEffect(() => {
    activeKey.current = key;
    const controller = new AbortController();
    const params = new URLSearchParams(queryString);
    params.set('limit', String(pageSize));
    api
      .get(`/audit?${params.toString()}`, { signal: controller.signal })
      .then(({ data }) => {
        if (activeKey.current !== key) return;
        setPage({ key, entries: data.entries, cursor: data.next_cursor, error: null });
      })
      .catch((error) => {
        if (activeKey.current !== key || axios.isCancel(error)) return;
        setPage({ key, entries: [], cursor: null, error: classify(error) });
      });
    return () => controller.abort();
  }, [key, queryString, pageSize]);

  const loading = page.key !== key;
  const cursor = loading ? null : page.cursor;

  const loadMore = useCallback(async () => {
    if (!cursor || loadingMore) return;
    setLoadingMore(true);
    try {
      const params = new URLSearchParams(queryString);
      params.set('limit', String(pageSize));
      params.set('cursor', cursor);
      const { data } = await api.get(`/audit?${params.toString()}`);
      setPage((current) =>
        current.key === key && current.cursor === cursor
          ? {
              ...current,
              entries: [...current.entries, ...data.entries],
              cursor: data.next_cursor,
            }
          : current,
      );
    } catch (error) {
      setPage((current) =>
        current.key === key ? { ...current, error: classify(error) } : current,
      );
    } finally {
      setLoadingMore(false);
    }
  }, [cursor, key, loadingMore, pageSize, queryString]);

  return {
    entries: loading ? [] : page.entries,
    error: loading ? null : page.error,
    hasMore: Boolean(cursor),
    loading,
    loadingMore,
    loadMore,
    refresh: useCallback(() => setRefreshKey((value) => value + 1), []),
  };
}
