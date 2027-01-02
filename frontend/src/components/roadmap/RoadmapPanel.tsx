'use client';

import { useEffect, useRef, useState } from 'react';
import { ArrowUp, Search, X } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'use-intl';
import toast from 'react-hot-toast';
import type { AxiosInstance } from 'axios';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { SheetTitle } from '@/components/ui/sheet';
import { Skeleton } from '@/components/ui/skeleton';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useFormatDate } from '@/hooks/useFormatDate';
import api from '@/lib/api';
import { tenantCan } from '@/lib/permissions';
import { cn } from '@/lib/utils';
import { useAuthStore } from '@/store/auth';
import {
  ROADMAP_GROUPS,
  ROADMAP_SEARCH_MAX,
  type RoadmapAccess,
  type RoadmapErrorCode,
  type RoadmapGroup,
  type RoadmapItem,
  type RoadmapPage,
  type RoadmapVoteResult,
} from '../../../../shared/roadmap';

const SEARCH_DEBOUNCE_MS = 300;
const CLOUD_SETTINGS_HREF =
  '/settings?tab=privacy&section=cloud-services&fallback=privacy-telemetry';
const VOTE_ERROR_CODES = [
  'cloud_off',
  'offline',
  'unreachable',
  'feature_not_found',
  'voting_closed',
  'vote_limit_reached',
  'rate_limited',
] as const satisfies readonly RoadmapErrorCode[];

type Query = { group: RoadmapGroup; q: string; page: number; attempt: number };
type Result = { query: Query; data: RoadmapPage | null; countsLater: boolean };

export type RoadmapPanelProps = {
  client?: AxiosInstance;
  prefix?: string;
  /** Standalone screens pass this; the POS reads it from the auth store. */
  canManageCloud?: boolean;
  /** False where there is no settings page to open. */
  offerSettings?: boolean;
  /** False where typing must reach window, e.g. to hold off an auto-lock. */
  swallowKeys?: boolean;
};

export function RoadmapPanel({
  onClose,
  client = api,
  prefix = '',
  canManageCloud,
  offerSettings = true,
  swallowKeys = true,
}: RoadmapPanelProps & { onClose: () => void }) {
  const t = useTranslations('roadmap');
  const router = useRouter();
  const { formatDate } = useFormatDate();
  const storeCanManage = useAuthStore((s) => tenantCan(s.currentTenant, 'cloud.manage'));
  const canManage = canManageCloud ?? storeCanManage;
  const [search, setSearch] = useState('');
  const [query, setQuery] = useState<Query>({ group: 'vote', q: '', page: 1, attempt: 0 });
  const [result, setResult] = useState<Result | null>(null);
  const [pending, setPending] = useState<ReadonlySet<string>>(new Set());
  const pendingRef = useRef(new Set<string>());
  const listRef = useRef<HTMLDivElement>(null);

  // Keeps POS shortcuts and the barcode scanner, which listen on window, quiet while open.
  useEffect(() => {
    if (!swallowKeys) return;
    const swallow = (event: KeyboardEvent) => event.stopPropagation();
    document.addEventListener('keydown', swallow);
    return () => document.removeEventListener('keydown', swallow);
  }, [swallowKeys]);

  useEffect(() => {
    const q = search.trim();
    const timer = window.setTimeout(() => {
      setQuery((current) => (current.q === q ? current : { ...current, q, page: 1 }));
    }, SEARCH_DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [search]);

  useEffect(() => {
    let active = true;
    const { group, q, page } = query;
    client
      .get<RoadmapPage>(`${prefix}/roadmap`, { params: { group, q, page } })
      .then(({ data }) => {
        if (!active) return;
        const from = data.votes_count_from;
        setResult({ query, data, countsLater: from !== null && Date.parse(from) > Date.now() });
      })
      .catch(() => {
        if (active) setResult({ query, data: null, countsLater: false });
      });
    return () => {
      active = false;
    };
  }, [query, client, prefix]);

  const loading = result?.query !== query;
  const data = loading ? null : result.data;
  const failed = !loading && result.data === null;
  const access: RoadmapAccess | undefined = result?.data?.access;

  const patchItem = (id: string, patch: Partial<RoadmapItem>, nextAccess?: RoadmapAccess) => {
    setResult((current) =>
      current?.data
        ? {
            ...current,
            data: {
              ...current.data,
              access: nextAccess ?? current.data.access,
              items: current.data.items.map((item) =>
                item.id === id ? { ...item, ...patch } : item,
              ),
            },
          }
        : current,
    );
  };

  const vote = async (item: RoadmapItem) => {
    if (pendingRef.current.has(item.id)) return;
    pendingRef.current.add(item.id);
    setPending(new Set(pendingRef.current));
    const voted = !item.voted;
    patchItem(item.id, {
      voted,
      store_count:
        item.store_count === null ? null : Math.max(0, item.store_count + (voted ? 1 : -1)),
    });
    try {
      const { data: reply } = await client.put<RoadmapVoteResult>(
        `${prefix}/roadmap/${encodeURIComponent(item.id)}/vote`,
        { voted },
      );
      patchItem(item.id, { voted: reply.voted, store_count: reply.store_count });
    } catch (error) {
      const raw = (error as { response?: { data?: { code?: string } } }).response?.data?.code;
      const code = VOTE_ERROR_CODES.find((known) => known === raw);
      patchItem(
        item.id,
        { voted: item.voted, store_count: item.store_count },
        code === 'cloud_off' || code === 'offline' || code === 'unreachable' ? code : undefined,
      );
      toast.error(t(code ? `errors.${code}` : 'errors.generic'));
    } finally {
      pendingRef.current.delete(item.id);
      setPending(new Set(pendingRef.current));
    }
  };

  const goToPage = (page: number) => {
    if (listRef.current) listRef.current.scrollTop = 0;
    setQuery((current) => ({ ...current, page }));
  };

  const retry = () => setQuery((current) => ({ ...current, attempt: current.attempt + 1 }));

  return (
    <>
      <div className="flex items-center justify-between gap-2 px-4 pt-2">
        <SheetTitle className="text-lg">{t('title')}</SheetTitle>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="touch-target"
          aria-label={t('close')}
          onClick={onClose}
        >
          <X aria-hidden="true" />
        </Button>
      </div>

      <Tabs
        value={query.group}
        onValueChange={(value) => {
          if (listRef.current) listRef.current.scrollTop = 0;
          setQuery((current) => ({
            ...current,
            group: value as RoadmapGroup,
            q: search.trim(),
            page: 1,
          }));
        }}
        className="min-h-0 flex-1 gap-0"
      >
        <div className="space-y-2 border-b border-border px-4 py-2">
          <div className="relative">
            <Search
              size={16}
              aria-hidden="true"
              className="pointer-events-none absolute start-3 top-1/2 -translate-y-1/2 text-muted-foreground"
            />
            <Input
              type="search"
              value={search}
              maxLength={ROADMAP_SEARCH_MAX}
              onChange={(event) => setSearch(event.target.value)}
              aria-label={t('search')}
              placeholder={t('search')}
              className="h-11 ps-9"
            />
          </div>
          <TabsList className="h-auto w-full">
            {ROADMAP_GROUPS.map((group) => (
              <TabsTrigger key={group} value={group} className="min-h-11">
                {t(`tabs.${group}` as 'tabs.vote' | 'tabs.planned' | 'tabs.shipped')}
              </TabsTrigger>
            ))}
          </TabsList>
        </div>

        <TabsContent
          value={query.group}
          ref={listRef}
          data-testid="roadmap-list"
          className="min-h-0 space-y-3 overflow-y-auto p-4"
        >
          {access && access !== 'open' && (
            <div
              role="status"
              data-testid="roadmap-notice"
              className="space-y-2 rounded-lg border border-border bg-muted p-3 text-sm"
            >
              {access === 'cloud_off' && (
                <>
                  <p>{t(canManage ? 'cloudOffManager' : 'cloudOffStaff')}</p>
                  {canManage && offerSettings && (
                    <Button
                      type="button"
                      className="min-h-11"
                      onClick={() => {
                        onClose();
                        router.push(CLOUD_SETTINGS_HREF);
                      }}
                    >
                      {t('openSettings')}
                    </Button>
                  )}
                </>
              )}
              {access === 'offline' && <p>{t('offlineNotice')}</p>}
              {access === 'unreachable' && (
                <>
                  <p>{t('unreachableNotice')}</p>
                  <Button type="button" variant="outline" className="min-h-11" onClick={retry}>
                    {t('tryAgain')}
                  </Button>
                </>
              )}
            </div>
          )}

          {!loading && result.countsLater && data?.votes_count_from && (
            <p className="text-sm text-muted-foreground">
              {t('countsFrom', { date: formatDate(data.votes_count_from) })}
            </p>
          )}

          {loading && (
            <div role="status" aria-label={t('loading')} className="space-y-3">
              {[0, 1, 2].map((row) => (
                <Skeleton key={row} className="h-20 w-full" />
              ))}
            </div>
          )}

          {failed && (
            <div role="alert" className="space-y-2 py-6 text-center text-sm">
              <p>{t('loadFailed')}</p>
              <Button type="button" variant="outline" className="min-h-11" onClick={retry}>
                {t('tryAgain')}
              </Button>
            </div>
          )}

          {data && data.items.length === 0 && (
            <p className="py-6 text-center text-sm text-muted-foreground">
              {t(query.q ? 'noMatches' : access === 'cloud_off' ? 'emptyCloudOff' : 'empty')}
            </p>
          )}

          {data && data.items.length > 0 && (
            <ul className="space-y-3">
              {data.items.map((item) => (
                <li
                  key={item.id}
                  data-testid={`roadmap-item-${item.id}`}
                  className="flex items-start gap-3 rounded-lg border border-border p-3"
                >
                  <div className="min-w-0 flex-1 space-y-1 break-words">
                    <h3 dir="auto" className="font-medium">
                      {item.title}
                    </h3>
                    <p dir="auto" className="text-sm text-muted-foreground">
                      {item.summary}
                    </p>
                    {item.note && (
                      <p dir="auto" className="text-sm">
                        {item.note}
                      </p>
                    )}
                    <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                      <span dir="auto">{item.category}</span>
                      {item.status === 'in_progress' && (
                        <span className="rounded-full bg-brand-light px-2 py-0.5 font-medium text-brand">
                          {t('inProgress')}
                        </span>
                      )}
                    </div>
                  </div>
                  {item.can_vote ? (
                    <Button
                      type="button"
                      variant="outline"
                      aria-pressed={item.voted}
                      aria-label={t('upvote', { title: item.title })}
                      aria-describedby={
                        item.store_count === null ? undefined : `roadmap-count-${item.id}`
                      }
                      // aria-disabled while saving, so keyboard focus stays on the button.
                      aria-disabled={pending.has(item.id)}
                      disabled={access !== 'open'}
                      onClick={() => void vote(item)}
                      className={cn(
                        'h-auto min-h-11 min-w-16 shrink-0 flex-col gap-0.5 px-2 py-1.5',
                        item.voted && 'border-brand bg-brand-light text-brand hover:text-brand',
                      )}
                    >
                      <ArrowUp aria-hidden="true" />
                      {item.store_count !== null && (
                        <span id={`roadmap-count-${item.id}`} className="text-xs tabular-nums">
                          {t('stores', { count: item.store_count })}
                        </span>
                      )}
                    </Button>
                  ) : (
                    item.store_count !== null && (
                      <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
                        {t('stores', { count: item.store_count })}
                      </span>
                    )
                  )}
                </li>
              ))}
            </ul>
          )}

          {data && data.total_pages > 1 && (
            <div className="flex items-center justify-between gap-2">
              <Button
                type="button"
                variant="outline"
                className="min-h-11"
                disabled={data.page <= 1}
                onClick={() => goToPage(data.page - 1)}
              >
                {t('previous')}
              </Button>
              <span className="text-sm text-muted-foreground tabular-nums">
                {t('pageOf', { page: data.page, total: data.total_pages })}
              </span>
              <Button
                type="button"
                variant="outline"
                className="min-h-11"
                disabled={data.page >= data.total_pages}
                onClick={() => goToPage(data.page + 1)}
              >
                {t('next')}
              </Button>
            </div>
          )}
        </TabsContent>
      </Tabs>

      <p className="border-t border-border p-4 text-xs text-muted-foreground">{t('footer')}</p>
    </>
  );
}
