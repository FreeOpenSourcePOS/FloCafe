'use client';

import { useState } from 'react';
import axios from 'axios';
import toast from 'react-hot-toast';
import { useTranslations } from 'use-intl';
import type {
  BulkRemovalAction,
  BulkRemovalEntity,
  BulkRemovalResult,
  ImportBatch,
  RemovalResolution,
} from '@shared/removal';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import api from '@/lib/api';

export type BulkSelection =
  | { entity: Exclude<BulkRemovalEntity, 'table'>; ids: string[] }
  | { entity: 'table'; ids: string[]; names: string[]; action: 'archive' | 'delete' }
  | { entity: 'customer'; batch: ImportBatch };

const OPTIONAL_RESOLUTIONS: Record<BulkRemovalEntity, RemovalResolution[]> = {
  product: ['unlink', 'discard_held_orders'],
  category: ['archive_products'],
  customer: ['unlink', 'clear_reservation', 'forfeit_balance'],
  table: ['clear_reservation'],
};

function BulkBody({
  selection,
  onClose,
  onDone,
}: {
  selection: BulkSelection;
  onClose: () => void;
  onDone: () => void;
}) {
  const tRemoval = useTranslations('removal');
  const tCommon = useTranslations('common');
  const [action, setAction] = useState<BulkRemovalAction>(
    selection.entity === 'table' ? selection.action : 'auto',
  );
  const [resolve, setResolve] = useState<RemovalResolution[]>([]);
  const [typed, setTyped] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [results, setResults] = useState<BulkRemovalResult[] | null>(null);
  const count = 'ids' in selection ? selection.ids.length : selection.batch.total;
  const needsCount = action !== 'archive';
  const options: BulkRemovalAction[] =
    selection.entity === 'customer'
      ? ['auto']
      : selection.entity === 'table'
        ? ['archive', 'delete']
        : ['auto', 'archive'];

  const submit = async () => {
    setSubmitting(true);
    setError(null);
    try {
      const { data } = await api.post(`/removal/${selection.entity}/bulk`, {
        action,
        resolve,
        confirmation: needsCount ? typed.trim() : undefined,
        ...('ids' in selection
          ? { ids: selection.ids }
          : { import_batch_id: selection.batch.batch_id }),
      });
      setResults(data.results);
      onDone();
    } catch (err) {
      const serverMessage = axios.isAxiosError(err) ? err.response?.data?.error : undefined;
      const message =
        typeof serverMessage === 'string' && serverMessage.trim()
          ? serverMessage.trim()
          : tRemoval('failed');
      setError(message);
      toast.error(message);
    } finally {
      setSubmitting(false);
    }
  };

  const outcome = (value: BulkRemovalResult['outcome']) =>
    results?.filter((result) => result.outcome === value).length ?? 0;

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-h-[85vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{tRemoval('bulkTitle', { count })}</DialogTitle>
          <DialogDescription>
            {tRemoval(
              selection.entity === 'customer'
                ? 'hintAnonymize'
                : action === 'archive'
                  ? 'hintArchive'
                  : 'hintDelete',
            )}
          </DialogDescription>
        </DialogHeader>
        {results ? (
          <div className="space-y-2 text-sm" role="status">
            <p className="font-medium">
              {tRemoval('bulkResult', {
                deleted: outcome('deleted'),
                archived: outcome('archived'),
                anonymized: outcome('anonymized'),
                skipped: outcome('skipped'),
              })}
            </p>
            <ul className="text-muted-foreground">
              {results
                .filter((result) => result.outcome === 'skipped')
                .map((result) => (
                  <li key={result.id}>
                    {result.name ?? result.id}:{' '}
                    {result.blockers.map((key) => tRemoval(`blocker.${key}`)).join(', ')}
                  </li>
                ))}
            </ul>
          </div>
        ) : (
          <div className="space-y-4 text-sm">
            {'names' in selection && (
              <p
                dir="auto"
                data-testid="bulk-removal-names"
                className="max-h-32 overflow-y-auto break-words font-medium"
              >
                {selection.names.join(', ')}
              </p>
            )}
            {selection.entity === 'table' && action === 'delete' && (
              <p>{tRemoval('deleteTableHint')}</p>
            )}
            <fieldset className="space-y-2">
              {options.map((option) => (
                <label key={option} className="flex min-h-11 items-center gap-2">
                  <input
                    type="radio"
                    name="bulk-action"
                    checked={action === option}
                    onChange={() => setAction(option)}
                  />
                  {tRemoval(
                    option === 'archive'
                      ? 'bulkArchive'
                      : option === 'delete'
                        ? 'actionDelete'
                        : selection.entity === 'customer'
                          ? 'bulkAutoCustomers'
                          : 'bulkAuto',
                  )}
                </label>
              ))}
            </fieldset>
            <fieldset className="space-y-1">
              {OPTIONAL_RESOLUTIONS[selection.entity].map((resolution) => (
                <label key={resolution} className="flex min-h-8 items-center gap-2">
                  <input
                    type="checkbox"
                    checked={resolve.includes(resolution)}
                    onChange={(event) =>
                      setResolve((current) =>
                        event.target.checked
                          ? [...current, resolution]
                          : current.filter((entry) => entry !== resolution),
                      )
                    }
                  />
                  {tRemoval(`resolution.${resolution}`)}
                </label>
              ))}
            </fieldset>
            {needsCount && (
              <div className="space-y-1">
                <Label htmlFor="bulk-confirm">
                  {tRemoval('typeToConfirm', { name: String(count) })}
                </Label>
                <Input
                  id="bulk-confirm"
                  inputMode="numeric"
                  autoComplete="off"
                  value={typed}
                  onChange={(event) => setTyped(event.target.value)}
                />
              </div>
            )}
            {error && (
              <p className="text-sm text-destructive" role="alert">
                {error}
              </p>
            )}
          </div>
        )}
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            {results ? tCommon('close') : tCommon('cancel')}
          </Button>
          {!results && (
            <Button
              variant="destructive"
              disabled={submitting || (needsCount && typed.trim() !== String(count))}
              onClick={() => void submit()}
            >
              {tCommon('confirm')}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function BulkRemovalDialog({
  selection,
  onClose,
  onDone,
}: {
  selection: BulkSelection | null;
  onClose: () => void;
  onDone: () => void;
}) {
  if (!selection) return null;
  return <BulkBody selection={selection} onClose={onClose} onDone={onDone} />;
}
