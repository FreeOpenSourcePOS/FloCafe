'use client';

import { useState } from 'react';
import { useTranslations } from 'use-intl';
import type { MenuCategoryChange, MenuImportIssue, MenuImportReview } from '@shared/menu-import';

export function MenuImportIssues({
  categoryIssues,
  errors,
}: {
  categoryIssues: MenuImportIssue[];
  errors: string[];
}) {
  const t = useTranslations('products');
  if (!categoryIssues.length && !errors.length) return null;

  return (
    <div className="space-y-2 rounded-lg border border-border p-3 text-sm">
      <h3 className="font-medium">{t('csvSkippedErrors')}</h3>
      {categoryIssues.map(({ message, rows }) => (
        <details key={rows[0].row}>
          <summary className="cursor-pointer break-words">
            {message} · {t('csvCategoryItems', { count: rows.length })}
          </summary>
          <ul className="ms-4 mt-1 break-words text-muted-foreground">
            {rows.map(({ row, item }) => (
              <li key={row}>
                {row}. {item}
              </li>
            ))}
          </ul>
        </details>
      ))}
      {errors.length > 0 && (
        <details>
          <summary className="cursor-pointer">
            {t('csvCategoryItems', { count: errors.length })}
          </summary>
          <ul className="ms-4 mt-1 break-words text-muted-foreground">
            {errors.map((error, index) => (
              <li key={index}>{error}</li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}

const inputClass = 'w-full min-w-0 rounded-md border border-border bg-card px-2 py-1.5 text-sm';
const pathLabel = (name: string, parent: string) => (parent ? `${parent} → ${name}` : name);

export default function MenuImportReviewPanel({
  review,
  changes,
  busy,
  onChange,
}: {
  review: MenuImportReview;
  changes: Record<string, MenuCategoryChange>;
  busy: boolean;
  onChange: (change: MenuCategoryChange) => void;
}) {
  const t = useTranslations('products');
  const tCommon = useTranslations('common');
  const [editingKey, setEditingKey] = useState<string | null>(null);
  const nothingToImport = review.created + review.updated + review.reactivated === 0;
  return (
    <section aria-label={t('csvReview')} className="space-y-3">
      {nothingToImport && (
        <p role="alert" className="rounded-lg border border-border p-3 text-sm font-medium">
          {t('csvNothingToImport')}
        </p>
      )}
      <div role="status" className="space-y-1 rounded-lg bg-muted p-3 text-sm">
        <p>
          {t('csvMenuSummary', {
            created: review.created,
            updated: review.updated + review.reactivated,
            skipped: review.skipped,
            failed: review.failed,
          })}
        </p>
        <p>{t('csvNewCategories', { count: review.categoriesCreated })}</p>
        {review.newCategories.length > 0 && (
          <ul className="ms-4 list-disc break-words text-muted-foreground">
            {review.newCategories.map(({ name, parent }) => (
              <li key={JSON.stringify([parent, name])}>{pathLabel(name, parent)}</li>
            ))}
          </ul>
        )}
      </div>
      {review.categories.map((group) => {
        const draft = changes[group.key] ?? {
          key: group.key,
          name: group.name,
          parent: group.parent,
          categoryId: '',
        };
        const editing = editingKey === group.key;
        const source = pathLabel(group.sourceName, group.sourceParent);
        const target = pathLabel(group.name, group.parent);
        return (
          <fieldset
            key={group.key}
            disabled={busy}
            className="min-w-0 space-y-2 rounded-lg border border-border px-3 pb-3 text-sm"
          >
            <legend className="max-w-full break-words px-1 font-medium">
              {source} · {t('csvCategoryItems', { count: group.count })}
            </legend>
            <div className="flex items-baseline justify-between gap-2">
              <span className="min-w-0 break-words text-muted-foreground">
                {source !== target ? target : ''}
              </span>
              <button
                type="button"
                className="shrink-0 rounded px-2 py-1 font-medium hover:bg-muted"
                aria-expanded={editing}
                onClick={() => setEditingKey(editing ? null : group.key)}
              >
                {editing ? tCommon('done') : tCommon('edit')}
              </button>
            </div>
            {editing && (
              <>
                <label className="block space-y-1">
                  <span>{t('fieldCategory')}</span>
                  <select
                    value={draft.categoryId}
                    onChange={(event) => onChange({ ...draft, categoryId: event.target.value })}
                    className={inputClass}
                  >
                    <option value="">{t('csvCategoryCreate')}</option>
                    {draft.categoryId &&
                      !review.choices.some(({ id }) => id === draft.categoryId) && (
                        <option value={draft.categoryId} disabled>
                          {target}
                        </option>
                      )}
                    {review.choices.map(({ id, label }) => (
                      <option key={id} value={id}>
                        {label}
                      </option>
                    ))}
                  </select>
                </label>
                {!draft.categoryId && (
                  <div className="grid gap-2 sm:grid-cols-2">
                    <label className="space-y-1">
                      <span>{t('categoryName')}</span>
                      <input
                        value={draft.name}
                        required
                        maxLength={10_000}
                        onChange={(event) => onChange({ ...draft, name: event.target.value })}
                        className={inputClass}
                      />
                    </label>
                    <label className="space-y-1">
                      <span>{t('parentCategory')}</span>
                      <input
                        value={draft.parent}
                        maxLength={10_000}
                        onChange={(event) => onChange({ ...draft, parent: event.target.value })}
                        className={inputClass}
                      />
                    </label>
                  </div>
                )}
              </>
            )}
          </fieldset>
        );
      })}
      {review.skippedRows.length > 0 && (
        <details className="rounded-lg border border-border p-3 text-sm">
          <summary className="cursor-pointer break-words font-medium">
            {t('csvSkippedDuplicates', { count: review.skippedRows.length })}
          </summary>
          <ul className="ms-4 mt-1 break-words text-muted-foreground">
            {review.skippedRows.map(({ row, item }) => (
              <li key={row}>
                {row}. {item}
              </li>
            ))}
          </ul>
        </details>
      )}
      <MenuImportIssues categoryIssues={review.categoryIssues} errors={review.errors} />
    </section>
  );
}
