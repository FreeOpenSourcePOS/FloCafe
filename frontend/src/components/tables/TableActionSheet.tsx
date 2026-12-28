'use client';

import { Users } from 'lucide-react';
import { useTranslations } from 'use-intl';
import type { Table } from '@/lib/types';
import { TABLE_STATUS_LABEL_KEYS } from '@/lib/i18n';
import { Ltr } from '@/components/layout/Ltr';
import { Overlay } from '@/components/ui/overlay';
import { TableTurnoverBadge } from '@/components/tables/TableTurnoverBadge';
import { statusDot, statusText } from '@/components/tables/floorplan-geometry';

export interface TableAction {
  label: string;
  icon: React.ReactNode;
  primary?: boolean;
  run: () => void;
}

export function TableActionSheet({
  table,
  seatedAt,
  actions,
  onClose,
}: {
  table: Table;
  seatedAt?: string | null;
  actions: TableAction[];
  onClose: () => void;
}) {
  const t = useTranslations('tables');
  return (
    <Overlay
      onEscape={onClose}
      className="fixed inset-0 z-50 flex items-end justify-center bg-black/50 sm:items-center sm:p-4"
      onClick={onClose}
    >
      <div
        className="w-full max-w-sm rounded-t-2xl bg-card p-5 shadow-2xl sm:rounded-2xl"
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-label={table.name}
      >
        <div className="mb-4 flex items-center gap-3">
          <span className={`h-3 w-3 rounded-full ${statusDot[table.status]}`} />
          <div>
            <p className="text-base font-bold text-foreground">
              <Ltr>{table.name}</Ltr>
            </p>
            <div className="flex items-center gap-2 mt-0.5">
              <p
                className={`text-xs font-semibold uppercase tracking-wide ${statusText[table.status]}`}
              >
                {t(TABLE_STATUS_LABEL_KEYS[table.status])} ·{' '}
                <span className="flex items-center gap-1 text-[11px] font-medium text-muted-foreground">
                  <Users size={10} className="text-muted-foreground" />
                  {t('capacitySeats', { count: table.capacity })}
                </span>
              </p>
              {table.status === 'occupied' && seatedAt && (
                <TableTurnoverBadge seatedAt={seatedAt} />
              )}
            </div>
          </div>
        </div>
        <div className="space-y-2">
          {actions.map((a) => (
            <button
              key={a.label}
              onClick={() => a.run()}
              className={`flex w-full items-center gap-3 rounded-xl border px-4 py-3 text-sm font-medium ${
                a.primary
                  ? 'border-brand bg-brand text-white hover:bg-brand-hover'
                  : 'border-border bg-card text-foreground hover:bg-accent hover:text-accent-foreground'
              }`}
            >
              {a.icon}
              {a.label}
            </button>
          ))}
        </div>
      </div>
    </Overlay>
  );
}
