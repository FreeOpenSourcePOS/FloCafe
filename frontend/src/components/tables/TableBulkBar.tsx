'use client';

import { useState } from 'react';
import { useTranslations } from 'use-intl';
import { BULK_TABLES_MAX } from '@shared/bulk-tables';
import { BulkRemovalDialog, type BulkSelection } from '@/components/removal/BulkRemovalDialog';
import { Button } from '@/components/ui/button';
import type { Table } from '@/lib/types';
import { BulkEditTablesDialog } from './BulkEditTablesDialog';

/** Actions for the tables ticked in the list. */
export function TableBulkBar({
  selected,
  visible,
  floors,
  onSelect,
  onDone,
}: {
  selected: Table[];
  visible: Table[];
  floors: string[];
  onSelect: (ids: string[]) => void;
  onDone: () => void;
}) {
  const t = useTranslations('tables');
  const tCommon = useTranslations('common');
  const [editing, setEditing] = useState<string[] | null>(null);
  const [removal, setRemoval] = useState<BulkSelection | null>(null);
  const remove = (action: 'archive' | 'delete') =>
    setRemoval({
      entity: 'table',
      ids: selected.map((table) => table.id),
      names: selected.map((table) => table.name),
      action,
    });

  return (
    <div
      className="sticky top-0 z-10 mb-4 flex flex-wrap items-center gap-2 bg-background py-2"
      data-testid="table-bulk-bar"
    >
      <Button
        size="sm"
        variant="outline"
        disabled={selected.length === Math.min(visible.length, BULK_TABLES_MAX)}
        onClick={() => onSelect(visible.slice(0, BULK_TABLES_MAX).map((table) => table.id))}
      >
        {t('bulkSelectShown')}
      </Button>
      {selected.length > 0 && (
        <>
          <Button size="sm" variant="outline" onClick={() => onSelect([])}>
            {tCommon('clear')}
          </Button>
          <span role="status" className="text-sm text-muted-foreground">
            {t('bulkSelected', { count: selected.length })}
          </span>
          <Button
            size="sm"
            variant="outline"
            onClick={() => setEditing(selected.map((table) => table.id))}
          >
            {t('bulkEdit')}
          </Button>
          <Button size="sm" variant="outline" onClick={() => remove('archive')}>
            {t('deactivate')}
          </Button>
          <Button size="sm" variant="destructive" onClick={() => remove('delete')}>
            {tCommon('delete')}
          </Button>
        </>
      )}
      {editing && (
        <BulkEditTablesDialog
          ids={editing}
          floors={floors}
          onClose={() => setEditing(null)}
          onDone={onDone}
        />
      )}
      <BulkRemovalDialog selection={removal} onClose={() => setRemoval(null)} onDone={onDone} />
    </div>
  );
}
