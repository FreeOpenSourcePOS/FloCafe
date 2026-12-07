'use client';

import { ChevronDown } from 'lucide-react';
import { useTranslations } from 'use-intl';
import { AUDIT_CATEGORIES, AUDIT_OUTCOMES, AUDIT_SEVERITIES, AUDIT_SOURCES } from '@shared/audit';
import { ROLE_KEYS } from '@shared/role-permissions';
import type { AuditQuery, AuditQueryKey } from '@/lib/audit';
import { useAuditLabels } from './useAuditLabels';

export type AuditFacetData = {
  categories: Record<string, number>;
  actions: Record<string, number>;
  severities: Record<string, number>;
  outcomes: Record<string, number>;
  actors: { id: string; name: string | null; role: string | null; count: number }[];
  truncated: boolean;
};

type Option = { value: string; label: string; count?: number };

const FIELD_CLASS =
  'h-9 w-full rounded-md border border-border bg-background px-3 text-sm text-foreground outline-none transition-[color,box-shadow] focus-visible:outline-hidden focus-visible:border-ring focus-visible:ring-ring/50 focus-visible:ring-[3px]';

function MultiSelect({
  label,
  options,
  value,
  onChange,
}: {
  label: string;
  options: Option[];
  value: string | undefined;
  onChange: (next: string | undefined) => void;
}) {
  const selected = new Set(value ? value.split(',') : []);
  const toggle = (option: string) => {
    const next = new Set(selected);
    if (next.has(option)) next.delete(option);
    else next.add(option);
    onChange(next.size ? [...next].join(',') : undefined);
  };
  return (
    <details className="group relative">
      <summary
        className={`${FIELD_CLASS} flex cursor-pointer list-none items-center justify-between gap-2 [&::-webkit-details-marker]:hidden`}
      >
        <span className="truncate">{label}</span>
        <span className="flex shrink-0 items-center gap-1.5">
          {selected.size > 0 && (
            <span className="rounded-full bg-primary px-1.5 text-xs text-primary-foreground">
              {selected.size}
            </span>
          )}
          <ChevronDown
            className="size-4 text-muted-foreground transition-transform group-open:rotate-180"
            aria-hidden="true"
          />
        </span>
      </summary>
      <div className="absolute z-20 mt-1 max-h-64 w-full min-w-56 overflow-auto rounded-md border border-border bg-popover p-1 shadow-md">
        {options.map((option) => (
          <label
            key={option.value}
            className="flex cursor-pointer items-center gap-2 rounded px-2 py-1.5 text-sm hover:bg-muted"
          >
            <input
              type="checkbox"
              checked={selected.has(option.value)}
              onChange={() => toggle(option.value)}
            />
            <span className="flex-1">{option.label}</span>
            {option.count !== undefined && (
              <span className="text-xs text-muted-foreground">{option.count}</span>
            )}
          </label>
        ))}
      </div>
    </details>
  );
}

export function AuditFilterPanel({
  query,
  facets,
  canViewSecurity,
  onChange,
}: {
  query: AuditQuery;
  facets: AuditFacetData | null;
  canViewSecurity: boolean;
  onChange: (patch: AuditQuery) => void;
}) {
  const t = useTranslations('audit');
  const labels = useAuditLabels();
  const set = (key: AuditQueryKey) => (value: string | undefined) => onChange({ [key]: value });
  const options = (
    ids: readonly string[],
    label: (id: string) => string,
    counts?: Record<string, number>,
  ): Option[] =>
    ids.map((id) => ({
      value: id,
      label: label(id),
      count: counts ? (counts[id] ?? 0) : undefined,
    }));

  // Keeps a selected value listed even when the current filter counts none of it.
  const withSelected = (ids: string[], value: string | undefined) => [
    ...new Set([...ids, ...(value ? value.split(',') : [])]),
  ];

  const text = (key: AuditQueryKey, label: string, type: string = 'text') => (
    <label className="block text-xs text-muted-foreground">
      {label}
      <input
        key={`${key}:${query[key] ?? ''}`}
        type={type}
        defaultValue={query[key] ?? ''}
        dir={type === 'text' ? 'auto' : undefined}
        className={FIELD_CLASS}
        onBlur={(event) => {
          const value = event.target.value.trim() || undefined;
          if (value !== query[key]) onChange({ [key]: value });
        }}
        onKeyDown={(event) => {
          if (event.key === 'Enter') event.currentTarget.blur();
        }}
      />
    </label>
  );

  return (
    <div className="grid gap-3 rounded-xl border border-border bg-card p-4 sm:grid-cols-2 lg:grid-cols-4">
      <MultiSelect
        label={t('columnActor')}
        value={query.actor}
        onChange={set('actor')}
        options={withSelected(facets?.actors.map((actor) => actor.id) ?? [], query.actor).map(
          (id) => {
            const actor = facets?.actors.find((candidate) => candidate.id === id);
            return {
              value: id,
              label: id === 'system' ? t('system') : (actor?.name ?? id),
              count: actor?.count,
            };
          },
        )}
      />
      <MultiSelect
        label={t('filterRole')}
        value={query.role}
        onChange={set('role')}
        options={options(ROLE_KEYS, (id) => labels.role(id))}
      />
      <MultiSelect
        label={t('filterCategory')}
        value={query.category}
        onChange={set('category')}
        options={options(
          AUDIT_CATEGORIES.filter((id) => canViewSecurity || id !== 'security'),
          labels.category,
          facets?.categories,
        )}
      />
      <MultiSelect
        label={t('filterAction')}
        value={query.action}
        onChange={set('action')}
        options={options(
          withSelected(Object.keys(facets?.actions ?? {}).sort(), query.action),
          labels.action,
          facets?.actions,
        )}
      />
      <MultiSelect
        label={t('filterSeverity')}
        value={query.severity}
        onChange={set('severity')}
        options={options(AUDIT_SEVERITIES, labels.severity, facets?.severities)}
      />
      <MultiSelect
        label={t('filterOutcome')}
        value={query.outcome}
        onChange={set('outcome')}
        options={options(AUDIT_OUTCOMES, labels.outcome, facets?.outcomes)}
      />
      <MultiSelect
        label={t('filterSource')}
        value={query.source}
        onChange={set('source')}
        options={options(AUDIT_SOURCES, labels.source)}
      />
      <label className="block text-xs text-muted-foreground">
        {t('sort')}
        <select
          className={FIELD_CLASS}
          value={query.order ?? 'newest'}
          onChange={(event) =>
            onChange({ order: event.target.value === 'oldest' ? 'oldest' : undefined })
          }
        >
          <option value="newest">{t('sortNewest')}</option>
          <option value="oldest">{t('sortOldest')}</option>
        </select>
      </label>
      {text('terminal', t('filterTerminal'))}
      {text('amount_min', t('amountMin'), 'number')}
      {text('amount_max', t('amountMax'), 'number')}
      <div className="grid grid-cols-2 gap-2">
        {text('time_from', t('timeFrom'), 'time')}
        {text('time_to', t('timeTo'), 'time')}
      </div>
      {facets?.truncated && (
        <p className="text-xs text-muted-foreground sm:col-span-2 lg:col-span-4">
          {t('countsTruncated')}
        </p>
      )}
    </div>
  );
}
