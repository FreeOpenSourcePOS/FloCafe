'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { Bike, Globe, ShoppingBag } from 'lucide-react';
import { useTranslations } from 'use-intl';
import type { Table } from '@/lib/types';
import { resolveFloorTableStatus, type PosFloorLayout } from '@/lib/pos-home-view';
import { TABLE_STATUS_LABEL_KEYS } from '@/lib/i18n';
import { useHeldOrdersStore } from '@/store/held-orders';
import { useFormatCurrency } from '@/hooks/useFormatCurrency';
import { TableTurnoverBadge } from '@/components/tables/TableTurnoverBadge';
import { Ltr } from '@/components/layout/Ltr';
import {
  LEGEND,
  VIRTUAL_WIDTH,
  chairPoints,
  computeCanvasAspect,
  computeCanvasScale,
  shapeFor,
  statusDot,
  statusRing,
  statusText,
} from '@/components/tables/floorplan-geometry';

interface Props {
  tables: Table[];
  unsentItemCount: number;
  unsentTableName: string | null;
  onSelectFree: (table: Table) => void;
  onSelectOccupied: (table: Table) => void;
  onSelectHeld: (tableId: string) => void;
  onStartTakeaway: () => void;
  onStartDelivery: () => void;
  onStartOnline: () => void;
  onContinueOrder: () => void;
  layout: PosFloorLayout;
}

const statusPill: Record<Table['status'], string> = {
  available: 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950/50 dark:text-emerald-300',
  occupied: 'bg-red-50 text-red-600 dark:bg-red-950/50 dark:text-red-300',
  reserved: 'bg-blue-50 text-blue-600 dark:bg-blue-950/50 dark:text-blue-300',
  cleaning: 'bg-muted text-muted-foreground',
  held: 'bg-sky-50 text-sky-700 dark:bg-sky-950/50 dark:text-sky-300',
};

const glyphTint: Record<Table['status'], { table: string; chair: string }> = {
  available: {
    table: 'bg-emerald-50 dark:bg-emerald-950/40',
    chair: 'bg-emerald-200 dark:bg-emerald-800',
  },
  occupied: { table: 'bg-red-50 dark:bg-red-950/40', chair: 'bg-red-200 dark:bg-red-800' },
  reserved: { table: 'bg-blue-50 dark:bg-blue-950/40', chair: 'bg-blue-200 dark:bg-blue-800' },
  cleaning: { table: 'bg-muted', chair: 'bg-muted-foreground/25' },
  held: { table: 'bg-sky-50 dark:bg-sky-950/40', chair: 'bg-sky-200 dark:bg-sky-800' },
};

/** Chairs split across the four sides of a small top-down table drawing. */
function chairLayout(capacity: number) {
  const seats = Math.max(1, Math.min(capacity || 1, 12));
  const sides = seats >= 3 ? 1 : 0;
  const rest = seats - sides * 2;
  return { top: Math.ceil(rest / 2), bottom: Math.floor(rest / 2), sides };
}

function TableGlyph({
  name,
  capacity,
  status,
}: {
  name: string;
  capacity: number;
  status: Table['status'];
}) {
  const { top, bottom, sides } = chairLayout(capacity);
  const tint = glyphTint[status];
  const row = (count: number) => (
    <div className="flex justify-center gap-1">
      {Array.from({ length: count }, (_, i) => (
        <span key={i} className={`h-1.5 w-3.5 rounded-full ${tint.chair}`} />
      ))}
    </div>
  );
  const side = (
    <span className={`h-4 w-1.5 shrink-0 rounded-full ${sides ? tint.chair : 'invisible'}`} />
  );
  return (
    <div className="flex flex-col items-center gap-1" aria-hidden="true">
      {row(top)}
      <div className="flex items-center gap-1">
        {side}
        <div
          className={`flex h-9 items-center justify-center rounded-lg px-2 text-xs font-bold text-foreground ${tint.table}`}
          style={{ minWidth: Math.max(top, bottom, 2) * 18 + 8 }}
        >
          <span className="max-w-24 truncate">
            <Ltr>{name}</Ltr>
          </span>
        </div>
        {side}
      </div>
      {bottom > 0 ? row(bottom) : <div className="h-1.5" />}
    </div>
  );
}

const statusGlow: Partial<Record<Table['status'], string>> = {
  occupied: 'shadow-[0_0_0_5px_rgba(239,68,68,0.14)]',
  held: 'shadow-[0_0_0_5px_rgba(14,165,233,0.14)]',
  reserved: 'shadow-[0_0_0_5px_rgba(245,158,11,0.14)]',
};

export default function TableFloorView({
  tables,
  unsentItemCount,
  unsentTableName,
  onSelectFree,
  onSelectOccupied,
  onSelectHeld,
  onStartTakeaway,
  onStartDelivery,
  onStartOnline,
  onContinueOrder,
  layout,
}: Props) {
  const t = useTranslations('pos');
  const tTables = useTranslations('tables');
  const heldOrders = useHeldOrdersStore();
  const formatCurrency = useFormatCurrency();
  const canvasRef = useRef<HTMLDivElement>(null);
  const [area, setArea] = useState({ w: 0, h: 0 });

  const floors = useMemo(
    () => Array.from(new Set(tables.map((tb) => tb.floor?.trim() || ''))),
    [tables],
  );
  const [selectedFloor, setSelectedFloor] = useState<string>('');
  const floor = floors.includes(selectedFloor) ? selectedFloor : (floors[0] ?? '');
  const floorTables = tables.filter((tb) => (tb.floor?.trim() || '') === floor);
  const placed = floorTables.filter((tb) => tb.position_x != null && tb.position_y != null);
  const unplaced = floorTables.filter((tb) => tb.position_x == null || tb.position_y == null);
  const aspect = computeCanvasAspect(placed);
  // Fit the saved floor plan inside the free area, whichever of width or height runs out first.
  const canvasWidth = area.w > 0 ? Math.min(area.w, area.h > 0 ? area.h * aspect : area.w) : 0;
  const virtualHeight = Math.round(VIRTUAL_WIDTH / aspect);
  const canvasScale = computeCanvasScale(canvasWidth);

  useEffect(() => {
    const el = canvasRef.current;
    if (!el) return;
    const update = () => {
      if (el.clientWidth > 0) setArea({ w: el.clientWidth, h: el.clientHeight });
    };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, [placed.length, layout, floor]);

  const statusOf = (tb: Table): Table['status'] =>
    resolveFloorTableStatus(tb, heldOrders.hasHeldOrder(tb.id));

  const counts = useMemo(() => {
    const result: Partial<Record<Table['status'], number>> = {};
    for (const tb of tables) {
      const status = resolveFloorTableStatus(tb, heldOrders.hasHeldOrder(tb.id));
      result[status] = (result[status] ?? 0) + 1;
    }
    return result;
  }, [tables, heldOrders]);

  const handleClick = (tb: Table) => {
    const status = statusOf(tb);
    if (status === 'held') onSelectHeld(tb.id);
    else if (status === 'occupied') onSelectOccupied(tb);
    else if (status === 'available' || status === 'reserved') onSelectFree(tb);
  };

  const renderTable = (tb: Table, index: number, scale: number) => {
    const status = statusOf(tb);
    const { w, h, round } = shapeFor(tb.capacity, scale, tb.shape);
    const chairs = chairPoints(tb.capacity, w, h, round);
    const order = tb.current_order || tb.activeOrder || null;
    const seatedAt = tb.seated_at || order?.created_at;
    const disabled = status === 'cleaning';
    return (
      <button
        type="button"
        disabled={disabled}
        onClick={() => handleClick(tb)}
        data-testid={`pos-floor-table-${tb.name}`}
        aria-label={`${tb.name} — ${tTables(TABLE_STATUS_LABEL_KEYS[status])}`}
        className={`group relative rounded-2xl p-[11px] focus:outline-none focus-visible:ring-2 focus-visible:ring-brand animate-in fade-in zoom-in-75 duration-300 fill-mode-both ${
          disabled ? 'cursor-not-allowed opacity-50' : 'cursor-pointer'
        }`}
        style={{ animationDelay: `${Math.min(index, 20) * 35}ms` }}
      >
        <div
          className="relative transition-transform duration-200 ease-out group-hover:scale-[1.06] group-active:scale-95"
          style={{ width: w, height: h }}
        >
          {chairs.map((c, i) => (
            <span
              key={i}
              className={`absolute h-[11px] w-[11px] -translate-x-1/2 -translate-y-1/2 rounded-full border shadow-sm transition-colors ${
                status === 'available'
                  ? 'border-border bg-card'
                  : `${statusDot[status]} border-transparent opacity-70`
              }`}
              style={{ left: c.x, top: c.y }}
            />
          ))}
          <div
            className={`flex h-full w-full flex-col items-center justify-center gap-0.5 bg-card px-1.5 ${
              round ? 'rounded-full' : 'rounded-xl'
            } border-[3px] ${statusRing[status]} ${statusGlow[status] ?? 'shadow-md'} transition-shadow group-hover:shadow-lg`}
          >
            {status === 'occupied' && (
              <span className="absolute -top-1 -end-1 flex h-3 w-3">
                <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-red-400 opacity-60" />
                <span className="relative inline-flex h-3 w-3 rounded-full bg-red-500" />
              </span>
            )}
            <span className="max-w-full truncate text-base font-bold leading-tight text-foreground">
              <Ltr>{tb.name}</Ltr>
            </span>
            {status === 'occupied' && order ? (
              <span className="max-w-full truncate text-xs font-bold tabular-nums text-foreground">
                {formatCurrency(Number(order.total) || 0)}
              </span>
            ) : (
              <span
                className={`text-[10px] font-semibold uppercase tracking-wide ${statusText[status]}`}
              >
                {tTables(TABLE_STATUS_LABEL_KEYS[status])}
              </span>
            )}
            {status === 'occupied' && seatedAt && (
              <div className="max-w-full truncate">
                <TableTurnoverBadge seatedAt={seatedAt} />
              </div>
            )}
            {status === 'reserved' && tb.reservation_customer_name && (
              <span className="max-w-full truncate text-[10px] font-medium text-amber-600 dark:text-amber-400">
                {tb.reservation_customer_name}
              </span>
            )}
          </div>
        </div>
      </button>
    );
  };

  const renderCard = (tb: Table, index: number) => {
    const status = statusOf(tb);
    const order = tb.current_order || tb.activeOrder || null;
    const seatedAt = tb.seated_at || order?.created_at;
    const disabled = status === 'cleaning';
    return (
      <button
        key={tb.id}
        type="button"
        disabled={disabled}
        onClick={() => handleClick(tb)}
        data-testid={`pos-floor-table-${tb.name}`}
        aria-label={`${tb.name} — ${tTables(TABLE_STATUS_LABEL_KEYS[status])}`}
        className={`group flex min-h-[148px] flex-col justify-between gap-4 rounded-2xl border border-border bg-card p-4 text-start shadow-sm transition-all duration-200 ease-out animate-in fade-in slide-in-from-bottom-2 fill-mode-both focus:outline-none focus-visible:ring-2 focus-visible:ring-brand ${
          disabled
            ? 'cursor-not-allowed opacity-50'
            : 'cursor-pointer hover:-translate-y-0.5 hover:border-brand/40 hover:shadow-md active:translate-y-0 active:scale-[0.98]'
        }`}
        style={{ animationDelay: `${Math.min(index, 24) * 25}ms` }}
      >
        <div className="flex items-start justify-between gap-2">
          <TableGlyph name={tb.name} capacity={tb.capacity} status={status} />
          <span
            className={`inline-flex shrink-0 items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-semibold ${statusPill[status]}`}
          >
            {status === 'occupied' && (
              <span className="relative flex h-1.5 w-1.5">
                <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-red-400 opacity-75" />
                <span className="relative inline-flex h-1.5 w-1.5 rounded-full bg-red-500" />
              </span>
            )}
            {tTables(TABLE_STATUS_LABEL_KEYS[status])}
          </span>
        </div>
        <div className="flex items-end justify-between gap-2 text-sm">
          <div className="min-w-0 space-y-0.5">
            <p className="truncate text-muted-foreground">
              {tb.section ? `${tb.section} · ` : ''}
              {tTables('capacitySeats', { count: tb.capacity })}
            </p>
            {status === 'occupied' && seatedAt && <TableTurnoverBadge seatedAt={seatedAt} />}
            {status === 'reserved' && tb.reservation_customer_name && (
              <p className="truncate text-xs font-medium text-blue-600 dark:text-blue-400">
                {tb.reservation_customer_name}
              </p>
            )}
          </div>
          {order && status === 'occupied' && (
            <span className="shrink-0 font-bold tabular-nums text-brand">
              {formatCurrency(Number(order.total) || 0)}
            </span>
          )}
        </div>
      </button>
    );
  };

  return (
    <div className="flex-1 min-h-0 flex flex-col gap-3" data-testid="pos-table-floor">
      <div className="flex flex-wrap items-center gap-2">
        {floors.length > 1 && (
          <div className="flex flex-wrap items-center gap-1 rounded-xl border border-border bg-muted/50 p-1">
            {floors.map((f) => (
              <button
                key={f || '_unassigned'}
                type="button"
                onClick={() => setSelectedFloor(f)}
                className={`rounded-lg px-3 py-1.5 text-sm font-medium transition-all ${
                  f === floor
                    ? 'bg-card text-foreground shadow-sm'
                    : 'text-muted-foreground hover:text-foreground'
                }`}
              >
                {f || tTables('floorplanUnassigned')}
              </button>
            ))}
          </div>
        )}
        <div className="flex flex-wrap items-center gap-1.5">
          {LEGEND.filter((s) => counts[s]).map((s) => (
            <span
              key={s}
              className="flex items-center gap-1.5 rounded-full border border-border bg-card px-2.5 py-1 text-xs text-muted-foreground"
            >
              <span className={`inline-block h-2 w-2 rounded-full ${statusDot[s]}`} />
              {tTables(TABLE_STATUS_LABEL_KEYS[s])}
              <span className="font-semibold tabular-nums text-foreground">{counts[s]}</span>
            </span>
          ))}
        </div>
        <div className="ms-auto flex items-center gap-2">
          <button
            type="button"
            onClick={onStartTakeaway}
            className="inline-flex h-10 items-center gap-2 rounded-xl border border-border bg-card px-3.5 text-sm font-medium text-foreground transition-colors hover:border-brand hover:text-brand"
          >
            <ShoppingBag size={16} />
            {t('orderTypeTakeaway')}
          </button>
          <button
            type="button"
            onClick={onStartDelivery}
            className="inline-flex h-10 items-center gap-2 rounded-xl border border-border bg-card px-3.5 text-sm font-medium text-foreground transition-colors hover:border-brand hover:text-brand"
          >
            <Bike size={16} />
            {t('orderTypeDelivery')}
          </button>
          <button
            type="button"
            onClick={onStartOnline}
            className="inline-flex h-10 items-center gap-2 rounded-xl border border-border bg-card px-3.5 text-sm font-medium text-foreground transition-colors hover:border-brand hover:text-brand"
          >
            <Globe size={16} />
            {t('orderTypeOnline')}
          </button>
        </div>
      </div>

      {unsentItemCount > 0 && (
        <div className="flex items-center justify-between gap-3 rounded-xl border border-amber-300 bg-amber-50 px-3 py-2 text-sm animate-in fade-in slide-in-from-top-1 dark:border-amber-800/50 dark:bg-amber-950/40">
          <span className="font-medium text-amber-800 dark:text-amber-200">
            {t('floorUnsentCart', { count: unsentItemCount })}
            {unsentTableName ? ` · ${unsentTableName}` : ''}
          </span>
          <button
            type="button"
            onClick={onContinueOrder}
            className="font-semibold text-brand hover:underline"
          >
            {t('floorContinueOrder')}
          </button>
        </div>
      )}

      {layout === 'grid' ? (
        <div key={floor} className="flex-1 min-h-0 overflow-y-auto pb-2" data-layout="grid">
          <div className="grid grid-cols-[repeat(auto-fill,minmax(210px,1fr))] gap-3">
            {floorTables.map((tb, i) => renderCard(tb, i))}
          </div>
        </div>
      ) : (
        <div
          key={floor}
          data-layout="floorplan"
          className="flex-1 min-h-0 flex flex-col overflow-y-auto rounded-2xl border border-border bg-card/50 p-6 text-muted-foreground/25 shadow-inner animate-in fade-in duration-300"
          style={{
            backgroundImage: 'radial-gradient(circle, currentColor 1px, transparent 1px)',
            backgroundSize: '26px 26px',
          }}
        >
          {placed.length > 0 && (
            <div ref={canvasRef} className="flex-1 min-h-[320px] flex items-center justify-center">
              <div
                className={`relative ${canvasWidth === 0 ? 'overflow-hidden' : ''}`}
                style={{ width: canvasWidth, height: canvasWidth / aspect }}
              >
                <div
                  style={{
                    position: 'absolute',
                    top: 0,
                    left: 0,
                    width: VIRTUAL_WIDTH,
                    height: virtualHeight,
                    transform: `scale(${canvasScale})`,
                    transformOrigin: 'top left',
                  }}
                >
                  <div className="relative h-full w-full">
                    {placed.map((tb, i) => (
                      <div
                        key={tb.id}
                        className="absolute -translate-x-1/2 -translate-y-1/2"
                        style={{ left: `${tb.position_x}%`, top: `${tb.position_y}%` }}
                      >
                        {renderTable(tb, i, 1)}
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            </div>
          )}
          {unplaced.length > 0 && (
            <div
              className={`flex flex-wrap items-center justify-center ${
                placed.length > 0
                  ? 'mt-4 gap-x-10 gap-y-8 border-t border-dashed border-border pt-6'
                  : 'flex-1 content-center gap-x-16 gap-y-14 py-4'
              }`}
            >
              {unplaced.map((tb, i) =>
                renderTable(tb, placed.length + i, placed.length > 0 ? 1.1 : 1.6),
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
