'use client';

import type { RefObject } from 'react';
import { Users } from 'lucide-react';
import { useTranslations } from 'use-intl';
import type { Table } from '@/lib/types';
import { Ltr } from '@/components/layout/Ltr';
import { shapeFor, statusRing } from '@/components/tables/floorplan-geometry';

type ChipHandler = (e: React.PointerEvent<HTMLElement>) => void;

/** Tables without a spot on the shown floor plan, plus (while editing) those on other floors. */
export function FloorplanTray({
  trayRef,
  isOverTray,
  edit,
  unplaced,
  elsewhere,
  dragId,
  interactive,
  onPointerDown,
  onPointerMove,
  onPointerUp,
  onKeyDown,
  onOpen,
}: {
  trayRef: RefObject<HTMLDivElement | null>;
  isOverTray: boolean;
  edit: boolean;
  unplaced: Table[];
  /** Keyed by the floor the tables are on now; '' means no floor. */
  elsewhere: Array<[string, Table[]]>;
  dragId: string | null;
  interactive: (tb: Table) => boolean;
  onPointerDown: (tb: Table) => ChipHandler;
  onPointerMove: ChipHandler;
  onPointerUp: ChipHandler;
  onKeyDown: (tb: Table) => (e: React.KeyboardEvent<HTMLElement>) => void;
  onOpen: (tb: Table) => void;
}) {
  const t = useTranslations('tables');

  const chip = (tb: Table, location: string) => {
    const active = edit || interactive(tb);
    return (
      <div
        key={tb.id}
        role={active ? 'button' : undefined}
        tabIndex={active ? 0 : undefined}
        data-testid={`floorplan-tray-${tb.name}`}
        aria-label={`${tb.name} — ${location}. ${edit ? t('floorplanTrayHint') : t('floorplanAriaHint')}`}
        aria-keyshortcuts={active ? 'Enter' : undefined}
        title={edit ? t('floorplanTrayHint') : active ? t('floorplanEditHint') : undefined}
        onPointerDown={onPointerDown(tb)}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        onClick={!edit && active ? () => onOpen(tb) : undefined}
        onKeyDown={active ? onKeyDown(tb) : undefined}
        className={`flex min-h-11 select-none items-center gap-2.5 rounded-xl border-2 bg-card px-3 py-2 shadow-sm transition-shadow hover:shadow-md focus:outline-none focus-visible:ring-2 focus-visible:ring-brand ${
          statusRing[tb.status]
        } ${edit ? 'cursor-grab touch-none' : active ? 'cursor-pointer' : 'cursor-default'} ${dragId === tb.id ? 'opacity-40' : ''}`}
      >
        <span
          className={`h-7 w-7 rounded-lg border-2 ${statusRing[tb.status]} ${shapeFor(tb.capacity, 1, tb.shape).round ? 'rounded-full' : ''}`}
        />
        <span className="text-sm font-bold text-foreground">
          <Ltr>{tb.name}</Ltr>
        </span>
        <span className="flex items-center gap-1 text-[11px] font-medium text-muted-foreground">
          <Users size={10} className="text-muted-foreground" />
          {t('capacitySeats', { count: tb.capacity })}
        </span>
      </div>
    );
  };

  return (
    <div
      ref={trayRef}
      data-testid="floorplan-tray"
      className={`mt-5 rounded-2xl border-2 border-dashed p-3 transition-colors ${
        isOverTray ? 'border-brand bg-brand/10 ring-2 ring-brand' : 'border-border bg-card/60'
      }`}
    >
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2 px-1">
        <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
          {t('floorplanUnplaced')} ({unplaced.length})
        </p>
        {edit && (
          <span className="text-[11px] text-muted-foreground">{t('floorplanTrayHint')}</span>
        )}
      </div>
      {unplaced.length === 0 && elsewhere.length === 0 ? (
        <div className="py-4 text-center text-xs text-muted-foreground">
          {t('floorplanEmptyCanvas')}
        </div>
      ) : (
        <div className="flex flex-wrap gap-2">
          {unplaced.map((tb) => chip(tb, t('floorplanUnplaced')))}
        </div>
      )}
      {elsewhere.map(([from, items]) => {
        const label = from ? t('floorplanOnFloor', { floor: from }) : t('floorplanUnassigned');
        return (
          <div key={from} role="group" aria-label={label} className="mt-3">
            <p className="mb-1.5 px-1 text-xs font-medium text-muted-foreground">{label}</p>
            <div className="flex flex-wrap gap-2">{items.map((tb) => chip(tb, label))}</div>
          </div>
        );
      })}
    </div>
  );
}
