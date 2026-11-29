'use client';

import { useId, useRef, useState, type FormEvent } from 'react';
import { Upload } from 'lucide-react';
import { useTranslations } from 'use-intl';
import { CUSTOMER_CSV_MAX_BYTES, type CustomerCsvImportResult } from '@shared/customer-csv';
import { SettingsTabShell } from '@/components/settings/SettingsTabShell';
import { Button } from '@/components/ui/button';
import api from '@/lib/api';

export function CustomersSettingsTab() {
  const t = useTranslations('settings');
  const common = useTranslations('common');
  const products = useTranslations('products');
  const fileInput = useRef<HTMLInputElement>(null);
  const fileId = useId();
  const hintId = useId();
  const [file, setFile] = useState<File | null>(null);
  const [importing, setImporting] = useState(false);
  const [failed, setFailed] = useState(false);
  const [result, setResult] = useState<CustomerCsvImportResult | null>(null);

  async function importCustomers(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!file || importing) return;
    setImporting(true);
    setFailed(false);
    setResult(null);
    try {
      if (file.size > CUSTOMER_CSV_MAX_BYTES) {
        setFailed(true);
        return;
      }
      const csv = new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer());
      const { data } = await api.post<CustomerCsvImportResult>('/customers/import-csv', { csv });
      setResult(data);
      if (fileInput.current) fileInput.current.value = '';
      setFile(null);
    } catch {
      setFailed(true);
    } finally {
      setImporting(false);
    }
  }

  return (
    <SettingsTabShell>
      <form
        data-setting-section="customer-csv-import"
        onSubmit={importCustomers}
        className="space-y-4 rounded-xl border border-border bg-card p-6"
      >
        <div className="flex items-center gap-2">
          <Upload size={20} className="text-muted-foreground" aria-hidden="true" />
          <h2 className="font-semibold text-foreground">{t('customerCsvImport')}</h2>
        </div>
        <div id={hintId} className="space-y-2 text-sm text-muted-foreground">
          <p>{t('customerCsvHelp')}</p>
          <code dir="ltr" className="block overflow-x-auto rounded-md bg-muted p-2">
            name,phone,email,address,notes
          </code>
        </div>
        <div className="space-y-2">
          <label htmlFor={fileId} className="block text-sm font-medium">
            {products('csvChooseFile')}
          </label>
          <input
            ref={fileInput}
            id={fileId}
            type="file"
            accept=".csv,text/csv"
            aria-describedby={hintId}
            disabled={importing}
            className="block w-full text-sm text-foreground"
            onChange={(event) => {
              setFile(event.currentTarget.files?.[0] ?? null);
              setFailed(false);
              setResult(null);
            }}
          />
        </div>
        <Button type="submit" disabled={!file || importing}>
          {importing ? products('csvImporting') : common('import')}
        </Button>
        {failed && (
          <p role="alert" className="text-sm text-destructive">
            {common('importFailed')}
          </p>
        )}
        {result && (
          <ul role="status" className="space-y-1 text-sm">
            <li>
              {common('created')} {result.created}
            </li>
            <li>
              {common('skipped')} {result.skipped}
            </li>
            <li>
              {products('csvSkippedErrors')} ({result.invalid})
            </li>
          </ul>
        )}
      </form>
    </SettingsTabShell>
  );
}
