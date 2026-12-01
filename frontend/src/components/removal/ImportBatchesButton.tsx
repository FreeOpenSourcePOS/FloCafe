'use client';

import { useState } from 'react';
import toast from 'react-hot-toast';
import { useTranslations } from 'use-intl';
import type { ImportBatch } from '@shared/removal';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { useFormatDate } from '@/hooks/useFormatDate';
import api from '@/lib/api';
import { tenantCan } from '@/lib/permissions';
import { useAuthStore } from '@/store/auth';
import { BulkRemovalDialog, type BulkSelection } from './BulkRemovalDialog';

/** Removes a whole CSV import, for example after importing the wrong file. */
export function ImportBatchesButton({ onChanged }: { onChanged: () => void }) {
  const tRemoval = useTranslations('removal');
  const { formatDateTime } = useFormatDate();
  const currentTenant = useAuthStore((s) => s.currentTenant);
  const [batches, setBatches] = useState<ImportBatch[] | null>(null);
  const [selection, setSelection] = useState<BulkSelection | null>(null);
  if (!tenantCan(currentTenant, 'customers.cleanup')) return null;

  const open = async () => {
    try {
      setBatches((await api.get('/removal/customer/import-batches')).data.batches);
    } catch {
      toast.error(tRemoval('failed'));
    }
  };

  return (
    <>
      <Button type="button" variant="outline" size="sm" onClick={() => void open()}>
        {tRemoval('importsButton')}
      </Button>
      <Dialog
        open={Boolean(batches) && !selection}
        onOpenChange={(next) => !next && setBatches(null)}
      >
        <DialogContent className="max-h-[85vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{tRemoval('importsButton')}</DialogTitle>
            <DialogDescription>{tRemoval('bulkAutoCustomers')}</DialogDescription>
          </DialogHeader>
          {batches?.length === 0 && (
            <p className="text-sm text-muted-foreground">{tRemoval('noImports')}</p>
          )}
          <ul className="space-y-2">
            {batches?.map((batch) => (
              <li
                key={batch.batch_id}
                className="flex items-center gap-2 rounded-lg border border-border p-3 text-sm"
              >
                <span className="flex-1">
                  {tRemoval('importBatch', {
                    count: batch.total,
                    date: formatDateTime(batch.imported_at),
                  })}
                </span>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => setSelection({ entity: 'customer', batch })}
                >
                  {tRemoval('removeBatch')}
                </Button>
              </li>
            ))}
          </ul>
        </DialogContent>
      </Dialog>
      <BulkRemovalDialog
        selection={selection}
        onClose={() => {
          setSelection(null);
          setBatches(null);
        }}
        onDone={onChanged}
      />
    </>
  );
}
