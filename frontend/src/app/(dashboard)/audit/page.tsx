'use client';

import { Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { Download, Filter, Search, Trash2 } from 'lucide-react';
import toast from 'react-hot-toast';
import { useTranslations } from 'use-intl';
import { AUDIT_DATE_PRESETS, AUDIT_QUICK_FILTERS, type AuditEntry } from '@shared/audit';
import { AuditEntryDrawer } from '@/components/audit/AuditEntryDrawer';
import { AuditFilterPanel, type AuditFacetData } from '@/components/audit/AuditFilterPanel';
import { AuditPruneDialog } from '@/components/audit/AuditPruneDialog';
import { useAuditEntries } from '@/components/audit/useAuditEntries';
import { useAuditLabels } from '@/components/audit/useAuditLabels';
import { Button } from '@/components/ui/button';
import { DatePickerInput } from '@/components/ui/date-picker-input';
import { Select } from '@/components/ui/select';
import { useFormatCurrency } from '@/hooks/useFormatCurrency';
import { useFormatDate } from '@/hooks/useFormatDate';
import api from '@/lib/api';
import {
  auditQueryFromSearch,
  auditSearchString,
  loadSavedAuditViews,
  quickFilterQuery,
  storeSavedAuditViews,
  type AuditQuery,
  type SavedAuditView,
} from '@/lib/audit';
import { downloadBlob } from '@/lib/download';
import { tenantCan } from '@/lib/permissions';
import { useAuthStore } from '@/store/auth';

const SEARCH_DEBOUNCE_MS = 300;

const SEVERITY_CLASS: Record<string, string> = {
  info: 'bg-muted text-muted-foreground',
  notable: 'bg-amber-500/15 text-amber-700 dark:text-amber-300',
  critical: 'bg-destructive/15 text-destructive',
};

function SearchBox({
  value,
  externalNavSeq,
  onSearch,
}: {
  value: string;
  externalNavSeq: number;
  onSearch: (next: string) => void;
}) {
  const tAudit = useTranslations('audit');
  const [draft, setDraft] = useState(value);
  const prevValueRef = useRef(value);
  const prevExternalNavSeqRef = useRef(externalNavSeq);
  const pendingEchoesRef = useRef<string[]>([]);
  const debounceTimerRef = useRef<number | null>(null);

  const clearDebounceTimer = useCallback(() => {
    if (debounceTimerRef.current !== null) {
      window.clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = null;
    }
  }, []);

  useEffect(() => {
    const externalReset = prevExternalNavSeqRef.current !== externalNavSeq;
    const valueChanged = prevValueRef.current !== value;
    prevExternalNavSeqRef.current = externalNavSeq;
    prevValueRef.current = value;

    if (externalReset) {
      clearDebounceTimer();
      pendingEchoesRef.current = [];
      // External in-app navigation (Clear Filters, saved view, quick filter) resyncs draft.
      // oxlint-disable-next-line react-hooks/set-state-in-effect
      setDraft(value);
      return;
    }

    if (!valueChanged) return;
    const echoIndex = pendingEchoesRef.current.indexOf(value);
    if (echoIndex !== -1) {
      pendingEchoesRef.current.splice(0, echoIndex + 1);
      return;
    }
    clearDebounceTimer();
    pendingEchoesRef.current = [];
    // Browser back/forward URL changes resync draft.
    // oxlint-disable-next-line react-hooks/set-state-in-effect
    setDraft(value);
  }, [clearDebounceTimer, externalNavSeq, value]);

  useEffect(() => {
    const trimmed = draft.trim();
    if (trimmed === value) {
      clearDebounceTimer();
      return;
    }
    clearDebounceTimer();
    debounceTimerRef.current = window.setTimeout(() => {
      debounceTimerRef.current = null;
      pendingEchoesRef.current.push(trimmed);
      onSearch(trimmed);
    }, SEARCH_DEBOUNCE_MS);
    return clearDebounceTimer;
  }, [clearDebounceTimer, draft, onSearch, value]);

  return (
    <div className="relative min-w-52 flex-1">
      <Search size={16} className="absolute start-3 top-2.5 text-muted-foreground" />
      <input
        type="search"
        dir="auto"
        maxLength={100}
        value={draft}
        onChange={(event) => setDraft(event.target.value)}
        placeholder={tAudit('searchPlaceholder')}
        aria-label={tAudit('searchPlaceholder')}
        className="h-9 w-full rounded-md border border-border bg-background pe-3 ps-9 text-sm"
      />
    </div>
  );
}

function AuditLog() {
  const tAudit = useTranslations('audit');
  const tCommon = useTranslations('common');
  const router = useRouter();
  const searchParams = useSearchParams();
  const query = auditQueryFromSearch(new URLSearchParams(searchParams?.toString() ?? ''));
  const queryString = auditSearchString(query);
  const labels = useAuditLabels();
  const { formatDateTime } = useFormatDate();
  const formatCurrency = useFormatCurrency();
  const { user, currentTenant } = useAuthStore();
  const userId = user?.id ?? '';
  const canExport = tenantCan(currentTenant, 'audit.export');
  const canViewSecurity = tenantCan(currentTenant, 'audit.security.view');
  const canPrune = canExport && currentTenant?.role === 'owner';

  const { entries, error, hasMore, loading, loadingMore, loadMore, refresh } =
    useAuditEntries(query);
  const [selected, setSelected] = useState<AuditEntry | null>(null);
  const [showFilters, setShowFilters] = useState(false);
  const [facets, setFacets] = useState<{ key: string; data: AuditFacetData } | null>(null);
  // Saved views are read from this device until the first change in this session.
  const [editedViews, setEditedViews] = useState<{
    owner: string | number;
    views: SavedAuditView[];
  } | null>(null);
  const views = editedViews?.owner === userId ? editedViews.views : loadSavedAuditViews(userId);
  const [viewName, setViewName] = useState('');
  const [pruneOpen, setPruneOpen] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [externalNavSeq, setExternalNavSeq] = useState(0);
  const sentinel = useRef<HTMLDivElement | null>(null);

  const navigate = useCallback(
    (next: AuditQuery) => {
      const search = auditSearchString(next);
      router.replace(search ? `/audit?${search}` : '/audit', { scroll: false });
    },
    [router],
  );
  const navigateExternal = useCallback(
    (next: AuditQuery) => {
      setExternalNavSeq((seq) => seq + 1);
      navigate(next);
    },
    [navigate],
  );
  const patch = (changes: AuditQuery) => navigate({ ...query, ...changes });
  const search = useCallback(
    (value: string) =>
      navigate({ ...auditQueryFromSearch(new URLSearchParams(queryString)), q: value }),
    [navigate, queryString],
  );

  useEffect(() => {
    if (!showFilters) return;
    let active = true;
    api
      .get(`/audit/facets?${queryString}`)
      .then(({ data }) => active && setFacets({ key: queryString, data }))
      .catch(() => active && setFacets(null));
    return () => {
      active = false;
    };
  }, [queryString, showFilters]);

  useEffect(() => {
    const node = sentinel.current;
    if (!node || !hasMore) return;
    const observer = new IntersectionObserver(
      (records) => {
        if (records.some((record) => record.isIntersecting)) void loadMore();
      },
      { rootMargin: '200px' },
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, [hasMore, loadMore]);

  const exportAs = async (format: 'csv' | 'xlsx') => {
    setExporting(true);
    try {
      const params = new URLSearchParams(queryString);
      params.set('format', format);
      const response = await api.get(`/audit/export?${params.toString()}`, {
        responseType: 'blob',
      });
      const name = /filename="([^"]+)"/.exec(response.headers['content-disposition'] ?? '')?.[1];
      downloadBlob(response.data, name ?? `flo-audit.${format}`);
      if (response.headers['x-flo-audit-truncated'] === '1') toast(tAudit('exportTruncated'));
    } catch {
      toast.error(tCommon('downloadFailed'));
    } finally {
      setExporting(false);
    }
  };

  const saveView = () => {
    const name = viewName.trim();
    if (!name) return;
    const next = [{ name, query }, ...views.filter((view) => view.name !== name)];
    setEditedViews({ owner: userId, views: next });
    storeSavedAuditViews(userId, next);
    setViewName('');
  };

  const removeView = (name: string) => {
    const next = views.filter((view) => view.name !== name);
    setEditedViews({ owner: userId, views: next });
    storeSavedAuditViews(userId, next);
  };

  const quickFilters = AUDIT_QUICK_FILTERS.filter(
    (filter) => canViewSecurity || !['failed_logins', 'restores_exports'].includes(filter.id),
  );

  return (
    <div className="mx-auto max-w-7xl space-y-4">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-foreground">{tAudit('title')}</h1>
          <p className="text-sm text-muted-foreground">{tAudit('subtitle')}</p>
        </div>
        <div data-tour="audit-export" className="flex flex-wrap gap-2">
          {canExport &&
            (['csv', 'xlsx'] as const).map((format) => (
              <Button
                key={format}
                variant="outline"
                disabled={exporting}
                onClick={() => void exportAs(format)}
              >
                <Download size={16} />
                {tAudit('export', { format: format.toUpperCase() })}
              </Button>
            ))}
          {canPrune && (
            <Button variant="outline" onClick={() => setPruneOpen(true)}>
              <Trash2 size={16} />
              {tAudit('prune')}
            </Button>
          )}
        </div>
      </header>

      <div className="flex flex-wrap items-end gap-2">
        <SearchBox value={query.q ?? ''} externalNavSeq={externalNavSeq} onSearch={search} />
        <Select
          data-tour="audit-date-range"
          aria-label={tAudit('dateRange')}
          className="w-auto border-border bg-background"
          value={query.preset ?? ''}
          onChange={(event) =>
            patch({ preset: event.target.value || undefined, from: undefined, to: undefined })
          }
        >
          <option value="">{tAudit('preset.all')}</option>
          {AUDIT_DATE_PRESETS.map((preset) => (
            <option key={preset} value={preset}>
              {tAudit(`preset.${preset}`)}
            </option>
          ))}
        </Select>
        {query.preset === 'custom' && (
          <>
            <DatePickerInput
              aria-label={tAudit('from')}
              value={query.from ?? ''}
              onChange={(event) => patch({ from: event.target.value || undefined })}
            />
            <DatePickerInput
              aria-label={tAudit('to')}
              value={query.to ?? ''}
              onChange={(event) => patch({ to: event.target.value || undefined })}
            />
          </>
        )}
        <Button
          data-tour="audit-more-filters"
          variant="outline"
          aria-expanded={showFilters}
          onClick={() => setShowFilters((open) => !open)}
        >
          <Filter size={16} />
          {tAudit('moreFilters')}
        </Button>
        {queryString && (
          <Button variant="ghost" onClick={() => navigateExternal({})}>
            {tAudit('clearFilters')}
          </Button>
        )}
      </div>

      <div className="flex flex-wrap gap-2" role="group" aria-label={tAudit('quickFilters')}>
        {quickFilters.map((filter) => {
          const target = quickFilterQuery(filter);
          const active = auditSearchString(target) === queryString;
          return (
            <button
              key={filter.id}
              type="button"
              aria-pressed={active}
              onClick={() => navigateExternal(active ? {} : target)}
              className={`rounded-full border px-3 py-1 text-xs ${
                active
                  ? 'border-primary bg-primary text-primary-foreground'
                  : 'border-border text-foreground hover:bg-muted'
              }`}
            >
              {tAudit(`quick.${filter.id}` as never)}
            </button>
          );
        })}
      </div>

      {query.entity_type && (
        <p className="text-sm text-muted-foreground">
          {tAudit('columnEntity')}: {labels.entity(query.entity_type)}{' '}
          <span dir="ltr">{query.entity_id}</span>
        </p>
      )}

      {showFilters && (
        <AuditFilterPanel
          query={query}
          facets={facets?.data ?? null}
          canViewSecurity={canViewSecurity}
          onChange={patch}
        />
      )}

      <div className="flex flex-wrap items-center gap-2 text-sm">
        {views.map((view) => (
          <span
            key={view.name}
            className="inline-flex items-center rounded-full border border-border"
          >
            <button
              type="button"
              className="px-3 py-1 text-xs hover:underline"
              onClick={() => navigateExternal(view.query)}
            >
              {view.name}
            </button>
            <button
              type="button"
              className="pe-2 text-muted-foreground hover:text-destructive"
              aria-label={`${tCommon('remove')} ${view.name}`}
              onClick={() => removeView(view.name)}
            >
              ×
            </button>
          </span>
        ))}
        {queryString && (
          <form
            className="inline-flex gap-1"
            onSubmit={(event) => {
              event.preventDefault();
              saveView();
            }}
          >
            <input
              value={viewName}
              dir="auto"
              maxLength={40}
              onChange={(event) => setViewName(event.target.value)}
              placeholder={tAudit('viewName')}
              aria-label={tAudit('viewName')}
              className="h-8 rounded-md border border-border bg-background px-2 text-xs"
            />
            <Button type="submit" size="sm" variant="outline" disabled={!viewName.trim()}>
              {tAudit('saveView')}
            </Button>
          </form>
        )}
      </div>

      {error && (
        <p
          role="alert"
          className="rounded-lg border border-destructive/40 p-4 text-sm text-destructive"
        >
          {error === 'no_open_shift'
            ? tAudit('noOpenShift')
            : error === 'regional_not_configured'
              ? tAudit('timezoneMissing')
              : tAudit('loadFailed')}
        </p>
      )}

      <div className="overflow-x-auto rounded-xl border border-border bg-card">
        <table className="w-full min-w-[44rem] text-sm">
          <thead className="bg-muted">
            <tr>
              <th className="px-3 py-2 text-start">{tAudit('columnTime')}</th>
              <th className="px-3 py-2 text-start">{tAudit('columnActor')}</th>
              <th className="px-3 py-2 text-start">{tAudit('columnAction')}</th>
              <th className="px-3 py-2 text-start">{tAudit('columnEntity')}</th>
              <th className="px-3 py-2 text-end">{tAudit('columnAmount')}</th>
              <th className="px-3 py-2 text-start">{tAudit('filterSeverity')}</th>
            </tr>
          </thead>
          <tbody>
            {entries.map((entry) => (
              <tr
                key={entry.id}
                className="cursor-pointer border-t border-border hover:bg-muted/60"
                onClick={() => setSelected(entry)}
              >
                <td className="whitespace-nowrap px-3 py-2 text-muted-foreground">
                  <button
                    type="button"
                    className="text-start underline-offset-4 hover:underline"
                    onClick={(event) => {
                      event.stopPropagation();
                      setSelected(entry);
                    }}
                  >
                    {formatDateTime(entry.occurred_at)}
                  </button>
                </td>
                <td className="px-3 py-2">
                  <span className="block">{labels.actor(entry)}</span>
                  <span className="block text-xs text-muted-foreground">
                    {labels.role(entry.actor.role)}
                  </span>
                </td>
                <td className="px-3 py-2">
                  {labels.action(entry.action)}
                  {entry.outcome !== 'success' && (
                    <span className="ms-2 rounded bg-destructive/15 px-1.5 py-0.5 text-xs text-destructive">
                      {labels.outcome(entry.outcome)}
                    </span>
                  )}
                </td>
                <td className="px-3 py-2" dir="auto">
                  {entry.entity.name ?? entry.entity.id ?? ''}
                </td>
                <td className="whitespace-nowrap px-3 py-2 text-end">
                  {entry.amount === null ? '' : formatCurrency(entry.amount)}
                </td>
                <td className="px-3 py-2">
                  <span
                    className={`rounded px-1.5 py-0.5 text-xs ${SEVERITY_CLASS[entry.severity]}`}
                  >
                    {labels.severity(entry.severity)}
                  </span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {loading && (
          <p className="p-6 text-center text-sm text-muted-foreground">{tCommon('loading')}</p>
        )}
        {!loading && !error && entries.length === 0 && (
          <p className="p-8 text-center text-sm text-muted-foreground">{tAudit('empty')}</p>
        )}
      </div>

      {hasMore && (
        <div ref={sentinel} className="flex justify-center py-2">
          <Button variant="outline" disabled={loadingMore} onClick={() => void loadMore()}>
            {loadingMore ? tCommon('loading') : tAudit('loadMore')}
          </Button>
        </div>
      )}

      <AuditEntryDrawer entry={selected} onClose={() => setSelected(null)} />
      {canPrune && (
        <AuditPruneDialog open={pruneOpen} onClose={() => setPruneOpen(false)} onPruned={refresh} />
      )}
    </div>
  );
}

export default function AuditPage() {
  return (
    <Suspense>
      <AuditLog />
    </Suspense>
  );
}
