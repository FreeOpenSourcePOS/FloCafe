'use client';

import { useCallback, useEffect, useState } from 'react';
import { isAxiosError } from 'axios';
import { Download } from 'lucide-react';
import toast from 'react-hot-toast';
import { useTranslations } from 'use-intl';
import { MENU_CSV_LIMITS, type MenuCsvIssue } from '@shared/menu-csv-validation';
import { MenuCsvFilePicker } from '@/components/products/MenuCsvFilePicker';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { useFormatDate } from '@/hooks/useFormatDate';
import { useFormatNumber } from '@/hooks/useFormatNumber';
import api from '@/lib/api';
import { csvImportErrorText } from '@/lib/csv-import-error';

export type InventoryCsvKind = 'supplies' | 'recipes';

interface Review {
  reviewToken: string;
  errors: { row: number; error: string }[];
  skippedExisting: string[];
  toCreate?: { row: number; name: string; baseUnit: string; openingStock: number }[];
  toSave?: { product: string; replacesExisting: boolean; lines: number }[];
  suppliesToCreate?: { name: string; baseUnit: string }[];
  unlinked?: { productsWithoutRecipe: string[]; suppliesUsedByNoRecipe: string[] };
}

interface ImportResult {
  created: number;
  replaced?: number;
  suppliesCreated?: number;
}

interface Batch {
  id: string;
  kind: InventoryCsvKind;
  created_at: string;
  undone_at: string | null;
}

function NameList({ summary, names }: { summary: string; names: string[] }) {
  if (names.length === 0) return null;
  return (
    <details className="rounded-lg border border-border p-3 text-sm">
      <summary className="cursor-pointer font-medium">{summary}</summary>
      <ul className="ms-4 mt-1 break-words text-muted-foreground">
        {names.map((name, index) => (
          <li key={index}>{name}</li>
        ))}
      </ul>
    </details>
  );
}

/** Template, export, reviewed import and undo for the supplies or recipes CSV. */
export function InventoryCsvDialog({
  kind,
  onClose,
  onChanged,
}: {
  kind: InventoryCsvKind;
  onClose: () => void;
  onChanged: () => void;
}) {
  const t = useTranslations('inventory');
  const tProducts = useTranslations('products');
  const tRemoval = useTranslations('removal');
  const tCommon = useTranslations('common');
  const { formatDateTime } = useFormatDate();
  const fmtNum = useFormatNumber();

  const [file, setFile] = useState<File | null>(null);
  const [mode, setMode] = useState<'skip' | 'replace'>('skip');
  const [createMissingSupplies, setCreateMissingSupplies] = useState(false);
  // The reviewed request body is kept so the commit sends exactly what was reviewed.
  const [reviewed, setReviewed] = useState<{ body: object; review: Review } | null>(null);
  const [result, setResult] = useState<ImportResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [batches, setBatches] = useState<Batch[]>([]);
  const [confirmUndo, setConfirmUndo] = useState<string | null>(null);
  const [undoError, setUndoError] = useState<string[]>([]);

  const tooLarge = !!file && file.size > MENU_CSV_LIMITS.maxBytes;
  const issues: MenuCsvIssue[] = tooLarge
    ? [{ severity: 'error', code: 'too_large', limit: MENU_CSV_LIMITS.maxBytes }]
    : [];

  const loadBatches = useCallback(
    () =>
      api
        .get<{ batches: Batch[] }>('/inventory-csv/batches')
        .then(({ data }) => setBatches(data.batches))
        .catch(() => void toast.error(t('loadFailed'))),
    // oxlint-disable-next-line react-hooks/exhaustive-deps
    [],
  );

  useEffect(() => {
    void loadBatches();
  }, [loadBatches]);

  const reset = () => {
    setReviewed(null);
    setResult(null);
  };

  const download = async (path: string, filename: string, headerOnly = false) => {
    try {
      const { data } = await api.get(`/inventory-csv/${path}/${kind}`, { responseType: 'text' });
      const text = headerOnly ? `${String(data).split('\n')[0]}\n` : String(data);
      const url = URL.createObjectURL(new Blob([text], { type: 'text/csv' }));
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      a.click();
      URL.revokeObjectURL(url);
    } catch {
      toast.error(tCommon('downloadFailed'));
    }
  };

  const review = async () => {
    if (!file) return;
    setBusy(true);
    setResult(null);
    try {
      const body = {
        csv: await file.text(),
        ...(kind === 'recipes' && { mode, createMissingSupplies }),
      };
      const { data } = await api.post<Review>(`/inventory-csv/import/${kind}`, {
        ...body,
        dryRun: true,
      });
      setReviewed({ body, review: data });
    } catch (error) {
      setReviewed(null);
      toast.error(csvImportErrorText(error, tCommon('importFailed')));
    } finally {
      setBusy(false);
    }
  };

  const commit = async () => {
    if (!reviewed) return;
    setBusy(true);
    try {
      const { data } = await api.post<ImportResult>(`/inventory-csv/import/${kind}`, {
        ...reviewed.body,
        reviewToken: reviewed.review.reviewToken,
      });
      setResult(data);
      setReviewed(null);
      onChanged();
      await loadBatches();
    } catch (error) {
      toast.error(csvImportErrorText(error, tCommon('importFailed')));
    } finally {
      setBusy(false);
    }
  };

  const undo = async (id: string) => {
    setBusy(true);
    setUndoError([]);
    try {
      await api.post(`/inventory-csv/batches/${id}/undo`);
      reset();
      setFile(null);
      onChanged();
    } catch (error) {
      const conflicts: string[] =
        (isAxiosError<{ conflicts?: string[] }>(error) && error.response?.data?.conflicts) || [];
      setUndoError([
        t('csvUndoFailed'),
        ...conflicts.map((c) => (c === 'newer_import' ? t('csvNewerImport') : c)),
      ]);
    } finally {
      await loadBatches();
      setConfirmUndo(null);
      setBusy(false);
    }
  };

  const plan = reviewed?.review;
  const changes = (plan?.toCreate?.length ?? 0) + (plan?.toSave?.length ?? 0);

  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent className="max-h-[90dvh] grid-cols-1 overflow-y-auto">
        <DialogHeader>
          <DialogTitle>
            {t(kind === 'supplies' ? 'csvTitleSupplies' : 'csvTitleRecipes')}
          </DialogTitle>
          <DialogDescription>
            {t(kind === 'supplies' ? 'csvSuppliesHelp' : 'csvRecipesHelp')}
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-3 rounded-xl bg-muted p-4">
          <p className="text-sm font-medium text-foreground">{tProducts('download')}</p>
          <div className="flex flex-wrap gap-2">
            <Button
              variant="outline"
              size="sm"
              onClick={() => void download('template', `${kind}-template.csv`, true)}
            >
              <Download size={14} className="me-1" /> {tProducts('csvBlankTemplate')}
            </Button>
            <Button
              variant="outline"
              size="sm"
              onClick={() => void download('template', `${kind}-sample.csv`)}
            >
              <Download size={14} className="me-1" /> {t('csvSampleFile')}
            </Button>
            <Button
              variant="outline"
              size="sm"
              onClick={() => void download('export', `${kind}-export.csv`)}
            >
              <Download size={14} className="me-1" /> {tProducts('csvCurrentData')}
            </Button>
          </div>
        </div>

        {kind === 'recipes' && (
          <fieldset disabled={busy} className="space-y-2 text-sm">
            <label className="block space-y-1">
              <span>{t('csvModeLabel')}</span>
              <select
                value={mode}
                onChange={(e) => {
                  setMode(e.target.value === 'replace' ? 'replace' : 'skip');
                  reset();
                }}
                className="w-full rounded-md border border-border bg-card px-2 py-1.5"
              >
                <option value="skip">{t('csvModeSkip')}</option>
                <option value="replace">{t('csvModeReplace')}</option>
              </select>
            </label>
            <label className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={createMissingSupplies}
                onChange={(e) => {
                  setCreateMissingSupplies(e.target.checked);
                  reset();
                }}
              />
              {t('csvCreateSupplies')}
            </label>
          </fieldset>
        )}

        <MenuCsvFilePicker
          file={file}
          disabled={busy}
          issues={issues}
          checked={false}
          onSelect={(next) => {
            setFile(next);
            reset();
          }}
        />

        {plan && (
          <section aria-label={tProducts('csvReview')} className="space-y-3">
            <div role="status" className="space-y-1 rounded-lg bg-muted p-3 text-sm">
              {kind === 'supplies' ? (
                <p>{t('csvToAdd', { count: plan.toCreate?.length ?? 0 })}</p>
              ) : (
                <>
                  <p>{t('csvToSave', { count: plan.toSave?.length ?? 0 })}</p>
                  <p>{t('csvToAdd', { count: plan.suppliesToCreate?.length ?? 0 })}</p>
                </>
              )}
              {changes === 0 && <p className="font-medium">{t('csvNothing')}</p>}
            </div>
            {changes > 0 && (
              <ul className="max-h-48 space-y-1 overflow-y-auto rounded-lg border border-border p-3 text-sm break-words">
                {plan.toCreate?.map((r) => (
                  <li key={r.row}>
                    {r.name} ·{' '}
                    {t('csvOpening', { quantity: fmtNum(r.openingStock), unit: r.baseUnit })}
                  </li>
                ))}
                {plan.toSave?.map((r, index) => (
                  <li key={index}>
                    {r.product} · {t('csvLines', { count: r.lines })}
                    {r.replacesExisting && (
                      <span className="font-medium"> · {t('csvReplaces')}</span>
                    )}
                  </li>
                ))}
                {plan.suppliesToCreate?.map((s) => (
                  <li key={s.name} className="text-muted-foreground">
                    {t('supply')}: {s.name} · {s.baseUnit}
                  </li>
                ))}
              </ul>
            )}
            {plan.errors.length > 0 && (
              <div role="alert" className="rounded-lg border border-border p-3 text-sm">
                <p className="font-medium">{tProducts('csvSkippedErrors')}</p>
                <ul className="mt-1 max-h-40 overflow-y-auto break-words">
                  {plan.errors.map((issue, index) => (
                    <li key={index}>
                      {t('csvRowError', { row: issue.row, message: issue.error })}
                    </li>
                  ))}
                </ul>
              </div>
            )}
            <NameList
              summary={t('csvSkippedExisting', { count: plan.skippedExisting.length })}
              names={plan.skippedExisting}
            />
            <NameList
              summary={t('csvNoRecipe', {
                count: plan.unlinked?.productsWithoutRecipe.length ?? 0,
              })}
              names={plan.unlinked?.productsWithoutRecipe ?? []}
            />
            <NameList
              summary={t('csvUnused', {
                count: plan.unlinked?.suppliesUsedByNoRecipe.length ?? 0,
              })}
              names={plan.unlinked?.suppliesUsedByNoRecipe ?? []}
            />
          </section>
        )}

        {file && !result && (
          <Button
            onClick={() => void (plan ? commit() : review())}
            disabled={busy || tooLarge || (!!plan && changes === 0)}
          >
            {busy
              ? tProducts('csvImporting')
              : plan
                ? tProducts('csvConfirm')
                : tProducts('csvReview')}
          </Button>
        )}

        {result && (
          <div role="status" className="rounded-lg border border-border p-3 text-sm">
            <p className="font-medium">{tProducts('importComplete')}</p>
            <p>
              {kind === 'supplies'
                ? t('csvSuppliesDone', { count: result.created })
                : t('csvRecipesDone', {
                    created: result.created,
                    replaced: result.replaced ?? 0,
                    supplies: result.suppliesCreated ?? 0,
                  })}
            </p>
          </div>
        )}

        <section aria-label={tRemoval('importsButton')} className="space-y-2 text-sm">
          <h3 className="font-medium">{tRemoval('importsButton')}</h3>
          {undoError.length > 0 && (
            <div role="alert" className="rounded-lg border border-border p-3">
              {undoError.map((line, index) => (
                <p key={index}>{line}</p>
              ))}
            </div>
          )}
          {batches.length === 0 && <p className="text-muted-foreground">{tRemoval('noImports')}</p>}
          <ul className="max-h-48 space-y-2 overflow-y-auto">
            {batches.map((batch) => (
              <li
                key={batch.id}
                className="flex flex-wrap items-center gap-2 rounded-lg border border-border p-3"
              >
                <span className="flex-1">
                  {t(batch.kind === 'supplies' ? 'tabSupplies' : 'tabRecipes')} ·{' '}
                  {formatDateTime(batch.created_at)}
                </span>
                {batch.undone_at ? (
                  <span className="text-muted-foreground">{t('csvUndone')}</span>
                ) : confirmUndo === batch.id ? (
                  <>
                    <p className="w-full">{t('csvUndoConfirm')}</p>
                    <Button
                      variant="destructive"
                      size="sm"
                      disabled={busy}
                      onClick={() => void undo(batch.id)}
                    >
                      {t('csvConfirmUndo')}
                    </Button>
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={busy}
                      onClick={() => setConfirmUndo(null)}
                    >
                      {tCommon('cancel')}
                    </Button>
                  </>
                ) : (
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={busy}
                    onClick={() => {
                      setUndoError([]);
                      setConfirmUndo(batch.id);
                    }}
                  >
                    {t('csvUndo')}
                  </Button>
                )}
              </li>
            ))}
          </ul>
        </section>
      </DialogContent>
    </Dialog>
  );
}
