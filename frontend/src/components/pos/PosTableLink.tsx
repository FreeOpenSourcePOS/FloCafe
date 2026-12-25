'use client';

import { Suspense, useEffect, useRef } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { resolveFloorTableStatus } from '@/lib/pos-home-view';
import { useHeldOrdersStore } from '@/store/held-orders';
import type { Table } from '@/lib/types';

interface Props {
  /** Settings and tables are loaded for the current store. */
  ready: boolean;
  tables: Table[];
  onFree: (table: Table) => void;
  onOccupied: (table: Table) => void;
  onHeld: (tableId: string) => void;
}

function TableParam(props: Props) {
  const router = useRouter();
  const tableId = useSearchParams()?.get('table') ?? null;
  const latest = useRef(props);
  useEffect(() => {
    latest.current = props;
  });
  const handled = useRef<string | null>(null);
  // Leaving the page drops a link that is still loading.
  useEffect(
    () => () => {
      handled.current = null;
    },
    [],
  );
  // Tables arrive after the settings, so wait for both.
  const ready = props.ready && props.tables.length > 0;

  useEffect(() => {
    if (!ready || !tableId || handled.current === tableId) return;
    handled.current = tableId;
    router.replace('/pos');
    void (async () => {
      // Read held carts first; if that fails, the link acts on the last known ones, as a tap does.
      await useHeldOrdersStore
        .getState()
        .fetchHeldOrders()
        .catch(() => {});
      // A newer link, or leaving the page, replaced this one meanwhile.
      if (handled.current !== tableId) return;
      const { tables, onFree, onOccupied, onHeld } = latest.current;
      const table = tables.find((tbl) => tbl.id === tableId);
      if (!table) return;
      const held = useHeldOrdersStore.getState().hasHeldOrder(table.id);
      const status = resolveFloorTableStatus(table, held);
      if (status === 'held') onHeld(table.id);
      else if (status === 'occupied') onOccupied(table);
      else if (status === 'available' || status === 'reserved') onFree(table);
    })();
  }, [ready, tableId, router]);

  return null;
}

/** Opens `/pos?table=<id>` like a tap on that table in the POS floor. */
export function PosTableLink(props: Props) {
  return (
    <Suspense fallback={null}>
      <TableParam {...props} />
    </Suspense>
  );
}
