'use client';

import Link from 'next/link';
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
import { useAuditLabels } from './useAuditLabels';

function display(value: unknown): string {
  if (value === null || value === undefined || value === '') return '—';
  return typeof value === 'object' ? JSON.stringify(value, null, 2) : String(value);
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="grid grid-cols-[8rem_minmax(0,1fr)] gap-2 py-1 text-sm">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="min-w-0 break-words text-foreground">{children}</dd>
    </div>
  );
}

export function AuditEntryDrawer({
  entry,
  onClose,
}: {
  entry: AuditEntry | null;
  onClose: () => void;
}) {
  const t = useTranslations('audit');
  const labels = useAuditLabels();
  const { formatDateTime } = useFormatDate();
  const changes = entry?.changes ? Object.entries(entry.changes) : [];
  const details = entry?.details ? Object.entries(entry.details) : [];

  return (
    <Sheet open={entry !== null} onOpenChange={(open) => !open && onClose()}>
      <SheetContent side="right" className="w-full overflow-y-auto sm:max-w-xl">
        {entry && (
          <>
            <SheetHeader>
              <SheetTitle>{labels.action(entry.action)}</SheetTitle>
              <SheetDescription>
                {formatDateTime(entry.occurred_at, { second: '2-digit' })}
              </SheetDescription>
            </SheetHeader>
            <div className="space-y-5 px-4 pb-6">
              <dl>
                <Row label={t('columnActor')}>
                  {labels.actor(entry)}
                  {entry.actor.role ? ` · ${labels.role(entry.actor.role)}` : ''}
                </Row>
                <Row label={t('columnEntity')}>
                  {labels.entity(entry.entity.type)}
                  {entry.entity.name ? ` · ${entry.entity.name}` : ''}
                  {entry.entity.id ? (
                    <span className="block font-mono text-xs text-muted-foreground" dir="ltr">
                      {entry.entity.id}
                    </span>
                  ) : null}
                </Row>
                <Row label={t('filterCategory')}>{labels.category(entry.category)}</Row>
                <Row label={t('filterSeverity')}>{labels.severity(entry.severity)}</Row>
                <Row label={t('filterOutcome')}>{labels.outcome(entry.outcome)}</Row>
                {entry.source && <Row label={t('filterSource')}>{labels.source(entry.source)}</Row>}
                {entry.terminal && (
                  <Row label={t('filterTerminal')}>
                    <span dir="ltr">{entry.terminal}</span>
                  </Row>
                )}
                {entry.correlation_id && (
                  <Row label={t('correlation')}>
                    <span className="font-mono text-xs" dir="ltr">
                      {entry.correlation_id}
                    </span>
                  </Row>
                )}
                <Row label={t('entryId')}>
                  <span className="font-mono text-xs" dir="ltr">
                    {entry.id}
                  </span>
                </Row>
              </dl>

              {changes.length > 0 && (
                <section aria-label={t('changes')}>
                  <h3 className="mb-2 text-sm font-semibold">{t('changes')}</h3>
                  <div className="overflow-x-auto rounded-lg border border-border">
                    <table className="w-full text-sm">
                      <thead className="bg-muted">
                        <tr>
                          <th className="px-3 py-2 text-start">{t('field')}</th>
                          <th className="px-3 py-2 text-start">{t('before')}</th>
                          <th className="px-3 py-2 text-start">{t('after')}</th>
                        </tr>
                      </thead>
                      <tbody dir="auto">
                        {changes.map(([field, change]) => (
                          <tr key={field} className="border-t border-border align-top">
                            <td className="px-3 py-2 font-mono text-xs">{field}</td>
                            <td className="px-3 py-2 whitespace-pre-wrap break-all text-muted-foreground">
                              {display(change?.from)}
                            </td>
                            <td className="px-3 py-2 whitespace-pre-wrap break-all">
                              {display(change?.to)}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </section>
              )}

              {details.length > 0 && (
                <section aria-label={t('columnDetails')}>
                  <h3 className="mb-2 text-sm font-semibold">{t('columnDetails')}</h3>
                  <dl className="rounded-lg border border-border px-3 py-1">
                    {details.map(([field, value]) => (
                      <Row key={field} label={field}>
                        <span className="whitespace-pre-wrap break-all" dir="auto">
                          {display(value)}
                        </span>
                      </Row>
                    ))}
                  </dl>
                </section>
              )}

              {/* Works for archived and deleted records: it shows the stored snapshots. */}
              {entry.entity.id && (
                <Link
                  href={`/audit?${auditSearchString({
                    entity_type: entry.entity.type,
                    entity_id: entry.entity.id,
                  })}`}
                  onClick={onClose}
                  className="inline-block text-sm font-medium text-primary underline-offset-4 hover:underline"
                >
                  {t('viewEntityHistory')}
                </Link>
              )}
            </div>
          </>
        )}
      </SheetContent>
    </Sheet>
  );
}
