'use client';

import { useCallback, useRef, useState } from 'react';
import { AlertTriangle, CheckCircle, Upload } from 'lucide-react';
import { useTranslations } from 'use-intl';
import { validateMenuCsv, type MenuCsvIssue, type MenuCsvType } from '@shared/menu-csv-validation';

const SHOWN_PER_SEVERITY = 8;

/** Checks the chosen file as soon as it is picked; errors block the upload, warnings do not. */
export function useCsvFileCheck(type: MenuCsvType) {
  const [issues, setIssues] = useState<MenuCsvIssue[]>([]);
  const latest = useRef(0);
  const check = useCallback(
    async (file: File | null) => {
      const request = ++latest.current;
      const found = file ? validateMenuCsv(type, await file.text().catch(() => '')) : [];
      if (request === latest.current) setIssues(found);
    },
    [type],
  );
  return { issues, check, blocked: issues.some((issue) => issue.severity === 'error') };
}

function useIssueText() {
  const t = useTranslations('products');
  return (issue: MenuCsvIssue): string => {
    const { row = 0, column = '', value = '', limit = 0, found = 0, expected = 0 } = issue;
    switch (issue.code) {
      case 'empty_file':
        return t('csvIssueEmptyFile');
      case 'no_data_rows':
        return t('csvIssueNoDataRows');
      case 'too_large':
        return t('csvIssueTooLarge', { limit: Math.round(limit / 1000) });
      case 'too_many_rows':
        return t('csvIssueTooManyRows', { limit });
      case 'too_many_columns':
        return t('csvIssueTooManyColumns', { row, limit });
      case 'cell_too_long':
        return t('csvIssueCellTooLong', { row, limit });
      case 'malformed_quote':
        return t('csvIssueMalformedQuote', { row });
      case 'missing_column':
        return t('csvIssueMissingColumn', { column });
      case 'duplicate_column':
        return t('csvIssueDuplicateColumn', { column });
      case 'unknown_column':
        return t('csvIssueUnknownColumn', { column });
      case 'row_too_many_cells':
        return t('csvIssueRowTooManyCells', { row, found, expected });
      case 'empty_required':
        return t('csvIssueEmptyRequired', { row, column });
      case 'not_a_number':
        return t('csvIssueNotANumber', { row, column, value });
      case 'not_a_boolean':
        return t('csvIssueNotABoolean', { row, column, value });
    }
  };
}

function IssueList({
  issues,
  heading,
  tone,
}: {
  issues: MenuCsvIssue[];
  heading: string;
  tone: string;
}) {
  const t = useTranslations('products');
  const text = useIssueText();
  if (issues.length === 0) return null;
  return (
    <div role="alert" className={`rounded-xl border px-4 py-3 text-sm ${tone}`}>
      <p className="flex items-center gap-2 font-medium">
        <AlertTriangle size={15} /> {heading}
      </p>
      <ul className="mt-2 list-disc space-y-1 ps-5">
        {issues.slice(0, SHOWN_PER_SEVERITY).map((issue, index) => (
          <li key={index}>{text(issue)}</li>
        ))}
      </ul>
      {issues.length > SHOWN_PER_SEVERITY && (
        <p className="mt-1 ps-5">
          {t('csvCheckMore', { count: issues.length - SHOWN_PER_SEVERITY })}
        </p>
      )}
    </div>
  );
}

/** Drop zone plus the pre-upload check result for the menu CSV modal. */
export function MenuCsvFilePicker({
  file,
  disabled,
  issues,
  onSelect,
}: {
  file: File | null;
  disabled: boolean;
  issues: MenuCsvIssue[];
  onSelect: (file: File | null) => void;
}) {
  const t = useTranslations('products');
  const errors = issues.filter((issue) => issue.severity === 'error');
  const warnings = issues.filter((issue) => issue.severity === 'warning');
  return (
    <div className="space-y-3">
      <p className="text-sm font-medium text-foreground">{t('uploadCsv')}</p>
      <label className="flex flex-col items-center justify-center w-full h-28 border-2 border-dashed border-border rounded-xl cursor-pointer hover:bg-muted transition-colors">
        <Upload size={20} className="text-gray-400 mb-1" />
        <span className="text-sm text-muted-foreground">
          {file ? file.name : t('csvChooseFile')}
        </span>
        <input
          type="file"
          accept=".csv,text/csv"
          className="hidden"
          disabled={disabled}
          onChange={(e) => onSelect(e.target.files?.[0] ?? null)}
        />
      </label>
      <IssueList
        issues={errors}
        heading={t('csvCheckErrors', { count: errors.length })}
        tone="border-red-300 bg-red-50 text-red-900 dark:border-red-500/40 dark:bg-red-950/30 dark:text-red-200"
      />
      <IssueList
        issues={warnings}
        heading={t('csvCheckWarnings', { count: warnings.length })}
        tone="border-amber-300 bg-amber-50 text-amber-900 dark:border-amber-500/40 dark:bg-amber-950/30 dark:text-amber-200"
      />
      {file && issues.length === 0 && (
        <p className="flex items-center gap-2 text-sm text-green-700 dark:text-emerald-300">
          <CheckCircle size={15} /> {t('csvCheckOk')}
        </p>
      )}
    </div>
  );
}
