'use client';

import { useEffect, useState } from 'react';
import axios from 'axios';
import toast from 'react-hot-toast';
import { Archive } from 'lucide-react';
import { useTranslations } from 'use-intl';
import { REMOVAL_PERMISSIONS, type ArchivedRecord, type RemovalEntity } from '@shared/removal';
import { useAuditLabels } from '@/components/audit/useAuditLabels';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import api from '@/lib/api';
import { tenantCan } from '@/lib/permissions';
import { useAuthStore } from '@/store/auth';
import { RemovalDialog, type RemovalTarget } from './RemovalDialog';

function ArchivedList({
  entities,
  onChanged,
}: {
  entities: readonly RemovalEntity[];
  onChanged: () => void;
}) {
  const tRemoval = useTranslations('removal');
  const tCommon = useTranslations('common');
  const labels = useAuditLabels();
  const [version, setVersion] = useState(0);
  const [records, setRecords] = useState<(ArchivedRecord & { entity: RemovalEntity })[] | null>(
    null,
  );
  const [failed, setFailed] = useState(false);
  const [target, setTarget] = useState<RemovalTarget | null>(null);
  const wanted = entities.join(',');

  useEffect(() => {
    let active = true;
    Promise.all(
      (wanted.split(',') as RemovalEntity[]).map(async (entity) => {
        const { data } = await api.get(`/removal/${entity}/archived`);
        return (data.records as ArchivedRecord[]).map((record) => ({ ...record, entity }));
      }),
    )
      .then((groups) => active && setRecords(groups.flat()))
      .catch(() => active && setFailed(true));
    return () => {
      active = false;
    };
  }, [wanted, version]);

  const changed = () => {
    setVersion((value) => value + 1);
    onChanged();
  };

  const restore = async (record: ArchivedRecord & { entity: RemovalEntity }) => {
    try {
      await api.post(`/removal/${record.entity}/${encodeURIComponent(record.id)}`, {
        action: 'restore',
      });
      toast.success(`${record.name}: ${labels.verb('restored')}`);
      changed();
    } catch (error) {
      // Something blocks it: the full dialog explains what.
      if (axios.isAxiosError(error) && error.response?.data?.impact) {
        setTarget({ entity: record.entity, id: record.id });
        return;
      }
      toast.error(tRemoval('failed'));
    }
  };

  return (
    <div className="space-y-2">
      {failed && <p className="text-sm text-destructive">{tRemoval('failed')}</p>}
      {!records && !failed && <p className="text-sm text-muted-foreground">{tCommon('loading')}</p>}
      {records?.length === 0 && (
        <p className="text-sm text-muted-foreground">{tRemoval('noArchived')}</p>
      )}
      <ul className="space-y-2">
        {records?.map((record) => (
          <li
            key={`${record.entity}:${record.id}`}
            className="flex items-center gap-2 rounded-lg border border-border p-3"
          >
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-medium">{record.name}</p>
              <p className="truncate text-xs text-muted-foreground">
                {labels.entity(record.entity)}
                {record.detail
                  ? ` · ${record.entity === 'staff' ? labels.role(record.detail) : record.detail}`
                  : ''}
              </p>
            </div>
            <Button variant="outline" size="sm" onClick={() => void restore(record)}>
              {tCommon('restore')}
            </Button>
            <Button
              variant="ghost"
              size="sm"
              onClick={() => setTarget({ entity: record.entity, id: record.id })}
            >
              {tCommon('delete')}
            </Button>
          </li>
        ))}
      </ul>
      <RemovalDialog target={target} onClose={() => setTarget(null)} onDone={changed} />
    </div>
  );
}

/** "Show archived" for one screen. Renders nothing without the matching permission. */
export function ArchivedButton({
  entities,
  onChanged,
}: {
  entities: readonly RemovalEntity[];
  onChanged: () => void;
}) {
  const tRemoval = useTranslations('removal');
  const currentTenant = useAuthStore((s) => s.currentTenant);
  const [open, setOpen] = useState(false);
  const allowed = entities.filter((entity) =>
    REMOVAL_PERMISSIONS[entity].some((permission) => tenantCan(currentTenant, permission)),
  );
  if (allowed.length === 0) return null;
  return (
    <>
      <Button type="button" variant="outline" size="sm" onClick={() => setOpen(true)}>
        <Archive size={14} className="me-1" />
        {tRemoval('archivedButton')}
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-h-[85vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{tRemoval('archivedTitle')}</DialogTitle>
            <DialogDescription>{tRemoval('hintArchive')}</DialogDescription>
          </DialogHeader>
          {open && <ArchivedList entities={allowed} onChanged={onChanged} />}
        </DialogContent>
      </Dialog>
    </>
  );
}
