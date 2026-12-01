'use client';

import { useState } from 'react';
import Link from 'next/link';
import { History } from 'lucide-react';
import { useTranslations } from 'use-intl';
import type { AuditEntry } from '@shared/audit';
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet';
import { useFormatDate } from '@/hooks/useFormatDate';
import { auditSearchString } from '@/lib/audit';
import { tenantCan } from '@/lib/permissions';
import { useAuthStore } from '@/store/auth';
import { AuditEntryDrawer } from './AuditEntryDrawer';
import { useAuditEntries } from './useAuditEntries';
import { useAuditLabels } from './useAuditLabels';

function HistoryList({ entityType, entityId }: { entityType: string; entityId: string }) {
  const t = useTranslations('audit');
  const tCommon = useTranslations('common');
  const labels = useAuditLabels();
  const { formatDateTime } = useFormatDate();
  const [selected, setSelected] = useState<AuditEntry | null>(null);
  const query = { entity_type: entityType, entity_id: entityId };
  const { entries, error, hasMore, loading, loadingMore, loadMore } = useAuditEntries(query, 25);

  return (
    <div className="space-y-3 px-4 pb-6">
      {loading && <p className="text-sm text-muted-foreground">{tCommon('loading')}</p>}
      {error && <p className="text-sm text-destructive">{t('loadFailed')}</p>}
      {!loading && !error && entries.length === 0 && (
        <p className="text-sm text-muted-foreground">{t('empty')}</p>
      )}
      <ol className="space-y-2">
        {entries.map((entry) => (
          <li key={entry.id}>
            <button
              type="button"
              onClick={() => setSelected(entry)}
              className="w-full rounded-lg border border-border p-3 text-start hover:bg-muted"
            >
              <span className="block text-sm font-medium">{labels.action(entry.action)}</span>
              <span className="block text-xs text-muted-foreground">
                {formatDateTime(entry.occurred_at)} · {labels.actor(entry)}
              </span>
            </button>
          </li>
        ))}
      </ol>
      {hasMore && (
        <button
          type="button"
          onClick={() => void loadMore()}
          disabled={loadingMore}
          className="rounded-lg border border-border px-4 py-2 text-sm hover:bg-muted disabled:opacity-50"
        >
          {loadingMore ? tCommon('loading') : t('loadMore')}
        </button>
      )}
      <Link
        href={`/audit?${auditSearchString(query)}`}
        className="block text-sm font-medium text-primary underline-offset-4 hover:underline"
      >
        {t('openInAuditLog')}
      </Link>
      <AuditEntryDrawer entry={selected} onClose={() => setSelected(null)} />
    </div>
  );
}

/** Opens the audit history of one record. Renders nothing without `audit.view`. */
export function HistoryButton({
  entityType,
  entityId,
  name,
  iconOnly = false,
}: {
  entityType: string;
  entityId: string | number;
  name?: string;
  iconOnly?: boolean;
}) {
  const t = useTranslations('audit');
  const currentTenant = useAuthStore((s) => s.currentTenant);
  const [open, setOpen] = useState(false);
  if (!tenantCan(currentTenant, 'audit.view')) return null;
  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        aria-label={t('history')}
        title={t('history')}
        className="inline-flex items-center gap-1.5 rounded-md p-1.5 text-sm text-muted-foreground hover:bg-muted hover:text-foreground"
      >
        <History size={16} />
        {!iconOnly && <span>{t('history')}</span>}
      </button>
      <Sheet open={open} onOpenChange={setOpen}>
        <SheetContent side="right" className="w-full overflow-y-auto sm:max-w-md">
          <SheetHeader>
            <SheetTitle>{t('history')}</SheetTitle>
            <SheetDescription>{name ?? String(entityId)}</SheetDescription>
          </SheetHeader>
          {open && <HistoryList entityType={entityType} entityId={String(entityId)} />}
        </SheetContent>
      </Sheet>
    </>
  );
}
